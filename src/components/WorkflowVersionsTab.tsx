import { useEffect, useMemo, useState } from 'react';
import {
  ReactFlow,
  Background,
  BackgroundVariant,
  Controls,
  type Edge,
  type Node,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import {
  BookmarkPlus,
  Check,
  Copy,
  Eye,
  GitBranch,
  GitCompareArrows,
  Info,
  Pencil,
  Pin,
  Play,
  RotateCcw,
  X,
} from 'lucide-react';
import {
  computeDraftStatusVsLatest,
  diffWorkflowSnapshots,
  type WorkflowVersionDiff,
} from '../shared/versioning';
import type { WorkflowGraph, WorkflowVersionRecord } from '../shared/types';
import { HIDE_REACT_FLOW_ATTRIBUTION } from '../shared/canvasConfig';
import { useReconStore } from '../store/useReconStore';
import { ReconNodeCard } from './ReconNodeCard';

const readOnlyNodeTypes = { reconNode: ReconNodeCard };

function formatRelativeTime(iso: string): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (diffSec < 60) return 'just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return new Date(iso).toLocaleDateString();
}

function creatorLabel(createdBy: WorkflowVersionRecord['createdBy']): string {
  if (createdBy === 'run') return 'Run';
  if (createdBy === 'restore') return 'Restore';
  return 'Checkpoint';
}

function creatorBadgeStyle(createdBy: WorkflowVersionRecord['createdBy']): string {
  if (createdBy === 'run') {
    return 'border-[var(--rf-ok)]/40 text-[var(--rf-ok)] bg-[var(--rf-ok)]/10';
  }
  if (createdBy === 'restore') {
    return 'border-[var(--rf-warn)]/40 text-[var(--rf-warn)] bg-[var(--rf-warn)]/10';
  }
  return 'border-[var(--rf-accent)]/40 text-[var(--rf-accent)] bg-[var(--rf-accent)]/10';
}

function formatJsonValue(v: unknown): string {
  if (v === undefined) return '(unset)';
  if (v === null) return 'null';
  if (typeof v === 'string') return v.length > 80 ? `${v.slice(0, 77)}...` : v || '""';
  if (typeof v === 'boolean' || typeof v === 'number') return String(v);
  try {
    const s = JSON.stringify(v);
    return s.length > 90 ? `${s.slice(0, 87)}...` : s;
  } catch {
    return String(v);
  }
}

