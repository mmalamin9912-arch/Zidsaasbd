/**
 * "Is this store's delivery configured?" — ONE shared rule.
 *
 * The Add/Edit Product form refuses to open until the merchant has priced their
 * delivery zones, and it decided that from the in-memory `codConfig` alone.
 * `codConfig` is hydrated ASYNCHRONOUSLY from the database, so a cold load, a
 * slow/failed shipping fetch, or a reload left a fully-configured store looking
 * unconfigured and re-triggered "Store Delivery Settings Required".
 *
 * The fix is a local, always-available copy of the last SAVED config:
 *   • saveDeliveryConfigSnapshot is called by the Delivery Zones panel with the
 *     server's normalised echo of a successful save;
 *   • readDeliveryConfigSnapshot rehydrates on boot;
 *   • ensureStoreDeliveryConfig falls back to the snapshot (and then to a
 *     direct API read) when the in-memory copy has no fees.
 */

import type { CodConfig } from '../types';
import { loadShippingConfig } from './logisticsApi';
import { resolveActiveStoreSlug } from './activeStore';

const SNAPSHOT_PREFIX = 'zid_delivery_config:';

/** A saved fee (0 included) counts as a configured fee. */
export function hasDeliveryFee(raw: unknown): boolean {
  if (raw === null || raw === undefined) return false;
  const text = String(raw).trim();
  if (!text) return false;
  const n = Number(text);
  return Number.isFinite(n) && n >= 0;
}

/**
 * Does this store have enough delivery configuration to price shipping?
 * Only a real number (0 included) or a chosen base city qualifies.
 */
export function hasDeliveryConfigured(config: Partial<CodConfig> | null | undefined): boolean {
  const c = (config || {}) as Record<string, unknown>;
  return Boolean(
    hasDeliveryFee(c.insideDhakaFee ?? c.inside_dhaka_fee)
    || hasDeliveryFee(c.outsideDhakaFee ?? c.outside_dhaka_fee)
    || hasDeliveryFee(c.subDhakaFee ?? c.sub_dhaka_fee)
    || String(c.baseCity ?? c.base_city ?? '').trim(),
  );
}

export function deliverySnapshotKey(storeRef?: string | null): string {
  return resolveActiveStoreSlug(storeRef);
}

/** Persist the last SAVED config so a reload/race can never "unconfigure" a store. */
export function saveDeliveryConfigSnapshot(
  storeRef: string | null | undefined,
  config: Partial<CodConfig> | null | undefined,
): void {
  if (typeof window === 'undefined' || !config) return;
  try {
    const key = deliverySnapshotKey(storeRef);
    if (!key) return;
    window.localStorage.setItem(
      `${SNAPSHOT_PREFIX}${key}`,
      JSON.stringify({ savedAt: new Date().toISOString(), config }),
    );
  } catch {
    /* storage full / private mode — the DB remains the source of truth */
  }
}

/**
 * Read the last saved config for a store. The TARGET store's own snapshot wins;
 * the namespaced `slug` entry from older builds is still accepted.
 */
export function readDeliveryConfigSnapshot(
  storeRef: string | null | undefined,
): CodConfig | null {
  if (typeof window === 'undefined') return null;
  const key = deliverySnapshotKey(storeRef);
  const candidates = key ? [`${SNAPSHOT_PREFIX}${key}`, `${SNAPSHOT_PREFIX}slug`] : [`${SNAPSHOT_PREFIX}slug`];
  for (const storageKey of candidates) {
    try {
      const raw = window.localStorage.getItem(storageKey);
      if (!raw) continue;
      const parsed = JSON.parse(raw);
      const config = parsed?.config;
      if (config && typeof config === 'object') return config as CodConfig;
    } catch {
      /* malformed entry — try the next candidate */
    }
  }
  return null;
}

/** Merge a saved snapshot UNDER a live config so live edits always win. */
export function mergeDeliveryConfig(
  live: Partial<CodConfig> | null | undefined,
  saved: Partial<CodConfig> | null | undefined,
): CodConfig {
  return {
    ...((saved || {}) as CodConfig),
    ...((live || {}) as CodConfig),
  } as CodConfig;
}

/**
 * Return a config that is guaranteed to carry the store's saved fees when the
 * live copy has none. Order: live copy → last saved snapshot → direct API read.
 */
export async function ensureStoreDeliveryConfig(
  storeRef: string | null | undefined,
  live?: Partial<CodConfig> | null,
): Promise<CodConfig | null> {
  const current = (live || null) as CodConfig | null;
  if (hasDeliveryConfigured(current)) return current;

  const snapshot = readDeliveryConfigSnapshot(storeRef);
  if (hasDeliveryConfigured(snapshot)) {
    return mergeDeliveryConfig(current, snapshot);
  }

  try {
    const stored = await loadShippingConfig(storeRef);
    if (stored && hasDeliveryConfigured(stored as unknown as CodConfig)) {
      const merged = mergeDeliveryConfig(current, stored as unknown as CodConfig);
      saveDeliveryConfigSnapshot(storeRef, merged);
      return merged;
    }
  } catch {
    /* offline — fall through to the live copy */
  }

  return snapshot ? mergeDeliveryConfig(current, snapshot) : current;
}

export default {
  hasDeliveryConfigured,
  hasDeliveryFee,
  saveDeliveryConfigSnapshot,
  readDeliveryConfigSnapshot,
  ensureStoreDeliveryConfig,
  mergeDeliveryConfig,
};
