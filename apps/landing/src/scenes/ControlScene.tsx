// SPDX-License-Identifier: AGPL-3.0-only
import { useState } from 'react';
import { CONTROL } from '../content';

export function ControlScene() {
  const [expandedRow, setExpandedRow] = useState<string | null>(CONTROL.runsSample[0]?.workflow ?? null);
  const [retried, setRetried] = useState(false);

  return (
    <section id="control" aria-label="Runs, versions, and Explorer" className="chapter-section">
      <div className="chapter-container chapter-band">
        <div style={{ maxWidth: '720px', marginBottom: '28px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
          <p className="chapter-kicker">{CONTROL.kicker}</p>
          <h2 className="display-lg">{CONTROL.heading}</h2>
          <p className="lead">{CONTROL.body}</p>
        </div>

        {/* Runs table preview */}
        <div
          style={{
            border: '1px solid var(--line)',
            borderRadius: 'var(--radius-lg)',
            background: 'var(--panel)',
            boxShadow: 'var(--shadow-stage)',
            overflow: 'hidden',
            marginBottom: '24px',
          }}
        >
          <div className="stage-topbar">
            <span>Runs · filterable by status, workflow, trigger &amp; date</span>
            <span>example rows</span>
          </div>

          <div className="rf-table-wrap">
            <table className="rf-table rf-table--stack">
              <thead>
                <tr>
                  {CONTROL.runsColumns.map((col) => (
                    <th key={col}>{col}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {CONTROL.runsSample.map((row) => {
                  const isFailed = row.status === 'failed';
                  const status = isFailed && retried ? 'running' : row.status;
                  const open = expandedRow === row.workflow;
                  const statusColor =
                    status === 'failed' ? 'var(--bad)' : status === 'done' ? 'var(--ok)' : 'var(--accent)';

                  return (
                    <tr
                      key={row.workflow}
                      onClick={() => setExpandedRow(open ? null : row.workflow)}
                      style={{ cursor: 'pointer' }}
                    >
                      <td data-label="Workflow">
                        <div className="mono" style={{ fontWeight: 600, color: 'var(--text)' }}>
                          {row.workflow}
                        </div>
                        {open && (
                          <div className="mono" style={{ fontSize: '0.74rem', color: 'var(--muted)', marginTop: '4px' }}>
                            {isFailed && retried
                              ? 'Re-running from amass on your-vps · previous subfinder output reused'
                              : row.detail}
                          </div>
                        )}
                      </td>
                      <td data-label="Version" className="mono" style={{ color: 'var(--muted)' }}>
                        {row.version}
                      </td>
                      <td data-label="Trigger" className="mono" style={{ color: 'var(--muted)' }}>
                        {row.trigger}
                      </td>
                      <td data-label="Status" className="mono" style={{ color: statusColor }}>
                        {status}
                      </td>
                      <td data-label="Diff" className="mono tabular" style={{ color: row.diff.startsWith('+') ? 'var(--ok)' : 'var(--muted)' }}>
                        {row.diff}
                      </td>
                      <td data-label="Actions" onClick={(e) => e.stopPropagation()}>
                        {isFailed ? (
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => setRetried((v) => !v)}
                          >
                            {retried ? 'Reset' : row.actionLabel}
                          </button>
                        ) : (
                          <span className="mono" style={{ fontSize: '0.74rem', color: 'var(--muted)' }}>
                            Inspect results
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        {/* Explorer virtual tree preview */}
        <div
          style={{
            border: '1px solid var(--line)',
            borderRadius: 'var(--radius-md)',
            background: 'var(--panel)',
            overflow: 'hidden',
            marginBottom: '24px',
          }}
        >
          <div className="stage-topbar">
            <span>Explorer · virtual folder tree (safe plain-text preview)</span>
            <span>CSP sandboxed</span>
          </div>
          <div style={{ padding: '10px 16px', display: 'flex', flexDirection: 'column', gap: '6px' }}>
            {CONTROL.explorerFiles.map((f) => (
              <div
                key={f.path}
                className="mono"
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  gap: '12px',
                  fontSize: '0.78rem',
                  color: 'var(--text)',
                  padding: '4px 0',
                  borderBottom: '1px solid var(--line)',
                }}
              >
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{f.path}</span>
                <span style={{ color: 'var(--muted)', flexShrink: 0 }}>
                  {f.kind} · {f.size}
                </span>
              </div>
            ))}
          </div>
        </div>

        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))',
            gap: '18px',
          }}
        >
          {CONTROL.moments.map((moment, idx) => (
            <article
              key={moment.title}
              style={{
                padding: '20px',
                borderRadius: 'var(--radius-md)',
                border: '1px solid var(--line)',
                background: 'var(--panel)',
              }}
            >
              <div className="mono" style={{ fontSize: '0.72rem', color: 'var(--muted)', marginBottom: '6px' }}>
                0{idx + 1}
              </div>
              <h3 className="display-md" style={{ fontSize: '1.08rem', marginBottom: '8px' }}>
                {moment.title}
              </h3>
              <p className="body-copy" style={{ fontSize: '0.88rem' }}>
                {moment.text}
              </p>
            </article>
          ))}
        </div>

        <p className="open-question">{CONTROL.openQuestion}</p>
      </div>
    </section>
  );
}
