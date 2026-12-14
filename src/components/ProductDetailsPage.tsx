import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  Check,
  ChevronLeft,
  ChevronRight,
  Heart,
  Minus,
  Package,
  Plus,
  ShieldCheck,
  ShoppingBag,
  Star,
  Store,
  Tag,
  Truck,
  Zap,
} from 'lucide-react';
import SafeImage from './SafeImage';
import { getAllProductImages, toRenderableImageUrl } from '../utils/imageFallback';
import { discountLabel, resolveProductPricing } from '../utils/productPricing';
import { resolveProductDeliveryRates, toFee } from '../utils/deliveryCharges';
import { loadShippingConfig } from '../lib/logisticsApi';
import { buildProductShareUrl, shareToFacebook, shareToTwitter, copyToClipboard } from '../utils/shareProduct';

export interface ProductDetailsThemeTokens {
  bg?: string;
  surface: string;
  surfaceHover?: string;
  ink: string;
  inkMuted: string;
  inkSubtle: string;
  line: string;
  brand: string;
  brandTint?: string;
  accent?: string;
  success: string;
  danger: string;
  well: string;
  warningFg?: string;
}

export interface ProductDetailsPageProps {
  product: any;
  allProducts?: any[];
  lang?: 'en' | 'bn';
  mode: 'marketplace' | 'storefront';
  themeVariant?: 'marketplace' | 'storefront-dark' | 'storefront-light';
  theme?: ProductDetailsThemeTokens;
  storeName?: string;
  storeSlug?: string;
  storeDeliveryFees?: {
    inside?: number | null;
    sub?: number | null;
    outside?: number | null;
  } | null;
  minOrderQty?: number;
  maxOrderQty?: number;
  allowPreOrder?: boolean;
  isWishlisted?: boolean;
  onToggleWishlist?: (product: any) => void;
  onBack: () => void;
  onAddToCart: (productWithSelection: any, variantLabel: string, quantity: number) => void;
  onBuyNow: (productWithSelection: any, variantLabel: string, quantity: number) => void;
  onSelectProduct: (product: any) => void;
  onVisitVendor?: (slug: string) => void;
  renderReviews?: React.ReactNode;
}

const DEFAULT_DARK_TOKENS: ProductDetailsThemeTokens = {
  bg: '#020617',
  surface: '#0f172a',
  surfaceHover: '#1e293b',
  ink: '#f8fafc',
  inkMuted: '#cbd5e1',
  inkSubtle: '#64748b',
  line: '#1e293b',
  brand: '#f59e0b',
  brandTint: 'rgba(245, 158, 11, 0.14)',
  accent: '#fbbf24',
  success: '#34d399',
  danger: '#fb7185',
  well: '#020617',
  warningFg: '#fbbf24',
};

const DEFAULT_LIGHT_TOKENS: ProductDetailsThemeTokens = {
  bg: '#f8fafc',
  surface: '#ffffff',
  surfaceHover: '#f1f5f9',
  ink: '#0f172a',
  inkMuted: '#475569',
  inkSubtle: '#94a3b8',
  line: '#e2e8f0',
  brand: '#0f172a',
  brandTint: '#f1f5f9',
  accent: '#d97706',
  success: '#059669',
  danger: '#e11d48',
  well: '#f8fafc',
  warningFg: '#b45309',
};

const COLOR_SWATCH_MAP: Record<string, string> = {
  white: '#ffffff',
  ivory: '#fffff0',
  cream: '#fef3c7',
  beige: '#e5d3b3',
  khaki: '#c3b091',
  silver: '#cbd5e1',
  grey: '#6b7280',
  gray: '#6b7280',
  charcoal: '#374151',
  black: '#111827',
  blue: '#2563eb',
  sky: '#38bdf8',
  'sky blue': '#38bdf8',
  cyan: '#06b6d4',
  navy: '#1e3a8a',
  'navy blue': '#1e3a8a',
  indigo: '#4f46e5',
  emerald: '#10b981',
  green: '#16a34a',
  mint: '#6ee7b7',
  olive: '#65a30d',
  teal: '#14b8a6',
  turquoise: '#2dd4bf',
  red: '#dc2626',
  crimson: '#be123c',
  maroon: '#881337',
  burgundy: '#7f1d1d',
  coral: '#fb7185',
  pink: '#ec4899',
  magenta: '#d946ef',
  lavender: '#c084fc',
  purple: '#9333ea',
  violet: '#7c3aed',
  orange: '#f97316',
  peach: '#fdba74',
  yellow: '#eab308',
  gold: '#d4af37',
  golden: '#d4af37',
  brown: '#78350f',
};

interface ParsedVariant {
  id: string;
  rawName: string;
  groupName: string;
  label: string;
  colorHex: string | null;
  priceBDT: number;
  stock: number | null;
  sku: string;
  image: string;
}

function resolveColorHex(label: string): string | null {
  const clean = label.trim().toLowerCase();
  if (!clean) return null;
  if (COLOR_SWATCH_MAP[clean]) return COLOR_SWATCH_MAP[clean];
  for (const [name, hex] of Object.entries(COLOR_SWATCH_MAP)) {
    if (clean.includes(name)) return hex;
  }
  return null;
}

function parseProductVariants(product: any): ParsedVariant[] {
  const rawList: any[] = (() => {
    const v = product?.variants;
    if (Array.isArray(v)) return v;
    if (typeof v === 'string' && v.trim().startsWith('[')) {
      try {
        const parsed = JSON.parse(v);
        return Array.isArray(parsed) ? parsed : [];
      } catch {
        return [];
      }
    }
    return [];
  })();

  const colorMapRaw = product?.colorImages ?? product?.color_images;
  const colorMap: Record<string, string> =
    colorMapRaw && typeof colorMapRaw === 'object' && !Array.isArray(colorMapRaw)
      ? colorMapRaw
      : {};

  const lookupColorImage = (label: string, rawName: string): string => {
    const candidates = [
      colorMap[rawName],
      colorMap[label],
      colorMap[label.toLowerCase()],
      Object.entries(colorMap).find(([k]) => k.trim().toLowerCase() === label.trim().toLowerCase())?.[1],
    ];
    for (const c of candidates) {
      const url = toRenderableImageUrl(c);
      if (url) return url;
    }
    return '';
  };

  if (rawList.length > 0) {
    return rawList
      .map((v: any, idx: number) => {
        const rawName = String(v?.name ?? v?.title ?? v?.label ?? `Option ${idx + 1}`).trim();
        const colonIdx = rawName.indexOf(':');
        const groupName = colonIdx > 0 ? rawName.slice(0, colonIdx).trim() : 'Variant';
        const label = colonIdx > 0 ? rawName.slice(colonIdx + 1).trim() : rawName;
        const explicitImg = toRenderableImageUrl(v?.image ?? v?.imageUrl ?? v?.image_url ?? '');
        const mappedImg = explicitImg || lookupColorImage(label, rawName);
        const rawPrice = Number(v?.priceBDT ?? v?.price ?? 0);
        const rawStock = v?.stock !== undefined && v?.stock !== null ? Number(v.stock) : null;
        return {
          id: String(v?.id || `var-${idx}`),
          rawName,
          groupName,
          label: label || rawName,
          colorHex: resolveColorHex(label),
          priceBDT: Number.isFinite(rawPrice) && rawPrice > 0 ? rawPrice : 0,
          stock: rawStock !== null && Number.isFinite(rawStock) ? rawStock : null,
          sku: String(v?.sku || '').trim(),
          image: mappedImg,
        };
      })
      .filter((v) => v.label.length > 0);
  }

  // Fallback: if no `variants[]` array exists, build selectable color options
  // from `colorImages` keys so uploaded color swatches are still selectable.
  const colorKeys = Object.keys(colorMap).filter((k) => k.trim().length > 0);
  if (colorKeys.length > 0) {
    return colorKeys.map((key, idx) => ({
      id: `color-${idx}`,
      rawName: `Color: ${key}`,
      groupName: 'Color',
      label: key.trim(),
      colorHex: resolveColorHex(key),
      priceBDT: 0,
      stock: null,
      sku: '',
      image: toRenderableImageUrl(colorMap[key]),
    }));
  }

  return [];
}

