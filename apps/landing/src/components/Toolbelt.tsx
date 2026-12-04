import { TOOLBELT } from '../content';
import { computeToolbeltState } from '../lib/timeline';
import { Edge } from './Edge';
import { NodeCard } from './NodeCard';

export interface ToolbeltProps {
  readonly progress: number;
}

export function Toolbelt({ progress }: ToolbeltProps) {
  const { visibleCount, edgeProgress } = computeToolbeltState(progress, TOOLBELT.tools.length);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '28px' }}>
      {/* Connected DAG Canvas */}
      <div
        className="stage-frame"
        style={{
          overflowX: 'auto',
        }}
      >
        <div className="stage-topbar">
          <span>workflow-canvas · 8 connected nodes</span>
          <span className="tabular">
            {visibleCount} / {TOOLBELT.tools.length} active
          </span>
        </div>

        <div className="stage-canvas" style={{ padding: '26px 20px', overflowX: 'auto' }}>
          <div style={{ position: 'relative', minWidth: '880px', height: '248px', margin: '0 auto', maxWidth: '980px' }}>
            <svg
              aria-hidden="true"
              viewBox="0 0 960 248"
              style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none' }}
            >
              {/* Col 0 -> Col 1 */}
              <Edge x1={182} y1={52} x2={252} y2={52} progress={edgeProgress} tone="accent" />
              <Edge x1={182} y1={52} x2={252} y2={166} progress={edgeProgress} />
              <Edge x1={182} y1={166} x2={252} y2={52} progress={edgeProgress} />
              <Edge x1={182} y1={166} x2={252} y2={166} progress={edgeProgress} tone="accent" />
              {/* Col 1 -> Col 2 */}
              <Edge x1={432} y1={52} x2={504} y2={52} progress={edgeProgress} />
              <Edge x1={432} y1={52} x2={504} y2={166} progress={edgeProgress} tone="accent" />
              <Edge x1={432} y1={166} x2={504} y2={52} progress={edgeProgress} />
              <Edge x1={432} y1={166} x2={504} y2={166} progress={edgeProgress} />
              {/* Col 2 -> Col 3 */}
              <Edge x1={684} y1={52} x2={756} y2={52} progress={edgeProgress} tone="accent" />
              <Edge x1={684} y1={166} x2={756} y2={166} progress={edgeProgress} tone="warn" />
              <Edge x1={684} y1={52} x2={756} y2={166} progress={edgeProgress} />
            </svg>

            {TOOLBELT.tools.map((tool, index) => {
              const shown = index < visibleCount;
              const left = tool.col * 252;
              const top = tool.row === 0 ? 10 : 124;
              return (
                <div
                  key={tool.id}
                  style={{
                    position: 'absolute',
                    left,
                    top,
                    transform: shown ? 'translateY(0)' : 'translateY(6px)',
                    transition: 'transform 220ms var(--ease-settle)',
                  }}
                >
                  <NodeCard
                    compact
                    category={tool.category}
                    title={tool.name}
                    summary={tool.configSummary}
                    server={tool.id === 'javascript' ? undefined : 'your-vps'}
                    hasInput={tool.col > 0}
                    hasOutput={tool.col < 3}
                    status={tool.id === 'nuclei' && shown ? 'finding' : shown ? 'done' : 'idle'}
                    statusLabel={tool.id === 'nuclei' ? 'non-intrusive' : shown ? 'ready' : undefined}
                  />
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* Text-Only Open-Source Credits & Roles Grid */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(250px, 1fr))',
          gap: '14px',
        }}
      >
        {TOOLBELT.tools.map((tool) => (
          <article
            key={tool.id}
            style={{
              padding: '16px 18px',
              borderRadius: 'var(--radius-md)',
              border: '1px solid var(--line)',
              background: 'var(--panel)',
              display: 'flex',
              flexDirection: 'column',
              gap: '6px',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: '8px' }}>
              <h3 className="mono" style={{ margin: 0, fontSize: '0.92rem', color: 'var(--text)' }}>
                {tool.name}
              </h3>
              <span className="mono" style={{ fontSize: '0.68rem', color: 'var(--muted)' }}>
                {tool.category}
              </span>
            </div>
            <p style={{ margin: 0, fontSize: '0.86rem', color: 'var(--muted)', lineHeight: 1.55 }}>{tool.role}</p>
            <a
              href={tool.repoUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="mono"
              style={{ fontSize: '0.74rem', marginTop: '4px' }}
            >
              {tool.repoLabel}
            </a>
          </article>
        ))}
      </div>
    </div>
  );
}
