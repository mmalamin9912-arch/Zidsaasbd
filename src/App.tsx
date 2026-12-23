import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { NavigationTab, ProductSubTab, CustomerSubTab, StoreSubTab, SettingsSubTab, MerchantProfile, BankAccount, MobileBankingConfig, CodConfig, PaymentGatewayConfig, CourierService, Order, Product, Customer, AdminPaymentGatewayConfig, SubscriptionRequest, ThemeConfig, ThemePurchaseRequest, SubscriptionPlan, PlatformTheme, SupportTicket, PlatformAddon, AuditLog, PlatformSecuritySettings, BroadcastMessage, PlatformAutomationSettings, AdminTeamMember, AdminRolePermission, BillingCycle } from './types';

import {
  initialMerchant,
  initialAllMerchants,
  initialBankAccounts,
  initialMobileBanking,
  initialCodConfig,
  initialPaymentGateway,
  initialCouriers,
  initialOrders,
  initialCustomers,
  subscriptionPlans,
  initialThemes,
  initialPlatformSettings,
  initialPlatformAnnouncement,
  initialPendingSubscriptions,
  initialThemePurchaseRequests,
  initialSupportTickets,
  initialPlatformAddons,
  initialAuditLogs,
  initialSecuritySettings,
  initialBroadcastHistory,
  initialAutomationSettings,
  initialAdminTeam,
  initialRolePermissions
} from './data/initialData';

import { PublicPricingLanding } from './components/PublicPricingLanding';
import { PublicCheckout } from './PublicCheckout';
import { AuthFlow } from './components/AuthFlow';
import { Header } from './components/Header';
import { ZidAiAssistant } from './components/ZidAiAssistant';
import { Sidebar } from './components/Sidebar';
import { SubscriptionModal } from './components/SubscriptionModal';
import { StorefrontPreviewModal } from './components/StorefrontPreviewModal';
import { TenantStorefrontView } from './components/TenantStorefrontView';
import { StorefrontPageView } from './components/StorefrontPageView';
import { SUPPORT_EMAIL } from './lib/supportEmail';
import { SuperAdminPortalView } from './components/SuperAdminPortalView';
// The platform's OWN marketplace theme — a separate design from every tenant
// storefront (TenantStorefrontView), deliberately.
import { MegaMarketplaceView } from './components/MegaMarketplaceView';
import { MarketplaceOrdersView } from './components/MarketplaceOrdersView';
import { MarketplaceCheckoutView } from './components/MarketplaceCheckoutView';
import { safeSetItem, safeGetItem, safeRemoveItem, purgeApiOnlyStorage } from './utils/safeStorage';
import { getStoredSession, setStoredSession, clearStoredSession, validateSessionWithServer } from './lib/authSession';
import { normalizeOrders } from './utils/orderUtils';
import { mergeStoredWallets } from './utils/paymentMethods';
import { loadShippingConfig } from './lib/logisticsApi';
import {
  hasDeliveryConfigured,
  readDeliveryConfigSnapshot,
  saveDeliveryConfigSnapshot,
} from './lib/deliveryConfig';
import { writeZidStoreData } from './lib/storeData';
import { postStoreUpdate, isStoreUpdateCoolingDown } from './lib/storeUpdateApi';
import { verifySuperAdminPin } from './lib/adminAuth';
import { isStoreCode, isUuid } from './lib/storeId';
import { findThemeById } from './lib/themeRegistry';
import { resolveThemeComponentLayout } from './components/themes';
import {
  fetchPlatformConfig,
  savePlatformConfig,
  fetchSecuritySettings,
  saveSecuritySettings,
  fetchAuditLogs,
  appendAuditLog,
  clearAuditLogs,
} from './lib/platformConfigApi';
import {
  fetchSupportTickets,
  saveSupportTicket,
  fetchBroadcastHistory,
  saveBroadcast,
  saveBroadcastDetailed,
  fetchAnnouncement,
  saveAnnouncement,
} from './lib/supportCommsApi';
import {
  fetchAdminTeam,
  saveAdminMember,
  deleteAdminMember,
  fetchRolePermissions,
  saveRolePermissions,
} from './lib/adminTeamApi';
import { fetchPlans, ensurePlansSeeded, savePlan, deletePlan } from './lib/plansApi';
import {
  subscribeToSubscriptionStatus,
  primeSubscriptionStatus,
  type SubscriptionStatusSnapshot,
} from './lib/subscriptionStatusCache';

import { DashboardView } from './components/views/DashboardView';
import { PaymentsView } from './components/views/PaymentsView';
import { LogisticsView } from './components/views/LogisticsView';
import { BillingView } from './components/views/BillingView';
import { OrdersView } from './components/views/OrdersView';
import { WalletView } from './components/views/WalletView';
import { ProductsView } from './components/views/ProductsView';
import { CustomersView } from './components/views/CustomersView';
import { supabase } from './lib/supabase';
import { useToast } from './components/ToastProvider';
import { MarketingView } from './components/views/MarketingView';
import { AppsWhatsAppView } from './components/views/AppsWhatsAppView';
import { OnlineStoreView } from './components/views/OnlineStoreView';
import { AnalyticsView } from './components/views/AnalyticsView';
import { FinancingView } from './components/views/FinancingView';
import { GrowthView } from './components/views/GrowthView';
import { ChannelsView } from './components/views/ChannelsView';
import { SettingsView } from './components/views/SettingsView';

import { calculatePlanTimestamps, getPlanDurationInDays } from './utils/subscriptionUtils';
import { resolvePlanPricing } from './lib/planPricing';
import { primeEntitlements } from './lib/planEntitlements';
import {
  resolveMerchantSubscription,
  fetchMerchantSubscriptionFromSupabase,
  syncMerchantSubscription
} from './lib/subscriptionService';
import { Lock, Menu, ShieldAlert, Clock, ArrowUpRight, Sparkles, Loader2, LogOut, CreditCard, MessageCircle, Mail, Phone, X } from 'lucide-react';
import { resolveSubscriptionLock } from './utils/subscriptionLock';

/**
 * Reserved first-path-segments that are application routes, not store refs.
 * Anything else at the root is treated as a store reference.
 */
const RESERVED_ROOT_SEGMENTS = new Set([
  'admin', 'super-admin', 'admin-login', 'super-admin-gateway',
  'dashboard', 'store', 'e', 'pricing', 'landing', 'login', 'signin',
  'register', 'signup', 'checkout', 'api', 'assets', 'static',
  // Platform marketplace — never a merchant slug, or `/marketplace` would be
  // rewritten into `/store/marketplace` and render a tenant theme.
  'marketplace',
]);

/**
 * Is this path a bare store reference like `/ZID-BD-5150` or `/dhaka-threads`?
 *
 * These arrive from shared storefront links. They are NOT app routes, so
 * without explicit handling they matched nothing and the platform served its
 * 404 HTML page — the "The page could not be found" (NOT_FOUND) error. Only a
 * single non-reserved segment qualifies, so real routes are never hijacked.
 */
function isBareStorePath(path: string): boolean {
  const segments = String(path || '').split('?')[0].split('/').filter(Boolean);
  if (segments.length !== 1) return false;

  const segment: string = decodeURIComponent(segments[0]).split(':')[0].trim();
  if (!segment) return false;

  // A permanent ZID-BD-XXXX code or a stores.id UUID is unambiguously a store.
  const isCodeOrUuid: boolean = isStoreCode(segment) || isUuid(segment);
  if (isCodeOrUuid) return true;

  // Otherwise it must look like a slug (no dots) and not be a reserved route.
  if (segment.includes('.')) return false;
  return !RESERVED_ROOT_SEGMENTS.has(segment.toLowerCase());
}

// SUPER_ADMIN_PASSCODE (the old client-only check) has moved into
// `src/lib/adminAuth.ts`. The PIN's source of truth is now SERVER-side —
// `SUPER_ADMIN_PIN` (fallback `ADMIN_MASTER_KEY`) verified by
// `POST /api/admin/verify-pin` — with a graceful legacy fallback for
// deployments that still set `VITE_SUPER_ADMIN_PASSCODE`.

/**
 * Merchant subdomain routing — CLIENT-SIDE SAFETY NET.
 *
 * The primary host→storefront rewrite lives in `/middleware.ts` (Vercel Edge),
 * which runs before this bundle loads. This helper is the belt-and-braces
 * fallback for a deployment where middleware is absent (a self-hosted Node
 * build, a static host, or a Vercel plan that skipped it). Without it, a
 * merchant URL such as `storename.zidbdsaas.com/` arrives with path `/`, which
 * every branch below treats as the platform landing page — so the shop was
 * never reachable from its own domain.
 *
 * Only a host that is unambiguously a merchant host qualifies:
 *   • one label under the platform root (`storename.zidbdsaas.com`), and
 *   • not the apex, not `www`, and not any reserved infrastructure subdomain.
 * Custom domains are deliberately NOT inferred here: their slug cannot be
 * derived from the host without a server lookup, and guessing would render a
 * stranger's shop. `middleware.ts` resolves those via `/api/storefront`.
 */
const STOREFRONT_ROOT_DOMAIN = String(
  (import.meta as any)?.env?.VITE_STOREFRONT_ROOT_DOMAIN || 'zidbdsaas.com'
).toLowerCase();

/** Subdomains that belong to the platform's own infrastructure, never a store. */
const RESERVED_SUBDOMAINS = new Set([
  'www', 'app', 'api', 'admin', 'dashboard', 'mail', 'smtp', 'ftp', 'cdn',
  'assets', 'static', 'img', 'images', 'docs', 'support', 'help', 'status',
  'staging', 'preview', 'dev', 'test', 'beta', 'edge', 'store', 'e',
]);

/**
 * The merchant slug encoded in the current hostname, or '' for the platform.
 * Read once at module scope: the hostname cannot change without a full reload.
 */
function storeSlugFromHost(hostname: string): string {
  const host = String(hostname || '').toLowerCase().split(':')[0];
  if (!host || !host.endsWith(`.${STOREFRONT_ROOT_DOMAIN}`)) return '';

  const sub = host.slice(0, -(STOREFRONT_ROOT_DOMAIN.length + 1));
  // Apex ('' ), a reserved label, or a multi-level host is not a store slug.
  if (!sub || sub.includes('.') || RESERVED_SUBDOMAINS.has(sub)) return '';
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(sub)) return '';
  return sub;
}

const STORE_IDENTITY_REFS = new Set<string>(['', 'default', 'undefined', 'null']);

/**
 * The slug a dashboard fetch may be keyed on, or `null` when there is none.
 *
 * `'default'` is the placeholder used when a request carries NO identity at all.
 * It must never be sent to `/api/categories` / `/api/products` / `/api/orders` as
 * if it were a store: those routes answer with an empty list, so the dashboard
 * would faithfully render "no categories, no products, no orders" for a store
 * that actually has them.
 */
function usableStoreSlug(value: unknown): string | null {
  const slug = String(value ?? '').split(':')[0].trim().toLowerCase();
  return STORE_IDENTITY_REFS.has(slug) ? null : slug;
}

/**
 * Reads the stock `zid_auth_session` slug (localStorage, then cookie).
 *
 * Used when the in-memory profile has no usable slug — the store's real slug is
 * still recoverable from the session instead of being replaced by `'default'`.
 */
function readSessionStoreSlug(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem('zid_auth_session');
    if (raw) {
      const parsed = JSON.parse(raw);
      const profile = parsed?.userProfile || parsed?.merchant || {};
      const slug = usableStoreSlug(profile.storeSlug || profile.store_slug);
      if (slug) return slug;
    }
  } catch {
    /* ignore — fall through to the cookie */
  }
  try {
    const match = document.cookie.match(/(?:^|; )zid_auth_session=([^;]*)/);
    if (match) {
      const parsed = JSON.parse(decodeURIComponent(match[1]));
      const profile = parsed?.userProfile || parsed?.merchant || {};
      return usableStoreSlug(profile.storeSlug || profile.store_slug);
    }
  } catch {
    /* ignore */
  }
  return null;
}

