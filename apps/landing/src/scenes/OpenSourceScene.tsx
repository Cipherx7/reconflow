// SPDX-License-Identifier: AGPL-3.0-only
import { LINKS, OPEN_SOURCE } from '../content';

export function OpenSourceScene() {
  return (
    <section id="open-source" aria-label="Open source and license" className="chapter-section">
      <div className="chapter-container chapter-band">
        <div style={{ maxWidth: '720px', marginBottom: '28px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
          <p className="chapter-kicker">{OPEN_SOURCE.kicker}</p>
          <h2 className="display-lg">{OPEN_SOURCE.heading}</h2>
          <p className="lead">{OPEN_SOURCE.body}</p>
        </div>

        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(290px, 1fr))',
            gap: '16px',
            marginBottom: '28px',
          }}
        >
          {OPEN_SOURCE.cards.map((card) => (
            <article
              key={card.title}
              style={{
                padding: '22px',
                borderRadius: 'var(--radius-md)',
                border: '1px solid var(--line)',
                background: 'var(--panel)',
              }}
            >
              <div className="mono" style={{ fontSize: '0.72rem', color: 'var(--accent)', marginBottom: '6px' }}>
                {card.meta}
              </div>
              <h3 className="display-md" style={{ fontSize: '1.15rem', marginBottom: '8px' }}>
                {card.title}
              </h3>
              <p className="body-copy" style={{ fontSize: '0.88rem' }}>
                {card.summary}
              </p>
            </article>
          ))}
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '14px', alignItems: 'center', marginBottom: '36px' }}>
          <a href={LINKS.repoUrl} target="_blank" rel="noopener noreferrer" className="mono" style={{ fontSize: '0.84rem' }}>
            GitHub
          </a>
          <span aria-hidden="true" style={{ color: 'var(--muted)' }}>·</span>
          <a href={LINKS.docsUrl} target="_blank" rel="noopener noreferrer" className="mono" style={{ fontSize: '0.84rem' }}>
            Docs
          </a>
          <span aria-hidden="true" style={{ color: 'var(--muted)' }}>·</span>
          <a href={LINKS.licensingGuideUrl} target="_blank" rel="noopener noreferrer" className="mono" style={{ fontSize: '0.84rem' }}>
            LICENSING.md
          </a>
          <span aria-hidden="true" style={{ color: 'var(--muted)' }}>·</span>
          <a href={LINKS.contributingUrl} target="_blank" rel="noopener noreferrer" className="mono" style={{ fontSize: '0.84rem' }}>
            CONTRIBUTING.md
          </a>
          <span aria-hidden="true" style={{ color: 'var(--muted)' }}>·</span>
          <a href={LINKS.roadmapUrl} target="_blank" rel="noopener noreferrer" className="mono" style={{ fontSize: '0.84rem' }}>
            Roadmap
          </a>
          <span aria-hidden="true" style={{ color: 'var(--muted)' }}>·</span>
          <a href="/credits" className="mono" style={{ fontSize: '0.84rem' }}>
            Open-source credits
          </a>
        </div>

        {/* Honest Roadmap — Planned / Coming soon only (shipped items removed!) */}
        <div>
          <h3 className="display-md" style={{ fontSize: '1.15rem', marginBottom: '12px' }}>
            Planned &amp; coming soon
          </h3>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))',
              gap: '12px',
            }}
          >
            {OPEN_SOURCE.roadmapPlanned.map((item) => (
              <div
                key={item.title}
                style={{
                  padding: '14px 16px',
                  borderRadius: 'var(--radius-md)',
                  border: '1px dashed var(--line-strong)',
                  background: 'var(--panel2)',
                }}
              >
                <div className="mono" style={{ fontSize: '0.7rem', color: 'var(--muted)', marginBottom: '4px' }}>
                  {item.status}
                </div>
                <div style={{ fontWeight: 600, fontSize: '0.92rem', color: 'var(--text)', marginBottom: '4px' }}>
                  {item.title}
                </div>
                <div style={{ fontSize: '0.82rem', color: 'var(--muted)' }}>{item.summary}</div>
              </div>
            ))}
          </div>
        </div>

        <p className="open-question">{OPEN_SOURCE.openQuestion}</p>
      </div>
    </section>
  );
}
