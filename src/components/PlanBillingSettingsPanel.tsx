// SPDX-License-Identifier: AGPL-3.0-only
import { useCallback, useEffect, useState } from 'react';
import {
  CreditCard,
  Download,
  ExternalLink,
  Gauge,
  KeyRound,
  Lock,
  Shield,
  Users,
} from 'lucide-react';
import { apiUrl } from '../client/apiBase';
import { getPricingUrl } from '../client/runtimeConfig';
import { useReconStore } from '../store/useReconStore';
import { LockedFeatureTrigger } from './LockedFeaturePanel';

interface UsageMeter {
  used: number;
  limit: number;
  usedBytes?: number;
}

interface EntitlementsResponse {
  entitlements: {
    planId: string;
    status: string;
    seats?: number;
    expiresAt?: string | null;
    graceEndsAt?: string | null;
    source: string;
    bannerMessage?: string | null;
  };
  plan: { id: string; name: string; editionLabel: string };
  eeAvailable: boolean;
  encryptionMode: 'zero_knowledge' | 'managed';
  orgId: string;
  orgName: string;
  telemetryOptIn: boolean;
  usage: {
    workflows: UsageMeter;
    runs: UsageMeter;
    schedules: UsageMeter;
    seats: UsageMeter;
    storageGb: UsageMeter;
    retentionDays: UsageMeter;
    auditRetentionDays: { limit: number };
  };
  billingProvider: string;
  billingMode: string;
}

interface LicenseStatusResponse {
  status: string;
  reason?: string | null;
  seatsUsed: number;
  seatsAllowed: number;
  configuredViaEnv: boolean;
  claims?: {
    licenseId?: string;
    plan?: string;
    seats?: number;
    features?: string[];
    expiresAt?: string;
  } | null;
}

interface SubscriptionSummary {
  subscriptionId: string;
  planId: string;
  status: string;
  seats: number;
  currentPeriodEnd?: string | null;
  cancelAtPeriodEnd?: boolean;
  billingPortalUrl?: string | null;
}

interface InvoiceItem {
  id: string;
  invoiceNumber: string;
  financialYear: string;
  currency: string;
  totalMinor: number;
  status: string;
  issuedAt: string;
  paymentId: string;
}