export default function App() {
  React.useEffect(() => {
    purgeApiOnlyStorage();
  }, []);
  const toast = useToast();
  const [activeTab, setActiveTab] = useState<NavigationTab>('dashboard');
  // Bumped by the notification bell when a "New Return Request…" row is clicked:
  // OrdersView opens its Returns Requests sub-menu on any INCREASE, and the
  // value is cleared back to 0 once consumed (see the effect below) so that a
  // later plain click on "Orders" in the sidebar doesn't force it open again.
  const [ordersReturnsSignal, setOrdersReturnsSignal] = useState(0);

  // Clear the hand-off once OrdersView has had a commit to observe it, so the
  // bump is a one-shot (re-landing on Orders later shouldn't reopen Returns).
  React.useEffect(() => {
    if (ordersReturnsSignal === 0) return;
    const timer = window.setTimeout(() => setOrdersReturnsSignal(0), 500);
    return () => window.clearTimeout(timer);
  }, [ordersReturnsSignal]);
  const [productSubTab, setProductSubTab] = useState<ProductSubTab>('all_products');
  const [customerSubTab, setCustomerSubTab] = useState<CustomerSubTab>('all_customers');
  const [storeSubTab, setStoreSubTab] = useState<StoreSubTab>('themes');
  // Selected Settings sub-tab. Lifted here so the sidebar's "Checkout page
  // options" entry actually opens that panel instead of leaving SettingsView on
  // its own default sub-tab.
  const [settingsSubTab, setSettingsSubTab] = useState<SettingsSubTab>('settings_general');
  const [isMobileSidebarOpen, setIsMobileSidebarOpen] = useState(false);
  // Premium editor unlock — DERIVED from the live plan, never a placeholder.
  // A Pro/Growth merchant (paid plan id, ACTIVE Mongo status, or an ACTIVE
  // snapshot carrying a plan) unlocks every "Premium Feature" control in the
  // theme section editor (Header Background Color, custom styles, …).
  // `setIsPremiumPlan` is kept only for tests/storybook overrides.
  const [isPremiumPlanOverride, setIsPremiumPlan] = useState<boolean | null>(null);
  const [isDarkMode, setIsDarkMode] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('zid_theme_mode');
      return saved !== null ? JSON.parse(saved) : true;
    } catch (e) {
      return true;
    }
  });

  const handleToggleTheme = () => {
    const nextMode = !isDarkMode;
    setIsDarkMode(nextMode);
    try {
      localStorage.setItem('zid_theme_mode', JSON.stringify(nextMode));
    } catch (e) {
      console.error(e);
    }
  };

  // Auth State
  const [isAuthenticated, setIsAuthenticated] = useState<boolean>(() => {
    try {
      const path = window.location.pathname;
      // Public surfaces: the marketplace is the site root now, so `/` must not
      // imply "signed in". The pricing landing stays at /pricing and /landing.
      if (
        path === '/' || path === '' || path === '/pricing' || path === '/landing' ||
        path === '/marketplace' || path.startsWith('/marketplace/') || path === '/store/marketplace'
      ) {
        return false;
      }
      const savedSession = getStoredSession();
      return !!(savedSession && (savedSession.userProfile || savedSession.email));
    } catch (e) {
      return false;
    }
  });

  // App Master States
  //
  // `showLanding` now means "render the SaaS PRICING page", which lives at
  // /pricing (and the legacy /landing). The site root `/` belongs to the
  // marketplace, so landing on it must NOT flip this flag on.
  const [showLanding, setShowLanding] = useState<boolean>(() => {
    const path = window.location.pathname;
    if (path === '' || path === '/pricing' || path === '/landing' || path === '/seller/pricing') {
      return true;
    }
    // The marketplace is a PUBLIC page — it must never be gated behind the
    // merchant session, so it renders the marketplace view directly.
    if (path === '/' || path === '/marketplace' || path === '/store/marketplace') {
      return false;
    }
    const savedSession = getStoredSession();
    return !(savedSession && (savedSession.userProfile || savedSession.email));
  });

  // Explicit loading state while validating the session on page load/refresh
  // Prevents eager redirects to '/' during initial hydration or session revalidation
  const [isAuthChecking, setIsAuthChecking] = useState<boolean>(() => {
    const path = window.location.pathname;
    if (
      path === '/' ||
      path === '' ||
      path === '/pricing' ||
      path === '/landing' ||
      path === '/seller/pricing' ||
      path === '/marketplace' ||
      path === '/store/marketplace' ||
      path.startsWith('/marketplace/') ||
      path.startsWith('/store/') ||
      path.startsWith('/e/') ||
      isBareStorePath(path) ||
      path === '/register' ||
      path === '/signup' ||
      path === '/login' ||
      path === '/signin' ||
      path.startsWith('/admin') ||
      path.startsWith('/super-admin')
    ) {
      return false;
    }
    const session = getStoredSession();
    if (session && (session.userProfile || session.email)) {
      return false;
    }
    return true;
  });
  const [authMode, setAuthMode] = useState<'login' | 'signup'>('signup');
  const [preAuthCheckoutPlan, setPreAuthCheckoutPlan] = useState<string | null>(null);

  const [currentPath, setCurrentPath] = useState<string>(() => window.location.pathname);

  React.useEffect(() => {
    const handleLocationChange = () => {
      setCurrentPath(window.location.pathname);
    };
    window.addEventListener('popstate', handleLocationChange);
    return () => window.removeEventListener('popstate', handleLocationChange);
  }, []);

  React.useEffect(() => {
    let isMounted = true;

    // Auth State Detection on Load & Strict Root Landing Page Routing
    const checkAuthAndRoute = async () => {
      const path = window.location.pathname;
      if (path === '/admin' || path === '/super-admin' || path === '/admin-login' || path === '/super-admin-gateway') {
        const adminSession = sessionStorage.getItem('zid_super_admin_auth');
        if (adminSession === 'true') {
          setIsAdminAuthenticated(true);
        }
        setIsAuthChecking(false);
        return;
      }

      if (path.startsWith('/store/') || path.startsWith('/e/')) {
        setIsAuthChecking(false);
        return;
      }

      // The marketplace is a PLATFORM surface. It must stay reachable even from
      // a merchant subdomain (`shop.zidbdsaas.com/marketplace`), so it is
      // handled before the host rewrite below would turn it into a store page.
      if (path === '/marketplace' || path.startsWith('/marketplace/')) {
        setShowLanding(false);
        setIsAuthChecking(false);
        return;
      }

      // ── Merchant subdomain (`storename.zidbdsaas.com/…`).
      //
      // `/middleware.ts` normally rewrites this to `/store/<slug>` before the
      // bundle runs, and the `/store/` branch above would then catch it. This
      // handles the case where middleware did NOT run (self-hosted Node, a
      // static host): the host still identifies the store, so rewrite the URL
      // in place — exactly the same self-heal used for a bare `/slug` path.
      // A popstate listener keeps deep links (`/products`) working on the way
      // in, and every in-app navigation continues to use path routing.
      const hostSlug = storeSlugFromHost(window.location.hostname);
      if (hostSlug) {
        const subPath = path.replace(/^\/+/, '');
        const target = `/store/${hostSlug}${subPath ? `/${subPath}` : ''}${window.location.search}`;
        window.history.replaceState({}, '', target);
        setCurrentPath(`/store/${hostSlug}${subPath ? `/${subPath}` : ''}`);
        setShowLanding(false);
        setIsAuthChecking(false);
        return;
      }

      // A bare store reference — `/ZID-BD-5150`, `/dhaka-threads`
      if (isBareStorePath(path)) {
        const ref = path.replace(/^\/+/, '');
        const target = `/store/${ref}`;
        window.history.replaceState({}, '', target);
        setCurrentPath(target);
        setShowLanding(false);
        setIsAuthChecking(false);
        return;
      }

      // Multi-layer session retrieval (LocalStorage, SessionStorage, Cookies, storeData)
      const session = getStoredSession();
      const hasSession = !!(session && (session.userProfile || session.email));

      // ── Marketplace is the SITE ROOT ──────────────────────────────────
      // `/` and `/marketplace` render the mega-marketplace. The SaaS pricing
      // page lives at `/pricing` (and legacy `/landing`).
      //
      // This branch runs BEFORE the landing check below, otherwise `/` would
      // still be swallowed by `showLanding` and merchants would never see the
      // marketplace at the bare domain.
      if (path === '/' || path === '' || path === '/marketplace' || path === '/store/marketplace') {
        setShowLanding(false);
        setIsAuthChecking(false);
        return;
      }

      // Pricing / landing page (including seller-specific route).
      if (path === '/pricing' || path === '/landing' || path === '/seller/pricing') {
        setShowLanding(true);
        if (!hasSession) {
          setIsAuthenticated(false);
        }
        setIsAuthChecking(false);
        return;
      } else if (path === '/register' || path === '/signup') {
        setShowLanding(false);
        setAuthMode('signup');
        setIsAuthChecking(false);
        return;
      } else if (path === '/login' || path === '/signin') {
        setShowLanding(false);
        setAuthMode('login');
        setIsAuthChecking(false);
        return;
      } else if (path === '/dashboard' || path.startsWith('/dashboard/')) {
        if (hasSession) {
          // Session found in storage: preserve dashboard route, never redirect to '/'
          setIsAuthenticated(true);
          setShowLanding(false);
          setActiveTab('dashboard');
          if (session?.userProfile) {
            setMerchant(resolveMerchantSubscription(session.userProfile));
          }
          setIsAuthChecking(false);

          // Revalidate in background with server
          try {
            const serverCheck = await validateSessionWithServer();
            if (serverCheck?.merchant && isMounted) {
              setMerchant(resolveMerchantSubscription(serverCheck.merchant));
            }
          } catch (err) {
            console.warn('[App] Background session check warning:', err);
          }
          return;
        }

        // If no local session in storage, validate with server session/cookie before redirecting
        try {
          const serverCheck = await validateSessionWithServer();
          if (serverCheck?.merchant && isMounted) {
            const resolved = resolveMerchantSubscription(serverCheck.merchant);
            setStoredSession({
              email: resolved.email,
              loggedInAt: new Date().toISOString(),
              userProfile: resolved,
            });
            setMerchant(resolved);
            setIsAuthenticated(true);
            setShowLanding(false);
            setActiveTab('dashboard');
            setIsAuthChecking(false);
            return;
          }
        } catch (err) {
          console.warn('[App] Server session check error:', err);
        }

        // Supabase session check fallback
        if (supabase) {
          try {
            const { data } = await supabase.auth.getSession();
            if (data?.session?.user && isMounted) {
              setIsAuthenticated(true);
              setShowLanding(false);
              setActiveTab('dashboard');
              setIsAuthChecking(false);
              void fetchMerchantProfile(data.session.user.id, data.session.user.email);
              return;
            }
          } catch (err) {
            console.warn('[App] Supabase session check error:', err);
          }
        }

        // Only after all validation options are exhausted, redirect unauthenticated users
        if (isMounted) {
          setIsAuthenticated(false);
          setShowLanding(true);
          window.history.replaceState({}, '', '/');
          setCurrentPath('/');
          setIsAuthChecking(false);
        }
      } else {
        setIsAuthChecking(false);
      }
    };

    void checkAuthAndRoute();

    return () => {
      isMounted = false;
    };
  }, []);

  const sanitizeMerchantProfile = (raw: any): MerchantProfile => {
    return resolveMerchantSubscription(raw);
  };

  const [merchant, setMerchant] = useState<MerchantProfile>(() => {
    try {
      const savedSession = getStoredSession();
      if (savedSession?.userProfile) return resolveMerchantSubscription(savedSession.userProfile);
    } catch (e) {
      console.error(e);
    }
    return resolveMerchantSubscription(initialMerchant);
  });
  const [authLoading, setAuthLoading] = useState(true);

  // Supabase Auth listener
  React.useEffect(() => {
    if (!supabase) {
      setAuthLoading(false);
      return;
    }

    supabase.auth.getSession().then(({ data: { session } }) => {
      if (session?.user) {
        setIsAuthenticated(true);
        fetchMerchantProfile(session.user.id, session.user.email);
      } else {
        setAuthLoading(false);
      }
    });

    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      if (session?.user) {
        setIsAuthenticated(true);
        fetchMerchantProfile(session.user.id, session.user.email);
      } else {
        setAuthLoading(false);
      }
    });

    return () => subscription.unsubscribe();
  }, []);

  const fetchMerchantProfile = async (userId: string, userEmail?: string) => {
    try {
      let resolved: MerchantProfile | null = null;

      if (userEmail) {
        try {
          const res = await fetch(`/api/stores/check/${encodeURIComponent(userEmail)}`);
          const data = await res.json().catch(() => null);
          if (data?.merchant) {
            resolved = resolveMerchantSubscription(data.merchant);
          }
        } catch (e) {
          console.warn('[App] MongoDB store check notice:', e);
        }
      }

      if (!resolved && (userId || userEmail)) {
        resolved = await fetchMerchantSubscriptionFromSupabase({ userId, email: userEmail });
      }

      if (resolved) {
        const slug = resolved.storeSlug || (resolved.storeName ? resolved.storeName.toLowerCase().replace(/[^a-z0-9]/g, '') : 'store');
        setMerchant(resolved);

        if (slug && (window.location.pathname === '/' || window.location.pathname.startsWith('/dashboard'))) {
          window.history.replaceState({}, '', `/dashboard/${slug}`);
          setCurrentPath(`/dashboard/${slug}`);
        }
      }
    } catch (e) {
      console.error('Error fetching merchant profile:', e);
    } finally {
      setAuthLoading(false);
    }
  };

  // ── MongoDB-authoritative subscription status ──────────────────────────────
  //
  // `merchant.subscriptionPlan` is a LOCAL profile field and can be stale: a
  // store whose admin approval was written to MongoDB may still carry
  // `free_trial` in localStorage/its Supabase mirror, which made the app shell
  // render the trial countdown on top of an already-ACTIVE paid plan.
  //
  // `/api/subscription/status` resolves `subscription_status` from every spelling
  // an admin write may have used (see lib/serverApp.ts), so it is the ONE value
  // we branch on here. Until it answers we keep it `null` and fall back to the
  // local profile, so a first paint never flashes the trial bar incorrectly.
  const [dbSubscriptionStatus, setDbSubscriptionStatus] = useState<string | null>(null);
  const [dbSubscriptionSnapshot, setDbSubscriptionSnapshot] = useState<SubscriptionStatusSnapshot | null>(null);

  // Prime the shared cache from the local profile BEFORE subscribing, so a store
  // that is already on a paid plan paints "Pro" on the very first frame. Without
  // this the shell renders one locked frame, then flips to unlocked a moment
  // later — the "UNLOCKED" badge flicker.
  useMemo(() => {
    primeSubscriptionStatus(merchant?.email, merchant?.storeSlug || merchant?.storeName, merchant);
  }, [merchant?.subscriptionPlan, merchant?.subscription_status]);

  React.useEffect(() => {
    const email = (merchant?.email || '').trim();
    const slug = (merchant?.storeSlug || merchant?.storeName || '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '');
    if (!email && !slug) return;

    // ONE shared subscription per identity. The cache dedupes the request,
    // serves the primed/cached value synchronously (no locked first frame) and
    // owns a single background timer instead of a per-component `setInterval`.
    return subscribeToSubscriptionStatus(email, slug, (snapshot) => {
      setDbSubscriptionSnapshot(snapshot);
      if (snapshot.status) setDbSubscriptionStatus(snapshot.status);
    });
  }, [merchant?.email, merchant?.storeSlug, merchant?.storeName]);

  // Trial & Subscription Logic
  //
  // `isPaidPlan` is the single source of truth for "this store is on a paid
  // plan", and it consults the DB status FIRST. Any one of these is sufficient:
  //   1. MongoDB `subscription_status === 'ACTIVE'` (what an admin approval writes).
  //   2. A paid plan id on the resolved merchant profile.
  const dbReportsActive = (dbSubscriptionStatus || '').toUpperCase() === 'ACTIVE';
  const localPlanId = merchant?.subscriptionPlan;
  const hasPaidPlanId = !!localPlanId && localPlanId !== 'free_trial' && localPlanId !== 'trial';
  const isPaidPlan = dbReportsActive || hasPaidPlanId;
  // Premium theme-editor unlock: any paid tier counts, and Pro/Growth is
  // explicit — a `growth_plan`/`pro`/`enterprise` id (current or legacy) or an
  // ACTIVE subscription snapshot unlocks even when the local plan id is stale.
  const snapshotPlanId = String(dbSubscriptionSnapshot?.planId || '').trim().toLowerCase();
  const snapshotActive = (dbSubscriptionSnapshot?.status || '').toUpperCase() === 'ACTIVE';
  const planIdLooksProOrGrowth = (id?: string | null): boolean => {
    const v = String(id || '').trim().toLowerCase();
    return ['growth_plan', 'growth', 'pro', 'pro_6m', 'enterprise', 'enterprise_12m'].includes(v);
  };
  const isPremiumPlan = isPremiumPlanOverride !== null
    ? isPremiumPlanOverride
    : (planIdLooksProOrGrowth(localPlanId) || planIdLooksProOrGrowth(snapshotPlanId) || isPaidPlan || (snapshotActive && snapshotPlanId !== ''));
  const trialEndsAtDate = merchant?.trialEndsAt ? new Date(merchant.trialEndsAt) : null;
  const now = new Date();
  const trialDaysRemaining = trialEndsAtDate
    ? Math.max(0, Math.ceil((trialEndsAtDate.getTime() - now.getTime()) / (1000 * 60 * 60 * 24)))
    : (merchant?.trialDaysRemaining ?? 0);
  const isTrialExpired = !isPaidPlan && trialDaysRemaining <= 0;
  // Shown ONLY for a strict trial account: no DB-confirmed ACTIVE plan and no
  // paid plan id. Never alongside an active paid plan.
  const isTrialActive = !isPaidPlan && trialDaysRemaining > 0;

  // ── HARD SUBSCRIPTION LOCK ──────────────────────────────────────────────
  // Single shared rule (src/utils/subscriptionLock.ts): suspension, a definite
  // past expiry on ANY plan, or an admin-written 'expired' status. This gate
  // UNMOUNTS the dashboard entirely (early return below) so there is no
  // scrollable/clickable DOM underneath the overlay and no bypass: nothing
  // re-enables access until the record is renewed by an admin action.
  //
  // `manuallyUnlockedRef` deliberately does not exist — a "dismiss" affordance
  const subscriptionLock = resolveSubscriptionLock(merchant as any, now.getTime());
  const isHardLocked = subscriptionLock.isLocked;
  // Note: `isTrialExpired` (trial arithmetic on a client-computed day count) is
  // intentionally NOT part of the hard gate. A trial with an UNSET ends-at date
  // yields 0 days remaining on a freshly-created store, which would lock brand
  // new merchants out. Definite past dates are handled by the shared rule.

  // ── REFRESH SUBSCRIPTION STATE FROM THE SERVER ─────────────────────────
  // WHY: `validateSessionWithServer()` ran exactly ONCE, during route
  // resolution. After the Super Admin approved a payment (extending expiry to
  // 2026-12-17) the merchant's already-open dashboard kept the OLD merchant
  // object in memory, so the hard-lock gate kept rendering "Subscription
  // Expired" until a full reload. This re-reads the authoritative record from
  // the API — the session payload is re-evaluated server-side on every call
  // (GET /api/auth/session → authenticateMerchant), never trusted from cache.
  const refreshSubscriptionState = React.useCallback(async () => {
    try {
      const serverCheck = await validateSessionWithServer();
      if (serverCheck?.merchant) {
        const resolved = resolveMerchantSubscription(serverCheck.merchant);
        setMerchant(resolved);
        // Keep the stored session in step so the next cold load agrees.
        try {
          setStoredSession({
            email: resolved.email,
            loggedInAt: new Date().toISOString(),
            userProfile: resolved,
          });
        } catch {}
        return true;
      }
    } catch (err) {
      console.warn('[App] Subscription revalidation warning:', err);
    }
    return false;
  }, []);

  // Auto-revalidate when the merchant comes BACK to the tab/window. This is
  // the "click Open Dashboard / switch back after paying" path: approval is
  // reflected without requiring a hard refresh. Skipped while unauthenticated.
  React.useEffect(() => {
    if (!isAuthenticated) return;
    const onFocus = () => { void refreshSubscriptionState(); };
    const onVisible = () => {
      if (document.visibilityState === 'visible') void refreshSubscriptionState();
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [isAuthenticated, refreshSubscriptionState]);

  const prevSlugRef = React.useRef<string>(merchant?.storeSlug || '');
  // Stable identity key for the data-load effect. We only want to re-fetch when
  // the PERMANENT store identity changes — NOT when `setMerchant`/`setProducts`
  // (called inside this very effect) mutate the merchant object. Without this
  // guard, the effect re-runs on every state update it triggers, producing the
  // 300+ request infinite fetch loop.
  const storeIdentityKey = React.useRef<string>('');
  // Identity of the store whose order count is currently rendered by the
  // sidebar badge / dashboard widgets. Used to drop back to the loading
  // placeholder when the merchant actually switches stores (see the hydration
  // gate inside the data-load effect below).
  const lastOrdersStoreKeyRef = React.useRef<string>('');
  // The store identity whose ORDERS have actually been loaded (not merely
  // requested). Lets a skipped effect pass release the "Loading your orders…"
  // gate instead of leaving it armed forever.
  const lastOrdersLoadedKeyRef = React.useRef<string>('');
  // Exactly the identities `GET /api/orders` is keyed on — NOT `activeTab`.
  const ordersIdentityKey = [merchant?.id, merchant?.storeCode, merchant?.store_code, merchant?.storeSlug, (merchant as any)?.store_slug].join('|');
  const pendingIdentity = [
    merchant?.id,
    (merchant as any)?._id,
    merchant?.storeCode,
    merchant?.storeSlug,
    (merchant as any)?.ownerId,
    (merchant as any)?.owner_id,
    (merchant as any)?.vendorId,
    (merchant as any)?.vendor_id,
    activeTab,
  ].join('|');

  // Fetch data from DB on mount, storeSlug change, or tab switch.
  // Data loads are keyed on the PERMANENT store identity (UUID / store_code);
  // the slug is only a fallback, so renaming a store never breaks lookups.
  React.useEffect(() => {
    /*
     * THE HYDRATION GATE IS RELEASED ON EVERY EXIT PATH.
     *
     * `setOrdersHydrated(false)` used to run only further down, so on the very
     * first pass — where the skip-guard below returns immediately — nothing was
     * armed, and a later short-circuit could leave `OrdersView` on "Loading your
     * orders…" with no request in flight. The skip branch now releases the gate
     * whenever the current identity has already been loaded.
     */
    // Skip re-run if the permanent identity + active tab haven't changed.
    // This breaks the loop: setMerchant()/setProducts() inside this effect
    // change `merchant`, but the identity key stays the same.
    if (storeIdentityKey.current === pendingIdentity) {
      /*
       * The data for this identity was already loaded once. A RE-RUN that is
       * skipped must still release the loader — otherwise a merchant who lands
       * on the Orders tab after a skipped pass waits forever.
       */
      if (lastOrdersLoadedKeyRef.current === ordersIdentityKey) setOrdersHydrated(true);
      return;
    }
    storeIdentityKey.current = pendingIdentity;

    const merchantId = merchant?.id || merchant?.storeCode || merchant?.store_code || merchant?.storeSlug || 'default';
    /*
     * THE SLUG IS RESOLVED, NEVER GUESSED.
     *
     * `merchant?.storeSlug || merchant?.id || 'default'` turned a profile whose
     * slug lived only on the snake_case key (`store_slug`) into `storeSlug =
     * undefined`, then into `'default'`. Every request below was then keyed on
     * `store_slug=default`, the server answered `[]`, and the dashboard cleared
     * the categories and showed an empty products/orders table.
     *
     * Order of preference: the profile (either spelling) → the persisted auth
     * session → the permanent id. An unusable value (`''`, `default`) is treated
     * as absent, and no request is keyed on it at all.
     */
    const storeSlug =
      usableStoreSlug(merchant?.storeSlug || merchant?.store_slug) ||
      usableStoreSlug(readSessionStoreSlug()) ||
      usableStoreSlug(merchant?.id) ||
      '';
    let isMounted = true;
    // The canonical slug the server resolved for THIS profile (see the product
    // load below). "" until then — the mirror is only asked for a real slug.
    let productsFallbackSlug = '';

    // ── Orders hydration gate ─────────────────────────────────────────────
    // When the PERMANENT store identity changes (new login / merchant id
    // swap) the count currently shown belongs to another store, so fall back
    // to the loading placeholder until the fresh /api/orders response lands.
    // Tab switches share the same identity and must NOT re-flash it.
    const ordersStoreKey = [merchant?.id, merchant?.storeCode, merchant?.storeSlug].join('|');
    if (lastOrdersStoreKeyRef.current && lastOrdersStoreKeyRef.current !== ordersStoreKey) {
      setOrdersHydrated(false);
    }
    lastOrdersStoreKeyRef.current = ordersStoreKey;

    // Safe helper to fetch JSON. `cache: 'no-store'` mirrors the API's own
    // no-store response headers (force-dynamic equivalent): the dashboard must
    // always read fresh database rows — a cached empty `/api/orders` answer is
    // what made orders disappear on reload.
    const safeFetch = async (url: string) => {
      try {
        const res = await fetch(url, { cache: 'no-store' });
        if (!res.ok) return null;
        const contentType = res.headers.get('content-type') || '';
        if (contentType && !contentType.includes('application/json')) {
          return null;
        }
        const text = await res.text();
        if (!text) return null;
        const trimmed = text.trim();
        if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
          return JSON.parse(trimmed);
        }
        return null;
      } catch (err) {
        return null;
      }
    };

    // Products
    //
    // Ask with every identity the profile carries, INCLUDING the canonical slug
    // from the server. `merchant.storeSlug` can be an email-derived placeholder
    // (`email.split('@')[0]`, e.g. "mmalamin9912") while the catalogue rows are
    // stored under the store's real slug ("mystore"). Sending the slug first and
    // falling back through the other identifiers is what makes existing products
    // load again.
    const routeSegments = typeof window !== 'undefined' ? window.location.pathname.split('/').filter(Boolean) : [];
    const dashIdx = routeSegments.indexOf('dashboard');
    const dashboardRouteSlug = dashIdx >= 0 ? usableStoreSlug(routeSegments[dashIdx + 1]) : null;

    const productQuery = new URLSearchParams();
    productQuery.set('include_drafts', '1');
    if (storeSlug) productQuery.set('store_slug', storeSlug);
    for (const value of [
      dashboardRouteSlug,
      merchant?.storeSlug,
      merchant?.store_slug,
      merchant?.storeCode,
      merchant?.store_code,
      merchantId,
      (merchant as any)?._id,
      (merchant as any)?.storeId,
      (merchant as any)?.store_id,
    ]) {
      const ref = String(value ?? '').trim();
      if (ref && ref.toLowerCase() !== 'default' && !productQuery.getAll('store_slug').includes(ref)) {
        productQuery.append('store_slug', ref);
      }
    }
    for (const idVal of [merchant?.id, (merchant as any)?._id, (merchant as any)?.storeId, (merchant as any)?.store_id]) {
      const ref = String(idVal ?? '').trim();
      if (ref && ref.toLowerCase() !== 'default' && !productQuery.getAll('store_id').includes(ref)) {
        productQuery.append('store_id', ref);
      }
    }
    for (const vVal of [(merchant as any)?.vendorId, (merchant as any)?.vendor_id]) {
      const ref = String(vVal ?? '').trim();
      if (ref && ref.toLowerCase() !== 'default' && !productQuery.getAll('vendor_id').includes(ref)) {
        productQuery.append('vendor_id', ref);
      }
    }
    for (const oVal of [(merchant as any)?.ownerId, (merchant as any)?.owner_id, (merchant as any)?.userId, (merchant as any)?.user_id]) {
      const ref = String(oVal ?? '').trim();
      if (ref && ref.toLowerCase() !== 'default' && !productQuery.getAll('owner_id').includes(ref)) {
        productQuery.append('owner_id', ref);
      }
    }
    const merchantEmail = String(merchant?.email || (merchant as any)?.merchant_email || '').trim().toLowerCase();
    if (merchantEmail && merchantEmail.includes('@')) {
      productQuery.set('email', merchantEmail);
    }
    const loadAppProducts = async () => {
      const { mapApiProduct } = await import('./utils/catalogPayload');
      let fallbackSlug = (productsFallbackSlug || dashboardRouteSlug || storeSlug || '').trim();
      try {
        const res = await fetch(`/api/products?${productQuery.toString()}`, { cache: 'no-store' });
        const contentType = res.headers.get('content-type') || '';
        const isDegraded = res.headers.get('X-Products-Degraded') === 'true';
        if (res.ok && !isDegraded && (!contentType || contentType.includes('application/json'))) {
          const data = await res.json().catch(() => null);
          if (isMounted && Array.isArray(data) && data.length > 0) {
            setProducts(data.map((p: any) => mapApiProduct(p)));
            return;
          }
          if (isMounted && Array.isArray(data) && data.length === 0) {
            const resolvedSlug: any = await safeFetch(`/api/products?resolve=1&${productQuery.toString()}`);
            const canonical = String(resolvedSlug?.storeSlug || '').trim();
            if (canonical && canonical !== 'bd') {
              productsFallbackSlug = canonical;
              fallbackSlug = canonical;
            }
            // Do NOT wipe already-loaded products when the API answers empty;
            // fall through to secondary endpoints to check for mirror/storefront rows.
          }
        } else {
          console.warn(`[App] /api/products answered ${res.status} (${contentType || 'no content-type'}, degraded=${isDegraded}) — keeping existing products and trying fallback`);
        }
      } catch (err) {
        console.warn('[App] Product load warning:', err);
      }

      if (fallbackSlug && isMounted) {
        const bySlug = await safeFetch(`/api/products-by-slug/${encodeURIComponent(fallbackSlug)}`);
        if (isMounted && Array.isArray(bySlug) && bySlug.length > 0) {
          setProducts(bySlug.map((p: any) => mapApiProduct(p)));
          return;
        }
        const sf = await safeFetch(`/api/storefront/${encodeURIComponent(fallbackSlug)}`);
        if (isMounted && Array.isArray(sf?.products) && sf.products.length > 0) {
          setProducts(sf.products.map((p: any) => mapApiProduct(p)));
        }
      }
    };
    loadAppProducts();

    // Merchant Settings & Profile by storeSlug
    //
    // The path form (`/api/stores/slug/<slug>`) resolves through a
    // cross-provider lookup that asks Supabase BEFORE MongoDB, so every dashboard
    // load waited on that round-trip before falling back. The query-string form
    // below answers from the backend's own store cache without the detour, and
    // the envelope (`{ ok, store_slug, merchant }`) is identical.
    if (storeSlug) {
      safeFetch(`/api/stores/by-slug?slug=${encodeURIComponent(storeSlug)}`).then(res => {
        // The route answers `{ ok, store_slug, merchant }` — the envelope is NOT
        // the store record. Spreading it used to pollute the profile with
        // `ok`/`store_slug`/`merchant` keys and left `themeConfig` on the stale
        // local copy, so gallery items freshly saved to MongoDB never reached
        // the theme editor on reload. Unwrap the real record and accept either
        // theme-config spelling the DB returns.
        const dbMerchant: any = res?.merchant || null;
        if (isMounted && dbMerchant) {
          setMerchant(prev => {
            /*
             * THE DB ROW DECIDES EVERYTHING EXCEPT THE SLUG IT DOES NOT CARRY.
             *
             * `...dbMerchant` can set `merchant.storeSlug` to `undefined` when the
             * record only has the snake_case key (`store_slug`), and a record with
             * NEITHER key used to leave the whole profile without a slug. Either
             * way `storeSlug` — the value every data fetch is keyed on — was lost,
             * which is how the dashboard ended up asking for `store_slug=default`.
             *
             * The slug is therefore resolved from the DB record (both spellings),
             * then the profile already in state, then the store this effect was
             * keyed on, then the persisted session — and always written back on
             * BOTH spellings so neither the camelCase nor the snake_case reader
             * can see a hole again.
             */
            const resolvedSlug =
              usableStoreSlug(dbMerchant.storeSlug) ||
              usableStoreSlug(dbMerchant.store_slug) ||
              usableStoreSlug(prev?.storeSlug) ||
              usableStoreSlug(prev?.store_slug) ||
              usableStoreSlug(storeSlug) ||
              usableStoreSlug(readSessionStoreSlug()) ||
              '';
            const nextThemeConfig =
              dbMerchant.themeConfig || dbMerchant.theme_config || prev?.themeConfig;
            return {
              ...prev,
              ...dbMerchant,
              ...(resolvedSlug ? { storeSlug: resolvedSlug, store_slug: resolvedSlug } : {}),
              themeConfig: nextThemeConfig,
              theme_config: nextThemeConfig,
            };
          });
        }
      });
    }

    // Categories — only update merchant state when categories actually
    // changed, otherwise setMerchant re-triggers the auto-sync effect.
    //
    // Every identity is tried, canonical slug FIRST: a profile whose `storeSlug`
    // is only the email local part ("mmalamin9912") would otherwise filter for
    // categories under a slug no row carries, while they are stored under the
    // store's real slug ("mystore"). The server also resolves the ref, but
    // asking with the right value here avoids a needless empty first pass.
    const categoryRefs = Array.from(new Set(
      [storeSlug, merchant?.storeSlug, merchant?.store_slug, merchant?.storeCode, merchant?.store_code, merchantId]
        .map((v) => String(v ?? '').trim())
        .filter((v) => v && v.toLowerCase() !== 'default'),
    ));
    const loadCategories = async () => {
      /*
       * NOTHING TO ASK WITH → NOTHING IS ASKED.
       *
       * The previous code fell through to `store_slug=default`. The server treats
       * that as a real (empty) store, so the response was `[]`, the categories
       * list stayed empty and the dashboard looked cleared. With no usable ref
       * the loop below simply does not run and the last known list is kept.
       */
      let cats: any[] | null = null;
      for (const ref of categoryRefs) {
        const catsRes = await safeFetch(`/api/categories?store_slug=${encodeURIComponent(ref)}`);
        const next = Array.isArray(catsRes) ? catsRes : (Array.isArray(catsRes?.categories) ? catsRes.categories : null);
        if (Array.isArray(next) && next.length > 0) { cats = next; break; }
        if (cats === null) cats = next;
      }
      if (!Array.isArray(cats) || cats.length === 0) {
        for (const ref of categoryRefs) {
          const bySlug = await safeFetch(`/api/categories-by-slug/${encodeURIComponent(ref)}`);
          const next = Array.isArray(bySlug) ? bySlug : (Array.isArray(bySlug?.categories) ? bySlug.categories : []);
          if (Array.isArray(next) && next.length > 0) { cats = next; break; }
        }
      }
      if (isMounted && Array.isArray(cats) && cats.length > 0) {
        setMerchant(prevState => {
          const existing = prevState?.themeConfig?.categoriesList;
          // Avoid a no-op state update (same reference / same length) that would
          // retrigger downstream effects and the auto-sync loop.
          if (Array.isArray(existing) && existing.length === cats.length) return prevState;
          return {
            ...prevState,
            themeConfig: {
              ...(prevState.themeConfig || {}),
              categoriesList: cats
            }
          };
        });
      }
    };
    if (categoryRefs.length > 0) loadCategories();

    // Customers
    safeFetch(`/api/customers/${merchantId}`).then(data => {
      if (isMounted && Array.isArray(data) && data.length > 0) {
        setCustomers(data);
      }
    });

    // Orders — query via the flexible collection endpoint so the server can
    // match on store_id OR store_slug OR merchant_id. Passing BOTH the merchant
    // id and the slug means a checkout that only knew the slug is still found.
    const ordersQuery = new URLSearchParams();
    // Emit EVERY identity the profile carries. The server treats them as an
    // `$or`, so this can only broaden the match. The initial load previously
    // sent only `merchant_id` + `store_slug` while `OrdersView`'s poll (below)
    // sent a different pair — a profile whose orders were written against the
    // store CODE resolved on one path and not the other, so the table rendered
    // rows and then the poll replaced them with `[]` ("orders disappear").
    const identityRefs = new Set(
      [merchant?.id, merchant?.storeCode, merchant?.store_code, storeSlug, merchant?.storeSlug, merchantId]
        .map((v) => String(v ?? '').trim())
        // `default` / empty are placeholders, not store identities: sending them
        // only widens the query with a slug no order was ever written under.
        .filter((v) => v && v.toLowerCase() !== 'default')
    );
    for (const value of identityRefs) {
      ordersQuery.append('storeRef', value);
      ordersQuery.append('store_slug', value);
      ordersQuery.append('merchant_id', value);
    }
    fetch(`/api/orders${ordersQuery.toString() ? `?${ordersQuery.toString()}` : ''}`, { cache: 'no-store' })
      .then(async (firstRes) => {
        let res = firstRes;
        if (!isMounted) return;
        if (!res.ok) {
          /*
           * A FAILED READ IS RETRIED ONCE, AUTOMATICALLY.
           *
           * A transient 500 (server connection blip, cold start) used to leave
           * the table empty until the merchant pressed Refresh. One quick retry
           * rides out a blip; a real outage still settles the gate below so the
           * page is never stuck on "Loading your orders…".
           *
           * The wait is short on purpose: a 1.2s sleep before the retry added a
           * full extra second to every cold start on top of the server's own
           * work, and the request is already `no-store`, so there is nothing to
           * wait for.
           */
          console.warn(`[App] orders fetch returned ${res.status} — retrying once`);
          await new Promise((resolve) => setTimeout(resolve, 250));
          if (!isMounted) return;
          const retry = await fetch(
            `/api/orders${ordersQuery.toString() ? `?${ordersQuery.toString()}` : ''}`,
            { cache: 'no-store' },
          ).catch(() => null);
          if (!isMounted) return;
          // Still failing (or the server answers non-OK): fall through to the
          // hydration gate in `finally` so the loader always stops.
          if (!retry || !retry.ok) return;
          res = retry;
        }
        const body = await res.json().catch(() => null);
        if (!isMounted) return;
        /*
         * A NON-ARRAY BODY IS STILL A COMPLETED REQUEST.
         *
         * `if (!Array.isArray(data)) return;` previously fell straight to
         * `finally` — fine — but the raw-body case is what produced "Loading
         * your orders…" with a valid payload behind it when an older deploy
         * answered `{ ok, orders: [...] }`. Accept the envelope as well.
         */
        const rows = Array.isArray(body)
          ? body
          : (Array.isArray((body as any)?.orders) ? (body as any).orders : null);
        if (!rows) {
          console.warn('[App] orders response was not a list — keeping the current orders');
          return;
        }
        const data = rows;
        /*
         * ── DEGRADED RESPONSES ARE REJECTED; GENUINE EMPTIES ARE ACCEPTED ──
         *
         * The old guard ALSO rejected a legitimate empty list whenever the
         * headers were absent (older deploy, proxy stripping them, a 200 from
         * the cache tier), so a store that really had zero matching orders
         * kept rendering the previous list forever. The signal that actually
         * matters is the server's explicit degraded flag — a Mongo read failure
         * sets `X-Orders-Degraded: true`. Without that flag the array IS the
         * store's current truth, empty or not.
         */
        if (res.headers.get('X-Orders-Degraded') === 'true') {
          console.warn('[App] orders response was degraded — keeping the current list');
          /*
           * SETTLE THE HYDRATION GATE HERE TOO.
           *
           * Returning without touching `ordersHydrated` left the gate armed. A
           * degraded answer (Mongo unreachable on this instance) therefore pinned
           * the Orders page on "Loading your orders…" FOREVER, and hid the whole
           * toolbar/table even when the list was already loaded. The degraded
           * response only means "do not replace the current rows" — it is still
           * a completed request, so the loader must stop.
           */
          setOrdersHydrated(true);
          return;
        }
        // API rows are raw Mongo documents (total_price / created_at / items as
        // a JSON string). Normalize them into the UI `Order` shape so the
        // dashboard never renders `.toLocaleString()` on an undefined field.
        const normalized = normalizeOrders(data);
        const uniqueOrders = Array.from(new Map(normalized.map(item => [item.id, item])).values());
        setOrders(prev =>
          // Keep the previous array identity when nothing changed — the
          // keep-previous-data behaviour that stops tab switches from
          // re-rendering (and flickering) the whole table.
          JSON.stringify(prev) === JSON.stringify(uniqueOrders) ? prev : uniqueOrders
        );
      })
      .finally(() => {
        // Settle the hydration gate even when the request failed: an endless
        // pulsing placeholder would be worse than showing the last known /
        // cached count on a network error. A SUPERSEDED effect must not settle
        // it though — the newer request owns the gate.
        if (isMounted) {
          // Remember that THIS identity is no longer waiting, so a later skipped
          // effect pass can release the gate instead of re-arming it.
          lastOrdersLoadedKeyRef.current = ordersIdentityKey;
          setOrdersHydrated(true);
        }
      });

    return () => {
      isMounted = false;
    };
    // NOTE: keyed on the ORDER-RELEVANT identity only, not `pendingIdentity`.
    // `pendingIdentity` embeds `activeTab`, so every tab switch tore down this
    // effect and re-fetched into a fresh closure — the list visibly reset, then
    // repopulated, which read as "orders randomly disappearing". The identity
    // fields below are exactly what the orders query depends on.
    //
    // `store_slug` is included because a profile can carry the real slug on the
    // snake_case key ONLY; without it the first hydration would never resolve the
    // store and every request would be keyed on `default` again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    merchant?.id,
    (merchant as any)?._id,
    merchant?.storeCode,
    merchant?.store_code,
    merchant?.storeSlug,
    (merchant as any)?.store_slug,
    (merchant as any)?.ownerId,
    (merchant as any)?.owner_id,
    (merchant as any)?.vendorId,
    (merchant as any)?.vendor_id,
  ]);

  // Auto-sync merchant settings and categories to Supabase on change.
  // Skip the very first run (initial hydration) and only sync when a field we
  // actually persist has changed — otherwise every setMerchant() (including the
  // categories/realtime loads above) fires a POST and re-triggers the loop.
  const merchantSyncRef = React.useRef<boolean>(false);
  const lastSyncedMerchantRef = React.useRef<string>('');
  React.useEffect(() => {
    if (!merchant || !merchant.storeSlug) return;
    // Skip initial mount; only sync on subsequent real edits.
    if (!merchantSyncRef.current) {
      merchantSyncRef.current = true;
      lastSyncedMerchantRef.current = JSON.stringify(merchant);
      return;
    }
    // Compare serialized merchant state to detect actual changes vs hydration updates.
    // The store fetch hydration (setMerchant from /api/stores/by-slug) and category
    // loading both create new merchant objects — without this guard they'd trigger
    // a POST loop on every dashboard load.
    const merchantJson = JSON.stringify(merchant);
    if (merchantJson === lastSyncedMerchantRef.current) return;
    lastSyncedMerchantRef.current = merchantJson;
    const timer = setTimeout(() => {
      // Skip while a 503 backoff is active, and trim oversized fields before
      // sending. `postStoreUpdate` never retries on its own, so a 503 cannot
      // turn into a save loop.
      if (isStoreUpdateCoolingDown()) return;
      void postStoreUpdate(merchant).then((result) => {
        if (!result.ok && !result.skipped) {
          console.warn('Merchant auto-sync warning:', result.error || result.status);
        }
      });
    }, 1200);
    return () => clearTimeout(timer);
  }, [merchant]);

  // Realtime Supabase Subscription Listener & Live Status Sync
  React.useEffect(() => {
    if (!merchant) return;

    // The MongoDB-backed subscription cache owns the session status read.
    // Do not repeat a profile/subscription fetch here; this effect is only
    // responsible for explicit plan updates via API.
    // Realtime Supabase channels removed — use simple fetch-on-load instead.
  }, [merchant?.email, merchant?.storeSlug, merchant?.id]);

  const [bankAccounts, setBankAccounts] = useState<BankAccount[]>(initialBankAccounts);

  const [mobileBanking, setMobileBanking] = useState<MobileBankingConfig[]>(initialMobileBanking);

  const [codConfig, setCodConfig] = useState<CodConfig>(initialCodConfig);

  /**
   * Rehydrate the delivery-rate config from the DATABASE on every mount.
   *
   * `codConfig` used to be populated ONLY by `handleLoginSuccess`. A merchant
   * who reloaded the dashboard, or returned with a restored session (the normal
   * case), got the empty `initialCodConfig` for the whole visit — so the product
   * form's "STORE DELIVERY RATES (INHERITED)" showed nothing even though the
   * rates were saved, and the product form gate claimed the store was not
   * configured. The DB is authoritative: read it once per store slug.
   */
  React.useEffect(() => {
    const slug = String(merchant?.storeSlug || '').split(':')[0].trim();
    if (!slug || !isAuthenticated) return;
    let cancelled = false;
    (async () => {
      try {
        const shipping = await loadShippingConfig(slug);
        if (cancelled) return;
        if (shipping && hasDeliveryConfigured(shipping as unknown as CodConfig)) {
          // Remember what the database holds so the product gate stays satisfied
          // even when a later fetch is slow or unavailable.
          saveDeliveryConfigSnapshot(slug, shipping as unknown as CodConfig);
        }
        if (!shipping) {
          // The fetch failed (offline / cold server). Rehydrate from the last
          // SAVED copy instead of leaving the empty initial config, which
          // re-triggered "Store Delivery Settings Required" after a reload.
          const saved = readDeliveryConfigSnapshot(slug);
          if (saved) setCodConfig((prev) => ({ ...saved, ...prev }));
          return;
        }
        setCodConfig((prev) => ({
          ...prev,
          isEnabled: shipping.isEnabled !== false,
          insideDhakaFee: shipping.insideDhakaFee ?? prev.insideDhakaFee,
          outsideDhakaFee: shipping.outsideDhakaFee ?? prev.outsideDhakaFee,
          subDhakaFee: shipping.subDhakaFee ?? prev.subDhakaFee,
          subDhakaAreas: Array.isArray(shipping.subDhakaAreas)
            ? shipping.subDhakaAreas
            : prev.subDhakaAreas,
          freeShippingThreshold: shipping.freeShippingThreshold ?? prev.freeShippingThreshold,
          maxOrderLimit: shipping.maxOrderLimit ?? prev.maxOrderLimit,
          requestAdvanceDeliveryCharge: shipping.requestAdvanceDeliveryCharge === true,
          advanceDeliveryChargeAmount: shipping.advanceDeliveryChargeAmount ?? prev.advanceDeliveryChargeAmount,
          baseCity: shipping.baseCity || prev.baseCity || '',
          notes: shipping.notes ?? prev.notes ?? '',
        }));
      } catch (err) {
        console.warn('[App] delivery config rehydrate skipped:', err);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [merchant?.storeSlug, isAuthenticated]);

  const [gatewayConfig, setGatewayConfig] = useState<PaymentGatewayConfig>(initialPaymentGateway);

  const [couriers, setCouriers] = useState<CourierService[]>(initialCouriers);
  const [products, setProducts] = useState<Product[]>([]);

  const [customers, setCustomers] = useState<Customer[]>([]);

  // Orders are MongoDB-authoritative. Keep them in memory only; the API load
  // below hydrates this state after authentication and on store changes.
  const [orders, setOrders] = useState<Order[]>([]);

  // Orders hydration gate for the sidebar badge and every order-count widget.
  //
  // Starts TRUE only when localStorage already holds ≥1 order: a returning
  // merchant sees their cached count instantly (no flash), while a fresh
  // login starts on the loading placeholder instead of a misleading `0` until
  // the first authoritative /api/orders response resolves.
  const [ordersHydrated, setOrdersHydrated] = useState<boolean>(
    () => false
  );

  const [themes, setThemes] = useState<ThemeConfig[]>(initialThemes);

  React.useEffect(() => {
    try {
      const oldSlug = prevSlugRef.current;
      const newSlug = merchant?.storeSlug || '';

      if (oldSlug !== newSlug) prevSlugRef.current = newSlug;

      // Update the main merchants index (allMerchants) by email to prevent old profile/slug from persisting
      setAllMerchants(prev => {
        // Filter out any other stale entry that might have had the old slug
        const filtered = prev.filter(m => m?.storeSlug !== oldSlug || m?.email === merchant?.email);
        const exists = merchant?.email ? filtered.some(m => m?.email === merchant.email) : false;
        const updated = exists
          ? filtered.map(m => m?.email === merchant?.email ? merchant : m)
          : (merchant ? [...filtered, merchant] : filtered);
        // Do NOT persist the full merchant list to localStorage — it caused QuotaExceededError.
        // Merchants are kept in React state (sourced from MongoDB/initialAllMerchants).
        // Persist only a lightweight index (count + last-updated) so we never bloat
        // localStorage with the full profile list.
        safeSetItem('ZID_ALL_MERCHANTS_INDEX', { lastUpdated: Date.now(), count: updated.length });
        return updated;
      });

      // Keep only the lightweight identity/token session. The full profile is
      // refreshed from MongoDB by validateSessionWithServer.
      if (merchant?.email) {
        setStoredSession({
          email: merchant.email,
          loggedInAt: new Date().toISOString(),
          userProfile: merchant,
        });
      }

      // Automatically update the storeName in any pending or historical subscription requests for this merchant
      setPendingRequests(prev => {
        const updated = prev.map(req => req?.email === merchant?.email ? { ...req, storeName: merchant?.storeName || 'My Store' } : req);
        safeSetItem('ZID_PENDING_REQUESTS', updated);
        return updated;
      });

    } catch (e) {
      console.error(e);
    }
  }, [merchant, products, themes, bankAccounts, mobileBanking, codConfig, couriers, orders, customers]);

  // Super Admin States
  const [adminPaymentConfig, setAdminPaymentConfig] = useState<AdminPaymentGatewayConfig>(() => {
    try {
      const saved = localStorage.getItem('ZID_ADMIN_PAYMENT_CONFIG');
      if (saved) return JSON.parse(saved);
    } catch (e) {
      console.error(e);
    }
    return {
      bkashNumber: '',
      bkashType: 'Personal',
      bkashActive: true,
      nagadNumber: '',
      nagadType: 'Personal',
      nagadActive: true,
      rocketNumber: '',
      rocketType: 'Personal',
      rocketActive: true,
      bankName: '',
      accountName: '',
      accountNumber: '',
      branchName: '',
      routingNumber: '',
      bankActive: true,
      qrTitle: 'Bangla QR',
      qrAccountName: '',
      qrImageUrl: '',
      qrActive: false,
      customGateways: [],
      instructions: 'Send money to our admin accounts and submit your TrxID below for instant verification.',
      enableManualVerification: true
    };
  });

  const [pendingRequests, setPendingRequests] = useState<SubscriptionRequest[]>(() => {
    try {
      const saved = localStorage.getItem('ZID_PENDING_REQUESTS');
      if (saved) return JSON.parse(saved);
    } catch (e) {
      console.error(e);
    }
    return initialPendingSubscriptions;
  });

  const [themePurchaseRequests, setThemePurchaseRequests] = useState<ThemePurchaseRequest[]>(() => {
    try {
      const saved = localStorage.getItem('ZID_THEME_PURCHASE_REQUESTS');
      if (saved) return JSON.parse(saved);
    } catch (e) {
      console.error(e);
    }
    return initialThemePurchaseRequests;
  });

  const [allMerchants, setAllMerchants] = useState<MerchantProfile[]>(() => {
    try {
      const saved = localStorage.getItem('ZID_ALL_MERCHANTS');
      if (saved) {
        const parsed: MerchantProfile[] = JSON.parse(saved);
        // Merge with initialAllMerchants to heal/seed themeConfig if missing or empty
        return parsed.map(m => {
          const initial = initialAllMerchants.find(i => i.email === m.email);
          if (initial) {
            const hasThemeConfig = m.themeConfig && Object.keys(m.themeConfig).length > 0;
            return {
              ...initial,
              ...m,
              themeConfig: hasThemeConfig ? m.themeConfig : initial.themeConfig
            };
          }
          return m;
        });
      }
    } catch (e) {
      console.error(e);
    }
    return initialAllMerchants;
  });

  // Platform Level States
  const [platformSettings, setPlatformSettings] = useState<any>(() => {
    try {
      const saved = localStorage.getItem('ZID_PLATFORM_SETTINGS');
      const parsed = saved ? JSON.parse(saved) : initialPlatformSettings;
      // A cached value may still carry the legacy placeholder support email —
      // normalise it to the official platform inbox (phone/WhatsApp untouched).
      const email = String(parsed?.supportEmail || '').trim();
      if (!email || /^support@zid\.com$/i.test(email)) {
        return { ...parsed, supportEmail: SUPPORT_EMAIL };
      }
      return parsed;
    } catch (e) {
      return initialPlatformSettings;
    }
  });

  const [platformAnnouncement, setPlatformAnnouncement] = useState<any>(() => {
    try {
      const saved = localStorage.getItem('ZID_PLATFORM_ANNOUNCEMENT');
      return saved ? JSON.parse(saved) : initialPlatformAnnouncement;
    } catch (e) {
      return initialPlatformAnnouncement;
    }
  });

  const [platformPlans, setPlatformPlans] = useState<SubscriptionPlan[]>(() => {
    try {
      const saved = localStorage.getItem('ZID_PLATFORM_PLANS');
      const parsed = saved ? JSON.parse(saved) : null;
      // Only reuse the cache when it holds the SAME plan ids as the seed.
      // A length check alone is not enough: the catalogue was rebuilt from four
      // tiers (`rise`/`growth`/…) to two (`starter_plan`/`growth_plan`), and a
      // two-entry stale cache would have passed it — painting retired plan ids
      // that no longer exist in MongoDB and letting a merchant purchase one.
      const cachedIds = Array.isArray(parsed) ? parsed.map((p: any) => String(p?.id || '')) : [];
      const seedIds = subscriptionPlans.map((p) => String(p.id));
      const sameCatalogue = cachedIds.length === seedIds.length
        && cachedIds.every((id) => seedIds.includes(id));
      if (sameCatalogue) return parsed;
      return subscriptionPlans;
    } catch (e) {
      return subscriptionPlans;
    }
  });

  const [platformThemes, setPlatformThemes] = useState<PlatformTheme[]>(() => {
    try {
      const saved = localStorage.getItem('ZID_PLATFORM_THEMES');
      return saved ? JSON.parse(saved) : initialThemes;
    } catch (e) {
      return initialThemes;
    }
  });

  // Load the Super Admin theme catalogue from the DATABASE (Supabase-first,
  // MongoDB fallback via GET /api/admin/themes) so merchant-facing and
  // storefront code reflects the platform's ACTIVE themes without a rebuild.
  // Falls back to the localStorage / initial themes when the API is unreachable.
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await fetch('/api/admin/themes', { headers: { Accept: 'application/json' }, });
        const data = await res.json().catch(() => null);
        const themes = Array.isArray(data?.themes) ? data.themes : [];
        if (active && themes.length > 0) {
          const normalized: PlatformTheme[] = themes.map((t: any): PlatformTheme => ({
            id: String(t.id || t.slug || ''),
            name: String(t.name || t.title || 'Theme'),
            category: String(t.category || 'General'),
            price: Number(t.priceBDT ?? t.price ?? 0) || 0,
            isFree: t.isFree === true || Number(t.priceBDT ?? t.price ?? 0) === 0,
            previewUrl: String(t.previewUrl || t.preview_url || ''),
            thumbnailUrl: String(t.thumbnailUrl || t.thumbnail_url || ''),
            status: (t.status === 'Hidden' ? 'Hidden' : 'Active'),
            layout: (t.layout || t.template_style || t.template || t.themeLayout) as PlatformTheme['layout'],
          }));
          setPlatformThemes(normalized);
          safeSetItem('ZID_PLATFORM_THEMES', JSON.stringify(normalized));
        }
      } catch (err: any) {
        console.warn('[App] platform themes API notice:', err?.message || err);
      }
    })();
    return () => { active = false; };
  }, []);

  /**
   * Persist the Super Admin theme catalogue to the database AND local state.
   *
   * Every theme in the list is upserted via POST /api/admin/themes (Supabase-
   * first, MongoDB fallback). Deletions are handled by the admin UI calling the
   * DELETE endpoint directly; here we simply mirror the resulting catalogue so
   * merchant-facing/storefront code sees it immediately.
   */
  const handleUpdatePlatformThemes = useCallback(async (themes: PlatformTheme[]): Promise<boolean> => {
    const previous = platformThemes;
    setPlatformThemes(themes);
    safeSetItem('ZID_PLATFORM_THEMES', JSON.stringify(themes));
    let allOk = true;
    for (const theme of themes) {
      try {
        await fetch('/api/admin/themes', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          // NOTE: `template_style` is a real Supabase column; `layout` is not,
          // so the layout is transported inside `template_style` to avoid a
          // PostgREST "unknown column" rejection. Mongo stores both keys.
          body: JSON.stringify({
            id: theme.id,
            slug: theme.id,
            name: theme.name,
            category: theme.category,
            price: theme.price,
            priceBDT: theme.price,
            isFree: theme.isFree,
            previewUrl: theme.previewUrl,
            preview_url: theme.previewUrl,
            thumbnailUrl: theme.thumbnailUrl,
            thumbnail_url: theme.thumbnailUrl,
            status: theme.status,
            template_style: theme.layout,
            template: theme.layout,
            layout: theme.layout,
          }),
        });
      } catch (err: any) {
        console.warn('[App] platform theme persist notice:', err?.message || err);
        allOk = false;
      }
    }
    if (!allOk) {
      setPlatformThemes(previous);
      safeSetItem('ZID_PLATFORM_THEMES', JSON.stringify(previous));
      return false;
    }
    return true;
  }, [platformThemes]);

  // ── Load Super Admin platform configuration from the database ────────────────
  // Payment gateways, platform settings (tax / trial / branding / AI), security
  // policy and audit logs are all persisted in Supabase (primary) + MongoDB
  // (fallback). On mount we hydrate local state from the API so every admin sees
  // the shared, dynamic configuration instead of their browser's localStorage.
  React.useEffect(() => {
    let active = true;
    (async () => {
      // 1. Composite platform document (gateways + settings + AI/automation).
      const config = await fetchPlatformConfig();
      if (active && config) {
        if (config.adminPaymentConfig && typeof config.adminPaymentConfig === 'object') {
          setAdminPaymentConfig(prev => ({ ...prev, ...config.adminPaymentConfig }));
        }
        if (config.platformSettings && typeof config.platformSettings === 'object') {
          setPlatformSettings((prev: any) => {
            const merged = { ...prev, ...config.platformSettings };
            // The official platform support inbox must always win on Seller /
            // Admin surfaces — a stale stored value (e.g. legacy support@zid.com)
            // must never shadow it. Phone / WhatsApp values are left untouched.
            const mergedEmail = String(merged.supportEmail || '').trim();
            if (!mergedEmail || /^support@zid\.com$/i.test(mergedEmail)) {
              merged.supportEmail = SUPPORT_EMAIL;
            }
            return merged;
          });
        }
        if (config.automationSettings && typeof config.automationSettings === 'object') {
          setAutomationSettings((prev: any) => ({ ...prev, ...config.automationSettings }));
        }
      }

      if (!active) return;

      // 2. Security policy document.
      const security = await fetchSecuritySettings();
      if (active && security && typeof security === 'object') {
        setPlatformSecuritySettings(prev => ({ ...prev, ...security }));
      }

      if (!active) return;

      // 3. Real-time audit logs.
      const logs = await fetchAuditLogs();
      if (active && logs.length > 0) {
        setAuditLogs(logs);
      }

      if (!active) return;

      // 4. Support & Communication: active merchant tickets. The seed data is
      // only replaced when the database actually has tickets, so a fresh project
      // still renders its demo tickets instead of an empty list.
      const tickets = await fetchSupportTickets();
      if (active && tickets.length > 0) {
        setSupportTickets(tickets);
      }

      if (!active) return;

      // 5. Mass-broadcast delivery history.
      const broadcasts = await fetchBroadcastHistory();
      if (active && broadcasts.length > 0) {
        setBroadcastHistory(broadcasts);
      }

      if (!active) return;

      // 6. Global Notice Banner (shared with every online merchant).
      const announcement = await fetchAnnouncement();
      if (active && announcement && typeof announcement === 'object') {
        setPlatformAnnouncement((prev: any) => ({ ...prev, ...announcement }));
      }

      if (!active) return;

      // 7. Admin team roster. When the database is empty we keep the seeded
      // roster (the single real System Administrator).
      const team = await fetchAdminTeam();
      if (active && team.length > 0) {
        setAdminTeam(team);
      }

      if (!active) return;

      // 8. Role→tab permission matrix.
      const roles = await fetchRolePermissions();
      if (active && roles.length > 0) {
        setRolePermissions(roles);
      }

      if (!active) return;

      // 9. Subscription-plan catalogue. This is the SINGLE source of truth for
      // both the admin configurator and the merchant selection modal, served by
      // the dual-database `/api/subscriptions` endpoint (Supabase → MongoDB).
      // When both stores are empty we auto-seed the default catalogue so the
      // merchant modal always has live, editable plans.
      let dbPlans = await fetchPlans();
      if (dbPlans.length === 0) {
        // Server-side auto-init (creates the collection/table defaults).
        await ensurePlansSeeded();
        dbPlans = await fetchPlans();
      }
      if (active) {
        if (dbPlans.length > 0) {
          setPlatformPlans(dbPlans.filter(p => p.isActive !== false));
        } else {
          // Last-resort local seed (offline / no backend).
          for (const plan of subscriptionPlans) void savePlan(plan);
        }
      }
    })();
    return () => { active = false; };
  }, []);

  // ── Dynamic feature entitlements ─────────────────────────────
  // Publish the active plan + catalogue into the entitlement store so every
  // merchant view can ask `useEntitlements().can('metaPixels')` instead of
  // hardcoding a plan-id comparison. Re-runs whenever the catalogue is
  // (re)loaded or the merchant's plan changes, which is what makes a Super Admin
  // feature toggle take effect without a redeploy.
  useEffect(() => {
    primeEntitlements({
      planId: merchant?.subscriptionPlan ?? null,
      plans: platformPlans,
      // The authoritative session/MongoDB status. A merchant whose local profile
      // still says `free_trial` but whose subscription is ACTIVE (admin approval)
      // resolves to the fully-unlocked entitlement set, so their Pro AI tools are
      // never locked behind a paywall they have already paid for.
      subscriptionStatus: dbSubscriptionStatus ?? null,
    });
  }, [merchant?.subscriptionPlan, platformPlans, dbSubscriptionStatus]);

  // ── One-time cleanup of removed mock data ───────────────────
  // Earlier builds shipped mock support tickets (Dhaka Gadget Hub, Chittagong
  // Fashion House, Sylhet Organic Foods) and mock admin members (Sara Khan,
  // Tanvir Hossain) that a returning browser may still hold in localStorage.
  // Purge those stale records once and delete the members from the database.
  React.useEffect(() => {
    const MOCK_TICKET_IDS = ['ticket-1', 'ticket-2', 'ticket-3'];
    const REMOVED_MEMBER_EMAILS = ['sara.support@zid.com', 'tanvir.finance@zid.com'];
    const REMOVED_MEMBER_IDS = ['adm-2', 'adm-3'];

    try {
      const savedTickets = localStorage.getItem('ZID_SUPPORT_TICKETS');
      if (savedTickets) {
        const parsed = JSON.parse(savedTickets);
        if (Array.isArray(parsed)) {
          const cleaned = parsed.filter((t: any) => !MOCK_TICKET_IDS.includes(String(t?.id)));
          localStorage.setItem('ZID_SUPPORT_TICKETS', JSON.stringify(cleaned));
          setSupportTickets(prev => prev.filter(t => !MOCK_TICKET_IDS.includes(String(t?.id))));
        }
      }

      const savedTeam = localStorage.getItem('ZID_ADMIN_TEAM');
      if (savedTeam) {
        const parsed = JSON.parse(savedTeam);
        if (Array.isArray(parsed)) {
          const cleaned = parsed.filter(
            (m: any) =>
              !REMOVED_MEMBER_IDS.includes(String(m?.id)) &&
              !REMOVED_MEMBER_EMAILS.includes(String(m?.email || '').toLowerCase())
          );
          localStorage.setItem('ZID_ADMIN_TEAM', JSON.stringify(cleaned));
          setAdminTeam(prev => prev.filter(
            m =>
              !REMOVED_MEMBER_IDS.includes(String(m?.id)) &&
              !REMOVED_MEMBER_EMAILS.includes(String(m?.email || '').toLowerCase())
          ));
        }
      }
    } catch (e) {
      console.warn('[App] mock-data cleanup skipped:', e);
    }

    // Delete the removed members from Supabase/MongoDB (idempotent).
    for (const id of REMOVED_MEMBER_IDS) {
      void deleteAdminMember(id);
    }
  }, []);

  // ── Persist Super Admin platform configuration to the database ──────────────
  // These wrapped setters update local state AND write through to the API
  // (Supabase-first, MongoDB fallback) so a save is durable and shared across
  // admins/devices, not trapped in one browser.

  /** Payment gateways + platform settings + automation, saved as one document. */
  // Latest-value refs so the side-effecting persistence runs OUTSIDE the state
  // updater. React (StrictMode) invokes updater functions twice in dev, which
  // would otherwise double-fire every save.
  // (initialised to undefined; reconciled against the real state below, since
  // some of those state hooks are declared further down this component)
  const adminPaymentConfigRef = React.useRef<any>(adminPaymentConfig);
  const platformSettingsRef = React.useRef<any>(platformSettings);
  const automationSettingsRef = React.useRef<any>(undefined);
  const platformSecuritySettingsRef = React.useRef<any>(undefined);
  const auditLogsRef = React.useRef<any>(undefined);
  adminPaymentConfigRef.current = adminPaymentConfig;
  platformSettingsRef.current = platformSettings;

  const handleUpdateAdminPaymentConfig = useCallback(
    async (updater: React.SetStateAction<AdminPaymentGatewayConfig>): Promise<boolean> => {
      const prev = adminPaymentConfigRef.current;
      const next = typeof updater === 'function' ? (updater as (p: AdminPaymentGatewayConfig) => AdminPaymentGatewayConfig)(prev) : updater;

      // Optimistic update so the Super Admin UI and every merchant checkout
      // (PublicCheckout / SubscriptionModal) reflect the new gateway numbers,
      // account types and toggles immediately.
      adminPaymentConfigRef.current = next;
      setAdminPaymentConfig(next);
      safeSetItem('ZID_ADMIN_PAYMENT_CONFIG', JSON.stringify(next));

      try {
        const ok = await savePlatformConfig({
          adminPaymentConfig: next,
          platformSettings: platformSettingsRef.current,
          automationSettings: automationSettingsRef.current,
        });
        if (!ok) throw new Error('Payment gateway configuration was not accepted by the database.');
        return true;
      } catch (err: any) {
        console.warn('[App] admin payment config persist notice:', err?.message || err);
        // Roll back so local state and the database never diverge.
        adminPaymentConfigRef.current = prev;
        setAdminPaymentConfig(prev);
        safeSetItem('ZID_ADMIN_PAYMENT_CONFIG', JSON.stringify(prev));
        return false;
      }
    },
    []
  );

  const handleUpdatePlatformSettings = useCallback(
    async (updater: React.SetStateAction<any>): Promise<boolean> => {
      const prev = platformSettingsRef.current;
      const next = typeof updater === 'function' ? updater(prev) : updater;

      // Optimistic update so the Super Admin portal, Header, Sidebar and every
      // merchant storefront reflect the new branding / defaults immediately.
      platformSettingsRef.current = next;
      setPlatformSettings(next);
      safeSetItem('ZID_PLATFORM_SETTINGS', JSON.stringify(next));

      try {
        const ok = await savePlatformConfig({
          adminPaymentConfig: adminPaymentConfigRef.current,
          platformSettings: next,
          automationSettings: automationSettingsRef.current,
        });
        if (!ok) throw new Error('Platform configuration was not accepted by the database.');
        return true;
      } catch (err: any) {
        console.warn('[App] platform config persist notice:', err?.message || err);
        // Roll back so local state, localStorage and the database never diverge.
        platformSettingsRef.current = prev;
        setPlatformSettings(prev);
        safeSetItem('ZID_PLATFORM_SETTINGS', JSON.stringify(prev));
        return false;
      }
    },
    []
  );

  const handleUpdateAutomationSettings = useCallback(
    async (updater: React.SetStateAction<PlatformAutomationSettings>): Promise<boolean> => {
      const prev = automationSettingsRef.current;
      const next = typeof updater === 'function' ? (updater as (p: PlatformAutomationSettings) => PlatformAutomationSettings)(prev) : updater;

      automationSettingsRef.current = next;
      setAutomationSettings(next);
      safeSetItem('ZID_AUTOMATION_SETTINGS', JSON.stringify(next));

      try {
        const ok = await savePlatformConfig({
          adminPaymentConfig: adminPaymentConfigRef.current,
          platformSettings: platformSettingsRef.current,
          automationSettings: next,
        });
        if (!ok) throw new Error('Automation settings were not accepted by the database.');
        return true;
      } catch (err: any) {
        console.warn('[App] automation settings persist notice:', err?.message || err);
        // Roll back so local state, localStorage and the database never diverge.
        automationSettingsRef.current = prev;
        setAutomationSettings(prev);
        safeSetItem('ZID_AUTOMATION_SETTINGS', JSON.stringify(prev));
        return false;
      }
    },
    []
  );

  const handleUpdateSecuritySettings = useCallback(async (updater: React.SetStateAction<PlatformSecuritySettings>): Promise<boolean> => {
    const prev = platformSecuritySettingsRef.current;
    const next = typeof updater === 'function' ? (updater as (p: PlatformSecuritySettings) => PlatformSecuritySettings)(prev) : updater;
    platformSecuritySettingsRef.current = next;
    setPlatformSecuritySettings(next);
    const ok = await saveSecuritySettings(next);
    if (!ok) {
      // Roll back the optimistic update so the UI never shows a policy that
      // was not durably persisted.
      platformSecuritySettingsRef.current = prev;
      setPlatformSecuritySettings(prev);
      return false;
    }
    return true;
  }, []);

  const handleUpdateAuditLogs = useCallback(async (updater: React.SetStateAction<AuditLog[]>): Promise<boolean> => {
    const prev = auditLogsRef.current;
    const next = typeof updater === 'function' ? (updater as (p: AuditLog[]) => AuditLog[])(prev) : updater;
    auditLogsRef.current = next;
    setAuditLogs(next);
    // Clearing all logs is the only array-replacing operation the UI performs;
    // a full wipe is deleted from BOTH providers. New entries are appended via
    // the dedicated POST route.
    if (Array.isArray(next) && next.length === 0 && prev.length > 0) {
      const ok = await clearAuditLogs();
      if (!ok) {
        // Roll back the optimistic clear so stale logs are not hidden when the
        // database wipe failed.
        auditLogsRef.current = prev;
        setAuditLogs(prev);
        return false;
      }
    }
    return true;
  }, []);

  /** Support tickets: update local state then write the affected ticket(s) to
   *  the database. A full replace (e.g. a bulk refresh) writes every ticket. */
  const supportTicketsRef = React.useRef<SupportTicket[]>([]);
  const handleUpdateSupportTickets = useCallback((updater: React.SetStateAction<SupportTicket[]>) => {
    const prev = supportTicketsRef.current;
    const next = typeof updater === 'function' ? (updater as (p: SupportTicket[]) => SupportTicket[])(prev) : updater;
    supportTicketsRef.current = next;
    setSupportTickets(next);

    // Persist ONLY the tickets that actually changed so a single reply does not
    // re-write the whole list.
    const prevById = new Map(prev.map(t => [t.id, t] as const));
    for (const ticket of next) {
      const before = prevById.get(ticket.id);
      if (!before || before !== ticket) {
        void saveSupportTicket(ticket);
      }
    }
  }, []);

  /** Mass broadcast: append the new record to local state AND the database. */
  const broadcastHistoryRef = React.useRef<BroadcastMessage[]>([]);
  const handleUpdateBroadcastHistory = useCallback((updater: React.SetStateAction<BroadcastMessage[]>) => {
    const prev = broadcastHistoryRef.current;
    const next = typeof updater === 'function' ? (updater as (p: BroadcastMessage[]) => BroadcastMessage[])(prev) : updater;
    broadcastHistoryRef.current = next;
    setBroadcastHistory(next);

    const prevIds = new Set(prev.map(b => b.id));
    for (const broadcast of next) {
      if (prevIds.has(broadcast.id)) continue;
      // Fire-and-forget, but not silent: the same POST fans the broadcast out to
      // the merchant notification feed that drives the dashboard header bell. If
      // that leg fails the broadcast is still safely in the history table, so
      // this only warns rather than surfacing an error to the admin.
      void saveBroadcastDetailed(broadcast).then((result) => {
        if (!result.ok) {
          console.warn('[broadcast] could not save broadcast:', broadcast.id);
        } else if (!result.notificationDelivered) {
          console.warn(
            '[broadcast] saved to history but NOT delivered to merchant notification bells:',
            broadcast.id
          );
        }
      });
    }
  }, []);

  /** Global Notice Banner: persist so every online merchant sees it in real time. */
  const handleUpdatePlatformAnnouncement = useCallback((announcement: any) => {
    setPlatformAnnouncement(announcement);
    void saveAnnouncement(announcement);
  }, []);

  const [supportTickets, setSupportTickets] = useState<SupportTicket[]>(() => {
    try {
      const saved = localStorage.getItem('ZID_SUPPORT_TICKETS');
      return saved ? JSON.parse(saved) : initialSupportTickets;
    } catch (e) {
      return initialSupportTickets;
    }
  });

  const [platformAddons, setPlatformAddons] = useState<PlatformAddon[]>(() => {
    try {
      const saved = localStorage.getItem('ZID_PLATFORM_ADDONS');
      return saved ? JSON.parse(saved) : initialPlatformAddons;
    } catch (e) {
      return initialPlatformAddons;
    }
  });

  /**
   * Persist the Super Admin add-on catalogue to the database AND local state.
   *
   * Every add-on in the list is upserted via POST /api/admin/addons
   * (Supabase-first, MongoDB fallback). Deletions are handled by the admin UI
   * calling DELETE /api/admin/addons/:id directly; here we mirror the resulting
   * catalogue so merchant-facing code sees it immediately.
   */
  const handleUpdatePlatformAddons = useCallback(async (addons: PlatformAddon[]): Promise<boolean> => {
    const previous = platformAddons;
    setPlatformAddons(addons);
    safeSetItem('ZID_PLATFORM_ADDONS', JSON.stringify(addons));
    let allOk = true;
    for (const addon of addons) {
      try {
        await fetch('/api/admin/addons', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            id: addon.id,
            slug: addon.id,
            name: addon.name,
            category: addon.category,
            pricingType: addon.pricingType,
            price: addon.price,
            priceBDT: addon.price,
            description: addon.description,
            icon: addon.icon,
            isPublished: addon.isPublished,
          }),
        });
      } catch (err: any) {
        console.warn('[App] platform add-on persist notice:', err?.message || err);
        allOk = false;
      }
    }
    if (!allOk) {
      setPlatformAddons(previous);
      safeSetItem('ZID_PLATFORM_ADDONS', JSON.stringify(previous));
      return false;
    }
    return true;
  }, [platformAddons]);

  const [auditLogs, setAuditLogs] = useState<AuditLog[]>(() => {
    try {
      const saved = localStorage.getItem('ZID_AUDIT_LOGS');
      return saved ? JSON.parse(saved) : initialAuditLogs;
    } catch (e) {
      return initialAuditLogs;
    }
  });

  const [platformSecuritySettings, setPlatformSecuritySettings] = useState<PlatformSecuritySettings>(() => {
    try {
      const saved = localStorage.getItem('ZID_SECURITY_SETTINGS');
      return saved ? JSON.parse(saved) : initialSecuritySettings;
    } catch (e) {
      return initialSecuritySettings;
    }
  });

  const [broadcastHistory, setBroadcastHistory] = useState<BroadcastMessage[]>(() => {
    try {
      const saved = localStorage.getItem('ZID_BROADCAST_HISTORY');
      return saved ? JSON.parse(saved) : initialBroadcastHistory;
    } catch (e) {
      return initialBroadcastHistory;
    }
  });

  const [automationSettings, setAutomationSettings] = useState<PlatformAutomationSettings>(() => {
    try {
      const saved = localStorage.getItem('ZID_AUTOMATION_SETTINGS');
      return saved ? JSON.parse(saved) : initialAutomationSettings;
    } catch (e) {
      return initialAutomationSettings;
    }
  });

  // Reconcile the persistence refs now that every config state is declared.
  automationSettingsRef.current = automationSettings;
  platformSecuritySettingsRef.current = platformSecuritySettings;
  auditLogsRef.current = auditLogs;
  supportTicketsRef.current = supportTickets;
  broadcastHistoryRef.current = broadcastHistory;

  const [adminTeam, setAdminTeam] = useState<AdminTeamMember[]>(() => {
    try {
      const saved = localStorage.getItem('ZID_ADMIN_TEAM');
      return saved ? JSON.parse(saved) : initialAdminTeam;
    } catch (e) {
      return initialAdminTeam;
    }
  });

  const [rolePermissions, setRolePermissions] = useState<AdminRolePermission[]>(() => {
    try {
      const saved = localStorage.getItem('ZID_ROLE_PERMISSIONS');
      return saved ? JSON.parse(saved) : initialRolePermissions;
    } catch (e) {
      return initialRolePermissions;
    }
  });

  /** Admin team: update local state then write the changed member(s) to the DB. */
  const adminTeamRef = React.useRef<AdminTeamMember[]>([]);
  const handleUpdateAdminTeam = useCallback((updater: React.SetStateAction<AdminTeamMember[]>) => {
    const prev = adminTeamRef.current;
    const next = typeof updater === 'function' ? (updater as (p: AdminTeamMember[]) => AdminTeamMember[])(prev) : updater;
    adminTeamRef.current = next;
    setAdminTeam(next);

    const prevById = new Map(prev.map(m => [m.id, m] as const));
    for (const member of next) {
      const before = prevById.get(member.id);
      if (!before || before !== member) void saveAdminMember(member);
    }
    // Members removed in this update are deleted from the database.
    const nextIds = new Set(next.map(m => m.id));
    for (const member of prev) {
      if (!nextIds.has(member.id)) void deleteAdminMember(member.id);
    }
  }, []);

  /** Role permissions: persist the whole matrix to the DB on every change. */
  const handleUpdateRolePermissions = useCallback((updater: React.SetStateAction<AdminRolePermission[]>) => {
    setRolePermissions(prev => {
      const next = typeof updater === 'function' ? (updater as (p: AdminRolePermission[]) => AdminRolePermission[])(prev) : updater;
      void saveRolePermissions(next);
      return next;
    });
  }, []);

  adminTeamRef.current = adminTeam;

  /**
   * Subscription plans: update local state AND persist the catalogue to the
   * database so merchant-facing plan modals reflect admin price edits live.
   * Each changed plan is upserted; removed plans are deleted from both providers.
   */
  const platformPlansRef = React.useRef<SubscriptionPlan[]>([]);
  const handleUpdatePlatformPlans = useCallback((next: SubscriptionPlan[]) => {
    const prev = platformPlansRef.current;
    platformPlansRef.current = next;
    setPlatformPlans(next);

    const prevById = new Map(prev.map(p => [p.id, p] as const));
    for (const plan of next) {
      const before = prevById.get(plan.id);
      if (!before || before !== plan) void savePlan(plan);
    }
    const nextIds = new Set(next.map(p => p.id));
    for (const plan of prev) {
      if (!nextIds.has(plan.id)) void deletePlan(plan.id);
    }
  }, []);
  platformPlansRef.current = platformPlans;

  // Keep admin configurations persisted when modified
  React.useEffect(() => {
    // Use safeSetItem (never throws) to avoid QuotaExceededError freezes.
    // For bulky lists (merchants, audit logs), persist only lightweight index metadata.
    safeSetItem('ZID_ADMIN_PAYMENT_CONFIG', adminPaymentConfig);
    safeSetItem('ZID_PLATFORM_SETTINGS', platformSettings);
    safeSetItem('ZID_PLATFORM_ANNOUNCEMENT', platformAnnouncement);
    safeSetItem('ZID_PLATFORM_PLANS', platformPlans);
    safeSetItem('ZID_PLATFORM_THEMES', platformThemes);
    safeSetItem('ZID_SUPPORT_TICKETS', supportTickets);
    safeSetItem('ZID_PLATFORM_ADDONS', platformAddons);
    // Audit history is server-backed; persist only lightweight metadata.
    safeSetItem('ZID_AUDIT_LOGS_INDEX', { lastUpdated: Date.now(), count: auditLogs.length });
    safeSetItem('ZID_SECURITY_SETTINGS', platformSecuritySettings);
    safeSetItem('ZID_BROADCAST_HISTORY', broadcastHistory);
    safeSetItem('ZID_AUTOMATION_SETTINGS', automationSettings);
    safeSetItem('ZID_ADMIN_TEAM', adminTeam);
    safeSetItem('ZID_ROLE_PERMISSIONS', rolePermissions);
  }, [adminPaymentConfig, platformSettings, platformAnnouncement, platformPlans, platformThemes, supportTickets, platformAddons, auditLogs, platformSecuritySettings, broadcastHistory, automationSettings, adminTeam, rolePermissions]);

  React.useEffect(() => {
    safeSetItem('ZID_PENDING_REQUESTS', pendingRequests);
  }, [pendingRequests]);

  React.useEffect(() => {
    // Do NOT persist the full merchant list to localStorage — it caused QuotaExceededError.
    // Merchants are kept in React state (sourced from MongoDB/initialAllMerchants).
    // Persist only a lightweight index (count + last-updated).
    safeSetItem('ZID_ALL_MERCHANTS_INDEX', { lastUpdated: Date.now(), count: allMerchants.length });
  }, [allMerchants]);

  // Enforce the platform tab title across all dashboard routing and layout views.
  // Must match the <title> in index.html: Google indexes the static head, and a
  // client-side title that disagrees with it is a competing signal for the site
  // name. A per-merchant storefront sets its own title and is left alone.
  React.useEffect(() => {
    const PLATFORM_TITLE = `Zid SaaS BD - Multi-Vendor Marketplace`;
    const interval = setInterval(() => {
      if (document.title !== PLATFORM_TITLE && !document.body.hasAttribute('data-owns-title')) {
        document.title = PLATFORM_TITLE;
      }
    }, 500);
    return () => clearInterval(interval);
  }, []);

  React.useEffect(() => {
    if (!authLoading) {
      window.dispatchEvent(new Event('zid-app-ready'));
    }
  }, [authLoading]);

  // Keep the tab icon on the brand mark. `index.html` already points
  // #app-favicon at the raster logo; leaving it alone here is what stops the
  // dashboard from replacing it with the SVG (which Google ignores).

  React.useEffect(() => {
    safeSetItem('ZID_THEME_PURCHASE_REQUESTS', themePurchaseRequests);
  }, [themePurchaseRequests]);

  const handleAddThemePurchaseRequest = (req: ThemePurchaseRequest) => {
    setThemePurchaseRequests(prev => [req, ...prev]);
  };

  // Modal States
  const [isSubscriptionModalOpen, setIsSubscriptionModalOpen] = useState(false);
  const [isLockedSupportOpen, setIsLockedSupportOpen] = useState(false);
  const [isCheckingPaymentStatus, setIsCheckingPaymentStatus] = useState(false);
  const [isStorefrontPreviewOpen, setIsStorefrontPreviewOpen] = useState(false);
  const [isAdminLoginModalOpen, setIsAdminLoginModalOpen] = useState(false);

  // Super Admin Security States
  const [isAdminAuthenticated, setIsAdminAuthenticated] = useState<boolean>(false);
  const [adminPasswordInput, setAdminPasswordInput] = useState<string>('');
  const [adminLoginError, setAdminLoginError] = useState<string>('');
  // True while POST /api/admin/verify-pin is in flight — disables the gateway
  // submit buttons and swaps their label to "Verifying…" so a double-click
  // cannot fire two authentication requests.
  const [isVerifyingAdminPin, setIsVerifyingAdminPin] = useState<boolean>(false);

  const handleLoginSuccess = async (userProfile: MerchantProfile) => {
    setStoredSession({
      email: userProfile.email,
      loggedInAt: new Date().toISOString(),
      userProfile,
    });
    setMerchant(userProfile);
    setIsAuthenticated(true);
    setShowLanding(false);
    setIsAuthChecking(false);

    // Record this browser as an active device so Security settings can show a
    // real session list and "Log Out All Other Devices" has something to revoke.
    try {
      const storeRef = userProfile.storeSlug || userProfile.storeCode || userProfile.store_code || userProfile.id;
      if (storeRef) {
        let sessionId = sessionStorage.getItem('zid_merchant_session_id');
        if (!sessionId) {
          sessionId = `sess_${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
          sessionStorage.setItem('zid_merchant_session_id', sessionId);
        }
        fetch('/api/security/register', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ store_slug: storeRef, sessionId }),
        }).catch(err => console.warn('Session register warning:', err));
      }
    } catch (err) {
      console.warn('Session register warning:', err);
    }

    // Explicit Dashboard Navigation — resolve slug dynamically from the
    // merchant's profile; fall back to an email-derived slug so every tenant
    // gets a unique route instead of a shared hardcoded one.
    const emailSlug = (userProfile.email || '').split('@')[0].toLowerCase().replace(/[^a-z0-9]/g, '');
    const slug = userProfile.storeSlug || emailSlug || 'store';
    window.history.pushState({}, '', `/dashboard/${slug}`);
    setCurrentPath(`/dashboard/${slug}`);
    setActiveTab('dashboard');

    const intendedPlan = localStorage.getItem('zid_intended_plan');
    const prePayment = localStorage.getItem('zid_pre_payment');

    const isAlreadyPaid = userProfile.subscriptionPlan && userProfile.subscriptionPlan !== 'free_trial' && userProfile.subscriptionPlan !== 'trial';

    if (!isAlreadyPaid && intendedPlan && intendedPlan !== 'free_trial' && !prePayment) {
      setIsSubscriptionModalOpen(true);
    }

    // Product, order, customer, payment and theme state is hydrated by the
    // MongoDB-backed API effect keyed by the authenticated store identity.
    setOrders([]);
    setOrdersHydrated(false);

    // ── Payment accounts: the DATABASE is authoritative ──────────────────
    // localStorage above is only a cache. A merchant who activated bKash on
    // another device (or after clearing their browser data) still sees their
    // real toggles + numbers in "Merchant Payment Accounts Setup", so pressing
    // Save can never write an empty form back over good data.
    // `raw=1` returns every configured wallet, including disabled ones.
    try {
      const slug = String(userProfile.storeSlug || '').split(':')[0].trim();
      if (slug) {
        const res = await fetch(`/api/store/payment-accounts?raw=1&store_slug=${encodeURIComponent(slug)}`);
        const body = await res.json().catch(() => null);
        if (body && body.ok !== false) {
          if (Array.isArray(body.mobileBanking) && body.mobileBanking.length > 0) {
            setMobileBanking((prev) => mergeStoredWallets(body.mobileBanking, prev));
          }
          if (Array.isArray(body.bankAccounts)) setBankAccounts(body.bankAccounts);
        }

        // COD rules (advance toggle + amount) come from the SAME database the
        // storefront reads. Without this the form could open on stale defaults
        // and "Save COD Rules" would write those defaults back over the
        // merchant's real advance setting.
        const shipping = await loadShippingConfig(slug);
        if (shipping && hasDeliveryConfigured(shipping as unknown as CodConfig)) {
          saveDeliveryConfigSnapshot(slug, shipping as unknown as CodConfig);
        }
        if (!shipping) {
          // The fetch failed (offline / cold server). Rehydrate from the last
          // SAVED copy instead of leaving the empty initial config.
          const saved = readDeliveryConfigSnapshot(slug);
          if (saved) setCodConfig((prev) => ({ ...saved, ...prev }));
        } else {
          setCodConfig((prev) => ({
            ...prev,
            isEnabled: shipping.isEnabled !== false,
            insideDhakaFee: shipping.insideDhakaFee ?? prev.insideDhakaFee,
            outsideDhakaFee: shipping.outsideDhakaFee ?? prev.outsideDhakaFee,
            subDhakaFee: shipping.subDhakaFee ?? prev.subDhakaFee,
            // Restore the merchant's Sub-Dhaka area selection from the database.
            // An explicitly saved list (including an EMPTY one meaning "no
            // sub-districts") always wins over any stale local copy — this is
            // what made a removed (×) tag reappear after a reload.
            subDhakaAreas: Array.isArray(shipping.subDhakaAreas)
              ? shipping.subDhakaAreas
              : prev.subDhakaAreas,
            freeShippingThreshold: shipping.freeShippingThreshold ?? prev.freeShippingThreshold,
            maxOrderLimit: shipping.maxOrderLimit ?? prev.maxOrderLimit,
            requestAdvanceDeliveryCharge: shipping.requestAdvanceDeliveryCharge === true,
            advanceDeliveryChargeAmount: shipping.advanceDeliveryChargeAmount ?? '',
            // The merchant's base city anchors the checkout's delivery-zone
            // validation, so it must be restored from the database too.
            baseCity: shipping.baseCity || prev.baseCity || '',
            // Shipping instruction notes come from the same stored config.
            notes: shipping.notes ?? prev.notes ?? '',
          }));
        }
      }
    } catch (dbErr) {
      console.warn('[App] payment accounts hydrate skipped:', dbErr);
    }
  };

  // Manual "I already paid" check used by the lock screen. Re-reads the
  // authoritative record and reports the outcome honestly: if the approval has
  // not landed yet we say so instead of silently staying locked.
  const handleCheckPaymentStatus = async () => {
    if (isCheckingPaymentStatus) return;
    setIsCheckingPaymentStatus(true);
    try {
      const ok = await refreshSubscriptionState();
      if (!ok) {
        toast.error('Could not reach the server. Check your connection and try again.');
        return;
      }
      // `merchant` updates asynchronously; re-read the server value directly so
      // this decision never races React state.
      const serverCheck = await validateSessionWithServer();
      const resolved = serverCheck?.merchant
        ? resolveMerchantSubscription(serverCheck.merchant)
        : null;
      if (resolved && !resolveSubscriptionLock(resolved as any).isLocked) {
        toast.success('Payment approved — your store is unlocked.');
      } else {
        toast.info('Your payment is still pending approval.', {
          description: 'Approval can take a few minutes. Refresh again once you receive the confirmation email.',
        });
      }
    } finally {
      setIsCheckingPaymentStatus(false);
    }
  };

  const handleLogout = () => {
    try {
      clearStoredSession();
    } catch (e) {
      console.error(e);
    }
    setIsAuthenticated(false);
    setShowLanding(true);
    window.history.pushState({}, '', '/');
    setCurrentPath('/');
  };

  const handleToggleCurrency = () => {
    setMerchant((prev) => ({
      ...prev,
      currency: prev.currency === 'BDT' ? 'USD' : 'BDT',
    }));
  };

  // ── Merchant Payment Accounts Setup persistence ──────────────────────────
  //
  // The Payments panel used to call the raw `setMobileBanking` /
  // `setBankAccounts` setters, which only wrote localStorage — but the PUBLIC
  // storefront reads the database (`/api/storefront/:slug`), so active toggles
  // and account numbers saved in the dashboard never reached a customer's
  // device. These wrappers keep the instant local update AND push the same
  // payload to `/api/store/payment-accounts` (MongoDB authoritative, Supabase
  // + local-payload mirrors). Fire-and-forget: a failed write is logged and
  // surfaced through the returned promise, never thrown at the merchant.
  const persistPaymentAccounts = (patch: {
    mobileBanking?: MobileBankingConfig[];
    bankAccounts?: BankAccount[];
  }): Promise<boolean> => {
    const slug = String((merchant as any)?.storeSlug || (merchant as any)?.store_slug || '').split(':')[0].trim();
    if (!slug) {
      console.warn('[App] payment-accounts save skipped: no store slug on the merchant profile yet.');
      return Promise.resolve(false);
    }
    return fetch('/api/store/payment-accounts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ store_slug: slug, ...patch }),
    })
      .then(async (res) => {
        // A 200 with `{ ok: false }` is a FAILED save (validation / DB write
        // rejected) — checking `res.ok` alone reported it as success.
        const body = await res.json().catch(() => null);
        const savedOk = res.ok && body?.ok !== false;
        if (!savedOk) {
          console.warn('[App] payment-accounts save rejected:', res.status, body?.error || '');
          return false;
        }
        // Keep every other open tab / the storefront preview in step with the
        // copy the server just persisted.
        writeZidStoreData(
          {
            ...(Array.isArray(patch.mobileBanking) ? { mobileBanking: patch.mobileBanking } : {}),
            ...(Array.isArray(patch.bankAccounts) ? { bankAccounts: patch.bankAccounts } : {}),
          } as any,
          (merchant as any)?.storeSlug,
        );
        return true;
      })
      .catch((err) => {
        console.warn('[App] payment-accounts save warning:', err);
        return false;
      });
  };

  const handleUpdateMobileBanking = (configs: MobileBankingConfig[]): Promise<boolean> => {
    setMobileBanking(configs);
    // Mirror onto the merchant profile so the dashboard's onboarding checklist
    // (which derives Step 05 from the tenant object) sees the change and
    // re-fetches its status — the progress bar updates without a reload.
    setMerchant((prev: any) => ({ ...prev, mobileBanking: configs }));
    return persistPaymentAccounts({ mobileBanking: configs });
  };

  const handleUpdateBankAccounts = (accounts: BankAccount[]): Promise<boolean> => {
    setBankAccounts(accounts);
    setMerchant((prev: any) => ({ ...prev, bankAccounts: accounts }));
    return persistPaymentAccounts({ bankAccounts: accounts });
  };

  const handleConfirmSubscription = async (
    planId: string,
    paymentMethod: string,
    txId: string,
    billingCycle: BillingCycle = 'monthly'
  ) => {
    // Resolve the plan from the LIVE database-backed catalogue so the recorded
    // amount/name match exactly what the merchant saw in the plan modal.
    const catalogue = platformPlans.length > 0 ? platformPlans : subscriptionPlans;
    const plan = catalogue.find(p => p.id === planId) || catalogue[0];

    // The amount and the term both come from the billing cycle the merchant
    // chose. Recording `plan.price` here while the modal showed the yearly
    // figure would put a mismatched BDT amount on the admin's approval screen.
    const pricing = plan ? resolvePlanPricing(plan, billingCycle) : null;

    // Calculate exact start and expiry timestamps for the SELECTED term.
    const { plan_started_at, expires_at, expiryDate, durationDays } = calculatePlanTimestamps(
      planId,
      new Date(),
      billingCycle
    );
    const expiryDateStr = expiryDate;

    const newReq: SubscriptionRequest = {
      id: `req-${Date.now()}`,
      storeName: merchant?.storeName || 'My Store',
      email: merchant?.email || '',
      planId,
      planName: plan?.name || '',
      amountBDT: pricing?.price ?? plan?.price ?? 0,
      paymentMethod,
      transactionId: txId,
      requestedAt: new Date().toISOString().split('T')[0],
      status: 'pending',
      // Carried onto the request so the admin's approval grants the term that
      // was actually paid for, not the legacy term implied by `planId`.
      billingCycle,
      durationDays
    };

    setPendingRequests(prev => [newReq, ...prev]);

    try {
      const { updatedProfile } = await syncMerchantSubscription({
        merchant,
        planId,
        startDate: new Date(),
        durationDays,
        transactionId: txId,
        paymentMethod,
        status: 'pending',
        // Forward the exact quoted figure so the server records the real plan
        // price on the request row (never ৳0 BDT).
        amountBDT: pricing?.price ?? plan?.price ?? 0,
        planName: plan?.name || '',
      });
      setMerchant(updatedProfile);
    } catch (e) {
      console.error('Failed to update subscription in DB', e);
    }

    toast.success(`Subscription request submitted successfully!`, { description: `Your Transaction ID (${txId}) is pending Super Admin verification.` });
  };

  const handleUpdateCustomers = async (updatedCustomers: Customer[]) => {
    setCustomers(updatedCustomers);
    if (merchant?.id) {
      await fetch('/api/customers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(updatedCustomers.map(c => ({ ...c, merchantId: merchant.id })))
      }).catch(err => console.error('Error updating customers in DB:', err));
    }
  };

  const handleUpdateOrders = async (updatedOrders: Order[]) => {
    const deduped = Array.from(new Map(updatedOrders.map(item => [item.id, item])).values());
    setOrders(deduped);
    if (merchant?.id) {
      await fetch(`${window.location.origin}/api/orders`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(deduped.map(o => ({ ...o, merchantId: merchant.id })))
      }).catch(err => console.error('Error updating orders in DB:', err));
    }
  };

  // ── Tenant informational pages.
  //
  // SECURITY FIX (2026-10-20) — separate PUBLIC storefront policy routing from
  // the merchant dashboard. Public shapes (ALL store-scoped, never /dashboard):
  //   /store/<slug>/pages/<key>   (classic)
  //   /store/<slug>/<key>         (short alias: about, shipping-policy, …)
  //   /e/<slug>/about | /e/<slug>/shipping-policy | /e/<slug>/return-policy
  //   /e/<slug>/track-order | /e/<slug>/pages/<key> | /e/<slug>/<key>
  //
  // These live INSIDE the store path, so they must be matched before the
  // storefront branch below — which would otherwise hand the whole path to
  // TenantStorefrontView as the store slug. The merchant's own page content
  // wins when present; StorefrontPageView renders a fallback template when it
  // is not, so a footer link is never a blank page and NEVER /dashboard.
  const storePagesMatch = currentPath.match(/^\/(store|e)\/([^/]+)\/(?:pages\/([^/]+)|about|about-us|shipping-policy|return-policy|track-order|privacy-policy|terms-of-service|faq|contact-us)\/?$/);
  if (storePagesMatch) {
    const pageStoreSlug = storePagesMatch[2];
    const rawTail = currentPath.replace(/^\/(store|e)\/[^/]+\//, '').replace(/^pages\//, '').replace(/\/+$/, '');
    const tailKey = rawTail.toLowerCase();
    const isTrackOrder = tailKey === 'track-order';
    const pageSlug = isTrackOrder ? 'track-order' : (storePagesMatch[3] || rawTail || '');

    let pageMerchant: Record<string, any> | null = null;
    if (!pageMerchant && merchant?.storeSlug === pageStoreSlug) pageMerchant = merchant;

    // Legal / policy pages under the platform's own marketplace slug are
    // PLATFORM pages (not a merchant storefront), so they carry the official
    // platform support email. Tenant pages (/e/:storeSlug/..., /store/:slug/...
    // for any seller slug) stay untouched and show only the seller's contact.
    const isPlatformPolicyPage =
      pageStoreSlug === 'marketplace' &&
      ['about-us', 'terms-of-service', 'privacy-policy', 'contact-us', 'faq'].includes(pageSlug);

    return (
      <StorefrontPageView
        slug={pageSlug}
        storeSlug={pageStoreSlug}
        storeName={
          isPlatformPolicyPage
            ? 'Zid Marketplace'
            : pageMerchant?.storeName || pageMerchant?.name || pageStoreSlug
        }
        merchant={pageMerchant}
        platformSupportEmail={
          isPlatformPolicyPage ? String(platformSettings?.supportEmail || SUPPORT_EMAIL) : undefined
        }
        onNavigateHome={() => {
          window.history.pushState({}, '', `/store/${pageStoreSlug}`);
          setCurrentPath(`/store/${pageStoreSlug}`);
        }}
      />
    );
  }

  if (currentPath.startsWith('/store/') || currentPath.startsWith('/e/')) {
    const isE = currentPath.startsWith('/e/');
    const storeSlug = currentPath.replace(isE ? '/e/' : '/store/', '').split('/')[0];

    // Retrieve direct custom tenant store configurations from database
    let targetMerchant = merchant;
    let targetProducts = products;
    let targetBankAccounts = bankAccounts;
    let targetMobileBanking = mobileBanking;
    let targetThemes = themes;

    const matchedProfile = allMerchants.find(m => m.storeSlug === storeSlug);
    if (matchedProfile) {
      targetMerchant = matchedProfile;
    }

    // Resolve which LAYOUT this store's active theme maps to. TenantStorefrontView
    // renders the classic full-featured storefront for 'classic', and the
    // dedicated supermarket/fashion layouts for those themes. Unknown/absent
    // themes fall back to classic, so a store is never blank.
    // Resolution uses the FULL catalogue row (id + name + category + layout),
    // never the bare id: an opaque published id such as a Mongo ObjectId or
    // "theme-3" would otherwise always miss the registry and fall back to the
    // default template even when the merchant published "Luxury Boutique".
    const activeCatalogueTheme = (Array.isArray(platformThemes) ? platformThemes : []).find(
      (t: any) => String((t as any)?.id || (t as any)?.slug || '').trim().toLowerCase() === String(targetMerchant?.activeThemeId || '').trim().toLowerCase()
    ) as any;
    const activeRegistryTheme = findThemeById(targetMerchant?.activeThemeId);
    const activeLayout = resolveThemeComponentLayout({
      id: targetMerchant?.activeThemeId,
      name: activeCatalogueTheme?.name || (activeRegistryTheme as any)?.name,
      category: activeCatalogueTheme?.category || (activeRegistryTheme as any)?.category,
      layout: activeCatalogueTheme?.layout || (activeRegistryTheme as any)?.layout,
    });
    // Remount the whole shell on theme publish (key includes theme id + a
    // publish stamp) so the new layout paints instantly — the Vite SPA has no
    // Next.js layout cache to purge, so a key change IS the cache purge.
    const storefrontShellKey = `storefront:${storeSlug || targetMerchant.storeSlug}:${targetMerchant?.activeThemeId || 'default'}:${(targetMerchant as any)?.themeVersion || (targetMerchant as any)?.theme_updated_at || ''}`;

    return (
      <TenantStorefrontView
        key={storefrontShellKey}
        storeSlug={storeSlug || targetMerchant.storeSlug}
        merchant={targetMerchant}
        products={targetProducts}
        bankAccounts={targetBankAccounts}
        mobileBanking={targetMobileBanking}
        themes={targetThemes}
        layout={activeLayout}
onPlaceOrder={async (newOrder) => {
            if (merchant?.storeSlug === storeSlug) setOrders(prev => [newOrder, ...prev]);
          }}
      />
    );
  }

  // ── Public MEGA MARKETPLACE ────────────────────────────────────────────────
  //
  // The platform's own storefront theme (MegaMarketplaceView) — deliberately
  // NOT a tenant storefront. It is reachable at BOTH:
  //
  //   /              the platform's front door (the SaaS landing keeps /pricing)
  //   /marketplace   the canonical, shareable URL
  //
  // `/store/marketplace` is the LEGACY form: it used to fall through to the
  // `/store/<slug>` branch below and render a single merchant theme with the
  // slug "marketplace". It is redirected (not rendered) so old links land on
  // the real marketplace instead of a lookalike tenant shop.
  /*
   * CUSTOMER ORDER HISTORY — checked BEFORE the marketplace catch-all.
   *
   * `/marketplace/orders` matches `startsWith('/marketplace/')`, and the
   * self-heal below rewrites every such path to `/marketplace`. That is why an
   * "Orders" click used to land on the marketplace (or, before that, the
   * merchant dashboard) instead of the shopper's own orders. This branch has to
   * come first, and it must NOT depend on `isMarketplacePath`.
   *
   * The session lives in localStorage; the page itself reads it and gates on it,
   * so a signed-out visitor still gets a proper "sign in" surface here rather
   * than being redirected anywhere.
   */
  /*
   * UNIFIED MARKETPLACE CHECKOUT — also checked before the marketplace
   * catch-all, for the same reason as the orders route: `/marketplace/checkout`
   * matches `startsWith('/marketplace/')` and would be rewritten away.
   *
   * The shopper stays in the marketplace for the whole flow. Previously the
   * basket's Checkout button called `onCheckout(vendorSlug)`, which navigated to
   * ONE merchant's storefront and made them re-enter everything there — losing
   * every other vendor's items in the basket.
   */
  const isMarketplaceCheckoutPath =
    currentPath === '/marketplace/checkout' || currentPath === '/marketplace/checkout/';

  if (isMarketplaceCheckoutPath) {
    if (currentPath !== '/marketplace/checkout') {
      window.history.replaceState({}, '', '/marketplace/checkout');
    }
    return (
      <MarketplaceCheckoutView
        onBack={() => {
          window.history.pushState({}, '', '/marketplace');
          setCurrentPath('/marketplace');
        }}
        onOrderPlaced={() => {
          window.history.pushState({}, '', '/marketplace/orders');
          setCurrentPath('/marketplace/orders');
        }}
        onSignIn={() => {
          // Centralized marketplace checkout does not redirect to storefronts.
          // Shopper can complete checkout directly as a guest or with their phone.
        }}
      />
    );
  }

  const isMarketplaceOrdersPath =
    currentPath === '/marketplace/orders' ||
    currentPath === '/marketplace/orders/' ||
    currentPath === '/orders';

  if (isMarketplaceOrdersPath) {
    // Normalise the legacy alias so the address bar is always canonical.
    if (currentPath !== '/marketplace/orders') {
      window.history.replaceState({}, '', '/marketplace/orders');
    }

    const goToStorefront = (slug: string) => {
      if (!slug) return;
      window.history.pushState({}, '', `/store/${slug}`);
      setCurrentPath(`/store/${slug}`);
    };

    return (
      <MarketplaceOrdersView
        onBack={() => {
          window.history.pushState({}, '', '/marketplace');
          setCurrentPath('/marketplace');
        }}
        onVisitStore={goToStorefront}
        onSignIn={() => {
          // Centralized marketplace orders remain on /marketplace/orders.
          if (currentPath !== '/marketplace/orders') {
            window.history.pushState({}, '', '/marketplace/orders');
            setCurrentPath('/marketplace/orders');
          }
        }}
      />
    );
  }

  const isMarketplacePath =
    currentPath === '/' ||
    currentPath === '' ||
    currentPath === '/marketplace' ||
    currentPath.startsWith('/marketplace/') ||
    currentPath === '/store/marketplace';

  if (isMarketplacePath) {
    // Self-heal the URL so the address bar always shows `/marketplace`, whether
    // the visitor arrived at `/` or an old `/store/marketplace` link. The
    // `?product=` deep-link param (shareable product links) is PRESERVED so a
    // shared product link opened directly lands on that exact product.
    if (currentPath !== '/marketplace') {
      const productParam = new URLSearchParams(window.location.search).get('product');
      window.history.replaceState({}, '', productParam ? `/marketplace?product=${encodeURIComponent(productParam)}` : '/marketplace');
    }

    const query = new URLSearchParams(window.location.search);
    const initialCategory = query.get('category') || undefined;
    const initialSearch = query.get('q') || undefined;
    const initialProductId = query.get('product') || undefined;

    const goToVendor = (vendorSlug: string) => {
      if (!vendorSlug) return;
      window.history.pushState({}, '', `/store/${vendorSlug}`);
      setCurrentPath(`/store/${vendorSlug}`);
    };

    return (
      <MegaMarketplaceView
        initialFilters={{ category: initialCategory, q: initialSearch }}
        initialProductId={initialProductId}
        onVisitVendor={goToVendor}
        /* The basket's Checkout button stays INSIDE the marketplace. Sending it
           to a single vendor's storefront (the old `goToVendor`) made the shopper
           re-enter their details per store and dropped every other vendor's
           items from the basket. */
        onCheckout={() => {
          window.history.pushState({}, '', '/marketplace/checkout');
          setCurrentPath('/marketplace/checkout');
        }}
        onOpenAccount={() => {
          window.history.pushState({}, '', '/dashboard');
          setCurrentPath('/dashboard');
        }}
        /*
         * The account menu's rows send the shopper to their OWN account area.
         *
         * There is no platform-wide customer portal: a shopper's orders live in
         * the storefront they bought from, which owns fulfilment. So we hand
         * off to the active store's storefront with a `?account=<section>`
         * intent, which that view reads to open the matching tab. Without a
         * known store there is nothing to deep-link to, so we fall back to the
         * merchant dashboard sign-in rather than a dead end.
         */
        onOpenCustomerAccount={(section) => {
          const target = section || 'profile';

          // Orders ALWAYS go to the dedicated customer history page. It is
          // session-gated itself, so signing out of a storefront never turns
          // this into a redirect to the merchant dashboard.
          if (target === 'orders') {
            window.history.pushState({}, '', '/marketplace/orders');
            setCurrentPath('/marketplace/orders');
            return;
          }

          // Returns/addresses/profile are per-store account panes: hand off to
          // the active store's storefront. With no known store there is nothing
          // to open, so stay in the customer area rather than the dashboard.
          const slug = String(
            (typeof window !== 'undefined' && localStorage.getItem('zid_active_store_slug')) || ''
          ).trim();
          if (!slug) {
            window.history.pushState({}, '', '/marketplace/orders');
            setCurrentPath('/marketplace/orders');
            return;
          }
          const next = `/store/${slug}?account=${target}`;
          window.history.pushState({}, '', next);
          setCurrentPath(`/store/${slug}`);
        }}
        onOpenSignIn={() => {
          // Sign-in is a storefront modal. With no active store, stay on the
          // customer orders page (which shows its own sign-in prompt) — never
          // send a shopper to the merchant dashboard.
          const slug = String(
            (typeof window !== 'undefined' && localStorage.getItem('zid_active_store_slug')) || ''
          ).trim();
          if (slug) {
            window.history.pushState({}, '', `/store/${slug}?account=signin`);
            setCurrentPath(`/store/${slug}`);
          } else {
            window.history.pushState({}, '', '/marketplace/orders');
            setCurrentPath('/marketplace/orders');
          }
        }}
        onGoToPlans={() => {
          window.history.pushState({}, '', '/seller/pricing');
          setCurrentPath('/seller/pricing');
        }}
        onNavigatePolicy={(pageKey) => {
          const slugMap: Record<string, string> = {
            'Terms of Use': 'terms-of-service',
            'Privacy Policy': 'privacy-policy',
            'About Us': 'about-us',
          };
          const slug = slugMap[pageKey] || 'about-us';
          window.history.pushState({}, '', slug ? `/store/marketplace/pages/${slug}` : '/marketplace');
          setCurrentPath(slug ? `/store/marketplace/pages/${slug}` : '/marketplace');
        }}
      />
    );
  }

  const isSuperAdminRoute =
    currentPath === '/admin' ||
    currentPath === '/super-admin' ||
    currentPath === '/admin-login' ||
    currentPath === '/super-admin-gateway' ||
    activeTab === 'super_admin_portal';

  if (isSuperAdminRoute) {
    if (!isAdminAuthenticated) {
      return (
        <div className="min-h-screen bg-[#12151F] text-slate-100 flex items-center justify-center p-4 font-sans">
          <div className="bg-[#181B26] border border-[#2E3548] p-8 rounded-2xl max-w-md w-full space-y-6 shadow-2xl">
            <div className="flex items-center gap-3">
              <div className="w-12 h-12 rounded-xl bg-red-500/20 border border-red-500/40 flex items-center justify-center text-red-400">
                <ShieldAlert className="w-6 h-6" />
              </div>
              <div>
                <h1 className="text-xl font-black text-white">Super Admin Gateway</h1>
                <p className="text-xs text-slate-400">Restricted Enterprise Platform Access</p>
              </div>
            </div>

            {/* PIN verification runs SERVER-side via POST /api/admin/verify-pin
                (SUPER_ADMIN_PIN, fallback ADMIN_MASTER_KEY). When the env var
                is missing the API answers with setup instructions, which are
                rendered verbatim in the error box below — the gateway never
                crashes and never silently rejects every PIN. */}
            <form onSubmit={async (e) => {
              e.preventDefault();
              if (isVerifyingAdminPin) return;
              setIsVerifyingAdminPin(true);
              try {
                const result = await verifySuperAdminPin(adminPasswordInput);
                if (result.ok) {
                  // Correct PIN — open the portal and stamp the session flag the
                  // router checks on /admin, /super-admin, /admin-login and
                  // /super-admin-gateway.
                  setIsAdminAuthenticated(true);
                  sessionStorage.setItem('zid_super_admin_auth', 'true');
                  setAdminLoginError('');
                  setAdminPasswordInput('');
                } else {
                  setAdminLoginError(result.error || 'Invalid Master Password / PIN.');
                }
              } finally {
                setIsVerifyingAdminPin(false);
              }
            }} className="space-y-4">
              <div>
                <label className="flex justify-between items-center text-xs font-semibold text-slate-300 mb-1.5">
                  <span>Master Password / PIN</span>
                </label>
                <input
                  type="password"
                  value={adminPasswordInput}
                  onChange={(e) => setAdminPasswordInput(e.target.value)}
                  placeholder="Enter admin password..."
                  className="w-full bg-[#202533] border border-[#3A435E] rounded-xl px-4 py-3 text-sm text-white focus:outline-none focus:border-[#D4AF37]"
                  required
                />
              </div>

              {adminLoginError && (
                <div className="bg-red-500/20 border border-red-500/40 text-red-400 p-3 rounded-xl text-xs font-bold whitespace-pre-wrap break-words">
                  {adminLoginError}
                </div>
              )}

              <div className="flex gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setActiveTab('dashboard');
                    window.history.pushState({}, '', '/dashboard');
                    setCurrentPath('/dashboard');
                  }}
                  className="flex-1 bg-[#202533] hover:bg-[#282E3F] text-slate-300 font-bold py-3 rounded-xl text-sm transition border border-[#3A435E] cursor-pointer"
                >
                  Return to Store
                </button>
                <button
                  type="submit"
                  disabled={isVerifyingAdminPin}
                  className="flex-1 bg-red-600 hover:bg-red-500 text-white font-bold py-3 rounded-xl text-sm transition shadow-lg shadow-red-600/30 cursor-pointer disabled:opacity-60 disabled:cursor-wait"
                >
                  {isVerifyingAdminPin ? 'Verifying…' : 'Authenticate'}
                </button>
              </div>
            </form>
          </div>
        </div>
      );
    }

    return (
      <SuperAdminPortalView
        currentMerchant={merchant}
        onUpdateMerchant={setMerchant}
        adminPaymentConfig={adminPaymentConfig}
        onUpdateAdminPaymentConfig={handleUpdateAdminPaymentConfig}
        pendingRequests={pendingRequests}
        onUpdatePendingRequests={setPendingRequests}
        themePurchaseRequests={themePurchaseRequests}
        onUpdateThemePurchaseRequests={setThemePurchaseRequests}
        allMerchants={allMerchants}
        onUpdateAllMerchants={setAllMerchants}
        onSwitchToMerchantPortal={() => {
          setIsAdminAuthenticated(false);
          sessionStorage.removeItem('zid_super_admin_auth');
          setActiveTab('dashboard');
          window.history.pushState({}, '', '/dashboard');
          setCurrentPath('/dashboard');
        }}
        onLoginAsMerchant={(m) => {
          setMerchant(m);
          setIsAdminAuthenticated(false);
          sessionStorage.removeItem('zid_super_admin_auth');
          setIsAuthenticated(true);
          setShowLanding(false);
          setActiveTab('dashboard');
          window.history.pushState({}, '', '/dashboard');
          setCurrentPath('/dashboard');
        }}
        platformSettings={platformSettings}
        onUpdatePlatformSettings={handleUpdatePlatformSettings}
        platformAnnouncement={platformAnnouncement}
        onUpdatePlatformAnnouncement={handleUpdatePlatformAnnouncement}
        platformPlans={platformPlans}
        onUpdatePlatformPlans={handleUpdatePlatformPlans}
        platformThemes={platformThemes}
        onUpdatePlatformThemes={handleUpdatePlatformThemes}
        supportTickets={supportTickets}
        onUpdateSupportTickets={handleUpdateSupportTickets}
        platformAddons={platformAddons}
        onUpdatePlatformAddons={handleUpdatePlatformAddons}
        auditLogs={auditLogs}
        onUpdateAuditLogs={handleUpdateAuditLogs}
        securitySettings={platformSecuritySettings}
        onUpdateSecuritySettings={handleUpdateSecuritySettings}
        broadcastHistory={broadcastHistory}
        onUpdateBroadcastHistory={handleUpdateBroadcastHistory}
        automationSettings={automationSettings}
        onUpdateAutomationSettings={handleUpdateAutomationSettings}
        adminTeam={adminTeam}
        onUpdateAdminTeam={handleUpdateAdminTeam}
        rolePermissions={rolePermissions}
        onUpdateRolePermissions={handleUpdateRolePermissions}
      />
    );
  }

  if (isAuthChecking) {
    return (
      <div className={`min-h-screen flex flex-col items-center justify-center font-sans ${
        isDarkMode ? 'bg-[#141721] text-slate-100' : 'bg-[#F4F6F9] text-slate-900'
      }`}>
        <div className="flex flex-col items-center space-y-4 animate-in fade-in duration-300">
          <div className="relative flex items-center justify-center">
            <div className="w-16 h-16 rounded-2xl bg-gradient-to-tr from-[#D4AF37] to-amber-500/20 flex items-center justify-center shadow-lg shadow-amber-500/10 animate-pulse">
              <Sparkles className="w-8 h-8 text-[#D4AF37] animate-spin" style={{ animationDuration: '3s' }} />
            </div>
          </div>
          <div className="text-center space-y-1">
            <h2 className="text-base font-bold tracking-wide">
              {merchant?.storeName ? `${merchant.storeName}` : 'Merchant Dashboard'}
            </h2>
            <p className="text-xs text-slate-400 flex items-center justify-center gap-1.5">
              <Loader2 className="w-3.5 h-3.5 animate-spin text-[#D4AF37]" />
              <span>Verifying session...</span>
            </p>
          </div>
        </div>
      </div>
    );
  }

  if (showLanding) {
    const isSellerPricing = currentPath === '/seller/pricing';
    return (
      <PublicPricingLanding
        isAuthenticated={isAuthenticated}
        isSellerPricing={isSellerPricing}
        onGoToDashboard={() => {
          setShowLanding(false);
          setActiveTab('dashboard');
          window.history.pushState({}, '', '/dashboard');
          setCurrentPath('/dashboard');
        }}
        onSelectPlan={(planId) => {
          if (planId === 'free_trial') {
            safeSetItem('zid_intended_plan', planId);
            setAuthMode('signup');
            setShowLanding(false);
          } else {
            setPreAuthCheckoutPlan(planId);
            setShowLanding(false);
          }
        }}
        onLoginClick={() => {
          setAuthMode('login');
          setShowLanding(false);
        }}
        // `/` is now the marketplace, so the pricing page needs its own way
        // back to the shop floor.
        onGoToMarketplace={() => {
          setShowLanding(false);
          window.history.pushState({}, '', '/marketplace');
          setCurrentPath('/marketplace');
        }}
      />
    );
  }

  if (!isAuthenticated) {
    if (preAuthCheckoutPlan) {
      return (
        <PublicCheckout
          planId={preAuthCheckoutPlan}
          adminPaymentConfig={adminPaymentConfig}
          onPaymentSuccess={(txId: string, cycle: BillingCycle) => {
            // The paid term must survive the sign-up redirect, otherwise the
            // post-auth purchase is re-derived from the plan id and a yearly
            // payment would end up granting the legacy term.
            safeSetItem('zid_pre_payment', {
              planId: preAuthCheckoutPlan,
              txId,
              billingCycle: cycle,
              durationDays: cycle === 'yearly' ? 365 : 30
            });
            setPreAuthCheckoutPlan(null);
            setAuthMode('signup');
          }}
          onCancel={() => {
            setPreAuthCheckoutPlan(null);
            setShowLanding(true);
          }}
        />
      );
    }

    return (
      <AuthFlow
        onLoginSuccess={handleLoginSuccess}
        defaultMerchant={initialMerchant}
        initialMode={authMode}
      />
    );
  }

  // ── HARD BLOCK: no dashboard, no data, no bypass ─────────────────────────
  //
  // IMPORTANT: this branch returns BEFORE the dashboard render tree, so any
  // modal that lives further down in that tree is never mounted. That is
  // exactly why "Purchase a New Plan" did nothing: it called
  // setIsSubscriptionModalOpen(true) while <SubscriptionModal> sat below this
  // return. The modals the lock screen needs are therefore rendered HERE.
  if (isHardLocked) {
    // The official platform support inbox is always shown on the Seller Account
    // lock screen (Seller Account surface — not a tenant storefront).
    const supportEmail = String(platformSettings?.supportEmail || SUPPORT_EMAIL).trim() || SUPPORT_EMAIL;
    const supportPhone = String(platformSettings?.supportPhone || '').trim();
    const supportWhatsApp = String(platformSettings?.whatsappNumber || '').trim();
    const hasAnySupportChannel = Boolean(supportEmail || supportPhone || supportWhatsApp);

    return (
      <>
      <div className="min-h-screen flex items-center justify-center bg-[#181B26] text-slate-200 p-4 font-sans selection:bg-[#D4AF37] selection:text-slate-950">
        <div className="w-full max-w-md border border-[#3A435E] rounded-2xl p-8 bg-[#202533] shadow-2xl text-center">
          <div className={`w-16 h-16 rounded-full flex items-center justify-center mx-auto mb-5 ${subscriptionLock.reason === 'suspended' ? 'bg-red-500/10' : 'bg-amber-500/10'}`}>
            {subscriptionLock.reason === 'suspended'
              ? <Lock className="w-8 h-8 text-red-500" />
              : <ShieldAlert className="w-8 h-8 text-amber-400" />}
          </div>

          <h1 className="text-xl font-black text-white mb-2">
            {subscriptionLock.reason === 'suspended' ? 'Account Temporarily Locked' : 'Subscription Expired'}
          </h1>

          <p className="text-slate-400 text-sm leading-relaxed mb-4">
            {subscriptionLock.reason === 'suspended'
              ? 'Your account is temporarily locked. Your store dashboard and storefront operations are blocked until an administrator reinstates your account.'
              : 'Your subscription plan has expired. Your store dashboard and storefront operations are blocked until you purchase a new plan.'}
          </p>

          {subscriptionLock.expiryText && (
            <p className="text-xs font-mono text-slate-500 mb-4">
              Plan expiry: {subscriptionLock.expiryText}
              {typeof subscriptionLock.daysOverdue === 'number' && subscriptionLock.daysOverdue > 0
                ? ` (${subscriptionLock.daysOverdue} day${subscriptionLock.daysOverdue === 1 ? '' : 's'} ago)`
                : ''}
            </p>
          )}

          <div className="space-y-2.5 mb-5 text-left">
            <div className="flex items-start gap-2.5 text-xs text-slate-400">
              <span className="mt-0.5 text-red-400">✕</span>
              <span>Dashboard, products, orders and settings are blocked.</span>
            </div>
            <div className="flex items-start gap-2.5 text-xs text-slate-400">
              <span className="mt-0.5 text-red-400">✕</span>
              <span>Your public storefront will not accept new orders.</span>
            </div>
          </div>

          <div className="space-y-2.5">
            <button
              type="button"
              onClick={() => setIsSubscriptionModalOpen(true)}
              className="w-full inline-flex items-center justify-center gap-2 bg-gradient-to-r from-amber-500 to-amber-600 hover:from-amber-400 hover:to-amber-500 text-slate-950 font-black text-sm py-3.5 rounded-xl transition-all shadow-lg shadow-amber-600/20 cursor-pointer"
            >
              <CreditCard className="w-4 h-4" />
              Purchase a New Plan
            </button>
            <button
              type="button"
              onClick={() => setIsLockedSupportOpen(true)}
              className="w-full inline-flex items-center justify-center gap-2 bg-[#282E3F] hover:bg-[#32394E] text-slate-200 font-bold text-sm py-3.5 rounded-xl transition-all border border-[#3A435E] cursor-pointer"
            >
              <MessageCircle className="w-4 h-4" />
              Contact Admin
            </button>
            {/* "I already paid" — re-reads the authoritative record from the API
                so an approval made moments ago unlocks without a hard reload. */}
            <button
              type="button"
              onClick={handleCheckPaymentStatus}
              disabled={isCheckingPaymentStatus}
              className="w-full inline-flex items-center justify-center gap-2 bg-[#282E3F] hover:bg-[#32394E] text-slate-200 font-bold text-sm py-3.5 rounded-xl transition-all border border-[#3A435E] cursor-pointer disabled:opacity-50 disabled:cursor-wait"
            >
              {isCheckingPaymentStatus
                ? <><Loader2 className="w-4 h-4 animate-spin" /> Checking…</>
                : <><ArrowUpRight className="w-4 h-4" /> I've Already Paid — Refresh Status</>}
            </button>
            <button
              type="button"
              onClick={handleLogout}
              className="w-full inline-flex items-center justify-center gap-2 text-slate-500 hover:text-slate-300 font-medium text-xs py-2 transition-colors cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              Sign out
            </button>
          </div>
        </div>
      </div>

      {/* ── Contact Admin (lock screen) ──
          Uses the SAME platform support config the sidebar's Support panel
          reads, so the numbers are whatever the Super Admin actually set.
          Rendered here (not in the dashboard tree) so it can open while locked. */}
      {isLockedSupportOpen && (
        <div
          className="fixed inset-0 z-[10000] bg-black/70 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setIsLockedSupportOpen(false)}
        >
          <div
            className="relative bg-[#181B26] border border-[#2E3548] rounded-2xl shadow-2xl w-full max-w-md"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between p-5 border-b border-[#2E3548]">
              <div className="flex items-center gap-2.5">
                <MessageCircle className="w-5 h-5 text-[#E6C587]" />
                <h3 className="text-sm font-bold text-white">Contact Admin</h3>
              </div>
              <button
                type="button"
                onClick={() => setIsLockedSupportOpen(false)}
                className="text-slate-400 hover:text-white p-1 cursor-pointer"
                aria-label="Close"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-5 space-y-3 text-sm">
              <p className="text-slate-400 text-xs mb-1">
                {subscriptionLock.reason === 'suspended'
                  ? 'Ask the platform administrator to reinstate your store access.'
                  : 'Ask the platform administrator to renew or upgrade your plan.'}
              </p>
              {supportWhatsApp && (
                <a
                  href={`https://wa.me/${supportWhatsApp.replace(/[^0-9]/g, '')}`}
                  target="_blank"
                  rel="noreferrer"
                  className="flex items-center gap-3 p-3 bg-[#202533] border border-[#2E3548] rounded-xl text-slate-200 hover:border-emerald-500/40 transition"
                >
                  <MessageCircle className="w-4 h-4 text-emerald-400" />
                  <span className="font-medium">{supportWhatsApp}</span>
                  <span className="ml-auto text-[10px] uppercase tracking-wider text-slate-500">WhatsApp</span>
                </a>
              )}
              {supportPhone && (
                <a
                  href={`tel:${supportPhone}`}
                  className="flex items-center gap-3 p-3 bg-[#202533] border border-[#2E3548] rounded-xl text-slate-200 hover:border-[#D4AF37]/40 transition"
                >
                  <Phone className="w-4 h-4 text-[#E6C587]" />
                  <span className="font-medium">{supportPhone}</span>
                  <span className="ml-auto text-[10px] uppercase tracking-wider text-slate-500">Call</span>
                </a>
              )}
              {supportEmail && (
                <a
                  href={`mailto:${supportEmail}?subject=${encodeURIComponent(
                    subscriptionLock.reason === 'suspended'
                      ? 'Request to reinstate my store access'
                      : 'Request to renew my subscription plan'
                  )}`}
                  className="flex items-center gap-3 p-3 bg-[#202533] border border-[#2E3548] rounded-xl text-slate-200 hover:border-[#D4AF37]/40 transition"
                >
                  <Mail className="w-4 h-4 text-[#E6C587]" />
                  <span className="font-medium break-all">{supportEmail}</span>
                  <span className="ml-auto text-[10px] uppercase tracking-wider text-slate-500">Email</span>
                </a>
              )}
              {!hasAnySupportChannel && (
                <p className="text-slate-400 text-xs">
                  Support contact details have not been configured by the platform administrator yet.
                  Please use the email address you registered with to reach the platform team.
                </p>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ── Plans / checkout (lock screen) ──
          Mounted in THIS branch so "Purchase a New Plan" has something to open.
          Submitting a plan creates a pending request the Super Admin approves. */}
      <SubscriptionModal
        isOpen={isSubscriptionModalOpen}
        onClose={() => setIsSubscriptionModalOpen(false)}
        merchant={merchant}
        pendingRequests={pendingRequests}
        onConfirmSubscription={handleConfirmSubscription}
        adminPaymentConfig={adminPaymentConfig}
        initialPlanId={localStorage.getItem('zid_intended_plan') || undefined}
        plans={platformPlans}
      />
      </>
    );
  }

  return (
    <div className={`min-h-screen flex flex-col font-sans selection:bg-[#D4AF37] selection:text-slate-950 transition-colors duration-200 ${isDarkMode ? 'bg-[#0b0d13] text-slate-100' : 'bg-[#F4F6F9] text-slate-900'
      }`}>
      {/* Global Platform Announcement */}
      {platformAnnouncement.isActive && (
        <div className={`py-1.5 px-4 text-center text-[10px] font-black uppercase tracking-[0.1em] shadow-sm relative z-[100] ${platformAnnouncement.type === 'urgent' ? 'bg-red-600 text-white' :
          platformAnnouncement.type === 'warning' ? 'bg-orange-500 text-slate-950' :
            'bg-gradient-to-r from-amber-500 to-amber-600 text-slate-950'
          }`}>
          {platformAnnouncement.message}
        </div>
      )}

      {/* TRIAL EXPIRY LOCK SCREEN */}
      {isTrialExpired && (
        <div className="fixed inset-0 z-[9999] bg-[#0f172a] flex items-center justify-center p-4">
          <div className="max-w-md w-full bg-[#1e293b] border border-red-500/30 rounded-3xl p-8 text-center space-y-6 shadow-2xl">
            <div className="w-20 h-20 bg-red-500/10 rounded-full flex items-center justify-center mx-auto">
              <ShieldAlert className="w-10 h-10 text-red-500" />
            </div>
            <div className="space-y-2">
              <h2 className="text-2xl font-black text-white">ট্রায়াল শেষ হয়েছে!</h2>
              <p className="text-slate-400 text-sm leading-relaxed">
                আপনার ৩০ দিনের ফ্রি ট্রায়ালের মেয়াদ শেষ হয়েছে! দোকান চালু রাখতে এবং সেলস অব্যাহত রাখতে অনুগ্রহ করে একটি প্ল্যান বেছে নিন।
              </p>
            </div>
            <button
              onClick={() => setIsSubscriptionModalOpen(true)}
              className="w-full bg-indigo-600 hover:bg-indigo-500 text-white font-bold py-4 rounded-2xl transition-all shadow-lg shadow-indigo-600/20"
            >
              এখনই প্ল্যান বেছে নিন
            </button>
          </div>
        </div>
      )}

      {/* Trial Countdown Banner — STRICTLY for the initial trial state.
          `isTrialActive` is already false for any store with a paid plan id, and
          `isPaidPlan` additionally covers a MongoDB `subscription_status: ACTIVE`
          that the local profile has not caught up with yet. Belt-and-braces on
          purpose: an approved PRO PLAN store must never see this bar. */}
      {isTrialActive && !isPaidPlan && !dbReportsActive && (
        <div className="bg-indigo-600/10 border-b border-indigo-500/20 py-2.5 px-4">
          <div className="max-w-7xl mx-auto flex items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <div className="w-8 h-8 rounded-lg bg-indigo-600 flex items-center justify-center text-white">
                <Clock className="w-4 h-4" />
              </div>
              <p className="text-xs md:text-sm font-medium text-slate-200">
                আপনার ফ্রি ট্রায়ালের আর <span className="text-white font-black px-1.5 py-0.5 rounded bg-indigo-600/30 border border-indigo-500/30">{trialDaysRemaining} দিন</span> বাকি আছে। এখনই প্ল্যান বেছে নিন।
              </p>
            </div>
            <button
              onClick={() => setIsSubscriptionModalOpen(true)}
              className="hidden md:flex items-center gap-2 text-[10px] font-black uppercase tracking-wider text-indigo-400 hover:text-white transition-colors"
            >
              <span>View Plans</span>
              <ArrowUpRight className="w-3 h-3" />
            </button>
          </div>
        </div>
      )}

      <div className="flex-1 flex overflow-hidden">
        {/* Navigation Sidebar */}
        <Sidebar
          activeTab={activeTab}
          onSelectTab={setActiveTab}
          productSubTab={productSubTab}
          onSelectProductSubTab={setProductSubTab}
          customerSubTab={customerSubTab}
          onSelectCustomerSubTab={setCustomerSubTab}
          storeSubTab={storeSubTab}
          onSelectStoreSubTab={setStoreSubTab}
          settingsSubTab={settingsSubTab}
          onSelectSettingsSubTab={setSettingsSubTab}
          isOpenMobile={isMobileSidebarOpen}
          onCloseMobile={() => setIsMobileSidebarOpen(false)}
          // `null` = orders still hydrating → the Sidebar renders a subtle
          // pulsing placeholder instead of a flashing `0` counter.
          ordersBadgeCount={ordersHydrated ? orders.length : null}
          onOpenAdminLogin={() => setIsAdminLoginModalOpen(true)}
          isDarkMode={isDarkMode}
          platformSettings={platformSettings}
          // Drives the "social links configured" dot on the Social & Chat Setup
          // entry. The platform config cannot answer that for one store.
          merchant={merchant}
        />

        {/* Account locking is enforced by the HARD early-return gate at the top
            of this component (see `isHardLocked`), which unmounts the whole
            dashboard rather than painting an overlay on top of live controls.
            The former in-tree overlay was removed: it left the dashboard
            interactive underneath and used its own (narrower) expiry rule. */}

        {/* Main Content Area */}
        <div className="flex-1 flex flex-col min-w-0 overflow-y-auto bg-[#0b0d13]">
          {/* Top Sticky Header */}
          <Header
            merchant={merchant}
            orders={orders}
            products={products}
            merchants={allMerchants}
            pendingRequests={pendingRequests}
            platformSettings={platformSettings}
            isDarkMode={isDarkMode}
            onToggleTheme={handleToggleTheme}
            onOpenSubscriptionModal={() => setIsSubscriptionModalOpen(true)}
            onOpenStorefrontPreview={() => setIsStorefrontPreviewOpen(true)}
            onToggleCurrency={handleToggleCurrency}
            onLogout={handleLogout}
            onNavigateTab={setActiveTab}
            onOpenReturns={() => {
              setActiveTab('orders');
              setOrdersReturnsSignal((n) => n + 1);
            }}
            onQuickAddProduct={() => setActiveTab('products')}
            onToggleSidebarMobile={() => setIsMobileSidebarOpen(!isMobileSidebarOpen)}
          />

          {/* ── MERCHANT AI SUPPORT WIDGET ──
              The floating Zid AI live-chat button lives at the dashboard-layout
              level so it shows on EVERY merchant route, not just the home
              dashboard. Strictly separated from the customer Help & Support
              Center (storefront/marketplace only) — the two never render in the
              same surface. */}
          <ZidAiAssistant />

          {/* ── CUSTOMER SUPPORT SEPARATION ──
              The customer "Help & Support Center" modal (cancel/reject order,
              damaged item, …) is storefront/marketplace ONLY and is no longer
              rendered on merchant dashboard routes. The merchant's support
              surface is the Zid AI assistant (header pill + floating widget). */}

          {/* View Container */}
          <main className="p-4 lg:p-6 max-w-7xl w-full mx-auto space-y-6">
            {activeTab === 'dashboard' && (
              <DashboardView
                merchant={merchant}
                orders={orders}
                ordersHydrated={ordersHydrated}
                products={products}
                onNavigateTab={setActiveTab}
                onNavigateToSettings={(subTab) => {
                  // Onboarding checklist shortcut: Settings sub-tabs go to
                  // the settings view with the sub-tab preselected; the
                  // payment accounts setup lives on its own top-level tab.
                  if (subTab === 'payments') {
                    setActiveTab('payments');
                  } else {
                    setSettingsSubTab(subTab as SettingsSubTab);
                    setActiveTab('settings');
                  }
                }}
                onOpenSubscriptionModal={() => setIsSubscriptionModalOpen(true)}
              />
            )}

            {activeTab === 'orders' && (
              <OrdersView
                orders={orders}
                ordersHydrated={ordersHydrated}
                onUpdateOrders={handleUpdateOrders}
                // Background polls sync state ONLY — never POST the list back
                // (see OrdersViewProps.onSyncOrders for the loop this breaks).
                onSyncOrders={setOrders}
                setOrders={setOrders}
                /*
                 * IDENTITY MUST NEVER BE BLANK.
                 *
                 * `OrdersView`'s poll bails out with `if (!merchantId &&
                 * !storeSlug) return;` — so a merchant whose profile has no
                 * UUID `id` (created before ids were minted, or logged in via
                 * slug) never polled at all, and the table stayed empty while
                 * the orders were sitting in the database. The initial load
                 * above already falls back to the store code and slug, so the
                 * poll must use exactly the same identity. `GET /api/orders`
                 * treats these as an `$or` (never an AND), so sending more
                 * identifiers can only broaden the match, not narrow it.
                 */
                merchantId={merchant?.id || merchant?.storeCode || merchant?.storeSlug}
                storeSlug={merchant?.storeSlug || merchant?.id || merchant?.storeCode}
                // Page ID powers "Share to Messenger": the chat opens directly
                // when set; the invoice text is copied either way.
                facebookPageId={merchant?.integrationsConfig?.facebookPageId}
                openReturnsSignal={ordersReturnsSignal}
              />
            )}

            {activeTab === 'products' && (
              <ProductsView
                products={products}
                onUpdateProducts={setProducts}
                activeSubTab={productSubTab}
                onSelectSubTab={setProductSubTab}
                onOpenSubscriptionModal={() => setIsSubscriptionModalOpen(true)}
                merchant={merchant}
                platformSettings={platformSettings}
                codConfig={codConfig}
                couriers={couriers}
                onUpdateCodConfig={setCodConfig}
                onUpdateCouriers={setCouriers}
              />
            )}

            {activeTab === 'customers' && (
              <CustomersView
                customers={customers}
                onUpdateCustomers={handleUpdateCustomers}
                activeSubTab={customerSubTab}
                onSelectSubTab={setCustomerSubTab}
              />
            )}

            {activeTab === 'marketing' && (
              <MarketingView
                merchant={merchant}
                platformSettings={platformSettings}
                adminPaymentConfig={adminPaymentConfig}
                onOpenSubscriptionModal={() => setIsSubscriptionModalOpen(true)}
              />
            )}

            {(activeTab === 'whatsapp' || activeTab === 'apps') && (
              <AppsWhatsAppView merchant={merchant} platformSettings={platformSettings} onOpenSubscriptionModal={() => setIsSubscriptionModalOpen(true)} />
            )}

            {activeTab === 'store' && (
              <OnlineStoreView
                onOpenStorefrontPreview={() => setIsStorefrontPreviewOpen(true)}
                activeSubTab={storeSubTab}
                onSelectSubTab={setStoreSubTab}
                merchant={merchant}
                setMerchant={setMerchant}
                adminPaymentConfig={adminPaymentConfig}
                themePurchaseRequests={themePurchaseRequests}
                onAddThemePurchaseRequest={handleAddThemePurchaseRequest}
                isPremiumPlan={isPremiumPlan}
                onOpenSubscriptionModal={() => setIsSubscriptionModalOpen(true)}
                platformThemes={platformThemes}
              />
            )}

            {activeTab === 'analytics' && (
              <AnalyticsView orders={orders} />
            )}

            {activeTab === 'logistics' && (
              <LogisticsView
                merchant={merchant}
                couriers={couriers}
                codConfig={codConfig}
                onUpdateCouriers={setCouriers}
                onUpdateCodConfig={setCodConfig}
              />
            )}

            {activeTab === 'payments' && (
              <PaymentsView
                storeSlug={(merchant as any)?.storeSlug || (merchant as any)?.store_slug || ''}
                bankAccounts={bankAccounts}
                mobileBanking={mobileBanking}
                codConfig={codConfig}
                gatewayConfig={gatewayConfig}
                onUpdateBankAccounts={handleUpdateBankAccounts}
                onUpdateMobileBanking={handleUpdateMobileBanking}
                onUpdateCodConfig={setCodConfig}
                onUpdateGatewayConfig={setGatewayConfig}
              />
            )}

            {activeTab === 'wallet' && (
              <WalletView merchant={merchant} />
            )}

            {activeTab === 'financing' && (
              <FinancingView merchant={merchant} />
            )}

            {activeTab === 'growth' && (
              <GrowthView
                merchant={merchant}
                onSwitchToBilling={() => setActiveTab('billing')}
              />
            )}

            {activeTab === 'channels' && (
              <ChannelsView />
            )}

            {activeTab === 'settings' && (
              <SettingsView
                merchant={merchant}
                onUpdateMerchant={setMerchant}
                initialSubTab={settingsSubTab}
              />
            )}

            {activeTab === 'billing' && (
              <BillingView
                merchant={merchant}
                pendingRequests={pendingRequests}
                plans={platformPlans}
                onOpenSubscriptionModal={() => setIsSubscriptionModalOpen(true)}
                onBack={() => setActiveTab('settings')}
              />
            )}
          </main>
        </div>
      </div>

      {/* Subscription Plan Modal */}
      <SubscriptionModal
        isOpen={isSubscriptionModalOpen}
        onClose={() => setIsSubscriptionModalOpen(false)}
        merchant={merchant}
        pendingRequests={pendingRequests}
        onConfirmSubscription={handleConfirmSubscription}
        adminPaymentConfig={adminPaymentConfig}
        initialPlanId={localStorage.getItem('zid_intended_plan') || undefined}
        plans={platformPlans}
      />

      {/* Storefront Customer Preview Drawer Modal */}
      <StorefrontPreviewModal
        isOpen={isStorefrontPreviewOpen}
        onClose={() => setIsStorefrontPreviewOpen(false)}
        merchant={merchant}
        products={products}
        bankAccounts={bankAccounts}
        mobileBanking={mobileBanking}
      />

      {/* Admin Login Modal for In-App Preview */}
      {isAdminLoginModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-[#181B26] border border-[#2E3548] p-8 rounded-2xl max-w-md w-full space-y-6 shadow-2xl relative animate-in fade-in zoom-in-95 duration-200">
            <button
              onClick={() => setIsAdminLoginModalOpen(false)}
              className="absolute top-4 right-4 text-slate-400 hover:text-white cursor-pointer"
            >
              ✕
            </button>
            <div className="flex items-center gap-3">
              <div className="w-12 h-12 rounded-xl bg-red-500/20 border border-red-500/40 flex items-center justify-center text-red-400">
                <ShieldAlert className="w-6 h-6" />
              </div>
              <div>
                <h3 className="text-lg font-black text-white">Super Admin Portal Gateway</h3>
                <p className="text-xs text-slate-400">Enter authorization passcode to proceed.</p>
              </div>
            </div>

            {/* Same server-side verification as the full-page gateway above —
                see src/lib/adminAuth.ts and POST /api/admin/verify-pin. */}
            <form onSubmit={async (e) => {
              e.preventDefault();
              if (isVerifyingAdminPin) return;
              setIsVerifyingAdminPin(true);
              try {
                const result = await verifySuperAdminPin(adminPasswordInput);
                if (result.ok) {
                  setIsAdminAuthenticated(true);
                  setIsAdminLoginModalOpen(false);
                  setAdminLoginError('');
                  setAdminPasswordInput('');
                  setActiveTab('super_admin_portal');
                } else {
                  setAdminLoginError(result.error || 'Invalid Master Password / PIN.');
                }
              } finally {
                setIsVerifyingAdminPin(false);
              }
            }} className="space-y-4">
              <div>
                <label className="flex justify-between items-center text-xs font-semibold text-slate-300 mb-1.5">
                  <span>Master Password / PIN</span>
                </label>
                <input
                  type="password"
                  value={adminPasswordInput}
                  onChange={(e) => setAdminPasswordInput(e.target.value)}
                  placeholder="Enter admin password..."
                  className="w-full bg-[#202533] border border-[#3A435E] rounded-xl px-4 py-3 text-sm text-white focus:outline-none focus:border-[#D4AF37]"
                  required
                  autoFocus
                />
              </div>

              {adminLoginError && (
                <div className="bg-red-500/20 border border-red-500/40 text-red-400 p-3 rounded-xl text-xs font-bold whitespace-pre-wrap break-words">
                  {adminLoginError}
                </div>
              )}

              <div className="flex gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setIsAdminLoginModalOpen(false)}
                  className="flex-1 bg-[#202533] hover:bg-[#282E3F] text-slate-300 font-bold py-3 rounded-xl text-sm transition border border-[#3A435E] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isVerifyingAdminPin}
                  className="flex-1 bg-red-600 hover:bg-red-500 text-white font-bold py-3 rounded-xl text-sm transition shadow-lg shadow-red-600/30 cursor-pointer disabled:opacity-60 disabled:cursor-wait"
                >
                  {isVerifyingAdminPin ? 'Verifying…' : 'Unlock Admin Portal'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * REMOVED: MerchantSupportModalBody — the merchant-side "Help & Support Center"
 * reused the CUSTOMER storefront's SmartSupportPanel (cancel/reject order,
 * damaged item, …). That panel is customer-only now; the merchant's support
 * surface is the Zid AI assistant. Body kept as documentation marker.
 */