const formatBdt = (value: number) => `৳${Math.round(Number(value) || 0).toLocaleString('en-US')}`;

export const ProductDetailsPage: React.FC<ProductDetailsPageProps> = ({
  product,
  allProducts = [],
  lang = 'en',
  mode,
  themeVariant = 'marketplace',
  theme,
  storeName,
  storeSlug,
  storeDeliveryFees,
  minOrderQty = 1,
  maxOrderQty = 0,
  allowPreOrder = false,
  isWishlisted = false,
  onToggleWishlist,
  onBack,
  onAddToCart,
  onBuyNow,
  onSelectProduct,
  onVisitVendor,
  renderReviews,
}) => {
  const isBn = lang === 'bn';
  const palette: ProductDetailsThemeTokens = theme
    ? theme
    : themeVariant === 'storefront-dark'
    ? DEFAULT_DARK_TOKENS
    : DEFAULT_LIGHT_TOKENS;

  const isDarkSurface = themeVariant === 'storefront-dark' || (palette.surface || '').toLowerCase().startsWith('#1') || (palette.surface || '').toLowerCase().startsWith('#0');

  const p = product as any;
  const title = isBn && p.titleBn ? String(p.titleBn) : String(p.title || p.name || 'Product');
  const subtitleBn = !isBn && p.titleBn && p.titleBn !== title ? String(p.titleBn) : '';

  const allImages = useMemo(() => getAllProductImages(product), [product]);
  const variants = useMemo(() => parseProductVariants(product), [product]);

  const [selectedImage, setSelectedImage] = useState<string>(() => allImages[0] || '');
  const [selectedVariantIdx, setSelectedVariantIdx] = useState<number>(0);
  const [quantity, setQuantity] = useState<number>(Math.max(1, minOrderQty));
  const [shareCopied, setShareCopied] = useState(false);
  const [fetchedVendorFees, setFetchedVendorFees] = useState<{
    inside: number | null;
    sub: number | null;
    outside: number | null;
  } | null>(null);
  const [storefrontReviews, setStorefrontReviews] = useState<any[]>([]);

  // Reset selections when switching products (e.g. clicking a Related Product).
  useEffect(() => {
    const firstVariantImg = variants[0]?.image;
    setSelectedVariantIdx(0);
    setSelectedImage(firstVariantImg || allImages[0] || '');
    setQuantity(Math.max(1, minOrderQty));
    if (typeof window !== 'undefined') {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }, [p.id, minOrderQty, allImages, variants]);

  const activeVariant = variants[selectedVariantIdx] || null;

  // Resolve vendor delivery rates in Marketplace if the product doesn't have
  // explicit per-product rates or pre-attached `vendor_delivery_fees`.
  useEffect(() => {
    if (mode !== 'marketplace') return;
    const own = resolveProductDeliveryRates(p);
    const attached = p.vendor_delivery_fees;
    const hasOwn = own.insideFee !== null && own.outsideFee !== null;
    const hasAttached =
      attached && (toFee(attached.inside) !== null || toFee(attached.outside) !== null);
    if (hasOwn || hasAttached) {
      setFetchedVendorFees(null);
      return;
    }
    const vendorRef = String(p.vendor_slug || p.store_slug || p.vendor_id || '').trim();
    if (!vendorRef) return;
    let cancelled = false;
    loadShippingConfig(vendorRef)
      .then((cfg) => {
        if (cancelled || !cfg) return;
        setFetchedVendorFees({
          inside: cfg.insideDhakaFee ?? null,
          sub: cfg.subDhakaFee ?? null,
          outside: cfg.outsideDhakaFee ?? null,
        });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [mode, p]);

  // Fetch product reviews when no custom `renderReviews` slot was passed (storefront mode).
  useEffect(() => {
    if (renderReviews !== undefined) return;
    const prodId = String(p.id || '').trim();
    if (!prodId) return;
    let cancelled = false;
    const slugRef = String(storeSlug || p.vendor_slug || p.store_slug || '').trim();
    const params = new URLSearchParams({ product_id: prodId });
    if (slugRef) params.set('store_slug', slugRef);
    fetch(`/api/reviews?${params.toString()}`)
      .then((r) => (r.ok ? r.json() : []))
      .then((rows) => {
        if (!cancelled && Array.isArray(rows)) setStorefrontReviews(rows);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [p.id, p.store_slug, p.vendor_slug, storeSlug, renderReviews]);

  const effectiveUnitPrice =
    activeVariant && activeVariant.priceBDT > 0
      ? activeVariant.priceBDT
      : Number(p.priceBDT ?? p.price ?? 0) || 0;

  const pricing = resolveProductPricing({
    priceBDT: effectiveUnitPrice,
    compareAtPriceBDT: p.compareAtPriceBDT,
    compare_at_price: p.compare_at_price,
    discountPriceBDT: p.discountPriceBDT,
    discount_price: p.discount_price,
    discount: p.discount,
  });

  // Stock calculation: only mark sold out when the product itself is out of stock
  // (unless pre-order is enabled). Newly generated variants in SingleProductForm
  // default to `stock: 0`, so we don't block purchase if product stock > 0.
  const baseStock = p.stock !== undefined && p.stock !== null
    ? Number(p.stock)
    : p.stock_quantity !== undefined && p.stock_quantity !== null
    ? Number(p.stock_quantity)
    : 99;
  const anyVariantHasStock = variants.some((v) => v.stock !== null && v.stock > 0);
  const effectiveStock =
    activeVariant && activeVariant.stock !== null && anyVariantHasStock
      ? activeVariant.stock
      : baseStock;
  const stockStatusStr = String(p.stock_status || '').toLowerCase();
  const isSoldOut =
    !allowPreOrder &&
    (stockStatusStr === 'out_of_stock' ||
      stockStatusStr === 'out of stock' ||
      effectiveStock <= 0);
  const isLowStock =
    !isSoldOut &&
    (stockStatusStr === 'low_stock' || (effectiveStock > 0 && effectiveStock <= 5));

  const maxAllowedQty = (() => {
    const merchantCap = maxOrderQty > 0 ? maxOrderQty : Number(p.maxOrderQuantity || 0);
    const stockCap = effectiveStock > 0 && !allowPreOrder ? effectiveStock : 999;
    if (merchantCap > 0) return Math.max(Math.max(1, minOrderQty), Math.min(merchantCap, stockCap));
    return Math.max(Math.max(1, minOrderQty), stockCap);
  })();

  const handleSelectVariant = (idx: number) => {
    setSelectedVariantIdx(idx);
    const chosen = variants[idx];
    if (chosen?.image) {
      setSelectedImage(chosen.image);
    }
  };

  const handleQtyDelta = (delta: number) => {
    const floor = Math.max(1, minOrderQty);
    setQuantity((prev) => Math.min(maxAllowedQty, Math.max(floor, prev + delta)));
  };

  const buildSelectedProductPayload = () => {
    const variantLabel = activeVariant ? activeVariant.rawName : 'Default';
    const chosenImg = activeVariant?.image || selectedImage || allImages[0] || p.image || '';
    return {
      product: {
        ...p,
        priceBDT: effectiveUnitPrice,
        image: chosenImg || p.image,
        imageUrl: chosenImg || p.imageUrl,
        image_url: chosenImg || p.image_url,
        sku: activeVariant?.sku || p.sku || '',
        variant: variantLabel,
      },
      variantLabel,
    };
  };

  // Delivery charges: product-level rates win, falling back to store/vendor fees.
  const deliveryInfo = useMemo(() => {
    const own = resolveProductDeliveryRates(p);
    const fallbackStore = storeDeliveryFees || p.vendor_delivery_fees || fetchedVendorFees || null;
    const storeInside = toFee(fallbackStore?.inside);
    const storeSub = toFee(fallbackStore?.sub);
    const storeOutside = toFee(fallbackStore?.outside);

    // Product rates take precedence; fall back to store rates when product has no custom delivery config.
    // `own.hasProductRates` being false does NOT mean the store rates should be ignored —
    // it only means the product didn't explicitly set its own fees. The store's COD config
    // (vendor_delivery_fees) is the correct fallback source.
    const insideFee = own.insideFee !== null ? own.insideFee : storeInside;
    const outsideFee = own.outsideFee !== null ? own.outsideFee : storeOutside;
    // For sub-zone: prefer product's sub fee, then store's sub fee, then fall back to inside fee.
    const subFee = own.subFee !== null ? own.subFee : (storeSub ?? insideFee);

    return {
      insideFee,
      subFee,
      outsideFee,
      insideLabel: own.insideLabel || (isBn ? 'শহরের ভেতরে (Inside City)' : 'Inside City'),
      subLabel: own.subLabel || (isBn ? 'সাব-ঢাকা (Sub-Dhaka)' : 'Sub-Dhaka'),
      outsideLabel: own.outsideLabel || (isBn ? 'শহরের বাইরে (Outside City)' : 'Outside City'),
      isPerProduct: own.hasProductRates,
      // Also expose the raw store fees so callers can check configured status.
      storeInsideFee: storeInside,
      storeSubFee: storeSub,
      storeOutsideFee: storeOutside,
    };
  }, [p, storeDeliveryFees, fetchedVendorFees, isBn]);

  const descEn = String(p.descriptionEn || p.description_en || p.description || '').trim();
  const descBn = String(p.descriptionBn || p.description_bn || '').trim();
  const customFields: Array<{ id?: string; name: string; value: string }> = useMemo(() => {
    const raw = Array.isArray(p.customFields)
      ? p.customFields
      : Array.isArray(p.custom_fields)
      ? p.custom_fields
      : [];
    return raw
      .map((f: any, idx: number) => ({
        id: String(f?.id || `cf-${idx}`),
        name: String(f?.fieldName ?? f?.name ?? '').trim(),
        value: String(f?.fieldValue ?? f?.value ?? '').trim(),
      }))
      .filter((f) => f.name && f.value);
  }, [p.customFields, p.custom_fields]);

  const activeSku = activeVariant?.sku || String(p.sku || '').trim();
  const variantGroupTitle = variants.length > 0
    ? (variants[0].groupName && variants[0].groupName !== 'Variant' ? variants[0].groupName : 'Variant / Color')
    : 'Variant / Color';

  // Related products: prioritize same category, then same vendor/store, up to 4 items.
  const relatedProducts = useMemo(() => {
    const currentId = String(p.id || '');
    const currentCat = String(p.category || '').trim().toLowerCase();
    const candidates = (Array.isArray(allProducts) ? allProducts : []).filter(
      (item) => item && String(item.id || '') !== currentId
    );
    const sameCat = candidates.filter(
      (item) => String(item.category || '').trim().toLowerCase() === currentCat && currentCat !== ''
    );
    const others = candidates.filter(
      (item) => String(item.category || '').trim().toLowerCase() !== currentCat || currentCat === ''
    );
    return [...sameCat, ...others].slice(0, 4);
  }, [allProducts, p.id, p.category]);

  const mainImageSrc = selectedImage || allImages[0] || p.image || '';
  const currentImgIdx = Math.max(0, allImages.indexOf(mainImageSrc));

  const tags: string[] = Array.isArray(p.category_tags) && p.category_tags.length
    ? p.category_tags
    : [p.category, p.subCategory || p.sub_category].filter(Boolean);

  return (
    <div
      data-testid="product-details-page"
      className="mx-auto w-full max-w-6xl px-3 py-5 sm:px-6 sm:py-8"
      style={{ color: palette.ink }}
    >
      {/* ── Breadcrumb & Back Navigation ── */}
      <nav
        aria-label="Breadcrumb"
        className="mb-5 flex flex-wrap items-center justify-between gap-3 border-b pb-3.5"
        style={{ borderColor: palette.line }}
      >
        <div className="flex min-w-0 items-center gap-2 text-xs">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-bold transition hover:opacity-85 cursor-pointer"
            style={{
              borderColor: palette.line,
              backgroundColor: palette.surface,
              color: palette.ink,
            }}
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>
              {mode === 'marketplace'
                ? isBn ? 'মার্কেটপ্লেসে ফিরুন' : 'Back to Marketplace'
                : isBn ? 'স্টোরে ফিরুন' : `Back to ${storeName || 'Store'}`}
            </span>
          </button>
          <span className="hidden sm:inline" style={{ color: palette.inkSubtle }}>/</span>
          {p.category && (
            <>
              <span className="hidden truncate font-semibold sm:inline" style={{ color: palette.inkMuted }}>
                {p.category}
              </span>
              <span className="hidden sm:inline" style={{ color: palette.inkSubtle }}>/</span>
            </>
          )}
          <span className="hidden truncate font-bold md:inline" style={{ color: palette.ink }}>
            {title}
          </span>
        </div>

        {activeSku && (
          <span
            className="rounded-lg border px-2.5 py-1 font-mono text-[11px] font-semibold"
            style={{ borderColor: palette.line, backgroundColor: palette.surface, color: palette.inkMuted }}
          >
            SKU: {activeSku}
          </span>
        )}
      </nav>

      {/* ── Share product link (copy / Facebook / YouTube / X) ── */}
      <div className="mb-5 flex flex-wrap items-center gap-2">
        <span
          className="rounded-lg border px-2.5 py-1 text-[11px] font-bold uppercase tracking-wide"
          style={{ borderColor: palette.line, backgroundColor: palette.surface, color: palette.inkSubtle }}
        >
          Share this product
        </span>
        <div
          className="flex min-w-0 flex-1 items-center gap-2 rounded-lg border px-2.5 py-1"
          style={{ borderColor: palette.line, backgroundColor: palette.surface }}
        >
          <span className="min-w-0 flex-1 truncate font-mono text-[11px]" style={{ color: palette.inkMuted }}>
            {buildProductShareUrl(String(p.id || ''))}
          </span>
        </div>
        <button
          type="button"
          onClick={async () => {
            const ok = await copyToClipboard(buildProductShareUrl(String(p.id || '')));
            if (ok) {
              setShareCopied(true);
              window.setTimeout(() => setShareCopied(false), 2000);
            }
          }}
          className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-[11px] font-bold transition hover:opacity-85 cursor-pointer"
          style={{
            borderColor: palette.brand,
            backgroundColor: shareCopied ? palette.success : palette.brandTint || palette.surface,
            color: shareCopied ? '#ffffff' : palette.brand,
          }}
        >
          <Check className="h-3 w-3" style={{ visibility: shareCopied ? 'visible' : 'hidden' }} />
          <span>{shareCopied ? (isBn ? 'কপি হয়েছে!' : 'Copied!') : isBn ? 'লিংক কপি করুন' : 'Copy Link'}</span>
        </button>
        <button
          type="button"
          onClick={() => shareToFacebook(buildProductShareUrl(String(p.id || '')))}
          className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-[11px] font-bold transition hover:opacity-85 cursor-pointer"
          style={{ borderColor: palette.line, backgroundColor: palette.surface, color: palette.ink }}
          title="Share to Facebook"
        >
          Facebook
        </button>
        <button
          type="button"
          onClick={() => shareToTwitter(buildProductShareUrl(String(p.id || '')), `Check out ${title}!`)}
          className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-[11px] font-bold transition hover:opacity-85 cursor-pointer"
          style={{ borderColor: palette.line, backgroundColor: palette.surface, color: palette.ink }}
          title="Share on X (Twitter)"
        >
          X / Twitter
        </button>
        <button
          type="button"
          onClick={() => window.open('https://www.youtube.com/', '_blank')}
          className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-[11px] font-bold transition hover:opacity-85 cursor-pointer"
          style={{ borderColor: palette.line, backgroundColor: palette.surface, color: palette.ink }}
          title="Share on YouTube"
        >
          YouTube
        </button>
      </div>

      {/* ── Main 2-Column Product Hero (Gallery + Buy Box) ── */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 lg:gap-10">
        {/* (1) Large Main Cover Photo + Interactive Clickable Thumbnail Strip */}
        <div className="lg:col-span-6 space-y-3">
          <div
            className="relative aspect-[4/3] sm:aspect-square w-full overflow-hidden rounded-2xl border shadow-sm"
            style={{ borderColor: palette.line, backgroundColor: palette.well }}
          >
            <SafeImage
              src={mainImageSrc}
              alt={title}
              className="h-full w-full object-cover transition duration-300"
            />

            {/* Top-left Discount / Status Badges */}
            <div className="absolute left-3 top-3 flex flex-wrap gap-1.5">
              {pricing.onSale && (
                <span
                  className="rounded-full px-3 py-1 text-[11px] font-black uppercase tracking-wide text-white shadow-md"
                  style={{ backgroundColor: palette.danger }}
                >
                  {discountLabel(pricing.discountPercent)}
                </span>
              )}
              {isSoldOut && (
                <span className="rounded-full bg-slate-900/90 px-3 py-1 text-[11px] font-black uppercase tracking-wide text-rose-300 border border-rose-500/40">
                  {isBn ? 'স্টক শেষ' : 'Sold Out'}
                </span>
              )}
            </div>

            {/* Top-right Wishlist & Counter */}
            <div className="absolute right-3 top-3 flex items-center gap-2">
              {allImages.length > 1 && (
                <span className="rounded-full bg-slate-950/75 px-2.5 py-1 text-[11px] font-bold text-white backdrop-blur-sm">
                  {currentImgIdx + 1} / {allImages.length}
                </span>
              )}
              {onToggleWishlist && (
                <button
                  type="button"
                  onClick={() => onToggleWishlist(product)}
                  aria-label={isWishlisted ? 'Remove from wishlist' : 'Save to wishlist'}
                  className="flex h-10 w-10 items-center justify-center rounded-full border bg-white/90 text-slate-800 shadow-md transition hover:scale-105 cursor-pointer"
                  style={{ borderColor: palette.line }}
                >
                  <Heart
                    className={`h-4 w-4 ${isWishlisted ? 'fill-rose-500 text-rose-500' : 'text-slate-700'}`}
                  />
                </button>
              )}
            </div>

            {/* Prev / Next Gallery Arrows */}
            {allImages.length > 1 && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    const prev = currentImgIdx <= 0 ? allImages.length - 1 : currentImgIdx - 1;
                    setSelectedImage(allImages[prev]);
                  }}
                  aria-label="Previous image"
                  className="absolute left-3 top-1/2 -translate-y-1/2 flex h-10 w-10 items-center justify-center rounded-full bg-slate-950/70 text-white shadow-lg backdrop-blur-sm transition hover:bg-slate-900 cursor-pointer"
                >
                  <ChevronLeft className="h-5 w-5" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const next = (currentImgIdx + 1) % allImages.length;
                    setSelectedImage(allImages[next]);
                  }}
                  aria-label="Next image"
                  className="absolute right-3 top-1/2 -translate-y-1/2 flex h-10 w-10 items-center justify-center rounded-full bg-slate-950/70 text-white shadow-lg backdrop-blur-sm transition hover:bg-slate-900 cursor-pointer"
                >
                  <ChevronRight className="h-5 w-5" />
                </button>
              </>
            )}
          </div>

          {/* Interactive Thumbnail Gallery Strip */}
          {allImages.length > 0 && (
            <div
              data-testid="product-thumbnail-strip"
              className="flex gap-2.5 overflow-x-auto pb-1 pt-0.5 [scrollbar-width:thin]"
            >
              {allImages.map((img, idx) => {
                const isActive = img === mainImageSrc;
                return (
                  <button
                    key={`${img}-${idx}`}
                    type="button"
                    onClick={() => setSelectedImage(img)}
                    aria-label={`View product image ${idx + 1}`}
                    aria-pressed={isActive}
                    className="relative h-16 w-16 sm:h-20 sm:w-20 shrink-0 overflow-hidden rounded-xl border-2 transition cursor-pointer"
                    style={{
                      borderColor: isActive ? palette.brand : palette.line,
                      boxShadow: isActive ? `0 0 0 2px ${palette.brandTint || 'rgba(59,47,214,0.2)'}` : 'none',
                      opacity: isActive ? 1 : 0.78,
                      backgroundColor: palette.well,
                    }}
                  >
                    <SafeImage
                      src={img}
                      alt={`${title} thumbnail ${idx + 1}`}
                      className="h-full w-full object-cover"
                    />
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* (2) & (3) Right Buy Box: Title, Price/Discount, Variant/Color Buttons, Qty, Add to Cart, Buy Now */}
        <div className="lg:col-span-6 flex flex-col">
          <div
            className="rounded-2xl border p-5 sm:p-6 space-y-5 shadow-sm"
            style={{ borderColor: palette.line, backgroundColor: palette.surface }}
          >
            {/* Category tags & Brand */}
            <div className="flex flex-wrap items-center gap-1.5">
              {tags.slice(0, 4).map((tag) => (
                <span
                  key={tag}
                  className="inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[10px] font-black uppercase tracking-wider"
                  style={{
                    backgroundColor: palette.brandTint || 'rgba(99,102,241,0.12)',
                    color: palette.brand,
                  }}
                >
                  <Tag className="h-2.5 w-2.5" />
                  {tag}
                </span>
              ))}
              {p.brand && (
                <span
                  className="rounded-full border px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider"
                  style={{ borderColor: palette.line, color: palette.inkMuted }}
                >
                  {p.brand}
                </span>
              )}
            </div>

            {/* Product Title & Rating */}
            <div>
              <h1 className="text-2xl sm:text-3xl font-black leading-tight tracking-tight" style={{ color: palette.ink }}>
                {title}
              </h1>
              {subtitleBn && (
                <p className="mt-1 text-sm font-medium" style={{ color: palette.inkMuted }}>
                  {subtitleBn}
                </p>
              )}
              <div className="mt-2.5 flex flex-wrap items-center gap-3 text-xs">
                <div className="flex items-center gap-1">
                  {[1, 2, 3, 4, 5].map((s) => {
                    const ratingVal = Number(p.rating || 0);
                    return (
                      <Star
                        key={s}
                        className="h-3.5 w-3.5"
                        style={{
                          color: s <= Math.round(ratingVal) ? (palette.accent || '#f59e0b') : palette.inkSubtle,
                          fill: s <= Math.round(ratingVal) ? (palette.accent || '#f59e0b') : 'transparent',
                        }}
                      />
                    );
                  })}
                  <span className="ml-1 font-bold" style={{ color: palette.ink }}>
                    {Number(p.rating || 0) > 0 ? Number(p.rating).toFixed(1) : (isBn ? 'নতুন' : 'New')}
                  </span>
                  {Number(p.review_count || 0) > 0 && (
                    <span style={{ color: palette.inkMuted }}>
                      ({p.review_count} {isBn ? 'রিভিউ' : 'reviews'})
                    </span>
                  )}
                </div>

                {/* Stock Pill */}
                <span
                  className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-bold"
                  style={{
                    backgroundColor: isSoldOut
                      ? 'rgba(225, 29, 72, 0.14)'
                      : isLowStock
                      ? 'rgba(245, 158, 11, 0.14)'
                      : 'rgba(16, 185, 129, 0.14)',
                    color: isSoldOut ? palette.danger : isLowStock ? (palette.warningFg || '#f59e0b') : palette.success,
                  }}
                >
                  <span
                    className="h-1.5 w-1.5 rounded-full"
                    style={{
                      backgroundColor: isSoldOut ? palette.danger : isLowStock ? (palette.warningFg || '#f59e0b') : palette.success,
                    }}
                  />
                  {isSoldOut
                    ? isBn ? 'স্টক শেষ' : 'Out of Stock'
                    : isLowStock
                    ? isBn ? `মাত্র ${effectiveStock}টি বাকি` : `Only ${effectiveStock} left`
                    : effectiveStock < 999
                    ? isBn ? `স্টকে আছে (${effectiveStock})` : `In Stock (${effectiveStock})`
                    : isBn ? 'স্টকে আছে' : 'In Stock'}
                </span>
              </div>
            </div>

            {/* (3a) Clear Price & Discount Display */}
            <div
              className="rounded-xl border p-4"
              style={{ borderColor: palette.line, backgroundColor: palette.well }}
            >
              <div className="flex flex-wrap items-baseline gap-3">
                <span className="text-3xl font-black tracking-tight" style={{ color: isDarkSurface ? '#fbbf24' : palette.ink }}>
                  {formatBdt(pricing.price)}
                </span>
                {pricing.onSale && pricing.compareAt && (
                  <>
                    <span className="text-base line-through font-mono" style={{ color: palette.inkSubtle }}>
                      {formatBdt(pricing.compareAt)}
                    </span>
                    <span
                      className="rounded-lg px-2.5 py-0.5 text-xs font-black text-white"
                      style={{ backgroundColor: palette.danger }}
                    >
                      {discountLabel(pricing.discountPercent)}
                    </span>
                    <span className="text-xs font-extrabold" style={{ color: palette.success }}>
                      {isBn ? `সাশ্রয় ${formatBdt(pricing.compareAt - pricing.price)}` : `Save ${formatBdt(pricing.compareAt - pricing.price)}`}
                    </span>
                  </>
                )}
              </div>
              {quantity > 1 && (
                <div className="mt-1.5 text-xs font-semibold" style={{ color: palette.inkMuted }}>
                  {isBn
                    ? `${quantity}টির মোট মূল্য: `
                    : `Subtotal for ${quantity} items: `}
                  <span className="font-black" style={{ color: palette.ink }}>
                    {formatBdt(pricing.price * quantity)}
                  </span>
                </div>
              )}
            </div>

            {/* (2) Interactive Selectable Variant / Color Buttons */}
            {variants.length > 0 && (
              <div data-testid="product-variant-selector" className="space-y-2.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-black uppercase tracking-wider" style={{ color: palette.inkMuted }}>
                    {variantGroupTitle}
                  </span>
                  {activeVariant && (
                    <span className="font-bold" style={{ color: palette.ink }}>
                      {isBn ? 'নির্বাচিত: ' : 'Selected: '}
                      <span style={{ color: isDarkSurface ? '#fbbf24' : palette.brand }}>{activeVariant.label}</span>
                    </span>
                  )}
                </div>
                <div className="flex flex-wrap gap-2">
                  {variants.map((v, idx) => {
                    const isSelected = idx === selectedVariantIdx;
                    return (
                      <button
                        key={v.id}
                        type="button"
                        onClick={() => handleSelectVariant(idx)}
                        aria-pressed={isSelected}
                        className="inline-flex items-center gap-2 rounded-xl border-2 px-3.5 py-2 text-xs font-bold transition cursor-pointer"
                        style={{
                          borderColor: isSelected ? palette.brand : palette.line,
                          backgroundColor: isSelected
                            ? (palette.brandTint || 'rgba(59, 47, 214, 0.12)')
                            : palette.well,
                          color: isSelected ? (isDarkSurface ? '#fbbf24' : palette.brand) : palette.ink,
                          boxShadow: isSelected ? `0 0 0 1px ${palette.brand}` : 'none',
                        }}
                      >
                        {v.colorHex && (
                          <span
                            className="h-4 w-4 rounded-full border shrink-0"
                            style={{
                              backgroundColor: v.colorHex,
                              borderColor: v.colorHex.toLowerCase() === '#ffffff' || v.colorHex.toLowerCase() === '#fffff0'
                                ? '#94a3b8'
                                : 'rgba(255,255,255,0.25)',
                            }}
                          />
                        )}
                        <span>{v.label}</span>
                        {v.priceBDT > 0 && v.priceBDT !== Number(p.priceBDT ?? 0) && (
                          <span className="text-[10px] opacity-80">({formatBdt(v.priceBDT)})</span>
                        )}
                        {isSelected && <Check className="h-3.5 w-3.5 shrink-0" />}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* (3b) Quantity Selector (- 1 +) + Add to Cart & Buy Now */}
            <div className="space-y-3 pt-1">
              <div className="flex flex-wrap items-center gap-3">
                <span className="text-xs font-black uppercase tracking-wider" style={{ color: palette.inkMuted }}>
                  {isBn ? 'পরিমাণ' : 'Quantity'}
                </span>
                <div
                  data-testid="product-quantity-selector"
                  className="inline-flex items-center rounded-xl border p-1"
                  style={{ borderColor: palette.line, backgroundColor: palette.well }}
                >
                  <button
                    type="button"
                    onClick={() => handleQtyDelta(-1)}
                    disabled={quantity <= Math.max(1, minOrderQty) || isSoldOut}
                    aria-label="Decrease quantity"
                    className="flex h-9 w-9 items-center justify-center rounded-lg transition hover:opacity-80 disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed"
                    style={{ color: palette.ink }}
                  >
                    <Minus className="h-4 w-4" />
                  </button>
                  <span
                    data-testid="product-quantity-value"
                    className="min-w-[40px] text-center text-sm font-black"
                    style={{ color: palette.ink }}
                  >
                    {quantity}
                  </span>
                  <button
                    type="button"
                    onClick={() => handleQtyDelta(1)}
                    disabled={quantity >= maxAllowedQty || isSoldOut}
                    aria-label="Increase quantity"
                    className="flex h-9 w-9 items-center justify-center rounded-lg transition hover:opacity-80 disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed"
                    style={{ color: palette.ink }}
                  >
                    <Plus className="h-4 w-4" />
                  </button>
                </div>
                {minOrderQty > 1 && (
                  <span className="text-[11px]" style={{ color: palette.inkMuted }}>
                    Min: {minOrderQty}
                  </span>
                )}
              </div>

              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <button
                  type="button"
                  disabled={isSoldOut}
                  onClick={() => {
                    const { product: selectedProd, variantLabel } = buildSelectedProductPayload();
                    onAddToCart(selectedProd, variantLabel, quantity);
                  }}
                  className="flex min-h-[50px] items-center justify-center gap-2 rounded-xl border-2 px-5 py-3 text-sm font-black transition hover:opacity-90 active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-45 cursor-pointer"
                  style={{
                    borderColor: palette.brand,
                    backgroundColor: mode === 'marketplace' ? palette.brand : (isDarkSurface ? '#1e293b' : '#ffffff'),
                    color: mode === 'marketplace' ? '#ffffff' : palette.ink,
                  }}
                >
                  <ShoppingBag className="h-4 w-4" />
                  <span>
                    {isSoldOut
                      ? isBn ? 'স্টক শেষ' : 'Sold Out'
                      : isBn ? 'কার্টে যোগ করুন' : 'Add to Cart'}
                  </span>
                </button>

                <button
                  type="button"
                  disabled={isSoldOut}
                  onClick={() => {
                    const { product: selectedProd, variantLabel } = buildSelectedProductPayload();
                    onBuyNow(selectedProd, variantLabel, quantity);
                  }}
                  className="flex min-h-[50px] items-center justify-center gap-2 rounded-xl px-5 py-3 text-sm font-black transition hover:opacity-90 active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-45 cursor-pointer shadow-md"
                  style={{
                    backgroundColor: mode === 'marketplace' ? (palette.accent || '#ff9f1c') : palette.brand,
                    color: mode === 'marketplace' ? '#111827' : '#0f172a',
                  }}
                >
                  <Zap className="h-4 w-4 fill-current" />
                  <span>{isBn ? 'এখনই কিনুন' : 'Buy Now'}</span>
                </button>
              </div>
            </div>

            {/* Quick Delivery Highlight */}
            <div
              className="rounded-xl border p-3.5 space-y-2"
              style={{ borderColor: palette.line, backgroundColor: palette.well }}
            >
              <div className="flex items-center gap-2 text-xs font-black uppercase tracking-wider" style={{ color: palette.ink }}>
                <Truck className="h-4 w-4" style={{ color: palette.success }} />
                <span>{isBn ? 'ডেলিভারি চার্জ' : 'Delivery Charges'}</span>
                {deliveryInfo.isPerProduct && (
                  <span
                    className="ml-auto rounded px-1.5 py-0.5 text-[10px] font-bold"
                    style={{ backgroundColor: palette.brandTint, color: palette.brand }}
                  >
                    {isBn ? 'পণ্যের রেট' : 'Product rate'}
                  </span>
                )}
              </div>
              <div className="grid grid-cols-2 gap-2 text-xs">
                <div className="rounded-lg border px-3 py-2" style={{ borderColor: palette.line, backgroundColor: palette.surface }}>
                  <div className="text-[10px] font-bold uppercase" style={{ color: palette.inkSubtle }}>
                    {deliveryInfo.insideLabel}
                  </div>
                  <div className="mt-0.5 font-black" style={{ color: palette.ink }}>
                    {deliveryInfo.insideFee !== null ? formatBdt(deliveryInfo.insideFee) : (isBn ? 'আলোচনা সাপেক্ষে' : 'To be confirmed')}
                  </div>
                </div>
                <div className="rounded-lg border px-3 py-2" style={{ borderColor: palette.line, backgroundColor: palette.surface }}>
                  <div className="text-[10px] font-bold uppercase" style={{ color: palette.inkSubtle }}>
                    {deliveryInfo.outsideLabel}
                  </div>
                  <div className="mt-0.5 font-black" style={{ color: palette.ink }}>
                    {deliveryInfo.outsideFee !== null ? formatBdt(deliveryInfo.outsideFee) : (isBn ? 'আলোচনা সাপেক্ষে' : 'To be confirmed')}
                  </div>
                </div>
              </div>
            </div>

            {/* Sold By Store Card (Marketplace mode) */}
            {mode === 'marketplace' && (p.vendor_name || storeName) && (
              <div
                className="flex items-center justify-between gap-3 rounded-xl border p-3.5"
                style={{ borderColor: palette.line, backgroundColor: palette.well }}
              >
                <div className="min-w-0">
                  <div className="text-[10px] font-black uppercase tracking-wider" style={{ color: palette.inkSubtle }}>
                    {isBn ? 'বিক্রেতা' : 'Sold by'}
                  </div>
                  <div className="mt-0.5 flex items-center gap-1.5">
                    <Store className="h-4 w-4 shrink-0" style={{ color: palette.brand }} />
                    <span className="truncate text-sm font-black" style={{ color: palette.ink }}>
                      {p.vendor_name || storeName}
                    </span>
                    {p.vendor_verified && <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-500" />}
                  </div>
                </div>
                {onVisitVendor && (p.vendor_slug || p.store_slug) && (
                  <button
                    type="button"
                    onClick={() => onVisitVendor(p.vendor_slug || p.store_slug)}
                    className="shrink-0 rounded-xl border px-3 py-2 text-xs font-bold transition hover:opacity-85 cursor-pointer"
                    style={{ borderColor: palette.brand, color: palette.brand }}
                  >
                    {isBn ? 'স্টোর দেখুন' : 'Visit Store'}
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* (4) Full Scrollable Product Details & Specifications Section Below */}
      <section
        data-testid="product-details-specifications"
        className="mt-8 grid grid-cols-1 gap-6 lg:grid-cols-12"
      >
        {/* Left: Complete Description & Features */}
        <div
          className="lg:col-span-7 rounded-2xl border p-5 sm:p-6 space-y-5"
          style={{ borderColor: palette.line, backgroundColor: palette.surface }}
        >
          <div className="border-b pb-3" style={{ borderColor: palette.line }}>
            <h2 className="text-lg font-black tracking-tight" style={{ color: palette.ink }}>
              {isBn ? 'পণ্যের বিস্তারিত বিবরণ' : 'Product Details & Description'}
            </h2>
          </div>

          {descEn || descBn ? (
            <div className="space-y-4">
              {descEn && (
                <div className="space-y-1.5">
                  {descBn && (
                    <div className="text-[11px] font-black uppercase tracking-wider" style={{ color: palette.inkSubtle }}>
                      English Description
                    </div>
                  )}
                  <p
                    className="whitespace-pre-line text-sm leading-relaxed"
                    style={{ color: palette.inkMuted }}
                  >
                    {descEn}
                  </p>
                </div>
              )}
              {descBn && (
                <div className="space-y-1.5 pt-2 border-t" style={{ borderColor: palette.line }}>
                  <div className="text-[11px] font-black uppercase tracking-wider" style={{ color: palette.inkSubtle }}>
                    বাংলা বিবরণ
                  </div>
                  <p
                    className="whitespace-pre-line text-sm leading-relaxed"
                    style={{ color: palette.inkMuted }}
                  >
                    {descBn}
                  </p>
                </div>
              )}
            </div>
          ) : (
            <p className="text-sm" style={{ color: palette.inkSubtle }}>
              {isBn ? 'এই পণ্যের জন্য কোনো বিস্তারিত বিবরণ যোগ করা হয়নি।' : 'No detailed description provided for this product yet.'}
            </p>
          )}

          {customFields.length > 0 && (
            <div className="pt-4 border-t space-y-3" style={{ borderColor: palette.line }}>
              <h3 className="text-sm font-black uppercase tracking-wider" style={{ color: palette.ink }}>
                {isBn ? 'বৈশিষ্ট্য ও স্পেসিফিকেশন' : 'Key Features & Specifications'}
              </h3>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {customFields.map((field) => (
                  <div
                    key={field.id}
                    className="rounded-xl border px-3.5 py-2.5"
                    style={{ borderColor: palette.line, backgroundColor: palette.well }}
                  >
                    <div className="text-[10px] font-bold uppercase tracking-wider" style={{ color: palette.inkSubtle }}>
                      {field.name}
                    </div>
                    <div className="mt-0.5 text-xs font-bold" style={{ color: palette.ink }}>
                      {field.value}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Right: Specifications Table & Store Delivery Charges */}
        <div className="lg:col-span-5 space-y-6">
          <div
            className="rounded-2xl border p-5 sm:p-6 space-y-4"
            style={{ borderColor: palette.line, backgroundColor: palette.surface }}
          >
            <div className="flex items-center gap-2 border-b pb-3" style={{ borderColor: palette.line }}>
              <Package className="h-4 w-4" style={{ color: palette.brand }} />
              <h2 className="text-lg font-black tracking-tight" style={{ color: palette.ink }}>
                {isBn ? 'স্পেসিফিকেশন' : 'Specifications'}
              </h2>
            </div>
            <dl className="divide-y text-xs" style={{ borderColor: palette.line }}>
              <div className="flex items-center justify-between py-2.5" style={{ borderColor: palette.line }}>
                <dt className="font-semibold" style={{ color: palette.inkMuted }}>SKU</dt>
                <dd className="font-mono font-bold" style={{ color: palette.ink }}>{activeSku || 'N/A'}</dd>
              </div>
              <div className="flex items-center justify-between py-2.5" style={{ borderColor: palette.line }}>
                <dt className="font-semibold" style={{ color: palette.inkMuted }}>{isBn ? 'স্টক অবস্থা' : 'Stock Status'}</dt>
                <dd
                  className="font-bold"
                  style={{ color: isSoldOut ? palette.danger : isLowStock ? (palette.warningFg || '#f59e0b') : palette.success }}
                >
                  {isSoldOut
                    ? isBn ? 'স্টক শেষ' : 'Out of Stock'
                    : effectiveStock < 999
                    ? isBn ? `স্টকে আছে (${effectiveStock})` : `In Stock (${effectiveStock} available)`
                    : isBn ? 'স্টকে আছে' : 'In Stock'}
                </dd>
              </div>
              {p.category && (
                <div className="flex items-center justify-between py-2.5" style={{ borderColor: palette.line }}>
                  <dt className="font-semibold" style={{ color: palette.inkMuted }}>{isBn ? 'ক্যাটাগরি' : 'Category'}</dt>
                  <dd className="font-bold" style={{ color: palette.ink }}>{p.category}</dd>
                </div>
              )}
              {(p.subCategory || p.sub_category) && (
                <div className="flex items-center justify-between py-2.5" style={{ borderColor: palette.line }}>
                  <dt className="font-semibold" style={{ color: palette.inkMuted }}>{isBn ? 'সাব-ক্যাটাগরি' : 'Sub-Category'}</dt>
                  <dd className="font-bold" style={{ color: palette.ink }}>{p.subCategory || p.sub_category}</dd>
                </div>
              )}
              {p.brand && (
                <div className="flex items-center justify-between py-2.5" style={{ borderColor: palette.line }}>
                  <dt className="font-semibold" style={{ color: palette.inkMuted }}>{isBn ? 'ব্র্যান্ড' : 'Brand'}</dt>
                  <dd className="font-bold" style={{ color: palette.ink }}>{p.brand}</dd>
                </div>
              )}
              {Number(p.weightKg || 0) > 0 && (
                <div className="flex items-center justify-between py-2.5" style={{ borderColor: palette.line }}>
                  <dt className="font-semibold" style={{ color: palette.inkMuted }}>{isBn ? 'ওজন' : 'Weight'}</dt>
                  <dd className="font-bold" style={{ color: palette.ink }}>{p.weightKg} kg</dd>
                </div>
              )}
              {variants.length > 0 && (
                <div className="flex items-center justify-between py-2.5" style={{ borderColor: palette.line }}>
                  <dt className="font-semibold" style={{ color: palette.inkMuted }}>{variantGroupTitle}</dt>
                  <dd className="font-bold text-right" style={{ color: palette.ink }}>
                    {variants.map((v) => v.label).join(', ')}
                  </dd>
                </div>
              )}
            </dl>
          </div>

          <div
            className="rounded-2xl border p-5 sm:p-6 space-y-3"
            style={{ borderColor: palette.line, backgroundColor: palette.surface }}
          >
            <div className="flex items-center gap-2 border-b pb-3" style={{ borderColor: palette.line }}>
              <Truck className="h-4 w-4" style={{ color: palette.success }} />
              <h2 className="text-lg font-black tracking-tight" style={{ color: palette.ink }}>
                {isBn ? 'স্টোর ডেলিভারি চার্জ' : 'Store Delivery Charges'}
              </h2>
            </div>
            <div className="space-y-2 text-xs">
              <div className="flex items-center justify-between rounded-xl border px-3.5 py-2.5" style={{ borderColor: palette.line, backgroundColor: palette.well }}>
                <span className="font-semibold" style={{ color: palette.inkMuted }}>{deliveryInfo.insideLabel}</span>
                <span className="font-black" style={{ color: palette.ink }}>
                  {deliveryInfo.insideFee !== null ? formatBdt(deliveryInfo.insideFee) : (isBn ? 'আলোচনা সাপেক্ষে' : 'To be confirmed')}
                </span>
              </div>
              {deliveryInfo.subFee !== null && (
                <div className="flex items-center justify-between rounded-xl border px-3.5 py-2.5" style={{ borderColor: palette.line, backgroundColor: palette.well }}>
                  <span className="font-semibold" style={{ color: palette.inkMuted }}>{deliveryInfo.subLabel}</span>
                  <span className="font-black" style={{ color: palette.ink }}>
                    {formatBdt(deliveryInfo.subFee)}
                  </span>
                </div>
              )}
              <div className="flex items-center justify-between rounded-xl border px-3.5 py-2.5" style={{ borderColor: palette.line, backgroundColor: palette.well }}>
                <span className="font-semibold" style={{ color: palette.inkMuted }}>{deliveryInfo.outsideLabel}</span>
                <span className="font-black" style={{ color: palette.ink }}>
                  {deliveryInfo.outsideFee !== null ? formatBdt(deliveryInfo.outsideFee) : (isBn ? 'আলোচনা সাপেক্ষে' : 'To be confirmed')}
                </span>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* ── Customer Reviews ── */}
      {renderReviews !== undefined ? (
        <div className="mt-6">{renderReviews}</div>
      ) : storefrontReviews.length > 0 ? (
        <section
          className="mt-6 rounded-2xl border p-5 sm:p-6 space-y-4"
          style={{ borderColor: palette.line, backgroundColor: palette.surface }}
        >
          <div className="flex items-center justify-between border-b pb-3" style={{ borderColor: palette.line }}>
            <h2 className="flex items-center gap-2 text-lg font-black" style={{ color: palette.ink }}>
              <Star className="h-4 w-4" style={{ color: palette.accent || '#f59e0b', fill: palette.accent || '#f59e0b' }} />
              {isBn ? 'গ্রাহকদের রিভিউ' : 'Customer Reviews'} ({storefrontReviews.length})
            </h2>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {storefrontReviews.slice(0, 6).map((rev: any, idx: number) => (
              <div
                key={rev.id || idx}
                className="rounded-xl border p-3.5 space-y-1.5"
                style={{ borderColor: palette.line, backgroundColor: palette.well }}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold" style={{ color: palette.ink }}>
                    {rev.customerName || rev.customer_name || 'Customer'}
                  </span>
                  <div className="flex items-center gap-0.5">
                    {[1, 2, 3, 4, 5].map((s) => (
                      <Star
                        key={s}
                        className="h-3 w-3"
                        style={{
                          color: s <= Math.round(Number(rev.rating || 5)) ? (palette.accent || '#f59e0b') : palette.inkSubtle,
                          fill: s <= Math.round(Number(rev.rating || 5)) ? (palette.accent || '#f59e0b') : 'transparent',
                        }}
                      />
                    ))}
                  </div>
                </div>
                {rev.comment && (
                  <p className="text-xs leading-relaxed" style={{ color: palette.inkMuted }}>
                    {rev.comment}
                  </p>
                )}
              </div>
            ))}
          </div>
        </section>
      ) : null}

      {/* ── Related Products ── */}
      {relatedProducts.length > 0 && (
        <section data-testid="related-products-section" className="mt-10 space-y-4">
          <div className="flex items-center justify-between border-b pb-3" style={{ borderColor: palette.line }}>
            <h2 className="text-lg sm:text-xl font-black tracking-tight" style={{ color: palette.ink }}>
              {isBn ? 'সম্পর্কিত পণ্যসমূহ' : 'Related Products'}
            </h2>
            <span className="text-xs font-semibold" style={{ color: palette.inkMuted }}>
              {relatedProducts.length} {isBn ? 'টি পণ্য' : 'items'}
            </span>
          </div>

          <div className="grid grid-cols-2 gap-3.5 sm:grid-cols-3 md:grid-cols-4 sm:gap-5">
            {relatedProducts.map((rel: any) => {
              const relPricing = resolveProductPricing(rel);
              const relImg = getAllProductImages(rel)[0] || rel.image || '';
              const relTitle = isBn && rel.titleBn ? rel.titleBn : (rel.title || rel.name || 'Product');
              return (
                <div
                  key={rel.id}
                  onClick={() => onSelectProduct(rel)}
                  className="group flex cursor-pointer flex-col overflow-hidden rounded-2xl border transition hover:-translate-y-0.5 hover:shadow-lg"
                  style={{ borderColor: palette.line, backgroundColor: palette.surface }}
                >
                  <div className="relative aspect-square w-full overflow-hidden" style={{ backgroundColor: palette.well }}>
                    <SafeImage
                      src={relImg}
                      alt={relTitle}
                      className="h-full w-full object-cover transition duration-500 group-hover:scale-105"
                    />
                    {relPricing.onSale && (
                      <span
                        className="absolute left-2 top-2 rounded-md px-2 py-0.5 text-[10px] font-black text-white"
                        style={{ backgroundColor: palette.danger }}
                      >
                        {discountLabel(relPricing.discountPercent)}
                      </span>
                    )}
                  </div>
                  <div className="flex flex-1 flex-col justify-between p-3 space-y-1.5">
                    <div>
                      {rel.category && (
                        <div className="text-[10px] font-bold uppercase tracking-wider truncate" style={{ color: palette.inkSubtle }}>
                          {rel.category}
                        </div>
                      )}
                      <h3 className="mt-0.5 line-clamp-2 text-xs font-bold leading-snug" style={{ color: palette.ink }}>
                        {relTitle}
                      </h3>
                    </div>
                    <div className="flex items-baseline gap-2 pt-1">
                      <span className="text-sm font-black" style={{ color: isDarkSurface ? '#fbbf24' : palette.ink }}>
                        {formatBdt(relPricing.price)}
                      </span>
                      {relPricing.onSale && relPricing.compareAt && (
                        <span className="text-[11px] line-through" style={{ color: palette.inkSubtle }}>
                          {formatBdt(relPricing.compareAt)}
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
};

export default ProductDetailsPage;
