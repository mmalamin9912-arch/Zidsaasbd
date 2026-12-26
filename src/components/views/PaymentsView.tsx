import React, { useState } from 'react';
import { BankAccount, MobileBankingConfig, CodConfig, PaymentGatewayConfig } from '../../types';
import { useToast } from '../ToastProvider';
import { saveShippingConfig, loadShippingConfigWithMeta, formatShippingSaveError } from '../../lib/logisticsApi';
import { saveDeliveryConfigSnapshot } from '../../lib/deliveryConfig';
// Vendor Wallet — the commission ledger written at checkout by the multi-vendor
// order split (see `vendor_payouts` in lib/marketplace.ts).
import {
  fetchVendorPayouts,
  fetchCommissionRates,
  fetchVendorWallet,
  fetchCodLedger,
  fetchPayoutRequests,
  requestPayout,
  type VendorPayoutResponse,
  type VendorWallet,
  type CodLedgerResponse,
  type PayoutRequest,
  type PayoutRules,
} from '../../lib/marketplaceApi';
import type { CommissionRate } from '../../types';
// The canonical Bangladesh district list, shared with the storefront checkout
// so the merchant picks the SAME city names the customer selects.
import {
  BANGLADESH_DISTRICTS,
  SUB_DHAKA_AREAS,
  deliveryZoneLabels,
  deliveryZoneHints,
} from '../../../lib/deliveryZones';
import {
  CreditCard,
  Building2,
  Smartphone,
  DollarSign,
  Plus,
  Trash2,
  Edit3,
  CheckCircle2,
  Eye,
  EyeOff,
  Link as LinkIcon,
  QrCode,
  SmartphoneNfc,
  Sparkles,
  Info,
  Copy,
  ExternalLink,
  ShieldCheck,
  Wallet,
  RefreshCw,
  TrendingUp,
  Banknote,
  X,
  Loader2
} from 'lucide-react';

interface PaymentsViewProps {
  bankAccounts: BankAccount[];
  mobileBanking: MobileBankingConfig[];
  codConfig: CodConfig;
  gatewayConfig: PaymentGatewayConfig;
  /** Store whose settings are being edited — used to persist COD changes. */
  storeSlug?: string;
  onUpdateBankAccounts: (accounts: BankAccount[]) => void | Promise<boolean>;
  onUpdateMobileBanking: (configs: MobileBankingConfig[]) => void | Promise<boolean>;
  onUpdateCodConfig: (config: CodConfig) => void;
  onUpdateGatewayConfig: (config: PaymentGatewayConfig) => void;
}

/**
 * Coerce a stored fee to a non-negative finite number, or `null`.
 *
 * `null` means "this zone was never priced" and is deliberately distinct from
 * a saved ৳0 (a deliberate "free delivery"). Nothing here invents an amount:
 * an empty field simply has no price.
 */
function toNullableFee(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = typeof value === 'number' ? value : parseFloat(String(value));
  return Number.isFinite(n) && n >= 0 ? n : null;
}

