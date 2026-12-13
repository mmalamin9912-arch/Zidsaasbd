/**
 * Shareable storefront links for one order (invoice + tracking).
 *
 * WHY THIS EXISTS
 * ---------------
 * The F-commerce workflow this file serves: a merchant types a manual order in
 * the dashboard, then sends the customer a link over Facebook Messenger so the
 * shopper can view the invoice and track the parcel without an account. The link
 * must therefore (a) point at the merchant's OWN storefront, not the platform
 * dashboard, and (b) keep working whether the storefront is served on its
 * subdomain (`storename.zidbdsaas.com`) or on the path form
 * (`/store/<slug>`) — the two hosts the app supports.
 *
 * The order token is the same deterministic value the A4 receipt prints and the
 * QR code encodes (`getOrderToken` in components/orders/PrintLabel), so a link
 * shared over Messenger opens exactly the document the merchant printed.
 */

/** Minimal order shape these helpers read. Kept structural so callers can pass
 *  a full `Order`, a Mongo row, or a partial preview object. */
export interface ShareableOrder {
  orderNumber?: string;
  orderToken?: string;
  id?: string;
  trackingCode?: string;
}

/** Lowercase, DNS-safe slug — or '' when the value cannot be a subdomain label. */
function safeSlug(slug: string): string {
  const value = String(slug || '').trim().toLowerCase();
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(value)) return '';
  return value;
}

/**
 * Root domain merchant subdomains may hang off.
 *
 * From `VITE_STOREFRONT_ROOT_DOMAIN`, or the build-time default
 * `zidbdsaas.com`. An empty value disables subdomain links entirely.
 */
export function configuredStorefrontRoot(): string {
  const raw = String((import.meta as any)?.env?.VITE_STOREFRONT_ROOT_DOMAIN ?? 'zidbdsaas.com')
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/+$/, '');
  return raw;
}

/**
 * Hosts that are DEPLOYMENT hosts, not zones we control.
 *
 * A wildcard DNS record + wildcard TLS certificate cannot exist on a platform
 * host like `*.onrender.com`, `*.vercel.app` or `*.herokuapp.com` — the zone
 * belongs to the provider. Inventing `mystore.zid-marketplace.onrender.com`
 * therefore has NO certificate, and the browser fails the handshake with
 * `ERR_SSL_VERSION_OR_CIPHER_MISMATCH`. Any link that named such a subdomain is
 * dead on arrival, so these hosts must always use the path form.
 */
const NO_WILDCARD_HOST_PATTERNS = [
  /^(?:[a-z0-9-]+\.)*onrender\.com$/i,
  /^(?:[a-z0-9-]+\.)*vercel\.app$/i,
  /^(?:[a-z0-9-]+\.)*herokuapp\.com$/i,
  /^(?:[a-z0-9-]+\.)*netlify\.app$/i,
  /^(?:[a-z0-9-]+\.)*pages\.dev$/i,
  /^(?:[a-z0-9-]+\.)*fly\.dev$/i,
  /^(?:[a-z0-9-]+\.)*render\.com$/i,
];

/** `localhost:3000`, `localhost`, or a bare IPv4/IPv6 host. */
function isLocalOrIpHost(hostname: string): boolean {
  const host = String(hostname || '').toLowerCase().split(':')[0];
  return (
    !host
    || host === 'localhost'
    || host.endsWith('.localhost')
    || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)
    || host.startsWith('[')
  );
}

/**
 * The store-subdomain ZONE for the current host, or '' when subdomains must
 * not be used (path form wins).
 *
 * Subdomains are only generated when the current hostname actually sits inside
 * the CONFIGURED root — the only zone where the platform can own a wildcard
 * DNS record and a wildcard certificate. Everything else (onrender.com,
 * vercel.app, localhost, an IP, a custom domain) returns '' so callers build a
 * plain path link.
 */
export function storeSubdomainRoot(): string {
  if (typeof window === 'undefined') return '';
  const host = String(window.location.hostname || '').toLowerCase();
  if (isLocalOrIpHost(host)) return '';

  const root = configuredStorefrontRoot();
  if (!root) return '';
  if (host !== root && !host.endsWith(`.${root}`)) return '';
  if (NO_WILDCARD_HOST_PATTERNS.some((re) => re.test(host) || re.test(root))) return '';
  return root;
}

/**
 * Root domain for the CURRENT host.
 *
 * Kept for compatibility: it now delegates to `storeSubdomainRoot`, so it is
 * non-empty ONLY when a merchant subdomain is actually usable. A localhost, an
 * IP host and every provider deployment host return '' (path form).
 */
export function storefrontRootDomain(): string {
  return storeSubdomainRoot();
}

