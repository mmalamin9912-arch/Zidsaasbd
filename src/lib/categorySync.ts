/**
 * VENDOR CATEGORY SYNC
 * -----------------------------------------------------------------------------
 * The platform has TWO category layers and they used to be invisible to each
 * other:
 *
 *   • Super Admin → Master Categories (`category_taxonomy`, served publicly by
 *     `GET /api/taxonomy`). Every product is tagged against this tree, so it is
 *     what the product form's "Select a category" list shows.
 *
 *   • The vendor's own Categories tab (`/api/categories` → MongoDB
 *     `categories`). Only rows the vendor itself created ever appeared there,
 *     so the tab showed a list that had nothing in common with the dropdown the
 *     vendor had just used to file a product.
 *
 * This module makes the two agree WITHOUT copying anything into the database:
 *
 *   1. `mergeTaxonomyIntoVendorCategories()` presents every active Super Admin
 *      PRIMARY category as a row in the vendor's list. A row the vendor already
 *      owns (matched by id, slug or name) is kept as-is; a missing one is
 *      materialised as an `origin: 'platform'` row.
 *
 *   2. The vendor's On/Off choice for a platform category is stored on the
 *      vendor's own row (`status: 'published' | 'hidden'`), which already
 *      round-trips through `/api/categories` and `/api/storefront`. A platform
 *      category the vendor has never touched is On (`published`).
 *
 *   3. `countProductsForCategory()` computes the Product Count from the
 *      vendor's catalogue with the same alias rules the product form writes
 *      with (categoryId, category_id, subCategoryId, category name, slug), so
 *      the number can neither stay stuck nor be borrowed from another store.
 *
 * Everything here is pure — no network, no React — so it can be unit-inspected
 * and used from the vendor tab, the storefront and the product form alike.
 */

import type { TaxonomyNode } from './categoryTaxonomyApi';

/** One row of the vendor's Categories table. */
export interface VendorCategoryRow {
  id: string;
  parentId: string | null;
  name: string;
  image?: string;
  coverImage?: string;
  imageAltText?: string;
  description?: string;
  status: 'published' | 'hidden';
  productCount: number;
  slug: string;
  metaTitle?: string;
  metaDescription?: string;
  keywords?: string;
  noIndex?: boolean;
  /** `platform` = mirrored Super Admin category, `vendor` = created by the merchant. */
  origin?: 'platform' | 'vendor';
  /** The `category_taxonomy` node id this platform row mirrors. */
  taxonomyId?: string;
  /** Emoji tile supplied by the Super Admin taxonomy. */
  emoji?: string;
}

const norm = (value: unknown): string => String(value ?? '').trim().toLowerCase();

/**
 * A slug/name join key.
 *
 * `"Women's Clothing"`, `"Womens Clothing"` and `"womens-clothing"` are the SAME
 * concept to a merchant and to the taxonomy, but not to a string compare. Folding
 * punctuation, the possessive `'s` and whitespace to a single `-` makes the three
 * spellings resolve to one key.
 */
