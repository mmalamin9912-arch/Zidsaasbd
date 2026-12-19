export interface GalleryImage {
  url: string;
  caption?: string;
  link?: string;
}

export type NavigationTab =
  | 'dashboard'
  | 'orders'
  | 'products'
  | 'customers'
  | 'marketing'
  | 'whatsapp'
  | 'store'
  | 'analytics'
  | 'logistics'
  | 'payments'
  | 'wallet'
  | 'financing'
  | 'growth'
  | 'channels'
  | 'billing'
  | 'apps'
  | 'settings'
  | 'super_admin_portal';

export type ProductSubTab =
  | 'all_products'
  | 'categories'
  // Shipping fees / base district / sub-district tags. Kept under Products,
  // right after Categories.
  | 'delivery_zones'
  | 'preorder_campaigns'
  | 'inventory'
  | 'stock_changes'
  | 'filters'
  | 'custom_fields'
  | 'options_library';

export type CustomerSubTab =
  | 'all_customers'
  | 'customer_wallet'
  | 'groups'
  | 'customer_tickets'
  | 'reviews'
  | 'questions'
  | 'stock_notifications';

export type StoreSubTab =
  | 'themes'
  | 'landing_pages'
  | 'brand'
  | 'menu'
  | 'blog'
  | 'pages'
  | 'seo'
  | 'faqs';

export type SettingsSubTab =
  | 'settings_general'
  | 'settings_account'
  | 'settings_security'
  | 'settings_languages'
  | 'settings_checkout'
  | 'settings_gift'
  | 'settings_invoices'
  | 'settings_properties'
  | 'settings_constraints'
  | 'settings_tax'
  | 'settings_nbr'
  | 'settings_notifications'
  | 'settings_api'
  | 'settings_export'
  | 'comm_sms'
  | 'comm_whatsapp'
  | 'comm_email'
  | 'store_details'
  | 'store_domains'
  | 'store_policies'
  /**
   * Dedicated Social & Chat setup panel.
   *
   * Split out of `store_details` because the social links were buried at the
   * bottom of a long form — F-commerce merchants had to hunt for the one
   * section they use daily. The sidebar now links straight here.
   */
  | 'store_social';

export type ProductType = 'single' | 'grouped' | 'voucher' | 'digital' | 'bundle';

export interface WarehouseStock {
  id: string;
  name: string;
  location?: string;
  stock: number;
  unlimited?: boolean;
}

export interface ProductVariant {
  id: string;
  name: string;
  sku: string;
  priceBDT: number;
  stock: number;
  image?: string;
}

export interface ProductCustomField {
  id: string;
  fieldName: string;
  fieldValue: string;
}

export interface Product {
  id: string;
  title: string;
  titleBn?: string;
  titleAr?: string;
  type?: ProductType;
  sku: string;
  barcode?: string;
  category: string;
  categoryId?: string;
  category_id?: string;
  /** Second level of the global taxonomy (mega-menu filter). */
  subCategory?: string;
  sub_category?: string;
  subCategoryId?: string;
  sub_category_id?: string;
  /**
   * Merchant-owned grouping label, shown on THAT store's storefront only.
   * Deliberately separate from `category` so it never reaches the global
   * marketplace facets.
   */
  storeCollection?: string;
  store_collection?: string;
  priceBDT: number;
  costPriceBDT?: number;
  compareAtPriceBDT?: number;
  discountPriceBDT?: number;
  weightKg?: number;
  stock: number;
  warehouseStocks?: WarehouseStock[];
  status: 'Active' | 'Draft' | 'Out of Stock' | 'Published' | 'active' | 'published' | string;
  is_published?: boolean;
  storeSlug?: string;
  store_slug?: string;
  image: string;
  /** Alternate keys used by the API / Supabase mirror / Products Management form. */
  images?: string[];
  thumbnail?: string;
  imageUrl?: string;
  image_url?: string;
  thumbnailUrl?: string;
  additionalImages?: string[];
  youtubeUrl?: string;
  videoUrl?: string;
  variantsCount: number;
  variants?: ProductVariant[];
  salesCount: number;
  createdAt?: string;
  updatedAt?: string;
  descriptionEn?: string;
  descriptionBn?: string;
  descriptionAr?: string;
  brand?: string;
  taxRatePercent?: number;
  maxOrderQuantity?: number;
  customizationEnabled?: boolean;
  customizationLabel?: string;
  seoTitle?: string;
  seoDescription?: string;
  seoSlug?: string;
  templateStyle?: 'standard' | 'minimalist' | 'featured' | 'luxury';
  requiresShipping?: boolean;
  isTaxExempt?: boolean;
  hasDiscount?: boolean;
  merchantId?: string;
  customFields?: ProductCustomField[];
  colorImages?: Record<string, string>;
  deliveryRates?: { zoneName: string; fee: number }[];
  /**
   * Per-product delivery charges, taken from the "Shipping & Delivery Charges"
   * section of the product form.
   *
   * Stored BOTH as an explicit pair of columns (so the storefront/checkout can
   * read a charge without understanding the `deliveryRates` array) and as the
   * original list, which preserves any extra custom zones and the merchant's own
   * zone names.
   */
  inside_city_fee?: number;
  outside_city_fee?: number;
  /** Sub-Dhaka / Dhaka-suburbs charge (Kamrangirchar, Savar, Tongi, …). */
  sub_dhaka_fee?: number;
  insideCityFee?: number;
  outsideCityFee?: number;
  subDhakaFee?: number;
  /** When true the product inherits the store's configured delivery rates instead of its own per-product fees. */
  useStoreDeliverySettings?: boolean;
  /** Optional rating & review count when hydrated from the database. */
  rating?: number;
  review_count?: number;
  /** Selected variant label when persisted inside a cart/basket line. */
  variant?: string;
  selectedFilter?: string;
}

