import type { CSSProperties } from 'react';

export type NodeVisualStatus = 'idle' | 'running' | 'done' | 'finding' | 'failed';

export interface NodeCardProps {
  readonly category: string;
  readonly title: string;
  readonly summary: string;
  readonly server?: string;
  readonly status?: NodeVisualStatus;
  readonly statusLabel?: string;
  readonly hasInput?: boolean;
  readonly hasOutput?: boolean;
  readonly compact?: boolean;
  readonly active?: boolean;
  readonly planned?: boolean;
  readonly style?: CSSProperties;
  readonly className?: string;
}

const DEFAULT_STATUS_TEXT: Readonly<Record<NodeVisualStatus, string>> = {
  idle: 'idle',
  running: 'running',
  done: 'done',
  finding: '1 finding',
  failed: 'failed',
};

export function NodeCard({
  category,
  title,
  summary,
  server,
  status = 'idle',
  statusLabel,
  hasInput = true,
  hasOutput = true,
  compact = false,
  active = false,
  planned = false,
  style,
  className = '',
}: NodeCardProps) {
  const effectiveLabel = statusLabel ?? (status === 'idle' ? '' : DEFAULT_STATUS_TEXT[status]);

  const statusColor =
    status === 'finding'
      ? 'var(--warn)'
      : status === 'done'
        ? 'var(--ok)'
        : status === 'failed'
          ? 'var(--bad)'
          : status === 'running'
            ? 'var(--accent)'
            : 'var(--muted)';

  const stateClass =
    status === 'finding'
      ? 'rf-node--finding'
      : status === 'failed'
        ? 'rf-node--failed'
        : active || status === 'running'
          ? 'rf-node--active'
          : '';

  return (
    <div
      className={`rf-node ${compact ? 'rf-node--compact' : ''} ${stateClass} ${planned ? 'rf-node--planned' : ''} ${className}`.trim()}
      style={style}
    >
      {hasInput && <span className="rf-node-port rf-node-port--in" aria-hidden="true" />}
      {hasOutput && <span className="rf-node-port rf-node-port--out" aria-hidden="true" />}

      <div className="rf-node-head">
        <span className="rf-node-cat">{category}</span>
        <span className="rf-node-status" style={{ color: statusColor }}>
          {effectiveLabel ? (
            <span>{effectiveLabel}</span>
          ) : (
            <span className="sr-only">Status: {status}</span>
          )}
          <span
            className={`rf-status-dot rf-status-dot--${status}`}
            aria-hidden="true"
          />
        </span>
      </div>

      <div className="rf-node-title">{title}</div>
      <div className="rf-node-summary" title={summary}>
        {summary}
      </div>

      {server && (
        <div className="rf-node-server">
          <span className="rf-server-tag">{server}</span>
        </div>
      )}
    </div>
  );
}
