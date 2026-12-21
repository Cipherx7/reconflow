// SPDX-License-Identifier: AGPL-3.0-only
import { useState, type FormEvent } from 'react';
import { CATALOG, LINKS, PRICING_FAQ } from '../content';

type Currency = 'USD' | 'INR';
type Interval = 'monthly' | 'annual';

function formatPrice(
  plan: (typeof CATALOG.plans)[number],
  currency: Currency,
  interval: Interval,
): string {
  if (plan.contactSales) return 'Contact us';
  const amount = plan.prices[currency][interval];
  if (amount === null) return 'Coming soon';
  if (amount === 0) return currency === 'INR' ? '₹0' : '$0';
  return new Intl.NumberFormat(currency === 'INR' ? 'en-IN' : 'en-US', {
    style: 'currency',
    currency,
    maximumFractionDigits: 0,
  }).format(amount);
}

const MATRIX_FEATURES = [
  'workflow_builder',
  'byos_agent_toolbox',
  'reports_text_export',
  'continuous_monitoring',
  'reports_branded_pdf',
  'roles_and_shared_workspaces',
  'engagement_workspaces',
  'approval_before_active',
  'audit_log_export',
  'audit_log_tamper_evident',
  'sso_saml_oidc',
  'scim_provisioning',
  'ha_multi_worker_airgap',
] as const;

