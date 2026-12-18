/**
 * Build a shareable, deep-linked URL for a single product on the main
 * marketplace origin (e.g. https://zidbdsaas.com).
 *
 * IMPORTANT: this never prepends a store slug as a subdomain. The link stays
 * on the current main origin (`window.location.origin`) and routes by path +
 * query, so it works on vercel.app, a preview URL, or the root domain alike.
 *
 * The deep link is `/marketplace?product=<id>`. App.tsx reads the `product`
 * param and hands `initialProductId` to MegaMarketplaceView, which opens that
 * exact product's detail page on load.
 */
export function buildProductShareUrl(productId: string): string {
  const id = String(productId || '').trim();
  if (!id) return typeof window !== 'undefined' ? window.location.origin : '';
  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  return `${origin}/marketplace?product=${encodeURIComponent(id)}`;
}

/** Social share handlers (open share dialogs in a new tab). */
export function shareToFacebook(url: string) {
  window.open(
    `https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(url)}`,
    '_blank',
    'width=640,height=536'
  );
}

export function shareToTwitter(url: string, text?: string) {
  const params = new URLSearchParams({ url });
  if (text) params.set('text', text);
  window.open(`https://twitter.com/intent/tweet?${params.toString()}`, '_blank', 'width=560,height=460');
}

export function shareToWhatsApp(url: string, text?: string) {
  const msg = text ? `${text} ${url}` : url;
  window.open(`https://wa.me/?text=${encodeURIComponent(msg)}`, '_blank');
}

export function shareToTelegram(url: string, text?: string) {
  const params = new URLSearchParams({ url });
  if (text) params.set('text', text);
  window.open(`https://t.me/share/url?${params.toString()}`, '_blank');
}

export function shareToLinkedIn(url: string) {
  window.open(
    `https://www.linkedin.com/sharing/share-offsite/?url=${encodeURIComponent(url)}`,
    '_blank',
    'width=640,height=536'
  );
}

export function shareToPinterest(url: string, description?: string) {
  const params = new URLSearchParams({ url });
  if (description) params.set('description', description);
  window.open(`https://pinterest.com/pin/create/button/?${params.toString()}`, '_blank', 'width=640,height=760');
}

/**
 * Copy a link to the clipboard. Returns true on success.
 * Uses navigator.clipboard with a textarea fallback for older browsers.
 */
export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    } catch {
      return false;
    }
  }
}
