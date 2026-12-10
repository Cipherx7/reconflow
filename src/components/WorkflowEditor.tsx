import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ReactFlow,
  Background,
  Controls,
  MiniMap,
  Panel,
  useReactFlow,
  useViewport,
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
  AlertTriangle,
  X,
  Shield,
  Wrench,
} from 'lucide-react';
import { validateAndPlanDag } from '../shared/dag';
import {
  ALL_NODE_PLUGINS,
  NODE_PALETTE_CATEGORIES,
  checkEdgeCompatibility,
  getNodePlugin,
} from '../shared/nodes';
import { formatDurationCompact } from '../shared/progress';
import type { ReconNodePlugin, WorkflowEdgeInstance, WorkflowNodeInstance } from '../shared/types';
import { useReconStore } from '../store/useReconStore';
import { DeletableEdge } from './DeletableEdge';
import { ReconNodeCard } from './ReconNodeCard';
import { RiskBadge } from './RiskBadge';
import { NodeInspector } from './NodeInspector';
import { RunConsole } from './RunConsole';
import { WorkflowSettingsPanel } from './WorkflowSettingsPanel';
import { WorkflowVersionsTab } from './WorkflowVersionsTab';
import { JavaScriptInspectorModal } from './JavaScriptInspectorModal';
import { NodeDocsModal } from './NodeDocsModal';

function StageGroupBackdrop({ data }: { data: { label: string; stageNumber: number; color: string; width: number; height: number } }) {
  return (
    <div
      style={{
        width: data.width,
        height: data.height,
        borderColor: `${data.color}55`,
        backgroundColor: `${data.color}12`,
      }}
      className="rounded-xl border border-dashed pointer-events-none select-none p-2.5"
    >
      <div
        style={{ color: data.color }}
        className="font-mono text-[10.5px] font-semibold uppercase tracking-wider"
      >
        Stage {data.stageNumber} · {data.label}
      </div>
    </div>
  );
}

const nodeTypes = { reconNode: ReconNodeCard, stageGroup: StageGroupBackdrop };
const edgeTypes = { deletable: DeletableEdge };
const DEFAULT_CANVAS_ZOOM = 0.8;

function CanvasAutoFit({ fitKey }: { fitKey: string }) {
  const { fitView } = useReactFlow();
  const lastFitRef = useRef<string>('');
  useEffect(() => {
    if (!fitKey || lastFitRef.current === fitKey) return;
    lastFitRef.current = fitKey;
    const raf = requestAnimationFrame(() => {
      void fitView({ padding: 0.2, minZoom: 0.25, maxZoom: DEFAULT_CANVAS_ZOOM, duration: 120 });
    });
    return () => cancelAnimationFrame(raf);
  }, [fitKey, fitView]);
  return null;
}

function CanvasZoomBadge() {
  const { zoom } = useViewport();
  const { zoomTo } = useReactFlow();
  const pct = Math.round(zoom * 100);
  return (
    <Panel position="bottom-left" className="!ml-12 !mb-3.5">
      <button
        type="button"
        onClick={() => void zoomTo(DEFAULT_CANVAS_ZOOM, { duration: 150 })}
        title="Reset canvas zoom to default 80%"
        aria-label={`Canvas zoom ${pct}%. Click to reset to 80%`}
        data-testid="canvas-zoom-badge"
        className="px-2 py-1 rounded border border-[var(--rf-line)] bg-[var(--rf-panel)]/95 font-mono text-[11px] text-[var(--rf-mut)] hover:text-[var(--rf-fg)] hover:border-[var(--rf-accent)] shadow-sm tabular-nums transition-colors"
      >
        {pct}%
      </button>
    </Panel>
  );
}

