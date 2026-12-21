// SPDX-License-Identifier: AGPL-3.0-only
import { useState } from 'react';
import { Check, Minus, ShieldCheck, Sparkles } from 'lucide-react';
import {
  FEATURE_DESCRIPTIONS,
  FEATURE_KEYS,
  PLAN_LIST,
  formatPlanPrice,
  type BillingInterval,
  type CurrencyCode,
  type PlanId,
} from '../../packages/entitlements/plans.config';
import { apiUrl } from '../client/apiBase';
import { useReconStore } from '../store/useReconStore';

const FAQS = [
  {
    q: 'What stays free forever?',
    a: 'The Community edition (AGPL-3.0-only) includes the full visual workflow builder, all recon nodes, all templates, BYOS (SSH), reconflow-agent, the self-host Kali toolbox container, zero-knowledge recovery-key workspaces, basic notifications, JSON/CSV/Markdown exports, and 7-day audit viewing (all events are recorded so history is ready if you upgrade).',
  },
  {
    q: 'Can I self-host Pro, Team, or Enterprise?',
    a: 'Yes. Paid self-hosted plans use offline-verified Ed25519 license keys that work even in air-gapped environments. No call-home check is enabled by default.',
  },
  {
    q: 'What happens when my license or subscription expires?',
    a: 'Self-hosted licenses include a 14-day grace period with a clear banner (Razorpay halted subscriptions include a 7-day grace window after the paid period). After grace, paid features pause and ReconFlow falls back to Community limits. Your workflows, runs, and files are never deleted and remain viewable and exportable.',
  },
  {
    q: 'Why do Team and Enterprise use managed encryption instead of zero-knowledge?',
    a: 'Scheduled runs, continuous monitoring diffs, PDF reports, shared access, and SSO require the server to read run data and verify authorization. Community keeps zero-knowledge recovery-key workspaces, and upgrading is always an explicit, export-first migration.',
  },
];

