import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ReactFlow,
  Background,
  Controls,
  MiniMap,
  useReactFlow,
  type Connection,
  type OnEdgesChange,
  type OnNodesChange,
  type Node,
  type Edge,
  BackgroundVariant,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import {
  Undo2,
  Redo2,
  LayoutGrid,
  Upload,
  Download,
  Command,
  Pause,
  Play,
  ShieldCheck,
  Search,
  ChevronLeft,
  ChevronRight,
  RotateCcw,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  Save,
  Cloud,
  AlertTriangle,
} from 'lucide-react';
import { ALL_NODE_PLUGINS, NODE_CATEGORIES, arePortTypesCompatible, getNodePlugin } from '../shared/nodes';
import { formatDurationCompact } from '../shared/progress';
import type { WorkflowEdgeInstance, WorkflowNodeInstance } from '../shared/types';
import { useReconStore, type AppView } from '../store/useReconStore';
import { ReconNodeCard } from './ReconNodeCard';
import { NodeInspector } from './NodeInspector';
import { RunConsole } from './RunConsole';
import { WorkflowSettingsPanel } from './WorkflowSettingsPanel';
import { CloudVersionHistoryModal } from './CloudVersionHistoryModal';

const NAV_TARGET_LABELS: Record<AppView, string> = {
  workspace: 'Workspace',
  workflow: 'Workflow',
  servers: 'Servers',
  runs: 'Runs',
  templates: 'Templates',
  settings: 'Settings',
};

const nodeTypes = { reconNode: ReconNodeCard };

function CanvasAutoFit({ fitKey }: { fitKey: string }) {
  const { fitView } = useReactFlow();
  const lastFitRef = useRef<string>('');
  useEffect(() => {
    if (!fitKey || lastFitRef.current === fitKey) return;
    lastFitRef.current = fitKey;
    const raf = requestAnimationFrame(() => {
      void fitView({ padding: 0.14, duration: 120 });
    });
    return () => cancelAnimationFrame(raf);
  }, [fitKey, fitView]);
  return null;
}

