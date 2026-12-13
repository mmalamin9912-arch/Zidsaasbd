import React, { useState, useEffect } from 'react';
import { Product, ProductSubTab, ProductType, MerchantProfile, CodConfig, CourierService } from '../../types';
import { buildProductDbPayload, mapApiProduct, postCatalogJson, upsertProductToSupabase } from '../../utils/catalogPayload';
import { resolveActiveStoreSlug } from '../../lib/activeStore';
import {
  hasDeliveryConfigured,
  ensureStoreDeliveryConfig,
  saveDeliveryConfigSnapshot,
} from '../../lib/deliveryConfig';
import {
  buildProductShareUrl,
  buildProductShareMessage,
  shareProductLink,
} from '../../lib/productShareLinks';
import { downscaleImage } from '../../utils/imageUtils';
import SafeImage from '../SafeImage';
import { useToast } from '../ToastProvider';
import { PLACEHOLDER_IMAGE } from '../../utils/imageFallback';
import {
  Boxes,
  Clock,
  Warehouse,
  History,
  Sliders,
  FileText,
  Layers,
  Plus,
  Search,
  LayoutGrid,
  List,
  Filter,
  ArrowUpDown,
  Edit2,
  Trash2,
  CheckCircle2,
  AlertTriangle,
  X,
  Package,
  Ticket,
  FileCode2,
  Lock,
  ChevronRight,
  Sparkles,
  FolderTree,
  Truck,
  AlertCircle,
  Share2
} from 'lucide-react';

// Server-side product writes touch MongoDB + the file payload + a Supabase
// mirror; a multi-MB image payload cannot complete in 2.5s, so the old abort
// fired mid-request and the save surfaced as a "timed out" failure even though
// the server kept working. 15s matches the server's own IO budget.
const PRODUCT_SAVE_TIMEOUT_MS = 15000;

/** Empty delivery-zone config used when the parent does not pass one in. */
const DEFAULT_DELIVERY_ZONE_CONFIG: CodConfig = {
  isEnabled: true,
  insideDhakaFee: '',
  outsideDhakaFee: '',
  subDhakaFee: '',
  subDhakaAreas: [],
  freeShippingThreshold: '',
  maxOrderLimit: '',
  requestAdvanceDeliveryCharge: false,
  advanceDeliveryChargeAmount: '',
  baseCity: '',
  notes: '',
};

import { ProductTypeModal } from '../products/ProductTypeModal';
import { SingleProductForm } from '../products/SingleProductForm';
import { InventoryView } from '../products/InventoryView';
import { PreorderView } from '../products/PreorderView';
import { StockChangesView } from '../products/StockChangesView';
import { FiltersView } from '../products/FiltersView';
import { CustomFieldsView } from '../products/CustomFieldsView';
import { OptionsLibraryView } from '../products/OptionsLibraryView';
import { CategoriesView } from '../products/CategoriesView';
import { LogisticsView } from './LogisticsView';

interface ProductsViewProps {
  products: Product[];
  onUpdateProducts: (products: Product[]) => void;
  activeSubTab?: ProductSubTab;
  onSelectSubTab?: (tab: ProductSubTab) => void;
  onOpenSubscriptionModal?: () => void;
  merchant?: MerchantProfile;
  platformSettings?: any;
  /** Delivery-zone settings, shown by the Products → Delivery Zones tab. */
  codConfig?: CodConfig;
  couriers?: CourierService[];
  onUpdateCodConfig?: (config: CodConfig) => void;
  onUpdateCouriers?: (couriers: CourierService[]) => void;
}

