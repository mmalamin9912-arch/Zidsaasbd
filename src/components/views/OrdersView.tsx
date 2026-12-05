import React, { useState, useMemo, useEffect, useRef, useCallback } from 'react';
import { Order, OrderItem } from '../../types';
import {
  safeAmount,
  safeDate,
  toNumber,
  normalizeOrder,
  normalizeOrders,
  canonicalStatusOf,
  isManualOrder,
  isMarketplaceOrder,
  vendorCanEditPaymentStatus,
  vendorMaySetPaymentStatus,
  VENDOR_PAYMENT_LOCK_REASON,
} from '../../utils/orderUtils';
import SafeImage from '../SafeImage';
import { useToast } from '../ToastProvider';
import { loadCourierConfig } from '../../lib/logisticsApi';
// Cross-tab order invalidation — a checkout in another tab refetches this table
// immediately instead of waiting out the poll interval.
import { subscribeOrdersChanged, notifyOrdersChanged } from '../../lib/orderSync';
// A4 print template + shared token/QR helpers (see components/orders/PrintLabel.tsx).
import { buildA4InvoiceHtml, resolvePrintStoreInfo, getOrderToken, generateQRCodeSVG } from '../orders/PrintLabel';
// F-commerce share helpers: invoice/tracking links + Messenger message builder.
import {
  buildMessengerOrderMessage,
  buildOrderInvoiceUrl,
  openMessengerChat,
  copyToClipboard,
} from '../../lib/orderShareLinks';
import {
  ShoppingBag,
  Loader2,
  Lock,
  Search,
  Filter,
  Truck,
  MapPin,
  CheckCircle2,
  Send,
  PhoneCall,
  Plus,
  ChevronDown,
  ChevronUp,
  X,
  AlertCircle,
  Download,
  ArrowUpDown,
  Tag,
  Phone,
  MessageSquare,
  Globe,
  Smartphone,
  CreditCard,
  Building2,
  Check,
  RefreshCw,
  Copy,
  ExternalLink,
  SlidersHorizontal,
  Store,
  PackageCheck,
  Printer,
  FileText,
  Calendar,
  Clock,
  DollarSign,
  Layers,
  ShieldCheck,
  ShieldAlert,
  Shield,
  RotateCcw,
  Trash2,
  AlertTriangle
} from 'lucide-react';

// Convert File to base64 string
function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.readAsDataURL(file);
    reader.onload = () => resolve(reader.result?.toString().split(',')[1] || '');
    reader.onerror = error => reject(error);
  });
}

// Courier label upload state
//
// NOTE: this state lives INSIDE the OrdersView component (see the `useState`
// block further down). It used to be declared here, at module scope — calling a
// hook outside a component makes React 19 read the internal dispatcher before
// ReactDOM has installed it, so simply importing this module threw
// `Cannot read properties of null (reading 'useState')` and the whole app
// (every route, including /dashboard/mystore) failed to mount.


// `getOrderToken` / `generateQRCodeSVG` moved to ../orders/PrintLabel so the
// A4 print document and these on-screen previews share one implementation.

interface OrdersViewProps {
  orders: Order[];
  onUpdateOrders: (orders: Order[]) => void;
  merchantId?: string;
  /** Active store slug — sent alongside merchantId so the server can match an
   *  order by store_slug even when the checkout only knew the slug. */
  storeSlug?: string;
  /**
   * Incremented by the header bell when a "New Return Request…" notification is
   * clicked. The first value is ignored (it is the initial state); every bump
   * opens the Returns Requests sub-menu without a full page reload.
   */
  openReturnsSignal?: number;
  /**
   * Pure state sync used by the BACKGROUND POLLS (orders + returns ticks).
   *
   * `onUpdateOrders` is App's `handleUpdateOrders`, which not only sets state
   * but POSTs the WHOLE list back to /api/orders. Routing the poll through it
   * created an infinite API loop: every GET wrote the same rows back, the
   * write changed the server payload, and the next GET saw "new" data —
   * GET → POST → GET forever, several times a minute, with no user action.
   *
   * The poll must therefore be READ-ONLY: it receives `setOrders` here and
   * never persists. Merchant-initiated changes keep using `onUpdateOrders`
   * (which persists on demand). Falls back to `onUpdateOrders` when omitted so
   * callers that don't pass it behave exactly as before.
   */
  onSyncOrders?: (orders: Order[] | ((prev: Order[]) => Order[])) => void;
  setOrders?: React.Dispatch<React.SetStateAction<Order[]>>;
  /**
   * Hydration gate from App: false while the first /api/orders request for the
   * current store is still in flight. Status-tab count pills render a pulsing
   * `…` instead of `0` during that window, so a fresh login never flashes an
   * "empty" orders page before the first real count lands.
   * Defaults to `true` (counts ready) for callers that don't track hydration.
   */
  /**
   * Messenger Page ID for the merchant's page, when one is configured.
   *
   * Used by the "Share to Messenger" action: the invoice text is always copied
   * to the clipboard, and when this id is present the chat is opened directly so
   * the merchant can paste it with one tap. Optional — the share still works as
   * copy-only when absent.
   */
  facebookPageId?: string;
  ordersHydrated?: boolean;
}

export type OrderSubMenu = 'all' | 'manual' | 'abandoned' | 'returns';

/**
 * One customer return request, as served by GET /api/returns.
 *
 * Backs the dedicated "Returns Requests" tab: the row shows who asked for what
 * and why, and the Approve / Reject buttons PATCH the status back so it lands
 * on the customer's own tracking timeline (see PATCH /api/returns/:id).
 */
export interface ReturnRequest {
  id: string;
  orderId: string;
  orderNumber: string;
  productId: string;
  productName: string;
  reason: string;
  note?: string;
  image?: string;
  status: 'Pending' | 'Approved' | 'Rejected' | 'Refunded';
  token: string;
  customerName: string;
  customerPhone: string;
  createdAt: string;
}

/** Return status → badge classes, kept semantic and shared by every row. */
const RETURN_BADGE: Record<ReturnRequest['status'], string> = {
  Pending: 'bg-amber-500/15 text-amber-300 border-amber-500/40',
  Approved: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40',
  Rejected: 'bg-rose-500/15 text-rose-300 border-rose-500/40',
  Refunded: 'bg-[#161a26]/15 text-[#8b5cf6] border-[#161a26]/40',
};

/**
 * Background poll cadence for the Orders page (ms).
 *
 * 30s sits inside the requested 30–60s band: fast enough for an order placed
 * from another device / the storefront to surface promptly, slow enough that
 * the Network tab is not a continuous stream of `orders?merchant_id=…`
 * requests. Every tick is read-only and NO-OPs (no setState, no re-render)
 * when the payload matches the last synced signature, so a quiet minute
 * costs nothing. Explicit merchant actions (status changes, courier booking,
 * deletes) and the tab-count probe still refresh immediately.
 */
/*
 * There is deliberately NO polling interval constant here.
 *
 * The order list and the returns list are each fetched ONCE when the view
 * mounts. Background timers were removing the merchant's ability to read the
 * page (each tick replaced `orders`, re-running every dependent effect) and
 * hammering the API. Freshness is on demand: the Refresh button, the
 * `subscribeOrdersChanged` event fired by an in-app write, or a remount.
 */

export type StatusTab =
  | 'All'
  | 'New'
  | 'Preparing'
  | 'Ready'
  | 'In delivery'
  | 'Completed'
  | 'Cancelled'
  | 'Processing reverse'
  | 'Partially Reversed'
  | 'Reversed';

const STATUS_TABS: StatusTab[] = [
  'All',
  'New',
  'Preparing',
  'Ready',
  'In delivery',
  'Completed',
  'Cancelled',
  'Processing reverse',
  'Partially Reversed',
  'Reversed'
];

/** One abandoned checkout awaiting recovery. */
interface AbandonedCart {
  id: string;
  name: string;
  phone: string;
  item: string;
  price: number;
  leftTime: string;
  stage: string;
}

const ABANDONED_CARTS: AbandonedCart[] = [
  { id: 'AC-991', name: 'Farhana Rahman', phone: '+8801722883344', item: 'Handcrafted Muslin Saree', price: 5650, leftTime: '2 hours ago', stage: 'Left at bKash screen' },
  { id: 'AC-992', name: 'Tanvir Hossain', phone: '+8801811445566', item: 'Jamdani Silk Panjabi', price: 3200, leftTime: '5 hours ago', stage: 'Left at Address step' },
  { id: 'AC-993', name: 'Nabila Chowdhury', phone: '+8801900889900', item: 'Handmade Leather Shoes', price: 4120, leftTime: 'Yesterday', stage: 'Left at COD confirmation' },
];

