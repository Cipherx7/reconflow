// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useState } from 'react';
import { CATALOG, LINKS, NINE_STAGES, TEMPLATES_COPY } from '../content';
import { RiskSymbol } from '../components/RiskSymbol';

type GeneratedTemplate = (typeof CATALOG.templates)[number];

function MiniCanvasPreview({ template }: { template: GeneratedTemplate }) {
  const nodes = template.nodes;
  const edges = template.edges;

  const xs = nodes.map((n) => n.position.x);
  const ys = nodes.map((n) => n.position.y);
  const minX = Math.min(...xs, 0) - 30;
  const minY = Math.min(...ys, 0) - 24;
  const maxX = Math.max(...xs, 400) + 180;
  const maxY = Math.max(...ys, 200) + 84;
  const width = Math.max(400, maxX - minX);
  const height = Math.max(220, maxY - minY);

  const nodeById = new Map(nodes.map((n) => [n.id, n]));

  return (
    <svg
      viewBox={`${minX} ${minY} ${width} ${height}`}
      role="img"
      aria-label={`Read-only preview graph for ${template.name}`}
      style={{
        width: '100%',
        height: '320px',
        backgroundColor: 'var(--bg)',
        backgroundImage: 'radial-gradient(circle, var(--dot) 1.2px, transparent 1.2px)',
        backgroundSize: '18px 18px',
        borderRadius: 'var(--radius-md)',
        border: '1px solid var(--line)',
      }}
    >
      {edges.map((e) => {
        const src = nodeById.get(e.source);
        const dst = nodeById.get(e.target);
        if (!src || !dst) return null;
        const x1 = src.position.x + 148;
        const y1 = src.position.y + 28;
        const x2 = dst.position.x;
        const y2 = dst.position.y + 28;
        const midX = (x1 + x2) / 2;
        return (
          <path
            key={e.id}
            d={`M ${x1} ${y1} C ${midX} ${y1}, ${midX} ${y2}, ${x2} ${y2}`}
            fill="none"
            stroke="var(--accent)"
            strokeWidth="2"
            opacity="0.72"
          />
        );
      })}
      {nodes.map((n) => (
        <g key={n.id} transform={`translate(${n.position.x}, ${n.position.y})`}>
          <rect
            width="148"
            height="56"
            rx="7"
            fill="var(--panel)"
            stroke="var(--line-strong)"
            strokeWidth="1.5"
          />
          <text
            x="10"
            y="22"
            fill="var(--text)"
            fontSize="12"
            fontWeight="600"
            fontFamily="var(--font-mono)"
          >
            {n.label.slice(0, 18)}
          </text>
          <text
            x="10"
            y="40"
            fill="var(--muted)"
            fontSize="10"
            fontFamily="var(--font-mono)"
          >
            {n.type}
          </text>
        </g>
      ))}
    </svg>
  );
}

