import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { MerchantProfile, Order, Product } from '../../types';
import SafeImage from '../SafeImage';
import { fetchOnboardingStatus, completeOnboardingStep } from '../../lib/onboardingApi';
import type { OnboardingStatus } from '../../lib/onboardingApi';
// The canonical district list — the SAME one the Delivery Zones page and the
// checkout use, so the pickup point cannot save a district they do not know.
import { BANGLADESH_DISTRICTS, resolveSavedDistrict } from '../../../lib/deliveryZones';
import { 
  TrendingUp, 
  ShoppingBag, 
  Users, 
  Package, 
  Sparkles, 
  CheckCircle2, 
  ArrowUpRight, 
  ChevronRight, 
  CreditCard, 
  Truck, 
  Clock, 
  Plus, 
  ExternalLink,
  Globe,
  MapPin,
  Phone,
  Image as ImageIcon,
  X,
  Check,
  Layers,
  QrCode,
  Download,
  HelpCircle,
  CreditCard as CreditCardIcon,
  Store,
  Layout,
  Mail
} from 'lucide-react';
import { SUPPORT_EMAIL, SUPPORT_EMAIL_MAILTO } from '../../lib/supportEmail';
import { LineChart, Line, XAxis, YAxis, Tooltip, ResponsiveContainer } from 'recharts';
import { useToast } from '../ToastProvider';

interface DashboardViewProps {
  merchant: MerchantProfile;
  orders: Order[];
  /** False while the first /api/orders response is still in flight — the
   *  "Total Store Orders" KPI shows a pulsing placeholder instead of `0`. */
  ordersHydrated?: boolean;
  products: Product[];
  onNavigateTab: (tab: any) => void;
  onOpenSubscriptionModal: () => void;
  /** Jump straight to a Settings sub-tab (used by the onboarding checklist). */
  onNavigateToSettings?: (subTab: string) => void;
}

