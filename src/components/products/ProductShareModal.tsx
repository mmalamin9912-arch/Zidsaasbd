/**
 * Product share modal — one-click copy/share of a shareable product link.
 *
 * The link is built by `buildProductShareUrl()` on the CURRENT MAIN ORIGIN
 * (`window.location.origin`), never on a store-slug subdomain: any deployment
 * (vercel.app or custom domain) stays on
 * `https://<current-host>/marketplace?product=<id>` with plain path/query routing.
 */
import React, { useState } from 'react';
import { X, Copy, Check, Share2, Facebook, Instagram, Youtube, Twitter } from 'lucide-react';
import { buildProductShareUrl, copyToClipboard, shareToFacebook, shareToTwitter } from '../../utils/shareProduct';
import { useToast } from '../ToastProvider';

interface ProductShareModalProps {
  product: any;
  onClose: () => void;
}

export const ProductShareModal: React.FC<ProductShareModalProps> = ({ product, onClose }) => {
  const { success, error } = useToast();
  const [copied, setCopied] = useState(false);
  const shareUrl = buildProductShareUrl(product?.id || product?._id || '');

  const handleCopy = async () => {
    const ok = await copyToClipboard(shareUrl);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
      success('Product link copied to clipboard!');
    } else {
      error('Could not copy link. Please try again.');
    }
  };

  const handleFacebookShare = () => shareToFacebook(shareUrl);
  const handleTwitterShare = () => shareToTwitter(shareUrl, `Check out ${product?.title}!`);
  const handleYouTubeShare = () => {
    // YouTube doesn't have a simple generic share page; open it in a new tab
    // so the merchant can paste the product link into a video description,
    // community post, or channel page.
    window.open('https://www.youtube.com/', '_blank');
  };
  const handleInstagramShare = () => {
    // Instagram has no web share URL; open it in a new tab so the merchant
    // can paste the product link into a story, bio, or post.
    window.open('https://www.instagram.com/', '_blank');
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-sm" onClick={onClose}>
      <div
        className="bg-[#11141d] border border-[#2a2f45] rounded-2xl p-6 max-w-lg w-full shadow-2xl space-y-5"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between">
          <div>
            <h3 className="text-lg font-bold text-white flex items-center gap-2">
              <Share2 className="w-5 h-5 text-[#8b5cf6]" />
              Share Product
            </h3>
            <p className="text-xs text-slate-400 mt-1">
              Anyone with this link lands directly on this product's detail page.
            </p>
          </div>
          <button
            onClick={onClose}
            className="p-2 rounded-xl border border-[#2a2f45] text-slate-400 hover:text-white hover:border-[#8b5cf6]/40 transition cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Product info */}
        <div className="flex items-center gap-3 bg-[#161a26] rounded-xl p-3 border border-[#2a2f45]">
          <div className="min-w-0 flex-1">
            <div className="text-sm font-bold text-white truncate">{product?.title || product?.name || 'Untitled product'}</div>
            <div className="text-[11px] text-slate-400 font-mono">
              ৳{Number(product?.priceBDT ?? product?.price ?? 0).toLocaleString()}
            </div>
          </div>
        </div>

        {/* Shareable URL display */}
        <div className="bg-[#161a26] rounded-xl border border-[#2a2f45] p-3 flex items-center gap-2">
          <div className="flex-1 truncate text-xs font-mono text-slate-300">{shareUrl}</div>
          <button
            onClick={handleCopy}
            className={`px-3 py-1.5 rounded-lg text-xs font-bold transition flex items-center gap-1.5 cursor-pointer shrink-0 ${
              copied
                ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/30'
                : 'bg-[#8b5cf6] text-slate-950 hover:brightness-110'
            }`}
          >
            {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
            {copied ? 'Copied!' : 'Copy'}
          </button>
        </div>

        {/* Social share buttons */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          <button
            onClick={handleFacebookShare}
            className="flex flex-col items-center justify-center gap-1.5 p-3 rounded-xl border border-[#2a2f45] bg-[#161a26] hover:border-[#1877F2]/60 hover:bg-[#1877F2]/10 transition cursor-pointer group"
          >
            <Facebook className="w-5 h-5 text-[#1877F2]" />
            <span className="text-[10px] font-bold text-slate-300 group-hover:text-white">Facebook</span>
          </button>

          <button
            onClick={handleYouTubeShare}
            className="flex flex-col items-center justify-center gap-1.5 p-3 rounded-xl border border-[#2a2f45] bg-[#161a26] hover:border-[#FF0000]/60 hover:bg-[#FF0000]/10 transition cursor-pointer group"
          >
            <Youtube className="w-5 h-5 text-[#FF0000]" />
            <span className="text-[10px] font-bold text-slate-300 group-hover:text-white">YouTube</span>
          </button>

          <button
            onClick={handleTwitterShare}
            className="flex flex-col items-center justify-center gap-1.5 p-3 rounded-xl border border-[#2a2f45] bg-[#161a26] hover:border-slate-300/60 hover:bg-slate-500/10 transition cursor-pointer group"
          >
            <Twitter className="w-5 h-5 text-slate-200" />
            <span className="text-[10px] font-bold text-slate-300 group-hover:text-white">X / Twitter</span>
          </button>

          <button
            onClick={handleInstagramShare}
            className="flex flex-col items-center justify-center gap-1.5 p-3 rounded-xl border border-[#2a2f45] bg-[#161a26] hover:border-[#E1306C]/60 hover:bg-[#E1306C]/10 transition cursor-pointer group"
          >
            <Instagram className="w-5 h-5 text-[#E1306C]" />
            <span className="text-[10px] font-bold text-slate-300 group-hover:text-white">Instagram</span>
          </button>
        </div>

        {/* Footnote */}
        <p className="text-[10px] text-slate-500">
          The link uses the platform's main domain — it opens this product's detail page
          directly, on any device, without needing a store subdomain.
        </p>
      </div>
    </div>
  );
};
