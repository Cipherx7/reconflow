// SPDX-License-Identifier: AGPL-3.0-only
import { CLOSE, LINKS } from '../content';
import { CopyBlock } from '../components/CopyBlock';

const SUMMARY_CHAIN = ['Trigger', 'Target', 'subfinder', 'httpx', 'Filter', 'nuclei', 'Explorer'] as const;

export function CloseScene() {
  return (
    <section id="close" aria-label="Start using ReconFlow" className="chapter-section">
      <div className="chapter-container chapter-band">
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: '24px',
            maxWidth: '880px',
          }}
        >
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

          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '12px' }}>
            <a href={LINKS.appUrl} target="_blank" rel="noopener noreferrer" className="btn btn-primary">
              {CLOSE.primaryCta}
            </a>
            <a href={LINKS.repoUrl} target="_blank" rel="noopener noreferrer" className="btn">
              {CLOSE.secondaryCta}
            </a>
          </div>

          <div style={{ marginTop: '8px', maxWidth: '720px', display: 'flex', flexDirection: 'column', gap: '14px' }}>
            <h3 className="display-md" style={{ fontSize: '1.08rem', margin: 0 }}>
              {CLOSE.secondaryLabel}
            </h3>
            <CopyBlock
              label="Standard stack (PostgreSQL + ReconFlow)"
              code={CLOSE.selfHostCommands}
              copyLabel="Copy commands"
            />
            <CopyBlock
              label="Optional Kali toolbox companion (self-host only)"
              code={CLOSE.toolboxCommands}
              copyLabel="Copy command"
            />
          </div>
        </div>
      </div>
    </section>
  );
}