export const DashboardView: React.FC<DashboardViewProps> = ({
  merchant,
  orders,
  ordersHydrated = true,
  products,
  onNavigateTab,
  onOpenSubscriptionModal,
  onNavigateToSettings,
}) => {
  const toast = useToast();
  const totalSalesBDT = orders.reduce((sum, o) => sum + o.totalBDT, 0);

  // Dynamic Chart Logic
  const getLast7DaysSales = () => {
    const data = [];
    for (let i = 6; i >= 0; i--) {
      const date = new Date();
      date.setDate(date.getDate() - i);
      const dayName = date.toLocaleDateString('en-US', { weekday: 'short' });

      const salesForDay = orders
        .filter(o => new Date(o.createdAt).toDateString() === date.toDateString())
        .reduce((sum, o) => sum + o.totalBDT, 0);

      data.push({ day: dayName, salesBDT: salesForDay });
    }
    return data;
  };

  const dynamicSalesData = getLast7DaysSales();
  const topProducts = [...products].sort((a, b) => b.salesCount - a.salesCount).slice(0, 5);

  // Onboarding Step State
  //
  // These hold the VALUES a step is derived from, plus the server-computed
  // status. The checklist is no longer driven by local booleans: a step is
  // complete when the stored data says so, which is why the widget survives a
  // reload instead of resetting to "Pending".
  const storeSlug = String(merchant?.storeSlug || '').trim().toLowerCase();
  const [supportPhone, setSupportPhone] = useState(String((merchant as any)?.phone || (merchant as any)?.supportPhone || ''));
  const [pickupLocation, setPickupLocation] = useState(String(
    (merchant as any)?.pickupAddress || (merchant as any)?.pickup_address
      || (merchant as any)?.pickup_point || ''
  ));
  /**
   * The district the merchant's pickup point sits in.
   *
   * Seeded from the SAVED store district under EVERY spelling this step and the
   * settings form write, canonicalised to ONE district name (`resolveSavedDistrict`,
   * the same helper the server uses). It is never defaulted — a hardcoded
   * fallback here is how STEP 04 could save a district the merchant never chose —
   * and a plain district (e.g. "Dhaka") is preferred over an address that only
   * happens to mention a different one.
   */
  const savedDistrict = resolveSavedDistrict(merchant as any);
  const [pickupDistrict, setPickupDistrict] = useState(savedDistrict);
  const [brandLogo, setBrandLogo] = useState(merchant?.logoUrl || '');
  const [onboarding, setOnboarding] = useState<OnboardingStatus | null>(null);
  const [onboardingError, setOnboardingError] = useState<string | null>(null);
  const [savingStep, setSavingStep] = useState(false);

  // Modal Triggers
  const [activeModal, setActiveModal] = useState<'none' | 'phone' | 'location' | 'branding'>('none');
  const [tempInput, setTempInput] = useState('');

  /**
   * Auto-check the onboarding status ONCE per dashboard mount (or when the
   * store slug uniquely changes).
   *
   * The old dependency list included `products.length`, so every upstream
   * products refresh re-fired GET /api/onboarding/check-status in the
   * background — and App re-loads the product list whenever its identity
   * effect re-runs, so the endpoint was hammered repeatedly with no user
   * action. The product step needs no server round-trip anyway: `step1Complete`
   * below derives from the local `products` list, and every dashboard remount
   * (e.g. returning after adding a product) re-checks via the mount guard.
   * The fetched `onboarding` state is the response cache — nothing re-reads
   * the endpoint until the slug changes or the merchant saves a step.
   */
  const refreshOnboarding = useCallback(async (signal?: AbortSignal) => {
    if (!storeSlug) return;
    const status = await fetchOnboardingStatus(storeSlug, { signal });
    if (signal?.aborted) return;
    if (status.ok) {
      setOnboarding(status);
      setOnboardingError(null);
    } else if (status.error) {
      setOnboardingError(status.error);
    }
  }, [storeSlug]);

  //
  // Re-check when a SAVED merchant field that drives a step changes. Saving in
  // Settings / Payments calls `setMerchant` upstream, so this signature flips
  // and the checklist re-fetches the authoritative status immediately — the
  // progress bar reaches 100% without leaving the page.
  const onboardingMerchantSignature = JSON.stringify([
    (merchant as any)?.supportPhone, (merchant as any)?.phone, (merchant as any)?.contactPhone,
    (merchant as any)?.whatsappNumber,
    (merchant as any)?.pickupAddress, (merchant as any)?.pickup_address,
    (merchant as any)?.pickup_point, (merchant as any)?.pickupPoint,
    (merchant as any)?.address, (merchant as any)?.storeAddress,
    (merchant as any)?.storeDistrict, (merchant as any)?.baseCity,
    ((merchant as any)?.mobileBanking || []).map((w: any) => w?.number || '').join(','),
    ((merchant as any)?.bankAccounts || []).map((b: any) => b?.accountNumber || '').join(','),
  ]);
  // Remembers the last signature this mount saw. The FIRST render must NOT
  // fire (the slug-guarded mount effect above already issues exactly one GET);
  // only a genuine CHANGE — i.e. the merchant saved settings — triggers the
  // re-fetch here.
  const lastOnboardingSignatureRef = useRef<string>(onboardingMerchantSignature);
  useEffect(() => {
    if (!storeSlug) return;
    if (lastOnboardingSignatureRef.current === onboardingMerchantSignature) return;
    lastOnboardingSignatureRef.current = onboardingMerchantSignature;
    const controller = new AbortController();
    void refreshOnboarding(controller.signal);
    return () => controller.abort();
    // refreshOnboarding is memoised on the slug only; the signature is what
    // intentionally triggers the re-check after a settings save.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onboardingMerchantSignature]);

  // Slug this mount already checked. A remount (switching back to the
  // dashboard tab, or StrictMode's double-invoked effects in dev) creates a
  // fresh run, but the guard skips it when the SAME slug was already checked —
  // so each dashboard visit issues exactly one GET, and only a genuine
  // store change legitimately re-checks.
  const checkedOnboardingSlugRef = useRef<string>('');
  useEffect(() => {
    if (!storeSlug || checkedOnboardingSlugRef.current === storeSlug) return;
    checkedOnboardingSlugRef.current = storeSlug;
    const controller = new AbortController();
    void refreshOnboarding(controller.signal);
    return () => controller.abort();
  }, [storeSlug, refreshOnboarding]);

  /**
   * Keep the pickup form in step with the SAVED store data.
   *
   * After a save (or on a fresh mount) the store record is the only truth: the
   * address the step wrote (`pickup_address`) is what the field shows, so a
   * reload no longer comes back with an empty address, and the district is
   * never left pointing at whatever field happened to resolve first.
   */
  useEffect(() => {
    if (savedDistrict) setPickupDistrict(savedDistrict);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedDistrict]);
  useEffect(() => {
    const savedLocation = String(
      (merchant as any)?.pickupAddress || (merchant as any)?.pickup_address
        || (merchant as any)?.pickup_point || ''
    );
    if (savedLocation) setPickupLocation(savedLocation);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [(merchant as any)?.pickupAddress, (merchant as any)?.pickup_address, (merchant as any)?.pickup_point]);

  /**
   * Persist a step's value, then apply the recomputed status the server returns
   * (one authoritative response, rather than a guess at the new percentage).
   */
  const saveStep = useCallback(async (
    step: 'confirm_phone' | 'setup_branding' | 'pickup_point',
    value: string,
    extra: Record<string, unknown> = {}
  ) => {
    if (!storeSlug) return;
    setSavingStep(true);
    try {
      // Pass the merchant's email and id as well as the slug. The server uses
      // them as additional match keys, because a store created during signup may
      // be keyed by email — without them the step write matched no document and
      // the checklist could never reach 100%.
      const status = await completeOnboardingStep(storeSlug, step, value, {
        email: merchant?.email,
        store_id: (merchant as any)?.storeId,
        merchant_id: (merchant as any)?.merchantId || (merchant as any)?.id,
        ...extra,
      });
      if (status?.ok) {
        setOnboarding(status);
        setOnboardingError(null);
      } else {
        // Fall back to a fresh read so the UI is still truthful about progress.
        await refreshOnboarding();
      }
    } finally {
      setSavingStep(false);
    }
  }, [storeSlug, refreshOnboarding]);

  // ── Step completion, derived from the SERVER status ──────────────────────
  // The product step also falls back to the locally-loaded products list so the
  // checklist stays correct while the status request is still in flight.
  const stepById = useMemo(() => {
    const map = new Map<string, { completed: boolean; detail: string }>();
    for (const step of onboarding?.steps || []) map.set(step.id, step);
    return map;
  }, [onboarding]);

  const serverCompleted = useCallback(
    (id: string) => Boolean(stepById.get(id)?.completed),
    [stepById]
  );

  const step1Complete = serverCompleted('add_product') || products.length > 0;
  const step2Complete = serverCompleted('setup_branding') || !!brandLogo;

  //
  // Steps 03–05 fall back to the LOCAL merchant profile when the server status
  // has not landed yet (or flags a step incomplete even though the merchant
  // object already carries the saved value). Every alias the settings form and
  // the signup flow write is checked, so a step can never read "not set" while
  // the data actually exists in the tenant object.
  //
  const m = merchant as any;
  const hasPhone = [m?.supportPhone, m?.phone, m?.contactPhone, m?.whatsappNumber]
    .some((v) => String(v || '').trim() !== '');
  const step3Complete = serverCompleted('confirm_phone') || hasPhone;

  const hasPickup = [
    m?.pickupAddress, m?.pickup_address, m?.pickup_point, m?.pickupPoint,
    m?.storeAddress, m?.store_address, m?.address,
  ].some((v) => String(v || '').trim() !== '');
  // A base district on its own is NOT a pickup point: it can be a signup
  // default or a delivery-zone draft, and counting it marked STEP 04 complete
  // while the pickup location was still empty (and later “reset” to a district
  // the merchant never chose). The server applies the same rule.
  const step4Complete = serverCompleted('pickup_point') || hasPickup;

  const hasPaymentConfigured = (() => {
    // Flat field aliases the tenant record may carry.
    if ([
      m?.bkashNumber, m?.nagadNumber, m?.bankAccount, m?.paymentMethods,
      m?.payoutSettings, m?.paymentConfig, m?.payment_config,
    ].some((v) => {
      if (v == null) return false;
      if (typeof v === 'string') return v.trim() !== '';
      if (Array.isArray(v)) return v.length > 0;
      if (typeof v === 'object') return Object.keys(v).length > 0;
      return Boolean(v);
    })) return true;
    // Structured collections saved by the Merchant Payment Accounts Setup.
    const wallets = Array.isArray(m?.mobileBanking) ? m.mobileBanking : [];
    if (wallets.some((w: any) => String(w?.number || '').trim() !== '')) return true;
    const banks = Array.isArray(m?.bankAccounts) ? m.bankAccounts : [];
    if (banks.some((b: any) => String(b?.accountNumber || '').trim() !== '')) return true;
    return false;
  })();
  const step5Complete = serverCompleted('payment_setup') || hasPaymentConfigured;

  // Prefer the server's percentage (it counts all five steps); fall back to a
  // local computation before the first response lands. When the local alias
  // check finds MORE completed steps than the server did (the exact bug this
  // fixes — a saved phone/address/payment stuck on "not set"), the LOCAL count
  // wins, because it is derived from fresher data than the last status fetch.
  const stepBooleans = [step1Complete, step2Complete, step3Complete, step4Complete, step5Complete];
  const completedStepsCount = stepBooleans.filter(Boolean).length;
  const serverPercent = onboarding?.progress ?? 0;
  const localPercent = Math.round((completedStepsCount / 5) * 100);
  const onboardingPercent = !onboarding?.ok
    ? localPercent
    : (completedStepsCount === onboarding.completedCount ? serverPercent : localPercent);

  const stepDetail = (id: string, fallback: string) => stepById.get(id)?.detail || fallback;

  return (
    <div className="space-y-6 select-none bg-[#11141d] p-4 sm:p-6 rounded-3xl border border-glow-border shadow-inner">

      {/* Distinct Merchant Admin vs Customer Storefront Links */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* 1. Merchant Admin Dashboard Link */}
        <div className="bg-gradient-to-r from-[#11141d] to-[#161a26] border border-[#2a2f45] p-5 rounded-2xl flex flex-col justify-between gap-3 shadow-xl">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <span className="px-2 py-0.5 bg-[#8b5cf6]/20 text-[#8b5cf6] font-bold text-[10px] rounded uppercase tracking-widest border border-[#8b5cf6]/30">Merchant Portal</span>
              <span className="text-xs text-slate-400">দোকানদার অ্যাডমিন লিংক</span>
            </div>
            <h3 className="text-sm font-bold text-white">Your Admin Dashboard Link</h3>
            <p className="text-[11px] text-slate-400">Private management portal for managing your products, orders, settings, and analytics.</p>
          </div>

          <div className="space-y-2">
            <div className="flex items-center gap-2 bg-[#11141d] border border-[#2a2f45] px-3 py-2 rounded-xl text-[11px] font-mono text-[#e2e8f0] overflow-hidden">
              <Globe className="w-3.5 h-3.5 text-blue-400 shrink-0" />
              <span className="truncate">{window.location.origin}/dashboard/{merchant?.storeSlug || ''}</span>
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={() => {
                  navigator.clipboard.writeText(`${window.location.origin}/dashboard/${merchant?.storeSlug || ''}`);
                  toast.success('Merchant Dashboard URL copied to clipboard!');
                }}
                className="flex-1 px-3 py-2 bg-[#11141d] hover:bg-[#161a26] text-blue-300 border border-[#353b55] font-bold text-xs rounded-xl transition cursor-pointer flex items-center justify-center gap-1.5"
              >
                <Layers className="w-3.5 h-3.5" />
                <span>Copy Admin Link</span>
              </button>
              <a
                href={`/dashboard/${merchant?.storeSlug || ''}`}
                className="px-3 py-2 bg-[#8b5cf6] hover:bg-[var(--glow-active)] text-white font-bold text-xs rounded-xl transition cursor-pointer flex items-center justify-center gap-1.5 shadow"
              >
                <span>Open Dashboard</span>
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
            </div>
          </div>
        </div>

        {/* 2. Customer Public Storefront Link */}
        <div className="bg-gradient-to-r from-[#11141d] to-[#161a26] border border-[#2a2f45] p-5 rounded-2xl flex flex-col justify-between gap-3 shadow-xl">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <span className="px-2 py-0.5 bg-emerald-500/20 text-emerald-400 font-bold text-[10px] rounded uppercase tracking-widest border border-emerald-500/30">Customer Store</span>
              <span className="text-xs text-slate-400">কাস্টমার শপিং লিংক</span>
            </div>
            <h3 className="text-sm font-bold text-[#8b5cf6]">Your Sharable Public Store Link</h3>
            <p className="text-[11px] text-slate-400">Share this unique store URL with buyers on Facebook, WhatsApp, or Instagram for shopping.</p>
          </div>

          <div className="space-y-2">
            <div className="flex items-center gap-2 bg-[#11141d] border border-[#2a2f45] px-3 py-2 rounded-xl text-[11px] font-mono text-[#e2e8f0] overflow-hidden">
              <Globe className="w-3.5 h-3.5 text-[#8b5cf6] shrink-0" />
              <span className="truncate">{window.location.origin}/e/{merchant?.storeSlug || ''}</span>
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={() => {
                  navigator.clipboard.writeText(`${window.location.origin}/e/${merchant?.storeSlug || ''}`);
                  toast.success('Customer Store URL copied to clipboard!');
                }}
                className="flex-1 px-3 py-2 bg-[#11141d] hover:bg-[#161a26] text-[#8b5cf6] border border-[#353b55] font-bold text-xs rounded-xl transition cursor-pointer flex items-center justify-center gap-1.5"
              >
                <Layers className="w-3.5 h-3.5" />
                <span>Copy Customer Link</span>
              </button>
              <a
                href={`/e/${merchant?.storeSlug || ''}`}
                target="_blank"
                rel="noopener noreferrer"
                className="px-3 py-2 bg-gradient-to-r from-[#8b5cf6] to-[#7c3aed] hover:from-[#8b5cf6] hover:to-[#8b5cf6] text-slate-950 font-black text-xs rounded-xl transition cursor-pointer flex items-center justify-center gap-1.5 shadow"
              >
                <span>Visit Customer Store</span>
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
            </div>
          </div>
        </div>
      </div>

      {/* Platform Support — Seller Dashboard support/contact section.
          Shows the official platform support inbox. This is the SELLER
          dashboard, never a customer-facing storefront. */}
      <div className="bg-[#11141d] border border-[#2a2f45] p-4 sm:p-5 rounded-2xl flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="flex items-start gap-3">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#8b5cf6]/15 text-[#a78bfa] border border-[#8b5cf6]/30">
            <HelpCircle className="w-4 h-4" />
          </span>
          <div>
            <h3 className="text-sm font-bold text-white">Need help with your Zid BD account?</h3>
            <p className="text-[11px] text-slate-400">Contact the official platform support team for onboarding, billing or dashboard help.</p>
          </div>
        </div>
        <a
          href={SUPPORT_EMAIL_MAILTO}
          className="inline-flex items-center justify-center gap-2 rounded-xl border border-[#353b55] bg-[#161a26] px-4 py-2.5 text-xs font-bold text-[#e2e8f0] transition hover:border-[#8b5cf6] hover:text-white"
        >
          <Mail className="w-3.5 h-3.5 text-[#a78bfa]" />
          <span className="break-all">{SUPPORT_EMAIL}</span>
        </a>
      </div>

      {/* Onboarding Setup Checklist (Zid-style 5 Steps) */}
      <div className="bg-[#11141d] border border-[#2a2f45] p-5 sm:p-6 rounded-2xl shadow-lg relative overflow-hidden">
        {/* Glow Accent */}
        <div className="absolute -top-12 -right-12 w-48 h-48 bg-[#8b5cf6]/10 rounded-full blur-2xl pointer-events-none" />

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-5 border-b border-[#2a2f45] pb-4">
          <div>
            <div className="flex items-center gap-2">
              <span className="text-xs font-bold text-slate-950 uppercase bg-[#8b5cf6] px-2.5 py-0.5 rounded border border-[#8b5cf6]/45">
                Onboarding Setup Checklist
              </span>
              <span className="text-xs text-slate-400 font-medium pl-1">
                {completedStepsCount} of {onboarding?.totalCount ?? 5} Steps Complete ({onboardingPercent}%)
              </span>
              {onboardingError && (
                <span className="text-[10px] text-amber-400/80 pl-1" title={onboardingError}>
                  · progress could not be synced
                </span>
              )}
            </div>
            <h2 className="text-xl font-extrabold text-[#8b5cf6] mt-2">Setup Your Zid Store</h2>
          </div>

          <div className="w-full sm:w-48 bg-[#161a26] p-1.5 rounded-xl border border-[#2a2f45]">
            <div className="flex justify-between text-[10px] text-slate-400 mb-1">
              <span>Overall Progress</span>
              <span className="font-bold text-[#8b5cf6]">{onboardingPercent}%</span>
            </div>
            <div className="w-full h-2 bg-[#11141d] rounded-full overflow-hidden border border-[#2a2f45]">
              <div 
                className="h-full bg-gradient-to-r from-[#8b5cf6] to-[#7c3aed] rounded-full transition-all duration-500"
                style={{ width: `${onboardingPercent}%` }}
              />
            </div>
          </div>
        </div>

        {/* 5 Steps Grid */}
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-5 gap-3">
          {/* Step 01: Add product */}
          <div className={`p-4 rounded-2xl border transition-all flex flex-col justify-between ${
            step1Complete 
              ? 'bg-[#161a26] border-[#8b5cf6]/40' 
              : 'bg-[#161a26]/60 border-amber-600/40 hover:border-amber-500'
          }`}>
            <div>
              <div className="flex items-center justify-between mb-2">
                <span className="text-[10px] font-mono font-bold text-slate-400 uppercase tracking-wider bg-[#11141d] px-2 py-0.5 rounded border border-[#2a2f45]">
                  Step 01
                </span>
                {step1Complete ? (
                  <CheckCircle2 className="w-4 h-4 text-[#8b5cf6]" />
                ) : (
                  <Clock className="w-4 h-4 text-amber-500" />
                )}
              </div>
              <h3 className="font-bold text-white text-xs mb-1">Add product</h3>
              <p className="text-[11px] text-slate-400 line-clamp-2">
                {stepDetail('add_product', `${products.length} Products listed in stock`)}
              </p>
            </div>
            <button
              onClick={() => onNavigateTab('products')}
              className={`mt-3 w-full py-2 px-3 font-bold text-[11px] rounded-xl flex items-center justify-center gap-1.5 transition ${
                step1Complete
                  ? 'bg-[#11141d] hover:bg-[#11141d] text-slate-400 border border-[#2a2f45]'
                  : 'bg-gradient-to-r from-[#8b5cf6] to-[#7c3aed] text-slate-950 border border-transparent shadow-lg shadow-[#8b5cf6]/10'
              }`}
            >
              <Package className="w-3.5 h-3.5" />
              <span>{step1Complete ? 'Manage Products' : 'Add First Product'}</span>
            </button>
          </div>

          {/* Step 02: Add your branding */}
          <div className={`p-4 rounded-2xl border transition-all flex flex-col justify-between ${
            step2Complete
              ? 'bg-[#161a26] border-[#8b5cf6]/40'
              : 'bg-[#161a26]/60 border-amber-600/40 shadow-[0_0_15px_rgba(217,119,6,0.1)]'
          }`}>
            <div>
              <div className="flex items-center justify-between mb-2">
                <span className="text-[10px] font-mono font-bold text-slate-400 uppercase tracking-wider bg-[#11141d] px-2 py-0.5 rounded border border-[#2a2f45]">
                  Step 02
                </span>
                {step2Complete ? (
                  <CheckCircle2 className="w-4 h-4 text-[#8b5cf6]" />
                ) : (
                  <Clock className="w-4 h-4 text-amber-500" />
                )}
              </div>
              <h3 className="font-bold text-white text-xs mb-1">Store Branding</h3>
              <p className="text-[11px] text-slate-400 line-clamp-2">
                {stepDetail('setup_branding', 'Logo, theme color & banners set')}
              </p>
            </div>
            <button
              onClick={() => {
                setTempInput(brandLogo);
                setActiveModal('branding');
              }}
              className={`mt-3 w-full py-2 px-3 font-bold text-[11px] rounded-xl flex items-center justify-center gap-1.5 transition ${
                step2Complete
                  ? 'bg-[#11141d] hover:bg-[#11141d] text-slate-400 border border-[#2a2f45]'
                  : 'bg-gradient-to-r from-[#8b5cf6] to-[#7c3aed] text-slate-950 border border-transparent shadow-lg shadow-[#8b5cf6]/10'
              }`}
            >
              <Layout className="w-3.5 h-3.5" />
              <span>{step2Complete ? 'Edit Branding' : 'Setup Branding'}</span>
            </button>
          </div>

          {/* Step 03: Confirm support phone number */}
          <div className={`p-4 rounded-2xl border transition-all flex flex-col justify-between ${
            step3Complete
              ? 'bg-[#161a26] border-[#8b5cf6]/40'
              : 'bg-[#161a26]/60 border-amber-600/40 shadow-[0_0_15px_rgba(217,119,6,0.1)]'
          }`}>
            <div>
              <div className="flex items-center justify-between mb-2">
                <span className="text-[10px] font-mono font-bold text-slate-400 uppercase tracking-wider bg-[#11141d] px-2 py-0.5 rounded border border-[#2a2f45]">
                  Step 03
                </span>
                {step3Complete ? (
                  <CheckCircle2 className="w-4 h-4 text-[#8b5cf6]" />
                ) : (
                  <Clock className="w-4 h-4 text-amber-500" />
                )}
              </div>
              <h3 className="font-bold text-white text-xs mb-1">Support Contact</h3>
              <p className="text-[11px] text-slate-400 truncate">
                {stepDetail('confirm_phone', supportPhone || 'Contact not set')}
              </p>
            </div>
            <button
              onClick={() => {
                // Navigate to the EXACT settings section that owns the support
                // phone field (Settings → General), so the merchant lands
                // directly on the form instead of a generic tab.
                if (onNavigateToSettings) {
                  onNavigateToSettings('settings_general');
                } else {
                  setTempInput(supportPhone);
                  setActiveModal('phone');
                }
              }}
              className={`mt-3 w-full py-2 px-3 font-bold text-[11px] rounded-xl flex items-center justify-center gap-1.5 transition ${
                step3Complete
                  ? 'bg-[#11141d] hover:bg-[#11141d] text-slate-400 border border-[#2a2f45]'
                  : 'bg-gradient-to-r from-[#8b5cf6] to-[#7c3aed] text-slate-950 border border-transparent shadow-lg shadow-[#8b5cf6]/10'
              }`}
            >
              <Phone className="w-3.5 h-3.5" />
              <span>{step3Complete ? 'Change Phone' : 'Confirm Phone'}</span>
            </button>
          </div>

          {/* Step 04: Set pickup location */}
          <div className={`p-4 rounded-2xl border transition-all flex flex-col justify-between ${
            step4Complete
              ? 'bg-[#161a26] border-[#8b5cf6]/40'
              : 'bg-[#161a26]/60 border-amber-600/40 shadow-[0_0_15px_rgba(217,119,6,0.1)]'
          }`}>
            <div>
              <div className="flex items-center justify-between mb-2">
                <span className="text-[10px] font-mono font-bold text-slate-400 uppercase tracking-wider bg-[#11141d] px-2 py-0.5 rounded border border-[#2a2f45]">
                  Step 04
                </span>
                {step4Complete ? (
                  <CheckCircle2 className="w-4 h-4 text-[#8b5cf6]" />
                ) : (
                  <Clock className="w-4 h-4 text-amber-500" />
                )}
              </div>
              <h3 className="font-bold text-white text-xs mb-1">Pickup Point</h3>
              <p className="text-[11px] text-slate-400 truncate">
                {stepDetail('pickup_point', pickupLocation || 'Location not set')}
              </p>
            </div>
            <button
              onClick={() => {
                // Always open this step's own district + address modal. It writes
                // the SAME fields as the Delivery Zones form (`pickup_address`,
                // `base_city`, `base_district`), so either entry point marks
                // STEP 04 complete. Navigating to Settings as well used to leave
                // two forms — one with the district, one without — writing over
                // each other, which is how STEP 04 appeared to reset.
                setTempInput(pickupLocation);
                setPickupDistrict(savedDistrict);
                setActiveModal('location');
              }}
              className={`mt-3 w-full py-2 px-3 font-bold text-[11px] rounded-xl flex items-center justify-center gap-1.5 transition ${
                step4Complete 
                  ? 'bg-[#11141d] hover:bg-[#11141d] text-slate-400 border border-[#2a2f45]' 
                  : 'bg-gradient-to-r from-[#8b5cf6] to-[#7c3aed] text-slate-950 border border-transparent shadow-lg shadow-[#8b5cf6]/10'
              }`}
            >
              <MapPin className="w-3.5 h-3.5" />
              <span>{step4Complete ? 'Update Location' : 'Set Location'}</span>
            </button>
          </div>

          {/* Step 05: Setup payment & domain */}
          <div className={`p-4 rounded-2xl border transition-all flex flex-col justify-between ${
            step5Complete 
              ? 'bg-[#161a26] border-[#8b5cf6]/40' 
              : 'bg-[#161a26]/60 border-amber-600/40 shadow-[0_0_15px_rgba(217,119,6,0.1)]'
          }`}>
            <div>
              <div className="flex items-center justify-between mb-2">
                <span className="text-[10px] font-mono font-bold text-slate-400 uppercase tracking-wider bg-[#11141d] px-2 py-0.5 rounded border border-[#2a2f45]">
                  Step 05
                </span>
                {step5Complete ? (
                  <CheckCircle2 className="w-4 h-4 text-[#8b5cf6]" />
                ) : (
                  <Clock className="w-4 h-4 text-amber-500" />
                )}
              </div>
              <h3 className="font-bold text-white text-xs mb-1">Payment & Finance</h3>
              <p className="text-[11px] text-slate-400 line-clamp-2">
                {stepDetail('payment_setup', 'bKash, Bank & Domain')}
              </p>
            </div>
            <button
              onClick={() => {
                // Navigate straight to the Merchant Payment Accounts Setup
                // (the section that saves bKash/Nagad/Bank details).
                if (onNavigateToSettings) {
                  onNavigateToSettings('payments');
                } else {
                  onNavigateTab('payments');
                }
              }}
              className={`mt-3 w-full py-2 px-3 font-bold text-[11px] rounded-xl flex items-center justify-center gap-1.5 transition ${
                step5Complete  
                  ? 'bg-[#11141d] hover:bg-[#11141d] text-slate-400 border border-[#2a2f45]' 
                  : 'bg-gradient-to-r from-[#8b5cf6] to-[#7c3aed] text-slate-950 border border-transparent shadow-lg shadow-[#8b5cf6]/10'
              }`}
            >
              <CreditCardIcon className="w-3.5 h-3.5" />
              <span>{step5Complete ? 'Manage Payments' : 'Setup Gateway'}</span>
            </button>
          </div>
        </div>
      </div>

      {/* Metrics Row */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-[#11141d] border border-[#2a2f45] p-5 rounded-2xl relative">
          <div className="flex justify-between items-center text-slate-400 text-xs mb-2">
            <span>Total Sales Revenue</span>
            <span className="text-[#8b5cf6] font-bold text-[10px] bg-[#8b5cf6]/10 px-2 py-0.5 rounded">+18.4%</span>
          </div>
          <div className="text-2xl font-black text-[#8b5cf6]">৳{totalSalesBDT.toLocaleString()} <span className="text-xs text-slate-400 font-normal">BDT</span></div>
          <p className="text-[11px] text-slate-400 mt-1">Direct to your bank & bKash</p>
        </div>

        <div className="bg-[#11141d] border border-[#2a2f45] p-5 rounded-2xl relative">
          <div className="flex justify-between items-center text-slate-400 text-xs mb-2">
            <span>Total Store Orders</span>
            <span className="text-amber-400 font-bold text-[10px] bg-amber-500/10 px-2 py-0.5 rounded">Real-time</span>
          </div>
          <div className="text-2xl font-black text-white">
            {ordersHydrated ? (
              orders.length
            ) : (
              <span className="animate-pulse text-slate-500" aria-label="Loading order count" aria-busy="true">…</span>
            )}
          </div>
          <p className="text-[11px] text-slate-400 mt-1">100% fulfillable via Steadfast</p>
        </div>

        <div className="bg-[#11141d] border border-[#2a2f45] p-5 rounded-2xl relative">
          <div className="flex justify-between items-center text-slate-400 text-xs mb-2">
            <span>Average Order Value</span>
            <span className="text-[#8b5cf6] font-bold text-[10px]">AOV</span>
          </div>
          <div className="text-2xl font-black text-white">৳0 <span className="text-xs text-slate-400 font-normal">BDT</span></div>
          <p className="text-[11px] text-slate-400 mt-1">Top category: None</p>
        </div>

        <div className="bg-[#11141d] border border-[#2a2f45] p-5 rounded-2xl relative">
          <div className="flex justify-between items-center text-slate-400 text-xs mb-2">
            <span>Storefront Conversion</span>
            <span className="text-[#8b5cf6] font-bold text-[10px]">0.00%</span>
          </div>
          <div className="text-2xl font-black text-white">0.00%</div>
          <p className="text-[11px] text-slate-400 mt-1">High conversion via bKash 1-tap</p>
        </div>
      </div>

      {/* Top Performing Products Card */}
      <div className="bg-[#11141d] border border-[#2a2f45] p-6 rounded-2xl shadow-lg">
        <h3 className="text-base font-bold text-white mb-4">Top Performing Products</h3>
        <div className="space-y-4">
          {topProducts.map((p) => (
            <div key={p.id} className="flex items-center gap-4 p-3 bg-[#161a26] rounded-xl border border-[#2a2f45]">
              <SafeImage src={p.image} alt={p.title} className="w-12 h-12 rounded-lg object-cover" />
              <div className="flex-1">
                <div className="text-sm font-bold text-white">{p.title}</div>
                <div className="text-xs text-slate-400">Sales: {p.salesCount}</div>
              </div>
              <div className="text-lg font-black text-[#8b5cf6]">৳{p.priceBDT.toLocaleString()}</div>
            </div>
          ))}
        </div>
      </div>

      {/* Main Grid: Sales Chart + Quick Merchant Actions */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Sales Chart */}
        <div className="lg:col-span-2 bg-[#11141d] border border-[#2a2f45] p-6 rounded-2xl space-y-4">
          <div className="flex justify-between items-center">
            <div>
              <h3 className="text-base font-bold text-white">Weekly Sales Volume (BDT ৳)</h3>
              <p className="text-xs text-slate-400">Merchant revenue trajectory</p>
            </div>
            <button 
              onClick={() => onNavigateTab('analytics')}
              className="text-xs text-[#8b5cf6] font-bold hover:underline flex items-center gap-1"
            >
              <span>Full Analytics</span>
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={dynamicSalesData}>
                <XAxis dataKey="day" stroke="#8C7A6B" fontSize={12} tickLine={false} />
                <YAxis stroke="#8C7A6B" fontSize={12} tickLine={false} />
                <Tooltip 
                  contentStyle={{ backgroundColor: '#161a26', borderColor: '#2a2f45', borderRadius: '12px', color: '#fff' }}
                  formatter={(val: any) => [`৳${val.toLocaleString()} BDT`, 'Sales']}
                />
                <Line type="monotone" dataKey="salesBDT" stroke="#8b5cf6" strokeWidth={3} dot={{ fill: '#8b5cf6' }} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </div>

        {/* Quick Shortcut Panel */}
        <div className="bg-[#11141d] border border-[#2a2f45] p-6 rounded-2xl space-y-4">
          <h3 className="text-base font-bold text-[#8b5cf6]">Quick Merchant Actions</h3>

          <div className="space-y-2 text-xs">
            <button
              onClick={() => onNavigateTab('products')}
              className="w-full bg-[#161a26] hover:bg-[#11141d] border border-[#2a2f45] p-3 rounded-xl flex items-center justify-between text-slate-200 transition cursor-pointer"
            >
              <div className="flex items-center gap-2.5">
                <Package className="w-4 h-4 text-[#8b5cf6]" />
                <span className="font-semibold">Add New Product</span>
              </div>
              <Plus className="w-4 h-4 text-slate-400" />
            </button>

            <button
              onClick={() => onNavigateTab('payments')}
              className="w-full bg-[#161a26] hover:bg-[#11141d] border border-[#2a2f45] p-3 rounded-xl flex items-center justify-between text-slate-200 transition cursor-pointer"
            >
              <div className="flex items-center gap-2.5">
                <CreditCard className="w-4 h-4 text-amber-500" />
                <span className="font-semibold">Manage bKash / Bank Accounts</span>
              </div>
              <ChevronRight className="w-4 h-4 text-slate-400" />
            </button>

            <button
              onClick={() => onNavigateTab('logistics')}
              className="w-full bg-[#161a26] hover:bg-[#11141d] border border-[#2a2f45] p-3 rounded-xl flex items-center justify-between text-slate-200 transition cursor-pointer"
            >
              <div className="flex items-center gap-2.5">
                <Truck className="w-4 h-4 text-[#8b5cf6]" />
                <span className="font-semibold">Steadfast Courier Integration</span>
              </div>
              <ChevronRight className="w-4 h-4 text-slate-400" />
            </button>

            <button
              onClick={onOpenSubscriptionModal}
              className="w-full bg-gradient-to-r from-[#8b5cf6]/20 to-[#8b5cf6]/20 border border-[#8b5cf6]/45 p-3 rounded-xl flex items-center justify-between text-[#8b5cf6] font-bold transition cursor-pointer"
            >
              <div className="flex items-center gap-2.5">
                <Sparkles className="w-4 h-4" />
                <span>Renew SaaS Plan (3/6/12 Mo)</span>
              </div>
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>

      {/* Recent Orders Table */}
      <div className="bg-[#11141d] border border-[#2a2f45] p-6 rounded-2xl space-y-4">
        <div className="flex justify-between items-center">
          <h3 className="text-base font-bold text-white">Recent Storefront Orders</h3>
          <button
            onClick={() => onNavigateTab('orders')}
            className="text-xs text-[#8b5cf6] font-bold hover:underline flex items-center gap-1"
          >
            <span>View All Orders</span>
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs text-slate-300">
            <thead className="bg-[#161a26] text-slate-400 uppercase text-[10px] tracking-wider border-b border-[#2a2f45]">
              <tr>
                <th className="p-3">Order Number</th>
                <th className="p-3">Customer</th>
                <th className="p-3">City / Zone</th>
                <th className="p-3">Payment Method</th>
                <th className="p-3">Total BDT</th>
                <th className="p-3">Fulfillment</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#2a2f45]">
              {orders.slice(0, 4).map((o) => (
                <tr key={o.id} className="hover:bg-[#11141d]">
                  <td className="p-3 font-mono font-bold text-white">{o.orderNumber}</td>
                  <td className="p-3 font-semibold text-slate-200">{o.customerName}</td>
                  <td className="p-3 text-slate-400">{o.customerCity} ({o.deliveryZone})</td>
                  <td className="p-3">
                    <span className="bg-[#161a26] px-2 py-0.5 rounded border border-[#2a2f45] font-bold text-slate-200">
                      {o.paymentMethod}
                    </span>
                  </td>
                  <td className="p-3 font-extrabold text-[#8b5cf6]">৳{o.totalBDT.toLocaleString()}</td>
                  <td className="p-3">
                    <span className="bg-[#8b5cf6]/20 text-[#8b5cf6] text-[10px] font-bold px-2 py-0.5 rounded-full">
                      {o.fulfillmentStatus}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Step Modal: Confirm Phone Number */}
      {activeModal === 'phone' && (
        <div className="fixed inset-0 bg-black/70 backdrop-blur-xs z-50 flex items-center justify-center p-4">
          <div className="bg-[#11141d] border border-[#2a2f45] w-full max-w-md rounded-2xl p-6 shadow-2xl">
            <div className="flex justify-between items-center mb-4 pb-3 border-b border-[#2a2f45]">
              <div className="flex items-center gap-2">
                <Phone className="w-5 h-5 text-[#8b5cf6]" />
                <h3 className="font-bold text-white text-base">Step 03: Support Phone Number</h3>
              </div>
              <button onClick={() => setActiveModal('none')} className="text-slate-400 hover:text-white">
                <X className="w-5 h-5" />
              </button>
            </div>
            <p className="text-xs text-slate-300 mb-4">
              Enter your store's primary customer support contact phone number. This will appear on storefront invoices and SMS notifications.
            </p>
            <div className="mb-4">
              <label className="block text-xs font-semibold text-slate-300 mb-1">Support Phone Number (BD)</label>
              <input
                type="text"
                value={tempInput}
                onChange={(e) => setTempInput(e.target.value)}
                placeholder="+880 1700-000000"
                className="w-full bg-[#161a26] border border-[#2a2f45] rounded-xl px-3 py-2 text-xs text-white focus:border-[#8b5cf6] focus:outline-none"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button 
                onClick={() => setActiveModal('none')} 
                className="px-4 py-2 bg-[#161a26] text-slate-300 rounded-xl text-xs font-bold border border-[#2a2f45]"
              >
                Cancel
              </button>
              <button 
                onClick={async () => {
                  const phone = tempInput || '';
                  setSupportPhone(phone);
                  setActiveModal('none');
                  // Persist the value, then apply the recomputed checklist.
                  await saveStep('confirm_phone', phone);
                }}
                disabled={savingStep}
                className="px-4 py-2 bg-gradient-to-r from-[#8b5cf6] to-[#7c3aed] text-slate-950 rounded-xl text-xs font-extrabold flex items-center gap-1 disabled:opacity-60"
              >
                <Check className="w-4 h-4" />
                <span>{savingStep ? 'Saving…' : 'Confirm Phone'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Step Modal: Set Pickup Location */}
      {activeModal === 'location' && (
        <div className="fixed inset-0 bg-black/70 backdrop-blur-xs z-50 flex items-center justify-center p-4">
          <div className="bg-[#11141d] border border-[#2a2f45] w-full max-w-md rounded-2xl p-6 shadow-2xl">
            <div className="flex justify-between items-center mb-4 pb-3 border-b border-[#2a2f45]">
              <div className="flex items-center gap-2">
                <MapPin className="w-5 h-5 text-[#8b5cf6]" />
                <h3 className="font-bold text-white text-base">Step 04: Shipment Pickup Location</h3>
              </div>
              <button onClick={() => setActiveModal('none')} className="text-slate-400 hover:text-white">
                <X className="w-5 h-5" />
              </button>
            </div>
            <p className="text-xs text-slate-300 mb-4">
              Set the exact warehouse or store address where Steadfast & Paperfly couriers will pick up package parcels.
            </p>
            <div className="mb-4">
              <label className="block text-xs font-semibold text-slate-300 mb-1">District / Base City</label>
              <select
                value={pickupDistrict}
                onChange={(e) => setPickupDistrict(e.target.value)}
                className="w-full bg-[#161a26] border border-[#2a2f45] rounded-xl px-3 py-2 text-xs text-white focus:border-[#8b5cf6] focus:outline-none"
              >
                <option value="">Select the district your pickup point is in</option>
                {BANGLADESH_DISTRICTS.map((district) => (
                  <option key={district} value={district}>{district}</option>
                ))}
              </select>
              <p className="mt-1 text-[10px] text-slate-400">
                This is the store&apos;s base district — it is the same one the Delivery Zones page and the
                checkout use, so it is saved together with the pickup address.
              </p>
            </div>
            <div className="mb-4">
              <label className="block text-xs font-semibold text-slate-300 mb-1">Pickup Address (Dhaka / BD)</label>
              <textarea
                rows={3}
                value={tempInput}
                onChange={(e) => setTempInput(e.target.value)}
                placeholder="Enter pickup address"
                className="w-full bg-[#161a26] border border-[#2a2f45] rounded-xl px-3 py-2 text-xs text-white focus:border-[#8b5cf6] focus:outline-none"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setActiveModal('none')}
                className="px-4 py-2 bg-[#161a26] text-slate-300 rounded-xl text-xs font-bold border border-[#2a2f45]"
              >
                Cancel
              </button>
              <button
                onClick={async () => {
                  const location = tempInput.trim();
                  // A district is REQUIRED: without one the checkout cannot pick
                  // a delivery zone, and the step would be marked complete while
                  // the store still shows an unrelated district.
                  if (!pickupDistrict) {
                    toast.error('Please choose the district your pickup point is in.');
                    return;
                  }
                  setPickupLocation(location);
                  setActiveModal('none');
                  // The district ALONE is enough to complete the step — the
                  // server writes it even when the address box is empty, and
                  // records it on the pickup fields too so a reload reads back
                  // exactly what was chosen here.
                  await saveStep('pickup_point', location, {
                    // The district the merchant picked here is the ONE source of
                    // truth for the store's base city / base district.
                    baseDistrict: pickupDistrict,
                    baseCity: pickupDistrict,
                    district: pickupDistrict,
                    pickupDistrict,
                  });
                  // Reload the authoritative status so the checklist reflects
                  // the save even if the response was partial.
                  await refreshOnboarding();
                  toast.success('Pickup point saved', {
                    description: location
                      ? `${location} — ${pickupDistrict}`
                      : `District saved: ${pickupDistrict}`,
                  });
                }}
                disabled={savingStep}
                className="px-4 py-2 bg-gradient-to-r from-[#8b5cf6] to-[#7c3aed] text-slate-950 rounded-xl text-xs font-extrabold flex items-center gap-1 disabled:opacity-60"
              >
                <Check className="w-4 h-4" />
                <span>{savingStep ? 'Saving…' : 'Save Location'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Step Modal: Branding Setup */}
      {activeModal === 'branding' && (
        <div className="fixed inset-0 bg-black/70 backdrop-blur-xs z-50 flex items-center justify-center p-4">
          <div className="bg-[#11141d] border border-[#2a2f45] w-full max-w-md rounded-2xl p-6 shadow-2xl">
            <div className="flex justify-between items-center mb-4 pb-3 border-b border-[#2a2f45]">
              <div className="flex items-center gap-2">
                <ImageIcon className="w-5 h-5 text-[#8b5cf6]" />
                <h3 className="font-bold text-white text-base">Step 02: Add Your Branding</h3>
              </div>
              <button onClick={() => setActiveModal('none')} className="text-slate-400 hover:text-white">
                <X className="w-5 h-5" />
              </button>
            </div>
            <p className="text-xs text-slate-300 mb-4">
              Add your store logo and banner image URL to personalize your Zid customer storefront.
            </p>
            <div className="mb-4 space-y-3">
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">Store Logo URL</label>
                <input
                  type="text"
                  value={tempInput}
                  onChange={(e) => setTempInput(e.target.value)}
                  placeholder="https://..."
                  className="w-full bg-[#161a26] border border-[#2a2f45] rounded-xl px-3 py-2 text-xs text-white focus:border-[#8b5cf6] focus:outline-none"
                />
              </div>
              {tempInput && (
                <div className="flex items-center gap-3 bg-[#161a26] p-2 rounded-xl border border-[#2a2f45]">
                  <SafeImage src={tempInput} alt="Preview" className="w-10 h-10 rounded-lg object-cover" />
                  <span className="text-[11px] text-slate-400">Logo Image Preview</span>
                </div>
              )}
            </div>
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setActiveModal('none')}
                className="px-4 py-2 bg-[#161a26] text-slate-300 rounded-xl text-xs font-bold border border-[#2a2f45]"
              >
                Cancel
              </button>
              <button
                onClick={async () => {
                  const logo = tempInput || '';
                  setBrandLogo(logo);
                  setActiveModal('none');
                  await saveStep('setup_branding', logo);
                  // Refresh onboarding status from server so UI reflects the saved step
                  const status = await fetchOnboardingStatus(storeSlug);
                  if (status) setOnboarding(status);
                }}
                disabled={savingStep}
                className="px-4 py-2 bg-gradient-to-r from-[#8b5cf6] to-[#7c3aed] text-slate-950 rounded-xl text-xs font-extrabold flex items-center gap-1 disabled:opacity-60"
              >
                <Check className="w-4 h-4" />
                <span>{savingStep ? 'Saving…' : 'Save Branding'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
