/**
 * CartProvider — React Context wrapper around the marketplace basket.
 *
 * WHY THIS EXISTS
 * ---------------
 * The multi-vendor marketplace cart lives in `useMarketplaceBasket` (React
 * state + localStorage persistence, cross-tab sync, legacy-format normalisation).
 * Several surfaces need to read and mutate it:
 *
 *   • MegaMarketplaceView — basket badge, drawer, per-vendor grouping
 *   • MarketplaceView     — "Add to cart" on product cards
 *   • MarketplaceCheckoutView — unified checkout at /marketplace/checkout
 *
 * Without a Context provider, each surface imports the hook independently.
 * That works, but a Context provider makes the cart a single source of truth
 * that is trivially accessible from any component, and it guarantees the
 * provider is mounted once at the top of the tree so localStorage reads/writes
 * are never duplicated across disconnected hook instances.
 *
 * USAGE
 * -----
 *   const { lines, add, setQuantity, remove, clear, itemCount, subtotal, vendors } =
 *     useCart();
 *
 * The provider is mounted in main.tsx, wrapping the whole app.
 */
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import {
  useMarketplaceBasket,
  type BasketLine,
  MARKETPLACE_BASKET_KEY,
} from '../lib/useMarketplaceBasket';

export interface CartContextValue {
  lines: BasketLine[];
  itemCount: number;
  subtotal: number;
  vendors: ReturnType<ReturnType<typeof useMarketplaceBasket>['vendors']>;
  add: (product: Parameters<ReturnType<typeof useMarketplaceBasket>['add']>[0], quantity?: number) => void;
  addItem: (product: Parameters<ReturnType<typeof useMarketplaceBasket>['add']>[0], quantity?: number) => void;
  setQuantity: (productId: string, vendorId: string, quantity: number, variant?: string) => void;
  remove: (productId: string, vendorId: string, variant?: string) => void;
  removeItem: (productId: string, vendorId: string, variant?: string) => void;
  clear: () => void;
  clearCart: () => void;
}

const CartContext = createContext<CartContextValue | null>(null);

/**
 * CartProvider — mounts once at the top of the app and exposes the shared
 * marketplace basket via Context. Persists to localStorage so the cart
 * survives page navigation and reloads.
 */
export const CartProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const basket = useMarketplaceBasket();

  /**
   * SYNC WITH `zid_marketplace_cart` ON MOUNT.
   *
   * The hook seeds itself synchronously in a lazy initialiser, but a provider
   * that mounted a tick BEFORE the basket was written (a hard navigation, a
   * restored tab, a second window) would otherwise sit on an empty array while
   * `/marketplace/checkout` renders its "basket is empty" card over lines that
   * are already in storage.
   *
   * Running once after mount, and again whenever the tab is refocused, closes
   * that gap: the provider is at the root of the tree (main.tsx), so this is
   * the single point at which every consumer — drawer badge, sticky bar,
   * checkout page — is reconciled with what the shopper actually saved.
   */
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const sync = () => window.dispatchEvent(new Event('zid:marketplace-basket'));
    sync();
    window.addEventListener('focus', sync);
    return () => window.removeEventListener('focus', sync);
  }, []);

  const value = useMemo(
    () => ({
      lines: basket.lines,
      itemCount: basket.itemCount,
      subtotal: basket.subtotal,
      vendors: basket.vendors,
      add: basket.add,
      addItem: basket.addItem,
      setQuantity: basket.setQuantity,
      remove: basket.remove,
      removeItem: basket.removeItem,
      clear: basket.clear,
      clearCart: basket.clearCart,
    }),
    [basket.lines, basket.itemCount, basket.subtotal, basket.vendors, basket.add, basket.addItem, basket.setQuantity, basket.remove, basket.removeItem, basket.clear, basket.clearCart],
  );

  return <CartContext.Provider value={value}>{children}</CartContext.Provider>;
};

/**
 * useCart — access the shared marketplace basket from any component.
 *
 * Falls back to calling `useMarketplaceBasket` directly when no provider is
 * mounted (e.g. a component rendered in isolation), so it never throws.
 */
export function useCart(): CartContextValue {
  const ctx = useContext(CartContext);
  if (ctx) return ctx;
  // Fallback: use the hook directly. This keeps the component functional even
  // outside the provider, though localStorage writes still work via the hook.
  const basket = useMarketplaceBasket();
  return {
    lines: basket.lines,
    itemCount: basket.itemCount,
    subtotal: basket.subtotal,
    vendors: basket.vendors,
    add: basket.add,
    addItem: basket.addItem,
    setQuantity: basket.setQuantity,
    remove: basket.remove,
    removeItem: basket.removeItem,
    clear: basket.clear,
    clearCart: basket.clearCart,
  };
}

export default CartProvider;
