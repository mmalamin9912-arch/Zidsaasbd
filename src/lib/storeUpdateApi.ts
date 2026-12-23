/**
 * Client helper for `POST /api/stores/update`.
 *
 * Two problems this solves:
 *
 * 1. OVERSIZED PAYLOADS. The merchant object can carry multi-megabyte base64
 *    images (logo, theme gallery). Sending it verbatim both blows the request
 *    size and makes the server work hard; we strip oversized inline images
 *    and cap the payload before it leaves the browser.
 *
 * 2. 503 SAVE LOOPS. When the primary database is temporarily unavailable the
 *    endpoint answers 503 with `retryAfterMs`. Naive callers (or an auto-sync
 *    effect re-triggered by state churn) kept firing the POST over and over,
 *    stacking requests on a dead cluster. Every call now shares a short
 *    cooldown: while a 503 backoff is active, further saves are skipped
 *    immediately instead of hammering the server.
 */

import { sanitizeImagePayload, approximateSize, MAX_PAYLOAD_BYTES } from '../../lib/imagePayload';

export interface StoreUpdateResult {
  ok: boolean;
  status: number;
  retryAfterMs?: number;
  skipped?: boolean;
  data?: any;
  error?: string;
}

const DEFAULT_503_BACKOFF_MS = 5000;

/** Epoch ms until which `POST /api/stores/update` must not be called again. */
let cooldownUntil = 0;

/** True while a recent 503 backoff is still in effect. */
export function isStoreUpdateCoolingDown(): boolean {
  return Date.now() < cooldownUntil;
}

/** Clear the backoff (e.g. after a successful save from another path). */
export function clearStoreUpdateBackoff(): void {
  cooldownUntil = 0;
}

/** Trim oversized base64 fields and cap the outgoing merchant payload. */
export function buildStoreUpdateBody(merchant: any): { merchant: any; changed: boolean; strippedFields: string[] } {
  const sanitized = sanitizeImagePayload({ merchant });
  const trimmed = sanitized.value as { merchant: any };

  // If the sanitized payload is still over budget, drop the heaviest
  // non-essential blobs so the save still reaches the server.
  if (approximateSize(trimmed) > MAX_PAYLOAD_BYTES) {
    const merchantObj = { ...(trimmed.merchant || {}) };
    for (const key of ['products', 'categories', 'orders', 'customers', 'auditLogs']) {
      delete merchantObj[key];
      if (approximateSize({ merchant: merchantObj }) <= MAX_PAYLOAD_BYTES) break;
    }
    trimmed.merchant = merchantObj;
  }

  return { merchant: trimmed.merchant, changed: sanitized.changed, strippedFields: sanitized.strippedFields };
}

export async function postStoreUpdate(
  merchant: any,
  opts: { force?: boolean } = {},
): Promise<StoreUpdateResult> {
  if (!opts.force && isStoreUpdateCoolingDown()) {
    return { ok: false, status: 503, skipped: true, error: 'Store update skipped during 503 backoff.' };
  }

  const { merchant: payload } = buildStoreUpdateBody(merchant);
  try {
    const res = await fetch('/api/stores/update', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const text = await res.text().catch(() => '');
    let data: any = null;
    try {
      data = text && !text.trimStart().startsWith('<') ? JSON.parse(text) : null;
    } catch {
      data = null;
    }

    if (res.status === 503) {
      const retryAfterHeader = Number(res.headers.get('retry-after'));
      const retryAfterMs =
        typeof data?.retryAfterMs === 'number' && data.retryAfterMs >= 0
          ? data.retryAfterMs
          : retryAfterHeader > 0
            ? retryAfterHeader * 1000
            : DEFAULT_503_BACKOFF_MS;
      cooldownUntil = Date.now() + Math.max(retryAfterMs, DEFAULT_503_BACKOFF_MS);
      console.warn(
        `[storeUpdateApi] 503 from /api/stores/update — backing off ${Math.round(retryAfterMs / 1000)}s.`,
      );
      return {
        ok: false,
        status: 503,
        retryAfterMs,
        data,
        error: data?.message || data?.error || 'Primary database unavailable.',
      };
    }

    // Any non-503 response means the server is reachable: clear the backoff.
    clearStoreUpdateBackoff();
    const ok = res.ok && data?.ok !== false;
    return {
      ok,
      status: res.status,
      data,
      error: ok ? undefined : data?.message || data?.error || `HTTP ${res.status}`,
    };
  } catch (err: any) {
    return { ok: false, status: 0, error: err?.message || 'Network error.' };
  }
}

export default { postStoreUpdate, buildStoreUpdateBody, isStoreUpdateCoolingDown, clearStoreUpdateBackoff };
