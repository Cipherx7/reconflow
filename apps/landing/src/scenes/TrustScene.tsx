// SPDX-License-Identifier: AGPL-3.0-only
import { LINKS, TRUST } from '../content';

export function TrustScene() {
  return (
    <section id="trust" aria-label="Safety by design" className="chapter-section">
      <div className="chapter-container chapter-band">
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))',
            gap: '40px',
            alignItems: 'start',
          }}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: '16px', maxWidth: '460px' }}>
            <p className="chapter-kicker">{TRUST.kicker}</p>
            <h2 className="display-lg">{TRUST.heading}</h2>
            <p className="lead">{TRUST.body}</p>

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '12px', marginTop: '8px', alignItems: 'center' }}>
              <a
                href={LINKS.acceptableUseUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="mono"
                style={{ fontSize: '0.82rem' }}
              >
                ACCEPTABLE_USE.md
              </a>
              <span aria-hidden="true" style={{ color: 'var(--muted)' }}>
                ·
              </span>
              <a
                href={LINKS.securityUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="mono"
                style={{ fontSize: '0.82rem' }}
              >
                SECURITY.md
              </a>
              <span aria-hidden="true" style={{ color: 'var(--muted)' }}>
                ·
              </span>
              <a
                href={LINKS.privacyUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="mono"
                style={{ fontSize: '0.82rem' }}
              >
                PRIVACY.md
              </a>
            </div>
          </div>

          <ol
            style={{
              margin: 0,
              padding: 0,
              listStyle: 'none',
              display: 'flex',
              flexDirection: 'column',
              borderTop: '1px solid var(--line)',
            }}
          >
            {TRUST.statements.map((item, idx) => (
              <li
                key={item.label}
                style={{
                  padding: '18px 0',
                  borderBottom: '1px solid var(--line)',
                  display: 'grid',
                  gridTemplateColumns: '32px 1fr',
                  gap: '12px',
                  alignItems: 'baseline',
                }}
              >
                <span className="mono" style={{ fontSize: '0.74rem', color: 'var(--muted)' }}>
                  0{idx + 1}
                </span>
                <div>
                  <h3
                    style={{
                      fontFamily: 'var(--font-display)',
                      fontSize: '1.05rem',
                      fontWeight: 600,
                      color: 'var(--text)',
                      margin: '0 0 4px 0',
                    }}
                  >
                    {item.label}
                  </h3>
                  <p style={{ margin: 0, fontSize: '0.9rem', color: 'var(--muted)', lineHeight: 1.6 }}>
                    {item.text}
                  </p>
                </div>
              </li>
            ))}
          </ol>
        </div>

        <p className="open-question">{TRUST.openQuestion}</p>
      </div>
    </section>
  );
}
