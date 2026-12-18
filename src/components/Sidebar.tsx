import React, { useState, useEffect } from 'react';
import { NavigationTab, ProductSubTab, CustomerSubTab, StoreSubTab, SettingsSubTab } from '../types';
import { fetchSupportContactConfig } from '../lib/platformConfigApi';
import type { SupportContactConfig } from '../lib/platformConfigApi';
import { SUPPORT_EMAIL, SUPPORT_EMAIL_MAILTO } from '../lib/supportEmail';
import { BrandLogo } from './BrandLogo';
import {
  LayoutDashboard,
  ShoppingBag,
  Package,
  Users,
  Megaphone,
  MessageCircle,
  Store,
  BarChart3,
  Truck,
  CreditCard,
  Landmark,
  TrendingUp,
  Share2,
  X,
  ChevronRight,
  ChevronDown,
  Sparkles,
  Boxes,
  FolderTree,
  Clock,
  Warehouse,
  History,
  Sliders,
  FileText,
  Layers,
  Wallet,
  UserCheck,
  Ticket,
  Star,
  HelpCircle,
  Bell,
  Palette,
  Compass,
  Menu as MenuIcon,
  Newspaper,
  Search,
  ShieldAlert,
  ShieldCheck,
  Phone,
  Mail,
  LifeBuoy,
  Settings,
  User
} from 'lucide-react';

interface SidebarProps {
  activeTab: NavigationTab;
  onSelectTab: (tab: NavigationTab) => void;
  productSubTab?: ProductSubTab;
  onSelectProductSubTab?: (subTab: ProductSubTab) => void;
  customerSubTab?: CustomerSubTab;
  onSelectCustomerSubTab?: (subTab: CustomerSubTab) => void;
  storeSubTab?: StoreSubTab;
  onSelectStoreSubTab?: (subTab: StoreSubTab) => void;
  settingsSubTab?: SettingsSubTab;
  onSelectSettingsSubTab?: (subTab: SettingsSubTab) => void;
  isOpenMobile: boolean;
  onCloseMobile: () => void;
  /** Live orders count for the sidebar badge.
   *  `null` (the default) means the count is still being fetched — the badge
   *  renders a pulsing placeholder instead of a misleading `0`. */
  ordersBadgeCount?: number | null;
  onOpenAdminLogin?: () => void;
  isDarkMode?: boolean;
  platformSettings?: any;
  /**
   * The signed-in merchant profile.
   *
   * Used only to derive the "social links configured" dot beside the Social &
   * Chat Setup entry. The platform config cannot answer that question — it
   * describes the PLATFORM, not this store — so the merchant's own profile is
   * the only correct source.
   */
  merchant?: any;
}

interface NavItem {
  id: NavigationTab;
  label: string;
  icon: React.ElementType;
  badge?: string | number;
  /** True while the badge count is still resolving (e.g. orders hydrating) —
   *  renders a subtle pulse instead of a number. */
  badgeLoading?: boolean;
  highlight?: boolean;
}