export interface MerchantProfile {
  /** Canonical Supabase stores.id UUID — used for ALL database queries. */
  id?: string;
  /** Permanent system ID (e.g. ZID-BD-1001) — set once at registration. */
  storeCode?: string;
  /** Alias of storeCode (snake_case mirror of the DB column). */
  store_code?: string;
  /** Canonical store UUID mirror for order/customer payloads. */
  storeId?: string;
  storeName: string;
  /** Display-only custom slug — never used for database queries. */
  storeSlug: string;
  ownerName?: string;
  email?: string;
  phone?: string;
  supportEmail?: string;
  supportPhone?: string;
  currency?: 'BDT' | 'USD';
  language?: 'en' | 'bn' | 'ar';
  exchangeRateBDT?: number; // 1 USD = X BDT (e.g. 120)
  trialDaysTotal?: number;
  trialDaysRemaining?: number;
  trialEndsAt?: string; // ISO date string
  plan_started_at?: string; // ISO timestamp string
  expires_at?: string; // ISO timestamp string
  planStartedAt?: string;
  expiresAt?: string;
  selectedPlanDays?: number;
  duration_days?: number;
  durationDays?: number;
  subscriptionStartDate?: string;
  subscriptionEndDate?: string;
  subscriptionPlan?: SubscriptionPlanId;
  subscriptionExpiry?: string;
  /** Canonical plan expiry date (YYYY-MM-DD) written by admin actions. */
  planExpiry?: string;
  /** Canonical account lock state: 'active' | 'trial' | 'suspended' | 'expired'. */
  accountStatus?: string;
  isLocked?: boolean;
  onboardingProgress?: number; // percentage
  logoUrl?: string;
  storeTagline?: string;
  storeDescription?: string;
  whatsappNumber?: string;
  facebookUrl?: string;
  instagramUrl?: string;
  tiktokUrl?: string;
  // Pickup / store address for courier delivery. Persisted under pickupAddress
  // and mirrored to pickup_address / store_address for backend compatibility.
  pickupAddress?: string;
  pickup_address?: string;
  storeAddress?: string;
  store_address?: string;
  address?: string;
  totalSalesBDT?: number;
  /**
   * The merchant's own city / district.
   *
   * This is the anchor for the checkout's delivery-zone validation: when the
   * customer picks this city, "Inside City" is allowed and "Outside City" is
   * blocked; when they pick any other district, "Outside City" is forced and
   * the cheaper "Inside City" option is blocked so the delivery fee cannot be
   * cheated.
   */
  baseCity?: string;
  /** snake_case mirror of {@link baseCity} used by the database row. */
  base_city?: string;
  activeThemeId?: string;
  themeConfig?: any;
  /**
   * snake_case spelling of {@link themeConfig} used by MongoDB / Supabase
   * (`stores.theme_config`). The API canonicalises BOTH keys on read, and the
   * theme editor writes both on publish, so either spelling may appear on a
   * hydrated profile.
   */
  theme_config?: any;
  heroTitle?: string;
  heroSubtitle?: string;
  heroImage?: string;
  heroImages?: string[];
  /** Merchant-managed hero background photos, auto-rotated by the storefront. */
  heroBackgrounds?: string[];
  announcementText?: string;
  shippingConfig?: {
    type: 'flat' | 'free' | 'advance';
    fee: number;
  };
  /**
   * Checkout page options, edited in Settings -> Checkout.
   * Persisted on the store record as `checkoutConfig`.
   */
  checkoutConfig?: {
    /** Notice shown at the top of the customer checkout page. */
    announcement?: string;
    /** Orders below this value (BDT) are blocked. 0 / empty disables the rule. */
    minOrderAmount?: number | null;
    /** Allow checkout without creating an account. */
    guestCheckout?: boolean;
    /** Make the phone number field mandatory. */
    requirePhone?: boolean;
    /** Optional custom field labels rendered on the checkout form. */
    customField1?: string;
    customField2?: string;
  };
  /**
   * Gift options, edited in Settings -> Gift options.
   * Persisted on the store record as `giftOptions`.
   */
  giftOptions?: {
    /** Offer gift wrapping as a checkout add-on. */
    enableGiftPackaging?: boolean;
    /** Extra charge (BDT) for gift wrapping. `null` means free. */
    giftPackagingFee?: number | null;
    /** Let the customer attach a personalised gift card message. */
    allowGiftCardMessage?: boolean;
    /** Omit the price from the invoice packed with the parcel. */
    hideInvoicePriceTag?: boolean;
    // ── Legacy spellings ──
    // Accepted on read for records saved before the rename. The API always
    // responds with the canonical names above.
    /** @deprecated Use `allowGiftCardMessage`. */
    allowGiftMessage?: boolean;
    /** @deprecated Use `hideInvoicePriceTag`. */
    hideInvoicePrice?: boolean;
  };
  /**
   * @deprecated Legacy storage key for {@link giftOptions}. Still read by the
   * API so merchants who saved settings before the rename keep them.
   */
  giftConfig?: MerchantProfile['giftOptions'];
  /**
   * API integrations, edited in Settings -> API.
   * Persisted on the store record as `integrationsConfig`.
   *
   * Every `*Key` / `*Token` / `*Secret` field below is write-only: the API
   * accepts them on save but returns a `'••'` placeholder instead of the value.
   */
  integrationsConfig?: {
    // Courier
    courierProvider?: string;
    courierApiKey?: string;
    courierSecretToken?: string;
    // Meta / Facebook tracking
    fbPixelId?: string;
    fbCapiToken?: string;
    /**
     * Facebook Page ID for the storefront Messenger chat widget.
     *
     * Public (not a secret): the same numeric ID is embedded in the widget
     * snippet on the live storefront, so it is returned unredacted on read.
     * When empty the widget is simply not rendered.
     */
    facebookPageId?: string;
    // Google Analytics 4
    ga4MeasurementId?: string;
    ga4ApiSecret?: string;
    // SMS gateway
    smsApiKey?: string;
    smsSenderId?: string;
    // Webhooks
    orderWebhookUrl?: string;
    webhookSecret?: string;
  };
  /**
   * Tax settings, edited in Settings -> Tax.
   * Persisted on the store record as `taxConfig`.
   */
  taxConfig?: {
    /** Business VAT / TIN registration number shown on tax documents. */
    vatRegistrationNumber?: string;
    /** Standard VAT percentage applied to orders (0-100). */
    standardTaxRate?: number;
    /** Listed prices already include VAT (true) or VAT is added on top. */
    isTaxInclusive?: boolean;
    /** Also charge VAT on delivery/shipping fees. */
    applyTaxOnShipping?: boolean;
    /** Show the Net + VAT = Total breakdown on checkout and receipts. */
    showTaxBreakdown?: boolean;
    // ── Legacy spellings ──
    // Accepted on read for records saved before the rename. The API always
    // responds with the canonical names above.
    /** @deprecated Use `vatRegistrationNumber`. */
    vatNumber?: string;
    /** @deprecated Use `standardTaxRate`. */
    defaultTaxRate?: number;
    /** @deprecated Use `isTaxInclusive`. */
    includeTaxInPrices?: boolean;
    /** @deprecated Use `applyTaxOnShipping`. */
    applyTaxToDelivery?: boolean;
  };
  /**
   * Inventory & order properties, edited in Settings -> Orders and products
   * properties. Persisted on the store record as `inventoryConfig`.
   */
  inventoryConfig?: {
    /** Hide products with zero stock from the storefront catalog. */
    hideOutOfStock?: boolean;
    /** Allow ordering out-of-stock products as a pre-order. */
    allowPreOrder?: boolean;
    /** Stock level at or below which the merchant is warned. */
    lowStockThreshold?: number | null;
    /** Minimum quantity per product at checkout. `null` means no minimum. */
    minOrderQty?: number | null;
    /** Maximum quantity allowed per order. `null` means no maximum. */
    maxOrderQty?: number | null;
    /** Hours before an unpaid order is auto-cancelled. `null` disables. */
    unpaidAutoCancelHours?: number | null;
    /** Prefix prepended to auto-generated product SKUs. */
    skuPrefix?: string;
    /** Show AI 'frequently bought together' recommendations. */
    enableAiRecommendations?: boolean;
  };
  /**
   * Invoice branding & numbering, edited in Settings -> Invoices.
   * Persisted on the store record as `invoiceConfig`.
   */
  invoiceConfig?: {
    /** Print the store logo at the top of the invoice. */
    showLogo?: boolean;
    /** Header text / title printed on the invoice. */
    title?: string;
    /** Prefix prepended to generated invoice numbers. */
    prefix?: string;
    /** Business VAT / Tax registration number shown on the invoice. */
    vatRegistrationNumber?: string;
    /** Footer note, typically the return policy and support contact. */
    footerNote?: string;
    /** Paper format used when printing. */
    printFormat?: 'Standard A4 / PDF' | '3-Inch Thermal Receipt Printer (POS)';
  };
  /**
   * NBR VAT & E-Invoicing integration, edited in Settings -> NBR.
   * Persisted on the store record as `nbrConfig`. `apiSecret` is write-only:
   * the API returns a redacted placeholder rather than the stored value.
   */
  nbrConfig?: {
    /** 9 or 13 digit Business Identification Number. */
    binNumber?: string;
    /** Automatically generate Mushak 6.3 e-invoices for each order. */
    autoGenerateMushak?: boolean;
    /** NBR API secret — never returned by the API once saved. */
    apiSecret?: string;
    /** Print the BIN on the customer receipt. */
    showBinOnReceipt?: boolean;
  };
  paymentMethods?: {
    cod: boolean;
    bkash: boolean;
    cards: boolean;
  };
  tracking?: {
    fbPixelId?: string;
    tiktokPixelId?: string;
    ga4Id?: string;
  };
  unlockedThemeIds?: string[];
}

