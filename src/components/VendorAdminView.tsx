// SPDX-License-Identifier: AGPL-3.0-only
import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, KeyRound, RefreshCw, ShieldAlert } from 'lucide-react';
import { apiUrl } from '../client/apiBase';
import { useReconStore } from '../store/useReconStore';

interface AdminOverview {
  mode: 'test' | 'live';
  billingProvider: string;
  orgs: Array<Record<string, unknown>>;
  licenses: Array<Record<string, unknown>>;
  dlq: Array<Record<string, unknown>>;
  sellerTax: {
    legalName: string;
    address: string;
    gstin: string;
    sacCode: string;
    domesticGstRatePct: number;
    lutReference: string;
    defaultPurposeCode: string;
  };
}

export function VendorAdminView() {
  const setToast = useReconStore((s) => s.setToast);
  const [adminToken, setAdminToken] = useState('');
  const [data, setData] = useState<AdminOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [issuedToken, setIssuedToken] = useState<string | null>(null);
  const [form, setForm] = useState({ customer: '', plan: 'team', seats: 5, durationDays: 365, reason: 'Design partner' });

  const headers = useCallback(
    () => ({
      'Content-Type': 'application/json',
      'X-Requested-With': 'ReconFlow',
      ...(adminToken ? { 'X-Vendor-Admin-Token': adminToken } : {}),
    }),
    [adminToken],
  );

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await fetch(apiUrl('/api/vendor-admin/overview'), { headers: headers() });
      const out = (await res.json()) as AdminOverview & { error?: string };
      if (!res.ok) {
        setError(out.error || 'Vendor admin access denied.');
        setData(null);
        return;
      }
      setData(out);
    } catch {
      setError('Could not load admin console.');
    }
  }, [headers]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleIssue = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await fetch(apiUrl('/api/vendor-admin/licenses/issue'), {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify(form),
    });
    const out = (await res.json()) as { token?: string; error?: string };
    if (!res.ok) {
      setToast({ kind: 'err', message: out.error || 'License issue failed.' });
      return;
    }
    setIssuedToken(out.token ?? null);
    setToast({ kind: 'ok', message: 'Signed Ed25519 license issued.' });
    await load();
  };

  return (
    <div className="flex-1 min-h-0 overflow-y-auto p-6">
      <div className="max-w-5xl mx-auto space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--rf-line)] pb-4">
          <div>
            <h1 className="text-[18px] font-semibold text-[var(--rf-fg)] flex items-center gap-2">
              <ShieldAlert className="w-5 h-5 text-[var(--rf-accent)]" />
              Vendor Admin Console
            </h1>
            <p className="text-[12.5px] text-[var(--rf-mut)] mt-0.5">
              Internal operations: org lookup, manual license keys (bank transfer / trials), webhook dead-letter queue, and Indian tax settings.
            </p>
          </div>
          {data && (
            <span className={`font-mono text-[11px] uppercase px-2.5 py-1 rounded border ${
              data.mode === 'live'
                ? 'border-[var(--rf-bad)]/50 bg-[var(--rf-bad)]/10 text-[var(--rf-bad)]'
                : 'border-[var(--rf-warn)]/50 bg-[var(--rf-warn)]/10 text-[var(--rf-warn)]'
            }`}>
              {data.mode} mode · {data.billingProvider}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            type="password"
            value={adminToken}
            onChange={(e) => setAdminToken(e.target.value)}
            placeholder="VENDOR_ADMIN_TOKEN (required in production)"
            aria-label="Vendor admin token"
            className="flex-1 min-w-[240px] rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] px-3 py-1.5 font-mono text-[12px] text-[var(--rf-fg)]"
          />
          <button
            type="button"
            onClick={() => void load()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-[var(--rf-line)] bg-[var(--rf-panel)] text-[12px] text-[var(--rf-fg)]"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh
          </button>
        </div>

        {error && (
          <div className="rounded-md border border-[var(--rf-bad)]/40 bg-[var(--rf-bad)]/10 p-3 text-[12px] text-[var(--rf-bad)]">{error}</div>
        )}

        {data && (
          <>
            {/* Issue Manual License */}
            <section className="rounded-lg border border-[var(--rf-line)] bg-[var(--rf-panel)] p-5 space-y-3">
              <h2 className="text-[14.5px] font-semibold text-[var(--rf-fg)] flex items-center gap-2">
                <KeyRound className="w-4 h-4 text-[var(--rf-accent)]" />
                Issue manual Ed25519 license
              </h2>
              <form onSubmit={(e) => void handleIssue(e)} className="grid grid-cols-1 sm:grid-cols-5 gap-2.5 text-[12px]">
                <input
                  required
                  value={form.customer}
                  onChange={(e) => setForm((f) => ({ ...f, customer: e.target.value }))}
                  placeholder="Customer name"
                  className="sm:col-span-2 rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] px-2.5 py-1.5 text-[var(--rf-fg)]"
                />
                <select
                  value={form.plan}
                  onChange={(e) => setForm((f) => ({ ...f, plan: e.target.value }))}
                  className="rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] px-2 py-1.5 text-[var(--rf-fg)]"
                >
                  <option value="pro">Pro</option>
                  <option value="team">Team</option>
                  <option value="enterprise">Enterprise</option>
                </select>
                <input
                  type="number"
                  min={1}
                  value={form.seats}
                  onChange={(e) => setForm((f) => ({ ...f, seats: Number(e.target.value) }))}
                  className="rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] px-2.5 py-1.5 font-mono text-[var(--rf-fg)]"
                />
                <button
                  type="submit"
                  className="rounded bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] font-medium py-1.5"
                >
                  Issue key
                </button>
              </form>
              {issuedToken && (
                <pre className="rounded border border-[var(--rf-ok)]/40 bg-[var(--rf-bg)] p-2.5 font-mono text-[11px] break-all whitespace-pre-wrap text-[var(--rf-ok)]">
                  {issuedToken}
                </pre>
              )}
            </section>

            {/* Webhook DLQ */}
            <section className="rounded-lg border border-[var(--rf-line)] bg-[var(--rf-panel)] p-5 space-y-2">
              <h2 className="text-[14.5px] font-semibold text-[var(--rf-fg)] flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-[var(--rf-warn)]" />
                Webhook dead-letter queue ({data.dlq.length})
              </h2>
              {data.dlq.length === 0 ? (
                <p className="text-[12px] text-[var(--rf-mut)]">No failed webhook deliveries.</p>
              ) : (
                data.dlq.map((item) => (
                  <div key={String(item.id)} className="rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] p-2.5 flex items-center justify-between gap-2 text-[12px]">
                    <div className="font-mono text-[11px] truncate">{String(item.event_id)} — {String(item.error_message)}</div>
                    <button
                      type="button"
                      onClick={async () => {
                        await fetch(apiUrl(`/api/vendor-admin/dlq/${encodeURIComponent(String(item.id))}/retry`), { method: 'POST', headers: headers() });
                        await load();
                      }}
                      className="px-2 py-1 rounded border border-[var(--rf-line)] text-[11px]"
                    >
                      Retry
                    </button>
                  </div>
                ))
              )}
            </section>

            {/* Seller tax & Orgs summary */}
            <section className="rounded-lg border border-[var(--rf-line)] bg-[var(--rf-panel)] p-5 space-y-2">
              <h2 className="text-[14.5px] font-semibold text-[var(--rf-fg)]">Organizations ({data.orgs.length}) &amp; Issued Licenses ({data.licenses.length})</h2>
              <p className="text-[12px] text-[var(--rf-mut)]">
                Seller tax profile: <span className="font-mono">{data.sellerTax.legalName}</span> · SAC <span className="font-mono">{data.sellerTax.sacCode}</span> · GST {data.sellerTax.domesticGstRatePct}% (configurable; needs accountant review)
              </p>
            </section>
          </>
        )}
      </div>
    </div>
  );
}