export const PaymentsView: React.FC<PaymentsViewProps> = ({
  bankAccounts,
  mobileBanking,
  codConfig,
  gatewayConfig,
  storeSlug,
  onUpdateBankAccounts,
  onUpdateMobileBanking,
  onUpdateCodConfig,
  onUpdateGatewayConfig,
}) => {
  const toast = useToast();
  const [activeTab, setActiveTab] = useState<'banks' | 'mobile' | 'cod' | 'links' | 'gateways' | 'simulator' | 'wallet'>('mobile');

  // ── Vendor Wallet state ────────────────────────────────────────────────────
  // Payouts are created per CHILD order at checkout, so this panel only reads
  // them. A Super Admin disburses; the merchant sees gross, fee and net.
  const [payouts, setPayouts] = useState<VendorPayoutResponse | null>(null);
  const [payoutsLoading, setPayoutsLoading] = useState(false);
  const [commissionRules, setCommissionRules] = useState<CommissionRate[]>([]);

  // ── COD earnings (vendor_wallets / cod_ledger / payout_requests) ─────────
  const [wallet, setWallet] = useState<VendorWallet | null>(null);
  const [walletLoading, setWalletLoading] = useState(false);
  const [codLedger, setCodLedger] = useState<CodLedgerResponse>({
    ok: false, entries: [], summary: { count: 0, gross: 0, courier: 0, commission: 0, credit: 0 },
  });
  const [payoutRequests, setPayoutRequests] = useState<{
    ok: boolean; requests: PayoutRequest[]; summary: { pending_bdt: number; paid_bdt: number };
  }>({ ok: false, requests: [], summary: { pending_bdt: 0, paid_bdt: 0 } });
  const [payoutRules, setPayoutRules] = useState<PayoutRules>({ minAmountBDT: 500, reviewThresholdBDT: 50000 });

  // Request Payout modal
  const [isPayoutModalOpen, setIsPayoutModalOpen] = useState(false);
  const [payoutAmount, setPayoutAmount] = useState('');
  const [payoutMethod, setPayoutMethod] = useState('bKash');
  const [payoutAccount, setPayoutAccount] = useState('');
  const [payoutNotice, setPayoutNotice] = useState('');
  const [isSubmittingPayout, setIsSubmittingPayout] = useState(false);

  const loadWallet = React.useCallback(async () => {
    setPayoutsLoading(true);
    setWalletLoading(true);
    try {
      const [ledger, rates, walletRes, codRes, reqRes] = await Promise.all([
        fetchVendorPayouts({ storeSlug, limit: 200 }),
        fetchCommissionRates(),
        fetchVendorWallet({ storeSlug }),
        fetchCodLedger({ storeSlug, limit: 200 }),
        fetchPayoutRequests({ storeSlug, limit: 100 }),
      ]);
      setPayouts(ledger);
      setCommissionRules(rates.rates || []);
      setWallet(walletRes.wallet);
      if (walletRes.payout_rules) setPayoutRules(walletRes.payout_rules);
      setCodLedger(codRes);
      setPayoutRequests({ ok: reqRes.ok, requests: reqRes.requests, summary: reqRes.summary });
    } finally {
      setPayoutsLoading(false);
      setWalletLoading(false);
    }
  }, [storeSlug]);

  /**
   * Submit a withdrawal request.
   *
   * The server re-checks the balance atomically, so a stale `available_bdt`
   * on screen can never overdraw the wallet — the authoritative error is
   * shown verbatim and the wallet is re-read afterwards.
   */
  const handleSubmitPayout = async (e: React.FormEvent) => {
    e.preventDefault();
    setPayoutNotice('');
    const amount = Number(payoutAmount);
    if (!Number.isFinite(amount) || amount <= 0) {
      setPayoutNotice('Enter a valid withdrawal amount.');
      return;
    }
    if (amount < payoutRules.minAmountBDT) {
      setPayoutNotice(`The minimum withdrawal is ৳${payoutRules.minAmountBDT}.`);
      return;
    }
    if (amount > Number(wallet?.available_bdt ?? 0)) {
      setPayoutNotice(`You can withdraw up to ৳${Number(wallet?.available_bdt ?? 0).toLocaleString()}.`);
      return;
    }

    setIsSubmittingPayout(true);
    try {
      const result = await requestPayout({
        storeSlug,
        amountBDT: amount,
        method: payoutMethod,
        accountName: payoutAccount || undefined,
        accountNumber: payoutAccount || undefined,
      });
      if (!result.ok) {
        const details: string[] = [];
        if (result.reasonCode) details.push(`code: ${result.reasonCode}`);
        if (typeof result.availableBalance === 'number') details.push(`available: ৳${result.availableBalance.toLocaleString()}`);
        if (typeof result.settledCodBalance === 'number') details.push(`settled COD: ৳${result.settledCodBalance.toLocaleString()}`);
        if (typeof result.pendingPayouts === 'number') details.push(`payouts: ৳${result.pendingPayouts.toLocaleString()}`);
        const base = result.error || 'The payout request could not be created.';
        setPayoutNotice(details.length ? `${base} (${details.join(', ')})` : base);
        return;
      }
      toast.success('Payout requested', {
        description: `৳${amount.toLocaleString()} will be reviewed and disbursed to your ${payoutMethod} account.`,
      });
      if (result.wallet) setWallet(result.wallet);
      setIsPayoutModalOpen(false);
      setPayoutAmount('');
      setPayoutAccount('');
      await loadWallet();
    } finally {
      setIsSubmittingPayout(false);
    }
  };

  React.useEffect(() => {
    if (activeTab === 'wallet') void loadWallet();
  }, [activeTab, loadWallet]);

  /** The rule that applies to THIS store (vendor override → default). */
  const myCommissionRule = React.useMemo(() => {
    if (!commissionRules.length) return null;
    const vendorMatch = commissionRules.find((r) =>
      r.vendor_id && storeSlug && String(r.vendor_id).toLowerCase() === String(storeSlug).toLowerCase()
    );
    return vendorMatch || commissionRules.find((r) => r.is_default) || null;
  }, [commissionRules, storeSlug]);

  // Bank Form Modal State
  const [isBankModalOpen, setIsBankModalOpen] = useState(false);
  const [newBank, setNewBank] = useState<Partial<BankAccount>>({
    bankName: 'Dutch-Bangla Bank Limited (DBBL)',
    accountHolder: '',
    accountNumber: '',
    routingNumber: '',
    swiftCode: '',
    branchName: '',
    isVisibleAtCheckout: true,
    isPrimary: false,
  });

  // Mobile Editing State
  const [mobileConfigs, setMobileConfigs] = useState<MobileBankingConfig[]>(mobileBanking);

  React.useEffect(() => {
    setMobileConfigs(mobileBanking);
  }, [mobileBanking]);

  // COD State
  const [codForm, setCodForm] = useState<CodConfig>(codConfig);

  // Delivery-fee labels derived from the merchant's base city so the COD form
  // is never hardcoded to "Dhaka" (e.g. Khulna → "Inside Khulna Fee").
  const zoneLabels = React.useMemo(() => deliveryZoneLabels(codForm.baseCity), [
    codForm.baseCity,
  ]);
  const zoneHints = React.useMemo(() => deliveryZoneHints(codForm.baseCity), [
    codForm.baseCity,
  ]);

  // Payment Link Generator State
  const [linkAmount, setLinkAmount] = useState('');
  const [linkNote, setLinkNote] = useState('');
  const [generatedLink, setGeneratedLink] = useState('');
  const [copiedLink, setCopiedLink] = useState(false);

  // Gateway state
  const [gwForm, setGwForm] = useState<PaymentGatewayConfig>(gatewayConfig);

  React.useEffect(() => {
    setGwForm(gatewayConfig);
  }, [gatewayConfig]);

  const handleSaveGateway = (e: React.FormEvent) => {
    e.preventDefault();
    onUpdateGatewayConfig(gwForm);
  };

  // Checkout Preview Simulator State
  const [simSelectedMethod, setSimSelectedMethod] = useState<'bkash' | 'nagad' | 'rocket' | 'bank' | 'cod' | 'gateway'>('bkash');
  const [simCity, setSimCity] = useState<'Dhaka' | 'Savar' | 'Chittagong' | 'Sylhet'>('Dhaka');
  const [simAdvProvider, setSimAdvProvider] = useState<'bkash' | 'nagad' | 'rocket'>('bkash');
  const [simTxId, setSimTxId] = useState('');

  const handleAddBank = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newBank.accountHolder || !newBank.accountNumber) return;

    const accountToAdd: BankAccount = {
      id: `bank-${Date.now()}`,
      bankName: newBank.bankName || 'Dutch-Bangla Bank',
      accountHolder: newBank.accountHolder || '',
      accountNumber: newBank.accountNumber || '',
      routingNumber: newBank.routingNumber || '',
      swiftCode: newBank.swiftCode || '',
      branchName: newBank.branchName || 'Main Branch',
      isVisibleAtCheckout: newBank.isVisibleAtCheckout ?? true,
      isPrimary: bankAccounts.length === 0 ? true : (newBank.isPrimary ?? false),
    };

    const updated = [...bankAccounts, accountToAdd];
    onUpdateBankAccounts(updated);
    setIsBankModalOpen(false);
    setNewBank({
      bankName: 'Dutch-Bangla Bank Limited (DBBL)',
      accountHolder: '',
      accountNumber: '',
      routingNumber: '',
      swiftCode: '',
      branchName: '',
      isVisibleAtCheckout: true,
      isPrimary: false,
    });
  };

  const handleToggleBankVisibility = (id: string) => {
    const updated = bankAccounts.map((b) =>
      b.id === id ? { ...b, isVisibleAtCheckout: !b.isVisibleAtCheckout } : b
    );
    onUpdateBankAccounts(updated);
  };

  const handleDeleteBank = (id: string) => {
    const updated = bankAccounts.filter((b) => b.id !== id);
    onUpdateBankAccounts(updated);
  };

  const handleToggleMobile = (id: string) => {
    const updated = mobileConfigs.map((m) =>
      m.id === id ? { ...m, isEnabled: !m.isEnabled } : m
    );
    setMobileConfigs(updated);
    // Auto-update parent on toggle for immediate feedback
    onUpdateMobileBanking(updated);
  };

  const handleUpdateMobileField = (id: string, field: keyof MobileBankingConfig, val: any) => {
    const updated = mobileConfigs.map((m) =>
      m.id === id ? { ...m, [field]: val } : m
    );
    setMobileConfigs(updated);
  };

  const [isSavingMobile, setIsSavingMobile] = useState(false);
  const handleSaveMobileSettings = async () => {
    if (isSavingMobile) return;

    // The checkout only renders an ACTIVE wallet that has a number — saving an
    // active bKash with an empty number would silently show nothing to the
    // customer, so block the save and say exactly which card is incomplete.
    const missingNumber = mobileConfigs.filter((m) => m.isEnabled && !String(m.number || '').trim());
    if (missingNumber.length > 0) {
      const labels = missingNumber.map((m) => m.displayName || m.provider.toUpperCase()).join(', ');
      toast.error(`Add a merchant number for ${labels}, or switch it off before saving.`);
      return;
    }

    setIsSavingMobile(true);
    try {
      // `onUpdateMobileBanking` updates local state AND (in App.tsx) persists
      // the accounts to the database. Await it so the toast reports what
      // really happened instead of claiming a save that never left the
      // browser — the public storefront reads the DB, not localStorage.
      const result = onUpdateMobileBanking(mobileConfigs);
      const saved = result instanceof Promise ? await result : true;
      if (saved) {
        const activeCount = mobileConfigs.filter((m) => m.isEnabled && String(m.number || '').trim()).length;
        toast.success(
          activeCount > 0
            ? `Payment settings saved — ${activeCount} mobile payment method${activeCount === 1 ? '' : 's'} now live on your storefront checkout.`
            : 'Payment settings saved — Cash on Delivery remains available at checkout.',
        );
      } else {
        toast.error('Payment settings updated locally, but the database save failed. Please try again.');
      }
    } finally {
      setIsSavingMobile(false);
    }
  };

  const [isSavingCod, setIsSavingCod] = useState(false);
  /**
   * "Save COD Rules".
   *
   * WHY THIS ONE IS SO DEFENSIVE
   * ----------------------------
   * The advance-delivery toggle + amount are the ONE thing a merchant can set
   * here that also costs a CUSTOMER money at checkout, so "it looked saved but
   * never reached the database" is not an acceptable failure mode. This handler
   * therefore:
   *
   *   1. builds the advance values EXPLICITLY (`=== true` / `Number(...)`), so
   *      a boolean/string from the form can never be normalised to `undefined`;
   *   2. sends them inside the canonical `shippingConfig` object the store,
   *      storefront payload and `/api/store/shipping-config` all speak — and
   *      ALSO under their flat snake_case column names, which the route reads
   *      as a fallback (older servers only look at the top-level body);
   *   3. READS the config back and compares the advance fields, because a write
   *      that silently drops a column (schema drift on Supabase `stores`) still
   *      answers 200 OK;
   *   4. reports exactly what was stored, so a mismatch is visible instead of
   *      pretending the checkout will honour a value it never received.
   */
  const handleSaveCod = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSavingCod) return;
    setIsSavingCod(true);

    // Canonical, explicit values — the single source for both the write and the
    // read-back comparison.
    const advanceEnabled = codForm.requestAdvanceDeliveryCharge === true;
    const advanceAmount = (() => {
      const raw = codForm.advanceDeliveryChargeAmount;
      if (raw === '' || raw === null || raw === undefined) return 0;
      const n = Number(raw);
      return Number.isFinite(n) && n >= 0 ? n : 0;
    })();

    // Update local state first so the UI feels instant.
    onUpdateCodConfig(codForm);
    try {
      // This tab edits the SAME advance-delivery toggle the Logistics panel owns,
      // so it must be written to the SAME `shippingConfig` the storefront reads.
      // Without this the toggle looked saved here but reverted on the next load —
      // and the checkout kept asking for an advance the merchant had switched off.
      const saved = await saveShippingConfig(storeSlug, {
        requestAdvanceDeliveryCharge: advanceEnabled,
        advanceDeliveryChargeAmount: advanceAmount,
        insideDhakaFee: codForm.insideDhakaFee ?? '',
        outsideDhakaFee: codForm.outsideDhakaFee ?? '',
        subDhakaFee: codForm.subDhakaFee ?? '',
        // The merchant's OWN suburb selection — saved with the fee so the
        // checkout prices exactly the areas ticked here.
        subDhakaAreas: Array.isArray(codForm.subDhakaAreas) ? codForm.subDhakaAreas : [],
        freeShippingThreshold: codForm.freeShippingThreshold ?? '',
        maxOrderLimit: codForm.maxOrderLimit ?? '',
        isEnabled: codForm.isEnabled !== false,
        // The merchant's base city — the anchor for the checkout's zone
        // validation. Saved with the fees so both land in one write.
        baseCity: codForm.baseCity ?? '',
      });

      if (!saved) {
        toast.error(formatShippingSaveError('Cash on Delivery settings could not be saved to the database. Please try again.'));
        return;
      }

      // Read back what the store document now holds. A 200 OK is not proof: a
      // dropped `advance_amount` column returns 204 with nothing updated, and
      // the server's write-through cache would echo the value either way.
      const readBack = await loadShippingConfigWithMeta(storeSlug);
      const persisted = readBack?.config ?? null;
      const persistedEnabled = persisted?.requestAdvanceDeliveryCharge === true;
      const persistedAmount = Number(persisted?.advanceDeliveryChargeAmount ?? 0) || 0;
      const advanceInSync = persisted
        ? persistedEnabled === advanceEnabled && persistedAmount === advanceAmount
        : false;

      if (!persisted) {
        toast.error('Settings were written, but could not be read back. Reload the page to verify.');
        return;
      }

      if (readBack?.source === 'cache') {
        toast.error(
          'The settings were accepted but the store document does not hold them yet. ' +
          'Please reload and save again — the checkout reads the database, not this browser.',
        );
        return;
      }

      if (!advanceInSync) {
        toast.error(
          `The advance delivery charge did not persist (saved: ${advanceEnabled ? `ON ৳${advanceAmount}` : 'OFF'}, ` +
          `stored: ${persistedEnabled ? `ON ৳${persistedAmount}` : 'OFF'}). ` +
          'Check that the stores table has the advance_delivery_charge_enabled and advance_amount columns.',
        );
        return;
      }

      saveDeliveryConfigSnapshot(storeSlug, {
        ...codForm,
        ...persisted,
        isEnabled: codForm.isEnabled !== false,
      } as CodConfig);

      toast.success(
        persistedEnabled && persistedAmount > 0
          ? `Cash on Delivery settings saved — advance delivery charge of ৳${persistedAmount.toLocaleString()} is live at checkout.`
          : persistedEnabled
            ? 'Cash on Delivery settings saved — advance charge is ON (amount ৳0 → nothing collected upfront).'
            : 'Cash on Delivery settings saved — no advance payment required at checkout.',
      );
    } catch (err: any) {
      console.warn('[PaymentsView] COD save warning:', err?.message || err);
      toast.error('Cash on Delivery settings could not be saved. Please try again.');
    } finally {
      setIsSavingCod(false);
    }
  };

  const handleGenerateLink = (e: React.FormEvent) => {
    e.preventDefault();
    const storeUrl = window.location.origin;
    const link = `${storeUrl}/pay?amt=${linkAmount}&note=${encodeURIComponent(linkNote)}`;
    setGeneratedLink(link);
  };

  return (
    <div className="space-y-6">
      {/* Title & Concept Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 bg-[#202533] border border-[#2E3548] p-5 rounded-2xl">
        <div>
          <div className="flex items-center gap-2">
            <span className="bg-[#00D68F]/20 text-[#00D68F] text-xs font-bold px-2.5 py-0.5 rounded-full border border-[#00D68F]/30 uppercase">
              Direct Merchant Controls
            </span>
            <span className="text-xs text-slate-400">• No Escrow / 0% Platform Fees</span>
          </div>
          <h1 className="text-xl font-bold text-white mt-1">Merchant Payment Accounts Setup</h1>
          <p className="text-xs text-slate-400 mt-0.5">
            Configure your own Bank accounts, bKash, Nagad, Rocket numbers, and Cash on Delivery rules.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={() => setActiveTab('simulator')}
            className="bg-indigo-600/30 hover:bg-indigo-600/50 text-indigo-300 border border-indigo-500/40 font-semibold px-4 py-2 rounded-xl text-xs flex items-center gap-2 transition cursor-pointer"
          >
            <Eye className="w-4 h-4" />
            <span>Simulate Customer Checkout</span>
          </button>
        </div>
      </div>

      {/* Navigation Sub-Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-[#2E3548] pb-2">
        <button
          onClick={() => setActiveTab('mobile')}
          className={`px-4 py-2 rounded-xl font-bold text-xs flex items-center gap-2 transition cursor-pointer ${
            activeTab === 'mobile'
              ? 'bg-[#00D68F] text-slate-950'
              : 'bg-[#202533] text-slate-300 hover:text-white border border-[#2E3548]'
          }`}
        >
          <Smartphone className="w-4 h-4" />
          <span>bKash / Nagad / Rocket</span>
        </button>

        <button
          onClick={() => setActiveTab('banks')}
          className={`px-4 py-2 rounded-xl font-bold text-xs flex items-center gap-2 transition cursor-pointer ${
            activeTab === 'banks'
              ? 'bg-[#00D68F] text-slate-950'
              : 'bg-[#202533] text-slate-300 hover:text-white border border-[#2E3548]'
          }`}
        >
          <Building2 className="w-4 h-4" />
          <span>Bank Accounts ({bankAccounts.length})</span>
        </button>

        <button
          onClick={() => setActiveTab('cod')}
          className={`px-4 py-2 rounded-xl font-bold text-xs flex items-center gap-2 transition cursor-pointer ${
            activeTab === 'cod'
              ? 'bg-[#00D68F] text-slate-950'
              : 'bg-[#202533] text-slate-300 hover:text-white border border-[#2E3548]'
          }`}
        >
          <DollarSign className="w-4 h-4" />
          <span>Cash on Delivery (COD)</span>
        </button>

        <button
          onClick={() => setActiveTab('links')}
          className={`px-4 py-2 rounded-xl font-bold text-xs flex items-center gap-2 transition cursor-pointer ${
            activeTab === 'links'
              ? 'bg-[#00D68F] text-slate-950'
              : 'bg-[#202533] text-slate-300 hover:text-white border border-[#2E3548]'
          }`}
        >
          <LinkIcon className="w-4 h-4" />
          <span>Instant Payment Links</span>
        </button>

        <button
          onClick={() => setActiveTab('gateways')}
          className={`px-4 py-2 rounded-xl font-bold text-xs flex items-center gap-2 transition cursor-pointer ${
            activeTab === 'gateways'
              ? 'bg-[#00D68F] text-slate-950'
              : 'bg-[#202533] text-slate-300 hover:text-white border border-[#2E3548]'
          }`}
        >
          <CreditCard className="w-4 h-4" />
          <span>Payment Gateways</span>
        </button>

        <button
          onClick={() => setActiveTab('simulator')}
          className={`px-4 py-2 rounded-xl font-bold text-xs flex items-center gap-2 transition cursor-pointer ${
            activeTab === 'simulator'
              ? 'bg-indigo-600 text-white'
              : 'bg-[#202533] text-slate-300 hover:text-white border border-[#2E3548]'
          }`}
        >
          <Eye className="w-4 h-4" />
          <span>Checkout Preview Simulator</span>
        </button>

        <button
          onClick={() => setActiveTab('wallet')}
          className={`px-4 py-2 rounded-xl font-bold text-xs flex items-center gap-2 transition cursor-pointer ${
            activeTab === 'wallet'
              ? 'bg-[#00D68F] text-slate-950'
              : 'bg-[#202533] text-slate-300 hover:text-white border border-[#2E3548]'
          }`}
        >
          <Wallet className="w-4 h-4" />
          <span>Vendor Wallet</span>
        </button>
      </div>

      {/* TAB 7: Vendor Wallet — COD earnings, commission and payouts */}
      {activeTab === 'wallet' && (
        <div className="space-y-6">
          <div className="flex items-center justify-between flex-wrap gap-3">
            <div>
              <h3 className="text-lg font-black text-white flex items-center gap-2">
                <Wallet className="w-5 h-5 text-[#00D68F]" />
                Vendor Wallet &amp; COD Earnings
              </h3>
              <p className="text-xs text-slate-400">
                Each delivered COD parcel credits your wallet net of the courier fee and
                platform commission. Rates resolve vendor override {'>'} category {'>'} platform default.
              </p>
            </div>
            <button
              onClick={() => void loadWallet()}
              disabled={payoutsLoading}
              className="px-3 py-2 rounded-xl bg-[#202533] border border-[#2E3548] text-xs font-bold text-slate-300 hover:text-white flex items-center gap-2 disabled:opacity-60"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${payoutsLoading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          </div>

          {/* ── Available COD earnings + Request Payout ──────────────────── */}
          <div className="rounded-2xl border border-[#00D68F]/40 bg-gradient-to-br from-[#0f2a22] to-[#202533] p-5 flex flex-wrap items-end justify-between gap-4">
            <div>
              <div className="text-[10px] font-black uppercase tracking-widest text-emerald-300/80">
                Available COD Earnings
              </div>
              <div className="mt-1 text-3xl font-black text-white" data-testid="wallet-available">
                ৳{Number(wallet?.available_bdt ?? 0).toLocaleString('en-US', { maximumFractionDigits: 2 })}
              </div>
              <div className="mt-1 text-[11px] text-slate-400 space-x-3">
                <span>
                  Held in requests:{' '}
                  <span className="font-bold text-amber-300">
                    ৳{Number(wallet?.pending_payout_bdt ?? 0).toLocaleString()}
                  </span>
                </span>
                <span>
                  Lifetime paid:{' '}
                  <span className="font-bold text-slate-200">
                    ৳{Number(wallet?.lifetime_paid_bdt ?? 0).toLocaleString()}
                  </span>
                </span>
              </div>
            </div>
            <button
              onClick={() => {
                setPayoutAmount(String(Math.floor(Number(wallet?.available_bdt ?? 0)) || ''));
                setPayoutNotice('');
                setIsPayoutModalOpen(true);
              }}
              disabled={!wallet || Number(wallet.available_bdt ?? 0) < payoutRules.minAmountBDT}
              className="px-5 py-3 rounded-xl bg-[#00D68F] text-slate-950 text-xs font-black hover:bg-emerald-300 transition disabled:opacity-40 disabled:cursor-not-allowed flex items-center gap-2"
            >
              <Banknote className="w-4 h-4" />
              Request Payout
            </button>
          </div>

          {Number(wallet?.available_bdt ?? 0) > 0 && Number(wallet?.available_bdt ?? 0) < payoutRules.minAmountBDT && (
            <div className="text-[11px] text-amber-300/90 -mt-3">
              A minimum of ৳{payoutRules.minAmountBDT} is required to withdraw. Keep collecting — the balance rolls over.
            </div>
          )}

          {/* Wallet performance tiles */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            {[
              { label: 'COD settled', value: String(wallet?.cod_orders_count ?? 0) },
              { label: 'Lifetime credit', value: `৳${Number(wallet?.lifetime_credit_bdt ?? 0).toLocaleString()}` },
              { label: 'Courier fees', value: `৳${Number(wallet?.lifetime_courier_fee_bdt ?? 0).toLocaleString()}`, accent: 'text-amber-300' },
              { label: 'Platform fees', value: `৳${Number(wallet?.lifetime_commission_bdt ?? 0).toLocaleString()}`, accent: 'text-rose-300' },
            ].map((tile) => (
              <div key={tile.label} className="rounded-2xl border border-[#2E3548] bg-[#202533] p-4">
                <div className="text-[10px] font-black uppercase tracking-widest text-slate-500">{tile.label}</div>
                <div className={`mt-1 text-lg font-black ${tile.accent || 'text-white'}`}>{tile.value}</div>
              </div>
            ))}
          </div>

          {/* Applied commission rate */}
          {myCommissionRule && (
            <div className="rounded-2xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 flex items-center justify-between flex-wrap gap-2">
              <div className="flex items-center gap-2 text-xs text-emerald-200">
                <TrendingUp className="w-4 h-4" />
                <span className="font-bold">Your commission rate</span>
              </div>
              <div className="text-sm font-black text-emerald-300">
                {myCommissionRule.rate_percent}%
                {Number(myCommissionRule.flat_fee_bdt || 0) > 0 && (
                  <span className="text-xs font-bold text-emerald-200/80"> + ৳{myCommissionRule.flat_fee_bdt} / order</span>
                )}
              </div>
            </div>
          )}

          {/* Summary tiles */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            {[
              { label: 'Orders', value: String(payouts?.summary.total ?? 0) },
              { label: 'Gross sales', value: `৳${(payouts?.summary.gross_bdt ?? 0).toLocaleString()}` },
              { label: 'Platform fees', value: `৳${(payouts?.summary.commission_bdt ?? 0).toLocaleString()}`, accent: 'text-rose-300' },
              { label: 'Net payable', value: `৳${(payouts?.summary.net_bdt ?? 0).toLocaleString()}`, accent: 'text-[#00D68F]' },
            ].map((tile) => (
              <div key={tile.label} className="rounded-2xl border border-[#2E3548] bg-[#202533] p-4">
                <div className="text-[10px] font-black uppercase tracking-widest text-slate-500">{tile.label}</div>
                <div className={`mt-1 text-lg font-black ${tile.accent || 'text-white'}`}>{tile.value}</div>
              </div>
            ))}
          </div>

          {/* ── COD settlement ledger (cod_ledger) ──────────────────────── */}
          <div className="rounded-2xl border border-[#2E3548] bg-[#202533] overflow-hidden">
            <div className="px-4 py-3 border-b border-[#2E3548] flex items-center justify-between">
              <h4 className="text-xs font-black uppercase tracking-widest text-slate-300">
                COD settlements
              </h4>
              <span className="text-[10px] text-slate-500">
                {codLedger.summary.count} parcels · ৳{codLedger.summary.gross.toLocaleString()} collected
              </span>
            </div>
            {walletLoading && codLedger.entries.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-400">Loading settlements…</div>
            ) : codLedger.entries.length === 0 ? (
              <div className="p-10 text-center text-xs text-slate-400">
                No COD settlements yet. A parcel appears here the moment its delivery is confirmed
                by the courier webhook (or when you mark it Delivered).
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="text-left text-[10px] uppercase tracking-widest text-slate-500 border-b border-[#2E3548]">
                      <th className="px-4 py-3">Order</th>
                      <th className="px-4 py-3">Collected</th>
                      <th className="px-4 py-3">Courier fee</th>
                      <th className="px-4 py-3">Commission</th>
                      <th className="px-4 py-3">Credited</th>
                      <th className="px-4 py-3">Settled</th>
                    </tr>
                  </thead>
                  <tbody>
                    {codLedger.entries.map((row) => (
                      <tr key={row.id || row.order_number} className="border-b border-[#2E3548]/60 last:border-0">
                        <td className="px-4 py-3">
                          <div className="font-mono text-slate-200">{row.order_number}</div>
                          <div className="text-[10px] text-slate-500">{row.courier_name || 'Courier'}</div>
                        </td>
                        <td className="px-4 py-3 text-slate-200">৳{Number(row.gross_collected || 0).toLocaleString()}</td>
                        <td className="px-4 py-3 text-amber-300">−৳{Number(row.courier_fee || 0).toLocaleString()}</td>
                        <td className="px-4 py-3 text-rose-300">
                          −৳{Number(row.platform_commission || 0).toLocaleString()}
                          {row.commission_rate_percent != null && (
                            <span className="ml-1 text-[10px] text-slate-500">({row.commission_rate_percent}%)</span>
                          )}
                        </td>
                        <td className="px-4 py-3 font-black text-[#00D68F]">+৳{Number(row.vendor_credit || 0).toLocaleString()}</td>
                        <td className="px-4 py-3 text-slate-400">
                          {row.reconciled_at ? new Date(row.reconciled_at).toLocaleDateString() : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* ── Withdrawal requests (payout_requests) ───────────────────── */}
          <div className="rounded-2xl border border-[#2E3548] bg-[#202533] overflow-hidden">
            <div className="px-4 py-3 border-b border-[#2E3548] flex items-center justify-between">
              <h4 className="text-xs font-black uppercase tracking-widest text-slate-300">
                Payout requests
              </h4>
              <span className="text-[10px] text-slate-500">
                {payoutRequests.summary.pending_bdt > 0
                  ? `৳${payoutRequests.summary.pending_bdt.toLocaleString()} pending`
                  : 'Nothing pending'}
              </span>
            </div>
            {payoutRequests.requests.length === 0 ? (
              <div className="p-10 text-center text-xs text-slate-400">
                No withdrawal requests yet. Use “Request Payout” once your COD earnings settle.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="text-left text-[10px] uppercase tracking-widest text-slate-500 border-b border-[#2E3548]">
                      <th className="px-4 py-3">Request</th>
                      <th className="px-4 py-3">Amount</th>
                      <th className="px-4 py-3">Status</th>
                      <th className="px-4 py-3">Method</th>
                      <th className="px-4 py-3">Reference</th>
                    </tr>
                  </thead>
                  <tbody>
                    {payoutRequests.requests.map((row) => {
                      const cls =
                        row.status === 'paid' ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40'
                          : row.status === 'rejected' || row.status === 'cancelled' ? 'bg-rose-500/15 text-rose-300 border-rose-500/40'
                            : row.status === 'approved' ? 'bg-sky-500/15 text-sky-300 border-sky-500/40'
                              : 'bg-amber-500/15 text-amber-300 border-amber-500/40';
                      return (
                        <tr key={row.id || row.request_number} className="border-b border-[#2E3548]/60 last:border-0">
                          <td className="px-4 py-3 font-mono text-slate-200">{row.request_number}</td>
                          <td className="px-4 py-3 font-black text-white">৳{Number(row.amount_bdt || 0).toLocaleString()}</td>
                          <td className="px-4 py-3">
                            <span className={`px-2 py-0.5 rounded-md border text-[10px] font-black uppercase ${cls}`}>
                              {row.status}
                            </span>
                          </td>
                          <td className="px-4 py-3 text-slate-400">{row.method || '—'}</td>
                          <td className="px-4 py-3 font-mono text-slate-400">{row.payout_reference || '—'}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Per-order commission ledger (vendor_payouts) */}
          <div className="rounded-2xl border border-[#2E3548] bg-[#202533] overflow-hidden">
            <div className="px-4 py-3 border-b border-[#2E3548]">
              <h4 className="text-xs font-black uppercase tracking-widest text-slate-300">
                Order commission ledger
              </h4>
            </div>
            {payoutsLoading && !payouts ? (
              <div className="p-8 text-center text-xs text-slate-400">Loading payouts…</div>
            ) : (payouts?.payouts?.length ?? 0) === 0 ? (
              <div className="p-10 text-center text-xs text-slate-400">
                No payouts yet. They are created automatically when an order is placed for your store.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="text-left text-[10px] uppercase tracking-widest text-slate-500 border-b border-[#2E3548]">
                      <th className="px-4 py-3">Child order</th>
                      <th className="px-4 py-3">Gross</th>
                      <th className="px-4 py-3">Commission</th>
                      <th className="px-4 py-3">Net payout</th>
                      <th className="px-4 py-3">Status</th>
                      <th className="px-4 py-3">Reference</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(payouts?.payouts || []).map((row) => {
                      const statusCls =
                        row.status === 'paid' ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40'
                          : row.status === 'failed' ? 'bg-rose-500/15 text-rose-300 border-rose-500/40'
                            : row.status === 'processing' ? 'bg-amber-500/15 text-amber-300 border-amber-500/40'
                              : 'bg-slate-500/15 text-slate-300 border-slate-500/40';
                      return (
                        <tr key={row.id || row.child_order_id} className="border-b border-[#2E3548]/60 last:border-0">
                          <td className="px-4 py-3 font-mono text-slate-200">{row.child_order_number || row.child_order_id}</td>
                          <td className="px-4 py-3 text-slate-200">৳{Number(row.gross_amount_bdt || 0).toLocaleString()}</td>
                          <td className="px-4 py-3 text-rose-300">
                            ৳{Number(row.commission_bdt || 0).toLocaleString()}
                            <span className="ml-1 text-[10px] text-slate-500">({row.commission_rate_percent}%)</span>
                          </td>
                          <td className="px-4 py-3 font-black text-[#00D68F]">৳{Number(row.net_payout_bdt || 0).toLocaleString()}</td>
                          <td className="px-4 py-3">
                            <span className={`px-2 py-0.5 rounded-md border text-[10px] font-black uppercase ${statusCls}`}>
                              {row.status}
                            </span>
                          </td>
                          <td className="px-4 py-3 text-slate-400 font-mono">{row.payout_reference || '—'}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 1: Mobile Banking (bKash, Nagad, Rocket) */}
      {activeTab === 'mobile' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {mobileConfigs.map((mb) => {
              const isBkash = mb.provider === 'bkash';
              const isNagad = mb.provider === 'nagad';
              const isRocket = mb.provider === 'rocket';

              return (
                <div
                  key={mb.id}
                  className={`bg-[#202533] border rounded-2xl p-5 flex flex-col justify-between transition ${
                    mb.isEnabled ? 'border-[#00D68F]/50 shadow-md' : 'border-[#2E3548] opacity-90'
                  }`}
                >
                  <div>
                    {/* Header */}
                    <div className="flex justify-between items-center mb-4">
                      <div className="flex items-center gap-2">
                        <span className={`px-2.5 py-1 rounded-lg font-black text-xs text-white ${
                          isBkash ? 'bg-pink-600' : isNagad ? 'bg-orange-600' : 'bg-purple-600'
                        }`}>
                          {mb.provider.toUpperCase()}
                        </span>
                        <span className="text-xs font-bold text-white">
                          {isBkash ? 'bKash Direct' : isNagad ? 'Nagad Direct' : 'Rocket Direct'}
                        </span>
                      </div>

                      <label className="relative inline-flex items-center cursor-pointer">
                        <input
                          type="checkbox"
                          checked={mb.isEnabled}
                          onChange={() => handleToggleMobile(mb.id)}
                          className="sr-only peer"
                        />
                        <div className="w-9 h-5 bg-[#181B26] peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-[#00D68F]"></div>
                      </label>
                    </div>

                    {/* Controls */}
                    <div className="space-y-3 text-xs">
                      <div>
                        <div className="flex justify-between items-center mb-1">
                          <label className="block text-slate-400">Account Type</label>
                          {!mb.isEnabled && <span className="text-[10px] text-amber-400">(Configurable while off)</span>}
                        </div>
                        <select
                          value={mb.accountType}
                          onChange={(e) => handleUpdateMobileField(mb.id, 'accountType', e.target.value)}
                          className="w-full bg-[#181B26] border border-[#3A435E] rounded-xl px-3 py-2 text-white font-semibold focus:outline-none focus:border-[#00D68F]"
                        >
                          <option value="Personal">Personal Number</option>
                          <option value="Agent">Agent Number</option>
                          <option value="Merchant">Merchant Account</option>
                        </select>
                      </div>

                      <div>
                        <label className="block text-slate-400 mb-1">Merchant Mobile Number</label>
                        <input
                          type="text"
                          value={mb.number}
                          onChange={(e) => handleUpdateMobileField(mb.id, 'number', e.target.value)}
                          className="w-full bg-[#181B26] border border-[#3A435E] rounded-xl px-3 py-2 text-white font-mono font-bold focus:outline-none focus:border-[#00D68F]"
                          placeholder="01711223344"
                        />
                      </div>

                      {mb.accountType === 'Merchant' && (
                        <div>
                          <label className="block text-slate-400 mb-1">
                            {isBkash ? 'bKash' : isNagad ? 'Nagad' : 'Rocket'} Merchant API Secret Key
                          </label>
                          <input
                            type="password"
                            value={mb.merchantApiKey || ''}
                            onChange={(e) => handleUpdateMobileField(mb.id, 'merchantApiKey', e.target.value)}
                            className="w-full bg-[#181B26] border border-[#3A435E] rounded-xl px-3 py-2 text-white font-mono focus:outline-none focus:border-[#00D68F]"
                            placeholder={`${mb.provider}_live_sec_xxx`}
                          />
                        </div>
                      )}

                      <div>
                        <label className="block text-slate-400 mb-1">Customer Cash-out / Charge Fee (%)</label>
                        <input
                          type="number"
                          step="0.1"
                          value={mb.chargePercentage}
                          onChange={(e) => handleUpdateMobileField(mb.id, 'chargePercentage', parseFloat(e.target.value) || 0)}
                          className="w-full bg-[#181B26] border border-[#3A435E] rounded-xl px-3 py-2 text-white font-semibold focus:outline-none focus:border-[#00D68F]"
                        />
                      </div>

                      <div>
                        <label className="block text-slate-400 mb-1">Checkout Instruction Note</label>
                        <textarea
                          rows={2}
                          value={mb.instructions}
                          onChange={(e) => handleUpdateMobileField(mb.id, 'instructions', e.target.value)}
                          placeholder="e.g. Please send the money to the number above and provide the TrxID for verification."
                          className="w-full bg-[#181B26] border border-[#3A435E] rounded-xl p-2 text-slate-200 text-xs focus:outline-none focus:border-[#00D68F]"
                        />
                      </div>

                      <div className="flex items-center justify-between">
                        <label className="text-slate-400 text-xs">Require Transaction ID (TrxID)</label>
                        <label className="relative inline-flex items-center cursor-pointer">
                          <input
                            type="checkbox"
                            checked={mb.requireTrxId}
                            onChange={(e) => handleUpdateMobileField(mb.id, 'requireTrxId', e.target.checked)}
                            className="sr-only peer"
                          />
                          <div className="w-9 h-5 bg-[#181B26] peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-[#00D68F]"></div>
                        </label>
                      </div>

                      <div className="flex items-center justify-between">
                        <label className="text-slate-400 text-xs">Allow Advance Delivery Payment</label>
                        <label className="relative inline-flex items-center cursor-pointer">
                          <input
                            type="checkbox"
                            checked={mb.canPayAdvanceCharge}
                            onChange={(e) => handleUpdateMobileField(mb.id, 'canPayAdvanceCharge', e.target.checked)}
                            className="sr-only peer"
                          />
                          <div className="w-9 h-5 bg-[#181B26] peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-[#00D68F]"></div>
                        </label>
                      </div>
                    </div>
                  </div>

                  <div className="mt-4 pt-3 border-t border-[#2E3548] flex justify-between items-center text-[11px] text-slate-400">
                    <span>Direct Deposit to: <strong className="text-white">{mb.number}</strong></span>
                    <span className={mb.isEnabled ? 'text-[#00D68F] font-bold' : 'text-slate-500'}>
                      {mb.isEnabled ? 'Active' : 'Disabled'}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="flex flex-col sm:flex-row sm:items-center gap-3 justify-end pt-4 border-t border-[#2E3548]">
            {/* Live summary of what the checkout will actually show. */}
            <p className="text-[11px] text-slate-400 mr-auto" data-testid="active-payments-summary">
              {(() => {
                const active = mobileConfigs.filter((m) => m.isEnabled && String(m.number || '').trim());
                return active.length > 0
                  ? `Live on checkout: ${active.map((m) => m.provider.toUpperCase()).join(' · ')} · Cash on Delivery`
                  : 'Live on checkout: Cash on Delivery only';
              })()}
            </p>
            {mobileConfigs.some((m) => m.isEnabled && !String(m.number || '').trim()) && (
              <p className="text-[11px] font-bold text-amber-400" role="alert">
                An active method is missing its merchant number.
              </p>
            )}
            <button
              onClick={handleSaveMobileSettings}
              disabled={isSavingMobile}
              className="bg-[#00D68F] hover:bg-[#00E699] disabled:opacity-60 disabled:cursor-wait text-slate-950 font-black px-8 py-3 rounded-xl text-sm transition shadow-lg shadow-[#00D68F]/20 flex items-center gap-2"
            >
              {isSavingMobile ? <Loader2 className="w-5 h-5 animate-spin" /> : <CheckCircle2 className="w-5 h-5" />}
              <span>{isSavingMobile ? 'Saving…' : 'Save Payment Settings'}</span>
            </button>
          </div>
        </div>
      )}

      {/* TAB 2: Bank Accounts Setup */}
      {activeTab === 'banks' && (
        <div className="space-y-6">
          <div className="flex justify-between items-center">
            <h3 className="text-base font-bold text-white">Merchant Bank Accounts (Direct Settlement)</h3>
            <button
              onClick={() => setIsBankModalOpen(true)}
              className="bg-[#00D68F] hover:bg-[#00E699] text-slate-950 font-bold px-4 py-2 rounded-xl text-xs flex items-center gap-1.5 cursor-pointer shadow-md"
            >
              <Plus className="w-4 h-4 stroke-[3]" />
              <span>Add New Bank Account</span>
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {bankAccounts.map((account) => (
              <div
                key={account.id}
                className="bg-[#202533] border border-[#2E3548] rounded-2xl p-5 relative space-y-3"
              >
                <div className="flex justify-between items-start">
                  <div>
                    <span className="text-xs text-[#00D68F] font-bold uppercase tracking-wider bg-[#00D68F]/10 px-2 py-0.5 rounded border border-[#00D68F]/20">
                      {account.bankName}
                    </span>
                    <h4 className="text-lg font-bold text-white mt-1">{account.accountHolder}</h4>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => handleToggleBankVisibility(account.id)}
                      className={`p-1.5 rounded-lg border text-xs flex items-center gap-1 ${
                        account.isVisibleAtCheckout 
                          ? 'border-[#00D68F]/40 bg-[#00D68F]/10 text-[#00D68F]' 
                          : 'border-slate-600 bg-[#181B26] text-slate-400'
                      }`}
                      title="Toggle visibility at customer storefront checkout"
                    >
                      {account.isVisibleAtCheckout ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                    </button>

                    <button
                      onClick={() => handleDeleteBank(account.id)}
                      className="p-1.5 rounded-lg border border-red-500/30 bg-red-500/10 text-red-400 hover:bg-red-500/20"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                <div className="bg-[#181B26] p-3 rounded-xl border border-[#2E3548] space-y-1.5 text-xs">
                  <div className="flex justify-between">
                    <span className="text-slate-400">Account Number:</span>
                    <span className="font-mono font-bold text-white">{account.accountNumber}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-400">Routing Number:</span>
                    <span className="font-mono text-slate-200">{account.routingNumber || 'N/A'}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-400">Swift Code:</span>
                    <span className="font-mono text-slate-200">{account.swiftCode || 'N/A'}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-400">Branch Name:</span>
                    <span className="text-slate-200">{account.branchName}</span>
                  </div>
                </div>

                <div className="flex justify-between items-center text-xs pt-1">
                  <span className="text-slate-400">Checkout Status:</span>
                  <span className={account.isVisibleAtCheckout ? 'text-[#00D68F] font-bold' : 'text-slate-500'}>
                    {account.isVisibleAtCheckout ? 'Visible to Customers at Checkout' : 'Hidden from Checkout'}
                  </span>
                </div>
              </div>
            ))}
          </div>

          {/* Bank Modal */}
          {isBankModalOpen && (
            <div className="fixed inset-0 bg-black/80 backdrop-blur-xs z-50 flex items-center justify-center p-4">
              <div className="bg-[#1D212E] border border-[#2E3548] rounded-2xl p-6 w-full max-w-lg space-y-4">
                <h3 className="text-lg font-bold text-white">Add Merchant Bank Account</h3>

                <form onSubmit={handleAddBank} className="space-y-3 text-xs">
                  <div>
                    <label className="block text-slate-300 mb-1">Bank Name</label>
                    <select
                      value={newBank.bankName}
                      onChange={(e) => setNewBank({ ...newBank, bankName: e.target.value })}
                      className="w-full bg-[#181B26] border border-[#3A435E] rounded-xl px-3 py-2 text-white"
                    >
                      <option>Dutch-Bangla Bank Limited (DBBL)</option>
                      <option>Eastern Bank PLC (EBL)</option>
                      <option>BRAC Bank PLC</option>
                      <option>The City Bank Limited</option>
                      <option>Islami Bank Bangladesh PLC</option>
                      <option>Prime Bank PLC</option>
                      <option>Mutual Trust Bank PLC</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-slate-300 mb-1">Account Holder Name *</label>
                    <input
                      type="text"
                      required
                      value={newBank.accountHolder}
                      onChange={(e) => setNewBank({ ...newBank, accountHolder: e.target.value })}
                      placeholder="e.g. My Store Enterprise"
                      className="w-full bg-[#181B26] border border-[#3A435E] rounded-xl px-3 py-2 text-white"
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-slate-300 mb-1">Account Number *</label>
                      <input
                        type="text"
                        required
                        value={newBank.accountNumber}
                        onChange={(e) => setNewBank({ ...newBank, accountNumber: e.target.value })}
                        placeholder="210.120.xxxxx"
                        className="w-full bg-[#181B26] border border-[#3A435E] rounded-xl px-3 py-2 text-white font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-slate-300 mb-1">Routing Number</label>
                      <input
                        type="text"
                        value={newBank.routingNumber}
                        onChange={(e) => setNewBank({ ...newBank, routingNumber: e.target.value })}
                        placeholder="090271421"
                        className="w-full bg-[#181B26] border border-[#3A435E] rounded-xl px-3 py-2 text-white font-mono"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-slate-300 mb-1">Swift Code</label>
                      <input
                        type="text"
                        value={newBank.swiftCode}
                        onChange={(e) => setNewBank({ ...newBank, swiftCode: e.target.value })}
                        placeholder="DBBLBDDH"
                        className="w-full bg-[#181B26] border border-[#3A435E] rounded-xl px-3 py-2 text-white font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-slate-300 mb-1">Branch Name</label>
                      <input
                        type="text"
                        value={newBank.branchName}
                        onChange={(e) => setNewBank({ ...newBank, branchName: e.target.value })}
                        placeholder="Gulshan 1 Branch, Dhaka"
                        className="w-full bg-[#181B26] border border-[#3A435E] rounded-xl px-3 py-2 text-white"
                      />
                    </div>
                  </div>

                  <div className="pt-2 flex items-center justify-end gap-3">
                    <button
                      type="button"
                      onClick={() => setIsBankModalOpen(false)}
                      className="px-4 py-2 bg-[#282E3F] text-slate-300 rounded-xl font-bold"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      className="px-5 py-2 bg-[#00D68F] text-slate-950 rounded-xl font-bold hover:bg-[#00E699]"
                    >
                      Save Account
                    </button>
                  </div>
                </form>
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 3: Cash on Delivery (COD) Rules */}
      {activeTab === 'cod' && (
        <form onSubmit={handleSaveCod} className="bg-[#202533] border border-[#2E3548] rounded-2xl p-6 space-y-6">
          <div className="flex justify-between items-center pb-4 border-b border-[#2E3548]">
            <div>
              <h3 className="text-base font-bold text-white">Cash on Delivery (COD) Configuration</h3>
              <p className="text-xs text-slate-400">Configure delivery fees and limits for Bangladeshi regions</p>
            </div>

            <label className="relative inline-flex items-center cursor-pointer">
              <input
                type="checkbox"
                checked={codForm.isEnabled}
                onChange={(e) => setCodForm({ ...codForm, isEnabled: e.target.checked })}
                className="sr-only peer"
              />
              <div className="w-11 h-6 bg-[#181B26] peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-[#00D68F]"></div>
            </label>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
            {/* Base City / District — the anchor for the checkout's zone
                validation. A customer in this city may only pick "Inside
                City"; anyone else is forced onto "Outside City". */}
            <div>
              <label className="block text-slate-300 mb-1 font-semibold">Base City / District</label>
              <select
                value={codForm.baseCity ?? ''}
                onChange={(e) => setCodForm({ ...codForm, baseCity: e.target.value })}
                className="w-full bg-[#181B26] border border-[#3A435E] rounded-xl px-4 py-2.5 text-white font-bold focus:outline-none focus:border-[#00D68F]"
              >
                <option value="">Not set — allow both delivery zones</option>
                {BANGLADESH_DISTRICTS.map((district) => (
                  <option key={district} value={district}>{district}</option>
                ))}
              </select>
              <p className="mt-1 text-[10px] text-slate-500">
                Your store&apos;s own city. Customers outside it are charged the Outside City rate.
                Sub-urban areas (Keraniganj, Savar, Tongi, …) always use the Sub-Dhaka fee.
              </p>
            </div>

            <div>
              <label className="block text-slate-300 mb-1 font-semibold">{zoneLabels.inside} (৳ BDT)</label>
              <input
                type="number"
                value={codForm.insideDhakaFee}
                onChange={(e) => setCodForm({ ...codForm, insideDhakaFee: e.target.value === '' ? '' : (parseInt(e.target.value) || 0) })}
                placeholder="e.g. 60"
                className="w-full bg-[#181B26] border border-[#3A435E] rounded-xl px-4 py-2.5 text-white font-bold placeholder:text-slate-600 focus:outline-none focus:border-[#00D68F]"
              />
              <p className="mt-1 text-[10px] text-slate-500">{zoneHints.inside}</p>
            </div>

            <div>
              <label className="block text-slate-300 mb-1 font-semibold">{zoneLabels.outside} (৳ BDT)</label>
              <input
                type="number"
                value={codForm.outsideDhakaFee}
                onChange={(e) => setCodForm({ ...codForm, outsideDhakaFee: e.target.value === '' ? '' : (parseInt(e.target.value) || 0) })}
                placeholder="e.g. 120"
                className="w-full bg-[#181B26] border border-[#3A435E] rounded-xl px-4 py-2.5 text-white font-bold placeholder:text-slate-600 focus:outline-none focus:border-[#00D68F]"
              />
              <p className="mt-1 text-[10px] text-slate-500">{zoneHints.outside}</p>
            </div>

            <div>
              <label className="block text-slate-300 mb-1 font-semibold">{zoneLabels.sub} (৳ BDT)</label>
              <input
                type="number"
                value={codForm.subDhakaFee}
                onChange={(e) => setCodForm({ ...codForm, subDhakaFee: e.target.value === '' ? '' : (parseInt(e.target.value) || 0) })}
                placeholder="e.g. 80"
                className="w-full bg-[#181B26] border border-[#3A435E] rounded-xl px-4 py-2.5 text-white font-bold placeholder:text-slate-600 focus:outline-none focus:border-[#00D68F]"
              />
              <p className="mt-1 text-[10px] text-slate-500">{zoneHints.sub}</p>
            </div>

            {/* ── Sub-areas around your district (comma-separated) ─────────────
                The merchant types the sub-areas / sub-districts around their
                base city (e.g. Dumuria, Phultala, Rupsha for Khulna). These are
                saved alongside the Sub-District fee and surfaced as selectable
                options at checkout; when a customer picks one, the Sub-District
                fee is applied automatically. ─────────────────────────────── */}
            <div>
              <label className="block text-slate-300 mb-1 font-semibold text-sm">
                Sub-Areas around {codForm.baseCity || 'your district'}
              </label>
              <input
                type="text"
                value={(codForm.subDhakaAreas || []).join(', ')}
                onChange={(e) => {
                  const areas = e.target.value
                    .split(',')
                    .map((a) => a.trim())
                    .filter(Boolean);
                  setCodForm({ ...codForm, subDhakaAreas: areas });
                }}
                placeholder="e.g. Dumuria, Phultala, Rupsha"
                className="w-full bg-[#181B26] border border-[#3A435E] rounded-xl px-4 py-2.5 text-white font-bold placeholder:text-slate-600 focus:outline-none focus:border-[#00D68F]"
              />
              <p className="mt-1 text-[10px] text-slate-500">
                Comma-separated sub-areas / sub-districts around your base city
                that carry the {zoneLabels.sub.toLowerCase()}. Leave blank to
                fall back to the built-in suburb list.
              </p>
            </div>
          </div>

          {/* ── Sub-Area selection ─────────────────────────────
              The MERCHANT decides exactly which areas count as "Sub-Area".
              Nothing is hardcoded on the storefront: the checkout matches the
              customer's selected area against THIS list (alias-aware, so
              "Savar Sadar" still matches "Savar") and applies the Sub-Area
              fee ONLY when the area is ticked here. Unticked areas pay the
              standard Inside-City fee. Leaving every box unticked means no
              area is treated as a Sub-Area. */}
          <div className="bg-[#181B26] border border-[#2E3548] p-4 rounded-xl space-y-3">
            <div className="flex items-center justify-between flex-wrap gap-2">
              <div>
                <span className="text-white font-semibold text-xs">Sub-Area / Suburb Areas</span>
                <p className="text-[10px] text-slate-500 mt-0.5">
                  Tick the areas that should pay the Sub-Area fee. Unticked areas pay the standard Inside-City fee.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setCodForm({ ...codForm, subDhakaAreas: [...SUB_DHAKA_AREAS] })}
                  className="px-3 py-1.5 rounded-lg bg-[#202533] border border-[#3A435E] text-slate-300 text-[10px] font-bold hover:border-[#00D68F] transition cursor-pointer"
                >
                  Select all
                </button>
                <button
                  type="button"
                  onClick={() => setCodForm({ ...codForm, subDhakaAreas: [] })}
                  className="px-3 py-1.5 rounded-lg bg-[#202533] border border-[#3A435E] text-slate-300 text-[10px] font-bold hover:border-rose-500 transition cursor-pointer"
                >
                  Clear all
                </button>
              </div>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-1.5">
              {SUB_DHAKA_AREAS.map((area) => {
                const checked = (codForm.subDhakaAreas || []).some(
                  (a) => a.toLowerCase().replace(/[^a-z0-9]/g, '') ===
                    area.toLowerCase().replace(/[^a-z0-9]/g, ''),
                );
                return (
                  <label
                    key={area}
                    className={`flex items-center gap-2 px-2.5 py-1.5 rounded-lg border text-[10px] font-semibold cursor-pointer transition ${
                      checked
                        ? 'bg-[#00D68F]/10 border-[#00D68F]/40 text-[#00D68F]'
                        : 'bg-[#202533] border-[#2E3548] text-slate-400 hover:border-[#3A435E]'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(e) => {
                        const current = codForm.subDhakaAreas || [];
                        // Compare on compacted keys so "Gazipur Sadar" vs
                        // "GazipurSadar" can never produce a duplicate entry.
                        const compact = (v: string) => v.toLowerCase().replace(/[^a-z0-9]/g, '');
                        const next = e.target.checked
                          ? [...current, area]
                          : current.filter((a) => compact(a) !== compact(area));
                        setCodForm({ ...codForm, subDhakaAreas: next });
                      }}
                      className="w-3.5 h-3.5 accent-[#00D68F] shrink-0"
                    />
                    <span className="truncate" title={area}>{area}</span>
                  </label>
                );
              })}
            </div>
            <p className="text-[10px] text-slate-500">
              Selected: <span className="text-slate-300 font-bold">{(codForm.subDhakaAreas || []).length}</span> of {SUB_DHAKA_AREAS.length} areas
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs pt-2">
            <div>
              <label className="block text-slate-300 mb-1 font-semibold">Free Shipping Threshold (৳ BDT Order Value)</label>
              <input
                type="number"
                value={codForm.freeShippingThreshold}
                onChange={(e) => setCodForm({ ...codForm, freeShippingThreshold: e.target.value === '' ? '' : (parseInt(e.target.value) || 0) })}
                placeholder="e.g. 2000"
                className="w-full bg-[#181B26] border border-[#3A435E] rounded-xl px-4 py-2.5 text-[#00D68F] font-bold placeholder:text-slate-600 focus:outline-none focus:border-[#00D68F]"
              />
            </div>

            <div className="bg-[#181B26] border border-[#2E3548] p-4 rounded-xl space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-white font-semibold">Advance Delivery Charge</span>
                <label className="relative inline-flex items-center cursor-pointer">
                  <input
                    type="checkbox"
                    checked={codForm.requestAdvanceDeliveryCharge}
                    onChange={(e) => setCodForm({ ...codForm, requestAdvanceDeliveryCharge: e.target.checked })}
                    className="sr-only peer"
                  />
                  <div className="w-9 h-5 bg-[#202533] peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-[#00D68F]"></div>
                </label>
              </div>
              {codForm.requestAdvanceDeliveryCharge && (
                <div>
                  <label className="block text-slate-400 mb-1 text-[10px]">Advance Amount (৳)</label>
                  <input
                    type="number"
                    value={codForm.advanceDeliveryChargeAmount}
                    onChange={(e) => setCodForm({ ...codForm, advanceDeliveryChargeAmount: e.target.value === '' ? '' : (parseInt(e.target.value) || 0) })}
                    placeholder="e.g. 150"
                    className="w-full bg-[#202533] border border-[#3A435E] rounded-xl px-3 py-2 text-white font-bold placeholder:text-slate-600 focus:outline-none focus:border-[#00D68F]"
                  />
                </div>
              )}
            </div>

            <div>
              <label className="block text-slate-300 mb-1 font-semibold">Max COD Order Value Limit (৳ BDT)</label>
              <input
                type="number"
                value={codForm.maxOrderLimit}
                onChange={(e) => setCodForm({ ...codForm, maxOrderLimit: e.target.value === '' ? '' : (parseInt(e.target.value) || 0) })}
                placeholder="e.g. 10000"
                className="w-full bg-[#181B26] border border-[#3A435E] rounded-xl px-4 py-2.5 text-white font-bold placeholder:text-slate-600 focus:outline-none focus:border-[#00D68F]"
              />
            </div>
          </div>

          <div>
            <label className="block text-slate-300 mb-1 font-semibold text-xs">Customer COD Instruction Note</label>
            <textarea
              rows={3}
              value={codForm.notes}
              onChange={(e) => setCodForm({ ...codForm, notes: e.target.value })}
              placeholder="e.g. Cash on delivery option is available. Please pay the delivery person when your order is delivered."
              className="w-full bg-[#181B26] border border-[#3A435E] rounded-xl p-3 text-white text-xs placeholder:text-slate-600 focus:outline-none focus:border-[#00D68F]"
            />
          </div>

          <div className="pt-2 flex justify-end">
            <button
              type="submit"
              disabled={isSavingCod}
              className="bg-[#00D68F] hover:bg-[#00E699] text-slate-950 font-bold px-6 py-2.5 rounded-xl text-xs cursor-pointer shadow-md disabled:opacity-60 disabled:cursor-not-allowed flex items-center gap-2"
            >
              {isSavingCod ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
              <span>{isSavingCod ? 'Saving…' : 'Save COD Rules'}</span>
            </button>
          </div>
        </form>
      )}

      {/* TAB 4: Instant Payment Links Generator */}
      {activeTab === 'links' && (
        <div className="bg-[#202533] border border-[#2E3548] rounded-2xl p-6 space-y-6">
          <div>
            <h3 className="text-base font-bold text-white flex items-center gap-2">
              <LinkIcon className="w-5 h-5 text-[#00D68F]" />
              Social Commerce Payment Link Generator
            </h3>
            <p className="text-xs text-slate-400">Generate direct custom payment links for Facebook Page & Instagram DM customers.</p>
          </div>

          <form onSubmit={handleGenerateLink} className="space-y-4 max-w-xl">
            <div className="grid grid-cols-2 gap-4 text-xs">
              <div>
                <label className="block text-slate-300 mb-1 font-semibold">Payment Amount (৳ BDT)</label>
                <input
                  type="number"
                  required
                  value={linkAmount}
                  onChange={(e) => setLinkAmount(e.target.value)}
                  placeholder="e.g. 1500"
                  className="w-full bg-[#181B26] border border-[#3A435E] rounded-xl px-4 py-2.5 text-white font-bold text-sm focus:outline-none focus:border-[#00D68F]"
                />
              </div>

              <div>
                <label className="block text-slate-300 mb-1 font-semibold">Note / Order Ref</label>
                <input
                  type="text"
                  required
                  value={linkNote}
                  onChange={(e) => setLinkNote(e.target.value)}
                  placeholder="e.g. Invoice #2034 / Custom Order"
                  className="w-full bg-[#181B26] border border-[#3A435E] rounded-xl px-4 py-2.5 text-white focus:outline-none focus:border-[#00D68F]"
                />
              </div>
            </div>

            <button
              type="submit"
              className="bg-[#00D68F] hover:bg-[#00E699] text-slate-950 font-bold px-5 py-2.5 rounded-xl text-xs flex items-center gap-2 cursor-pointer"
            >
              <Sparkles className="w-4 h-4 fill-slate-950" />
              <span>Generate Direct Payment Link</span>
            </button>
          </form>

          {generatedLink && (
            <div className="bg-[#181B26] border border-[#00D68F]/40 p-4 rounded-xl space-y-2">
              <span className="text-[10px] text-[#00D68F] font-bold uppercase tracking-wider">Shareable Customer Link</span>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  readOnly
                  value={generatedLink}
                  className="w-full bg-[#202533] text-white font-mono text-xs px-3 py-2 rounded-lg border border-[#2E3548]"
                />
                <button
                  onClick={() => {
                    navigator.clipboard.writeText(generatedLink);
                    setCopiedLink(true);
                    setTimeout(() => setCopiedLink(false), 2000);
                  }}
                  className="bg-[#282E3F] hover:bg-[#32394E] text-white px-4 py-2 rounded-lg text-xs font-bold shrink-0 cursor-pointer"
                >
                  {copiedLink ? 'Copied!' : 'Copy Link'}
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 5: Payment Gateways (SSLCommerz / Shurjopay) */}
      {activeTab === "gateways" && (
        <form onSubmit={handleSaveGateway} className="bg-[#202533] border border-[#2E3548] rounded-2xl p-6 space-y-6">
          <div className="flex justify-between items-center pb-4 border-b border-[#2E3548]">
            <div>
              <h3 className="text-base font-bold text-white">Payment Gateways (Visa / Mastercard)</h3>
              <p className="text-xs text-slate-400">Configure your SSLCommerz or Shurjopay merchant accounts.</p>
            </div>
            <div className="flex items-center gap-2">
              <span className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded ${gwForm.isEnabled ? "bg-emerald-500/10 text-emerald-500" : "bg-slate-500/10 text-slate-400"}`}>
                {gwForm.isEnabled ? "Active" : "Inactive"}
              </span>
              <button
                type="button"
                onClick={() => setGwForm({ ...gwForm, isEnabled: !gwForm.isEnabled })}
                className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors ${gwForm.isEnabled ? "bg-[#00D68F]" : "bg-[#2E3548]"}`}
              >
                <span className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform ${gwForm.isEnabled ? "translate-x-5" : "translate-x-0.5"}`} />
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
             <div className="space-y-4">
                <div>
                  <label className="block text-slate-300 mb-1.5 text-xs font-semibold uppercase tracking-wider">Select Gateway Provider</label>
                  <select 
                    value={gwForm.gateway}
                    onChange={(e) => setGwForm({ ...gwForm, gateway: e.target.value as any })}
                    className="w-full bg-[#181B26] border border-[#3A435E] rounded-xl px-4 py-2.5 text-white focus:outline-none focus:border-[#00D68F]"
                  >
                    <option value="SSLCommerz">SSLCommerz (Recommended)</option>
                    <option value="Shurjopay">Shurjopay</option>
                  </select>
                </div>

                <div>
                  <label className="block text-slate-300 mb-1.5 text-xs font-semibold uppercase tracking-wider">Store ID / Merchant ID *</label>
                  <input 
                    type="text" 
                    required
                    value={gwForm.storeId}
                    onChange={(e) => setGwForm({ ...gwForm, storeId: e.target.value })}
                    placeholder="e.g. zid_store_test_001"
                    className="w-full bg-[#181B26] border border-[#3A435E] rounded-xl px-4 py-2.5 text-white focus:outline-none focus:border-[#00D68F]" 
                  />
                </div>

                <div>
                  <label className="block text-slate-300 mb-1.5 text-xs font-semibold uppercase tracking-wider">Store Password / Merchant Password *</label>
                  <input 
                    type="password" 
                    required
                    value={gwForm.storePassword || ""}
                    onChange={(e) => setGwForm({ ...gwForm, storePassword: e.target.value })}
                    placeholder="••••••••"
                    className="w-full bg-[#181B26] border border-[#3A435E] rounded-xl px-4 py-2.5 text-white focus:outline-none focus:border-[#00D68F]" 
                  />
                </div>
             </div>

             <div className="bg-[#181B26] rounded-2xl p-5 border border-[#2E3548] flex flex-col justify-center space-y-4">
                <div className="w-12 h-12 rounded-full bg-indigo-500/10 flex items-center justify-center text-indigo-400">
                  <CreditCard className="w-6 h-6" />
                </div>
                <div>
                  <h4 className="text-sm font-bold text-white mb-1">Gateway Integration</h4>
                  <p className="text-[11px] text-slate-400 leading-relaxed">
                    By enabling this gateway, you can accept Visa, Mastercard, and Amex payments directly on your storefront. 
                    Ensure you have a valid merchant account with {gwForm.gateway}.
                  </p>
                </div>
                <div className="pt-2">
                  <a href="#" className="text-[#00D68F] text-[11px] font-bold flex items-center gap-1 hover:underline">
                    Learn how to get API credentials <ExternalLink className="w-3 h-3" />
                  </a>
                </div>
             </div>
          </div>

          <div className="flex justify-end pt-4 border-t border-[#2E3548]">
            <button
              type="submit"
              className="bg-[#00D68F] hover:bg-[#00E699] text-slate-950 font-black px-8 py-3 rounded-xl text-sm transition shadow-lg shadow-[#00D68F]/20 flex items-center gap-2"
            >
              <CheckCircle2 className="w-5 h-5" />
              <span>Save Gateway Credentials</span>
            </button>
          </div>
        </form>
      )}

      {/* TAB 6: Checkout Preview Simulator */}
      {activeTab === 'simulator' && (() => {
        // Every amount here comes from the merchant's OWN saved values. There is
        // no hardcoded fallback fee: an unconfigured zone simply has no price.
        const simInsideFee = toNullableFee(codForm.insideDhakaFee);
        const simSubFee = toNullableFee(codForm.subDhakaFee);
        const simOutsideFee = toNullableFee(codForm.outsideDhakaFee);
        // Which zone the simulated customer's city puts them in. "Savar"
        // stands for the whole Sub-Dhaka / Dhaka-suburbs zone.
        const simZone: 'inside' | 'sub' | 'outside' =
          simCity === 'Dhaka' ? 'inside' : simCity === 'Savar' ? 'sub' : 'outside';
        const simZoneLabel = simZone === 'inside'
          ? zoneLabels.inside
          : simZone === 'sub' ? zoneLabels.sub : zoneLabels.outside;
        // A blank Sub-Dhaka fee falls back to the Inside fee — the same rule the
        // checkout applies, so the simulator never quotes a phantom ৳0.
        const simShippingFee = simZone === 'inside'
          ? (simInsideFee ?? 0)
          : simZone === 'sub' ? ((simSubFee ?? simInsideFee) ?? 0) : (simOutsideFee ?? 0);
        const simShippingConfigured = simZone === 'inside'
          ? simInsideFee !== null
          : simZone === 'sub' ? (simSubFee ?? simInsideFee) !== null : simOutsideFee !== null;
        const simSubtotal = 3200;
        const simBaseTotal = simSubtotal + simShippingFee;

        const advanceMethods = mobileConfigs.filter(m => m.isEnabled && m.canPayAdvanceCharge && m.number);
        // Mirror the storefront rule exactly: ONLY the merchant's toggle decides
        // whether a COD order needs an upfront advance. Having a bKash account
        // with "allow advance" configured must not switch the charge on — that
        // `||` was the shop-facing bug this simulator was also reproducing.
        const advanceFee = Math.max(0, Number(codForm.advanceDeliveryChargeAmount) || 0);
        // Toggle ON with no fixed amount → the customer's zone delivery fee is
        // the upfront payment. Toggle OFF → strictly ৳0.
        const isAdvanceRequired =
          simSelectedMethod === 'cod'
          && codForm.requestAdvanceDeliveryCharge === true
          && (advanceFee > 0 || simShippingFee > 0);
        // The amount actually collected upfront: the merchant's fixed amount
        // when they set one, otherwise the zone's delivery fee.
        const effectiveAdvanceFee = advanceFee > 0 ? advanceFee : simShippingFee;
        const advCfg = advanceMethods.find(m => m.provider === simAdvProvider) || advanceMethods[0] || mobileConfigs[0];
        const advChargePercent = advCfg?.chargePercentage || 0;
        const advCashOutFee = Math.round(effectiveAdvanceFee * (advChargePercent / 100));
        const totalAdvUpfront = effectiveAdvanceFee + advCashOutFee;
        const remainingCodBalance = Math.max(0, simBaseTotal - effectiveAdvanceFee);

        return (
          <div className="bg-[#1D212E] border border-indigo-500/40 rounded-2xl p-6 space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-[#2E3548] pb-4">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-indigo-500/20 border border-indigo-500/40 flex items-center justify-center text-indigo-400">
                  <Eye className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-white">Live Customer Checkout Simulator</h3>
                  <p className="text-xs text-slate-400">Test how end customers experience your dynamic payment rules & cash-out fees in real-time.</p>
                </div>
              </div>

              {/* City Selection Controls for Simulator */}
              <div className="flex items-center gap-2 bg-[#181B26] p-1.5 rounded-xl border border-[#2E3548]">
                <span className="text-[11px] font-bold text-slate-400 pl-2">City:</span>
                <select
                  value={simCity}
                  onChange={(e) => setSimCity(e.target.value as any)}
                  className="bg-[#202533] text-white text-xs font-bold px-3 py-1.5 rounded-lg border border-[#3A435E] focus:outline-none"
                >
                  <option value="Dhaka">Dhaka (Inside{simInsideFee !== null ? ` - ৳${simInsideFee}` : ''})</option>
                  <option value="Savar">Savar / Sub-Dhaka (Suburbs{(simSubFee ?? simInsideFee) !== null ? ` - ৳${simSubFee ?? simInsideFee}` : ''})</option>
                  <option value="Chittagong">Chittagong (Outside{simOutsideFee !== null ? ` - ৳${simOutsideFee}` : ''})</option>
                  <option value="Sylhet">Sylhet (Outside{simOutsideFee !== null ? ` - ৳${simOutsideFee}` : ''})</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              {/* Payment Choice Selection */}
              <div className="space-y-4">
                <label className="block text-xs font-bold text-slate-300 uppercase">1. Customer Selects Payment Method:</label>

                <div className="space-y-3">
                  <button
                    type="button"
                    onClick={() => setSimSelectedMethod('bkash')}
                    className={`w-full p-4 rounded-xl border flex items-center justify-between text-left transition cursor-pointer ${
                      simSelectedMethod === 'bkash'
                        ? 'border-pink-500 bg-pink-500/10 text-white'
                        : 'border-[#2E3548] bg-[#202533] text-slate-400 hover:bg-[#252C3D]'
                    }`}
                  >
                    <div className="flex items-center gap-3">
                      <span className="px-2 py-1 bg-pink-600 text-white font-black text-xs rounded">bKash</span>
                      <div>
                        <div className="text-xs font-bold text-white">bKash Mobile Payment</div>
                        <div className="text-[11px] text-slate-400">Direct deposit to {mobileConfigs.find(m => m.provider === 'bkash')?.number || 'Not Configured'}</div>
                      </div>
                    </div>
                    <span className="text-xs font-bold text-pink-400">+{mobileConfigs.find(m => m.provider === 'bkash')?.chargePercentage || 1.5}% fee</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setSimSelectedMethod('nagad')}
                    className={`w-full p-4 rounded-xl border flex items-center justify-between text-left transition cursor-pointer ${
                      simSelectedMethod === 'nagad'
                        ? 'border-orange-500 bg-orange-500/10 text-white'
                        : 'border-[#2E3548] bg-[#202533] text-slate-400 hover:bg-[#252C3D]'
                    }`}
                  >
                    <div className="flex items-center gap-3">
                      <span className="px-2 py-1 bg-orange-600 text-white font-black text-xs rounded">Nagad</span>
                      <div>
                        <div className="text-xs font-bold text-white">Nagad Direct</div>
                        <div className="text-[11px] text-slate-400">Direct deposit to {mobileConfigs.find(m => m.provider === 'nagad')?.number || 'Not Configured'}</div>
                      </div>
                    </div>
                    <span className="text-xs font-bold text-orange-400">+{mobileConfigs.find(m => m.provider === 'nagad')?.chargePercentage || 1.0}% fee</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setSimSelectedMethod('rocket')}
                    className={`w-full p-4 rounded-xl border flex items-center justify-between text-left transition cursor-pointer ${
                      simSelectedMethod === 'rocket'
                        ? 'border-purple-500 bg-purple-500/10 text-white'
                        : 'border-[#2E3548] bg-[#202533] text-slate-400 hover:bg-[#252C3D]'
                    }`}
                  >
                    <div className="flex items-center gap-3">
                      <span className="px-2 py-1 bg-purple-600 text-white font-black text-xs rounded">Rocket</span>
                      <div>
                        <div className="text-xs font-bold text-white">Rocket Direct</div>
                        <div className="text-[11px] text-slate-400">Direct deposit to {mobileConfigs.find(m => m.provider === 'rocket')?.number || 'Not Configured'}</div>
                      </div>
                    </div>
                    <span className="text-xs font-bold text-purple-400">+{mobileConfigs.find(m => m.provider === 'rocket')?.chargePercentage || 1.0}% fee</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setSimSelectedMethod('bank')}
                    className={`w-full p-4 rounded-xl border flex items-center justify-between text-left transition cursor-pointer ${
                      simSelectedMethod === 'bank'
                        ? 'border-blue-500 bg-blue-500/10 text-white'
                        : 'border-[#2E3548] bg-[#202533] text-slate-400 hover:bg-[#252C3D]'
                    }`}
                  >
                    <div className="flex items-center gap-3">
                      <Building2 className="w-5 h-5 text-blue-400" />
                      <div>
                        <div className="text-xs font-bold text-white">Direct Bank Transfer</div>
                        <div className="text-[11px] text-slate-400">{bankAccounts[0]?.bankName || 'Dutch-Bangla Bank PLC'}</div>
                      </div>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => setSimSelectedMethod('cod')}
                    className={`w-full p-4 rounded-xl border flex items-center justify-between text-left transition cursor-pointer ${
                      simSelectedMethod === 'cod'
                        ? 'border-[#00D68F] bg-[#00D68F]/10 text-white'
                        : 'border-[#2E3548] bg-[#202533] text-slate-400 hover:bg-[#252C3D]'
                    }`}
                  >
                    <div className="flex items-center gap-3">
                      <DollarSign className="w-5 h-5 text-[#00D68F]" />
                      <div>
                        <div className="text-xs font-bold text-white">Cash on Delivery (COD)</div>
                        <div className="text-[11px] text-slate-400">
                          {isAdvanceRequired ? 'Mandatory Advance Delivery Fee' : 'Standard Cash on Delivery'}
                        </div>
                      </div>
                    </div>
                    {isAdvanceRequired && (
                      <span className="text-[10px] font-bold bg-amber-500/20 text-amber-300 border border-amber-500/30 px-2 py-0.5 rounded">
                        Advance Fee
                      </span>
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => setSimSelectedMethod('gateway')}
                    className={`w-full p-4 rounded-xl border flex items-center justify-between text-left transition cursor-pointer ${
                      simSelectedMethod === 'gateway'
                        ? 'border-indigo-500 bg-indigo-500/10 text-white'
                        : 'border-[#2E3548] bg-[#202533] text-slate-400 hover:bg-[#252C3D]'
                    }`}
                  >
                    <div className="flex items-center gap-3">
                      <CreditCard className="w-5 h-5 text-indigo-400" />
                      <div>
                        <div className="text-xs font-bold text-white">Online Payment (Card/NetBanking)</div>
                        <div className="text-[11px] text-slate-400">{gatewayConfig.isEnabled ? `Powered by ${gatewayConfig.gateway}` : 'Gateway Not Configured'}</div>
                      </div>
                    </div>
                  </button>
                </div>
              </div>

              {/* Live Instructions Box */}
              <div className="bg-[#181B26] border border-[#2E3548] p-5 rounded-2xl space-y-4">
                <div className="flex items-center justify-between border-b border-[#2E3548] pb-2">
                  <span className="text-xs font-bold text-[#00D68F] uppercase tracking-wider">2. Customer Screen Display</span>
                  <span className="text-[10px] font-mono text-slate-400">Storefront Live Preview</span>
                </div>

                {simSelectedMethod === 'gateway' && (
                  <div className="space-y-3 text-xs">
                    <div className="p-4 rounded-xl border border-indigo-500/30 bg-indigo-500/5 text-indigo-100 space-y-2">
                      <div className="flex items-center gap-2">
                         <Sparkles className="w-4 h-4 text-indigo-400" />
                         <span className="font-bold">Instant Gateway Checkout</span>
                      </div>
                      <p className="text-[11px] leading-relaxed text-slate-300">
                        Customer will be redirected to <strong>{gatewayConfig.gateway}</strong> secure payment portal.
                      </p>
                      <div className="flex gap-2 pt-1">
                        <div className="h-6 w-10 bg-white/10 rounded border border-white/10 flex items-center justify-center text-[8px] font-bold text-white">VISA</div>
                        <div className="h-6 w-10 bg-white/10 rounded border border-white/10 flex items-center justify-center text-[8px] font-bold text-white">MC</div>
                        <div className="h-6 w-10 bg-white/10 rounded border border-white/10 flex items-center justify-center text-[8px] font-bold text-white">bKash</div>
                      </div>
                    </div>
                  </div>
                )}

                {['bkash', 'nagad', 'rocket'].includes(simSelectedMethod) && (() => {
                  const cfg = mobileConfigs.find(m => m.provider === simSelectedMethod);
                  if (!cfg) return <div className="text-xs text-slate-500">Method configuration not found or disabled.</div>;
                  const chargePercent = cfg.chargePercentage || 0;
                  const cashOutFee = Math.round(simBaseTotal * (chargePercent / 100));
                  const totalPayable = simBaseTotal + cashOutFee;
                  const isBk = simSelectedMethod === 'bkash';
                  const isNg = simSelectedMethod === 'nagad';
                  const bgBrandClass = isBk ? 'bg-pink-500/10 border-pink-500/30 text-pink-200' : isNg ? 'bg-orange-500/10 border-orange-500/30 text-orange-200' : 'bg-purple-500/10 border-purple-500/30 text-purple-200';

                  return (
                    <div className="space-y-3 text-xs">
                      <div className={`p-3.5 rounded-xl border ${bgBrandClass} space-y-2`}>
                        <div className="flex items-center justify-between">
                          <strong className="text-white text-xs uppercase">{cfg.displayName} ({cfg.accountType})</strong>
                          <span className="font-mono text-xs font-black text-white bg-black/40 px-2 py-0.5 rounded">
                            {cfg.number || 'Not Configured'}
                          </span>
                        </div>

                        {/* Calculated Breakdown */}
                        <div className="bg-black/30 p-2.5 rounded-lg text-slate-300 text-[11px] space-y-1 font-mono">
                          <div className="flex justify-between">
                            <span>Test Order Subtotal:</span>
                            <span className="text-white">৳{simSubtotal.toLocaleString()}</span>
                          </div>
                          <div className="flex justify-between">
                            <span>Shipping Fee ({simZoneLabel}):</span>
                            {/* Only print a price when the merchant actually saved
                                one for this zone — an unconfigured zone must never
                                read "৳0". */}
                            <span className="text-white">
                              {simShippingConfigured ? `৳${simShippingFee}` : 'To be confirmed'}
                            </span>
                          </div>
                          {chargePercent > 0 && (
                            <div className="flex justify-between text-amber-400 font-bold">
                              <span>Cash-out Fee ({chargePercent}%):</span>
                              <span>+৳{cashOutFee}</span>
                            </div>
                          )}
                          <div className="border-t border-white/10 pt-1 flex justify-between font-bold text-white text-xs">
                            <span>Total Payable Amount:</span>
                            <span className="text-[#00D68F]">৳{totalPayable.toLocaleString()} BDT</span>
                          </div>
                        </div>

                        {cfg.instructions && (
                          <p className="text-[11px] text-slate-300 leading-relaxed pt-1">
                            <strong>Note:</strong> {cfg.instructions}
                          </p>
                        )}
                      </div>

                      {cfg.requireTrxId && (
                        <div className="space-y-1">
                          <label className="block text-slate-400 text-[11px]">Customer Enters {simSelectedMethod.toUpperCase()} Transaction ID:</label>
                          <input
                            type="text"
                            placeholder={`e.g. ${isBk ? 'BK' : isNg ? 'NG' : 'RO'}8X991029`}
                            value={simTxId}
                            onChange={(e) => setSimTxId(e.target.value)}
                            className="w-full bg-[#202533] border border-[#3A435E] rounded-xl px-3 py-2 text-white font-mono text-xs focus:outline-none focus:border-[#00D68F]"
                          />
                        </div>
                      )}
                    </div>
                  );
                })()}

                {simSelectedMethod === 'cod' && (
                  <div className="space-y-3 text-xs">
                    {isAdvanceRequired ? (
                      <div className="bg-amber-500/10 border border-amber-500/30 p-3.5 rounded-xl space-y-3">
                        <div className="flex items-center gap-2 text-amber-400 font-bold">
                          <ShieldCheck className="w-4 h-4 shrink-0" />
                          <span>Mandatory Advance Delivery Charge Required</span>
                        </div>
                        <p className="text-[11px] text-slate-300 leading-relaxed">
                          Customer must pay <strong className="text-white">৳{effectiveAdvanceFee} Delivery Charge</strong> upfront via Mobile Banking before COD order is placed.
                        </p>

                        {/* Advance Provider Selector */}
                        {advanceMethods.length > 0 && (
                          <div className="space-y-1">
                            <label className="text-[10px] font-bold text-slate-400 uppercase">Select Provider for Advance Payment:</label>
                            <div className="flex gap-2">
                              {advanceMethods.map((m) => (
                                <button
                                  key={m.id}
                                  type="button"
                                  onClick={() => setSimAdvProvider(m.provider as any)}
                                  className={`px-2.5 py-1 rounded text-xs font-bold transition cursor-pointer ${
                                    advCfg?.provider === m.provider
                                      ? 'bg-amber-500 text-slate-950 font-black'
                                      : 'bg-[#202533] text-slate-300 border border-[#3A435E]'
                                  }`}
                                >
                                  {m.displayName}
                                </button>
                              ))}
                            </div>
                          </div>
                        )}

                        {advCfg && (
                          <div className="bg-black/30 p-2.5 rounded-lg border border-white/10 space-y-1.5">
                            <div className="flex justify-between items-center text-xs">
                              <span className="text-slate-400">Send Money Number:</span>
                              <span className="font-mono font-bold text-amber-300">{advCfg.number || 'Not Set'}</span>
                            </div>

                            <div className="text-[11px] space-y-1 font-mono text-slate-300 border-t border-white/10 pt-1.5">
                              <div className="flex justify-between">
                                <span>Advance Delivery Fee:</span>
                                <span>৳{effectiveAdvanceFee}</span>
                              </div>
                              {advChargePercent > 0 && (
                                <div className="flex justify-between text-amber-400">
                                  <span>Cash-out Fee ({advChargePercent}%):</span>
                                  <span>+৳{advCashOutFee}</span>
                                </div>
                              )}
                              <div className="flex justify-between font-bold text-amber-300 text-xs border-t border-white/10 pt-1">
                                <span>Total Upfront Payable:</span>
                                <span>৳{totalAdvUpfront} BDT</span>
                              </div>
                              <div className="flex justify-between font-bold text-[#00D68F] text-xs pt-0.5">
                                <span>Remaining COD Balance (Delivery):</span>
                                <span>৳{remainingCodBalance.toLocaleString()} BDT</span>
                              </div>
                            </div>

                            {advCfg.instructions && (
                              <p className="text-[10px] text-slate-400 italic pt-1">
                                Note: {advCfg.instructions}
                              </p>
                            )}
                          </div>
                        )}

                        <div>
                          <label className="block text-slate-400 text-[11px] mb-1">Customer Enters Advance Payment TrxID:</label>
                          <input
                            type="text"
                            placeholder="e.g. BK8X991029"
                            value={simTxId}
                            onChange={(e) => setSimTxId(e.target.value)}
                            className="w-full bg-[#202533] border border-[#3A435E] rounded-xl px-3 py-2 text-white font-mono text-xs focus:outline-none focus:border-amber-400"
                          />
                        </div>
                      </div>
                    ) : (
                      <div className="bg-[#202533] p-3.5 rounded-xl border border-[#2E3548] space-y-2">
                        <div className="font-bold text-white text-xs">Standard Cash on Delivery</div>
                        <p className="text-[11px] text-slate-300">{codForm.notes || 'Customer will pay total amount in cash upon package delivery.'}</p>
                        <div className="font-mono text-xs text-[#00D68F] font-bold pt-1">
                          Total COD Amount Due on Delivery: ৳{simBaseTotal.toLocaleString()} BDT
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {simSelectedMethod === 'bank' && (
                  <div className="space-y-2 text-xs">
                    <div className="bg-[#202533] p-3 rounded-xl border border-[#2E3548] space-y-1">
                      <div className="font-bold text-white">{bankAccounts[0]?.bankName || 'Dutch-Bangla Bank PLC'}</div>
                      <div className="text-slate-400">Account Name: <span className="text-white font-semibold">{bankAccounts[0]?.accountHolder || 'Zid Merchant'}</span></div>
                      <div className="text-slate-400">Account Number: <span className="text-[#00D68F] font-mono font-bold">{bankAccounts[0]?.accountNumber || '15211029384910'}</span></div>
                    </div>
                  </div>
                )}

                <button
                  onClick={() => toast.success(`Simulated order submitted via ${simSelectedMethod.toUpperCase()}!`)}
                  className="w-full py-3 bg-[#00D68F] hover:bg-[#00E699] text-slate-950 font-bold rounded-xl text-xs transition cursor-pointer shadow-lg"
                >
                  Place Test Order (৳{
                    ['bkash', 'nagad', 'rocket'].includes(simSelectedMethod)
                      ? (simBaseTotal + Math.round(simBaseTotal * ((mobileConfigs.find(m => m.provider === simSelectedMethod)?.chargePercentage || 0) / 100))).toLocaleString()
                      : isAdvanceRequired
                      ? `${totalAdvUpfront} Upfront (৳${remainingCodBalance.toLocaleString()} COD)`
                      : simBaseTotal.toLocaleString()
                  } BDT)
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* ── Request Payout modal ───────────────────────────────────────────
          Withdrawals are debited from `available_bdt` atomically on the server,
          so the balance below is informational and the server is authoritative. */}
      {isPayoutModalOpen && (
        <div className="fixed inset-0 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4 z-50">
          <div className="bg-[#181B26] border border-[#2E3548] rounded-2xl max-w-md w-full p-6 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-base font-black text-white flex items-center gap-2">
                  <Banknote className="w-5 h-5 text-[#00D68F]" />
                  Request Payout
                </h3>
                <p className="text-[11px] text-slate-400 mt-1">
                  Available: <span className="font-bold text-[#00D68F]">৳{Number(wallet?.available_bdt ?? 0).toLocaleString()}</span>
                  {' · '}Minimum ৳{payoutRules.minAmountBDT}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsPayoutModalOpen(false)}
                className="p-1.5 rounded-lg text-slate-500 hover:text-white hover:bg-[#202533]"
                aria-label="Close"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSubmitPayout} className="space-y-3">
              <div>
                <label className="block text-[11px] font-bold text-slate-300 mb-1">Amount (৳ BDT)</label>
                <input
                  type="number"
                  min={payoutRules.minAmountBDT}
                  max={Number(wallet?.available_bdt ?? 0)}
                  value={payoutAmount}
                  onChange={(e) => setPayoutAmount(e.target.value)}
                  className="w-full bg-[#12151F] border border-[#3A435E] rounded-xl px-3 py-2.5 text-white font-bold focus:outline-none focus:border-[#00D68F]"
                  required
                />
                <button
                  type="button"
                  onClick={() => setPayoutAmount(String(Math.floor(Number(wallet?.available_bdt ?? 0))))}
                  className="mt-1 text-[10px] font-bold text-[#00D68F] hover:underline"
                >
                  Withdraw maximum
                </button>
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-300 mb-1">Payout method</label>
                <select
                  value={payoutMethod}
                  onChange={(e) => setPayoutMethod(e.target.value)}
                  className="w-full bg-[#12151F] border border-[#3A435E] rounded-xl px-3 py-2.5 text-white text-sm focus:outline-none focus:border-[#00D68F]"
                >
                  <option value="bKash">bKash</option>
                  <option value="Nagad">Nagad</option>
                  <option value="Rocket">Rocket</option>
                  <option value="Bank Transfer">Bank Transfer</option>
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-300 mb-1">
                  {payoutMethod === 'Bank Transfer' ? 'Account number' : 'Mobile number'}
                </label>
                <input
                  type="text"
                  value={payoutAccount}
                  onChange={(e) => setPayoutAccount(e.target.value)}
                  placeholder={payoutMethod === 'Bank Transfer' ? '0123456789012' : '01XXXXXXXXX'}
                  className="w-full bg-[#12151F] border border-[#3A435E] rounded-xl px-3 py-2.5 text-white font-mono focus:outline-none focus:border-[#00D68F]"
                />
              </div>

              {payoutNotice && (
                <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-[11px] text-rose-300">
                  {payoutNotice}
                </div>
              )}

              <div className="flex gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setIsPayoutModalOpen(false)}
                  className="flex-1 py-2.5 rounded-xl bg-[#202533] border border-[#2E3548] text-slate-300 text-xs font-bold"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSubmittingPayout}
                  className="flex-1 py-2.5 rounded-xl bg-[#00D68F] text-slate-950 text-xs font-black disabled:opacity-60"
                >
                  {isSubmittingPayout ? 'Submitting…' : 'Submit Request'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