export interface TicketMessage {
  id: string;
  sender: 'merchant' | 'admin';
  message: string;
  timestamp: string;
}

export interface SupportTicket {
  id: string;
  storeName: string;
  merchantEmail: string;
  subject: string;
  category: 'Billing' | 'Technical' | 'General' | 'Account';
  priority: 'Low' | 'Medium' | 'High';
  status: 'Open' | 'In Progress' | 'Resolved';
  createdAt: string;
  messages: TicketMessage[];
}

export interface AdminTeamMember {
  id: string;
  fullName: string;
  email: string;
  role: 'Super Admin' | 'Support Lead' | 'Finance Admin' | 'Marketing Admin';
  lastActive: string;
  status: 'Active' | 'Inactive';
}

export interface AdminRolePermission {
  role: string;
  allowedTabs: string[]; // List of tab IDs like 'analytics', 'gateways', etc.
}

export interface PlatformAddon {
  id: string;
  name: string;
  category: 'Marketing' | 'Logistics' | 'Communication' | 'Domain' | 'General';
  pricingType: 'Free' | 'One-time Fee' | 'Monthly Recurring';
  price: number;
  description: string;
  icon: string;
  isPublished: boolean;
}

export interface BroadcastMessage {
  id: string;
  timestamp: string;
  audience: 'All Merchants' | 'Free Trial Users' | 'Paid Subscriptions';
  subject: string;
  type: 'In-App Announcement' | 'Email Alert' | 'Both';
  body: string;
  message?: string;
  /** Optional target URL a merchant can open from the notification bell. */
  actionUrl?: string;
  status: 'Delivered' | 'Pending' | 'Failed';
}