function WorkflowRunsTab() {
  const workflow = useReconStore((s) => s.workflow);
  const runs = useReconStore((s) => s.runs);
  const selectRun = useReconStore((s) => s.selectRun);
  const retryRunFromFailedNode = useReconStore((s) => s.retryRunFromFailedNode);
  const runWorkflow = useReconStore((s) => s.runWorkflow);

  const workflowRuns = useMemo(
    () => (workflow ? runs.filter((r) => r.workflowId === workflow.id) : []),
    [runs, workflow],
  );

  if (!workflow) return null;

  return (
    <div className="flex-1 min-h-0 overflow-y-auto bg-[var(--rf-bg)] p-6" data-testid="workflow-runs-tab">
      <div className="max-w-5xl mx-auto space-y-4">
        <div className="flex items-center justify-between gap-3 border-b border-[var(--rf-line)] pb-4">
          <div>
            <h2 className="text-[16px] font-semibold text-[var(--rf-fg)]">Run history — {workflow.name}</h2>
            <p className="mt-0.5 text-[12.5px] text-[var(--rf-mut)]">
              Every execution snapshots the workflow graph, scope rules, and limits.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void runWorkflow({ mode: 'all' })}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[12.5px] font-medium"
          >
            <Play className="w-3.5 h-3.5 fill-current" aria-hidden="true" />
            Run now
          </button>
        </div>

        {workflowRuns.length === 0 ? (
          <div className="rounded-lg border border-[var(--rf-line)] bg-[var(--rf-panel)] p-8 text-center text-[13px] text-[var(--rf-mut)]">
            No runs recorded for this workflow yet.
          </div>
        ) : (
          <div className="rounded-lg border border-[var(--rf-line)] bg-[var(--rf-panel)] overflow-hidden">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[var(--rf-line)] font-mono text-[10.5px] uppercase tracking-wider text-[var(--rf-mut)] bg-[var(--rf-bg)]/40">
                  <th className="py-2.5 px-4">Run</th>
                  <th className="py-2.5 px-3">Trigger</th>
                  <th className="py-2.5 px-3">Status</th>
                  <th className="py-2.5 px-3">Progress / Duration</th>
                  <th className="py-2.5 px-3">Results</th>
                  <th className="py-2.5 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--rf-line)] text-[12.5px]">
                {workflowRuns.map((run) => {
                  const counts = run.counts ?? { subdomains: 0, urls: 0, findings: 0, emails: 0 };
                  return (
                    <tr key={run.id} className="hover:bg-[var(--rf-panel2)]/40">
                      <td className="py-3 px-4 font-mono">
                        <div className="text-[var(--rf-fg)]">{run.id}</div>
                        <div className="text-[11px] text-[var(--rf-mut)]">
                          {new Date(run.startedAt).toLocaleString()}
                        </div>
                      </td>
                      <td className="py-3 px-3 font-mono text-[11.5px] text-[var(--rf-mut)]">
                        {run.trigger ?? 'manual'}
                      </td>
                      <td className="py-3 px-3">
                        <span
                          className={`inline-flex px-2 py-0.5 rounded-full border font-mono text-[11px] ${
                            run.status === 'done'
                              ? 'border-[var(--rf-ok)]/50 text-[var(--rf-ok)]'
                              : run.status === 'failed'
                                ? 'border-[var(--rf-bad)]/50 text-[var(--rf-bad)]'
                                : run.status === 'running'
                                  ? 'border-[var(--rf-accent)]/60 text-[var(--rf-accent)]'
                                  : 'border-[var(--rf-line)] text-[var(--rf-mut)]'
                          }`}
                        >
                          {run.status}
                        </span>
                      </td>
                      <td className="py-3 px-3 font-mono text-[11.5px] text-[var(--rf-mut)] tabular-nums">
                        <div>{run.progress ?? (run.status === 'done' ? 100 : 0)}%</div>
                        <div>{run.durationMs ? formatDurationCompact(run.durationMs) : 'in progress'}</div>
                      </td>
                      <td className="py-3 px-3 font-mono text-[11.5px] text-[var(--rf-mut)] tabular-nums">
                        {counts.subdomains} subs · {counts.urls} URLs · {counts.findings} findings
                        {run.totalDroppedOutOfScope > 0 && (
                          <span className="ml-1.5 text-[var(--rf-warn)]">
                            ({run.totalDroppedOutOfScope} out-of-scope dropped)
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap space-x-1.5">
                        {run.status === 'failed' && run.failedNodeId && (
                          <button
                            type="button"
                            onClick={() => void retryRunFromFailedNode(run.id)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[12px] text-[var(--rf-fg)] hover:border-[var(--rf-accent)]"
                          >
                            <RotateCcw className="w-3 h-3" aria-hidden="true" />
                            Retry from {run.failedNodeLabel ?? 'failed'}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => selectRun(run.id)}
                          className="px-2.5 py-1 rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[12px] text-[var(--rf-fg)] hover:border-[var(--rf-accent)]"
                        >
                          Inspect
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

export function WorkflowEditor() {
  const workflow = useReconStore((s) => s.workflow);
  const workflowSummaries = useReconStore((s) => s.workflowSummaries);
  const workflowTab = useReconStore((s) => s.workflowTab);
  const setWorkflowTab = useReconStore((s) => s.setWorkflowTab);
  const selectedNodeId = useReconStore((s) => s.selectedNodeId);
  const activeRun = useReconStore((s) => s.activeRun);
  const edgeStyle = useReconStore((s) => s.edgeStyle);
  const past = useReconStore((s) => s.past);
  const future = useReconStore((s) => s.future);
  const servers = useReconStore((s) => s.servers);
  const setNodesAndEdges = useReconStore((s) => s.setNodesAndEdges);
  const addNode = useReconStore((s) => s.addNode);
  const setSelectedNodeId = useReconStore((s) => s.setSelectedNodeId);
  const undo = useReconStore((s) => s.undo);
  const redo = useReconStore((s) => s.redo);
  const autoLayout = useReconStore((s) => s.autoLayout);
  const setCommandPaletteOpen = useReconStore((s) => s.setCommandPaletteOpen);
  const requestWorkflowExit = useReconStore((s) => s.requestWorkflowExit);
  const pendingNavigationTarget = useReconStore((s) => s.pendingNavigationTarget);
  const cancelWorkflowExit = useReconStore((s) => s.cancelWorkflowExit);
  const confirmSaveAndExit = useReconStore((s) => s.confirmSaveAndExit);
  const discardChangesAndExit = useReconStore((s) => s.discardChangesAndExit);
  const hasUnsavedChanges = useReconStore((s) => s.hasUnsavedChanges);
  const saveWorkflowNow = useReconStore((s) => s.saveWorkflowNow);
  const setCloudHistoryOpen = useReconStore((s) => s.setCloudHistoryOpen);
  const pauseActiveRun = useReconStore((s) => s.pauseActiveRun);
  const resumeActiveRun = useReconStore((s) => s.resumeActiveRun);
  const importWorkflowJson = useReconStore((s) => s.importWorkflowJson);
  const setToast = useReconStore((s) => s.setToast);

  const [paletteSearch, setPaletteSearch] = useState('');
  const [measuredMap, setMeasuredMap] = useState<Record<string, { width?: number; height?: number }>>({});
  const [layoutSeq, setLayoutSeq] = useState(0);
  const [savingExit, setSavingExit] = useState(false);
  const importInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!pendingNavigationTarget) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !savingExit) {
        cancelWorkflowExit();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [pendingNavigationTarget, savingExit, cancelWorkflowExit]);

  // Side pane sizing & minimize / hover-peek drawer state
  const PANE_STORAGE_KEY = 'reconflow.editor.panes.v1';
  const [paletteWidth, setPaletteWidth] = useState<number>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(PANE_STORAGE_KEY) || '{}') as { paletteWidth?: number };
      if (typeof saved.paletteWidth === 'number' && saved.paletteWidth >= 140 && saved.paletteWidth <= 320) {
        return saved.paletteWidth;
      }
    } catch {
      // ignore storage errors
    }
    return 172;
  });
  const [inspectorWidth, setInspectorWidth] = useState<number>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(PANE_STORAGE_KEY) || '{}') as { inspectorWidth?: number };
      if (typeof saved.inspectorWidth === 'number' && saved.inspectorWidth >= 200 && saved.inspectorWidth <= 460) {
        return saved.inspectorWidth;
      }
    } catch {
      // ignore storage errors
    }
    return 276;
  });
  const [paletteCollapsed, setPaletteCollapsed] = useState<boolean>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(PANE_STORAGE_KEY) || '{}') as { paletteCollapsed?: boolean };
      return Boolean(saved.paletteCollapsed);
    } catch {
      return false;
    }
  });
  const [inspectorCollapsed, setInspectorCollapsed] = useState<boolean>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(PANE_STORAGE_KEY) || '{}') as { inspectorCollapsed?: boolean };
      return Boolean(saved.inspectorCollapsed);
    } catch {
      return false;
    }
  });
  const [palettePeekOpen, setPalettePeekOpen] = useState(false);
  const [inspectorPeekOpen, setInspectorPeekOpen] = useState(false);
  const [resizingSide, setResizingSide] = useState<'left' | 'right' | null>(null);

  const paletteLeaveTimerRef = useRef<number | null>(null);
  const inspectorLeaveTimerRef = useRef<number | null>(null);
  const paletteSearchFocusedRef = useRef(false);

  useEffect(() => {
    try {
      localStorage.setItem(
        PANE_STORAGE_KEY,
        JSON.stringify({ paletteWidth, inspectorWidth, paletteCollapsed, inspectorCollapsed }),
      );
    } catch {
      // ignore storage errors
    }
  }, [paletteWidth, inspectorWidth, paletteCollapsed, inspectorCollapsed]);

  useEffect(() => {
    return () => {
      if (paletteLeaveTimerRef.current) window.clearTimeout(paletteLeaveTimerRef.current);
      if (inspectorLeaveTimerRef.current) window.clearTimeout(inspectorLeaveTimerRef.current);
    };
  }, []);

  const openPalettePeek = useCallback(() => {
    if (paletteLeaveTimerRef.current) {
      window.clearTimeout(paletteLeaveTimerRef.current);
      paletteLeaveTimerRef.current = null;
    }
    setPalettePeekOpen(true);
  }, []);

  const schedulePalettePeekClose = useCallback(() => {
    if (paletteSearchFocusedRef.current) return;
    if (paletteLeaveTimerRef.current) window.clearTimeout(paletteLeaveTimerRef.current);
    paletteLeaveTimerRef.current = window.setTimeout(() => {
      setPalettePeekOpen(false);
    }, 200);
  }, []);

  const openInspectorPeek = useCallback(() => {
    if (inspectorLeaveTimerRef.current) {
      window.clearTimeout(inspectorLeaveTimerRef.current);
      inspectorLeaveTimerRef.current = null;
    }
    setInspectorPeekOpen(true);
  }, []);

  const scheduleInspectorPeekClose = useCallback(() => {
    if (inspectorLeaveTimerRef.current) window.clearTimeout(inspectorLeaveTimerRef.current);
    inspectorLeaveTimerRef.current = window.setTimeout(() => {
      setInspectorPeekOpen(false);
    }, 220);
  }, []);

  const startResize = useCallback(
    (side: 'left' | 'right', e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      const startX = e.clientX;
      const startW = side === 'left' ? paletteWidth : inspectorWidth;
      setResizingSide(side);
      document.body.style.cursor = 'col-resize';
      document.body.style.userSelect = 'none';

      const onMove = (ev: PointerEvent) => {
        const delta = ev.clientX - startX;
        if (side === 'left') {
          const next = Math.max(140, Math.min(320, startW + delta));
          setPaletteWidth(next);
        } else {
          const next = Math.max(200, Math.min(460, startW - delta));
          setInspectorWidth(next);
        }
      };

      const onUp = () => {
        setResizingSide(null);
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
      };

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    },
    [paletteWidth, inspectorWidth],
  );

  const currentSummary = useMemo(
    () => (workflow ? workflowSummaries.find((w) => w.id === workflow.id) ?? null : null),
    [workflow, workflowSummaries],
  );

  const allNodesMeasured = Boolean(
    workflow &&
      workflow.nodes.length > 0 &&
      workflow.nodes.every((n) => Boolean(measuredMap[n.id]?.width && measuredMap[n.id]?.height)),
  );
  const fitKey = allNodesMeasured
    ? `${workflow?.id}:${workflow?.nodes.map((n) => n.id).join(',')}:${layoutSeq}`
    : '';

  const rfNodes = useMemo<Node[]>(() => {
    if (!workflow) return [];
    return workflow.nodes.map((n) => ({
      id: n.id,
      type: 'reconNode',
      position: n.position,
      data: n.data as unknown as Record<string, unknown>,
      selected: n.id === selectedNodeId,
      ...(measuredMap[n.id] ? { measured: measuredMap[n.id] } : {}),
    }));
  }, [workflow, selectedNodeId, measuredMap]);

  const rfEdges = useMemo<Edge[]>(() => {
    if (!workflow) return [];
    const isRunning = activeRun?.workflowId === workflow.id && activeRun?.status === 'running';
    const edgeType = edgeStyle === 'curved' ? 'default' : 'smoothstep';
    return workflow.edges.map((e) => {
      const srcStatus = activeRun?.nodeResults[e.source]?.status;
      const dstStatus = activeRun?.nodeResults[e.target]?.status;
      const flowing = Boolean(
        isRunning && srcStatus === 'done' && (dstStatus === 'running' || dstStatus === 'installing'),
      );
      return {
        id: e.id,
        source: e.source,
        sourceHandle: e.sourceHandle ?? 'out',
        target: e.target,
        targetHandle: e.targetHandle ?? 'in',
        animated: flowing,
        type: edgeType,
      };
    });
  }, [workflow, activeRun, edgeStyle]);

  const onNodesChange: OnNodesChange<Node> = useCallback(
    (changes) => {
      if (!workflow) return;
      const nextRfNodes = changes.applyTo(rfNodes);

      let measuredChanged = false;
      const nextMeasured: Record<string, { width?: number; height?: number }> = { ...measuredMap };
      for (const n of nextRfNodes) {
        if (
          n.measured &&
          (n.measured.width !== nextMeasured[n.id]?.width || n.measured.height !== nextMeasured[n.id]?.height)
        ) {
          nextMeasured[n.id] = n.measured;
          measuredChanged = true;
        }
      }
      if (measuredChanged) {
        setMeasuredMap(nextMeasured);
      }

      const positionOrListChanged =
        nextRfNodes.length !== workflow.nodes.length ||
        nextRfNodes.some((n, idx) => {
          const orig = workflow.nodes[idx];
          return !orig || orig.id !== n.id || orig.position.x !== n.position.x || orig.position.y !== n.position.y;
        });

      if (positionOrListChanged) {
        const nextNodes: WorkflowNodeInstance[] = nextRfNodes.map((n: Node) => ({
          id: n.id,
          type: 'reconNode',
          position: n.position,
          data: n.data as unknown as WorkflowNodeInstance['data'],
        }));
        const meaningful = nextNodes.length !== workflow.nodes.length;
        setNodesAndEdges(nextNodes, workflow.edges, meaningful);
      }
    },
    [workflow, rfNodes, measuredMap, setNodesAndEdges],
  );

  const onEdgesChange: OnEdgesChange<Edge> = useCallback(
    (changes) => {
      if (!workflow) return;
      const nextRfEdges = changes.applyTo(rfEdges);
      const nextEdges: WorkflowEdgeInstance[] = nextRfEdges.map((e: Edge) => ({
        id: e.id,
        source: e.source,
        sourceHandle: e.sourceHandle ?? undefined,
        target: e.target,
        targetHandle: e.targetHandle ?? undefined,
      }));
      const meaningful = nextEdges.length !== workflow.edges.length;
      setNodesAndEdges(workflow.nodes, nextEdges, meaningful);
    },
    [workflow, rfEdges, setNodesAndEdges],
  );

  const onConnect = useCallback(
    (conn: Connection) => {
      if (!workflow || !conn.source || !conn.target) return;
      if (conn.source === conn.target) return;
      const srcNode = workflow.nodes.find((n) => n.id === conn.source);
      const dstNode = workflow.nodes.find((n) => n.id === conn.target);
      if (!srcNode || !dstNode) return;
      const srcPlugin = getNodePlugin(srcNode.data.type);
      const dstPlugin = getNodePlugin(dstNode.data.type);
      if (!srcPlugin || !dstPlugin) return;

      const srcPort = srcPlugin.outputs.find((p) => p.id === (conn.sourceHandle ?? 'out')) ?? srcPlugin.outputs[0];
      const dstPort = dstPlugin.inputs.find((p) => p.id === (conn.targetHandle ?? 'in')) ?? dstPlugin.inputs[0];
      if (!srcPort || !dstPort || !arePortTypesCompatible(srcPort.type, dstPort.type)) {
        setToast({
          kind: 'err',
          message: `Incompatible ports: ${srcPlugin.label} (${srcPort?.type ?? 'none'}) cannot connect to ${dstPlugin.label} (${dstPort?.type ?? 'none'}).`,
        });
        return;
      }

      const duplicate = workflow.edges.some((e) => e.source === conn.source && e.target === conn.target);
      if (duplicate) return;

      const newEdge: WorkflowEdgeInstance = {
        id: `e-${conn.source}-${conn.target}-${Date.now().toString(36).slice(-3)}`,
        source: conn.source,
        sourceHandle: conn.sourceHandle ?? 'out',
        target: conn.target,
        targetHandle: conn.targetHandle ?? 'in',
      };
      setNodesAndEdges(workflow.nodes, [...workflow.edges, newEdge], true);
    },
    [workflow, setNodesAndEdges, setToast],
  );

  const handleExportWorkflowJson = () => {
    if (!workflow) return;
    const blob = new Blob([JSON.stringify(workflow, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${workflow.name.toLowerCase().replace(/\s+/g, '-')}.reconflow.json`;
    a.click();
    URL.revokeObjectURL(url);
    setToast({ kind: 'ok', message: 'Workflow exported as JSON' });
  };

  const filteredPlugins = useMemo(() => {
    const q = paletteSearch.trim().toLowerCase();
    if (!q) return ALL_NODE_PLUGINS;
    return ALL_NODE_PLUGINS.filter(
      (p) =>
        p.label.toLowerCase().includes(q) ||
        p.type.toLowerCase().includes(q) ||
        p.description.toLowerCase().includes(q) ||
        p.category.toLowerCase().includes(q),
    );
  }, [paletteSearch]);

  const isRunning = activeRun?.workflowId === workflow?.id && activeRun?.status === 'running';
  const isPaused = activeRun?.workflowId === workflow?.id && activeRun?.status === 'paused';
  const displayStatus = currentSummary?.displayStatus ?? 'idle';

  return (
    <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
      {/* Workflow Breadcrumb + Action Bar */}
      <div className="h-10 shrink-0 px-3 border-b border-[var(--rf-line)] bg-[var(--rf-panel)] flex items-center justify-between gap-3 overflow-x-auto">
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={() => requestWorkflowExit('workspace')}
            className="text-[12.5px] text-[var(--rf-mut)] hover:text-[var(--rf-fg)] whitespace-nowrap transition-colors"
          >
            Workspace
          </button>
          <ChevronRight className="w-3.5 h-3.5 text-[var(--rf-mut)] shrink-0" aria-hidden="true" />
          <span className="text-[13px] font-semibold text-[var(--rf-fg)] truncate max-w-[190px]">
            {workflow?.name ?? 'Untitled workflow'}
          </span>
          <span
            className={`px-2 py-0.5 rounded-full border font-mono text-[10.5px] whitespace-nowrap ${
              displayStatus === 'running'
                ? 'border-[var(--rf-accent)]/60 text-[var(--rf-accent)]'
                : displayStatus === 'completed'
                  ? 'border-[var(--rf-ok)]/50 text-[var(--rf-ok)]'
                  : displayStatus === 'failed'
                    ? 'border-[var(--rf-bad)]/60 text-[var(--rf-bad)]'
                    : 'border-[var(--rf-line)] text-[var(--rf-mut)]'
            }`}
          >
            {displayStatus}
          </span>

          <button
            type="button"
            onClick={() => setWorkflowTab('settings')}
            className="hidden xl:inline-flex items-center gap-1.5 ml-1 text-[11.5px] font-mono text-[var(--rf-mut)] hover:text-[var(--rf-accent)] whitespace-nowrap transition-colors"
            title="Configure workflow scope & authorization"
          >
            <ShieldCheck
              className={`w-3.5 h-3.5 ${workflow?.scope.authorized ? 'text-[var(--rf-ok)]' : 'text-[var(--rf-warn)]'}`}
              aria-hidden="true"
            />
            <span>{workflow?.scope.inScope.slice(0, 2).join(', ') || 'scope unset'}</span>
          </button>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {isRunning && (
            <button
              type="button"
              onClick={() => void pauseActiveRun()}
              className="inline-flex items-center gap-1 px-2 py-1 rounded text-[12px] border border-[var(--rf-line)] text-[var(--rf-fg)] hover:bg-[var(--rf-panel2)]"
            >
              <Pause className="w-3 h-3" aria-hidden="true" />
              Pause
            </button>
          )}
          {isPaused && (
            <button
              type="button"
              onClick={() => void resumeActiveRun()}
              className="inline-flex items-center gap-1 px-2 py-1 rounded text-[12px] border border-[var(--rf-accent)] text-[var(--rf-accent)] hover:bg-[var(--rf-panel2)]"
            >
              <Play className="w-3 h-3" aria-hidden="true" />
              Resume
            </button>
          )}

          {workflowTab === 'graph' && (
            <>
              <button
                type="button"
                onClick={undo}
                disabled={past.length === 0}
                aria-label="Undo"
                title="Undo (Ctrl+Z)"
                className="p-1.5 rounded text-[var(--rf-mut)] hover:text-[var(--rf-fg)] hover:bg-[var(--rf-panel2)] disabled:opacity-40"
              >
                <Undo2 className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={redo}
                disabled={future.length === 0}
                aria-label="Redo"
                title="Redo (Ctrl+Shift+Z)"
                className="p-1.5 rounded text-[var(--rf-mut)] hover:text-[var(--rf-fg)] hover:bg-[var(--rf-panel2)] disabled:opacity-40"
              >
                <Redo2 className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => {
                  autoLayout();
                  setLayoutSeq((s) => s + 1);
                }}
                title="Auto-layout graph"
                className="inline-flex items-center gap-1 px-2 py-1 rounded text-[12px] text-[var(--rf-mut)] hover:text-[var(--rf-fg)] hover:bg-[var(--rf-panel2)] whitespace-nowrap"
              >
                <LayoutGrid className="w-3.5 h-3.5" aria-hidden="true" />
                Layout
              </button>
              <button
                type="button"
                onClick={() => importInputRef.current?.click()}
                title="Import workflow JSON"
                className="inline-flex items-center gap-1 px-2 py-1 rounded text-[12px] text-[var(--rf-mut)] hover:text-[var(--rf-fg)] hover:bg-[var(--rf-panel2)] whitespace-nowrap"
              >
                <Upload className="w-3.5 h-3.5" aria-hidden="true" />
                Import
              </button>
              <input
                ref={importInputRef}
                type="file"
                accept="application/json,.json"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (!file) return;
                  void file.text().then((txt) => importWorkflowJson(txt));
                  e.target.value = '';
                }}
              />
              <button
                type="button"
                onClick={handleExportWorkflowJson}
                title="Export workflow JSON"
                className="inline-flex items-center gap-1 px-2 py-1 rounded text-[12px] text-[var(--rf-mut)] hover:text-[var(--rf-fg)] hover:bg-[var(--rf-panel2)] whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" aria-hidden="true" />
                Export
              </button>
            </>
          )}

          <button
            type="button"
            onClick={() => void saveWorkflowNow({ notify: true })}
            title="Save workflow & cloud snapshot (Ctrl+S)"
            data-testid="save-workflow-btn"
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded border text-[12px] font-medium whitespace-nowrap transition-colors ${
              hasUnsavedChanges
                ? 'border-[var(--rf-warn)]/70 bg-[var(--rf-warn)]/10 text-[var(--rf-warn)] hover:bg-[var(--rf-warn)]/20'
                : 'border-[var(--rf-line)] bg-[var(--rf-bg)] text-[var(--rf-mut)] hover:text-[var(--rf-fg)]'
            }`}
          >
            <Save className="w-3.5 h-3.5" aria-hidden="true" />
            <span>{hasUnsavedChanges ? 'Save*' : 'Save'}</span>
          </button>

          <button
            type="button"
            onClick={() => setCloudHistoryOpen(true)}
            title="Firebase Cloud Version History (stored in cloud, never on BYOS servers)"
            data-testid="open-cloud-history-btn"
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[12px] text-[var(--rf-fg)] hover:border-[var(--rf-accent)]/70 hover:text-[var(--rf-accent)] whitespace-nowrap transition-colors"
          >
            <Cloud className="w-3.5 h-3.5 text-[var(--rf-accent)]" aria-hidden="true" />
            <span>Versions</span>
          </button>

          <button
            type="button"
            onClick={() => setCommandPaletteOpen(true)}
            title="Open command palette (Ctrl+K)"
            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[11.5px] font-mono text-[var(--rf-mut)] hover:text-[var(--rf-fg)] whitespace-nowrap"
          >
            <Command className="w-3 h-3" aria-hidden="true" />
            Ctrl+K
          </button>
        </div>
      </div>

      {/* Tab Content */}
      {workflowTab === 'settings' ? (
        <WorkflowSettingsPanel />
      ) : workflowTab === 'runs' ? (
        <WorkflowRunsTab />
      ) : (
        <>
          {/* Main Resizable 3-pane Editor Split */}
          <div className="relative flex-1 min-h-0 overflow-hidden flex">
            {/* Left Node Palette (Docked) */}
            {!paletteCollapsed && (
              <>
                <aside
                  style={{ width: paletteWidth }}
                  data-testid="node-palette-pane"
                  className="shrink-0 border-r border-[var(--rf-line)] bg-[var(--rf-panel)] flex flex-col min-h-0 overflow-hidden"
                  aria-label="Node palette"
                >
                  <div className="p-2 border-b border-[var(--rf-line)] flex items-center gap-1.5">
                    <div className="relative flex-1 min-w-0">
                      <Search className="w-3.5 h-3.5 absolute left-2 top-2 text-[var(--rf-mut)]" aria-hidden="true" />
                      <input
                        type="text"
                        value={paletteSearch}
                        onChange={(e) => setPaletteSearch(e.target.value)}
                        placeholder="Search nodes..."
                        aria-label="Search node palette"
                        className="w-full pl-7 pr-2 py-1 rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[11.5px] text-[var(--rf-fg)] focus:border-[var(--rf-accent)] focus:outline-none"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setPaletteCollapsed(true);
                        setPalettePeekOpen(false);
                      }}
                      title="Minimize node palette"
                      aria-label="Minimize node palette"
                      data-testid="minimize-palette-btn"
                      className="p-1.5 rounded-md text-[var(--rf-mut)] hover:text-[var(--rf-fg)] hover:bg-[var(--rf-panel2)] transition-colors shrink-0"
                    >
                      <PanelLeftClose className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                  </div>
                  <div className="flex-1 overflow-y-auto p-2 space-y-2.5">
                    {NODE_CATEGORIES.map((cat) => {
                      const items = filteredPlugins.filter((p) => p.category === cat);
                      if (items.length === 0) return null;
                      return (
                        <div key={cat}>
                          <div className="font-mono text-[10px] uppercase tracking-wider text-[var(--rf-mut)] mb-1 px-0.5">
                            {cat}
                          </div>
                          <div className="space-y-1">
                            {items.map((p) => (
                              <button
                                key={p.type}
                                type="button"
                                onClick={() => addNode(p.type)}
                                className="w-full text-left rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-2 py-1.5 hover:border-[var(--rf-accent)] transition-colors group"
                              >
                                <div className="font-mono text-[12px] font-medium text-[var(--rf-fg)] group-hover:text-[var(--rf-accent)] truncate">
                                  {p.label}
                                </div>
                                <div className="text-[10.5px] text-[var(--rf-mut)] line-clamp-1">{p.description}</div>
                              </button>
                            ))}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </aside>

                {/* Left Pane Resize Slider */}
                <div
                  role="separator"
                  aria-orientation="vertical"
                  aria-label="Resize node palette"
                  data-testid="resize-palette-handle"
                  onPointerDown={(e) => startResize('left', e)}
                  title="Drag to resize node palette"
                  className={`w-1.5 -ml-[3px] shrink-0 cursor-col-resize z-20 relative group transition-colors ${
                    resizingSide === 'left' ? 'bg-[var(--rf-accent)]/60' : 'hover:bg-[var(--rf-accent)]/40'
                  }`}
                />
              </>
            )}

            {/* Left Minimized Short Drawer + Hover-Peek Overlay */}
            {paletteCollapsed && (
              <>
                {/* Invisible left-edge proximity sensor strip */}
                <div
                  onMouseEnter={openPalettePeek}
                  onMouseLeave={schedulePalettePeekClose}
                  data-testid="palette-edge-sensor"
                  className="absolute left-0 inset-y-0 w-4 z-20"
                />

                {/* Visible short floating drawer tab on the left edge */}
                <button
                  type="button"
                  onMouseEnter={openPalettePeek}
                  onMouseLeave={schedulePalettePeekClose}
                  onClick={() => {
                    setPaletteCollapsed(false);
                    setPalettePeekOpen(false);
                  }}
                  data-testid="palette-edge-drawer"
                  title="Hover to peek nodes · Click to pin open"
                  aria-label="Expand node palette"
                  className={`absolute left-0 top-1/2 -translate-y-1/2 z-20 flex flex-col items-center justify-center gap-1.5 w-6 h-20 rounded-r-md border border-l-0 border-[var(--rf-line)] bg-[var(--rf-panel)]/95 text-[var(--rf-mut)] hover:text-[var(--rf-accent)] hover:border-[var(--rf-accent)]/60 shadow-md transition-all ${
                    palettePeekOpen ? 'opacity-0 pointer-events-none' : 'opacity-100'
                  }`}
                >
                  <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
                  <span className="font-mono text-[9px] uppercase tracking-widest [writing-mode:vertical-rl] rotate-180">
                    Nodes
                  </span>
                </button>

                {/* Hover-Peek Sliding Node Palette Drawer */}
                <aside
                  style={{ width: Math.max(188, paletteWidth) }}
                  onMouseEnter={openPalettePeek}
                  onMouseLeave={schedulePalettePeekClose}
                  data-testid="palette-peek-drawer"
                  aria-label="Node palette quick drawer"
                  className={`absolute left-0 inset-y-0 z-30 border-r border-[var(--rf-line)] bg-[var(--rf-panel)] shadow-2xl flex flex-col min-h-0 overflow-hidden transition-transform duration-150 ease-out ${
                    palettePeekOpen ? 'translate-x-0 pointer-events-auto' : '-translate-x-full pointer-events-none'
                  }`}
                >
                  <div className="p-2 border-b border-[var(--rf-line)] flex items-center gap-1.5">
                    <div className="relative flex-1 min-w-0">
                      <Search className="w-3.5 h-3.5 absolute left-2 top-2 text-[var(--rf-mut)]" aria-hidden="true" />
                      <input
                        type="text"
                        value={paletteSearch}
                        onFocus={() => {
                          paletteSearchFocusedRef.current = true;
                          openPalettePeek();
                        }}
                        onBlur={() => {
                          paletteSearchFocusedRef.current = false;
                        }}
                        onChange={(e) => setPaletteSearch(e.target.value)}
                        placeholder="Search nodes..."
                        aria-label="Search node palette"
                        className="w-full pl-7 pr-2 py-1 rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[11.5px] text-[var(--rf-fg)] focus:border-[var(--rf-accent)] focus:outline-none"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setPaletteCollapsed(false);
                        setPalettePeekOpen(false);
                      }}
                      title="Pin node palette open"
                      aria-label="Pin node palette open"
                      data-testid="pin-palette-btn"
                      className="p-1.5 rounded-md text-[var(--rf-mut)] hover:text-[var(--rf-accent)] hover:bg-[var(--rf-panel2)] transition-colors shrink-0"
                    >
                      <PanelLeftOpen className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                  </div>
                  <div className="flex-1 overflow-y-auto p-2 space-y-2.5">
                    {NODE_CATEGORIES.map((cat) => {
                      const items = filteredPlugins.filter((p) => p.category === cat);
                      if (items.length === 0) return null;
                      return (
                        <div key={cat}>
                          <div className="font-mono text-[10px] uppercase tracking-wider text-[var(--rf-mut)] mb-1 px-0.5">
                            {cat}
                          </div>
                          <div className="space-y-1">
                            {items.map((p) => (
                              <button
                                key={p.type}
                                type="button"
                                onClick={() => addNode(p.type)}
                                className="w-full text-left rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-2 py-1.5 hover:border-[var(--rf-accent)] transition-colors group"
                              >
                                <div className="font-mono text-[12px] font-medium text-[var(--rf-fg)] group-hover:text-[var(--rf-accent)] truncate">
                                  {p.label}
                                </div>
                                <div className="text-[10.5px] text-[var(--rf-mut)] line-clamp-1">{p.description}</div>
                              </button>
                            ))}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </aside>
              </>
            )}

            {/* Center React Flow Canvas */}
            <main className="relative flex-1 min-w-0 min-h-0 h-full overflow-hidden bg-[var(--rf-bg)]" data-testid="workflow-canvas">
              {workflow && workflow.nodes.length === 0 ? (
                <div className="h-full flex flex-col items-center justify-center p-6 text-center">
                  <h2 className="text-[15px] font-semibold text-[var(--rf-fg)]">Start a reconnaissance workflow</h2>
                  <p className="mt-1.5 max-w-sm text-[13px] text-[var(--rf-mut)]">
                    Add a server in Servers, then drop a Target node from the left palette or load a ready-made template.
                  </p>
                  <div className="mt-4 flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => addNode('target', { x: 120, y: 180 })}
                      className="px-3.5 py-1.5 rounded-md bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[12.5px] font-medium"
                    >
                      Drop Target node
                    </button>
                    <button
                      type="button"
                      onClick={() => requestWorkflowExit('templates')}
                      className="px-3.5 py-1.5 rounded-md border border-[var(--rf-line)] bg-[var(--rf-panel)] text-[12.5px] text-[var(--rf-fg)]"
                    >
                      Browse templates
                    </button>
                  </div>
                </div>
              ) : (
                <ReactFlow
                  nodes={rfNodes}
                  edges={rfEdges}
                  nodeTypes={nodeTypes}
                  onNodesChange={onNodesChange}
                  onEdgesChange={onEdgesChange}
                  onConnect={onConnect}
                  onNodeClick={(_e, node) => {
                    setSelectedNodeId(node.id);
                    if (inspectorCollapsed) openInspectorPeek();
                  }}
                  onPaneClick={() => setSelectedNodeId(null)}
                  snapToGrid
                  snapGrid={[20, 20]}
                  fitView
                  fitViewOptions={{ padding: 0.14 }}
                >
                  <Background variant={BackgroundVariant.Dots} gap={20} size={2} color="var(--grid)" />
                  <Controls showInteractive={false} />
                  <CanvasAutoFit fitKey={fitKey} />
                  <MiniMap
                    pannable
                    zoomable
                    nodeColor="var(--rf-line)"
                    maskColor="rgba(12, 18, 24, 0.55)"
                  />
                </ReactFlow>
              )}
              {servers.length === 0 && (
                <div className="absolute top-3 left-1/2 -translate-x-1/2 rounded-md border border-[var(--rf-warn)]/60 bg-[var(--rf-panel)] px-3 py-1.5 text-[12px] text-[var(--rf-warn)]">
                  No servers connected yet. Add a server before running tool nodes.
                </div>
              )}
            </main>

            {/* Right Node Inspector (Docked) */}
            {!inspectorCollapsed && (
              <>
                {/* Right Pane Resize Slider */}
                <div
                  role="separator"
                  aria-orientation="vertical"
                  aria-label="Resize inspector"
                  data-testid="resize-inspector-handle"
                  onPointerDown={(e) => startResize('right', e)}
                  title="Drag to resize inspector"
                  className={`w-1.5 -mr-[3px] shrink-0 cursor-col-resize z-20 relative transition-colors ${
                    resizingSide === 'right' ? 'bg-[var(--rf-accent)]/60' : 'hover:bg-[var(--rf-accent)]/40'
                  }`}
                />
                <div
                  style={{ width: inspectorWidth }}
                  data-testid="inspector-pane"
                  className="shrink-0 min-h-0 h-full overflow-hidden"
                >
                  <NodeInspector
                    headerAction={
                      <button
                        type="button"
                        onClick={() => {
                          setInspectorCollapsed(true);
                          setInspectorPeekOpen(false);
                        }}
                        title="Minimize inspector"
                        aria-label="Minimize inspector"
                        data-testid="minimize-inspector-btn"
                        className="p-1 rounded text-[var(--rf-mut)] hover:text-[var(--rf-fg)] hover:bg-[var(--rf-panel2)] transition-colors"
                      >
                        <PanelRightClose className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                    }
                  />
                </div>
              </>
            )}

            {/* Right Minimized Short Drawer + Hover-Peek Overlay */}
            {inspectorCollapsed && (
              <>
                <div
                  onMouseEnter={openInspectorPeek}
                  onMouseLeave={scheduleInspectorPeekClose}
                  data-testid="inspector-edge-sensor"
                  className="absolute right-0 inset-y-0 w-4 z-20"
                />

                <button
                  type="button"
                  onMouseEnter={openInspectorPeek}
                  onMouseLeave={scheduleInspectorPeekClose}
                  onClick={() => {
                    setInspectorCollapsed(false);
                    setInspectorPeekOpen(false);
                  }}
                  data-testid="inspector-edge-drawer"
                  title="Hover to peek inspector · Click to pin open"
                  aria-label="Expand inspector"
                  className={`absolute right-0 top-1/2 -translate-y-1/2 z-20 flex flex-col items-center justify-center gap-1.5 w-6 h-24 rounded-l-md border border-r-0 border-[var(--rf-line)] bg-[var(--rf-panel)]/95 text-[var(--rf-mut)] hover:text-[var(--rf-accent)] hover:border-[var(--rf-accent)]/60 shadow-md transition-all ${
                    inspectorPeekOpen ? 'opacity-0 pointer-events-none' : 'opacity-100'
                  }`}
                >
                  <ChevronLeft className="w-3.5 h-3.5" aria-hidden="true" />
                  <span className="font-mono text-[9px] uppercase tracking-widest [writing-mode:vertical-rl]">
                    Tools
                  </span>
                </button>

                <div
                  style={{ width: Math.max(260, inspectorWidth) }}
                  onMouseEnter={openInspectorPeek}
                  onMouseLeave={scheduleInspectorPeekClose}
                  data-testid="inspector-peek-drawer"
                  className={`absolute right-0 inset-y-0 z-30 shadow-2xl h-full overflow-hidden transition-transform duration-150 ease-out ${
                    inspectorPeekOpen ? 'translate-x-0 pointer-events-auto' : 'translate-x-full pointer-events-none'
                  }`}
                >
                  <NodeInspector
                    headerAction={
                      <button
                        type="button"
                        onClick={() => {
                          setInspectorCollapsed(false);
                          setInspectorPeekOpen(false);
                        }}
                        title="Pin inspector open"
                        aria-label="Pin inspector open"
                        data-testid="pin-inspector-btn"
                        className="p-1 rounded text-[var(--rf-mut)] hover:text-[var(--rf-accent)] hover:bg-[var(--rf-panel2)] transition-colors"
                      >
                        <PanelRightOpen className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                    }
                  />
                </div>
              </>
            )}
          </div>

          {/* Bottom Resizable Run Console */}
          <RunConsole />
        </>
      )}

      {/* Firebase Cloud Version History Drawer */}
      <CloudVersionHistoryModal />

      {/* Save or Discard Changes Confirmation Modal (on hamburger navigation) */}
      {pendingNavigationTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-[1px] p-4"
          onClick={() => {
            if (!savingExit) cancelWorkflowExit();
          }}
          role="dialog"
          aria-modal="true"
          aria-labelledby="unsaved-exit-title"
          data-testid="unsaved-exit-modal"
        >
          <div
            className="w-full max-w-md rounded-lg border border-[var(--rf-line)] bg-[var(--rf-panel)] shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 border-b border-[var(--rf-line)] flex items-start gap-3">
              <div className="p-2 rounded-md border border-[var(--rf-warn)]/40 bg-[var(--rf-warn)]/10 text-[var(--rf-warn)] shrink-0">
                <AlertTriangle className="w-4 h-4" aria-hidden="true" />
              </div>
              <div className="min-w-0">
                <h2 id="unsaved-exit-title" className="text-[14.5px] font-semibold text-[var(--rf-fg)]">
                  Save or discard changes?
                </h2>
                <p className="mt-1 text-[12.5px] text-[var(--rf-mut)] leading-relaxed">
                  {hasUnsavedChanges ? (
                    <>
                      You have unsaved changes in{' '}
                      <span className="text-[var(--rf-fg)] font-medium">{workflow?.name ?? 'this workflow'}</span>.
                      Save before jumping to{' '}
                      <span className="text-[var(--rf-fg)] font-medium">
                        {NAV_TARGET_LABELS[pendingNavigationTarget]}
                      </span>
                      , or discard your edits.
                    </>
                  ) : (
                    <>
                      You are leaving{' '}
                      <span className="text-[var(--rf-fg)] font-medium">{workflow?.name ?? 'this workflow'}</span> for{' '}
                      <span className="text-[var(--rf-fg)] font-medium">
                        {NAV_TARGET_LABELS[pendingNavigationTarget]}
                      </span>
                      . Save a snapshot (and sync to Firebase Cloud if signed in) or discard changes to continue.
                    </>
                  )}
                </p>
              </div>
            </div>

            <div className="px-5 py-3 bg-[var(--rf-bg)]/50 flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={savingExit}
                onClick={cancelWorkflowExit}
                data-testid="exit-cancel-btn"
                className="px-3 py-1.5 rounded-md border border-[var(--rf-line)] bg-[var(--rf-panel)] text-[12.5px] text-[var(--rf-mut)] hover:text-[var(--rf-fg)] disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={savingExit}
                onClick={discardChangesAndExit}
                data-testid="exit-discard-btn"
                className="px-3 py-1.5 rounded-md border border-[var(--rf-bad)]/60 bg-[var(--rf-bad)]/10 text-[12.5px] font-medium text-[var(--rf-bad)] hover:bg-[var(--rf-bad)]/20 disabled:opacity-50"
              >
                Discard changes
              </button>
              <button
                type="button"
                disabled={savingExit}
                onClick={() => {
                  setSavingExit(true);
                  void confirmSaveAndExit().finally(() => setSavingExit(false));
                }}
                data-testid="exit-save-btn"
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[12.5px] font-medium hover:brightness-105 disabled:opacity-50"
              >
                <Save className="w-3.5 h-3.5" aria-hidden="true" />
                {savingExit ? 'Saving...' : 'Save & continue'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