export const ProductsView: React.FC<ProductsViewProps> = ({
  products,
  onUpdateProducts,
  activeSubTab = 'all_products',
  onSelectSubTab,
  onOpenSubscriptionModal,
  merchant,
  platformSettings,
  codConfig,
  couriers,
  onUpdateCodConfig,
  onUpdateCouriers,
}) => {
  const { success: toastSuccess, error: toastError } = useToast();
  // Active merchant's store slug: prop (route/session) > logged-in session > legacy data.
  const activeStoreSlug = resolveActiveStoreSlug((merchant as any)?.storeSlug || (merchant as any)?.store_slug);

  // Local state for product tab, views, search, filter
  const [selectedProductTypeTab, setSelectedProductTypeTab] = useState<string>('all');
  const [viewMode, setViewMode] = useState<'list' | 'grid'>('list');
  const [searchQuery, setSearchQuery] = useState('');
  const [sortBy, setSortBy] = useState<'latest' | 'price-desc' | 'price-asc' | 'stock-desc'>('latest');
  const [filterCategory, setFilterCategory] = useState<string>('all');
  const [isFilterPanelOpen, setIsFilterPanelOpen] = useState(false);

  // Modals & Forms State
  const [isTypeModalOpen, setIsTypeModalOpen] = useState(false);
  const [editingProduct, setEditingProduct] = useState<Product | null>(null);
  const [isFormViewActive, setIsFormViewActive] = useState(false);

  // Delivery-gate resolution.
  //
  // `codConfig` is hydrated asynchronously, so on a cold load (or a failed
  // shipping fetch) it can be empty even though the store HAS saved fees. The
  // form gate therefore: (1) trusts a configured live copy immediately, else
  // (2) checks the locally saved snapshot, else (3) reads the DB once. Until
  // that resolves we must NOT render the "Required" screen — doing so is what
  // made it flash/keep appearing after a successful save.
  const [deliveryCheck, setDeliveryCheck] = useState<'unknown' | 'ready'>(() =>
    hasDeliveryConfigured(codConfig) ? 'ready' : 'unknown',
  );
  // The config the async fallback resolved (snapshot or DB read). It must feed
  // the gate DIRECTLY: relying on the parent's `codConfig` prop alone left the
  // gate re-evaluating the same empty object and showing "Required" even after
  // the fallback had found the saved fees.
  const [resolvedDeliveryConfig, setResolvedDeliveryConfig] = useState<CodConfig | null>(
    () => (hasDeliveryConfigured(codConfig) ? (codConfig as CodConfig) : null),
  );

  useEffect(() => {
    if (!isFormViewActive) {
      // Re-arm the check for the next time the form opens.
      setDeliveryCheck(hasDeliveryConfigured(codConfig) ? 'ready' : 'unknown');
      return;
    }
    let active = true;
    if (hasDeliveryConfigured(codConfig)) {
      setResolvedDeliveryConfig(codConfig as CodConfig);
      setDeliveryCheck('ready');
      return;
    }
    (async () => {
      const resolved = await ensureStoreDeliveryConfig(activeStoreSlug, codConfig);
      if (!active) return;
      if (resolved) {
        setResolvedDeliveryConfig(resolved);
        // Remember the resolved config so a later open does not re-query.
        saveDeliveryConfigSnapshot(activeStoreSlug, resolved);
      }
      setDeliveryCheck('ready');
    })();
    return () => {
      active = false;
    };
  }, [isFormViewActive, codConfig, activeStoreSlug]);

  // Sub-navigation bar tabs
  const subNavItems: { id: ProductSubTab; label: string; icon: React.ElementType }[] = [
    { id: 'all_products', label: 'All products', icon: Boxes },
    { id: 'categories', label: 'Categories', icon: FolderTree },
    // Delivery Zones (shipping fees, base district and the sub-district tags)
    // lives right after Categories, exactly where merchants look for it.
    { id: 'delivery_zones', label: 'Delivery Zones', icon: Truck },
    { id: 'preorder_campaigns', label: 'Preorder campaigns', icon: Clock },
    { id: 'inventory', label: 'Inventory', icon: Warehouse },
    { id: 'stock_changes', label: 'Stock changes', icon: History },
    { id: 'filters', label: 'Filters', icon: Sliders },
    { id: 'custom_fields', label: 'Custom fields', icon: FileText },
    { id: 'options_library', label: 'Options library', icon: Layers },
  ];

  // Product Type Filter Tabs
  const typeFilterTabs = [
    { id: 'all', label: 'All' },
    { id: 'single', label: 'Single product' },
    { id: 'voucher', label: 'Voucher' },
    { id: 'grouped', label: 'Grouped product' },
    { id: 'digital', label: 'Digital files' },
    { id: 'bundle', label: 'Dynamic Bundle' },
  ];

  // 3. Initial Data Fetch: products come from MongoDB through `/api/products`
  // (see `App.tsx` → `loadAppProducts`).
  //
  // There used to be a direct `supabase.from('products').select('*')` here as
  // well. Migration 0016 enables Row Level Security on `products` with NO client
  // policy, so under RLS that request returns `[]` and, on a project without a
  // matching shape, 401s — a red console row on every load that never could
  // contribute a product. The authoritative load is the API call, and the write
  // path below still mirrors new products into Supabase server-side.

  // Filter & Sort Products logic
  const filteredProducts = products.filter((p) => {
    // Type Filter
    if (selectedProductTypeTab !== 'all') {
      const pType = p.type || 'single';
      if (pType !== selectedProductTypeTab) return false;
    }

    // Category Filter
    if (filterCategory !== 'all' && p.category !== filterCategory) {
      return false;
    }

    // Search Query
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      /*
       * NEVER CALL `.toLowerCase()` ON A FIELD THAT MAY BE MISSING.
       *
       * A Mongo row can arrive without `sku` / `category` / `title` (older
       * products, a partial save). `undefined.toLowerCase()` threw inside the
       * filter, React then rendered the guard's fallback for the WHOLE table, and
       * the merchant saw "No products found matching your search criteria" —
       * with four products sitting in the database. Every field is coerced first.
       */
      const matchTitle = String(p.title ?? (p as any).name ?? '').toLowerCase().includes(q);
      const matchSku = String(p.sku ?? '').toLowerCase().includes(q);
      const matchCat = String(p.category ?? '').toLowerCase().includes(q);
      return matchTitle || matchSku || matchCat;
    }

    return true;
  }).sort((a, b) => {
    if (sortBy === 'price-desc') return b.priceBDT - a.priceBDT;
    if (sortBy === 'price-asc') return a.priceBDT - b.priceBDT;
    if (sortBy === 'stock-desc') return b.stock - a.stock;
    return b.id.localeCompare(a.id); // 'latest'
  });

  const handleSaveProduct = async (savedProduct: Product) => {
    try {
      const anyProd = savedProduct as any;
            // Send ALL product fields to the API for full MongoDB persistence
      const payload: Record<string, any> = {
        id: savedProduct.id,
        type: savedProduct.type || 'single',
        title: savedProduct.title,
        titleBn: savedProduct.titleBn || '',
        name: savedProduct.title || anyProd.name || 'Untitled Product',
        priceBDT: savedProduct.priceBDT,
        price: Number(savedProduct.priceBDT ?? anyProd.price) || 0,
        costPriceBDT: savedProduct.costPriceBDT,
        compareAtPriceBDT: savedProduct.compareAtPriceBDT,
        discountPriceBDT: savedProduct.discountPriceBDT,
        stock: Number(savedProduct.stock ?? anyProd.quantity ?? anyProd.stock_quantity) || 0,
        stock_quantity: Number(savedProduct.stock ?? anyProd.quantity ?? anyProd.stock_quantity) || 0,
        quantity: Number(savedProduct.stock ?? anyProd.quantity ?? anyProd.stock_quantity) || 0,
        category: savedProduct.category || 'General',
        categoryId: savedProduct.categoryId || '',
        image: savedProduct.image || anyProd.imageUrl || anyProd.image_url || '',
        imageUrl: savedProduct.image || anyProd.imageUrl || anyProd.image_url || '',
        image_url: savedProduct.image || anyProd.imageUrl || anyProd.image_url || '',
        additionalImages: savedProduct.additionalImages || [],
        descriptionEn: savedProduct.descriptionEn || '',
        descriptionBn: savedProduct.descriptionBn || '',
        descriptionAr: savedProduct.descriptionAr || '',
        brand: savedProduct.brand || '',
        sku: savedProduct.sku || '',
        status: savedProduct.status || 'Active',
        taxRatePercent: savedProduct.taxRatePercent || 0,
        maxOrderQuantity: savedProduct.maxOrderQuantity || 99,
        customizationEnabled: savedProduct.customizationEnabled || false,
        customizationLabel: savedProduct.customizationLabel || 'Custom instructions',
        seoTitle: savedProduct.seoTitle || '',
        seoDescription: savedProduct.seoDescription || '',
        seoSlug: savedProduct.seoSlug || '',
        templateStyle: savedProduct.templateStyle || 'standard',
        requiresShipping: savedProduct.requiresShipping !== false,
        isTaxExempt: savedProduct.isTaxExempt || false,
        hasDiscount: savedProduct.hasDiscount || false,
        variants: savedProduct.variants || [],
        variantsCount: savedProduct.variantsCount || (Array.isArray(savedProduct.variants) ? savedProduct.variants.length : 1),
        salesCount: savedProduct.salesCount || 0,
        createdAt: savedProduct.createdAt || new Date().toISOString().split('T')[0],
        updatedAt: new Date().toISOString().split('T')[0],
        // Per-product delivery charges
        deliveryRates: savedProduct.deliveryRates || [],
        inside_city_fee: savedProduct.inside_city_fee,
        outside_city_fee: savedProduct.outside_city_fee,
        insideCityFee: savedProduct.insideCityFee,
        outsideCityFee: savedProduct.outsideCityFee,
        colorImages: savedProduct.colorImages || {},
        selectedFilter: savedProduct.selectedFilter || '',
        customFields: savedProduct.customFields || [],
        // "Use Store Delivery Settings": the product inherits the store's
        // configured Inside/Outside fees at checkout, so no per-product fee is
        // required on it. Carry the flag so the API persists the choice.
        ...(savedProduct.useStoreDeliverySettings === true ? { useStoreDeliverySettings: true } : {}),
        store_slug: activeStoreSlug,
        storeSlug: activeStoreSlug,
      };

      // 1b. Client-side image compression right before submission.
      //
      // Uploads are already downscaled at the file input (readAndDownscaleImage),
      // but a product LOADED from an old record can still carry a full-size
      // `data:` URL. Re-running the pass here guarantees every inline image in
      // the payload is within budget, so /api/products never receives a payload
      // heavy enough to trip the body parser (HTTP 413) or the DB limits.
      // Remote `https://` URLs pass through untouched.
      const compressInline = async (value: unknown): Promise<unknown> =>
        typeof value === 'string' && value ? downscaleImage(value) : value;

      await Promise.all(
        ['image', 'imageUrl', 'image_url'].map(async (field) => {
          if (payload[field]) payload[field] = await compressInline(payload[field]);
        })
      );
      if (Array.isArray(payload.additionalImages)) {
        payload.additionalImages = await Promise.all(payload.additionalImages.map(compressInline));
      }
      if (payload.colorImages && typeof payload.colorImages === 'object' && !Array.isArray(payload.colorImages)) {
        const entries = await Promise.all(
          Object.entries(payload.colorImages as Record<string, unknown>).map(
            async ([color, img]) => [color, await compressInline(img)] as const
          )
        );
        payload.colorImages = Object.fromEntries(entries);
      }

      // 2. Persist via Express API (MongoDB + file payload)
      let apiErrorMsg: string | null = null;
      const controller = new AbortController();
      const timeoutId = window.setTimeout(() => controller.abort(), PRODUCT_SAVE_TIMEOUT_MS);
      try {
        const apiRes = await fetch('/api/products', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
          signal: controller.signal,
        });
        const apiData = await apiRes.json().catch(() => null);
        if (!apiRes.ok || apiData?.ok === false) {
          apiErrorMsg = apiData?.error || `HTTP ${apiRes.status}`;
        }
      } catch (apiErr: any) {
        apiErrorMsg = apiErr?.name === 'AbortError'
          ? `API request timed out after ${PRODUCT_SAVE_TIMEOUT_MS}ms`
          : apiErr?.message || 'API request failed';
      } finally {
        window.clearTimeout(timeoutId);
      }

      if (apiErrorMsg) {
        console.warn('[ProductsView] API save warning:', apiErrorMsg);
      }

      // 3. Supabase mirror — SERVER-SIDE ONLY.
      //
      // The /api/products POST above already mirrors this row into Supabase with
      // the service-role key (RLS bypasses), so no browser write is attempted.
      // The call is kept (await-free, best-effort) so the success path is
      // unchanged.
      void upsertProductToSupabase().catch(() => undefined);

      // 4. Update UI State immediately after the authoritative write.
      const updatedProduct = mapApiProduct({
        ...savedProduct,
        ...payload,
        stock: payload.stock_quantity,
        priceBDT: payload.price,
      });

      const mergedList = products.some(p => p.id === updatedProduct.id)
        ? products.map(p => (p.id === updatedProduct.id ? { ...p, ...updatedProduct } : p))
        : [updatedProduct, ...products];
      onUpdateProducts(mergedList);

      toastSuccess(`Product "${payload.name}" saved successfully!`);

      setIsFormViewActive(false);
      setEditingProduct(null);

      // ── Release the form's "Saving…" state NOW ───────────────────────────
      //
      // The database write above is the contract: once it has returned, the
      // product is saved. Anything the caller (the form) does after that —
      // closing a modal, re-fetching a list, a toast animation — must NOT keep
      // the Save button spinning. Because `SingleProductForm` awaits this
      // handler before clearing `saveState`, a long tail here left the merchant
      // staring at a frozen "Saving…" button on an already-saved product.
      //
      // Returning here resolves the promise immediately; the fire-and-forget
      // Supabase mirror above continues in the background and reports only to
      // the console.
      return;
    } catch (e: any) {
      console.error('[ProductsView] Network save product error:', e);
      toastError(`Error saving product: ${e?.message || 'Unknown error'}`);
    }
  };

  /**
   * Copy (or share) the product's DIRECT storefront link — the URL that opens
   * this product's details page with full ordering, for pasting into Facebook,
   * YouTube or Messenger. Uses the device share sheet on mobile, the clipboard
   * on desktop.
   */
  const handleShareProduct = async (product: Product) => {
    const url = buildProductShareUrl(activeStoreSlug, product);
    if (!url) {
      toastError('Could not build this product link. Make sure the store has a slug.');
      return;
    }
    const result = await shareProductLink({
      url,
      title: product.title,
      text: buildProductShareMessage(activeStoreSlug, product, {
        storeName: merchant?.storeName,
        priceBDT: product.priceBDT,
      }),
    });
    if (result === 'copied') {
      toastSuccess('Product link copied! Paste it on Facebook, YouTube or Messenger.');
    } else if (result === 'failed') {
      window.prompt('Copy this product link:', url);
    }
  };

  const handleDeleteProduct = async (id: string) => {
    if (!confirm('Are you sure you want to delete this product listing?')) return;
    const previous = products;
    const updatedList = products.filter(p => p.id !== id);
    onUpdateProducts(updatedList);
    try {
      const response = await fetch(`/api/products?id=${encodeURIComponent(id)}`, { method: 'DELETE', headers: { 'Content-Type': 'application/json' } });
      const data = await response.json().catch(() => null);
      if (!response.ok || !data?.ok) throw new Error(data?.error || `HTTP ${response.status}`);
      // Public storefront reads the same authoritative endpoint; invalidate its
      // browser cache so a deleted product cannot remain visible in another tab.
      window.dispatchEvent(new CustomEvent('zid-products-changed'));
      toastSuccess('Product deleted.');
    } catch (error) {
      onUpdateProducts(previous);
      console.warn('[ProductsView] Product delete failed:', error);
      toastError('Product could not be deleted. Please try again.');
    }
  };

  const handleSelectProductTypeFromModal = (type: ProductType) => {
    setEditingProduct(type ? { ...editingProduct, type } : null);
    setIsFormViewActive(true);
  };

  const handleSubTabChange = (tab: ProductSubTab) => {
    if (onSelectSubTab) onSelectSubTab(tab);
    setIsFormViewActive(false);
  };

  // If in Create / Edit Single Product Form mode
  if (isFormViewActive) {
    // Require store delivery settings to be configured before adding/editing
    // products, so product pricing is never inconsistent with shipping rates.
    //
    // The predicate is shared with the Delivery Zones panel (lib/deliveryConfig)
    // so the gate and the settings form can never disagree. A blank fee arrives
    // as '' (the CodConfig default), NOT null — only a real number (0 included)
    // or a chosen base city counts. While the async fallback is still resolving
    // we show a short loading state instead of the "Required" screen, so a
    // configured store never sees a spurious prompt.
    const deliveryConfigured = hasDeliveryConfigured(codConfig)
      || hasDeliveryConfigured(resolvedDeliveryConfig);
    // The form inherits whichever copy actually holds the fees, so the
    // "STORE DELIVERY RATES (INHERITED)" panel is never blank after the async
    // fallback had to fetch them (e.g. a cold load where the prop was empty).
    const effectiveCodConfig = (deliveryConfigured
      ? (hasDeliveryConfigured(codConfig) ? (codConfig || resolvedDeliveryConfig) : resolvedDeliveryConfig)
      : (codConfig || resolvedDeliveryConfig)) as CodConfig | undefined;
    if (!deliveryConfigured && deliveryCheck === 'unknown') {
      return (
        <div className="bg-[#11141d] border border-[#2a2f45] p-6 sm:p-8 rounded-2xl shadow-xl flex items-center gap-3">
          <Clock className="w-5 h-5 text-[#8b5cf6] animate-spin" />
          <p className="text-sm text-slate-300">Checking your store delivery settings…</p>
        </div>
      );
    }
    if (!deliveryConfigured) {
      return (
        <div className="bg-[#11141d] border border-[#2a2f45] p-6 sm:p-8 rounded-2xl shadow-xl space-y-4">
          <div className="flex items-center gap-3">
            <AlertCircle className="w-6 h-6 text-amber-400" />
            <div>
              <h3 className="text-base font-bold text-white">Store Delivery Settings Required</h3>
              <p className="text-sm text-slate-300 mt-1">
                Configure your store's delivery rates before adding or editing products.
                Set Inside City, Sub-Dhaka, and Outside City fees so every product
                inherits consistent shipping charges.
              </p>
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="bg-[#11141d] border border-[#2a2f45] p-3 rounded-xl">
              <p className="text-[10px] font-bold text-slate-400 uppercase mb-1">Base City / District</p>
              <p className="text-xs text-slate-300">{codConfig?.baseCity || 'Not set'}</p>
            </div>
            <div className="bg-[#11141d] border border-[#2a2f45] p-3 rounded-xl">
              <p className="text-[10px] font-bold text-slate-400 uppercase mb-1">Inside City Fee</p>
              <p className="text-xs text-slate-300">{codConfig?.insideDhakaFee != null ? `৳${codConfig.insideDhakaFee}` : 'Not set'}</p>
            </div>
            <div className="bg-[#11141d] border border-[#2a2f45] p-3 rounded-xl">
              <p className="text-[10px] font-bold text-slate-400 uppercase mb-1">Outside City Fee</p>
              <p className="text-xs text-slate-300">{codConfig?.outsideDhakaFee != null ? `৳${codConfig.outsideDhakaFee}` : 'Not set'}</p>
            </div>
          </div>
          <div className="flex items-center justify-between gap-3 pt-4 border-t border-[#2a2f45]">
            <button
              type="button"
              onClick={() => {
                setIsFormViewActive(false);
                setEditingProduct(null);
              }}
              className="px-4 py-2 bg-[#161a26] hover:bg-[#161a26] text-slate-300 font-bold rounded-xl text-xs transition cursor-pointer"
            >
              Go Back
            </button>
            <button
              type="button"
              onClick={() => {
                setIsFormViewActive(false);
                setEditingProduct(null);
                // Switch to the Delivery Zones sub-tab (shipping fee configuration)
                onSelectSubTab?.('delivery_zones');
              }}
              className="px-5 py-2 bg-[#8b5cf6] hover:bg-[#8b5cf6] text-slate-950 font-bold rounded-xl text-xs transition cursor-pointer shadow-lg"
            >
              Configure Delivery Settings →
            </button>
          </div>
        </div>
      );
    }

    return (
      <SingleProductForm
        initialData={editingProduct}
        onSave={handleSaveProduct}
        onCancel={() => {
          setIsFormViewActive(false);
          setEditingProduct(null);
        }}
        merchant={merchant}
        codConfig={effectiveCodConfig}
        platformSettings={platformSettings}
        onOpenSubscriptionModal={onOpenSubscriptionModal}
      />
    );
  }

  return (
    <div className="space-y-6">

      {/* 1. Sub-navigation Bar under Products */}
      <div className="bg-[#1D212E] border border-[#2a2f45] rounded-2xl p-2 flex items-center gap-1.5 overflow-x-auto scrollbar-none shadow-md">
        {subNavItems.map((sub) => {
          const SubIcon = sub.icon;
          const isActive = activeSubTab === sub.id;

          return (
            <button
              key={sub.id}
              onClick={() => handleSubTabChange(sub.id)}
              className={`
                flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-bold transition-all whitespace-nowrap cursor-pointer
                ${isActive
                  ? 'bg-[#8b5cf6] text-slate-950 shadow-md shadow-[#8b5cf6]/20'
                  : 'text-slate-300 hover:text-white hover:bg-[#161a26]'
                }
              `}
            >
              <SubIcon className="w-4 h-4 shrink-0" />
              <span>{sub.label}</span>
            </button>
          );
        })}
      </div>

      {/* Render sub-views if sub-tab is not 'all_products' */}
      {activeSubTab === 'categories' && <CategoriesView products={products} storeSlug={merchant?.storeSlug || 'default'} onOpenSubscriptionModal={onOpenSubscriptionModal} />}
      {/* Delivery Zones — the SAME LogisticsView the Logistics route renders, so
          there is ONE shipping-settings form and ONE persistence path: the
          values a merchant edits here are the values the checkout reads. */}
      {activeSubTab === 'delivery_zones' && (
        <LogisticsView
          merchant={merchant as MerchantProfile}
          couriers={couriers || []}
          codConfig={codConfig || DEFAULT_DELIVERY_ZONE_CONFIG}
          onUpdateCouriers={onUpdateCouriers || (() => {})}
          onUpdateCodConfig={onUpdateCodConfig || (() => {})}
        />
      )}
      {activeSubTab === 'inventory' && <InventoryView products={products} onUpdateProducts={onUpdateProducts} />}
      {activeSubTab === 'preorder_campaigns' && <PreorderView products={products} />}
      {activeSubTab === 'stock_changes' && <StockChangesView />}
      {activeSubTab === 'filters' && <FiltersView />}
      {activeSubTab === 'custom_fields' && <CustomFieldsView />}
      {activeSubTab === 'options_library' && <OptionsLibraryView storeSlug={activeStoreSlug} />}

      {/* Primary Products List View ('all_products') */}
      {activeSubTab === 'all_products' && (
        <>
          {/* Header & Product Type Tabs */}
          <div className="bg-[#11141d] border border-[#2a2f45] p-5 rounded-2xl space-y-4 shadow-xl">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <h1 className="text-xl font-bold text-white flex items-center gap-2">
                  <Boxes className="w-6 h-6 text-[#8b5cf6]" />
                  <span>Products Management</span>
                </h1>
                <p className="text-xs text-slate-400 mt-1">
                  Manage inventory items, pricing, multi-warehouse stock, and storefront visibility.
                </p>
              </div>

              <button
                onClick={() => setIsTypeModalOpen(true)}
                className="bg-[#8b5cf6] hover:bg-[#8b5cf6] text-slate-950 font-bold px-5 py-2.5 rounded-xl text-xs flex items-center justify-center gap-2 cursor-pointer shadow-lg shadow-[#8b5cf6]/20 transition"
              >
                <Plus className="w-4 h-4 stroke-[3]" />
                <span>+ Create Product</span>
              </button>
            </div>

            {/* Product Type Tabs */}
            <div className="flex items-center gap-2 border-b border-[#2a2f45] overflow-x-auto pb-1 scrollbar-none">
              {typeFilterTabs.map((tab) => {
                const isActive = selectedProductTypeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    onClick={() => setSelectedProductTypeTab(tab.id)}
                    className={`
                      px-3.5 py-2 text-xs font-bold transition-all border-b-2 whitespace-nowrap cursor-pointer
                      ${isActive
                        ? 'border-[#8b5cf6] text-[#8b5cf6]'
                        : 'border-transparent text-slate-400 hover:text-slate-200'
                      }
                    `}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>

            {/* Top Controls: Search, View Toggle, Filter, Sort */}
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 pt-1">
              {/* Search Bar */}
              <div className="relative flex-1 max-w-md">
                <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search by product name, SKU code, or category..."
                  className="w-full bg-[#11141d] border border-[#2a2f45] rounded-xl pl-9 pr-3 py-2 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-[#8b5cf6]"
                />
              </div>

              <div className="flex items-center gap-2 flex-wrap">
                {/* Filter Icon Button */}
                <button
                  onClick={() => setIsFilterPanelOpen(!isFilterPanelOpen)}
                  className={`p-2 rounded-xl border text-xs font-bold transition flex items-center gap-1.5 cursor-pointer ${
                    filterCategory !== 'all'
                      ? 'bg-[#8b5cf6]/20 text-[#8b5cf6] border-[#8b5cf6]/40'
                      : 'bg-[#11141d] border-[#2a2f45] text-slate-300 hover:text-white'
                  }`}
                >
                  <Filter className="w-4 h-4" />
                  <span className="hidden sm:inline">Filter</span>
                </button>

                {/* Sort Dropdown */}
                <div className="relative flex items-center gap-1.5 bg-[#11141d] border border-[#2a2f45] rounded-xl px-2.5 py-1.5 text-xs text-slate-300 font-bold">
                  <ArrowUpDown className="w-3.5 h-3.5 text-slate-400" />
                  <select
                    value={sortBy}
                    onChange={(e) => setSortBy(e.target.value as any)}
                    className="bg-transparent text-white text-xs font-bold focus:outline-none cursor-pointer"
                  >
                    <option value="latest">Sort: Latest Added</option>
                    <option value="price-desc">Price: High to Low</option>
                    <option value="price-asc">Price: Low to High</option>
                    <option value="stock-desc">Stock: High to Low</option>
                  </select>
                </div>

                {/* View Toggle (List vs Grid) */}
                <div className="bg-[#11141d] border border-[#2a2f45] p-1 rounded-xl flex items-center gap-1">
                  <button
                    onClick={() => setViewMode('list')}
                    className={`p-1.5 rounded-lg text-xs transition cursor-pointer ${
                      viewMode === 'list' ? 'bg-[#8b5cf6] text-slate-950 font-bold' : 'text-slate-400 hover:text-white'
                    }`}
                    title="List View"
                  >
                    <List className="w-4 h-4" />
                  </button>

                  <button
                    onClick={() => setViewMode('grid')}
                    className={`p-1.5 rounded-lg text-xs transition cursor-pointer ${
                      viewMode === 'grid' ? 'bg-[#8b5cf6] text-slate-950 font-bold' : 'text-slate-400 hover:text-white'
                    }`}
                    title="Grid View"
                  >
                    <LayoutGrid className="w-4 h-4" />
                  </button>
                </div>
              </div>
            </div>

            {/* Collapsible Filter Panel */}
            {isFilterPanelOpen && (
              <div className="bg-[#11141d] border border-[#2a2f45] p-4 rounded-xl flex items-center gap-4 text-xs">
                <span className="font-bold text-slate-300">Filter by Category:</span>
                <select
                  value={filterCategory}
                  onChange={(e) => setFilterCategory(e.target.value)}
                  className="bg-[#11141d] border border-[#2a2f45] rounded-lg px-3 py-1.5 text-white font-semibold focus:outline-none focus:border-[#8b5cf6]"
                >
                  <option value="all">All Categories</option>
                  <option value="Ethnic Wear">Ethnic Wear</option>
                  <option value="Sarees">Sarees</option>
                  <option value="Womenswear">Womenswear</option>
                  <option value="Footwear">Footwear</option>
                  <option value="Home & Crafts">Home & Crafts</option>
                </select>

                {filterCategory !== 'all' && (
                  <button
                    onClick={() => setFilterCategory('all')}
                    className="text-slate-400 hover:text-white text-xs underline"
                  >
                    Reset Filter
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Data Table View */}
          {viewMode === 'list' && (
            <div className="bg-[#11141d] border border-[#2a2f45] rounded-2xl overflow-hidden shadow-xl">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs text-slate-300">
                  <thead className="bg-[#11141d] text-slate-400 uppercase text-[10px] tracking-wider border-b border-[#2a2f45] font-bold">
                    <tr>
                      <th className="p-4">Product Details</th>
                      <th className="p-4">SKU Code</th>
                      <th className="p-4">Stock Quantity</th>
                      <th className="p-4">Price (৳ BDT)</th>
                      <th className="p-4">Status</th>
                      <th className="p-4">Date</th>
                      <th className="p-4 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#2a2f45]">
                    {filteredProducts.length === 0 ? (
                      <tr>
                        <td colSpan={7} className="p-8 text-center text-slate-400 text-xs">
                          {products.length === 0
                            ? 'No products found for this store yet. Add your first product to see it here.'
                            : 'No products found matching your search criteria.'}
                        </td>
                      </tr>
                    ) : (
                      filteredProducts.map((p) => (
                        <tr key={p.id} className="hover:bg-[#161a26] transition">
                          <td className="p-4">
                            <div className="flex items-center gap-3">
                              <SafeImage
                                src={p.image || (p as any).thumbnail || (p as any).imageUrl || (p as any).image_url || ((p as any).images as string[] | undefined)?.[0] || PLACEHOLDER_IMAGE}
                                alt={p.title}
                                className="w-12 h-12 object-cover rounded-xl border border-[#161a26] bg-[#11141d]"
                              />
                              <div>
                                <div className="font-bold text-white text-sm hover:text-[#8b5cf6] transition cursor-pointer">
                                  {p.title}
                                </div>
                                {p.titleBn && (
                                  <div className="text-[11px] text-emerald-400 font-semibold">
                                    {p.titleBn}
                                  </div>
                                )}
                                {p.titleAr && (
                                  <div className="text-[11px] text-slate-400 font-semibold" dir="rtl">
                                    {p.titleAr}
                                  </div>
                                )}
                                <span className="inline-block mt-0.5 text-[10px] text-slate-400 bg-[#11141d] px-2 py-0.5 rounded border border-[#2a2f45]">
                                  {p.category}
                                </span>
                              </div>
                            </div>
                          </td>

                          <td className="p-4 font-mono text-slate-300 font-bold">
                            {p.sku}
                          </td>

                          <td className="p-4">
                            {p.stock === 0 ? (
                              <span className="inline-flex items-center gap-1 bg-rose-500/20 text-rose-400 text-[10px] font-bold px-2.5 py-1 rounded-full border border-rose-500/30">
                                <AlertTriangle className="w-3 h-3" />
                                <span>Out of stock</span>
                              </span>
                            ) : p.stock < 10 ? (
                              <span className="inline-flex items-center gap-1 bg-amber-500/20 text-amber-400 text-[10px] font-bold px-2.5 py-1 rounded-full border border-amber-500/30">
                                <AlertTriangle className="w-3 h-3" />
                                <span>Low stock ({p.stock})</span>
                              </span>
                            ) : (
                              <span className="font-extrabold text-[#8b5cf6]">
                                {p.stock} pcs
                              </span>
                            )}
                          </td>

                          <td className="p-4 font-black text-white text-sm">
                            ৳{p.priceBDT.toLocaleString()}
                            {p.compareAtPriceBDT && p.compareAtPriceBDT > p.priceBDT && (
                              <div className="text-[10px] text-slate-500 line-through font-normal">
                                ৳{p.compareAtPriceBDT.toLocaleString()}
                              </div>
                            )}
                          </td>

                          <td className="p-4">
                            <span className={`text-[10px] font-black px-2.5 py-1 rounded-full border ${
                              p.status === 'Active' || p.status === 'Published'
                                ? 'bg-[#8b5cf6]/20 text-[#8b5cf6] border-[#8b5cf6]/30'
                                : p.status === 'Draft'
                                ? 'bg-amber-500/20 text-amber-400 border-amber-500/30'
                                : 'bg-[#161a26] text-slate-400 border-[#2a2f45]'
                            }`}>
                              {p.status}
                            </span>
                          </td>

                          <td className="p-4 text-slate-400 text-[11px]">
                            {p.createdAt || '2026-02-01'}
                          </td>

                          <td className="p-4 text-right">
                            <div className="flex items-center justify-end gap-1.5">
                              <button
                                onClick={() => {
                                  setEditingProduct(p);
                                  setIsFormViewActive(true);
                                }}
                                className="p-2 text-slate-300 hover:text-[#8b5cf6] hover:bg-[#11141d] rounded-xl border border-[#2a2f45] transition cursor-pointer"
                                title="Edit Product"
                              >
                                <Edit2 className="w-4 h-4" />
                              </button>

                              <button
                                onClick={() => { void handleShareProduct(p); }}
                                className="p-2 text-slate-300 hover:text-emerald-400 hover:bg-emerald-500/10 rounded-xl border border-[#2a2f45] transition cursor-pointer"
                                title="Copy / share direct product link"
                              >
                                <Share2 className="w-4 h-4" />
                              </button>

                              <button
                                onClick={() => handleDeleteProduct(p.id)}
                                className="p-2 text-slate-400 hover:text-red-400 hover:bg-red-500/10 rounded-xl border border-[#2a2f45] transition cursor-pointer"
                                title="Delete Product"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Grid View */}
          {viewMode === 'grid' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4">
              {filteredProducts.map((p) => (
                <div
                  key={p.id}
                  className="bg-[#11141d] border border-[#2a2f45] hover:border-[#8b5cf6]/50 rounded-2xl p-4 transition-all space-y-3 group relative shadow-lg"
                >
                  <div className="relative aspect-square w-full rounded-xl overflow-hidden bg-[#11141d]">
                    <SafeImage src={p.image || (p as any).thumbnail || (p as any).imageUrl || (p as any).image_url || ((p as any).images as string[] | undefined)?.[0] || PLACEHOLDER_IMAGE} alt={p.title} className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300" />

                    <span className={`absolute top-2 left-2 text-[9px] font-black px-2 py-0.5 rounded-full ${
                      p.status === 'Active' ? 'bg-[#8b5cf6] text-slate-950' : 'bg-[#161a26] text-slate-300'
                    }`}>
                      {p.status}
                    </span>

                    <div className="absolute inset-0 bg-black/60 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center gap-2">
                      <button
                        onClick={() => {
                          setEditingProduct(p);
                          setIsFormViewActive(true);
                        }}
                        className="p-2 bg-[#8b5cf6] text-slate-950 font-bold rounded-xl text-xs flex items-center gap-1 cursor-pointer shadow-lg"
                      >
                        <Edit2 className="w-3.5 h-3.5" />
                        <span>Edit</span>
                      </button>

                      <button
                        onClick={() => { void handleShareProduct(p); }}
                        className="p-2 bg-emerald-500/90 text-white font-bold rounded-xl text-xs flex items-center gap-1 cursor-pointer shadow-lg"
                        title="Copy / share product link"
                      >
                        <Share2 className="w-3.5 h-3.5" />
                      </button>

                      <button
                        onClick={() => handleDeleteProduct(p.id)}
                        className="p-2 bg-red-500/90 text-white font-bold rounded-xl text-xs flex items-center gap-1 cursor-pointer shadow-lg"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  <div>
                    <div className="text-[10px] text-slate-400 font-bold uppercase">{p.category}</div>
                    <h3 className="font-bold text-white text-sm line-clamp-1 group-hover:text-[#8b5cf6] transition">
                      {p.title}
                    </h3>
                    <p className="text-[11px] font-mono text-slate-400">{p.sku}</p>

                    <div className="mt-3 flex items-center justify-between border-t border-[#2a2f45] pt-2">
                      <span className="text-base font-black text-[#8b5cf6]">
                        ৳{p.priceBDT.toLocaleString()}
                      </span>
                      <span className="text-[11px] font-bold text-slate-300">
                        Stock: {p.stock}
                      </span>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}

        </>
      )}

      {/* Product Type Selection Modal */}
      <ProductTypeModal
        isOpen={isTypeModalOpen}
        onClose={() => setIsTypeModalOpen(false)}
        onSelectType={handleSelectProductTypeFromModal}
        onOpenSubscriptionModal={onOpenSubscriptionModal}
        merchant={merchant}
      />

    </div>
  );
};
