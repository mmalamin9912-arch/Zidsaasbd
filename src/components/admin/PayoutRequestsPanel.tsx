import { useCallback, useEffect, useState } from 'react';
import { CheckCircle, Clock, RefreshCw, Send, Smartphone, XCircle } from 'lucide-react';
import { useToast } from '../ToastProvider';

/**
 * ADMIN PAYOUT REVIEW — vendor withdrawal requests.
 *
 * A vendor submits a payout from Wallet → Request Payout. The server emails and
 * (when configured) Telegrams the Super Admin the full details — store name,
 * slug, vendor id/name/contact, method, recipient bKash / bank number, amount
 * and the request reference (`PR-…`).
 *
 * Here the admin enters the bank / bKash Transaction ID (TrxID) and clicks
 * Accept / Mark as Paid. The request moves to `Paid` with the TrxID saved, and
 * the wallet moves the amount from `Pending Payouts` to `Paid Out` exactly once
 * (the server guards the transition, so a double click cannot pay twice).
 */

interface PayoutRequestRow {
  _id?: string;
  id?: string;
  request_number?: string;
  vendor_id?: string | null;
  store_slug?: string | null;
  store_name?: string | null;
  vendor_name?: string | null;
  vendor_contact?: string | null;
  vendor_email?: string | null;
  amount_bdt?: number;
  status?: string;
  method?: string | null;
  account_name?: string | null;
  account_number?: string | null;
  bank_name?: string | null;
  notes?: string | null;
  payout_reference?: string | null;
  transaction_id?: string | null;
  requested_at?: string | null;
  processed_at?: string | null;
  admin_notified_at?: string | null;
}

const money = (value: unknown): string => {
  const n = Number(value);
  return (Math.round((Number.isFinite(n) ? n : 0) * 100) / 100).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
};

const statusStyle = (status?: string): string => {
  const key = String(status || 'pending').toLowerCase();
  if (key === 'paid') return 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40';
  if (key === 'rejected' || key === 'cancelled') return 'bg-rose-500/15 text-rose-300 border-rose-500/40';
  if (key === 'approved') return 'bg-sky-500/15 text-sky-300 border-sky-500/40';
  return 'bg-amber-500/15 text-amber-300 border-amber-500/40';
};