function ReadOnlySnapshotModal({
  version,
  onClose,
  onRestore,
}: {
  version: WorkflowVersionRecord;
  onClose: () => void;
  onRestore: () => void;
}) {
  const servers = useReconStore((s) => s.servers);
  const serverNameById = useMemo(() => new Map(servers.map((s) => [s.id, s.name])), [servers]);
  const snap = version.snapshot ?? version.graph;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const rfNodes: Node[] = useMemo(() => {
    if (!snap) return [];
    return snap.nodes.map((n) => ({
      id: n.id,
      type: 'reconNode',
      position: n.position,
      draggable: false,
      selectable: false,
      connectable: false,
      data: {
        ...n.data,
        serverName: n.data.serverId ? (serverNameById.get(n.data.serverId) ?? n.data.serverId) : null,
      },
    }));
  }, [snap, serverNameById]);

  const rfEdges: Edge[] = useMemo(() => {
    if (!snap) return [];
    return snap.edges.map((e) => ({
      id: e.id,
      source: e.source,
      sourceHandle: e.sourceHandle ?? 'out',
      target: e.target,
      targetHandle: e.targetHandle ?? 'in',
      type: 'smoothstep',
    }));
  }, [snap]);

  return (
    <div
      className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={`Read-only view of v${version.number}`}
      data-testid="version-view-modal"
    >
      <div
        className="w-full max-w-5xl rounded-lg border border-[var(--rf-line)] bg-[var(--rf-panel)] shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-4 py-3 border-b border-[var(--rf-line)] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="px-2 py-0.5 rounded bg-[var(--rf-panel2)] border border-[var(--rf-line)] font-mono text-[12px] font-semibold text-[var(--rf-accent)]">
              v{version.number}
            </span>
            <span className="text-[14px] font-semibold text-[var(--rf-fg)] truncate">
              {version.label || `Version v${version.number}`}
            </span>
            <span className="font-mono text-[11px] text-[var(--rf-mut)]">Read-only snapshot</span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onRestore}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-[var(--rf-accent)]/60 bg-[var(--rf-panel2)] text-[12px] font-medium text-[var(--rf-fg)] hover:border-[var(--rf-accent)]"
            >
              <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
              Restore as draft
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close snapshot viewer"
              className="p-1.5 rounded text-[var(--rf-mut)] hover:text-[var(--rf-fg)] hover:bg-[var(--rf-panel2)]"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {snap ? (
          <>
            <div className="px-4 py-2 border-b border-[var(--rf-line)] bg-[var(--rf-bg)]/60 font-mono text-[11.5px] text-[var(--rf-mut)] flex flex-wrap gap-x-4 gap-y-1">
              <span>{snap.nodes.length} nodes · {snap.edges.length} edges</span>
              <span>Exclusions: {(snap.settings?.scopeOut ?? snap.scope.outOfScope).join(', ') || 'none'}</span>
              <span>Schedule: {snap.settings?.schedule ?? 'manual'}</span>
              <span>Hash: {version.hash.slice(0, 12)}</span>
            </div>
            <div className="w-full h-[540px] bg-[var(--rf-bg)] relative">
              <ReactFlow
                nodes={rfNodes}
                edges={rfEdges}
                nodeTypes={readOnlyNodeTypes}
                nodesDraggable={false}
                nodesConnectable={false}
                elementsSelectable={false}
                panOnDrag
                zoomOnScroll
                fitView
                fitViewOptions={{ padding: 0.2 }}
                proOptions={{ hideAttribution: HIDE_REACT_FLOW_ATTRIBUTION }}
              >
                <Background variant={BackgroundVariant.Dots} gap={20} size={1} color="var(--rf-line)" />
                <Controls showInteractive={false} />
              </ReactFlow>
            </div>
          </>
        ) : (
          <div className="p-8 text-center text-[13px] text-[var(--rf-mut)]">
            Snapshot data unavailable for this version.
          </div>
        )}
      </div>
    </div>
  );
}

