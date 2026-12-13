/**
 * Shareable DIRECT product links for the storefront.
 *
 * WHY THIS EXISTS
 * ---------------
 * Merchants sell through Facebook posts, YouTube descriptions and Messenger
 * chats — none of which can link to "the Products tab, then find it". They need
 * one URL per product that opens THAT product's full details page (gallery,
 * variants, delivery fees, Add to Cart / Buy Now) with no extra clicks.
 *
 * URL shape:  `<storefront origin>/store/<slug>/<slug>?product=<id>`
 *
 *   • `<slug>` is the readable product slug (SEO + Messenger previews);
 *   • `?product=<id>` is the AUTHORITATIVE key — the storefront resolves the
 *     product by it first, so a renamed product (stale slug in an old post)
 *     still opens correctly.
 *
 * The origin helper is shared with order share links (`storefrontOrigin`), so a
 * subdomain store (`storename.zidbdsaas.com`) and the path form
 * (`<platform>/store/<slug>`) both work and the two link builders can never
 * disagree.
 */

import { storefrontOrigin } from './orderShareLinks';

/** Minimal product shape these helpers read. */
export interface ShareableProduct {
  id?: string | number;
  title?: string;
  name?: string;
  slug?: string;
  seoSlug?: string;
  seo_slug?: string;
}

/** Lowercase, hyphen-separated slug. Returns '' when nothing usable remains. */
export function toProductSlug(value: unknown): string {
  return String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u0980-\u09FF]+/gi, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}

/**
 * The product's canonical URL key — the merchant's own `seoSlug`/`slug` when
 * set, otherwise a slug derived from the title, otherwise the product id.
 */
export function productUrlKey(product: ShareableProduct | null | undefined): string {
  if (!product || typeof product !== 'object') return '';
  const explicit = toProductSlug(product.seoSlug || product.seo_slug || product.slug);
  if (explicit) return explicit;
  const fromTitle = toProductSlug(product.title || product.name);
  if (fromTitle) return fromTitle;
  return toProductSlug(product.id);
}

/** Store slug normalised for a URL segment. */
function normalizedStoreSlug(slug: string): string {
  return String(slug || '').split(':')[0].trim().toLowerCase();
}

/**
 * Absolute, shareable URL that opens this product's details page directly.
 *
 * Shape: `<storefront origin>/store/<storeSlug>/<product-slug>?product=<id>`
 *
 * The origin is whatever `storefrontOrigin(slug)` returns: the merchant
 * SUBDOMAIN only when the current host sits inside a configured wildcard root
 * (`storename.zidbdsaas.com`). On a provider deployment host such as
 * `zid-marketplace.onrender.com` no `*.onrender.com` certificate exists, so a
 * generated `mystore.zid-marketplace.onrender.com/...` link fails the TLS
 * handshake with ERR_SSL_VERSION_OR_CIPHER_MISMATCH. There the helper returns
 * the MAIN origin + path form and the link opens normally.
 *
 * Never throws: an unparseable `window.location` falls back to the path form,
 * and a missing slug yields '' so callers can disable the Share action rather
 * than publish a broken link.
 */
export function buildProductShareUrl(
  storeSlug: string | null | undefined,
  product: ShareableProduct | null | undefined,
): string {
  const slug = normalizedStoreSlug(storeSlug || (product as any)?.storeSlug || (product as any)?.store_slug || '');
  const key = productUrlKey(product);
  const id = String(product?.id ?? '').trim();
  if (!slug || (!key && !id)) return '';

  let base = '';
  try {
    base = storefrontOrigin(slug);
  } catch {
    base = '';
  }
  if (!base) return '';

  const path = key || id;
  try {
    // Resolved against the origin: a subdomain base keeps the subdomain, while
    // the path-form base stays on the MAIN host (`/store/<slug>/...`).
    const url = new URL(`/store/${slug}/${path}`, base);
    if (id) url.searchParams.set('product', id);
    return url.toString();
  } catch {
    return '';
  }
}

/**
 * Absolute, shareable URL for a STORE (no product):
 *
 *   subdomain root configured → `https://<slug>.zidbdsaas.com`
 *   otherwise                 → `<main origin>/store/<slug>`
 *
 * Same TLS rule as `buildProductShareUrl`: a `<slug>.<provider-host>` subdomain
 * is never generated, because that host has no wildcard certificate.
 */
export function buildStoreShareUrl(storeSlug: string | null | undefined): string {
  const slug = normalizedStoreSlug(storeSlug || '');
  if (!slug) return '';
  try {
    return storefrontOrigin(slug);
  } catch {
    return '';
  }
}

/** WhatsApp / Messenger friendly message for a product link. */
export function buildProductShareMessage(
  storeSlug: string | null | undefined,
  product: ShareableProduct | null | undefined,
  options?: { storeName?: string; priceBDT?: number | null; lang?: 'en' | 'bn' },
): string {
  const title = String(product?.title || product?.name || 'Product').trim();
  const url = buildProductShareUrl(storeSlug, product);
  const storeName = String(options?.storeName || '').trim();
  const price = Number(options?.priceBDT ?? (product as any)?.priceBDT ?? NaN);
  const priceLine = Number.isFinite(price) && price > 0
    ? ` — ৳${Math.round(price).toLocaleString('en-US')}`
    : '';
  const bn = options?.lang === 'bn';
  const lead = bn ? `${title}${priceLine} — এখনই অর্ডার করুন:` : `${title}${priceLine} — order now:`;
  const from = storeName ? (bn ? `\n${storeName} থেকে` : `\nFrom ${storeName}`) : '';
  return `${lead}\n${url}${from}`;
}

/**
 * Open the device share sheet (mobile) or copy the link (desktop).
 *
 * Returns `'shared'` when the OS dialog was used, `'copied'` when the clipboard
 * fallback ran, and `'failed'` when neither worked — callers surface an honest
 * message instead of a false "copied!".
 */
export async function shareProductLink(options: {
  url: string;
  title?: string;
  text?: string;
}): Promise<'shared' | 'copied' | 'failed'> {
  const { url, title, text } = options;
  if (!url) return 'failed';

  try {
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      await navigator.share({ url, title: title || undefined, text: text || undefined });
      return 'shared';
    }
  } catch (err: any) {
    // A user-cancelled sheet is NOT a failure — do not fall through to a copy
    // toast after the merchant deliberately dismissed the dialog.
    if (err?.name === 'AbortError') return 'shared';
  }

  try {
    if (navigator?.clipboard?.writeText) {
      await navigator.clipboard.writeText(url);
      return 'copied';
    }
  } catch {
    /* fall through to the legacy path */
  }

  try {
    const el = document.createElement('textarea');
    el.value = url;
    el.setAttribute('readonly', '');
    el.style.position = 'fixed';
    el.style.opacity = '0';
    document.body.appendChild(el);
    el.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(el);
    return ok ? 'copied' : 'failed';
  } catch {
    return 'failed';
  }
}

export default {
  buildProductShareUrl,
  buildStoreShareUrl,
  buildProductShareMessage,
  shareProductLink,
  productUrlKey,
};