export const Sidebar: React.FC<SidebarProps> = ({
  activeTab,
  onSelectTab,
  productSubTab = 'all_products',
  onSelectProductSubTab,
  customerSubTab = 'all_customers',
  onSelectCustomerSubTab,
  storeSubTab = 'themes',
  onSelectStoreSubTab,
  settingsSubTab = 'settings_general',
  onSelectSettingsSubTab,
  isOpenMobile,
  onCloseMobile,
  ordersBadgeCount = null,
  onOpenAdminLogin,
  isDarkMode = true,
  platformSettings,
  merchant,
}) => {
  const [isProductsExpanded, setIsProductsExpanded] = useState(true);
  const [isCustomersExpanded, setIsCustomersExpanded] = useState(true);
  const [isStoreExpanded, setIsStoreExpanded] = useState(true);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [modalType, setModalType] = useState<'terms' | 'support' | null>(null);
  const [supportConfig, setSupportConfig] = useState<SupportContactConfig | null>(null);
  const [configLoading, setConfigLoading] = useState(false);

  // Dynamically fetch the Super Admin platform config (stored in MongoDB via
  // /api/admin/platform-config) the first time a dialog is opened.
  //
  // WHY THE DEPS ARE ONLY [modalType, supportConfig]
  // This effect used to list `configLoading` as a dependency as well. That is
  // self-defeating: `setConfigLoading(true)` below re-renders, React runs this
  // effect's cleanup, `active` flips to false, and the re-run hits the
  // `configLoading` guard and returns. The in-flight request then resolves into
  // a dead callback that does nothing — `configLoading` stays true forever and
  // both modals spin on "Loading…" permanently. Any state the effect writes must
  // therefore stay OUT of the dependency array, or the effect cancels itself.
  useEffect(() => {
    if (!modalType) return;
    // Already have it (a previous modal was opened this session).
    if (supportConfig) return;

    let active = true;
    setConfigLoading(true);

    // `fetchSupportContactConfig` never rejects and never returns null — it
    // resolves to the admin's values, or to the built-in fallbacks on timeout,
    // network failure, or a non-JSON response. So `configLoading` is always
    // cleared and the modal always renders something.
    fetchSupportContactConfig().then((resolved) => {
      if (!active) return;
      setSupportConfig(resolved);
      setConfigLoading(false);
    });

    return () => {
      active = false;
    };
  }, [modalType, supportConfig]);

  const accountSubItems: { id: SettingsSubTab; label: string; icon: React.ElementType }[] = [
    { id: 'settings_account', label: 'Account details', icon: User },
    { id: 'settings_security', label: 'Security settings', icon: ShieldCheck },
    { id: 'settings_languages', label: 'Languages & currencies', icon: Compass },
    { id: 'settings_checkout', label: 'Checkout page options', icon: CreditCard },
    { id: 'settings_notifications', label: 'Staff notifications', icon: Bell },
  ];

  const generalSubItems: { id: SettingsSubTab; label: string; icon: React.ElementType }[] = [
    { id: 'settings_general', label: 'General', icon: Sliders },
    { id: 'settings_invoices', label: 'Configure your invoices', icon: FileText },
    { id: 'settings_properties', label: 'Orders and product properties', icon: Package },
    { id: 'settings_nbr', label: 'Fatoora platform integration', icon: Landmark },
    { id: 'settings_export', label: 'Export requests', icon: FileText },
  ];

  const handleSettingsSubTabClick = (subTab: SettingsSubTab) => {
    onSelectTab('settings');
    if (onSelectSettingsSubTab) {
      onSelectSettingsSubTab(subTab);
    }
    setIsSettingsOpen(false);
    onCloseMobile();
  };

  /**
   * Has this merchant configured ANY social channel?
   *
   * Drives the "configured" dot next to the Social & Chat Setup entry. Reads
   * the merchant profile's four URL fields (the same source the storefront
   * uses), so the indicator is true exactly when the storefront would show at
   * least one icon. A whitespace-only value counts as empty.
   */
  const hasAnySocialLink = Boolean(
    String(merchant?.whatsappNumber || '').trim() ||
    String(merchant?.facebookUrl || '').trim() ||
    String(merchant?.instagramUrl || '').trim() ||
    String(merchant?.tiktokUrl || '').trim()
  );

  const navItems: NavItem[] = [
    { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
    { id: 'orders', label: 'Orders', icon: ShoppingBag, badge: ordersBadgeCount ?? undefined, badgeLoading: ordersBadgeCount === null },
    { id: 'products', label: 'Products', icon: Package },
    { id: 'customers', label: 'Customers', icon: Users },
    { id: 'marketing', label: 'Marketing', icon: Megaphone },
    { id: 'store', label: 'Online Store', icon: Store },
    { id: 'analytics', label: 'Analytics', icon: BarChart3 },
    { id: 'logistics', label: 'Logistics', icon: Truck },
    { id: 'payments', label: 'Payments', icon: CreditCard },
    { id: 'wallet', label: 'Wallet', icon: Wallet },
    { id: 'financing', label: 'Financing', icon: Landmark, highlight: true },
    { id: 'growth', label: 'Growth', icon: TrendingUp },
    { id: 'channels', label: 'Channels', icon: Share2 },
    { id: 'settings', label: 'Settings', icon: Sliders },
  ];

  /**
   * "Social & Chat Setup" — a DIRECT link to the social configuration panel.
   *
   * WHY THIS IS NOT PART OF `navItems`
   * ----------------------------------
   * It is the same `settings` TAB, not a new route: clicking it opens Settings
   * with the `store_social` sub-tab already selected. Keeping it out of
   * `navItems` means the Settings entry's own active/expanded state is not
   * disturbed by a sibling that shares its tab id.
   *
   * Bangladeshi F-commerce merchants set these four links once and then live in
   * them daily. Previously the fields sat at the bottom of a long "Store
   * details" form, so the panel was effectively hidden. This puts it one click
   * from the top level of the sidebar.
   */
  const socialSetupItem = {
    label: 'Social & Chat Setup',
    icon: Share2,
    subTab: 'store_social' as SettingsSubTab,
  };

  const productSubItems: { id: ProductSubTab; label: string; icon: React.ElementType }[] = [
    { id: 'all_products', label: 'All products', icon: Boxes },
    { id: 'categories', label: 'Categories', icon: FolderTree },
    { id: 'preorder_campaigns', label: 'Preorder campaigns', icon: Clock },
    { id: 'inventory', label: 'Inventory', icon: Warehouse },
    { id: 'stock_changes', label: 'Inventory stock changes', icon: History },
    { id: 'filters', label: 'Filters', icon: Sliders },
    { id: 'custom_fields', label: 'Custom fields', icon: FileText },
    { id: 'options_library', label: 'Options library', icon: Layers },
  ];

  const customerSubItems: { id: CustomerSubTab; label: string; icon: React.ElementType }[] = [
    { id: 'all_customers', label: 'All customers', icon: Users },
    { id: 'customer_wallet', label: 'Customer wallet', icon: Wallet },
    { id: 'groups', label: 'Groups', icon: UserCheck },
    { id: 'customer_tickets', label: 'Customer Tickets', icon: Ticket },
    { id: 'reviews', label: 'Reviews', icon: Star },
    { id: 'questions', label: 'Questions', icon: HelpCircle },
    { id: 'stock_notifications', label: 'Stock notifications', icon: Bell },
  ];

  const storeSubItems: { id: StoreSubTab; label: string; icon: React.ElementType }[] = [
    { id: 'themes', label: 'Themes', icon: Palette },
    { id: 'landing_pages', label: 'Landing pages', icon: Compass },
    { id: 'brand', label: 'Brand', icon: Sparkles },
    { id: 'menu', label: 'Menu', icon: MenuIcon },
    { id: 'blog', label: 'Blog', icon: Newspaper },
    { id: 'pages', label: 'Pages', icon: FileText },
    { id: 'seo', label: 'SEO', icon: Search },
    { id: 'faqs', label: 'FAQs', icon: HelpCircle },
  ];

  const handleNavClick = (tab: NavigationTab) => {
    onSelectTab(tab);
    if (tab === 'products') {
      if (activeTab === 'products') {
        setIsProductsExpanded((prev) => !prev);
      } else {
        setIsProductsExpanded(true);
      }
    } else if (tab === 'customers') {
      if (activeTab === 'customers') {
        setIsCustomersExpanded((prev) => !prev);
      } else {
        setIsCustomersExpanded(true);
      }
    } else if (tab === 'store') {
      if (activeTab === 'store') {
        setIsStoreExpanded((prev) => !prev);
      } else {
        setIsStoreExpanded(true);
      }
    } else {
      onCloseMobile();
    }
  };

  const handleProductSubTabClick = (subTab: ProductSubTab) => {
    onSelectTab('products');
    if (onSelectProductSubTab) {
      onSelectProductSubTab(subTab);
    }
    onCloseMobile();
  };

  const handleCustomerSubTabClick = (subTab: CustomerSubTab) => {
    onSelectTab('customers');
    if (onSelectCustomerSubTab) {
      onSelectCustomerSubTab(subTab);
    }
    onCloseMobile();
  };

  const handleStoreSubTabClick = (subTab: StoreSubTab) => {
    onSelectTab('store');
    if (onSelectStoreSubTab) {
      onSelectStoreSubTab(subTab);
    }
    onCloseMobile();
  };

  return (
    <>
      {/* Mobile Overlay Backdrop */}
      {isOpenMobile && (
        <div
          className="fixed inset-0 bg-black/70 backdrop-blur-xs z-40 lg:hidden"
          onClick={onCloseMobile}
        />
      )}

      <aside className={`
        fixed lg:static top-0 left-0 bottom-0 z-50
        w-64 bg-[var(--glow-charcoal)] border-r border-glow-border text-[var(--glow-text)]
        flex flex-col justify-between
        transition-transform duration-300 ease-in-out
        ${isOpenMobile ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'}
      `}>
        {/* Top Logo Header */}
        <div>
          <div className={`p-4 border-b micro-star-overlay glow-border flex items-center justify-between`}>
            <BrandLogo size="sm" subtitle="Merchant Portal" isDarkMode={isDarkMode} />

            <button
              onClick={onCloseMobile}
              className="lg:hidden text-slate-400 hover:text-white p-1 cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          <div className="px-4 py-2 relative">
            <button
              onClick={() => setIsSettingsOpen(!isSettingsOpen)}
              title="Account & General Settings"
              className={`p-2 rounded-lg ${isDarkMode ? 'hover:bg-glow-active text-slate-400' : 'hover:bg-slate-100 text-slate-600'} transition`}
            >
              <Settings className="w-5 h-5" />
            </button>
            {isSettingsOpen && (
              <div className="absolute left-16 top-0 z-[60] w-64 bg-[var(--glow-card)] border border-glow-border rounded-xl shadow-2xl p-1 animate-in fade-in zoom-in duration-200">
                <div className="text-[10px] uppercase tracking-wider font-semibold text-slate-500 px-3 py-1.5">Account Settings</div>
                {accountSubItems.map((sub) => {
                  const Icon = sub.icon;
                  const isSubActive = settingsSubTab === sub.id;
                  return (
                    <button
                      key={sub.id}
                      onClick={() => handleSettingsSubTabClick(sub.id)}
                      className={`w-full flex items-center gap-3 px-3 py-2 text-xs text-slate-300 hover:bg-glow-active hover:text-white rounded-lg transition-colors ${isSubActive ? 'bg-glow-active text-[var(--glow-active)]' : ''}`}
                    >
                      <Icon className="w-4 h-4" /> {sub.label}
                    </button>
                  );
                })}
                <div className="border-t border-[#3E455D] my-1" />
                <div className="text-[10px] uppercase tracking-wider font-semibold text-slate-500 px-3 py-1.5">General Settings</div>
                {generalSubItems.map((sub) => {
                  const Icon = sub.icon;
                  const isSubActive = settingsSubTab === sub.id;
                  return (
                    <button
                      key={sub.id}
                      onClick={() => handleSettingsSubTabClick(sub.id)}
                      className={`w-full flex items-center gap-3 px-3 py-2 text-xs text-slate-300 hover:bg-glow-active hover:text-white rounded-lg transition-colors ${isSubActive ? 'bg-glow-active text-[var(--glow-active)]' : ''}`}
                    >
                      <Icon className="w-4 h-4" /> {sub.label}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Navigation Items */}
          <nav className="p-3 space-y-1 overflow-y-auto max-h-[calc(100vh-200px)]">
            <div className="text-[10px] uppercase tracking-wider font-semibold text-slate-500 px-3 py-1">
              Store Operations
            </div>

            {navItems.map((item) => {
              const Icon = item.icon;
              const isActive = activeTab === item.id;
              const isProducts = item.id === 'products';
              const isCustomers = item.id === 'customers';
              const isStore = item.id === 'store';

              return (
                <div key={item.id} className="space-y-1">
                  <button
                    onClick={() => handleNavClick(item.id)}
                    className={`
                      w-full flex items-center justify-between px-3 py-2.5 rounded-xl font-medium text-xs sm:text-sm transition-all cursor-pointer
                      ${isActive
                        ? 'bg-glow-active border border-glow-border text-[var(--glow-active)] font-semibold shadow-sm'
                        : 'text-slate-300 hover:text-white hover:bg-glow-active hover:border-glow-border'
                      }
                    `}
                  >
                    <div className="flex items-center gap-3">
                      <Icon className={`w-4 h-4 ${isActive ? 'text-[var(--glow-active)]' : 'text-slate-400'}`} />
                      <span>{item.label}</span>
                    </div>

                    <div className="flex items-center gap-2">
                      {/* Orders count still hydrating: pulsing placeholder so
                          the badge never flashes a misleading `0` on login. */}
                      {item.badgeLoading && (
                        <span
                          className="animate-pulse bg-glow-active text-[var(--glow-active)] text-[10px] font-bold px-2 py-0.5 rounded-full min-w-[26px] text-center"
                          aria-label="Loading order count"
                          aria-busy="true"
                        >
                          …
                        </span>
                      )}

                      {/* Explicit null/undefined guard: the old `item.badge &&`
                          check rendered a bare, unstyled `0` for an empty
                          store because `0 && …` evaluates to `0`. */}
                      {!item.badgeLoading && item.badge !== undefined && item.badge !== null && (
                        <span className="bg-[var(--glow-active)] text-[var(--glow-charcoal)] text-[10px] font-bold px-2 py-0.5 rounded-full">
                          {item.badge}
                        </span>
                      )}

                      {item.highlight && !isActive && (
                        <span className="w-1.5 h-1.5 rounded-full bg-indigo-400" />
                      )}

                      {isProducts && (
                        <ChevronDown className={`w-3.5 h-3.5 text-slate-400 transition-transform duration-300 ${isProductsExpanded && isActive ? 'rotate-180' : ''}`} />
                      )}

                      {isCustomers && (
                        <ChevronDown className={`w-3.5 h-3.5 text-slate-400 transition-transform duration-300 ${isCustomersExpanded && isActive ? 'rotate-180' : ''}`} />
                      )}

                      {isStore && (
                        <ChevronDown className={`w-3.5 h-3.5 text-slate-400 transition-transform duration-300 ${isStoreExpanded && isActive ? 'rotate-180' : ''}`} />
                      )}
                    </div>
                  </button>

                  {/* Products Sub-navigation List */}
                  {isProducts && (
                    <div
                      className={`
                        overflow-hidden transition-all duration-300 ease-in-out
                        ${isProductsExpanded && isActive ? 'max-h-96 opacity-100 my-1' : 'max-h-0 opacity-0 my-0'}
                        pl-6 space-y-1 pr-1 border-l border-glow-border/80 ml-4
                      `}
                    >
                      {productSubItems.map((sub) => {
                        const SubIcon = sub.icon;
                        const isSubActive = isActive && productSubTab === sub.id;
                        return (
                          <button
                            key={sub.id}
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleProductSubTabClick(sub.id);
                            }}
                            className={`
                              w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg text-xs transition-all cursor-pointer text-left
                              ${isSubActive
                                ? 'bg-glow-active text-[var(--glow-active)] font-bold border border-glow-border shadow-xs'
                                : 'text-slate-400 hover:text-slate-200 hover:bg-glow-active/80'
                              }
                            `}
                          >
                            <SubIcon className={`w-3.5 h-3.5 shrink-0 ${isSubActive ? 'text-[var(--glow-active)]' : 'text-slate-500'}`} />
                            <span className="truncate">{sub.label}</span>
                          </button>
                        );
                      })}
                    </div>
                  )}

                  {/* Customers Sub-navigation List */}
                  {isCustomers && (
                    <div
                      className={`
                        overflow-hidden transition-all duration-300 ease-in-out
                        ${isCustomersExpanded && isActive ? 'max-h-96 opacity-100 my-1' : 'max-h-0 opacity-0 my-0'}
                        pl-6 space-y-1 pr-1 border-l border-glow-border/80 ml-4
                      `}
                    >
                      {customerSubItems.map((sub) => {
                        const SubIcon = sub.icon;
                        const isSubActive = isActive && customerSubTab === sub.id;
                        return (
                          <button
                            key={sub.id}
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleCustomerSubTabClick(sub.id);
                            }}
                            className={`
                              w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg text-xs transition-all cursor-pointer text-left
                              ${isSubActive
                                ? 'bg-glow-active text-[var(--glow-active)] font-bold border border-glow-border shadow-xs'
                                : 'text-slate-400 hover:text-slate-200 hover:bg-glow-active/80'
                              }
                            `}
                          >
                            <SubIcon className={`w-3.5 h-3.5 shrink-0 ${isSubActive ? 'text-[var(--glow-active)]' : 'text-slate-500'}`} />
                            <span className="truncate">{sub.label}</span>
                          </button>
                        );
                      })}
                    </div>
                  )}

                  {/* Online Store Sub-navigation List */}
                  {isStore && (
                    <div
                      className={`
                        overflow-hidden transition-all duration-300 ease-in-out
                        ${isStoreExpanded && isActive ? 'max-h-[320px] opacity-100 my-1' : 'max-h-0 opacity-0 my-0'}
                        pl-6 space-y-1 pr-1 border-l border-glow-border/80 ml-4
                      `}
                    >
                      {storeSubItems.map((sub) => {
                        const SubIcon = sub.icon;
                        const isSubActive = isActive && storeSubTab === sub.id;
                        return (
                          <button
                            key={sub.id}
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleStoreSubTabClick(sub.id);
                            }}
                            className={`
                              w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg text-xs transition-all cursor-pointer text-left
                              ${isSubActive
                                ? 'bg-glow-active text-[var(--glow-active)] font-bold border border-glow-border shadow-xs'
                                : 'text-slate-400 hover:text-slate-200 hover:bg-glow-active/80'
                              }
                            `}
                          >
                            <SubIcon className={`w-3.5 h-3.5 shrink-0 ${isSubActive ? 'text-[var(--glow-active)]' : 'text-slate-500'}`} />
                            <span className="truncate">{sub.label}</span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}

            {/* ── Social & Chat Setup ─────────────────────────────
                A direct, top-level entry so merchants do not have to dig
                through Settings → Store details to reach the four links they
                use every day. It selects the `store_social` sub-tab, so the
                Settings tab opens straight on the focused panel. */}
            <button
              type="button"
              onClick={() => handleSettingsSubTabClick(socialSetupItem.subTab)}
              className={`
                w-full flex items-center justify-between px-3 py-2.5 rounded-xl font-medium text-xs sm:text-sm transition-all cursor-pointer
                ${activeTab === 'settings' && settingsSubTab === socialSetupItem.subTab
                  ? 'bg-glow-active border border-glow-border text-[var(--glow-active)] font-semibold shadow-sm'
                  : 'text-slate-300 hover:text-white hover:bg-glow-active'
                }
              `}
            >
              <div className="flex items-center gap-3">
                <socialSetupItem.icon
                  className={`w-4 h-4 ${
                    activeTab === 'settings' && settingsSubTab === socialSetupItem.subTab
                      ? 'text-[var(--glow-active)]'
                      : 'text-slate-400'
                  }`}
                />
                <span>{socialSetupItem.label}</span>
              </div>
              {/* A live dot when at least one channel is configured, so the
                  merchant can see at a glance that their store is wired up.
                  Derived from the MERCHANT's own saved values — a platform
                  setting cannot know whether this particular store filled in
                  its links. */}
              {hasAnySocialLink && (
                <span className="w-1.5 h-1.5 rounded-full bg-[#00D68F]" title="Social links configured" />
              )}
            </button>
          </nav>
        </div>

        {/* Footer Card: SaaS Direct Monetization Info */}
        <div className="p-3 border-t border-glow-border space-y-2">
          {/* Platform Rules & Terms + Support & Help links */}
          <div className={`rounded-xl border border-glow-border divide-y ${isDarkMode ? 'divide-glow-border' : 'divide-slate-200'}`}>
            <button
              onClick={() => setModalType('terms')}
              className={`w-full flex items-center gap-2.5 px-3 py-2.5 text-xs font-medium transition cursor-pointer ${isDarkMode ? 'text-slate-300 hover:text-[var(--glow-active)] hover:bg-glow-active' : 'text-slate-600 hover:text-amber-700 hover:bg-slate-50'}`}
            >
              <FileText className="w-4 h-4" />
              <span>Platform Rules & Terms</span>
            </button>
            <button
              onClick={() => setModalType('support')}
              className={`w-full flex items-center gap-2.5 px-3 py-2.5 text-xs font-medium transition cursor-pointer ${isDarkMode ? 'text-slate-300 hover:text-[var(--glow-active)] hover:bg-glow-active' : 'text-slate-600 hover:text-amber-700 hover:bg-slate-50'}`}
            >
              <LifeBuoy className="w-4 h-4" />
              <span>Support & Help</span>
            </button>
            {/* Official platform support inbox — Seller Dashboard only.
                Tenant storefronts never render this sidebar. */}
            <a
              href={SUPPORT_EMAIL_MAILTO}
              className={`w-full flex items-center gap-2.5 px-3 py-2.5 text-xs font-medium transition ${isDarkMode ? 'text-slate-300 hover:text-[var(--glow-active)] hover:bg-glow-active' : 'text-slate-600 hover:text-amber-700 hover:bg-slate-50'}`}
              title={SUPPORT_EMAIL}
            >
              <Mail className="w-4 h-4" />
              <span className="truncate">{SUPPORT_EMAIL}</span>
            </a>
          </div>

          <div className="bg-[var(--glow-card)] border border-glow-border rounded-xl p-3 text-left">
            <div className="flex items-center gap-2 mb-1">
              <Sparkles className="w-3.5 h-3.5 text-[var(--glow-active)]" />
              <span className="text-xs font-bold text-white">Direct Merchant Setup</span>
            </div>
            <p className="text-[11px] text-slate-400 leading-tight mb-2">
              All customer payments go directly to your bKash & Bank accounts.
            </p>
            <button
              onClick={() => handleNavClick('payments')}
              className="w-full text-center bg-glow-active text-[var(--glow-active)] text-[11px] font-semibold py-1.5 rounded-lg border border-glow-border flex items-center justify-center gap-1 transition"
            >
              <span>Manage Payments</span>
              <ChevronRight className="w-3 h-3" />
            </button>
          </div>
        </div>
      </aside>

      {/* ── Platform Rules & Terms Modal ── */}
      {modalType === 'terms' && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center p-4" onClick={() => setModalType(null)}>
          <div className="absolute inset-0 bg-black/70 backdrop-blur-xs" />
          <div className="relative bg-[var(--glow-card)] border border-glow-border rounded-2xl shadow-2xl w-full max-w-lg max-h-[80vh] flex flex-col" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between p-5 border-b border-glow-border">
              <div className="flex items-center gap-2.5">
                <FileText className="w-5 h-5 text-[var(--glow-active)]" />
                <h3 className="text-sm font-bold text-white">Platform Rules & Terms</h3>
              </div>
              <button onClick={() => setModalType(null)} className="text-slate-400 hover:text-white p-1 cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-5 overflow-y-auto text-sm text-slate-300 leading-relaxed space-y-3">
              {configLoading && <p className="text-slate-400">Loading terms…</p>}

              {/* Rules authored by the Super Admin in Platform Configuration →
                  Trial & Legal, read live from `platform_config`. This paragraph
                  used to be a hardcoded five-clause Terms of Service baked into
                  the component — merchants were shown boilerplate the platform
                  operator had never written. */}
              {!configLoading && supportConfig?.platformRules && (
                <p className="whitespace-pre-wrap">{supportConfig.platformRules}</p>
              )}

              {!configLoading && !supportConfig?.platformRules && (
                <div className="p-4 bg-[var(--glow-card)] border border-glow-border rounded-xl text-slate-400">
                  <p className="font-semibold text-slate-300">Platform rules have not been published yet.</p>
                  <p className="mt-1.5">
                    The platform administrator has not published merchant guidelines. If you have questions about
                    using Zid, contact support using the details in the Support &amp; Help section.
                  </p>
                </div>
              )}

              {!configLoading && supportConfig?.termsUrl && (
                <a href={supportConfig.termsUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 text-[var(--glow-active)] hover:underline font-semibold">
                  Read full terms <ChevronRight className="w-3.5 h-3.5" />
                </a>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ── Support & Help Modal ── */}
      {modalType === 'support' && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center p-4" onClick={() => setModalType(null)}>
          <div className="absolute inset-0 bg-black/70 backdrop-blur-xs" />
          <div className="relative bg-[var(--glow-card)] border border-glow-border rounded-2xl shadow-2xl w-full max-w-lg" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between p-5 border-b border-glow-border">
              <div className="flex items-center gap-2.5">
                <LifeBuoy className="w-5 h-5 text-[var(--glow-active)]" />
                <h3 className="text-sm font-bold text-white">Support & Help</h3>
              </div>
              <button onClick={() => setModalType(null)} className="text-slate-400 hover:text-white p-1 cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-5 space-y-3 text-sm">
              {configLoading && <p className="text-slate-400">Loading support contacts…</p>}
              {!configLoading && (
                <>
                  {supportConfig?.supportPhone && (
                    <a href={`tel:${supportConfig.supportPhone}`} className="flex items-center gap-3 p-3 bg-[var(--glow-card)] border border-glow-border rounded-xl text-slate-200 hover:border-glow-border transition">
                      <Phone className="w-4 h-4 text-[var(--glow-active)]" />
                      <span className="font-medium">{supportConfig.supportPhone}</span>
                      <span className="ml-auto text-[10px] uppercase tracking-wider text-slate-500">Call</span>
                    </a>
                  )}
                  {/* Official platform support email is always shown here,
                      regardless of what the platform config endpoint returned. */}
                  <a href={`mailto:${supportConfig?.supportEmail || SUPPORT_EMAIL}`} className="flex items-center gap-3 p-3 bg-[var(--glow-card)] border border-glow-border rounded-xl text-slate-200 hover:border-glow-border transition">
                    <Mail className="w-4 h-4 text-[var(--glow-active)]" />
                    <span className="font-medium break-all">{supportConfig?.supportEmail || SUPPORT_EMAIL}</span>
                    <span className="ml-auto text-[10px] uppercase tracking-wider text-slate-500">Email</span>
                  </a>
                  {supportConfig?.whatsappNumber && (
                    <a href={`https://wa.me/${supportConfig.whatsappNumber.replace(/[^0-9]/g, '')}`} target="_blank" rel="noreferrer" className="flex items-center gap-3 p-3 bg-[var(--glow-card)] border border-glow-border rounded-xl text-slate-200 hover:border-emerald-500/40 transition">
                      <MessageCircle className="w-4 h-4 text-emerald-400" />
                      <span className="font-medium">{supportConfig.whatsappNumber}</span>
                      <span className="ml-auto text-[10px] uppercase tracking-wider text-slate-500">WhatsApp</span>
                    </a>
                  )}
                  {!supportConfig?.supportPhone && !supportConfig?.whatsappNumber && (
                    <p className="text-slate-400">Phone support details have not been configured by the platform administrator yet.</p>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
};
