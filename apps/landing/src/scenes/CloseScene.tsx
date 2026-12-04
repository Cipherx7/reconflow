import { CLOSE, COLD_OPEN, LINKS } from '../content';
import { CopyBlock } from '../components/CopyBlock';

const SUMMARY_CHAIN = ['Target', 'subfinder', 'httpx', 'Filter', 'nuclei', 'Inventory table'] as const;

export function CloseScene() {
  return (
    <section id="close" aria-label="Chapter 12: Start using ReconFlow" className="chapter-section">
      <div className="chapter-container chapter-band">
        {/* Callback to the opening blinking cursor, now above the complete graph */}
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: '24px',
            maxWidth: '880px',
          }}
        >
          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '10px',
              padding: '8px 14px',
              borderRadius: 'var(--radius-sm)',
              border: '1px solid var(--line)',
              background: 'var(--panel)',
              width: 'fit-content',
            }}
          >
            <span className="mono" style={{ fontSize: '0.74rem', color: 'var(--muted)' }}>
              target
            </span>
            <span className="mono" style={{ fontSize: '0.92rem', color: 'var(--text)' }}>
              {COLD_OPEN.domain}
              <span className="rf-cursor" aria-hidden="true" />
            </span>
          </div>

          <div
            aria-label="Complete workflow graph overview"
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              gap: '8px',
            }}
          >
            {SUMMARY_CHAIN.map((step, idx) => (
              <div key={step} style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
                <span
                  className="mono"
                  style={{
                    fontSize: '0.78rem',
                    padding: '6px 10px',
                    borderRadius: 'var(--radius-sm)',
                    border: `1px solid ${step === 'nuclei' ? 'var(--warn)' : 'var(--line-strong)'}`,
                    background: step === 'nuclei' ? 'var(--warn-soft)' : 'var(--panel)',
                    color: step === 'nuclei' ? 'var(--warn)' : 'var(--text)',
                  }}
                >
                  {step}
                </span>
                {idx < SUMMARY_CHAIN.length - 1 && (
                  <span aria-hidden="true" className="mono" style={{ color: 'var(--accent)' }}>
                    →
                  </span>
                )}
              </div>
            ))}
          </div>

          <div>
            <p className="chapter-kicker">{CLOSE.kicker}</p>
            <h2 className="display-xl" style={{ maxWidth: '20ch' }}>
              {CLOSE.heading}
            </h2>
          </div>

          <p className="lead">{CLOSE.body}</p>

          {/* Primary + Tertiary CTAs */}
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '12px' }}>
            <a
              href={LINKS.appUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="btn btn-primary"
            >
              {CLOSE.primaryCta}
            </a>
            <a
              href={LINKS.repoUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="btn"
            >
              {CLOSE.tertiaryCta}
            </a>
          </div>

          {/* Secondary: Self-host in three commands */}
          <div style={{ marginTop: '8px', maxWidth: '640px' }}>
            <h3 className="display-md" style={{ fontSize: '1.08rem', marginBottom: '10px' }}>
              {CLOSE.secondaryLabel}
            </h3>
            <CopyBlock
              label="Docker Compose (SQLite, no cloud account needed)"
              code={CLOSE.selfHostCommands}
              copyLabel="Copy commands"
            />
          </div>
        </div>
      </div>
    </section>
  );
}
