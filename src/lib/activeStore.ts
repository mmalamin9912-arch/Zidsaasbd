export function normalizeStoreSlug(raw?: string | null): string {
  return String(raw || "")
    .split(":")[0]
    .trim()
    .toLowerCase();
}

function readSessionStoreSlug(): string {
  if (typeof window === "undefined") return "";
  try {
    const session = JSON.parse(window.localStorage.getItem("zid_auth_session") || "{}");
    const profile = session?.userProfile || session?.merchant || {};
    return normalizeStoreSlug(profile.storeSlug || profile.store_slug || "");
  } catch {
    return "";
  }
}

function readLegacyMerchantStoreSlug(): string {
  if (typeof window === "undefined") return "";
  try {
    const keys = Object.keys(window.localStorage).filter((k) =>
      k.startsWith("ZID_MERCHANT_STORE_DATA")
    );
    for (const k of keys) {
      const parsed = JSON.parse(window.localStorage.getItem(k) || "{}");
      const slug = normalizeStoreSlug(
        parsed?.merchant?.storeSlug || parsed?.merchant?.store_slug || ""
      );
      if (slug) return slug;
    }
  } catch {
    /* ignore */
  }
  return "";
}

/** STORE CODE PATTERN: ZID-BD-XXXX */
const STORE_CODE_RE = /^ZID-BD-[A-Z0-9-]+$/i;

/** Resolves the active merchant's store slug dynamically.
 * Priority: explicit prop > logged-in session > legacy data > 'bd' fallback.
 * Also tries store code / UUID patterns to match products stored under
 * different identifiers (e.g., vendor_id vs store_slug).
 * @param preferred an explicit slug (e.g. from route params or component props)
 * @param extraIdentities additional store identifiers to try (e.g. vendor IDs, codes)
 */
export function resolveActiveStoreSlug(
  preferred?: string | null,
  extraIdentities?: string[]
): string {
  // 1. Try explicit preferred slug (route param / component prop)
  const fromProp = normalizeStoreSlug(preferred);
  if (fromProp) {
    // If it's a store code (ZID-BD-XXXX), that's fine - products may be stored under it
    return fromProp;
  }

  // 2. Try session store slug
  const fromSession = readSessionStoreSlug();
  if (fromSession) {
    // Also check extra identities if provided
    if (extraIdentities && extraIdentities.length > 0) {
      const normalizedSession = normalizeStoreSlug(fromSession);
      for (const extra of extraIdentities) {
        const normalizedExtra = normalizeStoreSlug(extra);
        if (normalizedExtra && normalizedExtra !== normalizedSession) {
          // If extra identity is a store code and session is a slug, or vice versa,
          // we need to determine which one to use
          const isSessionCode = STORE_CODE_RE.test(normalizedSession);
          const isExtraCode = STORE_CODE_RE.test(normalizedExtra);
          if (isSessionCode !== isExtraCode) {
            // Different types - the one that matches products should win
            // Products are often stored under vendor_id/code, so prefer the code if session is slug
            return isExtraCode ? fromSession : normalizedExtra;
          }
        }
      }
    }
    return fromSession;
  }

  // 3. Try legacy merchant store data from localStorage
  const fromLegacy = readLegacyMerchantStoreSlug();
  if (fromLegacy) return fromLegacy;

  // 4. Try extra identities if provided
  if (extraIdentities && extraIdentities.length > 0) {
    for (const extra of extraIdentities) {
      const normalized = normalizeStoreSlug(extra);
      if (normalized) {
        // Check if it's a store code pattern
        if (STORE_CODE_RE.test(normalized)) return normalized;
        // Also check if it looks like a UUID
        const uuidPattern = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/i;
        if (uuidPattern.test(normalized)) return normalized;
      }
    }
  }

  return "bd";
}
