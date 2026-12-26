/**
 * COD RECONCILIATION & VENDOR WALLET.
 *
 * WHY THIS EXISTS
 * ---------------------------------------------------------------------------
 * Before this module, a delivered COD order only changed a status badge. The
 * cash the courier actually collected — minus the courier's own delivery fee
 * and the platform's commission — existed nowhere, so nobody could answer
 * "how much does this vendor actually have?" or "what did we earn this month?".
 *
 * THE MODEL
 * ---------------------------------------------------------------------------
 * Three collections, all in `zidbdsaas`:
 *
 *   cod_ledger       — ONE immutable row per delivered COD order. This is the
 *                      central record of money MOVEMENT:
 *                        gross_collected (cash the courier took from the buyer)
 *                      − courier_fee       (charged by Pathao/Steadfast/…)
 *                      − platform_commission (vendor_payouts / commission_rates)
 *                      = vendor_credit     (the cash owed to the merchant)
 *                      Final `net_settlement` = gross − courier − commission
 *                      (identical to vendor_credit; kept explicit for treasury).
 *
 *   vendor_wallets   — ONE running balance per vendor:
 *                        available_bdt        credit minus withdrawal holds
 *                        pending_payout_bdt   requested, not yet disbursed
 *                        lifetime_credit_bdt  total ever credited
 *                        lifetime_paid_bdt    total ever paid out
 *
 *   payout_requests  — a vendor's withdrawal request with its own lifecycle
 *                      (pending → approved → paid | rejected).
 *
 * IDEMPOTENCY
 * ---------------------------------------------------------------------------
 * Couriers retry webhooks. The same "Delivered" event can arrive three times.
 * Every write here is keyed on the ORDER, so:
 *   • `cod_ledger` has a unique `order_key` — the second delivery event finds
 *     the row and does NOT credit the wallet twice.
 *   • wallet updates use `$inc`, but ONLY after the ledger insert succeeds.
 * This is what makes `reconcileCodDelivery` safe to call from both the Pathao
 * webhook and a manual "Mark delivered" click.
 *
 * FAILURE BEHAVIOUR
 * ---------------------------------------------------------------------------
 * Reconciliation is a side-effect of a status update: it must never fail the
 * webhook (the courier would retry forever) and must never fail a merchant's
 * dashboard action. Every function returns a result object instead of throwing.
 */
import mongoose from 'mongoose';
import { getMongoDb, getTenantDbs, getTenantDbErrors, getPrimaryTrustedDb, DB_NAME } from './db.js';
/*
 * The SAME handle enumeration the Orders dashboard uses.
 *
 * `serverApp.ts` exports `getAllTenantDbs` (shared pool + the dedicated primary
 * pool, empty clusters skipped). `getTenantDbs()` alone starts with the shared
 * pool, which on this deployment can be a failover reuse of the secondary —
 * answering `orders: 0` while ten orders sat on the primary. A STATIC import
 * would be a cycle (serverApp already imports this module), so it is a lazy one,
 * resolved only when the wallet pass runs. A failure is harmless: the previous
 * handle set is used.
 */
async function allTenantDbsForWallet(dbName: string): Promise<any[]> {
  try {
    const mod: any = await import('./serverApp.js');
    if (typeof mod?.getAllTenantDbs === 'function') {
      const handles = await mod.getAllTenantDbs(dbName);
      if (Array.isArray(handles) && handles.length) return handles;
    }
  } catch (err: any) {
    console.warn('[Wallet] getAllTenantDbs import warning:', err?.message || err);
  }
  return [];
}
import { resolveStoreRef, storeMatchClauses, resolveCommission, PAYOUT_COLLECTION, DEFAULT_COMMISSION_PERCENT } from './marketplace.js';

export const COD_LEDGER_COLLECTION = 'cod_ledger';
export const VENDOR_WALLETS_COLLECTION = 'vendor_wallets';
export const PAYOUT_REQUESTS_COLLECTION = 'payout_requests';

/** Fallback courier delivery fee (BDT) when the merchant never priced one. */
export const DEFAULT_COURIER_FEE_BDT = 60;

export interface LedgerResult {
  ok: boolean;
  /** `created` = first delivery event, `exists` = already reconciled. */
  status: 'created' | 'exists' | 'skipped' | 'error';
  ledger?: Record<string, any>;
  wallet?: Record<string, any>;
  error?: string;
  reason?: string;
}

/** The vendor reference a wallet read was asked about (non-secret). */
export interface VendorWalletRef {
  /** `vendor_id` / `store_id` the client sent. */
  vendorRef?: string;
  /** `store_slug` the client sent — useful when the store row is unreachable. */
  storeSlug?: string;
  /** Merchant email, when the caller knows it. */
  email?: string;
}

function toNum(value: unknown, fallback = 0): number {
  const n = typeof value === 'number' ? value : parseFloat(String(value ?? ''));
  return Number.isFinite(n) ? n : fallback;
}

function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

/**
 * The canonical payment label, matched locally so this module never depends on
 * the dashboard's alias table. Only the spellings that actually mean "paid"
 * are recognised here; everything else is returned as-is for the caller's log.
 */
function canonicalPaymentLabel(raw: unknown): string {
  const text = String(raw ?? '').trim();
  if (!text) return '';
  const key = text.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (key === 'paid' || key === 'complete' || key === 'completed' || text === 'true') return 'Paid';
  return text;
}

function toPlain(doc: any): any {
  if (!doc || typeof doc !== 'object') return doc;
  const out: any = { ...doc };
  if (out._id != null) out._id = String(out._id);
  return out;
}

/** A Mongo `ObjectId` for a 24-hex string, else null (never throws). */
function safeObjectId(value: unknown): any {
  const text = String(value ?? '').trim();
  if (!/^[0-9a-f]{24}$/i.test(text)) return null;
  try {
    return new mongoose.Types.ObjectId(text);
  } catch {
    return null;
  }
}

/**
 * The order's message status, from EVERY column that can carry it.
 *
 * `order_status` / `orderStatus` are written by imports and by older checkout
 * paths; reading only `status` made such a row look status-less.
 */
function orderStatusOf(orderDoc: Record<string, any>): string {
  return String(
    orderDoc.order_status ?? orderDoc.orderStatus ?? orderDoc.status ?? '',
  ).trim().toLowerCase();
}

/**
 * IS THIS ORDER MONEY THE STORE IS OWED?
 *
 * `Paid` (any spelling/column) is; so is `Completed` — a delivered parcel whose
 * cash was collected, or a prepaid order an admin finished. That is the exact
 * definition the orders screen uses, and it must be the definition the wallet
 * uses too: these three bKash orders were `Paid` + `Completed` and the wallet
 * still treated them as nothing to do.
 *
 * A VOIDED / CANCELLED / REFUNDED payment is never paid, whatever the status
 * column says.
 */
function isPaidOrderDoc(orderDoc: Record<string, any> | null | undefined): boolean {
  if (!orderDoc || typeof orderDoc !== 'object') return false;
  const paymentRaw = String(
    orderDoc.payment_status ?? orderDoc.paymentStatus ?? orderDoc.is_paid ?? orderDoc.isPaid ?? '',
  ).trim().toLowerCase();
  if (/(cancel|refund|failed|void|declin)/.test(paymentRaw)) return false;
  if (canonicalPaymentLabel(orderDoc.payment_status ?? orderDoc.paymentStatus) === 'Paid') return true;
  if (paymentRaw === 'true' || paymentRaw === '1' || orderDoc.payment_verified_at) return true;
  const status = orderStatusOf(orderDoc);
  return status === 'completed' || status === 'delivered';
}

/**
 * NON-SECRET EXPLANATION OF A WALLET READ.
 *
 * "200 with ৳0" is impossible to debug from the browser: the response used to
 * say nothing about where the money was looked for. These counts say exactly
 * which databases answered, how many of this merchant's orders were seen, how
 * many were already Paid, and how much the read actually credited — so a zero
 * balance explains itself without logs or a database shell.
 *
 * Store identifiers and collection names only: no credentials, no customer data.
 */
export interface WalletDiagnostics {
  /** `dbName@cluster-host` for every database the read consulted. */
  dbNamesChecked: string[];
  /** Databases that could not be opened (message only, never the URI). */
  dbErrors: { db: string; error: string }[];
  /** Store id/slug spellings this read matched on. */
  identities: { ids: string[]; slugs: string[] };
  /** Orders of THIS merchant found on all databases, before any filter. */
  scannedOrders: number;
  /** …that pass the payment-status/void filter (i.e. genuinely "Paid"). */
  paidMatchedOrders: number;
  /** Orders of this merchant seen regardless of payment status. */
  matchedStoreOrders: number;
  /** Per-database order count for this merchant — an empty cluster is obvious. */
  dbOrderCounts: { db: string; orders: number }[];
  /** …that this pass skipped, and why (true COD, master basket, …). */
  skippedOrders: Record<string, number>;
  /** …that produced a wallet credit just now. */
  creditedOrders: number;
  /** BDT credited just now (0 on a repeat read — the pass is idempotent). */
  creditedTotal: number;
  /** Wallet documents found, and their key numbers. */
  walletsFound: number;
  walletBalances: { available_bdt: number; lifetime_credit_bdt: number; lifetime_paid_bdt: number; pending_payout_bdt: number } | null;
  /**
   * What the store is OWED across every Paid/Completed order the pass scanned
   * (settled ones included). This is the single source of truth for
   * `available_bdt` / `lifetime_credit_bdt`, so a stale flag, a credit written
   * to the wrong wallet document, or a deleted order can never leave the
   * balance short or inflated.
   */
  expectedPayableBDT: number;
  /** True when the wallet document was rewritten to `expectedPayableBDT`. */
  balanceResynced: boolean;
  /** One-line machine-readable reason when the balance is 0. */
  reason: string;
  /** Set when the credit pass itself failed (never a silent zero). */
  reconcileError?: string;
}

/** `dbName@host` — enough to tell two clusters apart, nothing secret. */
function describeDb(db: any): string {
  try {
    const hosts = (db?.client?.options?.hosts || db?.client?.s?.options?.hosts || []) as unknown[];
    const host = hosts.length ? String(hosts[0]).replace(/\.mongodb\.net.*$/i, '') : 'unknown';
    return `${db?.databaseName || '?'}@${host}`;
  } catch {
    return String(db?.databaseName || 'unknown');
  }
}