export function categoryKey(value: unknown): string {
  return norm(value)
    .replace(/[’'`]s\b/g, 's')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function makeCategorySlug(value: unknown): string {
  return norm(value)
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** First non-empty value, as a string. */
function pickString(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
}

/** Is a vendor row currently On for this storefront? */
export function isCategoryActive(row: any): boolean {
  if (!row || typeof row !== 'object') return false;
  if (row.status !== undefined && row.status !== null && row.status !== '') {
    return norm(row.status) !== 'hidden' && norm(row.status) !== 'inactive' && norm(row.status) !== 'false';
  }
  if (row.is_published !== undefined) return row.is_published !== false;
  return true;
}

/** The set of keys (id, slug, name) a vendor row answers to. */
function rowKeys(row: any): string[] {
  const keys = [
    row?.id,
    row?.category_id,
    row?.categoryId,
    row?.slug,
    row?.name,
    row?.title,
    row?.taxonomyId,
  ].map(categoryKey).filter(Boolean);
  return keys;
}

/**
 * Find the vendor row that already represents `node`.
 *
 * Id wins over slug, slug over name — a merchant who renamed a mirrored row
 * keeps owning it because the id still matches.
 */
function findVendorRowForNode(rows: any[], node: TaxonomyNode): any | null {
  const idKey = norm(node.id);
  const slugKey = categoryKey(node.slug || node.name);
  const nameKey = categoryKey(node.name);

  const byId = rows.find((row) => rowKeys(row).includes(idKey) || norm(row?.taxonomyId) === idKey);
  if (byId) return byId;

  const bySlug = rows.find((row) => {
    const slug = categoryKey(row?.slug);
    return slug && slug === slugKey;
  });
  if (bySlug) return bySlug;

  const byName = rows.find((row) => categoryKey(row?.name ?? row?.title) === nameKey);
  return byName || null;
}

/** Vendor rows whose parent is another part of the platform mirror. */
function normalizedRow(row: any): VendorCategoryRow {
  return {
    ...row,
    id: String(row?.id ?? row?.category_id ?? row?.categoryId ?? ''),
    name: pickString(row?.name, row?.title) || 'Category',
    parentId: row?.parentId ?? row?.parent_id ?? null,
    slug: pickString(row?.slug) || makeCategorySlug(row?.name ?? row?.title),
    status: isCategoryActive(row) ? 'published' : 'hidden',
    productCount: Number(row?.productCount ?? row?.product_count ?? 0) || 0,
    origin: row?.origin === 'platform' ? 'platform' : 'vendor',
  };
}

/**
 * Merge the Super Admin taxonomy into the vendor's own category list.
 *
 * The returned list is what the Categories tab renders and what the vendor
 * writes back: `[...vendorOwnedRows, ...platformMirrors]`. Vendor rows are
 * returned UNCHANGED (so the merchant's hierarchy, media, SEO and counts
 * survive), platform rows are appended in taxonomy order with the vendor's
 * saved On/Off state applied.
 *
 * Platform SUB-categories are folded into their primary row's `childrenBrief`
 * so the vendor table stays a clean list of categories (with On/Off), while the
 * product form still offers the full Category → Sub-category dropdown.
 */
export function mergeTaxonomyIntoVendorCategories(
  vendorCategories: any[],
  taxonomy: TaxonomyNode[],
  options?: { includeHiddenTaxonomy?: boolean },
): VendorCategoryRow[] {
  const rows = Array.isArray(vendorCategories) ? vendorCategories.filter((r) => r && typeof r === 'object') : [];
  const nodes = Array.isArray(taxonomy) ? taxonomy.filter((n) => n && n.id && n.name) : [];

  const primaries = nodes
    .filter((n) => !n.parent_id)
    .filter((n) => options?.includeHiddenTaxonomy || n.isActive !== false);

  const result: VendorCategoryRow[] = rows.map(normalizedRow);

  primaries.forEach((node, index) => {
    const existingIndex = result.findIndex((row) => row.id === node.id || row.taxonomyId === node.id);
    const existing = existingIndex >= 0
      ? result[existingIndex]
      : findVendorRowForNode(rows, node);

    if (existing) {
      // A vendor already owns this category (created it themselves, or toggled
      // a mirror before). Its row is authoritative except for the taxonomy id,
      // which lets a later rename be matched without guessing.
      const targetIndex = existingIndex >= 0 ? existingIndex : result.findIndex((row) => row.id === String(existing.id ?? ''));
      if (targetIndex >= 0) {
        result[targetIndex] = {
          ...result[targetIndex],
          taxonomyId: node.id,
          origin: result[targetIndex].origin === 'platform' ? 'platform' : 'vendor',
          emoji: result[targetIndex].emoji || node.emoji,
          image: result[targetIndex].image || node.image,
        };
      }
      return;
    }

    const id = `platform-${node.id}`;
    result.push({
      id,
      taxonomyId: node.id,
      parentId: null,
      name: node.name,
      image: node.image || undefined,
      coverImage: undefined,
      imageAltText: node.name,
      description: node.description,
      // A never-touched platform category is ON for the store.
      status: 'published',
      productCount: 0,
      slug: node.slug || makeCategorySlug(node.name),
      metaTitle: node.name,
      metaDescription: node.description || '',
      origin: 'platform',
      emoji: node.emoji,
      sortOrder: node.sortOrder ?? index,
    } as VendorCategoryRow & { sortOrder: number });
  });

  return result;
}

/**
 * Does a product belong to `row`?
 *
 * Matching is deliberately alias-aware because one product row can carry the
 * taxonomy id, the legacy camelCase id, the sub-category id (a product filed
 * under "Sarees & Jamdani" belongs to "Fashion") or only the category NAME.
 */
export function productMatchesCategory(product: any, row: VendorCategoryRow, taxonomy?: TaxonomyNode[]): boolean {
  if (!product || !row) return false;

  const rowId = norm(row.id);
  const rowTaxonomyId = norm(row.taxonomyId);
  const rowSlug = categoryKey(row.slug);
  const rowName = categoryKey(row.name);

  const productIds = [
    product.categoryId,
    product.category_id,
    product.subCategoryId,
    product.sub_category_id,
  ].map(norm).filter(Boolean);

  const productTexts = [
    product.category,
    product.category_name,
    product.categorySlug,
    product.category_slug,
    product.subCategory,
    product.sub_category,
  ].map(categoryKey).filter(Boolean);

  if (rowId && productIds.includes(rowId)) return true;
  if (rowTaxonomyId && productIds.includes(rowTaxonomyId)) return true;
  if (rowSlug && productTexts.includes(rowSlug)) return true;
  if (rowName && productTexts.includes(rowName)) return true;

  // The product only knows a sub-category id → walk up the taxonomy to see
  // whether this primary category is its ancestor.
  if (taxonomy && taxonomy.length > 0 && productIds.length > 0) {
    const byId = new Map(taxonomy.map((n) => [norm(n.id), n]));
    const primaryId = norm(row.taxonomyId || row.id);
    for (const productId of productIds) {
      let cursor = byId.get(productId);
      const guard = new Set<string>();
      while (cursor && !guard.has(cursor.id)) {
        guard.add(cursor.id);
        if (norm(cursor.id) === primaryId) return true;
        cursor = cursor.parent_id ? byId.get(norm(cursor.parent_id)) : undefined;
      }
    }
  }

  return false;
}

/** The vendor's own category rows, without the Super Admin mirror. */
export function isVendorOwnedCategory(row: any): boolean {
  return row?.origin !== 'platform';
}

/**
 * Count the store's active products filed under one category.
 *
 * Only `active` / `published` products are counted: the table is a catalogue
 * view, and a draft should not inflate a live category.
 */
export function countProductsForCategory(
  products: any[] | null | undefined,
  row: VendorCategoryRow,
  taxonomy?: TaxonomyNode[],
): number {
  const list = Array.isArray(products) ? products : [];
  return list.reduce((total, product) => {
    const status = norm(product?.status || 'active');
    if (status && status !== 'active' && status !== 'published') return total;
    if (product?.is_published === false) return total;
    return productMatchesCategory(product, row, taxonomy) ? total + 1 : total;
  }, 0);
}

/** Apply a live Product Count to every row. */
export function withLiveProductCounts(
  rows: VendorCategoryRow[],
  products: any[] | null | undefined,
  taxonomy?: TaxonomyNode[],
): VendorCategoryRow[] {
  return (Array.isArray(rows) ? rows : []).map((row) => ({
    ...row,
    productCount: countProductsForCategory(products, row, taxonomy),
  }));
}

/**
 * The category list a STOREFRONT should show: vendor-owned categories plus
 * platform categories the vendor has switched On. An Off platform category is
 * hidden from the store's menus — that is the whole point of the toggle.
 */
export function visibleStorefrontCategories(rows: VendorCategoryRow[]): VendorCategoryRow[] {
  return (Array.isArray(rows) ? rows : []).filter((row) => {
    if (row.origin !== 'platform') return true;
    return row.status === 'published';
  });
}