export const OrdersView: React.FC<OrdersViewProps> = ({
  orders,
  onUpdateOrders,
  merchantId,
  storeSlug,
  openReturnsSignal,
  onSyncOrders,
  setOrders,
  facebookPageId,
  ordersHydrated = true,
}) => {
  /*
   * THE LOADER MUST NEVER BECOME A PERMANENT STATE.
   *
   * `ordersHydrated` is driven by the parent's /api/orders request. If that
   * request is skipped, aborted or never starts (a superseded effect, an
   * identity that resolved after the effect guard ran, a cold start that never
   * answers), the flag stays `false` and this view renders
   * "Loading your orders…" forever with no way out.
   *
   * A bounded watchdog releases it after ORDER_HYDRATION_TIMEOUT_MS — well past
   * any real response — so the table (and any already-cached rows) is shown
   * instead of a spinner that never stops.
   */
  const ORDER_HYDRATION_TIMEOUT_MS = 20000;
  const [hydrationTimedOut, setHydrationTimedOut] = useState(false);
  useEffect(() => {
    if (ordersHydrated) {
      setHydrationTimedOut(false);
      return;
    }
    const timer = setTimeout(() => setHydrationTimedOut(true), ORDER_HYDRATION_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [ordersHydrated]);

  /** In-memory cache of the last loaded orders, keyed by store. Persists across
   *  tab switches (Wallet ↔ Orders) so the merchant never sees
   *  "Loading your orders…" when returning to the Orders tab. */
  const ordersCacheRef = useRef<Order[] | null>(null);
  const storeKeyRef = useRef<string>('');
  const currentStoreKey = [merchantId, storeSlug].join('|');
  if (storeKeyRef.current !== currentStoreKey) {
    storeKeyRef.current = currentStoreKey;
    ordersCacheRef.current = null; // new store → clear cache
  }
  // Cache the latest non-empty orders payload.
  if (orders && orders.length > 0) {
    ordersCacheRef.current = orders;
  }
  // Prefer cached orders when the prop is empty (tab switch remount).
  const displayOrders = orders && orders.length > 0 ? orders : ordersCacheRef.current || [];
  const showOrders = ordersHydrated || hydrationTimedOut || (displayOrders.length > 0);
  const toast = useToast();
  const channelRef = useRef<any>(null);

  // ── Optimistic-update bookkeeping ─────────────────────────────────────────
  //
  // Status/Payment/Courier buttons paint the new value immediately and write to
  // Mongo in the background. The 4-second poll below treats the server list as
  // authoritative, so a poll that lands BETWEEN the optimistic paint and the
  // server confirming the write would visibly revert the badge and then snap it
  // back — the "flicker" this ref exists to prevent.
  //
  // `pendingWritesRef` counts in-flight writes per order id. While an order has a
  // pending write, the poll's version of that one row is DISCARDED and the local
  // (already-painted) row is kept. Every other order still syncs normally, so a
  // new order placed on the storefront still appears promptly.
  const pendingWritesRef = useRef<Record<string, number>>({});
  // Orders whose last write FAILED — their local value is wrong, so the next poll
  // must be allowed to overwrite it (that is the graceful revert).
  const failedWritesRef = useRef<Record<string, boolean>>({});
  // The latest server snapshot, so a write can be replayed against fresh data
  // without depending on a possibly-stale `orders` closure.
  const latestOrdersRef = useRef<Order[]>(orders);
  // Reactive mirror of `pendingWritesRef`, so a row can show a "saving" spinner.
  // The ref is the source of truth (it is read by the poll); this state exists
  // purely to trigger a repaint.
  const [savingOrderIds, setSavingOrderIds] = useState<string[]>([]);

  useEffect(() => {
    latestOrdersRef.current = orders;
  }, [orders]);

  /** Mark an order as having a write in flight. */
  const beginWrite = (orderId: string) => {
    pendingWritesRef.current[orderId] = (pendingWritesRef.current[orderId] || 0) + 1;
    delete failedWritesRef.current[orderId];
    setSavingOrderIds(Object.keys(pendingWritesRef.current));
  };

  /** Release an order's write claim; `failed` allows the poll to correct it. */
  const endWrite = (orderId: string, failed: boolean) => {
    const next = (pendingWritesRef.current[orderId] || 1) - 1;
    if (next <= 0) {
      delete pendingWritesRef.current[orderId];
    } else {
      pendingWritesRef.current[orderId] = next;
    }
    if (failed) failedWritesRef.current[orderId] = true;
    setSavingOrderIds(Object.keys(pendingWritesRef.current));
  };

  /**
   * Merge a polled server list while preserving any locally-painted rows that
   * still have a write in flight.
   *
   * READ-ONLY sync: polls call `syncOrders`, which is `onSyncOrders` (a bare
   * state setter — no network side effect). `onUpdateOrders` persists the list
   * and is reserved for explicit merchant actions; using it for poll merges is
   * what produced the endless GET → POST loop.
   */
  // Set inside the polling effect so the toolbar's manual refresh can invoke
  // the SAME fetch (with its signature cache and merge rules) on demand.
  const fetchLiveOrdersRef = useRef<() => void>(() => undefined);

  const syncOrders = onSyncOrders || onUpdateOrders;
  const mergeServerOrders = (serverOrders: Order[]) => {
    // Deduplicate incoming serverOrders by unique ID
    const dedupedServerOrders = Array.from(new Map(serverOrders.map(item => [item.id, item])).values());
    let currentServerOrders = dedupedServerOrders;
    if (deletingIdsRef.current.size > 0) {
      currentServerOrders = currentServerOrders.filter(o => !deletingIdsRef.current.has(o.id));
    }
    const pending = pendingWritesRef.current;
    const rejected = failedWritesRef.current;
    const hasPending = Object.keys(pending).length > 0;
    const hasRejected = Object.keys(rejected).length > 0;

    // Fast path: nothing in flight and nothing to revert.
    if (!hasPending && !hasRejected) {
      syncOrders(currentServerOrders);
      return;
    }

    const localById = new Map<string, Order>(latestOrdersRef.current.map(o => [o.id, o]));
    const merged = currentServerOrders.map(serverOrder => {
      const local = localById.get(serverOrder.id);
      if (!local) return serverOrder;
      // Keep the optimistically painted row until its write settles.
      if (pending[serverOrder.id]) return { ...serverOrder, ...local, id: serverOrder.id };
      if (rejected[serverOrder.id]) {
        // The write failed — accept server truth and clear the marker so the row
        // syncs normally from here on.
        delete rejected[serverOrder.id];
      }
      return serverOrder;
    });

    // Preserve rows that were optimistically added locally (e.g. a duplicated or
    // manually created order) until the server list catches up.
    const serverIds = new Set(currentServerOrders.map(o => o.id));
    const localOnly = latestOrdersRef.current.filter(
      o => !serverIds.has(o.id) && pending[o.id]
    );

    const fullList = localOnly.length ? [...localOnly, ...merged] : merged;
    const dedupedFullList = Array.from(new Map(fullList.map(item => [item.id, item])).values());
    syncOrders(dedupedFullList);
  };

  // ── Filter / view state ─────────────────────────────────────────────────────
  //
  // Declared ABOVE the polling effects below: the tab-count probe reads
  // `subMenu` / `statusTab` / `searchQuery`, and a `useEffect` referencing a
  // `const` declared further down the component body is a temporal-dead-zone
  // error at runtime, not just a lint warning.

  // Sub-menu state
  const [subMenu, setSubMenu] = useState<OrderSubMenu>('all');

  // ── Return requests (drives the "Returns Requests" tab + its badge) ────────
  // Fetched from Mongo via GET /api/returns and polled, so a request submitted
  // by a customer lands here without the merchant refreshing the page.
  const [returnRequests, setReturnRequests] = useState<ReturnRequest[]>([]);
  // Return id → the decision in flight, so only that row's button spins.
  const [returnDecisionBusy, setReturnDecisionBusy] = useState<Record<string, string>>({});
  const pendingReturns = useMemo(
    () => returnRequests.filter((r) => r.status === 'Pending').length,
    [returnRequests]
  );

  // Active Status Tab state
  const [statusTab, setStatusTab] = useState<StatusTab>('All');

  // Controls state
  const [searchQuery, setSearchQuery] = useState('');
  const [sortBy, setSortBy] = useState<'newest' | 'oldest' | 'amount_high' | 'amount_low'>('newest');
  const [isFilterModalOpen, setIsFilterModalOpen] = useState(false);
  const [filterSource, setFilterSource] = useState<string>('All');
  // Order source type: Marketplace vs Store-link (custom storefront link / manual / POS).
  const [sourceTypeTab, setSourceTypeTab] = useState<'All' | 'Marketplace' | 'Store-link'>('All');
  const [filterPlatform, setFilterPlatform] = useState<string>('All');
  const [filterPaymentMethod, setFilterPaymentMethod] = useState<string>('All');
  const [filterPaymentStatus, setFilterPaymentStatus] = useState<string>('All');
  const [filterCourier, setFilterCourier] = useState<string>('All');

  /**
   * LIVE SYNC STATE — shown in the toolbar so "is this list current?" is
   * answerable at a glance.
   *
   * `live`     the last poll was served by the database;
   * `degraded` the API answered from its cache (a Mongo outage); the rows are
   *            still real, just possibly a few seconds behind;
   * `error`    the request failed; the table is showing its last good copy.
   *
   * Before this existed every failure path only `console.warn`ed, so a merchant
   * whose API was failing saw a normal-looking table and assumed it was current.
   */
  const [liveSync, setLiveSync] = useState<{
    state: 'live' | 'degraded' | 'error';
    at: number;
    message?: string;
  }>({ state: 'live', at: 0 });

  // Courier Labels state — fetched from server for each order
  const [courierLabels, setCourierLabels] = useState<Record<string, any[]>>({});
  const [fetchingLabels, setFetchingLabels] = useState<Record<string, boolean>>({});
  const [isRefreshing, setIsRefreshing] = useState(false);

  /** Manual refresh: re-fetch live orders from MongoDB and refresh the cache. */
  const handleRefreshOrders = async () => {
    setIsRefreshing(true);
    try {
      await fetchLiveOrdersRef.current();
    } catch (err) {
      console.warn('Manual order refresh failed:', err);
    } finally {
      setIsRefreshing(false);
    }
  };

  // Courier label upload state
  const [showLabelModal, setShowLabelModal] = useState<{ orderId: string; orderNumber: string } | null>(null);
  const [labelFile, setLabelFile] = useState<File | null>(null);
  const [labelNote, setLabelNote] = useState('');
  const [uploadingLabel, setUploadingLabel] = useState<string | null>(null);

  // Courier/pickup status state
  const [showCourierStatusModal, setShowCourierStatusModal] = useState<{ orderId: string; orderNumber: string } | null>(null);
  const [courierStatus, setCourierStatus] = useState<string | null>(null);
  const [updatingCourierStatus, setUpdatingCourierStatus] = useState<string | null>(null);

  // Fetch courier labels for an order from the server
  const fetchCourierLabels = useCallback(async (orderId: string, storeSlug: string) => {
    if (fetchingLabels[orderId]) return;
    setFetchingLabels(prev => ({ ...prev, [orderId]: true }));
    try {
      const res = await fetch(`/api/orders/${encodeURIComponent(orderId)}/courier-labels?store_slug=${encodeURIComponent(storeSlug)}`);
      const data = await res.json();
      if (data.ok) {
        setCourierLabels(prev => ({ ...prev, [orderId]: data.labels || [] }));
      }
    } catch (err) {
      console.warn('[OrdersView] Failed to fetch courier labels:', err);
    } finally {
      setFetchingLabels(prev => ({ ...prev, [orderId]: false }));
    }
  }, [fetchingLabels, storeSlug]);

  /**
   * Load the labels the Super Admin attached to each DISPATCHED order.
   *
   * The state and the fetch already existed here but were never called, so an
   * Admin-uploaded courier label never reached the merchant's dashboard. Each
   * order is fetched at most once per mount (tracked in a ref, not in state, so
   * `fetchCourierLabels` changing identity cannot re-trigger the effect in a
   * loop).
   */
  const labelsRequestedRef = useRef<Set<string>>(new Set());
  /** Last courier status seen per order — drives the in-app courier toast. */
  const courierStatusSnapshotRef = useRef<Record<string, string>>({});
  useEffect(() => {
    /*
     * Fetch labels for every order the courier ledger has touched — NOT only
     * the ones with a tracking code.
     *
     * A dispatch that failed (Steadfast 401) or needed manual entry has NO
     * tracking id, yet the admin may still upload the label/screenshot to the
     * ledger row. Keying on trackingCode alone hid exactly those labels from the
     * merchant, so the courier status/error fields count too.
     */
    const dispatched = (orders || []).filter(
      (o: any) => o && (
        o.trackingCode || o.tracking_code || o.tracking_id || o.trackingId ||
        o.courierStatus || o.courier_status ||
        o.courierLastError || o.courier_last_error ||
        o.needsManualEntry === true || o.needs_manual_entry === true
      ),
    );
    if (dispatched.length === 0) return;
    const storeRef = String(storeSlug || merchantId || '').trim();
    for (const o of dispatched) {
      const id = String((o as any).id || (o as any).orderNumber || '').trim();
      if (!id || labelsRequestedRef.current.has(id)) continue;
      labelsRequestedRef.current.add(id);
      void fetchCourierLabels(id, storeRef);
    }
  }, [orders, storeSlug, merchantId, fetchCourierLabels]);

  // Live polling effect for orders sync from MongoDB.
  // Uses the flexible GET /api/orders endpoint and sends BOTH merchant_id and
  // store_slug, so an order placed by the storefront (which may only carry the
  // slug) is still matched for this merchant's dashboard.
  useEffect(() => {
    if (!merchantId && !storeSlug) return;
    // Signature of the last server list we applied. A tick that brings nothing
    // new must NOT touch state: re-setting `orders` (fresh array identity) used
    // to re-fire every `[orders]` effect — the fraud-check probe, the counts,
    // the filter memos — on every tick, which is what made the page look like
    // it was fetching endlessly even when the database had not changed.
    let lastSyncedSignature = '';
    /*
     * LATE ANSWERS FOR A PREVIOUS STORE MUST BE DISCARDED.
     *
     * The effect re-runs when `merchantId` / `storeSlug` change (a stored
     * session has no slug until the server profile arrives), and the old
     * request kept running. If its (empty, placeholder-identity) answer landed
     * LAST it replaced the new store's rows — the table then showed 0 orders
     * until a manual refresh. `stale` is set by the cleanup below and every
     * state write in this function checks it.
     */
    let stale = false;
    // Exposed to the manual-refresh button (below) without re-running this
    // effect — calling `notifyOrdersChanged` from the same tab would just be a
    // slower way of invoking this function.
    fetchLiveOrdersRef.current = () => { void fetchLiveOrders(); };
    const fetchLiveOrders = async () => {
      try {
        const params = new URLSearchParams();
        /*
         * Both identities, as repeated params — the server treats them as an
         * `$or`, so sending both can only broaden the match. This poll and the
         * initial load in App.tsx must ask the SAME question, or the table
         * renders rows and then the poll replaces them with an empty list.
         */
        for (const value of [merchantId, storeSlug]) {
          const ref = String(value ?? '').trim();
          if (!ref) continue;
          params.append('merchant_id', ref);
          params.append('store_slug', ref);
          params.append('storeRef', ref);
        }
        // NOTE: deliberately NOT sending subMenu/statusTab/search here. This
        // poll owns the authoritative list held in app state; narrowing it to
        // the active tab would delete the other rows from the list and break
        // the status counts and every other tab. The tab's own Mongo query runs
        // in `serverTabCount` below.
        // `cache: 'no-store'` plus the server's global no-store headers (the
        // Express equivalent of force-dynamic) guarantee every poll reads the
        // live database — a cached EMPTY answer is what made orders disappear.
        const res = await fetch(`/api/orders${params.toString() ? `?${params.toString()}` : ''}`, { cache: 'no-store' });
        if (stale) return;
        if (!res.ok) {
          // A real failure must be VISIBLE. The list is kept (stale-but-present
          // beats an empty table) but the merchant is told the table is not
          // current, and the poll keeps retrying on its normal cadence.
          console.warn(`Live order fetch returned ${res.status} — keeping the current list.`);
          setLiveSync({ state: 'error', at: Date.now(), message: `Server responded ${res.status}` });
          return;
        }
        const data = await res.json();
        if (stale) return;
        // GET /api/orders returns a plain array; a degraded/failed shape carries
        // `{ ok: false, orders: [] }`. Read the array either way so the table is
        // never handed a non-array.
        const rows = Array.isArray(data) ? data : Array.isArray((data as any)?.orders) ? (data as any).orders : null;
        if (!rows) {
          setLiveSync({ state: 'error', at: Date.now(), message: 'Unexpected response shape' });
          return;
        }

        /*
         * ── Keep-previous-ONLY-when-degraded ────────────────────────────────
         *
         * The previous guard treated "empty array + no X-Orders-* headers" as a
         * degraded answer and kept the old rows. But a legitimate empty list
         * (the store truly has no orders, or every row was filtered out by a
         * server-side limit) also arrives that way whenever a proxy or an older
         * deploy drops the headers — and then the table showed STALE orders
         * forever, while the "pending verification" badge and the tab counts
         * (computed from fresher probes) disagreed with it. That mismatch is
         * the "orders keep disappearing / reappearing" flapping.
         *
         * The server sets `X-Orders-Degraded: true` explicitly when a Mongo read
         * failed. That flag — and only that flag — means "do not trust this
         * list". An empty list without it IS the truth for this store.
         */
        const degraded = res.headers.get('X-Orders-Degraded') === 'true';
        if (degraded) {
          console.warn('Orders poll was degraded — keeping the current orders.');
          setLiveSync({ state: 'degraded', at: Date.now(), message: 'Database unavailable' });
          return;
        }
        setLiveSync({ state: 'live', at: Date.now() });

        const signature = JSON.stringify(rows);
        // Reconcile on every tick while a write is in flight or a previous
        // write failed: the merge keeps optimistically painted rows and lets
        // server truth revert the failed ones. Identical payloads with no
        // writes pending are skipped entirely — no setState, no re-render,
        // no dependent effect re-runs.
        const writesInFlight =
          Object.keys(pendingWritesRef.current).length > 0 ||
          Object.keys(failedWritesRef.current).length > 0;
        if (signature === lastSyncedSignature && !writesInFlight) return;
        lastSyncedSignature = signature;

        // Apply the authoritative server list even when empty, so a deleted or
        // reassigned order does not linger in the dashboard view. Normalize
        // raw Mongo rows into the UI `Order` shape first — otherwise the table
        // renders `undefined.toLocaleString()` and blanks the whole app.
        // The merge is a READ-ONLY sync (onSyncOrders) — the poll never writes
        // the list back to the server.
        const normalized = normalizeOrders(rows);
        const uniqueFetched = Array.from(new Map(normalized.map(item => [item.id, item])).values());

        /*
         * IN-APP COURIER NOTIFICATION.
         *
         * The Admin can change a courier status or upload a label at any time.
         * The same data now arrives on the order objects (server-side ledger
         * merge), so a status that differs from the last sync is surfaced as a
         * toast — the shopkeeper sees the change without hunting for the row.
         * Compared against the previous snapshot so a refresh does not re-toast.
         */
        try {
          const previous = courierStatusSnapshotRef.current;
          const next: Record<string, string> = {};
          for (const o of uniqueFetched as any[]) {
            const id = String(o?.id || o?.orderNumber || '').trim();
            const status = String(o?.courierStatus || o?.courier_status || '').trim();
            if (!id || !status) continue;
            next[id] = status;
            const before = previous[id];
            if (before !== undefined && before !== status) {
              const problem = /cancell?ed|reject|return|issue|fail|hold/i.test(status);
              const reason = String(o?.cancellationReason || o?.cancellation_reason || o?.statusNote || o?.status_note || '').trim();
              if (problem) {
                toast.error(`Courier ${status}: ${o?.orderNumber || id}`, {
                  description: reason || 'Open the order to see the details.',
                });
              } else {
                toast.success(`Courier status updated: ${status}`, {
                  description: `${o?.orderNumber || id}${reason ? ` — ${reason}` : ''}`,
                });
              }
            }
          }
          courierStatusSnapshotRef.current = next;
        } catch {
          // A notification must never break the order sync.
        }

        mergeServerOrders(uniqueFetched);
      } catch (err) {
        if (stale) return;
        console.warn('Error fetching live orders:', err);
        setLiveSync({ state: 'error', at: Date.now(), message: err instanceof Error ? err.message : 'Network error' });
      }
    };
    /*
     * FETCH ONCE ON LOAD — NO BACKGROUND POLLING.
     *
     * This effect used to install a 10s `setInterval`, a `visibilitychange`
     * listener AND a BroadcastChannel subscription, all three calling the same
     * fetch. On a busy dashboard that is a request every few seconds forever, and
     * because each response replaced `orders` state it re-ran every `[orders]`
     * effect (counts, filter memos, the tab probe) — the "it keeps reloading" /
     * "orders flicker" behaviour. Nothing here needs to be live: a merchant who
     * wants fresh rows presses Refresh, and an order placed in ANOTHER tab is
     * picked up on the next mount.
     *
     * The manual Refresh button still works through `fetchLiveOrdersRef`.
     */
    void fetchLiveOrders();

    // An explicit merchant action that changes the list (a status change, a
    // delete, a new order created inside this tab) still refreshes immediately —
    // these are user-initiated, not a timer.
    const unsubscribe = subscribeOrdersChanged(() => {
      void fetchLiveOrders();
    }, storeSlug || merchantId);

    return () => {
      stale = true;
      unsubscribe();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [merchantId, storeSlug]);



  // Live poll for return requests. Runs regardless of the active sub-menu so the
  // tab's PENDING badge stays accurate while the merchant works in another tab.
  useEffect(() => {
    if (!merchantId && !storeSlug) return;
    let cancelled = false;
    // Signature of the last mapped list we stored — identical payloads skip
    // the setState so a quiet 20s tick doesn't re-render the whole view.
    let lastReturnsSignature = '';
    const fetchReturns = async () => {
      try {
        const params = new URLSearchParams();
        if (merchantId) params.set('merchant_id', merchantId);
        if (storeSlug) params.set('store_slug', storeSlug);
        const res = await fetch(`/api/returns?${params.toString()}`);
        if (!res.ok) return;
        const data = await res.json();
        if (cancelled || !Array.isArray(data)) return;
        const mapped = data.map((r: any) => ({
          id: String(r?.id || r?._id || ''),
          orderId: String(r?.orderId || r?.order_id || ''),
          orderNumber: String(r?.orderNumber || r?.order_number || ''),
          productId: String(r?.productId || r?.product_id || ''),
          productName: String(r?.productName || r?.product_name || ''),
          reason: String(r?.reason || ''),
          note: String(r?.note || ''),
          image: String(r?.image || ''),
          status: (['Pending', 'Approved', 'Rejected', 'Refunded'].includes(r?.status) ? r.status : 'Pending') as ReturnRequest['status'],
          token: String(r?.token || ''),
          customerName: String(r?.customerName || r?.customer_name || ''),
          customerPhone: String(r?.customerPhone || r?.customer_phone || ''),
          createdAt: String(r?.createdAt || r?.created_at || ''),
        }));
        const signature = JSON.stringify(mapped);
        if (signature === lastReturnsSignature) return;
        lastReturnsSignature = signature;
        setReturnRequests(mapped);
      } catch (err) {
        console.warn('Error fetching return requests:', err);
      }
    };
    // Loaded once per mount; refreshed by the returns-actions below.
    void fetchReturns();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [merchantId, storeSlug]);

  // The header bell hands off a bump for EVERY click; the ref starts at 0 so a
  // bell click that MOUNTS this view (it is unmounted while another tab is
  // active) is still honoured, while later plain re-mounts are not.
  const returnsSignalRef = useRef(0);
  useEffect(() => {
    const next = openReturnsSignal ?? 0;
    if (next > returnsSignalRef.current) setSubMenu('returns');
    returnsSignalRef.current = next;
  }, [openReturnsSignal]);

  /**
   * Approve / reject one return request.
   *
   * The row paints the new status immediately (optimistic), then PATCHes Mongo.
   * The PATCH updates BOTH the return document and the linked order, which is
   * what makes the decision show up on the customer's tracking timeline on its
   * next poll.
   */
  const handleReturnDecision = async (ret: ReturnRequest, nextStatus: 'Approved' | 'Rejected') => {
    if (returnDecisionBusy[ret.id]) return;
    const previous = returnRequests;
    setReturnDecisionBusy((prev) => ({ ...prev, [ret.id]: nextStatus }));
    setReturnRequests((list) => list.map((r) => (r.id === ret.id ? { ...r, status: nextStatus } : r)));

    try {
      const res = await fetch(`/api/returns/${encodeURIComponent(ret.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ status: nextStatus }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || data?.ok === false) throw new Error(data?.error || 'Update failed');

      // Mirror the server's authoritative document when it hands one back.
      if (data?.return?.status) {
        setReturnRequests((list) => list.map((r) => (r.id === ret.id ? { ...r, status: data.return.status } : r)));
      }
      toast.success(
        nextStatus === 'Approved'
          ? `Return approved for ${ret.orderNumber || ret.orderId}.`
          : `Return rejected for ${ret.orderNumber || ret.orderId}.`
      );
    } catch (err: any) {
      // Roll the optimistic paint back so the row never lies about Mongo's truth.
      setReturnRequests(previous);
      toast.error(`Could not ${nextStatus === 'Approved' ? 'approve' : 'reject'} that return. Please try again.`);
    } finally {
      setReturnDecisionBusy((prev) => {
        const next = { ...prev };
        delete next[ret.id];
        return next;
      });
    }
  };

  /**
   * Server-side result of the ACTIVE tab's Mongo query.
   *
   * The main poll owns the whole list, so this is a separate, narrow query that
   * proves the tab's own predicate works: it runs the real `isManual` / `status`
   * / `search` filter against Mongo and reports how many rows the database
   * believes match. The empty state uses it to tell apart "this tab is genuinely
   * empty" from "the filter never matched anything", instead of showing a
   * misleading empty state.
   */
  const [serverTabCount, setServerTabCount] = useState<number | null>(null);
  useEffect(() => {
    if (!merchantId && !storeSlug) return;
    if (subMenu === 'abandoned' || subMenu === 'returns') return;

    let cancelled = false;
    const run = async () => {
      try {
        const params = new URLSearchParams();
        if (merchantId) params.set('merchant_id', merchantId);
        if (storeSlug) params.set('store_slug', storeSlug);
        if (subMenu === 'manual') params.set('isManual', 'true');
        if (statusTab !== 'All') params.set('status', statusTab);
        const q = searchQuery.trim();
        if (q) params.set('search', q);
        params.set('limit', '1'); // we only need the count, not the rows
        const res = await fetch(`/api/orders?${params.toString()}`, { cache: 'no-store' });
        if (!res.ok) return;
        const data = await res.json();
        if (cancelled) return;
        // The route returns a plain array; the count header tells us the real
        // number even when we only asked for the first row.
        const header = res.headers.get('X-Orders-Count');
        if (header === null && Array.isArray(data) && data.length === 0) {
          // Degraded answer: no X-Orders-* headers means the database was NOT
          // read. Treating that as "0 matching rows" is what made the yellow
          // "database reports N orders but the loaded list shows none" hint
          // flip in and out — an inconclusive probe must stay null.
          if (!cancelled) setServerTabCount(null);
          return;
        }
        const count = header !== null ? Number(header) : Array.isArray(data) ? data.length : null;
        if (count !== null && Number.isFinite(count)) setServerTabCount(count);
      } catch {
        // A failed probe must never blank the table — keep the client filter.
        if (!cancelled) setServerTabCount(null);
      }
    };

    const debounce = setTimeout(run, 300);
    return () => {
      cancelled = true;
      clearTimeout(debounce);
    };
  }, [merchantId, storeSlug, subMenu, statusTab, searchQuery, orders.length]);

  // Interactions state
  const [selectedOrderIds, setSelectedOrderIds] = useState<string[]>([]);
  const [expandedOrderIds, setExpandedOrderIds] = useState<string[]>([]);
  const [activeMenu, setActiveMenu] = useState<{ id: string; type: 'payment' | 'status' } | null>(null);

  // ── Order deletion ─────────────────────────────────────────────────────────
  // Ids with a delete in flight OR already committed this session. The 30s
  // background poll masks them (see `mergeServerOrders`) so a response that
  // raced the DELETE request cannot resurrect a removed row.
  const deletingIdsRef = useRef<Set<string>>(new Set());
  // Rendering mirror of the set — drives the "Deleting…" spinners on rows,
  // the toolbar and the confirm buttons.
  const [deletingOrderIds, setDeletingOrderIds] = useState<string[]>([]);
  // Single-row confirmation target: the row's Delete button sets it, the
  // modal's confirm runs DELETE /api/orders/:id.
  const [orderToDelete, setOrderToDelete] = useState<Order | null>(null);

  // Bulk Actions & Modal states
  const [isActionsDropdownOpen, setIsActionsDropdownOpen] = useState(false);
  const [bulkActionModal, setBulkActionModal] = useState<'change_status' | 'change_payment' | 'invoices' | 'summary' | 'shipping_label' | 'pickup' | 'delete' | null>(null);
  const [bulkTargetStatus, setBulkTargetStatus] = useState<Order['status']>('Preparing');
  const [bulkTargetPaymentStatus, setBulkTargetPaymentStatus] = useState<Order['paymentStatus']>('Paid');
  const [pickupDate, setPickupDate] = useState('2026-07-28');
  const [pickupSlot, setPickupSlot] = useState('10:00 AM - 01:00 PM');
  const [pickupCourier, setPickupCourier] = useState('Steadfast Courier');

  // Modal / Action states
  const [isManualModalOpen, setIsManualModalOpen] = useState(false);
  const [selectedOrderForCourier, setSelectedOrderForCourier] = useState<Order | null>(null);
  const [dispatchCourier, setDispatchCourier] = useState('Steadfast Courier');
  const [newTagInput, setNewTagInput] = useState<{ [orderId: string]: string }>({});
  const [isBookingCourier, setIsBookingCourier] = useState<{ [orderId: string]: boolean }>({});

  /* ── DISPATCH CONFIRMATION (vendor-checked pickup) ──
   * The vendor must SEE the pickup address the courier will collect from and
   * tick an explicit confirmation before the request is sent. The address is
   * read from the logged-in merchant's own profile — there is no central
   * fallback warehouse, and when it is missing the modal blocks dispatch and
   * points the merchant to Logistics → Courier API → Setup. */
  const [dispatchConfirmed, setDispatchConfirmed] = useState(false);

  /* PAYMENT GATE (strict) — MARKETPLACE ORDERS ONLY.
   *
   * A marketplace order's money reaches the PLATFORM, not the merchant, so the
   * platform must be paid before the parcel leaves the shop. Both non-paid
   * states are refused:
   *
   *   'Pending Verification' — the customer claims a transfer but the Super
   *                           Admin has not reconciled the TrxID yet.
   *   'Unpaid'              — nobody has paid at all.
   *
   * Only 'Paid' unlocks dispatch. A STORE-LINK order (the merchant's own
   * storefront / manual / POS order) is settled directly with the merchant, so
   * it is deliberately NOT gated here — its current behaviour is unchanged.
   *
   * The backend enforces the same rule in /api/courier/send and
   * /api/admin/marketplace-courier, so a forged request cannot bypass it. */
  const paymentVerificationLock = (ord: Order): boolean => {
    if (!isMarketplaceOrder(ord)) return false;
    const status = String(ord.paymentStatus || '').trim().toLowerCase();
    return status === 'unpaid' || status === 'pending verification';
  };

  const resolvedPickupInfo = useMemo(() => resolvePrintStoreInfo(), [selectedOrderForCourier?.id]);
  const pickupPreviewAddress = String(resolvedPickupInfo.address || '').trim();
  const pickupPreviewPhone = String(resolvedPickupInfo.phone || '').trim();
  const selectedOrderLocked = selectedOrderForCourier ? paymentVerificationLock(selectedOrderForCourier) : false;
  /* ── MARKETPLACE vs STORE-LINK DISPATCH ──
   * A marketplace order is dispatched through the ADMIN's central courier
   * backend: the merchant's own pickup address and API keys are never
   * required, so canDispatch skips the pickup check entirely for them. The
   * only remaining gate is the payment-verification lock (wallet TrxID). */
  const selectedOrderIsMarketplace = selectedOrderForCourier ? isMarketplaceOrder(selectedOrderForCourier) : false;
  const canDispatch = (
    selectedOrderIsMarketplace
      ? true // central backend handles pickup — no merchant pickup needed
      : Boolean(pickupPreviewAddress)
  ) && !selectedOrderLocked;

  /** Monotonic counter behind sandbox test tracking IDs (1001, 1002, …). */
  const sandboxSequenceRef = React.useRef(1);

  /**
   * Send one order to the courier and apply the result.
   *
   * Two things used to make this unreliable:
   *
   *  1. A transport failure — an unreachable API, a provider that hangs — made the
   *     browser's fetch throw and the catch block echoed `data.message`, which is
   *     literally "fetch failed". Nothing about it told the merchant what to do.
   *     The server now always answers 200 with a shaped body
   *     ({ code, error, message }), so this reads that first and only falls back
   *     to a generic sentence for a genuinely broken connection.
   *
   *  2. The success path wrote the tracking code to React state and then told the
   *     4-second poll to treat the server as authoritative — which promptly erased
   *     the badge. The server now persists the dispatch before responding and
   *     returns the fresh Mongo document, so the UI renders server truth and the
   *     badge survives the next poll.
   */
  const handleBooking = async (ord: Order) => {
    /*
     * MARKETPLACE PAYMENT GATE (client-side guard).
     *
     * The buttons are disabled for these orders, but `handleBooking` is also
     * reachable from the confirmation modal and from code paths that bypass the
     * button. Refuse here as well so the merchant sees a clear reason instead of
     * a courier request the server will reject. STORE-LINK orders are never
     * gated — their behaviour is unchanged.
     */
    if (paymentVerificationLock(ord)) {
      const isUnpaid = String(ord.paymentStatus || '').trim().toLowerCase() === 'unpaid';
      alert(
        isUnpaid
          ? 'This marketplace order is Unpaid. Send to Courier is allowed only after the payment status is Paid.'
          : 'This marketplace order\'s payment is not verified yet. Dispatch unlocks once the Super Admin marks it Paid.',
      );
      return;
    }
    setIsBookingCourier(prev => ({ ...prev, [ord.id]: true }));
    try {
      let merchantSettings: any = {};
      try {
        const stored = localStorage.getItem('zid_merchant_settings') || localStorage.getItem('merchantSettings');
        if (stored) merchantSettings = JSON.parse(stored);
      } catch (e) {}

      const courierMap: Record<string, string> = {
        'Steadfast Courier': '/api/courier/steadfast',
        'Pathao Courier': '/api/courier/pathao',
        'RedX Logistics': '/api/courier/redx',
        'Paperfly': '/api/courier/paperfly',
      };
      const courierKeyMap: Record<string, string> = {
        'Steadfast Courier': 'steadfast',
        'Pathao Courier': 'pathao',
        'RedX Logistics': 'redx',
        'Paperfly': 'paperfly',
      };

      /* ── MARKETPLACE ORDERS BOOK THROUGH THE CENTRAL ADMIN COURIER API ──
       *
       * A marketplace child order belongs to the platform's cross-vendor
       * basket, not to this merchant's own storefront shipment flow. The
       * merchant clicking “Confirm Order” (the courier modal's book button
       * below calls THIS handler) must NOT spend their own Steadfast/
       * Pathao quota on it — the Super Admin's account books the parcel and
       * the SELLING STORE's address is sent as the pickup location.
       *
       * `/api/admin/marketplace-courier` resolves the full child order from
       * Mongo (so a partial body is still a complete parcel), VERIFIES the
       * vendor's own pickup address AND phone (no central fallback exists),
       * books directly with the provider, persists the tracking
       * code via recordCourierDispatch and writes an Activity-log entry.
       */
      if (isMarketplaceOrder(ord)) {
        const centralCourierKey = courierKeyMap[dispatchCourier] || 'steadfast';
        const centralRes = await fetch('/api/admin/marketplace-courier', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            orderNumber: ord.orderNumber || ord.id,
            courier: centralCourierKey,
            storeSlug: storeSlug || (ord as any).store_slug || '',
            customerName: ord.customerName,
            customerPhone: ord.customerPhone,
            address: ord.address,
            codAmount: ord.paymentMethod === 'COD' ? ord.totalBDT : 0,
            note: (ord as any).customerNote || (ord as any).notes || '',
            // The VERIFIED pickup address from the confirmation modal — the
            // vendor has already seen and ticked it before this fires.
            pickupAddress: pickupPreviewAddress || undefined,
          }),
        });
        const rawCentral = await centralRes.text().catch(() => '');
        let centralData: any = {};
        try { centralData = rawCentral ? JSON.parse(rawCentral) : {}; } catch { centralData = {}; }

        if (!centralData.ok) {
          const reason = centralData.error
            || (centralData.code === 'missing_credentials'
              ? 'The platform has not configured its courier API keys yet — contact the marketplace administrator.'
              : centralData.code === 'payment_unverified'
              ? 'The marketplace administrator has not verified this wallet payment yet. Dispatch unlocks once the payment is marked Paid.'
              : centralData.code === 'payment_unpaid'
              ? 'This marketplace order is Unpaid. Send to Courier is allowed only after the payment status is Paid.'
              : `Central courier booking failed (${centralData.code || centralRes.status}).`);

          /*
           * Steadfast's EXACT rejection text, appended to the toast.
           *
           * `provider_body` is the verbatim body the courier API returned for a
           * non-200 (e.g. `{"status":401,"message":"Invalid Api Key or Secret
           * Key"}`), so the admin can read the real reason on screen instead of
           * inferring it from a status code. Skipped when the message already
           * embeds the body, so it is never printed twice.
           */
          const rawProviderBody = typeof centralData.provider_body === 'string'
            ? centralData.provider_body.trim()
            : '';
          const providerHint = rawProviderBody && !String(reason).includes(rawProviderBody)
            ? ` — ${dispatchCourier} says: ${rawProviderBody}`
            : '';

          /*
           * TEMPORARY DIAGNOSTIC — WHICH KEY DID THE PLATFORM SEND?
           *
           * `key_source` (DB or ENV) and the last 4 characters of the Api-Key are
           * appended so a 401 can be checked on screen: a tail that does not
           * match the key saved in Logistics → Courier Settings means a stale
           * credential is being transmitted.
           */
          const keyHint =
            typeof centralData.key_source === 'string' && centralData.key_source
              ? ` [key: ${centralData.key_source}${centralData.api_key_tail ? ` ••••${centralData.api_key_tail}` : ''}]`
              : '';
          toast.error('Central courier booking failed', {
            description: `${reason}${providerHint}${keyHint}`,
          });
          return;
        }

        const centralTracking = String(centralData.tracking_code || '');
        if (centralData.order) {
          const serverOrder = normalizeOrder(centralData.order);
          onUpdateOrders(orders.map(o => (o.id === ord.id ? { ...o, ...serverOrder, id: o.id } : o)));
        } else {
          onUpdateOrders(orders.map(o => (o.id === ord.id
            ? {
                ...o,
                status: 'In delivery' as const,
                fulfillmentStatus: 'In Transit' as const,
                courierName: dispatchCourier,
                trackingCode: centralTracking,
              }
            : o)));
        }
        toast.success(`Booked via central ${dispatchCourier}`, {
          description: centralData.warning
            ? `Tracking ID: ${centralTracking}. ${centralData.warning}`
            : `Tracking ID: ${centralTracking}. ${centralData.pickup_source === 'central' ? 'Handled by the platform central admin courier backend.' : `Pickup from ${centralData.pickup_address || 'store address'}.`}`,
        });
        return;
      }

      const courierEndpoint = courierMap[dispatchCourier] || '/api/courier/steadfast';
      const courierName = dispatchCourier || 'Steadfast Courier';

      // ── Sandbox / Test mode ────────────────────────────────────────────
      // When the merchant enabled Sandbox mode for this courier in Logistics →
      // Setup, no live API is called: a deterministic test tracking ID is issued
      // and the order is marked dispatched locally, so the whole fulfilment flow
      // can be exercised without real credentials.
      const courierKey = Object.entries(courierMap).find(([, ep]) => ep === courierEndpoint)?.[0];
      const sandboxCourierId =
        (courierKey || 'steadfast').split(' ')[0].toLowerCase();
      let sandboxActive = false;
      // The store's saved auto-switch preference. `undefined` means "not loaded",
      // which leaves the decision entirely to the server's routing config.
      let agentAutoFallback: boolean | undefined;
      try {
        const cfg = await loadCourierConfig(storeSlug);
        const entry = cfg?.perCourier?.[sandboxCourierId];
        sandboxActive = entry?.sandboxMode === true;
        if (typeof (cfg as any)?.autoFallback === 'boolean') {
          agentAutoFallback = (cfg as any).autoFallback;
        }
      } catch (sandboxErr: any) {
        console.warn('Sandbox config lookup failed:', sandboxErr?.message || sandboxErr);
      }

      if (sandboxActive) {
        const testTrackingId = `TEST-${sandboxCourierId.replace(/[^a-z0-9]/gi, '').toUpperCase()}-${
          1000 + (sandboxSequenceRef.current++)
        }`;
        onUpdateOrders(orders.map(o => (o.id === ord.id
          ? {
              ...o,
              status: 'In delivery' as const,
              fulfillmentStatus: 'In Transit' as const,
              courierName: courierName,
              trackingCode: testTrackingId,
            }
          : o)));
        toast.success(`Sandbox booking created via ${courierName}`, {
          description: `Test tracking ID: ${testTrackingId} — no real parcel was dispatched.`,
        });
        return;
      }

      /*
       * DISPATCH WITH AUTOMATIC FALLBACK.
       *
       * `/api/courier/send` runs the primary → secondary chain server-side: if
       * the selected courier errors, times out or is down, the backend retries
       * the SAME order on the store's fallback courier and tells us which one
       * took it (`courier_used` / `fallback_used`).
       *
       * The selected courier is sent as an explicit primary, so the merchant's
       * choice still wins — the fallback is only a rescue attempt.
       */
      const res = await fetch('/api/courier/send', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          courier: courierName,
          // `undefined` lets the server apply the store's saved routing (and its
          // auto-switch flag) rather than the UI second-guessing it.
          autoFallback: typeof agentAutoFallback === 'boolean' ? agentAutoFallback : undefined,
          order: {
            invoice_id: ord.orderNumber || ord.id,
            customer_name: ord.customerName,
            customer_phone: ord.customerPhone,
            shipping_address: `${ord.address || ''}, ${ord.customerCity || ''}`,
            customer_note: (ord as any).customerNote || (ord as any).notes || 'Handle with care',
            ...ord,
            // Set AFTER the spread so the order's own COD total cannot be
            // replaced by a stale `codAmount` on the stored row.
            cod_amount: ord.totalBDT || 0,
          },
          merchantId: merchantId,
          storeSlug: storeSlug,
          merchantConfig: merchantSettings
        })
      });

      // A gateway (or the dev proxy) can answer with HTML on a hard failure, so
      // read the body defensively rather than letting res.json() throw.
      const rawBody = await res.text().catch(() => '');
      let data: any = {};
      try {
        data = rawBody ? JSON.parse(rawBody) : {};
      } catch {
        data = {};
      }

      const failureMessage =
        (typeof data.error === 'string' && data.error) ||
        (typeof data.message === 'string' && data.message) ||
        (data.code === 'missing_credentials'
          ? 'Please configure Courier API keys in Store Settings.'
          : '');

      /*
       * WHICH COURIER ACTUALLY TOOK IT.
       *
       * With fallback enabled the response may come back from a courier the
       * merchant did not select. Every success/failure notice below therefore
       * names the courier that really handled the parcel, never the one that was
       * merely picked in the modal.
       */
      const bookedCourierName = String(data.courier_name || courierName);
      const fallbackUsed = data.fallback_used === true;
      const bookedCourierLabel = fallbackUsed
        ? `${bookedCourierName} (fallback)`
        : bookedCourierName;

      if (!res.ok || !data.success) {
        /*
         * Both couriers were tried and both failed. `data.attempts` carries the
         * per-courier reason, so the merchant sees WHY each one refused instead
         * of a single opaque message.
         */
        const attempts: Array<{
          courier_name?: string;
          courier?: string;
          error?: string;
          key_source?: string;
          api_key_tail?: string;
          http_status?: number | null;
          provider_body?: string;
        }> = Array.isArray(data.attempts) ? data.attempts : [];
        const attemptDetail = attempts
          .filter((a) => a && a.error)
          .map((a) => `${a.courier_name || a.courier || 'Courier'}: ${a.error}`)
          .join(' ');

        /*
         * TEMPORARY DIAGNOSTIC — WHICH KEY DID THE SERVER ACTUALLY SEND?
         *
         * Appended to the error toast so a credential problem can be confirmed
         * on screen without reading function logs: the source (DB or ENV) and
         * the last 4 characters of the Api-Key that was transmitted. If the tail
         * here does not match the key just saved in the courier portal, the
         * stale credential is on the way OUT, not on the way in.
         */
        const keySource =
          (typeof data.key_source === 'string' && data.key_source) ||
          attempts.find((a) => a && a.key_source)?.key_source ||
          '';
        const keyTail =
          (typeof data.api_key_tail === 'string' && data.api_key_tail) ||
          attempts.find((a) => a && a.api_key_tail)?.api_key_tail ||
          '';
        const keyHint = keySource || keyTail
          ? ` [key: ${keySource || 'unknown'}${keyTail ? ` ••••${keyTail}` : ''}]`
          : '';

        /*
         * THE COURIER'S OWN REJECTION TEXT.
         *
         * `provider_body` is the exact body Steadfast returned (e.g.
         * `{"status":401,"message":"Invalid Api Key or Secret Key"}`). It is
         * shown verbatim so the merchant can see Steadfast's precise reason
         * instead of a paraphrase — the reason the error toast exists.
         */
        const providerBodies = attempts
          .filter((a) => a && typeof a.provider_body === 'string' && a.provider_body.trim())
          .map((a) => `${a.courier_name || a.courier || 'Courier'} says: ${a.provider_body!.trim()}`);
        const topLevelBody = typeof data.provider_body === 'string' ? data.provider_body.trim() : '';
        if (topLevelBody && !providerBodies.some((b) => b.includes(topLevelBody))) {
          providerBodies.unshift(`${data.provider || courierName} says: ${topLevelBody}`);
        }
        const providerHint = providerBodies.length ? ` — ${providerBodies.join(' | ')}` : '';

        const reason =
          failureMessage ||
          attemptDetail ||
          (res.status === 401 || res.status === 403 || data.http_status === 401 || data.http_status === 403
            ? `Please configure Courier API keys in Store Settings. (${courierName} rejected the credentials.)`
            : res.status >= 500
            ? `The courier service could not be reached (HTTP ${res.status}). Please try again in a moment.`
            : `Booking failed (HTTP ${res.status}). Please try again.`);
        console.warn(`Courier booking failed [${courierName}]:`, data.code || res.status, reason, providerHint, attempts);
        toast.error(
          attempts.length > 1 ? 'All couriers failed' : 'Booking failed',
          { description: `${reason}${providerHint}${keyHint}` },
        );
        return;
      }

      const trackingCode =
        data.tracking_code ||
        `${bookedCourierName.split(' ')[0].substring(0, 2).toUpperCase()}-${Math.floor(100000 + Math.random() * 900000)}`;

      // Prefer the document the server just persisted; fall back to a local
      // patch only when the server could not read the row back.
      if (data.order) {
        const serverOrder = normalizeOrder(data.order);
        onUpdateOrders(orders.map(o => (o.id === ord.id ? { ...o, ...serverOrder, id: o.id } : o)));
      } else {
        onUpdateOrders(orders.map(o => (o.id === ord.id
          ? {
              ...o,
              status: 'In delivery' as const,
              fulfillmentStatus: 'In Transit' as const,
              // The courier that ACTUALLY booked the parcel — after a fallback
              // this differs from the one selected in the modal, and the order
              // badge must not claim the wrong carrier.
              courierName: bookedCourierName,
              trackingCode: trackingCode,
            }
          : o)));
      }

      if (fallbackUsed) {
        // The selected courier failed; the fallback rescued the parcel. Say so
        // loudly — the merchant needs to know why the courier on the order is
        // not the one they picked.
        toast.warning(`Booked via ${bookedCourierLabel}`, {
          description:
            `Tracking ID: ${trackingCode}. ` +
            `${data.primary_courier || 'The primary courier'} was unavailable, so the order was automatically booked with ${bookedCourierName}.` +
            `${data.warning ? ` ${data.warning}` : ''}`,
        });
      } else if (data.warning) {
        toast.success(`Booked via ${bookedCourierName}`, { description: `Tracking ID: ${trackingCode}. ${data.warning}` });
      } else {
        toast.success(`Booked successfully via ${bookedCourierName}!`, { description: `Tracking ID: ${trackingCode}` });
      }
    } catch (error: any) {
      // Reached only when the request never completed (offline, DNS, CORS).
      const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
      const reason = offline
        ? 'You appear to be offline. Reconnect and try again.'
        : error?.message === 'Failed to fetch' || error?.message === 'fetch failed'
        ? `Could not reach the server to book this order with ${dispatchCourier}. Please retry.`
        : error?.message || 'Network error';
      console.warn('Courier booking request error:', error);
      toast.error('Booking failed', { description: reason });
    } finally {
      setIsBookingCourier(prev => ({ ...prev, [ord.id]: false }));
    }
  };

  // Steadfast Fraud Check State & Logic
  const [fraudCheckCache, setFraudCheckCache] = useState<{ [phone: string]: any }>({});
  const [loadingFraudCheck, setLoadingFraudCheck] = useState<{ [phone: string]: boolean }>({});
  // Phones already queried (success OR failure) and phones currently in flight.
  //
  // Refs, not state: the guards must be readable synchronously inside
  // `fetchFraudCheck` without re-creating the callback, and marking a phone
  // ATTEMPTED — not just successfully cached — is what guarantees ONE request
  // per phone. The old state-based guard only recorded `data.success === true`
  // responses, so every failed/credential-less check was re-fired the next time
  // the effect ran: an endless POST storm on /api/courier/steadfast/fraud-check.
  const fraudAttemptedRef = useRef<Set<string>>(new Set());
  const fraudPendingRef = useRef<Set<string>>(new Set());

  /**
   * Query Steadfast's fraud API for ONE phone. Stable identity (useCallback
   * with no reactive deps — everything it touches is a ref or a functional
   * setState), so effects may list it as a dependency without re-running.
   *
   * Strictly once per phone per mount unless `force` is set: the automatic
   * effect never forces, the manual "Check Reliability" button does, so a
   * merchant retry is an explicit user action rather than a render-cycle side
   * effect.
   */
  const fetchFraudCheck = useCallback(async (phone: string, opts?: { force?: boolean }) => {
    if (!phone) return;
    const cleanPhone = phone.replace(/[^0-9]/g, '');
    if (!cleanPhone) return;
    // In flight — never double-fetch, even on a forced click mid-request.
    if (fraudPendingRef.current.has(cleanPhone)) return;
    if (opts?.force) {
      fraudAttemptedRef.current.delete(cleanPhone);
    } else if (fraudAttemptedRef.current.has(cleanPhone)) {
      return;
    }
    fraudPendingRef.current.add(cleanPhone);
    setLoadingFraudCheck(prev => ({ ...prev, [cleanPhone]: true }));
    try {
      let merchantSettings: any = {};
      try {
        const stored = localStorage.getItem('zid_merchant_settings') || localStorage.getItem('merchantSettings');
        if (stored) merchantSettings = JSON.parse(stored);
      } catch (e) {}

      const res = await fetch('/api/courier/steadfast/fraud-check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: cleanPhone, merchantConfig: merchantSettings })
      });
      const data = await res.json();
      if (data.success) {
        setFraudCheckCache(prev => ({ ...prev, [cleanPhone]: data }));
      }
    } catch (err) {
      console.warn('Fraud check fetch error:', err);
    } finally {
      // Success, failure or network error — the phone has been TRIED. Marking
      // it here (outside the `if (data.success)` branch) is what stops a
      // failing endpoint from being polled again on the next effect run.
      fraudPendingRef.current.delete(cleanPhone);
      fraudAttemptedRef.current.add(cleanPhone);
      setLoadingFraudCheck(prev => ({ ...prev, [cleanPhone]: false }));
    }
  }, []);

  // Keyed on the SET OF PHONES, never on the `orders` array identity: the poll
  // hands down a fresh array on every sync, so `[orders]` re-fired a fraud-check
  // POST for every row on EVERY tick — an endless background fetch storm even
  // though no phone had changed. The string key only changes when the actual
  // customer-phone set changes (a new order arrived / an order was removed).
  // Duplicates collapse via the pending/attempted refs above, so one key change
  // issues at most one request per distinct phone.
  const fraudCheckPhoneKey = useMemo(
    () => orders.map((o) => o.customerPhone || '').filter(Boolean).join('|'),
    [orders]
  );
  useEffect(() => {
    if (!fraudCheckPhoneKey) return;
    fraudCheckPhoneKey.split('|').forEach((phone) => {
      void fetchFraudCheck(phone);
    });
  }, [fraudCheckPhoneKey, fetchFraudCheck]);

  const renderFraudBadge = (phone: string) => {
    const cleanPhone = (phone || '').replace(/[^0-9]/g, '');
    const data = fraudCheckCache[cleanPhone];
    const isLoading = loadingFraudCheck[cleanPhone];

    if (isLoading) {
      return (
        <span className="inline-flex items-center gap-1 text-[9px] font-medium text-slate-400 bg-[#161a26]/80 px-1.5 py-0.5 rounded border border-slate-700 animate-pulse mt-0.5">
          <span>Checking Fraud DB...</span>
        </span>
      );
    }

    if (!data) {
      return (
        <button
          onClick={(e) => { e.stopPropagation(); void fetchFraudCheck(phone, { force: true }); }}
          className="inline-flex items-center gap-1 text-[9px] text-slate-400 hover:text-emerald-400 bg-[#161a26]/60 hover:bg-[#161a26] px-1.5 py-0.5 rounded border border-slate-700 transition cursor-pointer mt-0.5"
          title="Check delivery success rate with Steadfast"
        >
          <ShieldAlert className="w-2.5 h-2.5" />
          <span>Check Reliability</span>
        </button>
      );
    }

    if (data.risk_level === 'low') {
      return (
        <span className="inline-flex items-center gap-1 text-[9px] font-bold text-emerald-400 bg-emerald-500/10 border border-emerald-500/30 px-1.5 py-0.5 rounded mt-0.5" title={`${data.total_delivered}/${data.total_orders} Delivered`}>
          <ShieldCheck className="w-2.5 h-2.5 text-emerald-400" />
          <span>{data.risk_label}</span>
        </span>
      );
    } else if (data.risk_level === 'medium') {
      return (
        <span className="inline-flex items-center gap-1 text-[9px] font-bold text-amber-400 bg-amber-500/10 border border-amber-500/30 px-1.5 py-0.5 rounded mt-0.5" title={`${data.total_delivered}/${data.total_orders} Delivered`}>
          <ShieldAlert className="w-2.5 h-2.5 text-amber-400" />
          <span>{data.risk_label}</span>
        </span>
      );
    } else {
      return (
        <span className="inline-flex items-center gap-1 text-[9px] font-bold text-rose-400 bg-rose-500/10 border border-rose-500/30 px-1.5 py-0.5 rounded mt-0.5" title={`${data.total_returned}/${data.total_orders} Returns/Cancelled`}>
          <ShieldAlert className="w-2.5 h-2.5 text-rose-400" />
          <span>{data.risk_label}</span>
        </span>
      );
    }
  };

  // Form for Manual Order
  const [manualForm, setManualForm] = useState({
    customerName: '',
    customerPhone: '',
    customerCity: '',
    customCity: '',
    deliveryZone: 'Inside Dhaka' as 'Inside Dhaka' | 'Outside Dhaka' | 'Sub Dhaka',
    address: '',
    itemTitle: '',
    quantity: 0,
    unitPriceBDT: 0,
    paymentMethod: 'COD' as any,
    courierName: '',
    customCourier: '',
  });

  // Calculate status counts
  const statusCounts = useMemo(() => {
    const counts: Record<string, number> = { All: 0 };
    STATUS_TABS.forEach(st => { if (st !== 'All') counts[st] = 0; });

    const uniqueOrders = Array.from(new Map(orders.map(item => [item.id, item])).values());
    uniqueOrders.forEach((ord) => {
      counts['All'] += 1;
      // Use the canonical label so a row stored as 'in_delivery' is counted
      // under 'In delivery' rather than vanishing from every tab.
      const st = canonicalStatusOf(ord);
      if (counts[st] !== undefined) {
        counts[st] += 1;
      }
    });

    return counts;
  }, [orders]);

  // Filter logic
  const filteredOrders = useMemo(() => {
    // Unique ID check before rendering to guarantee no repeated rows appear in any status tab
    const uniqueOrders = Array.from(new Map(orders.map(item => [item.id, item])).values());

    return uniqueOrders.filter((rawOrd) => {
      // The Map above is typed `unknown` (it merges rows from state and polls),
      // so narrow it back to the shared `Order` shape once, here.
      const ord = rawOrd as Order;
      // 1. Sub-menu filter
      //
      // `isManualOrder` checks the persisted `is_manual` / `isManual` flag AND
      // the `source` / `platform` / tag labels. The previous check compared
      // `source` against exactly 'Manual' | 'POS', so an order persisted by
      // Mongo as `source: 'manual'` (lowercase) matched nothing and the tab
      // showed an empty state even when manual orders existed.
      if (subMenu === 'manual' && !isManualOrder(ord)) {
        return false;
      }

      // 2. Status Tab filter — compared through `canonicalStatusOf` so every
      // alias/snake_case spelling lands on the tab the merchant clicked.
      if (statusTab !== 'All' && canonicalStatusOf(ord) !== statusTab) {
        return false;
      }

      // 3. Search query
      if (searchQuery.trim()) {
        const q = searchQuery.trim().toLowerCase();
        const matchesNumber = String(ord.orderNumber || '').toLowerCase().includes(q);
        const matchesName = String(ord.customerName || '').toLowerCase().includes(q);
        const matchesPhone = String(ord.customerPhone || '').includes(q);
        const matchesAddress = String(ord.address || '').toLowerCase().includes(q);
        const matchesItem = (ord.items || []).some(it => String(it.productName || '').toLowerCase().includes(q));
        const matchesTag = (ord.tags || []).some(t => String(t).toLowerCase().includes(q));
        const matchesStatus = canonicalStatusOf(ord).toLowerCase().includes(q);

        if (!matchesNumber && !matchesName && !matchesPhone && !matchesAddress && !matchesItem && !matchesTag && !matchesStatus) {
          return false;
        }
      }

      // 4. Modal filters
      if (filterSource !== 'All' && (ord.source || 'Store') !== filterSource) return false;
      // Source type filter: Marketplace vs Store-link
      if (sourceTypeTab === 'Marketplace' && !isMarketplaceOrder(ord)) return false;
      if (sourceTypeTab === 'Store-link' && isMarketplaceOrder(ord)) return false;
      if (filterPlatform !== 'All' && (ord.platform || 'Mobile web') !== filterPlatform) return false;
      if (filterPaymentMethod !== 'All' && ord.paymentMethod !== filterPaymentMethod) return false;
      if (filterPaymentStatus !== 'All' && ord.paymentStatus !== filterPaymentStatus) return false;
      if (filterCourier !== 'All' && (ord.courierName || 'Unassigned') !== filterCourier) return false;

      return true;
    }).sort((rawA, rawB) => {
      const a = rawA as Order;
      const b = rawB as Order;
      // Sort by creation timestamp so the most recently placed order always
      // appears at the very top (newest first / oldest first).
      if (sortBy === 'newest') return new Date(b.createdAt ?? 0).getTime() - new Date(a.createdAt ?? 0).getTime();
      if (sortBy === 'oldest') return new Date(a.createdAt ?? 0).getTime() - new Date(b.createdAt ?? 0).getTime();
      if (sortBy === 'amount_high') return toNumber(b.totalBDT) - toNumber(a.totalBDT);
      if (sortBy === 'amount_low') return toNumber(a.totalBDT) - toNumber(b.totalBDT);
      return 0;
    });
  }, [orders, subMenu, statusTab, searchQuery, sourceTypeTab, filterSource, filterPlatform, filterPaymentMethod, filterPaymentStatus, filterCourier, sortBy]);

  /**
   * Send a WhatsApp recovery coupon for one abandoned cart.
   *
   * WHY THIS IS A HANDLER NOW
   * -------------------------
   * The button was an `<a href="https://wa.me/…RECOVER10">` with a hardcoded
   * code and no persistence: no coupon row, no message log, and nothing the
   * merchant could prove. It now POSTs to the recovery route, which mints a
   * REAL coupon, writes the automated-message log to Mongo (+ Supabase) and
   * returns a link carrying that real code.
   *
   * The WhatsApp window is only opened after the server responds, so the
   * merchant never sends a code that was never created. Failures are surfaced
   * rather than swallowed.
   */
  const [recoveryState, setRecoveryState] = useState<Record<string, { busy: boolean; message: string; ok: boolean }>>({});

  const handleSendRecoveryCoupon = async (cart: AbandonedCart) => {
    if (recoveryState[cart.id]?.busy) return;
    setRecoveryState((prev) => ({ ...prev, [cart.id]: { busy: true, message: 'Creating coupon…', ok: false } }));

    try {
      const res = await fetch(`/api/abandoned-carts/${encodeURIComponent(cart.id)}/recovery`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customerName: cart.name,
          customerPhone: cart.phone,
          itemName: cart.item,
          storeName: storeSlug || 'our store',
          storeSlug,
          merchantId,
          discountType: 'percentage',
          discountValue: 10,
          validDays: 7,
        }),
      });
      const data = await res.json().catch(() => null);

      if (!res.ok || data?.ok === false) {
        throw new Error(data?.error || `The coupon could not be created (HTTP ${res.status}).`);
      }

      // Open WhatsApp with the REAL persisted code.
      if (data?.whatsappLink) {
        window.open(data.whatsappLink, '_blank', 'noopener,noreferrer');
      }

      setRecoveryState((prev) => ({
        ...prev,
        [cart.id]: {
          busy: false,
          ok: true,
          message: data?.coupon?.code
            ? `Coupon ${data.coupon.code} created${data.persisted ? ' and logged' : ' (log not saved)'}.`
            : data?.message || 'Recovery coupon created.',
        },
      }));

      // Refresh so the tab reflects the 'recovered' state written to Mongo.
      setTimeout(() => onUpdateOrders([...orders]), 500);
    } catch (err: any) {
      setRecoveryState((prev) => ({
        ...prev,
        [cart.id]: {
          busy: false,
          ok: false,
          message: err?.message || 'The recovery coupon could not be sent.',
        },
      }));
    }
  };

  // Bulk actions handlers
  const handleSelectAll = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.checked) {
      setSelectedOrderIds(filteredOrders.map(o => o.id));
    } else {
      setSelectedOrderIds([]);
    }
  };

  const handleSelectRow = (id: string) => {
    setSelectedOrderIds(prev =>
      prev.includes(id) ? prev.filter(item => item !== id) : [...prev, id]
    );
  };

  const toggleExpandRow = (id: string) => {
    setExpandedOrderIds(prev =>
      prev.includes(id) ? prev.filter(item => item !== id) : [...prev, id]
    );
  };

  /**
   * Apply an optimistic field change to one order.
   *
   * Returns the previous row so the caller can restore it if the write fails.
   */
  const paintOrder = (orderId: string, patch: Partial<Order>): Order | undefined => {
    const previous = latestOrdersRef.current.find(o => o.id === orderId);
    if (!previous) return undefined;
    const updated: Order = { ...previous, ...patch };

    // Deduplicate orders by unique ID using map instead of appending to array
    if (typeof setOrders === 'function') {
      setOrders(prev => prev.map(o => (o.id === updated.id ? updated : o)));
    }

    const updatedList = latestOrdersRef.current.map(o => (o.id === orderId ? updated : o));
    const deduped = Array.from(new Map(updatedList.map(item => [item.id, item])).values());
    onUpdateOrders(deduped);
    return previous;
  };

  /**
   * Persist a field change for one order, releasing the row's write claim.
   *
   * The optimistic paint has ALREADY happened by the time this runs — it is the
   * "later" of "update the UI now, talk to the database afterwards". A failure is
   * surfaced to the merchant and the row is left for the next poll to correct
   * (the revert), rather than being reverted from a stale closure.
   */
  const persistOrder = async (
    orderId: string,
    payload: Record<string, any>,
    opts: { label: string; previous?: Order }
  ): Promise<boolean> => {
    try {
      const res = await fetch(
        `/api/orders/${encodeURIComponent(orderId)}?store_slug=${encodeURIComponent(
          storeSlug || ''
        )}&merchant_id=${encodeURIComponent(merchantId || '')}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...payload, merchantId, storeSlug }),
        }
      );

      const rawBody = await res.text().catch(() => '');
      let data: any = {};
      try {
        data = rawBody ? JSON.parse(rawBody) : {};
      } catch {
        data = {};
      }

      /* 403 PAYMENT_STATUS_LOCKED — the server refused because this is a
       * marketplace order. The control should already be read-only, so this
       * only fires on a stale render; surface the server's own reason and
       * restore the server's value instead of a generic failure. */
      if (!res.ok || !data.ok) {
        const error: any = new Error(data.error || `The server responded with HTTP ${res.status}.`);
        error.code = data.code;
        error.serverOrder = data.order || null;
        throw error;
      }

      // The server returns the fresh document — adopt it so canonicalised values
      // (e.g. `In Delivery` → `In delivery`) land in the UI without a refetch.
      if (data.order) {
        const serverOrder = normalizeOrder(data.order);
        const existing = latestOrdersRef.current.find(o => o.id === orderId) || ({} as Order);
        const updated: Order = { ...existing, ...serverOrder, id: orderId };
        if (typeof setOrders === 'function') {
          setOrders(prev => prev.map(o => (o.id === updated.id ? updated : o)));
        }
        const updatedList = latestOrdersRef.current.map(o =>
          o.id === orderId ? updated : o
        );
        const deduped = Array.from(new Map(updatedList.map(item => [item.id, item])).values());
        onUpdateOrders(deduped);
      }
      return true;
    } catch (err: any) {
      console.warn(`${opts.label} update failed for order ${orderId}:`, err?.message || err);
      // Restore the pre-click value immediately for a clean revert, then let the
      // next poll reconcile drift. When the server sent the real row back
      // (a locked payment status), prefer it — it is not a guess.
      const restore = err?.serverOrder ? normalizeOrder(err.serverOrder) : opts.previous;
      if (restore) {
        onUpdateOrders(
          latestOrdersRef.current.map(o => (o.id === orderId ? restore as Order : o))
        );
      }
      return false;
    }
  };

  const handleBulkUpdateStatus = async (newStatus: Order['status']) => {
    const ids = orders.filter(o => selectedOrderIds.includes(o.id)).map(o => o.id);
    if (ids.length === 0) return;

    if (typeof setOrders === 'function') {
      setOrders(prev => prev.map(o => {
        if (!ids.includes(o.id)) return o;
        const fulfillment =
          newStatus === 'Completed'
            ? 'Delivered'
            : newStatus === 'In delivery'
            ? 'In Transit'
            : o.fulfillmentStatus;
        return { ...o, status: newStatus, fulfillmentStatus: fulfillment };
      }));
    }

    // Paint every selected row NOW, then persist in the background.
    const snapshots = new Map<string, Order>();
    ids.forEach(id => {
      beginWrite(id);
      const previous = paintOrder(id, {
        status: newStatus,
        fulfillmentStatus:
          newStatus === 'Completed'
            ? 'Delivered'
            : newStatus === 'In delivery'
            ? 'In Transit'
            : latestOrdersRef.current.find(o => o.id === id)?.fulfillmentStatus,
      });
      if (previous) snapshots.set(id, previous);
    });
    setSelectedOrderIds([]);
    setBulkActionModal(null);

    const results = await Promise.all(
      ids.map(id =>
        persistOrder(id, { status: newStatus }, { label: 'Bulk status', previous: snapshots.get(id) })
          .then(ok => ({ id, ok }))
          .finally(() => endWrite(id, false))
      )
    );

    const failed = results.filter(r => !r.ok).map(r => r.id);
    if (failed.length) {
      failed.forEach(id => {
        failedWritesRef.current[id] = true;
      });
      toast.error(
        failed.length === ids.length
          ? `Could not update the status of ${failed.length} order(s).`
          : `Updated ${ids.length - failed.length} of ${ids.length} orders.`,
        {
          description: failed.length === ids.length
            ? 'Please try again.'
            : `${failed.length} could not be saved and have been reverted.`,
        }
      );
    }
  };

  const handleBulkUpdatePaymentStatus = async (newPaymentStatus: Order['paymentStatus']) => {
    /* A bulk action must not become a back door around the per-row lock: a
     * marketplace order in the selection is silently skipped (the admin owns
     * its payment status), and only the editable store orders are written. */
    const selected = orders.filter(o => selectedOrderIds.includes(o.id));
    const lockedCount = selected.filter(o => !vendorMaySetPaymentStatus(o, newPaymentStatus)).length;
    const ids = selected.filter(o => vendorMaySetPaymentStatus(o, newPaymentStatus)).map(o => o.id);

    if (lockedCount > 0) {
      toast.warning(
        lockedCount === selected.length
          ? VENDOR_PAYMENT_LOCK_REASON
          : `${lockedCount} marketplace order${lockedCount === 1 ? ' was' : 's were'} skipped — the Super Admin owns their payment status.`
      );
    }
    if (ids.length === 0) return;

    const snapshots = new Map<string, Order>();
    ids.forEach(id => {
      beginWrite(id);
      const previous = paintOrder(id, { paymentStatus: newPaymentStatus });
      if (previous) snapshots.set(id, previous);
    });
    setSelectedOrderIds([]);
    setBulkActionModal(null);

    const results = await Promise.all(
      ids.map(id =>
        persistOrder(id, { paymentStatus: newPaymentStatus }, { label: 'Bulk payment status', previous: snapshots.get(id) })
          .then(ok => ({ id, ok }))
          .finally(() => endWrite(id, false))
      )
    );

    const failed = results.filter(r => !r.ok).map(r => r.id);
    if (failed.length) {
      failed.forEach(id => {
        failedWritesRef.current[id] = true;
      });
      toast.error(
        failed.length === ids.length
          ? `Could not update the payment status of ${failed.length} order(s).`
          : `Updated ${ids.length - failed.length} of ${ids.length} orders.`,
        {
          description: failed.length === ids.length
            ? 'Please try again.'
            : `${failed.length} could not be saved and have been reverted.`,
        }
      );
    }
  };

  /**
   * Change one order's payment status.
   *
   * The badge and the dropdown label repaint synchronously on click; the PUT
   * request runs afterwards and only talks to the merchant if it fails.
   */
  const handleQuickUpdatePaymentStatus = async (
    orderId: string,
    newPaymentStatus: Order['paymentStatus']
  ) => {
    /* Defence in depth: the row control is already disabled for a marketplace
     * order, but a stale render (or a future caller) must not slip a write
     * through. The API rejects it too — see enforceVendorPaymentWrite. */
    const target = latestOrdersRef.current.find(o => o.id === orderId);
    if (target && !vendorMaySetPaymentStatus(target, newPaymentStatus)) {
      toast.error(VENDOR_PAYMENT_LOCK_REASON);
      return;
    }

    beginWrite(orderId);
    const previous = paintOrder(orderId, { paymentStatus: newPaymentStatus });

    const ok = await persistOrder(
      orderId,
      { paymentStatus: newPaymentStatus },
      { label: 'Payment status', previous }
    );
    endWrite(orderId, !ok);

    if (!ok) {
      toast.error('Could not save the payment status for this order.', {
        description: `It has been reverted to "${previous?.paymentStatus || 'Unpaid'}". Please try again.`,
      });
      return;
    }

    /* PAYMENT VERIFICATION GATE — verifying (or un-verifying) a marketplace
     * wallet payment must FLIP the fulfilment lock too. Marking a
     * 'Pending Verification' order as Paid releases it to the vendor, whose
     * dispatch button stays greyed out otherwise. Setting anything OTHER than
     * Paid re-locks the order so a TrxID marked suspect immediately blocks
     * shipping again. */
    const order = latestOrdersRef.current.find(o => o.id === orderId);
    if (order && isMarketplaceOrder(order)) {
      const unlocked = newPaymentStatus === 'Paid';
      const stillLocked = paymentVerificationLock(order);
      if (unlocked !== !stillLocked) {
        await handleQuickUpdateStatus(orderId, unlocked ? 'Preparing' : 'New');
      }
    }
  };

  /**
   * Change one order's status.
   *
   * Same optimistic contract as the payment dropdown: paint first, persist
   * second, revert and explain on failure.
   */
  const handleQuickUpdateStatus = async (orderId: string, newStatus: Order['status']) => {
    const existing = latestOrdersRef.current.find(o => o.id === orderId);
    const beforeStatus = existing?.status;
    beginWrite(orderId);

    const impliedFulfillment =
      newStatus === 'Completed'
        ? 'Delivered'
        : newStatus === 'In delivery'
        ? 'In Transit'
        : existing?.fulfillmentStatus;

    const updated: Order = {
      ...(existing || ({} as Order)),
      id: orderId,
      status: newStatus,
      fulfillmentStatus: impliedFulfillment,
    };

    // Ensure React state does NOT append duplicate objects; deduplicate by unique ID
    if (typeof setOrders === 'function') {
      setOrders(prev => prev.map(o => (o.id === updated.id ? updated : o)));
    }

    const previous = paintOrder(orderId, {
      status: newStatus,
      fulfillmentStatus: impliedFulfillment,
    });

    const ok = await persistOrder(
      orderId,
      { status: newStatus },
      { label: 'Order status', previous }
    );
    endWrite(orderId, !ok);

    if (!ok) {
      toast.error('Could not save the new order status.', {
        description: `It has been reverted to "${beforeStatus || 'New'}". Please try again.`,
      });
    }
  };

  const handleDuplicateSelectedOrders = () => {
    const selected = orders.filter(o => selectedOrderIds.includes(o.id));
    if (selected.length === 0) return;

    const duplicated: Order[] = selected.map(o => ({
      ...o,
      id: `ord-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
      orderNumber: `${o.orderNumber}-COPY`,
      createdAt: new Date().toISOString().replace('T', ' ').substring(0, 16),
      status: 'New' as const,
      tags: [...(o.tags || []), 'Duplicated'],
    }));

    onUpdateOrders([...duplicated, ...orders]);
    setSelectedOrderIds([]);
    setIsActionsDropdownOpen(false);
  };

  // ── Order deletion (single + bulk) ─────────────────────────────────────────
  /**
   * Remove orders from the table AND from MongoDB.
   *
   * The rows are dropped from state FIRST (optimistic), so the table, the
   * sidebar badge and every count widget update instantly; the ids are added
   * to `deletingIdsRef` so a background poll racing the request cannot bring
   * them back. One id goes through DELETE /api/orders/:id, several through
   * POST /api/orders/bulk-delete — both scope the write to this store via
   * `store_slug` / `merchant_id`, exactly like the PUT handler.
   *
   * On failure everything is restored (rows un-masked) and the merchant gets
   * an error toast — nothing ever disappears silently.
   */
  const deleteOrdersFromServer = async (ids: string[], label: string): Promise<boolean> => {
    const uniqueIds = Array.from(new Set(ids.map(id => String(id || '').trim()).filter(Boolean)));
    if (uniqueIds.length === 0) return false;

    const previous = latestOrdersRef.current;
    uniqueIds.forEach(id => deletingIdsRef.current.add(id));
    setDeletingOrderIds(prev => Array.from(new Set([...prev, ...uniqueIds])));
    // Optimistic removal — the UI updates instantly, before the network settles.
    syncOrders(previous.filter(o => !uniqueIds.includes(o.id)));

    try {
      const single = uniqueIds.length === 1;
      const scope = `store_slug=${encodeURIComponent(storeSlug || '')}&merchant_id=${encodeURIComponent(merchantId || '')}`;
      const res = single
        ? await fetch(`/api/orders/${encodeURIComponent(uniqueIds[0])}?${scope}`, {
            method: 'DELETE',
            headers: { 'Content-Type': 'application/json' },
          })
        : await fetch('/api/orders/bulk-delete', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              ids: uniqueIds,
              store_slug: storeSlug || '',
              storeSlug: storeSlug || '',
              merchant_id: merchantId || '',
            }),
          });

      const rawBody = await res.text().catch(() => '');
      let data: any = {};
      try {
        data = rawBody ? JSON.parse(rawBody) : {};
      } catch {
        data = {};
      }
      if (!res.ok || !data.ok) {
        throw new Error(data.error || `The server responded with HTTP ${res.status}.`);
      }

      // The rows are gone server-side: drop their write bookkeeping too so no
      // stale spinner/revert logic keeps referencing a deleted order.
      uniqueIds.forEach(id => {
        delete pendingWritesRef.current[id];
        delete failedWritesRef.current[id];
      });
      setSavingOrderIds(Object.keys(pendingWritesRef.current));

      toast.success(
        uniqueIds.length === 1 ? 'Order deleted.' : `${uniqueIds.length} orders deleted.`,
        { description: 'The change is saved in the database.' }
      );
      return true;
    } catch (err: any) {
      // Roll back: un-mask the ids and put the rows back exactly as they were.
      uniqueIds.forEach(id => deletingIdsRef.current.delete(id));
      syncOrders(previous);
      console.warn(`${label} failed:`, err?.message || err);
      toast.error(
        uniqueIds.length === 1 ? 'Could not delete that order.' : `Could not delete ${uniqueIds.length} orders.`,
        { description: err?.message || 'Please try again.' }
      );
      return false;
    } finally {
      setDeletingOrderIds(prev => prev.filter(id => !uniqueIds.includes(id)));
    }
  };

  /** Bulk toolbar "Delete Selected" → confirm modal → this. */
  const handleBulkDeleteOrders = async () => {
    const ids = orders.filter(o => selectedOrderIds.includes(o.id)).map(o => o.id);
    if (ids.length === 0) {
      setBulkActionModal(null);
      return;
    }
    const ok = await deleteOrdersFromServer(ids, 'Bulk delete');
    if (ok) {
      setSelectedOrderIds([]);
      setExpandedOrderIds(prev => prev.filter(id => !ids.includes(id)));
      setBulkActionModal(null);
    }
    // On failure the modal stays open so the merchant can retry.
  };

  /** Row / expanded-panel "Delete Order" → confirm modal → this. */
  const handleDeleteSingleOrder = async () => {
    const target = orderToDelete;
    if (!target) return;
    setOrderToDelete(null);
    const ok = await deleteOrdersFromServer([target.id], 'Order delete');
    if (ok) {
      setSelectedOrderIds(prev => prev.filter(id => id !== target.id));
      setExpandedOrderIds(prev => prev.filter(id => id !== target.id));
    }
  };

  const handleExportCSV = (ordersToExport: Order[]) => {
    const headers = ['Order #', 'Source', 'Customer Name', 'Phone', 'Platform', 'Payment Method', 'Payment Status', 'Courier', 'Status', 'Total BDT', 'Created At'];
    const rows = ordersToExport.map(o => [
      o.orderNumber,
      o.source || 'Store',
      `"${o.customerName}"`,
      o.customerPhone,
      o.platform || 'Mobile web',
      o.paymentMethod,
      o.paymentStatus,
      o.courierName || 'Unassigned',
        o.status || 'New',
        toNumber(o?.totalBDT),
        safeDate(o?.createdAt, '')
      ]);

    const csvContent = 'data:text/csv;charset=utf-8,' + [headers.join(','), ...rows.map(e => e.join(','))].join('\n');
    const encodedUri = encodeURI(csvContent);
    const link = document.createElement('a');
    link.setAttribute('href', encodedUri);
    link.setAttribute('download', `Zid_Orders_Export_${new Date().toISOString().slice(0, 10)}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const handleExportDetailedCSV = (ordersToExport: Order[]) => {
    const headers = [
      'Order #', 'Customer Name', 'Phone', 'Address', 'City', 'Delivery Zone',
      'Item Name', 'Variant', 'Quantity', 'Unit Price BDT', 'Total Item BDT',
      'Payment Method', 'Payment Status', 'Order Status', 'Courier', 'Created At'
    ];
    const rows: string[][] = [];
    ordersToExport.forEach(o => {
      o.items.forEach(item => {
        rows.push([
          o.orderNumber,
          `"${o.customerName}"`,
          o.customerPhone,
          `"${o.address}"`,
          o.customerCity,
          o.deliveryZone,
          `"${item.productName}"`,
          item.variant,
          item.quantity.toString(),
          item.unitPriceBDT.toString(),
          (item.quantity * item.unitPriceBDT).toString(),
          o.paymentMethod,
          o.paymentStatus,
          o.status || 'New',
          o.courierName || 'Unassigned',
          safeDate(o?.createdAt, '')
        ]);
      });
    });

    const csvContent = 'data:text/csv;charset=utf-8,' + [headers.join(','), ...rows.map(e => e.join(','))].join('\n');
    const encodedUri = encodeURI(csvContent);
    const link = document.createElement('a');
    link.setAttribute('href', encodedUri);
    link.setAttribute('download', `Zid_Detailed_Orders_Report_${new Date().toISOString().slice(0, 10)}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  /**
   * Schedule a pickup for every selected order.
   *
   * Paint all rows immediately (the merchant sees the courier + tracking code at
   * once) and persist each one in the background. A partial failure is reported
   * without discarding the rows that did save.
   */
  const handleScheduleBulkPickup = async () => {
    const ids = orders.filter(o => selectedOrderIds.includes(o.id)).map(o => o.id);
    if (ids.length === 0) return;

    const snapshots = new Map<string, Order>();
    ids.forEach(id => {
      beginWrite(id);
      const previous = paintOrder(id, {
        status: 'In delivery',
        fulfillmentStatus: 'In Transit',
        courierName: pickupCourier,
        trackingCode: `SF-BD-${Math.floor(100000 + Math.random() * 900000)}`,
      });
      if (previous) snapshots.set(id, previous);
    });
    setSelectedOrderIds([]);
    setBulkActionModal(null);

    const results = await Promise.all(
      ids.map(id => {
        const painted = latestOrdersRef.current.find(o => o.id === id);
        return persistOrder(
          id,
          {
            status: 'In delivery',
            fulfillmentStatus: 'In Transit',
            courier_name: pickupCourier,
            courierName: pickupCourier,
            shipping_courier: pickupCourier,
            tracking_code: painted?.trackingCode,
            trackingCode: painted?.trackingCode,
          },
          { label: 'Pickup schedule', previous: snapshots.get(id) }
        )
          .then(ok => ({ id, ok }))
          .finally(() => endWrite(id, false));
      })
    );

    const failed = results.filter(r => !r.ok).map(r => r.id);
    if (failed.length) {
      failed.forEach(id => {
        failedWritesRef.current[id] = true;
      });
      toast.error(
        failed.length === ids.length
          ? `Could not schedule pickup for ${failed.length} order(s).`
          : `Scheduled pickup for ${ids.length - failed.length} of ${ids.length} orders.`,
        {
          description: failed.length === ids.length
            ? 'Please try again.'
            : `${failed.length} could not be saved and have been reverted.`,
        }
      );
    }
  };

  const handleAddTag = (orderId: string) => {
    const tag = newTagInput[orderId]?.trim();
    if (!tag) return;

    const updated = orders.map(ord => {
      if (ord.id === orderId) {
        const existing = ord.tags || [];
        if (!existing.includes(tag)) {
          return { ...ord, tags: [...existing, tag] };
        }
      }
      return ord;
    });
    onUpdateOrders(updated);
    setNewTagInput({ ...newTagInput, [orderId]: '' });
  };

  const handleRemoveTag = (orderId: string, tagToRemove: string) => {
    const updated = orders.map(ord => {
      if (ord.id === orderId) {
        return { ...ord, tags: (ord.tags || []).filter(t => t !== tagToRemove) };
      }
      return ord;
    });
    onUpdateOrders(updated);
  };

  const [isCreatingManualOrder, setIsCreatingManualOrder] = useState(false);
  const [manualOrderError, setManualOrderError] = useState<string | null>(null);

  /**
   * Create a manual (dashboard/POS) order.
   *
   * WHY THIS IS ASYNC NOW
   * ---------------------
   * It used to be a pure `onUpdateOrders([newOrd, ...orders])`. That painted the
   * row in React state and nothing else: the order was never sent to Mongo, so
   * the 4-second poll deleted it again and it was gone on reload. It also
   * carried no `is_manual` flag, so even if it had survived the "Manual orders"
   * tab could not find it.
   *
   * Now it POSTs to /api/orders first (which persists `is_manual: true` and a
   * manual `source`), paints optimistically so the UI stays instant, and reports
   * a real failure instead of silently dropping the order.
   */
  /**
   * F-commerce share: build the invoice + tracking text for one order, copy it
   * to the clipboard, and — when the merchant saved a Messenger Page ID — open
   * the chat so it can be pasted with one tap.
   *
   * The message is generated locally (no server round-trip) because the invoice
   * URL is deterministic: the same order token the A4 receipt prints is encoded
   * in the link, so the customer opens the exact document the merchant has.
   */
  const handleShareToMessenger = async (ord: Order) => {
    const message = buildMessengerOrderMessage(storeSlug, ord, ord.customerName);
    const copied = await copyToClipboard(message);

    const pageId = String(facebookPageId || '').trim();
    const opened = openMessengerChat(pageId);

    if (copied && opened) {
      toast.success('Message copied — paste it into the Messenger chat that just opened.');
    } else if (copied) {
      toast.success('Invoice & tracking message copied to clipboard.');
    } else if (opened) {
      toast.success('Messenger chat opened. Copy the message from the order row to paste it.');
    } else {
      // Last resort: show the text so the merchant can select and copy it.
      window.prompt('Copy this message to send on Messenger:', message);
    }
  };

  const handleCreateManualOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    await saveManualOrder({ sendInvoice: false });
  };

  /**
   * "Create & Send Invoice" — save the manual order, then hand the merchant a
   * ready-to-paste invoice + tracking message.
   *
   * The order is saved FIRST and the share only happens on success, so a failed
   * save never leaves the merchant sharing a link to an order that does not
   * exist. The A4 receipt is available from the order row as before.
   */
  const handleCreateAndSendInvoice = async () => {
    await saveManualOrder({ sendInvoice: true });
  };

  /**
   * Shared save path for both manual-order buttons.
   *
   * WHY A SHARED PATH
   * -----------------
   * The two buttons differ only in what happens AFTER a successful save. Keeping
   * one save routine means validation, the optimistic paint, the server POST and
   * the error handling can never drift between them.
   */
  const saveManualOrder = async ({ sendInvoice }: { sendInvoice: boolean }) => {
    if (isCreatingManualOrder) return;
    setIsCreatingManualOrder(true);
    setManualOrderError(null);

    const orderNumber = `72200${Math.floor(800 + Math.random() * 199)}`;
    // "Others" resolution: when the merchant picks "Others" the typed custom
    // value wins; a blank custom field falls back to "Others" itself so the
    // saved order never carries an empty city/courier.
    const resolvedCity = manualForm.customerCity === 'Others'
      ? (manualForm.customCity.trim() || 'Others')
      : manualForm.customerCity;
    const resolvedCourier = manualForm.courierName === 'Others'
      ? (manualForm.customCourier.trim() || 'Others')
      : manualForm.courierName;
    const newOrd: Order = {
      id: `ord-${Date.now()}`,
      orderNumber: `#${orderNumber}`,
      source: 'Manual',
      // The explicit flag the "Manual orders" tab and the `isManual` Mongo query
      // both look for. Set here AND on the server record.
      isManual: true,
      customerName: manualForm.customerName,
      customerPhone: manualForm.customerPhone,
      customerCity: resolvedCity,
      deliveryZone: manualForm.deliveryZone,
      address: manualForm.address,
      platform: 'POS',
      merchantId,
      storeSlug,
      totalBDT: manualForm.quantity * manualForm.unitPriceBDT,
      paymentMethod: manualForm.paymentMethod,
      paymentStatus: manualForm.paymentMethod === 'COD' ? 'Unpaid' : 'Paid',
      fulfillmentStatus: 'Unfulfilled',
      status: 'New',
      courierName: resolvedCourier,
      trackingCode: `SF-BD-${Math.floor(100000 + Math.random() * 900000)}`,
      tags: ['Manual Order', 'POS'],
      createdAt: new Date().toISOString().replace('T', ' ').substring(0, 16),
      items: [
        {
          id: `item-${Date.now()}`,
          productName: manualForm.itemTitle,
          variant: 'Standard',
          quantity: manualForm.quantity,
          unitPriceBDT: manualForm.unitPriceBDT,
          image: '',
        },
      ],
    };

    try {
      const res = await fetch('/api/orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...newOrd,
          orderNumber,
          isManual: true,
          is_manual: true,
          source: 'Manual',
          order_source: 'Manual',
          // Send every store reference so the record is queryable by whichever
          // one this dashboard polls with.
          storeId: merchantId,
          store_id: merchantId,
          storeSlug,
          store_slug: storeSlug,
          merchantId,
          merchant_id: merchantId,
        }),
      });
      const data = await res.json().catch(() => null);

      if (!res.ok || data?.ok === false) {
        throw new Error(data?.error || data?.message || `The order could not be saved (HTTP ${res.status}).`);
      }

      onUpdateOrders([newOrd, ...orders]);
      setIsManualModalOpen(false);
      setManualForm({
        customerName: '', customerPhone: '', customerCity: 'Dhaka', customCity: '',
        deliveryZone: 'Inside Dhaka', address: '', itemTitle: '',
        quantity: 1, unitPriceBDT: 0, paymentMethod: 'COD', courierName: 'Steadfast Courier', customCourier: '',
      });

      // The order is committed, so the invoice share is safe to offer.
      if (sendInvoice) {
        await handleShareToMessenger(newOrd);
      }
    } catch (err: any) {
      // Do NOT paint an order that does not exist in the database — the next
      // poll would erase it and the merchant would think it saved.
      setManualOrderError(err?.message || 'The manual order could not be saved.');
    } finally {
      setIsCreatingManualOrder(false);
    }
  };

  // Payment & Order Status Options Configuration
  const PAYMENT_STATUS_OPTIONS: { label: Order['paymentStatus']; color: string; bg: string }[] = [
    { label: 'Paid', color: 'text-[#8b5cf6]', bg: 'bg-[#8b5cf6]' },
    { label: 'Pending Verification', color: 'text-[#8b5cf6]', bg: 'bg-[#8b5cf6]' },
    { label: 'Partially paid', color: 'text-[#8b5cf6]', bg: 'bg-[#8b5cf6]' },
    { label: 'Unpaid', color: 'text-amber-400', bg: 'bg-amber-400' },
    { label: 'Voided', color: 'text-rose-400', bg: 'bg-rose-400' },
  ];

  const ORDER_STATUS_OPTIONS: { label: NonNullable<Order['status']>; color: string; bg: string }[] = [
    { label: 'New', color: 'text-[#8b5cf6]', bg: 'bg-[#8b5cf6]' },
    { label: 'Preparing', color: 'text-amber-400', bg: 'bg-amber-400' },
    { label: 'Ready', color: 'text-purple-400', bg: 'bg-purple-400' },
    { label: 'In delivery', color: 'text-cyan-400', bg: 'bg-cyan-400' },
    { label: 'Completed', color: 'text-[#8b5cf6]', bg: 'bg-[#8b5cf6]' },
    { label: 'Cancelled', color: 'text-rose-400', bg: 'bg-rose-400' },
  ];

  // Inline Payment Status Dropdown Helper
  const renderPaymentStatusDropdown = (ord: Order) => {
    const current = ord.paymentStatus || 'Unpaid';
    const isOpen = activeMenu?.id === ord.id && activeMenu?.type === 'payment';
    const isSaving = savingOrderIds.includes(ord.id);

    /* PAYMENT STATUS OWNERSHIP — a marketplace order is paid to the PLATFORM.
     * The Super Admin reconciles the TrxID and credits the merchant's wallet
     * (PATCH /api/admin/orders/:id/payment-verification). A vendor editing it
     * here could mark an unverified transfer Paid and dispatch the parcel, so
     * the control is rendered READ-ONLY for them. Store-link and manual orders
     * are settled with the merchant directly and stay fully editable. The same
     * rule is enforced server-side; see vendorCanEditPaymentStatus(). */
    const paymentLocked = !vendorCanEditPaymentStatus(ord);

    const getStyle = (status: Order['paymentStatus']) => {
      switch (status) {
        case 'Paid':
          return 'bg-[#8b5cf6]/20 text-[#8b5cf6] border-[#8b5cf6]/40 hover:bg-[#8b5cf6]/30';
        case 'Pending Verification':
          return 'bg-[#161a26]/20 text-[#8b5cf6] border-[#161a26]/40 hover:bg-[#161a26]/30';
        case 'Partially paid':
          return 'bg-[#161a26]/20 text-[#8b5cf6] border-[#161a26]/40 hover:bg-[#161a26]/30';
        case 'Unpaid':
          return 'bg-amber-500/20 text-amber-400 border-amber-500/40 hover:bg-amber-500/30';
        case 'Voided':
          return 'bg-rose-500/20 text-rose-400 border-rose-500/40 hover:bg-rose-500/30';
        default:
          return 'bg-[#161a26]0/20 text-slate-300 border-slate-500/40 hover:bg-[#161a26]0/30';
      }
    };

    return (
      <div className="relative inline-block text-left" onClick={(e) => e.stopPropagation()}>
        <button
          type="button"
          disabled={paymentLocked}
          aria-disabled={paymentLocked}
          aria-label={paymentLocked ? `${current} — locked, Super Admin only` : `Payment status: ${current}`}
          title={paymentLocked ? VENDOR_PAYMENT_LOCK_REASON : 'Change payment status'}
          onClick={() => {
            if (paymentLocked) return;
            setActiveMenu(isOpen ? null : { id: ord.id, type: 'payment' });
          }}
          className={`px-2.5 py-1.5 rounded-lg text-[11px] font-extrabold border inline-flex items-center gap-1.5 shadow-md ${getStyle(current)} ${
            paymentLocked
              ? 'cursor-not-allowed opacity-80 saturate-50 hover:bg-transparent'
              : 'cursor-pointer'
          } ${isSaving ? 'opacity-70' : ''}`}
        >
          <span>{current}</span>
          {isSaving ? (
            <RefreshCw className="w-3.5 h-3.5 animate-spin" title="Saving…" />
          ) : paymentLocked ? (
            <Lock className="w-3.5 h-3.5" aria-hidden="true" />
          ) : (
            <ChevronDown className={`w-3.5 h-3.5 transition-transform duration-200 ${isOpen ? 'rotate-180' : ''}`} />
          )}
        </button>

        {isOpen && !paymentLocked && (
          <div className="absolute left-0 mt-1.5 w-44 bg-[#1D212E] border border-[#2a2f45] rounded-xl shadow-2xl z-[100] py-1 divide-y divide-[#2a2f45]">
            <div className="px-3 py-1.5 text-[9px] font-black uppercase text-slate-400 tracking-wider">
              Payment Status
            </div>
            <div className="py-1">
              {PAYMENT_STATUS_OPTIONS.map((opt) => {
                // A reversed/paid store order cannot go back to a collectable
                // state; see vendorMaySetPaymentStatus().
                const allowed = vendorMaySetPaymentStatus(ord, opt.label);
                return (
                  <button
                    key={opt.label}
                    type="button"
                    disabled={!allowed}
                    title={allowed ? undefined : 'A paid order cannot be moved back to a payable state.'}
                    onClick={() => {
                      if (!allowed) return;
                      handleQuickUpdatePaymentStatus(ord.id, opt.label);
                      setActiveMenu(null);
                    }}
                    className={`w-full text-left px-3 py-1.5 text-xs font-bold flex items-center justify-between transition ${opt.color} ${
                      allowed ? 'hover:bg-[#161a26] cursor-pointer' : 'opacity-40 cursor-not-allowed'
                    }`}
                  >
                    <div className="flex items-center gap-2">
                      <span className={`w-2 h-2 rounded-full ${opt.bg}`} />
                      <span>{opt.label}</span>
                    </div>
                    {current === opt.label && <Check className="w-3.5 h-3.5 text-[#8b5cf6]" />}
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>
    );
  };

  // Inline Order Status Dropdown Helper
  const renderOrderStatusDropdown = (ord: Order) => {
    // Canonicalised so the badge and the active status tab always agree.
    const current = canonicalStatusOf(ord) as Order['status'];
    const isOpen = activeMenu?.id === ord.id && activeMenu?.type === 'status';
    const isSaving = savingOrderIds.includes(ord.id);

    const getStyle = (status: Order['status']) => {
      switch (status) {
        case 'New':
          return 'bg-[#161a26]/20 text-[#8b5cf6] border-[#161a26]/40 hover:bg-[#161a26]/30';
        case 'Preparing':
          return 'bg-amber-500/20 text-amber-400 border-amber-500/40 hover:bg-amber-500/30';
        case 'Ready':
          return 'bg-purple-500/20 text-purple-400 border-purple-500/40 hover:bg-purple-500/30';
        case 'In delivery':
          return 'bg-cyan-500/20 text-cyan-400 border-cyan-500/40 hover:bg-cyan-500/30';
        case 'Completed':
          return 'bg-[#8b5cf6]/20 text-[#8b5cf6] border-[#8b5cf6]/40 hover:bg-[#8b5cf6]/30';
        case 'Cancelled':
          return 'bg-rose-500/20 text-rose-400 border-rose-500/40 hover:bg-rose-500/30';
        case 'Processing reverse':
          return 'bg-orange-500/20 text-orange-400 border-orange-500/40 hover:bg-orange-500/30';
        case 'Partially Reversed':
          return 'bg-pink-500/20 text-pink-400 border-pink-500/40 hover:bg-pink-500/30';
        case 'Reversed':
          return 'bg-[#161a26]0/20 text-slate-300 border-slate-500/40 hover:bg-[#161a26]0/30';
        default:
          return 'bg-[#161a26]/20 text-[#8b5cf6] border-[#161a26]/40 hover:bg-[#161a26]/30';
      }
    };

    return (
      <div className="relative inline-block text-left" onClick={(e) => e.stopPropagation()}>
        <button
          type="button"
          onClick={() => setActiveMenu(isOpen ? null : { id: ord.id, type: 'status' })}
          className={`px-2.5 py-1.5 rounded-lg text-[11px] font-extrabold border transition cursor-pointer inline-flex items-center gap-1.5 shadow-md ${getStyle(current)} ${isSaving ? 'opacity-70' : ''}`}
        >
          <span>{current}</span>
          {isSaving ? (
            <RefreshCw className="w-3.5 h-3.5 animate-spin" title="Saving…" />
          ) : (
            <ChevronDown className={`w-3.5 h-3.5 transition-transform duration-200 ${isOpen ? 'rotate-180' : ''}`} />
          )}
        </button>

        {isOpen && (
          <div className="absolute left-0 mt-1.5 w-44 bg-[#1D212E] border border-[#2a2f45] rounded-xl shadow-2xl z-[100] py-1 divide-y divide-[#2a2f45]">
            <div className="px-3 py-1.5 text-[9px] font-black uppercase text-slate-400 tracking-wider">
              Order Status
            </div>
            <div className="py-1">
              {ORDER_STATUS_OPTIONS.map((opt) => (
                <button
                  key={opt.label}
                  type="button"
                  onClick={() => {
                    handleQuickUpdateStatus(ord.id, opt.label);
                    setActiveMenu(null);
                  }}
                  className={`w-full text-left px-3 py-1.5 text-xs font-bold flex items-center justify-between hover:bg-[#161a26] transition cursor-pointer ${opt.color}`}
                >
                  <div className="flex items-center gap-2">
                    <span className={`w-2 h-2 rounded-full ${opt.bg}`} />
                    <span>{opt.label}</span>
                  </div>
                  {current === opt.label && <Check className="w-3.5 h-3.5 text-[#8b5cf6]" />}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    );
  };

  const selectedOrders = useMemo(() => {
    return orders.filter(o => selectedOrderIds.includes(o.id));
  }, [orders, selectedOrderIds]);

  // Store branding for the print previews and the A4 popup document
  // (resolved once from the cached merchant profile — see PrintLabel.tsx).
  const printStore = useMemo(() => resolvePrintStoreInfo(), []);

  // Returns / Requests sub-menu — the dedicated customer-return queue.
  const renderReturnsPanel = () => (
    <div className="bg-[#11141d] border border-[#2a2f45] rounded-2xl p-6 space-y-4 shadow-lg">
      <div className="flex items-center justify-between border-b border-[#2a2f45] pb-4">
        <div>
          <h3 className="text-base font-bold text-white flex items-center gap-2">
            <RotateCcw className="w-5 h-5 text-amber-400" />
            <span>Returns Requests</span>
          </h3>
          <p className="text-xs text-slate-400 mt-0.5">
            Customer return requests from your storefront. Approving or rejecting updates the order
            and the customer&apos;s tracking timeline live.
          </p>
        </div>
        <span
          className={`text-xs font-bold px-3 py-1 rounded-full border shrink-0 ${
            pendingReturns > 0
              ? 'text-amber-300 bg-amber-500/10 border-amber-500/30'
              : 'text-slate-400 bg-[#161a26]0/10 border-slate-500/30'
          }`}
        >
          {pendingReturns} Pending
        </span>
      </div>

      {returnRequests.length === 0 ? (
        <div className="py-14 text-center">
          <div className="mx-auto w-14 h-14 rounded-2xl bg-[#11141d] border border-[#2a2f45] flex items-center justify-center">
            <PackageCheck className="w-6 h-6 text-slate-500" />
          </div>
          <p className="mt-4 text-sm font-bold text-slate-300">No return requests yet</p>
          <p className="mt-1 text-xs text-slate-500 max-w-sm mx-auto leading-relaxed">
            When a customer requests a return from their account, it appears here with its order,
            product and reason so you can approve or reject it.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {returnRequests.map((ret) => {
            const busy = returnDecisionBusy[ret.id];
            const resolved = ret.status !== 'Pending';
            return (
              <div key={ret.id} className="bg-[#11141d] p-4 rounded-xl border border-[#2a2f45] space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-black uppercase tracking-[0.15em] text-slate-400 font-mono">
                        #{ret.orderNumber || ret.orderId}
                      </span>
                      <span className={`text-[10px] font-black px-2 py-0.5 rounded-full border ${RETURN_BADGE[ret.status]}`}>
                        {ret.status}
                      </span>
                      {ret.token && (
                        <span className="text-[10px] font-mono text-amber-400/90 bg-amber-500/10 border border-amber-500/30 px-2 py-0.5 rounded-full">
                          {ret.token}
                        </span>
                      )}
                    </div>

                    <div className="mt-2 grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-1 text-xs text-slate-400">
                      <span className="truncate"><span className="text-slate-500">Customer:</span>{' '}<span className="font-semibold text-slate-200">{ret.customerName || 'Customer'}</span></span>
                      <span className="truncate"><span className="text-slate-500">Phone:</span>{' '}<span className="font-semibold text-slate-200">{ret.customerPhone || '—'}</span></span>
                      <span className="truncate"><span className="text-slate-500">Product:</span>{' '}<span className="font-semibold text-slate-200">{ret.productName || '—'}</span></span>
                      <span className="truncate"><span className="text-slate-500">Placed:</span> {safeDate(ret.createdAt)}</span>
                    </div>

                    <div className="mt-2 text-xs">
                      <span className="text-slate-500">Reason:</span>{' '}
                      <span className="font-semibold text-amber-300">{ret.reason || '—'}</span>
                      {ret.note && <span className="text-slate-400"> — {ret.note}</span>}
                    </div>
                  </div>

                  {/*
                   * SafeImage, not a raw <img>: a return can point at a
                   * deleted product photo or a host that stopped serving it,
                   * and a bare <img> then paints the browser's broken-image
                   * icon. The loader swaps to the local placeholder on error.
                   */}
                  <SafeImage
                    src={ret.image}
                    alt={ret.productName || ''}
                    className="w-16 h-16 rounded-lg object-cover border border-[#2a2f45] shrink-0"
                  />
                </div>

                {/* Actions — only meaningful while the request is still pending.
                    A decided row shows its outcome instead of stale buttons. */}
                <div className="flex items-center justify-end gap-2 border-t border-[#2a2f45] pt-3">
                  {resolved ? (
                    <span className="text-xs font-bold text-slate-400 flex items-center gap-1.5">
                      <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                      {ret.status === 'Approved' ? 'Return approved'
                        : ret.status === 'Rejected' ? 'Return rejected'
                        : 'Refunded'}
                    </span>
                  ) : (
                    <>
                      <button
                        onClick={() => void handleReturnDecision(ret, 'Rejected')}
                        disabled={Boolean(busy)}
                        className="px-3.5 py-2 rounded-xl text-xs font-bold text-rose-300 bg-rose-500/10 border border-rose-500/30 hover:bg-rose-500/20 transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        {busy === 'Rejected' ? 'Rejecting…' : 'Reject Return'}
                      </button>
                      <button
                        onClick={() => void handleReturnDecision(ret, 'Approved')}
                        disabled={Boolean(busy)}
                        className="px-3.5 py-2 rounded-xl text-xs font-bold text-emerald-950 bg-emerald-400 hover:bg-emerald-300 transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-1.5"
                      >
                        {busy === 'Approved' ? (
                          <><RefreshCw className="w-3.5 h-3.5 animate-spin" /> Approving…</>
                        ) : (
                          'Approve Return'
                        )}
                      </button>
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );


  return (
    <div className="space-y-6 relative">
      {/* Click outside backdrop overlay for inline status dropdowns */}
      {activeMenu && (
        <div
          className="fixed inset-0 z-[40] bg-transparent"
          onClick={() => setActiveMenu(null)}
        />
      )}
      {/* While the first /api/orders request is in flight (ordersHydrated === false),
          show a loader so the merchant isn't left with an empty orders table. */}
      {!showOrders && (
        <div className="flex flex-col items-center justify-center py-20 text-slate-500">
          <Loader2 className="w-10 h-10 animate-spin mb-3 text-slate-400" />
          <p className="font-medium">Loading your orders…</p>
        </div>
      )}
      {!showOrders ? null : (
        <>
          {/* 1. Header & Orders Sub-menu */}
      <div className="bg-[#11141d] border border-[#2a2f45] p-5 sm:p-6 rounded-2xl flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <span className="text-xs font-bold text-[#8b5cf6] uppercase bg-[#8b5cf6]/10 px-2.5 py-0.5 rounded border border-[#8b5cf6]/20">
              Orders Management
            </span>
          </div>
          <h1 className="text-2xl font-black text-white">Store Orders & Fulfillment</h1>
        </div>

        {/* Create Order Button */}
        <button
          onClick={() => setIsManualModalOpen(true)}
          className="bg-[#8b5cf6] hover:bg-[#8b5cf6] text-slate-950 font-extrabold px-4 py-2.5 rounded-xl text-xs flex items-center justify-center gap-2 cursor-pointer shadow-lg shadow-[#8b5cf6]/20 transition"
        >
          <Plus className="w-4 h-4 stroke-[3]" />
          <span>Create Order (+)</span>
        </button>

        {/* Manual Refresh Button */}
        <button
          onClick={handleRefreshOrders}
          disabled={isRefreshing}
          className="bg-[#11141d] hover:bg-[#161a26] text-slate-300 font-extrabold px-4 py-2.5 rounded-xl text-xs flex items-center justify-center gap-2 cursor-pointer border border-[#2a2f45] transition disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {isRefreshing ? (
            <RefreshCw className="w-4 h-4 animate-spin" />
          ) : (
            <RefreshCw className="w-4 h-4" />
          )}
          <span>Refresh</span>
        </button>
      </div>

      {/* Orders Sub-menu Tabs */}
      <div className="flex items-center gap-2 border-b border-[#2a2f45] pb-3">
        <button
          onClick={() => setSubMenu('all')}
          className={`px-4 py-2 rounded-xl text-xs font-bold transition cursor-pointer flex items-center gap-2 ${
            subMenu === 'all'
              ? 'bg-[#8b5cf6] text-slate-950 shadow-md'
              : 'bg-[#11141d] text-slate-300 border border-[#2a2f45] hover:border-slate-500'
          }`}
        >
          <ShoppingBag className="w-4 h-4" />
          <span>All orders</span>
          <span className="text-[10px] px-1.5 py-0.2 rounded font-mono bg-[#11141d]/20">{displayOrders.length}</span>
        </button>

        <button
          onClick={() => setSubMenu('manual')}
          className={`px-4 py-2 rounded-xl text-xs font-bold transition cursor-pointer flex items-center gap-2 ${
            subMenu === 'manual'
              ? 'bg-[#8b5cf6] text-slate-950 shadow-md'
              : 'bg-[#11141d] text-slate-300 border border-[#2a2f45] hover:border-slate-500'
          }`}
        >
          <Building2 className="w-4 h-4" />
          <span>Manual orders</span>
          <span className="text-[10px] px-1.5 py-0.2 rounded font-mono bg-[#11141d]/20">
            {orders.filter(o => isManualOrder(o)).length}
          </span>
        </button>

        <button
          onClick={() => setSubMenu('abandoned')}
          className={`px-4 py-2 rounded-xl text-xs font-bold transition cursor-pointer flex items-center gap-2 ${
            subMenu === 'abandoned'
              ? 'bg-amber-500 text-slate-950 shadow-md'
              : 'bg-[#11141d] text-slate-300 border border-[#2a2f45] hover:border-slate-500'
          }`}
        >
          <AlertCircle className="w-4 h-4" />
          <span>Abandoned carts</span>
          <span className="text-[10px] px-1.5 py-0.2 rounded font-mono bg-[#11141d]/20">0</span>
        </button>

        {/* Dedicated Returns / Requests tab. The badge counts PENDING customer
            return requests and highlights amber while any are outstanding, so
            the merchant can see at a glance that something needs a decision. */}
        <button
          onClick={() => setSubMenu('returns')}
          className={`px-4 py-2 rounded-xl text-xs font-bold transition cursor-pointer flex items-center gap-2 ${
            subMenu === 'returns'
              ? 'bg-amber-500 text-slate-950 shadow-md'
              : 'bg-[#11141d] text-slate-300 border border-[#2a2f45] hover:border-slate-500'
          }`}
        >
          <RotateCcw className="w-4 h-4" />
          <span>Returns Requests</span>
          <span
            className={`text-[10px] px-1.5 py-0.2 rounded font-mono ${
              pendingReturns > 0
                ? subMenu === 'returns'
                  ? 'bg-[#11141d]/30'
                  : 'bg-amber-500 text-slate-950 font-black'
                : 'bg-[#11141d]/20'
            }`}
          >
            {pendingReturns}
          </span>
        </button>
      </div>

      {/* Orders Source Tabs — top-level toggle between Marketplace orders and
          Store-link (custom storefront / manual / POS) orders. Always shown on
          the "All orders" sub-view so merchants never confuse the two flows. */}
      {subMenu === 'all' && (
        <div className="flex items-center gap-2 border-b border-[#2a2f45] pb-3">
          <button
            onClick={() => setSourceTypeTab('All')}
            className={`px-4 py-2 rounded-xl text-xs font-bold transition cursor-pointer flex items-center gap-2 ${
              sourceTypeTab === 'All'
                ? 'bg-[#8b5cf6] text-slate-950 shadow-md'
                : 'bg-[#11141d] text-slate-300 border border-[#2a2f45] hover:border-slate-500'
            }`}
          >
            <ShoppingBag className="w-4 h-4" />
            <span>All Orders</span>
            <span className="text-[10px] px-1.5 py-0.2 rounded font-mono bg-[#11141d]/20">{displayOrders.length}</span>
          </button>
          <button
            onClick={() => setSourceTypeTab('Marketplace')}
            className={`px-4 py-2 rounded-xl text-xs font-bold transition cursor-pointer flex items-center gap-2 ${
              sourceTypeTab === 'Marketplace'
                ? 'bg-[#161a26] text-white shadow-md'
                : 'bg-[#11141d] text-slate-300 border border-[#2a2f45] hover:border-slate-500'
            }`}
          >
            <Store className="w-4 h-4" />
            <span>Marketplace</span>
            <span className="text-[10px] px-1.5 py-0.2 rounded font-mono bg-[#11141d]/20">{orders.filter(o => isMarketplaceOrder(o)).length}</span>
          </button>
          <button
            onClick={() => setSourceTypeTab('Store-link')}
            className={`px-4 py-2 rounded-xl text-xs font-bold transition cursor-pointer flex items-center gap-2 ${
              sourceTypeTab === 'Store-link'
                ? 'bg-[#8b5cf6] text-slate-950 shadow-md'
                : 'bg-[#11141d] text-slate-300 border border-[#2a2f45] hover:border-slate-500'
            }`}
          >
            <Globe className="w-4 h-4" />
            <span>Store-link</span>
            <span className="text-[10px] px-1.5 py-0.2 rounded font-mono bg-[#11141d]/20">{orders.filter(o => !isMarketplaceOrder(o)).length}</span>
          </button>
        </div>
      )}

      {subMenu === 'returns' ? (
        renderReturnsPanel()
      ) : subMenu !== 'abandoned' ? (
        <>
          {/* 2. Status Tabs Horizontal Scrollable Bar */}
          <div className="bg-[#11141d] border border-[#2a2f45] p-2 rounded-2xl overflow-x-auto scrollbar-thin">
            <div className="flex items-center gap-1.5 min-w-max">
              {STATUS_TABS.map((tab) => {
                const count = statusCounts[tab] || 0;
                const isActive = statusTab === tab;
                return (
                  <button
                    key={tab}
                    onClick={() => setStatusTab(tab)}
                    className={`px-3.5 py-2 rounded-xl text-xs font-semibold whitespace-nowrap transition cursor-pointer flex items-center gap-1.5 ${
                      isActive
                        ? 'bg-[#8b5cf6] text-slate-950 font-extrabold shadow-sm'
                        : 'text-slate-300 hover:bg-[#11141d] hover:text-white'
                    }`}
                  >
                    <span>{tab}</span>
                    <span className={`text-[10px] px-1.5 py-0.2 rounded-full font-mono ${
                      isActive ? 'bg-[#11141d]/20 text-slate-950' : 'bg-[#11141d] text-slate-400 border border-[#2a2f45]'
                    }${showOrders ? '' : ' animate-pulse'}`}>
                      {showOrders ? count : '…'}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 3. Top Controls Bar (Search, Filter, Sort, Export, Create) */}
          <div className="bg-[#11141d] border border-[#2a2f45] p-4 rounded-2xl flex flex-col lg:flex-row items-stretch lg:items-center justify-between gap-3">
            {/* Search Bar */}
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                placeholder="Search by Order #, Customer Name, Phone, Address or Item..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full bg-[#11141d] border border-[#2a2f45] rounded-xl pl-10 pr-4 py-2 text-xs text-white placeholder-slate-500 focus:border-[#8b5cf6] focus:outline-none transition"
              />
              {searchQuery && (
                <button
                  onClick={() => setSearchQuery('')}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white text-xs cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>

            {/* Controls Right */}
            <div className="flex flex-wrap items-center gap-2">
              {/* Filter Button */}
              <button
                onClick={() => setIsFilterModalOpen(!isFilterModalOpen)}
                className={`px-3.5 py-2 rounded-xl text-xs font-bold border transition flex items-center gap-2 cursor-pointer ${
                  (filterSource !== 'All' || filterPlatform !== 'All' || filterPaymentMethod !== 'All' || filterPaymentStatus !== 'All' || filterCourier !== 'All')
                    ? 'bg-[#8b5cf6]/15 text-[#8b5cf6] border-[#8b5cf6]/40'
                    : 'bg-[#11141d] text-slate-300 border-[#2a2f45] hover:border-slate-500'
                }`}
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
                <span>Filter</span>
                {(filterSource !== 'All' || filterPlatform !== 'All' || filterPaymentMethod !== 'All' || filterPaymentStatus !== 'All' || filterCourier !== 'All') && (
                  <span className="w-2 h-2 rounded-full bg-[#8b5cf6]" />
                )}
              </button>

              {/* Sort Dropdown */}
              <div className="relative">
                <select
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value as any)}
                  className="bg-[#11141d] text-slate-300 border border-[#2a2f45] rounded-xl px-3 py-2 text-xs font-bold focus:outline-none focus:border-[#8b5cf6] cursor-pointer appearance-none pr-8"
                >
                  <option value="newest">Sort: Newest First</option>
                  <option value="oldest">Sort: Oldest First</option>
                  <option value="amount_high">Sort: Amount (High to Low)</option>
                  <option value="amount_low">Sort: Amount (Low to High)</option>
                </select>
                <ArrowUpDown className="w-3.5 h-3.5 text-slate-400 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              </div>

              {/* LIVE SYNC INDICATOR
                  Answers "is this list current?" without opening devtools. A
                  failed or degraded poll used to be silent, so a stale table
                  looked exactly like a live one. Clicking it forces a refetch. */}
              <button
                type="button"
                onClick={() => fetchLiveOrdersRef.current()}
                title={
                  liveSync.state === 'error'
                    ? `Could not reach the server${liveSync.message ? ` (${liveSync.message})` : ''}. Showing the last loaded orders — click to retry.`
                    : liveSync.state === 'degraded'
                      ? `The database is unavailable${liveSync.message ? ` (${liveSync.message})` : ''}. Showing cached orders — click to retry.`
                      : 'Orders sync automatically when a new one is placed. Click to refresh now.'
                }
                className={`flex items-center gap-1.5 rounded-xl border px-3.5 py-2 text-xs font-bold transition cursor-pointer ${
                  liveSync.state === 'error'
                    ? 'border-rose-500/40 bg-rose-500/10 text-rose-300 hover:bg-rose-500/15'
                    : liveSync.state === 'degraded'
                      ? 'border-amber-500/40 bg-amber-500/10 text-amber-300 hover:bg-amber-500/15'
                      : 'border-[#2a2f45] bg-[#11141d] text-slate-300 hover:bg-[#161a26]'
                }`}
              >
                <RefreshCw className={`w-3.5 h-3.5 ${liveSync.state === 'live' ? '' : 'animate-spin'}`} />
                <span>
                  {liveSync.state === 'error'
                    ? 'Sync failed'
                    : liveSync.state === 'degraded'
                      ? 'Showing cached orders'
                      : 'Live'}
                </span>
              </button>

              {/* Export Orders Button */}
              <button
                onClick={() => handleExportCSV(filteredOrders)}
                className="bg-[#11141d] hover:bg-[#161a26] text-slate-300 border border-[#2a2f45] hover:border-slate-500 px-3.5 py-2 rounded-xl text-xs font-bold transition flex items-center gap-1.5 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Export orders</span>
              </button>
            </div>
          </div>

          {/* Active Filters Bar */}
          {(filterSource !== 'All' || filterPlatform !== 'All' || filterPaymentMethod !== 'All' || filterPaymentStatus !== 'All' || filterCourier !== 'All') && (
            <div className="bg-[#11141d] border border-[#2a2f45] px-4 py-2 rounded-xl flex items-center justify-between text-xs text-slate-300">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-slate-400 font-semibold">Active Filters:</span>
                {filterSource !== 'All' && <span className="bg-[#11141d] px-2 py-0.5 rounded text-[11px] font-bold border border-[#2a2f45]">Source: {filterSource}</span>}
                {filterPlatform !== 'All' && <span className="bg-[#11141d] px-2 py-0.5 rounded text-[11px] font-bold border border-[#2a2f45]">Platform: {filterPlatform}</span>}
                {filterPaymentMethod !== 'All' && <span className="bg-[#11141d] px-2 py-0.5 rounded text-[11px] font-bold border border-[#2a2f45]">Payment: {filterPaymentMethod}</span>}
                {filterPaymentStatus !== 'All' && <span className="bg-[#11141d] px-2 py-0.5 rounded text-[11px] font-bold border border-[#2a2f45]">Pay Status: {filterPaymentStatus}</span>}
                {filterCourier !== 'All' && <span className="bg-[#11141d] px-2 py-0.5 rounded text-[11px] font-bold border border-[#2a2f45]">Courier: {filterCourier}</span>}
              </div>

              <button
                onClick={() => {
                  setFilterSource('All');
                  setFilterPlatform('All');
                  setFilterPaymentMethod('All');
                  setFilterPaymentStatus('All');
                  setFilterCourier('All');
                }}
                className="text-xs text-rose-400 hover:underline font-bold cursor-pointer"
              >
                Reset All Filters
              </button>
            </div>
          )}

          {/* Bulk Selection Sticky Toolbar with Zid Actions Dropdown */}
          {selectedOrderIds.length > 0 && (
            <div className="bg-[#8b5cf6]/10 border border-[#8b5cf6]/40 p-3 rounded-2xl flex flex-wrap items-center justify-between gap-3 shadow-lg">
              <div className="flex items-center gap-2 text-xs text-white font-bold">
                <PackageCheck className="w-4 h-4 text-[#8b5cf6]" />
                <span>{selectedOrderIds.length} Orders Selected</span>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {/* Actions Dropdown Button */}
                <div className="relative inline-block text-left">
                  <button
                    onClick={() => setIsActionsDropdownOpen(!isActionsDropdownOpen)}
                    className="bg-[#8b5cf6] hover:bg-[#8b5cf6] text-slate-950 px-4 py-2 rounded-xl text-xs font-black flex items-center gap-2 cursor-pointer shadow-md transition"
                  >
                    <span>Actions</span>
                    <ChevronDown className={`w-3.5 h-3.5 transition-transform ${isActionsDropdownOpen ? 'rotate-180' : ''}`} />
                  </button>

                  {isActionsDropdownOpen && (
                    <div
                      className="absolute right-0 mt-2 w-72 bg-[#1D212E] border border-[#2a2f45] rounded-xl shadow-2xl z-50 py-1 divide-y divide-[#2a2f45] text-xs"
                    >
                      <div className="py-1">
                        <button
                          onClick={() => { setBulkActionModal('change_status'); setIsActionsDropdownOpen(false); }}
                          className="w-full text-left px-3.5 py-2 text-slate-200 hover:bg-[#161a26] hover:text-[#8b5cf6] font-semibold flex items-center gap-2.5 cursor-pointer transition"
                        >
                          <RefreshCw className="w-3.5 h-3.5 text-[#8b5cf6]" />
                          <span>Change order status</span>
                        </button>

                        <button
                          onClick={() => { setBulkActionModal('change_payment'); setIsActionsDropdownOpen(false); }}
                          className="w-full text-left px-3.5 py-2 text-slate-200 hover:bg-[#161a26] hover:text-[#8b5cf6] font-semibold flex items-center gap-2.5 cursor-pointer transition"
                        >
                          <CreditCard className="w-3.5 h-3.5 text-[#8b5cf6]" />
                          <span>Change payment status</span>
                        </button>
                      </div>

                      <div className="py-1">
                        <button
                          onClick={() => { setBulkActionModal('invoices'); setIsActionsDropdownOpen(false); }}
                          className="w-full text-left px-3.5 py-2 text-slate-200 hover:bg-[#161a26] hover:text-[#8b5cf6] font-semibold flex items-center gap-2.5 cursor-pointer transition"
                        >
                          <FileText className="w-3.5 h-3.5 text-purple-400" />
                          <span>Show invoices</span>
                        </button>

                        <button
                          onClick={() => { setBulkActionModal('summary'); setIsActionsDropdownOpen(false); }}
                          className="w-full text-left px-3.5 py-2 text-slate-200 hover:bg-[#161a26] hover:text-[#8b5cf6] font-semibold flex items-center gap-2.5 cursor-pointer transition"
                        >
                          <SlidersHorizontal className="w-3.5 h-3.5 text-amber-400" />
                          <span>View orders summaries</span>
                        </button>

                        <button
                          onClick={() => { setBulkActionModal('shipping_label'); setIsActionsDropdownOpen(false); }}
                          className="w-full text-left px-3.5 py-2 text-slate-200 hover:bg-[#161a26] hover:text-[#8b5cf6] font-semibold flex items-center gap-2.5 cursor-pointer transition"
                        >
                          <Printer className="w-3.5 h-3.5 text-cyan-400" />
                          <span>Print shipping label</span>
                        </button>
                      </div>

                      <div className="py-1">
                        <button
                          onClick={() => {
                            handleExportCSV(orders.filter(o => selectedOrderIds.includes(o.id)));
                            setIsActionsDropdownOpen(false);
                          }}
                          className="w-full text-left px-3.5 py-2 text-slate-200 hover:bg-[#161a26] hover:text-[#8b5cf6] font-semibold flex items-center gap-2.5 cursor-pointer transition"
                        >
                          <Download className="w-3.5 h-3.5 text-emerald-400" />
                          <span>Export selected orders</span>
                        </button>

                        <button
                          onClick={() => {
                            handleExportDetailedCSV(orders.filter(o => selectedOrderIds.includes(o.id)));
                            setIsActionsDropdownOpen(false);
                          }}
                          className="w-full text-left px-3.5 py-2 text-slate-200 hover:bg-[#161a26] hover:text-[#8b5cf6] font-semibold flex items-center gap-2.5 cursor-pointer transition"
                        >
                          <Download className="w-3.5 h-3.5 text-emerald-300" />
                          <span>Export selected (detailed orders report)</span>
                        </button>
                      </div>

                      <div className="py-1">
                        <button
                          onClick={() => { setBulkActionModal('pickup'); setIsActionsDropdownOpen(false); }}
                          className="w-full text-left px-3.5 py-2 text-slate-200 hover:bg-[#161a26] hover:text-[#8b5cf6] font-semibold flex items-center gap-2.5 cursor-pointer transition"
                        >
                          <Truck className="w-3.5 h-3.5 text-orange-400" />
                          <span>Schedule a pickup time to collect shipment</span>
                        </button>

                        <button
                          onClick={() => handleDuplicateSelectedOrders()}
                          className="w-full text-left px-3.5 py-2 text-slate-200 hover:bg-[#161a26] hover:text-[#8b5cf6] font-semibold flex items-center gap-2.5 cursor-pointer transition"
                        >
                          <Copy className="w-3.5 h-3.5 text-pink-400" />
                          <span>Duplicate order</span>
                        </button>
                      </div>

                      <div className="py-1">
                        <button
                          onClick={() => { setBulkActionModal('delete'); setIsActionsDropdownOpen(false); }}
                          className="w-full text-left px-3.5 py-2 text-slate-200 hover:bg-rose-500/10 hover:text-rose-300 font-semibold flex items-center gap-2.5 cursor-pointer transition"
                        >
                          <Trash2 className="w-3.5 h-3.5 text-rose-400" />
                          <span>Delete selected orders</span>
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                <button
                  onClick={() => setBulkActionModal('delete')}
                  disabled={deletingOrderIds.length > 0}
                  className="bg-rose-600 hover:bg-rose-500 text-white px-4 py-2 rounded-xl text-xs font-black flex items-center gap-2 cursor-pointer shadow-md transition disabled:opacity-60"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>{deletingOrderIds.length > 0 ? 'Deleting…' : 'Delete Selected'}</span>
                </button>

                <button
                  onClick={() => setSelectedOrderIds([])}
                  className="text-xs text-slate-400 hover:text-white underline font-semibold px-2 cursor-pointer"
                >
                  Deselect All
                </button>
              </div>
            </div>
          )}

          {/* 4. Data Table with 11 Specified Columns */}
          <div className="bg-[#11141d] border border-[#2a2f45] rounded-2xl shadow-lg">
            <div className="overflow-x-auto min-h-[360px] pb-24">
              <table className="w-full text-left text-xs text-slate-300">
                <thead className="bg-[#11141d] text-slate-400 uppercase text-[10px] tracking-wider border-b border-[#2a2f45] font-bold">
                  <tr>
                    <th className="p-3.5 w-10 text-center">
                      <input
                        type="checkbox"
                        checked={filteredOrders.length > 0 && selectedOrderIds.length === filteredOrders.length}
                        onChange={handleSelectAll}
                        className="rounded accent-[#8b5cf6] cursor-pointer"
                      />
                    </th>
                    <th className="p-3.5">Order Number & Source</th>
                    <th className="p-3.5">Customer</th>
                    <th className="p-3.5">Platform</th>
                    <th className="p-3.5">Payment Method</th>
                    <th className="p-3.5">Shipping Courier</th>
                    <th className="p-3.5">Payment Status</th>
                    <th className="p-3.5">Total Amount</th>
                    <th className="p-3.5">Order Status</th>
                    <th className="p-3.5">Tags & Created Date</th>
                    <th className="p-3.5 text-right">Details</th>
                  </tr>
                </thead>

                <tbody className="divide-y divide-[#2a2f45]">
                  {filteredOrders.length === 0 ? (
                    <tr>
                      <td colSpan={11} className="p-8 text-center text-slate-400">
                        <ShoppingBag className="w-8 h-8 text-slate-600 mx-auto mb-2" />
                        <p className="font-bold text-white text-sm">No orders found matching your active filters.</p>
                        <p className="text-xs text-slate-500 mt-1">Try clearing search keywords or resetting status tab filters.</p>
                        {/*
                          `serverTabCount` is the number of rows Mongo itself
                          reports for this tab's query. When it disagrees with
                          the client filter, the tab is not genuinely empty — the
                          two are reading different things, and saying "no
                          orders" would be wrong.
                        */}
                        {serverTabCount !== null && serverTabCount > 0 && (
                          <p className="text-[11px] text-amber-400 mt-2 font-semibold">
                            The database reports {serverTabCount} matching order{serverTabCount === 1 ? '' : 's'} for this tab,
                            but the loaded list shows none. The order list may be out of date — it refreshes every 30 seconds.
                          </p>
                        )}
                        {subMenu === 'manual' && serverTabCount === 0 && displayOrders.length > 0 && (
                          <p className="text-[11px] text-slate-500 mt-2">
                            No manual orders exist yet. Use “+ Create Order” to add one — it is saved with the manual flag.
                          </p>
                        )}
                      </td>
                    </tr>
                  ) : (
                    filteredOrders.map((ord) => {
                      const isSelected = selectedOrderIds.includes(ord.id);
                      const isExpanded = expandedOrderIds.includes(ord.id);
                      const sourceName = ord.source || 'Store';
                      const platformName = ord.platform || 'Mobile web';
                      const courierName = ord.courierName || 'Steadfast Courier';

                      return (
                        <React.Fragment key={ord.id}>
                          <tr className={`transition hover:bg-[#161a26] ${isSelected ? 'bg-[#8b5cf6]/5' : ''}`}>
                            {/* Checkbox */}
                            <td className="p-3.5 text-center">
                              <input
                                type="checkbox"
                                checked={isSelected}
                                onChange={() => handleSelectRow(ord.id)}
                                className="rounded accent-[#8b5cf6] cursor-pointer"
                              />
                            </td>

                            {/* Order Number & Source Type (Marketplace vs Store-link) */}
                            <td className="p-3.5">
                              <div className="font-mono font-black text-white text-xs flex items-center gap-1.5">
                                <span>{ord.orderNumber}</span>
                              </div>
                              {/* Primary badge: Marketplace order vs Store-link (custom storefront /
                                  manual / POS) order. isMarketplaceOrder() reads the
                                  marketplace_order / order_source_channel / vendor_slugs
                                  flags the platform sets at checkout time. */}
                              <span className={`inline-block mt-0.5 text-[9px] font-bold px-1.5 py-0.2 rounded border uppercase ${
                                isMarketplaceOrder(ord)
                                  ? 'bg-[#161a26]/10 text-[#8b5cf6] border-[#161a26]/20'
                                  : 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20'
                              }`}>
                                {isMarketplaceOrder(ord) ? 'Marketplace' : 'Store-link'}
                              </span>
                              {sourceName !== 'Store' && (
                                <span className="ml-1.5 inline-block mt-0.5 text-[8px] font-bold px-1.5 py-0.2 rounded border bg-[#161a26]/50 text-slate-400 border-slate-600 uppercase">{sourceName}</span>
                              )}
                            </td>

                            {/* Customer */}
                            <td className="p-3.5">
                              <div className="font-bold text-white text-xs">{ord.customerName}</div>
                              <div className="text-[11px] text-slate-400 font-mono mt-0.5">{ord.customerPhone}</div>
                              {renderFraudBadge(ord.customerPhone)}
                            </td>

                            {/* Platform */}
                            <td className="p-3.5 text-slate-300">
                              <div className="flex items-center gap-1 text-[11px]">
                                {platformName.includes('Mobile') ? <Smartphone className="w-3 h-3 text-slate-400" /> : <Globe className="w-3 h-3 text-slate-400" />}
                                <span>{platformName}</span>
                              </div>
                            </td>

                            {/* Payment Method */}
                            <td className="p-3.5">
                              <div className="flex items-center gap-1.5 text-xs font-bold text-slate-200">
                                <CreditCard className="w-3.5 h-3.5 text-[#8b5cf6]" />
                                <span>{ord.paymentMethod}</span>
                              </div>
                              {ord.transactionId && (
                                <div className="text-[10px] text-pink-400 font-mono">Trx: {ord.transactionId}</div>
                              )}
                            </td>

                            {/* Shipping Courier */}
                            <td className="p-3.5">
                              <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-200">
                                <Truck className="w-3.5 h-3.5 text-slate-400" />
                                <span>{courierName}</span>
                              </div>
                              {/*
                                COURIER STATUS from the ledger (Admin “Courier
                                Orders List”). The server merges courier_status /
                                courierStatus onto the order, so the shopkeeper
                                sees the same badge the admin set — including a
                                cancellation or an issue.
                              */}
                              {(() => {
                                const cs = String((ord as any).courierStatus || (ord as any).courier_status || '').trim();
                                if (!cs) return null;
                                const bad = /cancell?ed|fail|return|issue|hold/i.test(cs);
                                const good = /deliver/i.test(cs);
                                return (
                                  <div
                                    className={`inline-flex items-center gap-1 text-[10px] font-bold px-1.5 py-0.5 rounded mt-1 border ${
                                      bad
                                        ? 'text-rose-300 bg-rose-500/10 border-rose-500/20'
                                        : good
                                          ? 'text-emerald-300 bg-emerald-500/10 border-emerald-500/20'
                                          : 'text-slate-300 bg-[#11141d] border-[#2a2f45]'
                                    }`}
                                  >
                                    <span>{cs}</span>
                                  </div>
                                );
                              })()}
                              {ord.trackingCode ? (
                                <div className="inline-flex items-center gap-1 text-[10px] text-[#8b5cf6] font-mono font-bold bg-[#8b5cf6]/10 border border-[#8b5cf6]/20 px-1.5 py-0.5 rounded mt-1">
                                  <span>TRK: {ord.trackingCode}</span>
                                </div>
                              ) : (
                                <button
                                  onClick={() => handleBooking(ord)}
                                  /* A marketplace order whose payment is not 'Paid' cannot be
                                     dispatched — the backend refuses it too. */
                                  disabled={isBookingCourier[ord.id] || paymentVerificationLock(ord)}
                                  title={paymentVerificationLock(ord) ? 'Marketplace order payment is not confirmed as Paid — dispatch is locked.' : undefined}
                                  className="mt-1.5 flex items-center gap-1 text-[10px] font-bold bg-[#8b5cf6]/10 text-[#8b5cf6] hover:bg-[#8b5cf6] hover:text-slate-950 border border-[#8b5cf6]/30 px-2 py-0.5 rounded transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                                >
                                  <Send className="w-3 h-3" />
                                  <span>{isBookingCourier[ord.id] ? 'Sending...' : 'Send to Courier'}</span>
                                </button>
                              )}
                              {/*
                                COURIER LABEL / SCREENSHOT from the Admin panel.

                                Super Admin can attach a label or a screenshot to a
                                dispatched order; those files live on the order document
                                and are served by /api/orders/:id/courier-labels. They are
                                fetched once per row and shown here as a download link, so
                                the merchant never has to ask support for the slip.
                              */}
                              {(() => {
                                const labels = courierLabels[ord.id] || [];
                                if (labels.length === 0) return null;
                                return (
                                  <div className="mt-1.5 space-y-1">
                                    {labels.map((label: any) => {
                                      const href = `data:${label.mimeType || 'application/octet-stream'};base64,${label.file || ''}`;
                                      return (
                                        <a
                                          key={label.id}
                                          href={href}
                                          download={label.filename || 'courier-label'}
                                          target="_blank"
                                          rel="noopener noreferrer"
                                          className="flex items-center gap-1 text-[10px] font-bold text-[#8b5cf6] hover:text-[#c4b5fd] bg-[#161a26]/10 text-[#8b5cf6] border border-[#161a26]/30 px-1.5 py-0.5 rounded max-w-[170px]"
                                          title={`${label.filename}${label.note ? ` — ${label.note}` : ''}`}
                                        >
                                          {label.mimeType === 'application/pdf' ? (
                                            <FileText className="w-3 h-3 flex-shrink-0" />
                                          ) : (
                                            <Download className="w-3 h-3 flex-shrink-0" />
                                          )}
                                          <span className="truncate">{label.note || label.filename || 'Courier label'}</span>
                                        </a>
                                      );
                                    })}
                                  </div>
                                );
                              })()}
                            </td>

                            {/* Payment Status Inline Interactive Dropdown */}
                            <td className="p-3.5">
                              {renderPaymentStatusDropdown(ord)}
                            </td>

                            {/* Total Amount */}
                            <td className="p-3.5 font-black text-[#8b5cf6] text-sm">
                              ৳{safeAmount(ord?.totalBDT)} BDT
                            </td>

                            {/* Order Status Inline Interactive Dropdown */}
                            <td className="p-3.5">
                              {renderOrderStatusDropdown(ord)}
                            </td>

                            {/* Tags & Created Date */}
                            <td className="p-3.5">
                              <div className="flex flex-wrap items-center gap-1 mb-1">
                                {ord.tags && ord.tags.length > 0 ? (
                                  ord.tags.map(t => (
                                    <span key={t} className="text-[9px] font-bold bg-[#11141d] text-slate-300 border border-[#2a2f45] px-1.5 py-0.2 rounded">
                                      {t}
                                    </span>
                                  ))
                                ) : (
                                  <span className="text-[10px] text-slate-500 italic">No tags</span>
                                )}
                              </div>
                              <div className="text-[10px] text-slate-400 font-mono">{safeDate(ord?.createdAt)}</div>
                            </td>

                            {/* Row Actions: Delete + Expand Details */}
                            <td className="p-3.5 text-right">
                              <div className="inline-flex items-center gap-1.5">
                                <button
                                  onClick={() => setOrderToDelete(ord)}
                                  disabled={deletingOrderIds.includes(ord.id)}
                                  title="Delete this order"
                                  className="p-1.5 bg-rose-500/10 hover:bg-rose-600 text-rose-400 hover:text-white rounded-lg border border-rose-500/30 transition cursor-pointer inline-flex items-center gap-1 text-[11px] font-semibold disabled:opacity-50"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                  <span>{deletingOrderIds.includes(ord.id) ? 'Deleting…' : 'Delete'}</span>
                                </button>

                                <button
                                  onClick={() => toggleExpandRow(ord.id)}
                                  className="p-1.5 bg-[#11141d] hover:bg-[#282E3F] text-slate-300 hover:text-white rounded-lg border border-[#2a2f45] transition cursor-pointer inline-flex items-center gap-1 text-[11px] font-semibold"
                                >
                                  <span>{isExpanded ? 'Hide' : 'Expand'}</span>
                                  {isExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                                </button>
                              </div>
                            </td>
                          </tr>

                          {/* Expanded Row Content Panel */}
                          {isExpanded && (
                            <tr className="bg-[#11141d]/80 border-b border-[#2a2f45]">
                              <td colSpan={11} className="p-4">
                                <div className="bg-[#11141d] border border-[#2a2f45] rounded-xl p-4 space-y-4">
                                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-[#2a2f45] pb-3">
                                    <div className="flex items-center gap-3">
                                      <span className="text-xs font-mono font-bold text-[#8b5cf6] bg-[#8b5cf6]/10 px-2.5 py-1 rounded border border-[#8b5cf6]/20">
                                        Order Details: {ord.orderNumber}
                                      </span>
                                      <span className="text-xs text-slate-400">Created {safeDate(ord?.createdAt)}</span>
                                    </div>

                                    {/* Quick Actions */}
                                    <div className="flex items-center gap-2">
                                      <button
                                        onClick={() => handleBooking(ord)}
                                        disabled={isBookingCourier[ord.id] || paymentVerificationLock(ord)}
                                        title={paymentVerificationLock(ord) ? 'Marketplace order payment is not confirmed as Paid — dispatch is locked.' : undefined}
                                        className="bg-[#8b5cf6] text-slate-950 hover:bg-[#8b5cf6] px-3 py-1 rounded-lg text-xs font-bold flex items-center gap-1 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                                      >
                                        <Send className="w-3.5 h-3.5" />
                                        <span>{isBookingCourier[ord.id] ? 'Sending...' : 'Send to Courier'}</span>
                                      </button>

                                      <a
                                        href={`https://wa.me/${ord.customerPhone.replace(/[^0-9]/g, '')}`}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="bg-emerald-600/20 text-emerald-400 border border-emerald-500/30 px-3 py-1 rounded-lg text-xs font-bold flex items-center gap-1 hover:bg-emerald-600/30"
                                      >
                                        <MessageSquare className="w-3.5 h-3.5" />
                                        <span>WhatsApp Customer</span>
                                      </a>

                                      {/* F-commerce: copy the invoice + tracking text
                                          and (when a Page ID is saved) jump straight
                                          into the merchant's Messenger chat. */}
                                      <button
                                        onClick={() => handleShareToMessenger(ord)}
                                        title="Copy invoice & tracking text for Messenger"
                                        className="bg-[#1877F2]/20 text-[#6BA9FF] border border-[#1877F2]/40 px-3 py-1 rounded-lg text-xs font-bold flex items-center gap-1 hover:bg-[#1877F2]/35 cursor-pointer transition"
                                      >
                                        <Send className="w-3.5 h-3.5" />
                                        <span>Share to Messenger</span>
                                      </button>

                                      <button
                                        onClick={() => setSelectedOrderForCourier(ord)}
                                        className="bg-[#11141d] text-slate-300 border border-[#2a2f45] px-3 py-1 rounded-lg text-xs font-bold flex items-center gap-1 hover:text-white cursor-pointer"
                                      >
                                        <Truck className="w-3.5 h-3.5" />
                                        <span>Courier Dispatch</span>
                                      </button>

                                      <button
                                        onClick={() => setOrderToDelete(ord)}
                                        disabled={deletingOrderIds.includes(ord.id)}
                                        className="bg-rose-500/10 text-rose-400 border border-rose-500/30 px-3 py-1 rounded-lg text-xs font-bold flex items-center gap-1 hover:bg-rose-600 hover:text-white cursor-pointer disabled:opacity-50 transition"
                                      >
                                        <Trash2 className="w-3.5 h-3.5" />
                                        <span>{deletingOrderIds.includes(ord.id) ? 'Deleting...' : 'Delete Order'}</span>
                                      </button>
                                    </div>
                                  </div>

                                  <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
                                    {/* Items List */}
                                    <div className="lg:col-span-2 space-y-2">
                                      <h4 className="text-xs font-bold text-white uppercase tracking-wider">Purchased Items ({ord.items.length})</h4>
                                      <div className="space-y-2">
                                        {ord.items.map((it) => (
                                          <div key={it.id} className="flex items-center gap-3 bg-[#11141d] p-2.5 rounded-xl border border-[#2a2f45]">
                                            <SafeImage
                                              item={it}
                                              src={it.image || (it as any).imageUrl || (it as any).image_url || (it as any).thumbnail || (Array.isArray((it as any).images) ? (it as any).images[0] : '') || (it as any).product?.image}
                                              alt={it.productName} className="w-12 h-12 rounded-lg object-cover" />
                                            <div className="flex-1 min-w-0">
                                              <div className="font-bold text-white text-xs truncate">{it.productName}</div>
                                              <div className="text-[11px] text-slate-400">Variant: {it.variant}</div>
                                            </div>
                                            <div className="text-right">
                                              <div className="font-mono text-xs text-[#8b5cf6] font-bold">৳{safeAmount(it?.unitPriceBDT)} x {it?.quantity ?? 0}</div>
                                              <div className="text-[11px] text-slate-300 font-bold">Subtotal: ৳{safeAmount(toNumber(it?.unitPriceBDT) * toNumber(it?.quantity, 0))} BDT</div>
                                            </div>
                                          </div>
                                        ))}
                                      </div>
                                    </div>

                                    {/* Customer & Shipping Info + Tag Editor */}
                                    <div className="bg-[#11141d] p-3.5 rounded-xl border border-[#2a2f45] space-y-3 text-xs">
                                      <div>
                                        <div className="text-slate-400 text-[10px] font-bold uppercase mb-1">Customer & Address</div>
                                        <div className="font-bold text-white">{ord.customerName}</div>
                                        <div className="text-slate-300">{ord.customerPhone}</div>
                                        <div className="text-slate-400 text-[11px] mt-1">{ord.address}, {ord.customerCity} ({ord.deliveryZone})</div>
                                        {/* District and City/Area are separate columns on the
                                            order, so each is shown on its own line — this is
                                            what the courier routes on. */}
                                        {(ord.district || ord.cityArea) && (
                                          <div className="mt-1 flex flex-wrap gap-1.5 text-[10px]" data-testid="order-location">
                                            {ord.district && (
                                              <span className="px-2 py-0.5 rounded-full bg-[#11141d] border border-[#2a2f45] text-slate-300">
                                                District: <span className="font-semibold text-white">{ord.district}</span>
                                              </span>
                                            )}
                                            {ord.cityArea && (
                                              <span className="px-2 py-0.5 rounded-full bg-[#11141d] border border-[#2a2f45] text-slate-300">
                                                Area: <span className="font-semibold text-white">{ord.cityArea}</span>
                                              </span>
                                            )}
                                          </div>
                                        )}
                                      </div>

                                      {/*
                                        COURIER DISPATCH INFO — mirrors the Admin
                                        “Courier Orders List”.

                                        The server merges the courier ledger
                                        (public.courier_orders) onto this order, so the
                                        merchant sees the same courier status, tracking /
                                        token id, issue or cancellation reason and label
                                        the admin sees. Rendered only when the order
                                        actually carries courier data.
                                      */}
                                      {(() => {
                                        const courierStatusText = String(
                                          (ord as any).courierStatus || (ord as any).courier_status || '',
                                        ).trim();
                                        const trackingText = String(
                                          (ord as any).trackingCode || (ord as any).tracking_code ||
                                          (ord as any).tracking_id || (ord as any).courier_tracking || '',
                                        ).trim();
                                        const courierNameText = String(
                                          courierName || (ord as any).courierName || (ord as any).courier_name || '',
                                        ).trim();
                                        const issueText = String(
                                          (ord as any).cancellationReason || (ord as any).cancellation_reason ||
                                          (ord as any).issueReason || (ord as any).issue_reason ||
                                          (ord as any).statusNote || (ord as any).status_note || '',
                                        ).trim();
                                        const courierError = String(
                                          (ord as any).courierLastError || (ord as any).courier_last_error || '',
                                        ).trim();
                                        const needsManual = (ord as any).needsManualEntry === true ||
                                          (ord as any).needs_manual_entry === true;
                                        const isCancelled = (ord as any).courier_cancelled === true ||
                                          (ord as any).courierCancelled === true ||
                                          /cancell?ed/i.test(courierStatusText);

                                        if (!courierStatusText && !trackingText && !issueText && !courierError && !needsManual) {
                                          return null;
                                        }

                                        return (
                                          <div className="border-t border-[#2a2f45] pt-2 space-y-1.5" data-testid="order-courier-info">
                                            <div className="text-[10px] font-bold text-slate-400 uppercase tracking-wider flex items-center gap-1">
                                              <Truck className="w-3.5 h-3.5 text-[#8b5cf6]" />
                                              Courier Status
                                            </div>

                                            <div className="bg-[#12141D] p-2 rounded-lg border border-[#2a2f45] space-y-1.5 text-[11px]">
                                              <div className="flex items-center justify-between gap-2">
                                                <span className="text-slate-400 text-[10px]">Courier</span>
                                                <span className="font-bold text-white truncate">{courierNameText || '—'}</span>
                                              </div>

                                              <div className="flex items-center justify-between gap-2">
                                                <span className="text-slate-400 text-[10px]">Status</span>
                                                <span
                                                  className={`font-mono font-extrabold text-[10px] px-2 py-0.5 rounded-full border ${
                                                    isCancelled
                                                      ? 'text-rose-400 border-rose-500/30 bg-rose-500/10'
                                                      : /deliver/i.test(courierStatusText)
                                                        ? 'text-emerald-400 border-emerald-500/30 bg-emerald-500/10'
                                                        : /fail|return|cancel|hold/i.test(courierStatusText)
                                                          ? 'text-amber-400 border-amber-500/30 bg-amber-500/10'
                                                          : 'text-slate-300 border-[#2a2f45] bg-[#11141d]'
                                                  }`}
                                                >
                                                  {courierStatusText || 'Not dispatched'}
                                                </span>
                                              </div>

                                              {trackingText && (
                                                <div className="flex items-center justify-between gap-2">
                                                  <span className="text-slate-400 text-[10px]">Tracking / Token</span>
                                                  <span className="font-mono font-bold text-[#8b5cf6] truncate">{trackingText}</span>
                                                </div>
                                              )}

                                              {isCancelled && (
                                                <div className="text-rose-300 text-[10px] font-bold bg-rose-500/10 border border-rose-500/20 rounded px-2 py-1">
                                                  Cancelled{issueText ? `: ${issueText}` : ''}
                                                </div>
                                              )}

                                              {!isCancelled && issueText && (
                                                <div className="text-amber-300 text-[10px] bg-amber-500/10 border border-amber-500/20 rounded px-2 py-1">
                                                  Note: {issueText}
                                                </div>
                                              )}

                                              {needsManual && (
                                                <div className="text-amber-300 text-[10px] bg-amber-500/10 border border-amber-500/20 rounded px-2 py-1">
                                                  ⚠ Manual courier entry required{courierError ? `: ${courierError}` : ''}
                                                </div>
                                              )}

                                              {!needsManual && courierError && (
                                                <div className="text-rose-300 text-[10px] bg-rose-500/10 border border-rose-500/20 rounded px-2 py-1">
                                                  {courierError}
                                                </div>
                                              )}

                                              {(() => {
                                                const labels = courierLabels[ord.id] || [];
                                                if (labels.length === 0) return null;
                                                return (
                                                  <div className="pt-1 border-t border-[#2a2f45] space-y-1">
                                                    <div className="text-slate-400 text-[10px] font-bold">Courier label</div>
                                                    {labels.map((label: any, idx: number) => (
                                                      <a
                                                        key={label.id || idx}
                                                        href={label.file || '#'}
                                                        download={label.filename || `label-${idx + 1}`}
                                                        target="_blank"
                                                        rel="noopener noreferrer"
                                                        className="flex items-center gap-1.5 text-[10px] font-bold text-[#8b5cf6] hover:underline"
                                                      >
                                                        <Download className="w-3 h-3" />
                                                        {label.filename || `Label ${idx + 1}`}
                                                      </a>
                                                    ))}
                                                  </div>
                                                );
                                              })()}
                                            </div>
                                          </div>
                                        );
                                      })()}

                                      <div className="border-t border-[#2a2f45] pt-2">
                                        {/* Steadfast Delivery Reliability Report */}
                                       {fraudCheckCache[ord.customerPhone.replace(/[^0-9]/g, '')] && (
                                         <div className="border-t border-[#2a2f45] pt-2 space-y-1.5">
                                           <div className="text-[10px] font-bold text-slate-400 uppercase tracking-wider flex items-center justify-between">
                                             <span className="flex items-center gap-1">
                                               <ShieldCheck className="w-3.5 h-3.5 text-[#8b5cf6]" />
                                               Steadfast Reliability Report
                                             </span>
                                           </div>
                                           {(() => {
                                             const fc = fraudCheckCache[ord.customerPhone.replace(/[^0-9]/g, '')];
                                             return (
                                               <div className="bg-[#12141D] p-2 rounded-lg border border-[#2a2f45] space-y-1.5 text-[11px]">
                                                 <div className="flex items-center justify-between font-bold">
                                                   <span className="text-slate-400 text-[10px]">Status:</span>
                                                   <span className={fc.risk_level === 'low' ? 'text-emerald-400 font-mono font-extrabold text-[10px]' : fc.risk_level === 'medium' ? 'text-amber-400 font-mono font-extrabold text-[10px]' : 'text-rose-400 font-mono font-extrabold text-[10px]'}>
                                                     {fc.risk_label}
                                                   </span>
                                                 </div>

                                                 <div className="w-full bg-[#161a26] h-1.5 rounded-full overflow-hidden">
                                                   <div
                                                     className={`h-full transition-all duration-500 ${fc.risk_level === 'low' ? 'bg-emerald-500' : fc.risk_level === 'medium' ? 'bg-amber-500' : 'bg-rose-500'}`}
                                                     style={{ width: `${fc.success_rate}%` }}
                                                   />
                                                 </div>

                                                 <div className="grid grid-cols-3 gap-1 text-center text-[9px] pt-1">
                                                   <div className="bg-[#11141d] p-1 rounded border border-[#2a2f45]">
                                                     <div className="text-slate-400">Total</div>
                                                     <div className="font-mono font-bold text-white">{fc.total_orders}</div>
                                                   </div>
                                                   <div className="bg-[#11141d] p-1 rounded border border-emerald-500/20">
                                                     <div className="text-emerald-400">Delivered</div>
                                                     <div className="font-mono font-bold text-emerald-400">{fc.total_delivered}</div>
                                                   </div>
                                                   <div className="bg-[#11141d] p-1 rounded border border-rose-500/20">
                                                     <div className="text-rose-400">Returned</div>
                                                     <div className="font-mono font-bold text-rose-400">{fc.total_returned}</div>
                                                   </div>
                                                 </div>
                                               </div>
                                             );
                                           })()}
                                         </div>
                                       )}

                                       <div className="text-slate-400 text-[10px] font-bold uppercase mb-1">Change Order Status</div>
                                        <select
                                          value={ord.status || 'New'}
                                          onChange={(e) => handleQuickUpdateStatus(ord.id, e.target.value as any)}
                                          className="w-full bg-[#11141d] text-white border border-[#2a2f45] rounded-lg p-1.5 text-xs font-bold cursor-pointer"
                                        >
                                          {STATUS_TABS.filter(s => s !== 'All').map(s => (
                                            <option key={s} value={s}>{s}</option>
                                          ))}
                                        </select>
                                      </div>

                                      <div className="border-t border-[#2a2f45] pt-2">
                                        <div className="text-slate-400 text-[10px] font-bold uppercase mb-1">Tags Manager</div>
                                        <div className="flex flex-wrap gap-1 mb-2">
                                          {ord.tags?.map(t => (
                                            <span key={t} className="bg-[#11141d] text-slate-200 text-[10px] font-bold px-2 py-0.5 rounded border border-[#2a2f45] flex items-center gap-1">
                                              <span>{t}</span>
                                              <X className="w-3 h-3 text-rose-400 cursor-pointer" onClick={() => handleRemoveTag(ord.id, t)} />
                                            </span>
                                          ))}
                                        </div>

                                        <div className="flex items-center gap-1">
                                          <input
                                            type="text"
                                            placeholder="Add tag..."
                                            value={newTagInput[ord.id] || ''}
                                            onChange={(e) => setNewTagInput({ ...newTagInput, [ord.id]: e.target.value })}
                                            className="bg-[#11141d] border border-[#2a2f45] rounded-lg px-2 py-1 text-xs text-white flex-1"
                                          />
                                          <button
                                            onClick={() => handleAddTag(ord.id)}
                                            className="bg-[#8b5cf6] text-slate-950 px-2 py-1 rounded-lg font-bold text-xs cursor-pointer"
                                          >
                                            Add
                                          </button>
                                        </div>
                                      </div>
                                    </div>
                                  </div>
                                </div>
                              </td>
                            </tr>
                          )}
                        </React.Fragment>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </>
      ) : (
        /* Abandoned Carts Sub-menu View */
        <div className="bg-[#11141d] border border-[#2a2f45] rounded-2xl p-6 space-y-4 shadow-lg">
          <div className="flex items-center justify-between border-b border-[#2a2f45] pb-4">
            <div>
              <h3 className="text-base font-bold text-white flex items-center gap-2">
                <AlertCircle className="w-5 h-5 text-amber-400" />
                <span>Abandoned Shopping Carts (Automated Recovery)</span>
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                Shoppers who entered checkout details but left before completing payment. Send automated WhatsApp discount reminders.
              </p>
            </div>

            <span className="text-xs font-bold text-amber-400 bg-amber-500/10 px-3 py-1 rounded-full border border-amber-500/20">
              3 Active Carts
            </span>
          </div>

          <div className="space-y-3">
            {ABANDONED_CARTS.map((cart: AbandonedCart) => {
              const recovery = recoveryState[cart.id];
              return (
              <div key={cart.id} className="bg-[#11141d] p-4 rounded-xl border border-[#2a2f45] flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-bold text-white font-mono">{cart.id}</span>
                    <span className="text-xs font-bold text-slate-200">{cart.name}</span>
                    <span className="text-[11px] text-slate-400 font-mono">({cart.phone})</span>
                  </div>
                  <p className="text-xs text-slate-300 mt-1">Item: {cart.item} (৳{safeAmount(cart?.price)} BDT)</p>
                  <p className="text-[11px] text-amber-400 mt-0.5 font-semibold">{cart.stage} • Left {cart.leftTime}</p>
                  {recovery && !recovery.busy && (
                    <p className={`text-[11px] mt-1 font-semibold ${recovery.ok ? 'text-emerald-400' : 'text-rose-400'}`}>
                      {recovery.message}
                    </p>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => handleSendRecoveryCoupon(cart)}
                  disabled={recovery?.busy}
                  className="bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 disabled:cursor-not-allowed text-white font-extrabold px-4 py-2 rounded-xl text-xs flex items-center justify-center gap-2 cursor-pointer shrink-0 shadow-md transition"
                >
                  <MessageSquare className="w-4 h-4" />
                  <span>{recovery?.busy ? 'Creating coupon…' : 'Send WhatsApp Recovery Coupon'}</span>
                </button>
              </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Bulk Action Sub-Modals */}
      {bulkActionModal === 'change_status' && (
        <div className="fixed inset-0 bg-black/80 backdrop-blur-xs z-50 flex items-center justify-center p-4">
          <div className="bg-[#1D212E] border border-[#2a2f45] rounded-2xl p-6 w-full max-w-md space-y-4 shadow-2xl">
            <div className="flex justify-between items-center border-b border-[#2a2f45] pb-3">
              <h3 className="text-base font-bold text-white flex items-center gap-2">
                <RefreshCw className="w-5 h-5 text-[#8b5cf6]" />
                <span>Bulk Change Order Status ({selectedOrderIds.length} orders)</span>
              </h3>
              <button onClick={() => setBulkActionModal(null)} className="text-slate-400 hover:text-white">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-3 text-xs">
              <label className="block text-slate-300 font-semibold">Select Target Status:</label>
              <select
                value={bulkTargetStatus}
                onChange={(e) => setBulkTargetStatus(e.target.value as Order['status'])}
                className="w-full bg-[#11141d] border border-[#2a2f45] rounded-xl px-3.5 py-2.5 text-white font-bold"
              >
                <option value="New">New</option>
                <option value="Preparing">Preparing</option>
                <option value="Ready">Ready</option>
                <option value="In delivery">In delivery</option>
                <option value="Completed">Completed</option>
                <option value="Cancelled">Cancelled</option>
              </select>
            </div>

            <div className="flex justify-end gap-2 border-t border-[#2a2f45] pt-4">
              <button
                onClick={() => setBulkActionModal(null)}
                className="px-4 py-2 bg-[#11141d] text-slate-300 rounded-xl text-xs font-bold cursor-pointer"
              >
                Cancel
              </button>
              <button
                onClick={() => handleBulkUpdateStatus(bulkTargetStatus)}
                className="px-5 py-2 bg-[#8b5cf6] hover:bg-[#8b5cf6] text-slate-950 font-extrabold rounded-xl text-xs cursor-pointer shadow-md"
              >
                Apply Status Change
              </button>
            </div>
          </div>
        </div>
      )}

      {bulkActionModal === 'change_payment' && (
        <div className="fixed inset-0 bg-black/80 backdrop-blur-xs z-50 flex items-center justify-center p-4">
          <div className="bg-[#1D212E] border border-[#2a2f45] rounded-2xl p-6 w-full max-w-md space-y-4 shadow-2xl">
            <div className="flex justify-between items-center border-b border-[#2a2f45] pb-3">
              <h3 className="text-base font-bold text-white flex items-center gap-2">
                <CreditCard className="w-5 h-5 text-[#8b5cf6]" />
                <span>Bulk Change Payment Status ({selectedOrderIds.length} orders)</span>
              </h3>
              <button onClick={() => setBulkActionModal(null)} className="text-slate-400 hover:text-white">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-3 text-xs">
              <label className="block text-slate-300 font-semibold">Select Target Payment Status:</label>
              <select
                value={bulkTargetPaymentStatus}
                onChange={(e) => setBulkTargetPaymentStatus(e.target.value as Order['paymentStatus'])}
                className="w-full bg-[#11141d] border border-[#2a2f45] rounded-xl px-3.5 py-2.5 text-white font-bold"
              >
                <option value="Paid">Paid</option>
                <option value="Partially paid">Partially paid</option>
                <option value="Unpaid">Unpaid</option>
                <option value="Voided">Voided</option>
              </select>
            </div>

            <div className="flex justify-end gap-2 border-t border-[#2a2f45] pt-4">
              <button
                onClick={() => setBulkActionModal(null)}
                className="px-4 py-2 bg-[#11141d] text-slate-300 rounded-xl text-xs font-bold cursor-pointer"
              >
                Cancel
              </button>
              <button
                onClick={() => handleBulkUpdatePaymentStatus(bulkTargetPaymentStatus)}
                className="px-5 py-2 bg-[#8b5cf6] hover:bg-[#8b5cf6] text-slate-950 font-extrabold rounded-xl text-xs cursor-pointer shadow-md"
              >
                Apply Payment Status
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Invoices Modal */}
      {bulkActionModal === 'invoices' && (
        <div className="fixed inset-0 bg-black/80 backdrop-blur-xs z-50 flex items-center justify-center p-4 printable-invoice-modal">
          <div className="bg-[#1D212E] border border-[#2a2f45] rounded-2xl p-6 w-full max-w-3xl max-h-[85vh] overflow-y-auto space-y-4 shadow-2xl">
            <div className="flex justify-between items-center border-b border-[#2a2f45] pb-3 no-print">
              <div>
                <h3 className="text-lg font-bold text-white flex items-center gap-2">
                  <FileText className="w-5 h-5 text-purple-400" />
                  <span>A4 Tax Invoices &amp; Packing Slips ({selectedOrders.length})</span>
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">Premium colored A4 invoice with brand header, payment seal, product table &amp; tax breakdown</p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => {
                    const printWindow = window.open('', '_blank');
                    if (!printWindow) {
                      toast.warning('Please allow popups for this website to print invoices.');
                      return;
                    }

                    // A4 premium colored TAX INVOICE & PACKING SLIP — shared
                    // template in components/orders/PrintLabel.tsx: brand header
                    // (logo + store name + address), payment seal, itemised
                    // product table with SKU, VAT/delivery breakdown and the
                    // courier shipping block with barcode / QR / tracking.
                    printWindow.document.write(buildA4InvoiceHtml(selectedOrders, resolvePrintStoreInfo()));
                    printWindow.document.close();



                  }}
                  className="bg-[#8b5cf6] text-slate-950 px-3.5 py-1.5 rounded-xl text-xs font-extrabold flex items-center gap-1.5 cursor-pointer shadow"
                >
                  <Printer className="w-4 h-4" />
                  <span>Print A4 Invoice</span>
                </button>
                <button onClick={() => setBulkActionModal(null)} className="text-slate-400 hover:text-white p-1">
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            <div className="space-y-6">
              {selectedOrders.map(ord => (
                <div key={ord.id} className="bg-white text-slate-900 rounded-2xl p-6 border border-slate-300 shadow-md space-y-4 invoice-item-box">
                  <div className="flex justify-between items-start border-b border-slate-200 pb-4">
                    <div className="flex items-center gap-3">
                      <div dangerouslySetInnerHTML={{ __html: generateQRCodeSVG(getOrderToken(ord), 60) }} />
                      <div>
                        <h4 className="text-xl font-black text-slate-900 uppercase tracking-tight">{printStore.name}</h4>
                        <p className="text-xs text-slate-600 font-medium">
                          {printStore.vatNumber ? `VAT / BIN: ${printStore.vatNumber} • Tax Registered Merchant` : 'Tax Invoice & Packing Slip'}
                        </p>
                        <p className="text-xs font-mono font-bold text-slate-700 mt-0.5">Token: {getOrderToken(ord)}</p>
                      </div>
                    </div>
                    <div className="text-right">
                      <span className="px-3 py-1 bg-[#11141d] text-white font-mono text-xs font-bold rounded-lg uppercase">TAX INVOICE</span>
                      <p className="text-sm font-mono font-bold text-slate-900 mt-1">{ord.orderNumber}</p>
                      <p className="text-xs text-slate-500">{safeDate(ord?.createdAt)}</p>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-4 text-xs bg-[#161a26] p-3.5 rounded-xl border border-slate-200">
                    <div>
                      <p className="font-bold text-slate-400 uppercase text-[10px]">Billed To Customer:</p>
                      <p className="font-bold text-slate-900 text-sm">{ord.customerName}</p>
                      <p className="text-slate-600 font-mono">{ord.customerPhone}</p>
                      <p className="text-slate-600">{ord.address}, {ord.customerCity}</p>
                    </div>
                    <div className="text-right">
                      <p className="font-bold text-slate-400 uppercase text-[10px]">Payment & Delivery:</p>
                      <p className="font-bold text-slate-900">Method: {ord.paymentMethod}</p>
                      <p className="font-bold text-emerald-600">Status: {ord.paymentStatus}</p>
                      <p className="text-slate-600">Courier: {ord.courierName || 'Steadfast'}</p>
                    </div>
                  </div>

                  <table className="w-full text-left text-xs border-collapse">
                    <thead>
                      <tr className="border-b-2 border-slate-900 text-slate-600 font-bold uppercase text-[10px]">
                        <th className="py-2">Item Description</th>
                        <th className="py-2">Variant</th>
                        <th className="py-2 text-center">Qty</th>
                        <th className="py-2 text-right">Unit Price</th>
                        <th className="py-2 text-right">Total</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 font-medium">
                      {ord.items.map(it => (
                        <tr key={it.id}>
                          <td className="py-2.5 font-bold text-slate-900">{it.productName}</td>
                          <td className="py-2.5 text-slate-600">{it.variant}</td>
                          <td className="py-2.5 text-center font-mono">{it.quantity}</td>
                          <td className="py-2.5 text-right font-mono">৳{safeAmount(it?.unitPriceBDT)}</td>
                          <td className="py-2.5 text-right font-mono font-bold">৳{safeAmount(toNumber(it?.quantity) * toNumber(it?.unitPriceBDT))}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>

                  <div className="border-t-2 border-slate-900 pt-3 flex justify-between items-center text-xs">
                    <span className="text-slate-500 italic">Thank you for shopping with My Store Zid Store!</span>
                    <div className="text-right">
                      <span className="text-slate-500 font-bold mr-2">Grand Total BDT:</span>
                      <span className="text-base font-black text-slate-900 font-mono">৳{safeAmount(ord?.totalBDT)} BDT</span>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Orders Summaries Modal */}
      {bulkActionModal === 'summary' && (
        <div className="fixed inset-0 bg-black/80 backdrop-blur-xs z-50 flex items-center justify-center p-4">
          <div className="bg-[#1D212E] border border-[#2a2f45] rounded-2xl p-6 w-full max-w-lg space-y-4 shadow-2xl">
            <div className="flex justify-between items-center border-b border-[#2a2f45] pb-3">
              <h3 className="text-base font-bold text-white flex items-center gap-2">
                <SlidersHorizontal className="w-5 h-5 text-amber-400" />
                <span>Selected Orders Analytics Summary</span>
              </h3>
              <button onClick={() => setBulkActionModal(null)} className="text-slate-400 hover:text-white">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3 text-xs">
              <div className="bg-[#11141d] p-3.5 rounded-xl border border-[#2a2f45]">
                <p className="text-slate-400 font-bold uppercase text-[10px]">Total Selected Orders</p>
                <p className="text-2xl font-black text-white font-mono mt-1">{selectedOrders.length}</p>
              </div>

              <div className="bg-[#11141d] p-3.5 rounded-xl border border-[#2a2f45]">
                <p className="text-slate-400 font-bold uppercase text-[10px]">Total Revenue (BDT)</p>
                <p className="text-2xl font-black text-[#8b5cf6] font-mono mt-1">
                  ৳{safeAmount(selectedOrders.reduce((sum, o) => sum + toNumber(o?.totalBDT), 0))}
                </p>
              </div>

              <div className="bg-[#11141d] p-3.5 rounded-xl border border-[#2a2f45]">
                <p className="text-slate-400 font-bold uppercase text-[10px]">Average Order Value</p>
                <p className="text-lg font-black text-amber-400 font-mono mt-1">
                  ৳{safeAmount(Math.round(selectedOrders.reduce((sum, o) => sum + toNumber(o?.totalBDT), 0) / (selectedOrders.length || 1)))} BDT
                </p>
              </div>

              <div className="bg-[#11141d] p-3.5 rounded-xl border border-[#2a2f45]">
                <p className="text-slate-400 font-bold uppercase text-[10px]">Paid vs Unpaid</p>
                <p className="text-xs font-bold text-white mt-1">
                  <span className="text-[#8b5cf6]">{selectedOrders.filter(o => o.paymentStatus === 'Paid').length} Paid</span> /{' '}
                  <span className="text-amber-400">{selectedOrders.filter(o => o.paymentStatus !== 'Paid').length} Pending</span>
                </p>
              </div>
            </div>

            <div className="bg-[#11141d] p-3.5 rounded-xl border border-[#2a2f45] space-y-2 text-xs">
              <p className="text-slate-300 font-bold uppercase text-[10px]">Ordered Items Breakdown:</p>
              <div className="max-h-40 overflow-y-auto divide-y divide-[#2a2f45]">
                {Object.entries(
                  selectedOrders.flatMap(o => o.items).reduce((acc, it) => {
                    acc[it.productName] = (acc[it.productName] || 0) + it.quantity;
                    return acc;
                  }, {} as Record<string, number>)
                ).map(([name, qty]) => (
                  <div key={name} className="py-1.5 flex justify-between items-center">
                    <span className="text-white font-semibold truncate pr-2">{name}</span>
                    <span className="font-mono text-[#8b5cf6] font-bold bg-[#11141d] px-2 py-0.5 rounded">{qty} pcs</span>
                  </div>
                ))}
              </div>
            </div>

            <div className="flex justify-end border-t border-[#2a2f45] pt-3">
              <button
                onClick={() => setBulkActionModal(null)}
                className="px-5 py-2 bg-[#8b5cf6] text-slate-950 font-extrabold rounded-xl text-xs cursor-pointer"
              >
                Close Summary
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Shipping Label Modal */}
      {bulkActionModal === 'shipping_label' && (
        <div className="fixed inset-0 bg-black/80 backdrop-blur-xs z-50 flex items-center justify-center p-4 printable-invoice-modal">
          <div className="bg-[#1D212E] border border-[#2a2f45] rounded-2xl p-6 w-full max-w-3xl max-h-[85vh] overflow-y-auto space-y-4 shadow-2xl">
            <div className="flex justify-between items-center border-b border-[#2a2f45] pb-3 no-print">
              <div>
                <h3 className="text-lg font-bold text-white flex items-center gap-2">
                  <Printer className="w-5 h-5 text-cyan-400" />
                  <span>Print A4 Invoice &amp; Packing Slip ({selectedOrders.length})</span>
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">Premium A4 PDF — invoice, item breakdown &amp; courier label with barcode / QR / tracking</p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => {
                    const printWindow = window.open('', '_blank');
                    if (!printWindow) {
                      toast.warning('Please allow popups for this website to print shipping labels.');
                      return;
                    }

                    // The label flow now prints the same premium A4 invoice &
                    // packing slip: the courier/barcode/QR/tracking block lives
                    // inside the shared template (components/orders/PrintLabel).
                    printWindow.document.write(buildA4InvoiceHtml(selectedOrders, resolvePrintStoreInfo()));
                    printWindow.document.close();

                  }}
                  className="bg-[#8b5cf6] text-slate-950 px-3.5 py-1.5 rounded-xl text-xs font-extrabold flex items-center gap-1.5 cursor-pointer shadow"
                >
                  <Printer className="w-4 h-4" />
                  <span>Print A4 Packing Slip</span>
                </button>
                <button onClick={() => setBulkActionModal(null)} className="text-slate-400 hover:text-white p-1">
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {selectedOrders.map(ord => (
                <div key={ord.id} className="bg-white text-slate-900 rounded-xl p-4 border-2 border-slate-900 font-sans space-y-3 invoice-item-box">
                  <div className="flex justify-between items-center border-b-2 border-slate-900 pb-2">
                    <span className="font-black text-sm uppercase tracking-wider">{ord.courierName || 'Steadfast Express'}</span>
                    <span className="font-mono font-bold text-xs bg-[#11141d] text-white px-2 py-0.5 rounded">
                      COD ৳{safeAmount(ord?.totalBDT)} BDT
                    </span>
                  </div>

                  <div className="text-xs space-y-1">
                    <p className="text-[10px] uppercase font-bold text-slate-500">Recipient / Delivery Address:</p>
                    <p className="font-black text-sm text-slate-900">{ord.customerName}</p>
                    <p className="font-mono font-bold text-slate-900">{ord.customerPhone}</p>
                    <p className="text-slate-700 font-medium">{ord.address}, {ord.customerCity} ({ord.deliveryZone})</p>
                  </div>

                  {/* Simulated Barcode & QR Token */}
                  <div className="bg-[#161a26] p-2 text-center rounded border border-slate-300 flex items-center justify-between gap-3">
                    <div className="flex-1 text-left">
                      <div className="h-7 bg-[#11141d] flex items-center justify-center gap-1 px-2">
                        <div className="w-full h-full bg-[repeating-linear-gradient(90deg,#fff,#fff_2px,#000_2px,#000_5px)]"></div>
                      </div>
                      <p className="font-mono text-[10px] font-bold text-slate-800 mt-1">{ord.trackingCode || `TRACK-${ord.orderNumber}`}</p>
                    </div>
                    <div className="text-center">
                      <div dangerouslySetInnerHTML={{ __html: generateQRCodeSVG(getOrderToken(ord), 52) }} />
                      <p className="font-mono text-[9px] font-bold text-slate-900 mt-0.5">{getOrderToken(ord)}</p>
                    </div>
                  </div>

                  <div className="flex justify-between items-center text-[10px] font-bold text-slate-600 border-t border-slate-300 pt-1.5">
                    <span>Sender: Zid My Store Store</span>
                    <span>Order: {ord.orderNumber}</span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Pickup Scheduler Modal */}
      {bulkActionModal === 'pickup' && (
        <div className="fixed inset-0 bg-black/80 backdrop-blur-xs z-50 flex items-center justify-center p-4">
          <div className="bg-[#1D212E] border border-[#2a2f45] rounded-2xl p-6 w-full max-w-md space-y-4 shadow-2xl">
            <div className="flex justify-between items-center border-b border-[#2a2f45] pb-3">
              <h3 className="text-base font-bold text-white flex items-center gap-2">
                <Truck className="w-5 h-5 text-orange-400" />
                <span>Schedule Pickup Time ({selectedOrderIds.length} orders)</span>
              </h3>
              <button onClick={() => setBulkActionModal(null)} className="text-slate-400 hover:text-white">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-3 text-xs">
              <div>
                <label className="block text-slate-300 font-semibold mb-1">Select Courier Partner</label>
                <select
                  value={pickupCourier}
                  onChange={(e) => setPickupCourier(e.target.value)}
                  className="w-full bg-[#11141d] border border-[#2a2f45] rounded-xl px-3 py-2 text-white font-bold"
                >
                  <option value="Steadfast Courier">Steadfast Courier (Doorstep Pickup)</option>
                  <option value="Pathao Courier">Pathao Logistics</option>
                  <option value="RedX Logistics">RedX Express</option>
                  <option value="SMSA Courier">SMSA Courier</option>
                  <option value="Paperfly">Paperfly</option>
                </select>
              </div>

              <div>
                <label className="block text-slate-300 font-semibold mb-1">Pickup Date</label>
                <input
                  type="date"
                  value={pickupDate}
                  onChange={(e) => setPickupDate(e.target.value)}
                  className="w-full bg-[#11141d] border border-[#2a2f45] rounded-xl px-3 py-2 text-white font-mono"
                />
              </div>

              <div>
                <label className="block text-slate-300 font-semibold mb-1">Preferred Time Slot</label>
                <select
                  value={pickupSlot}
                  onChange={(e) => setPickupSlot(e.target.value)}
                  className="w-full bg-[#11141d] border border-[#2a2f45] rounded-xl px-3 py-2 text-white font-semibold"
                >
                  <option value="10:00 AM - 01:00 PM">Morning (10:00 AM - 01:00 PM)</option>
                  <option value="02:00 PM - 05:00 PM">Afternoon (02:00 PM - 05:00 PM)</option>
                  <option value="06:00 PM - 09:00 PM">Evening (06:00 PM - 09:00 PM)</option>
                </select>
              </div>
            </div>

            <div className="flex justify-end gap-2 border-t border-[#2a2f45] pt-4">
              <button
                onClick={() => setBulkActionModal(null)}
                className="px-4 py-2 bg-[#11141d] text-slate-300 rounded-xl text-xs font-bold cursor-pointer"
              >
                Cancel
              </button>
              <button
                onClick={handleScheduleBulkPickup}
                className="px-5 py-2 bg-[#8b5cf6] hover:bg-[#8b5cf6] text-slate-950 font-extrabold rounded-xl text-xs cursor-pointer shadow-md"
              >
                Schedule & Dispatch
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Bulk Delete Confirmation Modal */}
      {bulkActionModal === 'delete' && (
        <div className="fixed inset-0 bg-black/80 backdrop-blur-xs z-50 flex items-center justify-center p-4">
          <div className="bg-[#1D212E] border border-[#2a2f45] rounded-2xl p-6 w-full max-w-md space-y-4 shadow-2xl">
            <div className="flex justify-between items-center border-b border-[#2a2f45] pb-3">
              <h3 className="text-base font-bold text-white flex items-center gap-2">
                <AlertTriangle className="w-5 h-5 text-rose-400" />
                <span>Delete {selectedOrderIds.length} Order{selectedOrderIds.length === 1 ? '' : 's'}?</span>
              </h3>
              <button onClick={() => setBulkActionModal(null)} className="text-slate-400 hover:text-white">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="bg-rose-500/10 border border-rose-500/30 rounded-xl p-3 text-xs space-y-1.5">
              <p className="font-bold text-rose-200">This permanently removes the selected orders from your store.</p>
              <p className="text-rose-300/80">
                Order history, tracking links and invoices for these orders will no longer be available.
                This action cannot be undone.
              </p>
            </div>

            <div className="flex justify-end gap-2 border-t border-[#2a2f45] pt-4">
              <button
                onClick={() => setBulkActionModal(null)}
                className="px-4 py-2 bg-[#11141d] text-slate-300 rounded-xl text-xs font-bold cursor-pointer"
              >
                Cancel
              </button>
              <button
                onClick={handleBulkDeleteOrders}
                disabled={deletingOrderIds.length > 0}
                className="px-5 py-2 bg-rose-600 hover:bg-rose-500 text-white font-extrabold rounded-xl text-xs cursor-pointer shadow-md disabled:opacity-60 inline-flex items-center gap-2"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>
                  {deletingOrderIds.length > 0
                    ? 'Deleting…'
                    : `Delete ${selectedOrderIds.length} Order${selectedOrderIds.length === 1 ? '' : 's'}`}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Single Order Delete Confirmation Modal */}
      {orderToDelete && (
        <div className="fixed inset-0 bg-black/80 backdrop-blur-xs z-50 flex items-center justify-center p-4">
          <div className="bg-[#1D212E] border border-[#2a2f45] rounded-2xl p-6 w-full max-w-md space-y-4 shadow-2xl">
            <div className="flex justify-between items-center border-b border-[#2a2f45] pb-3">
              <h3 className="text-base font-bold text-white flex items-center gap-2">
                <AlertTriangle className="w-5 h-5 text-rose-400" />
                <span>Delete Order {orderToDelete.orderNumber || orderToDelete.id}?</span>
              </h3>
              <button onClick={() => setOrderToDelete(null)} className="text-slate-400 hover:text-white">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="bg-rose-500/10 border border-rose-500/30 rounded-xl p-3 text-xs space-y-1.5">
              <p className="font-bold text-rose-200">
                {orderToDelete.customerName} · ৳{safeAmount(orderToDelete?.totalBDT)} BDT
              </p>
              <p className="text-rose-300/80">
                This permanently removes the order from your store. Order history, tracking and the
                invoice for it will no longer be available. This action cannot be undone.
              </p>
            </div>

            <div className="flex justify-end gap-2 border-t border-[#2a2f45] pt-4">
              <button
                onClick={() => setOrderToDelete(null)}
                className="px-4 py-2 bg-[#11141d] text-slate-300 rounded-xl text-xs font-bold cursor-pointer"
              >
                Cancel
              </button>
              <button
                onClick={handleDeleteSingleOrder}
                disabled={deletingOrderIds.length > 0}
                className="px-5 py-2 bg-rose-600 hover:bg-rose-500 text-white font-extrabold rounded-xl text-xs cursor-pointer shadow-md disabled:opacity-60 inline-flex items-center gap-2"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>{deletingOrderIds.length > 0 ? 'Deleting…' : 'Delete Order'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Filter Modal */}
      {isFilterModalOpen && (
        <div className="fixed inset-0 bg-black/70 backdrop-blur-xs z-50 flex items-center justify-center p-4">
          <div className="bg-[#1D212E] border border-[#2a2f45] rounded-2xl p-6 w-full max-w-md space-y-4 shadow-2xl">
            <div className="flex justify-between items-center border-b border-[#2a2f45] pb-3">
              <h3 className="text-base font-bold text-white flex items-center gap-2">
                <SlidersHorizontal className="w-4 h-4 text-[#8b5cf6]" />
                <span>Filter Store Orders</span>
              </h3>
              <button onClick={() => setIsFilterModalOpen(false)} className="text-slate-400 hover:text-white">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-3 text-xs">
              <div>
                <label className="block text-slate-300 font-semibold mb-1">Order Source</label>
                <select
                  value={filterSource}
                  onChange={(e) => setFilterSource(e.target.value)}
                  className="w-full bg-[#11141d] border border-[#2a2f45] rounded-xl px-3 py-2 text-white"
                >
                  <option value="All">All Sources</option>
                  <option value="Store">Store</option>
                  <option value="Manual">Manual</option>
                  <option value="POS">POS</option>
                  <option value="WhatsApp">WhatsApp</option>
                </select>
              </div>

              <div>
                <label className="block text-slate-300 font-semibold mb-1">Platform</label>
                <select
                  value={filterPlatform}
                  onChange={(e) => setFilterPlatform(e.target.value)}
                  className="w-full bg-[#11141d] border border-[#2a2f45] rounded-xl px-3 py-2 text-white"
                >
                  <option value="All">All Platforms</option>
                  <option value="Mobile web">Mobile web</option>
                  <option value="iOS App">iOS App</option>
                  <option value="Android App">Android App</option>
                  <option value="Desktop Web">Desktop Web</option>
                  <option value="POS">POS</option>
                </select>
              </div>

              <div>
                <label className="block text-slate-300 font-semibold mb-1">Payment Method</label>
                <select
                  value={filterPaymentMethod}
                  onChange={(e) => setFilterPaymentMethod(e.target.value)}
                  className="w-full bg-[#11141d] border border-[#2a2f45] rounded-xl px-3 py-2 text-white"
                >
                  <option value="All">All Payment Methods</option>
                  <option value="bKash">bKash</option>
                  <option value="Nagad">Nagad</option>
                  <option value="COD">COD</option>
                  <option value="Bank Transfer">Bank Transfer</option>
                </select>
              </div>

              <div>
                <label className="block text-slate-300 font-semibold mb-1">Payment Status</label>
                <select
                  value={filterPaymentStatus}
                  onChange={(e) => setFilterPaymentStatus(e.target.value)}
                  className="w-full bg-[#11141d] border border-[#2a2f45] rounded-xl px-3 py-2 text-white"
                >
                  <option value="All">All Statuses</option>
                  <option value="Paid">Paid</option>
                  <option value="Partially paid">Partially paid</option>
                  <option value="Unpaid">Unpaid</option>
                  <option value="Voided">Voided</option>
                </select>
              </div>

              <div>
                <label className="block text-slate-300 font-semibold mb-1">Shipping Courier</label>
                <select
                  value={filterCourier}
                  onChange={(e) => setFilterCourier(e.target.value)}
                  className="w-full bg-[#11141d] border border-[#2a2f45] rounded-xl px-3 py-2 text-white"
                >
                  <option value="All">All Couriers</option>
                  <option value="Steadfast Courier">Steadfast Courier</option>
                  <option value="SMSA Courier">SMSA Courier</option>
                  <option value="Pathao Courier">Pathao Courier</option>
                  <option value="RedX Logistics">RedX Logistics</option>
                  <option value="Paperfly">Paperfly</option>
                </select>
              </div>
            </div>

            <div className="flex justify-end gap-2 border-t border-[#2a2f45] pt-3">
              <button
                onClick={() => {
                  setFilterSource('All');
                  setFilterPlatform('All');
                  setFilterPaymentMethod('All');
                  setFilterPaymentStatus('All');
                  setFilterCourier('All');
                  setIsFilterModalOpen(false);
                }}
                className="px-4 py-2 bg-[#11141d] text-slate-300 rounded-xl text-xs font-bold cursor-pointer"
              >
                Reset
              </button>
              <button
                onClick={() => setIsFilterModalOpen(false)}
                className="px-5 py-2 bg-[#8b5cf6] text-slate-950 font-extrabold rounded-xl text-xs cursor-pointer"
              >
                Apply Filters
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Manual Order Creation Modal */}
      {isManualModalOpen && (
        <div className="fixed inset-0 bg-black/80 backdrop-blur-xs z-50 flex items-center justify-center p-4">
          <div className="bg-[#1D212E] border border-[#2a2f45] rounded-2xl p-6 w-full max-w-lg space-y-4 shadow-2xl">
            <div className="flex justify-between items-center border-b border-[#2a2f45] pb-3">
              <h3 className="text-lg font-bold text-white flex items-center gap-2">
                <Plus className="w-5 h-5 text-[#8b5cf6]" />
                <span>Create Manual Order (+)</span>
              </h3>
              <button onClick={() => setIsManualModalOpen(false)} className="text-slate-400 hover:text-white cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleCreateManualOrder} className="space-y-3 text-xs">
              <div>
                <label className="block text-slate-300 font-semibold mb-1">Customer Full Name *</label>
                <input
                  type="text"
                  required
                  value={manualForm.customerName}
                  onChange={(e) => setManualForm({ ...manualForm, customerName: e.target.value })}
                  placeholder="e.g. Saima Chowdhury"
                  className="w-full bg-[#11141d] border border-[#2a2f45] rounded-xl px-3 py-2 text-white"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-300 font-semibold mb-1">Customer Phone Number *</label>
                  <input
                    type="text"
                    required
                    value={manualForm.customerPhone}
                    onChange={(e) => setManualForm({ ...manualForm, customerPhone: e.target.value })}
                    placeholder="+8801700112233"
                    className="w-full bg-[#11141d] border border-[#2a2f45] rounded-xl px-3 py-2 text-white font-mono"
                  />
                </div>
                <div>
                  <label className="block text-slate-300 font-semibold mb-1">City / Division</label>
                  <select
                    value={manualForm.customerCity}
                    onChange={(e) => setManualForm({ ...manualForm, customerCity: e.target.value, customCity: e.target.value === 'Others' ? manualForm.customCity : '' })}
                    className="w-full bg-[#11141d] border border-[#2a2f45] rounded-xl px-3 py-2 text-white"
                  >
                    <option value="Dhaka">Dhaka</option>
                    <option value="Chittagong">Chittagong</option>
                    <option value="Sylhet">Sylhet</option>
                    <option value="Rajshahi">Rajshahi</option>
                    <option value="Khulna">Khulna</option>
                    <option value="Others">Others</option>
                  </select>
                  {manualForm.customerCity === 'Others' && (
                    <input
                      type="text"
                      required
                      value={manualForm.customCity}
                      onChange={(e) => setManualForm({ ...manualForm, customCity: e.target.value })}
                      placeholder="Enter custom city/district"
                      className="w-full bg-[#11141d] border border-[#2a2f45] rounded-xl px-3 py-2 text-white mt-2"
                    />
                  )}
                </div>
              </div>

              <div>
                <label className="block text-slate-300 font-semibold mb-1">Full Delivery Address *</label>
                <input
                  type="text"
                  required
                  value={manualForm.address}
                  onChange={(e) => setManualForm({ ...manualForm, address: e.target.value })}
                  placeholder="House 14, Road 5, Sector 3, Uttara, Dhaka"
                  className="w-full bg-[#11141d] border border-[#2a2f45] rounded-xl px-3 py-2 text-white"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-300 font-semibold mb-1">Item Title</label>
                  <input
                    type="text"
                    required
                    value={manualForm.itemTitle}
                    onChange={(e) => setManualForm({ ...manualForm, itemTitle: e.target.value })}
                    className="w-full bg-[#11141d] border border-[#2a2f45] rounded-xl px-3 py-2 text-white"
                  />
                </div>
                <div>
                  <label className="block text-slate-300 font-semibold mb-1">Unit Price (BDT)</label>
                  <input
                    type="number"
                    required
                    value={manualForm.unitPriceBDT}
                    onChange={(e) => setManualForm({ ...manualForm, unitPriceBDT: Number(e.target.value) })}
                    className="w-full bg-[#11141d] border border-[#2a2f45] rounded-xl px-3 py-2 text-white font-mono"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-300 font-semibold mb-1">Payment Method</label>
                  <select
                    value={manualForm.paymentMethod}
                    onChange={(e) => setManualForm({ ...manualForm, paymentMethod: e.target.value as any })}
                    className="w-full bg-[#11141d] border border-[#2a2f45] rounded-xl px-3 py-2 text-white font-bold"
                  >
                    <option value="COD">COD (Cash on Delivery)</option>
                    <option value="bKash">bKash</option>
                    <option value="Nagad">Nagad</option>
                    <option value="Bank Transfer">Bank Transfer</option>
                  </select>
                </div>
                <div>
                  <label className="block text-slate-300 font-semibold mb-1">Courier Partner</label>
                  <select
                    value={manualForm.courierName}
                    onChange={(e) => setManualForm({ ...manualForm, courierName: e.target.value, customCourier: e.target.value === 'Others' ? manualForm.customCourier : '' })}
                    className="w-full bg-[#11141d] border border-[#2a2f45] rounded-xl px-3 py-2 text-white"
                  >
                    <option value="Steadfast Courier">Steadfast Courier</option>
                    <option value="SMSA Courier">SMSA Courier</option>
                    <option value="Pathao Courier">Pathao Courier</option>
                    <option value="RedX Logistics">RedX Logistics</option>
                    <option value="Paperfly">Paperfly</option>
                    <option value="Others">Others</option>
                  </select>
                  {manualForm.courierName === 'Others' && (
                    <input
                      type="text"
                      required
                      value={manualForm.customCourier}
                      onChange={(e) => setManualForm({ ...manualForm, customCourier: e.target.value })}
                      placeholder="Enter custom courier name"
                      className="w-full bg-[#11141d] border border-[#2a2f45] rounded-xl px-3 py-2 text-white mt-2"
                    />
                  )}
                </div>
              </div>

              <div className="pt-3 border-t border-[#2a2f45] flex justify-end gap-3 items-center">
                {manualOrderError && (
                  <p className="text-[11px] text-rose-400 font-semibold mr-auto">
                    {manualOrderError}
                  </p>
                )}
                <button
                  type="button"
                  onClick={() => { setIsManualModalOpen(false); setManualOrderError(null); }}
                  className="px-4 py-2 bg-[#11141d] text-slate-300 rounded-xl font-bold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isCreatingManualOrder}
                  className="px-5 py-2 bg-[#8b5cf6] hover:bg-[#8b5cf6] disabled:opacity-50 disabled:cursor-not-allowed text-slate-950 rounded-xl font-extrabold cursor-pointer"
                >
                  {isCreatingManualOrder ? 'Saving…' : 'Create Order'}
                </button>
                {/* Create the order AND hand back a ready-to-send invoice:
                    saves, then copies the invoice + tracking message so the
                    merchant can paste it straight into Messenger. */}
                <button
                  type="button"
                  onClick={handleCreateAndSendInvoice}
                  disabled={isCreatingManualOrder}
                  className="px-5 py-2 bg-[#1877F2] hover:bg-[#166FE5] disabled:opacity-50 disabled:cursor-not-allowed text-white rounded-xl font-extrabold cursor-pointer flex items-center gap-2"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>{isCreatingManualOrder ? 'Saving…' : 'Create & Send Invoice'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Courier Dispatch Drawer / Modal */}
      {selectedOrderForCourier && (
        <div className="fixed inset-0 bg-black/80 backdrop-blur-xs z-50 flex items-center justify-center p-4">
          <div className="bg-[#1D212E] border border-[#2a2f45] rounded-2xl p-6 w-full max-w-lg space-y-4 shadow-2xl">
            <div className="flex justify-between items-center border-b border-[#2a2f45] pb-3">
              <div>
                <span className="text-xs font-mono font-bold text-[#8b5cf6]">{selectedOrderForCourier.orderNumber}</span>
                <h3 className="text-base font-bold text-white">{selectedOrderForCourier.customerName}</h3>
              </div>
              <button onClick={() => { setSelectedOrderForCourier(null); setDispatchConfirmed(false); }} className="p-1 text-slate-400 hover:text-white cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="bg-[#11141d] p-3.5 rounded-xl border border-[#2a2f45] space-y-2 text-xs">
              <div className="flex justify-between text-slate-300">
                <span>Shipping Address:</span>
                <span className="text-white font-semibold text-right">{selectedOrderForCourier.address}, {selectedOrderForCourier.customerCity}</span>
              </div>
              <div className="flex justify-between text-slate-300">
                <span>Total Collectable BDT:</span>
                <span className="font-extrabold text-[#8b5cf6]">৳{safeAmount(selectedOrderForCourier?.totalBDT)} BDT</span>
              </div>
            </div>

            {/* ── PICKUP PREVIEW ── the address the courier will collect from.
                STORE-LINK orders: the vendor sees and confirms their own
                profile address before dispatch. MARKETPLACE orders: the
                platform's central courier backend handles pickup — the
                merchant's profile is not required and nothing is blocked. */}
            {selectedOrderLocked && (
              <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3.5 text-xs">
                <div className="flex items-center gap-2 font-black text-amber-400">
                  <ShieldAlert className="w-4 h-4" /> Payment verification pending
                </div>
                <p className="mt-1 leading-relaxed text-amber-300/90">
                  The customer paid by wallet and the TrxID has NOT been verified by the marketplace administrator yet. Dispatch unlocks automatically once the payment status is marked "Paid".
                </p>
              </div>
            )}
            {selectedOrderIsMarketplace ? (
              <div className="rounded-xl border bg-[#8b5cf6]/10 border border-[#161a26]/30 p-3.5 text-xs space-y-1">
                <div className="flex items-center gap-1.5 text-[10px] uppercase font-black text-[#8b5cf6]">
                  <Truck className="w-3 h-3" /> Marketplace order — central dispatch
                </div>
                <p className="leading-relaxed text-[#8b5cf6]/90">
                  This marketplace order ships through the platform's <b className="text-white">central admin courier account</b>. No pickup address or courier API keys are needed from you — COD collections and settlements are routed to the marketplace automatically.
                </p>
              </div>
            ) : (
            <div className="bg-[#11141d] p-3.5 rounded-xl border border-[#2a2f45] space-y-1.5 text-xs">
              <div className="flex items-center gap-1.5 text-[10px] uppercase font-black text-slate-500">
                <MapPin className="w-3 h-3" /> Pickup from your store
              </div>
              {pickupPreviewAddress ? (
                <>
                  <div className="text-white font-semibold leading-snug">{pickupPreviewAddress}</div>
                  {pickupPreviewPhone && (
                    <div className="text-slate-400 flex items-center gap-1">
                      <Smartphone className="w-3 h-3" /> {pickupPreviewPhone}
                    </div>
                  )}
                  {!pickupPreviewPhone && (
                    <div className="text-amber-400 text-[11px] flex items-start gap-1">
                      <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                      No pickup phone on your profile — add it in Dashboard → Settings so the courier can call you.
                    </div>
                  )}
                </>
              ) : (
                <div className="text-amber-400 text-[11.5px] flex items-start gap-1.5">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>
                    No pickup address configured. Add your store's pickup address in <b>Dashboard → Logistics → Courier API → Setup</b> — courier dispatch is blocked until then.
                  </span>
                </div>
              )}
            </div>
            )}

            <div className="space-y-3 pt-2">
              <label className="block text-xs font-bold text-slate-300">
                {selectedOrderIsMarketplace ? 'Central Admin Courier (marketplace dispatch)' : 'Select Logistics Courier API:'}
              </label>
              <select
                value={dispatchCourier}
                onChange={(e) => setDispatchCourier(e.target.value)}
                className="w-full bg-[#11141d] border border-[#2a2f45] rounded-xl px-3 py-2 text-white text-xs font-bold"
              >
                <option value="Steadfast Courier">Steadfast Courier (24h Home Delivery)</option>
                <option value="SMSA Courier">SMSA Courier Express</option>
                <option value="Pathao Courier">Pathao Courier (Urban)</option>
                <option value="RedX Logistics">RedX Express (Next Day)</option>
                <option value="Paperfly">Paperfly GO</option>
              </select>

              {/* Vendor must explicitly confirm the pickup details. Store-link
                  orders only — a marketplace order is collected under the
                  platform's central configuration and needs no confirmation. */}
              {!selectedOrderIsMarketplace && (
              <label className={`flex items-start gap-2.5 rounded-xl border p-3 text-xs ${canDispatch ? 'cursor-pointer border-[#2a2f45] hover:bg-[#11141d]' : 'cursor-not-allowed border-amber-500/30 bg-amber-500/5'}`}>
                <input
                  type="checkbox"
                  checked={dispatchConfirmed}
                  disabled={!canDispatch}
                  onChange={(e) => setDispatchConfirmed(e.target.checked)}
                  className="mt-0.5 h-3.5 w-3.5 accent-[#8b5cf6]"
                />
                <span className="text-slate-300 leading-snug">
                  I verify the pickup address shown above is correct and a courier agent can collect the parcel from there.
                </span>
              </label>
              )}

              <button
                onClick={async () => {
                  const targetOrd = selectedOrderForCourier;
                  setSelectedOrderForCourier(null);
                  setDispatchConfirmed(false);
                  if (targetOrd) {
                    await handleBooking(targetOrd);
                  }
                }}
                disabled={Boolean(!canDispatch || (!selectedOrderIsMarketplace && !dispatchConfirmed) || (selectedOrderForCourier && isBookingCourier[selectedOrderForCourier.id]))}
                className={`w-full font-extrabold py-3 rounded-xl text-xs flex items-center justify-center gap-2 cursor-pointer shadow-lg disabled:opacity-40 disabled:cursor-not-allowed ${
                  selectedOrderIsMarketplace
                    ? 'bg-[#8b5cf6] hover:bg-[#7c4dff] text-white shadow-[#8b5cf6]/20'
                    : 'bg-[#8b5cf6] hover:bg-[#8b5cf6] text-slate-950 shadow-[#8b5cf6]/20'
                }`}
              >
                <Truck className="w-4 h-4" />
                <span>{selectedOrderForCourier && isBookingCourier[selectedOrderForCourier.id] ? 'Booking Courier...' : selectedOrderIsMarketplace ? `Dispatch via Admin Central ${dispatchCourier} Account` : `Confirm & Dispatch via ${dispatchCourier} API`}</span>
              </button>
            </div>
          </div>
        </div>
      )}
      </>)}
    </div>
  );
};

export { OrdersView as OrdersManagement };