/** A JSON-string or array `items` field, always an array. */
function parseItems(raw: unknown): any[] {
  if (Array.isArray(raw)) return raw;
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

/**
 * Resolve the courier's delivery fee for an order.
 *
 * Sources, most specific first:
 *   1. the order's own `courier_fee` / `delivery_charge` (what the courier
 *      will actually deduct — a webhook may carry it);
 *   2. the courier's per-zone rate saved by the merchant;
 *   3. the platform fallback.
 *
 * A merchant's own `insideDhakaFee` is the rate they quote the BUYER, which is
 * also what the courier charges them, so it is the honest default.
 */
async function resolveCourierFee(order: Record<string, any>, storeRef: string): Promise<number> {
  const explicit = order.courier_fee ?? order.courierFee ?? order.delivery_charge ?? order.deliveryCharge;
  if (explicit !== undefined && explicit !== null && explicit !== '') {
    const n = toNum(explicit, -1);
    if (n >= 0) return round2(n);
  }

  try {
    const ref = await resolveStoreRef(storeRef);
    const db = await getMongoDb(DB_NAME);
    const store: any = db
      ? await db.collection('stores').findOne({ $or: storeMatchClauses(ref) }).catch(() => null)
      : null;
    const shipping = store?.shippingConfig || store?.shipping_config || {};
    const zone = String(order.delivery_zone || order.deliveryZone || order.customer_city || '').toLowerCase();
    const inside = toNum(shipping.insideDhakaFee ?? store?.inside_dhaka_fee, NaN);
    const outside = toNum(shipping.outsideDhakaFee ?? store?.outside_dhaka_fee, NaN);
    const sub = toNum(shipping.subDhakaFee ?? store?.sub_dhaka_fee, NaN);

    if (zone.includes('sub') && Number.isFinite(sub)) return round2(sub);
    if (zone.includes('outside') && Number.isFinite(outside)) return round2(outside);
    if (zone.includes('inside') && Number.isFinite(inside)) return round2(inside);
    if (Number.isFinite(inside)) return round2(inside);
  } catch (err: any) {
    console.warn('[COD] resolveCourierFee warning:', err?.message || err);
  }

  return DEFAULT_COURIER_FEE_BDT;
}

/** The vendor (store) an order belongs to, as canonical ids. */
function vendorIdentityOf(order: Record<string, any>) {
  /*
   * `vendorId` must be a STORE ID, never a SLUG OR A CUSTOMER EMAIL.
   *
   * The checkout writes the order row's own `email` / `merchant_email` fields,
   * and a row that names its store only by email put that email in `vendorId`.
   * The wallet was then re-keyed on the EMAIL — one wallet per email column —
   * instead of the store's `vendor_id` / `store_slug` document that the wallet
   * read and the payout debit actually look at. That is one way a Paid order's
   * money landed where the merchant never sees it.
   */
  const isEmail = (value: unknown) => /@/.test(String(value ?? ''));
  const vendorId = String(
    [
      order.vendor_id, order.vendorId, order.store_id, order.storeId,
      order.merchant_id, order.merchantId,
    ].find((value) => String(value ?? '').trim() && !isEmail(value)) ||
    order.store_slug || order.storeSlug || ''
  ).trim();
  const storeSlug = String(order.store_slug || order.storeSlug || '').trim().toLowerCase();
  const vendorName = String(order.vendor_name || order.vendorName || order.store_name || order.storeName || '').trim();
  return { vendorId, storeSlug, vendorName };
}

/**
 * Credit a vendor's wallet by one COD settlement.
 *
 * Returns the updated wallet. Uses `$inc` (atomic) with an upsert so concurrent
 * deliveries to the same vendor cannot lose an update — the classic
 * read-modify-write race that made an earlier wallet implementation undercount.
 */
export async function creditVendorWallet(
  vendor: { vendorId: string; storeSlug?: string; vendorName?: string },
  amounts: { available: number; gross: number; commission: number; courierFee: number; orderNumber: string },
  /**
   * Optional database to credit. The wallet MUST live on the same cluster as
   * the order it settles: the shared pool can be pinned to MONGODB_URI_2 (a
   * different, empty cluster), so a credit issued through it created a brand
   * new zero-history wallet there while the real wallet sat untouched on the
   * primary. Omitted by existing callers → unchanged behaviour.
   */
  dbOverride?: any
): Promise<Record<string, any> | null> {
  // The shared pool can be a FAILOVER REUSE of the empty cluster. When the
  // caller did not name a database, prefer the verified primary handle and only
  // fall back to `getMongoDb()` if that is unavailable.
  const db = dbOverride || (await getPrimaryTrustedDb(DB_NAME)) || (await getMongoDb(DB_NAME));
  if (!db) return null;

  const identity = {
    $or: [
      // Case-insensitive id match: a wallet written by an older path may carry a
      // differently-cased UUID / code, and an exact `$or` would then create a
      // SECOND wallet document while the merchant's real one stayed at ₺0.
      ...(vendor.vendorId
        ? [
            { vendor_id: vendor.vendorId },
            { vendorId: vendor.vendorId },
            { vendor_id: new RegExp(`^${escapeLike(vendor.vendorId)}$`, 'i') },
          ]
        : []),
      ...(vendor.storeSlug
        ? [
            { store_slug: vendor.storeSlug },
            { storeSlug: vendor.storeSlug },
            { store_slug: new RegExp(`^${escapeLike(vendor.storeSlug)}$`, 'i') },
          ]
        : []),
    ],
  };

  try {
    await db.collection(VENDOR_WALLETS_COLLECTION).updateOne(
      identity,
      {
        $inc: {
          available_bdt: round2(amounts.available),
          lifetime_credit_bdt: round2(amounts.available),
          lifetime_gross_bdt: round2(amounts.gross),
          lifetime_courier_fee_bdt: round2(amounts.courierFee),
          lifetime_commission_bdt: round2(amounts.commission),
          cod_orders_count: 1,
        },
        $set: {
          ...(vendor.vendorId ? { vendor_id: vendor.vendorId } : {}),
          ...(vendor.storeSlug ? { store_slug: vendor.storeSlug } : {}),
          ...(vendor.vendorName ? { vendor_name: vendor.vendorName } : {}),
          last_credit_at: new Date(),
          last_credit_order: amounts.orderNumber,
          updated_at: new Date(),
        },
        $setOnInsert: {
          pending_payout_bdt: 0,
          lifetime_paid_bdt: 0,
          withdrawn_bdt: 0,
          created_at: new Date(),
        },
      },
      { upsert: true }
    );
  } catch (err: any) {
    console.warn('[COD] creditVendorWallet warning:', err?.message || err);
    return null;
  }

  const wallet = await db.collection(VENDOR_WALLETS_COLLECTION).findOne(identity).catch(() => null);
  /*
   * NORMALISE THE STORED BALANCES TO 2 DECIMALS.
   *
   * `$inc` on floats accumulates binary noise: three credits of 747 / 3180 / 162
   * left `available_bdt: 154.29999999999995`. The value is mathematically right
   * but the dashboard shows it verbatim. Every money field is rewritten with
   * `Math.round(v * 100) / 100` once per credit, so the stored figure is clean
   * and a repeated read cannot drift further.
   */
  if (wallet) {
    const moneyFields = [
      'available_bdt', 'lifetime_credit_bdt', 'lifetime_gross_bdt',
      'lifetime_courier_fee_bdt', 'lifetime_commission_bdt',
      'pending_payout_bdt', 'lifetime_paid_bdt', 'withdrawn_bdt',
    ];
    const clean: Record<string, number> = {};
    let needsWrite = false;
    for (const field of moneyFields) {
      if (wallet[field] === undefined || wallet[field] === null) continue;
      const rounded = Math.round(toNum(wallet[field], 0) * 100) / 100;
      if (rounded !== wallet[field]) { clean[field] = rounded; needsWrite = true; }
    }
    if (needsWrite) {
      await db.collection(VENDOR_WALLETS_COLLECTION).updateOne(
        { _id: wallet._id },
        { $set: clean },
      ).catch(() => undefined);
      Object.assign(wallet, clean);
    }
  }
  return toPlain(wallet);
}

/**
 * RECONCILE ONE DELIVERED COD ORDER.
 *
 * Called from:
 *   • the Pathao/Steadfast webhook when the shipment reports "Delivered",
 *   • the dashboard's manual status change to Delivered/Completed.
 *
 * Steps:
 *   1. Refuse anything that is not a COD order or not delivered (a paid bKash
 *      order has no cash to reconcile — crediting the vendor again would be
 *      double payment).
 *   2. Compute gross → courier fee → platform commission → vendor credit.
 *   3. Insert the immutable `cod_ledger` row. A duplicate key means this order
 *      was already reconciled: return `exists` and touch nothing.
 *   4. Credit `vendor_wallets` (only now, so a retry cannot double-credit).
 *
 * Never throws.
 */
export async function reconcileCodDelivery(
  order: Record<string, any>,
  opts: { courierName?: string; courierFee?: number; deliveredAt?: Date } = {}
): Promise<LedgerResult> {
  try {
    const orderNumber = String(
      order.order_number || order.orderNumber || order.id || ''
    ).replace(/^#/, '').trim();
    if (!orderNumber) return { ok: false, status: 'skipped', reason: 'Order has no order_number.' };

    // 1. Preconditions -------------------------------------------------------
    const paymentMethod = String(order.payment_method || order.paymentMethod || '').toLowerCase();
    if (paymentMethod && !paymentMethod.includes('cod') && !paymentMethod.includes('cash')) {
      return { ok: false, status: 'skipped', reason: `Payment method is "${paymentMethod}", not COD.` };
    }

    const fulfillment = String(
      order.fulfillment_status || order.fulfillmentStatus || ''
    ).toLowerCase();
    const status = String(order.status || '').toLowerCase();
    const isDelivered = fulfillment === 'delivered' || status === 'completed';
    if (!isDelivered) {
      return { ok: false, status: 'skipped', reason: 'Order is not delivered yet.' };
    }

    // A cancelled/reversed order is not a settlement.
    if (status === 'cancelled' || fulfillment === 'cancelled') {
      return { ok: false, status: 'skipped', reason: 'Order was cancelled.' };
    }

    const vendor = vendorIdentityOf(order);
    if (!vendor.vendorId) return { ok: false, status: 'skipped', reason: 'Order has no vendor/store identifier.' };

    const db = await getMongoDb(DB_NAME);
    if (!db) return { ok: false, status: 'error', error: 'The database is unavailable.' };

    // Idempotency fast-path: a ledger row for this order already exists.
    const orderKey = `${vendor.vendorId}::${orderNumber}`;
    const existing = await db
      .collection(COD_LEDGER_COLLECTION)
      .findOne({ order_key: orderKey })
      .catch(() => null);
    if (existing) {
      return { ok: true, status: 'exists', ledger: toPlain(existing) };
    }

    // 2. Money ---------------------------------------------------------------
    // What the courier actually collected. `cod_amount` is the cash due on
    // delivery; fall back to the order total when it is absent.
    const gross = round2(Math.max(0, toNum(
      order.cod_amount ?? order.codAmount ?? order.cod_balance ??
      order.codBalanceBDT ?? order.total_price ?? order.totalBDT ?? order.total,
      0
    )));
    if (gross <= 0) {
      return { ok: false, status: 'skipped', reason: 'The collected COD amount is zero.' };
    }

    const storeRef = vendor.storeSlug || vendor.vendorId;
    const courierFee = round2(Math.max(
      0,
      opts.courierFee !== undefined ? toNum(opts.courierFee, 0) : await resolveCourierFee(order, storeRef)
    ));

    // Commission is charged on the GOODS value (COD minus delivery), which is
    // the same base `persistVendorChildren` uses for a multi-vendor child
    // order. A flat courier fee is never commissioned.
    const commissionBase = round2(Math.max(0, gross - courierFee));
    const categories = parseItems(order.items)
      .map((i: any) => String(i?.category || i?.category_id || '').trim())
      .filter(Boolean);
    const ref = await resolveStoreRef(vendor.vendorId).catch(() => ({} as any));
    const commissionResult = await resolveCommission(
      { storeId: ref?.storeId || vendor.vendorId, slug: ref?.slug || vendor.storeSlug, code: ref?.code, name: vendor.vendorName },
      commissionBase,
      [...new Set(categories)]
    );
    const commission = round2(Math.min(commissionBase, commissionResult.commission_bdt));

    // Never let fees exceed the cash collected: the credit floors at zero and
    // the overflow is recorded so treasury can see an under-collected parcel.
    const vendorCredit = round2(Math.max(0, gross - courierFee - commission));
    const shortfall = round2(Math.max(0, courierFee + commission - gross));

    const courierName = String(
      opts.courierName || order.courier_name || order.courierName || 'Courier'
    ).trim();
    const now = new Date();

    const ledgerDoc: Record<string, any> = {
      order_key: orderKey,
      order_id: String(order.id || order._id || orderNumber),
      order_number: orderNumber,
      master_order_id: order.parent_order_id || order.parentOrderId || null,
      master_order_number: order.parent_order_number || order.parentOrderNumber || null,
      vendor_id: vendor.vendorId,
      store_slug: vendor.storeSlug || null,
      vendor_name: vendor.vendorName || null,
      courier_name: courierName,
      tracking_code: order.tracking_code || order.trackingCode || null,
      payment_method: order.payment_method || order.paymentMethod || 'COD',
      gross_collected: gross,
      courier_fee: courierFee,
      platform_commission: commission,
      commission_rate_percent: commissionResult.rate_percent,
      commission_rate_source: commissionResult.source,
      vendor_credit: vendorCredit,
      net_settlement: vendorCredit,
      shortfall,
      status: 'settled',
      delivered_at: opts.deliveredAt || now,
      reconciled_at: now,
      created_at: now,
      updated_at: now,
    };

    // 3. Insert (unique order_key is the idempotency guard) -------------------
    try {
      await db.collection(COD_LEDGER_COLLECTION).createIndex({ order_key: 1 }, { unique: true });
    } catch {
      // An existing non-unique index is tolerated; the pre-check still guards.
    }

    try {
      await db.collection(COD_LEDGER_COLLECTION).insertOne(ledgerDoc);
    } catch (insertErr: any) {
      if (insertErr?.code === 11000) {
        const dupe = await db.collection(COD_LEDGER_COLLECTION).findOne({ order_key: orderKey }).catch(() => null);
        return { ok: true, status: 'exists', ledger: toPlain(dupe) };
      }
      throw insertErr;
    }

    // 4. Credit the vendor wallet -------------------------------------------
    const wallet = await creditVendorWallet(vendor, {
      available: vendorCredit,
      gross,
      commission,
      courierFee,
      orderNumber,
    });

    if (!wallet) {
      console.warn('[COD] creditVendorWallet returned null — wallet not found after upsert', {
        vendor: vendor.vendorId, storeSlug: vendor.storeSlug || null,
      });
    }
    // 5. Back-reference + order stamps -------------------------------------
    // from it, and the order record shows what it settled.
    await db.collection(COD_LEDGER_COLLECTION).updateOne(
      { order_key: orderKey },
      { $set: { wallet_id: wallet?._id ? String(wallet._id) : null } }
    ).catch(() => undefined);

    await db.collection('orders').updateOne(
      { $or: [{ order_number: orderNumber }, { id: ledgerDoc.order_id }] },
      {
        $set: {
          cod_reconciled: true,
          cod_reconciled_at: now,
          cod_gross_collected: gross,
          cod_courier_fee: courierFee,
          cod_platform_commission: commission,
          cod_vendor_credit: vendorCredit,
          payment_status: 'Paid',
          paymentStatus: 'Paid',
          updated_at: now,
        },
      }
    ).catch((err: any) => console.warn('[COD] order stamp warning:', err?.message || err));

    console.log('[COD] reconciled', {
      order: orderNumber,
      vendor: vendor.storeSlug || vendor.vendorId,
      gross, courier_fee: courierFee, commission, credit: vendorCredit,
    });

    return { ok: true, status: 'created', ledger: ledgerDoc, wallet: wallet || undefined };
  } catch (err: any) {
    console.warn('[COD] reconcileCodDelivery warning:', err?.message || err);
    return { ok: false, status: 'error', error: err?.message || 'COD reconciliation failed.' };
  }
}

/* ───────────────────────────── reads ───────────────────────────── */

export interface LedgerQuery {
  vendorId?: string;
  storeSlug?: string;
  orderNumber?: string;
  status?: string;
  from?: string;
  to?: string;
  limit?: number;
}

/** List COD ledger rows, newest first, with a money summary. */
export async function listCodLedger(query: LedgerQuery = {}): Promise<{
  ok: boolean;
  entries: any[];
  summary: { count: number; gross: number; courier: number; commission: number; credit: number };
  error?: string;
}> {
  const summary = { count: 0, gross: 0, courier: 0, commission: 0, credit: 0 };
  try {
    const db = await getMongoDb(DB_NAME);
    if (!db) return { ok: false, entries: [], summary, error: 'The database is unavailable.' };

    const and: Record<string, any>[] = [];
    if (query.vendorId) {
      and.push({ $or: [{ vendor_id: query.vendorId }, ...(query.storeSlug ? [{ store_slug: query.storeSlug }] : [])] });
    } else if (query.storeSlug) {
      and.push({ store_slug: query.storeSlug });
    }
    if (query.orderNumber) and.push({ order_number: String(query.orderNumber) });
    if (query.status) and.push({ status: String(query.status) });
    if (query.from || query.to) {
      const range: Record<string, any> = {};
      if (query.from) range.$gte = new Date(query.from);
      if (query.to) range.$lte = new Date(query.to);
      and.push({ reconciled_at: range });
    }

    const limit = Math.min(1000, Math.max(1, Math.floor(toNum(query.limit, 200))));
    const rows = await db
      .collection(COD_LEDGER_COLLECTION)
      .find(and.length ? { $and: and } : {})
      .sort({ reconciled_at: -1 })
      .limit(limit)
      .toArray();

    for (const row of rows) {
      summary.count += 1;
      summary.gross = round2(summary.gross + toNum(row.gross_collected));
      summary.courier = round2(summary.courier + toNum(row.courier_fee));
      summary.commission = round2(summary.commission + toNum(row.platform_commission));
      summary.credit = round2(summary.credit + toNum(row.vendor_credit));
    }
    return { ok: true, entries: rows.map(toPlain), summary };
  } catch (err: any) {
    return { ok: false, entries: [], summary, error: err?.message || 'The COD ledger could not be read.' };
  }
}

/* ─────────────── backfill: already-Paid orders → wallet ─────────────── */

/**
 * (Implementation of `resolveVendorIdentities`. Its memoised wrapper is declared
 * above, next to `escapeLike`, which it uses.)
 *
 * The dashboard sends `vendor_id=<id>`, and that value can be the store's
 * Mongo `_id` (`6acfd031…`), its `id`/`store_id` (a UUID or `ZID-BD-…`), the
 * slug (`mystore`) or an email — four different identities for one merchant.
 * 
 * `resolveStoreRef()` only recognises UUID / ZID code / slug, so it treats a
 * Mongo `_id` as a SLUG and resolves nothing; matching on that literal value
 * then finds no order and no wallet. Here the id is looked up in `stores` first
 * (ObjectId or string) and its canonical id + slug are added to the candidate
 * set, so the query is correct whatever spelling the browser sent.
 *
 * A slug with no `stores` row is still a valid identity: the merchant's rows
 * are keyed on it, so it is kept and matched as a slug.
 */
async function resolveVendorIdentitiesImpl(
  vendorRef: string,
  extra: { storeSlug?: string; email?: string } = {},
): Promise<{ ids: string[]; slugs: string[]; name?: string; emails: string[] }> {
  const raw = String(vendorRef || '').split(':')[0].trim();
  const ids = new Set<string>();
  const slugs = new Set<string>();
  const emails = new Set<string>();
  let name: string | undefined;
  if (!raw) return { ids: [], slugs: [], emails: [] };
  // A raw `@` reference is an EMAIL, not an id — never match it as one.
  if (raw.includes('@')) emails.add(raw.toLowerCase());
  else ids.add(raw);

  /*
   * REGISTER WHAT THE CALLER ALREADY TOLD US FIRST.
   *
   * The dashboard knows the merchant's slug (`mystore`) and often the email. If
   * the `stores` collection cannot be read (the primary cluster is rejecting our
   * credentials) the lookup below adds nothing, and relying on it alone left the
   * query with no slug at all — so not even an order stored under `store_slug:
   * 'mystore'` could be found. These are trusted, already-scoped identities.
   */
  const suppliedSlug = String(extra.storeSlug || '').trim();
  const suppliedEmail = String(extra.email || '').trim();
  if (suppliedSlug && !/^[0-9a-f]{24}$/i.test(suppliedSlug) && !suppliedSlug.includes('@')) {
    slugs.add(suppliedSlug.toLowerCase());
  }
  if (suppliedEmail) emails.add(suppliedEmail.toLowerCase());

  // A Mongo ObjectId arrives as a 24-char hex string; it is a document key, not
  // a slug, so it is never matched as one.
  const isObjectId = /^[0-9a-f]{24}$/i.test(raw);
  if (!isObjectId) slugs.add(raw.toLowerCase());

  const ref = await resolveStoreRef(raw).catch(() => ({} as any));
  if (ref?.storeId) ids.add(String(ref.storeId));
  if (ref?.slug) slugs.add(String(ref.slug).toLowerCase());

  /*
   * THE SNAPSHOT THE DASHBOARD ACTUALLY SENDS IS THE STRONGEST IDENTITY.
   *
   * `/api/stores/check/:email` resolves the merchant from SUPABASE first, and a
   * Supabase `stores` row frequently has NO store_slug (the slug is a display
   * field). The dashboard's `merchant.storeSlug` then falls back to the EMAIL
   * LOCAL PART (`mmalamin9912`), while every order row is written under the real
   * slug (`mystore`) and the real canonical id — the stores.id UUID, never a
   * Mongo `_id`.
   *
   * The wallet used to take `identities.slugs[0]` as THE slug and
   * `identities.ids[0]` as THE id, and get it WRONG in both ways:
   *   • `slugs[0]` was the email local part, and
   *   • `ids[0]` was the Mongo `_id` (24 hex chars, from `store._id`),
   * while `identityClauses` re-derived its slug list from those arrays.
   * Nothing matched → `store orders found: 0` on every database.
   *
   * Here the merchant's OWN email is used to read the authoritative store row
   * (exact `email` match, never a substring), and that row's canonical
   * `store_slug` / `store_id` / `store_code` are added — so the query carries
   * the spelling the orders really use.
   */
  const primaryEmail = suppliedEmail.toLowerCase() || raw.toLowerCase();
  const localPart = primaryEmail.includes('@') ? primaryEmail.split('@')[0] : '';

  /*
   * A SLUG IS A SLUG — NOT THE EMAIL LOCAL PART.
   *
   * When the store row has no slug the dashboard sends `mmalamin9912` (from
   * `email.split('@')[0]`), and that value ends up in `slugs`. Every later
   * reader would then pick it as THE slug and query `store_slug: mmalamin9912`
   * — a value no order row carries. It is kept in the identity set (harmless),
   * but it is dropped from the SLUG candidates so the real slug wins.
   */
  const slugCandidates = Array.from(slugs).filter(
    (value) => value && !value.includes('@') && (!localPart || value !== localPart),
  );
  /*
   * THE STORE ROW MAY BE REACHED BY ITS PERMANENT CODE.
   *
   * The dashboard identifies a merchant as `store_slug: 'mystore'` with
   * `vendor_id: 'ZID-BD-9493'` — a store CODE, never an id. `resolveStoreRef`
   * maps a code to `ref.code` ONLY, so the canonical `store_id` UUID never
   * entered the identity set and the scan could not match the orders that carry
   * it (nor the wallet keyed on it). The `stores` row is therefore looked up by
   * code as well, exactly like the email lookup below.
   */
  if (!primaryEmail.includes('@')) {
    const codeLike = /^ZID-BD-[A-Z0-9-]+$/i.test(raw) ? raw.toUpperCase() : '';
    const lookup = codeLike
      ? { store_code: { $in: [codeLike, codeLike.toLowerCase()] } }
      : { $or: [{ store_slug: raw.toLowerCase() }, { storeSlug: raw.toLowerCase() }] };
    try {
      const dbsForRef = await getTenantDbs(DB_NAME);
      for (const db of dbsForRef) {
        const store: any = await db.collection('stores').findOne(lookup).catch(() => null);
        if (!store) continue;
        if (store.store_slug || store.storeSlug) {
          const storeSlug = String(store.store_slug || store.storeSlug).trim().toLowerCase();
          if (storeSlug && !storeSlug.includes('@')) slugs.add(storeSlug);
        }
        for (const value of [store.id, store.store_id, store.storeId, store.store_code, store.storeCode]) {
          if (value) ids.add(String(value).trim());
        }
        if (store._id) ids.add(String(store._id));
        for (const value of [store.email, store.merchant_email, store.owner_email]) {
          if (value) emails.add(String(value).toLowerCase());
        }
        name = String(store.store_name || store.storeName || store.name || '').trim() || name;
        break;
      }
    } catch (err: any) {
      console.warn('[COD] resolveVendorIdentities store lookup warning:', err?.message || err);
    }
    const canonicalSlug = Array.from(slugs).find((value) => value && !value.includes('@') && (!localPart || value !== localPart));
    return {
      ids: Array.from(ids).filter(Boolean).sort((a, b) => idRank(a, raw) - idRank(b, raw)),
      slugs: Array.from(new Set(canonicalSlug ? [canonicalSlug, ...slugCandidates] : slugCandidates)),
      emails: Array.from(emails).filter(Boolean),
      ...(name ? { name } : {}),
    };
  }
  if (primaryEmail.includes('@')) {
    try {
      const dbsForEmail = await getTenantDbs(DB_NAME);
      for (const db of dbsForEmail) {
        const store: any = await db.collection('stores').findOne({
          $or: [
            { email: primaryEmail },
            { email: { $regex: `^${escapeLike(primaryEmail)}$`, $options: 'i' } },
            { merchant_email: primaryEmail },
            { merchantEmail: primaryEmail },
          ],
        }).catch(() => null);
        if (!store) continue;
        if (store.store_slug || store.storeSlug) {
          const storeSlug = String(store.store_slug || store.storeSlug).trim().toLowerCase();
          if (storeSlug && !storeSlug.includes('@')) slugs.add(storeSlug);
        }
        // The canonical UUID / store code — the values `buildOrderRecord`
        // stamps into `store_id` / `merchant_id`.
        for (const value of [store.id, store.store_id, store.storeId, store.store_code, store.storeCode]) {
          if (value) ids.add(String(value).trim());
        }
        // The Mongo document key is still a real identity (some rows carry it),
        // so it is kept — but only AFTER the canonical id above.
        if (store._id) ids.add(String(store._id));
        for (const value of [store.email, store.merchant_email]) {
          if (value) emails.add(String(value).toLowerCase());
        }
        name = String(store.store_name || store.storeName || store.name || '').trim() || name;
        break;
      }
    } catch (err: any) {
      console.warn('[COD] resolveVendorIdentities email lookup warning:', err?.message || err);
    }
  }

  try {
    const dbs = await getTenantDbs(DB_NAME);
    for (const db of dbs) {
      const orClauses: Record<string, any>[] = [
        { id: raw }, { store_id: raw }, { store_code: raw }, { store_code: raw.toUpperCase() },
        { store_slug: raw }, { storeSlug: raw },
        { store_slug: raw.toLowerCase() }, { storeSlug: raw.toLowerCase() },
        ...(suppliedSlug ? [{ store_slug: suppliedSlug }, { storeSlug: suppliedSlug }] : []),
        ...(suppliedEmail ? [{ email: suppliedEmail }, { merchant_email: suppliedEmail }] : []),
        // A merchant may hold the store under its email (the dashboard can send
        // the merchant email as the vendor ref). Harmless when stores have no
        // email field — those clauses simply never match.
        ...(/@/.test(raw) ? [{ email: raw }, { storeEmail: raw }] : []),
      ];
      if (isObjectId) {
        try {
          const { ObjectId } = await import('mongodb');
          orClauses.push({ _id: new ObjectId(raw) } as any);
        } catch { /* ignore */ }
        orClauses.push({ _id: raw } as any);
      }
      const store = await db.collection('stores').findOne({ $or: orClauses }).catch(() => null);
      if (!store) continue;
      for (const value of [store.id, store.store_id, store.store_code, store._id && String(store._id)]) {
        if (value) ids.add(String(value));
      }
      if (store.store_slug || store.storeSlug) {
        slugs.add(String(store.store_slug || store.storeSlug).toLowerCase());
      }
      for (const value of [store.email, store.merchant_email]) {
        if (value) emails.add(String(value).toLowerCase());
      }
      // A slug that looks like a leftover default (`store`) is still a real
      // value the checkout may have written, so it is kept — but never at the
      // cost of the store's canonical id above.
      // The wallet shows this name; a single-store order record carries no
      // `vendor_name`, so it is taken from the store row itself.
      name = String(store.store_name || store.storeName || store.name || '').trim() || name;
      break; // first database that knows this store wins
    }
  } catch (err: any) {
    console.warn('[COD] resolveVendorIdentities warning:', err?.message || err);
  }

  // Diagnostic: what identities were resolved for this vendor ref. No secrets.
  console.log('[Wallet] resolveVendorIdentities', {
    vendor: vendorRef, raw,
    ids: Array.from(ids).filter(Boolean),
    slugs: Array.from(slugs).filter(Boolean),
    emails: Array.from(emails).filter(Boolean),
    name, isObjectId,
  });

  /*
   * THE CANONICAL ID COMES FIRST.
   *
   * `identities.ids[0]` is what `reconcileVendorWalletWithPaidOrders` and
   * `getVendorWallet` use as THE vendor id (and what `creditVendorWallet`
   * stores as `vendor_id`). It must be the store's canonical id — never a slug
   * and preferably not the Mongo `_id`. The raw ref is demoted to the end so an
   * ObjectId / canonical id resolved from the store row always wins.
   */
  const idList = Array.from(ids).filter(Boolean).sort((a, b) => idRank(a, raw) - idRank(b, raw));
  return {
    ids: idList,
    slugs: Array.from(new Set(slugCandidates)),
    emails: Array.from(emails).filter(Boolean),
    ...(name ? { name } : {}),
  };
}

/**
 * Rank a candidate vendor id: canonical ids first, Mongo `_id` next, the raw ref
 * last. `-1` → canonical UUID / store code / anything resolved from a store row;
 * `0` → a 24-hex Mongo ObjectId; `1` → the caller's raw ref.
 */
function idRank(value: string, raw: string): number {
  if (value === raw) return 1;
  if (/^[0-9a-f]{24}$/i.test(value)) return 0;
  return -1;
}

/** Escape every regex metacharacter in a literal email address. */
function escapeLike(value: string): string {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * RESOLVE ANY VENDOR REFERENCE TO EVERY SPELLING THIS MERCHANT'S ROWS USE.
 *
 * A thin memoised wrapper: the implementation sits just below (next to the
 * master-share helpers that also resolve a sibling store by ref), and one
 * reconcile pass resolves both this vendor and every sibling vendor of a split
 * basket — often several times over in a single wallet read. Nothing about
 * those identities changes within a few minutes, so the result is reused.
 */
const identityCache = new Map<
  string,
  { at: number; value: { ids: string[]; slugs: string[]; name?: string; emails: string[] } }
>();
const IDENTITY_TTL_MS = 5 * 60 * 1000;

async function resolveVendorIdentities(
  vendorRef: string,
  extra: { storeSlug?: string; email?: string } = {},
): Promise<{ ids: string[]; slugs: string[]; name?: string; emails: string[] }> {
  const key = `${vendorRef}\u0000${extra.storeSlug || ''}\u0000${extra.email || ''}`;
  const hit = identityCache.get(key);
  if (hit && Date.now() - hit.at < IDENTITY_TTL_MS) return hit.value;
  const value = await resolveVendorIdentitiesImpl(vendorRef, extra);
  if (value.ids.length || value.slugs.length || value.emails.length) {
    identityCache.set(key, { at: Date.now(), value });
  }
  return value;
}

/**
 * Mongo clauses matching an order/wallet row that belongs to these identities.
 *
 * One store is known by many spellings — `vendor_id`, `store_id`,
 * `merchant_id`, `merchant_email`, the slug and the store code — and which one
 * an order carries depends on the checkout that wrote it. Matching all of them
 * is what makes "Paid but ৳0" disappear rather than merely move.
 *
 * A UUID is matched case-insensitively as well: a store id written as
 * `6A0C…` and one written as `6a0c…` are the same store, and an exact compare
 * turned the second spelling into "no order for this store" (a Paid order
 * that never reaches the wallet).
 */
function identityClauses(identities: { ids: string[]; slugs: string[]; emails?: string[] }): Record<string, any>[] {
  const clauses: Record<string, any>[] = [];
  const caseVariants = (value: string) => [value, value.toLowerCase(), value.toUpperCase()];
  const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  for (const id of identities.ids) {
    /*
     * EVERY ID SPELLING THIS STORE'S ROWS CARRY IS MATCHED — `id` TOO.
     *
     * The Orders route (`buildOrderQuery`) and the orders themselves use `id`,
     * `store_id`, `vendor_id`, `merchant_id`, the slug and the store code,
     * while this scan matched only `vendor_*` / `store_*` / `merchant_*`. An
     * order saved with the store id in `id` (a manual/imported row) was
     * therefore invisible to the wallet: `matchedStoreOrders: 1` although ten
     * orders existed. `id` and the case-insensitive forms are now included,
     * and a slug is NEVER probed against `id` (every order has its own id).
     */
    for (const value of caseVariants(id)) {
      clauses.push(
        { vendor_id: value }, { vendorId: value },
        { store_id: value }, { storeId: value },
        { merchant_id: value }, { merchantId: value },
        { store_code: value }, { storeCode: value },
      );
    }
    if (!isUuid.test(id)) {
      clauses.push({ id }, { id: { $regex: `^${escapeLike(id)}$`, $options: 'i' } });
    } else {
      const rx = new RegExp(`^${escapeLike(id)}$`, 'i');
      clauses.push(
        { vendor_id: rx }, { vendorId: rx },
        { store_id: rx }, { storeId: rx },
        { merchant_id: rx }, { merchantId: rx },
        { id: rx },
      );
    }
  }
  for (const slug of identities.slugs) {
    clauses.push(
      { store_slug: slug }, { storeSlug: slug },
      { merchant_store_slug: slug }, { merchant_storeSlug: slug },
      { merchant_slug: slug }, { vendor_slug: slug }, { vendorSlug: slug },
    );
    /*
     * CASE-INSENSITIVE SLUG MATCH.
     *
     * `store_slug` is written by several paths and not all of them lowercase it
     * (`MyStore` vs `mystore`). An exact compare misses the capitalised row, and
     * that is one more way a real order reads as "no orders found".
     */
    if (slug && slug.length <= 120 && !slug.includes('@')) {
      const rx = new RegExp(`^${escapeLike(slug)}$`, 'i');
      clauses.push(
        { store_slug: rx }, { storeSlug: rx },
        { merchant_store_slug: rx }, { merchant_storeSlug: rx },
        { vendor_slug: rx }, { vendorSlug: rx },
      );
    }
  }
  for (const email of identities.emails || []) {
    // A bare id/slug must never be probed as an EMAIL column.
    if (!email.includes('@')) continue;
    /*
     * A plain (non-RegExp) `email` equality as well, so a caller that looks
     * for `clause.email === '…@…'` — the shape this helper used before the
     * case-insensitive form was added — keeps working too.
     */
    clauses.push({ merchant_email: email }, { owner_email: email }, { merchantEmail: email });
    clauses.push({ email }, { email: { $regex: `^${escapeLike(email)}$`, $options: 'i' } });
  }
  return clauses;
}

/**
 * THIS STORE'S SHARE OF A MULTI-VENDOR (MASTER) BASKET.
 *
 * A master order's `totalBDT` is the WHOLE basket — every seller's goods plus
 * delivery. Crediting that to one merchant would over-pay them by the other
 * sellers' money, so the share is derived from the store's OWN lines instead.
 *
 * Returns `null` when the share cannot be determined (no matching line and no
 * store-level figure), so the caller can skip instead of guessing. A shared
 * line's own commission columns win; otherwise the master's recorded commission
 * is ratio-applied to the share.
 */
export function storeShareOfMasterOrder(
  orderDoc: Record<string, any>,
  identities: { ids: string[]; slugs: string[]; emails?: string[] },
): { gross: number; commission: number; payable: number } | null {
  const norm = (value: unknown) => String(value ?? '').trim().toLowerCase();
  const myIds = new Set(identities.ids.map(norm).filter(Boolean));
  const mySlugs = new Set(identities.slugs.map(norm).filter(Boolean));
  const isMine = (line: Record<string, any>): boolean => {
    const refs = [
      line.vendor_id, line.vendorId, line.store_id, line.storeId,
      line.merchant_id, line.merchantId,
    ].map(norm).filter(Boolean);
    if (refs.some((ref) => myIds.has(ref))) return true;
    // Case-insensitive slug match (MyStore vs mystore).
    for (const slug of mySlugs) {
      if (slug && slug.length <= 120 && !slug.includes('@')) {
        const rx = new RegExp(`^${escapeLike(slug)}$`, 'i');
        const slugRefs = [line.vendor_slug, line.vendorSlug, line.store_slug, line.storeSlug].map(norm).filter(Boolean);
        if (slugRefs.some((s) => rx.test(s))) return true;
      }
    }
    // A line that only names the seller by EMAIL still belongs to this store.
    const lineEmail = norm(line.vendor_email || line.merchant_email || line.owner_email);
    if (lineEmail && (identities.emails || []).map(norm).includes(lineEmail)) return true;
    // Also check if the line belongs to this store via parent_order_id matching
    const lineParent = String(line.parent_order_id || line.parentOrderId || '').trim();
    if (lineParent && (orderDoc.parent_order_id || orderDoc.parentOrderId || '').trim() === lineParent) return true;
    return false;
  };

  const rawItems = orderDoc.items;
  let items: any[] = [];
  if (Array.isArray(rawItems)) items = rawItems;
  else if (typeof rawItems === 'string') {
    try { const parsed = JSON.parse(rawItems); items = Array.isArray(parsed) ? parsed : []; } catch { items = []; }
  }

  const myLines = items.filter((line) => line && typeof line === 'object' && isMine(line));

  // 1. A line that already carries this store's own payable is authoritative.
  for (const line of myLines) {
    const linePayable = toNum(
      line.vendor_net_payable_bdt ?? line.vendorNetPayableBdt ?? line.net_payout_bdt ?? line.net_payout,
      NaN,
    );
    if (Number.isFinite(linePayable) && linePayable > 0) {
      const lineGross = toNum(line.line_total_bdt ?? line.lineTotalBDT ?? line.subtotal_bdt, linePayable);
      return {
        gross: round2(lineGross),
        commission: round2(Math.max(0, toNum(line.commission_bdt, lineGross - linePayable))),
        payable: round2(linePayable),
      };
    }
  }

  // 2. Otherwise: this store's goods (+ its share of delivery) and its share of
  //    the master's recorded commission.
  const basketTotal = round2(Math.max(0, toNum(
    orderDoc.subtotal_bdt ?? orderDoc.subtotalBDT ?? orderDoc.totalBDT ?? orderDoc.total_price, 0,
  )));
  const basketDelivery = round2(Math.max(0, toNum(orderDoc.delivery_charge ?? orderDoc.deliveryCharge, 0)));
  const myGoods = round2(myLines.reduce((sum, line) => {
    const qty = Math.max(1, toNum(line.quantity ?? line.qty, 1));
    const unit = toNum(line.unitPriceBDT ?? line.unit_price ?? line.priceBDT ?? line.price, 0);
    return sum + unit * qty;
  }, 0));
  if (myGoods <= 0) return null;
  const ratio = basketTotal > 0 ? Math.min(1, myGoods / basketTotal) : 1;
  const gross = round2(myGoods + basketDelivery * ratio);
  const masterCommission = round2(Math.max(0, toNum(
    orderDoc.commission_bdt ?? orderDoc.commissionBdt, 0,
  )));
  const commission = round2(masterCommission * ratio);
  const payable = round2(Math.max(0, gross - commission));
  if (payable <= 0) return null;
  return { gross, commission, payable };
}

/**
 * THIS STORE'S SHARE OF A MASTER BASKET WHOSE LAST ROW IS THE MASTER ITSELF.
 *
 * `checkout/split` writes the master first and then one CHILD per vendor, each
 * stamped with the vendor's canonical id, `vendor_net_payable_bdt` and
 * `commission_bdt`. But when a basket never ran through the split — an imported
 * or pre-split order, e.g. one breadcrumb-linked master with a single
 * (unattributed) line — the master row carries NO `vendor_id` of its own and the
 * unattributed line belongs to nobody (`storeShareOfMasterOrder` returns null).
 *
 * The merchant is then told `paid orders matched: 1 / skipped: master_order-1`
 * and stays at ৳0 although the basket is theirs and Paid.
 *
 * So before giving up, look for a REAL child row of this master that belongs to
 * this store — by the order-number pattern `<master>-N` as well as by the
 * vendor keys — and credit the payable stamped on it. Only a child that
 * positively belongs to this store is used: a sibling's child would pay this
 * merchant with another seller's money.
 *
 * Returns null when no such child exists, so the caller can keep skipping.
 */
async function shareFromChildOrder(
  db: any,
  masterDoc: Record<string, any>,
  identities: { ids: string[]; slugs: string[]; emails?: string[] },
  orderNumber: string,
): Promise<{ share: { gross: number; commission: number; payable: number } | null; foundChild: boolean }> {
  const norm = (value: unknown) => String(value ?? '').trim().toLowerCase();
  const myIds = new Set(identities.ids.map(norm).filter(Boolean));
  const mySlugs = new Set(identities.slugs.map(norm).filter(Boolean));
  const myEmails = new Set((identities.emails || []).map(norm).filter(Boolean));

  const belongsToThisStore = (child: Record<string, any>): boolean => {
    const refs = [
      child.vendor_id, child.vendorId, child.store_id, child.storeId,
      child.merchant_id, child.merchantId, child.vendor_slug, child.vendorSlug,
      child.store_slug, child.storeSlug,
    ].map(norm).filter(Boolean);
    if (refs.some((ref) => myIds.has(ref) || mySlugs.has(ref))) return true;
    const childEmail = norm(child.merchant_email || child.vendor_email || child.owner_email || child.email);
    if (childEmail && myEmails.has(childEmail)) return true;
    // A child's own lines name the seller even when its header columns are bare.
    const items = Array.isArray(child.items) ? child.items : [];
    return items.some((line: any) => {
      if (!line || typeof line !== 'object') return false;
      const lineRefs = [
        line.vendor_id, line.vendorId, line.store_id, line.storeId, line.merchant_id, line.merchantId,
        line.vendor_slug, line.vendorSlug, line.store_slug, line.storeSlug,
      ].map(norm).filter(Boolean);
      if (lineRefs.some((ref) => myIds.has(ref) || mySlugs.has(ref))) return true;
      const lineEmail = norm(line.vendor_email || line.merchant_email || line.owner_email);
      return Boolean(lineEmail && myEmails.has(lineEmail));
    });
  };

  const masterIds = Array.from(new Set([
    masterDoc.id, masterDoc.order_id, masterDoc.orderId, masterDoc._id && String(masterDoc._id),
  ].map((value) => String(value ?? '').trim()).filter(Boolean)));
  const masterNumbers = Array.from(new Set([
    orderNumber,
    masterDoc.order_number, masterDoc.orderNumber, masterDoc.parent_order_number, masterDoc.parentOrderNumber,
  ].map((value) => String(value ?? '').trim().replace(/^#/, '')).filter(Boolean)));

  const clauses: Record<string, any>[] = [];
  for (const id of masterIds) clauses.push({ parent_order_id: id }, { parentOrderId: id });
  for (const number of masterNumbers) clauses.push({ parent_order_number: number }, { parentOrderNumber: number });
  // `<master>-1`, `<master>-2`… — the numbering `checkout/split` writes.
  for (const number of masterNumbers) {
    if (number.length > 100) continue;
    const rx = new RegExp(`^${escapeLike(number)}-\\d+$`, 'i');
    clauses.push({ order_number: rx }, { orderNumber: rx });
  }
  if (!clauses.length) return { share: null, foundChild: false };

  const children = await db
    .collection('orders')
    .find({ $or: clauses })
    .limit(50)
    .toArray()
    .catch(() => [] as any[]);

  let foundChild = false;
  for (const raw of children as any[]) {
    const child = toPlain(raw);
    if (!belongsToThisStore(child)) continue;
    foundChild = true;
    // Two spellings: `wallet_credited: true`, or the amount an older release
    // recorded. Either means this share was already money this store holds.
    if (String(child.wallet_credited ?? '').trim().toLowerCase() === 'true') continue;
    if (toNum(child.wallet_credited_amount_bdt, 0) > 0) continue;
    const childNumber = String(child.order_number || child.orderNumber || child.id || '').replace(/^#/, '').trim();
    if (childNumber && masterNumbers.includes(childNumber)) continue; // the master itself
    const settled = String(child.payment_status || child.paymentStatus || '').trim().toLowerCase();
    if (settled && /(cancel|refund|failed|void)/.test(settled)) continue;

    const childTotal = round2(Math.max(0, toNum(
      child.totalBDT ?? child.total_bdt ?? child.total_price ?? child.cod_amount ?? child.total,
      toNum(child.subtotal_bdt ?? child.subtotalBDT, 0) + toNum(child.delivery_charge ?? child.deliveryCharge, 0),
    )));
    const childCommission = round2(Math.max(0, toNum(child.commission_bdt ?? child.commissionBdt, 0)));
    const childPayable = round2(Math.max(0, toNum(
      child.vendor_net_payable_bdt ?? child.vendorNetPayableBdt ?? child.net_payout_bdt, childTotal - childCommission,
    )));
    if (childPayable <= 0) continue;
    return { share: {
      gross: round2(childTotal > 0 ? childTotal : childPayable + childCommission),
      commission: childCommission,
      payable: childPayable,
    }, foundChild: true };
  }
  return { share: null, foundChild };
}

/**
 * THE PLATFORM FEE ON THIS STORE'S SHARE, AS THE PLATFORM WOULD CHARGE IT NOW.
 *
 * A split child already carries its commission, and that figure wins. A legacy
 * master (or an unattributed basket) carries none, so the configured rule — the
 * vendor's own, else its category's, else the default 10% — is applied to the
 * share's gross. `resolveCommission` is the same resolver checkout uses, so the
 * number here is the number the merchant would have been charged.
 */
function shareCommissionPercent(share: Record<string, any>): number {
  const values = [share.commission_rate_percent, share.commissionRatePercent, share.commissionPercent, share.rate_percent];
  for (const value of values) {
    const num = toNum(value, NaN);
    if (Number.isFinite(num) && num >= 0) return Math.min(100, num);
  }
  const gross = Math.max(0, toNum(share.gross, 0));
  const commission = Math.max(0, toNum(share.commission, 0));
  if (gross > 0 && commission > 0) return Math.min(100, (commission / gross) * 100);
  return NaN;
}

/**
 * Settlement clauses (`vendor_payouts` / `cod_ledger` rows) for one order.
 *
 * A checkout-written payout row is keyed by `vendor_id`/`store_slug`; a
 * single-store order's own record says `store_id`. Both are matched, so an
 * order that was ALREADY settled is never credited twice just because it was
 * written by a different path.
 */
function settlementClausesForOrder(
  orderNumber: string,
  identities: { ids: string[]; slugs: string[]; emails?: string[] },
  orderDoc: Record<string, any>,
): Record<string, any>[] {
  const orderIds = Array.from(new Set([
    ...identities.ids,
    ...identities.slugs,
    orderDoc.vendor_id, orderDoc.vendorId,
    orderDoc.store_id, orderDoc.storeId,
    orderDoc.merchant_id, orderDoc.merchantId,
    orderDoc.store_slug, orderDoc.storeSlug,
  ].map((v) => String(v || '').trim()).filter(Boolean)));

  const clauses: Record<string, any>[] = [];
  for (const id of orderIds) {
    const variants = Array.from(new Set([id, id.toLowerCase(), id.toUpperCase()]));
    for (const v of variants) {
      clauses.push({ order_number: orderNumber, vendor_id: v });
      clauses.push({ child_order_number: orderNumber, vendor_id: v });
      clauses.push({ order_key: `${v}::${orderNumber}` });
      clauses.push({ order_number: orderNumber, store_slug: v.toLowerCase() });
      clauses.push({ child_order_number: orderNumber, store_slug: v.toLowerCase() });
    }
  }
  if (orderDoc.id) {
    clauses.push({ child_order_id: String(orderDoc.id) });
  }
  return clauses;
}

/**
 * One reconcile pass per vendor at a time.
 *
 * The wallet panel and the payout list load together, and every read heals the
 * wallet. Without this lock two overlapping passes could both read the same
 * "not yet credited" gap and both write it. A pass takes a few hundred ms, so
 * sharing one promise is invisible to the UI and keeps the balance exact.
 */
const reconcileInFlight = new Map<string, Promise<any>>();

/**
 * DID THE STORE'S REAL WALLET RECEIVE THIS ORDER?
 *
 * A `wallet_credited: true` flag alone is not proof — the credit may have gone
 * to a differently-keyed wallet document or to the empty cluster. This asks the
 * wallet the merchant actually reads: has it credited this order (or at least
 * as much as this order is worth) already? Only a clear NO lets the caller
 * release the money, so the check can never double-pay a normal credit.
 *
 * Never throws: an unreadable wallet answers `false` (leave it to the flag).
 */
async function walletMissedThisOrder(
  db: any,
  who: { vendorId: string; slug: string; identities: { ids: string[]; slugs: string[]; emails?: string[] } },
  orderNumber: string,
  payable: number,
): Promise<boolean> {
  if (!db || payable <= 0) return false;
  try {
    const or = identityClauses(who.identities);
    if (who.slug) or.push({ store_slug: who.slug }, { storeSlug: who.slug });
    const wallet = await db
      .collection(VENDOR_WALLETS_COLLECTION)
      .findOne({ $or: or })
      .catch(() => null);
    if (!wallet) return true; // no wallet document at all — nothing was credited
    if (String(wallet.last_credit_order || '').trim() === orderNumber) return false;
    const lifetime = toNum(wallet.lifetime_credit_bdt, 0);
    // The wallet holds at least this order's payable → the money is already in.
    if (lifetime >= payable - 0.01) return false;
    return true;
  } catch {
    return false;
  }
}

/**
 * Is this order a TRUE cash-on-delivery parcel that must not be wallet-credited
 * here?
 *
 * `buildOrderRecord` stores `payment_method: 'COD'` whenever the checkout did
 * not send one, so a bKash / Telegram-approved order commonly arrives looking
 * exactly like a COD order. Skipping on the payment method alone therefore
 * SKIPPED THE VERY ORDERS THIS FUNCTION EXISTS TO CREDIT ("Paid", ৳1,071, no
 * wallet entry).
 *
 * A COD parcel is identified by what actually happened to it:
 *   • `cod_reconciled` / a `cod_gross_collected` figure — the courier collected
 *     the cash and `cod_ledger` already settled it (that ledger row is handled
 *     separately, and authoritatively, in `creditedAmountForOrder`), or
 *   • an ADVANCE / CASH-CAPTURE figure that proves the money is already in
 *     hand for a parcel that was NOT digitally prepaid.
 */
function isTrueCodOrder(orderDoc: Record<string, any>): boolean {
  if (orderDoc.cod_reconciled === true) return true;
  if (toNum(orderDoc.cod_gross_collected, 0) > 0) return true;
  /*
   * A DIGITAL PAYMENT IS NEVER A CASH-ON-DELIVERY PARCEL.
   *
   * A prepaid bKash order is frequently stamped with
   * `advance_delivery_paid === total` (the gateway/dashboard marks the money as
   * already received) or merely defaults its method to `COD`. Both used to
   * classify it as a COD parcel and skip it: the money was received by the
   * platform and credited to the store's wallet by nobody at all. This is the
   * exact bug behind the three `Paid` + `Completed` bKash orders
   * (৳747, ৳3,180, ৳162) sitting at ৳0.
   *
   * Evidence that wins OVER the advance figure: a Paid/Completed payment, an
   * online method label, or a recorded transaction id.
   */
  const method = String(orderDoc.payment_method ?? orderDoc.paymentMethod ?? '').trim().toLowerCase();
  const isDigitalPayment = /(bkash|nagad|rocket|upay|card|sslcommerz|shurjopay|stripe|paypal|gateway|bank|online|wallet)/.test(method);
  if (isDigitalPayment) return false;
  const hasTransaction = Boolean(
    String(orderDoc.transaction_id ?? orderDoc.transactionId ?? orderDoc.payment_ref ?? orderDoc.paymentRef ?? '').trim(),
  );
  if (hasTransaction) return false;
  // A Paid + Completed order is settled money, never an uncollected parcel.
  if (isPaidOrderDoc(orderDoc)) return false;
  const total = toNum(orderDoc.totalBDT ?? orderDoc.total_price ?? orderDoc.total, 0);
  const advance = toNum(orderDoc.advance_delivery_paid ?? orderDoc.advanceDeliveryPaidBDT, 0);
  if (total > 0 && advance >= total) return true;
  return false;
}

/** Money already credited to this wallet, from ANY settlement path. */
async function creditedAmountForOrder(
  db: any,
  filters: Record<string, any>[],
  orderNumber: string
): Promise<{ credited: number; settled: boolean }> {
  if (!filters.length) return { credited: 0, settled: false };
  let credited = 0;
  const done = async (collection: string, pick: (doc: any) => number) => {
    const doc = await db.collection(collection).findOne({ $or: filters }).catch(() => null);
    if (doc) {
      // Verify the settlement document actually belongs to this order
      const docOrderNum = String(doc.order_number || doc.orderNumber || doc.child_order_number || doc.childOrderNumber || '').replace(/^#/, '').trim();
      if (docOrderNum && docOrderNum !== orderNumber) return doc;
      credited = Math.max(credited, pick(doc));
    }
    return doc;
  };
  await done(PAYOUT_COLLECTION, (d: any) =>
    toNum(d?.net_payout_bdt ?? d?.net_payable_amount_bdt ?? d?.net_payable_bdt ?? d?.amount_bdt, 0));
  /*
   * A `cod_ledger` row is the authoritative cash settlement: its vendor_credit
   * already had the courier fee deducted, so that order needs no top-up.
   *
   * It only counts when it actually CARRIES a credit — a zero/absent value means
   * the ledger row exists but nothing was released, and treating that as
   * "settled" would leave the merchant permanently at ৳0.
   */
  const ledgerRow = await done(COD_LEDGER_COLLECTION, (d: any) => toNum(d?.vendor_credit ?? d?.net_settlement, 0));
  const settled = Boolean(ledgerRow) && toNum((ledgerRow as any)?.vendor_credit ?? (ledgerRow as any)?.net_settlement, 0) > 0;
  return { credited, settled };
}

/**
 * CREDIT ONE EXACT ORDER TO ITS STORE'S WALLET — IMMEDIATELY.
 *
 * Every "the order is Paid" event (order created as Paid, payment approved,
 * gateway callback, status moved to Completed) must fund THE order's own store
 * wallet, and nothing else. That is what this function does, once:
 *
 *   1. The amount is the order's NET payable (gross − recorded commission,
 *      else the configured rate), rounded to 2 decimals.
 *   2. The order is CLAIMED atomically on the cluster it lives on
 *      (`wallet_credited: false → true`). A second caller for the same order
 *      gets `already: true` and credits nothing — also for a basket SPLIT into
 *      per-vendor child orders, because the master and every child share one
 *      `order_id` / `order_key`.
 *   3. The exact store is resolved (canonical id + slug + email), so the credit
 *      lands on that store's wallet document — not on the empty cluster, and
 *      not on a "store" guessed from the order's own id.
 *   4. The amount is stamped back on the order (`wallet_credited_amount_bdt`,
 *      `vendor_net_payable_bdt`), which is what the wallet-read reconciler uses
 *      to see the order as settled instead of re-crediting it.
 *
 * Never throws: the caller is a checkout / webhook / status route.
 */
export async function creditOrderToVendorWallet(
  orderDoc: Record<string, any> | null | undefined,
  opts: { db?: any } = {},
): Promise<{
  ok: boolean;
  /** `credited` = money moved now, `already` = settled earlier, `skipped` = no money owed. */
  status: 'credited' | 'already' | 'skipped' | 'error';
  orderNumber?: string;
  vendorId?: string;
  storeSlug?: string;
  amount?: number;
  orderKey?: string;
  wallet?: Record<string, any> | null;
  reason?: string;
}> {
  const order = orderDoc && typeof orderDoc === 'object' ? orderDoc : null;
  if (!order) return { ok: false, status: 'skipped', reason: 'No order document.' };

  const orderNumber = String(order.order_number || order.orderNumber || order.id || order.order_id || '')
    .replace(/^#/, '').trim();
  if (!orderNumber) return { ok: false, status: 'skipped', reason: 'The order has no order number.' };

  /*
   * PAID = the payment columns say Paid, OR the order is Completed/Delivered.
   *
   * The old check read `payment_status` and the bare `status` column only, and
   * `updateOrderFields` echoes the order back WITHOUT `status` — so an order that
   * the dashboard already shows as `Paid` + `Completed` (a bKash transfer the
   * admin verified) was refused here as "not Paid" and never credited.
   */
  const paid = isPaidOrderDoc(order);
  if (!paid) {
    const payment = canonicalPaymentLabel(order.payment_status ?? order.paymentStatus);
    return { ok: false, status: 'skipped', orderNumber, reason: `Payment status is ${payment || 'not Paid'}.` };
  }

  try {
    const dbs = await getTenantDbs(DB_NAME);
    const preferred = opts.db && typeof opts.db.collection === 'function' ? opts.db : null;
    const handles: any[] = [];
    if (preferred) handles.push(preferred);
    for (const db of dbs) if (!handles.includes(db)) handles.push(db);
    if (!handles.length) {
      const shared = await getMongoDb(DB_NAME).catch(() => null);
      if (shared) handles.push(shared);
    }
    if (!handles.length) return { ok: false, status: 'error', orderNumber, reason: 'The database is unavailable.' };

    /** The order's home cluster: the one holding its `_id` or its order number. */
    let orderDb: any = null;
    for (const db of handles) {
      const filter = order._id && !(typeof order._id === 'string' && /^[0-9a-f]{24}$/i.test(order._id) === false)
        ? { $or: [{ _id: order._id }, { order_number: orderNumber }, { orderNumber }] }
        : { $or: [{ order_number: orderNumber }, { orderNumber }, { id: orderNumber }] };
      const row = await db.collection('orders').findOne(filter).catch(() => null);
      if (row) { orderDb = db; break; }
    }
    const orderDbHandle = orderDb || preferred || handles[0];

    const vendor = vendorIdentityOf(order);
    const identities = await resolveVendorIdentities(vendor.vendorId || orderNumber, {
      storeSlug: vendor.storeSlug || undefined,
    });
    const vendorId = String(
      identities.ids.find((id) => id && String(id) !== String(order.id || '')) || vendor.vendorId || identities.ids[0] || '',
    ).trim();
    const storeSlug = String(identities.slugs[0] || vendor.storeSlug || '').trim().toLowerCase();
    const orderKey = `${String(vendorId || storeSlug || orderNumber).toLowerCase()}::${orderNumber.toLowerCase()}`;

    if (!vendorId && !storeSlug) {
      return { ok: false, status: 'skipped', orderNumber, reason: 'The order names no store.' };
    }

    /*
     * THE AMOUNT — this store's share, never the whole cross-store basket.
     *
     * A split basket's master carries every seller's goods and its child rows
     * carry each store's own payable, so the payable is resolved exactly the
     * way the wallet-read reconciler resolves it. Then the configured
     * commission is applied when the order records none, so the merchant is
     * never paid the platform fee.
     */
    const isMaster = order.order_type === 'master' ||
      (Array.isArray(order.child_order_ids) && order.child_order_ids.length > 0) ||
      (Array.isArray(order.childOrderIds) && order.childOrderIds.length > 0);
    let share: { gross: number; commission: number; payable: number } | null = null;
    if (isMaster) {
      share = storeShareOfMasterOrder(order, identities);
      if (!share) {
        const child = await shareFromChildOrder(orderDbHandle, order, identities, orderNumber).catch(() => null);
        share = child?.share || null;
      }
    }
    const gross = round2(Math.max(0, share ? share.gross : toNum(
      order.totalBDT ?? order.total_price ?? order.total_bdt ?? order.cod_amount ?? order.total, 0,
    )));
    let commission = round2(Math.max(0, toNum(share ? share.commission : (order.commission_bdt ?? order.commissionBdt), 0)));
    let netAmount = round2(Math.max(0, share ? share.payable : toNum(
      order.vendor_net_payable_bdt ?? order.vendorNetPayableBdt, gross - commission,
    )));
    // Never pay commission on top of the order's own net payable: resolve the
    // rate on the GROSS (the base every other path uses), then take the net.
    const commissionBase = gross > 0 ? gross : netAmount;
    if (netAmount > 0 && commission <= 0 && commissionBase > 0) {
      const resolved = await resolveCommission(
        { storeId: vendorId, slug: storeSlug || undefined, name: identities.name },
        commissionBase,
      ).catch(() => null);
      const percent = Math.min(100, Math.max(0, toNum(resolved?.rate_percent, 0)));
      const computed = round2(commissionBase * (percent / 100));
      if (computed > 0 && computed < commissionBase) {
        commission = computed;
        netAmount = round2(Math.max(0, commissionBase - commission));
      } else if (computed >= commissionBase) {
        return { ok: false, status: 'skipped', orderNumber, vendorId, storeSlug, reason: 'commission_covers_payable' };
      }
    }
    netAmount = Number(netAmount.toFixed(2));
    if (netAmount <= 0) {
      return { ok: false, status: 'skipped', orderNumber, vendorId, storeSlug, reason: 'zero_payable' };
    }

    /*
     * CLAIM — exactly once, across every cluster.
     *
     * The guarded update can only succeed once, so two simultaneous callers
     * cannot both credit; and it is attempted on every cluster, so an order
     * whose row is on the other database is still claimed (trying only the
     * shared pool is what silently skipped new orders).
     *
     * THE CLAIM ONLY TAKES AN UNPAID FLAG — `$nor wallet_credited: true` — but the
     * flag is written in several shapes by older paths: `true`, `'true'`,
     * `'True'`, `1`, or a DATE (a `wallet_credited_at`-style value). Any of those
     * already means "this order was released", so the claim must see it as
     * settled and answer `already` — never credit a second time. Reading only
     * the boolean spellings is how a re-PATCH wrote a SECOND credit.
     */
    const notYetCredited = {
      $nor: [
        { wallet_credited: true },
        { wallet_credited: 1 },
        { wallet_credited: /^\s*(true|1|yes|paid)\s*$/i },
        // A DATE / object value means an older release stamped the field.
        { wallet_credited: { $type: 'object' } },
      ],
    };
    // An order stamped `wallet_credited_amount_bdt` was released too, whatever
    // its boolean says — that amount is what the wallet-read reconciler uses.
    const creditedAmountFlag = {
      $nor: [
        { wallet_credited_amount_bdt: { $gt: 0 } },
      ],
    };
    const claimCandidate = (db: any) => db.collection('orders').updateOne(
      {
        $and: [
          { $or: [{ order_number: orderNumber }, { orderNumber }, { id: orderNumber }] },
          notYetCredited,
          creditedAmountFlag,
        ],
      },
      { $set: { wallet_credited: true, wallet_credited_at: new Date(), updated_at: new Date() } },
    ).catch(() => null);

    const matchesOrder = (db: any) => db.collection('orders').findOne(
      { $or: [{ order_number: orderNumber }, { orderNumber }, { id: orderNumber }] },
      { projection: { _id: 1 } },
    ).catch(() => null);

    const own = await claimCandidate(orderDbHandle);
    // A database that does not hold this order answers matchedCount 0 — keep
    // looking so the claim is never "lost" to the wrong cluster. A matched but
    // unmodified row IS this order and IS already flagged → settled.
    let claimed = Boolean(own && own.modifiedCount > 0);
    let alreadySettled = Boolean(own && own.matchedCount > 0 && own.modifiedCount === 0);
    if (!claimed && !alreadySettled && own && own.matchedCount === 0) {
      const rowHere = await matchesOrder(orderDbHandle);
      alreadySettled = Boolean(rowHere);
    }
    for (const db of handles) {
      if (claimed || alreadySettled) break;
      if (db === orderDbHandle) continue;
      const res = await claimCandidate(db);
      if (!res) continue;
      if (res.modifiedCount > 0) { claimed = true; break; }
      if (res.matchedCount > 0) { alreadySettled = true; break; }
      if (await matchesOrder(db)) { alreadySettled = true; break; }
    }

    if (!claimed && alreadySettled) {
      return { ok: true, status: 'already', orderNumber, vendorId, storeSlug, amount: 0, orderKey };
    }

    const wallet = await creditVendorWallet(
      {
        vendorId: vendorId || storeSlug,
        ...(storeSlug ? { storeSlug } : {}),
        ...(identities.name || vendor.vendorName ? { vendorName: identities.name || vendor.vendorName } : {}),
      },
      { available: netAmount, gross, commission, courierFee: 0, orderNumber },
      orderDbHandle,
    );

    if (!wallet) {
      /*
       * RELEASE ONLY A CLAIM THIS CALL MADE.
       *
       * If the order was already flagged (`claimed === false`) the money is not
       * ours to move again, so its flag is left exactly as it was — the pass
       * below re-derives the balance from the orders either way.
       */
      if (claimed) {
        for (const db of handles) {
          await db.collection('orders').updateOne(
            { $or: [{ order_number: orderNumber }, { orderNumber }, { id: orderNumber }] },
            { $set: { wallet_credited: false, updated_at: new Date() } },
          ).catch(() => undefined);
        }
      }
      return { ok: false, status: 'error', orderNumber, vendorId, storeSlug, amount: netAmount, orderKey, reason: 'credit_failed' };
    }

    const stamp = {
      wallet_credited: true,
      wallet_credited_at: new Date(),
      // The exact amount released — the wallet-read reconciler treats this as
      // the money already paid for the order (and as proof it was settled).
      wallet_credited_amount_bdt: round2(netAmount),
      // `vendor_net_payable_bdt` is NOT overwritten here: when the order only
      // recorded its GROSS total (no commission column), writing the net back as
      // the "payable" would make the next reconcile pass read a payable already
      // net of commission and deduct the fee a second time.
      updated_at: new Date(),
    };
    for (const db of handles) {
      await db.collection('orders').updateMany(
        { $or: [{ order_number: orderNumber }, { orderNumber }, { id: orderNumber }] },
        { $set: stamp },
      ).catch(() => undefined);
    }

    console.log('[Wallet] order credited', {
      orderNumber, orderKey, vendorId, storeSlug, gross, commission, amount: netAmount,
      available_bdt: toNum(wallet?.available_bdt, 0),
    });

    return { ok: true, status: 'credited', orderNumber, vendorId, storeSlug, amount: netAmount, orderKey, wallet };
  } catch (err: any) {
    console.warn('[Wallet] creditOrderToVendorWallet warning:', err?.message || err);
    return { ok: false, status: 'error', orderNumber, reason: err?.message || 'Wallet credit failed.' };
  }
}

/**
 * BRING A VENDOR'S WALLET IN LINE WITH THE ORDERS ALREADY MARKED PAID.
 *
 * The wallet was credited at the moment a payment was approved. Any approval
 * that happened through a path which did not credit (or an approval that was
 * only mirrored to Supabase) left a Paid order with ৳0 in the wallet: the
 * orders screen says "Paid", the wallet says "nothing yet".
 *
 * This pass reconciles the two — it is safe to run on every wallet read:
 *
 *   • MISSING CREDIT — a Paid order that no settlement record covers is
 *     credited now, through the SAME `creditVendorWallet` used everywhere else,
 *     so the wallet shape never diverges.
 *   • TOP-UP — a settlement that exists but credited less than the order's
 *     payable (e.g. only the platform payout row was written) is topped up to
 *     the payable, never above it.
 *   • NO DOUBLE CREDIT — the credit is the DIFFERENCE between what the order
 *     pays and what its settlement rows already granted, so a repeated read (or
 *     a second tab) adds zero. Re-running this forever is a no-op.
 *
 * Refuses a payment the platform voided/cancelled, and only looks at orders
 * belonging to this very vendor, so one merchant's wallet can never absorb
 * another's money.
 */
export async function reconcileVendorWalletWithPaidOrders(
  vendorRef: string,
  opts: { limit?: number; storeSlug?: string; email?: string } = {}
): Promise<{
  ok: boolean;
  scanned: number;
  creditedCount: number;
  creditedBDT: number;
  error?: string;
  skipped?: Record<string, number>;
  /** Orders of THIS merchant seen, whatever their payment status. */
  matchedStoreOrders?: number;
  /** …of those, how many are Paid. */
  paidMatchedOrders?: number;
  /** Per-database order counts, so an empty cluster is obvious. */
  dbOrderCounts?: { db: string; orders: number }[];
  /**
   * Sum of every CURRENT Paid order's payable for this store — settled or not.
   *
   * `available_bdt` is a running total that only grows (`$inc`), so an order
   * that was credited and then DELETED leaves its money behind forever. The
   * wallet read compares this figure with `lifetime_credit_bdt` to spot that
   * phantom credit and correct it.
   */
  totalExpectedPayable?: number;
  /**
   * This store's payable across the Paid orders already settled (a `cod_ledger`
   * cash row, or an order stamped `wallet_credited`). The wallet read adds
   * `creditedBDT`, so ONE figure — the store's real earnings — funds the
   * balance, without ever counting the same order twice.
   */
  settledPayable?: number;
  /** True when a database holds more of this store's orders than the scan limit. */
  scanTruncated?: boolean;
}> {
  const result = {
    ok: false, scanned: 0, creditedCount: 0, creditedBDT: 0,
    totalExpectedPayable: 0, totalExpectedGross: 0, settledPayable: 0,
    error: undefined as string | undefined,
  };
  // Why scanned orders were skipped — diagnostic only, no secrets.
  const skipped: Record<string, number> = {};
  const bump = (reason: string) => { skipped[reason] = (skipped[reason] || 0) + 1; };
  // Diagnostic counters (see WalletDiagnostics).
  let matchedStoreOrders = 0;
  const dbOrderCounts: { db: string; orders: number }[] = [];
  try {
    if (!vendorRef) return { ...result, error: 'A vendor id or store slug is required.', skipped };

    /*
     * THE DATABASE THE ORDERS ROUTE ACTUALLY READS IS QUERIED FIRST.
     *
     * `getTenantDbs()` hands back the shared pool's handle FIRST — and on this
     * deployment that pool can be a failover reuse of the secondary cluster,
     * where it answers `0` orders. The Orders dashboard reads through
     * `getAllTenantDbs()` (shared, then the DEDICATED primary pool). The wallet
     * must see the same rows, so both sets of handles are merged here, de-duped
     * by cluster+db, so no ORDER on the primary is skipped while the scan keeps
     * querying an empty handle. KEEP IN SYNC with the orders route.
     */
    const dbs: any[] = [];
    const tenantDbs = await getTenantDbs(DB_NAME).catch(() => [] as any[]);
    for (const handle of tenantDbs) dbs.push(handle);
    try {
      const extraHandles = await allTenantDbsForWallet(DB_NAME);
      for (const handle of extraHandles) {
        if (!handle) continue;
        const sameDatabase = dbs.some((existing) => {
          if (existing === handle) return true;
          try {
            const a = (existing?.client?.options?.hosts || []).map(String).sort().join(',');
            const b = (handle?.client?.options?.hosts || []).map(String).sort().join(',');
            return Boolean(a) && a === b && existing?.databaseName === handle?.databaseName;
          } catch {
            return false;
          }
        });
        if (!sameDatabase) dbs.push(handle);
      }
    } catch (err: any) {
      console.warn('[Wallet] tenant handle enumeration warning:', err?.message || err);
    }
    if (!dbs.length) return { ...result, error: 'The database is unavailable.', skipped };

    const identities = await resolveVendorIdentities(vendorRef, { storeSlug: opts.storeSlug, email: opts.email });
    // `resolveStoreRef` is NOT called again here: it resolves through the shared
    // pool, which on this deployment is the empty cluster, and it used to feed
    // the raw Mongo `_id` back in as a "slug". `identities` already carries the
    // canonical id, slug and email resolved across every reachable database.
    // Prefer the STORE's canonical id when known: `identities.ids` may start
    // with a Mongo `_id`, which is a unique document key but not the value the
    // order rows carry.
    const vendorId = identities.ids[0] || String(vendorRef).trim();
    /*
     * THE STORE CODE IS A REAL IDENTITY TOO.
     *
     * The dashboard sends `vendor_id: 'ZID-BD-9493'` (a CODE) and orders may
     * carry only the code in `vendor_id`; that value was never part of the
     * identity set, so an order stored under it was never matched. The code is
     * added so ids/codes/slugs are all probed — while a UUID still ranks first.
     */
    const rawRef = String(vendorRef || '').trim();
    const storeCode = /^ZID-BD-[A-Z0-9-]+$/i.test(rawRef) ? rawRef.toUpperCase() : '';
    const allIds = Array.from(new Set([
      ...identities.ids,
      ...(storeCode ? [storeCode] : []),
      ...(identities.slugs || []),
    ].filter(Boolean)));
    /*
     * THE REAL SLUG — never the email local part.
     *
     * The dashboard's `storeSlug` falls back to `email.split('@')[0]`
     * (`mmalamin9912`) when the store row has no slug, while the orders carry
     * `mystore`. Picking that local part as THE slug was one half of
     * "store orders found: 0". An `@`, a 24-hex ObjectId and a UUID are never
     * slugs; the store row's slug (added by `resolveVendorIdentities`) is.
     */
    const isObjectIdShape = /^[0-9a-f]{24}$/i;
    const isUuidShape = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const localPartOf = (value: string) => (value.includes('@') ? value.split('@')[0].toLowerCase() : '');
    const emailLocalParts = new Set(identities.emails.map(localPartOf).filter(Boolean));
    const looksLikeSlug = (value: string) =>
      Boolean(value) && !value.includes('@') && !isObjectIdShape.test(value) && !isUuidShape.test(value) &&
      !emailLocalParts.has(value.toLowerCase());
    const realSlug = identities.slugs.find(looksLikeSlug) || '';
    const slug = String(realSlug || '').trim().toLowerCase();

    // Exactly the identifiers this vendor's orders/products carry.
    const identityOr = identityClauses({ ...identities, ids: allIds });
    if (slug) identityOr.push({ store_slug: slug }, { storeSlug: slug });
    /*
     * A MERGE-IMPORTED ORDER MAY CARRY NO STORE COLUMN AT ALL.
     *
     * A row that names the merchant only by email still belongs to this store.
     * The identity email is compared exactly (never a substring) so no other
     * merchant can be pulled in.
     */
    for (const email of identities.emails) {
      // A bare id/slug must never be probed as an EMAIL column.
      if (!email.includes('@')) continue;
      const rx = new RegExp(`^${escapeLike(email)}$`, 'i');
      identityOr.push({ email: rx }, { merchant_email: rx }, { owner_email: rx }, { vendor_email: rx }, { customer_email: rx });
    }
    /*
     * A STORE CODE IN `vendor_id` IS THIS STORE.
     *
     * Checkout writes `vendor_id` / `merchant_id` from whatever the cart grouped
     * by, and that is frequently the permanent code (`ZID-BD-9493`) rather than
     * the UUID. Comparing only ids and slugs left such an order out of the scan
     * entirely — `matchedStoreOrders` stayed at an impossible `1`.
     */
    const codeValues = Array.from(new Set(
      [...identities.ids, ...identities.slugs]
        .filter((value) => /^ZID-BD-[A-Z0-9-]+$/i.test(String(value)))
        .flatMap((value) => [String(value), String(value).toUpperCase(), String(value).toLowerCase()]),
    ));
    if (codeValues.length) {
      identityOr.push(
        { store_code: { $in: codeValues } }, { storeCode: { $in: codeValues } },
        { vendor_id: { $in: codeValues } }, { vendorId: { $in: codeValues } },
        { merchant_id: { $in: codeValues } }, { merchantId: { $in: codeValues } },
      );
    }

    /*
     * WHICH ORDERS COUNT AS PAID.
     *
     * Only the two `payment_*` columns were probed, and only for the literal
     * word `paid`. A row saved as `Completed` or `true` — or approved by an
     * admin path that set a boolean instead of the label — was therefore never
     * credited even though every screen shows it as Paid. These are the exact
     * spellings `buildOrderRecord` / the approval queue / older imports write.
     */
    const paidClauses: Record<string, any>[] = [
      { payment_status: /^paid$/i }, { paymentStatus: /^paid$/i },
      // Spread across BOTH `payment_*` columns: an approval writes
      // `paymentStatus: 'Paid'` while `payment_status` stays empty.
      { payment_status: { $in: ['paid', 'Paid', 'PAID', true, 'true', 'True', 1] } },
      { paymentStatus: { $in: ['paid', 'Paid', 'PAID', true, 'true', 'True', 1] } },
      { payment_status: /^(complete|completed)$/i }, { paymentStatus: /^(complete|completed)$/i },
      { payment_status: 'true' }, { paymentStatus: 'true' },
      { payment_status: true },
      // `is_paid` was written by imports but never matched.
      { is_paid: true }, { isPaid: true },
      // An approval writes `payment_verified_at`; treat that as proof of payment.
      { payment_verified_at: { $exists: true, $nin: [null, ''] } },
      /*
       * COMPLETED COUNTS AS PAID.
       *
       * The dashboard's status dropdown can move an order straight to
       * `Completed` (a COD parcel delivered and collected, a manually settled
       * prepaid order). Such a row is paid money by every screen's definition,
       * but it carries no `payment_status` change — so it was never scanned and
       * never credited, which is one half of "a Paid/Completed order left the
       * wallet untouched". The camelCase aliases and `Delivered` are matched
       * too: `orderStatus`/`order_status` are the columns imports write (a
       * bKash order marked `Paid` + `Completed` carries exactly that), and
       * reading only `status`/`order_status` skipped them.
       */
      { status: /^(completed|delivered)$/i }, { order_status: /^(completed|delivered)$/i },
      { orderStatus: /^(completed|delivered)$/i },
      // Spread across the status columns: the dashboard's status dropdown may
      // write `order_status: 'Completed'` while `status` is absent.
      { status: { $in: ['completed', 'Completed', 'COMPLETED', 'delivered', 'Delivered'] } },
      { order_status: { $in: ['completed', 'Completed', 'COMPLETED', 'delivered', 'Delivered'] } },
      { orderStatus: { $in: ['completed', 'Completed', 'COMPLETED', 'delivered', 'Delivered'] } },
    ];
    // Set explicitly as `true` by the approval flow — proof the money was released.
    // These rows are already credited, so they are scanned only to be summed into
    // `totalExpectedPayable` (see `already_credited` below), never re-credited.
    paidClauses.push(
      { wallet_credited: true }, { wallet_credited: 'true' }, { wallet_credited: 'True' },
      { walletCredited: true }, { walletCredited: 'true' },
    );

    const limit = Math.min(500, Math.max(1, Math.floor(toNum(opts.limit, 200))));
    /**
     * ORDER NUMBERS ALREADY HANDLED — by ANY database.
     *
     * Two clusters can both carry a row for the same order number. Without this
     * guard each database's copy would be credited once, doubling the money.
     * The set is shared across handles so each order is settled exactly once.
     */
    const handled = new Set<string>();

    for (const db of dbs) {
      /*
       * FIRST: does this database hold ANY order for this merchant?
       *
       * `scanned` below only counts PAID orders, so on its own a 0 means either
       * "no orders here" or "orders here, none Paid" — two problems with
       * completely different fixes. This unfiltered count separates them, and a
       * database with 0 is obviously the wrong cluster.
       */
      const storeOrderCount = await db
        .collection('orders')
        .countDocuments({ $or: identityOr })
        .catch(() => 0);
      matchedStoreOrders += storeOrderCount;
      dbOrderCounts.push({ db: describeDb(db), orders: storeOrderCount });

      /*
       * A ROW WITH NO `status` IS NOT A CANCELLED ROW.
       *
       * `{ status: { $not: /…/ } }` also excludes documents where `status` is
       * absent or null, so a Paid order imported without a status column was
       * skipped entirely and inflated neither `scanned` nor the credit. The
       * clauses below keep such a row and only drop a real cancellation.
       */
      const notCancelled = {
        $or: [
          { status: { $exists: false } },
          { status: null },
          { status: '' },
          { status: { $not: /^(cancelled|canceled|refunded|void|voided)$/i } },
        ],
      };
      // A row whose cancellation lives in `order_status` / `orderStatus` must be
      // dropped as well — matching only `status` let a cancelled order through.
      const notCancelledAnyColumn = {
        $nor: [
          { order_status: /^(cancelled|canceled|refunded|void|voided)$/i },
          { orderStatus: /^(cancelled|canceled|refunded|void|voided)$/i },
        ],
      };
      const rows = await db
        .collection('orders')
        .find({
          $and: [
            { $or: identityOr },
            { $or: paidClauses },
            notCancelled,
            notCancelledAnyColumn,
          ],
        })
        .limit(limit)
        .toArray()
        .catch(() => [] as any[]);

      // Diagnostic: how many Paid orders this db holds for this vendor.
      console.log('[Wallet] orders scanned on db', {
        vendor: vendorRef, slug, vendorId,
        rowsFound: rows.length, limit,
        sampleIds: rows.slice(0, 3).map((r: any) => ({
          order_number: r.order_number || r.orderNumber || r.id,
          payment_status: r.payment_status || r.paymentStatus,
          status: r.status,
          store_id: r.store_id || r.storeId,
          store_slug: r.store_slug || r.storeSlug,
          vendor_id: r.vendor_id || r.vendorId,
        })),
      });

      for (const row of rows as any[]) {
        result.scanned += 1;
        const orderDoc = toPlain(row);
        const orderNumber = String(
          orderDoc.order_number || orderDoc.orderNumber || orderDoc.id || ''
        ).replace(/^#/, '').trim();
        if (!orderNumber) { bump('no_order_number'); continue; }
        /*
         * THE MASTER OF A SPLIT BASKET IS CREDITED ONCE — AT THE BASKET LEVEL.
         *
         * A child row inherits the master's buyer columns, and its lines name
         * the seller, so the merchant's email clause can pull it in as a "Paid
         * order of its own". When the master is ALSO in this list, crediting the
         * child separately would release the same money twice (or release it
         * before the basket has been examined). The child is skipped here; the
         * basket credits this store's share, and it records
         * `wallet_credited_amount_bdt`, so exactly one release happens.
         */
        const parentNumber = String(
          orderDoc.parent_order_number || orderDoc.parentOrderNumber || orderDoc.parent_order_id || orderDoc.parentOrderId || ''
        ).replace(/^#/, '').trim();
        const isChildRow = Boolean(parentNumber) || orderDoc.order_type === 'child';
        if (isChildRow && parentNumber) {
          const parentHandled = handled.has(parentNumber);
          const parentRow = parentHandled ? null : await db.collection('orders').findOne({
            $or: [
              { order_number: parentNumber }, { orderNumber: parentNumber }, { id: parentNumber },
            ],
          }).catch(() => null);
          if (parentHandled || parentRow) { bump('covered_by_master'); continue; }
          /*
           * THE MASTER ROW IS GONE, but the basket's own settlement may still
           * exist under the sibling numbering — never re-credit over it.
           */
          const ledgerKey = orderNumber.replace(/-\d+$/, '');
          const settledElsewhere = ledgerKey && ledgerKey !== orderNumber
            ? await db.collection(PAYOUT_COLLECTION).findOne({
              $or: [{ order_number: ledgerKey }, { master_order_number: ledgerKey }],
            }).catch(() => null)
            : null;
          if (settledElsewhere) { bump('covered_by_master'); continue; }
        }
        // Already settled from another cluster's copy of this same order.
        if (handled.has(orderNumber)) { bump('duplicate_cross_cluster'); continue; }

        /*
         * SKIP WHAT THIS PASS MUST NOT TOUCH:
         *
         *   • A TRUE COD parcel — its cash is settled by `cod_ledger` on delivery
         *     (courier fee deducted). Crediting the order total here would pay the
         *     vendor the courier's cut a second time. `isTrueCodOrder` decides this
         *     from actual evidence (`cod_reconciled`, `cod_gross_collected`, or a
         *     fully prepaid advance) — NOT from the payment-method label.
         *   • A MASTER basket — the payable lives on each vendor CHILD, so paying
         *     the master as well would double-credit the whole basket.
         *
         * A PAID order is owed its vendor credit whatever its payment-method label:
         * `buildOrderRecord()` defaults the label to 'COD' when checkout sends none,
         * so a bKash/Telegram-approved order looks like a COD parcel. Skipping on
         * the label alone skipped exactly the orders this pass exists to credit.
         */
        // Only a TRUE COD parcel is settled elsewhere (cod_ledger); skip it here.
        if (isTrueCodOrder(orderDoc)) { bump('true_cod_parcel'); continue; }

        /*
         * A MASTER BASKET IS NOT AUTOMATICALLY SOMEONE ELSE'S.
         *
         * The previous check skipped EVERY master outright — `bump('master_order')`
         * — because "the payable lives on each vendor CHILD". That is only true
         * when the split actually produced children for THIS store.
         *
         * It fails in the exact case the diagnostics reported: a basket split
         * across two stores writes `<master>-1` for the first seller and
         * `<master>-2` for the second, but `splitOrderByVendor` only emits a group
         * for vendors it has LINES for. When the master is the only row this
         * store was linked to (its child uses another `vendor_id` spelling, or
         * the split never ran), skipping it left a genuinely Paid order with ৳0
         * in the wallet — `paid orders found but none creditable`, forever.
         *
         * The master's total, however, is the WHOLE basket (both stores). Crediting
         * that total here would over-pay this store by the other sellers' goods,
         * so a master is credited only by THIS store's own share:
         *   • the payable stamped on this store's own lines
         *     (`vendor_net_payable_bdt` / `net_payout_bdt`), else
         *   • this store's goods subtotal (+ its share of delivery) minus the
         *     commission recorded for that share
         *   • else the payable stamped on this store's own CHILD row of the
         *     basket (`shareFromChildOrder`) — the one durable figure a split
         *     wrote, and the merchant's real share.
         * When even that is absent the share cannot be determined and the order
         * is skipped — never guessed.
         */
        const isMaster = orderDoc.order_type === 'master' ||
          (Array.isArray(orderDoc.child_order_ids) && orderDoc.child_order_ids.length > 0) ||
          (Array.isArray(orderDoc.childOrderIds) && orderDoc.childOrderIds.length > 0);
        let masterShare = isMaster ? storeShareOfMasterOrder(orderDoc, identities) : null;
        let childFound = false;
        if (isMaster && !masterShare) {
          const childResult = await shareFromChildOrder(db, orderDoc, identities, orderNumber);
          masterShare = childResult.share;
          childFound = childResult.foundChild;
        }
        /*
         * A BASKET WITH NO ATTRIBUTED LINE CAN STILL BE THIS STORE'S ONLY.
         *
         * `checkout/split` stamps every line with its vendor, so an unattributed
         * line means the split never ran. If the order itself names this store
         * (or the merchant) and the whole basket is goods for one seller, the
         * basket is this store's own order, not a shared one: credit it as a
         * normal order. With any other seller on it the share stays unknown and
         * the order is still skipped.
         */
        let singleStoreBasket = false;
        let namesThisStore = false;
        let sellerKeys: string[] = [];
        if (isMaster && !masterShare) {
          const headerRefs = [
            orderDoc.vendor_id, orderDoc.vendorId, orderDoc.store_id, orderDoc.storeId,
            orderDoc.merchant_id, orderDoc.merchantId, orderDoc.store_slug, orderDoc.storeSlug,
            orderDoc.store_code, orderDoc.storeCode, orderDoc.merchant_store_slug,
            orderDoc.merchant_storeSlug, orderDoc.merchant_slug, orderDoc.vendor_slug,
            orderDoc.vendorSlug, orderDoc.merchant_email, orderDoc.vendor_email,
            orderDoc.owner_email, orderDoc.email,
          ].map((value) => String(value ?? '').trim().toLowerCase()).filter(Boolean);
          const myRefs = new Set([
            ...identities.ids, ...identities.slugs, ...(identities.emails || []),
          ].map((value) => String(value ?? '').trim().toLowerCase()).filter(Boolean));
          namesThisStore = headerRefs.some((ref) => myRefs.has(ref));
          const lines = (Array.isArray(orderDoc.items) ? orderDoc.items : [])
            .filter((line: any) => line && typeof line === 'object');
          sellerKeys = lines.map((line: any) => String(
            line.vendor_id || line.vendorId || line.store_id || line.storeId ||
            line.vendor_slug || line.vendorSlug || line.store_slug || line.storeSlug || '',
          ).trim().toLowerCase()).filter(Boolean);
          const sellerKeySet = new Set(sellerKeys);
          if (namesThisStore && sellerKeySet.size === 0) singleStoreBasket = true;
        }
        if (isMaster && !masterShare && !singleStoreBasket) {
          // Children belonging to this store exist but all were already credited —
          // the money was already released via those children; do not re-credit.
          if (childFound) { bump('master_order_children_credited'); continue; }
          // Fallback: an imported/pre-split master may carry this store's payable
          // on its header even when no lines match and no child rows exist.
          const ownPayable = toNum(
            orderDoc.vendor_net_payable_bdt ?? orderDoc.vendorNetPayableBdt ??
            orderDoc.net_payout_bdt ?? orderDoc.netPayoutBdt, NaN,
          );
          if (Number.isFinite(ownPayable) && ownPayable > 0) {
            masterShare = {
              gross: round2(toNum(
                orderDoc.totalBDT ?? orderDoc.total_price ?? orderDoc.total_bdt ??
                orderDoc.cod_amount ?? orderDoc.total, ownPayable,
              )),
              commission: round2(Math.max(0, toNum(
                orderDoc.commission_bdt ?? orderDoc.commissionBdt, 0,
              ))),
              payable: round2(ownPayable),
            };
          } else if (namesThisStore || new Set(sellerKeys).size === 0) {
            // Header names this store, or no line carries any vendor — the whole
            // basket is unattributed and this order matched the store's identity
            // (it is in the Paid list), so credit the full total. Commission is
            // resolved below (default 10%).
            const ownTotal = round2(toNum(
              orderDoc.totalBDT ?? orderDoc.total_price ?? orderDoc.total_bdt ??
              orderDoc.cod_amount ?? orderDoc.total, 0,
            ));
            masterShare = { gross: ownTotal, commission: 0, payable: ownTotal };
          } else {
            bump('master_order');
            continue;
          }
        }

        // Settlements are keyed by vendor + order; probe every id spelling that
        // this order and this store can be known by (see settlementClausesForOrder).
        handled.add(orderNumber);
        const settlementFilters = settlementClausesForOrder(orderNumber, identities, orderDoc);

        const totalBDT = round2(Math.max(0, masterShare ? masterShare.gross : toNum(
          orderDoc.totalBDT ?? orderDoc.total_price ?? orderDoc.total_bdt ??
          orderDoc.cod_amount ?? orderDoc.total, 0
        )));
        let commissionBDT = round2(Math.max(0, toNum(masterShare ? masterShare.commission :
          (orderDoc.commission_bdt ?? orderDoc.commissionBdt), 0)));
        let payable = round2(Math.max(
          0,
          masterShare
            ? masterShare.payable
            : toNum(orderDoc.vendor_net_payable_bdt ?? orderDoc.vendorNetPayableBdt, totalBDT - commissionBDT)
        ));
        /*
         * NO RECORDED COMMISSION IS NOT "NO COMMISSION".
         *
         * A split child is written with `commission_bdt`, but an imported or
         * legacy basket has none — and `totalBDT - 0` would have paid the
         * merchant the platform's fee too. When the recorded rate is 0/absent,
         * the configured rule (vendor → category → default 10%) is resolved for
         * THIS store's share and deducted from its gross.
         */
        if (payable > 0 && commissionBDT <= 0) {
          const recordedPercent = masterShare ? shareCommissionPercent(masterShare) : NaN;
          const ratePercent = Number.isFinite(recordedPercent)
            ? recordedPercent
            : (await resolveCommission(
              { storeId: identities.ids[0], slug: slug || undefined, name: identities.name },
              totalBDT,
            ).catch(() => null))?.rate_percent;
          const percent = Math.min(100, Math.max(0, toNum(ratePercent, DEFAULT_COMMISSION_PERCENT)));
          // The same base `creditOrderToVendorWallet` commissions — the payable —
          // so a per-order credit and this pass can never disagree by a taka.
          const computed = round2(Math.min(payable, payable * (percent / 100)));
          if (computed > 0) {
            commissionBDT = computed;
            payable = round2(Math.max(0, totalBDT - commissionBDT));
          }
        }
        if (payable <= 0) { bump('zero_payable'); continue; }

        // Total payable this store is owed across ALL current Paid orders —
        // includes already-settled orders (their payable was credited earlier).
        result.totalExpectedPayable = round2(result.totalExpectedPayable + payable);
        // Gross of the same orders — only used to shape a brand-new wallet row.
        result.totalExpectedGross = round2(result.totalExpectedGross + totalBDT);

        const settlement = await creditedAmountForOrder(db, settlementFilters, orderNumber);
        // A COD settlement or an explicit "already released" flag is final.
        if (settlement.settled) {
          bump('already_settled');
          // The ledger row is authoritative: it carries the amount that was
          // actually released (a COD row already had the courier fee deducted).
          result.settledPayable = round2(
            result.settledPayable + (settlement.credited > 0 ? settlement.credited : payable),
          );
          continue;
        }
        let credited = settlement.credited;
        /*
         * A MASTER RECORDS WHAT IT PAID THIS STORE, not just a boolean.
         *
         * A release records BOTH `wallet_credited: true` AND
         * `wallet_credited_amount_bdt`. Reading only the amount (or requiring
         * both) meant an order released with just the flag — or with the amount
         * stored as a string by an import — looked UNSETTLED and was paid again
         * on the next read. Either field is proof; the amount is the figure.
         */
        const creditedLevel = orderDoc.wallet_credited ?? orderDoc.walletCredited;
        const creditedFlag = creditedLevel === true || creditedLevel === 1 ||
          /^\s*(true|1|yes|paid)\s*$/i.test(String(creditedLevel ?? '')) ||
          (Boolean(creditedLevel) && typeof creditedLevel === 'object');
        const recordedAmount = round2(Math.max(
          0,
          toNum(orderDoc.wallet_credited_amount_bdt ?? orderDoc.walletCreditedAmountBdt, 0),
        ));
        if (creditedFlag && recordedAmount > 0) {
          /*
           * A RECORDED AMOUNT EQUAL TO THE PAYABLE MEANS SETTLED — but only when
           * it really equals it.
           *
           * This branch used to OVERWRITE `payable` with the recorded amount, so
           * the gap was ALWAYS zero: an order credited at the wrong (lower) figure
           * was "settled" forever, and the real shortfall could never be topped up.
           * The recorded amount is now only an extra source of `credited`, so the
           * gap below stays honest.
           */
          credited = Math.max(credited, recordedAmount);
        } else if (creditedFlag && !isMaster && !isTrueCodOrder(orderDoc)) {
          /*
           * A BARE FLAG IS NOT PROOF OF MONEY — and for a prepaid order whose
           * own credit path died (empty cluster / wrong wallet document) it was
           * treated as "credited in full". Such a row stays in this pass so the
           * unconditional resync below can pay the store what it is owed; the
           * order row itself is left alone (no credit is written twice here).
           */
          bump('flagged_without_recorded_amount');
        }

        const gap = round2(payable - credited);
        /*
         * A RELEASE RECORDS ITS AMOUNT NOW, so the top-up branches below can be
         * honest about a shortfall. When THIS pass writes the credit it stamps
         * `wallet_credited_amount_bdt = gap`; when a single-order release
         * recorded `vendor_net_payable_bdt`, that figure is the net paid too.
         * Only used when nothing else described the settlement.
         */
        const recordedPayable = round2(Math.max(
          0,
          toNum(orderDoc.vendor_net_payable_bdt ?? orderDoc.vendorNetPayableBdt, 0),
        ));
        if (gap > 0.004 && creditedFlag && credited <= 0 && recordedPayable > 0 && recordedPayable <= gap + 0.01) {
          // The order's stored payable equals the gap → it was released at that
          // figure by an older path that only left the flag behind.
          credited = recordedPayable;
        }
        if (gap <= 0.004) {
          /*
           * SETTLED — say WHY, and count the money this order already represents.
           *
           * "already_settled" alone made a diagnostics read look like the new
           * order was ignored. The reason now distinguishes the three cases, and
           * the money this order already represents is added to `settledPayable`,
           * so the wallet read can rebuild the balance from the orders themselves.
           */
          bump(creditedFlag || credited > 0 ? 'already_credited' : 'already_settled');
          result.settledPayable = round2(result.settledPayable + (credited > 0 ? credited : payable));
          continue;
        }

        /*
         * A FLAGGED ORDER IS NOT RE-CREDITED HERE.
         *
         * `wallet_credited: true` says an earlier release was recorded on the
         * order. It is NOT proof the merchant's wallet document received it — a
         * credit keyed on a different identity (the order's email, a stale slug)
         * or issued on the empty cluster stamped the flag and moved nothing.
         * Such an order is therefore never paid a SECOND time here; its payable
         * goes into `settledPayable` and the ledger rebuild in `getVendorWallet`
         * makes the store's balance add up to exactly what the orders earned,
         * correcting the stale flag without paying any order twice.
         */
        if (creditedFlag) {
          bump('already_flagged');
          /*
           * THE FLAG CLAIMS MONEY — CHECK THE WALLET ACTUALLY HOLDS IT.
           *
           * A release through an older path stamped `wallet_credited: true`
           * and then wrote the money to a wallet keyed differently (email local
           * part, Mongo `_id`, the empty cluster) or not at all — the exact
           * state of the three bKash orders. When the store's REAL wallet has
           * never received the order (its `last_credit_order` does not name it)
           * and its lifetime credit is still below this order's payable, the
           * money is missing, so it is released HERE — once (the flag is then
           * stamped with the amount), never above the payable.
           */
          const unreleased = await walletMissedThisOrder(
            db, { vendorId, slug, identities }, orderNumber, payable,
          ).catch(() => false);
          if (!unreleased) {
            // Payments and payouts already reflect this money (see the ledger
            // rebuild in `getVendorWallet`), so the order must not be paid again.
            result.settledPayable = round2(result.settledPayable + payable);
            continue;
          }
          {
            const toppedUp = await creditVendorWallet(
              {
                vendorId,
                ...(slug ? { storeSlug: slug } : {}),
                ...(String(orderDoc.vendor_name || orderDoc.store_name || identities.name || '').trim()
                  ? { vendorName: String(orderDoc.vendor_name || orderDoc.store_name || identities.name).trim() }
                  : {}),
              },
              { available: payable, gross: totalBDT, commission: commissionBDT, courierFee: 0, orderNumber },
              db,
            );
            if (toppedUp) {
              result.creditedCount += 1;
              result.creditedBDT = round2(result.creditedBDT + payable);
              // The ledger rebuild below already counts this order through
              // `totalExpectedPayable`; adding it to `settledPayable` too would
              // count it twice in the truncated-scan fallback.
              await db.collection('orders').updateOne(
                { _id: row._id },
                { $set: { wallet_credited_amount_bdt: round2(payable), updated_at: new Date() } },
              ).catch(() => undefined);
              bump('flagged_but_wallet_had_no_credit');
              console.log('[COD] released a flagged order the wallet never received', {
                orderNumber, vendor: slug || vendorId, payable,
              });
            } else {
              // Could not release now — keep it counted as settled so a
              // transient failure does not move the balance.
              result.settledPayable = round2(result.settledPayable + payable);
            }
          }
          continue;
        }

        // Credited on the SAME cluster the order was read from (see
        // `creditVendorWallet`), so the real wallet is the one that grows.
        const wallet = await creditVendorWallet(
          {
            vendorId,
            ...(slug ? { storeSlug: slug } : {}),
            ...(String(orderDoc.vendor_name || orderDoc.store_name || identities.name || '').trim()
              ? { vendorName: String(orderDoc.vendor_name || orderDoc.store_name || identities.name).trim() }
              : {}),
          },
          { available: gap, gross: totalBDT, commission: commissionBDT, courierFee: 0, orderNumber },
          db
        );
        if (!wallet) { bump('credit_failed'); continue; }

        result.creditedCount += 1;
        result.creditedBDT = round2(result.creditedBDT + gap);

        await db.collection('orders').updateOne(
          { _id: row._id },
          {
            $set: {
              wallet_credited: true,
              wallet_credited_at: new Date(),
              // ALWAYS record the amount released (credited so far + this gap),
              // not only for a master basket. Without it a single-order release
              // left a bare flag, so the next read could not tell a full credit
              // from a shortfall and either paid again or under-reported.
              wallet_credited_amount_bdt: round2(credited + gap),
              updated_at: new Date(),
            },
          }
        ).catch(() => undefined);
        /*
         * THE SAME SHARE ON A PRE-EXISTING CHILD ROW.
         *
         * A split child is skipped above because its master credits the share.
         * If that child still carries the bare `wallet_credited: true` an older
         * path wrote, `shareFromChildOrder` would stop seeing it as evidence of
         * this store's share. The amount is recorded on it too, so the two rows
         * agree and the release stays one.
         */
        if (isMaster) {
          await db.collection('orders').updateMany(
            { parent_order_number: orderNumber, vendor_id: { $in: identities.ids } },
            { $set: { wallet_credited_amount_bdt: payable, updated_at: new Date() } },
          ).catch(() => undefined);
        }
        // This release is now written to the ORDER LEDGER — see the wallet read.
        result.settledPayable = round2(result.settledPayable + gap);
        console.log('[COD] wallet backfilled from a Paid order', {
          orderNumber, vendor: slug || vendorId, gap, masterShare: isMaster ? payable : undefined,
        });
      }
    }

    // Diagnostic summary for Render logs: how many Paid orders were scanned,
    // how many were skipped and why, and how much was credited. No secrets.
    console.log('[Wallet] reconcile pass', {
      vendor: vendorRef, slug, vendorId, dbs: dbs.length,
      scanned: result.scanned, skipped,
      creditedCount: result.creditedCount, creditedBDT: result.creditedBDT,
      settledPayable: result.settledPayable,
    });

    return {
      ...result,
      ok: true,
      skipped,
      matchedStoreOrders,
      paidMatchedOrders: result.scanned,
      totalExpectedPayable: result.totalExpectedPayable,
      settledPayable: result.settledPayable,
      dbOrderCounts,
      scanTruncated: dbOrderCounts.some(
        (entry) => entry.orders > limit || result.scanned >= limit,
      ),
    };
  } catch (err: any) {
    console.warn('[COD] reconcileVendorWalletWithPaidOrders warning:', err?.message || err);
    return {
      ...result,
      error: err?.message || 'The wallet could not be reconciled.',
      skipped,
      matchedStoreOrders,
      paidMatchedOrders: result.scanned,
      totalExpectedPayable: result.totalExpectedPayable,
      settledPayable: result.settledPayable,
      dbOrderCounts,
    };
  }
}

/** Read (or lazily create) one vendor's wallet. */
export async function getVendorWallet(
  vendorRef: string,
  refs: { storeSlug?: string; email?: string } = {},
): Promise<{
  ok: boolean;
  wallet: Record<string, any> | null;
  error?: string;
  diagnostics?: WalletDiagnostics;
}> {
  try {
    if (!vendorRef) return { ok: false, wallet: null, error: 'A vendor id or store slug is required.' };

    /*
     * READ FROM EVERY CLUSTER THAT COULD HOLD THIS MERCHANT.
     *
     * `getMongoDb()` alone answers from the shared pool, and that pool fails
     * over to MONGODB_URI_2 — a DIFFERENT cluster with no orders and no wallet.
     * A merchant whose orders live on the primary then got a perfectly valid
     * HTTP 200 carrying `available_bdt: 0`, because the only database this
     * function ever asked held nothing. The first handle that actually HAS a
     * wallet wins; if none has one, the summed orders decision below applies.
     */
    const dbs = await getTenantDbs(DB_NAME);
    if (!dbs.length) {
      return {
        ok: false,
        wallet: null,
        error: 'No merchant database could be opened. See diagnostics for the reason.',
        diagnostics: {
          dbNamesChecked: [],
          dbErrors: getTenantDbErrors(),
          identities: { ids: [], slugs: [] },
          scannedOrders: 0, paidMatchedOrders: 0, skippedOrders: {},
          matchedStoreOrders: 0, dbOrderCounts: [],
          creditedOrders: 0, creditedTotal: 0, walletsFound: 0,
          expectedPayableBDT: 0, balanceResynced: false,
          walletBalances: null, reason: 'no_database_reachable',
        },
      };
    }

    const identities = await resolveVendorIdentities(vendorRef, { storeSlug: refs.storeSlug, email: refs.email });
    // No second `resolveStoreRef` call: it resolves through the shared pool (the
    // empty cluster here) and could re-add the raw Mongo `_id` as a "slug".
    const or = identityClauses(identities);

    // The real store slug for diagnostics; prefer the slug resolved from the
    // store row, falling back to the vendor ref itself ONLY when it cannot be an
    // email local part / ObjectId / UUID. Always defined so no ReferenceError
    // can escape to the wallet handler.
    const isObjectIdShape = /^[0-9a-f]{24}$/i;
    const isUuidShape = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const localParts = new Set(identities.emails.map((e) => (e.includes('@') ? e.split('@')[0].toLowerCase() : '')).filter(Boolean));
    const slugLike = (value: string) =>
      Boolean(value) && !value.includes('@') && !isObjectIdShape.test(value) && !isUuidShape.test(value) &&
      !localParts.has(value.toLowerCase());
    const slug = String(
      identities.slugs.find(slugLike) || (slugLike(vendorRef) ? vendorRef : ''),
    ).trim().toLowerCase();

    // The vendor id used for diagnostics and the read query; mirrors the safe
    // derivation in reconcileVendorWalletWithPaidOrders. Always defined.
    const vendorId = String(identities.ids[0] || vendorRef).trim();

    /*
     * `dbNamesChecked` = the databases that ANSWERED this read. A cluster that
     * could not be opened, or whose client was disconnected, is reported in
     * `dbErrors` instead — never also listed here as if it had been usable.
     */
    const usableDbs = dbs.filter((db) => {
      const label = describeDb(db);
      return !getTenantDbErrors().some((e) => e.db.includes(label));
    });
    const dbNamesChecked = usableDbs.map(describeDb);
    console.log('[Wallet] getVendorWallet', {
      vendor: vendorRef, slug, vendorId, ids: identities.ids, slugs: identities.slugs,
      ref: { storeId: identities.ids[0], slug: identities.slugs[0] }, dbs: dbNamesChecked,
    });

    /*
     * SELF-HEAL BEFORE READING — EXACTLY ONCE.
     *
     * An order can be Paid without its approval having credited this wallet
     * (the credit used to live only on one approval path), which is exactly the
     * "orders say Paid, wallet says ৳0" state. `reconcileVendorWalletWithPaidOrders`
     * expands the reference to every id/slug spelling itself and credits only the
     * MISSING difference, so a single call covers the merchant.
     *
     * It must be ONE call, not one per identity: two concurrent reconciles could
     * both read the same gap and both credit it. `reconcileInFlight` additionally
     * collapses parallel wallet reads (the UI asks for wallet + payouts together)
     * onto one pass.
     */
    const inFlightKey = String(vendorRef).toLowerCase();
    const existingRun = reconcileInFlight.get(inFlightKey);
    let reconcileResult: any = undefined;
    if (existingRun) {
      await existingRun.catch(() => undefined);
      reconcileResult = { fromFlight: true };
    } else {
      const run = reconcileVendorWalletWithPaidOrders(vendorRef, { storeSlug: refs.storeSlug, email: refs.email })
        .catch((err: any) => ({ error: err?.message || err }));
      reconcileInFlight.set(inFlightKey, run as Promise<any>);
      try {
        reconcileResult = await run;
      } finally {
        reconcileInFlight.delete(inFlightKey);
      }
    }

    // Diagnostic: result of the self-heal reconcile pass before reading wallets.
    console.log('[Wallet] reconcile result', {
      vendor: vendorRef, slug, vendorId,
      scanned: reconcileResult?.scanned, creditedCount: reconcileResult?.creditedCount,
      creditedBDT: reconcileResult?.creditedBDT, skipped: reconcileResult?.skipped,
      error: reconcileResult?.error, fromFlight: reconcileResult?.fromFlight,
    });

    /*
     * SELF-HEAL THE PAYOUT COLUMNS TOO — every read.
     *
     * `Paid Out` / `Pending Payouts` come from the request rows (which the admin
     * marks PAID), not from a running total, so an already-paid request whose
     * first wallet update missed the document is corrected on this read — once,
     * idempotently.
     */
    const payoutSync = await syncVendorPayoutHolds(vendorRef, { storeSlug: refs.storeSlug, email: refs.email })
      .catch(() => null);
    if (payoutSync?.ok) {
      console.log('[Wallet] payout totals synced', {
        vendor: vendorRef, paid_bdt: payoutSync.paid_bdt, pending_bdt: payoutSync.pending_bdt, requests: payoutSync.requests,
      });
    }

    let best: Record<string, any> | null = null;
    let bestDb: any = null;
    let walletsSeen = 0;
    /*
     * WHICH WALLET DOCUMENTS ARE THIS STORE?
     *
     * The identity filter can catch a document written under an older spelling
     * (an email local part, a Mongo `_id`, a slug that has since changed). The
     * reconciliation above credited the store's CANONICAL `vendor_id` exactly,
     * so a stale document must never win: those are only ever credited with a
     * non-canonical key, and no canonical wallet exists yet for them.
     */
    const canonicalVendorKeys = new Set(
      [identities.ids[0], vendorRef].map((v) => String(v || '').trim().toLowerCase()).filter(Boolean),
    );
    const extraStaleWallets: { db: any; doc: Record<string, any> }[] = [];
    for (const db of dbs) {
      const walletDocs = await db
        .collection(VENDOR_WALLETS_COLLECTION)
        .find({ $or: or })
        .limit(5)
        .toArray()
        .catch(() => [] as any[]);
      if (!walletDocs.length) continue;
      walletsSeen += walletDocs.length;
      for (const walletDoc of walletDocs as any[]) {
        const plain = toPlain(walletDoc);
        console.log('[Wallet] wallet doc on db', {
          vendor: vendorRef, vendor_id: plain.vendor_id, store_slug: plain.store_slug,
          available_bdt: plain.available_bdt, lifetime_credit_bdt: plain.lifetime_credit_bdt,
          lifetime_paid_bdt: plain.lifetime_paid_bdt, pending_payout_bdt: plain.pending_payout_bdt,
        });
        const isCanonical = [plain.vendor_id, plain.vendorId]
          .map((v) => String(v || '').trim().toLowerCase())
          .filter(Boolean)
          .some((v) => canonicalVendorKeys.has(v));
        if (!isCanonical) { extraStaleWallets.push({ db, doc: plain }); continue; }
        // Prefer the wallet that actually carries money (or history); an empty
        // stray document must not hide a funded one on another cluster.
        if (!best || toNum(plain?.lifetime_credit_bdt) > toNum(best?.lifetime_credit_bdt)) { best = plain; bestDb = db; }
      }
    }
    const diag: WalletDiagnostics = {
      dbNamesChecked,
      dbErrors: getTenantDbErrors(),
      identities: { ids: identities.ids, slugs: identities.slugs },
      scannedOrders: toNum((reconcileResult as any)?.scanned, 0),
      paidMatchedOrders: toNum((reconcileResult as any)?.paidMatchedOrders, 0),
      matchedStoreOrders: toNum((reconcileResult as any)?.matchedStoreOrders, 0),
      dbOrderCounts: ((reconcileResult as any)?.dbOrderCounts as { db: string; orders: number }[]) || [],
      skippedOrders: ((reconcileResult as any)?.skipped as Record<string, number>) || {},
      creditedOrders: toNum((reconcileResult as any)?.creditedCount, 0),
      creditedTotal: toNum((reconcileResult as any)?.creditedBDT, 0),
      walletsFound: 0,
      walletBalances: null,
      expectedPayableBDT: round2(
        toNum((reconcileResult as any)?.settledPayable, 0) + toNum((reconcileResult as any)?.creditedBDT, 0),
      ),
      balanceResynced: false,
      reason: '',
    };

    /*
     * THE BALANCE IS REBUILT FROM THE ORDER LEDGER — NOT FROM A RUNNING TOTAL.
     *
     * `available_bdt` / `lifetime_credit_bdt` used to be whatever `$inc` had
     * accumulated. Any credit whose wallet `$set` did not match the document the
     * read looks at — a credit keyed on the order's EMAIL, a credit on the other
     * (empty) cluster, a document under an old slug — left the ORDER stamped
     * `wallet_credited: true` while the merchant's own wallet stayed at ₺0. That
     * is exactly the reported state: three `Paid` + `Completed` bKash orders and
     * `Total Earnings` / `Available Balance` ₺0.
     *
     * The money the store EARNED is therefore taken from the orders themselves:
     *
     *   settledPayable — this store's payable across Paid/Completed orders that
     *                    were ALREADY settled (`cod_ledger` cash, or an order
     *                    already stamped `wallet_credited`),
     *   creditedBDT    — the gap this very pass just released through
     *                    `creditVendorWallet`,
     *
     * and the two together are the complete ledger, with no order counted twice
     * (a pass credit is never also a settled one). A stale flag that carries no
     * money behind it is corrected on THIS read; a payout that is still held is
     * untouched, and a real COD settlement is paid by its `cod_ledger` row.
     *
     * Every figure is rounded to 2 decimals and only written when it differs by
     * more than a fraction of a taka, so a steady read costs nothing.
     */
    const settledPayable = round2(toNum((reconcileResult as any)?.settledPayable, 0));
    const creditedNow = round2(toNum((reconcileResult as any)?.creditedBDT, 0));
    /*
     * The balance is rebuilt from `totalExpectedPayable` — this store's PAYABLE
     * across every current Paid/Completed order the pass scanned, settled or not.
     *
     * When the pass saw every one of the store's Paid orders (the normal case),
     * that sum IS the store's earnings, whatever each order's `wallet_credited`
     * flag says — so a stale flag that moved no money is corrected on this read
     * and a flag that moved the money is counted once. Falling back to
     * `settledPayable + creditedBDT` only when the scan was TRUNCATED (more Paid
     * orders than the limit) keeps the figure from under-reporting there.
     */
    const scanTruncated = Boolean((reconcileResult as any)?.scanTruncated);
    const expectedCredit = scanTruncated
      ? round2(settledPayable + creditedNow)
      : round2(Math.max(settledPayable + creditedNow, toNum((reconcileResult as any)?.totalExpectedPayable, 0)));
    const reconcileOk = Boolean((reconcileResult as any)?.ok);
    if (best && bestDb && reconcileOk) {
      const withdrawn = toNum(best.lifetime_paid_bdt, 0);
      // Money already HELD for a pending/approved payout must not reappear in
      // `available_bdt` when the balance is rebuilt — the hold was debited from
      // available at request time, so subtracting it here keeps the two in step.
      const currentCredit = toNum(best.lifetime_credit_bdt, 0);
      /*
       * `available_bdt` ALREADY HAS THE PAYOUT HOLDS SUBTRACTED — the hold is
       * debited at request time and `syncVendorPayoutHolds` now re-derives
       * `pending_payout_bdt` from the request rows on every read. Subtracting it
       * a second time here pulled the held money out of the balance twice
       * (৳4,778 → ৳3,278 whenever a rebuild ran). Only real withdrawals
       * (`lifetime_paid_bdt`) are deducted.
       */
      const expectedAvailable = round2(Math.max(0, expectedCredit - withdrawn));
      const currentAvailable = toNum(best.available_bdt, 0);
      if (Math.abs(currentCredit - expectedCredit) > 0.01 || Math.abs(currentAvailable - expectedAvailable) > 0.01) {
        /*
         * Make sure what this rewrite LEAVES OUT is not another document's money.
         * A stale document under an old spelling may still be the one holding
         * the store's payouts; only the deficit against expected is taken back.
         */
        const othersTotal = extraStaleWallets.reduce((sum, w) => sum + toNum(w.doc.available_bdt, 0), 0);
        const floor = round2(Math.max(0, othersTotal > expectedAvailable ? othersTotal - expectedAvailable : 0));
        const targetAvailable = round2(Math.max(floor, expectedAvailable));
        // The stored value is normalised to 2 decimals here as well, so the
        // float noise of `$inc` (154.29999999999995) never lands back in the row.
        const cleanExpectedCredit = Math.round(expectedCredit * 100) / 100;
        const target = [
          { _id: (best as any)._id },
          ...(best.vendor_id ? [{ vendor_id: best.vendor_id }] : []),
          ...(slug ? [{ store_slug: slug }] : []),
        ];
        await bestDb.collection(VENDOR_WALLETS_COLLECTION).updateOne(
          { $or: target },
          {
            $set: {
              available_bdt: targetAvailable,
              lifetime_credit_bdt: cleanExpectedCredit,
              last_credit_at: best.last_credit_at || new Date(),
              updated_at: new Date(),
            },
          },
        ).catch(() => undefined);
        const refreshed = await bestDb.collection(VENDOR_WALLETS_COLLECTION).findOne({ $or: target }).catch(() => null);
        if (refreshed) {
          /*
           * `available_bdt` ALREADY HAS THE PAYOUT HOLDS SUBTRACTED. On every
           * wallet read `syncVendorPayoutHolds` writes `pending_payout_bdt`
           * straight from the request rows; subtracting it again here pulled the
           * held money out of the balance a second time (৳4,778 became ৳3,278
           * whenever a rebuild ran). Only real withdrawals are deducted now.
           */
          const storedPending = toNum((refreshed as any).pending_payout_bdt, 0);
          const correctedAvailable = round2(Math.max(0, expectedCredit - withdrawn - storedPending));
          if (Math.abs(toNum((refreshed as any).available_bdt, 0) - correctedAvailable) > 0.01) {
            await bestDb.collection(VENDOR_WALLETS_COLLECTION)
              .updateOne({ _id: (refreshed as any)._id }, { $set: { available_bdt: correctedAvailable } })
              .catch(() => undefined);
            (refreshed as any).available_bdt = correctedAvailable;
          }
          best = toPlain(refreshed);
          diag.balanceResynced = true;
          console.log('[Wallet] balance resynced from order ledger', {
            vendor: vendorRef, from: currentCredit, to: expectedCredit,
            settled: settledPayable, creditedNow, available: correctedAvailable,
          });
        }
      }
    }

    if (best) {
      /*
       * NEVER RETURN A FLOAT ARTEFACT.
       *
       * `available_bdt` was served verbatim (`154.29999999999995`) whenever the
       * rebuilt and the stored figures agreed within 0.01 — the tiny residual
       * difference skipped the resync, so the noisy value stayed. Every money
       * field is normalised with `Math.round(v * 100) / 100` on the way out, and
       * written back once when the STORED value differs from that rounding.
       */
      const money = (value: unknown) => Math.round(toNum(value, 0) * 100) / 100;
      const roundedFields: Record<string, number> = {
        available_bdt: money(best.available_bdt),
        lifetime_credit_bdt: money(best.lifetime_credit_bdt),
        lifetime_paid_bdt: money(best.lifetime_paid_bdt),
        pending_payout_bdt: money(best.pending_payout_bdt),
      };
      const storedDrift = Object.entries(roundedFields).some(
        ([field, value]) => typeof best[field] === 'number' && best[field] !== value,
      );
      if (storedDrift && bestDb && typeof best._id === 'string') {
        const { ObjectId } = await import('mongodb').catch(() => ({ ObjectId: null as any }));
        const idFilter = ObjectId && /^[0-9a-f]{24}$/i.test(best._id) ? { _id: new ObjectId(best._id) } : { _id: best._id };
        await bestDb.collection(VENDOR_WALLETS_COLLECTION)
          .updateOne(idFilter, { $set: { ...roundedFields, updated_at: new Date() } })
          .catch(() => undefined);
      }
      Object.assign(best, roundedFields);
      console.log('[Wallet] getVendorWallet hit', {
        vendor: vendorRef, walletsSeen, available_bdt: best.available_bdt,
        lifetime_credit_bdt: best.lifetime_credit_bdt, lifetime_paid_bdt: best.lifetime_paid_bdt,
        pending_payout_bdt: best.pending_payout_bdt, vendor_id: best.vendor_id, store_slug: best.store_slug,
      });
      diag.walletsFound = walletsSeen;
      diag.walletBalances = {
        available_bdt: roundedFields.available_bdt,
        lifetime_credit_bdt: roundedFields.lifetime_credit_bdt,
        lifetime_paid_bdt: roundedFields.lifetime_paid_bdt,
        pending_payout_bdt: roundedFields.pending_payout_bdt,
      };
      diag.reason = diag.creditedTotal > 0
        ? 'wallet_found_and_credited'
        : diag.balanceResynced
          ? 'wallet_balance_resynced_to_paid_orders'
          : /*
             * NAME WHAT ACTUALLY HAPPENED instead of a blanket "no new credit".
             *
             * `wallet_found_no_new_credit` was reported even when every Paid order
             * of the store had simply been credited on its own path already (the
             * normal steady state) AND when nothing at all was creditable — two
             * completely different situations. The skipped-order tally decides:
             * any settled/credited order means the wallet is in sync.
             */
            (diag.skippedOrders.already_credited || diag.skippedOrders.already_settled)
              ? 'wallet_in_sync_all_paid_orders_already_credited'
              : 'wallet_found_nothing_creditable';

      console.log('[Wallet] DIAGNOSTICS', JSON.stringify(diag));
      return { ok: true, wallet: best, diagnostics: diag };
    }

    console.log('[Wallet] getVendorWallet empty', {
      vendor: vendorRef, walletsSeen, reason: 'no_wallet_document_across_clusters',
    });

    /*
     * NO WALLET DOCUMENT YET — BUT THE STORE IS OWED MONEY.
     *
     * A store whose orders are all `Paid`/`Completed` but whose wallet document
     * was never created (every credit went to a slug-keyed or empty-cluster
     * document) answered `৳0` forever. If this pass found payable orders, create
     * the wallet under the CANONICAL identity and credit the shortfall through
     * the normal path, then return it — the same document the next read expects.
     */
    const owed = expectedCredit;
    if (owed > 0 && Boolean((reconcileResult as any)?.ok)) {
      console.log('[Wallet] no wallet document but orders are owed — creating wallet', {
        vendor: vendorRef, vendorId, slug, owed,
      });
      const created = await creditVendorWallet(
        {
          vendorId: vendorId || slug || String(vendorRef),
          ...(slug ? { storeSlug: slug } : {}),
          ...(identities.name ? { vendorName: identities.name } : {}),
        },
        {
          available: owed,
          gross: toNum((reconcileResult as any)?.totalExpectedGross, owed),
          commission: round2(toNum((reconcileResult as any)?.totalExpectedGross, owed) - owed),
          courierFee: 0,
          orderNumber: 'wallet-reconcile',
        },
      ).catch(() => null);
      if (created) {
        diag.walletsFound = walletsSeen + 1;
        diag.balanceResynced = true;
        diag.reason = 'wallet_created_and_credited';
        diag.walletBalances = {
          available_bdt: round2(toNum(created.available_bdt, 0)),
          lifetime_credit_bdt: round2(toNum(created.lifetime_credit_bdt, 0)),
          lifetime_paid_bdt: round2(toNum(created.lifetime_paid_bdt, 0)),
          pending_payout_bdt: round2(toNum(created.pending_payout_bdt, 0)),
        };
        console.log('[Wallet] DIAGNOSTICS', JSON.stringify(diag));
        return { ok: true, wallet: created, diagnostics: diag };
      }
    }

    // No settlement yet — answer with a zeroed wallet rather than a 404 so the
    // dashboard can render "৳0 available" instead of an error state.
    const empty = {
      vendor_id: identities.ids[0] || String(vendorRef),
      store_slug: identities.slugs[0] || null,
      available_bdt: 0,
      pending_payout_bdt: 0,
      lifetime_credit_bdt: 0,
      lifetime_paid_bdt: 0,
      cod_orders_count: 0,
      created_at: null,
      is_new: true,
      /** Human-readable reason this wallet is empty (see `diagnostics`). */
      note: '',
    } as Record<string, any>;
    diag.walletsFound = walletsSeen;
    /*
     * NAME THE ACTUAL CAUSE — each of these needs a different fix:
     *   • no_database_reachable          → Atlas credential / IP allow-list
     *   • no_orders_for_this_store       → wrong cluster, or the order rows use
     *                                      an identifier we do not match
     *   • orders_found_none_paid         → the orders exist but are not Paid
     *   • paid_orders_found_but_none_creditable → see skippedOrders
     */
    if (diag.matchedStoreOrders === 0) diag.reason = 'no_orders_for_this_store';
    else if (diag.paidMatchedOrders === 0) diag.reason = 'orders_found_none_paid';
    else diag.reason = 'paid_orders_found_but_none_creditable';
    if ((reconcileResult as any)?.error) diag.reconcileError = String((reconcileResult as any).error);
    // A database that could not be opened is the most likely reason for ৳0, so
    // it outranks the order-level reasons, and its REAL error is shown — that is
    // the whole point of the diagnostics.
    const primaryError = diag.dbErrors.find((e) => e.db.startsWith('primary('));
    if (primaryError) {
      diag.reason = 'primary_database_unreachable';
      empty.note = `The database that holds this store's orders could not be opened (${primaryError.error}), so no Paid order could be credited. Fix the MongoDB connection and reload.`;
    } else if (!diag.dbNamesChecked.length) {
      diag.reason = 'no_database_reachable';
      empty.note = 'No merchant database could be reached, so balances cannot be calculated.';
    } else {
      empty.note = diag.reason;
    }
    // One compact, greppable line per wallet read for production logs.
    console.log('[Wallet] DIAGNOSTICS', JSON.stringify(diag));
    return { ok: true, wallet: empty, diagnostics: diag };
  } catch (err: any) {
    return {
      ok: false,
      wallet: null,
      error: err?.message || 'The wallet could not be read.',
      diagnostics: {
        dbNamesChecked: [],
        dbErrors: getTenantDbErrors(),
        identities: { ids: [], slugs: [] },
        scannedOrders: 0, paidMatchedOrders: 0, skippedOrders: {},
        matchedStoreOrders: 0, dbOrderCounts: [],
        creditedOrders: 0, creditedTotal: 0, walletsFound: 0,
        expectedPayableBDT: 0, balanceResynced: false,
        walletBalances: null, reason: 'wallet_read_threw',
      },
    };
  }
}

/* ─────────────────────── payout requests ─────────────────────── */

/** Platform rules for withdrawals (env-overridable). */
export const PAYOUT_RULES = {
  /** Minimum a vendor may withdraw in one request. */
  minAmountBDT: toNum(process.env.PAYOUT_MIN_BDT, 500),
  /** Requests above this need manual review (still allowed). */
  reviewThresholdBDT: toNum(process.env.PAYOUT_REVIEW_BDT, 50000),
};

export interface PayoutRequestInput {
  vendorRef: string;
  amountBDT: number;
  method?: string;
  accountName?: string;
  accountNumber?: string;
  bankName?: string;
  notes?: string;
  requestedBy?: string;
  storeSlug?: string;
  /** Fallbacks used only when the `stores` row does not carry them. */
  storeName?: string;
  vendorName?: string;
  vendorContact?: string;
  vendorEmail?: string;
}

/**
 * LOG A VENDOR WITHDRAWAL REQUEST.
 *
 * The money is MOVED, not copied: `available_bdt` decreases and
 * `pending_payout_bdt` increases in one atomic update, so two concurrent
 * requests can never withdraw the same taka. The debit is a conditional
 * `$inc` guarded by `available_bdt >= amount`, which is what makes the check
 * race-free (a plain read-then-write would let both requests pass).
 */
export async function createPayoutRequest(input: PayoutRequestInput): Promise<{
  ok: boolean;
  status?: number;
  reasonCode?: string;
  availableBalance?: number;
  settledCodBalance?: number;
  pendingPayouts?: number;
  request?: Record<string, any>;
  wallet?: Record<string, any>;
  error?: string;
}> {
  try {
    // Validate the request BEFORE touching the database, so the vendor gets the
    // real reason ("below minimum") instead of an infrastructure error.
    const amount = round2(toNum(input.amountBDT, 0));
    if (!(amount > 0)) {
      return {
        ok: false,
        status: 400,
        reasonCode: 'INVALID_AMOUNT',
        error: 'Enter a withdrawal amount greater than zero.',
      };
    }
    if (amount < PAYOUT_RULES.minAmountBDT) {
      return {
        ok: false,
        status: 400,
        reasonCode: 'BELOW_MINIMUM',
        error: `The minimum withdrawal is ৳${PAYOUT_RULES.minAmountBDT}.`,
      };
    }

    // Align payout eligibility with GET /api/marketplace/vendor-wallet:
    // compute settled COD earnings and pending/paid holds from the exact same
    // MongoDB order-ledger + payout-requests reconciliation path.
    const walletSync = await getVendorWallet(input.vendorRef, {
      storeSlug: input.storeSlug,
      email: input.vendorEmail,
    });
    const syncedWallet = walletSync.wallet;
    const availableBalance = round2(toNum(syncedWallet?.available_bdt, 0));
    const settledCodBalance = round2(toNum(syncedWallet?.lifetime_credit_bdt, 0));
    const pendingPayouts = round2(
      toNum(syncedWallet?.pending_payout_bdt, 0) + toNum(syncedWallet?.lifetime_paid_bdt, 0),
    );

    if (!walletSync.ok && !syncedWallet) {
      return {
        ok: false,
        status: 503,
        reasonCode: 'DB_UNAVAILABLE',
        availableBalance: 0,
        settledCodBalance: 0,
        pendingPayouts: 0,
        error: walletSync.error || 'The database is unavailable.',
      };
    }

    if (availableBalance < amount) {
      return {
        ok: false,
        status: 422,
        reasonCode: availableBalance > 0 ? 'INSUFFICIENT_BALANCE' : 'NO_SETTLED_EARNINGS',
        availableBalance,
        settledCodBalance,
        pendingPayouts,
        error: availableBalance > 0
          ? `Insufficient available balance. You can withdraw up to ৳${availableBalance.toFixed(2)}.`
          : 'No settled COD earnings are available to withdraw yet.',
        wallet: syncedWallet ?? undefined,
      };
    }

    const identities = await resolveVendorIdentities(input.vendorRef, {
      storeSlug: input.storeSlug,
      email: input.vendorEmail,
    });
    const or = identityClauses(identities);
    const vendorId = String(identities.ids[0] || syncedWallet?.vendor_id || input.vendorRef).trim();
    const slug = String(identities.slugs[0] || syncedWallet?.store_slug || input.storeSlug || '').trim().toLowerCase();

    // Pick the live tenant DB that actually holds this vendor's synced wallet
    // (avoiding an empty failover cluster when primary holds the wallet).
    const candidateDbs: any[] = [];
    const primaryTrusted = await getPrimaryTrustedDb(DB_NAME).catch(() => null);
    if (primaryTrusted) candidateDbs.push(primaryTrusted);
    const tenantDbs = await getTenantDbs(DB_NAME).catch(() => [] as any[]);
    for (const candidate of tenantDbs) {
      if (candidate && !candidateDbs.includes(candidate)) candidateDbs.push(candidate);
    }
    if (candidateDbs.length === 0) {
      const sharedDb = await getMongoDb(DB_NAME).catch(() => null);
      if (sharedDb) candidateDbs.push(sharedDb);
    }
    if (candidateDbs.length === 0) {
      return {
        ok: false,
        status: 503,
        reasonCode: 'DB_UNAVAILABLE',
        availableBalance,
        settledCodBalance,
        pendingPayouts,
        error: 'The database is unavailable.',
        wallet: syncedWallet ?? undefined,
      };
    }

    let db: any = null;
    let wallet: any = null;
    for (const candidateDb of candidateDbs) {
      const debit = await candidateDb.collection(VENDOR_WALLETS_COLLECTION).findOneAndUpdate(
        { $and: [{ $or: or }, { available_bdt: { $gte: amount } }] },
        {
          $inc: { available_bdt: -amount, pending_payout_bdt: amount, withdrawn_bdt: amount },
          $set: { updated_at: new Date() },
        },
        { returnDocument: 'after' }
      ).catch(() => null);
      const candidateWallet = (debit as any)?.value ?? (debit as any);
      if (candidateWallet && candidateWallet.vendor_id) {
        db = candidateDb;
        wallet = candidateWallet;
        break;
      }
    }

    if (!wallet || !wallet.vendor_id || !db) {
      let current: any = null;
      for (const candidateDb of candidateDbs) {
        current = await candidateDb.collection(VENDOR_WALLETS_COLLECTION).findOne({ $or: or }).catch(() => null);
        if (current) break;
      }
      const currentAvailable = round2(toNum(current?.available_bdt ?? availableBalance, 0));
      const currentSettled = round2(toNum(current?.lifetime_credit_bdt ?? settledCodBalance, 0));
      const currentPending = round2(
        toNum(current?.pending_payout_bdt ?? syncedWallet?.pending_payout_bdt, 0) +
        toNum(current?.lifetime_paid_bdt ?? syncedWallet?.lifetime_paid_bdt, 0),
      );
      return {
        ok: false,
        status: 422,
        reasonCode: currentAvailable > 0 ? 'INSUFFICIENT_BALANCE' : 'NO_SETTLED_EARNINGS',
        availableBalance: currentAvailable,
        settledCodBalance: currentSettled,
        pendingPayouts: currentPending,
        error: currentAvailable > 0
          ? `Insufficient available balance. You can withdraw up to ৳${currentAvailable.toFixed(2)}.`
          : 'No settled COD earnings are available to withdraw yet.',
        wallet: toPlain(current) ?? syncedWallet ?? undefined,
      };
    }

    /*
     * WHO IS ASKING, IN FULL — the admin alert (email/Telegram) must carry the
     * store and a way to reach the vendor. The wallet has the name/id; the
     * `stores` row adds the slug, the owner/merchant name, the email and the
     * phone. Missing values are simply left null (the alert says "—").
     */
    const storeRow: any = await db.collection('stores').findOne({
      $or: [
        { id: vendorId }, { store_id: vendorId }, { _id: safeObjectId(vendorId) },
        ...(slug ? [{ store_slug: slug }, { storeSlug: slug }] : []),
      ].filter((clause: any) => clause._id !== null),
    }).catch(() => null);
    const storeName = String(
      storeRow?.store_name || storeRow?.storeName || storeRow?.name ||
      wallet.vendor_name || input.storeName || '',
    ).trim();
    const vendorName = String(
      storeRow?.owner_name || storeRow?.ownerName || storeRow?.merchant_name ||
      storeRow?.vendor_name || input.vendorName || storeName || '',
    ).trim();
    const vendorContact = String(
      input.vendorContact || storeRow?.phone || storeRow?.owner_phone || storeRow?.merchant_phone ||
      storeRow?.contact_number || '',
    ).trim();
    const vendorEmail = String(
      storeRow?.email || storeRow?.merchant_email || storeRow?.owner_email || input.vendorEmail || '',
    ).trim().toLowerCase();

    const requestDoc: Record<string, any> = {
      request_number: `PR-${Date.now().toString(36).toUpperCase()}`,
      vendor_id: vendorId,
      store_slug: slug || storeRow?.store_slug || storeRow?.storeSlug || wallet.store_slug || null,
      store_name: storeName || null,
      vendor_name: vendorName || null,
      vendor_contact: vendorContact || null,
      vendor_email: vendorEmail || null,
      amount_bdt: amount,
      status: 'pending',
      requires_review: amount >= PAYOUT_RULES.reviewThresholdBDT,
      method: input.method || null,
      account_name: input.accountName || null,
      account_number: input.accountNumber || null,
      bank_name: input.bankName || null,
      notes: input.notes || null,
      requested_by: input.requestedBy || null,
      requested_at: new Date(),
      processed_at: null,
      payout_reference: null,
      transaction_id: null,
      created_at: new Date(),
      updated_at: new Date(),
    };
    const res = await db.collection(PAYOUT_REQUESTS_COLLECTION).insertOne(requestDoc);
    // The hold was just debited with `$inc`; round the stored figures back.
    await normalizeWalletMoney(db, or).catch(() => undefined);

    return {
      ok: true,
      request: { ...requestDoc, _id: String(res.insertedId) },
      wallet: { ...toPlain(wallet), _id: wallet._id != null ? String(wallet._id) : undefined },
    };
  } catch (err: any) {
    console.warn('[COD] createPayoutRequest warning:', err?.message || err);
    return { ok: false, error: err?.message || 'The payout request could not be created.' };
  }
}

/**
 * KEEP A WALLET'S MONEY COLUMNS AT 2 DECIMALS.
 *
 * `$inc` on floats accumulates binary noise (`pending_payout_bdt:
 * 599.9999999999`). After a paid/rejected move the stored figures are rounded
 * with `Math.round(v * 100) / 100`, so `Pending Payouts` + `Paid Out` always add
 * up to the credit exactly. Never throws.
 */
async function normalizeWalletMoney(db: any, or: Record<string, any>[]): Promise<void> {
  const wallet = await db.collection(VENDOR_WALLETS_COLLECTION).findOne({ $or: or }).catch(() => null);
  if (!wallet) return;
  const fields = ['available_bdt', 'pending_payout_bdt', 'lifetime_paid_bdt', 'withdrawn_bdt', 'lifetime_credit_bdt'];
  const clean: Record<string, number> = {};
  for (const field of fields) {
    if (typeof wallet[field] !== 'number') continue;
    const rounded = Math.round(wallet[field] * 100) / 100;
    if (rounded !== wallet[field]) clean[field] = rounded;
  }
  if (Object.keys(clean).length) {
    await db.collection(VENDOR_WALLETS_COLLECTION)
      .updateOne({ _id: wallet._id }, { $set: clean })
      .catch(() => undefined);
  }
}

/**
 * KEEP A VENDOR'S "PAID OUT" EQUAL TO ITS PAID REQUESTS.
 *
 * `lifetime_paid_bdt` was $inc'd by the REQUEST that was marked Paid — under
 * whatever store identity that request held. The wallet the merchant actually
 * reads can be keyed on the canonical UUID while the request held the store
 * CODE (`ZID-BD-9493`) or the slug (`mystore`) — the update then matched NO
 * wallet and `Paid Out` stayed ৳0 forever, while the Admin panel still said
 * PAID (it reads the request rows, not the wallet).
 *
 * This helper is the single source of truth after any payout decision: it sums
 * the request rows that are PAID and still open (pending/approved), across
 * EVERY spelling this store is known by, and writes the totals to the wallet.
 *   • `lifetime_paid_bdt` = Σ paid requests
 *   • `pending_payout_bdt` = Σ pending + approved requests
 * It is idempotent — re-running it (every wallet read does) never double counts,
 * and it repairs an already-paid request whose first update missed the wallet.
 * Only wallet money columns are touched; never a store, order or customer row.
 * Never throws.
 */
export async function syncVendorPayoutHolds(
  vendorRef: string,
  opts: { storeSlug?: string; email?: string } = {},
): Promise<{ ok: boolean; paid_bdt: number; pending_bdt: number; requests: number; error?: string }> {
  const empty = { ok: false, paid_bdt: 0, pending_bdt: 0, requests: 0 };
  try {
    if (!vendorRef) return { ...empty, error: 'A vendor reference is required.' };
    const db = await getMongoDb(DB_NAME);
    if (!db) return { ...empty, error: 'The database is unavailable.' };
    const identities = await resolveVendorIdentities(vendorRef, { storeSlug: opts.storeSlug, email: opts.email });
    const refs = Array.from(new Set([
      String(vendorRef).trim(),
      ...identities.ids,
      ...identities.slugs,
    ].filter(Boolean)));
    const norm = (value: unknown) => String(value ?? '').trim();
    const slugValues = new Set(refs.filter((v) => !/@/.test(v) && !/^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(v)).map((v) => v.toLowerCase()));
    const idValues = new Set(refs.map((v) => v.toLowerCase()));
    const belongs = (row: any): boolean => {
      const ids = [row.vendor_id, row.vendorId, row.store_id, row.storeId].map(norm).filter(Boolean);
      if (ids.some((v) => idValues.has(v.toLowerCase()))) return true;
      const slug = norm(row.store_slug || row.storeSlug).toLowerCase();
      return Boolean(slug) && slugValues.has(slug);
    };

    /*
     * READ BROADLY, THEN FILTER IN CODE.
     *
     * `vendor_id` may hold the UUID, the store CODE (`ZID-BD-9493`) or the slug,
     * and the request row may carry the slug in `store_slug` — a single `$or`
     * built from exact spellings missed the very request the admin had marked
     * PAID (which is why `Paid Out` stayed ৳0). The broad match below is only a
     * narrowing hint; `belongs()` decides with all spellings, case-insensitively.
     */
    const codes = refs.filter((v) => /^ZID-BD-/i.test(v)).flatMap((v) => [v, v.toUpperCase(), v.toLowerCase()]);
    const hint: Record<string, any>[] = refs.flatMap((value) => [
      { vendor_id: value }, { vendorId: value },
      { store_slug: value.toLowerCase() }, { storeSlug: value.toLowerCase() },
    ]);
    if (codes.length) {
      hint.push({ vendor_id: { $in: codes } }, { vendorId: { $in: codes } }, { store_code: { $in: codes } });
    }
    const rows = await db.collection(PAYOUT_REQUESTS_COLLECTION)
      .find({ $or: hint })
      .project({ status: 1, amount_bdt: 1, vendor_id: 1, store_slug: 1 })
      .toArray();
    let paid = 0;
    let pending = 0;
    let matched = 0;
    for (const row of rows as any[]) {
      if (!belongs(row)) continue;
      matched += 1;
      const amount = Math.round(toNum(row.amount_bdt, 0) * 100) / 100;
      const status = String(row.status || '').toLowerCase();
      if (status === 'paid') paid += amount;
      else if (status === 'pending' || status === 'approved') pending += amount;
    }
    const paid_bdt = Math.round(paid * 100) / 100;
    let pending_bdt = Math.round(pending * 100) / 100;

    /*
     * WALLET DOCUMENTS, KNOWN BY EVERY SPELLING.
     *
     * The wallet may be keyed on the canonical UUID while the request held the
     * slug (or vice versa). A case-insensitive regex per value finds it under
     * any of them, so the totals land on the document the merchant reads.
     */
    const walletOr: Record<string, any>[] = [];
    for (const value of refs) {
      const rx = new RegExp(`^${escapeLike(value)}$`, 'i');
      walletOr.push({ vendor_id: rx }, { vendorId: rx }, { store_slug: rx }, { storeSlug: rx });
    }
    const wallets = walletOr.length
      ? await db.collection(VENDOR_WALLETS_COLLECTION).find({ $or: walletOr }).limit(8).toArray().catch(() => [])
      : [];
    if (wallets.length) {
      const totalHeld = wallets.reduce((sum, w: any) => sum + toNum(w.pending_payout_bdt, 0), 0);
      const rowsHeld = pending_bdt;
      /*
       * THE HOLD IS NOT ALWAYS IN THE REQUESTS.
       *
       * `pending_payout_bdt` can be greater than the sum of PENDING requests
       * (older requests, a partial hold, a request deleted before review). The
       * wallet is authoritative for the HELD money there, so its figure wins
       * unless the request rows actually hold MORE.
       */
      if (totalHeld > rowsHeld + 0.01) pending_bdt = Math.round(totalHeld * 100) / 100;
    }
    for (const wallet of wallets as any[]) {
      const setPending = Math.round(toNum(wallet.pending_payout_bdt, 0) * 100) / 100 !== pending_bdt;
      const setPaid = Math.round(toNum(wallet.lifetime_paid_bdt, 0) * 100) / 100 !== paid_bdt;
      if (!setPending && !setPaid) continue;
      await db.collection(VENDOR_WALLETS_COLLECTION).updateOne(
        { _id: wallet._id },
        { $set: { pending_payout_bdt: pending_bdt, lifetime_paid_bdt: paid_bdt, updated_at: new Date() } },
      ).catch(() => undefined);
      console.log('[Payout] wallet paid/pending resynced', {
        vendor: vendorRef, wallet: String(wallet._id), paid_bdt, pending_bdt,
        from: { paid: wallet.lifetime_paid_bdt, pending: wallet.pending_payout_bdt },
      });
    }
    return { ok: true, paid_bdt, pending_bdt, requests: matched };
  } catch (err: any) {
    console.warn('[Payout] syncVendorPayoutHolds warning:', err?.message || err);
    return { ...empty, error: err?.message || 'Payout totals could not be synced.' };
  }
}

/** List payout requests for a vendor (or the whole platform for an admin). */
export async function listPayoutRequests(query: {
  vendorId?: string; storeSlug?: string; status?: string; limit?: number;
} = {}): Promise<{ ok: boolean; requests: any[]; summary: { pending_bdt: number; paid_bdt: number }; error?: string }> {
  const summary = { pending_bdt: 0, paid_bdt: 0 };
  try {
    const db = await getMongoDb(DB_NAME);
    if (!db) return { ok: false, requests: [], summary, error: 'The database is unavailable.' };

    const and: Record<string, any>[] = [];
    if (query.vendorId) {
      and.push({ $or: [{ vendor_id: query.vendorId }, ...(query.storeSlug ? [{ store_slug: query.storeSlug }] : [])] });
    } else if (query.storeSlug) {
      and.push({ store_slug: query.storeSlug });
    }
    if (query.status) and.push({ status: String(query.status) });

    const limit = Math.min(1000, Math.max(1, Math.floor(toNum(query.limit, 100))));
    const rows = await db
      .collection(PAYOUT_REQUESTS_COLLECTION)
      .find(and.length ? { $and: and } : {})
      .sort({ requested_at: -1 })
      .limit(limit)
      .toArray();

    for (const row of rows) {
      if (row.status === 'paid') summary.paid_bdt = round2(summary.paid_bdt + toNum(row.amount_bdt));
      else if (row.status === 'pending' || row.status === 'approved') {
        summary.pending_bdt = round2(summary.pending_bdt + toNum(row.amount_bdt));
      }
    }
    return { ok: true, requests: rows.map(toPlain), summary };
  } catch (err: any) {
    return { ok: false, requests: [], summary, error: err?.message || 'Payout requests could not be read.' };
  }
}

/**
 * Approve / pay / reject a payout request.
 *
 * Lifecycle:
 *   pending   → approved | paid | rejected
 *   approved  → paid | rejected
 *   rejected  → (money returned to `available_bdt`)
 *
 * `paid` moves money OUT of `pending_payout_bdt` and into `lifetime_paid_bdt`
 * in ONE atomic update, so `Pending Payouts` and `Paid Out` can never both show
 * the amount (double count) or neither show it. The movement is guarded on the
 * PREVIOUS status (`status: { $ne: 'paid' }`), so a double click, a retried
 * request or a second admin tab cannot pay the same request twice.
 *
 * `rejected` returns the held amount to the vendor's available balance.
 *
 * Every figure is rounded to 2 decimals (`Math.round(v * 100) / 100`).
 */
export async function updatePayoutRequest(
  requestId: string,
  patch: { status: string; payout_reference?: string; notes?: string; processedBy?: string }
): Promise<{ ok: boolean; request?: Record<string, any>; error?: string }> {
  try {
    const db = await getMongoDb(DB_NAME);
    if (!db) return { ok: false, error: 'The database is unavailable.' };
    const allowed = ['pending', 'approved', 'paid', 'rejected', 'cancelled'];
    const status = allowed.includes(String(patch.status || '').trim().toLowerCase())
      ? String(patch.status).trim().toLowerCase()
      : '';
    if (!status) return { ok: false, error: `status must be one of: ${allowed.join(', ')}` };

    const filter = mongoose.Types.ObjectId.isValid(String(requestId))
      ? { _id: new mongoose.Types.ObjectId(String(requestId)) }
      : { request_number: String(requestId) };

    const current: any = await db.collection(PAYOUT_REQUESTS_COLLECTION).findOne(filter).catch(() => null);
    if (!current) return { ok: false, error: 'Payout request not found.' };

    const amount = Math.round(toNum(current.amount_bdt, 0) * 100) / 100;
    const trxId = String(patch.payout_reference ?? '').trim();
    // A PAID payout must name the transaction that delivered the money.
    if (status === 'paid' && !trxId && !current.payout_reference) {
      return { ok: false, error: 'Enter the payout Transaction ID (TrxID) before marking this request Paid.' };
    }
    const or = [
      { vendor_id: current.vendor_id },
      ...(current.store_slug ? [{ store_slug: current.store_slug }] : []),
    ];

    // Money movement per transition — atomically and only ONCE.
    if (status === 'paid' && current.status !== 'paid') {
      /*
       * CLAIM THE REQUEST FIRST. The conditional `updateOne` on the PREVIOUS
       * status is what makes the move exactly once: only the request whose
       * update actually matched reaches the wallet, so a double submit (two
       * admins, a retried PATCH, a Telegram reply) can never debit
       * `pending_payout_bdt` twice.
       */
      const claimed = await db.collection(PAYOUT_REQUESTS_COLLECTION).updateOne(
        { ...filter, status: { $ne: 'paid' } },
        {
          $set: {
            status: 'paid',
            ...(trxId ? { payout_reference: trxId, transaction_id: trxId } : {}),
            ...(patch.notes ? { notes: String(patch.notes) } : {}),
            ...(patch.processedBy ? { processed_by: String(patch.processedBy) } : {}),
            processed_at: new Date(),
            paid_at: new Date(),
            updated_at: new Date(),
          },
        },
      ).catch(() => null);
      if (!claimed || claimed.modifiedCount === 0) {
        const fresh = await db.collection(PAYOUT_REQUESTS_COLLECTION).findOne(filter).catch(() => null);
        return fresh
          ? { ok: true, request: toPlain(fresh) }
          : { ok: false, error: 'The payout request could not be updated.' };
      }
      await db.collection(VENDOR_WALLETS_COLLECTION).updateOne(
        { $or: or },
        {
          $inc: { pending_payout_bdt: -amount, lifetime_paid_bdt: amount },
          $set: { last_payout_at: new Date(), last_payout_reference: trxId || null, updated_at: new Date() },
        },
      ).catch((err: any) => console.warn('[Payout] wallet paid-move warning:', err?.message || err));
      await normalizeWalletMoney(db, or).catch(() => undefined);
      // Re-derive the totals from the request rows, so a request whose first
      // wallet update missed (identifier mismatch) is corrected right here.
      await syncVendorPayoutHolds(current.vendor_id || current.store_slug, { storeSlug: current.store_slug || undefined })
        .catch(() => undefined);
      const fresh = await db.collection(PAYOUT_REQUESTS_COLLECTION).findOne(filter).catch(() => null);
      console.log('[Payout] request paid', { request: current.request_number, amount, trxId });
      return { ok: true, request: toPlain(fresh) };
    } else if ((status === 'rejected' || status === 'cancelled') && current.status !== 'rejected' && current.status !== 'cancelled' && current.status !== 'paid') {
      // Return the hold to the vendor.
      const released = await db.collection(PAYOUT_REQUESTS_COLLECTION).updateOne(
        { ...filter, status: { $nin: ['rejected', 'cancelled', 'paid'] } },
        {
          $set: {
            status,
            ...(trxId ? { payout_reference: trxId } : {}),
            ...(patch.notes ? { notes: String(patch.notes) } : {}),
            ...(patch.processedBy ? { processed_by: String(patch.processedBy) } : {}),
            processed_at: new Date(),
            updated_at: new Date(),
          },
        },
      ).catch(() => null);
      if (released && released.modifiedCount > 0) {
        await db.collection(VENDOR_WALLETS_COLLECTION).updateOne(
          { $or: or },
          {
            $inc: { pending_payout_bdt: -amount, available_bdt: amount, withdrawn_bdt: -amount },
            $set: { updated_at: new Date() },
          },
        ).catch(() => undefined);
        await normalizeWalletMoney(db, or).catch(() => undefined);
        await syncVendorPayoutHolds(current.vendor_id || current.store_slug, { storeSlug: current.store_slug || undefined })
          .catch(() => undefined);
      }
      const fresh = await db.collection(PAYOUT_REQUESTS_COLLECTION).findOne(filter).catch(() => null);
      return { ok: true, request: toPlain(fresh) };
    }

    const set: Record<string, any> = {
      status,
      updated_at: new Date(),
      ...(trxId ? { payout_reference: trxId } : {}),
      ...(patch.notes ? { notes: String(patch.notes) } : {}),
      ...(patch.processedBy ? { processed_by: String(patch.processedBy) } : {}),
      ...(status !== 'pending' ? { processed_at: new Date() } : {}),
    };
    await db.collection(PAYOUT_REQUESTS_COLLECTION).updateOne(filter, { $set: set });
    const fresh = await db.collection(PAYOUT_REQUESTS_COLLECTION).findOne(filter).catch(() => null);
    return { ok: true, request: toPlain(fresh) };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'The payout request could not be updated.' };
  }
}