export interface PlatformAutomationSettings {
  subscriptionExpiryWarning: boolean;
  welcomeEmail: boolean;
  paymentApprovalAlert: boolean;
  merchantSuspensionAlert: boolean;
}

export interface AuditLog {
  id: string;
  timestamp: string;
  adminUser: string;
  action: string;
  targetEntity: string;
  ipAddress: string;
  severity: 'Info' | 'Warning' | 'Critical';
}

export interface PlatformSecuritySettings {
  force2FAForMerchants: boolean;
  adminSessionTimeout: number; // minutes
  ipWhitelistingEnabled: boolean;
  maxLoginAttempts: number;
}

export interface PlatformTheme {
  id: string;
  name: string;
  category: string;
  price: number;
  isFree: boolean;
  previewUrl: string;
  thumbnailUrl: string;
  status: 'Active' | 'Hidden';
  /**
   * Storefront layout this theme renders. Optional — when omitted the layout is
   * derived from the category/name (see src/lib/themeRegistry.ts).
   */
  layout?: 'classic' | 'supermarket' | 'fashion';
}

export interface ThemeConfig {
  id: string;
  name: string;
  primaryColor: string;
  secondaryColor: string;
  bannerTypography: string;
  headerLayout: 'minimal' | 'modern' | 'centered';
  productCardStyle: 'card' | 'flat' | 'elevated';
  template: 'minimal' | 'modern' | 'fashion' | 'corporate';
  logoImageUrl?: string;
}

export type SubscriptionPlanId = 'free_trial' | 'rise' | 'growth' | (string & {});

/** Billing term the merchant is quoting/buying. Drives price AND granted days. */
export type BillingCycle = 'monthly' | 'yearly';