/** URL of the SUBDOMAIN-form storefront, or '' when subdomains are unusable. */
export function storeSubdomainOrigin(slug: string): string {
  const safe = safeSlug(slug);
  const root = storeSubdomainRoot();
  if (!safe || !root) return '';
  const proto = (typeof window !== 'undefined' && window.location.protocol) || 'https:';
  return `${proto}//${safe}.${root}`;
}

/** The main site origin, without a trailing slash. */
export function mainOrigin(): string {
  return typeof window !== 'undefined' ? window.location.origin : '';
}

/**
 * The merchant's storefront origin — subdomain ONLY on a configured wildcard
 * root, path form otherwise. Mirrors the URL builder in Header.tsx so the two
 * never disagree.
 */
export function storefrontOrigin(slug: string): string {
  const safe = safeSlug(slug);
  const origin = mainOrigin();
  const subdomain = storeSubdomainOrigin(safe);
  if (subdomain) return subdomain;
  // Path form: the SPA understands `/store/<slug>` on the platform host.
  return safe ? `${origin}/store/${safe}` : origin;
}

/** Deterministic order token — identical to the A4 receipt's token. */
export function orderTokenFor(order: ShareableOrder): string {
  if (order?.orderToken) return String(order.orderToken);
  const cleanId = String(order?.orderNumber || order?.id || '72200789').replace(/[^a-zA-Z0-9]/g, '');
  return `TRK-${cleanId}`;
}

/** Order number with a leading `#`, exactly as the UI renders it. */
export function orderNumberFor(order: ShareableOrder): string {
  const raw = String(order?.orderNumber || '').trim();
  if (!raw) return '';
  return raw.startsWith('#') ? raw : `#${raw}`;
}

/**
 * Absolute URL to the order's tracking page on the merchant's storefront.
 * `/track-order?token=…&order=…` — the storefront resolves the order by token.
 */
export function buildOrderTrackUrl(slug: string, order: ShareableOrder): string {
  const base = `${storefrontOrigin(slug)}/track-order`;
  const params = new URLSearchParams();
  const token = orderTokenFor(order);
  const number = orderNumberFor(order);
  if (token) params.set('token', token);
  if (number) params.set('order', number.replace(/^#/, ''));
  const qs = params.toString();
  return qs ? `${base}?${qs}` : base;
}

/** Absolute URL to the order's invoice/receipt page on the storefront. */
export function buildOrderInvoiceUrl(slug: string, order: ShareableOrder): string {
  const base = `${storefrontOrigin(slug)}/invoice`;
  const params = new URLSearchParams();
  const token = orderTokenFor(order);
  const number = orderNumberFor(order);
  if (token) params.set('token', token);
  if (number) params.set('order', number.replace(/^#/, ''));
  const qs = params.toString();
  return qs ? `${base}?${qs}` : base;
}

/**
 * The pre-formatted Messenger message for one order.
 *
 * Deliberately short and friendly: a shopper reads it on a phone in a chat
 * bubble. The invoice and tracking links are the two things they need, so both
 * are included on their own line.
 */
export function buildMessengerOrderMessage(
  slug: string,
  order: ShareableOrder,
  customerName?: string,
): string {
  const name = String(customerName || '').trim();
  const number = orderNumberFor(order);
  const greeting = name ? `Hi ${name},` : 'Hi,';
  const invoiceUrl = buildOrderInvoiceUrl(slug, order);
  const trackUrl = buildOrderTrackUrl(slug, order);
  return (
    `${greeting} thanks for your order ${number}! ` +
    `View invoice & track here: ${invoiceUrl}\n` +
    `Track your parcel: ${trackUrl}`
  );
}

/**
 * Open (or reuse) a Messenger chat with the given page, pre-filled is not
 * possible via `m.me` — the customer types the message — so we instead open the
 * chat and let the caller copy the text. Returns false when the page id is not
 * usable so the caller can fall back to clipboard-only.
 */
export function openMessengerChat(pageId: string): boolean {
  const id = String(pageId || '').trim();
  if (!/^[0-9]{5,25}$/.test(id)) return false;
  if (typeof window === 'undefined') return false;
  const url = `https://m.me/${id}`;
  window.open(url, '_blank', 'noopener,noreferrer');
  return true;
}

/**
 * Copy text to the clipboard, returning a promise that resolves to whether it
 * succeeded. Falls back to the legacy `execCommand` path for older Safari.
 */
export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator?.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall through to the legacy path */
  }
  try {
    const el = document.createElement('textarea');
    el.value = text;
    el.setAttribute('readonly', '');
    el.style.position = 'fixed';
    el.style.opacity = '0';
    document.body.appendChild(el);
    el.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(el);
    return ok;
  } catch {
    return false;
  }
}
