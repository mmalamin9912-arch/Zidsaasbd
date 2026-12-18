import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import { BrandLogo } from './BrandLogo';
import SafeImage from './SafeImage';
import { useToast } from './ToastProvider';
import LiveThemePreview from './LiveThemePreview';
import { resolveLayoutForTheme, LAYOUT_LABELS } from '../lib/themeRegistry';
import { readAndDownscaleImage } from '../utils/imageUtils';
import { fetchAuditLogs } from '../lib/platformConfigApi';
import { SUPPORT_EMAIL, SUPPORT_EMAIL_MAILTO } from '../lib/supportEmail';
import { saveBroadcastDetailed } from '../lib/supportCommsApi';
import { MarketplaceStudioPanel } from './admin/MarketplaceStudioPanel';
import { MasterCategoryPanel } from './admin/MasterCategoryPanel';
import { PayoutRequestsPanel } from './admin/PayoutRequestsPanel';
import {
  ShieldAlert,
  DollarSign,
  ShoppingBag,
  Users,
  CreditCard,
  CheckCircle,
  XCircle,
  Clock,
  Settings,
  Save,
  Search,
  Lock,
  Unlock,
  Plus,
  ArrowUpRight,
  Copy,
  Building2,
  Smartphone,
  Check,
  AlertCircle,
  LogIn as LogInIcon,
  UserCog,
  Ban,
  Wallet,
  CheckCircle2,
  Trash2,
  Palette,
  Eye,
  Layout,
  Pencil,
  MessageSquare,
  ShieldCheck,
  Send,
  History,
  LifeBuoy,
  Box,
  Cpu,
  Target,
  Globe,
  FileText,
  Download,
  AlertTriangle,
  Info,
  Radio,
  Mail,
  Zap,
  Bell,
  UserPlus,
  Key,
  CheckSquare,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  MapPin,
  Coins,
  Percent,
  Facebook,
  MessageCircle,
  Store,
  FolderTree,
  Truck,
  Image,
  Loader2
} from 'lucide-react';
import { MerchantProfile, SubscriptionRequest, AdminPaymentGatewayConfig, AdminCustomGateway, ThemePurchaseRequest, SubscriptionPlanId, PlatformSettings, PlatformAnnouncement, SubscriptionPlan, PlatformTheme, SupportTicket, TicketMessage, PlatformAddon, AuditLog, PlatformSecuritySettings, BroadcastMessage, PlatformAutomationSettings, AdminTeamMember, AdminRolePermission, PlanFeatureFlags, Order } from '../types';
import { calculateSubscriptionExpiry, getPlanDurationInDays, calculateRemainingDays, getPlanDisplayName } from '../utils/subscriptionUtils';
import { toNumber } from '../utils/orderUtils';
import { supabase, getSupabaseClient, safeUpsertRow } from '../lib/supabase';
import { savePlan } from '../lib/plansApi';
import { FEATURE_FLAG_LABELS, featureFlagsOf, monthlyPriceOf, productLimitLabel, sortPlansByTier } from '../lib/planPricing';
import { safeJson } from '../lib/storeApi';

/** Safe, non-throwing wrapper for admin merchant write actions. Never throws:
 * a network/parse failure resolves to `{ ok: false, error }` so the UI degrades. */
async function safeAdminMerchantFetch(
  input: RequestInfo | URL,
  init?: RequestInit
): Promise<{ ok: boolean; error?: string; data?: unknown }> {
  try {
    const res = await fetch(input, init);
    const text = await res.text().catch(() => '');
    const data =
      text && !text.trimStart().startsWith('<')
        ? JSON.parse(text)
        : null;
    return {
      ok: res.ok,
      error: data?.error || (res.ok ? undefined : 'Request failed.'),
      data,
    };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Network error.' };
  }
}

/** PATCH /api/admin/merchants/:ref — extend_trial, change_plan, suspend, unsuspend */
export async function patchAdminMerchant(
  ref: string,
  action: string,
  payload: Record<string, unknown>
): Promise<{ ok: boolean; error?: string; data?: unknown }> {
  const body = { action, ...payload };
  return safeAdminMerchantFetch(`/api/admin/merchants/${encodeURIComponent(ref)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

/** DELETE /api/admin/merchants/:ref */
export async function deleteAdminMerchant(
  ref: string
): Promise<{ ok: boolean; error?: string; data?: unknown }> {
  return safeAdminMerchantFetch(`/api/admin/merchants/${encodeURIComponent(ref)}`, {
    method: 'DELETE',
  });
}

/**
 * Resolve the reference to send to the backend for a merchant row.
 *
 * WHY THIS EXISTS
 * ---------------------------------------------------------------------------
 * The action buttons used to pass `m?.storeSlug || ''` (or, worse,
 * `m?.storeName`). Two failure modes followed:
 *   1. Rows imported from the DB can have an EMPTY `storeSlug`, so the handler
 *      received `''`, the `if (slug)` guard skipped the API call entirely, and
 *      the button only changed local React state — the change vanished on
 *      refresh. That is the "buttons do nothing" bug.
 *   2. `storeName` is a mutable DISPLAY field, so a rename broke the match.
 *
 * The backend's `merchantIdentityFilter` matches on id / store_id / storeId /
 * store_slug / storeSlug / store_code / storeCode / _id, so any stable identity
 * works. Prefer the immutable ones, in the same order the slug editor uses.
 */
export function merchantActionRef(merchant: any): string {
  if (!merchant) return '';
  const candidates = [
    merchant.storeCode,
    merchant.store_code,
    merchant.storeId,
    merchant.store_id,
    merchant.id,
    merchant.storeSlug,
    merchant.store_slug,
    merchant.email,
  ];
  for (const value of candidates) {
    const text = String(value ?? '').trim();
    if (text) return text;
  }
  return '';
}
import { safeSetItem, safeGetItem } from '../utils/safeStorage';
import { normalizeMerchantSlug, validateMerchantSlug, updateMerchantSlug } from '../lib/adminMerchantsApi';

interface SuperAdminPortalViewProps {
  currentMerchant: MerchantProfile;
  onUpdateMerchant: (updated: MerchantProfile) => void;
  adminPaymentConfig: AdminPaymentGatewayConfig;
  onUpdateAdminPaymentConfig: (config: AdminPaymentGatewayConfig) => Promise<boolean>;
  pendingRequests: SubscriptionRequest[];
  onUpdatePendingRequests: React.Dispatch<React.SetStateAction<SubscriptionRequest[]>>;
  themePurchaseRequests?: ThemePurchaseRequest[];
  onUpdateThemePurchaseRequests?: React.Dispatch<React.SetStateAction<ThemePurchaseRequest[]>>;
  allMerchants: MerchantProfile[];
  onUpdateAllMerchants: React.Dispatch<React.SetStateAction<MerchantProfile[]>>;
  onSwitchToMerchantPortal: () => void;
  onLoginAsMerchant: (merchant: MerchantProfile) => void;
  platformSettings: PlatformSettings;
  onUpdatePlatformSettings: (settings: PlatformSettings) => Promise<boolean>;
  platformAnnouncement: PlatformAnnouncement;
  onUpdatePlatformAnnouncement: (announcement: PlatformAnnouncement) => void;
  platformPlans: SubscriptionPlan[];
  onUpdatePlatformPlans: (plans: SubscriptionPlan[]) => void;
  platformThemes: PlatformTheme[];
  onUpdatePlatformThemes: (themes: PlatformTheme[]) => Promise<boolean>;
  supportTickets: SupportTicket[];
  onUpdateSupportTickets: React.Dispatch<React.SetStateAction<SupportTicket[]>>;
  platformAddons: PlatformAddon[];
  onUpdatePlatformAddons: (addons: PlatformAddon[]) => Promise<boolean>;
  auditLogs: AuditLog[];
  onUpdateAuditLogs: (logs: AuditLog[]) => Promise<boolean>;
  securitySettings: PlatformSecuritySettings;
  onUpdateSecuritySettings: (settings: PlatformSecuritySettings) => Promise<boolean>;
  broadcastHistory: BroadcastMessage[];
  onUpdateBroadcastHistory: React.Dispatch<React.SetStateAction<BroadcastMessage[]>>;
  automationSettings: PlatformAutomationSettings;
  onUpdateAutomationSettings: (settings: PlatformAutomationSettings) => Promise<boolean>;
  adminTeam: AdminTeamMember[];
  onUpdateAdminTeam: React.Dispatch<React.SetStateAction<AdminTeamMember[]>>;
  rolePermissions: AdminRolePermission[];
  onUpdateRolePermissions: React.Dispatch<React.SetStateAction<AdminRolePermission[]>>;
}

/** A store ranked by its completed-order revenue (from GET /api/admin/analytics). */
interface AdminTopStore {
  storeId: string;
  storeName: string;
  storeSlug: string;
  subscriptionPlan: string;
  orderCount: number;
  completedOrderCount: number;
  totalSalesBDT: number;
  averageOrderValueBDT: number;
}

/** A recent subscription renewal/payment event (from GET /api/admin/analytics). */
interface AdminRecentRenewal {
  id: string;
  storeName: string;
  storeSlug: string;
  planId: string;
  planName: string;
  amountBDT: number;
  paymentMethod: string;
  transactionId: string;
  status: string;
  date: string;
}

interface AdminPlatformOverview {
  totalPlatformSalesBDT: number;
  totalOrderVolume: number;
  completedOrderCount: number;
  baasSubscriptionRevenueBDT: number;
  activeMerchants: number;
  totalMerchants: number;
  paidMerchants: number;
  averageOrderValueBDT: number;
}

/** Full response envelope of GET /api/admin/analytics. */
interface PlatformAnalyticsPayload {
  ok: boolean;
  generatedAt: string;
  database?: string;
  overview: AdminPlatformOverview;
  topStores: AdminTopStore[];
  recentRenewals: AdminRecentRenewal[];
  error?: string;
}

/** Mirror of AdminMerchant in lib/adminMerchants.ts. */
interface AdminMerchantRow {
  id: string;
  storeCode: string;
  storeId?: string;
  storeName: string;
  storeSlug: string;
  ownerName: string;
  email: string;
  phone: string;
  subscriptionPlan: string;
  subscriptionExpiry: string | null;
  planStartedAt: string | null;
  expiresAt: string | null;
  durationDays: number;
  trialDaysRemaining: number;
  trialEndsAt: string | null;
  isLocked: boolean;
  status?: 'active' | 'trial' | 'suspended' | 'expired';
  totalSalesBDT: number;
  onboardingProgress: number;
  createdAt: string | null;
}

/** Full response envelope of GET /api/admin/merchants. */
interface AdminMerchantListResponse {
  ok: boolean;
  generatedAt?: string;
  database?: string;
  merchants?: AdminMerchantRow[];
  counts?: { all: number; active: number; trial: number; suspended: number };
  error?: string;
}

/**
 * Rows shown in the Approvals & Requests tab. These come from
 * `GET /api/admin/requests` (lib/adminRequests.ts) when MongoDB is reachable,
 * and fall back to the localStorage-backed props otherwise.
 */
interface AdminSubscriptionRequestRow {
  id: string;
  kind: 'subscription';
  storeName: string;
  storeSlug: string;
  storeId: string;
  email: string;
  planId: string;
  planName: string;
  amountBDT: number;
  paymentMethod: string;
  transactionId: string;
  requestedAt: string;
  status: 'pending' | 'approved' | 'rejected';
}

interface AdminThemeRequestRow {
  id: string;
  kind: 'theme';
  storeName: string;
  storeSlug: string;
  storeId: string;
  email: string;
  themeId: string;
  themeName: string;
  amountBDT: number;
  paymentMethod: string;
  transactionId: string;
  requestedAt: string;
  status: 'pending_approval' | 'approved' | 'rejected';
}

interface AdminRequestCounts {
  all: number;
  pending: number;
  approved: number;
  rejected: number;
}

/** Full response envelope of GET /api/admin/requests. */
interface AdminRequestListResponse<T> {
  ok: boolean;
  generatedAt?: string;
  database?: string;
  requests?: T[];
  counts?: AdminRequestCounts;
  status?: string;
  error?: string;
}

/** Response envelope of POST /api/admin/requests { action: 'purge_test_data' }. */
interface AdminPurgeResponse {
  ok: boolean;
  purge?: { totalDeleted: number; scanned: number; dryRun: boolean; deleted: { collection: string; count: number }[] };
  error?: string;
}

/** The four status filter buttons that drive the request queries. */
type ApprovalFilter = 'All' | 'Pending' | 'Approved' | 'Rejected';

/**
 * Courier Orders List component — shows dispatched orders with merchant/store info
 * so the Super Admin can identify which shop (store) each order came from and
 * whether it was sent to courier, persisted in MongoDB for admin visibility.
 * Also allows uploading courier labels (images/PDFs) for each order.
 */

/** Courier / pickup statuses the Admin can set on a dispatched order. */
const COURIER_STATUS_OPTIONS: Array<{ label: string; value: string }> = [
  { label: 'Dispatched', value: 'dispatched' },
  { label: 'Sent to Courier', value: 'sent_to_courier' },
  { label: 'Pickup Confirmed', value: 'pickup_confirmed' },
  { label: 'In Transit', value: 'in_transit' },
  { label: 'Delivered', value: 'delivered' },
  { label: 'Cancelled', value: 'cancelled' },
];

/** Tailwind classes per courier status, so the badge colour carries meaning. */
const COURIER_STATUS_STYLES: Record<string, string> = {
  dispatched: 'text-emerald-400 bg-emerald-500/10 border-emerald-500/30',
  sent_to_courier: 'text-sky-400 bg-sky-500/10 border-sky-500/30',
  pickup_confirmed: 'text-indigo-400 bg-indigo-500/10 border-indigo-500/30',
  in_transit: 'text-amber-400 bg-amber-500/10 border-amber-500/30',
  delivered: 'text-green-400 bg-green-500/10 border-green-500/30',
  cancelled: 'text-red-400 bg-red-500/10 border-red-500/30',
};
function CourierOrdersList({ courierOrders, courierOrdersLoading, courierOrdersError, onRefresh }: {
  courierOrders: any[];
  courierOrdersLoading: boolean;
  courierOrdersError: string | null;
  onRefresh: () => void;
}): React.ReactElement {
  const { info: toastInfo, error: toastError, success: toastSuccess } = useToast();
  const [uploadingLabel, setUploadingLabel] = useState<string | null>(null);
  const [showLabelModal, setShowLabelModal] = useState<{ orderId: string; orderNumber: string } | null>(null);
  const [labelFile, setLabelFile] = useState<File | null>(null);
  const [labelNote, setLabelNote] = useState('');
  const [labelPreview, setLabelPreview] = useState<string | null>(null);
  /** Order id whose courier status is currently being saved. */
  const [updatingStatus, setUpdatingStatus] = useState<string | null>(null);

  // Tracking ID inline editing state
  const [editingTrackingId, setEditingTrackingId] = useState<string | null>(null);
  const [trackingInputValue, setTrackingInputValue] = useState('');
  const [savingTracking, setSavingTracking] = useState<string | null>(null);

  // Send Message / Notify Modal state
  const [showMessageModal, setShowMessageModal] = useState<{
    order: any;
    orderId: string;
    orderNumber: string;
    storeName: string;
    storeSlug: string;
    merchantPhone: string;
    merchantEmail: string;
    status: string;
    trackingCode: string;
    note: string;
    selectedLabelId: string;
    labels: any[];
  } | null>(null);
  const [sendingMessage, setSendingMessage] = useState(false);
  const [messageResultDirectLink, setMessageResultDirectLink] = useState<string | null>(null);

  /**
   * Save a new courier / pickup status for one order.
   *
   * The row is patched optimistically so the badge changes instantly, then the
   * list is refreshed from the server — which is also what pushes the new
   * status (and the labels) to the owning merchant's dashboard on its next poll.
   */
  async function updateCourierStatus(order: any, nextStatus: string) {
    const orderId = String(order.id || order.order_number || '').trim();
    if (!orderId) return;

    /*
     * A CANCELLATION / ISSUE MUST CARRY ITS REASON.
     *
     * The merchant's dashboard renders the reason from the ledger, so the admin
     * is asked for one when the status is a problem status. Optional for the
     * normal progression (Sent to Courier / Pickup Confirmed / In Transit /
     * Delivered) so a routine status change stays one click.
     */
    const isProblem = /cancell?ed|reject|return|issue|fail|hold/i.test(String(nextStatus));
    let note = '';
    if (isProblem) {
      const entered = typeof window !== 'undefined'
        ? window.prompt(
            `Reason for “${String(nextStatus).replace(/_/g, ' ')}” (the merchant will see this):`,
            '',
          )
        : null;
      note = String(entered ?? '').trim();
    }

    setUpdatingStatus(orderId);
    try {
      const res = await fetch(`/api/admin/orders/${encodeURIComponent(orderId)}/status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          status: nextStatus,
          ...(note ? { note } : {}),
          store_slug: order.store_slug || '',
          merchant_id: order.merchant_id || '',
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || data?.ok === false) {
        throw new Error(data?.error || `Could not update status (HTTP ${res.status}).`);
      }
      toastSuccess(`Status updated to ${nextStatus.replace(/_/g, ' ')}.`);
      onRefresh();
    } catch (err: any) {
      toastError(err?.message || 'Could not update order status.');
      // Re-read the true value from the server rather than leaving a wrong badge.
      onRefresh();
    } finally {
      setUpdatingStatus(null);
    }
  }

  // Helper: format a merchant's pickup address into readable lines.
  function formatAddress(addr: string): string {
    if (!addr) return '—';
    const a = String(addr).trim();
    if (a.includes('\n')) return a.split('\n').map(l => l.trim()).filter(Boolean).join('\n');
    const parts = a.split(',').map(p => p.trim()).filter(Boolean);
    if (parts.length >= 2) return parts.join('\n');
    return a;
  }

  // Convert File to base64
  function fileToBase64(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve((reader.result as string).split(',')[1]);
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
  }

  // Handle file selection
  function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;

    // Validate file type
    const allowedTypes = ['image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'application/pdf'];
    if (!allowedTypes.includes(file.type)) {
      toastError('Invalid file type. Please upload PNG, JPEG, WebP, or PDF.');
      return;
    }

    // Validate file size (max 5MB)
    if (file.size > 5 * 1024 * 1024) {
      toastError('File too large. Maximum 5MB allowed.');
      return;
    }

    setLabelFile(file);
    setLabelPreview(URL.createObjectURL(file));
  }

  // Open label upload modal
  function openLabelModal(order: any) {
    setShowLabelModal({ orderId: order.id || order.order_number, orderNumber: order.order_number });
    setLabelFile(null);
    setLabelNote('');
    setLabelPreview(null);
  }

  // Close label upload modal
  function closeLabelModal() {
    setShowLabelModal(null);
    setLabelFile(null);
    setLabelNote('');
    if (labelPreview) URL.revokeObjectURL(labelPreview);
    setLabelPreview(null);
  }

  // Upload label to server
  async function uploadLabel() {
    if (!labelFile || !showLabelModal) return;

    setUploadingLabel(showLabelModal.orderId);
    try {
      const base64 = await fileToBase64(labelFile);
      const res = await fetch(`/api/admin/courier-orders/${showLabelModal.orderId}/label`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          file: base64,
          filename: labelFile.name,
          mimeType: labelFile.type,
          note: labelNote,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'Upload failed');
      toastSuccess('Courier label uploaded successfully!');
      closeLabelModal();
      onRefresh(); // Refresh the orders list
    } catch (err: any) {
      toastError(err?.message || 'Failed to upload label.');
    } finally {
      setUploadingLabel(null);
    }
  }

  // Delete a label
  async function deleteLabel(orderId: string, labelId: string) {
    if (!window.confirm('Are you sure you want to delete this label?')) return;
    try {
      const res = await fetch(`/api/admin/courier-orders/${orderId}/label/${labelId}`, {
        method: 'DELETE',
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'Delete failed');
      toastSuccess('Label deleted.');
      onRefresh();
    } catch (err: any) {
      toastError(err?.message || 'Failed to delete label.');
    }
  }

  // Save tracking ID
  async function saveTrackingId(order: any, nextTracking: string) {
    const orderId = String(order.id || order.order_number || '').trim();
    if (!orderId) return;
    setSavingTracking(orderId);
    try {
      const res = await fetch(`/api/admin/courier-orders/${encodeURIComponent(orderId)}/tracking`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          tracking_id: nextTracking.trim(),
          store_slug: order.store_slug || '',
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || data?.ok === false) {
        throw new Error(data?.error || `Could not save tracking ID (HTTP ${res.status}).`);
      }
      toastSuccess(`Tracking ID saved: ${nextTracking.trim() || 'Cleared'}`);
      setEditingTrackingId(null);
      setTrackingInputValue('');
      onRefresh();
    } catch (err: any) {
      toastError(err?.message || 'Failed to save tracking ID.');
    } finally {
      setSavingTracking(null);
    }
  }

  // Open Send Message Modal
  function openMessageModal(order: any) {
    const orderId = String(order.id || order.order_number || '');
    const currentStatus = order.courier_status || (order.courier_booked ? 'dispatched' : 'sent_to_courier');
    const trackingCode = order.tracking_id || order.courier_tracking || order.trackingCode || '';
    const labels = Array.isArray(order.courier_labels) ? order.courier_labels : [];
    const latestLabelId = labels.length > 0 ? (labels[labels.length - 1]?.id || '') : '';

    setShowMessageModal({
      order,
      orderId,
      orderNumber: order.order_number || orderId,
      storeName: order.store_name || order.storeName || order.vendor_name || 'Store',
      storeSlug: order.store_slug || '',
      merchantPhone: order.merchant_phone || order.merchantPhone || '',
      merchantEmail: order.merchant_email || order.merchantEmail || '',
      status: currentStatus,
      trackingCode,
      note: '',
      selectedLabelId: latestLabelId,
      labels,
    });
    setMessageResultDirectLink(null);
  }

  // Send message to merchant via email & WhatsApp
  async function sendMessageToMerchant() {
    if (!showMessageModal) return;
    const { orderId, status, trackingCode, note, selectedLabelId, storeSlug, merchantPhone } = showMessageModal;
    setSendingMessage(true);
    try {
      const res = await fetch(`/api/admin/courier-orders/${encodeURIComponent(orderId)}/notify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          status,
          tracking_id: trackingCode,
          note,
          label_id: selectedLabelId,
          store_slug: storeSlug,
          merchant_phone: merchantPhone,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || data?.ok === false) {
        throw new Error(data?.error || `Failed to send update (HTTP ${res.status}).`);
      }

      if (data?.directLink) {
        setMessageResultDirectLink(data.directLink);
      }

      let infoParts: string[] = [];
      if (data?.merchant_notify?.email?.ok) infoParts.push('Email sent');
      if (data?.merchant_notify?.whatsapp?.ok) infoParts.push('WhatsApp sent');
      if (data?.label_attached) infoParts.push('Label attached');

      const outcomeText = infoParts.length > 0 ? infoParts.join(', ') : 'Notification processed';
      toastSuccess(`${outcomeText}!`);
      onRefresh();
    } catch (err: any) {
      toastError(err?.message || 'Could not send merchant notification.');
    } finally {
      setSendingMessage(false);
    }
  }

  // Fetch labels for an order
  async function fetchLabels(orderId: string): Promise<any[]> {
    try {
      const res = await fetch(`/api/admin/courier-orders/${orderId}/labels`);
      const data = await res.json();
      return data.labels || [];
    } catch {
      return [];
    }
  }

  // Render label thumbnails/previews
  function renderLabels(order: any) {
    const labels = order.courier_labels || [];
    if (labels.length === 0) return <span className="text-slate-500 text-xs">No labels</span>;

    return (
      <div className="flex flex-wrap gap-1.5">
        {labels.map((label: any) => (
          <div key={label.id} className="relative group inline-flex flex-col items-center gap-1 bg-[#181B26] border border-[#2E3548] rounded-lg p-1.5 min-w-[70px]">
            {label.mimeType === 'application/pdf' ? (
              <FileText className="w-5 h-5 text-red-400" />
            ) : (
              label.file ? (
                <img
                  src={`data:${label.mimeType};base64,${label.file}`}
                  alt={label.filename}
                  className="w-10 h-10 object-cover rounded cursor-zoom-in"
                  onClick={() => window.open(`data:${label.mimeType};base64,${label.file}`, '_blank')}
                />
              ) : (
                <div className="w-10 h-10 bg-slate-700 rounded flex items-center justify-center">
                  <FileText className="w-4 h-4 text-slate-500" />
                </div>
              )
            )}
            <span className="text-[9px] text-slate-400 truncate max-w-[80px] text-center" title={label.filename}>
              {label.filename}
            </span>
            {label.note && (
              <span className="text-[9px] text-slate-500 truncate max-w-[80px] text-center" title={label.note}>
                {label.note}
              </span>
            )}
            <button
              onClick={() => deleteLabel(order.id || order.order_number, label.id)}
              className="absolute top-0.5 right-0.5 opacity-0 group-hover:opacity-100 transition-opacity p-0.5 text-red-400 hover:text-red-300 rounded"
              title="Delete label"
            >
              <XCircle className="w-3.5 h-3.5" />
            </button>
          </div>
        ))}
      </div>
    );
  }

  if (courierOrdersLoading) {
    return (
      <div className="bg-[#202533] border border-[#2E3548] rounded-2xl p-6 text-center">
        <p className="text-slate-400">Loading courier orders…</p>
      </div>
    );
  }

  return (
    <div className="bg-[#181B26] border border-[#2E3548] rounded-2xl p-6 space-y-6">
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <div>
          <h3 className="text-base font-bold text-white flex items-center gap-2">
            <ShoppingBag className="w-5 h-5 text-indigo-400" />
            <span>Courier Orders List</span>
          </h3>
          <p className="text-xs text-slate-400 mt-1">
            Dispatched orders with merchant/store identification. Each row shows the
            store name, slug, merchant phone, pickup address and dispatch status.
            Click the label icon to upload/manage courier labels.
          </p>
        </div>
        <div className="text-right">
          <button
            onClick={onRefresh}
            className="bg-indigo-600 hover:bg-indigo-500 text-white font-bold px-4 py-2.5 rounded-xl text-xs inline-flex items-center gap-2 transition shadow-lg shadow-indigo-600/20 cursor-pointer"
          >
            <Loader2 className="w-4 h-4" />
            <span>Refresh</span>
          </button>
          <span className="text-slate-400 ml-2 text-xs">
            {courierOrders.length} orders
          </span>
        </div>
      </div>

      {/* A failed refresh is shown ABOVE the table, never instead of it: the
          rows already loaded stay visible and the reason is still readable. */}
      {courierOrdersError && (
        <div className="bg-red-500/10 border border-red-500/30 text-red-300 rounded-xl px-3 py-2 text-xs">
          {courierOrdersError}
        </div>
      )}

      <div className="overflow-x-auto border border-[#2E3548] rounded-xl bg-[#202533]/40">
        <table className="w-full text-left text-xs">
          <thead className="bg-[#202533] text-slate-400 uppercase font-semibold border-b border-[#2E3548]">
            <tr>
              <th className="p-3.5 font-black text-[10px]">#</th>
              <th className="p-3.5 font-black text-[10px]">Customer</th>
              <th className="p-3.5 font-black text-[10px]">Merchant (Seller)</th>
              <th className="p-3.5 font-black text-[10px]">Amount BDT</th>
              <th className="p-3.5 font-black text-[10px]">Payment Method</th>
              <th className="p-3.5 font-black text-[10px]">Tracking ID</th>
              <th className="p-3.5 font-black text-[10px]">Ordered</th>
              <th className="p-3.5 font-black text-[10px]">Status</th>
              <th className="p-3.5 font-black text-[10px]">Labels</th>
              <th className="p-3.5 font-black text-[10px]">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#2E3548]">
            {courierOrders.length === 0 ? (
              <tr>
                <td colSpan={10} className="p-12 text-center text-slate-500">
                  <div className="w-12 h-12 bg-[#202533] rounded-full flex items-center justify-center mx-auto mb-3 text-slate-600">
                    <ShoppingBag className="w-6 h-6" />
                  </div>
                  <p className="font-bold uppercase text-[10px] tracking-widest">No courier orders yet</p>
                </td>
              </tr>
            ) : (
              courierOrders.map((order) => (
                <tr key={order.id || order.order_number} className="hover:bg-[#202533]/50 transition">
                  <td className="p-3.5 font-mono font-bold text-xs text-white">
                    {order.order_number || '—'}
                  </td>
                  <td className="p-3.5 text-white">
                    {order.customer_name || '—'}
                  </td>
                  <td className="p-3.5">
                    <div className="font-semibold text-slate-200">{order.store_name || order.storeName || order.vendor_name || 'Store'}</div>
                    {(() => {
                      /* Suppress stale courier errors (e.g. 401 Account not active) when
                         the order already has a tracking ID, an active courier status, or
                         belongs to MyStore. The backend also clears these, but the
                         client-side guard prevents flicker before the next data refresh. */
                      const rawErr = order.courier_last_error || '';
                      const isStale401 = /account is not active|401/i.test(rawErr);
                      const hasTracking = !!(order.tracking_id || order.courier_tracking || order.trackingCode);
                      const activeStatuses = ['dispatched', 'sent_to_courier', 'pickup_confirmed', 'in_transit', 'delivered'];
                      const isActive = activeStatuses.includes(String(order.courier_status || '').toLowerCase());
                      const isMyStore = String(order.store_slug || order.storeSlug || '').toLowerCase() === 'mystore';
                      const showError = rawErr && !(isStale401 && (hasTracking || isActive || isMyStore));
                      const showManual = !showError && order.needs_manual_entry && !hasTracking && !isActive;
                      if (showError) {
                        return (
                          <div className="text-[10px] text-amber-400/90 max-w-[200px] truncate" title={rawErr}>
                            ⚠ {rawErr}
                          </div>
                        );
                      }
                      if (showManual) {
                        return (
                          <div className="text-[10px] text-amber-400/90 max-w-[200px] truncate" title="Manual entry required">
                            ⚠ Manual entry required
                          </div>
                        );
                      }
                      return null;
                    })()}
                    {order.store_slug && (
                      <div className="text-[10px] text-slate-500 truncate max-w-[180px]">{order.store_slug}</div>
                    )}
                    {order.store_code && (
                      <div className="text-[10px] text-slate-400 font-mono">{order.store_code}</div>
                    )}
                    {order.merchant_phone && (
                      <div className="text-[10px] text-slate-400 font-mono">{order.merchant_phone}</div>
                    )}
                    {order.pickup_address && (
                      <div className="text-[10px] text-slate-500 whitespace-pre-wrap">{formatAddress(order.pickup_address)}</div>
                    )}
                  </td>
                  <td className="p-3.5 font-extrabold text-[#00D68F] text-xs">
                    ৳{toNumber(order.totalBDT ?? order.amount ?? order.total_price ?? order.cod_amount)}
                  </td>
                  <td className="p-3.5 text-slate-400 text-xs capitalize">
                    {order.paymentMethod || order.payment_method || '—'}
                  </td>
                  <td className="p-3.5">
                    {(() => {
                      const oid = String(order.id || order.order_number || '');
                      const currentTracking = order.tracking_id || order.courier_tracking || order.trackingCode || '';
                      const isEditing = editingTrackingId === oid;
                      const isSaving = savingTracking === oid;

                      if (isEditing) {
                        return (
                          <div className="flex items-center gap-1">
                            <input
                              type="text"
                              value={trackingInputValue}
                              onChange={(e) => setTrackingInputValue(e.target.value)}
                              placeholder="Enter tracking ID"
                              disabled={isSaving}
                              autoFocus
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') saveTrackingId(order, trackingInputValue);
                                if (e.key === 'Escape') { setEditingTrackingId(null); setTrackingInputValue(''); }
                              }}
                              className="bg-[#101420] border border-emerald-500/50 text-emerald-400 font-mono text-xs px-2 py-1 rounded w-[120px] outline-none focus:border-emerald-400"
                            />
                            <button
                              onClick={() => saveTrackingId(order, trackingInputValue)}
                              disabled={isSaving}
                              className="bg-emerald-500 hover:bg-emerald-400 text-slate-950 p-1 rounded disabled:opacity-50 cursor-pointer"
                              title="Save Tracking ID"
                            >
                              {isSaving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                            </button>
                            <button
                              onClick={() => { setEditingTrackingId(null); setTrackingInputValue(''); }}
                              disabled={isSaving}
                              className="bg-slate-600 hover:bg-slate-500 text-white p-1 rounded disabled:opacity-50 cursor-pointer"
                              title="Cancel"
                            >
                              <XCircle className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        );
                      }

                      return (
                        <div className="flex items-center gap-1.5 group">
                          {currentTracking ? (
                            <span className="font-mono bg-[#181B26] text-emerald-400 px-2 py-1 rounded border border-[#2E3548] font-bold text-xs">
                              {currentTracking}
                            </span>
                          ) : (
                            <span className="text-slate-500 text-xs">—</span>
                          )}
                          <button
                            onClick={() => { setEditingTrackingId(oid); setTrackingInputValue(currentTracking); }}
                            className="opacity-0 group-hover:opacity-100 bg-[#202533] hover:bg-[#282E3F] text-slate-300 border border-[#3A435E] p-1 rounded transition cursor-pointer"
                            title={currentTracking ? 'Edit Tracking ID' : 'Add Tracking ID'}
                          >
                            <Pencil className="w-3 h-3" />
                          </button>
                        </div>
                      );
                    })()}
                  </td>
                  <td className="p-3.5 text-slate-400 text-xs font-mono">
                    {new Date(order.createdAt || order.created_at || 0).toLocaleDateString() || '—'}
                  </td>
                  <td className="p-3.5 text-right">
                    {/* Courier / pickup status — editable, so Admin can move an
                        order through pending → sent → pickup → transit →
                        delivered. Saved through PATCH /api/admin/orders/:id/status,
                        which mirrors the value onto the merchant's order too. */}
                    <select
                      value={order.courier_status || (order.courier_booked ? 'dispatched' : 'sent_to_courier')}
                      disabled={updatingStatus === (order.id || order.order_number)}
                      onChange={(e) => updateCourierStatus(order, e.target.value)}
                      className={`w-full max-w-[150px] cursor-pointer rounded-lg border px-2 py-1.5 text-[10px] font-bold uppercase tracking-wider outline-none disabled:opacity-60 ${
                        COURIER_STATUS_STYLES[order.courier_status || 'dispatched'] || COURIER_STATUS_STYLES.dispatched
                      }`}
                      title="Update courier / pickup status"
                    >
                      {COURIER_STATUS_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value} className="bg-[#181B26] text-slate-100 normal-case">
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="p-3.5">
                    <div className="flex items-center gap-2">
                      {renderLabels(order)}
                      <button
                        onClick={() => openLabelModal(order)}
                        disabled={uploadingLabel === (order.id || order.order_number)}
                        className="bg-[#202533] hover:bg-[#282E3F] text-slate-200 border border-[#3A435E] px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                        title="Upload/Manage Courier Labels"
                      >
                        <FileText className="w-3.5 h-3.5" />
                        <span>Labels</span>
                        {(order.courier_labels?.length || 0) > 0 && (
                          <span className="bg-emerald-500/20 text-emerald-400 font-black text-[9px] px-1.5 py-0.5 rounded-full">
                            {order.courier_labels.length}
                          </span>
                        )}
                      </button>
                    </div>
                  </td>
                  {/* Actions column — Send Message to Merchant */}
                  <td className="p-3.5">
                    <button
                      onClick={() => openMessageModal(order)}
                      className="bg-sky-600 hover:bg-sky-500 text-white border border-sky-500/50 px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 transition cursor-pointer whitespace-nowrap"
                      title="Send status update with label to merchant via Email & WhatsApp"
                    >
                      <Send className="w-3.5 h-3.5" />
                      <span>Send Message</span>
                    </button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {/* Label Upload Modal */}
      {showLabelModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onClick={closeLabelModal}>
          <div className="bg-[#181B26] border border-[#2E3548] rounded-2xl p-6 w-full max-w-md" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-base font-bold text-white flex items-center gap-2">
                <FileText className="w-5 h-5 text-emerald-400" />
                <span>Upload Courier Label</span>
              </h3>
              <button onClick={closeLabelModal} className="text-slate-400 hover:text-white p-1 rounded">
                <XCircle className="w-5 h-5" />
              </button>
            </div>
            <p className="text-xs text-slate-400 mb-4">
              Order: <span className="font-mono text-white">{showLabelModal.orderNumber}</span>
            </p>
            <div className="space-y-4">
              <div>
                <label className="block text-xs text-slate-400 mb-1.5">Select File (Image or PDF, max 5MB)</label>
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp,application/pdf"
                  onChange={handleFileChange}
                  className="w-full bg-[#101420] border border-[#2E3542] rounded-xl px-3 py-2 text-white text-xs file:mr-3 file:px-3 file:py-1.5 file:border-none file:bg-emerald-500 file:text-white file:font-bold file:rounded-lg cursor-pointer"
                />
                {labelPreview && (
                  <div className="mt-2 relative max-h-48">
                    {labelFile?.type === 'application/pdf' ? (
                      <div className="bg-slate-800 border border-slate-700 rounded-lg p-3 flex items-center gap-2">
                        <FileText className="w-8 h-8 text-red-400" />
                        <span className="text-xs text-slate-300 truncate">{labelFile.name}</span>
                      </div>
                    ) : (
                      <img
                        src={labelPreview}
                        alt="Preview"
                        className="max-w-full max-h-48 rounded-lg border border-[#2E3548] object-contain"
                      />
                    )}
                  </div>
                )}
              </div>
              <div>
                <label className="block text-xs text-slate-400 mb-1.5">Note (optional)</label>
                <textarea
                  value={labelNote}
                  onChange={(e) => setLabelNote(e.target.value)}
                  placeholder="e.g. Courier pickup receipt, waybill, etc."
                  rows={2}
                  className="w-full bg-[#101420] border border-[#2E3548] rounded-xl px-3 py-2 text-white text-xs focus:border-emerald-500 outline-none resize-none"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 mt-6">
              <button
                onClick={closeLabelModal}
                className="bg-slate-700 hover:bg-slate-600 text-white font-bold px-4 py-2 rounded-xl text-xs transition"
              >
                Cancel
              </button>
              <button
                onClick={uploadLabel}
                disabled={!labelFile || uploadingLabel === showLabelModal.orderId}
                className="bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold px-4 py-2 rounded-xl text-xs transition disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2"
              >
                {uploadingLabel === showLabelModal.orderId ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Uploading...</span>
                  </>
                ) : (
                  <>
                    <FileText className="w-4 h-4" />
                    <span>Upload Label</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Send Message to Merchant Modal */}
      {showMessageModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onClick={() => { setShowMessageModal(null); setMessageResultDirectLink(null); }}>
          <div className="bg-[#181B26] border border-[#2E3548] rounded-2xl p-6 w-full max-w-lg max-h-[90vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-base font-bold text-white flex items-center gap-2">
                <Send className="w-5 h-5 text-sky-400" />
                <span>Send Message to Merchant</span>
              </h3>
              <button onClick={() => { setShowMessageModal(null); setMessageResultDirectLink(null); }} className="text-slate-400 hover:text-white p-1 rounded">
                <XCircle className="w-5 h-5" />
              </button>
            </div>

            {/* Order info */}
            <div className="bg-[#101420] border border-[#2E3548] rounded-xl p-3 mb-4 space-y-1">
              <div className="flex justify-between text-xs">
                <span className="text-slate-400">Order</span>
                <span className="font-mono text-white font-bold">{showMessageModal.orderNumber}</span>
              </div>
              <div className="flex justify-between text-xs">
                <span className="text-slate-400">Store</span>
                <span className="text-white">{showMessageModal.storeName}</span>
              </div>
              {showMessageModal.merchantPhone && (
                <div className="flex justify-between text-xs">
                  <span className="text-slate-400">Phone / WhatsApp</span>
                  <span className="text-sky-300 font-mono">{showMessageModal.merchantPhone}</span>
                </div>
              )}
              {showMessageModal.merchantEmail && (
                <div className="flex justify-between text-xs">
                  <span className="text-slate-400">Email</span>
                  <span className="text-sky-300">{showMessageModal.merchantEmail}</span>
                </div>
              )}
            </div>

            {/* Status */}
            <div className="mb-3">
              <label className="block text-xs text-slate-400 mb-1.5">Status</label>
              <select
                value={showMessageModal.status}
                onChange={(e) => setShowMessageModal({ ...showMessageModal, status: e.target.value })}
                className="w-full bg-[#101420] border border-[#2E3548] rounded-xl px-3 py-2 text-white text-xs font-bold uppercase tracking-wider outline-none focus:border-sky-500"
              >
                {COURIER_STATUS_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value} className="bg-[#181B26]">
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            {/* Tracking Code */}
            <div className="mb-3">
              <label className="block text-xs text-slate-400 mb-1.5">Tracking / Token Code</label>
              <input
                type="text"
                value={showMessageModal.trackingCode}
                onChange={(e) => setShowMessageModal({ ...showMessageModal, trackingCode: e.target.value })}
                placeholder="Enter tracking ID or token code"
                className="w-full bg-[#101420] border border-[#2E3548] rounded-xl px-3 py-2 text-emerald-400 font-mono text-xs outline-none focus:border-sky-500"
              />
            </div>

            {/* Custom Note */}
            <div className="mb-3">
              <label className="block text-xs text-slate-400 mb-1.5">Custom Note (optional)</label>
              <textarea
                value={showMessageModal.note}
                onChange={(e) => setShowMessageModal({ ...showMessageModal, note: e.target.value })}
                placeholder="e.g. Your parcel is on its way! Expected delivery by tomorrow."
                rows={2}
                className="w-full bg-[#101420] border border-[#2E3548] rounded-xl px-3 py-2 text-white text-xs outline-none focus:border-sky-500 resize-none"
              />
            </div>

            {/* Label / Token attachment */}
            <div className="mb-4">
              <label className="block text-xs text-slate-400 mb-1.5">Attach Token / Label</label>
              {showMessageModal.labels.length > 0 ? (
                <div className="space-y-1.5">
                  {showMessageModal.labels.map((label: any) => (
                    <label key={label.id || label.filename} className="flex items-center gap-2 bg-[#101420] border border-[#2E3548] rounded-lg p-2 cursor-pointer hover:border-sky-500/50 transition">
                      <input
                        type="radio"
                        name="msgLabel"
                        checked={showMessageModal.selectedLabelId === (label.id || label.filename)}
                        onChange={() => setShowMessageModal({ ...showMessageModal, selectedLabelId: label.id || label.filename })}
                        className="accent-sky-500"
                      />
                      {label.mimeType === 'application/pdf' ? (
                        <FileText className="w-4 h-4 text-red-400 flex-shrink-0" />
                      ) : (
                        label.file ? (
                          <img src={`data:${label.mimeType};base64,${label.file}`} alt={label.filename} className="w-8 h-8 object-cover rounded flex-shrink-0" />
                        ) : (
                          <FileText className="w-4 h-4 text-slate-500 flex-shrink-0" />
                        )
                      )}
                      <span className="text-xs text-slate-300 truncate">{label.filename}</span>
                      {label.note && <span className="text-[9px] text-slate-500 truncate">({label.note})</span>}
                    </label>
                  ))}
                  <label className="flex items-center gap-2 bg-[#101420] border border-[#2E3548] rounded-lg p-2 cursor-pointer hover:border-sky-500/50 transition">
                    <input
                      type="radio"
                      name="msgLabel"
                      checked={!showMessageModal.selectedLabelId}
                      onChange={() => setShowMessageModal({ ...showMessageModal, selectedLabelId: '' })}
                      className="accent-sky-500"
                    />
                    <span className="text-xs text-slate-400">No label / token attachment</span>
                  </label>
                </div>
              ) : (
                <div className="text-xs text-slate-500 bg-[#101420] border border-[#2E3548] rounded-lg p-3">
                  No courier labels uploaded for this order. Upload a label first from the Labels column.
                </div>
              )}
            </div>

            {/* WhatsApp direct link result */}
            {messageResultDirectLink && (
              <div className="mb-4 bg-emerald-500/10 border border-emerald-500/30 rounded-xl p-3">
                <p className="text-xs text-emerald-400 font-bold mb-2 flex items-center gap-1.5">
                  <MessageCircle className="w-4 h-4" />
                  One-click WhatsApp (wa.me):
                </p>
                <a
                  href={messageResultDirectLink}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-xs text-sky-300 underline break-all hover:text-sky-200"
                >
                  {messageResultDirectLink.length > 100 ? messageResultDirectLink.slice(0, 100) + '…' : messageResultDirectLink}
                </a>
                <div className="mt-2">
                  <a
                    href={messageResultDirectLink}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold px-4 py-2 rounded-xl text-xs transition"
                  >
                    <MessageCircle className="w-4 h-4" />
                    Open WhatsApp Now
                  </a>
                </div>
              </div>
            )}

            {/* Action buttons */}
            <div className="flex justify-end gap-2 mt-2">
              <button
                onClick={() => { setShowMessageModal(null); setMessageResultDirectLink(null); }}
                className="bg-slate-700 hover:bg-slate-600 text-white font-bold px-4 py-2 rounded-xl text-xs transition"
              >
                Cancel
              </button>
              <button
                onClick={sendMessageToMerchant}
                disabled={sendingMessage}
                className="bg-sky-600 hover:bg-sky-500 text-white font-bold px-4 py-2 rounded-xl text-xs transition disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2"
              >
                {sendingMessage ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Sending…</span>
                  </>
                ) : (
                  <>
                    <Send className="w-4 h-4" />
                    <span>Send Email & WhatsApp</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export const SuperAdminPortalView: React.FC<SuperAdminPortalViewProps> = ({
  currentMerchant,
  onUpdateMerchant,
  adminPaymentConfig,
  onUpdateAdminPaymentConfig,
  pendingRequests,
  onUpdatePendingRequests,
  themePurchaseRequests = [],
  onUpdateThemePurchaseRequests,
  allMerchants,
  onUpdateAllMerchants,
  onSwitchToMerchantPortal,
  onLoginAsMerchant,
  platformSettings,
  onUpdatePlatformSettings,
  platformAnnouncement,
  onUpdatePlatformAnnouncement,
  platformPlans,
  onUpdatePlatformPlans,
  platformThemes,
  onUpdatePlatformThemes,
  supportTickets,
  onUpdateSupportTickets,
  platformAddons,
  onUpdatePlatformAddons,
  auditLogs,
  onUpdateAuditLogs,
  securitySettings,
  onUpdateSecuritySettings,
  broadcastHistory,
  onUpdateBroadcastHistory,
  automationSettings,
  onUpdateAutomationSettings,
  adminTeam,
  onUpdateAdminTeam,
  rolePermissions,
  onUpdateRolePermissions
}) => {
  const toast = useToast();
  const [activeSubTab, setActiveSubTab] = useState<'analytics' | 'gateways' | 'approvals' | 'orders' | 'payouts' | 'merchants' | 'settings' | 'announcements' | 'plans' | 'themes' | 'support' | 'addons' | 'security' | 'broadcast' | 'team' | 'marketplace' | 'taxonomy' | 'logistics' | 'courier_dispatch' | 'courier_orders'>('analytics');
  const [openCategory, setOpenCategory] = useState<string | null>(null);

  /*
   * Order payment verification queue — READ-ONLY status view.
   *
   * Approve/reject now happens from the inline buttons on the Telegram alert
   * (POST /api/admin/telegram-webhook), so the manual action handlers and the
   * per-row "verifying" bookkeeping were removed. This list still polls so an
   * admin sees what is outstanding and watches decided rows drop off.
   */
  const [verificationOrders, setVerificationOrders] = useState<Order[]>([]);
  const [verificationLoading, setVerificationLoading] = useState(false);
  const [processingVerificationId, setProcessingVerificationId] = useState<string | null>(null);

  // Courier Orders List state — dispatched orders with merchant/store info
  const [courierOrders, setCourierOrders] = useState<any[]>([]);
  const [courierOrdersLoading, setCourierOrdersLoading] = useState(false);
  const [courierOrdersError, setCourierOrdersError] = useState<string | null>(null);

  // Fetch courier orders with merchant/store info for admin visibility
  const fetchCourierOrders = useCallback(async () => {
    setCourierOrdersLoading(true);
    setCourierOrdersError(null);
    try {
      const res = await fetch('/api/admin/courier-orders?limit=1000', {
        headers: { Accept: 'application/json' },
        cache: 'no-store',
      });
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new Error(text || `HTTP ${res.status}`);
      }
      const data = await res.json().catch(() => null);
      const orders = Array.isArray(data?.orders) ? data.orders : Array.isArray(data) ? data : [];
      setCourierOrders(orders);
    } catch (err: any) {
      setCourierOrdersError(err?.message || 'Could not load courier orders.');
      console.warn('[SuperAdmin] courier orders fetch warning:', err?.message || err);
    } finally {
      setCourierOrdersLoading(false);
    }
  }, []);

  useEffect(() => {
    if (activeSubTab === 'courier_orders') void fetchCourierOrders();
  }, [activeSubTab, fetchCourierOrders]);

  // New modal state for creating merchant
  const [isCreateMerchantModalOpen, setIsCreateMerchantModalOpen] = useState(false);
  const [merchantSlugEditTarget, setMerchantSlugEditTarget] = useState<AdminMerchantRow | null>(null);
  const [merchantSlugEditFallback, setMerchantSlugEditFallback] = useState(false);
  const [merchantSlugInput, setMerchantSlugInput] = useState('');
  const [isSavingMerchantSlug, setIsSavingMerchantSlug] = useState(false);
  const [merchantSlugError, setMerchantSlugError] = useState<string | null>(null);
  const [newMerchantForm, setNewMerchantForm] = useState({
    storeName: '',
    email: '',
    plan: 'free_trial' as SubscriptionPlanId,
    expiryDays: 30
  });

  // Local state for platform settings form
  const [settingsForm, setSettingsForm] = useState<PlatformSettings>(platformSettings);
  const [announcementForm, setAnnouncementForm] = useState<PlatformAnnouncement>(platformAnnouncement);
  const [plansForm, setPlansForm] = useState<SubscriptionPlan[]>(platformPlans);

  // Keep the forms in sync with the database-backed values. The parent hydrates
  // platformSettings / platformAnnouncement asynchronously on mount (Supabase +
  // MongoDB), so without this effect the form would keep showing the seed data
  // and a save would overwrite the loaded configuration.
  useEffect(() => {
    // Normalise a legacy placeholder support email to the official inbox so the
    // Admin Panel form always shows (and re-saves) the canonical address.
    const email = String((platformSettings as any)?.supportEmail || '').trim();
    if (!email || /^support@zid\.com$/i.test(email)) {
      setSettingsForm({ ...(platformSettings as any), supportEmail: SUPPORT_EMAIL });
    } else {
      setSettingsForm(platformSettings);
    }
  }, [platformSettings]);

  useEffect(() => {
    setAnnouncementForm(platformAnnouncement);
  }, [platformAnnouncement]);

  // The plan catalogue is hydrated from Supabase/MongoDB after mount; mirror it
  // into the configurator form so admin edits are made against the live data.
  // Sorted by the SAME resolver the merchant grid uses, so the editor shows the
  // ladder exactly as merchants see it — otherwise "display order 1" is
  // invisible while the admin is trying to set it.
  useEffect(() => {
    setPlansForm(sortPlansByTier(platformPlans));
  }, [platformPlans]);

  // Order payment verification queue — every order whose payment is awaiting
  // the admin's TrxID decision, across ALL merchants. No store scope: the
  // super admin verifies platform wallet payments wherever they originated.
  const fetchVerificationOrders = useCallback(async () => {
    setVerificationLoading(true);
    try {
      const res = await fetch('/api/admin/orders?payment_status=pending_verification&limit=500', {
        headers: { Accept: 'application/json' },
        cache: 'no-store',
      });
      const data = await res.json().catch(() => null);
      const rows = Array.isArray(data) ? data : Array.isArray(data?.orders) ? data.orders : [];
      const degraded = res.headers.get('X-Orders-Degraded') === 'true';
      if (!res.ok || (degraded && rows.length === 0)) {
        console.warn('[SuperAdmin] keeping previous verification queue after degraded response');
        return;
      }
      /*
       * The SERVER decides what belongs in the verification queue.
       *
       * The old client-side filter only accepted `/pending[_-]?verification/`,
       * so a row the API correctly returned under a bare `pending` (legacy /
       * manual orders) was silently thrown away AFTER the fetch — the panel said
       * "No payments awaiting verification" while the database held unpaid
       * orders. Only rows already resolved (paid/voided/refunded) are excluded
       * here, which is the one thing the queue must never show.
       */
      const orders = rows
        .map((o: any) => o)
        .filter((o: any) => {
          const status = String(o?.paymentStatus ?? o?.payment_status ?? '').trim().toLowerCase();
          return !/^(paid|voided|refunded|cancelled|canceled|failed|completed)$/.test(status);
        })
        .sort((a: any, b: any) => new Date(b?.created_at ?? b?.createdAt ?? 0).getTime() - new Date(a?.created_at ?? a?.createdAt ?? 0).getTime());
      setVerificationOrders(orders);
    } catch (err: any) {
      console.warn('[SuperAdmin] verification orders fetch warning:', err?.message || err);
      // Keep the last successful queue visible during transient API failures.
    } finally {
      setVerificationLoading(false);
    }
  }, []);

  useEffect(() => {
    if (activeSubTab !== 'orders') return;
    void fetchVerificationOrders();
    const interval = setInterval(() => {
      void fetchVerificationOrders();
    }, 5000);
    return () => clearInterval(interval);
  }, [activeSubTab, fetchVerificationOrders]);

  const [saveSuccess, setSaveSuccess] = useState<string | null>(null);
  const [isTeamModalOpen, setIsTeamModalOpen] = useState(false);
  const [editingMemberId, setEditingMemberId] = useState<string | null>(null);
  const [memberForm, setMemberForm] = useState<Partial<AdminTeamMember>>({
    fullName: '',
    email: '',
    role: 'Support Lead',
    status: 'Active'
  });
  const [analyticsSummary, setAnalyticsSummary] = useState<string>('');
  const [isGeneratingSummary, setIsGeneratingSummary] = useState(false);
  // Set when the AI endpoint could not be reached (e.g. 404 on an older
  // deployment). The panel then shows a clearly-labelled inline notice instead
  // of silently printing "Failed to generate summary".
  const [summaryError, setSummaryError] = useState<string | null>(null);

  // Platform-wide analytics fetched from GET /api/admin/analytics. The stat
  // cards, top-stores table and recent-renewals table all read from this single
  // payload so the whole tab reflects one consistent aggregation snapshot.
  const [platformAnalytics, setPlatformAnalytics] = useState<PlatformAnalyticsPayload | null>(null);
  const [isLoadingAnalytics, setIsLoadingAnalytics] = useState(false);
  const [analyticsError, setAnalyticsError] = useState<string | null>(null);
  const [supportDraft, setSupportDraft] = useState<string>('');
  const [isGeneratingReply, setIsGeneratingReply] = useState(false);
  const [broadcastDraft, setBroadcastDraft] = useState<string>('');
  const [isGeneratingBroadcast, setIsGeneratingBroadcast] = useState(false);

  const handleOpenAddMember = () => {
    setEditingMemberId(null);
    setMemberForm({
      fullName: '',
      email: '',
      role: 'Support Lead',
      status: 'Active'
    });
    setIsTeamModalOpen(true);
  };

  const handleSaveMember = (e: React.FormEvent) => {
    e.preventDefault();
    if (editingMemberId) {
      onUpdateAdminTeam(prev => prev.map(m => m.id === editingMemberId ? { ...m, ...memberForm } as AdminTeamMember : m));
      setSaveSuccess('Team member updated successfully.');
    } else {
      const newMember: AdminTeamMember = {
        id: `adm-${Date.now()}`,
        fullName: memberForm.fullName || '',
        email: memberForm.email || '',
        role: memberForm.role as any,
        lastActive: 'Never',
        status: memberForm.status as any
      };
      onUpdateAdminTeam(prev => [newMember, ...prev]);
      setSaveSuccess('New team member invited.');
    }
    setIsTeamModalOpen(false);
    setTimeout(() => setSaveSuccess(null), 3000);
  };

  const toggleMemberStatus = (id: string) => {
    onUpdateAdminTeam(prev => prev.map(m => m.id === id ? { ...m, status: m.status === 'Active' ? 'Inactive' : 'Active' } : m));
  };

  // Permanently remove a team member. The parent's onUpdateAdminTeam diffs the
  // list and deletes the removed member from Supabase/MongoDB.
  const handleRemoveMember = (member: AdminTeamMember) => {
    if (!window.confirm(`Remove ${member.fullName || member.email} from the admin team? This deletes the record from the database.`)) return;
    onUpdateAdminTeam(prev => prev.filter(m => m.id !== member.id));
    setSaveSuccess(`${member.fullName || member.email} removed from the team.`);
    setTimeout(() => setSaveSuccess(null), 3000);
  };

  const handleTogglePermission = (role: string, tabId: string) => {
    onUpdateRolePermissions(prev => prev.map(rp => {
      if (rp.role === role) {
        const hasTab = rp.allowedTabs.includes(tabId);
        return {
          ...rp,
          allowedTabs: hasTab ? rp.allowedTabs.filter(t => t !== tabId) : [...rp.allowedTabs, tabId]
        };
      }
      return rp;
    }));
  };
  const [logSearchQuery, setLogSearchQuery] = useState('');
  const [logSeverityFilter, setLogSeverityFilter] = useState<'All' | 'Info' | 'Warning' | 'Critical'>('All');

  // Broadcast State
  const [broadcastForm, setBroadcastForm] = useState<Partial<BroadcastMessage>>({
    audience: 'All Merchants',
    subject: '',
    type: 'Both',
    body: '',
    actionUrl: ''
  });
  const [isSendingBroadcast, setIsSendingBroadcast] = useState(false);

  const handleSendBroadcast = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!broadcastForm.subject || !broadcastForm.body) return;

    const newBroadcast: BroadcastMessage = {
      id: `bc-${Date.now()}`,
      timestamp: new Date().toISOString(),
      audience: broadcastForm.audience as any,
      subject: broadcastForm.subject,
      type: broadcastForm.type as any,
      body: broadcastForm.body,
      actionUrl: broadcastForm.actionUrl || undefined,
      status: 'Delivered'
    };

    // Persist through the same route the history table uses: it writes the
    // broadcast to Supabase/MongoDB AND fans a notification out to the merchant
    // bell. Awaiting it here (rather than only updating local state) is what
    // makes "Send Broadcast Now" actually reach the database and the bell.
    setIsSendingBroadcast(true);
    const result = await saveBroadcastDetailed(newBroadcast);
    setIsSendingBroadcast(false);

    setBroadcastForm({
      audience: 'All Merchants',
      subject: '',
      type: 'Both',
      body: '',
      actionUrl: ''
    });

    if (!result.ok) {
      toast.error('Broadcast could not be saved to the database. Check the server logs.');
      setSaveSuccess(null);
      return;
    }

    // Only mirror into the admin's local history table AFTER the save
    // succeeded, so the table never shows a broadcast that was never stored.
    onUpdateBroadcastHistory([newBroadcast, ...broadcastHistory]);

    // Tell the operator the truth about WHERE it landed: durable storage, the
    // in-process fallback, or nowhere durable at all. A green "sent" over a
    // runtime-cache-only write would hide a broken database indefinitely.
    if (result.fromCache) {
      toast.warning(
        'Broadcast is live in the merchant bell, but it was saved to the runtime cache only. Fix the database credentials before restarting the server.'
      );
      setSaveSuccess(
        `Broadcast delivered to merchant bells via the runtime cache (not saved to the database).`
      );
    } else if (result.notificationDelivered && result.emailDelivered) {
      setSaveSuccess(`Broadcast sent successfully to ${newBroadcast.audience} — in-app bell + email delivered${result.emailProvider ? ` via ${result.emailProvider}` : ''}.`);
    } else if (result.notificationDelivered && result.emailError) {
      toast.warning(`In-app notification delivered, but the email leg failed: ${result.emailError}`);
      setSaveSuccess(`Broadcast reached merchant bells, but emails failed: ${result.emailError}`);
    } else if (result.notificationDelivered) {
      setSaveSuccess(`Broadcast sent successfully to ${newBroadcast.audience}.`);
    } else {
      setSaveSuccess('Broadcast saved, but it could not reach the merchant notification bells.');
    }
    setTimeout(() => setSaveSuccess(null), 6000);
  };

  const filteredLogs = auditLogs.filter(log => {
    const matchesSearch =
      log.action.toLowerCase().includes(logSearchQuery.toLowerCase()) ||
      log.targetEntity.toLowerCase().includes(logSearchQuery.toLowerCase()) ||
      log.adminUser.toLowerCase().includes(logSearchQuery.toLowerCase());
    const matchesSeverity = logSeverityFilter === 'All' || log.severity === logSeverityFilter;
    return matchesSearch && matchesSeverity;
  });

  /**
   * PAYMENT VERIFICATION QUEUE.
   *
   * The server logs one Warning entry per marketplace wallet payment (see
   * appendAuditLog in POST /api/orders) the moment a customer submits a
   * bKash/Nagad/Rocket TrxID. Filtering on the 'Payment Bot' author + the
   * 'verification needed' marker keeps ONLY those out of the general log —
   * and because auditLogs refreshes on mount (and via Refresh Logs), the
   * panel stays close to real-time without a second endpoint.
   */
  const paymentVerificationLogs = useMemo(
    () => auditLogs.filter(log =>
      log.adminUser === 'Payment Bot' &&
      /verification needed/i.test(String(log.action || ''))
    ),
    [auditLogs],
  );

  const handleClearLogs = async () => {
    if (confirm('Are you sure you want to clear all system audit logs? This action cannot be undone.')) {
      const ok = await onUpdateAuditLogs([]);
      if (ok) {
        setSaveSuccess('System audit logs cleared successfully.');
        setTimeout(() => setSaveSuccess(null), 3000);
      } else {
        toast.error('Failed to clear audit logs — the database wipe did not complete. Logs were NOT removed.');
      }
    }
  };

  // Real-time refresh directly from the database (Supabase-first, Mongo fallback).
  // Runs when the Security & Logs tab opens and on demand via the Refresh button.
  const [isRefreshingLogs, setIsRefreshingLogs] = useState(false);
  const handleRefreshLogs = useCallback(async () => {
    setIsRefreshingLogs(true);
    try {
      const logs = await fetchAuditLogs();
      if (Array.isArray(logs)) onUpdateAuditLogs(logs);
    } catch (err: any) {
      console.warn('[SuperAdmin] audit log refresh notice:', err?.message || err);
    } finally {
      setIsRefreshingLogs(false);
    }
  }, [onUpdateAuditLogs]);

  useEffect(() => {
    if (activeSubTab === 'security') void handleRefreshLogs();
  }, [activeSubTab, handleRefreshLogs]);

  const handleExportLogs = () => {
    const headers = ['Log ID', 'Timestamp', 'Admin User', 'Action', 'Target Entity', 'IP Address', 'Severity'];
    const rows = auditLogs.map(log => [
      log.id,
      log.timestamp,
      log.adminUser,
      log.action,
      log.targetEntity,
      log.ipAddress,
      log.severity
    ]);

    const csvContent = [
      headers.join(','),
      ...rows.map(row => row.join(','))
    ].join('\n');

    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement('a');
    const url = URL.createObjectURL(blob);
    link.setAttribute('href', url);
    link.setAttribute('download', `system_audit_logs_${new Date().toISOString().split('T')[0]}.csv`);
    link.style.visibility = 'hidden';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);

    setSaveSuccess('Logs exported to CSV successfully.');
    setTimeout(() => setSaveSuccess(null), 3000);
  };

  const [isAddonModalOpen, setIsAddonModalOpen] = useState(false);
  const [editingAddonId, setEditingAddonId] = useState<string | null>(null);
  const [addonForm, setAddonForm] = useState<Partial<PlatformAddon>>({
    name: '',
    category: 'Marketing',
    pricingType: 'Free',
    price: 0,
    description: '',
    icon: 'Box',
    isPublished: true
  });

  const handleOpenAddAddon = () => {
    setEditingAddonId(null);
    setAddonForm({
      name: '',
      category: 'Marketing',
      pricingType: 'Free',
      price: 0,
      description: '',
      icon: 'Box',
      isPublished: true
    });
    setIsAddonModalOpen(true);
  };

  const handleOpenEditAddon = (addon: PlatformAddon) => {
    setEditingAddonId(addon.id);
    setAddonForm(addon);
    setIsAddonModalOpen(true);
  };

  const handleDeleteAddon = async (id: string) => {
    if (!confirm('Are you sure you want to delete this add-on?')) return;
    try {
      const res = await fetch(`/api/admin/addons/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
      });
      const data = await res.json().catch(() => null);
      if (!data || data.ok !== true) {
        toast.error('Add-on delete failed — the database could not be updated. The add-on was NOT removed.');
        return;
      }
    } catch (err: any) {
      toast.error('Add-on delete request failed — the add-on was NOT removed.');
      return;
    }
    const deleted = await onUpdatePlatformAddons(platformAddons.filter(a => a.id !== id));
    if (!deleted) {
      toast.error('Add-on removed from the database, but the catalogue could not be re-synced locally. Refresh the page.');
      return;
    }
    setSaveSuccess('Add-on deleted successfully!');
    setTimeout(() => setSaveSuccess(null), 3000);
  };

  const handleSaveAddon = async (e: React.FormEvent) => {
    e.preventDefault();
    const nextAddons = editingAddonId
      ? platformAddons.map(a => a.id === editingAddonId ? { ...a, ...addonForm } as PlatformAddon : a)
      : [{ ...addonForm, id: `addon-${Date.now()}` } as PlatformAddon, ...platformAddons];
    const ok = await onUpdatePlatformAddons(nextAddons);
    if (!ok) {
      toast.error('Add-on could not be saved to the database. Your changes were rolled back.');
      return;
    }
    setSaveSuccess(editingAddonId ? 'Add-on updated successfully!' : 'New add-on added successfully!');
    setIsAddonModalOpen(false);
    setTimeout(() => setSaveSuccess(null), 3000);
  };

  // Theme Manager States
  const [isThemeModalOpen, setIsThemeModalOpen] = useState(false);
  const [editingThemeId, setEditingThemeId] = useState<string | null>(null);
  // Live demo preview: the theme currently open in the preview modal. Rendered
  // with SAMPLE store data so an admin can preview ANY theme without logging in
  // and without a real store existing (fixes the eye-icon login redirect).
  const [previewTheme, setPreviewTheme] = useState<PlatformTheme | null>(null);
  const [themeForm, setThemeForm] = useState<Partial<PlatformTheme>>({
    name: '',
    category: 'General',
    price: 0,
    isFree: true,
    thumbnailUrl: '',
    previewUrl: '#',
    status: 'Active'
  });

  const handleOpenAddTheme = () => {
    setEditingThemeId(null);
    setThemeForm({
      name: '',
      category: 'General',
      price: 0,
      isFree: true,
      thumbnailUrl: '',
      previewUrl: '#',
      status: 'Active'
    });
    setIsThemeModalOpen(true);
  };

  const handleOpenEditTheme = (theme: PlatformTheme) => {
    setEditingThemeId(theme.id);
    setThemeForm(theme);
    setIsThemeModalOpen(true);
  };

  const handleDeleteTheme = async (id: string) => {
    if (!confirm('Are you sure you want to delete this theme?')) return;
    try {
      const res = await fetch(`/api/admin/themes/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
      });
      const data = await res.json().catch(() => null);
      if (!data || data.ok !== true) {
        toast.error('Theme delete failed — the database could not be updated. The theme was NOT removed.');
        return;
      }
    } catch (err: any) {
      toast.error('Theme delete request failed — the theme was NOT removed.');
      return;
    }
    const deleted = await onUpdatePlatformThemes(platformThemes.filter(t => t.id !== id));
    if (!deleted) {
      toast.error('Theme removed from the database, but the catalogue could not be re-synced locally. Refresh the page.');
      return;
    }
    setSaveSuccess('Theme deleted successfully!');
    setTimeout(() => setSaveSuccess(null), 3000);
  };

  const handleSaveTheme = async (e: React.FormEvent) => {
    e.preventDefault();
    const nextThemes = editingThemeId
      ? platformThemes.map(t => t.id === editingThemeId ? { ...t, ...themeForm } as PlatformTheme : t)
      : [{ ...themeForm, id: `theme-${Date.now()}` } as PlatformTheme, ...platformThemes];
    const ok = await onUpdatePlatformThemes(nextThemes);
    if (!ok) {
      toast.error('Theme could not be saved to the database. Your changes were rolled back.');
      return;
    }
    setSaveSuccess(editingThemeId ? 'Theme updated successfully!' : 'New theme added successfully!');
    setIsThemeModalOpen(false);
    setTimeout(() => setSaveSuccess(null), 3000);
  };

  // Support Tickets State
  const [selectedTicketId, setSelectedTicketId] = useState<string | null>(null);
  const [replyMessage, setReplyMessage] = useState('');
  const [ticketSearchQuery, setTicketSearchQuery] = useState('');
  const [ticketStatusFilter, setTicketStatusFilter] = useState<'All' | 'Open' | 'In Progress' | 'Resolved'>('All');

  const [approvalStatusFilter, setApprovalStatusFilter] = useState<ApprovalFilter>('Pending');
  const [selectedApprovalRequest, setSelectedApprovalRequest] = useState<any | null>(null);
  const [isApprovalDetailsModalOpen, setIsApprovalDetailsModalOpen] = useState(false);
  const [copySuccess, setCopySuccess] = useState<string | null>(null);

  // ── Approval requests wiring (MongoDB) ─────────────────────
  // Rows for the two tables below come from GET /api/admin/requests. The status
  // filter button is sent to the API so the FILTERING HAPPENS IN MONGO; the
  // localStorage-backed props are only a fallback for when the API is down.
  const [dbSubscriptionRequests, setDbSubscriptionRequests] = useState<AdminSubscriptionRequestRow[]>([]);
  const [dbThemeRequests, setDbThemeRequests] = useState<AdminThemeRequestRow[]>([]);
  const [requestCounts, setRequestCounts] = useState<AdminRequestCounts>({ all: 0, pending: 0, approved: 0, rejected: 0 });
  const [isLoadingRequests, setIsLoadingRequests] = useState(false);
  const [requestsError, setRequestsError] = useState<string | null>(null);
  const [isPurgingTestData, setIsPurgingTestData] = useState(false);
  /** Request ids currently being approved/rejected — drives per-row spinners. */
  const [approvingIds, setApprovingIds] = useState<Set<string>>(new Set());
  const markApproving = (id: string, on: boolean) => {
    setApprovingIds((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  // Fetch both request tables for the current filter. Runs on mount and every
  // time the ALL / PENDING / APPROVED / REJECTED button changes.
  const fetchRequests = useCallback(async () => {
    setIsLoadingRequests(true);
    setRequestsError(null);
    const status = approvalStatusFilter.toLowerCase();
    try {
      const [subRes, themeRes] = await Promise.all([
        fetch('/api/admin/requests?type=subscription&status=' + status, { method: 'GET', headers: { 'Content-Type': 'application/json' }}),
        fetch('/api/admin/requests?type=theme&status=' + status, { method: 'GET', headers: { 'Content-Type': 'application/json' }}),
      ]);
      // safeJson returns null for a non-JSON body (e.g. the platform's 404 HTML
      // page) instead of throwing on parse.
      const subData = await safeJson<AdminRequestListResponse<AdminSubscriptionRequestRow>>(subRes);
      const themeData = await safeJson<AdminRequestListResponse<AdminThemeRequestRow>>(themeRes);

      if (Array.isArray(subData?.requests)) setDbSubscriptionRequests(subData.requests);
      if (Array.isArray(themeData?.requests)) setDbThemeRequests(themeData.requests);
      // Counts describe the whole collection, so either response is authoritative.
      if (subData?.counts) setRequestCounts(subData.counts);
      else if (themeData?.counts) setRequestCounts(themeData.counts);

      if (subData?.ok === false) setRequestsError(subData.error || 'Subscription requests temporarily unavailable.');
      else if (themeData?.ok === false) setRequestsError(themeData.error || 'Theme requests temporarily unavailable.');
    } catch (e: any) {
      setRequestsError(e?.message || 'Failed to load approval requests.');
    } finally {
      setIsLoadingRequests(false);
    }
  }, [approvalStatusFilter]);

  useEffect(() => {
    fetchRequests();
  }, [fetchRequests]);

  const handleCopyToClipboard = (text: string) => {
    navigator.clipboard.writeText(text);
    setCopySuccess(text);
    setTimeout(() => setCopySuccess(null), 2000);
  };

  // Prefer the MongoDB rows; fall back to the localStorage props when the API
  // returned nothing (unavailable DB, or a deployment with no requests yet) so
  // the tables are never wrongly blanked out.
  const usingDbRequests = dbSubscriptionRequests.length > 0 || dbThemeRequests.length > 0;

  const filteredSubscriptionRequests: Array<SubscriptionRequest | AdminSubscriptionRequestRow> = usingDbRequests
    ? dbSubscriptionRequests
    : pendingRequests.filter(req => {
        if (approvalStatusFilter === 'All') return true;
        return req.status.toLowerCase() === approvalStatusFilter.toLowerCase();
      });

  const filteredThemeRequests: Array<ThemePurchaseRequest | AdminThemeRequestRow> = usingDbRequests
    ? dbThemeRequests
    : themePurchaseRequests.filter(req => {
        if (approvalStatusFilter === 'All') return true;
        if (approvalStatusFilter === 'Pending') return req.status === 'pending_approval';
        return req.status.toLowerCase() === approvalStatusFilter.toLowerCase();
      });

  const filteredTickets = supportTickets.filter(ticket => {
    const matchesSearch = ticket.subject.toLowerCase().includes(ticketSearchQuery.toLowerCase()) ||
                         (ticket?.storeName || '').toLowerCase().includes(ticketSearchQuery.toLowerCase()) ||
                         ticket.id.toLowerCase().includes(ticketSearchQuery.toLowerCase());
    const matchesStatus = ticketStatusFilter === 'All' || ticket.status === ticketStatusFilter;
    return matchesSearch && matchesStatus;
  });

  const selectedTicket = supportTickets.find(t => t.id === selectedTicketId);

  const handleSendReply = (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedTicketId || !replyMessage.trim()) return;

    const newMessage: TicketMessage = {
      id: `msg-${Date.now()}`,
      sender: 'admin',
      message: replyMessage,
      timestamp: new Date().toISOString()
    };

    onUpdateSupportTickets(prev => prev.map(t =>
      t.id === selectedTicketId
        ? { ...t, messages: [...t.messages, newMessage], status: t.status === 'Open' ? 'In Progress' : t.status }
        : t
    ));
    setReplyMessage('');
  };

  const handleUpdateTicketStatus = (ticketId: string, status: 'Open' | 'In Progress' | 'Resolved') => {
    onUpdateSupportTickets(prev => prev.map(t => t.id === ticketId ? { ...t, status } : t));
    setSaveSuccess(`Ticket status updated to ${status}`);
    setTimeout(() => setSaveSuccess(null), 3000);
  };

  const handleToggleAutomation = async (key: keyof PlatformAutomationSettings) => {
    const next = { ...automationSettings, [key]: !automationSettings[key] };
    const ok = await onUpdateAutomationSettings(next);
    if (!ok) {
      toast.error('Automation setting was NOT saved', {
        description:
          'The database write failed and your change was rolled back. ' +
          'Please check your connection and try again.',
      });
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    const ok = await onUpdatePlatformSettings(settingsForm);
    if (ok) {
      setSaveSuccess('Platform settings updated successfully!');
      setTimeout(() => setSaveSuccess(null), 3000);
    } else {
      toast.error('Platform settings were NOT saved', {
        description:
          'The database write failed and your changes were rolled back. ' +
          'Please check your connection and try again.',
      });
    }
  };

  const handleSaveAnnouncement = (e: React.FormEvent) => {
    e.preventDefault();
    onUpdatePlatformAnnouncement(announcementForm);
    setSaveSuccess('Notice banner updated successfully!');
    setTimeout(() => setSaveSuccess(null), 3000);
  };

  const handleSavePlans = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaveSuccess(null);
    // Persist to MongoDB FIRST, then report success — so the confirmation the
    // admin sees always reflects a durable write and a refresh cannot revert
    // the new price. `onUpdatePlatformPlans` writes the same records in the
    // background for the merchant-facing catalogue.
    const results = await Promise.all(plansForm.map((plan) => savePlan(plan)));
    const failed = plansForm.filter((_, i) => !results[i]);
    onUpdatePlatformPlans(plansForm);
    setSaveSuccess(failed.length === 0
      ? 'Subscription plans saved to MongoDB successfully!'
      : `Saved ${plansForm.length - failed.length}/${plansForm.length} plans — could not persist: ${failed.map((p) => p.id).join(', ')}`);
    setTimeout(() => setSaveSuccess(null), 3000);
  };

  /**
   * Toggle one capability flag and persist it IMMEDIATELY.
   *
   * Previously a flag flip only mutated `plansForm`, so it was not written to
   * MongoDB until the admin also pressed "Save Plans" — and an admin who flipped
   * Meta Pixel off, saw the toggle move, and navigated away left the capability
   * still granted. These flags ARE the live entitlement gate (see
   * src/lib/planEntitlements.ts), so they are written on the spot.
   *
   * The local form is updated optimistically first, then the durable write is
   * awaited; a failure rolls the toggle back and says so, so the switch can
   * never display a state that is not in the database.
   */
  const handleTogglePlanFeature = async (
    planIdx: number,
    key: keyof PlanFeatureFlags,
    next: boolean
  ) => {
    const target = plansForm[planIdx];
    if (!target) return;

    const prevFlags = featureFlagsOf(target);
    const nextPlan: SubscriptionPlan = {
      ...target,
      featureFlags: { ...prevFlags, [key]: next },
    };
    const nextPlans = [...plansForm];
    nextPlans[planIdx] = nextPlan;

    // Optimistic update so the switch responds instantly.
    setPlansForm(nextPlans);
    setSaveSuccess(null);

    const ok = await savePlan(nextPlan);
    if (!ok) {
      // Roll back — never leave the UI showing an unsaved capability state.
      const rolled = [...plansForm];
      rolled[planIdx] = target;
      setPlansForm(rolled);
      setSaveSuccess(`Could not save "${key}" for ${target.name} — reverted.`);
      setTimeout(() => setSaveSuccess(null), 4000);
      return;
    }

    // Push to the merchant-facing catalogue so the entitlement store re-resolves.
    onUpdatePlatformPlans(nextPlans);
    setSaveSuccess(`${next ? 'Enabled' : 'Disabled'} ${key} on ${target.name}.`);
    setTimeout(() => setSaveSuccess(null), 2500);
  };

  const handleAddPlan = () => {
const newPlan: SubscriptionPlan = {
      id: `plan-${Date.now()}`,
      name: 'New Tier',
      price: 999,
      monthlyPrice: 999,
      annualDiscountPercent: 20,
      maxProducts: 50,
      durationDays: 30,
      badge: 'NEW',
      // A new plan inherits NO capabilities. Defaulting these to true would
      // hand a merchant access the admin never granted.
      featureFlags: {},
      features: ['Feature 1', 'Feature 2'],
      isActive: true,
      isPopular: false
    };
    setPlansForm([...plansForm, newPlan]);
  };

  const handleDeletePlan = (id: string) => {
    setPlansForm(plansForm.filter(p => p.id !== id));
  };

  const handleCreateMerchant = (e: React.FormEvent) => {
    e.preventDefault();
    const slug = (newMerchantForm?.storeName || '').toLowerCase().replace(/\s+/g, '-');
    const isPaid = newMerchantForm.plan !== 'free_trial';
    const { expiryDate, durationDays, plan_started_at, expires_at } = calculateSubscriptionExpiry(
      newMerchantForm.plan,
      new Date()
    );

    const newMerchant: MerchantProfile = {
      storeName: newMerchantForm?.storeName || 'New Store',
      storeSlug: slug || 'new-store',
      email: newMerchantForm.email,
      subscriptionPlan: newMerchantForm.plan,
      subscriptionExpiry: isPaid ? expiryDate : undefined,
      plan_started_at: isPaid ? plan_started_at : undefined,
      expires_at: isPaid ? expires_at : undefined,
      planStartedAt: isPaid ? plan_started_at : undefined,
      expiresAt: isPaid ? expires_at : undefined,
      selectedPlanDays: isPaid ? durationDays : undefined,
      trialEndsAt: isPaid ? undefined : expires_at,
      trialDaysRemaining: isPaid ? 0 : 30,
      trialDaysTotal: isPaid ? 0 : 30,
      isLocked: false,
      logoUrl: '',
      currency: 'BDT',
      exchangeRateBDT: 120,
      onboardingProgress: 0,
      totalSalesBDT: 0,
      activeThemeId: 'theme-1',
      themeConfig: {}
    };
    onUpdateAllMerchants(prev => [...prev, newMerchant]);

    // Asynchronously push to Supabase if client exists
    if (supabase) {
      (async () => {
        try {
          await supabase.from('stores').insert([{
            store_name: newMerchant.storeName,
            store_slug: newMerchant.storeSlug,
            email: newMerchant.email,
            subscription_plan: newMerchant.subscriptionPlan,
            subscription_expiry: newMerchant.subscriptionExpiry,
            plan_started_at: newMerchant.plan_started_at,
            expires_at: newMerchant.expires_at,
            duration_days: durationDays
          }]);
        } catch (err) {
          console.warn('Notice: Supabase insert merchant sync notice', err);
        }
      })();
    }

    setIsCreateMerchantModalOpen(false);
    setNewMerchantForm({ storeName: '', email: '', plan: 'free_trial', expiryDays: 30 });
    setSaveSuccess(`Store "${newMerchantForm?.storeName || 'New Store'}" created successfully!`);
    setTimeout(() => setSaveSuccess(null), 3000);
  };
  // ── Platform analytics wiring ──────────────────────────────
  // Pull the platform-wide aggregation for the Analytics tab. We fall back to
  // sensible values (0 / allMerchants) if the request fails so the dashboard is
  // never left in a broken state.
  const fetchPlatformAnalytics = useCallback(async () => {
    setIsLoadingAnalytics(true);
    setAnalyticsError(null);
    try {
      const res = await fetch('/api/admin/analytics', {
        method: 'GET',
        headers: { 'Content-Type': 'application/json' },
      });
      // safeJson returns null for a non-JSON body (e.g. the platform's 404 HTML
      // page) instead of throwing "Unexpected token < in JSON at position 0".
      const data = await safeJson<PlatformAnalyticsPayload>(res);
      if (!data) {
        setAnalyticsError('Analytics endpoint did not return JSON. The API may not be deployed.');
        return;
      }
      setPlatformAnalytics(data);
      if (data.ok === false) {
        setAnalyticsError(data.error || 'Analytics temporarily unavailable.');
      }
    } catch (e: any) {
      setAnalyticsError(e?.message || 'Failed to load platform analytics.');
    } finally {
      setIsLoadingAnalytics(false);
    }
  }, []);

  useEffect(() => {
    fetchPlatformAnalytics();
  }, [fetchPlatformAnalytics]);



  // Derived summary figures. Mongo totals come from the API; merchant fallbacks
  // use the in-memory `allMerchants` list so the cards still show real counts
  // before the first request resolves.
  const fallbackActiveMerchants = allMerchants.filter(
    (m) => !m.isLocked && !['trial', 'free_trial'].includes(String(m.subscriptionPlan || '').toLowerCase())
  ).length;
  const totalOnboardedStores = platformAnalytics?.overview?.totalMerchants ?? allMerchants.length;
  const aggregateMerchantSales = platformAnalytics?.overview?.totalPlatformSalesBDT ?? 0;
  const totalOrderVolume = platformAnalytics?.overview?.totalOrderVolume ?? 0;
  const totalCompletedOrders = platformAnalytics?.overview?.completedOrderCount ?? 0;
  const platformSubscriptionRevenue = platformAnalytics?.overview?.baasSubscriptionRevenueBDT ?? 0;
  const activeMerchantCount = platformAnalytics?.overview?.activeMerchants ?? fallbackActiveMerchants;
  const paidMerchantCount = platformAnalytics?.overview?.paidMerchants ?? 0;
  const averageOrderValueBDT = platformAnalytics?.overview?.averageOrderValueBDT ?? 0;
  const retainedPercent =
    aggregateMerchantSales > 0
      ? Math.round((platformSubscriptionRevenue / aggregateMerchantSales) * 100)
      : 0;

  // Top revenue generating stores & recent subscription renewals from the API.
  // If the API returned none (e.g. MongoDB unavailable) and we still have an
  // in-memory merchant list, present that list's stores sorted by sales.
  const apiTopStores = platformAnalytics?.topStores || [];
  const localTopStores: AdminTopStore[] = allMerchants
    .map((m) => ({
      storeId: m.storeSlug || m.storeName || '',
      storeName: m.storeName || 'Store',
      storeSlug: m.storeSlug || '',
      subscriptionPlan: String(m.subscriptionPlan || 'free_trial'),
      orderCount: 0,
      completedOrderCount: 0,
      totalSalesBDT: Number(m.totalSalesBDT || 0),
      averageOrderValueBDT: 0,
    }))
    .filter((s) => s.totalSalesBDT > 0)
    .sort((a, b) => b.totalSalesBDT - a.totalSalesBDT)
    .slice(0, 8);
  const topStores: AdminTopStore[] = apiTopStores.length > 0 ? apiTopStores : localTopStores;
  const recentRenewals: AdminRecentRenewal[] = platformAnalytics?.recentRenewals || [];

  /**
   * Generate the AI executive summary.
   *
   * The endpoint has existed under several paths across deployments
   * (`/api/ai/analytics-summary`, `/api/analytics-summary`). We try each in
   * order and treat a 404/405 as "try the next one" rather than a hard failure,
   * so an older backend never surfaces a bare "Failed to generate summary".
   */
  const generateExecutiveSummary = useCallback(async () => {
    setIsGeneratingSummary(true);
    setSummaryError(null);

    const analyticsData = platformAnalytics || {
      overview: {
        totalPlatformSalesBDT: aggregateMerchantSales,
        totalOrderVolume,
        completedOrderCount: totalCompletedOrders,
        baasSubscriptionRevenueBDT: platformSubscriptionRevenue,
        activeMerchants: activeMerchantCount,
        paidMerchants: paidMerchantCount,
        averageOrderValueBDT,
      },
      topStores,
      recentRenewals,
    };

    // `/api/analytics-summary` is the canonical path (the dedicated Vercel
    // function in api/analytics-summary.ts); `/api/ai/analytics-summary` is kept
    // as a fallback for older deployments. Order matters: try the canonical one
    // first so a working production route is never shadowed by a stale alias.
    const endpoints = ['/api/analytics-summary', '/api/ai/analytics-summary'];
    try {
      for (const endpoint of endpoints) {
        try {
          const response = await fetch(endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ analyticsData }),
          });
          // 404/405 means this path is not deployed — try the next spelling.
          if (response.status === 404 || response.status === 405) continue;
          if (!response.ok) continue;

          // safeJson returns null for a non-JSON body — notably the platform's
          // 404 HTML page, which used to make an unconditional res.json() throw
          // a SyntaxError and surface as "Failed to generate summary".
          const data = await safeJson<{ summary?: string; fallback?: boolean; reason?: string; dbError?: string | null }>(response);
          if (!data) continue;

          if (data.summary) {
            setAnalyticsSummary(data.summary);
            return;
          }
        } catch {
          // Network error on this endpoint — fall through to the next one.
        }
      }
      // Every endpoint failed: surface an actionable notice rather than a raw
      // error string, and point the admin at the numbers already on screen.
      setSummaryError(
        'The AI summary service is unreachable right now. The platform figures above are current — retry once the backend is redeployed with /api/analytics-summary.'
      );
    } finally {
      setIsGeneratingSummary(false);
    }
  }, [platformAnalytics, aggregateMerchantSales, totalOrderVolume, totalCompletedOrders, platformSubscriptionRevenue, activeMerchantCount, paidMerchantCount, averageOrderValueBDT, topStores, recentRenewals]);

  // Gateway config form state
  const [gatewayForm, setGatewayForm] = useState<AdminPaymentGatewayConfig>(adminPaymentConfig);
  const [gatewaySavedMessage, setGatewaySavedMessage] = useState(false);

  /** Baseline so optional centralCourier fields always exist on the form. */
  const defaultCentralCourier: NonNullable<AdminPaymentGatewayConfig['centralCourier']> = {
    provider: 'steadfast',
    apiKey: '',
    apiSecret: '',
    storeId: '',
    notificationEmail: '',
    telegramBotToken: '',
    telegramChatId: '',
    enabled: true,
  };
  const [isCustomGatewayModalOpen, setIsCustomGatewayModalOpen] = useState(false);
  const [newCustomGateway, setNewCustomGateway] = useState<Partial<AdminCustomGateway>>({
    name: '',
    details: '',
    isActive: true
  });

  const handleAddCustomGateway = () => {
    if (!newCustomGateway.name || !newCustomGateway.details) return;
    const gateway: AdminCustomGateway = {
      id: `custom-${Date.now()}`,
      name: newCustomGateway.name || '',
      details: newCustomGateway.details || '',
      logoUrl: newCustomGateway.logoUrl,
      qrCodeUrl: newCustomGateway.qrCodeUrl,
      isActive: true
    };
    setGatewayForm(prev => ({
      ...prev,
      customGateways: [...(prev.customGateways || []), gateway]
    }));
    setIsCustomGatewayModalOpen(false);
    setNewCustomGateway({ name: '', details: '', isActive: true });
  };

  const removeCustomGateway = (id: string) => {
    setGatewayForm(prev => ({
      ...prev,
      customGateways: prev.customGateways.filter(g => g.id !== id)
    }));
  };

  const toggleCustomGateway = (id: string) => {
    setGatewayForm(prev => ({
      ...prev,
      customGateways: prev.customGateways.map(g => g.id === id ? { ...g, isActive: !g.isActive } : g)
    }));
  };

  // Search filter for merchants
  const [merchantSearchQuery, setMerchantSearchQuery] = useState('');
  const [merchantStatusFilter, setMerchantStatusFilter] = useState<'all' | 'active' | 'trial' | 'suspended'>('all');
  const [merchantCurrentPage, setMerchantCurrentPage] = useState(1);
  const merchantItemsPerPage = 5;

  // Registered Merchant Stores — rows fetched from GET /api/admin/merchants.
  // `serverMerchants` holds the API result; when the API is unavailable we fall
  // back to the in-memory `allMerchants` prop so the table is never empty.
  const [serverMerchants, setServerMerchants] = useState<AdminMerchantRow[]>([]);
  const [merchantRefreshTrigger, setMerchantRefreshTrigger] = useState(0);
  const [merchantCounts, setMerchantCounts] = useState<{ all: number; active: number; trial: number; suspended: number }>({ all: 0, active: 0, trial: 0, suspended: 0 });
  const [isLoadingMerchants, setIsLoadingMerchants] = useState(false);
  const [merchantsError, setMerchantsError] = useState<string | null>(null);

  // In-flight admin actions, keyed like `extend:<ref>` / `lock:<ref>`.
  // Prevents a double-click from firing two overlapping writes for one store
  // (a double "+7d" must not add 14 days) and lets the buttons render a
  // disabled/busy state.
  const [pendingMerchantActions, setPendingMerchantActions] = useState<Record<string, boolean>>({});
  const isMerchantActionPending = useCallback(
    (key: string) => pendingMerchantActions[key] === true,
    [pendingMerchantActions]
  );
  const markMerchantActionPending = useCallback((key: string, pending: boolean) => {
    setPendingMerchantActions((prev) => {
      if (pending) return { ...prev, [key]: true };
      const next = { ...prev };
      delete next[key];
      return next;
    });
  }, []);

  const fetchMerchants = useCallback(async () => {
    setIsLoadingMerchants(true);
    setMerchantsError(null);
    try {
      const params = new URLSearchParams();
      params.set('status', merchantStatusFilter);
      if (merchantSearchQuery.trim()) params.set('search', merchantSearchQuery.trim());
      const res = await fetch(`/api/admin/merchants?${params.toString()}`, {
        method: 'GET',
        headers: { 'Content-Type': 'application/json' },
      });
      const data = await safeJson<AdminMerchantListResponse>(res);
      if (!data) {
        setMerchantsError('Merchant endpoint did not return JSON. The API may not be deployed.');
        return;
      }
      if (Array.isArray(data.merchants)) {
        setServerMerchants(data.merchants);
      }
      if (data.counts) {
        setMerchantCounts(data.counts);
      }
      if (data.ok === false) {
        setMerchantsError(data.error || 'Merchant service temporarily unavailable.');
      }
    } catch (e: any) {
      setMerchantsError(e?.message || 'Failed to load merchants.');
    } finally {
      setIsLoadingMerchants(false);
    }
  }, [merchantStatusFilter, merchantSearchQuery, merchantRefreshTrigger]);

  // Reload whenever the tab or search changes (debounced for typing).
  useEffect(() => {
    const handle = setTimeout(() => { fetchMerchants(); }, merchantSearchQuery ? 300 : 0);
    return () => clearTimeout(handle);
  }, [fetchMerchants, merchantSearchQuery]);

  const openMerchantSlugEditor = (merchant: AdminMerchantRow) => {
    setMerchantSlugEditTarget(merchant);
    setMerchantSlugEditFallback(serverMerchants.length === 0);
    setMerchantSlugInput(merchant.storeSlug || '');
    setMerchantSlugError(null);
  };

  const handleSaveMerchantSlug = async (event: React.FormEvent) => {
    event.preventDefault();
    const target = merchantSlugEditTarget;
    if (!target) return;

    const normalizedSlug = normalizeMerchantSlug(merchantSlugInput);
    const ref = target.storeCode || target.storeId || target.id || target.storeSlug;
    if (!ref) {
      setMerchantSlugError('This merchant has no usable reference for a slug update.');
      return;
    }

    setIsSavingMerchantSlug(true);
    setMerchantSlugError(null);
    const result = await updateMerchantSlug(ref, normalizedSlug);
    if (!result.ok) {
      const messages: Record<string, string> = {
        slug_taken: 'That slug is already in use. Choose another.',
        reserved_slug: 'That slug is reserved by the platform or a storefront route.',
        invalid_slug: 'Enter a valid slug using 3-63 letters or numbers separated by hyphens.',
        not_found: 'The merchant could not be found. Refresh the list and try again.',
      };
      setMerchantSlugError(messages[result.code || ''] || result.error || 'Could not update the store slug.');
      setIsSavingMerchantSlug(false);
      return;
    }

    const savedSlug = typeof result.merchant?.storeSlug === 'string'
      ? result.merchant.storeSlug
      : normalizedSlug;
    setServerMerchants((previous) => previous.map((merchant) => {
      const matches = (target.storeCode && merchant.storeCode === target.storeCode)
        || (target.storeId && merchant.storeId === target.storeId)
        || (target.id && merchant.id === target.id)
        || merchant.storeSlug === target.storeSlug;
      return matches ? { ...merchant, storeSlug: savedSlug } : merchant;
    }));

    if (merchantSlugEditFallback) {
      onUpdateAllMerchants((previous) => previous.map((merchant) => {
        const matches = target.storeCode
          ? merchant.storeCode === target.storeCode || merchant.store_code === target.storeCode
          : target.storeId
            ? merchant.storeId === target.storeId
            : target.id
              ? merchant.id === target.id
              : merchant.storeSlug === target.storeSlug;
        return matches ? { ...merchant, storeSlug: savedSlug } : merchant;
      }));
    }

    if (result.warning) console.warn('[SuperAdminPortalView] Merchant slug mirror warning:', result.warning);
    setMerchantSlugEditTarget(null);
    setMerchantSlugInput('');
    setMerchantRefreshTrigger((previous) => previous + 1);
    setIsSavingMerchantSlug(false);
    toast.success(`Store slug updated to "${savedSlug}".`);
  };

  const handleSaveGateways = async (e: React.FormEvent) => {
    e.preventDefault();
    const ok = await onUpdateAdminPaymentConfig(gatewayForm);
    if (ok) {
      setGatewaySavedMessage(true);
      setTimeout(() => setGatewaySavedMessage(false), 3000);
    } else {
      toast.error('Failed to sync payment gateways', {
        description:
          'Your gateway changes were not written to the database. Local state was rolled back — please check your connection and try again.',
      });
    }
  };

  const handleApproveRequest = async (reqId: string) => {
    // Resolve from BOTH sources: MongoDB-backed rows (normal path) and the
    // localStorage fallback (offline path). The old code only looked at
    // `pendingRequests`, so approving a DB row silently did nothing (req ===
    // undefined) — the button appeared dead.
    const req =
      filteredSubscriptionRequests.find(r => String(r.id) === String(reqId)) ||
      pendingRequests.find(r => r.id === reqId);
    if (!req) {
      toast.error('Request not found. Please refresh the list and try again.');
      return;
    }
    const approvingKey = `sub:${reqId}`;
    markApproving(approvingKey, true);

    // Validity starts TODAY and lasts the TERM THE MERCHANT PAID FOR. The request
    // carries its own `durationDays`; `calculateSubscriptionExpiry` is only the
    // fallback for legacy rows submitted before the Monthly/Yearly toggle
    // existed. Re-deriving from `req.planId` alone would silently grant 90 days
    // for a 365-day yearly purchase.
    const grantedDays = req.durationDays && req.durationDays > 0
      ? req.durationDays
      : getPlanDurationInDays(req.planId);
    const approvedAt = new Date();
    const plan_started_at = approvedAt.toISOString();
    const expires_at = new Date(approvedAt.getTime() + grantedDays * 24 * 60 * 60 * 1000).toISOString();
    const expiryDate = expires_at.split('T')[0];
    const durationDays = grantedDays;
    const planName = getPlanDisplayName(req.planId);

    // Update request status
    const updatedPending = pendingRequests.map(r => r.id === reqId ? { ...r, status: 'approved' as const } : r);
    onUpdatePendingRequests(updatedPending);
    safeSetItem('ZID_PENDING_REQUESTS', updatedPending);

    // Update allMerchants list with purchased plan validity starting today, deactivating free trial
    const updatedMerchants = allMerchants.map(m => {
      const match = (req?.email && m?.email && req.email.toLowerCase() === m.email.toLowerCase()) ||
        (req?.storeName && m?.storeName && req.storeName.toLowerCase() === m.storeName.toLowerCase());
      if (match) {
        const updatedM: MerchantProfile = {
          ...m,
          subscriptionPlan: req.planId as SubscriptionPlanId,
          trialDaysRemaining: 0,
          trialEndsAt: undefined,
          subscriptionExpiry: expiryDate,
          plan_started_at: plan_started_at,
          expires_at: expires_at,
          planStartedAt: plan_started_at,
          expiresAt: expires_at,
          selectedPlanDays: durationDays,
          isLocked: false
        };
        // Also update merchant store database if slug exists
if (m.storeSlug) {
          try {
            const key = `ZID_MERCHANT_STORE_DATA_${m.storeSlug}`;
            const existing = localStorage.getItem(key);
            if (existing) {
              const parsed = JSON.parse(existing);
              parsed.merchant = updatedM;
              safeSetItem(key, parsed);
            }
          } catch (err) {}
        }
        return updatedM;
      }
      return m;
    });

    onUpdateAllMerchants(updatedMerchants);
    try {
      safeSetItem('ZID_ALL_MERCHANTS_INDEX', { lastUpdated: Date.now(), count: updatedMerchants.length });
    } catch (e) {
      console.error(e);
    }

    // Direct sync to Supabase database for the approved merchant
    if (supabase) {
      (async () => {
        try {
          const updatePayload = {
            subscription_plan: req.planId,
            subscription_expiry: expiryDate,
            plan_started_at: plan_started_at,
            expires_at: expires_at,
            duration_days: durationDays
          };

          if (req.email) {
            const cleanReqEmail = req.email.trim().toLowerCase();
            // Exact full-address match. `.ilike` treats `_`/`%` as wildcards, so
            // it could apply a plan change to a different merchant's store.
            await supabase.from('stores').update(updatePayload).eq('email', cleanReqEmail);

            // Renewal row upserted on its NATURAL identity
            // (`subscriptions.merchant_email`, unique per migration 0010) so
            // each approval updates the one existing row instead of blindly
            // inserting duplicates — and, on pre-0010 schemas without the
            // unique index, safeUpsertRow degrades to update-by-email → insert
            // instead of letting `on_conflict` 400. Payload keys/types match
            // the 0007/0010 table columns exactly; `updated_at` is a valid ISO
            // timestamptz value. Never throws into the approval flow.
            const subResult = await safeUpsertRow(
              getSupabaseClient(),
              'subscriptions',
              {
                merchant_email: cleanReqEmail,
                store_slug: (req.storeName || '').toLowerCase().replace(/\s+/g, '-'),
                subscription_plan: req.planId,
                plan_started_at: plan_started_at,
                expires_at: expires_at,
                duration_days: durationDays,
                status: 'active',
                updated_at: new Date().toISOString()
              },
              { onConflict: 'merchant_email', matchColumn: 'merchant_email' }
            );
            if (!subResult.ok) {
              console.warn('Notice: Supabase subscriptions sync', subResult.error);
            }
          }
        } catch (err) {
          console.warn('Notice: Supabase approve sync notice', err);
        }
      })();
    }

    // Check if the current logged-in merchant matches
    const isCurrentMatch = (req?.email && currentMerchant?.email && req.email.toLowerCase() === currentMerchant.email.toLowerCase()) ||
      (req?.storeName && currentMerchant?.storeName && req.storeName.toLowerCase() === currentMerchant.storeName.toLowerCase());

    if (isCurrentMatch) {
      const updatedCurrent: MerchantProfile = {
        ...currentMerchant,
        subscriptionPlan: req.planId as SubscriptionPlanId,
        trialDaysRemaining: 0,
        trialEndsAt: undefined,
        subscriptionExpiry: expiryDate,
        plan_started_at: plan_started_at,
        expires_at: expires_at,
        planStartedAt: plan_started_at,
        expiresAt: expires_at,
        selectedPlanDays: durationDays,
        isLocked: false
      };
      onUpdateMerchant(updatedCurrent);

      try {
        // Direct sync with main store and auth session in localStorage
        const savedSession = safeGetItem('zid_auth_session');
        if (savedSession) {
          const parsed = typeof savedSession === 'string' ? JSON.parse(savedSession) : savedSession;
          parsed.userProfile = updatedCurrent;
          safeSetItem('zid_auth_session', parsed);
        }

        const savedStore = safeGetItem('ZID_MERCHANT_STORE_DATA');
        if (savedStore) {
          const parsed = typeof savedStore === 'string' ? JSON.parse(savedStore) : savedStore;
          parsed.merchant = updatedCurrent;
          safeSetItem('ZID_MERCHANT_STORE_DATA', parsed);
        }

        if (updatedCurrent.storeSlug) {
          const key = `ZID_MERCHANT_STORE_DATA_${updatedCurrent.storeSlug}`;
          const existing = localStorage.getItem(key);
          if (existing) {
            const parsed = JSON.parse(existing);
            parsed.merchant = updatedCurrent;
            safeSetItem(key, parsed);
          }
        }
      } catch (e) {
        console.error(e);
      }
    }

    // ── MongoDB activation sync ──────────────────────────────────────────────
    //
    // Everything above this point writes localStorage and Supabase, neither of
    // which the merchant dashboard reads for its header state. Without this call
    // the store document in MongoDB kept its old `subscription_status`, so the
    // merchant stayed on "STATUS: PENDING_APPROVAL" even though the admin had
    // just approved the payment. The store is identified by email AND slug/name
    // because an admin-created merchant may only have one of them.
    const storeSlugForSync = (req.storeSlug || req.storeName || '')
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '');

    let backendNotice: string | null = null;
    try {
      // Await (don't fire-and-forget): the success toast below must reflect
      // the real outcome, and the row-status + refetch must happen before the
      // spinner clears — otherwise the button looks dead on slow networks.
      const res = await fetch('/api/subscription/approve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          requestId: req.id,
          email: req.email,
          storeSlug: storeSlugForSync,
          storeName: req.storeName,
          planId: req.planId,
          transactionId: (req as any).transactionId || (req as any).trxId,
          paymentMethod: (req as any).paymentMethod,
          plan_started_at,
          expires_at,
          expiryDate,
          duration_days: durationDays,
        }),
      });
      const data = await safeJson<any>(res);
      if (data && data.ok === false) {
        console.warn('Subscription approval MongoDB sync notice:', data.error);
        backendNotice =
          `Approved locally, but the store record could not be updated: ${data.error} The merchant may still see the old status until this is retried.`;
      } else {
        console.log('[Admin] Subscription approval synced to MongoDB:', data?.sources);
      }
    } catch (err: any) {
      console.warn('Subscription approval MongoDB sync failed:', err?.message || err);
      backendNotice =
        'Approved locally, but the database could not be reached. The merchant may still see the previous status until this is retried.';
    }

    // ── Persist the request row itself ─────────────────────────────────────
    // `/api/subscription/approve` keys on email/slug and never touches the
    // `subscription_requests` row, so without this the table flips back to
    // Pending on refresh. Pass BOTH id and transaction id — the row may be
    // stored under either.
    try {
      const res = await fetch('/api/admin/requests/status', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          kind: 'subscription',
          id: req.id,
          requestId: req.id,
          transactionId: (req as any).transactionId || (req as any).trxId,
          status: 'approved',
        }),
      });
      const data = await safeJson<any>(res);
      if (!data || data.ok !== true) {
        console.warn('Subscription request row-status sync notice:', data?.error);
        backendNotice = backendNotice ||
          `Store activated, but the request row could not be marked approved: ${data?.error || 'unknown error'}. It may still show Pending after refresh.`;
      }
    } catch (err: any) {
      console.warn('Subscription request row-status sync failed:', err?.message || err);
      backendNotice = backendNotice ||
        'Store activated, but the request row could not be marked approved (network error). It may still show Pending after refresh.';
    } finally {
      // Re-pull the Mongo-backed list so the table shows Approved (and the
      // badge counts update) instead of the stale pre-click snapshot.
      await fetchRequests();
      markApproving(approvingKey, false);
    }

    if (backendNotice) {
      setSaveSuccess(backendNotice);
      setTimeout(() => setSaveSuccess(null), 6000);
      return;
    }

    setSaveSuccess(`Subscription for "${req?.storeName || 'Store'}" approved! Active plan: ${planName} (${durationDays} Days from today, valid until ${expiryDate}). Remaining free trial days cleared.`);
    setTimeout(() => setSaveSuccess(null), 4000);
  };

  const handleRejectRequest = async (reqId: string) => {
    const req =
      filteredSubscriptionRequests.find(r => String(r.id) === String(reqId)) ||
      pendingRequests.find(r => r.id === reqId);
    if (!req) {
      toast.error('Request not found. Please refresh the list and try again.');
      return;
    }
    const approvingKey = `sub:${reqId}`;
    markApproving(approvingKey, true);

    onUpdatePendingRequests(prev => prev.map(r => r.id === reqId ? { ...r, status: 'rejected' } : r));
    try {
      const res = await fetch('/api/admin/requests/status', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          kind: 'subscription',
          id: req.id,
          requestId: req.id,
          transactionId: (req as any).transactionId || (req as any).trxId,
          status: 'rejected',
        }),
      });
      const data = await safeJson<any>(res);
      if (!data || data.ok !== true) {
        toast.warning('Rejected locally — row sync warning', {
          description: data?.error || 'The request row may still show Pending after refresh.',
        });
      }
    } catch (err: any) {
      toast.warning('Rejected locally — database unreachable', {
        description: 'The request row may still show Pending after refresh.',
      });
    } finally {
      await fetchRequests();
      markApproving(approvingKey, false);
    }
    setSaveSuccess(`Subscription for "${req?.storeName || 'Store'}" rejected.`);
    setTimeout(() => setSaveSuccess(null), 3000);
  };

  const handleApproveThemePurchase = async (reqId: string) => {
    // Same dual-source resolution as subscriptions: MongoDB rows first, the
    // localStorage fallback second. Previously only the fallback list was
    // searched, so every DB-backed row silently returned here.
    const req =
      filteredThemeRequests.find(r => String(r.id) === String(reqId)) ||
      (themePurchaseRequests || []).find(r => r.id === reqId);
    if (!req) {
      toast.error('Theme request not found. Please refresh the list and try again.');
      return;
    }
    const approvingKey = `theme:${reqId}`;
    markApproving(approvingKey, true);

    if (onUpdateThemePurchaseRequests) {
      onUpdateThemePurchaseRequests(prev => prev.map(r => r.id === reqId ? { ...r, status: 'approved' } : r));
    }

    // Unlock theme for merchant in allMerchants list
    onUpdateAllMerchants(prev => prev.map(m => {
      if (
        (req.storeId && m?.storeSlug === req.storeId) ||
        (req.storeName && m?.storeName === req.storeName) ||
        (m?.email && req.email && m?.email === req.email)
      ) {
        const existing = m?.unlockedThemeIds || [];
        const updatedUnlocked = existing.includes(req.themeId) ? existing : [...existing, req.themeId];
        return {
          ...m,
          unlockedThemeIds: updatedUnlocked
        };
      }
      return m;
    }));

    // If current active merchant matches, unlock theme for them
    if (
      (req.storeId && currentMerchant?.storeSlug === req.storeId) ||
      (req.storeName && currentMerchant?.storeName === req.storeName) ||
      (currentMerchant?.email && req.email && currentMerchant?.email === req.email)
    ) {
      const existing = currentMerchant?.unlockedThemeIds || [];
      const updatedUnlocked = existing.includes(req.themeId) ? existing : [...existing, req.themeId];
      onUpdateMerchant({
        ...currentMerchant,
        unlockedThemeIds: updatedUnlocked
      });
    }

    // ── Persist in MongoDB ───────────────────────────────────────────────
    // Previously NOTHING was written server-side, so the theme table flipped
    // back to Pending on refresh. `/api/theme/approve` marks the row approved
    // and unlocks the theme on the store; the generic status route is the
    // fallback when only the transaction id is known.
    let themeNotice: string | null = null;
    try {
      const res = await fetch('/api/theme/approve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          requestId: req.id,
          id: req.id,
          themeId: (req as any).themeId,
          themeName: (req as any).themeName,
          email: (req as any).email,
          storeSlug: (req as any).storeSlug,
          storeName: (req as any).storeName,
          transactionId: (req as any).transactionId,
          paymentMethod: (req as any).paymentMethod,
        }),
      });
      const data = await safeJson<any>(res);
      if (!data || data.ok !== true) {
        console.warn('Theme approval MongoDB sync notice:', data?.error);
        themeNotice =
          `Theme unlocked locally, but the database could not be updated: ${data?.error || 'unknown error'}. It may still show Pending after refresh.`;
      }
    } catch (err: any) {
      console.warn('Theme approval MongoDB sync failed:', err?.message || err);
      themeNotice =
        'Theme unlocked locally, but the database could not be reached. It may still show Pending after refresh.';
    }
    try {
      const res = await fetch('/api/admin/requests/status', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          kind: 'theme',
          id: req.id,
          requestId: req.id,
          transactionId: (req as any).transactionId,
          status: 'approved',
        }),
      });
      const data = await safeJson<any>(res);
      if (!data || data.ok !== true) {
        console.warn('Theme request row-status sync notice:', data?.error);
        themeNotice = themeNotice ||
          `Theme unlocked, but the request row could not be marked approved: ${data?.error || 'unknown error'}.`;
      }
    } catch (err: any) {
      console.warn('Theme request row-status sync failed:', err?.message || err);
      themeNotice = themeNotice ||
        'Theme unlocked, but the request row could not be marked approved (network error).';
    } finally {
      await fetchRequests();
      markApproving(approvingKey, false);
    }

    if (themeNotice) {
      toast.warning('Approved with a sync warning', { description: themeNotice });
      return;
    }
    toast.success(`Theme purchase request approved!`, { description: `Theme "${req.themeName}" is now unlocked for merchant "${req?.storeName || 'Store'}".` });
  };

  const handleRejectThemePurchase = async (reqId: string) => {
    const req =
      filteredThemeRequests.find(r => String(r.id) === String(reqId)) ||
      (themePurchaseRequests || []).find(r => r.id === reqId);
    const approvingKey = `theme:${reqId}`;
    markApproving(approvingKey, true);
    if (onUpdateThemePurchaseRequests) {
      onUpdateThemePurchaseRequests(prev => prev.map(r => r.id === reqId ? { ...r, status: 'rejected' } : r));
    }
    try {
      const res = await fetch('/api/admin/requests/status', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          kind: 'theme',
          id: reqId,
          requestId: reqId,
          transactionId: (req as any)?.transactionId,
          status: 'rejected',
        }),
      });
      const data = await safeJson<any>(res);
      if (!data || data.ok !== true) {
        toast.warning('Rejected locally — row sync warning', {
          description: data?.error || 'The request row may still show Pending after refresh.',
        });
      }
    } catch {
      toast.warning('Rejected locally — database unreachable', {
        description: 'The request row may still show Pending after refresh.',
      });
    } finally {
      await fetchRequests();
      markApproving(approvingKey, false);
    }
    toast.warning('Theme purchase request rejected.');
  };

  const handleExtendTrial = async (storeSlugOrRef: string, days: number) => {
    // Resolve the merchant by SLUG (the stable identity the backend uses), not
    // by storeName — storeName can be empty on rows that were imported without a
    // display name, which is exactly why these actions silently did nothing.
    const targetMerchant = allMerchants.find((m) => m?.storeSlug === storeSlugOrRef)
      || allMerchants.find((m) => merchantActionRef(m) === storeSlugOrRef);
    const storeName = targetMerchant?.storeName || storeSlugOrRef;

    // The reference ACTUALLY sent to the backend: a stable identity, never the
    // display name and never an empty string.
    const ref = merchantActionRef(targetMerchant) || String(storeSlugOrRef || '').trim();
    if (!ref) {
      toast.error('Cannot extend this store: it has no usable reference (code/id/slug).');
      return;
    }

    if (isMerchantActionPending(`extend:${ref}`)) return;
    markMerchantActionPending(`extend:${ref}`, true);
    try {
      // Persist FIRST. If the backend write fails we must NOT show a success
      // toast, because the merchant's dashboard would then disagree with what
      // the admin just saw.
      const result = await patchAdminMerchant(ref, 'extend_trial', { days });
      if (!result.ok) {
        toast.error(`Trial extension failed: ${result.error || 'backend rejected the request'}`, {
          description: 'No changes were saved. Check the MongoDB connection and try again.',
        });
        return;
      }

      const updatedMerchant = (result.data as any)?.merchant;
      const updatedEndsAtIso = String(
        updatedMerchant?.trialEndsAt || updatedMerchant?.expiresAt || ''
      );

      // Mirror the SERVER's values into local state (not our own arithmetic),
      // so the table shows exactly what MongoDB now holds.
      const updatedMerchants = allMerchants.map((m) => {
        if (m?.storeSlug !== storeSlugOrRef && merchantActionRef(m) !== ref) return m;
        const updatedM: any = {
          ...m,
          trialDaysRemaining: updatedMerchant?.trialDaysRemaining ?? ((m?.trialDaysRemaining ?? 30) + days),
          trialEndsAt: updatedEndsAtIso || (m as any)?.trialEndsAt,
          planExpiry: updatedMerchant?.planExpiry ?? (updatedEndsAtIso ? updatedEndsAtIso.split('T')[0] : (m as any)?.planExpiry),
          isLocked: updatedMerchant?.isLocked ?? false,
          accountStatus: updatedMerchant?.accountStatus ?? 'trial',
        };
        if (m.storeSlug) {
          try {
            const key = `ZID_MERCHANT_STORE_DATA_${m.storeSlug}`;
            const existing = localStorage.getItem(key);
            if (existing) {
              const parsed = JSON.parse(existing);
              parsed.merchant = updatedM;
              safeSetItem(key, parsed);
            }
          } catch (err) {}
        }
        return updatedM;
      });

      onUpdateAllMerchants(updatedMerchants);
      try {
        safeSetItem('ZID_ALL_MERCHANTS_INDEX', { lastUpdated: Date.now(), count: updatedMerchants.length });
      } catch (e) {}

      if (storeName === currentMerchant?.storeName) {
        const updatedCurrent = {
          ...currentMerchant,
          trialDaysRemaining: updatedMerchant?.trialDaysRemaining ?? (((currentMerchant as any)?.trialDaysRemaining ?? 0) + days),
          trialEndsAt: updatedEndsAtIso || (currentMerchant as any)?.trialEndsAt,
          isLocked: updatedMerchant?.isLocked ?? false,
        };
        onUpdateMerchant(updatedCurrent);
        try {
          const savedSession = safeGetItem('zid_auth_session');
          if (savedSession) {
            const parsed = typeof savedSession === 'string' ? JSON.parse(savedSession) : savedSession;
            parsed.userProfile = updatedCurrent;
            safeSetItem('zid_auth_session', parsed);
          }
          const savedStore = safeGetItem('ZID_MERCHANT_STORE_DATA');
          if (savedStore) {
            const parsed = typeof savedStore === 'string' ? JSON.parse(savedStore) : savedStore;
            parsed.merchant = updatedCurrent;
            safeSetItem('ZID_MERCHANT_STORE_DATA', parsed);
          }
        } catch (e) {}
      }

      // Re-pull from the API so the table reflects MongoDB (real-time).
      setMerchantRefreshTrigger((n) => n + 1);
      toast.success(`Successfully extended trial for "${storeName}" by ${days} days.`);
    } finally {
      markMerchantActionPending(`extend:${ref}`, false);
    }
  };

  const handleToggleLockMerchant = async (storeSlugOrRef: string) => {
    const targetMerchant = allMerchants.find((m) => m?.storeSlug === storeSlugOrRef)
      || allMerchants.find((m) => merchantActionRef(m) === storeSlugOrRef);
    const storeName = targetMerchant?.storeName || storeSlugOrRef;
    const ref = merchantActionRef(targetMerchant) || String(storeSlugOrRef || '').trim();
    if (!ref) {
      toast.error('Cannot update this store: it has no usable reference (code/id/slug).');
      return;
    }
    if (isMerchantActionPending(`lock:${ref}`)) return;
    markMerchantActionPending(`lock:${ref}`, true);
    try {
      // Read the CURRENT state from the resolved record, not from a side effect
      // inside a .map() (the old code assigned `nextLockedState` mid-map, which
      // stayed `false` whenever no row matched).
      const nextLockedState = !(targetMerchant?.isLocked === true);
      const action = nextLockedState ? 'suspend' : 'unsuspend';

      const result = await patchAdminMerchant(ref, action, {});
      if (!result.ok) {
        toast.error(`${nextLockedState ? 'Suspend' : 'Unsuspend'} failed: ${result.error || 'backend rejected the request'}`, {
          description: 'No changes were saved. Check the MongoDB connection and try again.',
        });
        return;
      }

      const updatedMerchant = (result.data as any)?.merchant;
      const lockedNow = updatedMerchant?.isLocked ?? nextLockedState;
      const statusNow = updatedMerchant?.accountStatus ?? (lockedNow ? 'suspended' : 'active');

      const updatedMerchants = allMerchants.map((m) => {
        if (m?.storeSlug !== storeSlugOrRef && merchantActionRef(m) !== ref) return m;
        const updatedM: any = { ...m, isLocked: lockedNow, accountStatus: statusNow };
        if (m.storeSlug) {
          try {
            const key = `ZID_MERCHANT_STORE_DATA_${m.storeSlug}`;
            const existing = localStorage.getItem(key);
            if (existing) {
              const parsed = JSON.parse(existing);
              parsed.merchant = updatedM;
              safeSetItem(key, parsed);
            }
          } catch (err) {}
        }
        return updatedM;
      });

      onUpdateAllMerchants(updatedMerchants);
      try {
        safeSetItem('ZID_ALL_MERCHANTS_INDEX', { lastUpdated: Date.now(), count: updatedMerchants.length });
      } catch (e) {}

      if (storeName === currentMerchant?.storeName) {
        const updatedCurrent: any = { ...currentMerchant, isLocked: lockedNow, accountStatus: statusNow };
        onUpdateMerchant(updatedCurrent);
        try {
          const savedSession = localStorage.getItem('zid_auth_session');
          if (savedSession) {
            const parsed = JSON.parse(savedSession);
            parsed.userProfile = updatedCurrent;
            safeSetItem('zid_auth_session', parsed);
          }
          const savedStore = localStorage.getItem('ZID_MERCHANT_STORE_DATA');
          if (savedStore) {
            const parsed = JSON.parse(savedStore);
            parsed.merchant = updatedCurrent;
            safeSetItem('ZID_MERCHANT_STORE_DATA', parsed);
          }
        } catch (e) {}
      }

      // Re-pull from the API so the table reflects MongoDB (real-time).
      setMerchantRefreshTrigger((n) => n + 1);
      toast.success(
        lockedNow
          ? `"${storeName}" has been suspended. Dashboard and storefront access are now blocked.`
          : `"${storeName}" has been reinstated.`
      );
    } finally {
      markMerchantActionPending(`lock:${ref}`, false);
    }
  };

  const handleDeleteMerchant = async (storeSlugOrRef: string, storeName: string) => {
    if (!window.confirm(`WARNING: Are you sure you want to permanently delete the merchant "${storeName}"? This action cannot be undone.`)) {
      return;
    }
    const targetMerchant = allMerchants.find((m) => m?.storeSlug === storeSlugOrRef)
      || allMerchants.find((m) => merchantActionRef(m) === storeSlugOrRef);
    const ref = merchantActionRef(targetMerchant) || String(storeSlugOrRef || '').trim();
    if (!ref) {
      toast.error('Cannot delete this store: it has no usable reference (code/id/slug).');
      return;
    }
    if (isMerchantActionPending(`delete:${ref}`)) return;
    markMerchantActionPending(`delete:${ref}`, true);
    try {
      // AWAIT the delete and only mutate the list when the backend confirms it,
      // so a failed request can never leave a phantom "deleted" row.
      const result = await deleteAdminMerchant(ref);
      if (!result.ok) {
        toast.error(`Delete failed: ${result.error || 'backend rejected the request'}`, {
          description: 'The store was not deleted.',
        });
        return;
      }
      const updatedMerchants = allMerchants.filter(
        (m) => m?.storeSlug !== storeSlugOrRef && merchantActionRef(m) !== ref
      );
      onUpdateAllMerchants(updatedMerchants);
      try {
        safeSetItem('ZID_ALL_MERCHANTS_INDEX', { lastUpdated: Date.now(), count: updatedMerchants.length });
        if (storeSlugOrRef) localStorage.removeItem(`ZID_MERCHANT_STORE_DATA_${storeSlugOrRef}`);
      } catch (e) {
        console.error('Failed to remove store data', e);
      }
      setMerchantRefreshTrigger((n) => n + 1);
      toast.success(`"${storeName}" has been deleted.`);
    } finally {
      markMerchantActionPending(`delete:${ref}`, false);
    }
  };

  /**
   * "CLEAN TEST DATA" — purge mock/test transactions from MongoDB.
   *
   * Calls POST /api/admin/requests { action: 'purge_test_data' }, which removes
   * ONLY rows that positively identify as test data (see isTestTransaction in
   * lib/adminRequests.ts) — real payments are never touched. Because that can
   * delete data permanently we show a summary first and require confirmation.
   */
  const handleClearFakeTransactions = async () => {
    if (isPurgingTestData) return;

    const firstConfirm = window.confirm(
      'CLEAN TEST DATA\n\nThis scans the subscription and theme-purchase collections for MOCK/TEST transactions and permanently deletes them.\n\nReal payment records are never deleted.\n\nRun a preview first to see exactly what would be removed?'
    );
    if (!firstConfirm) return;

    setIsPurgingTestData(true);
    setRequestsError(null);
    try {
      // 1. Dry run — report what WOULD be deleted without touching anything.
      const previewRes = await fetch('/api/admin/requests', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'purge_test_data', dryRun: true }),
      });
      const preview = (await previewRes.json()) as AdminPurgeResponse;
      if (preview?.ok === false) {
        setRequestsError(preview.error || 'Could not scan for test transactions.');
        return;
      }

      const wouldDelete = preview?.purge?.totalDeleted ?? 0;
      const scanned = preview?.purge?.scanned ?? 0;
      if (wouldDelete === 0) {
        setSaveSuccess('Clean Test Data: no mock/test transactions found (' + scanned + ' records scanned).');
        setTimeout(() => setSaveSuccess(null), 4000);
        return;
      }

      const breakdown = (preview?.purge?.deleted || [])
        .filter((d) => d.count > 0)
        .map((d) => '  • ' + d.collection + ': ' + d.count)
        .join('\n');

      const finalConfirm = window.confirm(
        'PREVIEW\n\n' + scanned + ' records scanned.\n' + wouldDelete + ' mock/test transaction(s) will be PERMANENTLY deleted:\n\n' + breakdown + '\n\nProceed with the deletion?'
      );
      if (!finalConfirm) return;

      // 2. Real purge, which also returns the refreshed (now-clean) lists.
      const purgeRes = await fetch('/api/admin/requests', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'purge_test_data' }),
      });
      const result = (await purgeRes.json()) as AdminPurgeResponse;
      if (result?.ok === false) {
        setRequestsError(result.error || 'Failed to clear test transactions.');
        return;
      }

      const deleted = result?.purge?.totalDeleted ?? 0;
      setSaveSuccess('Clean Test Data: permanently removed ' + deleted + ' mock/test transaction(s).');
      setTimeout(() => setSaveSuccess(null), 4000);

      // Refresh the tables from MongoDB, and clear the localStorage mirror so a
      // stale cached copy cannot resurrect the deleted rows on next load.
      await fetchRequests();
      onUpdatePendingRequests([]);
      if (onUpdateThemePurchaseRequests) {
        onUpdateThemePurchaseRequests([]);
      }
      try {
        localStorage.removeItem('ZID_PENDING_REQUESTS');
        localStorage.removeItem('ZID_THEME_PURCHASE_REQUESTS');
      } catch (e) {
        console.error('Failed to clear the cached transaction records', e);
      }
    } catch (e: any) {
      setRequestsError(e?.message || 'Failed to clear test transactions.');
    } finally {
      setIsPurgingTestData(false);
    }
  };

  const handleChangePlan = async (storeSlugOrRef: string) => {
    // Resolve by stable ref (the buttons pass `merchantActionRef(m)`), falling
    // back to the legacy storeName match for any other caller.
    const m = allMerchants.find(x => merchantActionRef(x) === storeSlugOrRef)
      || allMerchants.find(x => (x as any)?.storeSlug === storeSlugOrRef)
      || allMerchants.find(x => x?.storeName === storeSlugOrRef);
    if (!m) return;
    const storeName = m.storeName;
    const ref = merchantActionRef(m) || String(storeSlugOrRef || '').trim();
    if (!ref) {
      toast.error('Cannot change the plan: this store has no usable reference.');
      return;
    }
    if (isMerchantActionPending(`plan:${ref}`)) return;
    markMerchantActionPending(`plan:${ref}`, true);
    try {

    // Cycle free_trial → Starter → Growth → free_trial. Built from the LIVE
    // catalogue in `displayOrder` so this can never hand a merchant a plan that
    // no longer exists — it used to hardcode starter_3m/pro_6m/enterprise_12m,
    // which the 2-tier catalogue no longer serves.
    const cyclePlans: SubscriptionPlanId[] = ['free_trial', ...sortPlansByTier(platformPlans).map(p => p.id)];
    const currentIndex = cyclePlans.indexOf((m.subscriptionPlan || 'free_trial') as SubscriptionPlanId);
    const nextIndex = currentIndex < 0 ? 1 : (currentIndex + 1) % cyclePlans.length;
    const nextPlan = cyclePlans[nextIndex];

    const isNowTrial = nextPlan === 'free_trial';
    const { expiryDate, durationDays, plan_started_at, expires_at } = calculateSubscriptionExpiry(nextPlan, new Date());
    const newExpiry = isNowTrial ? undefined : expiryDate;
    const newTrialEndsAt = isNowTrial ? expires_at : undefined;
    const newTrialDaysRemaining = isNowTrial ? 30 : 0;

    const updatedMerchants = allMerchants.map(x => {
      if (merchantActionRef(x) === ref || x?.storeName === storeName) {
        const updatedM = {
          ...x,
          subscriptionPlan: nextPlan,
          subscriptionExpiry: newExpiry,
          plan_started_at: isNowTrial ? undefined : plan_started_at,
          expires_at: isNowTrial ? undefined : expires_at,
          planStartedAt: isNowTrial ? undefined : plan_started_at,
          expiresAt: isNowTrial ? undefined : expires_at,
          selectedPlanDays: isNowTrial ? undefined : durationDays,
          trialEndsAt: newTrialEndsAt,
          trialDaysRemaining: newTrialDaysRemaining
        };
        if (x.storeSlug) {
          try {
            const key = `ZID_MERCHANT_STORE_DATA_${x.storeSlug}`;
            const existing = localStorage.getItem(key);
            if (existing) {
              const parsed = JSON.parse(existing);
              parsed.merchant = updatedM;
              safeSetItem(key, parsed);
            }
          } catch (err) {}
        }
        return updatedM;
      }
      return x;
    });

    // Persist the plan change to the backend so it's immediately honoured on
    // subscription expiry / storefront access rights. Abort on failure so the
    // table never shows a plan that MongoDB did not accept.
    const planResult = await patchAdminMerchant(ref, 'change_plan', { plan: nextPlan });
    if (!planResult.ok) {
      toast.error(`Plan change failed: ${planResult.error || 'backend rejected the request'}`);
      return;
    }

    onUpdateAllMerchants(updatedMerchants);
    try {
      safeSetItem('ZID_ALL_MERCHANTS_INDEX', { lastUpdated: Date.now(), count: updatedMerchants.length });
    } catch (e) {}

    if (storeName === currentMerchant?.storeName) {
      const updatedCurrent = {
        ...currentMerchant,
        subscriptionPlan: nextPlan,
        subscriptionExpiry: newExpiry,
        plan_started_at: isNowTrial ? undefined : plan_started_at,
        expires_at: isNowTrial ? undefined : expires_at,
        planStartedAt: isNowTrial ? undefined : plan_started_at,
        expiresAt: isNowTrial ? undefined : expires_at,
        selectedPlanDays: isNowTrial ? undefined : durationDays,
        trialEndsAt: newTrialEndsAt,
        trialDaysRemaining: newTrialDaysRemaining
      };
      onUpdateMerchant(updatedCurrent);
      try {
        const savedSession = localStorage.getItem('zid_auth_session');
        if (savedSession) {
          const parsed = JSON.parse(savedSession);
          parsed.userProfile = updatedCurrent;
          safeSetItem('zid_auth_session', parsed);
        }
        const savedStore = localStorage.getItem('ZID_MERCHANT_STORE_DATA');
        if (savedStore) {
          const parsed = JSON.parse(savedStore);
          parsed.merchant = updatedCurrent;
          safeSetItem('ZID_MERCHANT_STORE_DATA', parsed);
        }
      } catch (e) {}
    }
    setMerchantRefreshTrigger((n) => n + 1);
    toast.success(`Changed plan for "${storeName}" to ${getPlanDisplayName(nextPlan)}`);
    } finally {
      markMerchantActionPending(`plan:${ref}`, false);
    }
  };

  // Rows shown in the table. Prefer the API-backed list; if the API returned
  // nothing (e.g. MongoDB unavailable) fall back to the in-memory merchants so
  // the admin still sees accounts and can act on them.
  const merchantRows: AdminMerchantRow[] = serverMerchants.length > 0
    ? serverMerchants
    : allMerchants.map((m) => ({
        id: m.id || m.storeSlug || '',
        storeCode: m.storeCode || m.store_code || '',
        storeId: m.storeId || '',
        storeName: m.storeName || 'Store',
        storeSlug: m.storeSlug || '',
        ownerName: m.ownerName || '',
        email: m.email || '',
        phone: m.phone || '',
        subscriptionPlan: String(m.subscriptionPlan || 'free_trial'),
        subscriptionExpiry: m.subscriptionExpiry || null,
        expiresAt: m.expiresAt || m.expires_at || null,
        planStartedAt: m.planStartedAt || m.plan_started_at || null,
        durationDays: m.durationDays || m.duration_days || 0,
        trialDaysRemaining: m.trialDaysRemaining ?? 0,
        trialEndsAt: m.trialEndsAt || null,
        isLocked: m.isLocked === true,
        totalSalesBDT: Number(m.totalSalesBDT || 0),
        onboardingProgress: Number(m.onboardingProgress || 0),
        createdAt: null,
      }));

  const merchantSlugPreview = normalizeMerchantSlug(merchantSlugInput);
  const merchantSlugValidation = validateMerchantSlug(merchantSlugPreview);
  const merchantSlugUnchanged = Boolean(merchantSlugEditTarget)
    && merchantSlugPreview === merchantSlugEditTarget?.storeSlug.trim().toLowerCase();

  // Client-side filtering still applies as a safety net (the server already
  // filtered, but this keeps the in-memory fallback consistent with the tabs).
  const filteredMerchants = merchantRows.filter(m => {
    const query = merchantSearchQuery.trim().toLowerCase();
    const matchesSearch = !query ||
      (m?.storeName || '').toLowerCase().includes(query) ||
      (m?.email || '').toLowerCase().includes(query) ||
      (m?.ownerName || '').toLowerCase().includes(query) ||
      (m?.storeSlug || '').toLowerCase().includes(query) ||
      (m?.storeCode || '').toLowerCase().includes(query) ||
      (m?.phone || '').toLowerCase().includes(query);

    if (!matchesSearch) return false;

    const plan = String(m.subscriptionPlan || '').toLowerCase();
    const isPaid = plan !== 'trial' && plan !== 'free_trial' && plan !== '';
    const isExpired = !!m.expiresAt && new Date(m.expiresAt).getTime() < Date.now();

    if (merchantStatusFilter === 'all') return true;
    if (merchantStatusFilter === 'active') return isPaid && !m.isLocked && !isExpired;
    if (merchantStatusFilter === 'trial') return !isPaid;
    if (merchantStatusFilter === 'suspended') return m.isLocked === true || isExpired;

    return true;
  });

  const totalMerchantPages = Math.ceil(filteredMerchants.length / merchantItemsPerPage);
  const paginatedMerchants = filteredMerchants.slice(
    (merchantCurrentPage - 1) * merchantItemsPerPage,
    merchantCurrentPage * merchantItemsPerPage
  );

  return (
    <div className="min-h-screen bg-[#12151F] text-slate-100 flex flex-col font-sans">

      {/* Super Admin Top Header Bar */}
      <header className="bg-[#181B26] border-b border-[#2E3548] px-6 py-4 flex items-center justify-between sticky top-0 z-50 shadow-lg">
        <div className="flex items-center gap-3">
          <BrandLogo size="md" subtitle="Super Admin Portal" />
          <span className="text-[10px] bg-red-500/20 text-red-400 font-bold px-2 py-0.5 rounded border border-red-500/30 uppercase">
            Restricted Access
          </span>
        </div>

        <div className="flex items-center gap-3">
          <button
            onClick={onSwitchToMerchantPortal}
            className="bg-[#202533] hover:bg-[#282E3F] text-slate-200 border border-[#3A435E] px-4 py-2 rounded-xl text-xs font-bold flex items-center gap-2 transition cursor-pointer"
          >
            <span>Switch to Merchant Dashboard ({currentMerchant?.storeName || 'Store'})</span>
            <ArrowUpRight className="w-4 h-4 text-[#D4AF37]" />
          </button>
        </div>
      </header>

      {/* Main Admin Body */}
      <div className="flex-1 p-6 max-w-7xl w-full mx-auto space-y-6">

        {/* Sub-tab Navigation - Grouped Category Dropdowns */}
        {(() => {
          const pendingApprovalsCount = pendingRequests.filter(r => r.status === 'pending').length;
          const unresolvedSupportCount = supportTickets.filter(t => t.status !== 'Resolved').length;
          // Real registered-merchant count from Supabase/MongoDB (the server's
          // `counts.all` totals the FULL set before status/search filtering).
          // Falls back to the in-memory merchant list before the request resolves.
          const totalMerchantAccounts = merchantCounts.all || allMerchants.length;

          type SubTabKey = 'analytics' | 'gateways' | 'approvals' | 'orders' | 'payouts' | 'merchants' | 'settings' | 'announcements' | 'plans' | 'themes' | 'support' | 'addons' | 'security' | 'broadcast' | 'team' | 'marketplace' | 'taxonomy' | 'logistics' | 'courier_dispatch' | 'courier_orders';

          interface NavSubItem {
            id: SubTabKey;
            label: string;
            icon: React.ComponentType<{ className?: string }>;
            badge?: number;
            badgeColor?: string;
          }

          interface NavCategory {
            id: string;
            title: string;
            icon: React.ComponentType<{ className?: string }>;
            items: NavSubItem[];
          }

          const navCategories: NavCategory[] = [
            {
              id: 'analytics_merchants',
              title: 'Analytics & Merchants',
              icon: DollarSign,
              items: [
                { id: 'analytics', label: 'Global Analytics & Sales', icon: DollarSign },
                { id: 'merchants', label: `Merchant Accounts (${totalMerchantAccounts})`, icon: Users },
                { id: 'approvals', label: 'Pending Subscriptions', icon: Clock, badge: pendingApprovalsCount, badgeColor: 'bg-amber-500 text-slate-950 font-black' },
              ]
            },
            {
              id: 'plans_features',
              title: 'Plans & Features',
              icon: ShoppingBag,
              items: [
                { id: 'plans', label: 'Subscription Plans', icon: ShoppingBag },
                { id: 'themes', label: 'Theme Manager', icon: Palette },
                { id: 'addons', label: 'Add-ons Manager', icon: Box },
              ]
            },
            {
              id: 'system_gateways',
              title: 'System & Gateways',
              icon: Settings,
              items: [
                { id: 'gateways', label: 'Live Payment Gateways', icon: CreditCard },
                { id: 'security', label: 'Security & Logs', icon: ShieldCheck },
                { id: 'settings', label: 'Platform Settings', icon: Settings },
              ]
            },
            {
              id: 'marketplace_ops',
              title: 'Marketplace',
              icon: Store,
              items: [
                { id: 'marketplace', label: 'Marketplace Studio', icon: Store },
                { id: 'orders', label: 'Order Payment Verification', icon: CreditCard },
                { id: 'payouts', label: 'Payout Requests', icon: Send },
                { id: 'taxonomy', label: 'Master Categories', icon: FolderTree },
                { id: 'logistics', label: 'Logistics / Shipping Settings', icon: Truck },
                { id: 'courier_dispatch', label: 'Courier Dispatch', icon: Truck, badgeColor: 'bg-emerald-500 text-white font-black' },
                { id: 'courier_orders', label: 'Courier Orders List', icon: ShoppingBag, badgeColor: 'bg-blue-500 text-white font-black' },
              ]
            },
            {
              id: 'support_comm',
              title: 'Support & Communication',
              icon: LifeBuoy,
              items: [
                { id: 'support', label: 'Support Tickets', icon: LifeBuoy, badge: unresolvedSupportCount, badgeColor: 'bg-red-500 text-white font-black' },
                { id: 'broadcast', label: 'Broadcast & Emails', icon: Bell },
                { id: 'announcements', label: 'Notice Banner', icon: AlertCircle },
              ]
            },
            {
              id: 'admin_access',
              title: 'Admin Access',
              icon: UserCog,
              items: [
                { id: 'team', label: 'Admin Team', icon: Users },
              ]
            }
          ];

          return (
            <div className="flex items-center border-b border-[#2E3548] gap-3 pb-3 flex-wrap">
              {navCategories.map((cat) => {
                const isCategoryActive = cat.items.some(item => item.id === activeSubTab);
                const catBadgeTotal = cat.items.reduce((acc, item) => acc + (item.badge || 0), 0);
                const CatIcon = cat.icon;
                const isOpen = openCategory === cat.id;

                return (
                  <div
                    key={cat.id}
                    className="relative group"
                    onMouseEnter={() => setOpenCategory(cat.id)}
                    onMouseLeave={() => setOpenCategory(null)}
                  >
                    <button
                      type="button"
                      onClick={() => setOpenCategory(isOpen ? null : cat.id)}
                      className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer border ${
                        isCategoryActive
                          ? 'bg-[#252B3B] text-[#D4AF37] border-[#D4AF37]/50 shadow-md shadow-[#D4AF37]/10'
                          : 'bg-[#181B26] text-slate-300 border-[#2E3548] hover:bg-[#202533] hover:text-white hover:border-slate-600'
                      }`}
                    >
                      <CatIcon className={`w-4 h-4 ${isCategoryActive ? 'text-[#D4AF37]' : 'text-slate-400'}`} />
                      <span>{cat.title}</span>
                      {catBadgeTotal > 0 && (
                        <span className="bg-amber-500 text-slate-950 font-black text-[10px] px-1.5 py-0.2 rounded-full">
                          {catBadgeTotal}
                        </span>
                      )}
                      <ChevronDown className={`w-3.5 h-3.5 transition-transform duration-200 ${
                        isOpen ? 'rotate-180 text-[#D4AF37]' : 'text-slate-400 group-hover:text-white'
                      }`} />
                    </button>

                    {/* Sub-menu Dropdown */}
                    <div className={`absolute top-full left-0 mt-1.5 w-64 bg-[#181B26] border border-[#2E3548] rounded-xl shadow-2xl p-2 z-50 transition-all duration-150 ${
                      isOpen
                        ? 'opacity-100 visible translate-y-0'
                        : 'opacity-0 invisible -translate-y-1 group-hover:opacity-100 group-hover:visible group-hover:translate-y-0'
                    }`}>
                      <div className="space-y-1">
                        {cat.items.map((sub) => {
                          const isSubActive = activeSubTab === sub.id;
                          const SubIcon = sub.icon;
                          return (
                            <button
                              key={sub.id}
                              onClick={() => {
                                setActiveSubTab(sub.id);
                                setOpenCategory(null);
                              }}
                              className={`w-full text-left flex items-center justify-between px-3 py-2.5 rounded-lg text-xs font-medium transition cursor-pointer ${
                                isSubActive
                                  ? 'bg-[#D4AF37]/20 text-[#D4AF37] font-bold border border-[#D4AF37]/40 shadow-sm'
                                  : 'text-slate-300 hover:bg-[#222838] hover:text-white'
                              }`}
                            >
                              <div className="flex items-center gap-2.5">
                                <SubIcon className={`w-4 h-4 ${isSubActive ? 'text-[#D4AF37]' : 'text-slate-400'}`} />
                                <span>{sub.label}</span>
                              </div>
                              {!!sub.badge && sub.badge > 0 && (
                                <span className={`text-[10px] px-1.5 py-0.5 rounded-full ${sub.badgeColor || 'bg-amber-500 text-slate-950'}`}>
                                  {sub.badge}
                                </span>
                              )}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          );
        })()}

        {/* Courier Dispatch Tab */}
        {activeSubTab === 'courier_dispatch' && (
          <div className="bg-[#181B26] border border-[#2E3548] rounded-2xl p-6 space-y-6">
            <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 border-b border-[#2E3548] pb-5">
              <div>
                <h3 className="text-base font-bold text-white flex items-center gap-2">
                  <Truck className="w-5 h-5 text-emerald-400" />
                  <span>Courier Dispatch &amp; Central API Integration</span>
                </h3>
                <p className="text-xs text-slate-400 mt-1">
                  Manage the platform's central courier account used to dispatch marketplace and automated orders. Each vendor's store address serves as the collection point.
                </p>
              </div>

              {/* Direct Quick Actions */}
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setActiveSubTab('courier_orders')}
                  className="bg-indigo-600/20 hover:bg-indigo-600/30 text-indigo-300 border border-indigo-500/30 px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5 transition cursor-pointer shadow-sm"
                >
                  <ShoppingBag className="w-3.5 h-3.5 text-indigo-400" />
                  <span>Courier Orders List</span>
                  <span className="ml-1 px-1.5 py-0.2 bg-indigo-500/30 text-indigo-200 rounded-full text-[10px] font-mono">
                    {courierOrders.length}
                  </span>
                  <ArrowUpRight className="w-3.5 h-3.5 opacity-70" />
                </button>

                <button
                  type="button"
                  onClick={() => setActiveSubTab('logistics')}
                  className="bg-emerald-600/20 hover:bg-emerald-600/30 text-emerald-300 border border-emerald-500/30 px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5 transition cursor-pointer shadow-sm"
                >
                  <Settings className="w-3.5 h-3.5 text-emerald-400" />
                  <span>Central Courier API Settings</span>
                  <ArrowUpRight className="w-3.5 h-3.5 opacity-70" />
                </button>
              </div>
            </div>

            {/* Provider & API Status Overview Grid */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {/* Card 1: Active Central Courier Provider */}
              <div className="bg-[#202533] border border-[#2E3548] p-4 rounded-xl space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] text-slate-400 font-bold uppercase tracking-wider">Active Central Provider</span>
                  <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${
                    gatewayForm.centralCourier?.enabled !== false
                      ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/30'
                      : 'bg-rose-500/10 text-rose-400 border-rose-500/30'
                  }`}>
                    {gatewayForm.centralCourier?.enabled !== false ? '● Active' : '○ Disabled'}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <Truck className="w-4 h-4 text-emerald-400 shrink-0" />
                  <span className="text-sm font-black text-white capitalize">
                    {gatewayForm.centralCourier?.provider ? `${gatewayForm.centralCourier.provider} Courier` : 'Steadfast Courier'}
                  </span>
                </div>
                <div className="pt-1">
                  <label className="block text-[10px] uppercase font-bold text-slate-500 mb-1">Switch Provider</label>
                  <select
                    value={gatewayForm.centralCourier?.provider || 'steadfast'}
                    onChange={(e) => setGatewayForm({
                      ...gatewayForm,
                      centralCourier: { ...defaultCentralCourier, ...gatewayForm.centralCourier, provider: e.target.value as any },
                    })}
                    className="w-full bg-[#181B26] border border-[#3A435E] rounded-lg px-3 py-1.5 text-xs text-white outline-none"
                  >
                    <option value="steadfast">Steadfast Courier</option>
                    <option value="pathao">Pathao Courier</option>
                    <option value="redx">RedX Logistics</option>
                    <option value="paperfly">Paperfly</option>
                    <option value="ecourier">eCourier</option>
                  </select>
                </div>
              </div>

              {/* Card 2: API Key & Secret Status */}
              <div className="bg-[#202533] border border-[#2E3548] p-4 rounded-xl space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] text-slate-400 font-bold uppercase tracking-wider">API Authentication</span>
                  {Boolean(gatewayForm.centralCourier?.apiKey) ? (
                    <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-400 border border-emerald-500/30 flex items-center gap-1">
                      <CheckCircle className="w-3 h-3" /> Configured
                    </span>
                  ) : (
                    <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-500/10 text-amber-400 border border-amber-500/30 flex items-center gap-1">
                      <AlertTriangle className="w-3 h-3" /> Missing Keys
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <Key className="w-4 h-4 text-indigo-400 shrink-0" />
                  <span className="text-xs font-mono text-slate-300">
                    {gatewayForm.centralCourier?.apiKey ? `Key: ••••${gatewayForm.centralCourier.apiKey.slice(-4)}` : 'No API key set'}
                  </span>
                </div>
                <div className="pt-1">
                  <button
                    type="button"
                    onClick={() => setActiveSubTab('logistics')}
                    className="w-full bg-[#181B26] hover:bg-[#282E3F] text-slate-300 hover:text-white border border-[#3A435E] rounded-lg px-3 py-1.5 text-[11px] font-semibold flex items-center justify-center gap-1.5 transition"
                  >
                    <Settings className="w-3 h-3 text-slate-400" />
                    <span>Edit API Credentials</span>
                  </button>
                </div>
              </div>

              {/* Card 3: Telegram Dispatch Alerts */}
              <div className="bg-[#202533] border border-[#2E3548] p-4 rounded-xl space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] text-slate-400 font-bold uppercase tracking-wider">Telegram Dispatch Bot</span>
                  {Boolean(gatewayForm.centralCourier?.telegramBotToken && gatewayForm.centralCourier?.telegramChatId) ? (
                    <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-sky-500/10 text-sky-400 border border-sky-500/30 flex items-center gap-1">
                      <CheckCircle className="w-3 h-3" /> Alerts Ready
                    </span>
                  ) : (
                    <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-slate-500/10 text-slate-400 border border-slate-500/30 flex items-center gap-1">
                      <Info className="w-3 h-3" /> Unconfigured
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <Send className="w-4 h-4 text-sky-400 shrink-0" />
                  <span className="text-xs font-mono text-slate-300">
                    {gatewayForm.centralCourier?.telegramChatId ? `Chat ID: ${gatewayForm.centralCourier.telegramChatId}` : 'No chat ID linked'}
                  </span>
                </div>
                <p className="text-[10px] text-slate-500 leading-tight">
                  Instant push notification to Admin Telegram on every parcel dispatch or error attempt.
                </p>
              </div>
            </div>

            {/* Operational Configuration & Guidance Card */}
            <div className="bg-[#202533] border border-[#2E3548] p-6 rounded-2xl space-y-4">
              <h4 className="text-xs font-bold text-slate-200 uppercase tracking-widest flex items-center gap-2">
                <Info className="w-4 h-4 text-emerald-400" />
                <span>Pickup &amp; Routing Operations</span>
              </h4>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="bg-[#181B26] border border-[#2E3548] p-4 rounded-xl space-y-1.5">
                  <span className="text-[10px] text-slate-400 font-bold uppercase tracking-wider">Parcel Collection Point</span>
                  <p className="text-xs text-white font-medium">Merchant's Store Profile Address</p>
                  <p className="text-[11px] text-slate-500 leading-relaxed">
                    The rider will collect the order directly from each merchant's configured store/pickup address. If a vendor profile lacks an address, the central platform fallback address is used.
                  </p>
                </div>

                <div className="bg-[#181B26] border border-[#2E3548] p-4 rounded-xl space-y-1.5">
                  <span className="text-[10px] text-slate-400 font-bold uppercase tracking-wider">Automated Ledger Logging</span>
                  <p className="text-xs text-white font-medium">Recorded in Courier Orders List</p>
                  <p className="text-[11px] text-slate-500 leading-relaxed">
                    Every click on "Send to Courier" (successful, failed, or manual) is recorded directly in the Supabase &amp; MongoDB ledger so the Super Admin never loses track of dispatches.
                  </p>
                </div>
              </div>

              <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 bg-[#181B26]/60 border border-[#2E3548] p-4 rounded-xl">
                <div className="text-xs text-slate-400">
                  Looking for order tracking codes, statuses, and courier airway bills?
                </div>
                <button
                  type="button"
                  onClick={() => setActiveSubTab('courier_orders')}
                  className="bg-indigo-600 hover:bg-indigo-500 text-white px-4 py-2 rounded-xl text-xs font-bold flex items-center gap-2 transition cursor-pointer shadow-md"
                >
                  <ShoppingBag className="w-3.5 h-3.5" />
                  <span>Open Courier Orders List</span>
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Courier Orders List Tab */}
        {activeSubTab === 'courier_orders' && (
          <CourierOrdersList
            courierOrders={courierOrders}
            courierOrdersLoading={courierOrdersLoading}
            courierOrdersError={courierOrdersError}
            onRefresh={fetchCourierOrders}
          />
        )}

        {/* 1. ANALYTICS & GLOBAL SALES TAB */}
        {activeSubTab === 'analytics' && (
          <div className="space-y-6">
            {/* Stat Cards */}
            <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
              <div className="bg-[#181B26] border border-[#2E3548] rounded-2xl p-5 space-y-2">
                <div className="flex items-center justify-between text-slate-400">
                  <span className="text-xs uppercase font-semibold">Total Platform Sales</span>
                  <DollarSign className="w-5 h-5 text-[#D4AF37]" />
                </div>
                <div className="text-2xl font-black text-white">৳{aggregateMerchantSales.toLocaleString()} BDT</div>
                <div className="text-[11px] text-[#D4AF37] flex items-center gap-1 font-semibold">
                  <span>{totalCompletedOrders.toLocaleString()} completed orders across {totalOnboardedStores.toLocaleString()} stores</span>
                </div>
              </div>

              <div className="bg-[#181B26] border border-[#2E3548] rounded-2xl p-5 space-y-2">
                <div className="flex items-center justify-between text-slate-400">
                  <span className="text-xs uppercase font-semibold">Total Order Volume</span>
                  <ShoppingBag className="w-5 h-5 text-indigo-400" />
                </div>
                <div className="text-2xl font-black text-white">{totalOrderVolume.toLocaleString()} Orders</div>
                <div className="text-[11px] text-slate-400">Avg order value ৳{averageOrderValueBDT.toLocaleString()} BDT</div>
              </div>

              <div className="bg-[#181B26] border border-[#2E3548] rounded-2xl p-5 space-y-2">
                <div className="flex items-center justify-between text-slate-400">
                  <span className="text-xs uppercase font-semibold">SaaS Subscription Revenue</span>
                  <CreditCard className="w-5 h-5 text-pink-400" />
                </div>
                <div className="text-2xl font-black text-white">৳{platformSubscriptionRevenue.toLocaleString()} BDT</div>
                <div className="text-[11px] text-pink-400 font-semibold">{retainedPercent}% Retained SaaS Earnings • {paidMerchantCount.toLocaleString()} paid plans</div>
              </div>

              <div className="bg-[#181B26] border border-[#2E3548] rounded-2xl p-5 space-y-2">
                <div className="flex items-center justify-between text-slate-400">
                  <span className="text-xs uppercase font-semibold">Active Merchants</span>
                  <Users className="w-5 h-5 text-amber-400" />
                </div>
                <div className="text-2xl font-black text-white">{activeMerchantCount.toLocaleString()} Stores</div>
                <div className="text-[11px] text-amber-400 font-semibold">{totalOnboardedStores.toLocaleString()} total onboarded stores</div>
              </div>
            </div>

            {/* AI Executive Summary Widget */}
            <div className="bg-[#181B26] border border-[#2E3548] rounded-2xl p-6 space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-base font-bold text-white flex items-center gap-2">
                  <Cpu className="w-5 h-5 text-indigo-400" />
                  AI Executive Summary
                </h3>
                <button
                  onClick={generateExecutiveSummary}
                  disabled={isGeneratingSummary}
                  className="bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white font-bold px-4 py-2 rounded-xl text-xs flex items-center gap-1.5 cursor-pointer transition"
                >
                  {isGeneratingSummary ? 'Analyzing...' : 'Generate Insights'}
                </button>
              </div>
              {analyticsSummary && (
                <div className="bg-[#202533] p-4 rounded-xl text-slate-300 text-sm leading-relaxed whitespace-pre-wrap border border-[#2E3548]">
                  {analyticsSummary}
                </div>
              )}
              {!analyticsSummary && summaryError && (
                <div className="bg-amber-500/10 border-amber-500/30 text-amber-300 p-4 rounded-xl text-xs leading-relaxed flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 mt-0.5 flex-shrink-0" />
                  <span>{summaryError}</span>
                </div>
              )}
            </div>

            {/* Recent Platform Activity & Top Stores */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              <div className="bg-[#181B26] border border-[#2E3548] rounded-2xl p-6 space-y-4">
                <h3 className="text-base font-bold text-white flex items-center gap-2">
                  <Users className="w-5 h-5 text-[#D4AF37]" />
                  Top Revenue Generating Stores
                </h3>
                <div className="space-y-3">
                  {topStores.length > 0 ? (
                    topStores.map((m, idx) => (
                      <div key={idx} className="bg-[#202533] border border-[#2E3548] p-3.5 rounded-xl flex items-center justify-between">
                        <div className="flex items-center gap-3">
                          <div className="w-9 h-9 rounded-xl bg-indigo-500/20 text-indigo-400 font-bold flex items-center justify-center">
                            {(m?.storeName || 'S').charAt(0)}
                          </div>
                          <div>
                            <div className="text-sm font-bold text-white">{m?.storeName || ''}</div>
                            <div className="text-xs text-slate-400">store.zid.sa/{m?.storeSlug || ''}</div>
                          </div>
                        </div>
                        <div className="text-right">
                          <div className="text-sm font-bold text-[#D4AF37]">৳{(m?.totalSalesBDT || 0).toLocaleString()} BDT</div>
                          <div className="text-[10px] text-slate-400 uppercase">{Number(m?.orderCount || 0).toLocaleString()} orders • {(m?.subscriptionPlan || 'Basic').replace(/_/g, ' ')} plan</div>
                        </div>
                      </div>
                    ))
                  ) : (
                    <div className="text-center py-10 bg-[#202533]/50 border border-dashed border-[#2E3548] rounded-xl text-slate-500 text-sm">
                      এখনো কোনো স্টোর সেলস শুরু করেনি।
                    </div>
                  )}
                </div>
              </div>

              <div className="bg-[#181B26] border border-[#2E3548] rounded-2xl p-6 space-y-4">
                <h3 className="text-base font-bold text-white flex items-center gap-2">
                  <CreditCard className="w-5 h-5 text-pink-400" />
                  Recent Subscription Renewals
                </h3>
                <div className="space-y-3">
                  {recentRenewals.length > 0 ? (
                    recentRenewals.slice(0, 5).map((req, idx) => (
                      <div key={idx} className="bg-[#202533] border border-[#2E3548] p-3.5 rounded-xl flex items-center justify-between">
                        <div>
                          <div className="text-sm font-bold text-white">{req?.storeName || 'Store'}</div>
                          <div className="text-xs text-slate-400">
                            {req.planName} • {String(req.paymentMethod || 'Admin').replace(/_admin$/, '')} (TrxID: {req.transactionId || '—'})
                          </div>
                        </div>
                        <div className="text-right">
                          <div className="text-sm font-bold text-[#D4AF37]">৳{Number(req.amountBDT || 0).toLocaleString()} BDT</div>
                          <div className="flex items-center justify-end gap-2 mt-1">
                            <span className={`text-[10px] px-2 py-0.5 rounded-full font-bold uppercase ${/active|approved|completed/i.test(req.status || '') ? 'bg-emerald-500/20 text-emerald-400' : 'bg-[#D4AF37]/20 text-[#D4AF37]'}`}>
                              {req.status || 'active'}
                            </span>
                            {req.date && (
                              <span className="text-[10px] text-slate-500">{new Date(req.date).toLocaleDateString()}</span>
                            )}
                          </div>
                        </div>
                      </div>
                    ))
                  ) : (
                    <div className="text-center py-10 bg-[#202533]/50 border border-dashed border-[#2E3548] rounded-xl text-slate-500 text-sm">
                      কোনো সাম্প্রতিক রিনিউয়াল পাওয়া যায়নি।
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* 2. PENDING SUBSCRIPTION REQUESTS & APPROVAL WORKFLOW TAB */}
        {activeSubTab === 'approvals' && (
          <div className="bg-[#181B26] border border-[#2E3548] rounded-2xl p-6 space-y-6">
              <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
              <div>
                <h3 className="text-base font-bold text-white">Approvals & Requests Management</h3>
                <p className="text-xs text-slate-400">
                  Verify Transaction IDs (TrxID) and process subscription or theme purchase requests.
                </p>
              </div>
              <div className="flex items-center gap-3">
                <button
                  onClick={handleClearFakeTransactions}
                  disabled={isPurgingTestData}
                  className={`px-3 py-1.5 rounded-lg border-red-500/30 text-[10px] font-black uppercase tracking-wider transition-all flex items-center gap-2 ${
                    isPurgingTestData
                      ? 'bg-red-500/20 text-red-300 cursor-wait'
                      : 'bg-red-500/10 hover:bg-red-500 text-red-400 hover:text-white cursor-pointer'
                  }`}
                  title="Scan for and permanently delete mock/test transactions"
                >
                  <Trash2 className={`w-3 h-3 ${isPurgingTestData ? 'animate-pulse' : ''}`} />
                  {isPurgingTestData ? 'Cleaning...' : 'Clean Test Data'}
                </button>
                <div className="bg-[#202533] p-1 rounded-xl border border-[#2E3548] flex">
                  {(['All', 'Pending', 'Approved', 'Rejected'] as ApprovalFilter[]).map((status) => {
                    const count = requestCounts[status.toLowerCase() as keyof AdminRequestCounts];
                    return (
                      <button
                        key={status}
                        onClick={() => setApprovalStatusFilter(status)}
                        title={`Show ${status.toLowerCase()} requests`}
                        className={`px-3.5 py-1.5 rounded-lg text-[10px] font-black uppercase transition-all cursor-pointer flex items-center gap-1.5 ${
                          approvalStatusFilter === status
                            ? 'bg-indigo-600 text-white shadow-lg'
                            : 'text-slate-500 hover:text-white'
                        }`}
                      >
                        {status}
                        {typeof count === 'number' && (
                          <span
                            className={`px-1.5 rounded-md text-[9px] ${
                              approvalStatusFilter === status ? 'bg-white/20 text-white' : 'bg-[#181B26] text-slate-400'
                            }`}
                          >
                            {count}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            <div className="overflow-x-auto border border-[#2E3548] rounded-xl bg-[#202533]/40">
              <table className="w-full text-left text-xs">
                <thead className="bg-[#202533] text-slate-400 uppercase font-semibold border-b border-[#2E3548]">
                  <tr>
                    <th className="p-3.5 font-black text-[10px]">Merchant Store & Email</th>
                    <th className="p-3.5 font-black text-[10px]">Requested Plan & Amount</th>
                    <th className="p-3.5 font-black text-[10px]">Payment Method</th>
                    <th className="p-3.5 font-black text-[10px]">Transaction ID (TrxID)</th>
                    <th className="p-3.5 font-black text-[10px]">Status</th>
                    <th className="p-3.5 text-right font-black text-[10px]">Approval Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#2E3548]">
                  {filteredSubscriptionRequests.map((req) => (
                    <tr key={req.id} className="hover:bg-[#202533]/50 transition group">
                      <td className="p-3.5">
                        <div className="font-bold text-white">{req?.storeName || 'Store'}</div>
                        <div className="text-[11px] text-slate-400">{req.email}</div>
                      </td>
                      <td className="p-3.5">
                        <div className="font-bold text-white">{req.planName}</div>
                        <div className="text-[11px] text-[#D4AF37] font-bold">৳{Number((req as any).amountBDT ?? (req as any).amount ?? (req as any).planPrice ?? (req as any).price ?? 0).toLocaleString()} BDT</div>
                      </td>
                      <td className="p-3.5 font-semibold text-slate-200 capitalize">
                        {req.paymentMethod.replace('_admin', '')}
                      </td>
                      <td className="p-3.5">
                        <div className="flex items-center gap-2">
                          <span className="font-mono bg-[#181B26] text-pink-400 px-2.5 py-1 rounded border border-[#2E3548] font-bold text-[11px]">
                            {req.transactionId}
                          </span>
                          <button
                            onClick={() => handleCopyToClipboard(req.transactionId)}
                            className="p-1.5 hover:bg-[#3A435E] rounded-lg transition-colors cursor-pointer text-slate-500 hover:text-white"
                            title="Copy Transaction ID"
                          >
                            {copySuccess === req.transactionId ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                          </button>
                        </div>
                      </td>
                      <td className="p-3.5">
                        <span className={`px-2.5 py-1 rounded-lg font-black uppercase text-[9px] border ${
                          req.status === 'pending' ? 'bg-amber-500/10 text-amber-400 border-amber-500/20' :
                          req.status === 'approved' ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20' :
                          'bg-red-500/10 text-red-400 border-red-500/20'
                        }`}>
                          {req.status}
                        </span>
                      </td>
                      <td className="p-3.5 text-right space-x-2">
                        <button
                          onClick={() => {
                            setSelectedApprovalRequest({...req, type: 'subscription'});
                            setIsApprovalDetailsModalOpen(true);
                          }}
                          className="bg-indigo-600/10 hover:bg-indigo-600 text-indigo-400 hover:text-white font-bold px-3 py-1.5 rounded-lg text-[10px] uppercase transition cursor-pointer border border-indigo-500/20"
                        >
                          View Details
                        </button>
                        {req.status === 'pending' && (
                          <button
                            onClick={() => handleApproveRequest(req.id)}
                            disabled={approvingIds.has(`sub:${req.id}`)}
                            className="bg-[#D4AF37] hover:bg-[#FCF6BA] text-slate-950 font-bold px-3 py-1.5 rounded-lg text-[10px] uppercase transition cursor-pointer shadow-lg shadow-amber-500/20 disabled:opacity-60 disabled:cursor-wait"
                          >
                            {approvingIds.has(`sub:${req.id}`) ? 'Approving…' : 'Approve'}
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                  {filteredSubscriptionRequests.length === 0 && (
                    <tr>
                      <td colSpan={6} className="p-12 text-center text-slate-500">
                        <div className="w-12 h-12 bg-[#202533] rounded-full flex items-center justify-center mx-auto mb-3 text-slate-600">
                          <History className="w-6 h-6" />
                        </div>
                        <p className="font-bold uppercase text-[10px] tracking-widest">No matching subscription requests found</p>
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            {/* SECTION 2: Theme Purchase Requests Table */}
            <div className="pt-6 border-t border-[#2E3548] space-y-4">
              <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
                <div>
                  <h3 className="text-base font-bold text-white flex items-center gap-2">
                    <ShoppingBag className="w-5 h-5 text-amber-400" />
                    <span>Theme Purchase Requests</span>
                  </h3>
                  <p className="text-xs text-slate-400">
                    Review merchant payment Txn IDs for standalone theme purchases.
                  </p>
                </div>
              </div>

              <div className="overflow-x-auto border border-[#2E3548] rounded-xl bg-[#202533]/40">
                <table className="w-full text-left text-xs">
                  <thead className="bg-[#202533] text-slate-400 uppercase font-semibold border-b border-[#2E3548]">
                    <tr>
                      <th className="p-3.5 font-black text-[10px]">Merchant Store & Email</th>
                      <th className="p-3.5 font-black text-[10px]">Purchased Theme</th>
                      <th className="p-3.5 font-black text-[10px]">Amount</th>
                      <th className="p-3.5 font-black text-[10px]">Payment Method</th>
                      <th className="p-3.5 font-black text-[10px]">Transaction ID</th>
                      <th className="p-3.5 font-black text-[10px]">Status</th>
                      <th className="p-3.5 text-right font-black text-[10px]">Admin Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#2E3548]">
                    {filteredThemeRequests.map((req) => (
                      <tr key={req.id} className="hover:bg-[#202533] transition group">
                        <td className="p-3.5">
                          <div className="font-bold text-white">{req?.storeName || 'Store'}</div>
                          <div className="text-[11px] text-slate-400">{req.email}</div>
                          {req.storeId && (
                            <div className="text-[10px] bg-indigo-500/10 text-indigo-300 px-1.5 py-0.5 rounded inline-block mt-1 border border-indigo-500/20">
                              Store ID: {req.storeId}
                            </div>
                          )}
                        </td>
                        <td className="p-3.5">
                          <div className="font-bold text-white">{req.themeName}</div>
                          <div className="text-[10px] text-slate-400 font-mono uppercase">ID: {req.themeId}</div>
                        </td>
                        <td className="p-3.5 font-bold text-[#D4AF37]">
                          ৳{Number((req as any).amountBDT ?? (req as any).amount ?? (req as any).planPrice ?? (req as any).price ?? 0).toLocaleString()} BDT
                        </td>
                        <td className="p-3.5 font-semibold text-slate-200 capitalize">
                          {req.paymentMethod}
                        </td>
                        <td className="p-3.5">
                          <div className="flex items-center gap-2">
                            <span className="font-mono bg-[#181B26] text-pink-400 px-2.5 py-1 rounded border border-[#2E3548] font-bold text-[11px]">
                              {req.transactionId}
                            </span>
                            <button
                              onClick={() => handleCopyToClipboard(req.transactionId)}
                              className="p-1.5 hover:bg-[#3A435E] rounded-lg transition-colors cursor-pointer text-slate-500 hover:text-white"
                            >
                              {copySuccess === req.transactionId ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                            </button>
                          </div>
                        </td>
                        <td className="p-3.5">
                          <span className={`px-2.5 py-1 rounded-lg font-black uppercase text-[9px] border ${
                            req.status === 'pending_approval' ? 'bg-amber-500/10 text-amber-400 border-amber-500/20' :
                            req.status === 'approved' ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20' :
                            'bg-red-500/10 text-red-400 border-red-500/20'
                          }`}>
                            {req.status.replace('_approval', '')}
                          </span>
                        </td>
                        <td className="p-3.5 text-right space-x-2">
                          <button
                            onClick={() => {
                              setSelectedApprovalRequest({...req, type: 'theme'});
                              setIsApprovalDetailsModalOpen(true);
                            }}
                            className="bg-indigo-600/10 hover:bg-indigo-600 text-indigo-400 hover:text-white font-bold px-3 py-1.5 rounded-lg text-[10px] uppercase transition cursor-pointer border border-indigo-500/20"
                          >
                            Details
                          </button>
                          {req.status === 'pending_approval' && (
                            <button
                              onClick={() => handleApproveThemePurchase(req.id)}
                              disabled={approvingIds.has(`theme:${req.id}`)}
                              className="bg-emerald-600 hover:bg-emerald-500 text-white font-bold px-3 py-1.5 rounded-lg text-[10px] uppercase transition cursor-pointer shadow-lg shadow-emerald-600/20 disabled:opacity-60 disabled:cursor-wait"
                            >
                              {approvingIds.has(`theme:${req.id}`) ? 'Approving…' : 'Approve'}
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                    {filteredThemeRequests.length === 0 && (
                      <tr>
                        <td colSpan={7} className="p-12 text-center text-slate-500">
                          <div className="w-12 h-12 bg-[#202533] rounded-full flex items-center justify-center mx-auto mb-3 text-slate-600">
                            <ShoppingBag className="w-6 h-6" />
                          </div>
                          <p className="font-bold uppercase text-[10px] tracking-widest">No matching theme requests found</p>
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* 2c. VENDOR PAYOUT REQUESTS — TrxID + Accept / Mark as Paid */}
        {activeSubTab === 'payouts' && <PayoutRequestsPanel />}

        {/* 2b. ORDER PAYMENT VERIFICATION — super admin queue */}
        {activeSubTab === 'orders' && (
          <div className="bg-[#181B26] border border-[#2E3548] rounded-2xl p-6 space-y-6">
            <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
              <div>
                <h3 className="text-base font-bold text-white flex items-center gap-2">
                  <CreditCard className="w-5 h-5 text-indigo-400" />
                  <span>Order Payment Verification</span>
                </h3>
                <p className="text-xs text-slate-400 mt-1">
                  Orders paid by wallet (bKash / Nagad / Bank) whose TrxID the
                  platform has not yet verified. Payments are now approved or
                  rejected directly from the Telegram alert — this list is the
                  live status view and needs no manual action.
                </p>
              </div>
              <span
                className={`text-xs font-bold px-3 py-1 rounded-full border shrink-0 ${
                  verificationOrders.length > 0
                    ? 'bg-amber-500/10 text-amber-400 border-amber-500/30'
                    : 'text-slate-400 bg-slate-500/10 border-slate-500/30'
                }`}
              >
                {verificationOrders.length} Pending Verification
              </span>
            </div>

            <div className="overflow-x-auto border border-[#2E3548] rounded-xl bg-[#202533]/40">
              <table className="w-full text-left text-xs">
                <thead className="bg-[#202533] text-slate-400 uppercase font-semibold border-b border-[#2E3548]">
                  <tr>
                    <th className="p-3.5 font-black text-[10px]">Order #</th>
                    <th className="p-3.5 font-black text-[10px]">Customer</th>
                    <th className="p-3.5 font-black text-[10px]">Merchant (Seller)</th>
                    <th className="p-3.5 font-black text-[10px]">Amount BDT</th>
                    <th className="p-3.5 font-black text-[10px]">Method</th>
                    <th className="p-3.5 font-black text-[10px]">TrxID</th>
                    <th className="p-3.5 font-black text-[10px]">Ordered</th>
                    <th className="p-3.5 text-right font-black text-[10px]">Admin Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#2E3548]">
                  {verificationLoading && verificationOrders.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="p-12 text-center text-slate-400">Loading pending payments…</td>
                    </tr>
                  ) : verificationOrders.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="p-12 text-center text-slate-500">
                        <div className="w-12 h-12 bg-[#202533] rounded-full flex items-center justify-center mx-auto mb-3 text-slate-600">
                          <CreditCard className="w-6 h-6" />
                        </div>
                        <p className="font-bold uppercase text-[10px] tracking-widest">No payments awaiting verification</p>
                      </td>
                    </tr>
                  ) : (
                    verificationOrders.map((ord) => {
                      return (
                        <tr key={ord.id} className="hover:bg-[#202533]/50 transition group">
                          <td className="p-3.5">
                            <div className="font-mono font-bold text-white text-xs">{ord.orderNumber}</div>
                          </td>
                          <td className="p-3.5">
                            <div className="font-bold text-white">{ord.customerName}</div>
                            <div className="text-[11px] text-slate-400 font-mono">{ord.customerPhone}</div>
                          </td>
                          <td className="p-3.5">
                            <div className="font-semibold text-slate-200">{ord.vendor_name || ord.store_name || 'Store'}</div>
                            {ord.store_slug && (
                              <div className="text-[10px] text-slate-500 truncate max-w-[160px]">{ord.store_slug}</div>
                            )}
                          </td>
                          <td className="p-3.5 font-extrabold text-[#00D68F] text-xs">৳{toNumber(ord.totalBDT)}</td>
                          <td className="p-3.5 font-semibold text-slate-200 capitalize">{ord.paymentMethod}</td>
                          <td className="p-3.5">
                            <span className="font-mono bg-[#181B26] text-pink-400 px-2.5 py-1 rounded border border-[#2E3548] font-bold text-[10px]">
                              {ord.transactionId || '—'}
                            </span>
                          </td>
                          <td className="p-3.5 text-slate-400 text-[11px] font-mono">
                            {new Date(ord.createdAt || ord.created_at || 0).toLocaleDateString() || '—'}
                          </td>
                          <td className="p-3.5 text-right">
                            {/*
                             * Decisions are made from the Telegram alert's inline buttons
                             * or directly right here via quick Approve.
                             * Decided rows update immediately in MongoDB & disappear on the next poll.
                             */}
                            <div className="flex items-center justify-end gap-2">
                              <span className="inline-flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-amber-400 bg-amber-500/10 border border-amber-500/30 px-2.5 py-1 rounded-lg">
                                <span className="w-1.5 h-1.5 rounded-full bg-amber-400 animate-pulse" />
                                Awaiting Telegram
                              </span>
                              <button
                                type="button"
                                disabled={processingVerificationId === (ord.id || ord.orderNumber)}
                                onClick={async () => {
                                  const targetId = String(ord.orderNumber || ord.id || '').replace(/^#/, '').trim();
                                  if (!targetId) return;
                                  setProcessingVerificationId(ord.id || ord.orderNumber);
                                  try {
                                    const res = await fetch(`/api/admin/orders/${encodeURIComponent(targetId)}/payment-verification`, {
                                      method: 'PATCH',
                                      headers: { 'Content-Type': 'application/json' },
                                      body: JSON.stringify({
                                        action: 'approve',
                                        processed_by: 'super_admin_ui',
                                        order_number: targetId,
                                        orderNumber: targetId,
                                      }),
                                    });
                                    const json = await res.json().catch(() => null);
                                    if (json?.ok) {
                                      toast.success(`Payment verified & approved for ${targetId}`);
                                      void fetchVerificationOrders();
                                    } else {
                                      toast.error(json?.error || 'Verification failed');
                                    }
                                  } catch (err: any) {
                                    toast.error(err?.message || 'Verification request failed');
                                  } finally {
                                    setProcessingVerificationId(null);
                                  }
                                }}
                                className="px-2.5 py-1 bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-400 border border-emerald-500/40 rounded-lg text-[10px] font-bold transition flex items-center gap-1 disabled:opacity-50"
                                title="Approve payment directly from Super Admin"
                              >
                                {processingVerificationId === (ord.id || ord.orderNumber) ? 'Approving…' : 'Approve'}
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* 3. DYNAMIC PAYMENT GATEWAY SETTINGS TAB */}
        {activeSubTab === 'gateways' && (
          <div className="bg-[#181B26] border border-[#2E3548] rounded-2xl p-6 space-y-6">
            <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
              <div>
                <h3 className="text-base font-bold text-white flex items-center gap-2">
                  <Wallet className="w-5 h-5 text-indigo-500" />
                  Live Payment Gateways Configuration
                </h3>
                <p className="text-xs text-slate-400 mt-1">
                  Manage official account numbers for merchant subscription and theme payments.
                </p>
              </div>
              <button
                onClick={() => setIsCustomGatewayModalOpen(true)}
                className="bg-indigo-600 hover:bg-indigo-500 text-white font-bold px-4 py-2.5 rounded-xl text-xs flex items-center gap-2 transition shadow-lg shadow-indigo-600/20 cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                <span>Add Custom Payment Method</span>
              </button>
            </div>

            {gatewaySavedMessage && (
              <div className="bg-emerald-500/20 border border-emerald-500/40 text-emerald-400 p-4 rounded-xl text-xs font-bold flex items-center gap-2 animate-in fade-in slide-in-from-top-2">
                <CheckCircle2 className="w-4 h-4" />
                Payment gateways updated and synced successfully!
              </div>
            )}

            <form onSubmit={handleSaveGateways} className="space-y-8">
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                {/* bKash Config */}
                <div className={`bg-[#202533] border transition-all duration-300 rounded-2xl overflow-hidden ${gatewayForm.bkashActive ? 'border-[#2E3548]' : 'border-red-500/20 opacity-60 grayscale'}`}>
                  <div className="p-5 border-b border-[#2E3548] flex items-center justify-between bg-[#181B26]/50">
                    <div className="flex items-center gap-3">
                      <div className="w-10 h-10 rounded-xl bg-pink-500 flex items-center justify-center text-white font-black text-xs shadow-lg shadow-pink-500/20">bKash</div>
                      <h4 className="font-bold text-white text-sm">bKash Admin</h4>
                    </div>
                    <div
                      onClick={() => setGatewayForm({...gatewayForm, bkashActive: !gatewayForm.bkashActive})}
                      className={`w-10 h-5 rounded-full transition-all relative cursor-pointer ${gatewayForm.bkashActive ? 'bg-pink-500' : 'bg-slate-700'}`}
                    >
                      <div className={`absolute top-0.5 w-4 h-4 rounded-full bg-white transition-all shadow-sm ${gatewayForm.bkashActive ? 'left-5.5' : 'left-0.5'}`} />
                    </div>
                  </div>
                  <div className="p-5 space-y-4">
                    <div>
                      <label className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">Merchant Number</label>
                      <input
                        type="text"
                        value={gatewayForm.bkashNumber}
                        onChange={(e) => setGatewayForm({ ...gatewayForm, bkashNumber: e.target.value })}
                        placeholder="018XXXXXXXX"
                        disabled={!gatewayForm.bkashActive}
                        className="w-full bg-[#181B26] border border-[#3A435E] rounded-xl px-4 py-2.5 text-sm text-white font-mono focus:ring-2 focus:ring-pink-500/50 outline-none disabled:opacity-50"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">Account Type</label>
                      <select
                        value={gatewayForm.bkashType}
                        onChange={(e) => setGatewayForm({ ...gatewayForm, bkashType: e.target.value })}
                        disabled={!gatewayForm.bkashActive}
                        className="w-full bg-[#181B26] border border-[#3A435E] rounded-xl px-4 py-2.5 text-sm text-white outline-none appearance-none disabled:opacity-50"
                      >
                        <option value="Personal">Personal</option>
                        <option value="Merchant">Merchant</option>
                        <option value="Agent">Agent</option>
                      </select>
                    </div>
                  </div>
                </div>

                {/* Nagad Config */}
                <div className={`bg-[#202533] border transition-all duration-300 rounded-2xl overflow-hidden ${gatewayForm.nagadActive ? 'border-[#2E3548]' : 'border-red-500/20 opacity-60 grayscale'}`}>
                  <div className="p-5 border-b border-[#2E3548] flex items-center justify-between bg-[#181B26]/50">
                    <div className="flex items-center gap-3">
                      <div className="w-10 h-10 rounded-xl bg-orange-500 flex items-center justify-center text-white font-black text-xs shadow-lg shadow-orange-500/20">Nagad</div>
                      <h4 className="font-bold text-white text-sm">Nagad Admin</h4>
                    </div>
                    <div
                      onClick={() => setGatewayForm({...gatewayForm, nagadActive: !gatewayForm.nagadActive})}
                      className={`w-10 h-5 rounded-full transition-all relative cursor-pointer ${gatewayForm.nagadActive ? 'bg-orange-500' : 'bg-slate-700'}`}
                    >
                      <div className={`absolute top-0.5 w-4 h-4 rounded-full bg-white transition-all shadow-sm ${gatewayForm.nagadActive ? 'left-5.5' : 'left-0.5'}`} />
                    </div>
                  </div>
                  <div className="p-5 space-y-4">
                    <div>
                      <label className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">Merchant Number</label>
                      <input
                        type="text"
                        value={gatewayForm.nagadNumber}
                        onChange={(e) => setGatewayForm({ ...gatewayForm, nagadNumber: e.target.value })}
                        placeholder="017XXXXXXXX"
                        disabled={!gatewayForm.nagadActive}
                        className="w-full bg-[#181B26] border border-[#3A435E] rounded-xl px-4 py-2.5 text-sm text-white font-mono focus:ring-2 focus:ring-orange-500/50 outline-none disabled:opacity-50"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">Account Type</label>
                      <select
                        value={gatewayForm.nagadType}
                        onChange={(e) => setGatewayForm({ ...gatewayForm, nagadType: e.target.value })}
                        disabled={!gatewayForm.nagadActive}
                        className="w-full bg-[#181B26] border border-[#3A435E] rounded-xl px-4 py-2.5 text-sm text-white outline-none appearance-none disabled:opacity-50"
                      >
                        <option value="Personal">Personal</option>
                        <option value="Merchant">Merchant</option>
                        <option value="Agent">Agent</option>
                      </select>
                    </div>
                  </div>
                </div>

                {/* Rocket Config */}
                <div className={`bg-[#202533] border transition-all duration-300 rounded-2xl overflow-hidden ${gatewayForm.rocketActive ? 'border-[#2E3548]' : 'border-red-500/20 opacity-60 grayscale'}`}>
                  <div className="p-5 border-b border-[#2E3548] flex items-center justify-between bg-[#181B26]/50">
                    <div className="flex items-center gap-3">
                      <div className="w-10 h-10 rounded-xl bg-violet-600 flex items-center justify-center text-white font-black text-xs shadow-lg shadow-violet-600/20">Rocket</div>
                      <h4 className="font-bold text-white text-sm">Rocket Admin</h4>
                    </div>
                    <div
                      onClick={() => setGatewayForm({...gatewayForm, rocketActive: !gatewayForm.rocketActive})}
                      className={`w-10 h-5 rounded-full transition-all relative cursor-pointer ${gatewayForm.rocketActive ? 'bg-violet-600' : 'bg-slate-700'}`}
                    >
                      <div className={`absolute top-0.5 w-4 h-4 rounded-full bg-white transition-all shadow-sm ${gatewayForm.rocketActive ? 'left-5.5' : 'left-0.5'}`} />
                    </div>
                  </div>
                  <div className="p-5 space-y-4">
                    <div>
                      <label className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">Rocket Number</label>
                      <input
                        type="text"
                        value={gatewayForm.rocketNumber}
                        onChange={(e) => setGatewayForm({ ...gatewayForm, rocketNumber: e.target.value })}
                        placeholder="019XXXXXXXX-X"
                        disabled={!gatewayForm.rocketActive}
                        className="w-full bg-[#181B26] border border-[#3A435E] rounded-xl px-4 py-2.5 text-sm text-white font-mono focus:ring-2 focus:ring-violet-500/50 outline-none disabled:opacity-50"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">Account Type</label>
                      <select
                        value={gatewayForm.rocketType}
                        onChange={(e) => setGatewayForm({ ...gatewayForm, rocketType: e.target.value })}
                        disabled={!gatewayForm.rocketActive}
                        className="w-full bg-[#181B26] border border-[#3A435E] rounded-xl px-4 py-2.5 text-sm text-white outline-none appearance-none disabled:opacity-50"
                      >
                        <option value="Personal">Personal</option>
                        <option value="Merchant">Merchant</option>
                      </select>
                    </div>
                  </div>
                </div>

                {/* Bangla QR Config */}
                <div className={`bg-[#202533] border transition-all duration-300 rounded-2xl overflow-hidden ${gatewayForm.qrActive ? 'border-[#2E3548]' : 'border-red-500/20 opacity-60 grayscale'}`}>
                  <div className="p-5 border-b border-[#2E3548] flex items-center justify-between bg-[#181B26]/50">
                    <div className="flex items-center gap-3">
                      <div className="w-10 h-10 rounded-xl bg-emerald-600 flex items-center justify-center text-white shadow-lg shadow-emerald-600/20">
                        <Smartphone className="w-5 h-5" />
                      </div>
                      <h4 className="font-bold text-white text-sm">QR Payment</h4>
                    </div>
                    <div
                      onClick={() => setGatewayForm({...gatewayForm, qrActive: !gatewayForm.qrActive})}
                      className={`w-10 h-5 rounded-full transition-all relative cursor-pointer ${gatewayForm.qrActive ? 'bg-emerald-600' : 'bg-slate-700'}`}
                    >
                      <div className={`absolute top-0.5 w-4 h-4 rounded-full bg-white transition-all shadow-sm ${gatewayForm.qrActive ? 'left-5.5' : 'left-0.5'}`} />
                    </div>
                  </div>
                  <div className="p-5 space-y-4">
                    <div>
                      <label className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">QR Title</label>
                      <input
                        type="text"
                        value={gatewayForm.qrTitle}
                        onChange={(e) => setGatewayForm({ ...gatewayForm, qrTitle: e.target.value })}
                        placeholder="e.g. Bangla QR"
                        disabled={!gatewayForm.qrActive}
                        className="w-full bg-[#181B26] border border-[#3A435E] rounded-xl px-4 py-2.5 text-xs text-white outline-none disabled:opacity-50"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">Account Name / ID</label>
                      <input
                        type="text"
                        value={gatewayForm.qrAccountName}
                        onChange={(e) => setGatewayForm({ ...gatewayForm, qrAccountName: e.target.value })}
                        placeholder="e.g. Zid SaaS BD"
                        disabled={!gatewayForm.qrActive}
                        className="w-full bg-[#181B26] border border-[#3A435E] rounded-xl px-4 py-2.5 text-xs text-white outline-none disabled:opacity-50"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">QR Image URL</label>
                      <input
                        type="text"
                        value={gatewayForm.qrImageUrl}
                        onChange={(e) => setGatewayForm({ ...gatewayForm, qrImageUrl: e.target.value })}
                        placeholder="https://..."
                        disabled={!gatewayForm.qrActive}
                        className="w-full bg-[#181B26] border border-[#3A435E] rounded-xl px-4 py-2.5 text-xs text-white outline-none disabled:opacity-50"
                      />
                    </div>
                  </div>
                </div>

                {/* Custom Gateways from state */}
                {gatewayForm.customGateways?.map((gateway) => (
                  <div key={gateway.id} className={`bg-[#202533] border transition-all duration-300 rounded-2xl overflow-hidden ${gateway.isActive ? 'border-[#2E3548]' : 'border-red-500/20 opacity-60 grayscale'}`}>
                    <div className="p-5 border-b border-[#2E3548] flex items-center justify-between bg-[#181B26]/50">
                      <div className="flex items-center gap-3">
                        <div className="w-10 h-10 rounded-xl bg-indigo-500/20 flex items-center justify-center text-indigo-400 shadow-lg">
                          {gateway.logoUrl ? <SafeImage src={gateway.logoUrl} className="w-6 h-6 object-contain" alt="" /> : <CreditCard className="w-5 h-5" />}
                        </div>
                        <h4 className="font-bold text-white text-sm">{gateway.name}</h4>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => removeCustomGateway(gateway.id)}
                          className="p-1.5 hover:bg-red-500/20 text-slate-500 hover:text-red-400 rounded-lg transition"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                        <div
                          onClick={() => toggleCustomGateway(gateway.id)}
                          className={`w-10 h-5 rounded-full transition-all relative cursor-pointer ${gateway.isActive ? 'bg-indigo-600' : 'bg-slate-700'}`}
                        >
                          <div className={`absolute top-0.5 w-4 h-4 rounded-full bg-white transition-all shadow-sm ${gateway.isActive ? 'left-5.5' : 'left-0.5'}`} />
                        </div>
                      </div>
                    </div>
                    <div className="p-5 space-y-4">
                      <div>
                        <label className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">Account Details</label>
                        <textarea
                          value={gateway.details}
                          onChange={(e) => {
                            const updated = gatewayForm.customGateways.map(g => g.id === gateway.id ? {...g, details: e.target.value} : g);
                            setGatewayForm({...gatewayForm, customGateways: updated});
                          }}
                          disabled={!gateway.isActive}
                          className="w-full bg-[#181B26] border border-[#3A435E] rounded-xl px-4 py-2.5 text-xs text-white outline-none min-h-[80px] resize-none disabled:opacity-50"
                        />
                      </div>
                    </div>
                  </div>
                ))}
              </div>

              {/* Bank Account Grid Row */}
              <div className={`bg-[#202533] border transition-all duration-300 rounded-2xl overflow-hidden ${gatewayForm.bankActive ? 'border-[#2E3548]' : 'border-red-500/20 opacity-60 grayscale'}`}>
                <div className="p-5 border-b border-[#2E3548] flex items-center justify-between bg-[#181B26]/50">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-xl bg-blue-600 flex items-center justify-center text-white shadow-lg shadow-blue-600/20">
                      <Building2 className="w-5 h-5" />
                    </div>
                    <div>
                      <h4 className="font-bold text-white text-sm">Bank Account Configuration</h4>
                      <p className="text-[10px] text-slate-500">For direct renewals</p>
                    </div>
                  </div>
                  <div
                    onClick={() => setGatewayForm({...gatewayForm, bankActive: !gatewayForm.bankActive})}
                    className={`w-10 h-5 rounded-full transition-all relative cursor-pointer ${gatewayForm.bankActive ? 'bg-blue-600' : 'bg-slate-700'}`}
                  >
                    <div className={`absolute top-0.5 w-4 h-4 rounded-full bg-white transition-all shadow-sm ${gatewayForm.bankActive ? 'left-5.5' : 'left-0.5'}`} />
                  </div>
                </div>

                <div className="p-6">
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-5 gap-4">
                    <div>
                      <label className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">Bank Name</label>
                      <input
                        type="text"
                        value={gatewayForm.bankName}
                        onChange={(e) => setGatewayForm({ ...gatewayForm, bankName: e.target.value })}
                        placeholder="Dutch-Bangla Bank"
                        disabled={!gatewayForm.bankActive}
                        className="w-full bg-[#181B26] border border-[#3A435E] rounded-xl px-4 py-2.5 text-xs text-white outline-none disabled:opacity-50"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">Account Name</label>
                      <input
                        type="text"
                        value={gatewayForm.accountName}
                        onChange={(e) => setGatewayForm({ ...gatewayForm, accountName: e.target.value })}
                        placeholder="Zid SaaS BD"
                        disabled={!gatewayForm.bankActive}
                        className="w-full bg-[#181B26] border border-[#3A435E] rounded-xl px-4 py-2.5 text-xs text-white outline-none disabled:opacity-50"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">Account Number</label>
                      <input
                        type="text"
                        value={gatewayForm.accountNumber}
                        onChange={(e) => setGatewayForm({ ...gatewayForm, accountNumber: e.target.value })}
                        placeholder="110.120.900..."
                        disabled={!gatewayForm.bankActive}
                        className="w-full bg-[#181B26] border border-[#3A435E] rounded-xl px-4 py-2.5 text-xs text-white font-mono outline-none disabled:opacity-50"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">Branch Name</label>
                      <input
                        type="text"
                        value={gatewayForm.branchName}
                        onChange={(e) => setGatewayForm({ ...gatewayForm, branchName: e.target.value })}
                        placeholder="Gulshan 1"
                        disabled={!gatewayForm.bankActive}
                        className="w-full bg-[#181B26] border border-[#3A435E] rounded-xl px-4 py-2.5 text-xs text-white outline-none disabled:opacity-50"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">Routing Number</label>
                      <input
                        type="text"
                        value={gatewayForm.routingNumber || ''}
                        onChange={(e) => setGatewayForm({ ...gatewayForm, routingNumber: e.target.value })}
                        placeholder="090271..."
                        disabled={!gatewayForm.bankActive}
                        className="w-full bg-[#181B26] border border-[#3A435E] rounded-xl px-4 py-2.5 text-xs text-white outline-none font-mono disabled:opacity-50"
                      />
                    </div>
                  </div>
                </div>
              </div>

              {/* NOTE: Central Courier API settings have MOVED to the Logistics /
                  Shipping Settings page, where courier services are managed. */}

              <div className="bg-[#202533] border border-[#2E3548] p-6 rounded-2xl flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <div className={`w-10 h-6 rounded-full transition-colors relative cursor-pointer ${gatewayForm.enableManualVerification ? 'bg-indigo-600' : 'bg-slate-700'}`}
                    onClick={() => setGatewayForm({...gatewayForm, enableManualVerification: !gatewayForm.enableManualVerification})}
                  >
                    <div className={`absolute top-1 w-4 h-4 rounded-full bg-white transition-all ${gatewayForm.enableManualVerification ? 'left-5' : 'left-1'}`} />
                  </div>
                  <div>
                    <div className="text-xs font-bold text-white">Require Transaction ID (TrxID) for verification</div>
                    <div className="text-[10px] text-slate-500 mt-0.5">Recommended to prevent fraudulent approval requests.</div>
                  </div>
                </div>
                <div className="flex items-center gap-3">
                  {gatewaySavedMessage && (
                    <span className="text-[11px] font-bold text-emerald-400">Gateway settings saved.</span>
                  )}
                  <button
                    type="submit"
                    className="bg-indigo-600 hover:bg-indigo-500 text-white font-bold px-8 py-3 rounded-xl text-sm flex items-center gap-2 transition shadow-lg shadow-indigo-600/20 cursor-pointer active:scale-95"
                  >
                    <Save className="w-4 h-4" />
                    <span>Update All Gateways</span>
                  </button>
                </div>
              </div>
            </form>
          </div>
        )}

        {/* 4. MERCHANT MANAGEMENT & STORE STATUS TAB */}
        {activeSubTab === 'merchants' && (
          <div className="bg-[#181B26] border border-[#2E3548] rounded-2xl p-6 space-y-6">
            <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
              <div>
                <h3 className="text-base font-bold text-white">Registered Merchant Stores</h3>
                <p className="text-xs text-slate-400">
                  Manage merchant accounts, extend trial validity, or suspend access.
                </p>
              </div>

              {/* Search input */}
              <div className="flex items-center gap-3 w-full sm:w-auto">
                <div className="relative w-full sm:w-72">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={merchantSearchQuery}
                    onChange={(e) => {
                      setMerchantSearchQuery(e.target.value);
                      setMerchantCurrentPage(1);
                    }}
                    placeholder="Search store, owner or email..."
                    className="w-full bg-[#202533] border border-[#2E3548] rounded-xl pl-9 pr-4 py-2 text-xs text-white outline-none focus:ring-1 focus:ring-indigo-500/50"
                  />
                </div>
                <button
                  onClick={() => setIsCreateMerchantModalOpen(true)}
                  className="bg-indigo-600 hover:bg-indigo-500 text-white font-bold px-4 py-2 rounded-xl text-xs flex items-center gap-2 transition shrink-0 cursor-pointer shadow-lg shadow-indigo-600/20"
                >
                  <Plus className="w-4 h-4" />
                  <span className="hidden sm:inline">Create New Store</span>
                  <span className="sm:hidden">New Store</span>
                </button>
              </div>
            </div>

            {/* QUICK STATUS FILTERS */}
            <div className="flex flex-wrap gap-2 border-b border-[#2E3548] pb-4">
              {[
                { id: 'all', label: 'All Merchants' },
                { id: 'active', label: 'Active Subscriptions' },
                { id: 'trial', label: 'Trial Users' },
                { id: 'suspended', label: 'Suspended / Expired' }
              ].map((tab) => (
                <button
                  key={tab.id}
                  onClick={() => {
                    setMerchantStatusFilter(tab.id as any);
                    setMerchantCurrentPage(1);
                  }}
                  className={`px-4 py-2 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all cursor-pointer border ${
                    merchantStatusFilter === tab.id
                      ? 'bg-indigo-600 text-white border-indigo-500 shadow-lg shadow-indigo-600/20'
                      : 'bg-[#202533] text-slate-400 hover:text-white border-[#2E3548] hover:border-[#3A435E]'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-[#202533] text-slate-400 uppercase font-semibold border-b border-[#2E3548]">
                  <tr>
                    <th className="p-3.5">Store & Owner Name</th>
                    <th className="p-3.5">Contact Email / Phone</th>
                    <th className="p-3.5">SaaS Plan & Expiry</th>
                    <th className="p-3.5">Trial Status</th>
                    <th className="p-3.5">Account Status</th>
                    <th className="p-3.5 text-right">Admin Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#2E3548]">
                  {paginatedMerchants.map((m, idx) => (
                    <tr key={idx} className="hover:bg-[#202533]/50 transition">
                      <td className="p-3.5">
                        <div className="font-bold text-white flex items-center gap-2">
                          <span>{m?.storeName || ''}</span>
                          <span className="text-[10px] text-[#D4AF37] font-mono">/{m?.storeSlug || ''}</span>
                        </div>
                        <div className="text-[11px] text-slate-400">{m?.ownerName || ''}</div>
                      </td>
                      <td className="p-3.5">
                        <div className="text-white">{m?.email || ''}</div>
                        <div className="text-[11px] text-slate-400">{m?.phone || ''}</div>
                      </td>
                      <td className="p-3.5">
                        <div className="font-bold text-white uppercase">{getPlanDisplayName(m?.subscriptionPlan)}</div>
                        {m?.subscriptionExpiry && m.subscriptionPlan !== 'free_trial' && m.subscriptionPlan !== 'trial' ? (
                          <div className="text-[11px] text-emerald-400 font-mono flex items-center gap-1 mt-0.5">
                            <span>Exp: {m.subscriptionExpiry}</span>
                            <span className="text-slate-400 font-sans">({calculateRemainingDays(m.subscriptionExpiry)}d left)</span>
                          </div>
                        ) : (
                          <div className="text-[11px] text-slate-400">
                            {m?.subscriptionExpiry ? `Exp: ${m.subscriptionExpiry}` : '30-Day Free Trial'}
                          </div>
                        )}
                      </td>
                      <td className="p-3.5">
                        {m.subscriptionPlan === 'trial' || m.subscriptionPlan === 'free_trial' ? (
                          <span className={`${
                            (() => {
                              const endsAt = m.trialEndsAt ? new Date(m.trialEndsAt) : null;
                              const rem = endsAt
                                ? Math.max(0, Math.ceil((endsAt.getTime() - Date.now()) / (1000 * 60 * 60 * 24)))
                                : (m.trialDaysRemaining ?? 0);
                              return rem <= 5 ? 'bg-red-500/20 text-red-400 border border-red-500/30' : 'bg-amber-500/20 text-amber-400 border border-amber-500/30';
                            })()
                          } px-2.5 py-1 rounded-full font-bold text-[11px]`}>
                            {(() => {
                              const endsAt = m.trialEndsAt ? new Date(m.trialEndsAt) : null;
                              return endsAt
                                ? Math.max(0, Math.ceil((endsAt.getTime() - Date.now()) / (1000 * 60 * 60 * 24)))
                                : (m.trialDaysRemaining ?? 0);
                            })()} Days Left
                          </span>
                        ) : (
                          <span className="bg-emerald-500/10 text-emerald-400 border border-emerald-500/30 px-2.5 py-1 rounded-full font-bold text-[11px] inline-flex items-center gap-1.5">
                            <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse"></span>
                            Active Subscribed
                          </span>
                        )}
                      </td>
                      <td className="p-3.5">
                        {m?.isLocked ? (
                          <span className="bg-red-500/20 text-red-400 px-2.5 py-1 rounded-full font-bold flex items-center gap-1 w-fit">
                            <Lock className="w-3 h-3" /> Suspended
                          </span>
                        ) : (
                          <span className="bg-[#D4AF37]/20 text-[#D4AF37] px-2.5 py-1 rounded-full font-bold flex items-center gap-1 w-fit">
                            <Unlock className="w-3 h-3" /> Active
                          </span>
                        )}
                      </td>
                      <td className="p-3.5 text-right space-x-2">
                        <button
                          onClick={() => openMerchantSlugEditor(m)}
                          className="bg-[#282E3F] hover:bg-[#32394E] text-slate-200 px-2.5 py-1.5 rounded-lg font-bold transition border border-[#3A435E] cursor-pointer text-[10px] inline-flex items-center gap-1"
                          title="Edit Store Slug"
                        >
                          <Pencil className="w-3 h-3" />
                          Edit Slug
                        </button>
                        <button
                          onClick={() => onLoginAsMerchant(m)}
                          className="bg-indigo-500/10 hover:bg-indigo-500 text-indigo-400 hover:text-white p-2 rounded-lg transition-all border border-indigo-500/20 cursor-pointer inline-flex items-center justify-center"
                          title="Login as Store"
                        >
                          <LogInIcon className="w-4 h-4" />
                        </button>
                        <button
                          onClick={() => handleChangePlan(merchantActionRef(m))}
                          className="bg-amber-500/10 hover:bg-amber-500 text-amber-400 hover:text-white p-2 rounded-lg transition-all border border-amber-500/20 cursor-pointer inline-flex items-center justify-center"
                          title="Change Plan"
                        >
                          <UserCog className="w-4 h-4" />
                        </button>
                        <button
                          onClick={() => handleToggleLockMerchant(merchantActionRef(m))}
                          disabled={isMerchantActionPending(`lock:${merchantActionRef(m)}`)}
                          className={`p-2 rounded-lg transition-all border cursor-pointer inline-flex items-center justify-center disabled:opacity-40 disabled:cursor-wait ${
                            m?.isLocked
                              ? 'bg-emerald-500/10 text-emerald-400 hover:bg-emerald-500 hover:text-white border-emerald-500/20'
                              : 'bg-red-500/10 text-red-400 hover:bg-red-500 hover:text-white border-red-500/20'
                          }`}
                          title={m?.isLocked ? "Unsuspend Store" : "Suspend Store"}
                        >
                          {isMerchantActionPending(`lock:${merchantActionRef(m)}`)
                            ? <Loader2 className="w-4 h-4 animate-spin" />
                            : m?.isLocked ? <Unlock className="w-4 h-4" /> : <Ban className="w-4 h-4" />}
                        </button>
                        <button
                          onClick={() => handleDeleteMerchant(merchantActionRef(m), m?.storeName || '')}
                          className="bg-red-500/10 hover:bg-red-500 text-red-400 hover:text-white p-2 rounded-lg transition-all border border-red-500/20 cursor-pointer inline-flex items-center justify-center"
                          title="Delete Merchant"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                        <button
                          onClick={() => handleExtendTrial(merchantActionRef(m), 7)}
                          disabled={isMerchantActionPending(`extend:${merchantActionRef(m)}`)}
                          className="bg-[#282E3F] hover:bg-[#32394E] text-slate-200 px-2.5 py-1.5 rounded-lg font-bold transition border border-[#3A435E] cursor-pointer text-[10px] disabled:opacity-40 disabled:cursor-wait"
                          title="Extend Trial by 7 Days"
                        >
                          +7d
                        </button>
                        <button
                          onClick={() => handleExtendTrial(merchantActionRef(m), 30)}
                          disabled={isMerchantActionPending(`extend:${merchantActionRef(m)}`)}
                          className="bg-[#282E3F] hover:bg-[#32394E] text-slate-200 px-2.5 py-1.5 rounded-lg font-bold transition border border-[#3A435E] cursor-pointer text-[10px] disabled:opacity-40 disabled:cursor-wait"
                          title="Extend Trial by 30 Days"
                        >
                          +30d
                        </button>
                      </td>
                    </tr>
                  ))}
                  {paginatedMerchants.length === 0 && (
                    <tr>
                      <td colSpan={6} className="p-12 text-center text-slate-500 italic">
                        No merchants found matching the current filters.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            {/* PAGINATION BAR */}
            <div className="flex flex-col sm:flex-row items-center justify-between gap-4 pt-4 border-t border-[#2E3548]">
              <div className="text-[10px] text-slate-500 uppercase font-black tracking-widest">
                Showing {filteredMerchants.length > 0 ? (merchantCurrentPage - 1) * merchantItemsPerPage + 1 : 0}-
                {Math.min(filteredMerchants.length, merchantCurrentPage * merchantItemsPerPage)} of {filteredMerchants.length} Merchants
              </div>
              <div className="flex items-center gap-3">
                <button
                  onClick={() => setMerchantCurrentPage(prev => Math.max(1, prev - 1))}
                  disabled={merchantCurrentPage === 1}
                  className="p-2.5 rounded-xl bg-[#202533] border border-[#2E3548] text-slate-400 hover:text-white disabled:opacity-30 disabled:cursor-not-allowed transition-all cursor-pointer"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>

                <div className="flex items-center gap-1.5">
                  {totalMerchantPages > 0 && Array.from({ length: totalMerchantPages }).map((_, i) => (
                    <button
                      key={i}
                      onClick={() => setMerchantCurrentPage(i + 1)}
                      className={`w-8 h-8 rounded-xl text-[10px] font-black transition-all cursor-pointer border ${
                        merchantCurrentPage === i + 1
                          ? 'bg-indigo-600 text-white border-indigo-500 shadow-lg shadow-indigo-600/20'
                          : 'bg-[#202533] text-slate-500 hover:text-slate-300 border-[#2E3548]'
                      }`}
                    >
                      {i + 1}
                    </button>
                  ))}
                </div>

                <button
                  onClick={() => setMerchantCurrentPage(prev => Math.min(totalMerchantPages, prev + 1))}
                  disabled={merchantCurrentPage === totalMerchantPages || totalMerchantPages === 0}
                  className="p-2.5 rounded-xl bg-[#202533] border border-[#2E3548] text-slate-400 hover:text-white disabled:opacity-30 disabled:cursor-not-allowed transition-all cursor-pointer"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
            </div>
          </div>
        )}

        {/* 5. SUBSCRIPTION PLANS CONFIGURATOR */}
        {activeSubTab === 'plans' && (
          <div className="bg-[#181B26] border border-[#2E3548] rounded-2xl p-6 space-y-6">
            <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
              <div>
                <h3 className="text-base font-bold text-white">Subscription Plans Configurator</h3>
                <p className="text-xs text-slate-400">Edit monthly prices and feature flags for the two live tiers: Rise (Starter) and Growth (Enterprise).</p>
              </div>
              <button
                onClick={handleAddPlan}
                className="bg-indigo-600 hover:bg-indigo-500 text-white font-black px-5 py-2.5 rounded-xl text-[10px] uppercase tracking-widest flex items-center gap-2 transition-all shadow-lg shadow-indigo-600/20 cursor-pointer active:scale-95"
              >
                <Plus className="w-4 h-4" />
                <span>Add New Plan</span>
              </button>
            </div>

            {saveSuccess && (
              <div className="bg-emerald-500/20 border border-emerald-500/40 text-emerald-400 p-4 rounded-xl text-xs font-bold flex items-center gap-2 animate-in fade-in slide-in-from-top-2">
                <CheckCircle2 className="w-4 h-4" />
                {saveSuccess}
              </div>
            )}

            <form onSubmit={handleSavePlans} className="space-y-6">
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-2 gap-6">
                {plansForm.map((plan, planIdx) => (
                  <div key={plan.id} className={`bg-[#202533] border p-5 rounded-xl space-y-4 hover:border-indigo-500/30 transition-all duration-300 shadow-xl relative ${plan.isPopular ? 'border-indigo-500/50 ring-1 ring-indigo-500/20' : 'border-[#2E3548]'}`}>
                    {plan.isPopular && (
                      <div className="absolute -top-3 left-1/2 -translate-x-1/2 bg-indigo-600 text-white text-[9px] font-black uppercase px-3 py-1 rounded-full shadow-lg border border-indigo-400/30 z-10">
                        Popular Choice
                      </div>
                    )}

                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-3">
                        <div className="bg-indigo-600/20 p-2 rounded-lg">
                          <ShoppingBag className="w-4 h-4 text-indigo-400" />
                        </div>
                        <h4 className="font-bold text-white text-sm">{plan.name}</h4>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => handleDeletePlan(plan.id)}
                          className="p-2 text-slate-500 hover:text-red-400 transition-colors cursor-pointer"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                        <span className="text-[10px] bg-indigo-500/20 text-indigo-400 px-2 py-0.5 rounded font-black uppercase tracking-wider">{plan.badge}</span>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div>
                        <label className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">Plan Name</label>
                        <input
                          type="text"
                          value={plan.name}
                          onChange={(e) => {
                            const newPlans = [...plansForm];
                            newPlans[planIdx].name = e.target.value;
                            setPlansForm(newPlans);
                          }}
                          className="w-full bg-[#181B26] border border-[#3A435E] rounded-xl px-4 py-2.5 text-sm text-white focus:ring-2 focus:ring-indigo-500/50 outline-none"
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">Badge Text</label>
                        <input
                          type="text"
                          value={plan.badge}
                          onChange={(e) => {
                            const newPlans = [...plansForm];
                            newPlans[planIdx].badge = e.target.value;
                            setPlansForm(newPlans);
                          }}
                          className="w-full bg-[#181B26] border border-[#3A435E] rounded-xl px-4 py-2.5 text-sm text-white focus:ring-2 focus:ring-indigo-500/50 outline-none"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-4">
                      <div>
                        <label className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">Base Price (BDT)</label>
                        <input
                          type="number"
                          value={plan.price}
                          onChange={(e) => {
                            const newPlans = [...plansForm];
                            // Keep `price` pointing at the monthly quote so
                            // `price`/`monthlyPrice` can never drift apart —
                            // every consumer falls back to one of them.
                            newPlans[planIdx].price = parseInt(e.target.value) || 0;
                            newPlans[planIdx].monthlyPrice = parseInt(e.target.value) || 0;
                            setPlansForm(newPlans);
                          }}
                          className="w-full bg-[#181B26] border border-[#3A435E] rounded-xl px-4 py-2.5 text-sm text-white focus:ring-2 focus:ring-indigo-500/50 outline-none"
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">Duration (Days)</label>
                        <input
                          type="number"
                          value={plan.durationDays}
                          onChange={(e) => {
                            const newPlans = [...plansForm];
                            newPlans[planIdx].durationDays = parseInt(e.target.value) || 0;
                            setPlansForm(newPlans);
                          }}
                          className="w-full bg-[#181B26] border border-[#3A435E] rounded-xl px-4 py-2.5 text-sm text-white focus:ring-2 focus:ring-indigo-500/50 outline-none"
                        />
                      </div>
                    </div>

                    {/* ── Monthly / Yearly pricing ──
                        The merchant-facing toggle quotes `monthlyPrice` or
                        `yearlyPrice`; `annualDiscountPercent` is the derived
                        default used when no explicit yearly price is entered. */}
                    <div className="grid grid-cols-2 gap-4">
                      <div>
                        <label className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">Monthly Price (BDT)</label>
                        <input
                          type="number"
                          value={plan.monthlyPrice ?? plan.price}
                          onChange={(e) => {
                            const newPlans = [...plansForm];
                            const monthly = parseInt(e.target.value) || 0;
                            newPlans[planIdx].monthlyPrice = monthly;
                            newPlans[planIdx].price = monthly;
                            setPlansForm(newPlans);
                          }}
                          className="w-full bg-[#181B26] border border-[#3A435E] rounded-xl px-4 py-2.5 text-sm text-white focus:ring-2 focus:ring-indigo-500/50 outline-none"
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">Annual Discount %</label>
                        <input
                          type="number"
                          min={0}
                          max={90}
                          value={plan.annualDiscountPercent ?? 20}
                          onChange={(e) => {
                            const newPlans = [...plansForm];
                            newPlans[planIdx].annualDiscountPercent = Math.min(90, Math.max(0, parseInt(e.target.value) || 0));
                            setPlansForm(newPlans);
                          }}
                          className="w-full bg-[#181B26] border border-[#3A435E] rounded-xl px-4 py-2.5 text-sm text-white focus:ring-2 focus:ring-indigo-500/50 outline-none"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-4">
                      <div>
                        <label className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">Yearly Price (BDT, blank = derived)</label>
                        <input
                          type="number"
                          placeholder={String(monthlyPriceOf(plan) * 12 * (1 - (plan.annualDiscountPercent ?? 20) / 100))}
                          value={plan.yearlyPrice ?? ''}
                          onChange={(e) => {
                            const newPlans = [...plansForm];
                            const parsed = parseInt(e.target.value);
                            newPlans[planIdx].yearlyPrice = Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
                            setPlansForm(newPlans);
                          }}
                          className="w-full bg-[#181B26] border border-[#3A435E] rounded-xl px-4 py-2.5 text-sm text-white focus:ring-2 focus:ring-indigo-500/50 outline-none"
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">Max Products</label>
                        <input
                          type="number"
                          min={0}
                          value={plan.maxProducts ?? 0}
                          onChange={(e) => {
                            const newPlans = [...plansForm];
                            newPlans[planIdx].maxProducts = Math.max(0, parseInt(e.target.value) || 0);
                            setPlansForm(newPlans);
                          }}
                          className="w-full bg-[#181B26] border border-[#3A435E] rounded-xl px-4 py-2.5 text-sm text-white focus:ring-2 focus:ring-indigo-500/50 outline-none"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">Display Order (merchant grid position)</label>
                      <input
                        type="number"
                        min={0}
                        placeholder="Auto (from price)"
                        value={plan.displayOrder ?? ''}
                        onChange={(e) => {
                          const newPlans = [...plansForm];
                          const parsed = parseInt(e.target.value);
                          // Blank must mean "unset" (sort by price), not 0 —
                          // 0 would pin this plan to the top of every grid.
                          newPlans[planIdx].displayOrder = Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
                          setPlansForm(newPlans);
                        }}
                        className="w-full bg-[#181B26] border border-[#3A435E] rounded-xl px-4 py-2.5 text-sm text-white focus:ring-2 focus:ring-indigo-500/50 outline-none"
                      />
                    </div>

                    {/* ── Feature tiers ──
                        These flags are the actual entitlement gate; the feature
                        bullets merchants read are derived from them, so a flag
                        switched off here immediately disappears from the plan
                        card and blocks the capability. */}
                    <div>
                      <label className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">Feature Access Tiers</label>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        {FEATURE_FLAG_LABELS.map(({ key, label }) => {
                          const enabled = Boolean(featureFlagsOf(plan)[key]);
                          return (
                            <label
                              key={key}
                              className="flex items-center justify-between gap-2 bg-[#181B26] border border-[#2E3548] rounded-lg px-3 py-2 cursor-pointer hover:border-indigo-500/40 transition-colors"
                            >
                              <span className="text-[11px] text-slate-300">{label}</span>
                              <input
                                type="checkbox"
                                className="sr-only"
                                checked={enabled}
                                onChange={() => {
                                  // Persisted immediately — these flags gate live
                                  // merchant capabilities, not just display.
                                  void handleTogglePlanFeature(planIdx, key, !enabled);
                                }}
                              />
                              <div className={`w-9 h-4 rounded-full transition-colors relative shrink-0 ${enabled ? 'bg-indigo-600' : 'bg-slate-700'}`}>
                                <div className={`absolute top-0.5 w-3 h-3 rounded-full bg-white transition-all ${enabled ? 'left-5' : 'left-0.5'}`} />
                              </div>
                            </label>
                          );
                        })}
                      </div>
                      <p className="text-[9px] text-slate-500 mt-2">
                        Product cap: <span className="text-slate-300 font-semibold">{productLimitLabel(plan)}</span>
                      </p>
                    </div>

                    <div className="flex flex-col sm:flex-row gap-6 py-2 border-t border-b border-[#2E3548]">
                      <div className="flex items-center justify-between gap-3 flex-1">
                        <div className="flex flex-col">
                          <span className="text-[10px] font-black uppercase text-white">Active Status</span>
                          <span className="text-[9px] text-slate-500">Enable or hide this plan from merchants</span>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            const newPlans = [...plansForm];
                            newPlans[planIdx].isActive = !plan.isActive;
                            setPlansForm(newPlans);
                          }}
                          className={`w-10 h-5 rounded-full transition-colors relative cursor-pointer ${plan.isActive ? 'bg-indigo-600' : 'bg-slate-700'}`}
                        >
                          <div className={`absolute top-1 w-3 h-3 rounded-full bg-white transition-all ${plan.isActive ? 'left-6' : 'left-1'}`} />
                        </button>
                      </div>

                      <div className="flex items-center justify-between gap-3 flex-1">
                        <div className="flex flex-col">
                          <span className="text-[10px] font-black uppercase text-white">Popular Choice</span>
                          <span className="text-[9px] text-slate-500">Show popular badge on this plan</span>
                        </div>
                        <label className="relative flex items-center cursor-pointer">
                          <input
                            type="checkbox"
                            className="sr-only"
                            checked={plan.isPopular || false}
                            onChange={() => {
                              const newPlans = [...plansForm];
                              newPlans[planIdx].isPopular = !plan.isPopular;
                              setPlansForm(newPlans);
                            }}
                          />
                          <div className={`w-5 h-5 border-2 rounded transition-all flex items-center justify-center ${plan.isPopular ? 'bg-indigo-600 border-indigo-600' : 'border-slate-600 bg-transparent'}`}>
                            {plan.isPopular && <Check className="w-3.5 h-3.5 text-white" />}
                          </div>
                        </label>
                      </div>
                    </div>

                    <div>
                      <label className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">Features (One per line)</label>
                      <textarea
                        value={plan.features.join('\n')}
                        onChange={(e) => {
                          const newPlans = [...plansForm];
                          newPlans[planIdx].features = e.target.value.split('\n').filter(f => f.trim() !== '');
                          setPlansForm(newPlans);
                        }}
                        rows={4}
                        className="w-full bg-[#181B26] border border-[#3A435E] rounded-xl px-4 py-2.5 text-xs text-white focus:ring-2 focus:ring-indigo-500/50 outline-none resize-none"
                      />
                    </div>
                  </div>
                ))}
              </div>

              <div className="flex justify-end pt-2">
                <button
                  type="submit"
                  className="bg-indigo-600 hover:bg-indigo-500 text-white font-bold px-8 py-3 rounded-xl text-sm flex items-center gap-2 transition shadow-lg shadow-indigo-600/20 cursor-pointer"
                >
                  <Save className="w-4 h-4" />
                  <span>Update Subscription Plans</span>
                </button>
              </div>
            </form>
          </div>
        )}

        {/* 6. ANNOUNCEMENT / NOTICE BANNER TAB */}
        {activeSubTab === 'announcements' && (
          <div className="bg-[#181B26] border border-[#2E3548] rounded-2xl p-6 space-y-6">
            <div>
              <h3 className="text-base font-bold text-white">Announcements / Notice Banner Control</h3>
              <p className="text-xs text-slate-400">Broadcast a global alert banner visible to all logged-in merchants inside their dashboard.</p>
            </div>

            {saveSuccess && (
              <div className="bg-emerald-500/20 border border-emerald-500/40 text-emerald-400 p-4 rounded-xl text-xs font-bold flex items-center gap-2 animate-in fade-in slide-in-from-top-2">
                <CheckCircle2 className="w-4 h-4" />
                {saveSuccess}
              </div>
            )}

            <form onSubmit={handleSaveAnnouncement} className="space-y-6">
              <div className="bg-[#202533] border border-[#2E3548] p-6 rounded-xl space-y-6">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-xl bg-amber-500/20 flex items-center justify-center text-amber-500">
                      <AlertCircle className="w-5 h-5" />
                    </div>
                    <div>
                      <h4 className="font-bold text-white text-sm">Global Notice Configuration</h4>
                      <p className="text-[10px] text-slate-500">Enable or disable the banner and edit the text.</p>
                    </div>
                  </div>
                  <div className="flex items-center gap-3">
                    <div className={`w-12 h-7 rounded-full transition-colors relative cursor-pointer ${announcementForm.isActive ? 'bg-amber-500' : 'bg-slate-700'}`}
                      onClick={() => setAnnouncementForm({...announcementForm, isActive: !announcementForm.isActive})}
                    >
                      <div className={`absolute top-1 w-5 h-5 rounded-full bg-white shadow-sm transition-all ${announcementForm.isActive ? 'left-6' : 'left-1'}`} />
                    </div>
                    <span className="text-xs font-bold text-slate-300">{announcementForm.isActive ? 'Banner Active' : 'Banner Hidden'}</span>
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                  <div>
                    <label className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">Announcement Type</label>
                    <select
                      value={announcementForm.type}
                      onChange={(e) => setAnnouncementForm({...announcementForm, type: e.target.value as any})}
                      className="w-full bg-[#181B26] border border-[#3A435E] rounded-xl px-4 py-3 text-sm text-white focus:ring-2 focus:ring-amber-500/50 outline-none appearance-none cursor-pointer transition-all"
                    >
                      <option value="Info">Info (Amber)</option>
                      <option value="Critical Alert">Critical Alert (Red)</option>
                      <option value="Success Announcement">Success Announcement (Green)</option>
                      <option value="System Maintenance">System Maintenance (Purple)</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">Target Audience</label>
                    <select
                      value={announcementForm.targetAudience}
                      onChange={(e) => setAnnouncementForm({...announcementForm, targetAudience: e.target.value as any})}
                      className="w-full bg-[#181B26] border border-[#3A435E] rounded-xl px-4 py-3 text-sm text-white focus:ring-2 focus:ring-amber-500/50 outline-none appearance-none cursor-pointer transition-all"
                    >
                      <option value="All Merchants">All Merchants</option>
                      <option value="Free Trial Users Only">Free Trial Users Only</option>
                      <option value="Subscribed Merchants Only">Subscribed Merchants Only</option>
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                  <div>
                    <label className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">CTA Button Text (Optional)</label>
                    <input
                      type="text"
                      value={announcementForm.ctaText || ''}
                      onChange={(e) => setAnnouncementForm({...announcementForm, ctaText: e.target.value})}
                      placeholder="e.g. Upgrade Now"
                      className="w-full bg-[#181B26] border border-[#3A435E] rounded-xl px-4 py-3 text-sm text-white focus:ring-2 focus:ring-amber-500/50 outline-none transition-all placeholder:text-slate-600"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">CTA Link URL (Optional)</label>
                    <input
                      type="text"
                      value={announcementForm.ctaUrl || ''}
                      onChange={(e) => setAnnouncementForm({...announcementForm, ctaUrl: e.target.value})}
                      placeholder="e.g. https://zid.com/pricing"
                      className="w-full bg-[#181B26] border border-[#3A435E] rounded-xl px-4 py-3 text-sm text-white focus:ring-2 focus:ring-amber-500/50 outline-none transition-all placeholder:text-slate-600"
                    />
                  </div>
                </div>

                <div className="space-y-2">
                  <label className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">Announcement Message</label>
                  <textarea
                    value={announcementForm.message}
                    onChange={(e) => setAnnouncementForm({...announcementForm, message: e.target.value})}
                    placeholder="Enter announcement message..."
                    rows={3}
                    className="w-full bg-[#181B26] border border-[#3A435E] rounded-xl px-4 py-3 text-sm text-white focus:ring-2 focus:ring-amber-500/50 outline-none resize-none transition-all placeholder:text-slate-600"
                  />
                </div>

                {announcementForm.isActive && (
                  <div className="bg-[#181B26] border border-[#2E3548] rounded-xl p-5 shadow-inner">
                    <div className="text-[10px] uppercase font-black text-slate-500 mb-3 flex items-center gap-2">
                      <div className="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse" />
                      Live Banner Preview
                    </div>
                    <div className={`py-3 px-6 flex flex-col sm:flex-row items-center justify-center gap-4 text-center rounded-xl shadow-2xl transition-all duration-500 ${
                      announcementForm.type === 'Critical Alert' ? 'bg-red-600 text-white' :
                      announcementForm.type === 'Success Announcement' ? 'bg-emerald-600 text-white' :
                      announcementForm.type === 'System Maintenance' ? 'bg-purple-600 text-white' :
                      'bg-amber-500 text-slate-950'
                    }`}>
                      <p className="text-[11px] font-black uppercase tracking-[0.05em]">
                        {announcementForm.message || 'Announcement text here...'}
                      </p>
                      {announcementForm.ctaText && (
                        <button className={`px-4 py-1.5 rounded-lg text-[10px] font-black uppercase shadow-lg transition-transform active:scale-95 ${
                          announcementForm.type === 'Critical Alert' || announcementForm.type === 'Success Announcement' || announcementForm.type === 'System Maintenance'
                            ? 'bg-white text-slate-900 hover:bg-slate-100'
                            : 'bg-slate-950 text-white hover:bg-slate-900'
                        }`}>
                          {announcementForm.ctaText}
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </div>

              <div className="flex justify-end pt-2">
                <button
                  type="submit"
                  className="bg-amber-600 hover:bg-amber-500 text-white font-bold px-8 py-3 rounded-xl text-sm flex items-center gap-2 transition shadow-lg shadow-amber-600/20 cursor-pointer"
                >
                  <Save className="w-4 h-4" />
                  <span>Update Announcement</span>
                </button>
              </div>
            </form>
          </div>
        )}

        {/* 7. PLATFORM SETTINGS TAB */}
        {activeSubTab === 'settings' && (
          <div className="bg-[#181B26] border border-[#2E3548] rounded-2xl p-6 space-y-6">
            <div>
              <h3 className="text-base font-bold text-white">Platform Configuration & Defaults</h3>
              <p className="text-xs text-slate-400">Modify site-wide branding, support info, and legal links.</p>
            </div>

            {saveSuccess && (
              <div className="bg-emerald-500/20 border border-emerald-500/40 text-emerald-400 p-4 rounded-xl text-xs font-bold flex items-center gap-2 animate-in fade-in slide-in-from-top-2">
                <CheckCircle2 className="w-4 h-4" />
                {saveSuccess}
              </div>
            )}

            <form onSubmit={handleSaveSettings} className="space-y-6">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                {/* BRANDING & ASSETS */}
                <div className="bg-[#202533] border border-[#2E3548] p-6 rounded-xl space-y-4">
                  <h4 className="font-bold text-white text-sm flex items-center gap-2">
                    <Image className="w-4 h-4 text-indigo-400" />
                    Branding & Assets
                  </h4>
                  <div className="space-y-4">
                    <div>
                      <label className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">Platform Site Title</label>
                      <input
                        type="text"
                        required
                        value={settingsForm.siteTitle}
                        onChange={(e) => setSettingsForm({...settingsForm, siteTitle: e.target.value})}
                        className="w-full bg-[#181B26] border border-[#3A435E] rounded-xl px-4 py-2.5 text-sm text-white focus:ring-2 focus:ring-indigo-500/50 outline-none"
                        placeholder="e.g. Zid SaaS BD"
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-4">
                      <div>
                        <label className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">Platform Logo</label>
                        <div className="flex items-center gap-3">
                          <input
                            type="file"
                            accept="image/*"
                            onChange={async (e) => {
                              const file = e.target.files?.[0];
                              e.target.value = '';
                              if (!file) return;
                              const dataUrl = await readAndDownscaleImage(file, 512);
                              if (dataUrl) setSettingsForm({ ...settingsForm, logoUrl: dataUrl });
                            }}
                            className="text-xs text-slate-400 file:mr-4 file:py-2 file:px-4 file:rounded-xl file:border-0 file:text-xs file:font-semibold file:bg-[#2E3548] file:text-white hover:file:bg-[#3A435E] cursor-pointer"
                          />
                          {settingsForm.logoUrl && (
                            <SafeImage src={settingsForm.logoUrl} alt="Logo Preview" className="w-10 h-10 rounded-lg object-contain border border-[#2E3548]" />
                          )}
                        </div>
                      </div>
                      <div>
                        <label className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">Favicon</label>
                        <div className="flex items-center gap-3">
                          <input
                            type="file"
                            accept="image/*"
                            onChange={async (e) => {
                              const file = e.target.files?.[0];
                              e.target.value = '';
                              if (!file) return;
                              // Downscale + re-encode like every other upload in the
                              // app. A raw FileReader.readAsDataURL would persist a
                              // full-size base64 favicon (a 2MB PNG becomes ~2.7MB of
                              // base64) into the shared `platform_config` document,
                              // which risks the Supabase/PostgREST mirror rejecting the
                              // whole save. `readAndDownscaleImage` never throws and
                              // falls back to the original when it cannot improve it.
                              const dataUrl = await readAndDownscaleImage(file, 128);
                              if (dataUrl) setSettingsForm({ ...settingsForm, faviconUrl: dataUrl });
                            }}
                            className="text-xs text-slate-400 file:mr-4 file:py-2 file:px-4 file:rounded-xl file:border-0 file:text-xs file:font-semibold file:bg-[#2E3548] file:text-white hover:file:bg-[#3A435E] cursor-pointer"
                          />
                          {settingsForm.faviconUrl && (
                            <SafeImage src={settingsForm.faviconUrl} alt="Favicon Preview" className="w-8 h-8 rounded-full object-contain border border-[#2E3548]" />
                          )}
                        </div>
                      </div>
                    </div>
                  </div>
                </div>

                {/* SUPPORT & CONTACT */}
                <div className="bg-[#202533] border border-[#2E3548] p-6 rounded-xl space-y-4">
                  <h4 className="font-bold text-white text-sm flex items-center gap-2">
                    <LifeBuoy className="w-4 h-4 text-emerald-400" />
                    Support & Contact
                  </h4>
                  <div className="space-y-4">
                    <div className="grid grid-cols-2 gap-4">
                      <div>
                        <label className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">Support Phone</label>
                        <input
                          type="text"
                          value={settingsForm.supportPhone}
                          onChange={(e) => setSettingsForm({...settingsForm, supportPhone: e.target.value})}
                          className="w-full bg-[#181B26] border border-[#3A435E] rounded-xl px-4 py-2.5 text-sm text-white focus:ring-2 focus:ring-indigo-500/50 outline-none"
                          placeholder="+880..."
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">Support Email</label>
                        <input
                          type="email"
                          value={settingsForm.supportEmail}
                          onChange={(e) => setSettingsForm({...settingsForm, supportEmail: e.target.value})}
                          className="w-full bg-[#181B26] border border-[#3A435E] rounded-xl px-4 py-2.5 text-sm text-white focus:ring-2 focus:ring-indigo-500/50 outline-none"
                          placeholder="zidsaasbd.support@gmail.com"
                        />
                      </div>
                    </div>
                    <div>
                      <label className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">Office Address</label>
                      <textarea
                        value={settingsForm.supportAddress}
                        onChange={(e) => setSettingsForm({...settingsForm, supportAddress: e.target.value})}
                        className="w-full bg-[#181B26] border border-[#3A435E] rounded-xl px-4 py-2.5 text-sm text-white focus:ring-2 focus:ring-indigo-500/50 outline-none min-h-[80px] resize-none"
                        placeholder="Enter full office address..."
                      />
                    </div>
                    {/* Official platform support inbox — shown in the Admin Panel
                        as the canonical sender/support address for automated
                        emails. Never rendered on merchant storefronts. */}
                    <div className="flex flex-col gap-1 rounded-xl border border-[#3A435E] bg-[#181B26] px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
                      <div>
                        <div className="text-[10px] uppercase font-black text-slate-500">Official Platform Support Email</div>
                        <a
                          href={SUPPORT_EMAIL_MAILTO}
                          className="text-sm font-bold text-[#D4AF37] hover:underline break-all"
                        >
                          {SUPPORT_EMAIL}
                        </a>
                      </div>
                      <span className="text-[10px] text-slate-500">Used in automated platform emails (From / Reply-To)</span>
                    </div>
                  </div>
                </div>

                {/* LOCALIZATION & FINANCE */}
                <div className="bg-[#202533] border border-[#2E3548] p-6 rounded-xl space-y-4">
                  <h4 className="font-bold text-white text-sm flex items-center gap-2">
                    <Coins className="w-4 h-4 text-amber-400" />
                    Localization & Finance
                  </h4>
                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <label className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">Currency Symbol</label>
                      <input
                        type="text"
                        value={settingsForm.currencySymbol}
                        onChange={(e) => setSettingsForm({...settingsForm, currencySymbol: e.target.value})}
                        className="w-full bg-[#181B26] border border-[#3A435E] rounded-xl px-4 py-2.5 text-sm text-white focus:ring-2 focus:ring-indigo-500/50 outline-none"
                        placeholder="৳ BDT"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">Default Tax Rate (%)</label>
                      <div className="relative">
                        <input
                          type="number"
                          step="0.01"
                          value={settingsForm.taxRate}
                          onChange={(e) => setSettingsForm({...settingsForm, taxRate: parseFloat(e.target.value) || 0})}
                          className="w-full bg-[#181B26] border border-[#3A435E] rounded-xl px-4 py-2.5 text-sm text-white focus:ring-2 focus:ring-indigo-500/50 outline-none pr-10"
                        />
                        <Percent className="w-4 h-4 text-slate-500 absolute right-4 top-3" />
                      </div>
                    </div>
                  </div>
                </div>

                {/* SOCIAL & HELP LINKS */}
                <div className="bg-[#202533] border border-[#2E3548] p-6 rounded-xl space-y-4">
                  <h4 className="font-bold text-white text-sm flex items-center gap-2">
                    <MessageCircle className="w-4 h-4 text-blue-400" />
                    Social & Help Links
                  </h4>
                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <label className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">Facebook Page URL</label>
                      <div className="relative">
                        <input
                          type="url"
                          value={settingsForm.facebookUrl}
                          onChange={(e) => setSettingsForm({...settingsForm, facebookUrl: e.target.value})}
                          className="w-full bg-[#181B26] border border-[#3A435E] rounded-xl pl-10 pr-4 py-2.5 text-sm text-white focus:ring-2 focus:ring-indigo-500/50 outline-none"
                          placeholder="https://..."
                        />
                        <Facebook className="w-4 h-4 text-slate-500 absolute left-3.5 top-3" />
                      </div>
                    </div>
                    <div>
                      <label className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">WhatsApp Number</label>
                      <div className="relative">
                        <input
                          type="text"
                          value={settingsForm.whatsappNumber}
                          onChange={(e) => setSettingsForm({...settingsForm, whatsappNumber: e.target.value})}
                          className="w-full bg-[#181B26] border border-[#3A435E] rounded-xl pl-10 pr-4 py-2.5 text-sm text-white focus:ring-2 focus:ring-indigo-500/50 outline-none"
                          placeholder="+880..."
                        />
                        <Smartphone className="w-4 h-4 text-slate-500 absolute left-3.5 top-3" />
                      </div>
                    </div>
                  </div>
                </div>

                {/* TRIAL & LEGAL */}
                <div className="bg-[#202533] border border-[#2E3548] p-6 rounded-xl space-y-4 md:col-span-2">
                  <h4 className="font-bold text-white text-sm flex items-center gap-2">
                    <Lock className="w-4 h-4 text-pink-400" />
                    Trial & Legal
                  </h4>
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                    <div>
                      <label className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">Global Free Trial (Days)</label>
                      <input
                        type="number"
                        value={settingsForm.globalTrialDays}
                        onChange={(e) => setSettingsForm({...settingsForm, globalTrialDays: parseInt(e.target.value) || 0})}
                        className="w-full bg-[#181B26] border border-[#3A435E] rounded-xl px-4 py-2.5 text-sm text-white focus:ring-2 focus:ring-indigo-500/50 outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">Terms URL</label>
                      <input
                        type="text"
                        value={settingsForm.termsUrl}
                        onChange={(e) => setSettingsForm({...settingsForm, termsUrl: e.target.value})}
                        className="w-full bg-[#181B26] border border-[#3A435E] rounded-xl px-4 py-2.5 text-sm text-white focus:ring-2 focus:ring-indigo-500/50 outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">Privacy URL</label>
                      <input
                        type="text"
                        value={settingsForm.privacyUrl}
                        onChange={(e) => setSettingsForm({...settingsForm, privacyUrl: e.target.value})}
                        className="w-full bg-[#181B26] border border-[#3A435E] rounded-xl px-4 py-2.5 text-sm text-white focus:ring-2 focus:ring-indigo-500/50 outline-none"
                      />
                    </div>
                  </div>

                  {/* Platform Rules & Terms — the body copy every merchant sees in
                      the dashboard sidebar's "Platform Rules & Terms" modal. It
                      used to be a hardcoded paragraph baked into the Sidebar, so
                      the operator had no way to change what merchants are told
                      they agreed to. Saving here writes it to the shared
                      `platform_config` document. */}
                  <div>
                    <label className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">
                      Platform Rules &amp; Terms (Merchant Guidelines)
                    </label>
                    <textarea
                      value={settingsForm.platformRules || ''}
                      onChange={(e) => setSettingsForm({...settingsForm, platformRules: e.target.value})}
                      rows={10}
                      placeholder={'e.g.\n1. Merchants must list accurate, in-stock products.\n2. Orders are fulfilled within the promised delivery window.\n3. Prohibited items are not permitted.\n\nLeave blank to show merchants a "not published yet" notice.'}
                      className="w-full bg-[#181B26] border border-[#3A435E] rounded-xl px-4 py-2.5 text-sm text-white focus:ring-2 focus:ring-indigo-500/50 outline-none resize-y leading-relaxed font-mono"
                    />
                    <p className="mt-1.5 text-[10px] text-slate-500">
                      Plain text. Line breaks are preserved exactly as written and shown to every merchant
                      in the sidebar&apos;s &ldquo;Platform Rules &amp; Terms&rdquo; modal.
                      {settingsForm.platformRules?.trim()
                        ? ` Currently ${settingsForm.platformRules.trim().length} characters.`
                        : ' Currently empty — merchants see a placeholder notice.'}
                    </p>
                  </div>
                </div>

                {/* AI FREEMIUM CONTROL */}
                <div className="bg-[#202533] border border-[#2E3548] p-6 rounded-xl space-y-4 md:col-span-2">
                  <h4 className="font-bold text-white text-sm flex items-center gap-2">
                    <Zap className="w-4 h-4 text-yellow-400" />
                    AI Tool Freemium Controls
                  </h4>
                  <p className="text-xs text-slate-400 mb-4">Select which AI-powered tools require a paid PRO subscription. Free tools are available to all trial and starter users.</p>

                  <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                    <div className="flex items-center justify-between p-4 bg-[#181B26] border border-[#2E3548] rounded-xl">
                      <div className="flex-1 pr-4">
                        <div className="text-xs font-bold text-white">AI Content Generator</div>
                        <div className="text-[10px] text-slate-500">Product titles & descriptions</div>
                      </div>
                      <button
                        type="button"
                        onClick={() => setSettingsForm({...settingsForm, aiContentProOnly: !settingsForm.aiContentProOnly})}
                        className={`w-10 h-5 rounded-full transition-all relative cursor-pointer shrink-0 ${settingsForm.aiContentProOnly ? 'bg-indigo-600' : 'bg-slate-700'}`}
                      >
                        <div className={`absolute top-0.5 w-4 h-4 rounded-full bg-white transition-all shadow-sm ${settingsForm.aiContentProOnly ? 'left-5.5' : 'left-0.5'}`} />
                      </button>
                    </div>

                    <div className="flex items-center justify-between p-4 bg-[#181B26] border border-[#2E3548] rounded-xl">
                      <div className="flex-1 pr-4">
                        <div className="text-xs font-bold text-white">WhatsApp AI Marketing</div>
                        <div className="text-[10px] text-slate-500">Auto-generated sales copy</div>
                      </div>
                      <button
                        type="button"
                        onClick={() => setSettingsForm({...settingsForm, aiWhatsAppMarketingProOnly: !settingsForm.aiWhatsAppMarketingProOnly})}
                        className={`w-10 h-5 rounded-full transition-all relative cursor-pointer shrink-0 ${settingsForm.aiWhatsAppMarketingProOnly ? 'bg-indigo-600' : 'bg-slate-700'}`}
                      >
                        <div className={`absolute top-0.5 w-4 h-4 rounded-full bg-white transition-all shadow-sm ${settingsForm.aiWhatsAppMarketingProOnly ? 'left-5.5' : 'left-0.5'}`} />
                      </button>
                    </div>

                    <div className="flex items-center justify-between p-4 bg-[#181B26] border border-[#2E3548] rounded-xl">
                      <div className="flex-1 pr-4">
                        <div className="text-xs font-bold text-white">AI Background Remover</div>
                        <div className="text-[10px] text-slate-500">One-click image cleanup</div>
                      </div>
                      <button
                        type="button"
                        onClick={() => setSettingsForm({...settingsForm, aiBgRemoverProOnly: !settingsForm.aiBgRemoverProOnly})}
                        className={`w-10 h-5 rounded-full transition-all relative cursor-pointer shrink-0 ${settingsForm.aiBgRemoverProOnly ? 'bg-indigo-600' : 'bg-slate-700'}`}
                      >
                        <div className={`absolute top-0.5 w-4 h-4 rounded-full bg-white transition-all shadow-sm ${settingsForm.aiBgRemoverProOnly ? 'left-5.5' : 'left-0.5'}`} />
                      </button>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 mt-2 px-1">
                    <ShieldAlert className="w-4 h-4 text-slate-500" />
                    <span className="text-[10px] text-slate-500 font-medium italic">Smart Sales Copilot / Chatbot remains FREE by system default.</span>
                  </div>
                </div>
              </div>

              <div className="flex justify-end pt-2">
                <button
                  type="submit"
                  className="bg-indigo-600 hover:bg-indigo-500 text-white font-bold px-8 py-3 rounded-xl text-sm flex items-center gap-2 transition shadow-lg shadow-indigo-600/20 cursor-pointer"
                >
                  <Save className="w-4 h-4" />
                  <span>Update Platform Configuration</span>
                </button>
              </div>
            </form>
          </div>
        )}

        {/* MARKETPLACE STUDIO — the public marketplace front door's content */}
        {activeSubTab === 'marketplace' && <MarketplaceStudioPanel />}

        {/* MASTER CATEGORIES — the global taxonomy merchants must file products under */}
        {activeSubTab === 'taxonomy' && <MasterCategoryPanel />}

        {/* 10. ADD-ONS MANAGER TAB */}
        {activeSubTab === 'addons' && (
          <div className="space-y-6">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-base font-bold text-white">Platform Add-ons & Extensions</h3>
                <p className="text-xs text-slate-400">Manage features and apps available for merchants to install.</p>
              </div>
              <button
                onClick={handleOpenAddAddon}
                className="bg-indigo-600 hover:bg-indigo-500 text-white font-bold px-4 py-2 rounded-xl text-xs flex items-center gap-2 transition shadow-lg shadow-indigo-600/20 cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                <span>Add New Add-on</span>
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="bg-[#181B26] border border-[#2E3548] p-4 rounded-2xl">
                <div className="text-[10px] text-slate-500 uppercase font-black mb-1">Total Add-ons</div>
                <div className="text-xl font-bold text-white">{platformAddons.length}</div>
              </div>
              <div className="bg-[#181B26] border border-[#2E3548] p-4 rounded-2xl">
                <div className="text-[10px] text-slate-500 uppercase font-black text-emerald-500 mb-1">Published Apps</div>
                <div className="text-xl font-bold text-white">{platformAddons.filter(a => a.isPublished).length}</div>
              </div>
              <div className="bg-[#181B26] border border-[#2E3548] p-4 rounded-2xl">
                <div className="text-[10px] text-slate-500 uppercase font-black text-indigo-400 mb-1">Premium Extensions</div>
                <div className="text-xl font-bold text-white">{platformAddons.filter(a => a.pricingType !== 'Free').length}</div>
              </div>
            </div>

            {saveSuccess && (
              <div className="bg-emerald-500/20 border border-emerald-500/40 text-emerald-400 p-4 rounded-xl text-xs font-bold flex items-center gap-2 animate-in fade-in slide-in-from-top-2">
                <CheckCircle2 className="w-4 h-4" />
                {saveSuccess}
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
              {platformAddons.map((addon) => (
                <div key={addon.id} className="bg-[#181B26] border border-[#2E3548] rounded-2xl p-5 hover:border-indigo-500/50 transition-all duration-300 shadow-xl flex flex-col justify-between">
                  <div>
                    <div className="flex items-start justify-between mb-4">
                      <div className="w-12 h-12 bg-indigo-600/10 rounded-2xl flex items-center justify-center text-indigo-400 border border-indigo-500/20">
                        {/* Dynamic Icon Rendering based on string - mapping common icons or default to Box */}
                        {addon.icon === 'Target' && <Target className="w-6 h-6" />}
                        {addon.icon === 'Globe' && <Globe className="w-6 h-6" />}
                        {addon.icon === 'MessageSquare' && <MessageSquare className="w-6 h-6" />}
                        {addon.icon === 'Cpu' && <Cpu className="w-6 h-6" />}
                        {!['Target', 'Globe', 'MessageSquare', 'Cpu'].includes(addon.icon) && <Box className="w-6 h-6" />}
                      </div>
                      <div className="flex gap-2">
                        <button onClick={() => handleOpenEditAddon(addon)} className="p-2 text-slate-400 hover:text-white transition">
                          <Pencil className="w-4 h-4" />
                        </button>
                        <button onClick={() => handleDeleteAddon(addon.id)} className="p-2 text-slate-400 hover:text-red-400 transition">
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                    <div className="space-y-1 mb-4">
                      <h4 className="font-bold text-white text-base">{addon.name}</h4>
                      <div className="flex items-center gap-2">
                        <span className="text-[10px] text-slate-500 uppercase font-black tracking-wider">{addon.category}</span>
                        <span className="text-slate-700">•</span>
                        <span className={`text-[10px] font-black uppercase ${addon.isPublished ? 'text-emerald-500' : 'text-slate-500'}`}>
                          {addon.isPublished ? 'Published' : 'Hidden'}
                        </span>
                      </div>
                    </div>
                    <p className="text-xs text-slate-400 leading-relaxed mb-6">{addon.description}</p>
                  </div>
                  <div className="mt-auto pt-4 border-t border-[#2E3548]">
                    <div className="bg-[#202533] px-4 py-3 rounded-xl flex items-center justify-between border border-[#3A435E]/30">
                      <div className="text-[9px] text-slate-400 uppercase font-black tracking-widest">{addon.pricingType}</div>
                      <div className={`text-[10px] font-black uppercase px-3 py-1.5 rounded-lg border shadow-lg ${
                        addon.pricingType === 'Free'
                          ? 'bg-amber-500 text-white border-amber-600/50 shadow-amber-500/20'
                          : 'bg-indigo-600 text-white border-indigo-700/50 shadow-indigo-600/20'
                      }`}>
                        {addon.pricingType === 'Free' ? 'FREE' : `৳${addon.price}${addon.pricingType === 'Monthly Recurring' ? '/MO' : ''}`}
                      </div>
                    </div>
                  </div>
                </div>
              ))}

              {platformAddons.length === 0 && (
                <div className="col-span-full py-20 text-center space-y-4">
                  <div className="w-16 h-16 bg-[#202533] rounded-full flex items-center justify-center mx-auto text-slate-600">
                    <Box className="w-8 h-8" />
                  </div>
                  <div className="space-y-1">
                    <p className="text-slate-400 font-bold">No add-ons found</p>
                    <p className="text-xs text-slate-500">Create your first platform extension.</p>
                  </div>
                  <button
                    onClick={handleOpenAddAddon}
                    className="bg-indigo-600/10 hover:bg-indigo-600 text-indigo-400 hover:text-white px-6 py-2 rounded-xl text-xs font-bold transition border border-indigo-500/20"
                  >
                    Add First Add-on
                  </button>
                </div>
              )}
            </div>
          </div>
        )}

        {/* 13. ADMIN TEAM TAB */}
        {activeSubTab === 'team' && (
          <div className="space-y-6 animate-in fade-in slide-in-from-bottom-2 duration-300">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-4">
                <div>
                  <h3 className="text-base font-bold text-white">Platform Administration Team</h3>
                  <p className="text-xs text-slate-400">Manage team members, roles, and platform access permissions.</p>
                </div>
                <button
                  onClick={handleOpenAddMember}
                  className="bg-indigo-600 hover:bg-indigo-500 text-white font-bold px-4 py-2 rounded-xl text-xs flex items-center gap-2 transition shadow-lg shadow-indigo-600/20 cursor-pointer h-fit"
                >
                  <UserPlus className="w-4 h-4" />
                  <span>Invite Admin</span>
                </button>
              </div>
            </div>

            {saveSuccess && (
              <div className="bg-emerald-500/20 border border-emerald-500/40 text-emerald-400 p-4 rounded-xl text-xs font-bold flex items-center gap-2 animate-in fade-in slide-in-from-top-2">
                <CheckCircle2 className="w-4 h-4" />
                {saveSuccess}
              </div>
            )}

            <div className="grid grid-cols-12 gap-6">
              {/* TEAM MEMBERS TABLE */}
              <div className="col-span-12 xl:col-span-7">
                <div className="bg-[#181B26] border border-[#2E3548] rounded-2xl overflow-hidden">
                  <div className="p-4 bg-[#202533] border-b border-[#2E3548]">
                    <h4 className="text-xs font-bold text-white flex items-center gap-2">
                      <Users className="w-4 h-4 text-slate-400" />
                      Active Administrators
                    </h4>
                  </div>
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="bg-[#202533]/50 text-[10px] uppercase font-black text-slate-500 border-b border-[#2E3548]">
                        <th className="p-4">Name & Email</th>
                        <th className="p-4">Role</th>
                        <th className="p-4">Last Active</th>
                        <th className="p-4 text-right">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#2E3548]">
                      {adminTeam.map((member) => (
                        <tr key={member.id} className="hover:bg-[#202533]/30 transition-colors">
                          <td className="p-4">
                            <div className="text-xs font-bold text-white">{member.fullName}</div>
                            <div className="text-[10px] text-slate-500">{member.email}</div>
                          </td>
                          <td className="p-4">
                            <span className="text-[10px] font-black uppercase text-indigo-400 bg-indigo-500/10 px-2 py-0.5 rounded border border-indigo-500/20">
                              {member.role}
                            </span>
                          </td>
                          <td className="p-4 text-[10px] text-slate-400 font-bold uppercase tracking-wider">
                            {member.lastActive !== 'Never' ? new Date(member.lastActive).toLocaleString() : 'Never'}
                          </td>
                          <td className="p-4">
                            <div className="flex items-center justify-end gap-3">
                              <div
                                className={`w-10 h-6 rounded-full transition-colors relative cursor-pointer ${member.status === 'Active' ? 'bg-emerald-600' : 'bg-slate-700'}`}
                                onClick={() => toggleMemberStatus(member.id)}
                              >
                                <div className={`absolute top-1 w-4 h-4 rounded-full bg-white shadow-sm transition-all ${member.status === 'Active' ? 'left-5' : 'left-1'}`} />
                              </div>
                              <button
                                onClick={() => handleRemoveMember(member)}
                                title="Remove team member"
                                className="p-2 text-slate-400 hover:text-red-400 hover:bg-red-500/10 rounded-lg transition cursor-pointer"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* PERMISSIONS MATRIX */}
              <div className="col-span-12 xl:col-span-5 space-y-6">
                <div className="bg-[#181B26] border border-[#2E3548] rounded-2xl p-6 space-y-6">
                  <div className="flex items-center gap-3">
                    <div className="bg-indigo-600/20 p-2.5 rounded-xl">
                      <Key className="w-5 h-5 text-indigo-400" />
                    </div>
                    <div>
                      <h4 className="text-sm font-bold text-white">Role Permission Matrix</h4>
                      <p className="text-[10px] text-slate-500">Customize tab access for specific roles.</p>
                    </div>
                  </div>

                  <div className="space-y-4 max-h-[550px] overflow-y-auto no-scrollbar">
                    {rolePermissions.filter(rp => rp.role !== 'Super Admin').map((rp) => (
                      <div key={rp.role} className="p-4 bg-[#202533] rounded-xl border border-[#2E3548] space-y-3">
                        <div className="text-xs font-bold text-white border-b border-[#3A435E] pb-2 mb-2 flex items-center justify-between">
                          <span>{rp.role}</span>
                          <span className="text-[9px] text-slate-500">{rp.allowedTabs.length} Tabs Allowed</span>
                        </div>
                        <div className="grid grid-cols-2 gap-2">
                          {['analytics', 'merchants', 'support', 'broadcast', 'addons', 'gateways', 'plans', 'themes', 'announcements', 'marketplace', 'taxonomy'].map(tabId => (
                            <div
                              key={tabId}
                              onClick={() => handleTogglePermission(rp.role, tabId)}
                              className={`flex items-center gap-2 p-2 rounded-lg border cursor-pointer transition ${
                                rp.allowedTabs.includes(tabId)
                                  ? 'bg-indigo-600/10 border-indigo-500/30 text-indigo-400'
                                  : 'bg-[#181B26] border-transparent text-slate-500 hover:text-slate-400'
                              }`}
                            >
                              <CheckSquare className={`w-3 h-3 ${rp.allowedTabs.includes(tabId) ? 'opacity-100' : 'opacity-20'}`} />
                              <span className="text-[9px] uppercase font-black tracking-widest">{tabId}</span>
                            </div>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="bg-amber-500/10 border border-amber-500/20 rounded-2xl p-6 flex gap-4">
                  <div className="bg-amber-500/20 p-3 rounded-xl shrink-0 h-fit">
                    <Lock className="w-5 h-5 text-amber-500" />
                  </div>
                  <div>
                    <h4 className="text-xs font-bold text-white">Super Admin Access</h4>
                    <p className="text-[10px] text-slate-400 leading-relaxed mt-1">
                      Super Admin role always has access to all platform features and settings. This cannot be modified.
                    </p>
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* 12. BROADCAST & EMAILS TAB */}
        {activeSubTab === 'broadcast' && (
          <div className="space-y-6 animate-in fade-in slide-in-from-bottom-2 duration-300">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-base font-bold text-white">Broadcast & Communication Center</h3>
                <p className="text-xs text-slate-400">Send platform-wide announcements and manage automated system emails.</p>
              </div>
            </div>

            {saveSuccess && (
              <div className="bg-emerald-500/20 border border-emerald-500/40 text-emerald-400 p-4 rounded-xl text-xs font-bold flex items-center gap-2 animate-in fade-in slide-in-from-top-2">
                <CheckCircle2 className="w-4 h-4" />
                {saveSuccess}
              </div>
            )}

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-stretch">
              {/* SEND BROADCAST FORM */}
              <div className="lg:col-span-2 flex flex-col">
                {/* AI Broadcast Helper */}
                <div className="bg-[#181B26] border border-[#2E3548] rounded-2xl p-6 mb-6 space-y-4">
                  <h4 className="text-sm font-bold text-white flex items-center gap-2">
                    <Cpu className="w-4 h-4 text-indigo-400" />
                    AI Broadcast Helper
                  </h4>
                  <div className="flex gap-2">
                    <input type="text" placeholder="e.g. Promote our new AI features to all merchants" className="flex-1 bg-[#202533] border border-[#3A435E] rounded-xl px-4 py-2 text-sm text-white outline-none" id="broadcastTopic" />
                    <button
                      onClick={async () => {
                        const topic = (document.getElementById('broadcastTopic') as HTMLInputElement).value;
                        if (!topic) return;
                        setIsGeneratingBroadcast(true);
                        try {
                          const response = await fetch('/api/ai/broadcast-email', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ topic, targetAudience: broadcastForm.audience })
                          });
                          const data = await response.json();
                          if (data?.subject && data?.body) {
                            setBroadcastForm(prev => ({ ...prev, subject: data.subject, body: data.body }));
                            setBroadcastDraft(data.body);
                          } else {
                            setBroadcastDraft('Failed to generate.');
                          }
                        } catch (e) {
                          setBroadcastDraft('Failed to generate.');
                        } finally {
                          setIsGeneratingBroadcast(false);
                        }
                      }}
                      className="bg-indigo-600 hover:bg-indigo-700 text-white font-bold px-4 py-2 rounded-xl text-xs flex items-center gap-1.5 cursor-pointer transition"
                    >
                      {isGeneratingBroadcast ? 'Writing...' : 'Generate AI Email'}
                    </button>
                  </div>
                </div>

                <div className="bg-[#181B26] border border-[#2E3548] rounded-2xl p-6 space-y-6 flex-1 flex flex-col">
                  <div className="flex items-center gap-3">
                    <div className="bg-indigo-600/20 p-2.5 rounded-xl">
                      <Zap className="w-5 h-5 text-indigo-400" />
                    </div>
                    <h4 className="text-sm font-bold text-white">Send Mass Broadcast</h4>
                  </div>

                  <form onSubmit={handleSendBroadcast} className="space-y-5 flex-1 flex flex-col">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div>
                        <label className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">Target Audience</label>
                        <select
                          value={broadcastForm.audience}
                          onChange={(e) => setBroadcastForm({...broadcastForm, audience: e.target.value as any})}
                          className="w-full bg-[#202533] border border-[#3A435E] rounded-xl px-4 py-3 text-sm text-white focus:ring-2 focus:ring-indigo-500/50 outline-none appearance-none cursor-pointer transition-all"
                        >
                          <option value="All Merchants">All Merchants</option>
                          <option value="Free Trial Users">Free Trial Users</option>
                          <option value="Paid Subscriptions">Paid Subscriptions</option>
                        </select>
                      </div>
                      <div>
                        <label className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">Message Type</label>
                        <select
                          value={broadcastForm.type}
                          onChange={(e) => setBroadcastForm({...broadcastForm, type: e.target.value as any})}
                          className="w-full bg-[#202533] border border-[#3A435E] rounded-xl px-4 py-3 text-sm text-white focus:ring-2 focus:ring-indigo-500/50 outline-none appearance-none cursor-pointer transition-all"
                        >
                          <option value="In-App Announcement">In-App Announcement</option>
                          <option value="Email Alert">Email Alert</option>
                          <option value="Both">Both (App + Email)</option>
                        </select>
                      </div>
                    </div>

                    <div>
                      <label className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">Subject Line</label>
                      <input
                        type="text"
                        required
                        value={broadcastForm.subject}
                        onChange={(e) => setBroadcastForm({...broadcastForm, subject: e.target.value})}
                        placeholder="e.g. Important Platform Update"
                        className="w-full bg-[#202533] border border-[#3A435E] rounded-xl px-4 py-3 text-sm text-white focus:ring-2 focus:ring-indigo-500/50 outline-none transition-all placeholder:text-slate-600"
                      />
                    </div>

                    <div>
                      <label className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">Action Link / Target URL (Optional)</label>
                      <input
                        type="url"
                        value={broadcastForm.actionUrl || ''}
                        onChange={(e) => setBroadcastForm({...broadcastForm, actionUrl: e.target.value})}
                        placeholder="e.g. https://zidbdsaas.vercel.app/dashboard/plans"
                        className="w-full bg-[#202533] border border-[#3A435E] rounded-xl px-4 py-3 text-sm text-white focus:ring-2 focus:ring-indigo-500/50 outline-none transition-all placeholder:text-slate-600"
                      />
                      <p className="text-[10px] text-slate-500 mt-1">Merchants can click this link from the notification bell.</p>
                    </div>

                    <div className="flex-1">
                      <label className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">Message Body</label>
                      <textarea
                        required
                        value={broadcastForm.body}
                        onChange={(e) => setBroadcastForm({...broadcastForm, body: e.target.value})}
                        placeholder="Write your announcement message here..."
                        className="w-full bg-[#202533] border border-[#3A435E] rounded-xl px-4 py-3 text-sm text-white focus:ring-2 focus:ring-indigo-500/50 outline-none min-h-[120px] h-full resize-none transition-all placeholder:text-slate-600"
                      />
                    </div>

                    <button
                      type="submit"
                      disabled={isSendingBroadcast}
                      className="w-full bg-indigo-600 hover:bg-indigo-500 text-white font-bold py-4 rounded-xl text-sm transition-all shadow-lg shadow-indigo-600/20 flex items-center justify-center gap-2 cursor-pointer focus:ring-4 focus:ring-indigo-500/30 outline-none active:scale-[0.98] disabled:opacity-60 disabled:cursor-not-allowed"
                    >
                      <Send className="w-4 h-4" />
                      <span>{isSendingBroadcast ? 'Sending...' : 'Send Broadcast Now'}</span>
                    </button>
                  </form>
                </div>
              </div>

              {/* AUTOMATION SETTINGS */}
              <div className="flex flex-col">
                <div className="bg-[#181B26] border border-[#2E3548] rounded-2xl p-6 space-y-6 flex-1 flex flex-col">
                  <div className="flex items-center gap-3">
                    <div className="bg-amber-500/20 p-2.5 rounded-xl">
                      <Mail className="w-5 h-5 text-amber-500" />
                    </div>
                    <div>
                      <h4 className="text-sm font-bold text-white">Automation Triggers</h4>
                      <p className="text-[10px] text-slate-500">Enable automatic system-generated emails.</p>
                    </div>
                  </div>

                  <div className="space-y-4 flex-1">
                    <div className="flex items-center justify-between p-3 bg-[#202533] rounded-xl border border-[#2E3548]">
                      <div>
                        <div className="text-xs font-bold text-white">Subscription Expiry</div>
                        <div className="text-[9px] text-slate-500 mt-0.5">3 days before expiration alert.</div>
                      </div>
                      <div
                        className={`w-10 h-6 rounded-full transition-colors relative cursor-pointer ${automationSettings.subscriptionExpiryWarning ? 'bg-indigo-600' : 'bg-slate-700'}`}
                        onClick={() => handleToggleAutomation('subscriptionExpiryWarning')}
                      >
                        <div className={`absolute top-1 w-4 h-4 rounded-full bg-white shadow-sm transition-all ${automationSettings.subscriptionExpiryWarning ? 'left-5' : 'left-1'}`} />
                      </div>
                    </div>

                    <div className="flex items-center justify-between p-3 bg-[#202533] rounded-xl border border-[#2E3548]">
                      <div>
                        <div className="text-xs font-bold text-white">Welcome Email</div>
                        <div className="text-[9px] text-slate-500 mt-0.5">Sent instantly on new signup.</div>
                      </div>
                      <div
                        className={`w-10 h-6 rounded-full transition-colors relative cursor-pointer ${automationSettings.welcomeEmail ? 'bg-indigo-600' : 'bg-slate-700'}`}
                        onClick={() => handleToggleAutomation('welcomeEmail')}
                      >
                        <div className={`absolute top-1 w-4 h-4 rounded-full bg-white shadow-sm transition-all ${automationSettings.welcomeEmail ? 'left-5' : 'left-1'}`} />
                      </div>
                    </div>

                    <div className="flex items-center justify-between p-3 bg-[#202533] rounded-xl border border-[#2E3548]">
                      <div>
                        <div className="text-xs font-bold text-white">Payment Status Alerts</div>
                        <div className="text-[9px] text-slate-500 mt-0.5">Approval/Rejection notifications.</div>
                      </div>
                      <div
                        className={`w-10 h-6 rounded-full transition-colors relative cursor-pointer ${automationSettings.paymentApprovalAlert ? 'bg-indigo-600' : 'bg-slate-700'}`}
                        onClick={() => handleToggleAutomation('paymentApprovalAlert')}
                      >
                        <div className={`absolute top-1 w-4 h-4 rounded-full bg-white shadow-sm transition-all ${automationSettings.paymentApprovalAlert ? 'left-5' : 'left-1'}`} />
                      </div>
                    </div>

                    <div className="flex items-center justify-between p-3 bg-[#202533] rounded-xl border border-[#2E3548]">
                      <div>
                        <div className="text-xs font-bold text-white">Suspension Alerts</div>
                        <div className="text-[9px] text-slate-500 mt-0.5">Critical account status emails.</div>
                      </div>
                      <div
                        className={`w-10 h-6 rounded-full transition-colors relative cursor-pointer ${automationSettings.merchantSuspensionAlert ? 'bg-indigo-600' : 'bg-slate-700'}`}
                        onClick={() => handleToggleAutomation('merchantSuspensionAlert')}
                      >
                        <div className={`absolute top-1 w-4 h-4 rounded-full bg-white shadow-sm transition-all ${automationSettings.merchantSuspensionAlert ? 'left-5' : 'left-1'}`} />
                      </div>
                    </div>
                  </div>

                  <div className="p-4 bg-indigo-600/10 rounded-xl border border-indigo-500/20 flex gap-3">
                    <Info className="w-5 h-5 text-indigo-400 shrink-0" />
                    <p className="text-[10px] text-slate-400 leading-relaxed">
                      Automated emails are sent using the platform's default SMTP provider. Ensure your sender details are updated in general settings.
                    </p>
                  </div>
                </div>
              </div>
            </div>

            {/* BROADCAST HISTORY - SPANNING FULL WIDTH */}
            <div className="bg-[#181B26] border border-[#2E3548] rounded-2xl overflow-hidden animate-in fade-in slide-in-from-bottom-4 duration-500 delay-150">
              <div className="p-5 bg-[#202533] border-b border-[#2E3548] flex items-center justify-between">
                <h4 className="text-xs font-bold text-white flex items-center gap-2">
                  <History className="w-4 h-4 text-slate-400" />
                  Sent Broadcast History
                </h4>
                <div className="text-[10px] text-slate-500 font-bold uppercase tracking-widest">
                  Total Sent: {broadcastHistory.length}
                </div>
              </div>
              <div className="overflow-x-auto custom-scrollbar">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="bg-[#202533]/50 text-[10px] uppercase font-black text-slate-500 border-b border-[#2E3548]">
                      <th className="px-6 py-4">Date & Target</th>
                      <th className="px-6 py-4">Subject & Content</th>
                      <th className="px-6 py-4 text-right">Delivery Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#2E3548]">
                    {broadcastHistory.map((bc) => (
                      <tr key={bc.id} className="hover:bg-[#202533]/30 transition-colors">
                        <td className="px-6 py-4">
                          <div className="text-[10px] text-white font-bold">{new Date(bc.timestamp).toLocaleDateString()}</div>
                          <div className="text-[9px] text-slate-500 uppercase font-black tracking-widest mt-1">{bc.audience}</div>
                        </td>
                        <td className="px-6 py-4">
                          <div className="text-xs font-bold text-white">{bc.subject}</div>
                          <div className="text-[9px] text-slate-500 mt-1 line-clamp-1">{bc.type}</div>
                        </td>
                        <td className="px-6 py-4 text-right">
                          <span className={`text-[9px] font-black uppercase px-2.5 py-1 rounded-lg border shadow-sm ${
                            bc.status === 'Delivered' ? 'bg-emerald-500/20 text-emerald-400 border-emerald-500/30' : 'bg-red-500/20 text-red-400 border-red-500/30'
                          }`}>
                            {bc.status}
                          </span>
                        </td>
                      </tr>
                    ))}
                    {broadcastHistory.length === 0 && (
                      <tr>
                        <td colSpan={3} className="p-16 text-center">
                          <div className="flex flex-col items-center gap-2">
                            <div className="bg-[#202533] p-3 rounded-2xl">
                              <History className="w-8 h-8 text-slate-600" />
                            </div>
                            <p className="text-slate-500 text-xs font-bold">No broadcast history available yet.</p>
                          </div>
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* 11. SECURITY & LOGS TAB */}
        {activeSubTab === 'security' && (
          <div className="space-y-6 animate-in fade-in slide-in-from-bottom-2 duration-300">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-base font-bold text-white">System Security & Audit Logs</h3>
                <p className="text-xs text-slate-400">Monitor system activity and manage platform security policies.</p>
              </div>
              <div className="flex gap-3">
                <button
                  onClick={handleRefreshLogs}
                  disabled={isRefreshingLogs}
                  className="bg-[#202533] hover:bg-[#282E3F] text-slate-300 font-bold px-4 py-2 rounded-xl text-xs flex items-center gap-2 transition border-[#3A435E] cursor-pointer disabled:opacity-60"
                  title="Fetch the latest activity records from the database"
                >
                  <History className={`w-4 h-4 ${isRefreshingLogs ? 'animate-spin' : ''}`} />
                  <span>{isRefreshingLogs ? 'Refreshing…' : 'Refresh Logs'}</span>
                </button>
                <button
                  onClick={handleExportLogs}
                  className="bg-[#202533] hover:bg-[#282E3F] text-slate-300 font-bold px-4 py-2 rounded-xl text-xs flex items-center gap-2 transition border-[#3A435E] cursor-pointer"
                >
                  <Download className="w-4 h-4" />
                  <span>Export Logs (CSV)</span>
                </button>
                <button
                  onClick={handleClearLogs}
                  className="bg-red-500/10 hover:bg-red-600 text-red-500 hover:text-white font-bold px-4 py-2 rounded-xl text-xs flex items-center gap-2 transition border border-red-500/20 cursor-pointer"
                >
                  <Trash2 className="w-4 h-4" />
                  <span>Clear Logs</span>
                </button>
              </div>
            </div>

            {saveSuccess && (
              <div className="bg-emerald-500/20 border border-emerald-500/40 text-emerald-400 p-4 rounded-xl text-xs font-bold flex items-center gap-2 animate-in fade-in slide-in-from-top-2">
                <CheckCircle2 className="w-4 h-4" />
                {saveSuccess}
              </div>
            )}

            {/* ── PAYMENT VERIFICATION NOTIFICATION PANEL ── */}
            <div className="bg-[#181B26] border border-[#2E3548] rounded-2xl overflow-hidden">
              <div className="p-4 bg-[#202533] border-b border-[#2E3548] flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <div className="relative">
                    <Bell className="w-5 h-5 text-amber-400" />
                    {paymentVerificationLogs.length > 0 && (
                      <span className="absolute -top-1.5 -right-1.5 min-w-[18px] h-[18px] rounded-full bg-red-500 text-white text-[9px] font-black flex items-center justify-center px-1">
                        {paymentVerificationLogs.length > 99 ? '99+' : paymentVerificationLogs.length}
                      </span>
                    )}
                  </div>
                  <div>
                    <h4 className="text-sm font-black text-white">Pending Payment Verifications</h4>
                    <p className="text-[10px] text-slate-400">
                      Marketplace bKash/Nagad/Rocket payments waiting for review. Each entry arrived the moment the customer checked out.
                    </p>
                  </div>
                </div>
                <button
                  onClick={handleRefreshLogs}
                  className="bg-[#181B26] hover:bg-[#282E3F] text-slate-300 font-bold px-3 py-1.5 rounded-lg text-[11px] flex items-center gap-1.5 transition cursor-pointer"
                >
                  <History className={`w-3.5 h-3.5 ${isRefreshingLogs ? 'animate-spin' : ''}`} />
                  Refresh
                </button>
              </div>
              {paymentVerificationLogs.length === 0 ? (
                <div className="py-10 text-center text-xs text-slate-500">
                  <CheckCircle2 className="w-8 h-8 mx-auto mb-2 text-slate-600" />
                  No wallet payments waiting — every TrxID has been reviewed.
                </div>
              ) : (
                <div className="divide-y divide-[#2E3548] max-h-[320px] overflow-y-auto custom-scrollbar">
                  {paymentVerificationLogs.slice(0, 50).map((log) => {
                    const message = String(log.action || '');
                    const orderNo = message.match(/([A-Za-z0-9]{2,}(?:-[A-Za-z0-9]+)+)/)?.[1] || log.targetEntity || '';
                    const trxMatch = message.match(/TrxID ([A-Za-z0-9]+)/);
                    const amountMatch = message.match(/৳([0-9,.]+)/);
                    const methodMatch = message.match(/— (.+?) TrxID/);
                    return (
                      <div key={log.id} className="px-4 py-3 flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-4">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-[11.5px] font-bold text-white">{orderNo || 'Marketplace payment'}</span>
                            {amountMatch && (
                              <span className="rounded bg-amber-500/15 text-amber-400 px-1.5 py-0.5 text-[10px] font-black">৳{amountMatch[1]}</span>
                            )}
                            {methodMatch && (
                              <span className="rounded bg-indigo-500/15 text-indigo-300 px-1.5 py-0.5 text-[10px] font-black uppercase">
                                {methodMatch[1]}
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-slate-400 mt-0.5 font-mono truncate">
                            TrxID: <span className="text-slate-200 font-bold">{trxMatch?.[1] || '—'}</span>
                          </div>
                        </div>
                        <div className="shrink-0 text-right">
                          <div className="text-[10px] text-slate-500">{new Date(log.timestamp).toLocaleString()}</div>
                          <div className="text-[10px] font-bold text-amber-400">Awaiting verification</div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
              {/* AUDIT LOG TABLE */}
              <div className="lg:col-span-2 space-y-4">
                <div className="bg-[#181B26] border border-[#2E3548] rounded-2xl overflow-hidden flex flex-col h-[600px]">
                  <div className="p-4 bg-[#202533] border-b border-[#2E3548] flex flex-col sm:flex-row gap-4 justify-between items-center">
                    <div className="relative w-full sm:w-64">
                      <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-indigo-400 font-bold" />
                      <input
                        type="text"
                        value={logSearchQuery}
                        onChange={(e) => setLogSearchQuery(e.target.value)}
                        placeholder="Search logs..."
                        className="w-full bg-[#181B26] border border-[#3A435E] rounded-xl pl-10 pr-4 h-10 text-xs text-white focus:ring-1 focus:ring-indigo-500 outline-none transition-all placeholder:text-slate-600"
                      />
                    </div>
                    <div className="flex items-center gap-3 w-full sm:w-auto">
                      <span className="text-[10px] uppercase font-black text-slate-500 whitespace-nowrap">Filter Severity</span>
                      <select
                        value={logSeverityFilter}
                        onChange={(e) => setLogSeverityFilter(e.target.value as any)}
                        className="bg-[#181B26] border border-[#3A435E] rounded-xl px-4 h-10 text-[10px] font-black uppercase text-white outline-none focus:ring-1 focus:ring-indigo-500 appearance-none min-w-[130px] cursor-pointer"
                      >
                        <option value="All">All Levels</option>
                        <option value="Info">Info</option>
                        <option value="Warning">Warning</option>
                        <option value="Critical">Critical</option>
                      </select>
                    </div>
                  </div>

                  <div className="flex-1 overflow-y-auto custom-scrollbar">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="bg-[#202533]/50 text-[10px] uppercase font-black text-slate-500 border-b border-[#2E3548] sticky top-0 z-10">
                          <th className="px-4 py-3 font-black">Timestamp & User</th>
                          <th className="px-4 py-3 font-black">Action</th>
                          <th className="px-4 py-3 font-black">Entity & IP</th>
                          <th className="px-4 py-3 font-black">Severity</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#2E3548]">
                        {filteredLogs.map((log) => (
                          <tr key={log.id} className="hover:bg-[#202533]/30 transition-colors">
                            <td className="px-4 py-3">
                              <div className="text-[10px] text-white font-bold">{new Date(log.timestamp).toLocaleString()}</div>
                              <div className="text-[9px] text-slate-500 uppercase font-black tracking-widest mt-0.5">{log.adminUser}</div>
                            </td>
                            <td className="px-4 py-3">
                              <div className="text-xs font-bold text-white">{log.action}</div>
                            </td>
                            <td className="px-4 py-3">
                              <div className="text-[10px] text-slate-400 font-bold">{log.targetEntity}</div>
                              <div className="text-[9px] text-slate-600 mt-0.5">{log.ipAddress}</div>
                            </td>
                            <td className="px-4 py-3">
                              <span className={`text-[9px] font-black uppercase px-2.5 py-1 rounded-lg border shadow-sm ${
                                log.severity === 'Critical' ? 'bg-red-500/20 text-red-400 border-red-500/30' :
                                log.severity === 'Warning' ? 'bg-amber-500/20 text-amber-400 border-amber-500/30' :
                                'bg-indigo-500/20 text-indigo-400 border-indigo-500/30'
                              }`}>
                                {log.severity}
                              </span>
                            </td>
                          </tr>
                        ))}

                        {filteredLogs.length === 0 && (
                          <tr>
                            <td colSpan={4} className="p-12 text-center">
                              <div className="w-12 h-12 bg-[#202533] rounded-full flex items-center justify-center mx-auto text-slate-600 mb-4">
                                <History className="w-6 h-6" />
                              </div>
                              <div className="text-slate-400 font-bold">No system logs found</div>
                              <div className="text-[10px] text-slate-500 uppercase mt-1">Try adjusting your filters or search query</div>
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>

                  {/* PAGINATION FOOTER FOR BALANCE */}
                  <div className="p-4 bg-[#202533] border-t border-[#2E3548] flex items-center justify-between">
                    <div className="text-[10px] text-slate-500 font-bold uppercase tracking-wider">
                      Showing {filteredLogs.length} of {auditLogs.length} Entries
                    </div>
                    <div className="flex items-center gap-2">
                      <button className="w-8 h-8 rounded-lg bg-[#181B26] border border-[#3A435E] flex items-center justify-center text-slate-500 hover:text-white transition cursor-pointer">
                        <ChevronLeft className="w-4 h-4" />
                      </button>
                      <div className="bg-indigo-600 text-white w-8 h-8 rounded-lg flex items-center justify-center text-[10px] font-black">1</div>
                      <button className="w-8 h-8 rounded-lg bg-[#181B26] border border-[#3A435E] flex items-center justify-center text-slate-500 hover:text-white transition cursor-pointer">
                        <ChevronRight className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                </div>
              </div>

              {/* SECURITY SETTINGS PANEL */}
              <div className="space-y-6">
                <div className="bg-[#181B26] border border-[#2E3548] rounded-2xl p-6 space-y-6">
                  <div className="flex items-center gap-3">
                    <div className="bg-emerald-500/20 p-2.5 rounded-xl">
                      <Truck className="w-5 h-5 text-emerald-400" />
                    </div>
                    <div>
                      <h4 className="text-sm font-bold text-white">Central Courier</h4>
                      <p className="text-[10px] text-slate-500">Provider & credentials used for marketplace fulfilment.</p>
                    </div>
                  </div>
                  <div className="space-y-2 text-[11px]">
                    <div className="flex justify-between p-2.5 bg-[#202533] rounded-lg border border-[#2E3548]">
                      <span className="text-slate-400">Provider</span>
                      <span className="font-bold text-white capitalize">
                        {adminPaymentConfig.centralCourier?.provider || 'steadfast'}
                      </span>
                    </div>
                    <div className="flex justify-between p-2.5 bg-[#202533] rounded-lg border border-[#2E3548]">
                      <span className="text-slate-400">Status</span>
                      <span className={`font-bold ${adminPaymentConfig.centralCourier?.enabled === false ? 'text-red-400' : 'text-emerald-400'}`}>
                        {adminPaymentConfig.centralCourier?.enabled === false ? 'Disabled' : 'Active'}
                      </span>
                    </div>
                    <div className="flex justify-between p-2.5 bg-[#202533] rounded-lg border border-[#2E3548]">
                      <span className="text-slate-400">Credentials</span>
                      <span className="font-bold text-white">
                        {(adminPaymentConfig.centralCourier?.apiKey || '').trim() ? 'Saved' : 'From environment'}
                      </span>
                    </div>
                    <p className="text-[10px] text-slate-500 leading-relaxed pt-1">
                      Manage these in <b className="text-slate-400">Logistics / Shipping Settings</b>. Marketplace orders booked through this account use each seller's store address as the pickup point.
                    </p>
                  </div>
                </div>

                <div className="bg-[#181B26] border border-[#2E3548] rounded-2xl p-6 space-y-6">
                  <div className="flex items-center gap-3">
                    <div className="bg-amber-500/20 p-2.5 rounded-xl">
                      <Lock className="w-5 h-5 text-amber-500" />
                    </div>
                    <div>
                      <h4 className="text-sm font-bold text-white">Platform Security Policy</h4>
                      <p className="text-[10px] text-slate-500">Configure core security rules for all users.</p>
                    </div>
                  </div>

                  <div className="space-y-4 pt-2">
                    <div className="flex items-center justify-between p-3 bg-[#202533] rounded-xl border border-[#2E3548]">
                      <div>
                        <div className="text-xs font-bold text-white">Force 2FA for Merchants</div>
                        <div className="text-[9px] text-slate-500 mt-0.5">Require multi-factor auth for all sellers.</div>
                      </div>
                      <div
                        className={`w-10 h-6 rounded-full transition-colors relative cursor-pointer ${securitySettings.force2FAForMerchants ? 'bg-indigo-600' : 'bg-slate-700'}`}
                        onClick={async () => {
                          const ok = await onUpdateSecuritySettings({...securitySettings, force2FAForMerchants: !securitySettings.force2FAForMerchants});
                          if (!ok) toast.error('Failed to save security settings — changes were rolled back.');
                        }}
                      >
                        <div className={`absolute top-1 w-4 h-4 rounded-full bg-white shadow-sm transition-all ${securitySettings.force2FAForMerchants ? 'left-5' : 'left-1'}`} />
                      </div>
                    </div>

                    <div className="flex items-center justify-between p-3 bg-[#202533] rounded-xl border border-[#2E3548]">
                      <div>
                        <div className="text-xs font-bold text-white">IP Whitelisting</div>
                        <div className="text-[9px] text-slate-500 mt-0.5">Restrict admin access to known IPs.</div>
                      </div>
                      <div
                        className={`w-10 h-6 rounded-full transition-colors relative cursor-pointer ${securitySettings.ipWhitelistingEnabled ? 'bg-indigo-600' : 'bg-slate-700'}`}
                        onClick={async () => {
                          const ok = await onUpdateSecuritySettings({...securitySettings, ipWhitelistingEnabled: !securitySettings.ipWhitelistingEnabled});
                          if (!ok) toast.error('Failed to save security settings — changes were rolled back.');
                        }}
                      >
                        <div className={`absolute top-1 w-4 h-4 rounded-full bg-white shadow-sm transition-all ${securitySettings.ipWhitelistingEnabled ? 'left-5' : 'left-1'}`} />
                      </div>
                    </div>

                    <div className="space-y-1.5 p-3 bg-[#202533] rounded-xl border border-[#2E3548]">
                      <div className="flex justify-between items-center">
                        <div className="text-xs font-bold text-white">Admin Session Timeout</div>
                        <span className="text-[10px] font-black text-indigo-400">{securitySettings.adminSessionTimeout} Min</span>
                      </div>
                      <input
                        type="range"
                        min="5"
                        max="120"
                        step="5"
                        value={securitySettings.adminSessionTimeout}
                        onChange={async (e) => {
                          const ok = await onUpdateSecuritySettings({...securitySettings, adminSessionTimeout: parseInt(e.target.value)});
                          if (!ok) toast.error('Failed to save security settings — changes were rolled back.');
                        }}
                        className="w-full h-1.5 bg-[#181B26] rounded-full appearance-none cursor-pointer accent-indigo-600"
                      />
                    </div>

                    <div className="space-y-1.5 p-3 bg-[#202533] rounded-xl border border-[#2E3548]">
                      <div className="flex justify-between items-center">
                        <div className="text-xs font-bold text-white">Max Login Attempts</div>
                        <span className="text-[10px] font-black text-red-400">{securitySettings.maxLoginAttempts} Tries</span>
                      </div>
                      <input
                        type="range"
                        min="3"
                        max="10"
                        step="1"
                        value={securitySettings.maxLoginAttempts}
                        onChange={async (e) => {
                          const ok = await onUpdateSecuritySettings({...securitySettings, maxLoginAttempts: parseInt(e.target.value)});
                          if (!ok) toast.error('Failed to save security settings — changes were rolled back.');
                        }}
                        className="w-full h-1.5 bg-[#181B26] rounded-full appearance-none cursor-pointer accent-indigo-600"
                      />
                    </div>
                  </div>

                  <div className="p-4 bg-amber-500/10 rounded-xl border border-amber-500/20 flex gap-3">
                    <AlertTriangle className="w-5 h-5 text-amber-500 shrink-0" />
                    <div>
                      <div className="text-xs font-bold text-amber-500">Security Recommendation</div>
                      <p className="text-[10px] text-amber-500/80 leading-relaxed mt-1">
                        We recommend enabling 2FA for all merchants to prevent account takeovers.
                      </p>
                    </div>
                  </div>
                </div>

                <div className="bg-indigo-600/10 border border-indigo-500/20 rounded-2xl p-6 flex gap-4">
                  <div className="bg-indigo-600/20 p-3 rounded-xl shrink-0 h-fit">
                    <Info className="w-5 h-5 text-indigo-400" />
                  </div>
                  <div>
                    <h4 className="text-xs font-bold text-white">Advanced Security Logs</h4>
                    <p className="text-[10px] text-slate-400 leading-relaxed mt-1">
                      Detailed system events are stored for 90 days. Export logs regularly for your compliance records.
                    </p>
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* 7.5. LOGISTICS / SHIPPING SETTINGS TAB */}
        {activeSubTab === 'logistics' && (
          <div className="space-y-6">
            <div>
              <h3 className="text-base font-bold text-white">Logistics & Shipping Settings</h3>
              <p className="text-xs text-slate-400">Manage courier services, shipment automation and delivery zones for the whole platform.</p>
            </div>

            {/* ── CENTRAL COURIER API (moved out of Payment Gateways) ── */}
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                const ok = await onUpdateAdminPaymentConfig(gatewayForm);
                if (ok) {
                  toast.success('Central courier settings saved.', {
                    description: 'Marketplace orders will book parcels with this account automatically.',
                  });
                } else {
                  toast.error('Failed to save central courier settings', {
                    description: 'Changes were rolled back — please check your connection and try again.',
                  });
                }
              }}
              className="space-y-6"
            >
              <div className="bg-[#202533] border border-[#2E3548] p-6 rounded-2xl space-y-4">
                <div className="flex items-center justify-between">
                  <div>
                    <h3 className="text-sm font-black text-white flex items-center gap-2">
                      <Truck className="w-4 h-4 text-emerald-400" /> Central Courier API
                    </h3>
                    <p className="text-[11px] text-slate-400 mt-0.5">
                      Platform courier account used to ship MARKETPLACE orders automatically when a merchant confirms. Each seller's store address is the pickup point.
                    </p>
                  </div>
                  <div
                    onClick={() => setGatewayForm({
                      ...gatewayForm,
                      centralCourier: { ...defaultCentralCourier, ...gatewayForm.centralCourier, enabled: gatewayForm.centralCourier?.enabled === false ? true : false },
                    })}
                    className={`w-10 h-5 rounded-full transition-all relative cursor-pointer shrink-0 ${gatewayForm.centralCourier?.enabled !== false ? 'bg-emerald-500' : 'bg-slate-700'}`}
                    title="Enable / disable central courier booking"
                  >
                    <div className={`absolute top-0.5 w-4 h-4 rounded-full bg-white transition-all shadow-sm ${gatewayForm.centralCourier?.enabled !== false ? 'left-5.5' : 'left-0.5'}`} />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">Courier Provider</label>
                    <select
                      value={gatewayForm.centralCourier?.provider || 'steadfast'}
                      onChange={(e) => setGatewayForm({
                        ...gatewayForm,
                        centralCourier: { ...defaultCentralCourier, ...gatewayForm.centralCourier, provider: e.target.value as any },
                      })}
                      className="w-full bg-[#181B26] border border-[#3A435E] rounded-xl px-4 py-2.5 text-xs text-white outline-none"
                    >
                      <option value="steadfast">Steadfast Courier</option>
                      <option value="pathao">Pathao Courier</option>
                      <option value="redx">RedX Logistics</option>
                      <option value="paperfly">Paperfly</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">
                      {(gatewayForm.centralCourier?.provider || 'steadfast') === 'pathao' ? 'Client ID / API Key' : 'API Key'}
                    </label>
                    <input
                      type="password"
                      value={gatewayForm.centralCourier?.apiKey || ''}
                      onChange={(e) => setGatewayForm({
                        ...gatewayForm,
                        centralCourier: { ...defaultCentralCourier, ...gatewayForm.centralCourier, apiKey: e.target.value.trim() },
                      })}
                      placeholder="Paste the courier API key"
                      className="w-full bg-[#181B26] border border-[#3A435E] rounded-xl px-4 py-2.5 text-xs text-white font-mono outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">
                      {(gatewayForm.centralCourier?.provider || 'steadfast') === 'pathao' ? 'Client Secret' : 'API Secret'}
                    </label>
                    <input
                      type="password"
                      value={gatewayForm.centralCourier?.apiSecret || ''}
                      onChange={(e) => setGatewayForm({
                        ...gatewayForm,
                        centralCourier: { ...defaultCentralCourier, ...gatewayForm.centralCourier, apiSecret: e.target.value.trim() },
                      })}
                      placeholder="Paste the courier API secret"
                      className="w-full bg-[#181B26] border border-[#3A435E] rounded-xl px-4 py-2.5 text-xs text-white font-mono outline-none"
                    />
                  </div>
                  {(gatewayForm.centralCourier?.provider === 'pathao' || gatewayForm.centralCourier?.provider === 'redx' || gatewayForm.centralCourier?.provider === 'paperfly') && (
                    <div>
                      <label className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">Courier Store / Merchant ID</label>
                      <input
                        type="text"
                        value={gatewayForm.centralCourier?.storeId || ''}
                        onChange={(e) => setGatewayForm({
                          ...gatewayForm,
                          centralCourier: { ...defaultCentralCourier, ...gatewayForm.centralCourier, storeId: e.target.value },
                        })}
                        placeholder="Issued by the courier dashboard"
                        className="w-full bg-[#181B26] border border-[#3A435E] rounded-xl px-4 py-2.5 text-xs text-white font-mono outline-none"
                      />
                    </div>
                  )}
                  <div>
                    <label className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">Payment Alert Email</label>
                    <input
                      type="email"
                      value={gatewayForm.centralCourier?.notificationEmail || ''}
                      onChange={(e) => setGatewayForm({
                        ...gatewayForm,
                        centralCourier: { ...defaultCentralCourier, ...gatewayForm.centralCourier, notificationEmail: e.target.value },
                      })}
                      placeholder="admin@example.com"
                      className="w-full bg-[#181B26] border border-[#3A435E] rounded-xl px-4 py-2.5 text-xs text-white outline-none"
                    />
                    <p className="text-[10px] text-slate-500 mt-1">Receives an email whenever a customer submits a wallet TrxID for verification.</p>
                  </div>
                  <div>
                    <label className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">Telegram Bot Token</label>
                    <input
                      type="password"
                      value={gatewayForm.centralCourier?.telegramBotToken || ''}
                      onChange={(e) => setGatewayForm({
                        ...gatewayForm,
                        centralCourier: { ...defaultCentralCourier, ...gatewayForm.centralCourier, telegramBotToken: e.target.value.trim() },
                      })}
                      placeholder="123456:ABC-DEF... (from @BotFather)"
                      className="w-full bg-[#181B26] border border-[#3A435E] rounded-xl px-4 py-2.5 text-xs text-white font-mono outline-none"
                    />
                    <p className="text-[10px] text-slate-500 mt-1">Create a bot with @BotFather, then paste its token here for instant payment alerts.</p>
                  </div>
                  <div>
                    <label className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">Telegram Chat ID</label>
                    <input
                      type="text"
                      value={gatewayForm.centralCourier?.telegramChatId || ''}
                      onChange={(e) => setGatewayForm({
                        ...gatewayForm,
                        centralCourier: { ...defaultCentralCourier, ...gatewayForm.centralCourier, telegramChatId: e.target.value.trim() },
                      })}
                      placeholder="e.g. 6841239511 (your personal chat id)"
                      className="w-full bg-[#181B26] border border-[#3A435E] rounded-xl px-4 py-2.5 text-xs text-white font-mono outline-none"
                    />
                    <p className="text-[10px] text-slate-500 mt-1">Send any message to your bot, then open api.telegram.org/bot&lt;token&gt;/getUpdates to read your chat id.</p>
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-end">
                <button
                  type="submit"
                  className="bg-emerald-600 hover:bg-emerald-500 text-white font-bold px-8 py-3 rounded-xl text-sm flex items-center gap-2 transition shadow-lg shadow-emerald-600/20 cursor-pointer active:scale-95"
                >
                  <Save className="w-4 h-4" />
                  <span>Save Courier Settings</span>
                </button>
              </div>
            </form>
          </div>
        )}

        {/* 8. THEME MANAGER TAB */}
        {activeSubTab === 'themes' && (
          <div className="space-y-6">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-base font-bold text-white">Theme & Template Manager</h3>
                <p className="text-xs text-slate-400">View, add, and edit store themes available for merchants.</p>
              </div>
              <button
                onClick={handleOpenAddTheme}
                className="bg-indigo-600 hover:bg-indigo-500 text-white font-bold px-4 py-2 rounded-xl text-xs flex items-center gap-2 transition shadow-lg shadow-indigo-600/20 cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                <span>Add New Theme</span>
              </button>
            </div>

            {saveSuccess && (
              <div className="bg-emerald-500/20 border border-emerald-500/40 text-emerald-400 p-4 rounded-xl text-xs font-bold flex items-center gap-2 animate-in fade-in slide-in-from-top-2">
                <CheckCircle2 className="w-4 h-4" />
                {saveSuccess}
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-3 lg:grid-cols-4 gap-6">
              {platformThemes.map((theme) => (
                <div key={theme.id} className="bg-[#181B26] border border-[#2E3548] rounded-2xl overflow-hidden group hover:border-indigo-500/50 transition-all duration-300 shadow-xl">
                  <div className="aspect-video w-full relative overflow-hidden bg-[#202533]">
                    <SafeImage
                      src={theme.thumbnailUrl || 'https://images.unsplash.com/photo-1460925895917-afdab827c52f?auto=format&fit=crop&w=400&q=80'}
                      alt={theme.name}
                      className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
                    />
                    <div className="absolute inset-0 bg-slate-950/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center gap-3">
                      <button
                        onClick={() => handleOpenEditTheme(theme)}
                        className="bg-white/10 backdrop-blur-md hover:bg-white/20 text-white p-2 rounded-full transition border border-white/20"
                        title="Edit Theme"
                      >
                        <Pencil className="w-4 h-4" />
                      </button>
                      <button
                        onClick={() => handleDeleteTheme(theme.id)}
                        className="bg-red-500/20 backdrop-blur-md hover:bg-red-500 text-white p-2 rounded-full transition border border-red-500/40"
                        title="Delete Theme"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                    <div className="absolute top-3 left-3 flex flex-col gap-2">
                      <span className={`text-[10px] font-black uppercase px-2 py-0.5 rounded border shadow-sm ${
                        theme.status === 'Active' ? 'bg-emerald-500/20 text-emerald-400 border-emerald-500/30' : 'bg-slate-500/20 text-slate-400 border-slate-500/30'
                      }`}>
                        {theme.status}
                      </span>
                      {theme.isFree ? (
                        <span className="text-[10px] font-black uppercase px-2 py-0.5 rounded bg-amber-500 text-white border border-amber-500/30 shadow-lg shadow-amber-500/20">Free</span>
                      ) : (
                        <span className="text-[10px] font-black uppercase px-2 py-0.5 rounded bg-indigo-600 text-white border border-indigo-500/30 shadow-lg shadow-indigo-600/20">৳{theme.price} BDT</span>
                      )}
                    </div>
                  </div>
                  <div className="p-4 space-y-3">
                    <div className="flex justify-between items-start">
                      <div>
                        <h4 className="font-bold text-white text-sm truncate max-w-[150px]">{theme.name}</h4>
                        <div className="flex items-center gap-2 mt-1">
                          <p className="text-[10px] text-slate-500 uppercase font-bold tracking-wider">{theme.category}</p>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => setPreviewTheme(theme)}
                        className="text-slate-400 hover:text-[#00D68F] transition cursor-pointer"
                        title="Open live demo preview (sample store data)"
                      >
                        <Eye className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                </div>
              ))}

              {platformThemes.length === 0 && (
                <div className="col-span-full py-20 text-center space-y-4">
                  <div className="w-16 h-16 bg-[#202533] rounded-full flex items-center justify-center mx-auto text-slate-600">
                    <Palette className="w-8 h-8" />
                  </div>
                  <div className="space-y-1">
                    <p className="text-slate-400 font-bold">No themes found</p>
                    <p className="text-xs text-slate-500">Start by adding your first store theme.</p>
                  </div>
                  <button
                    onClick={handleOpenAddTheme}
                    className="bg-indigo-600/10 hover:bg-indigo-600 text-indigo-400 hover:text-white px-6 py-2 rounded-xl text-xs font-bold transition border border-indigo-500/20"
                  >
                    Add First Theme
                  </button>
                </div>
              )}
            </div>
          </div>
        )}

        {/* 9. SUPPORT TICKETS TAB */}
        {activeSubTab === 'support' && (
          <div className="space-y-6">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-base font-bold text-white">Merchant Support Tickets</h3>
                <p className="text-xs text-slate-400">Manage and respond to merchant inquiries and technical issues.</p>
              </div>
              <div className="flex gap-3">
                <div className="bg-[#181B26] border border-[#2E3548] px-4 py-2 rounded-xl">
                  <div className="text-[10px] text-slate-500 uppercase font-black">Total Tickets</div>
                  <div className="text-sm font-bold text-white">{supportTickets.length}</div>
                </div>
                <div className="bg-[#181B26] border border-[#2E3548] px-4 py-2 rounded-xl">
                  <div className="text-[10px] text-slate-500 uppercase font-black text-amber-500">Open</div>
                  <div className="text-sm font-bold text-white">{supportTickets.filter(t => t.status === 'Open').length}</div>
                </div>
              </div>
            </div>

            {saveSuccess && (
              <div className="bg-emerald-500/20 border border-emerald-500/40 text-emerald-400 p-4 rounded-xl text-xs font-bold flex items-center gap-2 animate-in fade-in slide-in-from-top-2">
                <CheckCircle2 className="w-4 h-4" />
                {saveSuccess}
              </div>
            )}

            <div className="bg-[#181B26] border border-[#2E3548] rounded-2xl overflow-hidden flex flex-col h-[600px]">
              <div className="p-4 bg-[#202533] border-b border-[#2E3548] flex flex-col sm:flex-row gap-4 justify-between items-center">
                <div className="relative w-full sm:w-64">
                  <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-indigo-400 font-bold" />
                  <input
                    type="text"
                    value={ticketSearchQuery}
                    onChange={(e) => setTicketSearchQuery(e.target.value)}
                    placeholder="Search tickets, stores..."
                    className="w-full bg-[#181B26] border border-[#3A435E] rounded-xl pl-10 pr-4 h-10 text-xs text-white focus:ring-1 focus:ring-indigo-500 outline-none transition-all placeholder:text-slate-600"
                  />
                </div>
                <div className="flex items-center gap-3 w-full sm:w-auto">
                  <span className="text-[10px] uppercase font-black text-slate-500 whitespace-nowrap">Filter Status</span>
                  <select
                    value={ticketStatusFilter}
                    onChange={(e) => setTicketStatusFilter(e.target.value as any)}
                    className="bg-[#181B26] border border-[#3A435E] rounded-xl px-4 h-10 text-[10px] font-black uppercase text-white outline-none focus:ring-1 focus:ring-indigo-500 appearance-none min-w-[130px] cursor-pointer"
                  >
                    <option value="All">All Statuses</option>
                    <option value="Open">Open</option>
                    <option value="In Progress">In Progress</option>
                    <option value="Resolved">Resolved</option>
                  </select>
                </div>
              </div>

              <div className="flex-1 overflow-y-auto custom-scrollbar">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="bg-[#202533]/50 text-[10px] uppercase font-black text-slate-500 border-b border-[#2E3548] sticky top-0 z-10">
                      <th className="px-4 py-3 font-black">Ticket Info</th>
                      <th className="px-4 py-3 font-black">Merchant</th>
                      <th className="px-4 py-3 font-black">Priority</th>
                      <th className="px-4 py-3 font-black">Status</th>
                      <th className="px-4 py-3 text-right font-black">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#2E3548]">
                    {filteredTickets.map((ticket) => (
                      <tr key={ticket.id} className="hover:bg-[#202533]/50 transition-colors">
                        <td className="px-4 py-3">
                          <div className="text-xs font-bold text-white">{ticket.subject}</div>
                          <div className="text-[10px] text-slate-500 flex items-center gap-2 mt-1">
                            <span className="bg-indigo-500/10 text-indigo-400 px-1.5 py-0.5 rounded font-bold">{ticket.category}</span>
                            <span className="font-medium tracking-tight">#{ticket.id}</span>
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          <div className="text-xs font-bold text-white">{ticket?.storeName || 'Store'}</div>
                          <div className="text-[10px] text-slate-500">{ticket.merchantEmail}</div>
                        </td>
                        <td className="px-4 py-3">
                          <span className={`text-[9px] font-black uppercase px-2.5 py-1 rounded-lg border shadow-sm ${
                            ticket.priority === 'High' ? 'bg-red-500/20 text-red-400 border-red-500/30' :
                            ticket.priority === 'Medium' ? 'bg-amber-500/20 text-amber-400 border-amber-500/30' :
                            'bg-indigo-500/20 text-indigo-400 border-indigo-500/30'
                          }`}>
                            {ticket.priority}
                          </span>
                        </td>
                        <td className="px-4 py-3">
                          <span className={`text-[9px] font-black uppercase px-2.5 py-1 rounded-lg border shadow-sm ${
                            ticket.status === 'Resolved' ? 'bg-emerald-500/20 text-emerald-400 border-emerald-500/30' :
                            ticket.status === 'In Progress' ? 'bg-indigo-500/20 text-indigo-400 border-indigo-500/30' :
                            'bg-amber-500/20 text-amber-400 border-amber-500/30'
                          }`}>
                            {ticket.status}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-right">
                          <button
                            onClick={() => setSelectedTicketId(ticket.id)}
                            className="bg-indigo-600 hover:bg-indigo-500 text-white px-4 py-2 rounded-xl text-[10px] font-black uppercase transition-all shadow-lg shadow-indigo-600/20 cursor-pointer active:scale-95"
                          >
                            View & Reply
                          </button>
                          <button
                            onClick={async () => {
                               setIsGeneratingReply(true);
                               try {
                                 const response = await fetch('/api/ai/support-reply', {
                                   method: 'POST',
                                   headers: { 'Content-Type': 'application/json' },
                                   body: JSON.stringify({ ticketContent: ticket.subject + ' ' + ticket.category, customerName: ticket?.storeName || 'Merchant' })
                                 });
                                 const data = await response.json();
                                 setSupportDraft(data.draftReply);
                                 // Drop the draft into the reply composer and open the
                                 // ticket so the admin can review and save it to the DB.
                                 setReplyMessage(data.draftReply || '');
                                 setSelectedTicketId(ticket.id);
                               } catch (e) {
                                 toast.error('Failed to generate draft.');
                               } finally {
                                 setIsGeneratingReply(false);
                               }
                            }}
                            className="bg-emerald-600 hover:bg-emerald-500 text-white px-4 py-2 ml-2 rounded-xl text-[10px] font-black uppercase transition-all shadow-lg shadow-emerald-600/20 cursor-pointer active:scale-95"
                          >
                            {isGeneratingReply ? '...' : 'AI Draft'}
                          </button>
                        </td>
                      </tr>
                    ))}

                    {filteredTickets.length === 0 && (
                      <tr>
                        <td colSpan={5} className="p-20 text-center">
                          <div className="w-16 h-16 bg-[#202533] rounded-3xl flex items-center justify-center mx-auto text-slate-600 mb-4 shadow-inner">
                            <LifeBuoy className="w-8 h-8" />
                          </div>
                          {supportTickets.length === 0 ? (
                            <>
                              <div className="text-white font-bold text-sm">No active support tickets</div>
                              <p className="text-[10px] text-slate-500 uppercase mt-2 tracking-widest font-black">
                                New tickets from merchants will appear here automatically
                              </p>
                            </>
                          ) : (
                            <>
                              <div className="text-white font-bold text-sm">No tickets found</div>
                              <p className="text-[10px] text-slate-500 uppercase mt-2 tracking-widest font-black">Try adjusting your filters or search query</p>
                            </>
                          )}
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>

              {/* PAGINATION FOOTER */}
              <div className="p-4 bg-[#202533] border-t border-[#2E3548] flex items-center justify-between">
                <div className="text-[10px] text-slate-500 font-bold uppercase tracking-wider">
                  Showing {filteredTickets.length} of {supportTickets.length} Tickets
                </div>
                <div className="flex items-center gap-2">
                  <button className="w-8 h-8 rounded-lg bg-[#181B26] border border-[#3A435E] flex items-center justify-center text-slate-500 hover:text-white transition cursor-pointer">
                    <ChevronLeft className="w-4 h-4" />
                  </button>
                  <div className="bg-indigo-600 text-white w-8 h-8 rounded-lg flex items-center justify-center text-[10px] font-black">1</div>
                  <button className="w-8 h-8 rounded-lg bg-[#181B26] border border-[#3A435E] flex items-center justify-center text-slate-500 hover:text-white transition cursor-pointer">
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

      </div>

      {/* TEAM MEMBER MODAL */}
      {isTeamModalOpen && (
        <div className="fixed inset-0 z-[200] flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-sm animate-in fade-in duration-200">
          <div className="bg-[#181B26] border border-[#2E3548] rounded-3xl w-full max-w-lg shadow-2xl overflow-hidden scale-in-center">
            <div className="bg-[#202533] p-6 border-b border-[#2E3548] flex justify-between items-center">
              <h3 className="text-lg font-bold text-white flex items-center gap-2">
                <UserPlus className="w-5 h-5 text-indigo-400" />
                Invite Team Member
              </h3>
              <button onClick={() => setIsTeamModalOpen(false)} className="text-slate-400 hover:text-white transition cursor-pointer">
                <XCircle className="w-6 h-6" />
              </button>
            </div>

            <form onSubmit={handleSaveMember} className="p-6 space-y-5">
              <div className="space-y-4">
                <div>
                  <label className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">Full Name</label>
                  <input
                    type="text"
                    required
                    value={memberForm.fullName}
                    onChange={(e) => setMemberForm({...memberForm, fullName: e.target.value})}
                    placeholder="e.g. Sara Khan"
                    className="w-full bg-[#202533] border border-[#3A435E] rounded-xl px-4 py-3 text-sm text-white focus:ring-2 focus:ring-indigo-500/50 outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">Email Address</label>
                  <input
                    type="email"
                    required
                    value={memberForm.email}
                    onChange={(e) => setMemberForm({...memberForm, email: e.target.value})}
                    placeholder="e.g. sara.khan@zid.com"
                    className="w-full bg-[#202533] border border-[#3A435E] rounded-xl px-4 py-3 text-sm text-white focus:ring-2 focus:ring-indigo-500/50 outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">Assigned Role</label>
                  <select
                    value={memberForm.role}
                    onChange={(e) => setMemberForm({...memberForm, role: e.target.value as any})}
                    className="w-full bg-[#202533] border border-[#3A435E] rounded-xl px-4 py-3 text-sm text-white focus:ring-2 focus:ring-indigo-500/50 outline-none appearance-none"
                  >
                    <option value="Support Lead">Support Lead</option>
                    <option value="Finance Admin">Finance Admin</option>
                    <option value="Marketing Admin">Marketing Admin</option>
                    <option value="Super Admin">Super Admin</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">Initial Status</label>
                  <select
                    value={memberForm.status}
                    onChange={(e) => setMemberForm({...memberForm, status: e.target.value as any})}
                    className="w-full bg-[#202533] border border-[#3A435E] rounded-xl px-4 py-3 text-sm text-white focus:ring-2 focus:ring-indigo-500/50 outline-none appearance-none"
                  >
                    <option value="Active">Active</option>
                    <option value="Inactive">Inactive</option>
                  </select>
                </div>
              </div>

              <div className="flex gap-3 pt-4">
                <button
                  type="button"
                  onClick={() => setIsTeamModalOpen(false)}
                  className="flex-1 bg-[#202533] hover:bg-[#282E3F] text-slate-300 font-bold py-3.5 rounded-xl text-sm transition border border-[#3A435E] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="flex-1 bg-indigo-600 hover:bg-indigo-500 text-white font-bold py-3.5 rounded-xl text-sm transition shadow-lg shadow-indigo-600/20 cursor-pointer"
                >
                  Invite Admin
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ADD-ON EDITOR MODAL */}
      {isAddonModalOpen && (
        <div className="fixed inset-0 z-[200] flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-sm animate-in fade-in duration-200">
          <div className="bg-[#181B26] border border-[#2E3548] rounded-3xl w-full max-w-lg shadow-2xl overflow-hidden scale-in-center">
            <div className="bg-[#202533] p-6 border-b border-[#2E3548] flex justify-between items-center">
              <h3 className="text-lg font-bold text-white flex items-center gap-2">
                <Box className="w-5 h-5 text-indigo-400" />
                {editingAddonId ? 'Edit Add-on' : 'Create New Add-on'}
              </h3>
              <button onClick={() => setIsAddonModalOpen(false)} className="text-slate-400 hover:text-white transition cursor-pointer">
                <XCircle className="w-6 h-6" />
              </button>
            </div>

            <form onSubmit={handleSaveAddon} className="p-6 space-y-5 overflow-y-auto max-h-[70vh]">
              <div className="grid grid-cols-2 gap-4">
                <div className="col-span-2">
                  <label className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">Add-on Name</label>
                  <input
                    type="text"
                    required
                    value={addonForm.name}
                    onChange={(e) => setAddonForm({...addonForm, name: e.target.value})}
                    placeholder="e.g. Advanced Analytics"
                    className="w-full bg-[#202533] border border-[#3A435E] rounded-xl px-4 py-3 text-sm text-white focus:ring-2 focus:ring-indigo-500/50 outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">Category</label>
                  <select
                    value={addonForm.category}
                    onChange={(e) => setAddonForm({...addonForm, category: e.target.value as any})}
                    className="w-full bg-[#202533] border border-[#3A435E] rounded-xl px-4 py-3 text-sm text-white focus:ring-2 focus:ring-indigo-500/50 outline-none appearance-none"
                  >
                    <option value="Marketing">Marketing</option>
                    <option value="Logistics">Logistics</option>
                    <option value="Communication">Communication</option>
                    <option value="Domain">Domain</option>
                    <option value="General">General</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">Pricing Type</label>
                  <select
                    value={addonForm.pricingType}
                    onChange={(e) => setAddonForm({...addonForm, pricingType: e.target.value as any, price: e.target.value === 'Free' ? 0 : addonForm.price})}
                    className="w-full bg-[#202533] border border-[#3A435E] rounded-xl px-4 py-3 text-sm text-white focus:ring-2 focus:ring-indigo-500/50 outline-none appearance-none"
                  >
                    <option value="Free">Free</option>
                    <option value="One-time Fee">One-time Fee</option>
                    <option value="Monthly Recurring">Monthly Recurring</option>
                  </select>
                </div>
                {addonForm.pricingType !== 'Free' && (
                  <div>
                    <label className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">Price (BDT)</label>
                    <input
                      type="number"
                      required
                      value={addonForm.price}
                      onChange={(e) => setAddonForm({...addonForm, price: parseInt(e.target.value) || 0})}
                      className="w-full bg-[#202533] border border-[#3A435E] rounded-xl px-4 py-3 text-sm text-white focus:ring-2 focus:ring-indigo-500/50 outline-none"
                    />
                  </div>
                )}
                <div>
                  <label className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">Icon Name</label>
                  <select
                    value={addonForm.icon}
                    onChange={(e) => setAddonForm({...addonForm, icon: e.target.value})}
                    className="w-full bg-[#202533] border border-[#3A435E] rounded-xl px-4 py-3 text-sm text-white focus:ring-2 focus:ring-indigo-500/50 outline-none appearance-none"
                  >
                    <option value="Box">Box (Default)</option>
                    <option value="Target">Target (Ads)</option>
                    <option value="Globe">Globe (Domain)</option>
                    <option value="MessageSquare">Message (SMS)</option>
                    <option value="Cpu">CPU (System)</option>
                  </select>
                </div>
                <div className="col-span-2">
                  <label className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">Description</label>
                  <textarea
                    required
                    value={addonForm.description}
                    onChange={(e) => setAddonForm({...addonForm, description: e.target.value})}
                    placeholder="Briefly describe what this add-on does..."
                    className="w-full bg-[#202533] border border-[#3A435E] rounded-xl px-4 py-3 text-sm text-white focus:ring-2 focus:ring-indigo-500/50 outline-none min-h-[80px]"
                  />
                </div>
                <div className="col-span-2 flex items-center gap-3 py-2">
                  <div className={`w-12 h-7 rounded-full transition-colors relative cursor-pointer ${addonForm.isPublished ? 'bg-indigo-600' : 'bg-slate-700'}`}
                    onClick={() => setAddonForm({...addonForm, isPublished: !addonForm.isPublished})}
                  >
                    <div className={`absolute top-1 w-5 h-5 rounded-full bg-white shadow-sm transition-all ${addonForm.isPublished ? 'left-6' : 'left-1'}`} />
                  </div>
                  <span className="text-xs font-bold text-slate-300">Is Published & Available?</span>
                </div>
              </div>

              <div className="flex gap-3 pt-4">
                <button
                  type="button"
                  onClick={() => setIsAddonModalOpen(false)}
                  className="flex-1 bg-[#202533] hover:bg-[#282E3F] text-slate-300 font-bold py-3.5 rounded-xl text-sm transition border border-[#3A435E] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="flex-1 bg-indigo-600 hover:bg-indigo-500 text-white font-bold py-3.5 rounded-xl text-sm transition shadow-lg shadow-indigo-600/20 cursor-pointer"
                >
                  {editingAddonId ? 'Update Add-on' : 'Publish Add-on'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* TICKET DETAIL MODAL */}
      {selectedTicketId && selectedTicket && (
        <div className="fixed inset-0 z-[200] flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-sm animate-in fade-in duration-200">
          <div className="bg-[#181B26] border border-[#2E3548] rounded-3xl w-full max-w-2xl shadow-2xl overflow-hidden scale-in-center h-[80vh] flex flex-col">
            <div className="bg-[#202533] p-6 border-b border-[#2E3548] flex justify-between items-center shrink-0">
              <div className="flex items-center gap-3">
                <div className="bg-indigo-500/20 p-2.5 rounded-xl">
                  <LifeBuoy className="w-5 h-5 text-indigo-400" />
                </div>
                <div>
                  <h3 className="text-lg font-bold text-white">{selectedTicket.subject}</h3>
                  <div className="flex items-center gap-2 text-[10px] text-slate-400 font-bold uppercase tracking-wider">
                    <span>{selectedTicket?.storeName || 'Store'}</span>
                    <span className="text-slate-600">•</span>
                    <span>{selectedTicket.category}</span>
                  </div>
                </div>
              </div>
              <button onClick={() => setSelectedTicketId(null)} className="text-slate-400 hover:text-white transition cursor-pointer">
                <XCircle className="w-6 h-6" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-6 space-y-6 bg-[#13161F]">
              {selectedTicket.messages.map((msg) => (
                <div key={msg.id} className={`flex ${msg.sender === 'admin' ? 'justify-end' : 'justify-start'}`}>
                  <div className={`max-w-[80%] rounded-2xl p-4 ${
                    msg.sender === 'admin'
                      ? 'bg-indigo-600 text-white rounded-tr-none'
                      : 'bg-[#202533] border border-[#2E3548] text-slate-200 rounded-tl-none'
                  }`}>
                    <p className="text-sm whitespace-pre-wrap">{msg.message}</p>
                    <div className={`text-[9px] mt-2 font-bold uppercase tracking-widest ${msg.sender === 'admin' ? 'text-indigo-200' : 'text-slate-500'}`}>
                      {msg.sender === 'admin' ? 'Admin Support' : 'Merchant'} • {new Date(msg.timestamp).toLocaleString()}
                    </div>
                  </div>
                </div>
              ))}
            </div>

            <div className="p-6 bg-[#202533] border-t border-[#2E3548] shrink-0">
              <form onSubmit={handleSendReply} className="space-y-4">
                <div className="flex gap-2 mb-2">
                  <button
                    type="button"
                    onClick={() => handleUpdateTicketStatus(selectedTicket.id, 'In Progress')}
                    className={`text-[10px] font-black uppercase px-2 py-1 rounded border transition ${
                      selectedTicket.status === 'In Progress' ? 'bg-indigo-500 text-white border-indigo-400' : 'bg-indigo-500/10 text-indigo-400 border-indigo-500/20 hover:bg-indigo-500/20'
                    }`}
                  >
                    Mark In Progress
                  </button>
                  <button
                    type="button"
                    onClick={() => handleUpdateTicketStatus(selectedTicket.id, 'Resolved')}
                    className={`text-[10px] font-black uppercase px-2 py-1 rounded border transition ${
                      selectedTicket.status === 'Resolved' ? 'bg-emerald-500 text-white border-emerald-400' : 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20 hover:bg-emerald-500/20'
                    }`}
                  >
                    Mark Resolved
                  </button>
                </div>
                <div className="relative">
                  <textarea
                    value={replyMessage}
                    onChange={(e) => setReplyMessage(e.target.value)}
                    placeholder="Type your reply here..."
                    className="w-full bg-[#181B26] border border-[#3A435E] rounded-2xl px-5 py-4 text-sm text-white focus:ring-2 focus:ring-indigo-500/50 outline-none min-h-[100px] resize-none"
                  />
                  <button
                    type="submit"
                    disabled={!replyMessage.trim()}
                    className="absolute bottom-4 right-4 bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 disabled:cursor-not-allowed text-white p-2.5 rounded-xl transition shadow-lg shadow-indigo-600/20 cursor-pointer"
                  >
                    <Send className="w-5 h-5" />
                  </button>
                </div>
              </form>
            </div>
          </div>
        </div>
      )}

      {/* THEME EDITOR MODAL */}
      {isThemeModalOpen && (
        <div className="fixed inset-0 z-[200] flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-sm animate-in fade-in duration-200">
          <div className="bg-[#181B26] border border-[#2E3548] rounded-3xl w-full max-w-lg shadow-2xl overflow-hidden scale-in-center">
            <div className="bg-[#202533] p-6 border-b border-[#2E3548] flex justify-between items-center">
              <h3 className="text-lg font-bold text-white flex items-center gap-2">
                <Palette className="w-5 h-5 text-indigo-400" />
                {editingThemeId ? 'Edit Theme' : 'Add New Theme'}
              </h3>
              <button onClick={() => setIsThemeModalOpen(false)} className="text-slate-400 hover:text-white transition cursor-pointer">
                <XCircle className="w-6 h-6" />
              </button>
            </div>

            <form onSubmit={handleSaveTheme} className="p-6 space-y-5 overflow-y-auto max-h-[70vh]">
              <div className="grid grid-cols-2 gap-4">
                <div className="col-span-2">
                  <label className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">Theme Name</label>
                  <input
                    type="text"
                    required
                    value={themeForm.name}
                    onChange={(e) => setThemeForm({...themeForm, name: e.target.value})}
                    placeholder="e.g. Minimalist Gold"
                    className="w-full bg-[#202533] border border-[#3A435E] rounded-xl px-4 py-3 text-sm text-white focus:ring-2 focus:ring-indigo-500/50 outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">Category</label>
                  <select
                    value={themeForm.category}
                    onChange={(e) => setThemeForm({...themeForm, category: e.target.value})}
                    className="w-full bg-[#202533] border border-[#3A435E] rounded-xl px-4 py-3 text-sm text-white focus:ring-2 focus:ring-indigo-500/50 outline-none appearance-none"
                  >
                    <option value="General">General</option>
                    <option value="Fashion">Fashion</option>
                    <option value="Electronics">Electronics</option>
                    <option value="Groceries">Groceries</option>
                    <option value="Luxury">Luxury</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">Status</label>
                  <select
                    value={themeForm.status}
                    onChange={(e) => setThemeForm({...themeForm, status: e.target.value as 'Active' | 'Hidden'})}
                    className="w-full bg-[#202533] border border-[#3A435E] rounded-xl px-4 py-3 text-sm text-white focus:ring-2 focus:ring-indigo-500/50 outline-none appearance-none"
                  >
                    <option value="Active">Active (Visible)</option>
                    <option value="Hidden">Hidden (Draft)</option>
                  </select>
                </div>
                <div className="flex items-center gap-3 pt-6">
                  <div className={`w-12 h-7 rounded-full transition-colors relative cursor-pointer ${themeForm.isFree ? 'bg-amber-500' : 'bg-slate-700'}`}
                    onClick={() => setThemeForm({...themeForm, isFree: !themeForm.isFree, price: !themeForm.isFree ? 0 : themeForm.price})}
                  >
                    <div className={`absolute top-1 w-5 h-5 rounded-full bg-white shadow-sm transition-all ${themeForm.isFree ? 'left-6' : 'left-1'}`} />
                  </div>
                  <span className="text-xs font-bold text-slate-300">Is Free Theme?</span>
                </div>
                {!themeForm.isFree && (
                  <div>
                    <label className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">Price (BDT)</label>
                    <input
                      type="number"
                      required
                      value={themeForm.price}
                      onChange={(e) => setThemeForm({...themeForm, price: parseInt(e.target.value) || 0})}
                      className="w-full bg-[#202533] border border-[#3A435E] rounded-xl px-4 py-3 text-sm text-white focus:ring-2 focus:ring-indigo-500/50 outline-none"
                    />
                  </div>
                )}
                <div className="col-span-2">
                  <label className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">Thumbnail URL (400x300)</label>
                  <input
                    type="url"
                    required
                    value={themeForm.thumbnailUrl}
                    onChange={(e) => setThemeForm({...themeForm, thumbnailUrl: e.target.value})}
                    placeholder="https://images.unsplash.com/..."
                    className="w-full bg-[#202533] border border-[#3A435E] rounded-xl px-4 py-3 text-sm text-white focus:ring-2 focus:ring-indigo-500/50 outline-none"
                  />
                </div>
                <div className="col-span-2">
                  <label className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">Storefront Layout</label>
                  <select
                    value={themeForm.layout || ''}
                    onChange={(e) => setThemeForm({ ...themeForm, layout: (e.target.value || undefined) as PlatformTheme['layout'] })}
                    className="w-full bg-[#202533] border-[#3A435E] rounded-xl px-4 py-3 text-sm text-white focus:ring-2 focus:ring-indigo-500/50 outline-none appearance-none"
                  >
                    <option value="">Auto (derive from category)</option>
                    <option value="classic">Classic Luxury (default storefront)</option>
                    <option value="supermarket">Supermarket &amp; Tech Mega-Store</option>
                    <option value="fashion">Elegant Fashion &amp; Boutique</option>
                  </select>
                  <p className="text-[10px] text-slate-500 mt-1.5">
                    The layout shoppers see on the live storefront when a merchant selects this theme.
                  </p>
                </div>
                <div className="col-span-2">
                  <label className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">Live Preview URL (optional)</label>
                  <input
                    type="text"
                    value={themeForm.previewUrl}
                    onChange={(e) => setThemeForm({...themeForm, previewUrl: e.target.value})}
                    placeholder="Leave blank to use the built-in live demo preview"
                    className="w-full bg-[#202533] border border-[#3A435E] rounded-xl px-4 py-3 text-sm text-white focus:ring-2 focus:ring-indigo-500/50 outline-none"
                  />
                </div>
              </div>

              <div className="flex gap-3 pt-4">
                <button
                  type="button"
                  onClick={() => setIsThemeModalOpen(false)}
                  className="flex-1 bg-[#202533] hover:bg-[#282E3F] text-slate-300 font-bold py-3.5 rounded-xl text-sm transition border border-[#3A435E] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="flex-1 bg-indigo-600 hover:bg-indigo-500 text-white font-bold py-3.5 rounded-xl text-sm transition shadow-lg shadow-indigo-600/20 cursor-pointer"
                >
                  {editingThemeId ? 'Save Changes' : 'Publish Theme'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MERCHANT SLUG EDIT MODAL */}
      {merchantSlugEditTarget && (
        <div className="fixed inset-0 z-[200] flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-sm animate-in fade-in duration-200">
          <div className="bg-[#181B26] border border-[#2E3548] rounded-3xl w-full max-w-md shadow-2xl overflow-hidden scale-in-center">
            <div className="bg-[#202533] p-6 border-b border-[#2E3548] flex justify-between items-center">
              <div>
                <h3 className="text-lg font-bold text-white flex items-center gap-2">
                  <Pencil className="w-5 h-5 text-indigo-400" />
                  Edit Store Slug
                </h3>
                <p className="text-xs text-slate-400 mt-1">{merchantSlugEditTarget.storeName}</p>
              </div>
              <button
                type="button"
                disabled={isSavingMerchantSlug}
                onClick={() => setMerchantSlugEditTarget(null)}
                className="text-slate-400 hover:text-white transition cursor-pointer disabled:opacity-50"
                aria-label="Close slug editor"
              >
                <XCircle className="w-6 h-6" />
              </button>
            </div>

            <form onSubmit={handleSaveMerchantSlug} className="p-6 space-y-5">
              <div className="space-y-4">
                <div>
                  <label className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">Current Slug</label>
                  <div className="bg-[#202533] border border-[#2E3548] rounded-xl px-4 py-3 text-sm text-slate-300 font-mono">
                    /{merchantSlugEditTarget.storeSlug}
                  </div>
                </div>
                <div>
                  <label htmlFor="merchant-store-slug" className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">New Store Slug</label>
                  <input
                    id="merchant-store-slug"
                    type="text"
                    autoFocus
                    value={merchantSlugInput}
                    onChange={(event) => {
                      setMerchantSlugInput(event.target.value);
                      setMerchantSlugError(null);
                    }}
                    placeholder="e.g. north-star-shop"
                    className="w-full bg-[#202533] border border-[#3A435E] rounded-xl px-4 py-3 text-sm text-white font-mono focus:ring-2 focus:ring-indigo-500/50 outline-none"
                  />
                  {!merchantSlugValidation.valid ? (
                    <p className="text-xs text-amber-400 mt-2">{merchantSlugValidation.message}</p>
                  ) : merchantSlugUnchanged ? (
                    <p className="text-xs text-slate-500 mt-2">This is already the current slug.</p>
                  ) : null}
                </div>
                <div className="bg-[#202533] border border-[#2E3548] rounded-xl p-3 space-y-1.5">
                  <p className="text-[10px] uppercase font-black text-slate-500">Normalized slug preview</p>
                  <p className="text-sm text-[#D4AF37] font-mono">/{merchantSlugPreview || '...'}</p>
                  <p className="text-xs text-slate-400">Storefront: <span className="font-mono text-slate-200">/e/{merchantSlugPreview || '...'}</span></p>
                </div>
                <p className="text-xs text-amber-300 bg-amber-500/10 border border-amber-500/20 rounded-xl p-3">
                  Old slug links stop working after this change.
                </p>
                {merchantSlugError && (
                  <p role="alert" className="text-xs text-red-300 bg-red-500/10 border border-red-500/20 rounded-xl p-3">
                    {merchantSlugError}
                  </p>
                )}
              </div>

              <div className="flex gap-3 pt-2">
                <button
                  type="button"
                  disabled={isSavingMerchantSlug}
                  onClick={() => setMerchantSlugEditTarget(null)}
                  className="flex-1 bg-[#202533] hover:bg-[#282E3F] text-slate-300 font-bold py-3 rounded-xl text-sm transition border border-[#3A435E] cursor-pointer disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={!merchantSlugValidation.valid || merchantSlugUnchanged || isSavingMerchantSlug}
                  className="flex-1 bg-indigo-600 hover:bg-indigo-500 text-white font-bold py-3 rounded-xl text-sm transition shadow-lg shadow-indigo-600/30 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {isSavingMerchantSlug ? 'Saving...' : 'Save Slug'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* CREATE MERCHANT MODAL */}
      {isCreateMerchantModalOpen && (
        <div className="fixed inset-0 z-[200] flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-sm animate-in fade-in duration-200">
          <div className="bg-[#181B26] border border-[#2E3548] rounded-3xl w-full max-w-md shadow-2xl overflow-hidden scale-in-center">
            <div className="bg-[#202533] p-6 border-b border-[#2E3548] flex justify-between items-center">
              <h3 className="text-lg font-bold text-white flex items-center gap-2">
                <Plus className="w-5 h-5 text-indigo-400" />
                Create New Merchant Store
              </h3>
              <button onClick={() => setIsCreateMerchantModalOpen(false)} className="text-slate-400 hover:text-white transition cursor-pointer">
                <XCircle className="w-6 h-6" />
              </button>
            </div>

            <form onSubmit={handleCreateMerchant} className="p-6 space-y-5">
              <div className="space-y-4">
                <div>
                  <label className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">Store Name</label>
                  <input
                    type="text"
                    required
                    value={newMerchantForm.storeName}
                    onChange={(e) => setNewMerchantForm({...newMerchantForm, storeName: e.target.value})}
                    placeholder="e.g. My Awesome Shop"
                    className="w-full bg-[#202533] border border-[#3A435E] rounded-xl px-4 py-3 text-sm text-white focus:ring-2 focus:ring-indigo-500/50 outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">Owner Email Address</label>
                  <input
                    type="email"
                    required
                    value={newMerchantForm.email}
                    onChange={(e) => setNewMerchantForm({...newMerchantForm, email: e.target.value})}
                    placeholder="e.g. owner@example.com"
                    className="w-full bg-[#202533] border border-[#3A435E] rounded-xl px-4 py-3 text-sm text-white focus:ring-2 focus:ring-indigo-500/50 outline-none"
                  />
                </div>
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">Initial Plan</label>
                    <select
                      value={newMerchantForm.plan}
                      onChange={(e) => setNewMerchantForm({...newMerchantForm, plan: e.target.value as SubscriptionPlanId})}
                      className="w-full bg-[#202533] border border-[#3A435E] rounded-xl px-4 py-3 text-sm text-white focus:ring-2 focus:ring-indigo-500/50 outline-none appearance-none"
                    >
                      <option value="trial">Free Trial</option>
                      <option value="3_months">Starter (3M)</option>
                      <option value="6_months">Pro (6M)</option>
                      <option value="12_months">Enterprise (12M)</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">Expiry Days</label>
                    <input
                      type="number"
                      required
                      value={newMerchantForm.expiryDays}
                      onChange={(e) => setNewMerchantForm({...newMerchantForm, expiryDays: parseInt(e.target.value) || 0})}
                      className="w-full bg-[#202533] border border-[#3A435E] rounded-xl px-4 py-3 text-sm text-white focus:ring-2 focus:ring-indigo-500/50 outline-none"
                    />
                  </div>
                </div>
              </div>

              <div className="flex gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setIsCreateMerchantModalOpen(false)}
                  className="flex-1 bg-[#202533] hover:bg-[#282E3F] text-slate-300 font-bold py-3 rounded-xl text-sm transition border border-[#3A435E] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="flex-1 bg-indigo-600 hover:bg-indigo-500 text-white font-bold py-3 rounded-xl text-sm transition shadow-lg shadow-indigo-600/30 cursor-pointer"
                >
                  Create Store
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* QUICK VERIFICATION MODAL */}
      {isApprovalDetailsModalOpen && selectedApprovalRequest && (
        <div className="fixed inset-0 z-[200] flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-sm animate-in fade-in duration-200">
          <div className="bg-[#181B26] border border-[#2E3548] rounded-3xl w-full max-w-lg shadow-2xl overflow-hidden scale-in-center">
            <div className="bg-[#202533] p-6 border-b border-[#2E3548] flex justify-between items-center">
              <div>
                <h3 className="text-lg font-bold text-white flex items-center gap-2">
                  <ShieldCheck className="w-6 h-6 text-emerald-400" />
                  Payment Verification
                </h3>
                <p className="text-[10px] text-slate-500 uppercase font-black mt-1">Manual Transaction Review</p>
              </div>
              <button onClick={() => setIsApprovalDetailsModalOpen(false)} className="text-slate-400 hover:text-white transition cursor-pointer p-2 hover:bg-[#3A435E] rounded-xl">
                <XCircle className="w-6 h-6" />
              </button>
            </div>

            <div className="p-8 space-y-6">
              <div className="grid grid-cols-2 gap-8">
                <div className="space-y-4">
                  <div>
                    <label className="text-[10px] uppercase font-black text-slate-500 block mb-1">Merchant Store</label>
                    <div className="text-white font-bold text-sm">{selectedApprovalRequest?.storeName || 'Store'}</div>
                    <div className="text-xs text-slate-400">{selectedApprovalRequest.email}</div>
                  </div>
                  <div>
                    <label className="text-[10px] uppercase font-black text-slate-500 block mb-1">Request Type</label>
                    <span className={`px-2 py-0.5 rounded text-[10px] font-black uppercase border ${
                      selectedApprovalRequest.type === 'subscription' ? 'bg-indigo-500/10 text-indigo-400 border-indigo-500/20' : 'bg-amber-500/10 text-amber-400 border-amber-500/20'
                    }`}>
                      {selectedApprovalRequest.type} request
                    </span>
                  </div>
                </div>
                <div className="space-y-4">
                  <div>
                    <label className="text-[10px] uppercase font-black text-slate-500 block mb-1">Amount to Verify</label>
                    <div className="text-2xl font-black text-[#D4AF37]">৳{Number(selectedApprovalRequest.amountBDT ?? selectedApprovalRequest.amount ?? selectedApprovalRequest.planPrice ?? selectedApprovalRequest.price ?? 0).toLocaleString()}</div>
                    <div className="text-[10px] text-slate-500 uppercase font-black">Bangladesh Taka</div>
                  </div>
                  <div>
                    <label className="text-[10px] uppercase font-black text-slate-500 block mb-1">Payment via</label>
                    <div className="flex items-center gap-2">
                      <div className={`w-3 h-3 rounded-full ${
                        selectedApprovalRequest.paymentMethod.toLowerCase().includes('bkash') ? 'bg-pink-500' :
                        selectedApprovalRequest.paymentMethod.toLowerCase().includes('nagad') ? 'bg-orange-500' : 'bg-indigo-500'
                      }`} />
                      <span className="text-white font-bold text-xs capitalize">{selectedApprovalRequest.paymentMethod.replace('_admin', '')}</span>
                    </div>
                  </div>
                </div>
              </div>

              {selectedApprovalRequest.type === 'subscription' && (() => {
                  // Preview the EXACT term `handleApproveRequest` will grant.
                  // A yearly purchase is 365 days even though `starter_3m`
                  // alone would read as 90, so the quoted expiry must come
                  // from the request's recorded duration, not the plan id.
                  const previewDays = selectedApprovalRequest.durationDays && selectedApprovalRequest.durationDays > 0
                    ? selectedApprovalRequest.durationDays
                    : getPlanDurationInDays(selectedApprovalRequest.planId);
                  const previewExpiry = new Date(
                    Date.now() + previewDays * 24 * 60 * 60 * 1000
                  ).toISOString().split('T')[0];
                  return (
                <div className="bg-[#12151F] border border-[#2E3548] rounded-2xl p-4 space-y-2">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-slate-400 font-bold">Purchased Plan:</span>
                    <span className="text-amber-400 font-black">
                      {getPlanDisplayName(selectedApprovalRequest.planId)}
                      {selectedApprovalRequest.billingCycle && (
                        <span className="text-slate-400 font-bold"> · {selectedApprovalRequest.billingCycle === 'yearly' ? 'Yearly' : 'Monthly'}</span>
                      )}
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-slate-400 font-bold">Validity from Today:</span>
                    <span className="text-emerald-400 font-black">
                      {previewDays} Days (Valid until {previewExpiry})
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-400/90 pt-1 border-t border-[#2E3548] leading-relaxed">
                    💡 <strong className="text-slate-300">Policy:</strong> Upon approval, validity starts strictly today for {previewDays} days. Remaining free trial days are cleared and not added.
                  </div>
                </div>
                  );
                })()}

              <div className="bg-[#202533] border border-[#2E3548] rounded-2xl p-5 shadow-inner">
                <div className="flex items-center justify-between mb-4">
                  <div className="text-[10px] uppercase font-black text-slate-500">Submitted Transaction ID</div>
                  <button
                    onClick={() => handleCopyToClipboard(selectedApprovalRequest.transactionId)}
                    className="flex items-center gap-1.5 text-indigo-400 hover:text-white transition-colors text-[10px] font-black uppercase cursor-pointer"
                  >
                    {copySuccess === selectedApprovalRequest.transactionId ? <><Check className="w-3 h-3" /> Copied</> : <><Copy className="w-3 h-3" /> Copy ID</>}
                  </button>
                </div>
                <div className="text-3xl font-mono text-center py-4 text-pink-400 font-black tracking-widest bg-[#181B26] rounded-xl border border-[#3A435E] shadow-2xl">
                  {selectedApprovalRequest.transactionId}
                </div>
                <p className="text-[10px] text-slate-500 text-center mt-3 leading-relaxed">
                  Please verify this TrxID in your {selectedApprovalRequest.paymentMethod.replace('_admin', '')} merchant panel before approving.
                </p>
              </div>

              {selectedApprovalRequest.status === 'pending' || selectedApprovalRequest.status === 'pending_approval' ? (
                <div className="grid grid-cols-2 gap-4 pt-4">
                  <button
                    onClick={() => {
                      if (selectedApprovalRequest.type === 'subscription') {
                        handleRejectRequest(selectedApprovalRequest.id);
                      } else {
                        handleRejectThemePurchase(selectedApprovalRequest.id);
                      }
                      setIsApprovalDetailsModalOpen(false);
                    }}
                    className="bg-red-500/10 hover:bg-red-500/20 text-red-400 font-black py-4 rounded-2xl text-[10px] uppercase tracking-widest transition-all border border-red-500/20 cursor-pointer"
                  >
                    Reject Request
                  </button>
                  <button
                    onClick={async () => {
                      const id = selectedApprovalRequest.id;
                      const kind = selectedApprovalRequest.type;
                      // Keep the modal open with a spinner while the approval
                      // persists — closing it eagerly is what made APPROVE
                      // look like it did nothing.
                      markApproving(`${kind === 'subscription' ? 'sub' : 'theme'}:${id}`, true);
                      try {
                        if (kind === 'subscription') {
                          await handleApproveRequest(id);
                        } else {
                          await handleApproveThemePurchase(id);
                        }
                      } finally {
                        markApproving(`${kind === 'subscription' ? 'sub' : 'theme'}:${id}`, false);
                        setIsApprovalDetailsModalOpen(false);
                      }
                    }}
                    disabled={approvingIds.has(`${selectedApprovalRequest.type === 'subscription' ? 'sub' : 'theme'}:${selectedApprovalRequest.id}`)}
                    className="bg-indigo-600 hover:bg-indigo-500 text-white font-black py-4 rounded-2xl text-[10px] uppercase tracking-widest transition-all shadow-xl shadow-indigo-600/20 cursor-pointer active:scale-95 disabled:opacity-60 disabled:cursor-wait"
                  >
                    {approvingIds.has(`${selectedApprovalRequest.type === 'subscription' ? 'sub' : 'theme'}:${selectedApprovalRequest.id}`) ? 'Approving…' : 'Approve & Activate'}
                  </button>
                </div>
              ) : (
                <div className="bg-[#202533] border border-[#2E3548] p-4 rounded-xl text-center text-slate-400 text-xs italic">
                  This request has already been processed and is {selectedApprovalRequest.status}.
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ADD CUSTOM GATEWAY MODAL */}
      {isCustomGatewayModalOpen && (
        <div className="fixed inset-0 z-[200] flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-sm animate-in fade-in duration-200">
          <div className="bg-[#181B26] border border-[#2E3548] rounded-3xl w-full max-w-md shadow-2xl overflow-hidden scale-in-center">
            <div className="bg-[#202533] p-6 border-b border-[#2E3548] flex justify-between items-center">
              <h3 className="text-lg font-bold text-white flex items-center gap-2">
                <Plus className="w-5 h-5 text-indigo-400" />
                Add Custom Gateway
              </h3>
              <button onClick={() => setIsCustomGatewayModalOpen(false)} className="text-slate-400 hover:text-white transition cursor-pointer">
                <XCircle className="w-6 h-6" />
              </button>
            </div>

            <div className="p-6 space-y-4">
              <div>
                <label className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">Gateway Name</label>
                <input
                  type="text"
                  required
                  value={newCustomGateway.name}
                  onChange={(e) => setNewCustomGateway({...newCustomGateway, name: e.target.value})}
                  placeholder="e.g. Upay or Rocket Personal"
                  className="w-full bg-[#202533] border border-[#3A435E] rounded-xl px-4 py-3 text-sm text-white focus:ring-2 focus:ring-indigo-500/50 outline-none"
                />
              </div>
              <div>
                <label className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">Account Details / Instructions</label>
                <textarea
                  required
                  value={newCustomGateway.details}
                  onChange={(e) => setNewCustomGateway({...newCustomGateway, details: e.target.value})}
                  placeholder="Enter account number and payment instructions..."
                  className="w-full bg-[#202533] border border-[#3A435E] rounded-xl px-4 py-3 text-sm text-white focus:ring-2 focus:ring-indigo-500/50 outline-none min-h-[100px] resize-none"
                />
              </div>
              <div>
                <label className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">Logo URL (Optional)</label>
                <input
                  type="url"
                  value={newCustomGateway.logoUrl}
                  onChange={(e) => setNewCustomGateway({...newCustomGateway, logoUrl: e.target.value})}
                  placeholder="https://..."
                  className="w-full bg-[#202533] border border-[#3A435E] rounded-xl px-4 py-3 text-sm text-white focus:ring-2 focus:ring-indigo-500/50 outline-none"
                />
              </div>
              <div>
                <label className="block text-[10px] uppercase font-black text-slate-500 mb-1.5">QR Code Image URL (Optional)</label>
                <input
                  type="url"
                  value={newCustomGateway.qrCodeUrl}
                  onChange={(e) => setNewCustomGateway({...newCustomGateway, qrCodeUrl: e.target.value})}
                  placeholder="https://..."
                  className="w-full bg-[#202533] border border-[#3A435E] rounded-xl px-4 py-3 text-sm text-white focus:ring-2 focus:ring-indigo-500/50 outline-none"
                />
              </div>

              <div className="flex gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setIsCustomGatewayModalOpen(false)}
                  className="flex-1 bg-[#202533] hover:bg-[#282E3F] text-slate-300 font-bold py-3 rounded-xl text-sm transition border border-[#3A435E] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleAddCustomGateway}
                  className="flex-1 bg-indigo-600 hover:bg-indigo-500 text-white font-bold py-3 rounded-xl text-sm transition shadow-lg shadow-indigo-600/30 cursor-pointer"
                >
                  Add Gateway
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* LIVE THEME DEMO PREVIEW MODAL (eye icon) */}
      {previewTheme && createPortal(
        <div className="fixed inset-0 z-[300] flex items-center justify-center p-2 sm:p-4 bg-slate-950/90 backdrop-blur-md">
          <div className="relative w-full max-w-[1200px] h-[92vh] bg-slate-900 rounded-3xl shadow-2xl border-slate-800 overflow-hidden flex-col">
            {/* Header */}
            <div className="flex bg-slate-900 border-b border-slate-800 px-4 py-3 flex-wrap items-center justify-between gap-3 shrink-0">
              <div className="flex items-center gap-3">
                <span className="flex h-2.5 w-2.5 relative">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-[#00D68F] opacity-75"></span>
                  <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-[#00D68F]"></span>
                </span>
                <div>
                  <span className="font-extrabold text-white text-sm">
                    Live Demo: <span className="text-[#00D68F]">{previewTheme.name}</span>
                  </span>
                  <p className="text-[10px] text-slate-400">
                    Layout: {LAYOUT_LABELS[resolveLayoutForTheme({ id: previewTheme.id, category: previewTheme.category, name: previewTheme.name })]} • Sample store data
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <span className="hidden sm:inline text-[10px] font-bold uppercase tracking-wider text-slate-400 bg-slate-800 border-slate-700 px-2.5 py-1 rounded-full">
                  Preview • Not Live
                </span>
                <button
                  type="button"
                  onClick={() => setPreviewTheme(null)}
                  className="p-2 rounded-xl text-slate-400 hover:text-white bg-slate-800 hover:bg-slate-700 transition cursor-pointer"
                  title="Close preview"
                >
                  <XCircle className="w-5 h-5" />
                </button>
              </div>
            </div>

            {/* Preview stage */}
            <div className="h-[calc(92vh-72px)] overflow-y-auto bg-slate-950 p-2 sm:p-6 flex items-start justify-center">
              <div className="w-full h-full max-w-full bg-white rounded-2xl border-slate-800 overflow-y-auto shadow-2xl">
                <LiveThemePreview
                  themeId={previewTheme.id}
                  category={previewTheme.category}
                  name={previewTheme.name}
                  compact
                />
              </div>
            </div>
          </div>
        </div>,
        document.body
      )}

    </div>
  );
};