export function PricingSection({ fullPage = false }: { fullPage?: boolean }) {
  const [currency, setCurrency] = useState<Currency>('USD');
  const [interval, setInterval] = useState<Interval>('monthly');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [company, setCompany] = useState('');
  const [teamSize, setTeamSize] = useState('10–25');
  const [message, setMessage] = useState('');
  const [submitState, setSubmitState] = useState<'idle' | 'submitting' | 'ok' | 'error'>('idle');
  const [submitFeedback, setSubmitFeedback] = useState('');

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !email.trim() || !company.trim() || !message.trim()) {
      setSubmitState('error');
      setSubmitFeedback('Please fill in all fields with a valid work email.');
      return;
    }
    setSubmitState('submitting');
    setSubmitFeedback('');
    try {
      const res = await fetch(LINKS.contactEndpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'ReconFlow',
        },
        body: JSON.stringify({
          name: name.trim(),
          email: email.trim(),
          company: company.trim(),
          teamSize,
          message: message.trim(),
        }),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        setSubmitState('error');
        setSubmitFeedback(err.error || 'Could not send inquiry right now. Please try again later.');
        return;
      }
      setSubmitState('ok');
      setSubmitFeedback('Inquiry received. We will reply with licensing and deployment details.');
      setName('');
      setEmail('');
      setCompany('');
      setMessage('');
    } catch {
      setSubmitState('error');
      setSubmitFeedback(
        'Contact endpoint is not connected in this static preview. Configure VITE_CONTACT_ENDPOINT before launch.',
      );
    }
  };

  return (
    <section id="pricing" aria-label="Plans and pricing" className="chapter-section">
      <div className="chapter-container chapter-band">
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'flex-end',
            justifyContent: 'space-between',
            gap: '20px',
            marginBottom: '28px',
          }}
        >
          <div style={{ maxWidth: '680px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
            <p className="chapter-kicker">Pricing · plans.config.ts</p>
            {fullPage ? (
              <h1 className="display-xl">Community stays free. Pay only when your team needs it.</h1>
            ) : (
              <h2 className="display-lg">Community stays free. Pay only when your team needs it.</h2>
            )}
            <p className="lead">
              Generated directly from <code className="mono">packages/entitlements/plans.config.ts</code>. Unannounced paid prices render honestly as Coming soon — never placeholder numbers.
            </p>
          </div>

          {/* Currency & Interval Controls */}
          <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
            <div className="segmented-control" role="group" aria-label="Currency">
              {(['USD', 'INR'] as const).map((c) => (
                <button
                  key={c}
                  type="button"
                  aria-pressed={currency === c}
                  onClick={() => setCurrency(c)}
                  className={`mono segmented-btn ${currency === c ? 'segmented-btn--active' : ''}`}
                >
                  {c}
                </button>
              ))}
            </div>
            <div className="segmented-control" role="group" aria-label="Billing interval">
              {(['monthly', 'annual'] as const).map((i) => (
                <button
                  key={i}
                  type="button"
                  aria-pressed={interval === i}
                  onClick={() => setInterval(i)}
                  className={`mono segmented-btn ${interval === i ? 'segmented-btn--active' : ''}`}
                >
                  {i}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* 4 Plan Cards */}
        <div className="pricing-grid">
          {CATALOG.plans.map((plan) => {
            const priceLabel = formatPrice(plan, currency, interval);
            return (
              <article
                key={plan.id}
                data-testid={`landing-plan-${plan.id}`}
                className={`pricing-card ${plan.id === 'team' ? 'pricing-card--featured' : ''}`}
              >
                <div className="mono" style={{ fontSize: '0.72rem', color: 'var(--muted)' }}>
                  {plan.editionLabel}
                </div>
                <h3 className="display-md" style={{ marginTop: '4px' }}>
                  {plan.name}
                </h3>
                <div
                  className="mono"
                  style={{
                    fontSize: '1.5rem',
                    fontWeight: 600,
                    color: 'var(--text)',
                    margin: '12px 0 6px 0',
                  }}
                >
                  {priceLabel}
                </div>
                <div className="mono" style={{ fontSize: '0.74rem', color: 'var(--muted)', marginBottom: '12px' }}>
                  {plan.id === 'community' ? 'Forever · AGPL-3.0-only' : `${interval} · ${plan.supportTier}`}
                </div>
                <p className="body-copy" style={{ fontSize: '0.86rem', marginBottom: '16px' }}>
                  {plan.tagline}
                </p>

                <ul className="plan-limits-list mono">
                  <li>{plan.limits.maxUsers} user{plan.limits.maxUsers === 1 ? '' : 's'}</li>
                  <li>{plan.limits.maxWorkflows} workflows</li>
                  <li>{plan.limits.maxRunsPerMonth.toLocaleString()} runs / mo</li>
                  <li>{plan.limits.runRetentionDays}d run retention</li>
                  <li>{plan.limits.storageGb} GB Explorer storage</li>
                </ul>

                <div style={{ marginTop: 'auto', paddingTop: '16px' }}>
                  {plan.id === 'community' ? (
                    <a
                      href={LINKS.appUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="btn btn-primary btn-sm"
                      style={{ width: '100%' }}
                    >
                      Open ReconFlow
                    </a>
                  ) : plan.contactSales ? (
                    <a href="#enterprise-contact" className="btn btn-sm" style={{ width: '100%' }}>
                      Contact sales
                    </a>
                  ) : (
                    <a href="#enterprise-contact" className="btn btn-sm" style={{ width: '100%' }}>
                      Join waitlist / request license
                    </a>
                  )}
                </div>
              </article>
            );
          })}
        </div>

        {/* Comparison Matrix */}
        <div style={{ marginTop: '36px' }}>
          <h3 className="display-md" style={{ fontSize: '1.2rem', marginBottom: '12px' }}>
            Edition comparison
          </h3>
          <div
            style={{
              border: '1px solid var(--line)',
              borderRadius: 'var(--radius-lg)',
              background: 'var(--panel)',
              overflow: 'hidden',
            }}
          >
            <div className="rf-table-wrap">
              <table className="rf-table">
                <thead>
                  <tr>
                    <th>Capability</th>
                    {CATALOG.plans.map((p) => (
                      <th key={p.id} style={{ textAlign: 'center' }}>{p.name}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {MATRIX_FEATURES.map((key) => (
                    <tr key={key}>
                      <td>
                        <div style={{ fontWeight: 500, color: 'var(--text)' }}>
                          {CATALOG.featureDescriptions[key].title}
                        </div>
                        <div style={{ fontSize: '0.78rem', color: 'var(--muted)' }}>
                          {CATALOG.featureDescriptions[key].summary}
                        </div>
                      </td>
                      {CATALOG.plans.map((p) => (
                        <td
                          key={p.id}
                          className="mono"
                          style={{
                            textAlign: 'center',
                            color: p.features[key] ? 'var(--ok)' : 'var(--muted)',
                          }}
                        >
                          {p.features[key] ? 'Yes' : '—'}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
          {!fullPage && (
            <div style={{ marginTop: '14px' }}>
              <a href="/pricing" className="mono" style={{ fontSize: '0.84rem' }}>
                Open full pricing page →
              </a>
            </div>
          )}
        </div>

        {/* FAQ + Enterprise Contact Form */}
        <div className="pricing-bottom-grid" style={{ marginTop: '48px' }}>
          <div>
            <h3 className="display-md" style={{ fontSize: '1.25rem', marginBottom: '16px' }}>
              Frequently asked questions
            </h3>
            <div style={{ borderTop: '1px solid var(--line)' }}>
              {PRICING_FAQ.map((item) => (
                <details
                  key={item.q}
                  style={{
                    borderBottom: '1px solid var(--line)',
                    padding: '14px 0',
                  }}
                >
                  <summary style={{ cursor: 'pointer', fontWeight: 600, color: 'var(--text)', fontSize: '0.95rem' }}>
                    {item.q}
                  </summary>
                  <p className="body-copy" style={{ marginTop: '8px', fontSize: '0.88rem' }}>
                    {item.a}
                  </p>
                </details>
              ))}
            </div>
          </div>

          <div
            id="enterprise-contact"
            style={{
              padding: '24px',
              borderRadius: 'var(--radius-lg)',
              border: '1px solid var(--line)',
              background: 'var(--panel)',
            }}
          >
            <h3 className="display-md" style={{ fontSize: '1.2rem', marginBottom: '6px' }}>
              Enterprise &amp; licensing inquiry
            </h3>
            <p className="body-copy" style={{ fontSize: '0.86rem', marginBottom: '16px' }}>
              Self-hosted offline Ed25519 keys, air-gapped deployment, or commercial licenses.
            </p>
            <form onSubmit={(e) => void handleSubmit(e)} className="contact-form">
              <label className="form-field">
                <span>Name</span>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Alex Rivera"
                />
              </label>
              <label className="form-field">
                <span>Work email</span>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="alex@company.com"
                />
              </label>
              <label className="form-field">
                <span>Company</span>
                <input
                  type="text"
                  required
                  value={company}
                  onChange={(e) => setCompany(e.target.value)}
                  placeholder="Acme Security"
                />
              </label>
              <label className="form-field">
                <span>Team size</span>
                <select value={teamSize} onChange={(e) => setTeamSize(e.target.value)}>
                  <option value="1">Just me</option>
                  <option value="2–9">2–9</option>
                  <option value="10–25">10–25</option>
                  <option value="26–100">26–100</option>
                  <option value="100+">100+</option>
                </select>
              </label>
              <label className="form-field">
                <span>Message</span>
                <textarea
                  required
                  rows={3}
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                  placeholder="Tell us about your self-hosted setup, seats, or compliance requirements."
                />
              </label>
              <button
                type="submit"
                disabled={submitState === 'submitting'}
                className="btn btn-primary btn-sm"
                style={{ width: '100%' }}
              >
                {submitState === 'submitting' ? 'Sending…' : 'Send inquiry'}
              </button>
              {submitFeedback && (
                <p
                  role="status"
                  className="mono"
                  style={{
                    margin: 0,
                    fontSize: '0.78rem',
                    color: submitState === 'ok' ? 'var(--ok)' : 'var(--warn)',
                  }}
                >
                  {submitFeedback}
                </p>
              )}
            </form>
          </div>
        </div>
      </div>
    </section>
  );
}
