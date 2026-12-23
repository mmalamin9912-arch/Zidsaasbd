import type { MerchantProfile, Product, ThemeConfig } from '../types';
import { safeSetItem, sanitizeDataForStorage } from '../utils/safeStorage';
import { sanitizeImagePayload, approximateSize, MAX_PAYLOAD_BYTES } from '../../lib/imagePayload';
// Force-purge legacy Unsplash demo rows out of the cached theme config so the
// localStorage copy can never resurface them (lib/galleryDefaults.ts).
import { sanitizeStoredThemeConfig } from '../../lib/galleryDefaults';

/** One browser-wide source of truth for the merchant editor and storefront. */
export const ZID_STORE_DATA_KEY = 'zid_store_data';
export const ZID_STORE_DATA_CHANGED = 'zid-store-data-changed';
const LEGACY_STORE_DATA_KEY = 'ZID_MERCHANT_STORE_DATA';

export interface ZidStoreData {
  merchant?: MerchantProfile;
  products?: Product[];
  themes?: ThemeConfig[];
  categories?: unknown[];
  themeCustomization?: Record<string, unknown>;
  [key: string]: unknown;
}

const keyFor = (storeSlug?: string) => storeSlug ? `${ZID_STORE_DATA_KEY}:${storeSlug}` : ZID_STORE_DATA_KEY;

/**
 * Strip legacy Unsplash demo gallery rows from the cached payload.
 *
 * The cache is read on every load, so this is the localStorage half of the
 * force-purge: a stale `zid_store_data` / `ZID_MERCHANT_STORE_DATA` entry can
 * never hand the theme editor or storefront the old demo images again, and the
 * next `writeZidStoreData` persists the cleaned shape back.
 */
function purgeLegacyGallery<T extends ZidStoreData>(data: T): T {
  const next = { ...data };
  const merchant = next.merchant as MerchantProfile | undefined;
  if (merchant && typeof merchant === 'object') {
    const cfg = sanitizeStoredThemeConfig((merchant as any).themeConfig ?? (merchant as any).theme_config);
    if (cfg) {
      next.merchant = { ...merchant, themeConfig: cfg, theme_config: cfg } as MerchantProfile;
    }
  }
  if (next.themeCustomization && typeof next.themeCustomization === 'object') {
    const cfg = sanitizeStoredThemeConfig(next.themeCustomization);
    if (cfg) next.themeCustomization = cfg;
  }
  return next;
}

export function readZidStoreData(storeSlug?: string): ZidStoreData {
  if (typeof window === 'undefined') return {};
  try {
    const shared = JSON.parse(window.localStorage.getItem(keyFor(storeSlug)) || '{}');
    const legacy = JSON.parse(window.localStorage.getItem(LEGACY_STORE_DATA_KEY) || '{}');
    return purgeLegacyGallery({ ...legacy, ...shared });
  } catch {
    return {};
  }
}

/*
 * CAP THE CACHED PAYLOAD.
 *
 * `zid_store_data:<slug>` is a full mirror of the merchant object (products,
 * categories, theme config, gallery images). Embedded base64 images easily
 * push it past localStorage's limit — the `[safeStorage] Skipping oversized
 * payload for key "zid_store_data:mystore" (~1.55 MB)` warning — so the cache
 * silently stopped updating. Strip oversized inline images and drop the
 * heaviest non-essential lists when the payload is still too large.
 */
const STORE_DATA_CACHE_BUDGET = 1_200_000; // under safeStorage's 1.5MB ceiling

export function trimStoreDataForCache(input: ZidStoreData): ZidStoreData {
  // 1. Replace/strip any oversized base64 image fields recursively.
  let trimmed = sanitizeImagePayload(input).value as ZidStoreData;
  trimmed = sanitizeDataForStorage(trimmed);
  if (approximateSize(trimmed) <= STORE_DATA_CACHE_BUDGET) return trimmed;

  // 2. Still too big: drop the heavy, non-essential collections first.
  const lean: ZidStoreData = { ...trimmed };
  for (const key of ['orders', 'customers', 'auditLogs', 'products', 'categories']) {
    if (key in lean) delete (lean as any)[key];
    if (approximateSize(lean) <= STORE_DATA_CACHE_BUDGET) return lean;
  }

  // 3. Last resort: drop the theme customization blob's gallery images.
  const merchant = lean.merchant as any;
  if (merchant && typeof merchant === 'object') {
    const theme = merchant.themeConfig || merchant.theme_config;
    if (theme && typeof theme === 'object') {
      const leanTheme = { ...theme };
      delete leanTheme.galleryImages;
      lean.merchant = { ...merchant, themeConfig: leanTheme, theme_config: leanTheme } as MerchantProfile;
    }
  }
  if (lean.themeCustomization && typeof lean.themeCustomization === 'object') {
    const tc = { ...(lean.themeCustomization as Record<string, unknown>) };
    delete (tc as any).galleryImages;
    lean.themeCustomization = tc;
  }
  if (approximateSize(lean) > MAX_PAYLOAD_BYTES) {
    // Absolutely minimal shape: keep only identity + slug so reads still work.
    const minimal: ZidStoreData = { merchant: lean.merchant };
    if (approximateSize(minimal) > STORE_DATA_CACHE_BUDGET && lean.merchant) {
      const m = lean.merchant as any;
      minimal.merchant = {
        storeSlug: m.storeSlug,
        store_slug: m.store_slug,
        storeName: m.storeName,
        email: m.email,
      } as MerchantProfile;
    }
    return minimal;
  }
  return lean;
}

export function writeZidStoreData(update: Partial<ZidStoreData>, storeSlug?: string): ZidStoreData {
  const next = trimStoreDataForCache({ ...readZidStoreData(storeSlug), ...update });
  if (typeof window === 'undefined') return next;
  safeSetItem(keyFor(storeSlug), next);
  // CustomEvent notifies the current tab; the storage event handles other tabs.
  window.dispatchEvent(new CustomEvent(ZID_STORE_DATA_CHANGED, { detail: { storeSlug, data: next } }));
  return next;
}

export function subscribeToZidStoreData(listener: (data: ZidStoreData) => void, storeSlug?: string) {
  if (typeof window === 'undefined') return () => undefined;
  const onChange = (event: Event) => {
    const detail = (event as CustomEvent<{ storeSlug?: string; data?: ZidStoreData }>).detail;
    if (detail?.storeSlug === storeSlug) listener(detail.data || readZidStoreData(storeSlug));
  };
  const onStorage = (event: StorageEvent) => {
    if (event.key === keyFor(storeSlug) || (!storeSlug && event.key === LEGACY_STORE_DATA_KEY)) listener(readZidStoreData(storeSlug));
  };
  window.addEventListener(ZID_STORE_DATA_CHANGED, onChange);
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener(ZID_STORE_DATA_CHANGED, onChange);
    window.removeEventListener('storage', onStorage);
  };
}
