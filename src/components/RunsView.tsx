import { useState } from 'react';
import { Play, ExternalLink } from 'lucide-react';
import { useReconStore } from '../store/useReconStore';

export function RunsView() {
  const runs = useReconStore((s) => s.runs);
  const workflow = useReconStore((s) => s.workflow);
  const selectRun = useReconStore((s) => s.selectRun);
  const runWorkflow = useReconStore((s) => s.runWorkflow);
  const runWorkflowById = useReconStore((s) => s.runWorkflowById);
  const openWorkflowVersion = useReconStore((s) => s.openWorkflowVersion);

  const [expandedRunId, setExpandedRunId] = useState<string | null>(runs[0]?.id ?? null);

  return (
    <div className="flex-1 min-h-0 overflow-y-auto p-6">
      <div className="max-w-5xl mx-auto space-y-5">
        <div className="flex items-baseline justify-between gap-4 border-b border-[var(--rf-line)] pb-4">
          <div>
            <h1 className="text-[18px] font-semibold text-[var(--rf-fg)]">Execution history</h1>
            <p className="mt-1 text-[13px] text-[var(--rf-mut)]">
              Every run captures a full graph snapshot, redacted SafeCommands, parsed items, scope drops, and diffs against prior baselines.
            </p>
          </div>
          {workflow && (
            <button
              type="button"
              onClick={() => void runWorkflow({ mode: 'all' })}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[12.5px] font-medium whitespace-nowrap"
            >
              <Play className="w-3.5 h-3.5 fill-current" aria-hidden="true" />
              Run {workflow.name}
            </button>
          )}
        </div>

        {runs.length === 0 ? (
          <div className="rounded-lg border border-[var(--rf-line)] bg-[var(--rf-panel)] p-8 text-center">
            <h2 className="text-[14.5px] font-semibold text-[var(--rf-fg)]">No workflow runs recorded yet</h2>
            <p className="mt-1 text-[13px] text-[var(--rf-mut)]">
              Create or open a workflow, bind its tool nodes to a server, and run it to see live outputs, asset tables, and diff history here.
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {runs.map((run) => {
              const isOpen = expandedRunId === run.id;
              const statusColor =
                run.status === 'done'
                  ? 'text-[var(--rf-ok)]'
                  : run.status === 'failed'
                    ? 'text-[var(--rf-bad)]'
                    : run.status === 'running'
                      ? 'text-[var(--rf-warn)]'
                      : 'text-[var(--rf-mut)]';

              return (
                <div
                  key={run.id}
                  className="rounded-lg border border-[var(--rf-line)] bg-[var(--rf-panel)] overflow-hidden"
                >
                  <div className="px-4 py-3 flex flex-wrap items-center justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2.5 flex-wrap">
                        <button
                          type="button"
                          onClick={() => setExpandedRunId(isOpen ? null : run.id)}
                          className="text-left inline-flex items-center gap-2.5 flex-wrap hover:opacity-90"
                        >
                          <span className="font-mono text-[13px] font-semibold text-[var(--rf-fg)]">
                            {run.workflowName}
                          </span>
                          <span className={`font-mono text-[11.5px] ${statusColor}`}>{run.status}</span>
                          <span className="font-mono text-[11.5px] text-[var(--rf-mut)]">{run.id}</span>
                        </button>
                        {run.versionNumber != null && (
                          <button
                            type="button"
                            onClick={() => void openWorkflowVersion(run.workflowId, run.versionId)}
                            data-testid={`run-version-link-${run.id}`}
                            className="px-1.5 py-0.5 rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] font-mono text-[10.5px] text-[var(--rf-accent)] hover:border-[var(--rf-accent)] transition-colors"
                            title={`Inspect immutable version v${run.versionNumber}`}
                          >
                            Ran on v{run.versionNumber}
                          </button>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => setExpandedRunId(isOpen ? null : run.id)}
                        className="mt-1 font-mono text-[11.5px] text-[var(--rf-mut)] flex flex-wrap gap-x-3 gap-y-0.5 tabular-nums text-left"
                      >
                        <span>{new Date(run.startedAt).toLocaleString()}</span>
                        <span>·</span>
                        <span>{run.durationMs !== null ? `${(run.durationMs / 1000).toFixed(2)}s` : 'running'}</span>
                        <span>·</span>
                        <span>{run.mergedItems.length} unique items</span>
                        <span>·</span>
                        <span>{run.transportMode.toUpperCase()}</span>
                        {run.totalDroppedOutOfScope > 0 && (
                          <>
                            <span>·</span>
                            <span className="text-[var(--rf-warn)]">{run.totalDroppedOutOfScope} out-of-scope dropped</span>
                          </>
                        )}
                        {run.diff && (
                          <>
                            <span>·</span>
                            <span className="text-[var(--rf-ok)]">+{run.diff.added.length} new</span>
                          </>
                        )}
                      </button>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => selectRun(run.id)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[12px] text-[var(--rf-fg)] hover:border-[var(--rf-accent)]"
                      >
                        <ExternalLink className="w-3 h-3" aria-hidden="true" />
                        Inspect results
                      </button>
                      <button
                        type="button"
                        onClick={() => void runWorkflowById(run.workflowId)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[12px] text-[var(--rf-fg)] hover:border-[var(--rf-accent)]"
                      >
                        <Play className="w-3 h-3" aria-hidden="true" />
                        Re-run
                      </button>
                    </div>
                  </div>

                  {isOpen && (
                    <div className="border-t border-[var(--rf-line)] bg-[var(--rf-bg)] px-4 py-3">
                      <table className="w-full text-left text-[12px] font-mono border-collapse">
                        <thead className="text-[11px] text-[var(--rf-mut)] border-b border-[var(--rf-line)]">
                          <tr>
                            <th className="py-1.5 pr-3">Node</th>
                            <th className="py-1.5 pr-3">Server</th>
                            <th className="py-1.5 pr-3">Status</th>
                            <th className="py-1.5 pr-3 text-right">Items</th>
                            <th className="py-1.5 pr-3 text-right">Duration</th>
                            <th className="py-1.5">Command (redacted)</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[var(--rf-line)]">
                          {Object.values(run.nodeResults).map((nr) => (
                            <tr key={nr.nodeId}>
                              <td className="py-1.5 pr-3 text-[var(--rf-fg)]">{nr.nodeLabel}</td>
                              <td className="py-1.5 pr-3 text-[var(--rf-mut)]">{nr.serverName ?? 'local'}</td>
                              <td className="py-1.5 pr-3">
                                <span
                                  className={
                                    nr.status === 'done'
                                      ? 'text-[var(--rf-ok)]'
                                      : nr.status === 'failed'
                                        ? 'text-[var(--rf-bad)]'
                                        : 'text-[var(--rf-mut)]'
                                  }
                                >
                                  {nr.status}
                                </span>
                              </td>
                              <td className="py-1.5 pr-3 text-right tabular-nums text-[var(--rf-fg)]">{nr.itemCount}</td>
                              <td className="py-1.5 pr-3 text-right tabular-nums text-[var(--rf-mut)]">
                                {nr.durationMs !== null ? `${(nr.durationMs / 1000).toFixed(2)}s` : '—'}
                              </td>
                              <td className="py-1.5 text-[11px] text-[var(--rf-mut)] truncate max-w-xs" title={nr.commandPreview ?? ''}>
                                {nr.commandPreview ? nr.commandPreview.replace(/\n/g, ' ') : '—'}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
