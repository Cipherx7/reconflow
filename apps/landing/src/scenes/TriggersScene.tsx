// SPDX-License-Identifier: AGPL-3.0-only
import { TRIGGERS_COPY } from '../content';

export function TriggersScene() {
  return (
    <section id="triggers" aria-label="Triggers and automation" className="chapter-section">
      <div className="chapter-container chapter-band">
        <div style={{ maxWidth: '720px', marginBottom: '28px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
          <p className="chapter-kicker">{TRIGGERS_COPY.kicker}</p>
          <h2 className="display-lg">{TRIGGERS_COPY.heading}</h2>
          <p className="lead">{TRIGGERS_COPY.body}</p>
        </div>

        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))',
            gap: '16px',
          }}
        >
          {TRIGGERS_COPY.items.map((item) => {
            const isSoon = item.status === 'Coming soon';
            return (
              <article
                key={item.id}
                style={{
                  padding: '20px',
                  borderRadius: 'var(--radius-md)',
                  border: `1px ${isSoon ? 'dashed' : 'solid'} var(--line)`,
                  background: isSoon ? 'var(--panel2)' : 'var(--panel)',
                }}
              >
                <div
                  className="mono"
                  style={{
                    fontSize: '0.72rem',
                    color: isSoon ? 'var(--muted)' : 'var(--ok)',
                    marginBottom: '6px',
                  }}
                >
                  {item.status}
                </div>
                <h3 className="display-md" style={{ fontSize: '1.08rem', marginBottom: '8px' }}>
                  {item.name}
                </h3>
                <p className="body-copy" style={{ fontSize: '0.86rem' }}>
                  {item.detail}
                </p>
              </article>
            );
          })}
        </div>

        <p className="open-question">{TRIGGERS_COPY.openQuestion}</p>
      </div>
    </section>
  );
}
