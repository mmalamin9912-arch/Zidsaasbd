/**
 * Merchant order email — automated "new order" notification to the seller.
 *
 * Every order placed on a merchant's own storefront (`/e/:storeSlug`) or
 * created through the order API sends ONE Gmail-SMTP email (sender
 * `zidsaasbd.support@gmail.com`, via the shared `sendEmail()` transport in
 * lib/emailService.ts) to the merchant's registered address.
 *
 * WHAT THIS FILE OWNS
 * -------------------
 *   1. Look up the merchant's registered email address — from the store
 *      document in MongoDB (slug / code / id / email fast paths), then the
 *      Supabase `stores` row, then the `merchants` collection.
 *   2. Build the notification (subject + plain text + branded HTML).
 *   3. Send it through the existing Nodemailer/Gmail SMTP transport.
 *   4. Deduplicate / idempotency-check the send so a retry, a duplicate
 *      checkout POST, or a second lambda never emails the merchant twice.
 *
 * FAILURE POLICY
 * --------------
 * Nothing here is allowed to break order creation. Every function is
 * wrapped so the caller never sees a throw, and the routes call it
 * fire-and-forget (serverless functions can freeze after the response, so
 * the route awaits the helper before responding — but the helper itself is
 * still fully guarded).
 *
 * DEDUPLICATION — THREE LAYERS
 * ----------------------------
 *   1. DB claim (authoritative, cross-lambda): an atomic conditional PATCH
 *      on `public.orders.merchant_email_sent` — only the first writer gets a
 *      row back. The order write stamps `merchant_email_sent: false`; this
 *      claim flips it to `true`. Two processes racing for the same order
 *      produce exactly ONE send.
 *   2. In-process TTL map: guards the same order number from a double call
 *      within a warm lambda when Supabase is not configured.
 *   3. `emailed` flag on the returned result: lets the route log truthfully.
 *
 * If neither the DB claim nor the map is available (e.g. Supabase schema
 * has not been migrated yet), the send is attempted and the local map
 * still prevents same-process duplicates. A failed send NEVER marks the
 * order as emailed, so a genuine retry can still deliver.
 */

import { getMongoDb, getMongoUri } from './db.js';
import { ORDERS_DB_NAME } from './orderStatus.js';
import { sendEmail, buildBrandedEmailHtml, escapeHtml } from './emailService.js';

export interface MerchantOrderEmailInput {
  /** Stable order identity (order_number preferred). */
  orderNumber: string;
  /** Store identity — any of these may be supplied; all are tried. */
  storeSlug?: string;
  storeId?: string;
  storeCode?: string;
  storeName?: string;
  /** Pre-resolved recipient (skips the lookup). */
  merchantEmail?: string | null;
  customerName?: string;
  customerPhone?: string;
  customerAddress?: string;
  customerCity?: string;
  customerNote?: string;
  items?: any;
  paymentMethod?: string;
  paymentStatus?: string;
  totalBDT?: number | string;
  deliveryCharge?: number | string;
  subtotalBDT?: number | string;
  /** 'store_link' | 'marketplace' — shown in the email footer. */
  channel?: string;
  orderSource?: string;
  /** Public origin for the dashboard link (e.g. https://zidbdsaas.com). */
  dashboardUrl?: string;
  /** True when the order came from a manual/dashboard entry. */
  isManual?: boolean;
}

export interface MerchantOrderEmailResult {
  ok: boolean;
  /** True when this call actually delivered (or is the winner of the claim). */
  emailed: boolean;
  /** True when the claim found the order already emailed. */
  duplicate?: boolean;
  to?: string | null;
  provider?: string;
  error?: string;
}

/* ────────────────────────── dedup state ────────────────────────── */

const EMAILED_TTL_MS = 24 * 60 * 60 * 1000; // 24 h — matches the idempotency window
const emailedOrderKeys = new Map<string, number>();

