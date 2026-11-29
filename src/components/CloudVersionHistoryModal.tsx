import { useEffect, useState } from 'react';
import { Cloud, GitBranch, History, RotateCcw, ShieldCheck, X } from 'lucide-react';
import { useReconStore } from '../store/useReconStore';

function formatRelativeTime(iso: string): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (diffSec < 60) return 'just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return new Date(iso).toLocaleDateString();
}

export function CloudVersionHistoryModal() {
  const open = useReconStore((s) => s.cloudHistoryOpen);
  const setOpen = useReconStore((s) => s.setCloudHistoryOpen);
  const workflow = useReconStore((s) => s.workflow);
  const versions = useReconStore((s) => s.workflowVersions);
  const loadingVersions = useReconStore((s) => s.workflowVersionsLoading);
  const loadWorkflowVersions = useReconStore((s) => s.loadWorkflowVersions);
  const restoreWorkflowVersion = useReconStore((s) => s.restoreWorkflowVersion);

  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !workflow) return;
    setErrorMsg(null);
    void loadWorkflowVersions(workflow.id);
  }, [open, workflow?.id, loadWorkflowVersions]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, setOpen]);

  if (!open || !workflow) return null;

  const handleRestore = async (versionId: string) => {
    setRestoringId(versionId);
    setErrorMsg(null);
    try {
      await restoreWorkflowVersion(workflow.id, versionId);
      setOpen(false);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to restore workflow version.');
    } finally {
      setRestoringId(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-end bg-black/55 backdrop-blur-[1px]"
      onClick={() => setOpen(false)}
      role="dialog"
      aria-modal="true"
      aria-label="Workflow version history"
      data-testid="cloud-history-modal"
    >
      <div
        className="w-full max-w-lg h-full bg-[var(--rf-panel)] border-l border-[var(--rf-line)] shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-4 py-3 border-b border-[var(--rf-line)] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="p-1.5 rounded-md border border-[var(--rf-accent)]/40 bg-[var(--rf-bg)] text-[var(--rf-accent)]">
              <Cloud className="w-4 h-4" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <h2 className="text-[14px] font-semibold text-[var(--rf-fg)] truncate">
                Version history
              </h2>
              <p className="text-[11.5px] font-mono text-[var(--rf-mut)] truncate">
                {workflow.name} · last 20 autosaved revisions
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setOpen(false)}
            aria-label="Close version history"
            className="p-1.5 rounded-md text-[var(--rf-mut)] hover:text-[var(--rf-fg)] hover:bg-[var(--rf-panel2)]"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        <div className="px-4 py-2.5 border-b border-[var(--rf-line)] bg-[var(--rf-bg)]/60 flex items-center justify-between gap-2 text-[11.5px]">
          <div className="flex items-center gap-2 text-[var(--rf-mut)] min-w-0">
            <ShieldCheck className="w-3.5 h-3.5 text-[var(--rf-ok)] shrink-0" aria-hidden="true" />
            <span className="truncate">
              Stored automatically in your cloud workspace — no sign-in required.
            </span>
          </div>
          <span className="font-mono text-[11px] text-[var(--rf-mut)] shrink-0">
            Rev {workflow.revision ?? 1}
          </span>
        </div>

        {errorMsg && (
          <div className="mx-4 mt-3 rounded-md border border-[var(--rf-bad)]/50 bg-[var(--rf-bad)]/10 px-3 py-2 text-[12px] text-[var(--rf-bad)] break-words">
            {errorMsg}
          </div>
        )}

        <div className="flex-1 overflow-y-auto p-4 space-y-2.5">
          {loadingVersions ? (
            <div className="py-12 text-center font-mono text-[12px] text-[var(--rf-mut)]">
              Loading revisions...
            </div>
          ) : versions.length === 0 ? (
            <div className="rounded-lg border border-dashed border-[var(--rf-line)] bg-[var(--rf-bg)]/40 p-8 text-center space-y-2">
              <History className="w-5 h-5 text-[var(--rf-mut)] mx-auto" aria-hidden="true" />
              <p className="text-[13px] font-medium text-[var(--rf-fg)]">No revisions recorded yet</p>
              <p className="text-[12px] text-[var(--rf-mut)]">
                Edits autosave to the cloud automatically. The last 20 revisions appear here for instant restore.
              </p>
            </div>
          ) : (
            versions.map((ver, index) => {
              const isRestoring = restoringId === ver.id;
              return (
                <div
                  key={ver.id}
                  className="rounded-lg border border-[var(--rf-line)] bg-[var(--rf-bg)] p-3 space-y-2"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[var(--rf-panel2)] border border-[var(--rf-line)] font-mono text-[11px] font-semibold text-[var(--rf-accent)]">
                          <GitBranch className="w-3 h-3" aria-hidden="true" />
                          Rev {ver.revision}
                        </span>
                        {index === 0 && (
                          <span className="px-1.5 py-0.5 rounded border border-[var(--rf-ok)]/40 text-[var(--rf-ok)] font-mono text-[10px] uppercase">
                            Latest
                          </span>
                        )}
                        <span className="font-mono text-[10.5px] text-[var(--rf-mut)]">
                          {ver.trigger}
                        </span>
                      </div>
                      <div className="mt-1 text-[13px] font-medium text-[var(--rf-fg)] break-words">
                        {ver.label}
                      </div>
                    </div>
                    <span
                      className="font-mono text-[11px] text-[var(--rf-mut)] whitespace-nowrap shrink-0"
                      title={new Date(ver.createdAt).toLocaleString()}
                    >
                      {formatRelativeTime(ver.createdAt)}
                    </span>
                  </div>

                  <div className="flex items-center justify-between gap-2 pt-2 border-t border-[var(--rf-line)]/70">
                    <span className="font-mono text-[11.5px] text-[var(--rf-mut)] tabular-nums">
                      {ver.nodeCount} nodes · {ver.edgeCount} edges
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleRestore(ver.id)}
                      disabled={isRestoring}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[var(--rf-accent)]/60 bg-[var(--rf-panel2)] text-[11.5px] font-medium text-[var(--rf-fg)] hover:border-[var(--rf-accent)] disabled:opacity-40"
                    >
                      <RotateCcw className="w-3 h-3" aria-hidden="true" />
                      {isRestoring ? 'Restoring...' : 'Restore to editor'}
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