/**
 * Machine-readable capability flags — the REAL tiering.
 *
 * `features: string[]` is prose the admin typed for display only; nothing gates
 * on it. These flags are what the Super Admin configurator and the entitlement
 * checks read, so a merchant can compare tiers without parsing English bullet
 * points.
 *
 * The set is deliberately fine-grained rather than a few coarse buckets, because
 * the published ladder differentiates inside a bucket: Growth gets Meta Pixel +
 * GA4 tracking and an AI caption writer, while only Pro/Enterprise get the full
 * AI suite, the CSS customizer and 24/7 VIP support. A single `aiTools` flag
 * could not express that, and every card ended up claiming the same bullets.
 */
export interface PlanFeatureFlags {
  /** Free platform subdomain, e.g. `yourstore.zidbdsaas.com`. Every tier gets one. */
  freeSubdomain: boolean;
  /** Bring-your-own `.com` domain. */
  customDomain: boolean;
  /** Premium theme library. Starter is limited to the standard themes. */
  premiumThemes: boolean;
  /** Full CSS / brand-colour customizer. */
  cssCustomizer: boolean;
  /** Basic courier integration (one-click order push). */
  courierApi: boolean;
  /** Live courier API ordering with automatic status sync. */
  courierAutoSync: boolean;
  /** Meta Pixel + TikTok conversion tracking. */
  metaPixels: boolean;
  /** Google Analytics 4. */
  googleAnalytics: boolean;
  /** AI social caption / product-description writer. */
  aiCaption: boolean;
  /** Full AI content generation suite. */
  aiContent: boolean;
  /** AI image cleanup / background remover. */
  removeBg: boolean;
  /** AI store copilot. */
  aiCopilot: boolean;
  /** WhatsApp abandoned-cart auto-recovery. */
  whatsappRecovery: boolean;
  /** Email support channel. */
  emailSupport: boolean;
  /** Business-hours phone support channel. */
  phoneSupport: boolean;
  /** 24/7 VIP phone + WhatsApp support. */
  prioritySupport: boolean;
}

export interface SubscriptionPlan {
  id: string;
  name: string;
  price: number;
  durationDays: number;
  badge: string;
  features: string[];
  isPopular?: boolean;
  isActive?: boolean;
  /**
   * Ascending sort position for the merchant-facing plan grid. Lower shows
   * first. Unset falls back to catalogue order, then price — see
   * `sortPlansByTier` in src/lib/planPricing.ts.
   */
  displayOrder?: number;
  /** Price for one 30-day term. Falls back to `price` when unset. */
  monthlyPrice?: number;
  /** Price for one 365-day term. Falls back to a discount off monthly × 12. */
  yearlyPrice?: number;
  /** Annual saving as a whole percent, used for the "Save N%" badge. */
  annualDiscountPercent?: number;
  /** Product cap for the tier. 0 (or absent) means unlimited. */
  maxProducts?: number;
  /** Per-tier capability flags; see `PlanFeatureFlags`. */
  featureFlags?: Partial<PlanFeatureFlags>;
}

export interface BankAccount {
  id: string;
  bankName: string;
  accountHolder: string;
  accountNumber: string;
  routingNumber: string;
  swiftCode: string;
  branchName: string;
  isVisibleAtCheckout: boolean;
  isPrimary: boolean;
}

export interface MobileBankingConfig {
  id: string;
  provider: 'bkash' | 'nagad' | 'rocket';
  displayName: string;
  accountType: 'Personal' | 'Agent' | 'Merchant';
  number: string;
  merchantApiKey?: string;
  qrCodeUrl?: string;
  isEnabled: boolean;
  chargePercentage: number;
  instructions: string;
  requireTrxId: boolean;
  canPayAdvanceCharge: boolean;
}

export interface CodConfig {
  isEnabled: boolean;
  insideDhakaFee: number | string;
  outsideDhakaFee: number | string;
  subDhakaFee: number | string;
  /**
   * The areas the MERCHANT decided count as Sub-Dhaka / Suburbs. Empty or
   * absent = the built-in default list applies. Matched alias-aware on the
   * checkout, so "Savar Sadar" still matches a saved "Savar".
   */
  subDhakaAreas?: string[];
  freeShippingThreshold: number | string;
  maxOrderLimit: number | string;
  requestAdvanceDeliveryCharge?: boolean;
  advanceDeliveryChargeAmount?: number | string;
  /**
   * The merchant's base city / district, used by the checkout to decide which
   * delivery zone ("Inside City" / "Outside City") a customer's city belongs
   * to. Empty means "not configured" — both zones then stay available.
   */
  baseCity?: string;
  notes: string;
}

export interface CourierService {
  id: 'steadfast' | 'pathao' | 'redx' | 'ecourier' | 'paperfly';
  name: string;
  logo: string;
  description: string;
  isConnected: boolean;
  /**
   * When true, parcel booking is simulated locally (test tracking IDs, no real
   * courier API call) so a merchant can try dispatch without live credentials.
   */
  sandboxMode?: boolean;
  coverage: string;
  avgDeliveryDays: string;
  apiCredentials: {
    apiKey?: string;
    secretKey?: string;
    storeId?: string;
    clientId?: string;
    clientSecret?: string;
    warehouseId?: string;
  };
  pickupAddress: string;
  autoSyncOrders: boolean;
}

