import type { TableAssetRow } from '../lib/demoData';

export interface DataTableProps {
  readonly rows: readonly TableAssetRow[];
  readonly selectedRowId?: string | null;
  readonly onInspectRow?: (row: TableAssetRow) => void;
  readonly highlightFinding?: boolean;
  readonly strikeOutOfScope?: boolean;
  readonly compact?: boolean;
  readonly caption?: string;
}

export function DataTable({
  rows,
  selectedRowId,
  onInspectRow,
  highlightFinding = true,
  strikeOutOfScope = true,
  compact = false,
  caption,
}: DataTableProps) {
  return (
    <div className="rf-table-wrap">
      <table className={`rf-table rf-table--stack ${compact ? 'rf-table--compact' : ''}`}>
        {caption && (
          <caption
            style={{
              position: 'absolute',
              width: 1,
              height: 1,
              overflow: 'hidden',
              clip: 'rect(0 0 0 0)',
              whiteSpace: 'nowrap',
            }}
          >
            {caption}
          </caption>
        )}
        <thead>
          <tr>
            <th scope="col">Type</th>
            <th scope="col">Value</th>
            <th scope="col">Found by</th>
            <th scope="col">First seen</th>
            <th scope="col">Status</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const isFinding = Boolean(row.isFinding && highlightFinding);
            const isDropped = Boolean(row.outOfScopeReason && strikeOutOfScope);
            const isSelected = selectedRowId === row.id;

            const typeTone = isFinding
              ? 'tech-tag--warn'
              : row.type === 'http'
                ? 'tech-tag--accent'
                : '';

            const statusColor = isFinding
              ? 'var(--warn)'
              : isDropped
                ? 'var(--bad)'
                : row.status.startsWith('200')
                  ? 'var(--ok)'
                  : 'var(--muted)';

            return (
              <tr
                key={row.id}
                className={`${isFinding ? 'row-finding' : ''} ${isDropped ? 'row-dropped' : ''}`.trim()}
                style={isSelected ? { outline: '1px solid var(--accent)', outlineOffset: '-1px' } : undefined}
                onMouseEnter={() => onInspectRow?.(row)}
              >
                <td data-label="Type">
                  <span className={`tech-tag ${typeTone}`}>{row.type}</span>
                </td>
                <td data-label="Value">
                  {onInspectRow ? (
                    <button
                      type="button"
                      className="rf-row-btn"
                      onClick={() => onInspectRow(row)}
                      onFocus={() => onInspectRow(row)}
                      aria-label={`Inspect JSON record for ${row.value}`}
                    >
                      {row.value}
                    </button>
                  ) : (
                    <span className="mono">{row.value}</span>
                  )}
                </td>
                <td data-label="Found by">
                  <span style={{ display: 'inline-flex', flexWrap: 'wrap', gap: '4px', alignItems: 'center' }}>
                    {row.foundBy.map((tool) => (
                      <span key={tool} className="tech-tag">
                        {tool}
                      </span>
                    ))}
                    {row.foundBy.length >= 3 && (
                      <span className="mono" style={{ fontSize: '0.68rem', color: 'var(--muted)' }}>
                        found by {row.foundBy.length} tools
                      </span>
                    )}
                  </span>
                </td>
                <td data-label="First seen" className="mono" style={{ color: 'var(--muted)', whiteSpace: 'nowrap' }}>
                  {row.firstSeen}
                </td>
                <td data-label="Status" className="mono" style={{ color: statusColor, whiteSpace: 'nowrap' }}>
                  {isDropped ? row.outOfScopeReason : row.status}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