export function PayoutRequestsPanel() {
  const toast = useToast();
  const [rows, setRows] = useState<PayoutRequestRow[]>([]);
  const [summary, setSummary] = useState({ pending_bdt: 0, paid_bdt: 0 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<'all' | 'pending' | 'paid'>('all');
  const [trx, setTrx] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<Record<string, boolean>>({});

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/admin/payout-requests?limit=300', { headers: { accept: 'application/json' } });
      const data = await res.json().catch(() => null);
      if (!data?.ok) {
        setError(data?.error || 'Payout requests could not be loaded.');
        setRows([]);
      } else {
        setRows(Array.isArray(data.requests) ? data.requests : []);
        setSummary(data.summary || { pending_bdt: 0, paid_bdt: 0 });
      }
    } catch (err: any) {
      setError(err?.message || 'Payout requests could not be loaded.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const decide = useCallback(
    async (row: PayoutRequestRow, status: 'paid' | 'rejected') => {
      const id = String(row._id || row.request_number || '');
      if (!id) return;
      const trxId = String(trx[id] ?? row.payout_reference ?? '').trim();
      if (status === 'paid' && !trxId) {
        toast.error('Enter the Transaction ID (TrxID) before marking this payout as Paid.');
        return;
      }
      setBusy((prev) => ({ ...prev, [id]: true }));
      try {
        const res = await fetch(`/api/admin/payout-requests/${encodeURIComponent(id)}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            status,
            trx_id: trxId || undefined,
            save_trx_id: trxId || undefined,
            processed_by: 'super_admin',
          }),
        });
        const data = await res.json().catch(() => null);
        if (!data?.ok) {
          toast.error(data?.error || 'The payout could not be updated.');
          return;
        }
        setRows((prev) =>
          prev.map((entry) =>
            String(entry._id || entry.request_number) === id
              ? { ...entry, ...(data.request || {}), status }
              : entry,
          ),
        );
        if (status === 'paid') {
          toast.success(`Payout ${row.request_number || ''} marked Paid (TrxID ${trxId}).`);
        } else {
          toast.warning(`Payout ${row.request_number || ''} rejected — the amount is back in the vendor's available balance.`);
        }
        void load();
      } catch (err: any) {
        toast.error(err?.message || 'The payout could not be updated.');
      } finally {
        setBusy((prev) => ({ ...prev, [id]: false }));
      }
    },
    [load, toast, trx],
  );

  const visible = rows.filter((row) => {
    if (filter === 'all') return true;
    const status = String(row.status || 'pending').toLowerCase();
    return filter === 'pending' ? status !== 'paid' && status !== 'cancelled' && status !== 'rejected' : status === 'paid';
  });

  return (
    <div className="space-y-6">
      <div className="bg-[#181B26] border border-[#2E3548] rounded-2xl p-6 space-y-4">
        <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
          <div>
            <h3 className="text-base font-bold text-white flex items-center gap-2">
              <Send className="w-5 h-5 text-emerald-400" />
              <span>Vendor Payout Requests</span>
            </h3>
            <p className="text-xs text-slate-400 mt-1">
              Enter the Transaction ID (TrxID) and click Accept / Mark as Paid. The amount moves from
              Pending Payouts to Paid Out, and the vendor's wallet is never charged twice.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <div className="text-right">
              <div className="text-[10px] uppercase tracking-widest text-slate-500">Pending</div>
              <div className="text-sm font-black text-amber-300">৳{money(summary.pending_bdt)}</div>
            </div>
            <div className="text-right ml-4">
              <div className="text-[10px] uppercase tracking-widest text-slate-500">Paid out</div>
              <div className="text-sm font-black text-emerald-300">৳{money(summary.paid_bdt)}</div>
            </div>
            <button
              type="button"
              onClick={() => void load()}
              className="ml-3 px-3 py-2 rounded-xl bg-[#202533] text-slate-300 text-xs font-bold flex items-center gap-2 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {(['all', 'pending', 'paid'] as const).map((key) => (
            <button
              key={key}
              type="button"
              onClick={() => setFilter(key)}
              className={`px-3 py-1.5 rounded-lg text-[11px] font-black uppercase tracking-wider cursor-pointer ${filter === key ? 'bg-[#D4AF37] text-slate-950' : 'bg-[#202533] text-slate-400'
                }`}
            >
              {key}
            </button>
          ))}
        </div>

        {error && (
          <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 text-rose-200 text-xs px-3 py-2">
            {error}
          </div>
        )}

        {loading && visible.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-400">Loading payout requests…</div>
        ) : visible.length === 0 ? (
          <div className="p-10 text-center text-xs text-slate-400">
            No payout requests in this view. A vendor's withdrawal appears here the moment it is submitted.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-left text-[10px] uppercase tracking-widest text-slate-500 border-b border-[#2E3548]">
                  <th className="px-3 py-3">Request</th>
                  <th className="px-3 py-3">Store / Vendor</th>
                  <th className="px-3 py-3">Method &amp; Recipient</th>
                  <th className="px-3 py-3">Amount</th>
                  <th className="px-3 py-3">Status</th>
                  <th className="px-3 py-3">TrxID / Action</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((row) => {
                  const id = String(row._id || row.request_number || '');
                  const status = String(row.status || 'pending').toLowerCase();
                  const isDone = status === 'paid' || status === 'cancelled' || status === 'rejected';
                  const account = [row.account_number, row.account_name, row.bank_name].filter(Boolean).join(' · ');
                  return (
                    <tr key={id} className="border-b border-[#2E3548]/60 last:border-0 align-top">
                      <td className="px-3 py-3">
                        <div className="font-mono text-slate-200">{row.request_number || '—'}</div>
                        <div className="text-[10px] text-slate-500">
                          {row.requested_at ? new Date(row.requested_at).toLocaleString() : '—'}
                        </div>
                      </td>
                      <td className="px-3 py-3">
                        <div className="font-bold text-white">{row.store_name || row.vendor_name || '—'}</div>
                        <div className="text-[10px] text-slate-400">
                          slug: <span className="font-mono">{row.store_slug || '—'}</span> · id:{' '}
                          <span className="font-mono">{row.vendor_id || '—'}</span>
                        </div>
                        <div className="text-[10px] text-slate-400">
                          {row.vendor_name || '—'}
                          {row.vendor_contact ? ` · ${row.vendor_contact}` : ''}
                          {row.vendor_email ? ` · ${row.vendor_email}` : ''}
                        </div>
                      </td>
                      <td className="px-3 py-3">
                        <div className="text-slate-200 font-bold">{row.method || '—'}</div>
                        <div className="text-slate-400 font-mono">{account || '—'}</div>
                      </td>
                      <td className="px-3 py-3 font-black text-white whitespace-nowrap">৳{money(row.amount_bdt)}</td>
                      <td className="px-3 py-3">
                        <span className={`px-2 py-0.5 rounded-md border text-[10px] font-black uppercase ${statusStyle(status)}`}>
                          {status}
                        </span>
                        {row.processed_at && (
                          <div className="text-[10px] text-slate-500 mt-1 flex items-center gap-1">
                            <Clock className="w-3 h-3" /> {new Date(row.processed_at).toLocaleDateString()}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-3">
                        {isDone ? (
                          <div className="space-y-1">
                            <div className="font-mono text-slate-300">{row.payout_reference || row.transaction_id || '—'}</div>
                            {status === 'paid' && (
                              <div className="text-[10px] text-emerald-300 flex items-center gap-1">
                                <CheckCircle className="w-3 h-3" /> Paid
                              </div>
                            )}
                          </div>
                        ) : (
                          <div className="space-y-2 min-w-[220px]">
                            <div className="flex items-center gap-2">
                              <Smartphone className="w-3.5 h-3.5 text-slate-400" />
                              <input
                                value={trx[id] ?? row.payout_reference ?? ''}
                                onChange={(e) => setTrx((prev) => ({ ...prev, [id]: e.target.value }))}
                                placeholder="Transaction ID (TrxID)"
                                className="w-full bg-[#202533] border border-[#2E3548] rounded-lg px-2 py-1.5 text-white font-mono text-[11px]"
                              />
                            </div>
                            <div className="flex gap-2">
                              <button
                                type="button"
                                disabled={Boolean(busy[id])}
                                onClick={() => void decide(row, 'paid')}
                                className="px-3 py-1.5 rounded-lg bg-[#00D68F] hover:bg-[#00E699] disabled:opacity-50 text-slate-950 font-extrabold text-[11px] flex items-center gap-1 cursor-pointer"
                              >
                                <CheckCircle className="w-3.5 h-3.5" />
                                {busy[id] ? 'Saving…' : 'Accept / Mark as Paid'}
                              </button>
                              <button
                                type="button"
                                disabled={Boolean(busy[id])}
                                onClick={() => void decide(row, 'rejected')}
                                className="px-3 py-1.5 rounded-lg bg-rose-500/15 text-rose-300 border border-rose-500/40 disabled:opacity-50 font-extrabold text-[11px] flex items-center gap-1 cursor-pointer"
                              >
                                <XCircle className="w-3.5 h-3.5" />
                                Reject
                              </button>
                            </div>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

export default PayoutRequestsPanel;