function CompareVersionsModal({
  workflow,
  versions,
  initialRightId,
  initialLeftId,
  onClose,
}: {
  workflow: WorkflowGraph;
  versions: WorkflowVersionRecord[];
  initialLeftId: string;
  initialRightId: string;
  onClose: () => void;
}) {
  const servers = useReconStore((s) => s.servers);
  const serverNameById = useMemo(() => new Map(servers.map((s) => [s.id, s.name])), [servers]);
  const [leftId, setLeftId] = useState(initialLeftId);
  const [rightId, setRightId] = useState(initialRightId);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const resolveSnapshot = (id: string): WorkflowGraph | null => {
    if (id === '__draft__') return workflow;
    const found = versions.find((v) => v.id === id);
    return found?.snapshot ?? found?.graph ?? null;
  };

  const labelForId = (id: string): string => {
    if (id === '__draft__') return 'Current draft';
    const found = versions.find((v) => v.id === id);
    if (!found) return 'Unknown';
    return `v${found.number}${found.label ? ` — ${found.label}` : ''}`;
  };

  const leftSnap = resolveSnapshot(leftId);
  const rightSnap = resolveSnapshot(rightId);

  const diff: WorkflowVersionDiff | null = useMemo(() => {
    if (!rightSnap) return null;
    return diffWorkflowSnapshots(leftSnap, rightSnap);
  }, [leftSnap, rightSnap]);

  const options = [
    { id: '__draft__', label: 'Current draft' },
    ...versions.map((v) => ({
      id: v.id,
      label: `v${v.number}${v.label ? ` — ${v.label}` : ''} (${creatorLabel(v.createdBy)})`,
    })),
  ];

  const resolveServerName = (id: string | null) =>
    id ? (serverNameById.get(id) ?? id) : 'unassigned';

  return (
    <div
      className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Compare workflow versions"
      data-testid="version-compare-modal"
    >
      <div
        className="w-full max-w-4xl max-h-[85vh] rounded-lg border border-[var(--rf-line)] bg-[var(--rf-panel)] shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-4 py-3 border-b border-[var(--rf-line)] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <GitCompareArrows className="w-4 h-4 text-[var(--rf-accent)]" aria-hidden="true" />
            <h3 className="text-[14px] font-semibold text-[var(--rf-fg)]">Compare versions</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close compare dialog"
            className="p-1.5 rounded text-[var(--rf-mut)] hover:text-[var(--rf-fg)] hover:bg-[var(--rf-panel2)]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Selector bar */}
        <div className="px-4 py-3 border-b border-[var(--rf-line)] bg-[var(--rf-bg)]/60 grid grid-cols-1 sm:grid-cols-2 gap-3">
          <label className="space-y-1 text-[11.5px] font-mono text-[var(--rf-mut)]">
            <span>Base (left)</span>
            <select
              value={leftId}
              onChange={(e) => setLeftId(e.target.value)}
              aria-label="Base version"
              className="w-full px-2.5 py-1.5 rounded border border-[var(--rf-line)] bg-[var(--rf-panel)] text-[12.5px] text-[var(--rf-fg)]"
            >
              {options.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>
          <label className="space-y-1 text-[11.5px] font-mono text-[var(--rf-mut)]">
            <span>Target (right)</span>
            <select
              value={rightId}
              onChange={(e) => setRightId(e.target.value)}
              aria-label="Target version"
              className="w-full px-2.5 py-1.5 rounded border border-[var(--rf-line)] bg-[var(--rf-panel)] text-[12.5px] text-[var(--rf-fg)]"
            >
              {options.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {!diff || !diff.hasFunctionalChanges ? (
            <div className="rounded-lg border border-[var(--rf-line)] bg-[var(--rf-bg)] p-6 text-center text-[13px] text-[var(--rf-mut)]">
              No functional differences between <span className="font-mono text-[var(--rf-fg)]">{labelForId(leftId)}</span> and{' '}
              <span className="font-mono text-[var(--rf-fg)]">{labelForId(rightId)}</span> (positions/cosmetic changes are excluded).
            </div>
          ) : (
            <>
              <div className="px-3 py-2 rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] font-mono text-[12px] text-[var(--rf-fg)]">
                Summary: {diff.summary}
              </div>

              {/* Nodes Diff */}
              {(diff.addedNodes.length > 0 || diff.removedNodes.length > 0 || diff.modifiedNodes.length > 0) && (
                <section className="space-y-2">
                  <h4 className="font-mono text-[11px] uppercase tracking-wider text-[var(--rf-mut)]">
                    Nodes & Configuration
                  </h4>
                  <div className="space-y-2">
                    {diff.addedNodes.map((n) => (
                      <div
                        key={`add-${n.id}`}
                        className="rounded-md border border-[var(--rf-ok)]/40 bg-[var(--rf-ok)]/10 px-3 py-2 text-[12.5px]"
                      >
                        <div className="font-mono text-[var(--rf-ok)] font-medium">
                          + Added node: {n.data.label} ({n.data.type})
                        </div>
                        <div className="mt-0.5 font-mono text-[11px] text-[var(--rf-mut)]">
                          Server: {resolveServerName(n.data.serverId)}
                        </div>
                      </div>
                    ))}
                    {diff.removedNodes.map((n) => (
                      <div
                        key={`rem-${n.id}`}
                        className="rounded-md border border-[var(--rf-bad)]/40 bg-[var(--rf-bad)]/10 px-3 py-2 text-[12.5px]"
                      >
                        <div className="font-mono text-[var(--rf-bad)] font-medium">
                          - Removed node: {n.data.label} ({n.data.type})
                        </div>
                      </div>
                    ))}
                    {diff.modifiedNodes.map((mod) => (
                      <div
                        key={`mod-${mod.nodeId}`}
                        className="rounded-md border border-[var(--rf-warn)]/40 bg-[var(--rf-bg)] px-3 py-2.5 space-y-1.5"
                      >
                        <div className="font-mono text-[12.5px] font-medium text-[var(--rf-warn)]">
                          ~ Modified node: {mod.label} ({mod.nodeType})
                        </div>
                        {mod.serverChanged && (
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 font-mono text-[11.5px]">
                            <div className="px-2 py-1 rounded bg-[var(--rf-bad)]/10 text-[var(--rf-bad)]">
                              server: {resolveServerName(mod.serverChanged.from)}
                            </div>
                            <div className="px-2 py-1 rounded bg-[var(--rf-ok)]/10 text-[var(--rf-ok)]">
                              server: {resolveServerName(mod.serverChanged.to)}
                            </div>
                          </div>
                        )}
                        {mod.changedFields.map((f) => (
                          <div key={f.key} className="grid grid-cols-1 sm:grid-cols-2 gap-2 font-mono text-[11.5px]">
                            <div className="px-2 py-1 rounded bg-[var(--rf-bad)]/10 text-[var(--rf-bad)] break-all">
                              - {f.key}: {formatJsonValue(f.from)}
                            </div>
                            <div className="px-2 py-1 rounded bg-[var(--rf-ok)]/10 text-[var(--rf-ok)] break-all">
                              + {f.key}: {formatJsonValue(f.to)}
                            </div>
                          </div>
                        ))}
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {/* Edges Diff */}
              {(diff.addedEdges.length > 0 || diff.removedEdges.length > 0) && (
                <section className="space-y-2">
                  <h4 className="font-mono text-[11px] uppercase tracking-wider text-[var(--rf-mut)]">
                    Connections
                  </h4>
                  <div className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] p-3 font-mono text-[11.5px] space-y-1">
                    {diff.addedEdges.map((e) => (
                      <div key={`ae-${e.id}`} className="text-[var(--rf-ok)]">
                        + {e.source} → {e.target}
                      </div>
                    ))}
                    {diff.removedEdges.map((e) => (
                      <div key={`re-${e.id}`} className="text-[var(--rf-bad)]">
                        - {e.source} → {e.target}
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {/* Scope Diff */}
              {(diff.scopeAddedIn.length > 0 ||
                diff.scopeRemovedIn.length > 0 ||
                diff.scopeAddedOut.length > 0 ||
                diff.scopeRemovedOut.length > 0) && (
                <section className="space-y-2">
                  <h4 className="font-mono text-[11px] uppercase tracking-wider text-[var(--rf-mut)]">
                    Scope rules
                  </h4>
                  <div className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] p-3 font-mono text-[11.5px] space-y-1">
                    {diff.scopeAddedIn.map((s) => (
                      <div key={`si-${s}`} className="text-[var(--rf-ok)]">
                        + In-scope: {s}
                      </div>
                    ))}
                    {diff.scopeRemovedIn.map((s) => (
                      <div key={`sri-${s}`} className="text-[var(--rf-bad)]">
                        - In-scope: {s}
                      </div>
                    ))}
                    {diff.scopeAddedOut.map((s) => (
                      <div key={`so-${s}`} className="text-[var(--rf-ok)]">
                        + Out-of-scope: {s}
                      </div>
                    ))}
                    {diff.scopeRemovedOut.map((s) => (
                      <div key={`sro-${s}`} className="text-[var(--rf-bad)]">
                        - Out-of-scope: {s}
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {/* Settings Diff */}
              {diff.settingsChanges.length > 0 && (
                <section className="space-y-2">
                  <h4 className="font-mono text-[11px] uppercase tracking-wider text-[var(--rf-mut)]">
                    Workflow settings
                  </h4>
                  <div className="space-y-1.5">
                    {diff.settingsChanges.map((sc) => (
                      <div
                        key={sc.key}
                        className="grid grid-cols-1 sm:grid-cols-2 gap-2 font-mono text-[11.5px]"
                      >
                        <div className="px-2.5 py-1.5 rounded border border-[var(--rf-bad)]/30 bg-[var(--rf-bad)]/10 text-[var(--rf-bad)] break-all">
                          - {sc.label}: {formatJsonValue(sc.from)}
                        </div>
                        <div className="px-2.5 py-1.5 rounded border border-[var(--rf-ok)]/30 bg-[var(--rf-ok)]/10 text-[var(--rf-ok)] break-all">
                          + {sc.label}: {formatJsonValue(sc.to)}
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

export function WorkflowVersionsTab() {
  const workflow = useReconStore((s) => s.workflow);
  const activeRun = useReconStore((s) => s.activeRun);
  const versions = useReconStore((s) => s.workflowVersions);
  const loading = useReconStore((s) => s.workflowVersionsLoading);
  const focusedVersionId = useReconStore((s) => s.focusedVersionId);
  const setFocusedVersionId = useReconStore((s) => s.setFocusedVersionId);
  const loadWorkflowVersions = useReconStore((s) => s.loadWorkflowVersions);
  const createWorkflowCheckpoint = useReconStore((s) => s.createWorkflowCheckpoint);
  const renameWorkflowVersion = useReconStore((s) => s.renameWorkflowVersion);
  const restoreWorkflowVersion = useReconStore((s) => s.restoreWorkflowVersion);
  const duplicateWorkflowFromVersion = useReconStore((s) => s.duplicateWorkflowFromVersion);
  const setWorkflowTab = useReconStore((s) => s.setWorkflowTab);
  const openWorkflow = useReconStore((s) => s.openWorkflow);
  const runWorkflow = useReconStore((s) => s.runWorkflow);

  const [checkpointOpen, setCheckpointOpen] = useState(false);
  const [checkpointLabel, setCheckpointLabel] = useState('');
  const [creatingCheckpoint, setCreatingCheckpoint] = useState(false);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editLabel, setEditLabel] = useState('');
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [duplicatingId, setDuplicatingId] = useState<string | null>(null);

  const [viewingVersion, setViewingVersion] = useState<WorkflowVersionRecord | null>(null);
  const [comparePair, setComparePair] = useState<{ leftId: string; rightId: string } | null>(null);

  // Refresh versions ONLY when opening the Versions tab or switching workflows — NEVER on draft autosave edits
  const workflowId = workflow?.id ?? null;
  useEffect(() => {
    if (!workflowId) return;
    void loadWorkflowVersions(workflowId);
  }, [workflowId, loadWorkflowVersions]);

  const draftStatus = useMemo(() => {
    if (!workflow) return null;
    return computeDraftStatusVsLatest(workflow, versions[0] ?? null);
  }, [workflow, versions]);

  if (!workflow || !draftStatus) return null;

  const isRunActive =
    activeRun?.workflowId === workflow.id &&
    (activeRun.status === 'running' || activeRun.status === 'paused' || activeRun.status === 'queued');
  const pinnedVersionId = workflow.settings?.schedulePinnedVersionId ?? null;

  const handleCreateCheckpoint = async () => {
    setCreatingCheckpoint(true);
    try {
      await createWorkflowCheckpoint(workflow.id, checkpointLabel.trim() || null);
      setCheckpointLabel('');
      setCheckpointOpen(false);
    } finally {
      setCreatingCheckpoint(false);
    }
  };

  const handleSaveRename = async (versionId: string) => {
    await renameWorkflowVersion(workflow.id, versionId, editLabel.trim() || null);
    setEditingId(null);
    setEditLabel('');
  };

  const handleRestore = async (versionId: string) => {
    setRestoringId(versionId);
    try {
      await restoreWorkflowVersion(workflow.id, versionId);
      setViewingVersion(null);
    } finally {
      setRestoringId(null);
    }
  };

  const handleDuplicate = async (versionId: string) => {
    setDuplicatingId(versionId);
    try {
      const copy = await duplicateWorkflowFromVersion(workflow.id, versionId);
      if (copy) {
        await openWorkflow(copy.id, 'graph');
      }
    } finally {
      setDuplicatingId(null);
    }
  };

  return (
    <div className="flex-1 min-h-0 overflow-y-auto bg-[var(--rf-bg)] p-6" data-testid="workflow-versions-tab">
      <div className="max-w-5xl mx-auto space-y-5">
        {/* Header */}
        <div className="flex items-start justify-between gap-4 border-b border-[var(--rf-line)] pb-4">
          <div className="min-w-0 flex-1">
            <h2 className="text-[16px] font-semibold text-[var(--rf-fg)]">Versions — {workflow.name}</h2>
            <p className="mt-1 text-[12.5px] text-[var(--rf-mut)] max-w-2xl">
              Immutable snapshots created when a run starts, when you create a checkpoint, or before restoring over unsaved draft changes. Autosave updates only the working draft.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void runWorkflow({ mode: 'all' })}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[12.5px] font-medium whitespace-nowrap shrink-0"
          >
            <Play className="w-3.5 h-3.5 fill-current" aria-hidden="true" />
            Run draft
          </button>
        </div>

        {/* Running Version Isolation Banner */}
        {isRunActive && activeRun?.versionNumber && (
          <div
            data-testid="active-run-draft-banner"
            className="rounded-lg border border-[var(--rf-accent)]/50 bg-[var(--rf-accent)]/10 px-4 py-2.5 flex items-center gap-2.5 text-[12.5px] text-[var(--rf-fg)]"
          >
            <Info className="w-4 h-4 text-[var(--rf-accent)] shrink-0" aria-hidden="true" />
            <span>
              You are editing the draft. The running version is{' '}
              <strong className="font-mono text-[var(--rf-accent)]">v{activeRun.versionNumber}</strong> and will not change.
            </span>
          </div>
        )}

        {/* Top Row: Working Draft (always first, clearly NOT a version) */}
        <div
          data-testid="versions-draft-row"
          className="rounded-lg border border-[var(--rf-accent)]/40 bg-[var(--rf-panel)] p-4 space-y-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-1 min-w-0">
              <div className="flex items-center gap-2.5 flex-wrap">
                <span className="px-2 py-0.5 rounded border border-[var(--rf-accent)]/60 bg-[var(--rf-bg)] font-mono text-[11px] font-semibold uppercase tracking-wide text-[var(--rf-accent)]">
                  Draft
                </span>
                <span className="text-[13.5px] font-semibold text-[var(--rf-fg)]" data-testid="draft-status-headline">
                  {draftStatus.headline}
                </span>
              </div>
              <p className="font-mono text-[11.5px] text-[var(--rf-mut)]">{draftStatus.detail}</p>
            </div>

            <div className="flex items-center gap-2 flex-wrap shrink-0">
              {versions.length > 0 && draftStatus.hasChanges && (
                <button
                  type="button"
                  onClick={() => setComparePair({ leftId: versions[0]!.id, rightId: '__draft__' })}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[12px] text-[var(--rf-fg)] hover:border-[var(--rf-accent)]"
                >
                  <GitCompareArrows className="w-3.5 h-3.5" aria-hidden="true" />
                  Compare with v{versions[0]!.number}
                </button>
              )}
              <button
                type="button"
                data-testid="create-checkpoint-btn"
                onClick={() => setCheckpointOpen((o) => !o)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-[var(--rf-accent)]/60 bg-[var(--rf-panel2)] text-[12px] font-medium text-[var(--rf-fg)] hover:border-[var(--rf-accent)]"
              >
                <BookmarkPlus className="w-3.5 h-3.5 text-[var(--rf-accent)]" aria-hidden="true" />
                Create checkpoint
              </button>
            </div>
          </div>

          {checkpointOpen && (
            <div className="pt-3 border-t border-[var(--rf-line)] flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={checkpointLabel}
                onChange={(e) => setCheckpointLabel(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void handleCreateCheckpoint();
                  if (e.key === 'Escape') setCheckpointOpen(false);
                }}
                placeholder="Optional checkpoint label (e.g. Before adding nuclei)"
                aria-label="Checkpoint label"
                data-testid="checkpoint-label-input"
                className="flex-1 min-w-[220px] px-3 py-1.5 rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[12.5px] text-[var(--rf-fg)] focus:border-[var(--rf-accent)] focus:outline-none"
                autoFocus
              />
              <button
                type="button"
                disabled={creatingCheckpoint}
                data-testid="confirm-checkpoint-btn"
                onClick={() => void handleCreateCheckpoint()}
                className="px-3 py-1.5 rounded bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[12px] font-medium disabled:opacity-50"
              >
                {creatingCheckpoint ? 'Creating…' : 'Save checkpoint'}
              </button>
              <button
                type="button"
                onClick={() => setCheckpointOpen(false)}
                className="px-2.5 py-1.5 rounded border border-[var(--rf-line)] text-[12px] text-[var(--rf-mut)] hover:text-[var(--rf-fg)]"
              >
                Cancel
              </button>
            </div>
          )}
        </div>

        {/* Version History List (newest first) */}
        {loading ? (
          <div className="py-12 text-center font-mono text-[12.5px] text-[var(--rf-mut)]">
            Loading versions…
          </div>
        ) : versions.length === 0 ? (
          <div
            data-testid="versions-empty-state"
            className="rounded-lg border border-dashed border-[var(--rf-line)] bg-[var(--rf-panel)] p-10 text-center space-y-2"
          >
            <GitBranch className="w-5 h-5 text-[var(--rf-mut)] mx-auto" aria-hidden="true" />
            <h3 className="text-[14px] font-semibold text-[var(--rf-fg)]">No versions yet</h3>
            <p className="text-[12.5px] text-[var(--rf-mut)] max-w-md mx-auto">
              Edits autosave to your draft without creating version clutter. Start a run or click{' '}
              <strong className="text-[var(--rf-fg)]">Create checkpoint</strong> to capture <span className="font-mono">v1</span>.
            </p>
          </div>
        ) : (
          <div className="space-y-2.5" data-testid="versions-list">
            {versions.map((ver, index) => {
              const prevVer = versions[index + 1] ?? null;
              const isFocused = focusedVersionId === ver.id;
              const isPinned = pinnedVersionId === ver.id;
              const isEditing = editingId === ver.id;
              const runCount = ver.runCount ?? 0;

              return (
                <div
                  key={ver.id}
                  data-testid={`version-row-v${ver.number}`}
                  onClick={() => {
                    if (isFocused) setFocusedVersionId(null);
                  }}
                  className={`rounded-lg border bg-[var(--rf-panel)] p-4 space-y-2.5 transition-colors ${
                    isFocused
                      ? 'border-[var(--rf-accent)] ring-1 ring-[var(--rf-accent)]/40'
                      : 'border-[var(--rf-line)]'
                  }`}
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="space-y-1 min-w-0 flex-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[var(--rf-panel2)] border border-[var(--rf-line)] font-mono text-[12px] font-semibold text-[var(--rf-accent)]">
                          v{ver.number}
                        </span>
                        <span
                          className={`px-1.5 py-0.5 rounded border font-mono text-[10.5px] ${creatorBadgeStyle(ver.createdBy)}`}
                        >
                          {creatorLabel(ver.createdBy)}
                        </span>
                        {isPinned && (
                          <span
                            data-testid={`version-pinned-badge-v${ver.number}`}
                            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-[var(--rf-accent)]/50 bg-[var(--rf-accent)]/10 font-mono text-[10.5px] text-[var(--rf-accent)]"
                          >
                            <Pin className="w-2.5 h-2.5" aria-hidden="true" />
                            Pinned schedule
                          </span>
                        )}
                        <span
                          className="font-mono text-[11px] text-[var(--rf-mut)]"
                          title={new Date(ver.createdAt).toLocaleString()}
                        >
                          {formatRelativeTime(ver.createdAt)} · {new Date(ver.createdAt).toLocaleString()}
                        </span>
                      </div>

                      {/* Editable Label */}
                      {isEditing ? (
                        <div className="flex items-center gap-1.5 pt-1">
                          <input
                            type="text"
                            value={editLabel}
                            onChange={(e) => setEditLabel(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') void handleSaveRename(ver.id);
                              if (e.key === 'Escape') setEditingId(null);
                            }}
                            placeholder="Add a label for this version..."
                            aria-label={`Label for v${ver.number}`}
                            data-testid={`rename-version-input-v${ver.number}`}
                            className="px-2.5 py-1 rounded border border-[var(--rf-accent)] bg-[var(--rf-bg)] text-[12.5px] text-[var(--rf-fg)] focus:outline-none w-72 max-w-full"
                            autoFocus
                          />
                          <button
                            type="button"
                            onClick={() => void handleSaveRename(ver.id)}
                            className="p-1.5 rounded bg-[var(--rf-accent)] text-[var(--rf-accent-fg)]"
                            aria-label="Save label"
                          >
                            <Check className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingId(null)}
                            className="p-1.5 rounded border border-[var(--rf-line)] text-[var(--rf-mut)] hover:text-[var(--rf-fg)]"
                            aria-label="Cancel rename"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ) : (
                        ver.label && (
                          <div className="text-[13px] font-medium text-[var(--rf-fg)] break-words">
                            {ver.label}
                          </div>
                        )
                      )}

                      {/* Change Summary + Linked Runs */}
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11.5px] text-[var(--rf-mut)]">
                        <span>{ver.changeSummary || `${ver.nodeCount} nodes · ${ver.edgeCount} edges`}</span>
                        <span>·</span>
                        {runCount > 0 ? (
                          <button
                            type="button"
                            onClick={() => setWorkflowTab('runs')}
                            className="text-[var(--rf-accent)] hover:underline"
                          >
                            {runCount} {runCount === 1 ? 'run' : 'runs'}
                            {ver.lastRunStatus ? `, last: ${ver.lastRunStatus}` : ''}
                          </button>
                        ) : (
                          <span>0 runs</span>
                        )}
                      </div>
                    </div>

                    {/* Row Actions */}
                    <div className="flex items-center gap-1.5 flex-wrap shrink-0">
                      <button
                        type="button"
                        onClick={() => setViewingVersion(ver)}
                        data-testid={`version-view-btn-v${ver.number}`}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[11.5px] text-[var(--rf-fg)] hover:border-[var(--rf-accent)]"
                      >
                        <Eye className="w-3 h-3" aria-hidden="true" />
                        View
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setComparePair({
                            leftId: prevVer ? prevVer.id : ver.id,
                            rightId: prevVer ? ver.id : '__draft__',
                          })
                        }
                        data-testid={`version-compare-btn-v${ver.number}`}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[11.5px] text-[var(--rf-fg)] hover:border-[var(--rf-accent)]"
                      >
                        <GitCompareArrows className="w-3 h-3" aria-hidden="true" />
                        Compare
                      </button>
                      <button
                        type="button"
                        disabled={restoringId === ver.id}
                        onClick={() => void handleRestore(ver.id)}
                        data-testid={`version-restore-btn-v${ver.number}`}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[var(--rf-accent)]/60 bg-[var(--rf-panel2)] text-[11.5px] font-medium text-[var(--rf-fg)] hover:border-[var(--rf-accent)] disabled:opacity-40"
                      >
                        <RotateCcw className="w-3 h-3" aria-hidden="true" />
                        {restoringId === ver.id ? 'Restoring…' : 'Restore as draft'}
                      </button>
                      <button
                        type="button"
                        disabled={duplicatingId === ver.id}
                        onClick={() => void handleDuplicate(ver.id)}
                        data-testid={`version-duplicate-btn-v${ver.number}`}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[11.5px] text-[var(--rf-fg)] hover:border-[var(--rf-accent)] disabled:opacity-40"
                      >
                        <Copy className="w-3 h-3" aria-hidden="true" />
                        Duplicate
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingId(ver.id);
                          setEditLabel(ver.label ?? '');
                        }}
                        data-testid={`version-rename-btn-v${ver.number}`}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[11.5px] text-[var(--rf-mut)] hover:text-[var(--rf-fg)] hover:border-[var(--rf-accent)]"
                        title="Rename version label"
                      >
                        <Pencil className="w-3 h-3" aria-hidden="true" />
                        Rename
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {viewingVersion && (
        <ReadOnlySnapshotModal
          version={viewingVersion}
          onClose={() => setViewingVersion(null)}
          onRestore={() => void handleRestore(viewingVersion.id)}
        />
      )}

      {comparePair && (
        <CompareVersionsModal
          workflow={workflow}
          versions={versions}
          initialLeftId={comparePair.leftId}
          initialRightId={comparePair.rightId}
          onClose={() => setComparePair(null)}
        />
      )}
    </div>
  );
}
