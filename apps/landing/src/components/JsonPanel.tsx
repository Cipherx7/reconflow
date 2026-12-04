import type { TableAssetRow } from '../lib/demoData';

export interface JsonPanelProps {
  readonly row: TableAssetRow | null;
  readonly heading?: string;
}

export function JsonPanel({ row, heading = 'Record JSON' }: JsonPanelProps) {
  const payload = row
    ? {
        type: row.type,
        value: row.value,
        source: row.foundBy,
        firstSeen: row.firstSeen,
        meta: row.meta,
      }
    : null;

  return (
    <aside
      aria-label={heading}
      style={{
        border: '1px solid var(--line)',
        borderRadius: 'var(--radius-md)',
        background: 'var(--code-bg)',
        color: 'var(--code-fg)',
        overflow: 'hidden',
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '7px 12px',
          borderBottom: '1px solid var(--line)',
          background: 'var(--panel)',
          fontFamily: 'var(--font-mono)',
          fontSize: '0.7rem',
          color: 'var(--muted)',
        }}
      >
        <span>{heading}</span>
        <span>{row ? row.type : 'hover or focus a row'}</span>
      </div>
      <pre
        className="mono"
        tabIndex={0}
        style={{
          margin: 0,
          padding: '12px 14px',
          fontSize: '0.73rem',
          lineHeight: 1.55,
          overflowX: 'auto',
          color: 'var(--code-fg)',
          minHeight: '132px',
        }}
      >
        {payload ? JSON.stringify(payload, null, 2) : '{\n  "hint": "Select or hover a row to inspect its record"\n}'}
      </pre>
    </aside>
  );
}