export interface OrderItem {
  id: string;
  productName: string;
  variant: string;
  quantity: number;
  unitPriceBDT: number;
  image: string;
  /**
   * Multi-vendor marketplace fields.
   *
   * A marketplace cart can mix products from several merchants, so every line
   * records WHICH merchant owns it. `vendor_id` is the canonical stores.id
   * UUID of the selling store; `store_id` is kept beside it because the order
   * splitting logic and the legacy read path both key off `store_id`.
   */
  productId?: string;
  vendor_id?: string;
  store_id?: string;
  store_slug?: string;
  vendor_name?: string;
}

/**
 * Marketplace product — one public product as listed on the central
 * marketplace homepage, regardless of which merchant sells it.
 *
 * This is a `Product` plus the vendor identity the marketplace grid needs to
 * render a seller badge and link back to the selling storefront.
 */
export interface MarketplaceProduct extends Product {
  /** Canonical stores.id UUID of the selling merchant. */
  vendor_id: string;
  /** Merchant display name (falls back to the slug when the store has none). */
  vendor_name: string;
  /** Public storefront slug for the "Visit store" link. */
  vendor_slug: string;
  /** Permanent ZID-BD-XXXX store code, when known. */
  vendor_code?: string;
}

/**
 * A commission rule (persisted in MongoDB `commission_rates`).
 *
 * Rates are resolved most-specific-first at checkout: an active vendor override
 * beats an active category rule, which beats the active default rule
 * (`vendor_id` and `category` both null).
 */
export interface CommissionRate {
  id?: string;
  /** Vendor override (stores.id UUID). `null`/absent = applies to every vendor. */
  vendor_id?: string | null;
  vendor_name?: string;
  /** Category override. `null`/absent = every category. */
  category?: string | null;
  /** Platform fee percentage (0–100). */
  rate_percent: number;
  /** Optional flat fee (BDT) added to the percentage fee. */
  flat_fee_bdt?: number;
  /** True for the fallback rule used when nothing more specific matches. */
  is_default?: boolean;
  is_active?: boolean;
  notes?: string;
  created_at?: string;
  updated_at?: string;
}

/**
 * One merchant's disbursement for one child order (`vendor_payouts`).
 *
 * Created at checkout with status `pending`; a Super Admin records the actual
 * transfer (`processing` → `paid`, or `failed`) together with the reference.
 */
export interface VendorPayout {
  id?: string;
  master_order_id: string;
  master_order_number: string;
  /** The vendor's own child order (``orders.order_number``). */
  child_order_id: string;
  child_order_number: string;
  vendor_id: string;
  vendor_name?: string;
  store_slug?: string;
  /** Sum of the child order's line items. */
  gross_amount_bdt: number;
  /** Platform fee withheld (percentage fee + flat fee). */
  commission_bdt: number;
  commission_rate_percent: number;
  commission_flat_fee_bdt?: number;
  /** `gross_amount_bdt - commission_bdt` — what the merchant is owed. */
  net_payout_bdt: number;
  status: 'pending' | 'processing' | 'paid' | 'failed' | 'cancelled';
  /** bKash / Nagad / bank reference of the actual transfer. */
  payout_reference?: string;
  payout_method?: string;
  paid_at?: string;
  notes?: string;
  created_at?: string;
  updated_at?: string;
}