function WorkflowRunsTab() {
  const workflow = useReconStore((s) => s.workflow);
  const runs = useReconStore((s) => s.runs);
  const selectRun = useReconStore((s) => s.selectRun);
  const retryRunFromFailedNode = useReconStore((s) => s.retryRunFromFailedNode);
  const runWorkflow = useReconStore((s) => s.runWorkflow);
  const openWorkflowVersion = useReconStore((s) => s.openWorkflowVersion);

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
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-[var(--rf-fg)]">{run.id}</span>
                          {run.versionNumber != null && (
                            <button
                              type="button"
                              onClick={() => void openWorkflowVersion(run.workflowId, run.versionId)}
                              data-testid={`workflow-run-version-link-${run.id}`}
                              className="px-1.5 py-0.5 rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[10.5px] text-[var(--rf-accent)] hover:border-[var(--rf-accent)] transition-colors"
                              title={`Inspect immutable version v${run.versionNumber}`}
                            >
                              Ran on v{run.versionNumber}
                            </button>
                          )}
                        </div>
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
  const workflowTab = useReconStore((s) => s.workflowTab);
  const setWorkflowTab = useReconStore((s) => s.setWorkflowTab);
  const selectedNodeId = useReconStore((s) => s.selectedNodeId);
  const activeRun = useReconStore((s) => s.activeRun);
  const dotIntensity = useReconStore((s) => s.dotIntensity);
  const theme = useReconStore((s) => s.theme);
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
  const openWorkflowVersion = useReconStore((s) => s.openWorkflowVersion);
  const conflictBanner = useReconStore((s) => s.conflictBanner);
  const dismissConflictBanner = useReconStore((s) => s.dismissConflictBanner);
  const keepLocalDraftAfterConflict = useReconStore((s) => s.keepLocalDraftAfterConflict);
  const pauseActiveRun = useReconStore((s) => s.pauseActiveRun);
  const resumeActiveRun = useReconStore((s) => s.resumeActiveRun);
  const toggleWorkflowPassiveOnly = useReconStore((s) => s.toggleWorkflowPassiveOnly);
  const updateServerTool = useReconStore((s) => s.updateServerTool);
  const setToast = useReconStore((s) => s.setToast);
  const jsEditorNodeId = useReconStore((s) => s.jsEditorNodeId);
  const setJsEditorNodeId = useReconStore((s) => s.setJsEditorNodeId);

  const [paletteSearch, setPaletteSearch] = useState('');
  const [measuredMap, setMeasuredMap] = useState<Record<string, { width?: number; height?: number }>>({});
  const [layoutSeq, setLayoutSeq] = useState(0);
  const [jsDocsPlugin, setJsDocsPlugin] = useState<ReconNodePlugin | null>(null);
  const canvasContainerRef = useRef<HTMLElement>(null);
  const [canvasReady, setCanvasReady] = useState(false);

  // Measure the React Flow canvas host so ReactFlow never mounts into a 0x0 container (prevents error#004).
  useEffect(() => {
    if (workflowTab !== 'graph') {
      setCanvasReady(false);
      return;
    }
    const el = canvasContainerRef.current;
    if (!el) return;

    const updateSize = () => {
      const rect = el.getBoundingClientRect();
      const ready = rect.width >= 16 && rect.height >= 16;
      setCanvasReady((prev) => (prev === ready ? prev : ready));
    };

    updateSize();
    const ro = new ResizeObserver(updateSize);
    ro.observe(el);
    return () => ro.disconnect();
  }, [workflowTab]);

  const activeJsEditorNode = useMemo(
    () =>
      jsEditorNodeId
        ? workflow?.nodes.find((n) => n.id === jsEditorNodeId && n.data.type === 'javascript') ?? null
        : null,
    [workflow, jsEditorNodeId],
  );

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

  const [logicMenuOpen, setLogicMenuOpen] = useState(false);

  const dagValidation = useMemo(() => {
    if (!workflow) return null;
    return validateAndPlanDag(workflow, { serverIds: new Set(servers.map((s) => s.id)) });
  }, [workflow, servers]);

  const allNodesMeasured = Boolean(
    workflow &&
      workflow.nodes.length > 0 &&
      workflow.nodes.every((n) => Boolean(measuredMap[n.id]?.width && measuredMap[n.id]?.height)),
  );
  const fitKey = allNodesMeasured
    ? `${workflow?.id}:${workflow?.nodes.map((n) => n.id).join(',')}:${layoutSeq}`
    : '';

  const [localNodes, setLocalNodes] = useState<Node[]>([]);
  const localNodesRef = useRef<Node[]>([]);
  const isDraggingRef = useRef(false);
  const measuredMapRef = useRef<Record<string, { width?: number; height?: number }>>({});
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);

  useEffect(() => {
    if (isDraggingRef.current) return;
    if (!workflow) {
      localNodesRef.current = [];
      setLocalNodes([]);
      return;
    }
    const stageNodes: Node[] = (workflow.stageGroups ?? []).map((sg) => ({
      id: `stage-${sg.id}`,
      type: 'stageGroup',
      position: { x: sg.x, y: sg.y },
      data: {
        label: sg.label,
        stageNumber: sg.stageNumber,
        color: sg.color,
        width: sg.width,
        height: sg.height,
      },
      selectable: false,
      draggable: false,
      focusable: false,
      zIndex: -1,
    }));
    const reconNodes: Node[] = workflow.nodes.map((n) => ({
      id: n.id,
      type: 'reconNode',
      position: n.position,
      data: n.data as unknown as Record<string, unknown>,
      selected: n.id === selectedNodeId,
      ...(measuredMapRef.current[n.id] ? { measured: measuredMapRef.current[n.id] } : {}),
    }));
    const next: Node[] = [...stageNodes, ...reconNodes];
    localNodesRef.current = next;
    setLocalNodes(next);
  }, [workflow, selectedNodeId]);

  useEffect(() => {
    if (!workflow || !selectedEdgeId) return;
    if (!workflow.edges.some((e) => e.id === selectedEdgeId)) {
      setSelectedEdgeId(null);
    }
  }, [workflow, selectedEdgeId]);

  const rfEdges = useMemo<Edge[]>(() => {
    if (!workflow) return [];
    const isRunning = activeRun?.workflowId === workflow.id && activeRun?.status === 'running';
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
        type: 'deletable',
        selected: e.id === selectedEdgeId,
      };
    });
  }, [workflow, activeRun, selectedEdgeId]);

  const dotStyle = useMemo(() => {
    if (dotIntensity <= 0) return null;
    const t = Math.max(0, Math.min(100, dotIntensity)) / 100;
    const alpha = (theme === 'dark' ? 0.1 + t * 0.72 : 0.12 + t * 0.7).toFixed(2);
    const color = theme === 'dark' ? `rgba(110, 145, 178, ${alpha})` : `rgba(90, 110, 130, ${alpha})`;
    const size = Number((1.4 + t * 1.8).toFixed(2));
    return { color, size };
  }, [dotIntensity, theme]);

  const onNodesChange: OnNodesChange<Node> = useCallback(
    (changes) => {
      if (!workflow) return;
      const nextRfNodes = changes.applyTo(localNodesRef.current);
      localNodesRef.current = nextRfNodes;
      setLocalNodes(nextRfNodes);

      let measuredChanged = false;
      const nextMeasured = { ...measuredMapRef.current };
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
        measuredMapRef.current = nextMeasured;
        setMeasuredMap(nextMeasured);
      }

      const reconOnly = nextRfNodes.filter((n) => n.type === 'reconNode');
      if (reconOnly.length !== workflow.nodes.length) {
        const nextNodes: WorkflowNodeInstance[] = reconOnly.map((n: Node) => ({
          id: n.id,
          type: 'reconNode',
          position: n.position,
          data: n.data as unknown as WorkflowNodeInstance['data'],
        }));
        setNodesAndEdges(nextNodes, workflow.edges, true);
      }
    },
    [workflow, setNodesAndEdges],
  );

  const onNodeDragStart = useCallback(() => {
    isDraggingRef.current = true;
  }, []);

  const onNodeDragStop = useCallback(() => {
    isDraggingRef.current = false;
    if (!workflow) return;
    const currentNodes = localNodesRef.current.filter((n) => n.type === 'reconNode');
    const moved = currentNodes.some((n) => {
      const orig = workflow.nodes.find((wn) => wn.id === n.id);
      return (
        !orig ||
        Math.abs(orig.position.x - n.position.x) > 0.01 ||
        Math.abs(orig.position.y - n.position.y) > 0.01
      );
    });
    if (!moved) return;
    const nextNodes: WorkflowNodeInstance[] = currentNodes.map((n: Node) => ({
      id: n.id,
      type: 'reconNode',
      position: {
        x: Math.round(n.position.x * 10) / 10,
        y: Math.round(n.position.y * 10) / 10,
      },
      data: n.data as unknown as WorkflowNodeInstance['data'],
    }));
    setNodesAndEdges(nextNodes, workflow.edges, true);
  }, [workflow, setNodesAndEdges]);

  const onEdgesChange: OnEdgesChange<Edge> = useCallback(
    (changes) => {
      if (!workflow) return;
      const nextRfEdges = changes.applyTo(rfEdges);
      const nextSelected = nextRfEdges.find((e) => e.selected)?.id ?? null;
      setSelectedEdgeId((prev) => (prev === nextSelected ? prev : nextSelected));
      if (nextRfEdges.length !== workflow.edges.length) {
        const nextEdges: WorkflowEdgeInstance[] = nextRfEdges.map((e: Edge) => ({
          id: e.id,
          source: e.source,
          sourceHandle: e.sourceHandle ?? undefined,
          target: e.target,
          targetHandle: e.targetHandle ?? undefined,
        }));
        setSelectedEdgeId(null);
        setNodesAndEdges(workflow.nodes, nextEdges, true);
      }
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
      if (!srcPort || !dstPort) {
        setToast({
          kind: 'err',
          message: `Cannot connect ${srcPlugin.label} to ${dstPlugin.label}: missing compatible input/output port.`,
        });
        return;
      }
      const compat = checkEdgeCompatibility(srcPort.type, dstPort.type);
      if (!compat.compatible) {
        setToast({
          kind: 'err',
          message: `${compat.reason ?? `Incompatible ports (${srcPort.type} → ${dstPort.type}).`}${
            compat.suggestion ? ` ${compat.suggestion}` : ''
          }`,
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
    const serverNameById = new Map(servers.map((s) => [s.id, s.name]));
    // Never include server secrets or workspace credentials — only server names
    const exportPayload = {
      format: 'reconflow-workflow-v1',
      exportedAt: new Date().toISOString(),
      name: workflow.name,
      description: workflow.description,
      targetLabel: workflow.targetLabel,
      scope: {
        inScope: workflow.scope.inScope,
        outOfScope: workflow.scope.outOfScope,
        notes: workflow.scope.notes,
        authorized: false,
        authorizedAt: null,
        authorizedBy: null,
      },
      settings: workflow.settings
        ? {
            ...workflow.settings,
            defaultServerId: null,
            authorizedAckAt: null,
            authorizedAckBy: null,
          }
        : undefined,
      nodes: workflow.nodes.map((n) => ({
        ...n,
        data: {
          ...n.data,
          serverId: null,
          serverName: n.data.serverId ? (serverNameById.get(n.data.serverId) ?? null) : null,
        },
      })),
      edges: workflow.edges,
    };
    const blob = new Blob([JSON.stringify(exportPayload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${workflow.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'workflow'}.reconflow.json`;
    a.click();
    URL.revokeObjectURL(url);
    setToast({ kind: 'ok', message: 'Workflow exported as JSON (server names only, no secrets)' });
  };

  const filteredPlugins = useMemo(() => {
    const q = paletteSearch.trim().toLowerCase();
    if (!q) return ALL_NODE_PLUGINS;
    return ALL_NODE_PLUGINS.filter(
      (p) =>
        p.label.toLowerCase().includes(q) ||
        p.type.toLowerCase().includes(q) ||
        p.description.toLowerCase().includes(q) ||
        (p.paletteCategory ?? p.category).toLowerCase().includes(q) ||
        (p.riskClass ?? 'passive').toLowerCase().includes(q),
    );
  }, [paletteSearch]);

  const defaultPaletteServer = useMemo(() => {
    const prefId = workflow?.settings?.defaultServerId;
    if (prefId) {
      const found = servers.find((s) => s.id === prefId);
      if (found) return found;
    }
    return servers[0] ?? null;
  }, [servers, workflow]);

  const passiveOnly = Boolean(workflow?.settings?.passiveOnly);
  const isRunning = activeRun?.workflowId === workflow?.id && activeRun?.status === 'running';
  const isPaused = activeRun?.workflowId === workflow?.id && activeRun?.status === 'paused';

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
          <span
            data-testid="editor-workflow-name"
            className="text-[13px] font-semibold text-[var(--rf-fg)] truncate max-w-[220px]"
          >
            {workflow?.name ?? 'Untitled workflow'}
          </span>

          <button
            type="button"
            onClick={() => setWorkflowTab('settings')}
            className="hidden xl:inline-flex items-center gap-1.5 ml-1 text-[11.5px] font-mono text-[var(--rf-mut)] hover:text-[var(--rf-accent)] whitespace-nowrap transition-colors"
            title="Configure out-of-scope exclusions & authorization"
          >
            <ShieldCheck
              className={`w-3.5 h-3.5 ${workflow?.scope.authorized ? 'text-[var(--rf-ok)]' : 'text-[var(--rf-warn)]'}`}
              aria-hidden="true"
            />
            <span>
              {workflow?.scope.outOfScope.length
                ? `${workflow.scope.outOfScope.length} excluded`
                : 'No exclusions'}
            </span>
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
                role="switch"
                aria-checked={passiveOnly}
                onClick={toggleWorkflowPassiveOnly}
                data-testid="passive-only-toggle"
                title="When ON, only passive nodes run; active-light and third-party nodes are skipped and logged."
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded border text-[11.5px] font-mono whitespace-nowrap transition-colors ${
                  passiveOnly
                    ? 'border-emerald-500/60 bg-emerald-500/15 text-emerald-400'
                    : 'border-[var(--rf-line)] bg-[var(--rf-bg)] text-[var(--rf-mut)] hover:text-[var(--rf-fg)]'
                }`}
              >
                <Shield className="w-3 h-3 shrink-0" aria-hidden="true" />
                <span>Passive only: {passiveOnly ? 'ON' : 'OFF'}</span>
              </button>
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
                onClick={handleExportWorkflowJson}
                title="Export workflow JSON (no server secrets)"
                data-testid="editor-export-btn"
                className="inline-flex items-center gap-1 px-2 py-1 rounded text-[12px] text-[var(--rf-mut)] hover:text-[var(--rf-fg)] hover:bg-[var(--rf-panel2)] whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" aria-hidden="true" />
                Export
              </button>
              {dagValidation && (dagValidation.errors.length > 0 || dagValidation.warnings.length > 0) && (
                <button
                  type="button"
                  onClick={() => setLogicMenuOpen((o) => !o)}
                  data-testid="workflow-logic-status-btn"
                  title="Inspect workflow logic errors and warnings"
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded border text-[11.5px] font-mono whitespace-nowrap transition-colors ${
                    dagValidation.errors.length > 0
                      ? 'border-[var(--rf-bad)]/60 bg-[var(--rf-bad)]/10 text-[var(--rf-bad)] hover:bg-[var(--rf-bad)]/15'
                      : 'border-[var(--rf-warn)]/60 bg-[var(--rf-warn)]/10 text-[var(--rf-warn)] hover:bg-[var(--rf-warn)]/15'
                  }`}
                >
                  <AlertTriangle className="w-3 h-3 shrink-0" aria-hidden="true" />
                  <span>
                    {dagValidation.errors.length > 0
                      ? `${dagValidation.errors.length} logic ${dagValidation.errors.length === 1 ? 'error' : 'errors'}`
                      : `${dagValidation.warnings.length} warning`}
                  </span>
                </button>
              )}
            </>
          )}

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

      {/* Active-run Draft Isolation Banner */}
      {workflow &&
        workflowTab !== 'versions' &&
        activeRun &&
        activeRun.workflowId === workflow.id &&
        (activeRun.status === 'running' || activeRun.status === 'paused' || activeRun.status === 'queued') &&
        activeRun.versionNumber != null && (
          <div
            data-testid="editor-active-run-banner"
            className="shrink-0 px-4 py-2 border-b border-[var(--rf-accent)]/40 bg-[var(--rf-accent)]/10 flex flex-wrap items-center justify-between gap-2 text-[12px]"
          >
            <span className="text-[var(--rf-fg)]">
              You are editing the draft. The running version is{' '}
              <strong className="font-mono text-[var(--rf-accent)]">v{activeRun.versionNumber}</strong> and will not
              change.
            </span>
            <button
              type="button"
              onClick={() => void openWorkflowVersion(workflow.id, activeRun.versionId)}
              className="px-2.5 py-1 rounded border border-[var(--rf-accent)]/50 bg-[var(--rf-panel)] text-[11.5px] font-mono text-[var(--rf-accent)] hover:bg-[var(--rf-panel2)] transition-colors"
            >
              Inspect v{activeRun.versionNumber}
            </button>
          </div>
        )}

      {/* Multi-tab Conflict Resolution Banner */}
      {conflictBanner && workflow && (
        <div
          data-testid="revision-conflict-banner"
          className="shrink-0 px-4 py-2 border-b border-[var(--rf-warn)]/50 bg-[var(--rf-warn)]/10 flex flex-wrap items-center justify-between gap-2 text-[12px]"
        >
          <div className="flex items-center gap-2 text-[var(--rf-warn)]">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>{conflictBanner.message}</span>
          </div>
          <div className="flex items-center gap-2">
            {conflictBanner.overwrittenDraft && (
              <button
                type="button"
                onClick={() => void keepLocalDraftAfterConflict()}
                className="px-2.5 py-1 rounded border border-[var(--rf-warn)]/60 bg-[var(--rf-panel)] text-[var(--rf-fg)] hover:border-[var(--rf-accent)] text-[11.5px] font-medium"
              >
                Keep my draft
              </button>
            )}
            <button
              type="button"
              onClick={dismissConflictBanner}
              aria-label="Dismiss conflict notice"
              className="p-1 rounded text-[var(--rf-mut)] hover:text-[var(--rf-fg)]"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Tab Content */}
      {workflowTab === 'settings' ? (
        <WorkflowSettingsPanel />
      ) : workflowTab === 'runs' ? (
        <WorkflowRunsTab />
      ) : workflowTab === 'versions' ? (
        <WorkflowVersionsTab />
      ) : (
        <>
          {/* Main Resizable 3-pane Editor Split */}
          <div className="relative flex-1 min-h-[140px] overflow-hidden flex">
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
                    {NODE_PALETTE_CATEGORIES.map((cat) => {
                      const items = filteredPlugins.filter((p) => (p.paletteCategory ?? 'Utilities') === cat);
                      if (items.length === 0) return null;
                      return (
                        <div key={cat} data-testid={`palette-cat-${cat.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`}>
                          <div className="font-mono text-[10px] uppercase tracking-wider text-[var(--rf-mut)] mb-1 px-0.5 flex items-center justify-between">
                            <span>{cat}</span>
                            <span className="opacity-60">{items.length}</span>
                          </div>
                          <div className="space-y-1">
                            {items.map((p) => {
                              const bin = p.tool?.binary;
                              const isMissingOnSrv = Boolean(
                                p.requiresServer &&
                                  bin &&
                                  defaultPaletteServer &&
                                  !defaultPaletteServer.tools[bin]?.installed,
                              );
                              return (
                                <div
                                  key={p.type}
                                  className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] hover:border-[var(--rf-accent)] transition-colors"
                                >
                                  <button
                                    type="button"
                                    onClick={() => addNode(p.type)}
                                    data-testid={`palette-node-${p.type}`}
                                    className="w-full text-left px-2 py-1.5 group"
                                  >
                                    <div className="flex items-center justify-between gap-1">
                                      <span className="font-mono text-[11.5px] font-medium text-[var(--rf-fg)] group-hover:text-[var(--rf-accent)] truncate">
                                        {p.label}
                                      </span>
                                      <RiskBadge riskClass={p.riskClass} compact />
                                    </div>
                                    <div className="text-[10px] text-[var(--rf-mut)] line-clamp-1 mt-0.5">
                                      {p.description}
                                    </div>
                                  </button>
                                  {isMissingOnSrv && defaultPaletteServer && bin && (
                                    <div className="px-2 pb-1.5 flex items-center justify-between gap-1 text-[9.5px] font-mono">
                                      <span className="text-[var(--rf-warn)]">not installed</span>
                                      <button
                                        type="button"
                                        onClick={() => void updateServerTool(defaultPaletteServer.id, bin)}
                                        className="inline-flex items-center gap-0.5 text-[var(--rf-accent)] hover:underline truncate"
                                        title={`Install ${bin} on ${defaultPaletteServer.name}`}
                                      >
                                        <Wrench className="w-2.5 h-2.5 shrink-0" aria-hidden="true" />
                                        <span className="truncate">Install on {defaultPaletteServer.name}</span>
                                      </button>
                                    </div>
                                  )}
                                </div>
                              );
                            })}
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
                    {NODE_PALETTE_CATEGORIES.map((cat) => {
                      const items = filteredPlugins.filter((p) => (p.paletteCategory ?? 'Utilities') === cat);
                      if (items.length === 0) return null;
                      return (
                        <div key={cat}>
                          <div className="font-mono text-[10px] uppercase tracking-wider text-[var(--rf-mut)] mb-1 px-0.5 flex items-center justify-between">
                            <span>{cat}</span>
                            <span className="opacity-60">{items.length}</span>
                          </div>
                          <div className="space-y-1">
                            {items.map((p) => (
                              <button
                                key={p.type}
                                type="button"
                                onClick={() => addNode(p.type)}
                                className="w-full text-left rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-2 py-1.5 hover:border-[var(--rf-accent)] transition-colors group"
                              >
                                <div className="flex items-center justify-between gap-1">
                                  <span className="font-mono text-[11.5px] font-medium text-[var(--rf-fg)] group-hover:text-[var(--rf-accent)] truncate">
                                    {p.label}
                                  </span>
                                  <RiskBadge riskClass={p.riskClass} compact />
                                </div>
                                <div className="text-[10px] text-[var(--rf-mut)] line-clamp-1 mt-0.5">{p.description}</div>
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
            <main
              ref={canvasContainerRef}
              className="relative flex-1 min-w-0 min-h-[140px] w-full h-full overflow-hidden bg-[var(--rf-bg)]"
              data-testid="workflow-canvas"
            >
              {canvasReady && (
                <div className="absolute inset-0 w-full h-full">
                  <ReactFlow
                    nodes={localNodes}
                    edges={rfEdges}
                    nodeTypes={nodeTypes}
                    edgeTypes={edgeTypes}
                    onNodesChange={onNodesChange}
                    onNodeDragStart={onNodeDragStart}
                    onNodeDragStop={onNodeDragStop}
                    onEdgesChange={onEdgesChange}
                    onConnect={onConnect}
                    onNodeClick={(_e, node) => {
                      setSelectedEdgeId(null);
                      setSelectedNodeId(node.id);
                      if (inspectorCollapsed) openInspectorPeek();
                    }}
                    onEdgeClick={(_e, edge) => {
                      setSelectedNodeId(null);
                      setSelectedEdgeId(edge.id);
                    }}
                    onNodeDoubleClick={(_e, node) => {
                      const wfNode = workflow?.nodes.find((n) => n.id === node.id);
                      if (wfNode?.data.type === 'javascript') {
                        setSelectedNodeId(wfNode.id);
                        setJsEditorNodeId(wfNode.id);
                      }
                    }}
                    onPaneClick={() => {
                      setSelectedNodeId(null);
                      setSelectedEdgeId(null);
                      setLogicMenuOpen(false);
                    }}
                    deleteKeyCode={['Backspace', 'Delete']}
                    edgesFocusable
                    minZoom={0.2}
                    maxZoom={2}
                    defaultViewport={{ x: 60, y: 60, zoom: DEFAULT_CANVAS_ZOOM }}
                    fitView={Boolean(workflow && workflow.nodes.length > 0)}
                    fitViewOptions={{ padding: 0.2, minZoom: 0.25, maxZoom: DEFAULT_CANVAS_ZOOM }}
                  >
                    {dotStyle && (
                      <Background
                        variant={BackgroundVariant.Dots}
                        gap={20}
                        size={dotStyle.size}
                        color={dotStyle.color}
                      />
                    )}
                    <Controls showInteractive={false} />
                    <CanvasZoomBadge />
                    <CanvasAutoFit fitKey={fitKey} />
                    <MiniMap
                      pannable
                      zoomable
                      nodeColor="var(--rf-line)"
                      maskColor="rgba(12, 18, 24, 0.55)"
                    />
                  </ReactFlow>
                </div>
              )}

              {workflow && workflow.nodes.length === 0 && (
                <div
                  className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center p-6"
                  data-testid="blank-canvas-overlay"
                >
                  <div className="pointer-events-auto max-w-sm rounded-lg border border-[var(--rf-line)] bg-[var(--rf-panel)]/95 backdrop-blur-sm px-6 py-5 text-center shadow-xl">
                    <h2 className="text-[14.5px] font-semibold text-[var(--rf-fg)]">Blank workflow</h2>
                    <p className="mt-1.5 text-[12.5px] text-[var(--rf-mut)] leading-relaxed">
                      A <strong className="text-[var(--rf-fg)]">Target</strong> node is required to initiate reconnaissance. Add one below, then connect recon tools from the left palette.
                    </p>
                    <div className="mt-4 flex items-center justify-center">
                      <button
                        type="button"
                        onClick={() => addNode('target', { x: 140, y: 180 })}
                        data-testid="blank-canvas-add-target-btn"
                        className="px-3.5 py-1.5 rounded-md bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[12.5px] font-medium hover:brightness-105 transition-all"
                      >
                        Add Target node
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {logicMenuOpen && dagValidation && (dagValidation.errors.length > 0 || dagValidation.warnings.length > 0) && (
                <div
                  data-testid="workflow-logic-popover"
                  className="absolute top-3 right-3 z-30 w-[360px] max-w-[calc(100%-24px)] rounded-lg border border-[var(--rf-line)] bg-[var(--rf-panel)] shadow-2xl overflow-hidden"
                >
                  <div className="px-3.5 py-2.5 border-b border-[var(--rf-line)] flex items-center justify-between gap-2">
                    <span className="font-mono text-[11px] uppercase tracking-wider text-[var(--rf-fg)] font-semibold">
                      Workflow logic checks
                    </span>
                    <button
                      type="button"
                      onClick={() => setLogicMenuOpen(false)}
                      aria-label="Close logic checks"
                      className="text-[var(--rf-mut)] hover:text-[var(--rf-fg)]"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <div className="max-h-72 overflow-y-auto divide-y divide-[var(--rf-line)]/70">
                    {dagValidation.errors.map((err, idx) => (
                      <div key={`${err.code}-${err.nodeId ?? idx}`} className="p-3 space-y-1">
                        <div className="flex items-start justify-between gap-2">
                          <span className="text-[12px] font-medium text-[var(--rf-bad)] leading-snug">
                            {err.message}
                          </span>
                          <span className="font-mono text-[9.5px] uppercase text-[var(--rf-mut)] shrink-0">
                            {err.code.replace(/_/g, ' ')}
                          </span>
                        </div>
                        <p className="text-[11.5px] text-[var(--rf-mut)] leading-snug">{err.fixHint}</p>
                        {(err.code === 'EMPTY_WORKFLOW' || err.code === 'MISSING_TARGET_NODE') && (
                          <button
                            type="button"
                            onClick={() => {
                              addNode('target', { x: 100, y: 160 });
                              setLogicMenuOpen(false);
                            }}
                            className="mt-1 inline-flex items-center px-2 py-0.5 rounded bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[11px] font-medium hover:brightness-105"
                          >
                            + Add Target node
                          </button>
                        )}
                        {err.nodeId && (
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedNodeId(err.nodeId!);
                              setLogicMenuOpen(false);
                            }}
                            className="mt-1 inline-flex items-center px-2 py-0.5 rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[11px] text-[var(--rf-fg)] hover:border-[var(--rf-accent)]"
                          >
                            Inspect node
                          </button>
                        )}
                      </div>
                    ))}
                    {dagValidation.warnings.map((warn, idx) => (
                      <div key={`${warn.code}-${idx}`} className="p-3 space-y-1">
                        <div className="text-[12px] font-medium text-[var(--rf-warn)] leading-snug">{warn.message}</div>
                        <p className="text-[11.5px] text-[var(--rf-mut)] leading-snug">{warn.fixHint}</p>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {servers.length === 0 && !logicMenuOpen && workflow && workflow.nodes.length > 0 && (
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

      {/* Floating JavaScript Advanced Editor Window (portaled over the canvas) */}
      {activeJsEditorNode && (
        <JavaScriptInspectorModal
          node={activeJsEditorNode}
          onClose={() => setJsEditorNodeId(null)}
          onOpenDocs={() => setJsDocsPlugin(getNodePlugin('javascript') ?? null)}
        />
      )}
      <NodeDocsModal plugin={jsDocsPlugin} onClose={() => setJsDocsPlugin(null)} />
    </div>
  );
}
