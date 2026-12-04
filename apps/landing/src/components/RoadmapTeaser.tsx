import { LINKS, OSINT } from '../content';
import { computeOsintState } from '../lib/timeline';
import { NodeCard } from './NodeCard';

export interface RoadmapTeaserProps {
  readonly progress: number;
}

export function RoadmapTeaser({ progress }: RoadmapTeaserProps) {
  const { visiblePlanned } = computeOsintState(progress, OSINT.plannedNodes.length);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
      {/* Guardrail Statement */}
      <div
        style={{
          padding: '16px 20px',
          borderRadius: 'var(--radius-md)',
          border: '1px solid var(--line-strong)',
          background: 'var(--panel)',
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '14px',
        }}
      >
        <p style={{ margin: 0, fontSize: '0.94rem', color: 'var(--text)', maxWidth: '68ch' }}>
          {OSINT.guardrail}
        </p>
        <a
          href={LINKS.roadmapUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="btn"
        >
          {OSINT.ctaLabel}
        </a>
      </div>

      {/* Expanding Canvas of Planned Nodes */}
      <div className="stage-frame">
        <div className="stage-topbar">
          <span>canvas-horizon · planned organisational OSINT nodes</span>
          <span className="mono">Status: Planned (no dates)</span>
        </div>
        <div className="stage-canvas" style={{ padding: '24px' }}>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
              gap: '14px',
            }}
          >
            {OSINT.plannedNodes.map((node, index) => {
              const revealed = index < visiblePlanned;
              return (
                <div
                  key={node.id}
                  style={{
                    transform: revealed ? 'translateY(0)' : 'translateY(6px)',
                    transition: 'transform 220ms var(--ease-settle)',
                  }}
                >
                  <NodeCard
                    planned
                    category={node.category}
                    title={node.title}
                    summary={node.summary}
                    hasInput={true}
                    hasOutput={true}
                    status="idle"
                    statusLabel="planned"
                    style={{ width: '100%' }}
                  />
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
