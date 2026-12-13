/**
 * Resolves a DIRECT PRODUCT deep link into the storefront's product details
 * view.
 *
 * After `vercel.json` rewrites and `<App>`'s store routing, a shared product URL
 * reaches the storefront as a normal catalog route:
 *
 *   /store/<store-slug>/<product-slug>?product=<product-id>
 *
 * `TenantStorefrontView` renders the catalog for that path, so WITHOUT this
 * listener a link pasted into Facebook / YouTube would open the shop home and
 * the shopper would have to search for the item. This component finds the
 * product the URL names and asks the storefront to open its details page.
 *
 * Resolution order:
 *   1. `?product=<id>`   — authoritative; survives a renamed product whose old
 *                          slug is still on a shared post.
 *   2. `<product-slug>`  — the readable path segment, matched against the
 *                          product's `seoSlug` / `slug` / title slug.
 *
 * It re-checks on `popstate` so browser back/forward between deep links works,
 * and it reports a miss (instead of silently doing nothing) through `onMissing`
 * so the storefront can show "product not found" rather than an empty page.
 * Rendering is `null` — this is a behaviour-only component.
 */

import { useEffect, useRef } from 'react';
import { productUrlKey } from '../lib/productShareLinks';

export interface DirectProductLinkHandlerProps {
  /** Store slug the storefront is rendering — used only for logging/guards. */
  storeSlug?: string;
  /** Live, already-filtered catalog (active/published products). */
  products: any[];
  /** Called once per resolution with the matching product. */
  onOpen: (product: any) => void;
  /** Optional: called when the URL names a product that is not in the catalog. */
  onMissing?: (ref: string) => void;
}

/** The store sub-path segment after `/store/<slug>/` (or `/e/<slug>/`). */
function readProductRefFromPath(pathname: string): string {
  const match = String(pathname || '').match(/^\/(?:store|e)\/[^/]+\/([^/?#]+)\/?$/);
  if (!match) return '';
  try {
    return decodeURIComponent(match[1]).toLowerCase().trim();
  } catch {
    return '';
  }
}

export function DirectProductLinkHandler({
  storeSlug,
  products,
  onOpen,
  onMissing,
}: DirectProductLinkHandlerProps) {
  // Only the newest catalog/URL pair should win; a stale async resolution must
  // never open a product the shopper has already navigated away from.
  const runIdRef = useRef(0);
  // The URL this component last resolved. A polling catalog refresh hands down
  // a NEW products array; without this guard the effect would re-open the
  // deep-linked product after the shopper had already browsed to another one.
  const lastResolvedUrlRef = useRef('');

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const list = Array.isArray(products) ? products : [];
    if (!list.length) return;

    const resolveNow = (force = false) => {
      const currentUrl = `${window.location.pathname}${window.location.search}`;
      if (!force && lastResolvedUrlRef.current === currentUrl) return;

      const params = new URLSearchParams(window.location.search);
      const wantedId = String(params.get('product') || params.get('p') || '').trim();
      const wantedSlug = readProductRefFromPath(window.location.pathname);
      if (!wantedId && !wantedSlug) {
        lastResolvedUrlRef.current = currentUrl;
        return;
      }
      lastResolvedUrlRef.current = currentUrl;

      const runId = ++runIdRef.current;

      const byId = wantedId
        ? list.find((p) => String(p?.id ?? p?._id ?? '') === wantedId)
        : undefined;

      const found = byId || (wantedSlug
        ? list.find((p) => {
          const keys = [
            p?.seoSlug,
            p?.seo_slug,
            p?.slug,
            productUrlKey(p),
          ]
            .map((v) => String(v || '').toLowerCase())
            .filter(Boolean);
          return keys.includes(wantedSlug);
        })
        : undefined);

      if (runId !== runIdRef.current) return;

      if (found) {
        onOpen(found);
      } else if (onMissing) {
        onMissing(wantedId || wantedSlug);
      }
    };

    resolveNow();
    // `popstate` must FORCE a re-resolve: the URL genuinely changed, and the
    // guard above would otherwise treat the return to a previous URL as a
    // duplicate.
    const onPop = () => resolveNow(true);
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
    // `storeSlug` is part of the key so switching stores (a different deep link)
    // re-resolves against that store's catalog.
  }, [products, storeSlug, onOpen, onMissing]);

  return null;
}

export default DirectProductLinkHandler;