function formatDate(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

function MeterBar({
  label,
  used,
  limit,
  unit = '',
  pricingUrl,
}: {
  label: string;
  used: number;
  limit: number;
  unit?: string;
  pricingUrl: string;
}) {
  const pct = limit > 0 ? Math.min(100, Math.round((used / limit) * 100)) : 0;
  const warn = pct >= 80;
  return (
    <div className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] p-3 space-y-1.5">
      <div className="flex items-center justify-between text-[12px] gap-2">
        <span className="text-[var(--rf-fg)] font-medium">{label}</span>
        <span className={`font-mono text-[11px] tabular-nums ${warn ? 'text-[var(--rf-warn)]' : 'text-[var(--rf-mut)]'}`}>
          {used}{unit} / {limit}{unit} ({pct}%)
        </span>
      </div>
      <div className="h-1.5 rounded-full bg-[var(--rf-panel2)] overflow-hidden">
        <div
          className={`h-full rounded-full transition-all ${warn ? 'bg-[var(--rf-warn)]' : 'bg-[var(--rf-accent)]'}`}
          style={{ width: `${pct}%` }}
        />
      </div>
      {warn && (
        <div className="flex items-center justify-between text-[11px] text-[var(--rf-warn)] pt-0.5">
          <span>{pct >= 100 ? 'At plan limit' : 'Approaching plan limit'}</span>
          <a
            href={pricingUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 underline hover:text-[var(--rf-fg)]"
          >
            View plans
            <ExternalLink className="w-2.5 h-2.5" aria-hidden="true" />
          </a>
        </div>
      )}
    </div>
  );
}

export function PlanBillingSettingsPanel() {
  const workspaceId = useReconStore((s) => s.workspaceId);
  const authVerifier = useReconStore((s) => s.authVerifier);
  const setToast = useReconStore((s) => s.setToast);
  const downloadWorkspaceBackup = useReconStore((s) => s.downloadWorkspaceBackup);

  const [data, setData] = useState<EntitlementsResponse | null>(null);
  const [licenseStatus, setLicenseStatus] = useState<LicenseStatusResponse | null>(null);
  const [subscription, setSubscription] = useState<SubscriptionSummary | null>(null);
  const [invoices, setInvoices] = useState<InvoiceItem[]>([]);
  const [licenseInput, setLicenseInput] = useState('');
  const [seatDraft, setSeatDraft] = useState('');
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [busy, setBusy] = useState(false);
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<'admin' | 'member' | 'viewer'>('viewer');
  const [confirmManaged, setConfirmManaged] = useState(false);

  const pricingUrl = getPricingUrl();

  const headers = useCallback(
    () => ({
      'Content-Type': 'application/json',
      'X-Requested-With': 'ReconFlow',
      ...(workspaceId ? { 'X-ReconFlow-Workspace': workspaceId } : {}),
      ...(authVerifier ? { Authorization: `Bearer ${authVerifier}` } : {}),
    }),
    [workspaceId, authVerifier],
  );

  const load = useCallback(async () => {
    if (!workspaceId || !authVerifier) return;
    try {
      const [entRes, billRes, licRes] = await Promise.all([
        fetch(apiUrl('/api/entitlements'), { headers: headers() }),
        fetch(apiUrl('/api/billing/overview'), { headers: headers() }),
        fetch(apiUrl('/api/license/status'), { headers: headers() }),
      ]);
      if (entRes.ok) setData((await entRes.json()) as EntitlementsResponse);
      if (billRes.ok) {
        const b = (await billRes.json()) as {
          invoices?: InvoiceItem[];
          subscription?: SubscriptionSummary | null;
        };
        setInvoices(b.invoices ?? []);
        setSubscription(b.subscription ?? null);
        if (b.subscription?.seats) setSeatDraft(String(b.subscription.seats));
      }
      if (licRes.ok) setLicenseStatus((await licRes.json()) as LicenseStatusResponse);
    } catch {
      // ignore offline preview
    }
  }, [workspaceId, authVerifier, headers]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleSaveLicense = async () => {
    setBusy(true);
    try {
      const res = await fetch(apiUrl('/api/license'), {
        method: 'PUT',
        headers: headers(),
        body: JSON.stringify({ licenseKey: licenseInput.trim() }),
      });
      const out = (await res.json()) as { status?: string; reason?: string; error?: string };
      if (!res.ok) {
        setToast({ kind: 'err', message: out.error || 'Failed to save license key.' });
        return;
      }
      setToast({
        kind: out.status === 'valid' || out.status === 'grace' ? 'ok' : 'info',
        message: out.reason || `License status: ${out.status}`,
      });
      setLicenseInput('');
      await load();
    } finally {
      setBusy(false);
    }
  };

  const handleChangeSeats = async () => {
    const seats = Math.max(1, Math.min(500, Math.floor(Number(seatDraft) || 1)));
    setBusy(true);
    try {
      const res = await fetch(apiUrl('/api/billing/seats'), {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify({ seats }),
      });
      const out = (await res.json()) as { error?: string; appliesLabel?: string };
      if (!res.ok) {
        setToast({ kind: 'err', message: out.error || 'Could not update seats.' });
        return;
      }
      setToast({ kind: 'ok', message: `Seats updated (${out.appliesLabel || 'scheduled'}).` });
      await load();
    } finally {
      setBusy(false);
    }
  };

  const handleCancelSubscription = async () => {
    setBusy(true);
    try {
      const res = await fetch(apiUrl('/api/billing/cancel'), {
        method: 'POST',
        headers: headers(),
      });
      const out = (await res.json()) as { error?: string; appliesLabel?: string };
      if (!res.ok) {
        setToast({ kind: 'err', message: out.error || 'Could not cancel subscription.' });
        return;
      }
      setConfirmCancel(false);
      setToast({ kind: 'ok', message: `Subscription canceled (${out.appliesLabel || 'at period end'}).` });
      await load();
    } finally {
      setBusy(false);
    }
  };

  const handleToggleTelemetry = async (next: boolean) => {
    setBusy(true);
    try {
      const res = await fetch(apiUrl('/api/telemetry/settings'), {
        method: 'PUT',
        headers: headers(),
        body: JSON.stringify({ optIn: next }),
      });
      if (res.ok) {
        setToast({ kind: 'ok', message: next ? 'Opt-in anonymous ping enabled.' : 'Telemetry disabled.' });
        await load();
      }
    } finally {
      setBusy(false);
    }
  };

  const handleUpgradeToManaged = async () => {
    setBusy(true);
    try {
      await downloadWorkspaceBackup();
      const res = await fetch(apiUrl('/api/org/upgrade-to-managed'), {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify({ confirmed: true }),
      });
      if (!res.ok) {
        setToast({ kind: 'err', message: 'Migration failed.' });
        return;
      }
      setConfirmManaged(false);
      setToast({ kind: 'ok', message: 'Workspace backup downloaded and upgraded to managed org encryption.' });
      await load();
    } finally {
      setBusy(false);
    }
  };

  const handleInviteMember = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await fetch(apiUrl('/api/org/members'), {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify({ email: inviteEmail.trim(), role: inviteRole }),
      });
      const out = (await res.json()) as { error?: string; seatWarning?: string | null };
      if (!res.ok) {
        setToast({ kind: 'err', message: out.error || 'Could not invite member.' });
        return;
      }
      setInviteEmail('');
      setToast({ kind: 'ok', message: out.seatWarning || 'Team member invited.' });
      await load();
    } finally {
      setBusy(false);
    }
  };

  if (!data) return null;

  const statusLabel = subscription?.cancelAtPeriodEnd
    ? 'canceled (ends at renewal)'
    : subscription?.status || data.entitlements.status;
  const renewalDate = subscription?.currentPeriodEnd ?? data.entitlements.expiresAt ?? null;
  const licenseFeaturesCount = licenseStatus?.claims?.features?.length ?? 0;

  return (
    <div className="space-y-6">
      {data.entitlements.bannerMessage && (
        <div className="rounded-md border border-[var(--rf-warn)]/50 bg-[var(--rf-warn)]/10 px-4 py-2.5 text-[12px] text-[var(--rf-fg)]">
          {data.entitlements.bannerMessage}
        </div>
      )}

      {/* Billing & Subscription Management (no prices or comparison tables in app) */}
      <section data-testid="settings-license-billing" className="rounded-lg border border-[var(--rf-line)] bg-[var(--rf-panel)] p-5 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-[15px] font-semibold text-[var(--rf-fg)] flex items-center gap-2">
              <CreditCard className="w-4 h-4 text-[var(--rf-accent)]" aria-hidden="true" />
              Billing &amp; license
            </h2>
            <p className="text-[12.5px] text-[var(--rf-mut)] mt-0.5">
              Manage your active subscription, invoices, and offline Ed25519 license key.
            </p>
          </div>
          <a
            href={pricingUrl}
            target="_blank"
            rel="noopener noreferrer"
            data-testid="settings-view-plans-link"
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[12px] font-medium text-[var(--rf-fg)] hover:border-[var(--rf-accent)]"
          >
            View plans
            <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
          </a>
        </div>

        {/* Current Subscription Summary */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-[12px]">
          <div className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-3 py-2.5">
            <div className="text-[11px] text-[var(--rf-mut)]">Current plan</div>
            <div className="mt-0.5 font-medium text-[var(--rf-fg)]">{data.plan.name}</div>
          </div>
          <div className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-3 py-2.5">
            <div className="text-[11px] text-[var(--rf-mut)]">Seats used / allowed</div>
            <div className="mt-0.5 font-mono tabular-nums text-[var(--rf-fg)]">
              {data.usage.seats.used} / {data.usage.seats.limit}
            </div>
          </div>
          <div className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-3 py-2.5">
            <div className="text-[11px] text-[var(--rf-mut)]">Renewal / end date</div>
            <div className="mt-0.5 font-mono tabular-nums text-[var(--rf-fg)]">{formatDate(renewalDate)}</div>
          </div>
          <div className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-3 py-2.5">
            <div className="text-[11px] text-[var(--rf-mut)]">Status</div>
            <div className="mt-0.5 font-mono text-[var(--rf-fg)] capitalize">{statusLabel}</div>
          </div>
        </div>

        {subscription && (
          <div className="flex flex-wrap items-center gap-2 pt-1">
            {subscription.billingPortalUrl ? (
              <a
                href={subscription.billingPortalUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="px-3 py-1.5 rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[12px] text-[var(--rf-fg)] hover:border-[var(--rf-accent)] inline-flex items-center gap-1.5"
              >
                Update payment method
                <ExternalLink className="w-3 h-3" aria-hidden="true" />
              </a>
            ) : (
              <button
                type="button"
                onClick={() =>
                  setToast({
                    kind: 'info',
                    message: 'Payment method updates are handled through your billing provider portal.',
                  })
                }
                className="px-3 py-1.5 rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[12px] text-[var(--rf-fg)] hover:border-[var(--rf-accent)]"
              >
                Update payment method
              </button>
            )}

            <div className="inline-flex items-center gap-1.5">
              <input
                type="number"
                min={1}
                max={500}
                value={seatDraft}
                onChange={(e) => setSeatDraft(e.target.value)}
                aria-label="Seat count"
                className="w-20 rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] px-2 py-1.5 font-mono text-[12px] text-[var(--rf-fg)]"
              />
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleChangeSeats()}
                className="px-3 py-1.5 rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[12px] text-[var(--rf-fg)] hover:border-[var(--rf-accent)] disabled:opacity-40"
              >
                Change seats
              </button>
            </div>

            {!subscription.cancelAtPeriodEnd &&
              (confirmCancel ? (
                <div className="inline-flex items-center gap-2 ml-auto">
                  <button
                    type="button"
                    onClick={() => setConfirmCancel(false)}
                    className="px-2.5 py-1 rounded border border-[var(--rf-line)] text-[12px] text-[var(--rf-mut)]"
                  >
                    Keep active
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleCancelSubscription()}
                    className="px-3 py-1 rounded bg-[var(--rf-bad)] text-white text-[12px] font-medium disabled:opacity-40"
                  >
                    Confirm cancel
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmCancel(true)}
                  className="px-3 py-1.5 rounded border border-[var(--rf-bad)]/40 bg-[var(--rf-bg)] text-[12px] text-[var(--rf-bad)] hover:border-[var(--rf-bad)] ml-auto"
                >
                  Cancel
                </button>
              ))}
          </div>
        )}

        {/* Self-Host Offline License Key */}
        <div className="pt-4 border-t border-[var(--rf-line)] space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-[13px] font-semibold text-[var(--rf-fg)]">Self-host license key</h3>
              <p className="text-[12px] text-[var(--rf-mut)]">
                Offline Ed25519 keys work in air-gapped installs. Expired keys get a 14-day grace window before falling back to Community — data is never deleted.
              </p>
            </div>
            <a
              href={pricingUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-[12px] text-[var(--rf-accent)] hover:underline"
            >
              Get a license
              <ExternalLink className="w-3 h-3" aria-hidden="true" />
            </a>
          </div>

          {licenseStatus && (
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-[11.5px]">
              <div className="rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] px-2.5 py-2">
                <div className="text-[10.5px] text-[var(--rf-mut)]">License plan</div>
                <div className="font-mono text-[var(--rf-fg)] capitalize">{licenseStatus.claims?.plan || 'community'}</div>
              </div>
              <div className="rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] px-2.5 py-2">
                <div className="text-[10.5px] text-[var(--rf-mut)]">Seats</div>
                <div className="font-mono tabular-nums text-[var(--rf-fg)]">
                  {licenseStatus.seatsUsed} / {licenseStatus.seatsAllowed}
                </div>
              </div>
              <div className="rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] px-2.5 py-2">
                <div className="text-[10.5px] text-[var(--rf-mut)]">Extra features</div>
                <div className="font-mono tabular-nums text-[var(--rf-fg)]">{licenseFeaturesCount}</div>
              </div>
              <div className="rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] px-2.5 py-2">
                <div className="text-[10.5px] text-[var(--rf-mut)]">Expiry</div>
                <div className="font-mono tabular-nums text-[var(--rf-fg)]">{formatDate(licenseStatus.claims?.expiresAt)}</div>
              </div>
              <div className="rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] px-2.5 py-2">
                <div className="text-[10.5px] text-[var(--rf-mut)]">Status</div>
                <div className="font-mono text-[var(--rf-fg)] capitalize">{licenseStatus.status}</div>
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={licenseInput}
              onChange={(e) => setLicenseInput(e.target.value)}
              placeholder="Paste offline Ed25519 license key (RFL1.<kid>.<payload>.<sig>)"
              aria-label="License key"
              className="flex-1 min-w-[240px] rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] px-3 py-1.5 font-mono text-[12px] text-[var(--rf-fg)]"
            />
            <button
              type="button"
              disabled={busy || !licenseInput.trim()}
              onClick={() => void handleSaveLicense()}
              className="px-3 py-1.5 rounded bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[12px] font-medium disabled:opacity-40"
            >
              Apply license
            </button>
          </div>
        </div>

        {/* Invoices */}
        <div className="pt-4 border-t border-[var(--rf-line)] space-y-2">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-[12.5px] font-semibold text-[var(--rf-fg)]">Invoices &amp; CSV export</h3>
            <button
              type="button"
              onClick={async () => {
                const res = await fetch(apiUrl('/api/billing/invoices.csv'), { headers: headers() });
                if (!res.ok) return;
                const blob = await res.blob();
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = 'reconflow-invoices.csv';
                a.click();
                URL.revokeObjectURL(url);
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[11.5px] text-[var(--rf-fg)] hover:border-[var(--rf-accent)]"
            >
              <Download className="w-3 h-3" aria-hidden="true" />
              Export CSV
            </button>
          </div>
          {invoices.length === 0 ? (
            <p className="text-[12px] text-[var(--rf-mut)]">No invoices yet. Card data never touches ReconFlow servers.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-[12px] text-left">
                <thead className="text-[11px] font-mono text-[var(--rf-mut)] border-b border-[var(--rf-line)]">
                  <tr>
                    <th className="py-1.5 pr-3">Invoice</th>
                    <th className="py-1.5 pr-3">FY</th>
                    <th className="py-1.5 pr-3">Amount</th>
                    <th className="py-1.5 pr-3">Status</th>
                    <th className="py-1.5 text-right">Download</th>
                  </tr>
                </thead>
                <tbody>
                  {invoices.map((inv) => (
                    <tr key={inv.id} className="border-b border-[var(--rf-line)]/50">
                      <td className="py-1.5 pr-3 font-mono">{inv.invoiceNumber}</td>
                      <td className="py-1.5 pr-3 font-mono">{inv.financialYear}</td>
                      <td className="py-1.5 pr-3 font-mono tabular-nums">{inv.currency} {(inv.totalMinor / 100).toFixed(2)}</td>
                      <td className="py-1.5 pr-3 capitalize">{inv.status}</td>
                      <td className="py-1.5 text-right">
                        <a
                          href={apiUrl(`/api/billing/invoices/${encodeURIComponent(inv.id)}/html`)}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-[var(--rf-accent)] hover:underline font-mono text-[11px]"
                        >
                          PDF / HTML
                        </a>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>

      {/* Usage Meters (plain numbers; 80-100% warning links to View plans) */}
      <section data-testid="settings-usage-section" className="rounded-lg border border-[var(--rf-line)] bg-[var(--rf-panel)] p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-[15px] font-semibold text-[var(--rf-fg)] flex items-center gap-2">
            <Gauge className="w-4 h-4 text-[var(--rf-accent)]" aria-hidden="true" />
            Usage
          </h2>
          <span className="font-mono text-[11px] text-[var(--rf-mut)]">Plan: {data.plan.name}</span>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          <MeterBar label="Workflows" used={data.usage.workflows.used} limit={data.usage.workflows.limit} pricingUrl={pricingUrl} />
          <MeterBar label="Runs" used={data.usage.runs.used} limit={data.usage.runs.limit} pricingUrl={pricingUrl} />
          <MeterBar label="Schedules" used={data.usage.schedules.used} limit={data.usage.schedules.limit} pricingUrl={pricingUrl} />
          <MeterBar label="Seats" used={data.usage.seats.used} limit={data.usage.seats.limit} pricingUrl={pricingUrl} />
          <MeterBar label="Explorer storage" used={data.usage.storageGb.used} limit={data.usage.storageGb.limit} unit=" GB" pricingUrl={pricingUrl} />
          <MeterBar label="Retention window" used={data.usage.retentionDays.used} limit={data.usage.retentionDays.limit} unit="d" pricingUrl={pricingUrl} />
        </div>
      </section>

      {/* Team Members & Encryption Mode */}
      <section className="rounded-lg border border-[var(--rf-line)] bg-[var(--rf-panel)] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-[15px] font-semibold text-[var(--rf-fg)] flex items-center gap-2">
            <Users className="w-4 h-4 text-[var(--rf-accent)]" aria-hidden="true" />
            Team members &amp; encryption mode
          </h2>
          <span className="font-mono text-[11px] text-[var(--rf-fg)] inline-flex items-center gap-1.5">
            {data.encryptionMode === 'managed' ? <Shield className="w-3.5 h-3.5 text-[var(--rf-ok)]" /> : <KeyRound className="w-3.5 h-3.5 text-[var(--rf-accent)]" />}
            {data.encryptionMode === 'managed' ? 'Managed org encryption' : 'Zero-knowledge (recovery key)'}
          </span>
        </div>

        <form onSubmit={(e) => void handleInviteMember(e)} className="flex flex-wrap items-center gap-2">
          <input
            type="email"
            required
            value={inviteEmail}
            onChange={(e) => setInviteEmail(e.target.value)}
            placeholder="teammate@company.com"
            aria-label="Teammate email"
            className="flex-1 min-w-[200px] rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] px-2.5 py-1.5 text-[12px] text-[var(--rf-fg)]"
          />
          <select
            value={inviteRole}
            onChange={(e) => setInviteRole(e.target.value as 'admin' | 'member' | 'viewer')}
            aria-label="Role"
            className="rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] px-2.5 py-1.5 text-[12px] text-[var(--rf-fg)]"
          >
            <option value="viewer">Viewer</option>
            <option value="member">Member</option>
            <option value="admin">Admin</option>
          </select>
          <button
            type="submit"
            disabled={busy}
            className="px-3 py-1.5 rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[12px] font-medium text-[var(--rf-fg)] hover:border-[var(--rf-accent)]"
          >
            Invite
          </button>
          {data.plan.id === 'community' && <LockedFeatureTrigger feature="roles_and_shared_workspaces" compact />}
        </form>

        {data.encryptionMode === 'zero_knowledge' && (
          <div className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] p-3 flex flex-wrap items-center justify-between gap-3 text-[12px]">
            <div className="space-y-0.5 max-w-xl">
              <div className="font-medium text-[var(--rf-fg)]">Switch to managed organization encryption</div>
              <div className="text-[var(--rf-mut)]">
                Required for team sharing, scheduled monitoring, and compliance reports. Downloads a full backup first and never runs automatically.
              </div>
            </div>
            {confirmManaged ? (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setConfirmManaged(false)}
                  className="px-2.5 py-1 rounded border border-[var(--rf-line)] text-[var(--rf-mut)]"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleUpgradeToManaged()}
                  className="px-3 py-1 rounded bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] font-medium"
                >
                  Backup &amp; confirm
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmManaged(true)}
                className="px-3 py-1.5 rounded border border-[var(--rf-line)] text-[var(--rf-fg)] hover:border-[var(--rf-accent)]"
              >
                Migrate workspace
              </button>
            )}
          </div>
        )}
      </section>

      {/* Privacy & About */}
      <section className="rounded-lg border border-[var(--rf-line)] bg-[var(--rf-panel)] p-5 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-[15px] font-semibold text-[var(--rf-fg)] flex items-center gap-2">
              <Lock className="w-4 h-4 text-[var(--rf-accent)]" aria-hidden="true" />
              About, privacy &amp; optional telemetry
            </h2>
            <p className="text-[12px] text-[var(--rf-mut)] mt-0.5">
              Core license: <code className="font-mono">AGPL-3.0-only</code> · Enterprise folder: {data.eeAvailable ? 'Present (source-visible)' : 'Absent (standalone Community build)'}.
            </p>
          </div>
          <label className="flex items-center gap-2 text-[12px] text-[var(--rf-fg)] cursor-pointer">
            <input
              type="checkbox"
              checked={data.telemetryOptIn}
              disabled={busy}
              onChange={(e) => void handleToggleTelemetry(e.target.checked)}
              className="accent-[var(--rf-accent)]"
            />
            Opt-in anonymous usage ping (OFF by default)
          </label>
        </div>
        <p className="text-[11.5px] text-[var(--rf-mut)]">
          When opted in, ReconFlow sends only version, edition, and aggregate integer counts (no targets, no findings, no credentials).
        </p>
      </section>
    </div>
  );
}