function emailedKey(orderNumber: string): string {
  return String(orderNumber || '').replace(/^#/, '').trim().toLowerCase();
}

function wasEmailedRecently(key: string): boolean {
  if (!key) return false;
  const at = emailedOrderKeys.get(key);
  if (!at) return false;
  if (Date.now() - at > EMAILED_TTL_MS) {
    emailedOrderKeys.delete(key);
    return false;
  }
  return true;
}

function markEmailed(key: string): void {
  if (!key) return;
  emailedOrderKeys.set(key, Date.now());
  if (emailedOrderKeys.size > 2000) {
    const cutoff = Date.now() - EMAILED_TTL_MS;
    for (const [k, at] of emailedOrderKeys) {
      if (at < cutoff) emailedOrderKeys.delete(k);
    }
  }
}

function clearEmailed(key: string): void {
  if (key) emailedOrderKeys.delete(key);
}

/* ────────────────────────── helpers ────────────────────────── */

function serverSupabase(): { url: string; key: string } | null {
  const url = String(process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').trim();
  const key = String(
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.SUPABASE_ANON_KEY ||
    process.env.VITE_SUPABASE_ANON_KEY ||
    ''
  ).trim();
  if (!url || !key) return null;
  return { url: url.replace(/\/$/, ''), key };
}

function looksLikeEmail(value: unknown): string | null {
  const email = String(value ?? '').trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
}

function money(value: unknown): string {
  const n = Number(value);
  const safe = Number.isFinite(n) ? n : 0;
  return `৳${safe.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
}

function parseItems(raw: unknown): any[] {
  if (Array.isArray(raw)) return raw;
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

/* ────────────────────────── recipient lookup ────────────────────────── */

/**
 * Find the merchant's registered email address for a store.
 *
 * Order: explicit value → Mongo `stores` (slug/code/id/email) → Supabase
 * `stores` → Mongo `merchants`. Never throws.
 */
export async function findMerchantOrderEmailForStore(input: {
  storeSlug?: string;
  storeId?: string;
  storeCode?: string;
  explicit?: string | null;
}): Promise<string | null> {
  const direct = looksLikeEmail(input.explicit);
  if (direct) return direct;

  const slug = String(input.storeSlug || '').split(':')[0].trim().toLowerCase();
  const storeId = String(input.storeId || '').trim();
  const storeCode = String(input.storeCode || '').trim().toUpperCase();
  const candidates = [slug, storeId, storeCode].map((v) => v.toLowerCase()).filter(Boolean);
  const emails: string[] = [];
  const push = (doc: any) => {
    if (!doc) return;
    for (const field of ['merchant_email', 'merchantEmail', 'notification_email', 'notificationEmail', 'owner_email', 'ownerEmail', 'email', 'email_lower', 'emailLower', 'store_email', 'storeEmail']) {
      const e = looksLikeEmail((doc as any)?.[field]);
      if (e && !emails.includes(e)) emails.push(e);
    }
  };

  /* 1. MongoDB `stores` — the canonical merchant record in this deployment. */
  try {
    if (getMongoUri()) {
      const db = await getMongoDb(ORDERS_DB_NAME).catch(() => null);
      if (db) {
        const or: Record<string, any>[] = [];
        if (slug) or.push({ store_slug: slug }, { storeSlug: slug }, { slug });
        if (storeCode) or.push({ store_code: storeCode }, { storeCode });
        if (storeId) {
          or.push({ store_id: storeId }, { storeId });
          const cleanId = storeId.replace(/^store-/, '');
          if (cleanId && cleanId !== storeId) or.push({ id: cleanId }, { store_id: cleanId });
        }
        if (or.length) {
          for (const collection of ['stores', 'merchants']) {
            const doc = await db.collection(collection).findOne({ $or: or }).catch(() => null);
            push(doc);
            if (emails.length) return emails[0];
          }
        }
      }
    }
  } catch (err: any) {
    console.warn('[MerchantOrderEmail] mongo recipient lookup warning:', err?.message || err);
  }

  /* 2. Supabase `stores` — canonical for newer signups. */
  const sb = serverSupabase();
  if (sb) {
    const tryQuery = async (query: string) => {
      try {
        const res = await fetch(`${sb.url}/rest/v1/stores?${query}&limit=1`, {
          headers: { apikey: sb.key, Authorization: `Bearer ${sb.key}`, Accept: 'application/json' },
        });
        if (!res.ok) return null;
        const rows = await res.json().catch(() => []);
        return Array.isArray(rows) ? rows[0] || null : null;
      } catch {
        return null;
      }
    };
    if (slug) {
      push(await tryQuery(`store_slug=eq.${encodeURIComponent(slug)}`));
      if (emails.length) return emails[0];
    }
    if (storeCode) {
      push(await tryQuery(`store_code=eq.${encodeURIComponent(storeCode)}`));
      if (emails.length) return emails[0];
    }
    if (storeId && /^[0-9a-f-]{20,}$/i.test(storeId)) {
      push(await tryQuery(`id=eq.${encodeURIComponent(storeId)}`));
      if (emails.length) return emails[0];
    }
  }

  /* 3. Candidate email-looking identifiers themselves (a caller may pass the
   *    merchant email as the store ref). */
  for (const c of candidates) {
    const e = looksLikeEmail(c);
    if (e) return e;
  }
  return null;
}

/* ────────────────────────── idempotency claim ────────────────────────── */

/**
 * Try to claim the "email this merchant about <order>" slot.
 *
 * ATOMIC, CROSS-LAMBDA via the Supabase row the order write just upserted.
 * The claim is a conditional PATCH (`?merchant_email_sent=eq.false`) — only
 * one concurrent writer gets a row back, the losers get `[]`.
 *
 * Returns:
 *   'claimed'    → this caller is the sole winner and should send.
 *   'duplicate'  → already emailed; skip.
 *   'unavailable'→ Supabase not configured / column missing; the caller
 *                  falls back to the in-process map only.
 * Never throws.
 */
export async function claimMerchantOrderEmail(orderNumber: string): Promise<'claimed' | 'duplicate' | 'unavailable'> {
  const clean = String(orderNumber || '').replace(/^#/, '').trim();
  if (!clean) return 'unavailable';
  const sb = serverSupabase();
  if (!sb) return 'unavailable';
  try {
    const url =
      `${sb.url}/rest/v1/orders?order_number=eq.${encodeURIComponent(clean)}` +
      `&merchant_email_sent=eq.false`;
    const res = await fetch(url, {
      method: 'PATCH',
      headers: {
        apikey: sb.key,
        Authorization: `Bearer ${sb.key}`,
        'Content-Type': 'application/json',
        Prefer: 'return=representation',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        merchant_email_sent: true,
        merchant_email_sent_at: new Date().toISOString(),
      }),
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) return 'unavailable';
    const rows = await res.json().catch(() => []);
    if (Array.isArray(rows) && rows.length > 0) return 'claimed';
    // No row updated. Two possibilities: (a) already claimed by someone
    // else, or (b) no such order row (Supabase mirror skipped). Distinguish
    // them by checking the row's current state.
    const check = await fetch(
      `${sb.url}/rest/v1/orders?order_number=eq.${encodeURIComponent(clean)}&select=merchant_email_sent&limit=1`,
      { headers: { apikey: sb.key, Authorization: `Bearer ${sb.key}`, Accept: 'application/json' } }
    ).catch(() => null);
    if (check?.ok) {
      const found = await check.json().catch(() => []);
      if (Array.isArray(found) && found.length > 0) {
        return found[0]?.merchant_email_sent === true ? 'duplicate' : 'unavailable';
      }
    }
    return 'unavailable';
  } catch (err: any) {
    console.warn('[MerchantOrderEmail] claim warning:', err?.message || err);
    return 'unavailable';
  }
}

/**
 * Release a claim after a FAILED send so a genuine retry can still deliver.
 * Flips `merchant_email_sent` back to false for the exact order. Best-effort,
 * never throws.
 */
export async function releaseMerchantOrderEmailClaim(orderNumber: string): Promise<void> {
  const clean = String(orderNumber || '').replace(/^#/, '').trim();
  if (!clean) return;
  const sb = serverSupabase();
  if (!sb) return;
  try {
    await fetch(
      `${sb.url}/rest/v1/orders?order_number=eq.${encodeURIComponent(clean)}`,
      {
        method: 'PATCH',
        headers: {
          apikey: sb.key,
          Authorization: `Bearer ${sb.key}`,
          'Content-Type': 'application/json',
          Prefer: 'return=minimal',
        },
        body: JSON.stringify({
          merchant_email_sent: false,
          merchant_email_sent_at: null,
        }),
        signal: AbortSignal.timeout(6000),
      }
    );
  } catch (err: any) {
    console.warn('[MerchantOrderEmail] release claim warning:', err?.message || err);
  }
}

/* ────────────────────────── message builder ────────────────────────── */

export function buildMerchantOrderEmail(input: MerchantOrderEmailInput): {
  subject: string;
  text: string;
  html: string;
} {
  const orderNumber = String(input.orderNumber || '').replace(/^#/, '').trim();
  const storeLabel = String(input.storeName || input.storeSlug || 'Your Store').trim();
  const items = parseItems(input.items);
  const itemLines = items
    .map((line: any) => {
      const qty = Number(line?.quantity ?? line?.qty ?? 1) || 1;
      const name = String(line?.title || line?.name || line?.product_name || line?.productName || '').trim() || 'Item';
      const unit = Number(line?.unitPriceBDT ?? line?.unit_price ?? line?.priceBDT ?? line?.price ?? 0) || 0;
      const lineTotal = unit > 0 ? unit * qty : Number(line?.lineTotal ?? line?.total ?? 0) || 0;
      return { qty, name, unit, lineTotal };
    })
    .filter((x) => x.name);

  const itemsText = itemLines.length
    ? itemLines.map((x) => `  • ${x.qty} × ${x.name}${x.lineTotal ? ` — ${money(x.lineTotal)}` : ''}`).join('\n')
    : '  (item details unavailable)';

  const customerAddress =
    [input.customerAddress, input.customerCity].map((v) => String(v || '').trim()).filter(Boolean).join(', ') || '—';
  const paymentMethod = String(input.paymentMethod || 'COD').trim() || 'COD';
  const paymentStatus = String(input.paymentStatus || '').trim();
  const total = Number(input.totalBDT ?? 0) || 0;
  const delivery = Number(input.deliveryCharge ?? 0) || 0;
  const subtotal = Number(input.subtotalBDT ?? 0) || 0;

  const subject = `🛒 New Order #${orderNumber} — ${money(total)} — ${storeLabel}`;
  const channelLabel = String(input.channel || '').toLowerCase() === 'marketplace' ? 'Marketplace Order' : 'Store Order';

  const text = [
    `A new order has been placed on your store ${storeLabel}.`,
    '',
    `Order ID:        #${orderNumber}`,
    `Store:           ${storeLabel}${input.storeSlug ? ` (${input.storeSlug})` : ''}`,
    `Channel:         ${channelLabel}`,
    '',
    'Customer',
    `  Name:          ${String(input.customerName || '—')}`,
    `  Phone:         ${String(input.customerPhone || '—')}`,
    `  Address:       ${customerAddress}`,
    ...(input.customerNote ? [`  Note:          ${input.customerNote}`] : []),
    '',
    'Items',
    itemsText,
    '',
    ...(subtotal > 0 ? [`Subtotal:        ${money(subtotal)}`] : []),
    ...(delivery > 0 ? [`Delivery:        ${money(delivery)}`] : []),
    `Payment Method:  ${paymentMethod}${paymentStatus ? ` (${paymentStatus})` : ''}`,
    `Total:           ${money(total)}`,
    '',
    input.dashboardUrl
      ? `Open your dashboard to manage this order: ${input.dashboardUrl}`
      : 'Open your Zid BD merchant dashboard to manage this order.',
    '',
    '— Zid SaaS BD automated order notification',
  ].join('\n');

  const rows: Array<[string, string]> = [
    ['Order ID', `#${orderNumber}`],
    ['Store', `${storeLabel}${input.storeSlug ? ` (${input.storeSlug})` : ''}`],
    ['Channel', channelLabel],
    ['Customer', String(input.customerName || '—')],
    ['Phone', String(input.customerPhone || '—')],
    ['Address', customerAddress],
    ...(input.customerNote ? [['Note', String(input.customerNote)] as [string, string]] : []),
    ['Payment Method', `${paymentMethod}${paymentStatus ? ` (${paymentStatus})` : ''}`],
    ...(subtotal > 0 ? [['Subtotal', money(subtotal)] as [string, string]] : []),
    ...(delivery > 0 ? [['Delivery', money(delivery)] as [string, string]] : []),
    ['Total', money(total)],
  ];

  const tableHtml =
    `<table style="width:100%;border-collapse:collapse;font-size:14px;margin:0 0 12px;">` +
    rows
      .map(
        ([label, value]) =>
          `<tr><td style="padding:7px 0;color:#64748b;white-space:nowrap;vertical-align:top;">${escapeHtml(label)}</td>` +
          `<td style="padding:7px 0;color:#f1f5f9;font-weight:600;">${escapeHtml(value)}</td></tr>`
      )
      .join('') +
    `</table>`;

  const itemsHtml =
    `<div style="margin:8px 0 18px;">` +
    `<div style="color:#94a3b8;font-size:13px;margin-bottom:6px;">Items</div>` +
    (itemLines.length
      ? `<ul style="margin:0;padding-left:18px;color:#e2e8f0;">` +
      itemLines
        .map(
          (x) =>
            `<li style="margin:0 0 6px;">${escapeHtml(x.qty)} × ${escapeHtml(x.name)}` +
            (x.lineTotal ? ` <span style="color:#cbd5e1;">— ${escapeHtml(money(x.lineTotal))}</span>` : '') +
            `</li>`
        )
        .join('') +
      `</ul>`
      : `<div style="color:#64748b;">Item details unavailable</div>`) +
    `</div>`;

  const html = buildBrandedEmailHtml({
    heading: `New ${channelLabel} — #${escapeHtml(orderNumber)}`,
    bodyHtml:
      `<p style="margin:0 0 14px;color:#cbd5e1;">A new order has been placed on <b>${escapeHtml(storeLabel)}</b>.</p>` +
      tableHtml +
      itemsHtml,
    actionUrl: input.dashboardUrl || null,
    actionLabel: 'Open Orders Dashboard',
    footerNote: `Sent automatically to the merchant when order #${orderNumber} was placed on ${storeLabel}.`,
  });

  return { subject, text, html };
}

/* ────────────────────────── main entry ────────────────────────── */

/**
 * Send the automated "new order" email to a merchant store's registered
 * address. Never throws. Deduplicates by order number.
 */
export async function sendMerchantOrderEmail(
  input: MerchantOrderEmailInput
): Promise<MerchantOrderEmailResult> {
  const orderNumber = String(input.orderNumber || '').replace(/^#/, '').trim();
  if (!orderNumber) return { ok: false, emailed: false, error: 'An order number is required.' };
  const key = emailedKey(orderNumber);

  // Fast path: already emailed in this process.
  if (wasEmailedRecently(key)) {
    return { ok: true, emailed: false, duplicate: true, error: 'Merchant email already attempted for this order.' };
  }

  try {
    const to = await findMerchantOrderEmailForStore({
      storeSlug: input.storeSlug,
      storeId: input.storeId,
      storeCode: input.storeCode,
      explicit: input.merchantEmail,
    });
    if (!to) {
      console.warn('[MerchantOrderEmail] skipped — no merchant email found for store:', {
        orderId: orderNumber,
        order: orderNumber,
        storeSlug: input.storeSlug || '(empty)',
        storeId: input.storeId || '(empty)',
        storeCode: input.storeCode || '(empty)',
      });
      return { ok: false, emailed: false, error: 'No merchant email address found for this store.' };
    }

    /* Dedup layer 1: DB claim. Only proceed when the claim is 'claimed' or
     * the column is unavailable (pre-migration); skip on 'duplicate'. */
    const claim = await claimMerchantOrderEmail(orderNumber);
    if (claim === 'duplicate') {
      markEmailed(key); // keep in-memory in sync too
      return { ok: true, emailed: false, duplicate: true, to };
    }

    /* Dedup layer 2: in-process map (covers the no-Supabase case). */
    if (claim === 'unavailable' && wasEmailedRecently(key)) {
      return { ok: true, emailed: false, duplicate: true, to };
    }

    const message = buildMerchantOrderEmail({ ...input, orderNumber });
    // Mark BEFORE the await so a same-process concurrent call cannot race.
    markEmailed(key);

    try {
      /*
       * Bounded send: Gmail SMTP can hang on a bad network, and this helper is
       * awaited by the order route. Racing a 10s timeout guarantees a stuck
       * SMTP socket can never hold the checkout response indefinitely. On
       * timeout the send is abandoned (logged), never thrown.
       */
      const result = await Promise.race([
        sendEmail({
          to,
          subject: message.subject,
          text: message.text,
          html: message.html,
        }),
        new Promise<{ ok: false; error: string }>((resolve) => {
          setTimeout(() => resolve({ ok: false, error: 'Email send timed out after 10s.' }), 10_000);
        }),
      ]);
      if (result?.ok) {
        console.log('[MerchantOrderEmail] sent:', { order: orderNumber, to, provider: result.provider });
        return { ok: true, emailed: true, to, provider: result.provider };
      }
      // Delivery failed (SMTP down, invalid recipient, etc.). Release both the
      // in-process mark AND the DB claim so a genuine retry can still deliver
      // — and, importantly, the order creation is unaffected.
      clearEmailed(key);
      if (claim === 'claimed') await releaseMerchantOrderEmailClaim(orderNumber);
      console.warn('[MerchantOrderEmail] not delivered:', { order: orderNumber, to, error: result?.error });
      return { ok: false, emailed: false, to, error: result?.error || 'Email delivery failed.' };
    } catch (sendErr: any) {
      clearEmailed(key);
      if (claim === 'claimed') await releaseMerchantOrderEmailClaim(orderNumber);
      console.warn('[MerchantOrderEmail] send threw (ignored):', sendErr?.message || sendErr);
      return { ok: false, emailed: false, to, error: sendErr?.message || 'Email send threw.' };
    }
  } catch (err: any) {
    // Absolutely never let an email problem surface to the order path.
    console.warn('[MerchantOrderEmail] unexpected error (ignored):', err?.message || err);
    return { ok: false, emailed: false, error: err?.message || 'Merchant email failed.' };
  }
}

export default {
  sendMerchantOrderEmail,
  findMerchantOrderEmailForStore,
  claimMerchantOrderEmail,
  releaseMerchantOrderEmailClaim,
  buildMerchantOrderEmail,
};
