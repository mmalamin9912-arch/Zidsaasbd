import React, { useState, useEffect, useCallback, useRef } from 'react';
import { MerchantProfile, SettingsSubTab } from '../../types';
import { isPaidSubscriptionActive } from '../../utils/subscriptionUtils';
import SafeImage from '../SafeImage';
import { useToast } from '../ToastProvider';
// Delivery-fee persistence + the canonical Bangladesh district list, shared
// with the storefront checkout so the merchant picks the SAME city names the
// customer selects.
import { loadShippingConfig, saveShippingConfig, formatShippingSaveError } from '../../lib/logisticsApi';
import { postStoreUpdate } from '../../lib/storeUpdateApi';
import { saveDeliveryConfigSnapshot } from '../../lib/deliveryConfig';
import {
  BANGLADESH_DISTRICTS,
  deliveryZoneLabels,
  deliveryZoneHints,
  resolveSavedDistrict,
} from '../../../lib/deliveryZones';
import {
  Settings as SettingsIcon,
  User,
  ShieldCheck,
  Globe,
  ShoppingCart,
  Gift,
  FileText,
  Sliders,
  Truck,
  Percent,
  CheckCircle,
  Bell,
  Key,
  Download,
  ChevronDown,
  ChevronRight,
  MessageSquare,
  Smartphone,
  Mail,
  Store,
  Link,
  BookOpen,
  Save,
  Sparkles,
  Check,
  Image as ImageIcon,
  UploadCloud,
  Eye,
  EyeOff,
  Copy,
  RefreshCw,
  Monitor,
  Laptop,
  Loader2,
  // Social & Chat setup panel icons.
  Share2,
  Facebook,
  Instagram,
  Music,
  MessageCircle
} from 'lucide-react';

/**
 * Normalise the Messenger / Telegram handle inputs into the canonical fields
 * persisted on the merchant record.
 *
 * - ``@name`` / ``name``            → ``https://m.me/name`` / ``https://t.me/name``
 * - already a full URL              → kept verbatim (host sanity checked loosely)
 * - blank                            → empty strings (icon hidden on storefront)
 */
