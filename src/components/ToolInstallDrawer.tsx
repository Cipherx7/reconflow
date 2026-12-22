import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Loader2,
  RotateCcw,
  Shield,
  SkipForward,
  Square,
  X,
} from 'lucide-react';
import type { AllowlistedTool } from '../../packages/core/agentProtocol';
import {
  formatManualInstallCommands,
  getGeneratedRecipe,
  sortToolsByDependencyOrder,
} from '../shared/generatedRecipes';
import {
  evaluateToolDependencies,
  type AgentDependencySnapshot,
} from '../shared/toolDependencies';
import type { ServerRecord } from '../shared/types';
import { useReconStore } from '../store/useReconStore';

export type DrawerToolStepStatus = 'pending' | 'running' | 'done' | 'failed' | 'skipped';

interface DrawerStep {
  tool: string;
  status: DrawerToolStepStatus;
  logs: string[];
  error?: string;
  startedAt?: number;
  finishedAt?: number;
}

export interface ToolInstallDrawerProps {
  server: ServerRecord;
  tools: string[];
  action?: 'install' | 'update' | 'reinstall';
  onClose: () => void;
  onCompleted?: () => void;
}

export function ToolInstallDrawer({
  server,
  tools,
  action = 'install',
  onClose,
  onCompleted,
}: ToolInstallDrawerProps) {
  const runSignedAgentJob = useReconStore((s) => s.runSignedAgentJob);
  const updateServerTool = useReconStore((s) => s.updateServerTool);
  const setToast = useReconStore((s) => s.setToast);
  const servers = useReconStore((s) => s.servers);

  const liveServer = useMemo(
    () => servers.find((s) => s.id === server.id) ?? server,
    [servers, server],
  );
  const isAgent = liveServer.connectionType === 'agent';
  const isToolbox = Boolean(liveServer.isBuiltinToolbox);
  const orderedTools = useMemo(() => sortToolsByDependencyOrder(tools), [tools]);

  const [steps, setSteps] = useState<DrawerStep[]>(() =>
    orderedTools.map((tool) => ({ tool, status: 'pending', logs: [] })),
  );
  const [expandedTool, setExpandedTool] = useState<string | null>(orderedTools[0] ?? null);
  const [running, setRunning] = useState(false);
  const [cancelled, setCancelled] = useState(false);
  const [copiedTool, setCopiedTool] = useState<string | null>(null);

  const cancelRef = useRef(false);
  const activeStartedRef = useRef(false);

  const appendLog = useCallback((tool: string, line: string) => {
    setSteps((prev) =>
      prev.map((st) =>
        st.tool === tool ? { ...st, logs: [...st.logs.slice(-199), line] } : st,
      ),
    );
  }, []);

  const installOne = useCallback(
    async (tool: string): Promise<'done' | 'failed'> => {
      const recipe = getGeneratedRecipe(tool);
      setExpandedTool(tool);
      setSteps((prev) =>
        prev.map((st) =>
          st.tool === tool
            ? { ...st, status: 'running', error: undefined, startedAt: Date.now(), finishedAt: undefined }
            : st,
        ),
      );
      appendLog(tool, `[${new Date().toLocaleTimeString()}] Starting ${action} for ${tool}${recipe ? ` (${recipe.method})` : ''}...`);

      try {
        if (isToolbox) {
          const msg = 'Managed by the toolbox image. Upgrade the Kali toolbox container in Servers > Kali toolbox.';
          appendLog(tool, msg);
          setSteps((prev) =>
            prev.map((st) => (st.tool === tool ? { ...st, status: 'failed', error: msg, finishedAt: Date.now() } : st)),
          );
          return 'failed';
        }

        if (isAgent) {
          if (liveServer.agentMode !== 'allow-installs') {
            const msg = 'Agent is in recon-only mode. Re-enroll with --mode allow-installs or install manually.';
            appendLog(tool, `ERROR: ${msg}`);
            setSteps((prev) =>
              prev.map((st) => (st.tool === tool ? { ...st, status: 'failed', error: msg, finishedAt: Date.now() } : st)),
            );
            return 'failed';
          }

          // Dependency check first (disk space & runtime)
          try {
            const probeRes = await runSignedAgentJob(liveServer.id, { type: 'system_info', timeoutSec: 30 });
            const deps = (probeRes.result?.data?.dependencies ?? null) as AgentDependencySnapshot | null;
            const depReport = evaluateToolDependencies(tool as AllowlistedTool, deps);
            for (const line of depReport.summaryLines) {
              appendLog(tool, line);
            }
            if (!depReport.ready) {
              const msg = depReport.blockers.join(' ');
              setSteps((prev) =>
                prev.map((st) => (st.tool === tool ? { ...st, status: 'failed', error: msg, finishedAt: Date.now() } : st)),
              );
              return 'failed';
            }
          } catch (probeErr) {
            appendLog(tool, `Pre-check warning: ${probeErr instanceof Error ? probeErr.message : 'probe failed'} — continuing...`);
          }

          if (cancelRef.current) {
            appendLog(tool, 'Cancelled before dispatch.');
            setSteps((prev) =>
              prev.map((st) => (st.tool === tool ? { ...st, status: 'skipped', finishedAt: Date.now() } : st)),
            );
            return 'failed';
          }

          const jobType = action === 'install' ? 'tool_install' : 'tool_update';
          const res = await runSignedAgentJob(liveServer.id, {
            type: jobType,
            tool: tool as AllowlistedTool,
            reinstall: action === 'reinstall',
            timeoutSec: 540,
            onStart: (evt) => appendLog(tool, `Dispatched signed job ${evt.jobId}...`),
            onAck: (evt) => appendLog(tool, `Agent acknowledged ${evt.jobId} — streaming output...`),
            onLog: (evt) => appendLog(tool, evt.line),
          });
          if (res.ok) {
            appendLog(tool, `Verified ${tool} on ${liveServer.name}.`);
            setSteps((prev) =>
              prev.map((st) => (st.tool === tool ? { ...st, status: 'done', finishedAt: Date.now() } : st)),
            );
            return 'done';
          }
          const msg = res.error || `${tool} ${action} failed`;
          appendLog(tool, `ERROR: ${msg}`);
          setSteps((prev) =>
            prev.map((st) => (st.tool === tool ? { ...st, status: 'failed', error: msg, finishedAt: Date.now() } : st)),
          );
          return 'failed';
        }

        // SSH / BYOS path
        await updateServerTool(liveServer.id, tool, { reinstall: action === 'reinstall' });
        appendLog(tool, `Verified ${tool} on ${liveServer.name} over SSH.`);
        setSteps((prev) =>
          prev.map((st) => (st.tool === tool ? { ...st, status: 'done', finishedAt: Date.now() } : st)),
        );
        return 'done';
      } catch (err) {
        const msg = err instanceof Error ? err.message : `${tool} ${action} failed`;
        appendLog(tool, `ERROR: ${msg}`);
        setSteps((prev) =>
          prev.map((st) => (st.tool === tool ? { ...st, status: 'failed', error: msg, finishedAt: Date.now() } : st)),
        );
        return 'failed';
      }
    },
    [action, appendLog, isAgent, isToolbox, liveServer.agentMode, liveServer.id, liveServer.name, runSignedAgentJob, updateServerTool],
  );

  const runQueue = useCallback(
    async (startFromTools?: string[]) => {
      if (isToolbox) return;
      cancelRef.current = false;
      setCancelled(false);
      setRunning(true);
      const targets = startFromTools ?? orderedTools;
      let anyDone = false;
      for (const tool of targets) {
        if (cancelRef.current) break;
        const result = await installOne(tool);
        if (result === 'done') anyDone = true;
      }
      setRunning(false);
      if (anyDone) {
        onCompleted?.();
      }
    },
    [installOne, isToolbox, onCompleted, orderedTools],
  );

  useEffect(() => {
    if (activeStartedRef.current || isToolbox || orderedTools.length === 0) return;
    activeStartedRef.current = true;
    void runQueue(orderedTools);
  }, [isToolbox, orderedTools, runQueue]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !running) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, running]);

  const handleCopyManual = async (tool: string) => {
    const scope = liveServer.hasSudo ? 'system' : 'user';
    const text = formatManualInstallCommands(tool, scope);
    try {
      await navigator.clipboard.writeText(text);
      setCopiedTool(tool);
      setToast({ kind: 'ok', message: `Copied manual install commands for ${tool}.` });
      window.setTimeout(() => setCopiedTool((c) => (c === tool ? null : c)), 1800);
    } catch {
      setToast({ kind: 'err', message: 'Could not copy to clipboard.' });
    }
  };

  const handleSkip = (tool: string) => {
    setSteps((prev) =>
      prev.map((st) => (st.tool === tool ? { ...st, status: 'skipped', finishedAt: Date.now() } : st)),
    );
  };

  const doneCount = steps.filter((s) => s.status === 'done').length;
  const failedCount = steps.filter((s) => s.status === 'failed').length;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/45"
      role="dialog"
      aria-modal="true"
      aria-label={`Install tools on ${liveServer.name}`}
      data-testid="tool-install-drawer"
    >
      <div className="w-full max-w-lg h-full bg-[var(--rf-panel)] border-l border-[var(--rf-line)] flex flex-col shadow-2xl">
        {/* Header */}
        <div className="px-4 py-3 border-b border-[var(--rf-line)] flex items-center justify-between gap-3">
          <div className="min-w-0">
            <h2 className="font-mono text-[13.5px] font-semibold text-[var(--rf-fg)] truncate">
              {isToolbox ? 'Managed by the toolbox image' : `${action === 'update' ? 'Update' : action === 'reinstall' ? 'Reinstall' : 'Install'} tools on ${liveServer.name}`}
            </h2>
            <p className="text-[11.5px] text-[var(--rf-mut)] mt-0.5 font-mono">
              {doneCount}/{steps.length} done{failedCount > 0 ? ` · ${failedCount} failed` : ''} · sequential dependency order
            </p>
          </div>
          <div className="flex items-center gap-1.5">
            {running && (
              <button
                type="button"
                onClick={() => {
                  cancelRef.current = true;
                  setCancelled(true);
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[var(--rf-bad)]/50 text-[var(--rf-bad)] font-mono text-[11px] hover:bg-[var(--rf-bad)]/10"
              >
                <Square className="w-3 h-3" aria-hidden="true" />
                Cancel
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close install drawer"
              className="p-1.5 rounded text-[var(--rf-mut)] hover:text-[var(--rf-fg)] hover:bg-[var(--rf-panel2)]"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {isToolbox && (
          <div className="mx-4 mt-3 rounded-md border border-[var(--rf-accent)]/40 bg-[var(--rf-accent)]/10 px-3 py-2.5 text-[12px] text-[var(--rf-fg)]">
            <div className="font-mono font-semibold mb-0.5">Managed by the toolbox image</div>
            <p className="text-[var(--rf-mut)] text-[11.5px]">
              All recon tools are baked into the Kali toolbox container image and cannot be modified at runtime. Use Servers &gt; Kali toolbox to upgrade the image.
            </p>
          </div>
        )}

        {cancelled && !running && (
          <div className="mx-4 mt-3 rounded-md border border-[var(--rf-warn)]/45 bg-[var(--rf-warn)]/10 px-3 py-2 text-[11.5px] text-[var(--rf-warn)]">
            Install queue cancelled. Remaining tools were not started.
          </div>
        )}

        {/* Tool Steps */}
        <div className="flex-1 overflow-y-auto p-4 space-y-2.5">
          {steps.map((step) => {
            const recipe = getGeneratedRecipe(step.tool);
            const isExpanded = expandedTool === step.tool;
            return (
              <div
                key={step.tool}
                className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] overflow-hidden"
                data-testid={`install-step-${step.tool}`}
              >
                <button
                  type="button"
                  onClick={() => setExpandedTool(isExpanded ? null : step.tool)}
                  className="w-full px-3 py-2 flex items-center justify-between gap-2 text-left hover:bg-[var(--rf-panel2)]/40"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    {isExpanded ? (
                      <ChevronDown className="w-3.5 h-3.5 text-[var(--rf-mut)] shrink-0" />
                    ) : (
                      <ChevronRight className="w-3.5 h-3.5 text-[var(--rf-mut)] shrink-0" />
                    )}
                    {step.status === 'running' ? (
                      <Loader2 className="w-3.5 h-3.5 text-[var(--rf-accent)] animate-spin shrink-0" />
                    ) : step.status === 'done' ? (
                      <CheckCircle2 className="w-3.5 h-3.5 text-[var(--rf-ok)] shrink-0" />
                    ) : step.status === 'failed' ? (
                      <AlertTriangle className="w-3.5 h-3.5 text-[var(--rf-bad)] shrink-0" />
                    ) : step.status === 'skipped' ? (
                      <SkipForward className="w-3.5 h-3.5 text-[var(--rf-mut)] shrink-0" />
                    ) : (
                      <span className="w-3.5 h-3.5 rounded-full border border-[var(--rf-line)] shrink-0" />
                    )}
                    <span className="font-mono text-[12px] font-semibold text-[var(--rf-fg)] truncate">
                      {step.tool}
                    </span>
                    {recipe?.needsRoot && (
                      <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded border border-[var(--rf-warn)]/45 bg-[var(--rf-warn)]/10 font-mono text-[9.5px] text-[var(--rf-warn)] shrink-0">
                        <Shield className="w-2.5 h-2.5" aria-hidden="true" />
                        needs sudo
                      </span>
                    )}
                  </div>
                  <div className="font-mono text-[10.5px] text-[var(--rf-mut)] shrink-0">
                    {recipe ? `${recipe.sizeEstimate} · ${recipe.timeEstimate}` : step.status}
                  </div>
                </button>

                {isExpanded && (
                  <div className="border-t border-[var(--rf-line)] px-3 py-2.5 space-y-2">
                    {step.error && (
                      <div className="rounded border border-[var(--rf-bad)]/40 bg-[var(--rf-bad)]/10 px-2.5 py-1.5 text-[11.5px] text-[var(--rf-bad)]">
                        {step.error}
                      </div>
                    )}
                    {recipe?.notes && (
                      <p className="text-[11px] text-[var(--rf-mut)]">{recipe.notes}</p>
                    )}
                    <pre className="max-h-44 overflow-auto rounded bg-[var(--rf-code)] text-[var(--rf-code-fg)] p-2 font-mono text-[10.5px] leading-relaxed whitespace-pre-wrap break-words">
                      {step.logs.length > 0 ? step.logs.join('\n') : 'Waiting in queue...'}
                    </pre>
                    <div className="flex flex-wrap items-center gap-2 pt-0.5">
                      {!isToolbox && step.status === 'failed' && !running && (
                        <>
                          <button
                            type="button"
                            onClick={() => void runQueue([step.tool])}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[var(--rf-accent)]/50 bg-[var(--rf-accent)]/10 text-[var(--rf-accent)] font-mono text-[10.5px] hover:bg-[var(--rf-accent)]/20"
                          >
                            <RotateCcw className="w-3 h-3" aria-hidden="true" />
                            Retry
                          </button>
                          <button
                            type="button"
                            onClick={() => handleSkip(step.tool)}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[var(--rf-line)] text-[var(--rf-mut)] font-mono text-[10.5px] hover:text-[var(--rf-fg)]"
                          >
                            <SkipForward className="w-3 h-3" aria-hidden="true" />
                            Skip
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        onClick={() => void handleCopyManual(step.tool)}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[var(--rf-line)] text-[var(--rf-mut)] font-mono text-[10.5px] hover:text-[var(--rf-fg)]"
                      >
                        <Copy className="w-3 h-3" aria-hidden="true" />
                        {copiedTool === step.tool ? 'Copied' : 'Copy manual commands'}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {/* Footer */}
        <div className="px-4 py-3 border-t border-[var(--rf-line)] flex items-center justify-between gap-2">
          <span className="text-[11px] text-[var(--rf-mut)]">
            {running ? 'Running queued installs one at a time...' : 'Installs are idempotent and safe to re-run.'}
          </span>
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1.5 rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[12px] font-medium text-[var(--rf-fg)] hover:border-[var(--rf-accent)]"
          >
            {running ? 'Run in background' : 'Close'}
          </button>
        </div>
      </div>
    </div>
  );
}