export interface Order {
  id: string;
  orderNumber: string;
  source?: 'Store' | 'Manual' | 'POS' | 'WhatsApp';
  /**
   * Explicit flag set by the "+ Create Order" flow and persisted to Mongo as
   * `is_manual` / `isManual`. The "Manual orders" tab relies on it; `source`
   * alone is not enough because older rows only carry the label.
   */
  isManual?: boolean;
  customerName: string;
  customerPhone: string;
  /**
   * The customer's location as ONE display string for legacy readers. New
   * orders fill it as "<cityArea>, <district>"; the two fields below are the
   * canonical, filterable values.
   */
  customerCity: string;
  /** District / জেলা (Dhaka, Chattogram, Khulna, …) — persisted as `district`. */
  district?: string;
  /** City / Area / Thana / এলাকা inside the district (Uttara, Mirpur, …). */
  cityArea?: string;
  deliveryZone: 'Inside City' | 'Outside City' | 'Sub-Area';
  address: string;
  platform?: 'Mobile web' | 'iOS App' | 'Android App' | 'Desktop Web' | 'POS';
  subtotalBDT?: number;
  deliveryCharge?: number;
  /** VAT percentage applied to this order. */
  taxRate?: number;
  /** VAT amount charged (inclusive or added on top, per store settings). */
  taxBDT?: number;
  /** Net amount before VAT, recorded for the printed breakdown. */
  netBeforeTaxBDT?: number;
  /** Whether the price already contained VAT. */
  taxInclusive?: boolean;
  /** Business VAT number captured at time of order. */
  vatNumber?: string;
  totalBDT: number;
  paymentMethod: 'bKash' | 'Nagad' | 'Rocket' | 'Bank Transfer' | 'COD';
  paymentStatus: 'Paid' | 'Partially paid' | 'Unpaid' | 'Voided' | 'Pending Verification';
  transactionId?: string;
  /** Sender's mobile number used for the mobile-banking transaction (bKash/Nagad/Rocket). */
  senderMobile?: string;
  fulfillmentStatus: 'Unfulfilled' | 'Assigned Courier' | 'In Transit' | 'Delivered' | 'Cancelled';
  status?: 'New' | 'Preparing' | 'Ready' | 'In delivery' | 'Completed' | 'Cancelled' | 'Processing reverse' | 'Partially Reversed' | 'Reversed';
  courierName?: string;
  trackingCode?: string;
  tags?: string[];
  createdAt: string;
  orderToken?: string;
  merchantId?: string;
  storeSlug?: string;
  storeId?: string;
  items: OrderItem[];

  // ── Multi-vendor marketplace ──────────────────────────────────────────────
  //
  // A marketplace checkout produces ONE master order that the shopper sees,
  // plus one child order per selling merchant so each vendor can be booked
  // with its own Pathao/Steadfast slip. The fields below exist on both sides:
  // a master carries `child_order_numbers`; a child carries `parent_order_id`
  // and its own commission. Ordinary single-vendor orders leave them unset.
  /** `master` for the shopper-facing order, `child` for a per-vendor split. */
  order_type?: 'master' | 'child' | 'standard' | string;
  /** Master order id (on a child order). */
  parent_order_id?: string;
  parent_order_number?: string;
  /** Child order ids / numbers (on a master order). */
  child_order_ids?: string[];
  child_order_numbers?: string[];
  /** Number of distinct merchants in this order. */
  vendor_count?: number;
  /** Canonical vendor/store UUID that owns a child order. */
  vendor_id?: string;
  vendor_name?: string;
  /** Platform commission charged on this order (child orders only). */
  commission_bdt?: number;
  commission_rate_percent?: number;
  /** `subtotalBDT - commission_bdt` — payable to the vendor. */
  vendor_net_payable_bdt?: number;
  /** Per-vendor courier slips, keyed by vendor, on the master order. */
  vendor_slips?: VendorSlip[];
}

/** One courier tracking slip generated for one vendor of a master order. */
export interface VendorSlip {
  vendor_id: string;
  vendor_name: string;
  child_order_id: string;
  child_order_number: string;
  courier_name: string;
  tracking_code: string;
  cod_amount_bdt: number;
}

export interface Customer {
  id: string;
  name: string;
  customerType: 'Individual' | 'Company';
  phone: string;
  email?: string;
  gender?: 'Male' | 'Female' | 'Other' | '';
  country: string;
  city: string;
  channel: 'Store' | 'Mobile App' | 'POS' | 'WhatsApp';
  totalOrders: number;
  loyaltyPoints: number;
  totalSpentBDT: number;
  walletBalanceBDT: number;
  status: 'Active' | 'Banned';
  dob?: string;
  group?: 'VIP' | 'Regular' | 'New' | 'Wholesale';
  joinedDate?: string;
}

export interface DiscountCoupon {
  id: string;
  code: string;
  discountType: 'Percentage' | 'Fixed BDT' | 'Free Shipping' | 'Free Cash on Delivery';
  value: number;
  minOrderBDT: number;
  usageCount: number;
  status: 'Active' | 'Expired';
  expiresAt: string;
}

export interface InvoiceRecord {
  id: string;
  invoiceNumber: string;
  date: string;
  planName: string;
  amountUSD: number;
  amountBDT: number;
  paymentMethod: string;
  status: 'Paid' | 'Pending Approval' | 'Unpaid';
  pdfUrl?: string;
}

export interface SubscriptionRequest {
  id: string;
  storeName: string;
  email: string;
  planId: string;
  planName: string;
  amountBDT: number;
  paymentMethod: string;
  transactionId: string;
  requestedAt: string;
  status: 'pending' | 'approved' | 'rejected';
  /** Term the merchant actually paid for. Optional for legacy rows. */
  billingCycle?: BillingCycle;
  /**
   * Days to grant on approval. Recorded at purchase time because approving a
   * yearly purchase of a plan whose id still encodes the legacy 90-day term
   * would otherwise grant 90 days.
   */
  durationDays?: number;
}