export function PricingView() {
  const workspaceId = useReconStore((s) => s.workspaceId);
  const authVerifier = useReconStore((s) => s.authVerifier);
  const setToast = useReconStore((s) => s.setToast);
  const setView = useReconStore((s) => s.setView);

  const [currency, setCurrency] = useState<CurrencyCode>('USD');
  const [interval, setInterval] = useState<BillingInterval>('monthly');
  const [busyPlan, setBusyPlan] = useState<PlanId | null>(null);
  const [salesForm, setSalesForm] = useState({ name: '', email: '', company: '', teamSize: '10-50', message: '' });
  const [salesSending, setSalesSending] = useState(false);
  const [salesDone, setSalesDone] = useState(false);

  const headers = () => ({
    'Content-Type': 'application/json',
    'X-Requested-With': 'ReconFlow',
    ...(workspaceId ? { 'X-ReconFlow-Workspace': workspaceId } : {}),
    ...(authVerifier ? { Authorization: `Bearer ${authVerifier}` } : {}),
  });

  const handleStartTrial = async () => {
    setBusyPlan('team');
    try {
      const res = await fetch(apiUrl('/api/billing/start-trial'), {
        method: 'POST',
        headers: headers(),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setToast({ kind: 'err', message: data.error || 'Could not start trial.' });
        return;
      }
      setToast({ kind: 'ok', message: '14-day Team trial started (no card required).' });
      setView('settings');
    } catch {
      setToast({ kind: 'err', message: 'Network error starting trial.' });
    } finally {
      setBusyPlan(null);
    }
  };

  const handleCheckout = async (planId: PlanId) => {
    if (planId === 'community') {
      setView('workspace');
      return;
    }
    if (planId === 'enterprise') {
      document.getElementById('enterprise-contact-form')?.scrollIntoView({ behavior: 'smooth' });
      return;
    }
    setBusyPlan(planId);
    try {
      const res = await fetch(apiUrl('/api/billing/checkout'), {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify({ planId, interval, seats: planId === 'team' ? 5 : 1, currency }),
      });
      const data = (await res.json()) as { checkoutUrl?: string; error?: string; appliesNote?: string };
      if (!res.ok) {
        setToast({ kind: 'err', message: data.error || 'Checkout unavailable.' });
        return;
      }
      setToast({ kind: 'ok', message: data.appliesNote || 'Checkout session created.' });
    } catch {
      setToast({ kind: 'err', message: 'Checkout request failed.' });
    } finally {
      setBusyPlan(null);
    }
  };

  const handleSubmitSales = async (e: React.FormEvent) => {
    e.preventDefault();
    setSalesSending(true);
    try {
      const res = await fetch(apiUrl('/api/sales/inquiry'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'ReconFlow' },
        body: JSON.stringify(salesForm),
      });
      if (!res.ok) {
        const d = (await res.json()) as { error?: string };
        setToast({ kind: 'err', message: d.error || 'Please check the form fields.' });
        return;
      }
      setSalesDone(true);
      setSalesForm({ name: '', email: '', company: '', teamSize: '10-50', message: '' });
      setToast({ kind: 'ok', message: 'Enterprise inquiry submitted.' });
    } finally {
      setSalesSending(false);
    }
  };

  return (
    <div className="flex-1 min-h-0 overflow-y-auto px-4 sm:px-6 py-8">
      <div className="max-w-6xl mx-auto space-y-10">
        <header className="text-center space-y-3">
          <div className="inline-flex items-center justify-center gap-1.5 rounded border border-[var(--rf-ok)]/40 bg-[var(--rf-ok)]/10 px-2.5 py-1 text-[10.5px] sm:text-[11px] font-mono text-[var(--rf-ok)] max-w-full">
            <ShieldCheck className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span className="whitespace-nowrap">Community stays free forever</span>
            <span className="hidden sm:inline whitespace-nowrap">(AGPL-3.0-only)</span>
          </div>
          <h1 className="text-[26px] sm:text-[32px] font-semibold tracking-tight text-[var(--rf-fg)]">
            Simple, honest open-core plans
          </h1>
          <p className="text-[14px] text-[var(--rf-mut)] max-w-2xl mx-auto">
            Free for everything one researcher needs. Upgrade when a second person joins, when clients ask who ran what against which target, or when your organization requires SSO and compliance.
          </p>

          <div className="pt-2 flex flex-wrap items-center justify-center gap-3">
            <div className="inline-flex rounded-md border border-[var(--rf-line)] bg-[var(--rf-panel)] p-0.5 text-[12px]" role="group" aria-label="Billing interval">
              {(['monthly', 'annual'] as const).map((i) => (
                <button
                  key={i}
                  type="button"
                  onClick={() => setInterval(i)}
                  className={`px-3 py-1 rounded capitalize transition-colors ${
                    interval === i ? 'bg-[var(--rf-panel2)] text-[var(--rf-fg)] font-medium' : 'text-[var(--rf-mut)] hover:text-[var(--rf-fg)]'
                  }`}
                >
                  {i}
                </button>
              ))}
            </div>
            <div className="inline-flex rounded-md border border-[var(--rf-line)] bg-[var(--rf-panel)] p-0.5 text-[12px] font-mono" role="group" aria-label="Currency">
              {(['USD', 'INR'] as const).map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => setCurrency(c)}
                  className={`px-3 py-1 rounded transition-colors ${
                    currency === c ? 'bg-[var(--rf-panel2)] text-[var(--rf-fg)] font-medium' : 'text-[var(--rf-mut)] hover:text-[var(--rf-fg)]'
                  }`}
                >
                  {c}
                </button>
              ))}
            </div>
          </div>
        </header>

        {/* Plan cards */}
        <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4" aria-label="Plans">
          {PLAN_LIST.map((plan) => (
            <div
              key={plan.id}
              data-testid={`pricing-card-${plan.id}`}
              className={`rounded-lg border p-5 flex flex-col justify-between gap-5 bg-[var(--rf-panel)] ${
                plan.id === 'team' ? 'border-[var(--rf-accent)]/70' : 'border-[var(--rf-line)]'
              }`}
            >
              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-[16px] font-semibold text-[var(--rf-fg)]">{plan.name}</h2>
                  {plan.id === 'team' && (
                    <span className="text-[10px] font-mono uppercase px-1.5 py-0.5 rounded bg-[var(--rf-accent)]/15 text-[var(--rf-accent)] border border-[var(--rf-accent)]/40">
                      14-day trial
                    </span>
                  )}
                </div>
                <p className="text-[12px] text-[var(--rf-mut)] min-h-[34px]">{plan.tagline}</p>
                <div className="pt-1 font-mono text-[22px] font-semibold text-[var(--rf-fg)]">
                  {formatPlanPrice(plan.id, currency, interval)}
                </div>
                <div className="text-[11px] text-[var(--rf-mut)]">
                  {plan.id === 'community' ? 'AGPL-3.0 · Self-host or free tier' : plan.audience}
                </div>
                <ul className="pt-2 space-y-1.5 text-[12px] text-[var(--rf-fg)]">
                  <li className="flex items-center gap-2">
                    <Check className="w-3.5 h-3.5 text-[var(--rf-ok)] shrink-0" aria-hidden="true" />
                    <span>{plan.limits.maxUsers === 1 ? '1 user' : `Up to ${plan.limits.maxUsers} seats`}</span>
                  </li>
                  <li className="flex items-center gap-2">
                    <Check className="w-3.5 h-3.5 text-[var(--rf-ok)] shrink-0" aria-hidden="true" />
                    <span>{plan.limits.storageGb} GB Explorer storage</span>
                  </li>
                  <li className="flex items-center gap-2">
                    <Check className="w-3.5 h-3.5 text-[var(--rf-ok)] shrink-0" aria-hidden="true" />
                    <span>{plan.limits.auditRetentionDays}-day audit log view</span>
                  </li>
                  <li className="flex items-center gap-2">
                    <Check className="w-3.5 h-3.5 text-[var(--rf-ok)] shrink-0" aria-hidden="true" />
                    <span>{plan.supportTier}</span>
                  </li>
                </ul>
              </div>

              <div className="space-y-2">
                {plan.id === 'team' ? (
                  <>
                    <button
                      type="button"
                      disabled={busyPlan === 'team'}
                      onClick={() => void handleStartTrial()}
                      data-testid="pricing-start-team-trial"
                      className="w-full py-2 rounded-md bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[12.5px] font-medium hover:brightness-105 disabled:opacity-50 inline-flex items-center justify-center gap-1.5"
                    >
                      <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
                      {busyPlan === 'team' ? 'Starting…' : 'Start 14-day trial'}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleCheckout('team')}
                      className="w-full py-1.5 rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[12px] text-[var(--rf-fg)] hover:border-[var(--rf-accent)]"
                    >
                      Configure plan
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    disabled={busyPlan === plan.id}
                    onClick={() => void handleCheckout(plan.id)}
                    className="w-full py-2 rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[12.5px] font-medium text-[var(--rf-fg)] hover:border-[var(--rf-accent)] disabled:opacity-50"
                  >
                    {plan.id === 'community' ? 'Open workspace' : plan.id === 'enterprise' ? 'Contact sales' : 'Select Pro'}
                  </button>
                )}
              </div>
            </div>
          ))}
        </section>

        {/* Feature Comparison Matrix */}
        <section className="rounded-lg border border-[var(--rf-line)] bg-[var(--rf-panel)] overflow-hidden">
          <div className="px-5 py-4 border-b border-[var(--rf-line)]">
            <h2 className="text-[15px] font-semibold text-[var(--rf-fg)]">Full capability matrix</h2>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-[12px]">
              <thead>
                <tr className="border-b border-[var(--rf-line)] bg-[var(--rf-bg)] text-[var(--rf-mut)] font-mono text-[11px]">
                  <th className="py-2.5 px-4">Capability</th>
                  {PLAN_LIST.map((p) => (
                    <th key={p.id} className="py-2.5 px-3 text-center">{p.name}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {FEATURE_KEYS.map((key) => {
                  const meta = FEATURE_DESCRIPTIONS[key];
                  return (
                    <tr key={key} className="border-b border-[var(--rf-line)]/60">
                      <td className="py-2 px-4 text-[var(--rf-fg)]">
                        <div className="font-medium">{meta.title}</div>
                        <div className="text-[11px] text-[var(--rf-mut)]">{meta.summary}</div>
                      </td>
                      {PLAN_LIST.map((p) => (
                        <td key={p.id} className="py-2 px-3 text-center">
                          {p.features[key] ? (
                            <Check className="w-4 h-4 text-[var(--rf-ok)] mx-auto" aria-label="Included" />
                          ) : (
                            <Minus className="w-3.5 h-3.5 text-[var(--rf-mut)]/50 mx-auto" aria-label="Not included" />
                          )}
                        </td>
                      ))}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>

        {/* FAQ */}
        <section className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {FAQS.map((item) => (
            <div key={item.q} className="rounded-lg border border-[var(--rf-line)] bg-[var(--rf-panel)] p-4 space-y-1.5">
              <h3 className="text-[13.5px] font-semibold text-[var(--rf-fg)]">{item.q}</h3>
              <p className="text-[12.5px] text-[var(--rf-mut)] leading-relaxed">{item.a}</p>
            </div>
          ))}
        </section>

        {/* Enterprise Contact Sales Form */}
        <section id="enterprise-contact-form" className="rounded-lg border border-[var(--rf-line)] bg-[var(--rf-panel)] p-5 space-y-4">
          <div>
            <h2 className="text-[16px] font-semibold text-[var(--rf-fg)]">Contact sales (Enterprise &amp; bank transfer)</h2>
            <p className="text-[12.5px] text-[var(--rf-mut)] mt-0.5">
              Need SSO/SCIM, BYOK, tamper-evident SIEM streaming, air-gapped licenses, or invoice/wire payment? Send a note below.
            </p>
          </div>
          {salesDone ? (
            <div className="rounded-md border border-[var(--rf-ok)]/40 bg-[var(--rf-ok)]/10 p-3 text-[12.5px] text-[var(--rf-ok)]">
              Thanks — your Enterprise inquiry has been recorded. We will follow up by email.
            </div>
          ) : (
            <form onSubmit={(e) => void handleSubmitSales(e)} className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-[12px]">
              <label className="space-y-1 text-[var(--rf-mut)]">
                Name
                <input
                  required
                  value={salesForm.name}
                  onChange={(e) => setSalesForm((s) => ({ ...s, name: e.target.value }))}
                  className="w-full rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] px-2.5 py-2 text-[var(--rf-fg)]"
                />
              </label>
              <label className="space-y-1 text-[var(--rf-mut)]">
                Work email
                <input
                  required
                  type="email"
                  value={salesForm.email}
                  onChange={(e) => setSalesForm((s) => ({ ...s, email: e.target.value }))}
                  className="w-full rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] px-2.5 py-2 text-[var(--rf-fg)]"
                />
              </label>
              <label className="space-y-1 text-[var(--rf-mut)]">
                Company
                <input
                  required
                  value={salesForm.company}
                  onChange={(e) => setSalesForm((s) => ({ ...s, company: e.target.value }))}
                  className="w-full rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] px-2.5 py-2 text-[var(--rf-fg)]"
                />
              </label>
              <label className="space-y-1 text-[var(--rf-mut)]">
                Team size
                <select
                  value={salesForm.teamSize}
                  onChange={(e) => setSalesForm((s) => ({ ...s, teamSize: e.target.value }))}
                  className="w-full rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] px-2.5 py-2 text-[var(--rf-fg)]"
                >
                  <option value="2-10">2–10</option>
                  <option value="10-50">10–50</option>
                  <option value="50-200">50–200</option>
                  <option value="200+">200+</option>
                </select>
              </label>
              <label className="sm:col-span-2 space-y-1 text-[var(--rf-mut)]">
                Requirements
                <textarea
                  required
                  rows={3}
                  value={salesForm.message}
                  onChange={(e) => setSalesForm((s) => ({ ...s, message: e.target.value }))}
                  placeholder="Tell us about your team, deployment mode, and compliance needs."
                  className="w-full rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] px-2.5 py-2 text-[var(--rf-fg)]"
                />
              </label>
              <div className="sm:col-span-2 flex justify-end">
                <button
                  type="submit"
                  disabled={salesSending}
                  className="px-4 py-2 rounded-md bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[12.5px] font-medium hover:brightness-105 disabled:opacity-50"
                >
                  {salesSending ? 'Sending…' : 'Send inquiry'}
                </button>
              </div>
            </form>
          )}
        </section>
      </div>
    </div>
  );
}
