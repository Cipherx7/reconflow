import { USE_CASES, type UseCaseItem } from '../content';
import { clamp } from '../lib/timeline';

export interface UseCaseSceneProps {
  readonly progress: number;
}

function MiniWorkflowGraph({ item, draw }: { readonly item: UseCaseItem; readonly draw: number }) {
  const count = item.nodes.length;
  return (
    <div
      style={{
        padding: '14px 14px',
        borderRadius: 'var(--radius-md)',
        border: '1px solid var(--line)',
        backgroundColor: 'var(--bg)',
        backgroundImage: 'radial-gradient(circle, var(--dot) 1.1px, transparent 1.1px)',
        backgroundSize: '18px 18px',
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: '8px',
      }}
      aria-label={`Workflow path: ${item.nodes.map((n) => n.label).join(' to ')}`}
    >
      {item.nodes.map((node, i) => {
        const threshold = i / Math.max(1, count);
        const visible = draw >= threshold * 0.7;
        return (
          <div
            key={node.id}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '8px',
              transform: visible ? 'translateX(0)' : 'translateX(-4px)',
              transition: 'transform 200ms var(--ease-settle)',
            }}
          >
            <span
              className="mono"
              style={{
                fontSize: '0.74rem',
                padding: '5px 9px',
                borderRadius: 'var(--radius-sm)',
                border: `1px solid ${node.finding ? 'var(--warn)' : 'var(--line-strong)'}`,
                background: node.finding ? 'var(--warn-soft)' : 'var(--panel)',
                color: node.finding ? 'var(--warn)' : 'var(--text)',
                whiteSpace: 'nowrap',
              }}
            >
              {node.label}
            </span>
            {i < count - 1 && (
              <span aria-hidden="true" className="mono" style={{ color: 'var(--accent)', fontSize: '0.78rem' }}>
                →
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
}

export function UseCaseScene({ progress }: UseCaseSceneProps) {
  const draw = clamp(progress * 1.4, 0.25, 1);

  return (
    <div
      style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))',
        gap: '18px',
      }}
    >
      {USE_CASES.items.map((item) => (
        <article
          key={item.id}
          style={{
            padding: '22px',
            borderRadius: 'var(--radius-lg)',
            border: '1px solid var(--line)',
            background: 'var(--panel)',
            display: 'flex',
            flexDirection: 'column',
            gap: '14px',
          }}
        >
          <div>
            <div className="mono" style={{ fontSize: '0.72rem', color: 'var(--muted)', marginBottom: '6px' }}>
              {item.indexLabel}
            </div>
            <h3 className="display-md" style={{ fontSize: '1.22rem' }}>
              {item.title}
            </h3>
          </div>

          <MiniWorkflowGraph item={item} draw={draw} />

          <p style={{ margin: 0, fontSize: '0.9rem', color: 'var(--text)', lineHeight: 1.58 }}>{item.context}</p>
          <p style={{ margin: 0, fontSize: '0.86rem', color: 'var(--muted)', lineHeight: 1.58 }}>{item.outcome}</p>
        </article>
      ))}
    </div>
  );
}
