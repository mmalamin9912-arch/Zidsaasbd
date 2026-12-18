/**
 * Official platform support email for the Zid SaaS BD platform.
 *
 * SCOPE — read carefully:
 *   ✅ Marketplace pages (header, footer, Help & Support Center, legal pages)
 *   ✅ Seller Account pages (signup / onboarding, login, seller dashboard)
 *   ✅ Admin Panel (Super Admin portal)
 *   ✅ Automated platform emails (From / Reply-To)
 *   ❌ Individual merchant storefronts (`/e/:storeSlug`, `/store/:slug`,
 *      storefront headers/footers, storefront checkout, shop contact sections)
 *      MUST NOT display or reference this address — they show ONLY the
 *      respective seller's own contact details.
 *
 * The address can be overridden per deployment with the `VITE_SUPPORT_EMAIL`
 * variable, but the official default below is used when it is unset.
 */
const FALLBACK_SUPPORT_EMAIL = 'zidsaasbd.support@gmail.com';

const envSupportEmail = String(import.meta.env?.VITE_SUPPORT_EMAIL || '').trim();

export const SUPPORT_EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(envSupportEmail)
  ? envSupportEmail
  : FALLBACK_SUPPORT_EMAIL;

export const SUPPORT_EMAIL_MAILTO = `mailto:${SUPPORT_EMAIL}`;

/** Build a `mailto:` link for the official support inbox, optionally with a subject. */
export function supportMailto(subject?: string): string {
  if (!subject) return SUPPORT_EMAIL_MAILTO;
  return `${SUPPORT_EMAIL_MAILTO}?subject=${encodeURIComponent(subject)}`;
}