export interface AdminCustomGateway {
  id: string;
  name: string;
  details: string;
  logoUrl?: string;
  qrCodeUrl?: string;
  isActive: boolean;
}

export interface AdminPaymentGatewayConfig {
  bkashNumber: string;
  bkashType: string;
  bkashActive: boolean;
  nagadNumber: string;
  nagadType: string;
  nagadActive: boolean;
  rocketNumber: string;
  rocketType: string;
  rocketActive: boolean;
  bankName: string;
  accountName: string;
  accountNumber: string;
  branchName: string;
  routingNumber: string;
  bankActive: boolean;
  qrTitle: string;
  qrAccountName: string;
  qrImageUrl: string;
  qrActive: boolean;
  customGateways: AdminCustomGateway[];
  instructions: string;
  enableManualVerification?: boolean;
  /* ── Super Admin CENTRAL COURIER API (marketplace fulfilment) ──────────
   * These are the PLATFORM's courier credentials, NOT a merchant's. They are
   * what `/api/admin/marketplace-courier` reads (falling back to env vars)
   * when it books a marketplace child order after "Confirm Order".*/
  centralCourier?: {
    /** API key / client id for the chosen courier. */
    apiKey?: string;
    /** API secret (Steadfast / RedX / Paperfly) or client secret (Pathao). */
    apiSecret?: string;
    /** Pathao only: numeric store id issued by the courier dashboard. */
    storeId?: string;
    /** Name shown to merchants in the fulfilment modal ('Steadfast', …). */
    courierName?: string;
    /** One of the supported central providers. */
    provider?: 'steadfast' | 'pathao' | 'redx' | 'paperfly';
    /** Notification email for automated payment alerts. */
    notificationEmail?: string;
    /**
     * Optional human label shown in Admin Alert Telegram headers
     * (`🛡️ Admin Alert · <label>`). Falls back to the `ADMIN_ALERT_LABEL` env
     * var, then the literal `Admin`.
     */
    adminAlertLabel?: string;
    /** Telegram bot token (from @BotFather) for instant payment alerts. */
    telegramBotToken?: string;
    /** Telegram chat id (the Super Admin's personal chat / group id). */
    telegramChatId?: string;
    /** Turn central booking on/off without deleting the credentials. */
    enabled?: boolean;
  };
}

export interface PaymentGatewayConfig {
  gateway: 'SSLCommerz' | 'Shurjopay';
  storeId: string;
  storePassword?: string;
  isEnabled: boolean;
}

export interface PlatformSettings {
  siteTitle: string;
  logoUrl: string;
  faviconUrl: string;
  supportPhone: string;
  supportEmail: string;
  supportAddress: string;
  currencySymbol: string;
  taxRate: number;
  facebookUrl: string;
  whatsappNumber: string;
  termsUrl: string;
  privacyUrl: string;
  /**
   * Merchant guidelines shown in the dashboard sidebar's "Platform Rules &
   * Terms" modal. Authored by the Super Admin in Platform Configuration →
   * Trial & Legal, and read by every merchant — so it is deliberately EMPTY by
   * default: the modal shows a placeholder notice rather than inventing legal
   * copy that the platform operator never agreed to.
   */
  platformRules: string;
  globalTrialDays: number;
  aiContentProOnly: boolean;
  aiWhatsAppMarketingProOnly: boolean;
  aiBgRemoverProOnly: boolean;
}

export interface PlatformAnnouncement {
  id: string;
  message: string;
  isActive: boolean;
  type: 'Info' | 'Critical Alert' | 'Success Announcement' | 'System Maintenance';
  targetAudience: 'All Merchants' | 'Free Trial Users Only' | 'Subscribed Merchants Only';
  ctaText?: string;
  ctaUrl?: string;
  createdAt: string;
}

export interface SubscriptionPlanConfig extends SubscriptionPlan {}

export interface ThemePurchaseRequest {
  id: string;
  storeName: string;
  email: string;
  themeId: string;
  themeName: string;
  amountBDT: number;
  paymentMethod: 'bKash' | 'Nagad' | 'Bank Transfer' | string;
  transactionId: string;
  requestedAt: string;
  status: 'pending_approval' | 'approved' | 'rejected';
  storeId?: string; // Merchant Store ID
}

export interface PreorderCampaign {
  id: string;
  name: string;
  productId: string;
  productTitle: string;
  discountPercentage: number;
  advanceDepositPercentage: number;
  targetEndDate: string;
  status: 'Active' | 'Draft' | 'Ended';
}

export interface GlobalCustomField {
  id: string;
  name: string;
  nameBn: string;
  type: 'Text' | 'Dropdown' | 'Checkbox';
  appliesTo: string;
  required: boolean;
}

export interface VariantOptionPreset {
  id: string;
  title: string;
  values: string[];
  type: 'Pill Buttons' | 'Color Swatches' | 'Dropdown List';
}