function normalizeChatHandles(messenger: string, telegram: string): {
  messengerHandle: string;
  telegramHandle: string;
  messenger_username: string;
  telegram_username: string;
} {
  const expand = (value: string, base: string): string => {
    const raw = String(value || '').trim();
    if (!raw) return '';
    if (/^https?:\/\//i.test(raw)) return raw;
    const name = raw.replace(/^@/, '').replace(/\/$/, '');
    return name ? `${base}/${name}` : '';
  };
  const m = expand(messenger, 'https://m.me');
  const t = expand(telegram, 'https://t.me');
  return {
    messengerHandle: m,
    telegramHandle: t,
    messenger_username: m ? m.replace(/^https?:\/\//i, '') : '',
    telegram_username: t ? t.replace(/^https?:\/\//i, '') : '',
  };
}

interface SettingsViewProps {
  merchant: MerchantProfile;
  onUpdateMerchant: (updated: MerchantProfile) => void;
  initialSubTab?: SettingsSubTab;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  merchant,
  onUpdateMerchant,
  initialSubTab = 'settings_account',
}) => {
  const [activeSubTab, setActiveSubTab] = useState<SettingsSubTab>(initialSubTab);

  // The sidebar can change the requested sub-tab while this view is mounted
  // (it stays mounted across Settings sub-navigation), so follow the prop too.
  useEffect(() => {
    if (initialSubTab) setActiveSubTab(initialSubTab);
  }, [initialSubTab]);
  const [isCommExpanded, setIsCommExpanded] = useState(true);
  const [isStoreExpanded, setIsStoreExpanded] = useState(true);

  // Local state for forms
  const [storeName, setStoreName] = useState(merchant?.storeName || '');
  const [storeSlug, setStoreSlug] = useState(merchant?.storeSlug || '');
  const [supportEmail, setSupportEmail] = useState(merchant?.supportEmail || '');
  const [supportPhone, setSupportPhone] = useState(merchant?.supportPhone || '');
  const [logoUrl, setLogoUrl] = useState(merchant?.logoUrl || '');
  const [storeTagline, setStoreTagline] = useState(merchant?.storeTagline || '');
  const [storeDescription, setStoreDescription] = useState(merchant?.storeDescription || '');
  // Pickup address: stored under multiple spellings across the codebase.
  const [pickupAddress, setPickupAddress] = useState(
    (merchant as any)?.pickupAddress || (merchant as any)?.pickup_address ||
    (merchant as any)?.storeAddress || (merchant as any)?.store_address ||
    (merchant as any)?.address || ''
  );

  /** Normalise a WhatsApp input to clean international digits (e.g. `8801712345678`)
   *  so `wa.me/<number>` links resolve directly on the storefront. Local BD
   *  numbers starting with `0` are converted to the `880` country code. */
  const normalizeWhatsapp = (value: string): string => {
    let v = String(value).replace(/\\D/g, '');
    if (v.startsWith('0')) v = '880' + v.slice(1);
    return v;
  };

  const [whatsappNumber, setWhatsappNumber] = useState(normalizeWhatsapp(merchant?.whatsappNumber || ''));
  const [facebookUrl, setFacebookUrl] = useState(merchant?.facebookUrl || '');
  const [instagramUrl, setInstagramUrl] = useState(merchant?.instagramUrl || '');
  const [tiktokUrl, setTiktokUrl] = useState(merchant?.tiktokUrl || '');
  // Chat-channel handles: Messenger (m.me) + Telegram (t.me). A bare username
  // (@name or name) is expanded to the canonical share URL at save time so the
  // storefront never has to guess.
  const [messengerHandle, setMessengerHandle] = useState(
    (merchant as any)?.messengerHandle || (merchant as any)?.messenger_username || ''
  );
  const [telegramHandle, setTelegramHandle] = useState(
    (merchant as any)?.telegramHandle || (merchant as any)?.telegram_username || ''
  );

  const [currency, setCurrency] = useState(merchant?.currency || 'BDT');
  const [language, setLanguage] = useState(merchant?.language || 'en-US');

  // ── Account Settings state (merchant profile fields) ──
  // These are separate from the General store-config fields and reflect the
  // merchant's own account record (owner name, email, verified phone).
  const [accountName, setAccountName] = useState(
    (merchant as any)?.ownerName || merchant?.storeName || ''
  );
  const [accountEmail, setAccountEmail] = useState(merchant?.email || '');
  const [accountPhone, setAccountPhone] = useState(
    merchant?.phone || merchant?.whatsappNumber || ''
  );

  /*
   * The parent `merchant` object is often painted first from a cached/local
   * profile (or the `initialMerchant` placeholder, e.g. "My Store") and only
   * later replaced by the real registration/onboarding record fetched from
   * MongoDB/Supabase. `useState(merchant?.x)` reads that value ONLY on the first
   * render, so without this effect the General / Account settings inputs would
   * keep showing the placeholder (or stay blank) even after the real store data
   * arrived. Re-hydrating here keeps the form in step with the live profile.
   */
  useEffect(() => {
    if (!merchant) return;
    setStoreName(merchant?.storeName || '');
    setStoreSlug(merchant?.storeSlug || '');
    setSupportEmail(merchant?.supportEmail || '');
    setSupportPhone(merchant?.supportPhone || '');
    setLogoUrl(merchant?.logoUrl || '');
    setStoreTagline(merchant?.storeTagline || '');
    setStoreDescription(merchant?.storeDescription || '');
    setPickupAddress(
      (merchant as any)?.pickupAddress || (merchant as any)?.pickup_address ||
      (merchant as any)?.storeAddress || (merchant as any)?.store_address ||
      (merchant as any)?.address || ''
    );
    setWhatsappNumber(normalizeWhatsapp(merchant?.whatsappNumber || ''));
    setFacebookUrl(merchant?.facebookUrl || '');
    setInstagramUrl(merchant?.instagramUrl || '');
    setTiktokUrl(merchant?.tiktokUrl || '');
    setMessengerHandle((merchant as any)?.messengerHandle || (merchant as any)?.messenger_username || '');
    setTelegramHandle((merchant as any)?.telegramHandle || (merchant as any)?.telegram_username || '');
    // Account settings hydration (merchant profile fields)
    setAccountName((merchant as any)?.ownerName || merchant?.storeName || '');
    setAccountEmail(merchant?.email || '');
    // The ACCOUNT phone is the login / personal number. `merchant.phone` is the
    // SUPPORT contact (STEP 03), so reading it here made the two fields mirror
    // each other: editing the account phone silently rewrote the support phone
    // and vice-versa. A dedicated key is used now, falling back to the support
    // number only for legacy rows that never had one.
    setAccountPhone(
      (merchant as any)?.ownerPhone || (merchant as any)?.accountPhone
        || (merchant as any)?.owner_phone || merchant?.whatsappNumber || ''
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    merchant?.storeName, merchant?.storeSlug, merchant?.supportEmail, merchant?.supportPhone,
    merchant?.logoUrl, merchant?.storeTagline, merchant?.storeDescription, merchant?.whatsappNumber,
    merchant?.facebookUrl, merchant?.instagramUrl, merchant?.tiktokUrl,
    merchant?.email, merchant?.phone, merchant?.ownerName,
    (merchant as any)?.ownerPhone, (merchant as any)?.accountPhone,
    (merchant as any)?.messengerHandle, (merchant as any)?.telegramHandle,
    (merchant as any)?.pickupAddress, (merchant as any)?.pickup_address,
    (merchant as any)?.storeAddress, (merchant as any)?.store_address,
    (merchant as any)?.address,
  ]);
  const [savedSuccess, setSavedSuccess] = useState(false);
  const { info: toastInfo, error: toastError, success: toastSuccess } = useToast();
  // Tracks whether the single-floating-button toast already fired for the
  // current "both chats configured" state — re-fires only when the merchant
  // edits the fields into that state again (not on every keystroke/render).
  const dualChatToastedRef = useRef(false);
  // Locale persistence state (currency + default language).
  const [localeSaving, setLocaleSaving] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [localeNotice, setLocaleNotice] = useState<{ type: 'ok' | 'error'; text: string } | null>(null);

  // Security Tab State
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [twoFactorEnabled, setTwoFactorEnabled] = useState(false);
  const [apiKey, setApiKey] = useState('');
  const [webhookSecret, setWebhookSecret] = useState('');
  const [copiedKey, setCopiedKey] = useState('');

  // Live security state loaded from the backend (2FA · sessions · credentials).
  const [securityLoading, setSecurityLoading] = useState(false);
  const [securityBusy, setSecurityBusy] = useState<string>('');
  const [securityNotice, setSecurityNotice] = useState<{ type: 'ok' | 'error'; text: string } | null>(null);
  const [activeSessions, setActiveSessions] = useState<Array<{ id: string; device: string; ip: string; lastActiveAt: string; createdAt?: string }>>([]);
  const [currentSessionId, setCurrentSessionId] = useState('');

  // Export requests (Pro) — form inputs + backend-generated history.
  interface ExportHistoryRow {
    id: string;
    fileType: string;
    fileFormat?: string;
    dateRange?: { from?: string | null; to?: string | null };
    generatedOn: string;
    status: string;
    downloadUrl: string;
    rowCount?: number;
    fileName?: string;
  }
  const [exportCategory, setExportCategory] = useState('orders');
  const [exportFormat, setExportFormat] = useState('csv');
  const [exportFrom, setExportFrom] = useState('');
  const [exportTo, setExportTo] = useState('');
  const [exportGenerating, setExportGenerating] = useState(false);
  const [exportHistory, setExportHistory] = useState<ExportHistoryRow[]>([]);
  const [exportLoading, setExportLoading] = useState(false);
  const [exportNotice, setExportNotice] = useState<{ type: 'ok' | 'error'; text: string } | null>(null);

  // ── Communications (SMS · WhatsApp · Email) ──
  // One aggregated config, loaded from / saved to `/api/store/communication-settings`.
  type TriggerMap = Record<string, boolean>;
  interface EmailTemplate {
    subject: string;
    senderName: string;
    body: string;
    html: string;
  }
  const [smsEnabled, setSmsEnabled] = useState(false);
  const [commSmsSenderId, setCommSmsSenderId] = useState('');
  const [smsTriggers, setSmsTriggers] = useState<TriggerMap>(
    { order_confirmation: true, order_shipped: true, delivery_success: true, otp_verification: true }
  );
  const [smsTemplates, setSmsTemplates] = useState<Record<string, string>>({});

  const [waEnabled, setWaEnabled] = useState(false);
  const [waPhoneNumberId, setWaPhoneNumberId] = useState('');
  const [waBusinessAccountId, setWaBusinessAccountId] = useState('');
  const [waAccessToken, setWaAccessToken] = useState('');
  const [waTriggers, setWaTriggers] = useState<TriggerMap>(
    { order_placed: true, order_shipped: true, delivery_success: true, abandoned_cart: false }
  );

  const [emailEnabled, setEmailEnabled] = useState(false);
  const [emailSenderName, setEmailSenderName] = useState('');
  const [emailReplyTo, setEmailReplyTo] = useState('');
  const [emailTemplates, setEmailTemplates] = useState<Record<string, EmailTemplate>>({});
  const [selectedEmailTemplate, setSelectedEmailTemplate] = useState('order_confirmation');
  const [testEmailTo, setTestEmailTo] = useState('');
  const [testEmailSending, setTestEmailSending] = useState(false);

  const [commLoading, setCommLoading] = useState(false);
  const [commSaving, setCommSaving] = useState(false);
  const [commNotice, setCommNotice] = useState<{ type: 'ok' | 'error'; text: string } | null>(null);

  // Checkout Tab State — seeded from the store record, saved via the API below.
  const [checkoutAnnouncement, setCheckoutAnnouncement] = useState(merchant?.checkoutConfig?.announcement || '');
  const [minOrderAmount, setMinOrderAmount] = useState(
    merchant?.checkoutConfig?.minOrderAmount != null ? String(merchant.checkoutConfig.minOrderAmount) : ''
  );
  const [guestCheckout, setGuestCheckout] = useState(merchant?.checkoutConfig?.guestCheckout ?? true);
  const [requirePhone, setRequirePhone] = useState(merchant?.checkoutConfig?.requirePhone ?? true);
  const [customField1, setCustomField1] = useState(merchant?.checkoutConfig?.customField1 || '');
  const [customField2, setCustomField2] = useState(merchant?.checkoutConfig?.customField2 || '');

  // Live checkout settings (loaded from the backend, not just component state).
  const [checkoutLoading, setCheckoutLoading] = useState(false);
  const [checkoutSaving, setCheckoutSaving] = useState(false);
  const [checkoutNotice, setCheckoutNotice] = useState<{ type: 'ok' | 'error'; text: string } | null>(null);

  // Gift Tab State — seeded from the store record, saved via the API below.
  const merchantGiftOptions = merchant?.giftOptions || merchant?.giftConfig;
  const [enableGiftWrap, setEnableGiftWrap] = useState(merchantGiftOptions?.enableGiftPackaging ?? false);
  const [giftWrapFee, setGiftWrapFee] = useState(
    merchantGiftOptions?.giftPackagingFee != null ? String(merchantGiftOptions.giftPackagingFee) : ''
  );
  const [allowGiftMessage, setAllowGiftMessage] = useState(
    merchantGiftOptions?.allowGiftCardMessage ?? merchantGiftOptions?.allowGiftMessage ?? false
  );
  const [hidePriceTag, setHidePriceTag] = useState(
    merchantGiftOptions?.hideInvoicePriceTag ?? merchantGiftOptions?.hideInvoicePrice ?? false
  );

  // Invoice Tab State
  const [showInvoiceLogo, setShowInvoiceLogo] = useState(merchant?.invoiceConfig?.showLogo ?? true);
  const [invoiceTitle, setInvoiceTitle] = useState(merchant?.invoiceConfig?.title || '');
  const [invoicePrefix, setInvoicePrefix] = useState(merchant?.invoiceConfig?.prefix || '');
  const [vatRegistrationNumber, setVatRegistrationNumber] = useState(merchant?.invoiceConfig?.vatRegistrationNumber || '');
  const [invoiceFooterNote, setInvoiceFooterNote] = useState(merchant?.invoiceConfig?.footerNote || '');
  const [printFormat, setPrintFormat] = useState(merchant?.invoiceConfig?.printFormat || 'Standard A4 / PDF');

  // Properties Tab State — seeded from the store record, saved via the API below.
  const invCfg = merchant?.inventoryConfig;
  const [hideOutOfStock, setHideOutOfStock] = useState(invCfg?.hideOutOfStock ?? false);
  const [allowPreOrder, setAllowPreOrder] = useState(invCfg?.allowPreOrder ?? false);
  const [lowStockThreshold, setLowStockThreshold] = useState(
    invCfg?.lowStockThreshold != null ? String(invCfg.lowStockThreshold) : ''
  );
  const [minQtyPerProduct, setMinQtyPerProduct] = useState(
    invCfg?.minOrderQty != null ? String(invCfg.minOrderQty) : ''
  );
  const [maxQtyPerOrder, setMaxQtyPerOrder] = useState(
    invCfg?.maxOrderQty != null ? String(invCfg.maxOrderQty) : ''
  );
  const [autoCancelHours, setAutoCancelHours] = useState(
    invCfg?.unpaidAutoCancelHours != null ? String(invCfg.unpaidAutoCancelHours) : ''
  );
  const [skuPrefix, setSkuPrefix] = useState(invCfg?.skuPrefix || '');

  // AI Recommendations — persisted on inventoryConfig, with the older
  // themeConfig flag honoured as a fallback for stores that set it there.
  const [aiRecommendationsEnabled, setAiRecommendationsEnabled] = useState(
    invCfg?.enableAiRecommendations ?? merchant.themeConfig?.aiRecommendationsEnabled ?? false
  );

  // Shipping & constraints tab state
  const [enableCod, setEnableCod] = useState(true);
  const [maxCodValue, setMaxCodValue] = useState('');
  const [requireAdvance, setRequireAdvance] = useState(false);
  const [advanceFee, setAdvanceFee] = useState('');
  const [insideCityFee, setInsideCityFee] = useState('');
  const [outsideCityFee, setOutsideCityFee] = useState('');
  const [freeShippingThreshold, setFreeShippingThreshold] = useState('');
  const [disableCodForSale, setDisableCodForSale] = useState(false);
  const [expressMobileBankingOnly, setExpressMobileBankingOnly] = useState(false);
  // The merchant's base city — the anchor for the checkout's delivery-zone
  // validation. Persisted with the fees in the shipping config.
  // NEVER default to "Dhaka": a hardcoded district here is how STEP 04 (and
  // the Delivery Zones page) showed a district the merchant never chose, and
  // how saving this form could overwrite a real one. The value is hydrated from
  // the shipping config below; until then every district spelling on the store
  // record is tried.
  const [baseCity, setBaseCity] = useState(
    () => resolveSavedDistrict(merchant as any) || String((merchant as any)?.baseCity || '')
  );
  // Delivery-fee labels derived from the merchant's base city so the shipping
  // rates panel is never hardcoded to "Dhaka" (e.g. Khulna → "Inside Khulna Fee").
  const settingsZoneLabels = React.useMemo(() => deliveryZoneLabels(baseCity), [baseCity]);
  const settingsZoneHints = React.useMemo(() => deliveryZoneHints(baseCity), [baseCity]);
  const [constraintsSaving, setConstraintsSaving] = useState(false);
  const [constraintsNotice, setConstraintsNotice] = useState<{ type: 'ok' | 'error'; text: string } | null>(null);

  /**
   * The merchant's OWN Sub-Districts around their base city (the areas priced
   * with the sub-district fee). Edited with add/× right under the district
   * selector and saved with the rest of the shipping config, so the checkout
   * prices exactly this list.
   */
  const [subDhakaAreas, setSubDhakaAreas] = useState<string[]>([]);
  /** Draft text for a new sub-district tag. */
  const [newSubDistrict, setNewSubDistrict] = useState('');

  const addSubDistrict = () => {
    const name = newSubDistrict.trim();
    if (!name) return;
    setSubDhakaAreas((prev) =>
      prev.some((a) => a.toLowerCase() === name.toLowerCase()) ? prev : [...prev, name]
    );
    setNewSubDistrict('');
  };

  const removeSubDistrict = (toRemove: string) => {
    setSubDhakaAreas((prev) => prev.filter((a) => a !== toRemove));
  };

  // Tax Tab State — seeded from the store record, saved via the API below.
  const taxCfg = merchant?.taxConfig;
  const [vatNumber, setVatNumber] = useState(
    taxCfg?.vatRegistrationNumber || taxCfg?.vatNumber || ''
  );
  const [taxRate, setTaxRate] = useState(
    taxCfg?.standardTaxRate != null
      ? String(taxCfg.standardTaxRate)
      : (taxCfg?.defaultTaxRate != null ? String(taxCfg.defaultTaxRate) : '15')
  );
  const [includeTaxInPrices, setIncludeTaxInPrices] = useState(
    taxCfg?.isTaxInclusive ?? taxCfg?.includeTaxInPrices ?? true
  );
  const [taxOnDelivery, setTaxOnDelivery] = useState(
    taxCfg?.applyTaxOnShipping ?? taxCfg?.applyTaxToDelivery ?? false
  );
  const [separateTaxBreakdown, setSeparateTaxBreakdown] = useState(taxCfg?.showTaxBreakdown ?? true);

  // NBR Integration State — seeded from the store record, saved via the API below.
  const [binNumber, setBinNumber] = useState(merchant?.nbrConfig?.binNumber || '');
  const [autoGenerateMushak, setAutoGenerateMushak] = useState(merchant?.nbrConfig?.autoGenerateMushak ?? false);
  const [nbrApiSecret, setNbrApiSecret] = useState('');
  const [nbrSecretStored, setNbrSecretStored] = useState(Boolean(merchant?.nbrConfig?.apiSecret));
  const [showBinOnReceipt, setShowBinOnReceipt] = useState(merchant?.nbrConfig?.showBinOnReceipt ?? false);

  // Shared save/feedback state for the gift / invoice / NBR tabs.
  const [configSaving, setConfigSaving] = useState(false);
  const [configNotice, setConfigNotice] = useState<{ type: 'ok' | 'error'; text: string } | null>(null);

  // Notification Tab State
  const [sendEmailAlert, setSendEmailAlert] = useState(true);
  const [staffEmails, setStaffEmails] = useState('');
  const [sendSmsAlert, setSendSmsAlert] = useState(false);
  const [adminMobile, setAdminMobile] = useState('');
  const [notifyLowStock, setNotifyLowStock] = useState(true);
  const [playDashboardSound, setPlayDashboardSound] = useState(true);
  const [notifyCancellation, setNotifyCancellation] = useState(true);

  // API Tab State — seeded from the store record, saved via the API below.
  // Secret fields start empty: the server returns a '••' placeholder, never the
  // value, and an empty field leaves the stored secret untouched on save.
  const intCfg = merchant?.integrationsConfig;
  const [courierProvider, setCourierProvider] = useState(intCfg?.courierProvider || 'Steadfast Courier');
  const [courierApiKey, setCourierApiKey] = useState('');
  const [courierSecret, setCourierSecret] = useState('');
  const [fbPixelId, setFbPixelId] = useState(intCfg?.fbPixelId || '');
  const [facebookPageId, setFacebookPageId] = useState(intCfg?.facebookPageId || '');
  const [fbCapiToken, setFbCapiToken] = useState('');
  const [ga4Id, setGa4Id] = useState(intCfg?.ga4MeasurementId || '');
  const [smsApiKey, setSmsApiKey] = useState('');
  const [smsSenderId, setSmsSenderId] = useState(intCfg?.smsSenderId || '');
  const [webhookUrl, setWebhookUrl] = useState(intCfg?.orderWebhookUrl || '');

  // Which secrets are already stored server-side (drives the "saved" hint).
  const [storedSecrets, setStoredSecrets] = useState<Record<string, boolean>>({
    courierApiKey: Boolean(intCfg?.courierApiKey),
    courierSecretToken: Boolean(intCfg?.courierSecretToken),
    fbCapiToken: Boolean(intCfg?.fbCapiToken),
    smsApiKey: Boolean(intCfg?.smsApiKey),
  });

  // Webhook connectivity test feedback.
  const [webhookTesting, setWebhookTesting] = useState(false);
  const [webhookTestResult, setWebhookTestResult] = useState<{ type: 'ok' | 'error'; text: string } | null>(null);

  // Domain Tab State
  const [domainName, setDomainName] = useState('');
  const [forceHttps, setForceHttps] = useState(true);
  const [primaryDomain, setPrimaryDomain] = useState('yourstore.com');
  // Backend-synced domain config (Pro/Enterprise only).
  const [connectedDomain, setConnectedDomain] = useState('');
  const [domainStatus, setDomainStatus] = useState<'pending' | 'verified' | 'failed' | ''>('');
  const [dnsTargets, setDnsTargets] = useState<{ a: string; cname: string }>({ a: '76.76.21.21', cname: 'cname.zidbdsaas.com' });
  const [domainLoading, setDomainLoading] = useState(false);
  const [domainBusy, setDomainBusy] = useState<string>('');
  const [domainNotice, setDomainNotice] = useState<{ type: 'ok' | 'error'; text: string } | null>(null);

  // ── Plan verification ────────────────────────
  //
  // The active plan is read from the store record and confirmed as an active
  // (non-expired) paid subscription. Only Pro/Enterprise unlock the advanced
  // integration and domain panels; everything else is gated below.
  const userPlan = String(
    merchant?.subscriptionPlan || (merchant as any)?.plan || 'free'
  ).toLowerCase();

  const planIsPaid = isPaidSubscriptionActive(merchant as any);
  const planIsProTier = ['pro', 'business', 'enterprise', 'premium', 'growth'].some(
    (tier) => userPlan.includes(tier)
  );
  /** Pro/Enterprise with a live subscription — unlocks the gated panels. */
  const hasProAccess = planIsPaid && planIsProTier;

  // AI FAQ State
  const [generatedFaq, setGeneratedFaq] = useState<any>(null);
  const [chatbotScript, setChatbotScript] = useState<string>('');
  const [isGeneratingFaq, setIsGeneratingFaq] = useState(false);

  // Legal Policy State
  const [privacyPolicy, setPrivacyPolicy] = useState('');
  const [termsOfService, setTermsOfService] = useState('');
  const [returnPolicy, setReturnPolicy] = useState('');
  const [shippingPolicy, setShippingPolicy] = useState('');
  const [showLegalLinks, setShowLegalLinks] = useState(true);
  // Backend-synced legal-policy persistence state.
  const [policiesLoading, setPoliciesLoading] = useState(false);
  const [policiesSaving, setPoliciesSaving] = useState(false);
  const [policiesNotice, setPoliciesNotice] = useState<{ type: 'ok' | 'error'; text: string } | null>(null);
  const [faqNotice, setFaqNotice] = useState<{ type: 'ok' | 'error'; text: string } | null>(null);

  const handleCopy = (text: string, type: string) => {
    if (!text) return;
    navigator.clipboard.writeText(text);
    setCopiedKey(type);
    setTimeout(() => setCopiedKey(''), 2000);
  };

  // ── Live security settings ──────────────────
  // The store reference the backend expects (slug, code or UUID all resolve).
  const storeRef = merchant?.storeSlug || merchant?.storeCode || merchant?.store_code || merchant?.id || '';

  /**
   * Session id for THIS browser tab. Kept in sessionStorage so each tab is its
   * own device entry and "Log Out All Other Devices" can preserve the current.
   */
  const ensureSessionId = () => {
    try {
      let id = sessionStorage.getItem('zid_merchant_session_id');
      if (!id) {
        id = `sess_${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
        sessionStorage.setItem('zid_merchant_session_id', id);
      }
      return id;
    } catch {
      return `sess_tmp_${Date.now().toString(36)}`;
    }
  };

  const helper = (device: string) => {
    if (/iPhone|iPad|iPod/i.test(device)) return Smartphone;
    if (/Android/i.test(device)) return Smartphone;
    if (/macOS|Windows|Linux/i.test(device)) return Laptop;
    return Monitor;
  };

  /** Reload 2FA flag, credentials and device list from the backend. */
  const loadSecuritySettings = useCallback(async () => {
    if (!storeRef) return;
    setSecurityLoading(true);
    try {
      const res = await fetch(`/api/security/settings?store_slug=${encodeURIComponent(storeRef)}`);
      const data = await res.json();
      if (data?.ok && data.security) {
        setTwoFactorEnabled(Boolean(data.security.twoFactorEnabled));
        if (data.security.merchantApiKey) setApiKey(data.security.merchantApiKey);
        if (data.security.webhookSecret) setWebhookSecret(data.security.webhookSecret);
        setActiveSessions(Array.isArray(data.security.sessions) ? data.security.sessions : []);
      }
    } catch (err) {
      console.warn('Security settings load warning:', err);
    } finally {
      setSecurityLoading(false);
    }
  }, [storeRef]);

  // Populate the API key + webhook fields as soon as the panel mounts (so the
  // values are already in the inputs when the merchant opens the Security tab),
  // and refresh again whenever the Security tab is (re)opened.
  useEffect(() => {
    if (storeRef) loadSecuritySettings();
  }, [storeRef, loadSecuritySettings]);

  useEffect(() => {
    if (activeSubTab === 'settings_security') loadSecuritySettings();
  }, [activeSubTab, loadSecuritySettings]);

  /** Register this browser as an active device and refresh the list. */
  const registerCurrentSession = useCallback(async () => {
    if (!storeRef) return;
    const sessionId = ensureSessionId();
    setCurrentSessionId(sessionId);
    try {
      const res = await fetch('/api/security/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ store_slug: storeRef, sessionId }),
      });
      const data = await res.json();
      if (data?.ok && data.security?.sessions) {
        setActiveSessions(data.security.sessions);
      }
    } catch (err) {
      console.warn('Session register warning:', err);
    }
  }, [storeRef]);

  useEffect(() => {
    if (storeRef) registerCurrentSession();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storeRef]);

  useEffect(() => {
    if (activeSubTab === 'settings_security') registerCurrentSession();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSubTab, storeRef]);

  /** Flip 2FA on/off. Turning it ON requires a verified WhatsApp OTP. */
  const handleToggleTwoFactor = async () => {
    if (!storeRef) {
      setSecurityNotice({ type: 'error', text: 'Store is not loaded yet. Please refresh and try again.' });
      return;
    }
    const next = !twoFactorEnabled;

    // Enabling 2FA: collect the merchant's WhatsApp number + OTP first.
    if (next) {
      const phone = merchant?.whatsappNumber || merchant?.phone || '';
      if (!phone) {
        setSecurityNotice({ type: 'error', text: 'Add a WhatsApp number in Account settings before enabling 2FA.' });
        return;
      }
      const code = window.prompt(`Enter the 6-digit WhatsApp OTP sent to ${phone}.\n(A code will be sent now if you have not received one.)`);

      setSecurityBusy('2fa');
      try {
        if (!code) {
          // No code entered — ask the backend to send one, then stop.
          await fetch('/api/auth/whatsapp-otp/send', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ phone, userType: 'merchant' }),
          });
          setSecurityNotice({ type: 'ok', text: `OTP sent to ${phone}. Click the toggle again and enter the code.` });
          return;
        }

        const res = await fetch('/api/security/2fa', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ store_slug: storeRef, enabled: true, phone, code }),
        });
        const data = await res.json();
        if (!data?.ok) {
          setSecurityNotice({ type: 'error', text: data?.error || 'Could not enable 2FA.' });
          return;
        }
        setTwoFactorEnabled(true);
        setSecurityNotice({ type: 'ok', text: data.message || 'Two-factor authentication enabled.' });
      } catch (err: any) {
        setSecurityNotice({ type: 'error', text: err?.message || 'Could not enable 2FA.' });
      } finally {
        setSecurityBusy('');
      }
      return;
    }

    // Disabling 2FA needs no OTP.
    setSecurityBusy('2fa');
    try {
      const res = await fetch('/api/security/2fa', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ store_slug: storeRef, enabled: false }),
      });
      const data = await res.json();
      if (!data?.ok) {
        setSecurityNotice({ type: 'error', text: data?.error || 'Could not disable 2FA.' });
        return;
      }
      setTwoFactorEnabled(false);
      setSecurityNotice({ type: 'ok', text: data.message || 'Two-factor authentication disabled.' });
    } catch (err: any) {
      setSecurityNotice({ type: 'error', text: err?.message || 'Could not disable 2FA.' });
    } finally {
      setSecurityBusy('');
    }
  };

  /** Mint a brand-new API key / webhook secret and persist it server-side. */
  const handleRegenerateCredentials = async (type: 'api' | 'webhook' | 'both') => {
    if (!storeRef) {
      setSecurityNotice({ type: 'error', text: 'Store is not loaded yet. Please refresh and try again.' });
      return;
    }
    setSecurityBusy(type);
    try {
      const res = await fetch('/api/security/regenerate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ store_slug: storeRef, type }),
      });
      const data = await res.json();
      if (!data?.ok || !data.security) {
        setSecurityNotice({ type: 'error', text: data?.error || 'Could not regenerate credentials.' });
        return;
      }
      if (data.security.merchantApiKey) setApiKey(data.security.merchantApiKey);
      if (data.security.webhookSecret) setWebhookSecret(data.security.webhookSecret);
      setSecurityNotice({ type: 'ok', text: data.message || 'Credentials regenerated.' });
    } catch (err: any) {
      setSecurityNotice({ type: 'error', text: err?.message || 'Could not regenerate credentials.' });
    } finally {
      setSecurityBusy('');
    }
  };

  /** Revoke every other device, keeping this browser signed in. */
  const handleLogoutOtherDevices = async () => {
    if (!storeRef) return;
    const sessionId = currentSessionId || ensureSessionId();
    setSecurityBusy('sessions');
    try {
      const res = await fetch('/api/security/sessions/logout-others', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ store_slug: storeRef, sessionId }),
      });
      const data = await res.json();
      if (!data?.ok) {
        setSecurityNotice({ type: 'error', text: data?.error || 'Could not log out other devices.' });
        return;
      }
      setActiveSessions(data.security?.sessions || []);
      setSecurityNotice({ type: 'ok', text: data.message || 'Other devices logged out.' });
    } catch (err: any) {
      setSecurityNotice({ type: 'error', text: err?.message || 'Could not log out other devices.' });
    } finally {
      setSecurityBusy('');
    }
  };

  // Auto-dismiss the security toast.
  useEffect(() => {
    if (!securityNotice) return;
    const timer = setTimeout(() => setSecurityNotice(null), 5000);
    return () => clearTimeout(timer);
  }, [securityNotice]);

  // ── Export requests (Pro) ────────────────────

  /** Load the merchant's generated export history from the backend. */
  const loadExportHistory = useCallback(async () => {
    if (!storeRef) return;
    setExportLoading(true);
    try {
      const res = await fetch(`/api/export/history?store_slug=${encodeURIComponent(storeRef)}`);
      const data = await res.json();
      setExportHistory(Array.isArray(data?.exports) ? data.exports : []);
    } catch (err) {
      console.warn('Export history load warning:', err);
    } finally {
      setExportLoading(false);
    }
  }, [storeRef]);

  // Populate history on mount and whenever the Export tab is (re)opened.
  useEffect(() => {
    if (storeRef) loadExportHistory();
  }, [storeRef, loadExportHistory]);

  useEffect(() => {
    if (activeSubTab === 'settings_export') loadExportHistory();
  }, [activeSubTab, loadExportHistory]);

  // Auto-dismiss the export toast.
  useEffect(() => {
    if (!exportNotice) return;
    const timer = setTimeout(() => setExportNotice(null), 5000);
    return () => clearTimeout(timer);
  }, [exportNotice]);

  /**
   * Trigger a new export: POST the filters, then refresh the history table and
   * surface the new row so the merchant can download it immediately.
   */
  const handleGenerateExport = async () => {
    if (!storeRef) {
      setExportNotice({ type: 'error', text: 'Store is not loaded yet. Please refresh and try again.' });
      return;
    }
    if (!hasProAccess) {
      setExportNotice({ type: 'error', text: 'Data export requires an active Pro or Enterprise plan.' });
      return;
    }
    setExportGenerating(true);
    try {
      const res = await fetch('/api/export/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          store_slug: storeRef,
          category: exportCategory,
          fileFormat: exportFormat,
          from: exportFrom || undefined,
          to: exportTo || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data?.ok) {
        setExportNotice({ type: 'error', text: data?.error || 'Could not generate the export file.' });
        return;
      }
      // Optimistically prepend the new row, then reconcile with the server list.
      if (data.export) {
        setExportHistory((prev) => [data.export, ...prev.filter((r) => r.id !== data.export.id)]);
      }
      setExportNotice({
        type: 'ok',
        text: `Export generated with ${data.export?.rowCount ?? 0} record(s). Download it below.`,
      });
      loadExportHistory();
    } catch (err: any) {
      setExportNotice({ type: 'error', text: err?.message || 'Could not generate the export file.' });
    } finally {
      setExportGenerating(false);
    }
  };

  /** Force a browser download of a generated export. */
  const handleDownloadExport = (row: { downloadUrl: string; fileName?: string }) => {
    const url = row.downloadUrl || '';
    if (!url) return;
    const a = document.createElement('a');
    a.href = url;
    if (row.fileName) a.download = row.fileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  };

  // ── Communications (SMS · WhatsApp · Email) ──

  const SMS_TRIGGER_DEFS = [
    { key: 'order_confirmation', label: 'Order Confirmation' },
    { key: 'order_shipped', label: 'Order Shipped' },
    { key: 'delivery_success', label: 'Delivery Success' },
    { key: 'otp_verification', label: 'OTP Verification' },
  ];
  const WHATSAPP_TRIGGER_DEFS = [
    { key: 'order_placed', label: 'Instant New Order Alert' },
    { key: 'order_shipped', label: 'Order Shipped' },
    { key: 'delivery_success', label: 'Delivery Success' },
    { key: 'abandoned_cart', label: 'Abandoned Cart' },
  ];
  const EMAIL_TEMPLATE_DEFS = [
    { key: 'order_confirmation', label: 'Order Confirmation Email' },
    { key: 'shipping_update', label: 'Shipping Update Email' },
    { key: 'abandoned_cart', label: 'Abandoned Cart Email' },
  ];
  /** Quick-insert variable tags offered under each template editor. */
  const SMS_VARIABLES = ['{order_id}', '{customer_name}', '{tracking_url}', '{store_name}', '{amount}'];

  /** Apply a communicationConfig payload to the form fields. */
  const applyCommunicationConfig = useCallback((cfg: any) => {
    if (!cfg || typeof cfg !== 'object') return;
    const sms = cfg.sms && typeof cfg.sms === 'object' ? cfg.sms : {};
    const wa = cfg.whatsapp && typeof cfg.whatsapp === 'object' ? cfg.whatsapp : {};
    const email = cfg.email && typeof cfg.email === 'object' ? cfg.email : {};

    setSmsEnabled(sms.enabled === true);
    setCommSmsSenderId(typeof sms.senderId === 'string' ? sms.senderId : '');
    if (sms.triggers && typeof sms.triggers === 'object') setSmsTriggers((prev) => ({ ...prev, ...sms.triggers }));
    if (sms.templates && typeof sms.templates === 'object') setSmsTemplates((prev) => ({ ...prev, ...sms.templates }));

    setWaEnabled(wa.enabled === true);
    setWaPhoneNumberId(typeof wa.phoneNumberId === 'string' ? wa.phoneNumberId : '');
    setWaBusinessAccountId(typeof wa.businessAccountId === 'string' ? wa.businessAccountId : '');
    setWaAccessToken(typeof wa.accessToken === 'string' ? wa.accessToken : '');
    if (wa.triggers && typeof wa.triggers === 'object') setWaTriggers((prev) => ({ ...prev, ...wa.triggers }));

    setEmailEnabled(email.enabled === true);
    setEmailSenderName(typeof email.senderName === 'string' ? email.senderName : '');
    setEmailReplyTo(typeof email.replyTo === 'string' ? email.replyTo : '');
    if (email.templates && typeof email.templates === 'object') {
      setEmailTemplates((prev) => ({ ...prev, ...email.templates }));
    }
  }, []);

  /** Load the saved communications config from the backend. */
  const loadCommunicationSettings = useCallback(async () => {
    if (!storeRef) return;
    setCommLoading(true);
    try {
      const res = await fetch(`/api/store/communication-settings?store_slug=${encodeURIComponent(storeRef)}`);
      const data = await res.json();
      if (data?.ok && data.communicationConfig) applyCommunicationConfig(data.communicationConfig);
    } catch (err) {
      console.warn('Communication settings load warning:', err);
    } finally {
      setCommLoading(false);
    }
  }, [storeRef, applyCommunicationConfig]);

  // Load whenever one of the three Communications tabs is opened.
  useEffect(() => {
    if (activeSubTab === 'comm_sms' || activeSubTab === 'comm_whatsapp' || activeSubTab === 'comm_email') {
      loadCommunicationSettings();
    }
  }, [activeSubTab, loadCommunicationSettings]);

  /** Persist the SIMPLE (non-Pro) communications config. */
  const handleSaveCommunications = async () => {
    if (!storeRef) {
      setCommNotice({ type: 'error', text: 'Store is not loaded yet. Please refresh and try again.' });
      toastError('Store is not loaded yet. Please refresh and try again.');
      return;
    }
    setCommSaving(true);
    try {
      const res = await fetch('/api/store/communication-settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          store_slug: storeRef,
          communicationConfig: {
            sms: { enabled: smsEnabled, senderId: commSmsSenderId, triggers: smsTriggers, templates: smsTemplates },
            whatsapp: {
              enabled: waEnabled,
              phoneNumberId: waPhoneNumberId,
              businessAccountId: waBusinessAccountId,
              accessToken: waAccessToken,
              triggers: waTriggers,
            },
            email: {
              enabled: emailEnabled,
              senderName: emailSenderName,
              replyTo: emailReplyTo,
              templates: emailTemplates,
            },
          },
        }),
      });
      const data = await res.json();
      if (!data?.ok) {
        setCommNotice({ type: 'error', text: data?.error || 'Could not save communication settings.' });
        toastError(data?.error || 'Could not save communication settings.');
        return;
      }
      applyCommunicationConfig(data.communicationConfig);
      setCommNotice({ type: 'ok', text: data.message || 'Communication settings saved.' });
      toastSuccess('Communication settings saved successfully');
    } catch (err: any) {
      setCommNotice({ type: 'error', text: err?.message || 'Could not save communication settings.' });
      toastError(err?.message || 'Could not save communication settings.');
    } finally {
      setCommSaving(false);
    }
  };

  /** Update a single field of the currently-selected email template. */
  const updateEmailTemplate = (field: keyof EmailTemplate, value: string) => {
    setEmailTemplates((prev) => {
      const current = prev[selectedEmailTemplate] || { subject: '', senderName: '', body: '', html: '' };
      return { ...prev, [selectedEmailTemplate]: { ...current, [field]: value } };
    });
  };

  /** Send a test email for the selected template. */
  const handleSendTestEmail = async () => {
    if (!storeRef) {
      setCommNotice({ type: 'error', text: 'Store is not loaded yet. Please refresh and try again.' });
      return;
    }
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(testEmailTo.trim())) {
      setCommNotice({ type: 'error', text: 'Enter a valid recipient email address first.' });
      return;
    }
    setTestEmailSending(true);
    try {
      const tpl = emailTemplates[selectedEmailTemplate] || { subject: '', body: '', html: '' };
      const res = await fetch('/api/store/test-email', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          store_slug: storeRef,
          to: testEmailTo.trim(),
          templateId: selectedEmailTemplate,
          subject: tpl.subject,
          body: tpl.body,
          html: tpl.html,
        }),
      });
      const data = await res.json();
      setCommNotice({
        type: data?.ok ? 'ok' : 'error',
        text: data?.message || data?.error || 'Test email request completed.',
      });
    } catch (err: any) {
      setCommNotice({ type: 'error', text: err?.message || 'Could not send the test email.' });
    } finally {
      setTestEmailSending(false);
    }
  };

  // Auto-dismiss the communications toast.
  useEffect(() => {
    if (!commNotice) return;
    const timer = setTimeout(() => setCommNotice(null), 5000);
    return () => clearTimeout(timer);
  }, [commNotice]);

  // ── Custom domains (Pro/Enterprise) ──────────

  /** Apply a domainConfig payload to the form fields. */
  const applyDomainConfig = useCallback((cfg: any) => {
    if (!cfg || typeof cfg !== 'object') return;
    setConnectedDomain(typeof cfg.customDomain === 'string' ? cfg.customDomain : '');
    setDomainName(typeof cfg.customDomain === 'string' ? cfg.customDomain : '');
    setDomainStatus(
      cfg.domainStatus === 'verified' || cfg.domainStatus === 'failed' || cfg.domainStatus === 'pending'
        ? cfg.domainStatus
        : ''
    );
    setForceHttps(cfg.forceSSL !== false);
  }, []);

  /** Load the saved domain settings from the backend. */
  const loadDomainSettings = useCallback(async () => {
    if (!storeRef) return;
    setDomainLoading(true);
    try {
      const res = await fetch(`/api/store/domain-settings?store_slug=${encodeURIComponent(storeRef)}`);
      const data = await res.json();
      if (data?.ok && data.domainConfig) applyDomainConfig(data.domainConfig);
      if (data?.dnsTargets) setDnsTargets(data.dnsTargets);
    } catch (err) {
      console.warn('Domain settings load warning:', err);
    } finally {
      setDomainLoading(false);
    }
  }, [storeRef, applyDomainConfig]);

  // Load whenever the Custom domains tab is opened.
  useEffect(() => {
    if (activeSubTab === 'store_domains') loadDomainSettings();
  }, [activeSubTab, loadDomainSettings]);

  /** Save the pending domain (plan-gated server-side). */
  const handleConnectDomain = async () => {
    if (!storeRef) {
      setDomainNotice({ type: 'error', text: 'Store is not loaded yet. Please refresh and try again.' });
      return;
    }
    if (!hasProAccess) {
      setDomainNotice({ type: 'error', text: 'Custom domains require an active Pro or Enterprise plan.' });
      return;
    }
    if (!domainName.trim()) {
      setDomainNotice({ type: 'error', text: 'Enter a domain to connect.' });
      return;
    }
    setDomainBusy('connect');
    try {
      const res = await fetch('/api/store/domain-connect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ store_slug: storeRef, customDomain: domainName.trim() }),
      });
      const data = await res.json();
      if (!res.ok || !data?.ok) {
        setDomainNotice({ type: 'error', text: data?.error || 'Could not save the domain.' });
        return;
      }
      applyDomainConfig(data.domainConfig);
      if (data.dnsTargets) setDnsTargets(data.dnsTargets);
      setDomainNotice({ type: 'ok', text: data.message || 'Domain saved. Now verify your DNS records.' });
    } catch (err: any) {
      setDomainNotice({ type: 'error', text: err?.message || 'Could not save the domain.' });
    } finally {
      setDomainBusy('');
    }
  };

  /** Run the server-side DNS verification for the connected domain. */
  const handleVerifyDomain = async () => {
    if (!storeRef) {
      setDomainNotice({ type: 'error', text: 'Store is not loaded yet. Please refresh and try again.' });
      return;
    }
    const host = (connectedDomain || domainName).trim();
    if (!host) {
      setDomainNotice({ type: 'error', text: 'Connect a domain first, then verify its DNS records.' });
      return;
    }
    setDomainBusy('verify');
    try {
      const res = await fetch('/api/store/domain-verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ store_slug: storeRef, customDomain: host }),
      });
      const data = await res.json();
      if (!res.ok || !data?.ok) {
        setDomainNotice({ type: 'error', text: data?.error || 'Could not verify DNS records.' });
        return;
      }
      if (data.domainConfig) applyDomainConfig(data.domainConfig);
      setDomainNotice({ type: data.verified ? 'ok' : 'error', text: data.message || 'DNS verification finished.' });
    } catch (err: any) {
      setDomainNotice({ type: 'error', text: err?.message || 'Could not verify DNS records.' });
    } finally {
      setDomainBusy('');
    }
  };

  /** Toggle Force HTTPS and persist it immediately. */
  const handleToggleForceHttps = async () => {
    if (!storeRef) {
      setDomainNotice({ type: 'error', text: 'Store is not loaded yet. Please refresh and try again.' });
      return;
    }
    if (!hasProAccess) {
      setDomainNotice({ type: 'error', text: 'Force HTTPS requires an active Pro or Enterprise plan.' });
      return;
    }
    const next = !forceHttps;
    setForceHttps(next);
    setDomainBusy('ssl');
    try {
      const res = await fetch('/api/store/domain-settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ store_slug: storeRef, domainConfig: { forceSSL: next } }),
      });
      const data = await res.json();
      if (!res.ok || !data?.ok) {
        setForceHttps(!next); // revert on failure
        setDomainNotice({ type: 'error', text: data?.error || 'Could not update HTTPS enforcement.' });
        return;
      }
      if (data.domainConfig) applyDomainConfig(data.domainConfig);
      setDomainNotice({ type: 'ok', text: next ? 'Force HTTPS enabled.' : 'Force HTTPS disabled.' });
    } catch (err: any) {
      setForceHttps(!next);
      setDomainNotice({ type: 'error', text: err?.message || 'Could not update HTTPS enforcement.' });
    } finally {
      setDomainBusy('');
    }
  };

  /** Persist the whole domain configuration. */
  const handleSaveDomainSettings = async () => {
    if (!storeRef) {
      setDomainNotice({ type: 'error', text: 'Store is not loaded yet. Please refresh and try again.' });
      toastError('Store is not loaded yet. Please refresh and try again.');
      return;
    }
    setDomainBusy('save');
    try {
      const res = await fetch('/api/store/domain-settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          store_slug: storeRef,
          domainConfig: {
            customDomain: connectedDomain || domainName.trim(),
            domainStatus: domainStatus || undefined,
            forceSSL: forceHttps,
          },
        }),
      });
      const data = await res.json();
      if (!res.ok || !data?.ok) {
        setDomainNotice({ type: 'error', text: data?.error || 'Could not save domain settings.' });
        toastError(data?.error || 'Could not save domain settings.');
        return;
      }
      if (data.domainConfig) applyDomainConfig(data.domainConfig);
      setDomainNotice({ type: 'ok', text: data.message || 'Domain settings saved.' });
      toastSuccess('Domain settings saved successfully');
    } catch (err: any) {
      setDomainNotice({ type: 'error', text: err?.message || 'Could not save domain settings.' });
      toastError(err?.message || 'Could not save domain settings.');
    } finally {
      setDomainBusy('');
    }
  };

  // Auto-dismiss the domain toast.
  useEffect(() => {
    if (!domainNotice) return;
    const timer = setTimeout(() => setDomainNotice(null), 6000);
    return () => clearTimeout(timer);
  }, [domainNotice]);

  // ── Checkout page options ────────────────────

  /** Apply a checkoutConfig payload to the form fields. */
  const applyCheckoutConfig = useCallback((cfg: any) => {
    if (!cfg || typeof cfg !== 'object') return;
    setCheckoutAnnouncement(typeof cfg.announcement === 'string' ? cfg.announcement : '');
    setMinOrderAmount(cfg.minOrderAmount != null && cfg.minOrderAmount !== '' ? String(cfg.minOrderAmount) : '');
    setGuestCheckout(cfg.guestCheckout !== false);
    setRequirePhone(cfg.requirePhone !== false);
    setCustomField1(typeof cfg.customField1 === 'string' ? cfg.customField1 : '');
    setCustomField2(typeof cfg.customField2 === 'string' ? cfg.customField2 : '');
  }, []);

  /** Load the saved checkout options from the backend. */
  const loadCheckoutSettings = useCallback(async () => {
    if (!storeRef) return;
    setCheckoutLoading(true);
    try {
      const res = await fetch(`/api/store/checkout-settings?store_slug=${encodeURIComponent(storeRef)}`);
      const data = await res.json();
      if (data?.ok && data.checkoutConfig) applyCheckoutConfig(data.checkoutConfig);
    } catch (err) {
      console.warn('Checkout settings load warning:', err);
    } finally {
      setCheckoutLoading(false);
    }
  }, [storeRef, applyCheckoutConfig]);

  // Load whenever the Checkout tab is opened.
  useEffect(() => {
    if (activeSubTab === 'settings_checkout') loadCheckoutSettings();
  }, [activeSubTab, loadCheckoutSettings]);

  /** Apply a gift/invoice/NBR payload to the matching form fields. */
  const applyGiftConfig = useCallback((cfg: any) => {
    if (!cfg || typeof cfg !== 'object') return;
    // Canonical names first, then the legacy spellings.
    const cardMessage = cfg.allowGiftCardMessage ?? cfg.allowGiftMessage;
    const hidePrice = cfg.hideInvoicePriceTag ?? cfg.hideInvoicePrice;

    setEnableGiftWrap(cfg.enableGiftPackaging === true);
    setGiftWrapFee(cfg.giftPackagingFee != null && cfg.giftPackagingFee !== '' ? String(cfg.giftPackagingFee) : '');
    setAllowGiftMessage(cardMessage === true);
    setHidePriceTag(hidePrice === true);
  }, []);

  const applyInvoiceConfig = useCallback((cfg: any) => {
    if (!cfg || typeof cfg !== 'object') return;
    setShowInvoiceLogo(cfg.showLogo !== false);
    setInvoiceTitle(typeof cfg.title === 'string' ? cfg.title : '');
    setInvoicePrefix(typeof cfg.prefix === 'string' ? cfg.prefix : '');
    setVatRegistrationNumber(typeof cfg.vatRegistrationNumber === 'string' ? cfg.vatRegistrationNumber : '');
    setInvoiceFooterNote(typeof cfg.footerNote === 'string' ? cfg.footerNote : '');
    if (typeof cfg.printFormat === 'string' && cfg.printFormat) setPrintFormat(cfg.printFormat);
  }, []);

  const applyNbrConfig = useCallback((cfg: any) => {
    if (!cfg || typeof cfg !== 'object') return;
    setBinNumber(typeof cfg.binNumber === 'string' ? cfg.binNumber : '');
    setAutoGenerateMushak(cfg.autoGenerateMushak === true);
    setShowBinOnReceipt(cfg.showBinOnReceipt === true);
    // The API only ever returns a redacted placeholder for the secret.
    setNbrSecretStored(Boolean(cfg.apiSecret));
  }, []);

  const applyTaxConfig = useCallback((cfg: any) => {
    if (!cfg || typeof cfg !== 'object') return;
    // Canonical names first, then the legacy spellings.
    const vat = cfg.vatRegistrationNumber ?? cfg.vatNumber;
    const rate = cfg.standardTaxRate ?? cfg.defaultTaxRate;
    const inclusive = cfg.isTaxInclusive ?? cfg.includeTaxInPrices;
    const onShipping = cfg.applyTaxOnShipping ?? cfg.applyTaxToDelivery;

    setVatNumber(typeof vat === 'string' ? vat : '');
    setTaxRate(rate != null && rate !== '' ? String(rate) : '0');
    setIncludeTaxInPrices(inclusive !== false);
    setTaxOnDelivery(onShipping === true);
    setSeparateTaxBreakdown(cfg.showTaxBreakdown !== false);
  }, []);

  const applyIntegrationsConfig = useCallback((cfg: any) => {
    if (!cfg || typeof cfg !== 'object') return;
    setCourierProvider(cfg.courierProvider || 'Steadfast Courier');
    setFbPixelId(typeof cfg.fbPixelId === 'string' ? cfg.fbPixelId : '');
    setFacebookPageId(typeof cfg.facebookPageId === 'string' ? cfg.facebookPageId : '');
    setGa4Id(typeof cfg.ga4MeasurementId === 'string' ? cfg.ga4MeasurementId : '');
    setSmsSenderId(typeof cfg.smsSenderId === 'string' ? cfg.smsSenderId : '');
    setWebhookUrl(typeof cfg.orderWebhookUrl === 'string' ? cfg.orderWebhookUrl : '');

    // Secrets come back as a placeholder — record only whether one is set, and
    // keep the input blank so the merchant does not accidentally resubmit it.
    setStoredSecrets({
      courierApiKey: Boolean(cfg.courierApiKey),
      courierSecretToken: Boolean(cfg.courierSecretToken),
      fbCapiToken: Boolean(cfg.fbCapiToken),
      smsApiKey: Boolean(cfg.smsApiKey),
    });
    setCourierApiKey('');
    setCourierSecret('');
    setFbCapiToken('');
    setSmsApiKey('');
  }, []);

  const applyInventoryConfig = useCallback((cfg: any) => {
    if (!cfg || typeof cfg !== 'object') return;
    setHideOutOfStock(cfg.hideOutOfStock === true);
    setAllowPreOrder(cfg.allowPreOrder === true);
    setLowStockThreshold(cfg.lowStockThreshold != null && cfg.lowStockThreshold !== '' ? String(cfg.lowStockThreshold) : '');
    setMinQtyPerProduct(cfg.minOrderQty != null && cfg.minOrderQty !== '' ? String(cfg.minOrderQty) : '');
    setMaxQtyPerOrder(cfg.maxOrderQty != null && cfg.maxOrderQty !== '' ? String(cfg.maxOrderQty) : '');
    setAutoCancelHours(cfg.unpaidAutoCancelHours != null && cfg.unpaidAutoCancelHours !== '' ? String(cfg.unpaidAutoCancelHours) : '');
    setSkuPrefix(typeof cfg.skuPrefix === 'string' ? cfg.skuPrefix : '');
    setAiRecommendationsEnabled(cfg.enableAiRecommendations === true);
  }, []);

  //
  // Load the saved gift / invoice / NBR settings when their tab is opened, so
  // the form always reflects what is actually stored on the server rather than
  // whatever happened to be hydrated into the merchant object at boot.
  //
  useEffect(() => {
    if (!storeRef) return;
    const endpointByTab: Record<string, { url: string; key: string; apply: (cfg: any) => void }> = {
      settings_gift: { url: '/api/store/gift-options', key: 'giftOptions', apply: applyGiftConfig },
      settings_invoices: { url: '/api/store/invoice-settings', key: 'invoiceConfig', apply: applyInvoiceConfig },
      settings_nbr: { url: '/api/store/nbr-settings', key: 'nbrConfig', apply: applyNbrConfig },
      settings_properties: { url: '/api/store/inventory-properties', key: 'inventoryConfig', apply: applyInventoryConfig },
      settings_tax: { url: '/api/store/tax-properties', key: 'taxConfig', apply: applyTaxConfig },
      settings_api: { url: '/api/store/integration-properties', key: 'integrationsConfig', apply: applyIntegrationsConfig },
    };

    const target = endpointByTab[activeSubTab];
    if (!target) return;

    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`${target.url}?store_slug=${encodeURIComponent(storeRef)}`);
        const data = await res.json();
        if (!cancelled && data?.ok && data[target.key]) target.apply(data[target.key]);
      } catch (err) {
        console.warn(`${target.key} load warning:`, err);
      }
    })();

    return () => { cancelled = true; };
  }, [activeSubTab, storeRef, applyGiftConfig, applyInvoiceConfig, applyNbrConfig, applyInventoryConfig, applyTaxConfig, applyIntegrationsConfig]);

  /**
   * Persist the checkout options. Sends the explicit payload (not the whole
   * merchant object) so a slow profile autosave cannot clobber these values.
   */
  const handleSaveCheckout = async () => {
    if (!storeRef) {
      setCheckoutNotice({ type: 'error', text: 'Store is not loaded yet. Please refresh and try again.' });
      toastError('Store is not loaded yet. Please refresh and try again.');
      return;
    }

    const trimmedMin = minOrderAmount.trim();
    const payload = {
      announcement: checkoutAnnouncement,
      minOrderAmount: trimmedMin === '' ? null : Number(trimmedMin),
      guestCheckout,
      requirePhone,
      customField1,
      customField2,
    };

    if (trimmedMin !== '' && (!Number.isFinite(Number(trimmedMin)) || Number(trimmedMin) < 0)) {
      setCheckoutNotice({ type: 'error', text: 'Minimum order amount must be a positive number.' });
      toastError('Minimum order amount must be a positive number.');
      return;
    }

    setCheckoutSaving(true);
    try {
      const res = await fetch('/api/store/checkout-settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ store_slug: storeRef, checkoutConfig: payload }),
      });
      const data = await res.json();
      if (!data?.ok) {
        setCheckoutNotice({ type: 'error', text: data?.error || 'Could not save checkout settings.' });
        toastError(data?.error || 'Could not save checkout settings.');
        return;
      }
      // Reflect exactly what the server stored (normalised values).
      applyCheckoutConfig(data.checkoutConfig);
      setCheckoutNotice({ type: 'ok', text: data.message || 'Checkout settings saved.' });
      toastSuccess('Checkout settings saved successfully');
    } catch (err: any) {
      setCheckoutNotice({ type: 'error', text: err?.message || 'Could not save checkout settings.' });
      toastError(err?.message || 'Could not save checkout settings.');
    } finally {
      setCheckoutSaving(false);
    }
  };

  // Auto-dismiss the checkout toast.
  useEffect(() => {
    if (!checkoutNotice) return;
    const timer = setTimeout(() => setCheckoutNotice(null), 5000);
    return () => clearTimeout(timer);
  }, [checkoutNotice]);

  // ── Gift options / invoice / NBR e-invoicing ──
  //
  // These three tabs share one save path: POST the explicit payload to the
  // matching `/api/store/<config>-settings` endpoint (MongoDB is the source of
  // truth) and re-seed the form from the server's normalised response.

  type RemoteConfigName = 'giftOptions' | 'invoiceConfig' | 'nbrConfig' | 'inventoryConfig' | 'taxConfig' | 'integrationsConfig';

  const configEndpoints: Record<RemoteConfigName, string> = {
    giftOptions: '/api/store/gift-options',
    invoiceConfig: '/api/store/invoice-settings',
    nbrConfig: '/api/store/nbr-settings',
    inventoryConfig: '/api/store/inventory-properties',
    taxConfig: '/api/store/tax-properties',
    integrationsConfig: '/api/store/integration-properties',
  };

  /**
   * Persist one remote config block.
   *
   * @returns the saved config, or `null` when the request failed (in which case
   *          a toast has already been surfaced to the merchant).
   */
  const saveRemoteConfig = async (
    name: RemoteConfigName,
    payload: Record<string, unknown>,
    label: string,
  ): Promise<Record<string, any> | null> => {
    if (!storeRef) {
      setConfigNotice({ type: 'error', text: 'Store is not loaded yet. Please refresh and try again.' });
      toastError('Store is not loaded yet. Please refresh and try again.');
      return null;
    }

    setConfigSaving(true);
    try {
      const res = await fetch(configEndpoints[name], {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ store_slug: storeRef, [name]: payload }),
      });
      const data = await res.json();
      if (!data?.ok) {
        setConfigNotice({ type: 'error', text: data?.error || `Could not save ${label}.` });
        toastError(data?.error || `Could not save ${label}.`);
        return null;
      }

      // Keep the in-memory merchant in step so other tabs/views see the change.
      const saved = data[name] || {};
      onUpdateMerchant({ ...merchant, [name]: saved });
      setConfigNotice({ type: 'ok', text: data.message || `${label} saved.` });
      toastSuccess(`${label} saved successfully`);
      return saved;
    } catch (err: any) {
      setConfigNotice({ type: 'error', text: err?.message || `Could not save ${label}.` });
      toastError(err?.message || `Could not save ${label}.`);
      return null;
    } finally {
      setConfigSaving(false);
    }
  };

  const handleSaveGiftOptions = async () => {
    const trimmedFee = giftWrapFee.trim();
    if (enableGiftWrap && trimmedFee !== '' && (!Number.isFinite(Number(trimmedFee)) || Number(trimmedFee) < 0)) {
      setConfigNotice({ type: 'error', text: 'Gift wrapping fee must be a positive number.' });
      return;
    }

    const saved = await saveRemoteConfig('giftOptions', {
      enableGiftPackaging: enableGiftWrap,
      giftPackagingFee: enableGiftWrap && trimmedFee !== '' ? Number(trimmedFee) : null,
      allowGiftCardMessage: allowGiftMessage,
      hideInvoicePriceTag: hidePriceTag,
    }, 'Gift options');

    if (saved) {
      setEnableGiftWrap(!!saved.enableGiftPackaging);
      setGiftWrapFee(saved.giftPackagingFee != null ? String(saved.giftPackagingFee) : '');
      setAllowGiftMessage(!!(saved.allowGiftCardMessage ?? saved.allowGiftMessage));
      setHidePriceTag(!!(saved.hideInvoicePriceTag ?? saved.hideInvoicePrice));
    }
  };

  const handleSaveInvoiceSettings = async () => {
    const saved = await saveRemoteConfig('invoiceConfig', {
      showLogo: showInvoiceLogo,
      title: invoiceTitle,
      prefix: invoicePrefix,
      vatRegistrationNumber,
      footerNote: invoiceFooterNote,
      printFormat,
    }, 'Invoice settings');

    if (saved) {
      setShowInvoiceLogo(saved.showLogo !== false);
      setInvoiceTitle(saved.title || '');
      setInvoicePrefix(saved.prefix || '');
      setVatRegistrationNumber(saved.vatRegistrationNumber || '');
      setInvoiceFooterNote(saved.footerNote || '');
      setPrintFormat(saved.printFormat || 'Standard A4 / PDF');
    }
  };

  const handleSaveTaxSettings = async () => {
    const trimmedRate = taxRate.trim();
    const rate = trimmedRate === '' ? 0 : Number(trimmedRate);
    if (!Number.isFinite(rate) || rate < 0 || rate > 100) {
      setConfigNotice({ type: 'error', text: 'Default VAT rate must be between 0 and 100.' });
      return;
    }

    const saved = await saveRemoteConfig('taxConfig', {
      vatRegistrationNumber: vatNumber.trim(),
      standardTaxRate: rate,
      isTaxInclusive: includeTaxInPrices,
      applyTaxOnShipping: taxOnDelivery,
      showTaxBreakdown: separateTaxBreakdown,
    }, 'Tax settings');

    if (saved) applyTaxConfig(saved);
  };

  const handleSaveIntegrations = async () => {
    // Gated panels are read-only, so there is nothing to persist.
    if (!hasProAccess) {
      setConfigNotice({ type: 'error', text: 'API integrations require an active Pro or Enterprise plan.' });
      return;
    }

    const trimmedWebhook = webhookUrl.trim();
    if (trimmedWebhook && !/^https?:\/\//i.test(trimmedWebhook)) {
      setConfigNotice({ type: 'error', text: 'Webhook URL must start with http:// or https://.' });
      return;
    }

    // Only send secrets the merchant actually typed — omitted keys are kept.
    const payload: Record<string, unknown> = {
      courierProvider,
      fbPixelId: fbPixelId.trim(),
      facebookPageId: facebookPageId.trim(),
      ga4MeasurementId: ga4Id.trim(),
      smsSenderId: smsSenderId.trim(),
      orderWebhookUrl: trimmedWebhook,
    };
    if (courierApiKey.trim()) payload.courierApiKey = courierApiKey.trim();
    if (courierSecret.trim()) payload.courierSecretToken = courierSecret.trim();
    if (fbCapiToken.trim()) payload.fbCapiToken = fbCapiToken.trim();
    if (smsApiKey.trim()) payload.smsApiKey = smsApiKey.trim();

    const saved = await saveRemoteConfig('integrationsConfig', payload, 'API integrations');
    if (saved) applyIntegrationsConfig(saved);
  };

  /**
   * Send a real JSON ping to the merchant's webhook URL.
   *
   * Performed server-side so the request is not subject to browser CORS rules.
   */
  const handleTestWebhook = async () => {
    if (!hasProAccess) {
      setWebhookTestResult({ type: 'error', text: 'Webhook testing requires an active Pro or Enterprise plan.' });
      return;
    }

    const target = webhookUrl.trim();
    if (!target) {
      setWebhookTestResult({ type: 'error', text: 'Enter a webhook URL first.' });
      return;
    }
    if (!/^https?:\/\//i.test(target)) {
      setWebhookTestResult({ type: 'error', text: 'Webhook URL must start with http:// or https://.' });
      return;
    }

    setWebhookTesting(true);
    setWebhookTestResult(null);
    try {
      const res = await fetch('/api/store/test-webhook', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ store_slug: storeRef, url: target }),
      });
      const data = await res.json();
      setWebhookTestResult({
        type: data?.ok ? 'ok' : 'error',
        text: data?.ok
          ? (data.message || 'Test ping delivered successfully.')
          : (data?.error || 'The endpoint could not be reached.'),
      });
    } catch (err: any) {
      setWebhookTestResult({ type: 'error', text: err?.message || 'The endpoint could not be reached.' });
    } finally {
      setWebhookTesting(false);
    }
  };

  // Auto-dismiss the webhook test result.
  useEffect(() => {
    if (!webhookTestResult) return;
    const timer = setTimeout(() => setWebhookTestResult(null), 8000);
    return () => clearTimeout(timer);
  }, [webhookTestResult]);

  /** Parse an optional positive integer field, or return null when blank. */
  const optionalNumber = (value: string) => {
    const trimmed = value.trim();
    return trimmed === '' ? null : Number(trimmed);
  };

  const handleSaveInventorySettings = async () => {
    const min = optionalNumber(minQtyPerProduct);
    const max = optionalNumber(maxQtyPerOrder);

    const invalid = [
      [lowStockThreshold, 'Low stock threshold'],
      [minQtyPerProduct, 'Minimum quantity per product'],
      [maxQtyPerOrder, 'Maximum quantity per order'],
      [autoCancelHours, 'Auto-cancellation hours'],
    ].find(([raw]) => {
      const t = String(raw).trim();
      return t !== '' && (!Number.isFinite(Number(t)) || Number(t) < 0);
    });
    if (invalid) {
      setConfigNotice({ type: 'error', text: `${invalid[1]} must be a positive number.` });
      return;
    }

    if (min != null && max != null && max < min) {
      setConfigNotice({ type: 'error', text: 'Maximum quantity per order cannot be less than the minimum.' });
      return;
    }

    const saved = await saveRemoteConfig('inventoryConfig', {
      hideOutOfStock,
      allowPreOrder,
      lowStockThreshold: optionalNumber(lowStockThreshold),
      minOrderQty: min,
      maxOrderQty: max,
      unpaidAutoCancelHours: optionalNumber(autoCancelHours),
      skuPrefix: skuPrefix.trim(),
      enableAiRecommendations: aiRecommendationsEnabled,
    }, 'Inventory & order properties');

    if (saved) applyInventoryConfig(saved);
  };

  const handleSaveNbrSettings = async () => {
    const trimmedBin = binNumber.trim();
    if (trimmedBin !== '' && !/^\d{9}$|^\d{13}$/.test(trimmedBin)) {
      setConfigNotice({ type: 'error', text: 'BIN must be 9 or 13 digits.' });
      return;
    }

    const payload: Record<string, unknown> = {
      binNumber: trimmedBin,
      autoGenerateMushak,
      showBinOnReceipt,
    };
    // Only send the secret when the merchant actually typed a new one —
    // otherwise the stored value would be wiped by an empty string.
    if (nbrApiSecret.trim() !== '') payload.apiSecret = nbrApiSecret.trim();

    const saved = await saveRemoteConfig('nbrConfig', payload, 'NBR e-invoicing settings');

    if (saved) {
      setBinNumber(saved.binNumber || '');
      setAutoGenerateMushak(!!saved.autoGenerateMushak);
      setShowBinOnReceipt(!!saved.showBinOnReceipt);
      setNbrApiSecret('');
      setNbrSecretStored(Boolean(saved.apiSecret));
    }
  };

  // Auto-dismiss the gift/invoice/NBR toast.
  useEffect(() => {
    if (!configNotice) return;
    const timer = setTimeout(() => setConfigNotice(null), 5000);
    return () => clearTimeout(timer);
  }, [configNotice]);

  const PlanRestrictionBanner = () => (
    <div className="bg-amber-500/10 border border-amber-500/20 rounded-xl p-4 flex items-center justify-between mb-6">
      <div className="text-sm text-amber-500">This advanced feature requires a Pro or Enterprise Plan. Upgrade to Unlock.</div>
      <button className="px-4 py-2 bg-amber-500 text-slate-950 font-bold rounded-lg text-xs hover:bg-amber-400 transition">Upgrade Plan</button>
    </div>
  );

  // Toast the merchant the moment BOTH primary instant-chat options become
  // configured simultaneously (Facebook/Messenger + WhatsApp): only the 1st
  // (Messenger) will float on the storefront. Resets when either is cleared
  // so editing back into the dual state notifies again.
  const hasMessengerChat = Boolean(
    facebookUrl.trim() || facebookPageId.trim() || (merchant as any)?.integrationsConfig?.facebookPageId?.trim?.()
  );
  const hasWhatsappChat = Boolean(whatsappNumber.trim());
  useEffect(() => {
    if (activeSubTab !== 'store_social') return;
    if (hasMessengerChat && hasWhatsappChat) {
      if (!dualChatToastedRef.current) {
        dualChatToastedRef.current = true;
        toastInfo('নোট: স্টোরফ্রন্টের লুক সুন্দর রাখতে শুধুমাত্র ১ম প্রাথমিক চ্যাট বাটনটি (মেসেঞ্জার/হোয়াটসঅ্যাপ) ফ্লোটিং দেখাবে।');
      }
    } else {
      dualChatToastedRef.current = false;
    }
  }, [activeSubTab, hasMessengerChat, hasWhatsappChat, toastInfo]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const updatedThemeConfig = merchant.themeConfig ? {
      ...merchant.themeConfig,
      storeLogoText: storeName,
      aiRecommendationsEnabled
    } : {
      storeLogoText: storeName,
      aiRecommendationsEnabled
    };

    // Build the merchant payload for backend persistence.
    const merchantPayload: Record<string, any> = {
      storeName,
      storeSlug,
      supportEmail,
      supportPhone,
      logoUrl,
      storeTagline,
      storeDescription,
      whatsappNumber: normalizeWhatsapp(whatsappNumber),
      facebookUrl,
      instagramUrl,
      tiktokUrl,
      ...normalizeChatHandles(messengerHandle, telegramHandle),
      currency: currency as any,
      language: language as any,
      themeConfig: updatedThemeConfig,
      pickupAddress,
      // Account settings fields
      ownerName: accountName,
      email: accountEmail,
      // The account phone lives on its OWN keys — writing it to `phone` used to
      // overwrite the support contact the dashboard's STEP 03 is derived from.
      ownerPhone: accountPhone,
      accountPhone,
    };

    // 1. Update in-memory merchant state (instant UI feedback).
    onUpdateMerchant({
      ...merchant,
      ...merchantPayload,
    } as MerchantProfile);

    // 2. Persist to backend via /api/stores/update so changes survive reload
    //    and tab switches. Strip `_id` (Mongo error on $set) and never send a
    //    non-numeric `id` to Supabase (bigint PK column → 22P02 error).
    const { id: _stripId, _id: _stripMongoId, ...cleanPayload } = merchantPayload;
    setIsSaving(true);
    try {
      // Shared helper: trims oversized base64 fields, caps payload size, and
      // enforces a 503 backoff so a transient DB outage cannot become a retry
      // loop. `force: true` lets an explicit user click retry even during the
      // cooldown.
      const result = await postStoreUpdate({ merchant: cleanPayload }, { force: true });
      if (!result.ok) {
        const msg = result.error || `HTTP ${result.status}`;
        const diagTags: string[] = [];
        if (result.data?.code) diagTags.push(`code: ${result.data.code}`);
        if (result.data?.activeCluster !== undefined) diagTags.push(`cluster: ${result.data.activeCluster ?? 'none'}`);
        if (typeof result.retryAfterMs === 'number' && result.retryAfterMs > 0) {
          diagTags.push(`retry in ${Math.max(1, Math.ceil(result.retryAfterMs / 1000))}s`);
        }
        const diagSuffix = diagTags.length ? ` (${diagTags.join(', ')})` : '';
        setSavedSuccess(false);
        toastError(
          result.status === 503
            ? `${msg}${diagSuffix}`
            : 'Settings save failed: ' + msg,
        );
        return;
      }
      toastSuccess('Store details saved successfully');
    } catch (err: any) {
      setSavedSuccess(false);
      toastError('Settings save failed: ' + (err?.message || 'Network error'));
      return;
    } finally {
      setIsSaving(false);
    }

    setSavedSuccess(true);
    setTimeout(() => setSavedSuccess(false), 3000);
  };

  // ── COD constraints + shipping rates (Settings → Constraints) ───────────
  //
  // These fields used to be component state only: a merchant typed an Inside
  // City fee here and the checkout kept quoting the old number, because the
  // value never left the browser. They now load from and save to the SAME
  // shipping config the checkout reads (`/api/store/shipping-config`).

  /** Hydrate the COD + shipping fields from the database. */
  const loadConstraints = useCallback(async () => {
    if (!storeRef) return;
    try {
      const stored = await loadShippingConfig(storeRef);
      if (!stored) return;
      setEnableCod(stored.isEnabled);
      setMaxCodValue(stored.maxOrderLimit != null ? String(stored.maxOrderLimit) : '');
      setRequireAdvance(stored.requestAdvanceDeliveryCharge);
      setAdvanceFee(stored.advanceDeliveryChargeAmount != null ? String(stored.advanceDeliveryChargeAmount) : '');
      setInsideCityFee(stored.insideDhakaFee != null ? String(stored.insideDhakaFee) : '');
      setOutsideCityFee(stored.outsideDhakaFee != null ? String(stored.outsideDhakaFee) : '');
      setFreeShippingThreshold(stored.freeShippingThreshold != null ? String(stored.freeShippingThreshold) : '');
      // `''` (not the previous state) when neither the config nor the store
      // record carries a district — the dropdown then shows its "not set"
      // placeholder instead of a district the merchant never chose.
      setBaseCity(stored.baseCity || resolveSavedDistrict(merchant as any) || '');
      setSubDhakaAreas(Array.isArray(stored.subDhakaAreas) ? stored.subDhakaAreas : []);
    } catch (err) {
      console.warn('[SettingsView] COD constraints load warning:', err);
    }
  }, [storeRef, merchant]);

  useEffect(() => {
    if (activeSubTab === 'settings_constraints') void loadConstraints();
  }, [activeSubTab, loadConstraints]);

  /**
   * Persist the COD constraints + shipping rates.
   *
   * Every number is written EXACTLY as typed. A cleared field is sent as an
   * empty string, which the server stores as NULL ("never priced") — never as
   * a fabricated ৳0 and never as a hardcoded default.
   */
  const handleSaveConstraints = async () => {
    if (!storeRef) {
      setConstraintsNotice({ type: 'error', text: 'Store is not loaded yet. Please refresh and try again.' });
      toastError('Store is not loaded yet. Please refresh and try again.');
      return;
    }
    if (!baseCity || baseCity.trim() === '') {
      setConstraintsNotice({
        type: 'error',
        text: 'Store District / City is required. Please choose your store\'s district before saving.',
      });
      toastError('Store District / City is required. Please choose your store\'s district before saving.');
      return;
    }
    setConstraintsSaving(true);
    // A cleared field is sent as `null` — the server stores it as NULL ("never
    // priced"), so the checkout shows no fee instead of a fabricated ৳0.
    const optionalFee = (raw: string): number | null =>
      raw.trim() === '' ? null : Number(raw);
    try {
      const saved = await saveShippingConfig(storeRef, {
        isEnabled: enableCod,
        requestAdvanceDeliveryCharge: requireAdvance,
        advanceDeliveryChargeAmount: optionalFee(advanceFee),
        insideDhakaFee: optionalFee(insideCityFee),
        outsideDhakaFee: optionalFee(outsideCityFee),
        freeShippingThreshold: optionalFee(freeShippingThreshold),
        maxOrderLimit: optionalFee(maxCodValue),
        // An EXPLICIT array (even an empty one) is written, so removing every
        // tag with × really clears the merchant's list instead of leaving the
        // previous one in the database.
        subDhakaAreas,
        // Written under BOTH spellings together: a reader that prefers
        // `base_district` must see the SAME district as `base_city`, otherwise
        // an old value in one column surfaced as a different district.
        baseCity,
        baseDistrict: baseCity,
      });
      if (!saved) {
        const errMsg = formatShippingSaveError('Delivery settings could not be saved to the database. Please try again.');
        setConstraintsNotice({ type: 'error', text: errMsg });
        toastError(errMsg);
        return;
      }
      saveDeliveryConfigSnapshot(storeRef, {
        ...saved,
        baseCity,
        subDhakaAreas,
        isEnabled: enableCod,
      } as any);
      setConstraintsNotice({ type: 'ok', text: 'Delivery settings saved — the checkout now uses these exact values.' });
      toastSuccess('Delivery settings saved successfully');
    } catch (err: any) {
      setConstraintsNotice({ type: 'error', text: err?.message || 'Delivery settings could not be saved.' });
      toastError(err?.message || 'Delivery settings could not be saved.');
    } finally {
      setConstraintsSaving(false);
    }
  };

  // ── Locale / currency persistence (Languages & currencies) ──

  /** Currency code -> display symbol, mirroring the server's table. */
  const CURRENCY_SYMBOL_BY_CODE: Record<string, string> = { BDT: '৳', USD: '$', SAR: '﷼', EUR: '€', GBP: '£', INR: '₹' };

  /** Apply a localeConfig payload to the form fields. */
  const applyLocaleConfig = useCallback((cfg: any) => {
    if (!cfg || typeof cfg !== 'object') return;
    if (typeof cfg.primaryCurrency === 'string' && cfg.primaryCurrency) setCurrency(cfg.primaryCurrency);
    const lang = cfg.defaultLanguage === 'bn' ? 'bn' : (cfg.defaultLanguage ? 'en-US' : '');
    if (lang) setLanguage(lang);
  }, []);

  /** Load the saved locale settings from the backend. */
  const loadLocaleSettings = useCallback(async () => {
    if (!storeRef) return;
    try {
      const res = await fetch(`/api/stores/locale?store_slug=${encodeURIComponent(storeRef)}`);
      const data = await res.json();
      if (data?.ok && data.localeConfig) applyLocaleConfig(data.localeConfig);
    } catch (err) {
      console.warn('Locale settings load warning:', err);
    }
  }, [storeRef, applyLocaleConfig]);

  // Load whenever the Languages tab is opened.
  useEffect(() => {
    if (activeSubTab === 'settings_languages') loadLocaleSettings();
  }, [activeSubTab, loadLocaleSettings]);

  /** Persist the selected currency + default language to the store record. */
  const handleSaveLocale = async () => {
    if (!storeRef) {
      setLocaleNotice({ type: 'error', text: 'Store is not loaded yet. Please refresh and try again.' });
      toastError('Store is not loaded yet. Please refresh and try again.');
      return;
    }
    setLocaleSaving(true);
    try {
      const res = await fetch('/api/stores/update-locale', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          store_slug: storeRef,
          localeConfig: {
            primaryCurrency: currency,
            currencySymbol: CURRENCY_SYMBOL_BY_CODE[currency] || currency,
            defaultLanguage: language,
          },
        }),
      });
      const data = await res.json();
      if (!data?.ok) {
        setLocaleNotice({ type: 'error', text: data?.error || 'Could not save language & currency settings.' });
        toastError(data?.error || 'Could not save language & currency settings.');
        return;
      }
      const saved = data.localeConfig || {};
      if (saved.primaryCurrency) setCurrency(saved.primaryCurrency);
      if (saved.defaultLanguage) setLanguage(saved.defaultLanguage === 'bn' ? 'bn' : 'en-US');
      applyLocaleConfig(saved);
      // Keep the in-memory merchant in step so other views see the change.
      onUpdateMerchant({ ...merchant, currency: saved.primaryCurrency || currency, language: saved.defaultLanguage || language });
      setLocaleNotice({ type: 'ok', text: data.message || 'Language & currency saved.' });
      toastSuccess('Language & currency saved successfully');
    } catch (err: any) {
      setLocaleNotice({ type: 'error', text: err?.message || 'Could not save language & currency settings.' });
      toastError(err?.message || 'Could not save language & currency settings.');
    } finally {
      setLocaleSaving(false);
    }
  };

  // Auto-dismiss the locale toast.
  useEffect(() => {
    if (!localeNotice) return;
    const timer = setTimeout(() => setLocaleNotice(null), 5000);
    return () => clearTimeout(timer);
  }, [localeNotice]);

  // ── Legal policies persistence ───────────────

  /** Apply a policies payload to the form fields. */
  const applyPolicies = useCallback((cfg: any) => {
    if (!cfg || typeof cfg !== 'object') return;
    setPrivacyPolicy(typeof cfg.privacyPolicy === 'string' ? cfg.privacyPolicy : '');
    setTermsOfService(typeof cfg.termsOfService === 'string' ? cfg.termsOfService : '');
    setReturnPolicy(typeof cfg.returnRefundPolicy === 'string' ? cfg.returnRefundPolicy : '');
    setShippingPolicy(typeof cfg.shippingPolicy === 'string' ? cfg.shippingPolicy : '');
    setShowLegalLinks(cfg.showInFooter !== false);
  }, []);

  /** Load the saved legal policies from the backend. */
  const loadPolicies = useCallback(async () => {
    if (!storeRef) return;
    setPoliciesLoading(true);
    try {
      const res = await fetch(`/api/store/policies?store_slug=${encodeURIComponent(storeRef)}`);
      const data = await res.json();
      if (data?.ok && data.policies) applyPolicies(data.policies);
    } catch (err) {
      console.warn('Policies load warning:', err);
    } finally {
      setPoliciesLoading(false);
    }
  }, [storeRef, applyPolicies]);

  // Load whenever the Legal policies tab is opened.
  useEffect(() => {
    if (activeSubTab === 'store_policies') loadPolicies();
  }, [activeSubTab, loadPolicies]);

  /** Persist the legal policies + footer toggle to MongoDB. */
  const handleSavePolicies = async () => {
    if (!storeRef) {
      setPoliciesNotice({ type: 'error', text: 'Store is not loaded yet. Please refresh and try again.' });
      toastError('Store is not loaded yet. Please refresh and try again.');
      return;
    }
    setPoliciesSaving(true);
    try {
      const res = await fetch('/api/store/policies', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          store_slug: storeRef,
          policies: {
            privacyPolicy,
            termsOfService,
            returnRefundPolicy: returnPolicy,
            shippingPolicy,
            showInFooter: showLegalLinks,
          },
        }),
      });
      const data = await res.json();
      if (!data?.ok) {
        setPoliciesNotice({ type: 'error', text: data?.error || 'Could not save legal policies.' });
        toastError(data?.error || 'Could not save legal policies.');
        return;
      }
      applyPolicies(data.policies);
      setPoliciesNotice({ type: 'ok', text: data.message || 'Legal policies saved.' });
      toastSuccess('Legal policies saved successfully');
    } catch (err: any) {
      setPoliciesNotice({ type: 'error', text: err?.message || 'Could not save legal policies.' });
      toastError(err?.message || 'Could not save legal policies.');
    } finally {
      setPoliciesSaving(false);
    }
  };

  /** Toggle the footer-links setting and persist it immediately. */
  const handleToggleLegalLinks = async () => {
    const next = !showLegalLinks;
    setShowLegalLinks(next);
    if (!storeRef) return;
    try {
      const res = await fetch('/api/store/policies', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ store_slug: storeRef, policies: { showInFooter: next } }),
      });
      const data = await res.json();
      if (!data?.ok) {
        setShowLegalLinks(!next); // revert
        setPoliciesNotice({ type: 'error', text: data?.error || 'Could not update the footer setting.' });
        return;
      }
      if (data.policies) applyPolicies(data.policies);
      setPoliciesNotice({ type: 'ok', text: next ? 'Policy links will show in the storefront footer.' : 'Policy links hidden from the storefront footer.' });
    } catch (err: any) {
      setShowLegalLinks(!next);
      setPoliciesNotice({ type: 'error', text: err?.message || 'Could not update the footer setting.' });
    }
  };

  // Auto-dismiss the policies toast.
  useEffect(() => {
    if (!policiesNotice) return;
    const timer = setTimeout(() => setPoliciesNotice(null), 5000);
    return () => clearTimeout(timer);
  }, [policiesNotice]);

  // Auto-dismiss the FAQ toast.
  useEffect(() => {
    if (!faqNotice) return;
    const timer = setTimeout(() => setFaqNotice(null), 6000);
    return () => clearTimeout(timer);
  }, [faqNotice]);

  /** Generate FAQ pairs + a script from the filled policy texts. */
  const generateFaqAndChatbot = async () => {
    if (!privacyPolicy && !termsOfService && !returnPolicy && !shippingPolicy) {
      setFaqNotice({ type: 'error', text: 'Fill in at least one policy so the AI can analyse it.' });
      return;
    }

    setIsGeneratingFaq(true);
    setFaqNotice(null);
    try {
      const response = await fetch('/api/ai/generate-faq', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          policies: {
            privacy: privacyPolicy,
            terms: termsOfService,
            return: returnPolicy,
            shipping: shippingPolicy
          },
          storeName: storeName
        }),
      });

      const data = await response.json();
      if (!response.ok || !Array.isArray(data?.faq)) {
        setFaqNotice({ type: 'error', text: data?.message || 'Could not generate the FAQ. Please try again.' });
        return;
      }
      setGeneratedFaq(data.faq);
      setChatbotScript(data.chatbotScript || '');
      setFaqNotice({ type: 'ok', text: `Generated ${data.faq.length} FAQ pair(s).` });
    } catch (err: any) {
      console.error('AI FAQ Error:', err);
      setFaqNotice({ type: 'error', text: err?.message || 'Failed to generate AI FAQ & Chatbot script.' });
    } finally {
      setIsGeneratingFaq(false);
    }
  };

  const generalItems: { id: SettingsSubTab; label: string; icon: React.ElementType; isPro?: boolean }[] = [
    { id: 'settings_general', label: 'General', icon: SettingsIcon },
    { id: 'settings_account', label: 'Account settings', icon: User },
    { id: 'settings_security', label: 'Security settings', icon: ShieldCheck },
    { id: 'settings_languages', label: 'Languages & currencies', icon: Globe },
    { id: 'settings_checkout', label: 'Checkout page options', icon: ShoppingCart },
    { id: 'settings_gift', label: 'Gift options', icon: Gift },
    { id: 'settings_invoices', label: 'Configure your invoices', icon: FileText },
    { id: 'settings_properties', label: 'Orders and products properties', icon: Sliders },
    { id: 'settings_constraints', label: 'Shipping and payment constraints', icon: Truck },
    { id: 'settings_tax', label: 'Tax settings', icon: Percent },
    { id: 'settings_nbr', label: 'NBR VAT & E-Invoicing Integration (Bangladesh)', icon: CheckCircle },
    { id: 'settings_notifications', label: 'Staff notifications', icon: Bell },
    { id: 'settings_api', label: 'API integrations', icon: Key, isPro: true },
    { id: 'settings_export', label: 'Export requests', icon: Download, isPro: true },
  ];

  const communicationItems: { id: SettingsSubTab; label: string; icon: React.ElementType }[] = [
    { id: 'comm_sms', label: 'SMS notifications', icon: Smartphone },
    { id: 'comm_whatsapp', label: 'WhatsApp configuration', icon: MessageSquare },
    { id: 'comm_email', label: 'Email templates', icon: Mail },
  ];

  const storeSettingsItems: { id: SettingsSubTab; label: string; icon: React.ElementType; isPro?: boolean }[] = [
    // Social first: it is the panel F-commerce merchants open most often, and
    // it is also the target of the sidebar's "Social & Chat Setup" entry.
    { id: 'store_social', label: 'Social & Chat Setup', icon: Share2 },
    { id: 'store_details', label: 'Store details', icon: Store },
    { id: 'store_domains', label: 'Custom domains', icon: Link, isPro: true },
    { id: 'store_policies', label: 'Legal policies', icon: BookOpen },
  ];

  const getSubTabTitle = () => {
    const all = [...generalItems, ...communicationItems, ...storeSettingsItems];
    const found = all.find(i => i.id === activeSubTab);
    return found ? found.label : 'Settings';
  };

  return (
    <div className="grid grid-cols-[280px_1fr] gap-6 min-h-[calc(100vh-140px)] items-start">

      {/* Left Zid-Style Settings Sidebar Navigation Panel */}
      <aside className="w-[280px] bg-[#161B28] border border-[#272F45] rounded-3xl p-4 shrink-0 shadow-xl space-y-6 sticky top-24">
        <div>
          <div className="px-3 py-2 text-xs font-black uppercase tracking-wider text-slate-400 flex items-center justify-between">
            <span>Settings Hub</span>
            <span className="text-[10px] text-[#00D68F] bg-[#00D68F]/10 px-2 py-0.5 rounded-full border border-[#00D68F]/20">Zid Enterprise</span>
          </div>
        </div>

        <div className="space-y-6">

          {/* Group 1: General */}
          <div className="space-y-1">
            <div className="text-[10px] uppercase font-bold tracking-wider text-slate-500 px-3 pb-1">
              General
            </div>
            {generalItems.map((item) => {
              const Icon = item.icon;
              const isActive = activeSubTab === item.id;
              return (
                <button
                  key={item.id}
                  onClick={() => setActiveSubTab(item.id)}
                  className={`
                    w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-xs font-medium transition cursor-pointer text-left
                    ${isActive
                      ? 'bg-[#00D68F]/15 text-[#00D68F] font-bold border border-[#00D68F]/30 shadow-xs'
                      : 'text-slate-300 hover:text-white hover:bg-[#1E2538]'
                    }
                  `}
                >
                  <Icon className={`w-4 h-4 shrink-0 ${isActive ? 'text-[#00D68F]' : 'text-slate-400'}`} />
                  <span className="truncate">{item.label}</span>
                  {item.isPro && <span className="ml-auto text-[9px] bg-amber-500/10 text-amber-500 border border-amber-500/20 px-1.5 py-0.5 rounded">Pro</span>}
                </button>
              );
            })}
          </div>

          {/* Group 2: Communications (Expandable dropdown) */}
          <div className="space-y-1 pt-2 border-t border-[#272F45]">
            <button
              onClick={() => setIsCommExpanded(!isCommExpanded)}
              className="w-full flex items-center justify-between text-[10px] uppercase font-bold tracking-wider text-slate-500 px-3 py-1 cursor-pointer hover:text-slate-300 transition"
            >
              <span>Communications</span>
              <ChevronDown className={`w-3.5 h-3.5 transition-transform ${isCommExpanded ? 'rotate-180' : ''}`} />
            </button>

            {isCommExpanded && (
              <div className="space-y-1 pt-1">
                {communicationItems.map((item) => {
                  const Icon = item.icon;
                  const isActive = activeSubTab === item.id;
                  return (
                    <button
                      key={item.id}
                      onClick={() => setActiveSubTab(item.id)}
                      className={`
                        w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-xs font-medium transition cursor-pointer text-left
                        ${isActive
                          ? 'bg-[#00D68F]/15 text-[#00D68F] font-bold border border-[#00D68F]/30 shadow-xs'
                          : 'text-slate-300 hover:text-white hover:bg-[#1E2538]'
                        }
                      `}
                    >
                      <Icon className={`w-4 h-4 shrink-0 ${isActive ? 'text-[#00D68F]' : 'text-slate-400'}`} />
                      <span className="truncate">{item.label}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Group 3: Store (Expandable dropdown) */}
          <div className="space-y-1 pt-2 border-t border-[#272F45]">
            <button
              onClick={() => setIsStoreExpanded(!isStoreExpanded)}
              className="w-full flex items-center justify-between text-[10px] uppercase font-bold tracking-wider text-slate-500 px-3 py-1 cursor-pointer hover:text-slate-300 transition"
            >
              <span>Store</span>
              <ChevronDown className={`w-3.5 h-3.5 transition-transform ${isStoreExpanded ? 'rotate-180' : ''}`} />
            </button>

            {isStoreExpanded && (
              <div className="space-y-1 pt-1">
                {storeSettingsItems.map((item) => {
                  const Icon = item.icon;
                  const isActive = activeSubTab === item.id;
                  return (
                    <button
                      key={item.id}
                      onClick={() => setActiveSubTab(item.id)}
                      className={`
                        w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-xs font-medium transition cursor-pointer text-left
                        ${isActive
                          ? 'bg-[#00D68F]/15 text-[#00D68F] font-bold border border-[#00D68F]/30 shadow-xs'
                          : 'text-slate-300 hover:text-white hover:bg-[#1E2538]'
                        }
                      `}
                    >
                      <Icon className={`w-4 h-4 shrink-0 ${isActive ? 'text-[#00D68F]' : 'text-slate-400'}`} />
                      <span className="truncate">{item.label}</span>
                      {item.isPro && <span className="ml-auto text-[9px] bg-amber-500/10 text-amber-500 border border-amber-500/20 px-1.5 py-0.5 rounded">Pro</span>}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

        </div>
      </aside>

      {/* Right Container: Active Settings Panel */}
      <main className="flex-1 bg-[#161B28] border border-[#272F45] rounded-3xl p-6 sm:p-8 shadow-xl space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-[#272F45] pb-6">
          <div>
            <div className="text-[11px] font-mono text-[#00D68F] uppercase tracking-wider">Configuration Panel</div>
            <h2 className="text-xl sm:text-2xl font-black text-white tracking-tight mt-0.5">{getSubTabTitle()}</h2>
            <p className="text-xs text-slate-400 mt-1">Manage your merchant account properties, regional constraints, and store configurations.</p>
          </div>

          {savedSuccess && (
            <div className="bg-[#00D68F]/20 border border-[#00D68F] text-[#00D68F] px-4 py-2 rounded-xl text-xs font-bold flex items-center gap-2 animate-bounce">
              <Check className="w-4 h-4" />
              <span>Settings saved successfully!</span>
            </div>
          )}
        </div>

        {/* Form Body for Active Tab */}
        <form onSubmit={handleSave} className="space-y-6 text-xs">

          {activeSubTab === 'settings_general' && (
            <div className="space-y-4">
              {/* Store configuration fields — General tab */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-slate-300 font-bold mb-1.5">Store Title / Merchant Name</label>
                  <input
                    type="text"
                    value={storeName}
                    onChange={(e) => setStoreName(e.target.value)}
                    className="w-full bg-[#101420] border border-[#2E3852] rounded-xl px-3.5 py-2.5 text-white focus:border-[#00D68F] outline-none"
                  />
                </div>
                <div>
                  <label className="block text-slate-300 font-bold mb-1.5">Store Slug URL Path</label>
                  <div className="flex">
                    <span className="bg-[#1D2436] border border-r-0 border-[#2E3852] px-3 py-2.5 rounded-l-xl text-slate-400 text-xs font-mono">/e/</span>
                    <input
                      type="text"
                      value={storeSlug}
                      onChange={(e) => setStoreSlug(e.target.value)}
                      className="w-full bg-[#101420] border border-[#2E3852] rounded-r-xl px-3.5 py-2.5 text-white focus:border-[#00D68F] outline-none font-mono"
                    />
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-slate-300 font-bold mb-1.5">Support Email Address</label>
                  <input
                    type="email"
                    value={supportEmail}
                    onChange={(e) => setSupportEmail(e.target.value)}
                    className="w-full bg-[#101420] border border-[#2E3852] rounded-xl px-3.5 py-2.5 text-white focus:border-[#00D68F] outline-none font-mono"
                  />
                </div>
                <div>
                  <label className="block text-slate-300 font-bold mb-1.5">Support Phone Number</label>
                  <input
                    type="text"
                    value={supportPhone}
                    onChange={(e) => setSupportPhone(e.target.value)}
                    className="w-full bg-[#101420] border border-[#2E3852] rounded-xl px-3.5 py-2.5 text-white focus:border-[#00D68F] outline-none font-mono"
                  />
                </div>
              </div>

              <div>
                <label className="block text-slate-300 font-bold mb-1.5">Store Tagline</label>
                <input
                  type="text"
                  value={storeTagline}
                  onChange={(e) => setStoreTagline(e.target.value)}
                  placeholder="e.g. Best Online Bookshop in BD"
                  className="w-full bg-[#101420] border border-[#2E3852] rounded-xl px-3.5 py-2.5 text-white focus:border-[#00D68F] outline-none"
                />
              </div>

              <div>
                <label className="block text-slate-300 font-bold mb-1.5">Pickup / Store Address (Pickup location for courier)
                </label>
                <textarea
                  value={pickupAddress}
                  onChange={(e) => setPickupAddress(e.target.value)}
                  placeholder="Enter the pickup address for courier services..."
                  rows={2}
                  className="w-full bg-[#101420] border border-[#2E3852] rounded-xl px-3.5 py-2.5 text-white focus:border-[#00D68F] outline-none resize-none"
                />
              </div>

              <div>
                <label className="block text-slate-300 font-bold mb-1.5">Store Description / Bio</label>
                <textarea
                  value={storeDescription}
                  onChange={(e) => setStoreDescription(e.target.value)}
                  placeholder="Tell your customers about your store..."
                  rows={3}
                  className="w-full bg-[#101420] border border-[#2E3852] rounded-xl px-3.5 py-2.5 text-white focus:border-[#00D68F] outline-none resize-none"
                />
              </div>

              <div className="space-y-3 pt-2">
                <label className="block text-slate-300 font-bold">Store Logo</label>
                <div className="flex items-start gap-6">
                  <div className="w-24 h-24 shrink-0 rounded-2xl bg-[#101420] border border-[#2E3852] overflow-hidden flex items-center justify-center">
                    {logoUrl ? (
                      <SafeImage src={logoUrl} alt="Store Logo" className="w-full h-full object-contain p-2" />
                    ) : (
                      <ImageIcon className="w-8 h-8 text-slate-600" />
                    )}
                  </div>
                  <div className="flex-1 space-y-3">
                    <label className="relative flex flex-col items-center justify-center w-full max-w-sm h-24 border-2 border-dashed border-[#2E3852] hover:border-[#00D68F] rounded-2xl cursor-pointer bg-[#101420]/50 transition-colors group">
                      <div className="flex flex-col items-center justify-center pt-5 pb-6">
                        <UploadCloud className="w-6 h-6 text-slate-400 group-hover:text-[#00D68F] transition-colors mb-2" />
                        <p className="text-xs text-slate-400"><span className="font-bold text-[#00D68F]">Click to upload</span> or drag and drop</p>
                      </div>
                      <input type="file" className="hidden" accept="image/*" onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) {
                          const url = URL.createObjectURL(file);
                          setLogoUrl(url);
                        }
                      }} />
                    </label>
                    {logoUrl && (
                      <button type="button" onClick={() => setLogoUrl('')} className="text-xs font-bold text-red-400 hover:text-red-300 transition">Remove/Change Logo</button>
                    )}
                  </div>
                </div>
              </div>

              <div className="pt-4 border-t border-[#272F45]">
                <div className="flex items-start justify-between gap-3 mb-4">
                  <div>
                    <h3 className="text-sm font-bold text-white">Social Media & Business Links</h3>
                    <p className="text-xs text-slate-400 mt-1">
                      এই লিংকগুলো আপনার স্টোরফ্রন্টে স্বয়ংক্রিয়ভাবে দেখানো হবে। যে ঘর ফাঁকা রাখবেন, সেই আইকন স্টোরে দেখাবে না।
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setActiveSubTab('store_social')}
                    className="shrink-0 text-[11px] font-bold text-[#00D68F] hover:underline cursor-pointer whitespace-nowrap"
                  >
                    আলাদা পেজে খুলুন →
                  </button>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-slate-300 font-bold mb-1.5">WhatsApp Number (For Instant Chat)</label>
                    <input
                      type="text"
                      value={whatsappNumber}
                      onChange={(e) => setWhatsappNumber(normalizeWhatsapp(e.target.value))}
                      placeholder="017xxxxxxxx"
                      className="w-full bg-[#101420] border border-[#2E3852] rounded-xl px-3.5 py-2.5 text-white focus:border-[#00D68F] outline-none font-mono"
                    />
                    <p className="text-[11px] text-slate-500 mt-1.5 leading-relaxed">
                      গ্রাহকরা সরাসরি চ্যাট করার জন্য এই নম্বরে ক্লিক করবে।
                    </p>
                  </div>
                  <div>
                    <label className="block text-slate-300 font-bold mb-1.5">Facebook Page URL</label>
                    <input
                      type="text"
                      value={facebookUrl}
                      onChange={(e) => setFacebookUrl(e.target.value)}
                      placeholder="https://www.facebook.com/yourpage"
                      className="w-full bg-[#101420] border border-[#2E3852] rounded-xl px-3.5 py-2.5 text-white focus:border-[#00D68F] outline-none font-mono"
                    />
                    <p className="text-[11px] text-slate-500 mt-1.5 leading-relaxed">
                      আপনার অফিশিয়াল ফেসবুক পেজের সম্পূর্ণ লিংক বা m.me লিংক এখানে দিন।
                    </p>
                  </div>
                  <div>
                    <label className="block text-slate-300 font-bold mb-1.5">Instagram Profile</label>
                    <input
                      type="text"
                      value={instagramUrl}
                      onChange={(e) => setInstagramUrl(e.target.value)}
                      placeholder="https://www.instagram.com/yourprofile"
                      className="w-full bg-[#101420] border border-[#2E3852] rounded-xl px-3.5 py-2.5 text-white focus:border-[#00D68F] outline-none font-mono"
                    />
                    <p className="text-[11px] text-slate-500 mt-1.5 leading-relaxed">
                      আপনার ইনস্টাগ্রাম প্রোফাইলের লিংক দিন (যেমন: @yourbrand)। শুধু ইউজারনেম দিলেও কাজ করবে।
                    </p>
                  </div>
                  <div>
                    <label className="block text-slate-300 font-bold mb-1.5">TikTok Link</label>
                    <input
                      type="text"
                      value={tiktokUrl}
                      onChange={(e) => setTiktokUrl(e.target.value)}
                      placeholder="https://www.tiktok.com/@yourbrand"
                      className="w-full bg-[#101420] border border-[#2E3852] rounded-xl px-3.5 py-2.5 text-white focus:border-[#00D68F] outline-none font-mono"
                    />
                    <p className="text-[11px] text-slate-500 mt-1.5 leading-relaxed">
                      আপনার টিকটক প্রোফাইলের লিংক দিন। শুধু @ইউজারনেম দিলেও কাজ করবে।
                    </p>
                  </div>
                </div>
              </div>
            </div>
          )}

          {activeSubTab === 'settings_account' && (
            <div className="space-y-4">
              {/* Merchant account details — Account settings tab */}
              <div className="bg-[#101420] border border-[#2E3852] rounded-2xl p-6 space-y-5">
                <div>
                  <h3 className="text-lg font-bold text-white mb-1 flex items-center gap-2">
                    <User className="w-5 h-5 text-[#00D68F]" />
                    Account Details
                  </h3>
                  <p className="text-sm text-slate-400 leading-relaxed">
                    আপনার মर्चেন্ট অ্যাকাউন্টের তথ্য এখানে দেখ এবং সংশোধন করতে পারবেন। এই মেটার vendido ستون অ্যাপের লগইন ও প্রোফাইলের সাথে লিঙ্কড।
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-slate-300 font-bold mb-1.5">Account Name (Owner)</label>
                    <input
                      type="text"
                      value={accountName}
                      onChange={(e) => setAccountName(e.target.value)}
                      placeholder="Your full name or business owner name"
                      className="w-full bg-[#161B28] border border-[#2E3852] rounded-xl px-3.5 py-2.5 text-white focus:border-[#00D68F] outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-300 font-bold mb-1.5">Account Email</label>
                    <input
                      type="email"
                      value={accountEmail}
                      onChange={(e) => setAccountEmail(e.target.value)}
                      placeholder="you@yourstore.com"
                      className="w-full bg-[#161B28] border border-[#2E3852] rounded-xl px-3.5 py-2.5 text-white focus:border-[#00D68F] outline-none font-mono"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-slate-300 font-bold mb-1.5">Verified WhatsApp / Phone Number</label>
                  <input
                    type="text"
                    value={accountPhone}
                    onChange={(e) => setAccountPhone(e.target.value)}
                    placeholder="017xxxxxxxx (verified at registration)"
                    className="w-full bg-[#161B28] border border-[#2E3852] rounded-xl px-3.5 py-2.5 text-white focus:border-[#00D68F] outline-none font-mono"
                  />
                  <p className="text-[11px] text-slate-500 mt-1.5 leading-relaxed">
                    এই নম্বরটি রেজিস্ট্রেশনের সময় ভেরিফাই করা নম্বর। স্টোরফ্রন্ট ইনভœയും SMS নোটিফিকেশনে ব্যবহার হবে।
                  </p>
                </div>

                <div className="pt-4 border-t border-[#272F45]">
                  <div className="flex items-start justify-between gap-3 mb-4">
                    <div>
                      <h3 className="text-sm font-bold text-white">Store Status</h3>
                      <p className="text-xs text-slate-400 mt-1">
                        আপনার অ্যাকাউন্টের বর্তমান স্ট্যাটাস। অ্যাকাউন্ট লক বা সাসপেন্ড হওয়া গেলে অডমিনের সাথে যোগাযোগ করুন।
                      </p>
                    </div>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-slate-300 font-bold mb-1.5">Account Status</label>
                      <span className="inline-block px-2.5 py-1 rounded text-[10px] font-bold border">
                        {(merchant as any)?.accountStatus === 'active' ? (
                          <span className="bg-[#00D68F]/20 text-[#00D68F] border-[#00D68F]/30">Active</span>
                        ) : (
                          <span className="bg-[#f43f5e]/20 text-[#f43f5e] border-[#f43f5e]/30">
                            {(merchant as any)?.accountStatus || 'Unknown'}
                          </span>
                        )}
                      </span>
                    </div>
                    <div>
                      <label className="block text-slate-300 font-bold mb-1.5">Store Code</label>
                      <span className="font-mono text-xs text-slate-300 bg-[#161B28] border border-[#2E3852] rounded-xl px-3.5 py-2.5">
                        {(merchant as any)?.storeCode || merchant?.store_code || '—'}
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}

          {activeSubTab === 'store_details' && (
            <div className="space-y-4">
              {/* Legacy Store details panel — kept for backward compatibility */}
              <div>
                <p className="text-xs text-slate-400">Store details are also editable in the General tab above.</p>
              </div>
            </div>
          )}

          {/* ── Social & Chat setup (dedicated panel) ─────────────
              Reached directly from the sidebar's "Social & Chat Setup" item.
              Holds the same four fields as the Store details section, with the
              fuller guidance a merchant needs when setting them up the first
              time. Saves through the same `handleSave` as Store details, so the
              two panels can never disagree. */}
          {activeSubTab === 'store_social' && (
            <div className="space-y-6">
              <div className="bg-[#101420] border border-[#2E3852] rounded-2xl p-6 space-y-5">
                <div>
                  <h3 className="text-lg font-bold text-white mb-1 flex items-center gap-2">
                    <Share2 className="w-5 h-5 text-[#00D68F]" />
                    Social &amp; Chat Setup
                  </h3>
                  <p className="text-sm text-slate-400 leading-relaxed">
                    আপনার সোশ্যাল মিডিয়া ও চ্যাট লিংক এখানে যোগ করুন। এগুলো আপনার স্টোরফ্রন্টের ফুটারে ও ফ্লোটিং বাটনে স্বয়ংক্রিয়ভাবে যুক্ত হবে।
                    যে ঘর ফাঁকা রাখবেন, সেই আইকন স্টোরে দেখাবে না।
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
                  <div>
                    <label className="block text-slate-300 font-bold mb-1.5">WhatsApp Number (For Instant Chat)</label>
                    <input
                      type="text"
                      value={whatsappNumber}
                      onChange={(e) => setWhatsappNumber(normalizeWhatsapp(e.target.value))}
                      placeholder="017xxxxxxxx"
                      className="w-full bg-[#181B26] border border-[#2E3852] rounded-xl px-3.5 py-2.5 text-white focus:border-[#00D68F] outline-none font-mono"
                    />
                    <p className="text-[11px] text-slate-500 mt-1.5 leading-relaxed">
                      গ্রাহকরা সরাসরি চ্যাট করার জন্য এই নম্বরে ক্লিক করবে।
                      দেশি ফরম্যাটে লিখুন (যেমন: 01712345678) — সিস্টেম নিজেই আন্তর্জাতিক ফরম্যাটে রূপান্তর করবে।
                    </p>
                  </div>

                  <div>
                    <label className="block text-slate-300 font-bold mb-1.5">Facebook Page URL</label>
                    <input
                      type="text"
                      value={facebookUrl}
                      onChange={(e) => setFacebookUrl(e.target.value)}
                      placeholder="https://www.facebook.com/yourpage"
                      className="w-full bg-[#181B26] border border-[#2E3852] rounded-xl px-3.5 py-2.5 text-white focus:border-[#00D68F] outline-none font-mono"
                    />
                    <p className="text-[11px] text-slate-500 mt-1.5 leading-relaxed">
                      আপনার অফিশিয়াল ফেসবুক পেজের সম্পূর্ণ লিংক এখানে দিন।
                    </p>
                  </div>

                  <div>
                    <label className="block text-slate-300 font-bold mb-1.5">Facebook Messenger (m.me link or username)</label>
                    <input
                      type="text"
                      value={messengerHandle}
                      onChange={(e) => setMessengerHandle(e.target.value)}
                      placeholder="@yourpage  অথবা  https://m.me/yourpage"
                      className="w-full bg-[#181B26] border border-[#2E3852] rounded-xl px-3.5 py-2.5 text-white focus:border-[#00D68F] outline-none font-mono"
                    />
                    <p className="text-[11px] text-slate-500 mt-1.5 leading-relaxed">
                      মেসেঞ্জার ইউজারনেম বা m.me লিংক দিন — গ্রাহক ক্লিক করলে সরাসরি m.me/username চ্যাটে যাবে।
                    </p>
                  </div>

                  <div>
                    <label className="block text-slate-300 font-bold mb-1.5">Telegram (t.me link or username)</label>
                    <input
                      type="text"
                      value={telegramHandle}
                      onChange={(e) => setTelegramHandle(e.target.value)}
                      placeholder="@yourbrand  অথবা  https://t.me/yourbrand"
                      className="w-full bg-[#181B26] border border-[#2E3852] rounded-xl px-3.5 py-2.5 text-white focus:border-[#00D68F] outline-none font-mono"
                    />
                    <p className="text-[11px] text-slate-500 mt-1.5 leading-relaxed">
                      টেলিগ্রাম ইউজারনেম দিন — গ্রাহক ক্লিক করলে সরাসরি t.me/username চ্যাটে যাবে।
                    </p>
                  </div>

                  <div>
                    <label className="block text-slate-300 font-bold mb-1.5">Instagram Profile</label>
                    <input
                      type="text"
                      value={instagramUrl}
                      onChange={(e) => setInstagramUrl(e.target.value)}
                      placeholder="https://www.instagram.com/yourprofile"
                      className="w-full bg-[#181B26] border border-[#2E3852] rounded-xl px-3.5 py-2.5 text-white focus:border-[#00D68F] outline-none font-mono"
                    />
                    <p className="text-[11px] text-slate-500 mt-1.5 leading-relaxed">
                      আপনার ইনস্টাগ্রাম প্রোফাইলের লিংক দিন (যেমন: https://www.instagram.com/yourprofile)।
                      শুধু ইউজারনেম লিখলেও (যেমন: @yourbrand) সিস্টেম নিজে লিংক বানিয়ে নেবে।
                    </p>
                  </div>

                  <div>
                    <label className="block text-slate-300 font-bold mb-1.5">TikTok Link</label>
                    <input
                      type="text"
                      value={tiktokUrl}
                      onChange={(e) => setTiktokUrl(e.target.value)}
                      placeholder="https://www.tiktok.com/@yourbrand"
                      className="w-full bg-[#181B26] border border-[#2E3852] rounded-xl px-3.5 py-2.5 text-white focus:border-[#00D68F] outline-none font-mono"
                    />
                    <p className="text-[11px] text-slate-500 mt-1.5 leading-relaxed">
                      আপনার টিকটক প্রোফাইলের লিংক দিন (যেমন: https://www.tiktok.com/@yourbrand)।
                      শুধু @ইউজারনেম দিলেও কাজ করবে।
                    </p>
                  </div>
                </div>

                {/* Live preview of exactly which icons will appear, so the
                    merchant can confirm the setup before publishing. */}
                {/* Single-floating-button notice: when BOTH primary instant-chat
                    options (Facebook/Messenger + WhatsApp) are configured, only
                    the FIRST (Messenger) floats — keeps the storefront clean. */}
                {(facebookUrl.trim() || (merchant as any)?.integrationsConfig?.facebookPageId || facebookPageId.trim()) && whatsappNumber.trim() ? (
                  <div
                    data-testid="single-chat-notice"
                    className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs font-medium text-amber-300 leading-relaxed"
                  >
                    নোট: স্টোরফ্রন্টের লুক সুন্দর রাখতে শুধুমাত্র ১ম প্রাথমিক চ্যাট বাটনটি (মেসেঞ্জার/হোয়াটসঅ্যাপ) ফ্লোটিং দেখাবে।
                  </div>
                ) : null}
                <div className="pt-4 border-t border-[#272F45]">
                  <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400 mb-3">
                    আপনার স্টোরে যেভাবে দেখাবে
                  </p>
                  <div className="flex items-center justify-center gap-3 flex-wrap">
                    {facebookUrl.trim() ? (
                      <span className="flex items-center gap-2 px-3 py-2 rounded-xl bg-[#1877F2]/15 border border-[#1877F2]/30 text-[#4d9fff] text-xs font-bold">
                        <Facebook className="w-4 h-4" /> Facebook
                      </span>
                    ) : (
                      <span className="px-3 py-2 rounded-xl bg-[#181B26] border border-dashed border-[#2E3852] text-slate-600 text-xs">Facebook নেই</span>
                    )}
                    {instagramUrl.trim() ? (
                      <span className="flex items-center gap-2 px-3 py-2 rounded-xl bg-pink-500/15 border border-pink-500/30 text-pink-400 text-xs font-bold">
                        <Instagram className="w-4 h-4" /> Instagram
                      </span>
                    ) : (
                      <span className="px-3 py-2 rounded-xl bg-[#181B26] border border-dashed border-[#2E3852] text-slate-600 text-xs">Instagram নেই</span>
                    )}
                    {whatsappNumber.trim() ? (
                      <span className="flex items-center gap-2 px-3 py-2 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-400 text-xs font-bold">
                        <MessageCircle className="w-4 h-4" /> WhatsApp
                      </span>
                    ) : (
                      <span className="px-3 py-2 rounded-xl bg-[#181B26] border border-dashed border-[#2E3852] text-slate-600 text-xs">WhatsApp নেই</span>
                    )}
                    {tiktokUrl.trim() ? (
                      <span className="flex items-center gap-2 px-3 py-2 rounded-xl bg-slate-500/15 border border-slate-500/30 text-slate-200 text-xs font-bold">
                        <Music className="w-4 h-4" /> TikTok
                      </span>
                    ) : (
                      <span className="px-3 py-2 rounded-xl bg-[#181B26] border border-dashed border-[#2E3852] text-slate-600 text-xs">TikTok নেই</span>
                    )}
                  </div>
                  <p className="text-[11px] text-slate-500 mt-3 text-center leading-relaxed">
                    ছবি/নাম যোগ করুন, তারপর নিচের <strong className="text-slate-400">Save</strong> বাটনে ক্লিক করুন।
                    পরিবর্তন সাথে সাথেই আপনার লাইভ স্টোরে দেখা যাবে।
                  </p>
                </div>
              </div>
            </div>
          )}

          {activeSubTab === 'settings_languages' && (
            <div className="space-y-6">
              {localeNotice && (
                <div
                  data-testid="locale-toast"
                  className={`rounded-xl px-4 py-3 text-sm font-medium border ${localeNotice.type === 'ok' ? 'bg-[#00D68F]/10 border-[#00D68F]/30 text-[#00D68F]' : 'bg-red-500/10 border-red-500/30 text-red-400'}`}
                >
                  {localeNotice.text}
                </div>
              )}
              <div className="bg-[#101420] border border-[#2E3852] rounded-2xl p-6 space-y-6">
                <div>
                  <h3 className="text-lg font-bold text-white mb-1 flex items-center gap-2">
                    <Globe className="w-5 h-5 text-[#00D68F]" />
                    Regional & Locale Settings
                  </h3>
                  <p className="text-sm text-slate-400">Configure your store's primary currency and display language for customers.</p>
                </div>

                <div className="space-y-4">
                  <div>
                    <label className="block text-slate-300 font-bold mb-1.5">Primary Store Currency</label>
                    <select
                      value={currency}
                      onChange={(e) => setCurrency(e.target.value as any)}
                      className="w-full bg-[#101420] border border-[#2E3852] rounded-xl px-3.5 py-2.5 text-white focus:border-[#00D68F] outline-none"
                    >
                      <option value="BDT">BDT (Bangladeshi Taka ৳)</option>
                      <option value="USD">USD (US Dollar $)</option>
                      <option value="SAR">SAR (Saudi Riyal ﷼)</option>
                    </select>
                    <p className="text-[11px] text-slate-400 mt-1">Currency conversion rates update automatically via central bank APIs.</p>
                  </div>

                  <div>
                    <label className="block text-slate-300 font-bold mb-1.5">Default Store Language</label>
                    <select
                      value={language}
                      onChange={(e) => setLanguage(e.target.value as any)}
                      className="w-full bg-[#101420] border border-[#2E3852] rounded-xl px-3.5 py-2.5 text-white focus:border-[#00D68F] outline-none"
                    >
                      <option value="bn">Bangla / বাংলা (bn)</option>
                      <option value="en-US">English (US) (en-US)</option>
                    </select>
                    <p className="text-[11px] text-slate-400 mt-1">This language will be used for the storefront and automated communications.</p>
                  </div>
                </div>
              </div>

              <div className="flex justify-end pt-4 border-t border-[#272F45]">
                <button
                  type="button"
                  data-testid="locale-save"
                  onClick={handleSaveLocale}
                  disabled={localeSaving}
                  className="flex items-center gap-2 px-6 py-2.5 bg-[#00D68F] hover:bg-[#00BD7E] disabled:opacity-60 disabled:cursor-not-allowed text-slate-950 font-bold rounded-xl transition shadow-lg shadow-[#00D68F]/20"
                >
                  {localeSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                  {localeSaving ? 'Saving…' : 'Save Changes'}
                </button>
              </div>
            </div>
          )}

          {activeSubTab === 'settings_tax' && (
            <div className="space-y-8">
              {/* Config feedback toast */}
              {configNotice && (
                <div
                  data-testid="tax-toast"
                  className={`rounded-xl px-4 py-3 text-sm font-medium border ${configNotice.type === 'ok' ? 'bg-[#00D68F]/10 border-[#00D68F]/30 text-[#00D68F]' : 'bg-red-500/10 border-red-500/30 text-red-400'}`}
                >
                  {configNotice.text}
                </div>
              )}
              {/* Tax Identification Number */}
              <div className="bg-[#101420] border border-[#2E3852] rounded-2xl p-6 space-y-6">
                <div>
                  <h3 className="text-lg font-bold text-white mb-1 flex items-center gap-2">
                    <Percent className="w-5 h-5 text-[#00D68F]" />
                    Tax Identification Number (TIN/VAT Number)
                  </h3>
                  <p className="text-sm text-slate-400">Configure your business tax registration details.</p>
                </div>

                <div>
                  <label className="block text-slate-300 font-bold mb-1.5 text-sm">VAT / Tax Registration Number</label>
                  <input
                    type="text"
                    data-testid="tax-vat-number"
                    value={vatNumber}
                    onChange={(e) => setVatNumber(e.target.value)}
                    className="w-full max-w-sm bg-[#161B28] border border-[#2E3852] rounded-xl px-3.5 py-2.5 text-white focus:border-[#00D68F] outline-none placeholder:text-slate-500 font-mono"
                  />
                </div>
              </div>

              {/* Flexible VAT Rate & Calculation Modes */}
              <div className="bg-[#101420] border border-[#2E3852] rounded-2xl p-6 space-y-6">
                <h3 className="text-lg font-bold text-white mb-1">Flexible VAT Rate & Calculation Modes</h3>

                <div className="space-y-4">
                  <div>
                    <label className="block text-slate-300 font-bold mb-1.5 text-sm">Standard VAT / Tax Rate (%)</label>
                    <input
                      type="number"
                      data-testid="tax-rate"
                      value={taxRate}
                      onChange={(e) => setTaxRate(e.target.value)}
                      placeholder="যেমন: ১৫"
                      className="w-full max-w-xs bg-[#161B28] border border-[#2E3852] rounded-xl px-3.5 py-2.5 text-white focus:border-[#00D68F] outline-none placeholder:text-slate-500"
                    />
                  </div>

                  <div className="flex flex-col sm:flex-row sm:items-center justify-between p-4 bg-[#161B28] rounded-xl border border-[#2E3852] gap-4">
                    <div>
                      <div className="font-bold text-white text-sm mb-0.5">Include Tax in Displayed Product Prices</div>
                      <div className="text-xs text-slate-400">Prices displayed on the storefront will automatically factor in VAT.</div>
                    </div>
                    <button
                      type="button"
                      data-testid="tax-include-in-prices"
                      aria-pressed={includeTaxInPrices}
                      onClick={() => setIncludeTaxInPrices(!includeTaxInPrices)}
                      className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors ${includeTaxInPrices ? 'bg-[#00D68F]' : 'bg-slate-600'}`}
                    >
                      <span className={`inline-block h-5 w-5 transform rounded-full bg-white transition-transform ${includeTaxInPrices ? 'translate-x-6' : 'translate-x-1'}`} />
                    </button>
                  </div>

                  <div className="flex flex-col sm:flex-row sm:items-center justify-between p-4 bg-[#161B28] rounded-xl border border-[#2E3852] gap-4">
                    <div>
                      <div className="font-bold text-white text-sm mb-0.5">Apply Tax / VAT on Delivery Charges</div>
                      <div className="text-xs text-slate-400">Calculate and add tax to the shipping and delivery fees.</div>
                    </div>
                    <button
                      type="button"
                      data-testid="tax-on-delivery"
                      aria-pressed={taxOnDelivery}
                      onClick={() => setTaxOnDelivery(!taxOnDelivery)}
                      className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors ${taxOnDelivery ? 'bg-[#00D68F]' : 'bg-slate-600'}`}
                    >
                      <span className={`inline-block h-5 w-5 transform rounded-full bg-white transition-transform ${taxOnDelivery ? 'translate-x-6' : 'translate-x-1'}`} />
                    </button>
                  </div>
                </div>
              </div>

              {/* Tax Invoice Display Rule */}
              <div className="bg-[#101420] border border-[#2E3852] rounded-2xl p-6 space-y-6">
                <h3 className="text-lg font-bold text-white mb-1">Tax Invoice Display Rule</h3>

                <div className="space-y-4">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between p-4 bg-[#161B28] rounded-xl border border-[#2E3852] gap-4">
                    <div>
                      <div className="font-bold text-white text-sm mb-0.5">Show Separate Tax Breakdown on Checkout and Receipt</div>
                      <div className="text-xs text-slate-400">e.g., Net Amount + Tax = Total. Provides transparency to customers.</div>
                    </div>
                    <button
                      type="button"
                      data-testid="tax-show-breakdown"
                      aria-pressed={separateTaxBreakdown}
                      onClick={() => setSeparateTaxBreakdown(!separateTaxBreakdown)}
                      className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors ${separateTaxBreakdown ? 'bg-[#00D68F]' : 'bg-slate-600'}`}
                    >
                      <span className={`inline-block h-5 w-5 transform rounded-full bg-white transition-transform ${separateTaxBreakdown ? 'translate-x-6' : 'translate-x-1'}`} />
                    </button>
                  </div>
                </div>
              </div>

              <div className="pt-4 flex items-center justify-end">
                <button
                  type="button"
                  data-testid="tax-save"
                  onClick={handleSaveTaxSettings}
                  disabled={configSaving}
                  className="px-5 py-2.5 bg-[#00D68F] hover:bg-[#00E699] disabled:opacity-60 text-slate-950 font-extrabold rounded-xl text-xs transition flex items-center gap-2"
                >
                  {configSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                  <span>{configSaving ? 'Saving…' : 'Save Tax Settings'}</span>
                </button>
              </div>
            </div>
          )}

          {activeSubTab === 'settings_nbr' && (
            <div className="space-y-8">
              {/* Config feedback toast */}
              {configNotice && (
                <div
                  data-testid="nbr-toast"
                  className={`rounded-xl px-4 py-3 text-sm font-medium border ${configNotice.type === 'ok' ? 'bg-[#00D68F]/10 border-[#00D68F]/30 text-[#00D68F]' : 'bg-red-500/10 border-red-500/30 text-red-400'}`}
                >
                  {configNotice.text}
                </div>
              )}

              <div className="bg-[#101420] border-[#2E3852] rounded-2xl p-6 space-y-6">
                <div>
                  <h3 className="text-lg font-bold text-white mb-1 flex items-center gap-2">
                    <CheckCircle className="w-5 h-5 text-[#00D68F]" />
                    NBR VAT & E-Invoicing Integration
                  </h3>
                  <p className="text-sm text-slate-400">
                    Connect your National Board of Revenue (NBR) Business Identification Number to issue compliant Mushak e-invoices.
                  </p>
                </div>

                <div className="space-y-4">
                  <div>
                    <label className="block text-slate-300 font-bold mb-1.5 text-sm">Business Identification Number (BIN)</label>
                    <input
                      type="text"
                      data-testid="nbr-bin"
                      value={binNumber}
                      onChange={(e) => setBinNumber(e.target.value)}
                      placeholder="9 or 13 digit BIN, e.g. 003456789-0101"
                      className="w-full max-w-sm bg-[#161B28] border-[#2E3852] rounded-xl px-3.5 py-2.5 text-white focus:border-[#00D68F] outline-none placeholder:text-slate-500 font-mono"
                    />
                    <p className="text-xs text-slate-500 mt-1">Must be 9 or 13 digits (hyphens are ignored).</p>
                  </div>

                  <div>
                    <label className="block text-slate-300 font-bold mb-1.5 text-sm">NBR API Secret Key</label>
                    <input
                      type="password"
                      data-testid="nbr-api-secret"
                      value={nbrApiSecret}
                      onChange={(e) => setNbrApiSecret(e.target.value)}
                      placeholder={nbrSecretStored ? '•• (saved — type to replace)' : 'Paste your NBR API secret key'}
                      className="w-full max-w-md bg-[#161B28] border-[#2E3852] rounded-xl px-3.5 py-2.5 text-white focus:border-[#00D68F] outline-none placeholder:text-slate-500 font-mono"
                    />
                    <p className="text-xs text-slate-500 mt-1">
                      Stored securely on the server and never displayed again. Leave blank to keep the current key.
                    </p>
                  </div>

                  <div className="flex flex-col sm:flex-row sm:items-center justify-between p-4 bg-[#161B28] rounded-xl border-[#2E3852] gap-4">
                    <div>
                      <div className="font-bold text-white text-sm mb-0.5">Automatically Generate Mushak 6.3 E-Invoice</div>
                      <div className="text-xs text-slate-400">Create and submit a compliant e-invoice for every confirmed order.</div>
                    </div>
                    <button
                      type="button"
                      data-testid="nbr-auto-mushak"
                      onClick={() => setAutoGenerateMushak(!autoGenerateMushak)}
                      aria-pressed={autoGenerateMushak}
                      className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors ${autoGenerateMushak ? 'bg-[#00D68F]' : 'bg-slate-600'}`}
                    >
                      <span className={`inline-block h-5 w-5 transform rounded-full bg-white transition-transform ${autoGenerateMushak ? 'translate-x-6' : 'translate-x-1'}`} />
                    </button>
                  </div>

                  <div className="flex flex-col sm:flex-row sm:items-center justify-between p-4 bg-[#161B28] rounded-xl border-[#2E3852] gap-4">
                    <div>
                      <div className="font-bold text-white text-sm mb-0.5">Print BIN on Customer Receipt</div>
                      <div className="text-xs text-slate-400">Show your BIN at the bottom of the customer's receipt for VAT compliance.</div>
                    </div>
                    <button
                      type="button"
                      data-testid="nbr-show-bin"
                      onClick={() => setShowBinOnReceipt(!showBinOnReceipt)}
                      aria-pressed={showBinOnReceipt}
                      className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors ${showBinOnReceipt ? 'bg-[#00D68F]' : 'bg-slate-600'}`}
                    >
                      <span className={`inline-block h-5 w-5 transform rounded-full bg-white transition-transform ${showBinOnReceipt ? 'translate-x-6' : 'translate-x-1'}`} />
                    </button>
                  </div>
                </div>

                <div className="pt-4 border-t flex items-center justify-end">
                  <button
                    type="button"
                    data-testid="nbr-save"
                    onClick={handleSaveNbrSettings}
                    disabled={configSaving}
                    className="px-5 py-2.5 bg-[#00D68F] hover:bg-[#00E699] disabled:opacity-60 text-slate-950 font-extrabold rounded-xl text-xs transition flex items-center gap-2"
                  >
                    {configSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                    <span>{configSaving ? 'Saving…' : 'Save NBR Settings'}</span>
                  </button>
                </div>
              </div>
            </div>
          )}

          {activeSubTab === 'settings_security' && (
            <div className="space-y-8">
              {/* Change Password */}
              <div className="bg-[#101420] border border-[#2E3852] rounded-2xl p-6">
                <h3 className="text-lg font-bold text-white mb-4 flex items-center gap-2">
                  <ShieldCheck className="w-5 h-5 text-[#00D68F]" />
                  Change Password
                </h3>
                <div className="space-y-4 max-w-md">
                  <div>
                    <label className="block text-slate-300 font-bold mb-1.5">Current Password</label>
                    <div className="relative">
                      <input
                        type={showPassword ? 'text' : 'password'}
                        value={currentPassword}
                        onChange={(e) => setCurrentPassword(e.target.value)}
                        className="w-full bg-[#161B28] border border-[#2E3852] rounded-xl px-3.5 py-2.5 text-white focus:border-[#00D68F] outline-none pr-10"
                      />
                      <button type="button" onClick={() => setShowPassword(!showPassword)} className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white">
                        {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>
                  </div>
                  <div>
                    <label className="block text-slate-300 font-bold mb-1.5">New Password</label>
                    <input
                      type={showPassword ? 'text' : 'password'}
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      className="w-full bg-[#161B28] border border-[#2E3852] rounded-xl px-3.5 py-2.5 text-white focus:border-[#00D68F] outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-300 font-bold mb-1.5">Confirm New Password</label>
                    <input
                      type={showPassword ? 'text' : 'password'}
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      className="w-full bg-[#161B28] border border-[#2E3852] rounded-xl px-3.5 py-2.5 text-white focus:border-[#00D68F] outline-none"
                    />
                  </div>
                  <button type="button" className="px-5 py-2.5 bg-[#2E3852] hover:bg-[#3B4662] text-white font-bold rounded-xl text-sm transition">
                    Update Password
                  </button>
                </div>
              </div>

              {/* Security feedback toast (success / error) */}
              {securityNotice && (
                <div className={`rounded-xl px-4 py-3 text-sm font-medium border ${securityNotice.type === 'ok' ? 'bg-[#00D68F]/10 border-[#00D68F]/30 text-[#00D68F]' : 'bg-red-500/10 border-red-500/30 text-red-400'}`}>
                  {securityNotice.text}
                </div>
              )}

              {/* Two-Factor Authentication */}
              <div className="bg-[#101420] border-[#2E3852] rounded-2xl p-6 flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <h3 className="text-lg font-bold text-white mb-1 flex items-center gap-2">
                    <Smartphone className="w-5 h-5 text-[#00D68F]" />
                    Two-Factor Authentication (2FA)
                  </h3>
                  <p className="text-sm text-slate-400">Add an extra layer of security to your account using a WhatsApp OTP code.</p>
                  <div className="mt-2 flex items-center gap-2">
                    <span className="text-xs font-bold text-slate-500 uppercase tracking-wider">Status:</span>
                    <span className={`text-xs font-bold px-2 py-0.5 rounded-md ${twoFactorEnabled ? 'bg-[#00D68F]/10 text-[#00D68F]' : 'bg-red-500/10 text-red-500'}`}>
                      {twoFactorEnabled ? 'Enabled' : 'Disabled'}
                    </span>
                    {securityLoading && (
                      <span className="text-[11px] text-slate-500">Loading…</span>
                    )}
                  </div>
                  {!merchant?.whatsappNumber && !merchant?.phone && (
                    <p className="text-xs text-amber-500 mt-2">Add a WhatsApp number in Account settings to enable 2FA.</p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={handleToggleTwoFactor}
                  disabled={securityBusy === '2fa'}
                  className={`relative inline-flex h-7 w-12 items-center rounded-full transition-colors ${twoFactorEnabled ? 'bg-[#00D68F]' : 'bg-slate-600'} ${securityBusy === '2fa' ? 'opacity-60 cursor-wait' : ''}`}
                >
                  <span className={`inline-block h-5 w-5 transform rounded-full bg-white transition-transform ${twoFactorEnabled ? 'translate-x-6' : 'translate-x-1'}`} />
                </button>
              </div>

              {/* Active Sessions */}
              <div className="bg-[#101420] border-[#2E3852] rounded-2xl p-6">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6">
                  <div>
                    <h3 className="text-lg font-bold text-white mb-1 flex items-center gap-2">
                      <Monitor className="w-5 h-5 text-[#00D68F]" />
                      Active Sessions & Devices
                    </h3>
                    <p className="text-sm text-slate-400">Manage devices currently logged into your merchant account.</p>
                  </div>
                  <button
                    type="button"
                    onClick={handleLogoutOtherDevices}
                    disabled={securityBusy === 'sessions' || activeSessions.length <= 1}
                    className={`px-4 py-2 bg-red-500/10 hover:bg-red-500/20 text-red-500 font-bold rounded-xl text-xs transition border-red-500/20 whitespace-nowrap ${securityBusy === 'sessions' || activeSessions.length <= 1 ? 'opacity-50 cursor-not-allowed' : ''}`}
                  >
                    {securityBusy === 'sessions' ? 'Signing out…' : 'Log Out All Other Devices'}
                  </button>
                </div>

                <div className="space-y-3">
                  {activeSessions.length === 0 && (
                    <div className="p-4 bg-[#161B28] rounded-xl border-[#2E3852] text-sm text-slate-400">
                      No active device sessions found yet.
                    </div>
                  )}

                  {activeSessions.map((device) => {
                    const DeviceIcon = helper(device.device || "");
                    const isCurrent = device.id === currentSessionId;
                    return (
                      <div
                        key={device.id}
                        className={`flex items-center justify-between p-4 bg-[#161B28] rounded-xl border ${isCurrent ? 'border-[#00D68F]/30' : 'border-[#2E3852]'}`}
                      >
                        <div className="flex items-center gap-4">
                          <div className={`w-10 h-10 rounded-full flex items-center justify-center ${isCurrent ? 'bg-[#00D68F]/10 text-[#00D68F]' : 'bg-slate-800 text-slate-400'}`}>
                            <DeviceIcon className="w-5 h-5" />
                          </div>
                          <div>
                            <div className="font-bold text-white text-sm flex items-center gap-2">
                              {device.device || "Unknown device"}
                              {isCurrent && (
                                <span className="text-[10px] bg-[#00D68F] text-slate-950 px-1.5 py-0.5 rounded-sm font-black uppercase">Current</span>
                              )}
                            </div>
                            <div className="text-xs text-slate-400 mt-0.5">
                              IP: {device.ip || "Unknown"} • Last Active:{" "}
                              {device.lastActiveAt ? new Date(device.lastActiveAt).toLocaleString() : "N/A"}
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
              {/* API & Webhook Credentials */}
              <div className="bg-[#101420] border border-[#2E3852] rounded-2xl p-6">
                <h3 className="text-lg font-bold text-white mb-1 flex items-center gap-2">
                  <Key className="w-5 h-5 text-[#00D68F]" />
                  API & Webhook Security Credentials
                </h3>
                <p className="text-sm text-slate-400 mb-6">Manage your secret keys for third-party integrations and webhooks. Do not share these.</p>

                <div className="space-y-4 max-w-2xl">
                  {/* API Key */}
                  <div>
                    <label className="block text-slate-300 font-bold mb-1.5 text-sm">Merchant API Key</label>
                    <div className="flex gap-2">
                      <div className="relative flex-1">
                        <input
                          type="text"
                          value={apiKey}
                          readOnly
                          className="w-full bg-[#161B28] border border-[#2E3852] rounded-xl px-3.5 py-2.5 text-slate-300 outline-none font-mono text-sm"
                        />
                        <button
                          type="button"
                          onClick={() => handleCopy(apiKey, 'api')}
                          className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 text-slate-400 hover:text-white bg-[#101420] rounded-lg border border-[#2E3852]"
                        >
                          {copiedKey === 'api' ? <Check className="w-4 h-4 text-[#00D68F]" /> : <Copy className="w-4 h-4" />}
                        </button>
                      </div>
                      <button type="button" onClick={() => handleRegenerateCredentials('api')} className="px-4 py-2.5 bg-[#2E3852] hover:bg-[#3B4662] text-white font-bold rounded-xl text-sm transition flex items-center gap-2 whitespace-nowrap">
                        <RefreshCw className="w-4 h-4" />
                        Regenerate
                      </button>
                    </div>
                  </div>

                  {/* Webhook Secret */}
                  <div>
                    <label className="block text-slate-300 font-bold mb-1.5 text-sm">Webhook Secret Token</label>
                    <div className="flex gap-2">
                      <div className="relative flex-1">
                        <input
                          type="text"
                          value={webhookSecret}
                          readOnly
                          className="w-full bg-[#161B28] border border-[#2E3852] rounded-xl px-3.5 py-2.5 text-slate-300 outline-none font-mono text-sm"
                        />
                        <button
                          type="button"
                          onClick={() => handleCopy(webhookSecret, 'webhook')}
                          className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 text-slate-400 hover:text-white bg-[#101420] rounded-lg border border-[#2E3852]"
                        >
                          {copiedKey === 'webhook' ? <Check className="w-4 h-4 text-[#00D68F]" /> : <Copy className="w-4 h-4" />}
                        </button>
                      </div>
                      <button type="button" onClick={() => handleRegenerateCredentials('webhook')} className="px-4 py-2.5 bg-[#2E3852] hover:bg-[#3B4662] text-white font-bold rounded-xl text-sm transition flex items-center gap-2 whitespace-nowrap">
                        <RefreshCw className="w-4 h-4" />
                        Regenerate
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}

          {activeSubTab === 'settings_checkout' && (
            <div className="space-y-8" data-testid="checkout-panel">
              {/* Checkout feedback toast */}
              {checkoutNotice && (
                <div
                  data-testid="checkout-toast"
                  className={`rounded-xl px-4 py-3 text-sm font-medium border ${checkoutNotice.type === 'ok' ? 'bg-[#00D68F]/10 border-[#00D68F]/30 text-[#00D68F]' : 'bg-red-500/10 border-red-500/30 text-red-400'}`}
                >
                  {checkoutNotice.text}
                </div>
              )}

              <div className="bg-[#101420] border border-[#2E3852] rounded-2xl p-6 space-y-6">
                <div>
                  <h3 className="text-lg font-bold text-white mb-1 flex items-center gap-2">
                    <ShoppingCart className="w-5 h-5 text-[#00D68F]" />
                    Checkout Experience
                  </h3>
                  <p className="text-sm text-slate-400">Customize how customers check out on your store.</p>
                </div>

                <div className="space-y-4">
                  <div>
                    <label className="block text-slate-300 font-bold mb-1.5">Checkout Announcement Notice</label>
                    <input
                      type="text"
                      data-testid="checkout-announcement"
                      value={checkoutAnnouncement}
                      onChange={(e) => setCheckoutAnnouncement(e.target.value)}
                      placeholder="যেমন: ঢাকার বাইরে ডেলিভারি চার্জ ১৩০ টাকা অগ্রিম পরিশোধ করতে হবে। কাস্টমার কেয়ার: 017XXXXXXXX"
                      className="w-full bg-[#161B28] border border-[#2E3852] rounded-xl px-3.5 py-2.5 text-white focus:border-[#00D68F] outline-none placeholder:text-slate-500"
                    />
                    <p className="text-xs text-slate-400 mt-1">This text will be prominently displayed at the top of the checkout page.</p>
                  </div>

                  <div>
                    <label className="block text-slate-300 font-bold mb-1.5">Minimum Order Amount</label>
                    <input
                      type="number"
                      data-testid="checkout-min-order"
                      value={minOrderAmount}
                      onChange={(e) => setMinOrderAmount(e.target.value)}
                      placeholder="e.g. 500"
                      className="w-full max-w-xs bg-[#161B28] border border-[#2E3852] rounded-xl px-3.5 py-2.5 text-white focus:border-[#00D68F] outline-none placeholder:text-slate-500"
                    />
                  </div>
                </div>
              </div>

              <div className="bg-[#101420] border border-[#2E3852] rounded-2xl p-6 space-y-6">
                <h3 className="text-lg font-bold text-white mb-4">Checkout Fields & Rules</h3>

                <div className="space-y-4">
                  <div className="flex items-center justify-between p-4 bg-[#161B28] rounded-xl border border-[#2E3852]">
                    <div>
                      <div className="font-bold text-white text-sm mb-0.5">Guest Checkout</div>
                      <div className="text-xs text-slate-400">Allow customers to check out without creating an account</div>
                    </div>
                    <button
                      type="button"
                      data-testid="checkout-guest-toggle"
                      aria-pressed={guestCheckout}
                      onClick={() => setGuestCheckout(!guestCheckout)}
                      className={`relative inline-flex h-7 w-12 items-center rounded-full transition-colors ${guestCheckout ? 'bg-[#00D68F]' : 'bg-slate-600'}`}
                    >
                      <span className={`inline-block h-5 w-5 transform rounded-full bg-white transition-transform ${guestCheckout ? 'translate-x-6' : 'translate-x-1'}`} />
                    </button>
                  </div>

                  <div className="flex items-center justify-between p-4 bg-[#161B28] rounded-xl border border-[#2E3852]">
                    <div>
                      <div className="font-bold text-white text-sm mb-0.5">Require Phone Number</div>
                      <div className="text-xs text-slate-400">Make the phone number field mandatory during checkout</div>
                    </div>
                    <button
                      type="button"
                      data-testid="checkout-phone-toggle"
                      aria-pressed={requirePhone}
                      onClick={() => setRequirePhone(!requirePhone)}
                      className={`relative inline-flex h-7 w-12 items-center rounded-full transition-colors ${requirePhone ? 'bg-[#00D68F]' : 'bg-slate-600'}`}
                    >
                      <span className={`inline-block h-5 w-5 transform rounded-full bg-white transition-transform ${requirePhone ? 'translate-x-6' : 'translate-x-1'}`} />
                    </button>
                  </div>
                </div>

                <div className="pt-6 border-t border-[#2E3852] space-y-4">
                  <h4 className="text-sm font-bold text-white mb-2">Custom Fields (Optional)</h4>

                  <div>
                    <label className="block text-slate-300 font-bold mb-1.5 text-sm">Custom Field 1 Label</label>
                    <input
                      type="text"
                      data-testid="checkout-custom-field-1"
                      value={customField1}
                      onChange={(e) => setCustomField1(e.target.value)}
                      placeholder="e.g. Special Instructions or Gift Message"
                      className="w-full max-w-md bg-[#161B28] border border-[#2E3852] rounded-xl px-3.5 py-2.5 text-white focus:border-[#00D68F] outline-none placeholder:text-slate-500"
                    />
                  </div>

                  <div>
                    <label className="block text-slate-300 font-bold mb-1.5 text-sm">Custom Field 2 Label</label>
                    <input
                      type="text"
                      data-testid="checkout-custom-field-2"
                      value={customField2}
                      onChange={(e) => setCustomField2(e.target.value)}
                      placeholder="e.g. Delivery Time Preference"
                      className="w-full max-w-md bg-[#161B28] border border-[#2E3852] rounded-xl px-3.5 py-2.5 text-white focus:border-[#00D68F] outline-none placeholder:text-slate-500"
                    />
                  </div>
                </div>

                <div className="pt-4 border-t border-[#2E3852] flex items-center justify-end gap-3">
                  {checkoutLoading && <span className="text-xs text-slate-500">Loading…</span>}
                  <button
                    type="button"
                    data-testid="checkout-save"
                    onClick={handleSaveCheckout}
                    disabled={checkoutSaving}
                    className="px-5 py-2.5 bg-[#00D68F] hover:bg-[#00E699] disabled:opacity-60 text-slate-950 font-extrabold rounded-xl text-xs transition flex items-center gap-2"
                  >
                    {checkoutSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                    <span>{checkoutSaving ? 'Saving…' : 'Save Checkout Settings'}</span>
                  </button>
                </div>
              </div>
            </div>
          )}

          {activeSubTab === 'settings_gift' && (
            <div className="space-y-8">
              {/* Config feedback toast */}
              {configNotice && (
                <div
                  data-testid="gift-toast"
                  className={`rounded-xl px-4 py-3 text-sm font-medium border ${configNotice.type === 'ok' ? 'bg-[#00D68F]/10 border-[#00D68F]/30 text-[#00D68F]' : 'bg-red-500/10 border-red-500/30 text-red-400'}`}
                >
                  {configNotice.text}
                </div>
              )}
              <div className="bg-[#101420] border border-[#2E3852] rounded-2xl p-6 space-y-6">
                <div>
                  <h3 className="text-lg font-bold text-white mb-1 flex items-center gap-2">
                    <Gift className="w-5 h-5 text-[#00D68F]" />
                    Gift Options
                  </h3>
                  <p className="text-sm text-slate-400">Configure gifting options for your customers during checkout.</p>
                </div>

                <div className="space-y-4">
                  {/* Gift Wrap Feature */}
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between p-4 bg-[#161B28] rounded-xl border border-[#2E3852] gap-4">
                    <div>
                      <div className="font-bold text-white text-sm mb-0.5">Enable Gift Packaging Option at Checkout</div>
                      <div className="text-xs text-slate-400">Allow customers to request special gift wrapping for their order.</div>
                    </div>
                    <button
                      type="button"
                      data-testid="gift-enable-packaging"
                      onClick={() => setEnableGiftWrap(!enableGiftWrap)}
                      aria-pressed={enableGiftWrap}
                      className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors ${enableGiftWrap ? 'bg-[#00D68F]' : 'bg-slate-600'}`}
                    >
                      <span className={`inline-block h-5 w-5 transform rounded-full bg-white transition-transform ${enableGiftWrap ? 'translate-x-6' : 'translate-x-1'}`} />
                    </button>
                  </div>

                  {enableGiftWrap && (
                    <div className="pl-4 sm:pl-6 border-l-2 border-[#2E3852]">
                      <label className="block text-slate-300 font-bold mb-1.5 text-sm">Gift Wrapping Fee (৳)</label>
                      <input
                        type="number"
                        data-testid="gift-packaging-fee"
                        value={giftWrapFee}
                        onChange={(e) => setGiftWrapFee(e.target.value)}
                        placeholder="যেমন: ৫০"
                        className="w-full max-w-xs bg-[#161B28] border border-[#2E3852] rounded-xl px-3.5 py-2.5 text-white focus:border-[#00D68F] outline-none placeholder:text-slate-500"
                      />
                      <p className="text-xs text-slate-500 mt-1">Leave empty or 0 if gift wrapping is free.</p>
                    </div>
                  )}

                  {/* Custom Message Feature */}
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between p-4 bg-[#161B28] rounded-xl border border-[#2E3852] gap-4">
                    <div>
                      <div className="font-bold text-white text-sm mb-0.5">Allow Customers to Add Custom Gift Card Message</div>
                      <div className="text-xs text-slate-400">Provide a text box for customers to include a personalized message.</div>
                    </div>
                    <button
                      type="button"
                      data-testid="gift-allow-message"
                      onClick={() => setAllowGiftMessage(!allowGiftMessage)}
                      aria-pressed={allowGiftMessage}
                      className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors ${allowGiftMessage ? 'bg-[#00D68F]' : 'bg-slate-600'}`}
                    >
                      <span className={`inline-block h-5 w-5 transform rounded-full bg-white transition-transform ${allowGiftMessage ? 'translate-x-6' : 'translate-x-1'}`} />
                    </button>
                  </div>

                  {allowGiftMessage && (
                    <div className="pl-4 sm:pl-6 border-l-2 border-[#2E3852]">
                      <label className="block text-slate-300 font-bold mb-1.5 text-sm">Sample Preview (What customers see)</label>
                      <div className="p-3 bg-[#1A2033] border border-dashed border-[#2E3852] rounded-xl max-w-md">
                         <span className="text-sm text-slate-500 italic">যেমন: শুভ জন্মদিন! ঈশ্বর তোমার ভালো করুন।</span>
                      </div>
                    </div>
                  )}

                  {/* Hide Price Tag Feature */}
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between p-4 bg-[#161B28] rounded-xl border border-[#2E3852] gap-4">
                    <div>
                      <div className="font-bold text-white text-sm mb-0.5">Hide Invoice Price Tag on Package Delivery (for surprise gifts)</div>
                      <div className="text-xs text-slate-400">Useful for surprise gifts so the recipient doesn't see the price.</div>
                    </div>
                    <button
                      type="button"
                      data-testid="gift-hide-invoice-price"
                      onClick={() => setHidePriceTag(!hidePriceTag)}
                      aria-pressed={hidePriceTag}
                      className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors ${hidePriceTag ? 'bg-[#00D68F]' : 'bg-slate-600'}`}
                    >
                      <span className={`inline-block h-5 w-5 transform rounded-full bg-white transition-transform ${hidePriceTag ? 'translate-x-6' : 'translate-x-1'}`} />
                    </button>
                  </div>

                </div>

                <div className="pt-4 border-t border-[#2E3852] flex items-center justify-end">
                  <button
                    type="button"
                    data-testid="gift-save"
                    onClick={handleSaveGiftOptions}
                    disabled={configSaving}
                    className="px-5 py-2.5 bg-[#00D68F] hover:bg-[#00E699] disabled:opacity-60 text-slate-950 font-extrabold rounded-xl text-xs transition flex items-center gap-2"
                  >
                    {configSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                    <span>{configSaving ? 'Saving…' : 'Save Gift Options'}</span>
                  </button>
                </div>
              </div>
            </div>
          )}

          {activeSubTab === 'settings_invoices' && (
            <div className="space-y-8">
              {/* Config feedback toast */}
              {configNotice && (
                <div
                  data-testid="invoice-toast"
                  className={`rounded-xl px-4 py-3 text-sm font-medium border ${configNotice.type === 'ok' ? 'bg-[#00D68F]/10 border-[#00D68F]/30 text-[#00D68F]' : 'bg-red-500/10 border-red-500/30 text-red-400'}`}
                >
                  {configNotice.text}
                </div>
              )}
              <div className="bg-[#101420] border border-[#2E3852] rounded-2xl p-6 space-y-6">
                <div>
                  <h3 className="text-lg font-bold text-white mb-1 flex items-center gap-2">
                    <FileText className="w-5 h-5 text-[#00D68F]" />
                    Invoice Header & Logo Settings
                  </h3>
                  <p className="text-sm text-slate-400">Configure how your brand appears on printed invoices and receipts.</p>
                </div>

                <div className="space-y-4">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between p-4 bg-[#161B28] rounded-xl border border-[#2E3852] gap-4">
                    <div>
                      <div className="font-bold text-white text-sm mb-0.5">Show Store Logo on Printable Invoice</div>
                      <div className="text-xs text-slate-400">Display your store's uploaded logo on top of the invoice document.</div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setShowInvoiceLogo(!showInvoiceLogo)}
                      className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors ${showInvoiceLogo ? 'bg-[#00D68F]' : 'bg-slate-600'}`}
                    >
                      <span className={`inline-block h-5 w-5 transform rounded-full bg-white transition-transform ${showInvoiceLogo ? 'translate-x-6' : 'translate-x-1'}`} />
                    </button>
                  </div>

                  <div>
                    <label className="block text-slate-300 font-bold mb-1.5 text-sm">Invoice Title / Header Text</label>
                    <input
                      type="text"
                      value={invoiceTitle}
                      onChange={(e) => setInvoiceTitle(e.target.value)}
                      placeholder="যেমন: Zid Book - Official Cash Memo"
                      className="w-full bg-[#161B28] border border-[#2E3852] rounded-xl px-3.5 py-2.5 text-white focus:border-[#00D68F] outline-none placeholder:text-slate-500"
                    />
                  </div>
                </div>
              </div>

              <div className="bg-[#101420] border border-[#2E3852] rounded-2xl p-6 space-y-6">
                <h3 className="text-lg font-bold text-white mb-1">Invoice Numbering & Business Tax Info</h3>

                <div className="space-y-4">
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-slate-300 font-bold mb-1.5 text-sm">Invoice Prefix</label>
                      <input
                        type="text"
                        value={invoicePrefix}
                        onChange={(e) => setInvoicePrefix(e.target.value)}
                        placeholder="যেমন: INV-2026-"
                        className="w-full bg-[#161B28] border border-[#2E3852] rounded-xl px-3.5 py-2.5 text-white focus:border-[#00D68F] outline-none placeholder:text-slate-500 font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-slate-300 font-bold mb-1.5 text-sm">VAT / Tax Registration Number (Optional)</label>
                      <input
                        type="text"
                        value={vatRegistrationNumber}
                        onChange={(e) => setVatRegistrationNumber(e.target.value)}
                        placeholder="যেমন: TRN-12345678"
                        className="w-full bg-[#161B28] border border-[#2E3852] rounded-xl px-3.5 py-2.5 text-white focus:border-[#00D68F] outline-none placeholder:text-slate-500 font-mono"
                      />
                    </div>
                  </div>
                </div>
              </div>

              <div className="bg-[#101420] border border-[#2E3852] rounded-2xl p-6 space-y-6">
                <h3 className="text-lg font-bold text-white mb-1">Invoice Footer & Print Settings</h3>

                <div className="space-y-4">
                  <div>
                    <label className="block text-slate-300 font-bold mb-1.5 text-sm">Invoice Footer Note / Return Policy</label>
                    <textarea
                      value={invoiceFooterNote}
                      onChange={(e) => setInvoiceFooterNote(e.target.value)}
                      placeholder="যেমন: আমাদের থেকে কেনাকাটা করার জন্য ধন্যবাদ! ৭ দিনের মধ্যে পণ্য পরিবর্তনের সুযোগ রয়েছে। কাস্টমার কেয়ার: 017XXXXXXXX"
                      rows={3}
                      className="w-full bg-[#161B28] border border-[#2E3852] rounded-xl px-3.5 py-2.5 text-white focus:border-[#00D68F] outline-none placeholder:text-slate-500 resize-none"
                    />
                  </div>

                  <div>
                    <label className="block text-slate-300 font-bold mb-1.5 text-sm">Print Format</label>
                    <select
                      data-testid="invoice-print-format"
                      value={printFormat}
                      onChange={(e) => setPrintFormat(e.target.value)}
                      className="w-full max-w-sm bg-[#161B28] border border-[#2E3852] rounded-xl px-3.5 py-2.5 text-white focus:border-[#00D68F] outline-none"
                    >
                      <option value="Standard A4 / PDF">Standard A4 / PDF</option>
                      <option value="3-Inch Thermal Receipt Printer (POS)">3-Inch Thermal Receipt Printer (POS)</option>
                    </select>
                  </div>
                </div>
              </div>

              <div className="pt-4 flex items-center justify-end">
                <button
                  type="button"
                  data-testid="invoice-save"
                  onClick={handleSaveInvoiceSettings}
                  disabled={configSaving}
                  className="px-5 py-2.5 bg-[#00D68F] hover:bg-[#00E699] disabled:opacity-60 text-slate-950 font-extrabold rounded-xl text-xs transition flex items-center gap-2"
                >
                  {configSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                  <span>{configSaving ? 'Saving…' : 'Save Invoice Settings'}</span>
                </button>
              </div>
            </div>
          )}

          {activeSubTab === 'settings_properties' && (
            <div className="space-y-8">
              {/* Config feedback toast */}
              {configNotice && (
                <div
                  data-testid="inventory-toast"
                  className={`rounded-xl px-4 py-3 text-sm font-medium border ${configNotice.type === 'ok' ? 'bg-[#00D68F]/10 border-[#00D68F]/30 text-[#00D68F]' : 'bg-red-500/10 border-red-500/30 text-red-400'}`}
                >
                  {configNotice.text}
                </div>
              )}
              <div className="bg-[#101420] border border-[#2E3852] rounded-2xl p-6 space-y-6">
                <div>
                  <h3 className="text-lg font-bold text-white mb-1 flex items-center gap-2">
                    <Sliders className="w-5 h-5 text-[#00D68F]" />
                    Stock & Inventory Control Rules
                  </h3>
                  <p className="text-sm text-slate-400">Configure how stock is managed and displayed.</p>
                </div>

                <div className="space-y-4">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between p-4 bg-[#161B28] rounded-xl border border-[#2E3852] gap-4">
                    <div>
                      <div className="font-bold text-white text-sm mb-0.5">Hide Out-of-Stock Products automatically from Storefront</div>
                      <div className="text-xs text-slate-400">Products with 0 stock will be hidden from the catalog.</div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setHideOutOfStock(!hideOutOfStock)}
                      className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors ${hideOutOfStock ? 'bg-[#00D68F]' : 'bg-slate-600'}`}
                    >
                      <span className={`inline-block h-5 w-5 transform rounded-full bg-white transition-transform ${hideOutOfStock ? 'translate-x-6' : 'translate-x-1'}`} />
                    </button>
                  </div>

                  <div className="flex flex-col sm:flex-row sm:items-center justify-between p-4 bg-[#161B28] rounded-xl border border-[#2E3852] gap-4">
                    <div>
                      <div className="font-bold text-white text-sm mb-0.5">Allow Customers to Pre-Order when Stock Quantity is 0</div>
                      <div className="text-xs text-slate-400">Let customers place pre-orders for out-of-stock items.</div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setAllowPreOrder(!allowPreOrder)}
                      className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors ${allowPreOrder ? 'bg-[#00D68F]' : 'bg-slate-600'}`}
                    >
                      <span className={`inline-block h-5 w-5 transform rounded-full bg-white transition-transform ${allowPreOrder ? 'translate-x-6' : 'translate-x-1'}`} />
                    </button>
                  </div>

                  <div>
                    <label className="block text-slate-300 font-bold mb-1.5 text-sm">Low Stock Alert Threshold</label>
                    <input
                      type="number"
                      value={lowStockThreshold}
                      onChange={(e) => setLowStockThreshold(e.target.value)}
                      placeholder="যেমন: ৫ (পিস কমালে নোটিফিকেশন দেবে)"
                      className="w-full max-w-sm bg-[#161B28] border border-[#2E3852] rounded-xl px-3.5 py-2.5 text-white focus:border-[#00D68F] outline-none placeholder:text-slate-500"
                    />
                  </div>
                </div>
              </div>

              <div className="bg-[#101420] border border-[#2E3852] rounded-2xl p-6 space-y-6">
                <h3 className="text-lg font-bold text-white mb-1">Order Quantity & Limits</h3>

                <div className="space-y-4">
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-slate-300 font-bold mb-1.5 text-sm">Minimum Quantity Per Product</label>
                      <input
                        type="number"
                        value={minQtyPerProduct}
                        onChange={(e) => setMinQtyPerProduct(e.target.value)}
                        placeholder="যেমন: ১"
                        className="w-full bg-[#161B28] border border-[#2E3852] rounded-xl px-3.5 py-2.5 text-white focus:border-[#00D68F] outline-none placeholder:text-slate-500"
                      />
                    </div>
                    <div>
                      <label className="block text-slate-300 font-bold mb-1.5 text-sm">Maximum Quantity Allowed Per Order</label>
                      <input
                        type="number"
                        value={maxQtyPerOrder}
                        onChange={(e) => setMaxQtyPerOrder(e.target.value)}
                        placeholder="যেমন: ১০"
                        className="w-full bg-[#161B28] border border-[#2E3852] rounded-xl px-3.5 py-2.5 text-white focus:border-[#00D68F] outline-none placeholder:text-slate-500"
                      />
                    </div>
                  </div>
                </div>
              </div>

              <div className="bg-[#101420] border border-[#2E3852] rounded-2xl p-6 space-y-6">
                <h3 className="text-lg font-bold text-white mb-1">Order Automation & SKUs</h3>

                <div className="space-y-4">
                  <div>
                    <label className="block text-slate-300 font-bold mb-1.5 text-sm">Unpaid Order Auto-Cancellation (Hours)</label>
                    <input
                      type="number"
                      value={autoCancelHours}
                      onChange={(e) => setAutoCancelHours(e.target.value)}
                      placeholder="যেমন: ২৪ (ঘণ্টা পার হলে বাতিল হবে)"
                      className="w-full max-w-sm bg-[#161B28] border border-[#2E3852] rounded-xl px-3.5 py-2.5 text-white focus:border-[#00D68F] outline-none placeholder:text-slate-500"
                    />
                  </div>

                  <div>
                    <label className="block text-slate-300 font-bold mb-1.5 text-sm">Automatic Product SKU Prefix</label>
                    <input
                      type="text"
                      value={skuPrefix}
                      onChange={(e) => setSkuPrefix(e.target.value)}
                      placeholder="যেমন: SK-ZID-"
                      className="w-full max-w-sm bg-[#161B28] border border-[#2E3852] rounded-xl px-3.5 py-2.5 text-white focus:border-[#00D68F] outline-none placeholder:text-slate-500 font-mono"
                    />
                  </div>
                </div>
              </div>

              <div className="bg-[#00D68F]/5 border border-[#00D68F]/20 rounded-2xl p-6 space-y-6">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-[#00D68F]/20 text-[#00D68F] flex items-center justify-center">
                    <Sparkles className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="text-lg font-bold text-white mb-1">AI Personalized Recommendation Engine</h3>
                    <p className="text-sm text-slate-400">Boost conversion with AI-driven 'Frequently Bought Together' suggestions</p>
                  </div>
                </div>

                <div className="flex flex-col sm:flex-row sm:items-center justify-between p-4 bg-[#161B28] rounded-xl border border-[#2E3852] gap-4">
                  <div>
                    <div className="font-bold text-white text-sm mb-0.5">Activate AI Product Recommendations</div>
                    <div className="text-xs text-slate-400">Show similar items and smart bundles on product pages automatically.</div>
                  </div>
                  <button
                    type="button"
                    data-testid="inventory-ai-recs"
                    aria-pressed={aiRecommendationsEnabled}
                    onClick={() => setAiRecommendationsEnabled(!aiRecommendationsEnabled)}
                    className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors ${aiRecommendationsEnabled ? 'bg-[#00D68F]' : 'bg-slate-600'}`}
                  >
                    <span className={`inline-block h-5 w-5 transform rounded-full bg-white transition-transform ${aiRecommendationsEnabled ? 'translate-x-6' : 'translate-x-1'}`} />
                  </button>
                </div>
              </div>

              <div className="pt-4 flex items-center justify-end">
                <button
                  type="button"
                  data-testid="inventory-save"
                  onClick={handleSaveInventorySettings}
                  disabled={configSaving}
                  className="px-5 py-2.5 bg-[#00D68F] hover:bg-[#00E699] disabled:opacity-60 text-slate-950 font-extrabold rounded-xl text-xs transition flex items-center gap-2"
                >
                  {configSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                  <span>{configSaving ? 'Saving…' : 'Save Inventory Properties'}</span>
                </button>
              </div>
            </div>
          )}

          {activeSubTab === 'settings_constraints' && (
            <div className="space-y-8">
              {/* Cash on Delivery (COD) Constraints */}
              <div className="bg-[#101420] border border-[#2E3852] rounded-2xl p-6 space-y-6">
                <div>
                  <h3 className="text-lg font-bold text-white mb-1 flex items-center gap-2">
                    <Truck className="w-5 h-5 text-[#00D68F]" />
                    Cash on Delivery (COD) Constraints
                  </h3>
                  <p className="text-sm text-slate-400">Manage rules for Cash on Delivery orders.</p>
                </div>

                <div className="space-y-4">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between p-4 bg-[#161B28] rounded-xl border border-[#2E3852] gap-4">
                    <div>
                      <div className="font-bold text-white text-sm mb-0.5">Enable Cash on Delivery (COD) Option</div>
                      <div className="text-xs text-slate-400">Allow customers to pay when they receive their orders.</div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setEnableCod(!enableCod)}
                      className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors ${enableCod ? 'bg-[#00D68F]' : 'bg-slate-600'}`}
                    >
                      <span className={`inline-block h-5 w-5 transform rounded-full bg-white transition-transform ${enableCod ? 'translate-x-6' : 'translate-x-1'}`} />
                    </button>
                  </div>

                  {enableCod && (
                    <div className="pl-4 sm:pl-6 border-l-2 border-[#2E3852] space-y-4">
                      <div>
                        <label className="block text-slate-300 font-bold mb-1.5 text-sm">Maximum Order Value for COD (৳)</label>
                        <input
                          type="number"
                          value={maxCodValue}
                          onChange={(e) => setMaxCodValue(e.target.value)}
                          placeholder="যেমন: ৫০০০"
                          className="w-full max-w-sm bg-[#161B28] border border-[#2E3852] rounded-xl px-3.5 py-2.5 text-white focus:border-[#00D68F] outline-none placeholder:text-slate-500"
                        />
                      </div>

                      <div className="flex flex-col sm:flex-row sm:items-center justify-between p-4 bg-[#1A2033] rounded-xl border border-[#2E3852] gap-4">
                        <div>
                          <div className="font-bold text-white text-sm mb-0.5">Require Advance Delivery Charge Payment for COD Orders</div>
                          <div className="text-xs text-slate-400">Customers must pay a partial advance fee to confirm COD orders.</div>
                        </div>
                        <button
                          type="button"
                          onClick={() => setRequireAdvance(!requireAdvance)}
                          className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors ${requireAdvance ? 'bg-[#00D68F]' : 'bg-slate-600'}`}
                        >
                          <span className={`inline-block h-5 w-5 transform rounded-full bg-white transition-transform ${requireAdvance ? 'translate-x-6' : 'translate-x-1'}`} />
                        </button>
                      </div>

                      {requireAdvance && (
                        <div className="pl-4 sm:pl-6">
                          <label className="block text-slate-300 font-bold mb-1.5 text-sm">Advance Delivery Fee (৳)</label>
                          <input
                            type="number"
                            value={advanceFee}
                            onChange={(e) => setAdvanceFee(e.target.value)}
                            placeholder="যেমন: ১৩০"
                            className="w-full max-w-sm bg-[#161B28] border border-[#2E3852] rounded-xl px-3.5 py-2.5 text-white focus:border-[#00D68F] outline-none placeholder:text-slate-500"
                          />
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>

              {/* Shipping Rates & Free Delivery Rules */}
              <div className="bg-[#101420] border border-[#2E3852] rounded-2xl p-6 space-y-6">
                <h3 className="text-lg font-bold text-white mb-1">Shipping Rates & Free Delivery Rules</h3>

                <div className="space-y-4">
                  <div>
                    <label className="block text-slate-300 font-bold mb-1.5 text-sm">Base City / District</label>
                    <select
                      value={baseCity}
                      onChange={(e) => setBaseCity(e.target.value)}
                      className="w-full max-w-sm bg-[#161B28] border border-[#2E3852] rounded-xl px-3.5 py-2.5 text-white focus:border-[#00D68F] outline-none"
                    >
                      {BANGLADESH_DISTRICTS.map((district) => (
                        <option key={district} value={district}>{district}</option>
                      ))}
                    </select>
                    <p className="mt-1 text-[11px] text-slate-500 leading-relaxed">
                      আপনার স্টোরের নিজের শহর। এই শহরের গ্রাহকরা শুধু &quot;{settingsZoneLabels.inside}&quot;
                      বেছে নিতে পারবে; অন্য জেলার গ্রাহকদের জন্য &quot;{settingsZoneLabels.outside}&quot; ফোরস করা হবে।
                    </p>
                  </div>

                  {/* Sub-Districts around the base city — kept DIRECTLY under
                      the Base City / District selector: the tags only mean
                      something relative to that district, and this panel should
                      be the one place the merchant sets the whole zone. */}
                  <div className="bg-[#161B28] border border-[#2E3852] rounded-xl p-4 space-y-3 max-w-2xl">
                    <label className="block text-slate-300 font-bold text-sm">
                      Sub-Districts around your district
                      {baseCity ? <span className="text-slate-500 font-normal"> — {baseCity}</span> : null}
                    </label>
                    <div className="flex flex-wrap items-center gap-2">
                      {subDhakaAreas.map((area) => (
                        <span
                          key={area}
                          className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#1A2033] border border-[#2E3852] text-[11px] font-bold text-slate-200"
                        >
                          {area}
                          <button
                            type="button"
                            onClick={() => removeSubDistrict(area)}
                            aria-label={`Remove ${area}`}
                            className="w-4 h-4 flex items-center justify-center rounded text-slate-400 hover:text-white hover:bg-rose-500/70 transition"
                          >
                            ×
                          </button>
                        </span>
                      ))}
                      <div className="flex items-center gap-1.5">
                        <input
                          type="text"
                          value={newSubDistrict}
                          onChange={(e) => setNewSubDistrict(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              addSubDistrict();
                            }
                          }}
                          placeholder="e.g. Dumuria"
                          className="w-32 bg-[#101420] border border-[#2E3852] rounded-lg px-2.5 py-1 text-white text-[11px] focus:border-[#00D68F] outline-none placeholder:text-slate-500"
                        />
                        <button
                          type="button"
                          onClick={addSubDistrict}
                          disabled={!newSubDistrict.trim()}
                          className="px-3 py-1 rounded-lg bg-[#00D68F] hover:bg-[#00bf7f] text-slate-950 text-[11px] font-bold disabled:opacity-50 disabled:cursor-not-allowed transition"
                        >
                          Add
                        </button>
                      </div>
                    </div>
                    <p className="text-[11px] text-slate-500 leading-relaxed">
                      আপনার জেলার আশেপাশের যে এলাকাগুলো &quot;{settingsZoneLabels.sub}&quot; হিসেবে
                      চার্জ হবে (যেমন: Dumuria, Phultala, Rupsha)। × দিয়ে বাদ দেওয়া যাবে।
                    </p>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-slate-300 font-bold mb-1.5 text-sm">{settingsZoneLabels.inside} (৳)</label>
                      <input
                        type="number"
                        value={insideCityFee}
                        onChange={(e) => setInsideCityFee(e.target.value)}
                        placeholder="যেমন: ৮০"
                        className="w-full bg-[#161B28] border border-[#2E3852] rounded-xl px-3.5 py-2.5 text-white focus:border-[#00D68F] outline-none placeholder:text-slate-500"
                      />
                    </div>
                    <div>
                      <label className="block text-slate-300 font-bold mb-1.5 text-sm">{settingsZoneLabels.outside} (৳)</label>
                      <input
                        type="number"
                        value={outsideCityFee}
                        onChange={(e) => setOutsideCityFee(e.target.value)}
                        placeholder="যেমন: ১৫০"
                        className="w-full bg-[#161B28] border border-[#2E3852] rounded-xl px-3.5 py-2.5 text-white focus:border-[#00D68F] outline-none placeholder:text-slate-500"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-slate-300 font-bold mb-1.5 text-sm">Minimum Cart Amount for Free Shipping (৳)</label>
                    <input
                      type="number"
                      value={freeShippingThreshold}
                      onChange={(e) => setFreeShippingThreshold(e.target.value)}
                      placeholder="যেমন: ২০০০"
                      className="w-full max-w-sm bg-[#161B28] border border-[#2E3852] rounded-xl px-3.5 py-2.5 text-white focus:border-[#00D68F] outline-none placeholder:text-slate-500"
                    />
                  </div>
                </div>
              </div>

              {/* Payment Method Restrict Controls */}
              <div className="bg-[#101420] border border-[#2E3852] rounded-2xl p-6 space-y-6">
                <h3 className="text-lg font-bold text-white mb-1">Payment Method Restrict Controls</h3>

                <div className="space-y-4">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between p-4 bg-[#161B28] rounded-xl border border-[#2E3852] gap-4">
                    <div>
                      <div className="font-bold text-white text-sm mb-0.5">Disable COD for Discounted/Flash Sale Items</div>
                      <div className="text-xs text-slate-400">Prevent customers from using Cash on Delivery for sale items.</div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setDisableCodForSale(!disableCodForSale)}
                      className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors ${disableCodForSale ? 'bg-[#00D68F]' : 'bg-slate-600'}`}
                    >
                      <span className={`inline-block h-5 w-5 transform rounded-full bg-white transition-transform ${disableCodForSale ? 'translate-x-6' : 'translate-x-1'}`} />
                    </button>
                  </div>

                  <div className="flex flex-col sm:flex-row sm:items-center justify-between p-4 bg-[#161B28] rounded-xl border border-[#2E3852] gap-4">
                    <div>
                      <div className="font-bold text-white text-sm mb-0.5">Enable Express Mobile Banking Only (bKash/Nagad)</div>
                      <div className="text-xs text-slate-400">Hide other payment gateways and show only mobile banking options.</div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setExpressMobileBankingOnly(!expressMobileBankingOnly)}
                      className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors ${expressMobileBankingOnly ? 'bg-[#00D68F]' : 'bg-slate-600'}`}
                    >
                      <span className={`inline-block h-5 w-5 transform rounded-full bg-white transition-transform ${expressMobileBankingOnly ? 'translate-x-6' : 'translate-x-1'}`} />
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}

          {activeSubTab === 'settings_export' && (
            <div className="space-y-8">
              {!hasProAccess && <PlanRestrictionBanner />}
              {/* Data Export Request Form */}
              <div className="bg-[#101420] border border-[#2E3852] rounded-2xl p-6 space-y-6">
                <div>
                  <h3 className="text-lg font-bold text-white mb-1 flex items-center gap-2">
                    <Download className="w-5 h-5 text-[#00D68F]" />
                    Data Export Request Form
                    {!hasProAccess && <span className="text-[10px] bg-amber-500/10 text-amber-500 border border-amber-500/20 px-1.5 py-0.5 rounded">Pro</span>}
                  </h3>
                  <p className="text-sm text-slate-400">Select the data you wish to export and specify the date range.</p>
                </div>

                {exportNotice && (
                  <div className={`text-sm rounded-xl px-4 py-2.5 border ${exportNotice.type === 'ok' ? 'bg-[#00D68F]/10 border-[#00D68F]/30 text-[#00D68F]' : 'bg-red-500/10 border-red-500/30 text-red-400'}`}>
                    {exportNotice.text}
                  </div>
                )}

                <div className="space-y-4">
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-slate-300 font-bold mb-1.5 text-sm">Export Data Category</label>
                      <select
                        data-testid="export-category"
                        disabled={!hasProAccess}
                        value={exportCategory}
                        onChange={(e) => setExportCategory(e.target.value)}
                        className="w-full bg-[#161B28] border border-[#2E3852] rounded-xl px-3.5 py-2.5 text-white focus:border-[#00D68F] outline-none disabled:opacity-60"
                      >
                        <option value="orders">All Orders</option>
                        <option value="products">Product Inventory</option>
                        <option value="customers">Customer Contact List</option>
                        <option value="sales">Sales &amp; Revenue Report</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-slate-300 font-bold mb-1.5 text-sm">File Format</label>
                      <select
                        data-testid="export-format"
                        disabled={!hasProAccess}
                        value={exportFormat}
                        onChange={(e) => setExportFormat(e.target.value)}
                        className="w-full bg-[#161B28] border border-[#2E3852] rounded-xl px-3.5 py-2.5 text-white focus:border-[#00D68F] outline-none disabled:opacity-60"
                      >
                        <option value="csv">CSV (.csv)</option>
                        <option value="json">JSON (.json)</option>
                      </select>
                    </div>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-slate-300 font-bold mb-1.5 text-sm">Start Date</label>
                      <input
                        type="date"
                        data-testid="export-from"
                        disabled={!hasProAccess}
                        value={exportFrom}
                        onChange={(e) => setExportFrom(e.target.value)}
                        className="w-full bg-[#161B28] border border-[#2E3852] rounded-xl px-3.5 py-2.5 text-white focus:border-[#00D68F] outline-none disabled:opacity-60"
                        placeholder="YYYY-MM-DD"
                      />
                    </div>
                    <div>
                      <label className="block text-slate-300 font-bold mb-1.5 text-sm">End Date</label>
                      <input
                        type="date"
                        data-testid="export-to"
                        disabled={!hasProAccess}
                        value={exportTo}
                        onChange={(e) => setExportTo(e.target.value)}
                        className="w-full bg-[#161B28] border border-[#2E3852] rounded-xl px-3.5 py-2.5 text-white focus:border-[#00D68F] outline-none disabled:opacity-60"
                        placeholder="YYYY-MM-DD"
                      />
                    </div>
                  </div>
                  <button
                    type="button"
                    data-testid="export-generate"
                    onClick={handleGenerateExport}
                    disabled={exportGenerating || !hasProAccess}
                    className="px-5 py-2.5 bg-[#00D68F] hover:bg-[#00bf7f] disabled:opacity-60 disabled:cursor-not-allowed text-slate-950 font-bold rounded-xl text-sm transition flex items-center gap-2"
                  >
                    {exportGenerating ? 'Generating…' : 'Generate Export File'}
                  </button>
                </div>
              </div>

              {/* Recent Export History & Downloads Section */}
              <div className="bg-[#101420] border border-[#2E3852] rounded-2xl p-6 space-y-6">
                <div className="flex items-center justify-between">
                  <h3 className="text-lg font-bold text-white mb-1">Recent Export History & Downloads</h3>
                  <button
                    type="button"
                    onClick={loadExportHistory}
                    disabled={exportLoading}
                    className="text-xs text-slate-400 hover:text-white transition disabled:opacity-50"
                  >
                    {exportLoading ? 'Loading…' : 'Refresh'}
                  </button>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left">
                    <thead>
                      <tr className="text-slate-400 text-xs uppercase tracking-wider">
                        <th className="pb-4 font-bold">File Type</th>
                        <th className="pb-4 font-bold">Date Range</th>
                        <th className="pb-4 font-bold">Generated On</th>
                        <th className="pb-4 font-bold">Status</th>
                        <th className="pb-4 font-bold">Action</th>
                      </tr>
                    </thead>
                                        <tbody className="text-white text-sm">
                      {exportHistory.length === 0 ? (
                       <tr>
                          <td colSpan={5} className="py-8 text-center text-slate-500">
                            {exportLoading
                              ? 'Loading export history…'
                              : 'এখনো কোনো ফাইল এক্সপোর্ট করা হয়নি। নতুন ফাইল তৈরি করতে উপরের ফর্মটি ব্যবহার করুন।'}
                          </td>
                       </tr>
                      ) : (
                        exportHistory.map((row) => {
                          const from = row.dateRange?.from;
                          const to = row.dateRange?.to;
                          const rangeLabel = from || to ? `${from || '—'} → ${to || '—'}` : 'All time';
                          const generated = row.generatedOn ? new Date(row.generatedOn) : null;
                          const generatedLabel = generated && !isNaN(generated.getTime()) ? generated.toLocaleString() : '—';
                          const statusOk = (row.status || '').toLowerCase() === 'completed';
                          return (
                            <tr key={row.id} className="border-t border-[#2E3852]">
                              <td className="py-4 font-mono text-[#00D68F]">
                                {row.fileType || (row.fileFormat || 'CSV').toUpperCase()}
                                {typeof row.rowCount === 'number' && (
                                  <span className="ml-2 text-[10px] text-slate-500">{row.rowCount} rows</span>
                                )}
                              </td>
                              <td className="py-4 text-slate-300">{rangeLabel}</td>
                              <td className="py-4 text-slate-300">{generatedLabel}</td>
                              <td className="py-4">
                                <span className={`text-[10px] px-2 py-0.5 rounded border uppercase tracking-wider ${statusOk ? 'bg-[#00D68F]/10 text-[#00D68F] border-[#00D68F]/30' : 'bg-amber-500/10 text-amber-500 border-amber-500/30'}`}>
                                  {row.status || 'pending'}
                                </span>
                              </td>
                              <td className="py-4">
                                <button
                                  type="button"
                                  onClick={() => handleDownloadExport(row)}
                                  disabled={!row.downloadUrl || !statusOk}
                                  className="text-[#00D68F] hover:text-[#00bf7f] disabled:text-slate-600 disabled:cursor-not-allowed font-bold text-xs flex items-center gap-1"
                                >
                                  <Download className="w-3.5 h-3.5" />
                                  Download
                                </button>
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {activeSubTab === 'store_domains' && (
            <div className="space-y-8">
              {!hasProAccess && <PlanRestrictionBanner />}
              {domainNotice && (
                <div className={`rounded-xl px-4 py-3 text-sm font-medium border ${domainNotice.type === 'ok' ? 'bg-[#00D68F]/10 border-[#00D68F]/30 text-[#00D68F]' : 'bg-red-500/10 border-red-500/30 text-red-400'}`}>
                  {domainNotice.text}
                </div>
              )}
              {/* Add Custom Domain Form */}
              <div className="bg-[#101420] border border-[#2E3852] rounded-2xl p-6 space-y-6">
                <div>
                  <h3 className="text-lg font-bold text-white mb-1 flex items-center gap-2">
                    <Globe className="w-5 h-5 text-[#00D68F]" />
                    Add Custom Domain
                    {!hasProAccess && <span className="text-[10px] bg-amber-500/10 text-amber-500 border border-amber-500/20 px-1.5 py-0.5 rounded">Pro</span>}
                  </h3>
                  <p className="text-sm text-slate-400">Connect your own domain to your store.</p>
                </div>
                <div className="flex flex-col sm:flex-row gap-4">
                  <input
                    type="text"
                    data-testid="domain-input"
                    disabled={!hasProAccess}
                    value={domainName}
                    onChange={(e) => setDomainName(e.target.value)}
                    placeholder="যেমন: www.yourdomain.com"
                    className="flex-grow bg-[#161B28] border border-[#2E3852] rounded-xl px-3.5 py-2.5 text-white focus:border-[#00D68F] outline-none placeholder:text-slate-500 disabled:opacity-60"
                  />
                  <button
                    type="button"
                    data-testid="connect-domain"
                    onClick={handleConnectDomain}
                    disabled={!hasProAccess || domainBusy === 'connect'}
                    className="px-5 py-2.5 bg-[#00D68F] hover:bg-[#00bf7f] disabled:opacity-60 disabled:cursor-not-allowed text-slate-950 font-bold rounded-xl text-sm transition whitespace-nowrap"
                  >
                    {domainBusy === 'connect' ? 'Connecting…' : 'Connect Domain'}
                  </button>
                </div>
              </div>

              {/* DNS Instructions */}
              <div className="bg-[#101420] border border-[#2E3852] rounded-2xl p-6 space-y-6">
                <h3 className="text-lg font-bold text-white mb-1">Point your domain DNS records</h3>
                <div className="overflow-x-auto">
                  <table className="w-full text-left">
                    <thead>
                      <tr className="text-slate-400 text-xs uppercase tracking-wider">
                        <th className="pb-4 font-bold">Type</th>
                        <th className="pb-4 font-bold">Host/Name</th>
                        <th className="pb-4 font-bold">Value/Target</th>
                        <th className="pb-4 font-bold">Action</th>
                      </tr>
                    </thead>
                    <tbody className="text-white text-sm">
                      <tr className="border-t border-[#2E3852]">
                        <td className="py-4 font-mono text-[#00D68F]">A Record</td>
                        <td className="py-4 font-mono">@</td>
                        <td className="py-4 font-mono">{dnsTargets.a}</td>
                        <td className="py-4">
                          <button type="button" onClick={() => handleCopy(dnsTargets.a, 'dns-a')} className="text-slate-400 hover:text-white">
                            {copiedKey === 'dns-a' ? 'Copied' : 'Copy'}
                          </button>
                        </td>
                      </tr>
                      <tr className="border-t border-[#2E3852]">
                        <td className="py-4 font-mono text-[#00D68F]">CNAME</td>
                        <td className="py-4 font-mono">www</td>
                        <td className="py-4 font-mono">{dnsTargets.cname}</td>
                        <td className="py-4">
                          <button type="button" onClick={() => handleCopy(dnsTargets.cname, 'dns-cname')} className="text-slate-400 hover:text-white">
                            {copiedKey === 'dns-cname' ? 'Copied' : 'Copy'}
                          </button>
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>
                <button
                  type="button"
                  data-testid="verify-dns"
                  onClick={handleVerifyDomain}
                  disabled={domainBusy === 'verify' || (!connectedDomain && !domainName.trim())}
                  className="px-5 py-2.5 bg-[#2E3852] hover:bg-[#3D4766] disabled:opacity-60 disabled:cursor-not-allowed text-white rounded-xl text-sm transition"
                >
                  {domainBusy === 'verify' ? 'Verifying…' : 'Verify DNS Records'}
                </button>
              </div>

              {/* Connected Domains List */}
              <div className="bg-[#101420] border border-[#2E3852] rounded-2xl p-6 space-y-6">
                <h3 className="text-lg font-bold text-white mb-1">Connected Domains</h3>
                <div className="space-y-4">
                  <div className="flex items-center justify-between p-4 bg-[#161B28] rounded-xl border-[#2E3852]">
                    <span className="text-white">{connectedDomain || 'No domain connected yet'}</span>
                    {domainStatus ? (
                      <span
                        data-testid="domain-status"
                        className={`px-2 py-1 rounded text-xs font-bold capitalize ${domainStatus === 'verified' ? 'bg-green-500/10 text-green-400' : domainStatus === 'failed' ? 'bg-red-500/10 text-red-400' : 'bg-amber-500/10 text-amber-500'}`}
                      >
                        {domainStatus}
                      </span>
                    ) : (
                      <span className="px-2 py-1 rounded bg-slate-500/10 text-slate-400 text-xs font-bold">Not connected</span>
                    )}
                  </div>

                  <div className="flex flex-col sm:flex-row sm:items-center justify-between p-4 bg-[#161B28] rounded-xl border-[#2E3852] gap-4">
                    <div>
                      <div className="font-bold text-white text-sm mb-0.5">Force HTTPS / Auto Free SSL Certificate</div>
                      <div className="text-xs text-slate-400">Ensure secure connection for all visitors.</div>
                    </div>
                    <button
                      type="button"
                      data-testid="force-https-toggle"
                      onClick={handleToggleForceHttps}
                      disabled={!hasProAccess || domainBusy === 'ssl'}
                      className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors disabled:opacity-60 ${forceHttps ? 'bg-[#00D68F]' : 'bg-slate-600'}`}
                    >
                      <span className={`inline-block h-5 w-5 transform rounded-full bg-white transition-transform ${forceHttps ? 'translate-x-6' : 'translate-x-1'}`} />
                    </button>
                  </div>
                </div>
              </div>

              <div className="pt-4 flex items-center justify-end gap-3">
                {!hasProAccess && (
                  <span className="text-xs text-amber-500">Upgrade to Pro to manage custom domains.</span>
                )}
                <button
                  type="button"
                  data-testid="domain-save"
                  onClick={handleSaveDomainSettings}
                  disabled={!hasProAccess || domainBusy === 'save'}
                  className="px-5 py-2.5 bg-[#00D68F] hover:bg-[#00E699] disabled:opacity-60 disabled:cursor-not-allowed text-slate-950 font-extrabold rounded-xl text-xs transition flex items-center gap-2"
                >
                  {domainBusy === 'save' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                  <span>{domainBusy === 'save' ? 'Saving…' : 'Save Changes'}</span>
                </button>
              </div>
            </div>
          )}

          {activeSubTab === 'settings_api' && (
            <div className="space-y-8">
              {/* Config feedback toast */}
              {configNotice && (
                <div
                  data-testid="api-toast"
                  className={`rounded-xl px-4 py-3 text-sm font-medium border ${configNotice.type === 'ok' ? 'bg-[#00D68F]/10 border-[#00D68F]/30 text-[#00D68F]' : 'bg-red-500/10 border-red-500/30 text-red-400'}`}
                >
                  {configNotice.text}
                </div>
              )}

              {/* Webhook test result toast */}
              {webhookTestResult && (
                <div
                  data-testid="webhook-test-toast"
                  className={`rounded-xl px-4 py-3 text-sm font-medium border ${webhookTestResult.type === 'ok' ? 'bg-[#00D68F]/10 border-[#00D68F]/30 text-[#00D68F]' : 'bg-red-500/10 border-red-500/30 text-red-400'}`}
                >
                  {webhookTestResult.text}
                </div>
              )}

              {/* Plan gate: locked below Pro/Enterprise. */}
              {!hasProAccess && <PlanRestrictionBanner />}
              {/* Courier Service */}
              <div className="bg-[#101420] border border-[#2E3852] rounded-2xl p-6 space-y-6">
                <div>
                  <h3 className="text-lg font-bold text-white mb-1 flex items-center gap-2">
                    <Truck className="w-5 h-5 text-[#00D68F]" />
                    Courier Service Integration
                    {!hasProAccess && <span className="text-[10px] bg-amber-500/10 text-amber-500 border border-amber-500/20 px-1.5 py-0.5 rounded">Pro</span>}
                  </h3>
                  <p className="text-sm text-slate-400">Manage your primary shipping provider settings.</p>
                </div>

                <div className="space-y-4">
                  <div>
                    <label className="block text-slate-300 font-bold mb-1.5 text-sm">Select Primary Courier Provider</label>
                    <select
                      disabled={!hasProAccess}
                      onChange={(e) => setCourierProvider(e.target.value)}
                      className="w-full max-w-sm bg-[#161B28] border border-[#2E3852] rounded-xl px-3.5 py-2.5 text-white focus:border-[#00D68F] outline-none"
                    >
                      <option>Steadfast Courier</option>
                      <option>Pathao Courier</option>
                      <option>RedX</option>
                      <option>Paperfly</option>
                    </select>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-slate-300 font-bold mb-1.5 text-sm">Courier API Key / Client ID</label>
                      <div className="relative">
                        <input
                          type="text"
                           disabled={!hasProAccess}
                           data-testid="courier-api-key"
                          value={courierApiKey}
                          onChange={(e) => setCourierApiKey(e.target.value)}
                          placeholder="যেমন: api_key_steadfast_12345"
                          className="w-full bg-[#161B28] border border-[#2E3852] rounded-xl px-3.5 py-2.5 text-white pr-20 focus:border-[#00D68F] outline-none placeholder:text-slate-500 font-mono"
                        />
                        <button type="button" onClick={() => handleCopy(courierApiKey, 'courier_api')} className="absolute right-2 top-2 text-xs text-slate-400 hover:text-white bg-[#1A2033] px-2 py-1 rounded">Copy</button>
                      </div>
                    </div>
                    <div>
                      <label className="block text-slate-300 font-bold mb-1.5 text-sm">Courier Secret Token</label>
                      <div className="relative">
                        <input
                          type="password"
                           disabled={!hasProAccess}
                           data-testid="courier-secret-token"
                          value={courierSecret}
                          onChange={(e) => setCourierSecret(e.target.value)}
                          placeholder="যেমন: secret_token_98765"
                          className="w-full bg-[#161B28] border border-[#2E3852] rounded-xl px-3.5 py-2.5 text-white pr-20 focus:border-[#00D68F] outline-none placeholder:text-slate-500 font-mono"
                        />
                        <button type="button" onClick={() => handleCopy(courierSecret, 'courier_secret')} className="absolute right-2 top-2 text-xs text-slate-400 hover:text-white bg-[#1A2033] px-2 py-1 rounded">Copy</button>
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              {/* Marketing & Tracking */}
              <div className="bg-[#101420] border border-[#2E3852] rounded-2xl p-6 space-y-6">
                <h3 className="text-lg font-bold text-white mb-1">Marketing & Tracking Pixel API</h3>
                <div className="space-y-4">
                  <div>
                    <label className="block text-slate-300 font-bold mb-1.5 text-sm">Facebook Pixel ID</label>
                    <input
                      type="text"
                       disabled={!hasProAccess}
                       data-testid="fb-pixel-id"
                      value={fbPixelId}
                      onChange={(e) => setFbPixelId(e.target.value)}
                      placeholder="যেমন: 123456789012345"
                      className="w-full bg-[#161B28] border border-[#2E3852] rounded-xl px-3.5 py-2.5 text-white focus:border-[#00D68F] outline-none placeholder:text-slate-500 font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-300 font-bold mb-1.5 text-sm">Facebook Messenger Page ID</label>
                    <input
                      type="text"
                      disabled={!hasProAccess}
                      data-testid="facebook-page-id"
                      value={facebookPageId}
                      onChange={(e) => setFacebookPageId(e.target.value)}
                      placeholder="যেমন: 102938475610293"
                      className="w-full bg-[#161B28] border border-[#2E3852] rounded-xl px-3.5 py-2.5 text-white focus:border-[#00D68F] outline-none placeholder:text-slate-500 font-mono"
                    />
                    <p className="text-xs text-slate-500 mt-1.5">
                      আপনার Facebook Page-এর ID দিন। এটি সেট করলে স্টোরফ্রন্টে Messenger চ্যাট উইজেট দেখাবে।
                    </p>
                  </div>
                  <div>
                    <label className="block text-slate-300 font-bold mb-1.5 text-sm">Facebook Conversions API Token</label>
                    <input
                      type="password"
                       disabled={!hasProAccess}
                       data-testid="fb-capi-token"
                      value={fbCapiToken}
                      onChange={(e) => setFbCapiToken(e.target.value)}
                      placeholder="যেমন: EAAG..."
                      className="w-full bg-[#161B28] border border-[#2E3852] rounded-xl px-3.5 py-2.5 text-white focus:border-[#00D68F] outline-none placeholder:text-slate-500 font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-300 font-bold mb-1.5 text-sm">Google Analytics (GA4) Tracking ID</label>
                    <input
                      type="text"
                       disabled={!hasProAccess}
                       data-testid="ga4-measurement-id"
                      value={ga4Id}
                      onChange={(e) => setGa4Id(e.target.value)}
                      placeholder="যেমন: G-XXXXXXXXXX"
                      className="w-full bg-[#161B28] border border-[#2E3852] rounded-xl px-3.5 py-2.5 text-white focus:border-[#00D68F] outline-none placeholder:text-slate-500 font-mono"
                    />
                  </div>
                </div>
              </div>

              {/* SMS Gateway */}
              <div className="bg-[#101420] border border-[#2E3852] rounded-2xl p-6 space-y-6">
                <h3 className="text-lg font-bold text-white mb-1">SMS Gateway Integration</h3>
                <div className="space-y-4">
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-slate-300 font-bold mb-1.5 text-sm">SMS Gateway API Key / Token</label>
                      <input
                        type="password"
                         disabled={!hasProAccess}
                         data-testid="sms-api-key"
                        value={smsApiKey}
                        onChange={(e) => setSmsApiKey(e.target.value)}
                        placeholder="যেমন: sms_api_token_bd_123"
                        className="w-full bg-[#161B28] border border-[#2E3852] rounded-xl px-3.5 py-2.5 text-white focus:border-[#00D68F] outline-none placeholder:text-slate-500 font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-slate-300 font-bold mb-1.5 text-sm">SMS Sender ID / Masking Name</label>
                      <input
                        type="text"
                         disabled={!hasProAccess}
                         data-testid="sms-sender-id"
                        value={smsSenderId}
                        onChange={(e) => setSmsSenderId(e.target.value)}
                        placeholder="যেমন: ZidBook"
                        className="w-full bg-[#161B28] border border-[#2E3852] rounded-xl px-3.5 py-2.5 text-white focus:border-[#00D68F] outline-none placeholder:text-slate-500"
                      />
                    </div>
                  </div>
                </div>
              </div>

              {/* Webhooks */}
              <div className="bg-[#101420] border border-[#2E3852] rounded-2xl p-6 space-y-6">
                <h3 className="text-lg font-bold text-white mb-1">Webhooks</h3>
                <div className="space-y-4">
                  <div>
                    <label className="block text-slate-300 font-bold mb-1.5 text-sm">Order Webhook Endpoint URL</label>
                    <div className="flex gap-2">
                      <input
                        type="url"
                         disabled={!hasProAccess}
                         data-testid="order-webhook-url"
                        value={webhookUrl}
                        onChange={(e) => setWebhookUrl(e.target.value)}
                        placeholder="যেমন: https://yourdomain.com/api/webhooks/order"
                        className="flex-grow bg-[#161B28] border border-[#2E3852] rounded-xl px-3.5 py-2.5 text-white focus:border-[#00D68F] outline-none placeholder:text-slate-500"
                      />
                      <button type="button" data-testid="webhook-test" onClick={handleTestWebhook} disabled={webhookTesting || !hasProAccess} className="px-4 py-2 bg-[#2E3852] hover:bg-[#3D4766] disabled:opacity-50 text-white rounded-xl text-xs whitespace-nowrap">{webhookTesting ? "Testing..." : "Test Connection"}</button>
                    </div>
                  </div>
                </div>
              </div>
              <div className="pt-4 flex items-center justify-end gap-3">
                {!hasProAccess && (
                  <span className="text-xs text-amber-500">Upgrade to Pro to edit these integrations.</span>
                )}
                <button
                  type="button"
                  data-testid="api-save"
                  onClick={handleSaveIntegrations}
                  disabled={configSaving || !hasProAccess}
                  className="px-5 py-2.5 bg-[#00D68F] hover:bg-[#00E699] disabled:opacity-60 text-slate-950 font-extrabold rounded-xl text-xs transition flex items-center gap-2"
                >
                  {configSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                  <span>{configSaving ? "Saving..." : "Save API Integrations"}</span>
                </button>
              </div>
            </div>
          )}

          {/* ── SMS notifications ─────────────────────────────── */}
          {activeSubTab === 'comm_sms' && (
            <div className="space-y-8">
              {commNotice && (
                <div className={`rounded-xl px-4 py-3 text-sm font-medium border ${commNotice.type === 'ok' ? 'bg-[#00D68F]/10 border-[#00D68F]/30 text-[#00D68F]' : 'bg-red-500/10 border-red-500/30 text-red-400'}`}>
                  {commNotice.text}
                </div>
              )}

              {/* Trigger events */}
              <div className="bg-[#101420] border-[#2E3852] rounded-2xl p-6 space-y-6">
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <h3 className="text-lg font-bold text-white mb-1 flex items-center gap-2">
                      <Smartphone className="w-5 h-5 text-[#00D68F]" />
                      SMS Notifications
                    </h3>
                    <p className="text-sm text-slate-400">Choose which events send an SMS to your customers.</p>
                  </div>
                  <button
                    type="button"
                    data-testid="sms-enabled-toggle"
                    onClick={() => setSmsEnabled(!smsEnabled)}
                    className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors ${smsEnabled ? 'bg-[#00D68F]' : 'bg-slate-600'}`}
                  >
                    <span className={`inline-block h-5 w-5 transform rounded-full bg-white transition-transform ${smsEnabled ? 'translate-x-6' : 'translate-x-1'}`} />
                  </button>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {SMS_TRIGGER_DEFS.map((t) => (
                    <label key={t.key} className="flex items-center justify-between gap-3 p-4 bg-[#161B28] rounded-xl border-[#2E3852] cursor-pointer">
                      <span className="text-white text-sm font-medium">{t.label}</span>
                      <input
                        type="checkbox"
                        data-testid={`sms-trigger-${t.key}`}
                        checked={smsTriggers[t.key] === true}
                        onChange={(e) => setSmsTriggers((prev) => ({ ...prev, [t.key]: e.target.checked }))}
                        className="h-4 w-4 accent-[#00D68F]"
                      />
                    </label>
                  ))}
                </div>

                <div>
                  <label className="block text-slate-300 font-bold mb-1.5 text-sm">Sender ID</label>
                  <input
                    type="text"
                    data-testid="sms-sender-id"
                    value={commSmsSenderId}
                    onChange={(e) => setCommSmsSenderId(e.target.value)}
                    placeholder="যেমন: ZidBook"
                    className="w-full bg-[#161B28] border-[#2E3852] rounded-xl px-3.5 py-2.5 text-white focus:border-[#00D68F] outline-none placeholder:text-slate-500"
                  />
                </div>
              </div>

              {/* Template editor */}
              <div className="bg-[#101420] border-[#2E3852] rounded-2xl p-6 space-y-6">
                <div>
                  <h3 className="text-lg font-bold text-white mb-1">Message Templates</h3>
                  <p className="text-sm text-slate-400">Insert variable tags that are replaced with real order data when the SMS is sent.</p>
                </div>
                <div className="space-y-5">
                  {SMS_TRIGGER_DEFS.map((t) => (
                    <div key={t.key} className="space-y-2">
                      <label className="block text-slate-300 font-bold text-sm">{t.label} Template</label>
                      <textarea
                        data-testid={`sms-template-${t.key}`}
                        rows={3}
                        value={smsTemplates[t.key] || ''}
                        onChange={(e) => setSmsTemplates((prev) => ({ ...prev, [t.key]: e.target.value }))}
                        placeholder="Hi {customer_name}, your order {order_id} is confirmed!"
                        className="w-full bg-[#161B28] border-[#2E3852] rounded-xl px-3.5 py-2.5 text-white focus:border-[#00D68F] outline-none placeholder:text-slate-600 font-mono text-sm"
                      />
                      <div className="flex flex-wrap gap-2">
                        {SMS_VARIABLES.map((v) => (
                          <button
                            key={v}
                            type="button"
                            onClick={() => setSmsTemplates((prev) => ({ ...prev, [t.key]: `${prev[t.key] || ''}${v}` }))}
                            className="text-[11px] font-mono px-2 py-0.5 rounded bg-[#161B28] border-[#2E3852] text-[#00D68F] hover:border-[#00D68F] transition"
                          >
                            {v}
                          </button>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="pt-4 flex items-center justify-end">
                <button
                  type="button"
                  data-testid="comm-save-sms"
                  onClick={handleSaveCommunications}
                  disabled={commSaving || commLoading}
                  className="px-5 py-2.5 bg-[#00D68F] hover:bg-[#00E699] disabled:opacity-60 text-slate-950 font-extrabold rounded-xl text-xs transition flex items-center gap-2"
                >
                  {commSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                  <span>{commSaving ? 'Saving...' : 'Save Changes'}</span>
                </button>
              </div>
            </div>
          )}

          {/* ── WhatsApp configuration ─────────────────────────── */}
          {activeSubTab === 'comm_whatsapp' && (
            <div className="space-y-8">
              {commNotice && (
                <div className={`rounded-xl px-4 py-3 text-sm font-medium border ${commNotice.type === 'ok' ? 'bg-[#00D68F]/10 border-[#00D68F]/30 text-[#00D68F]' : 'bg-red-500/10 border-red-500/30 text-red-400'}`}>
                  {commNotice.text}
                </div>
              )}

              <div className="bg-[#101420] border-[#2E3852] rounded-2xl p-6 space-y-6">
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <h3 className="text-lg font-bold text-white mb-1 flex items-center gap-2">
                      <MessageSquare className="w-5 h-5 text-[#00D68F]" />
                      WhatsApp Business Cloud API
                    </h3>
                    <p className="text-sm text-slate-400">Connect your WhatsApp Business account to send instant order alerts.</p>
                  </div>
                  <button
                    type="button"
                    data-testid="wa-enabled-toggle"
                    onClick={() => setWaEnabled(!waEnabled)}
                    className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors ${waEnabled ? 'bg-[#00D68F]' : 'bg-slate-600'}`}
                  >
                    <span className={`inline-block h-5 w-5 transform rounded-full bg-white transition-transform ${waEnabled ? 'translate-x-6' : 'translate-x-1'}`} />
                  </button>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-slate-300 font-bold mb-1.5 text-sm">Phone Number ID</label>
                    <input
                      type="text"
                      data-testid="wa-phone-number-id"
                      value={waPhoneNumberId}
                      onChange={(e) => setWaPhoneNumberId(e.target.value)}
                      placeholder="যেমন: 102290129340398"
                      className="w-full bg-[#161B28] border-[#2E3852] rounded-xl px-3.5 py-2.5 text-white focus:border-[#00D68F] outline-none placeholder:text-slate-500"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-300 font-bold mb-1.5 text-sm">WhatsApp Business Account ID</label>
                    <input
                      type="text"
                      data-testid="wa-business-account-id"
                      value={waBusinessAccountId}
                      onChange={(e) => setWaBusinessAccountId(e.target.value)}
                      placeholder="যেমন: 305910839643859"
                      className="w-full bg-[#161B28] border-[#2E3852] rounded-xl px-3.5 py-2.5 text-white focus:border-[#00D68F] outline-none placeholder:text-slate-500"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-slate-300 font-bold mb-1.5 text-sm">Access Token</label>
                  <input
                    type="password"
                    data-testid="wa-access-token"
                    value={waAccessToken}
                    onChange={(e) => setWaAccessToken(e.target.value)}
                    placeholder="EAAG..."
                    className="w-full bg-[#161B28] border-[#2E3852] rounded-xl px-3.5 py-2.5 text-white focus:border-[#00D68F] outline-none placeholder:text-slate-500 font-mono text-sm"
                  />
                  <p className="text-xs text-slate-500 mt-1.5">Stored on your store record. Never shared with your customers.</p>
                </div>

                <div>
                  <h4 className="text-sm font-bold text-white mb-3">Notification Triggers</h4>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {WHATSAPP_TRIGGER_DEFS.map((t) => (
                      <label key={t.key} className="flex items-center justify-between gap-3 p-4 bg-[#161B28] rounded-xl border-[#2E3852] cursor-pointer">
                        <span className="text-white text-sm font-medium">{t.label}</span>
                        <input
                          type="checkbox"
                          data-testid={`wa-trigger-${t.key}`}
                          checked={waTriggers[t.key] === true}
                          onChange={(e) => setWaTriggers((prev) => ({ ...prev, [t.key]: e.target.checked }))}
                          className="h-4 w-4 accent-[#00D68F]"
                        />
                      </label>
                    ))}
                  </div>
                </div>
              </div>

              <div className="pt-4 flex items-center justify-end">
                <button
                  type="button"
                  data-testid="comm-save-whatsapp"
                  onClick={handleSaveCommunications}
                  disabled={commSaving || commLoading}
                  className="px-5 py-2.5 bg-[#00D68F] hover:bg-[#00E699] disabled:opacity-60 text-slate-950 font-extrabold rounded-xl text-xs transition flex items-center gap-2"
                >
                  {commSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                  <span>{commSaving ? 'Saving...' : 'Save Changes'}</span>
                </button>
              </div>
            </div>
          )}

          {/* ── Email templates ──────────────────────────────── */}
          {activeSubTab === 'comm_email' && (
            <div className="space-y-8">
              {commNotice && (
                <div className={`rounded-xl px-4 py-3 text-sm font-medium border ${commNotice.type === 'ok' ? 'bg-[#00D68F]/10 border-[#00D68F]/30 text-[#00D68F]' : 'bg-red-500/10 border-red-500/30 text-red-400'}`}>
                  {commNotice.text}
                </div>
              )}

              <div className="bg-[#101420] border-[#2E3852] rounded-2xl p-6 space-y-6">
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <h3 className="text-lg font-bold text-white mb-1 flex items-center gap-2">
                      <Mail className="w-5 h-5 text-[#00D68F]" />
                      Email Templates
                    </h3>
                    <p className="text-sm text-slate-400">Customise the emails your customers receive at each step.</p>
                  </div>
                  <button
                    type="button"
                    data-testid="email-enabled-toggle"
                    onClick={() => setEmailEnabled(!emailEnabled)}
                    className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors ${emailEnabled ? 'bg-[#00D68F]' : 'bg-slate-600'}`}
                  >
                    <span className={`inline-block h-5 w-5 transform rounded-full bg-white transition-transform ${emailEnabled ? 'translate-x-6' : 'translate-x-1'}`} />
                  </button>
                </div>

                {/* Template selector as tabs */}
                <div className="flex flex-wrap gap-2">
                  {EMAIL_TEMPLATE_DEFS.map((t) => (
                    <button
                      key={t.key}
                      type="button"
                      data-testid={`email-tpl-tab-${t.key}`}
                      onClick={() => setSelectedEmailTemplate(t.key)}
                      className={`px-4 py-2 rounded-xl text-xs font-bold transition border ${selectedEmailTemplate === t.key ? 'bg-[#00D68F] text-slate-950 border-[#00D68F]' : 'bg-[#161B28] text-slate-300 border-[#2E3852] hover:border-[#00D68F]'}`}
                    >
                      {t.label}
                    </button>
                  ))}
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-slate-300 font-bold mb-1.5 text-sm">Email Subject</label>
                    <input
                      type="text"
                      data-testid="email-subject"
                      value={(emailTemplates[selectedEmailTemplate] || {}).subject || ''}
                      onChange={(e) => updateEmailTemplate('subject', e.target.value)}
                      placeholder="Your order {order_id} is confirmed"
                      className="w-full bg-[#161B28] border-[#2E3852] rounded-xl px-3.5 py-2.5 text-white focus:border-[#00D68F] outline-none placeholder:text-slate-500"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-300 font-bold mb-1.5 text-sm">Sender Name</label>
                    <input
                      type="text"
                      data-testid="email-sender-name"
                      value={(emailTemplates[selectedEmailTemplate] || {}).senderName || emailSenderName}
                      onChange={(e) => updateEmailTemplate('senderName', e.target.value)}
                      placeholder="যেমন: MyStore Team"
                      className="w-full bg-[#161B28] border-[#2E3852] rounded-xl px-3.5 py-2.5 text-white focus:border-[#00D68F] outline-none placeholder:text-slate-500"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-slate-300 font-bold mb-1.5 text-sm">Reply-To Address</label>
                  <input
                    type="email"
                    data-testid="email-reply-to"
                    value={emailReplyTo}
                    onChange={(e) => setEmailReplyTo(e.target.value)}
                    placeholder="support@yourstore.com"
                    className="w-full max-w-md bg-[#161B28] border-[#2E3852] rounded-xl px-3.5 py-2.5 text-white focus:border-[#00D68F] outline-none placeholder:text-slate-500"
                  />
                </div>

                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-slate-300 font-bold mb-1.5 text-sm">Plain text body</label>
                    <textarea
                      data-testid="email-body"
                      rows={8}
                      value={(emailTemplates[selectedEmailTemplate] || {}).body || ''}
                      onChange={(e) => updateEmailTemplate('body', e.target.value)}
                      placeholder="Hi {customer_name}, thanks for your order {order_id}..."
                      className="w-full bg-[#161B28] border-[#2E3852] rounded-xl px-3.5 py-2.5 text-white focus:border-[#00D68F] outline-none placeholder:text-slate-600 font-mono text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-300 font-bold mb-1.5 text-sm">Custom HTML body</label>
                    <textarea
                      data-testid="email-html"
                      rows={8}
                      value={(emailTemplates[selectedEmailTemplate] || {}).html || ''}
                      onChange={(e) => updateEmailTemplate('html', e.target.value)}
                      placeholder="<h1>Order confirmed</h1><p>Order {order_id}</p>"
                      className="w-full bg-[#161B28] border-[#2E3852] rounded-xl px-3.5 py-2.5 text-white focus:border-[#00D68F] outline-none placeholder:text-slate-600 font-mono text-sm"
                    />
                  </div>
                </div>

                {/* Live preview */}
                {(() => {
                  const tpl = emailTemplates[selectedEmailTemplate] || { subject: '', html: '', body: '' };
                  if (!tpl.html && !tpl.body) return null;
                  return (
                    <div>
                      <label className="block text-slate-300 font-bold mb-1.5 text-sm">Preview</label>
                      <div className="rounded-xl border-[#2E3852] bg-white text-slate-900 overflow-hidden">
                        <div className="px-4 py-2 border-b border-slate-200 bg-slate-50 text-xs text-slate-600 font-semibold truncate">
                          {tpl.subject || '(no subject)'}
                        </div>
                        {tpl.html ? (
                          <div className="p-4 prose-sm max-w-none" dangerouslySetInnerHTML={{ __html: tpl.html }} />
                        ) : (
                          <pre className="p4 text-sm whitespace-pre-wrap font-sans">{tpl.body}</pre>
                        )}
                      </div>
                    </div>
                  );
                })()}
              </div>

              {/* Send test email */}
              <div className="bg-[#101420] border-[#2E3852] rounded-2xl p-6 space-y-4">
                <h3 className="text-lg font-bold text-white mb-1">Send a Test Email</h3>
                <p className="text-sm text-slate-400">Deliver the selected template to your inbox to verify formatting.</p>
                <div className="flex flex-col sm:flex-row gap-3 sm:items-center">
                  <input
                    type="email"
                    data-testid="test-email-to"
                    value={testEmailTo}
                    onChange={(e) => setTestEmailTo(e.target.value)}
                    placeholder="you@yourstore.com"
                    className="flex-grow sm:max-w-sm bg-[#161B28] border-[#2E3852] rounded-xl px-3.5 py-2.5 text-white focus:border-[#00D68F] outline-none placeholder:text-slate-500"
                  />
                  <button
                    type="button"
                    data-testid="send-test-email"
                    onClick={handleSendTestEmail}
                    disabled={testEmailSending}
                    className="px-5 py-2.5 bg-[#2E3852] hover:bg-[#3D4766] disabled:opacity-50 text-white rounded-xl text-sm font-bold transition flex items-center gap-2 whitespace-nowrap"
                  >
                    <RefreshCw className={`w-4 h-4 ${testEmailSending ? 'animate-spin' : ''}`} />
                    {testEmailSending ? 'Sending...' : 'Send Test Email'}
                  </button>
                </div>
              </div>

              <div className="pt-4 flex items-center justify-end">
                <button
                  type="button"
                  data-testid="comm-save-email"
                  onClick={handleSaveCommunications}
                  disabled={commSaving || commLoading}
                  className="px-5 py-2.5 bg-[#00D68F] hover:bg-[#00E699] disabled:opacity-60 text-slate-950 font-extrabold rounded-xl text-xs transition flex items-center gap-2"
                >
                  {commSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                  <span>{commSaving ? 'Saving...' : 'Save Changes'}</span>
                </button>
              </div>
            </div>
          )}

          {activeSubTab === 'store_policies' && (
            <div className="space-y-8">
              {policiesNotice && (
                <div
                  data-testid="policies-toast"
                  className={`rounded-xl px-4 py-3 text-sm font-medium border ${policiesNotice.type === 'ok' ? 'bg-[#00D68F]/10 border-[#00D68F]/30 text-[#00D68F]' : 'bg-red-500/10 border-red-500/30 text-red-400'}`}
                >
                  {policiesNotice.text}
                </div>
              )}
              {/* AI FAQ Generator Tool */}
              <div className="bg-[#00D68F]/5 border border-[#00D68F]/20 rounded-2xl p-6 space-y-4">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-xl bg-[#00D68F]/20 text-[#00D68F] flex items-center justify-center">
                      <Sparkles className="w-5 h-5" />
                    </div>
                    <div>
                      <h3 className="font-bold text-white text-base">AI FAQ & Chatbot Generator</h3>
                      <p className="text-xs text-slate-400">Analyze policies to create instant FAQs & chatbot scripts</p>
                    </div>
                  </div>
                  <button
                    type="button"
                    data-testid="generate-faq"
                    onClick={generateFaqAndChatbot}
                    disabled={isGeneratingFaq}
                    className="px-4 py-2 bg-[#00D68F] text-slate-950 font-black text-xs rounded-xl hover:bg-[#00E699] transition cursor-pointer flex items-center gap-2 disabled:opacity-50"
                  >
                    <RefreshCw className={`w-4 h-4 ${isGeneratingFaq ? 'animate-spin' : ''}`} />
                    <span>{isGeneratingFaq ? 'Analyzing Policies...' : 'Generate with AI'}</span>
                  </button>
                </div>

                {faqNotice && (
                  <div
                    data-testid="faq-toast"
                    className={`rounded-xl px-4 py-3 text-sm font-medium border ${faqNotice.type === 'ok' ? 'bg-[#00D68F]/10 border-[#00D68F]/30 text-[#00D68F]' : 'bg-red-500/10 border-red-500/30 text-red-400'}`}
                  >
                    {faqNotice.text}
                  </div>
                )}

                {generatedFaq && (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-4 animate-in fade-in slide-in-from-bottom-2">
                    <div className="space-y-3">
                      <h4 className="text-[11px] font-black text-[#00D68F] uppercase tracking-wider">Instant FAQ List</h4>
                      <div className="bg-[#101420] border border-[#2E3852] rounded-xl p-4 space-y-4 max-h-[300px] overflow-y-auto">
                        {generatedFaq.map((item: any, idx: number) => (
                          <div key={idx} className="space-y-1">
                            <p className="font-bold text-white text-[11px]">Q: {item.question}</p>
                            <p className="text-slate-400 text-[10px] leading-relaxed">A: {item.answer}</p>
                          </div>
                        ))}
                      </div>
                    </div>
                    <div className="space-y-3">
                      <h4 className="text-[11px] font-black text-[#00D68F] uppercase tracking-wider">Chatbot Response Script</h4>
                      <div className="bg-[#101420] border border-[#2E3852] rounded-xl p-4 h-[300px] overflow-y-auto">
                        <pre className="text-slate-300 text-[10px] whitespace-pre-wrap font-mono leading-relaxed">
                          {chatbotScript}
                        </pre>
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* Policy Text Areas */}
              <div className="bg-[#101420] border border-[#2E3852] rounded-2xl p-6 space-y-6">
                <div>
                  <h3 className="text-lg font-bold text-white mb-1 flex items-center gap-2">
                    <BookOpen className="w-5 h-5 text-[#00D68F]" />
                    Legal Policies
                  </h3>
                  <p className="text-sm text-slate-400">Configure your store's legal and compliance policies.</p>
                </div>
                
                <div className="space-y-4">
                  <div>
                    <label className="block text-slate-300 font-bold mb-1.5 text-sm">Privacy Policy</label>
                    <textarea
                      value={privacyPolicy}
                      onChange={(e) => setPrivacyPolicy(e.target.value)}
                      placeholder="যেমন: আপনার ব্যক্তিগত তথ্যের সুরক্ষা আমাদের কাছে অত্যন্ত গুরুত্বপূর্ণ..."
                      className="w-full bg-[#161B28] border border-[#2E3852] rounded-xl px-3.5 py-2.5 text-white focus:border-[#00D68F] outline-none placeholder:text-slate-500 h-32"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-300 font-bold mb-1.5 text-sm">Terms of Service</label>
                    <textarea
                      value={termsOfService}
                      onChange={(e) => setTermsOfService(e.target.value)}
                      placeholder="যেমন: ওয়েবসাইট ব্যবহারের শর্তাবলী..."
                      className="w-full bg-[#161B28] border border-[#2E3852] rounded-xl px-3.5 py-2.5 text-white focus:border-[#00D68F] outline-none placeholder:text-slate-500 h-32"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-300 font-bold mb-1.5 text-sm">Return & Refund Policy</label>
                    <textarea
                      value={returnPolicy}
                      onChange={(e) => setReturnPolicy(e.target.value)}
                      placeholder="যেমন: ৭ দিনের মধ্যে পণ্য পরিবর্তনের সুযোগ দেওয়া হয়..."
                      className="w-full bg-[#161B28] border border-[#2E3852] rounded-xl px-3.5 py-2.5 text-white focus:border-[#00D68F] outline-none placeholder:text-slate-500 h-32"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-300 font-bold mb-1.5 text-sm">Shipping Policy</label>
                    <textarea
                      value={shippingPolicy}
                      onChange={(e) => setShippingPolicy(e.target.value)}
                      placeholder="যেমন: ঢাকা সিটির মধ্যে ২৪-৪৮ ঘণ্টার মধ্যে ডেলিভারি..."
                      className="w-full bg-[#161B28] border border-[#2E3852] rounded-xl px-3.5 py-2.5 text-white focus:border-[#00D68F] outline-none placeholder:text-slate-500 h-32"
                    />
                  </div>
                </div>
              </div>

              {/* Footer Toggle */}
              <div className="bg-[#101420] border border-[#2E3852] rounded-2xl p-6 space-y-6">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div>
                    <div className="font-bold text-white text-sm mb-0.5">Show Legal Policy links automatically in Storefront Footer</div>
                    <div className="text-xs text-slate-400">Display links to your policies in the footer.</div>
                  </div>
                  <button
                    type="button"
                    data-testid="footer-links-toggle"
                    onClick={handleToggleLegalLinks}
                    className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors ${showLegalLinks ? 'bg-[#00D68F]' : 'bg-slate-600'}`}
                  >
                    <span className={`inline-block h-5 w-5 transform rounded-full bg-white transition-transform ${showLegalLinks ? 'translate-x-6' : 'translate-x-1'}`} />
                  </button>
                </div>
              </div>

              <div className="pt-4 flex items-center justify-end">
                <button
                  type="button"
                  data-testid="policies-save"
                  onClick={handleSavePolicies}
                  disabled={policiesSaving || policiesLoading}
                  className="px-5 py-2.5 bg-[#00D68F] hover:bg-[#00E699] disabled:opacity-60 disabled:cursor-not-allowed text-slate-950 font-extrabold rounded-xl text-xs transition flex items-center gap-2"
                >
                  {policiesSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                  <span>{policiesSaving ? 'Saving…' : 'Save Changes'}</span>
                </button>
              </div>
            </div>
          )}

          {activeSubTab !== 'settings_general' && 
           activeSubTab !== 'settings_account' && 
           activeSubTab !== 'settings_security' &&
           activeSubTab !== 'settings_checkout' &&
           activeSubTab !== 'settings_gift' &&
           activeSubTab !== 'settings_invoices' &&
           activeSubTab !== 'settings_properties' &&
           activeSubTab !== 'settings_constraints' &&
           activeSubTab !== 'store_details' && 
           activeSubTab !== 'settings_languages' && 
           activeSubTab !== 'settings_tax' && 
           activeSubTab !== 'settings_nbr' && 
           activeSubTab !== 'settings_notifications' && 
           activeSubTab !== 'settings_api' && 
           activeSubTab !== 'store_domains' &&
           activeSubTab !== 'store_policies' && (
            <div className="py-12 text-center space-y-3 bg-[#101420] border border-[#2E3852] rounded-2xl">
              <div className="w-12 h-12 rounded-xl bg-[#00D68F]/10 text-[#00D68F] flex items-center justify-center mx-auto">
                <Sliders className="w-6 h-6" />
              </div>
              <h3 className="text-sm font-bold text-white">{getSubTabTitle()} Configuration</h3>
              <p className="text-slate-400 max-w-md mx-auto text-xs">
                Configure advanced parameters, webhook endpoints, API tokens, and compliance rules for your merchant operations.
              </p>
            </div>
          )}

          <div className="pt-4 border-t border-[#272F45] flex justify-end">
            <button
              type="submit"
              data-testid="store-save"
              onClick={handleSave}
              disabled={isSaving}
              className="px-6 py-3 bg-[#00D68F] hover:bg-[#00E699] text-slate-950 font-extrabold rounded-xl text-xs transition flex items-center gap-2 cursor-pointer shadow-lg"
            >
              {isSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
              <span>{isSaving ? 'Saving…' : 'Save Changes'}</span>
            </button>
          </div>
        </form>
      </main>

    </div>
  );
};
