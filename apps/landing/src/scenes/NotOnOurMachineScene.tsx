// SPDX-License-Identifier: AGPL-3.0-only
import { useState } from 'react';
import { REMOTE_CHAPTER } from '../content';
import { CopyBlock } from '../components/CopyBlock';

export interface NotOnOurMachineSceneProps {
  readonly progress?: number;
}

export function NotOnOurMachineScene(_props: NotOnOurMachineSceneProps) {
  const [activeModeId, setActiveModeId] = useState<string>('agent');
  const activeMode = REMOTE_CHAPTER.modes.find((m) => m.id === activeModeId) ?? REMOTE_CHAPTER.modes[0]!;

  return (
    <section id="not-on-our-machine" aria-label="Your infrastructure" className="chapter-section">
      <div className="chapter-container chapter-band">
        <div style={{ maxWidth: '720px', marginBottom: '28px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
          <p className="chapter-kicker">{REMOTE_CHAPTER.kicker}</p>
          <h2 className="display-lg">{REMOTE_CHAPTER.heading}</h2>
          <p className="lead">{REMOTE_CHAPTER.body}</p>
        </div>

        <div className="infra-modes-grid">
          {REMOTE_CHAPTER.modes.map((mode) => {
            const selected = mode.id === activeMode.id;
            return (
              <button
                key={mode.id}
                type="button"
                onClick={() => setActiveModeId(mode.id)}
                className={`infra-mode-card ${selected ? 'infra-mode-card--active' : ''}`}
                aria-pressed={selected}
              >
                <div className="mono infra-mode-meta">{mode.label}</div>
                <div className="display-md" style={{ fontSize: '1.12rem', marginBottom: '8px' }}>
                  {mode.title}
                </div>
                <p className="body-copy" style={{ fontSize: '0.88rem' }}>
                  {mode.summary}
                </p>
              </button>
            );
          })}
        </div>

        <div style={{ marginTop: '20px', maxWidth: '820px', display: 'flex', flexDirection: 'column', gap: '14px' }}>
          <CopyBlock label={`${activeMode.title} · setup command`} code={activeMode.command} />
          <p className="mono" style={{ margin: 0, fontSize: '0.78rem', color: 'var(--muted)' }}>
            {REMOTE_CHAPTER.normalInstallNote}
          </p>

          <details
            style={{
              border: '1px solid var(--line)',
              borderRadius: 'var(--radius-md)',
              background: 'var(--panel)',
              padding: '12px 16px',
            }}
          >
            <summary
              style={{
                cursor: 'pointer',
                fontWeight: 500,
                color: 'var(--accent)',
                fontSize: '0.9rem',
              }}
            >
              {REMOTE_CHAPTER.safetyLinkLabel}
            </summary>
            <ul
              style={{
                margin: '12px 0 0 0',
                paddingLeft: '18px',
                display: 'flex',
                flexDirection: 'column',
                gap: '8px',
                fontSize: '0.87rem',
                color: 'var(--muted)',
                lineHeight: 1.55,
              }}
            >
              {REMOTE_CHAPTER.safetySummary.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </details>
        </div>

        <p className="open-question">{REMOTE_CHAPTER.openQuestion}</p>
      </div>
    </section>
  );
}