export function TemplatesScene() {
  const [selected, setSelected] = useState<GeneratedTemplate | null>(null);

  useEffect(() => {
    if (!selected) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSelected(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selected]);

  return (
    <section id="templates" aria-label="Built-in workflow templates" className="chapter-section">
      <div className="chapter-container chapter-band">
        <div style={{ maxWidth: '720px', marginBottom: '28px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
          <p className="chapter-kicker">{TEMPLATES_COPY.kicker}</p>
          <h2 className="display-lg">{TEMPLATES_COPY.heading}</h2>
          <p className="lead">{TEMPLATES_COPY.body}</p>
        </div>

        {/* 10 real templates grid */}
        <div className="templates-grid">
          {CATALOG.templates.map((tpl) => (
            <button
              key={tpl.id}
              type="button"
              onClick={() => setSelected(tpl)}
              className="template-card"
              data-testid={`template-card-${tpl.id}`}
            >
              <div className="mono template-card-meta">
                <span>{tpl.category}</span>
                <span aria-hidden="true">·</span>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
                  <RiskSymbol risk={tpl.riskLevel} size={8} />
                  {tpl.riskLevel}
                </span>
                <span aria-hidden="true">·</span>
                <span className="tabular">{tpl.nodeCount} nodes</span>
              </div>
              <div className="display-md" style={{ fontSize: '1.08rem', marginBottom: '6px' }}>
                {tpl.name}
              </div>
              <p className="body-copy" style={{ fontSize: '0.84rem', marginBottom: '12px' }}>
                {tpl.description}
              </p>
              <div className="mono" style={{ fontSize: '0.73rem', color: 'var(--accent)', marginTop: 'auto' }}>
                Preview graph · {tpl.estimatedRuntime}
              </div>
            </button>
          ))}
        </div>

        {/* 9-stage coloured band story */}
        <div style={{ marginTop: '48px' }}>
          <h3 className="display-md" style={{ fontSize: '1.25rem', marginBottom: '16px' }}>
            {TEMPLATES_COPY.stagesHeading}
          </h3>
          <div className="stages-band-grid">
            {NINE_STAGES.map((stage) => (
              <div key={stage.index} className="stage-band-item">
                <div
                  className="stage-band-bar"
                  style={{ background: `var(${stage.colorVar})` }}
                  aria-hidden="true"
                />
                <div className="mono" style={{ fontSize: '0.7rem', color: 'var(--muted)' }}>
                  0{stage.index}
                </div>
                <div style={{ fontWeight: 600, fontSize: '0.92rem', color: 'var(--text)', marginBottom: '4px' }}>
                  {stage.name}
                </div>
                <p style={{ margin: 0, fontSize: '0.8rem', lineHeight: 1.48, color: 'var(--muted)' }}>
                  {stage.summary}
                </p>
              </div>
            ))}
          </div>
        </div>

        <p className="open-question">{TEMPLATES_COPY.openQuestion}</p>
      </div>

      {/* Read-only mini-canvas modal */}
      {selected && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={`${selected.name} preview`}
          onClick={(e) => {
            if (e.target === e.currentTarget) setSelected(null);
          }}
        >
          <div className="modal-sheet">
            <div className="modal-header">
              <div>
                <div className="mono" style={{ fontSize: '0.73rem', color: 'var(--muted)' }}>
                  {selected.category} · {selected.difficulty} · {selected.estimatedRuntime} · {selected.riskLevel}
                </div>
                <h3 className="display-md" style={{ marginTop: '4px' }}>
                  {selected.name}
                </h3>
              </div>
              <button type="button" className="btn btn-sm btn-ghost" onClick={() => setSelected(null)}>
                Close
              </button>
            </div>

            <p className="body-copy" style={{ margin: '0 0 14px 0', maxWidth: 'none' }}>
              {selected.description}
            </p>

            <MiniCanvasPreview template={selected} />

            <div className="modal-meta-grid">
              <div>
                <div className="mono" style={{ fontSize: '0.72rem', color: 'var(--muted)', marginBottom: '4px' }}>
                  Stages covered
                </div>
                <div className="mono" style={{ fontSize: '0.8rem', color: 'var(--text)' }}>
                  {selected.stages.join(' → ')}
                </div>
              </div>
              <div>
                <div className="mono" style={{ fontSize: '0.72rem', color: 'var(--muted)', marginBottom: '4px' }}>
                  Required tools
                </div>
                <div className="mono" style={{ fontSize: '0.8rem', color: 'var(--text)' }}>
                  {selected.requiredTools.length > 0 ? selected.requiredTools.join(', ') : 'Built-in only'}
                </div>
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px', marginTop: '18px' }}>
              <button type="button" className="btn btn-sm" onClick={() => setSelected(null)}>
                Close
              </button>
              <a
                href={`${LINKS.appUrl}/#templates`}
                target="_blank"
                rel="noopener noreferrer"
                className="btn btn-primary btn-sm"
              >
                Use template
              </a>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
