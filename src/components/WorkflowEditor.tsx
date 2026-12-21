import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ReactFlow,
  ReactFlowProvider,
  Background,
  Controls,
  ControlButton,
  MiniMap,
  Panel,
  useReactFlow,
  useViewportStore as useFlowStore,
  useViewport,
  type Connection,
  type OnEdgesChange,
  type OnNodesChange,
  type OnConnectStartParams,
  type Node,
  type Edge,
  BackgroundVariant,
  ConnectionLineType,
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
  Plus,
  Minus,
  Maximize2,
  Search,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  AlertTriangle,
  X,
  Server,
  Clock,
  Webhook,
  Send,
  MessageSquare,
  Mail,
  Hash,
  GitBranch,
  Info,
  Folder,
} from 'lucide-react';
import { WorkflowExplorerModal } from './WorkflowExplorerModal';
import { effectiveRisk } from '../../packages/nodes/risk';
import {
  CANVAS_MAX_ZOOM,
  CANVAS_MIN_ZOOM,
  DEFAULT_CANVAS_ZOOM,
  clampZoom,
  computeCenteredViewportAtZoom,
  computeZoomAroundPoint,
  normalizeWheelZoomFactor,
  stepExponentialZoom,
} from '../utils/canvasZoom';
import { HIDE_REACT_FLOW_ATTRIBUTION } from '../shared/canvasConfig';
import { buildPerNodeIssuesMap, validateAndPlanDag, type GroupedValidationIssue } from '../shared/dag';
import type { NodeDimensions } from '../shared/layout';
import {
  ALL_NODE_PLUGINS,
  NODE_PALETTE_CATEGORIES,
  checkEdgeCompatibility,
  getNodeManifest,
  getNodePlugin,
} from '../shared/nodes';
import type { ReconNodePlugin, ServerRecord, WorkflowEdgeInstance, WorkflowNodeInstance } from '../shared/types';
import { useReconStore, type QuickAddAnchor } from '../store/useReconStore';
import { DeletableEdge } from './DeletableEdge';
import { ReconNodeCard } from './ReconNodeCard';
import { ThemeToggleButton } from './ThemeToggleButton';
import { RiskBadge } from './RiskBadge';
import { NodeInspector } from './NodeInspector';
import { RunConsole } from './RunConsole';
import { RunsView } from './RunsView';
import { WorkflowSettingsPanel } from './WorkflowSettingsPanel';
import { WorkflowVersionsTab } from './WorkflowVersionsTab';
import { JavaScriptInspectorModal } from './JavaScriptInspectorModal';
import { NodeDocsModal } from './NodeDocsModal';
import { ToolInstallDrawer } from './ToolInstallDrawer';

const COMING_SOON_TRIGGER_TILES = [
  { id: 'trigger_email', label: 'Email', desc: 'Start from an inbound email address', icon: Mail },
  { id: 'trigger_slack', label: 'Slack', desc: 'Start from a Slack slash command', icon: Hash },
  { id: 'trigger_discord', label: 'Discord', desc: 'Start from a Discord bot command', icon: MessageSquare },
  { id: 'trigger_github', label: 'GitHub event', desc: 'Start on repository push or release', icon: GitBranch },
] as const;

const DRAG_DATA_MIME = 'application/reconflow-node-type';

const StageGroupBackdrop = memo(function StageGroupBackdrop({
  data,
}: {
  data: { label: string; stageNumber: number; color: string; width: number; height: number };
}) {
  const zoom = useFlowStore((s) => s.transform[2]);
  const titleFontPx = zoom < 0.65 ? Math.min(16, Math.max(11, Math.round(7.4 / Math.max(zoom, 0.35)))) : 11;

  return (
    <div
      data-testid={`stage-band-${data.stageNumber}`}
      style={{
        width: data.width,
        height: data.height,
        borderColor: `${data.color}40`,
        backgroundColor: `${data.color}0d`,
      }}
      className="rounded-xl border border-dashed pointer-events-none select-none px-3 py-2.5"
    >
      <div
        style={{
          color: data.color,
          fontSize: `${titleFontPx}px`,
          lineHeight: 1.2,
        }}
        className="font-mono font-semibold uppercase tracking-wider truncate"
      >
        Stage {data.stageNumber} · {data.label}
      </div>
    </div>
  );
});

const ChainLabelBackdrop = memo(function ChainLabelBackdrop({ data }: { data: { label: string } }) {
  return (
    <div className="pointer-events-none select-none font-mono text-[10px] uppercase tracking-wider text-[var(--rf-mut)] bg-[var(--rf-bg)]/85 px-1.5 py-0.5 rounded border border-[var(--rf-line)]">
      {data.label}
    </div>
  );
});

const nodeTypes = {
  reconNode: ReconNodeCard,
  stageGroup: StageGroupBackdrop,
  chainLabel: ChainLabelBackdrop,
};
const edgeTypes = { deletable: DeletableEdge };

function pointToSegmentDistance(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 0.0001) return Math.hypot(px - x1, py - y1);
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

function snapToGrid(v: number, grid = 20): number {
  return Math.round(v / grid) * grid;
}

/**
 * Centers the canvas at the default 80% zoom on initial workflow load, import, or template
 * instantiation (`fitViewNonce`), and gently recenters WITHOUT changing zoom percentage when
 * Auto layout runs (`layoutRecenterNonce`). Never triggers on panel resize or node selection.
 */
function CanvasAutoFit({
  workflowId,
  hasNodes,
  fitViewNonce,
  layoutRecenterNonce,
  canonicalNodes,
  measuredMapRef,
  containerRef,
  leftOverlayOffset,
  rightOverlayOffset,
  onCancelSmoothZoom,
}: {
  workflowId: string;
  hasNodes: boolean;
  fitViewNonce: number;
  layoutRecenterNonce: number;
  canonicalNodes: Node[];
  measuredMapRef: React.MutableRefObject<Record<string, { width?: number; height?: number }>>;
  containerRef: React.RefObject<HTMLDivElement | null>;
  leftOverlayOffset: number;
  rightOverlayOffset: number;
  onCancelSmoothZoom: () => void;
}) {
  const { getViewport, setViewport } = useReactFlow();
  const lastFitRef = useRef<{ wfId: string; nonce: number } | null>(null);
  const lastLayoutNonceRef = useRef<number>(layoutRecenterNonce);
  const latestNodesRef = useRef<Node[]>(canonicalNodes);
  latestNodesRef.current = canonicalNodes;
  const offsetsRef = useRef({ left: leftOverlayOffset, right: rightOverlayOffset });
  offsetsRef.current = { left: leftOverlayOffset, right: rightOverlayOffset };

  const buildNodeBoxes = useCallback(() => {
    return latestNodesRef.current
      .filter((n) => n.type === 'reconNode')
      .map((n) => ({
        position: n.position,
        measured: measuredMapRef.current[n.id] ?? n.measured,
      }));
  }, [measuredMapRef]);

  useEffect(() => {
    if (!workflowId || !hasNodes) return;
    const prev = lastFitRef.current;
    if (prev && prev.wfId === workflowId && prev.nonce === fitViewNonce) return;
    const isInitialMount = prev === null || prev.wfId !== workflowId;
    lastFitRef.current = { wfId: workflowId, nonce: fitViewNonce };

    const raf = requestAnimationFrame(() => {
      onCancelSmoothZoom();
      const rect = containerRef.current?.getBoundingClientRect();
      const width = rect?.width ?? 1200;
      const height = rect?.height ?? 720;
      const vp = computeCenteredViewportAtZoom(
        buildNodeBoxes(),
        width,
        height,
        DEFAULT_CANVAS_ZOOM,
        {
          leftOffset: offsetsRef.current.left,
          rightOffset: offsetsRef.current.right,
        },
      );
      void setViewport(vp, { duration: isInitialMount ? 0 : 220 });
    });
    return () => cancelAnimationFrame(raf);
  }, [workflowId, hasNodes, fitViewNonce, containerRef, buildNodeBoxes, setViewport, onCancelSmoothZoom]);

  useEffect(() => {
    if (lastLayoutNonceRef.current === layoutRecenterNonce) return;
    lastLayoutNonceRef.current = layoutRecenterNonce;
    if (!workflowId || !hasNodes) return;

    const raf = requestAnimationFrame(() => {
      onCancelSmoothZoom();
      const currentZoom = getViewport().zoom;
      const rect = containerRef.current?.getBoundingClientRect();
      const width = rect?.width ?? 1200;
      const height = rect?.height ?? 720;
      const vp = computeCenteredViewportAtZoom(
        buildNodeBoxes(),
        width,
        height,
        currentZoom,
        {
          leftOffset: offsetsRef.current.left,
          rightOffset: offsetsRef.current.right,
        },
      );
      void setViewport(vp, { duration: 240 });
    });
    return () => cancelAnimationFrame(raf);
  }, [
    layoutRecenterNonce,
    workflowId,
    hasNodes,
    containerRef,
    buildNodeBoxes,
    getViewport,
    setViewport,
    onCancelSmoothZoom,
  ]);

  return null;
}

function CanvasZoomBadge({
  leftOffset,
  onResetZoom,
}: {
  leftOffset: number;
  onResetZoom: () => void;
}) {
  const { zoom } = useViewport();
  const pct = Math.round(zoom * 100);
  const defaultPct = Math.round(DEFAULT_CANVAS_ZOOM * 100);
  return (
    <Panel
      position="bottom-left"
      style={{
        marginLeft: `${leftOffset + 46}px`,
        marginBottom: '14px',
        transition: 'margin-left 150ms ease',
      }}
    >
      <button
        type="button"
        onClick={onResetZoom}
        title={`Reset canvas zoom to ${defaultPct}%`}
        aria-label={`Canvas zoom ${pct}%. Click to reset to ${defaultPct}%`}
        data-testid="canvas-zoom-badge"
        className="px-2 py-1 rounded border border-[var(--rf-line)] bg-[var(--rf-panel)]/95 font-mono text-[11px] text-[var(--rf-mut)] hover:text-[var(--rf-fg)] hover:border-[var(--rf-accent)] shadow-sm tabular-nums transition-colors"
      >
        {pct}%
      </button>
    </Panel>
  );
}

interface QuickAddPopoverProps {
  anchor: QuickAddAnchor;
  sourceNode: WorkflowNodeInstance | undefined;
  onSelect: (pluginType: string) => void;
  onClose: () => void;
}

function QuickAddPopover({ anchor, sourceNode, onSelect, onClose }: QuickAddPopoverProps) {
  const [query, setQuery] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const compatiblePlugins = useMemo(() => {
    if (!sourceNode) return [];
    const srcPlugin = getNodePlugin(sourceNode.data.type);
    if (!srcPlugin) return [];
    const srcPort =
      srcPlugin.outputs.find((p) => p.id === (anchor.sourceHandle || 'out')) ?? srcPlugin.outputs[0];
    if (!srcPort) return [];

    const q = query.trim().toLowerCase();
    return ALL_NODE_PLUGINS.filter((p) => {
      if (p.comingSoon || p.isTrigger) return false;
      const inPort = p.inputs[0];
      if (!inPort) return false;
      const compat = checkEdgeCompatibility(srcPort.type, inPort.type, {
        sourceNodeType: sourceNode.data.type,
        targetNodeType: p.type,
      });
      if (!compat.compatible) return false;
      if (!q) return true;
      return (
        p.label.toLowerCase().includes(q) ||
        p.type.toLowerCase().includes(q) ||
        p.description.toLowerCase().includes(q) ||
        (p.paletteCategory ?? p.category).toLowerCase().includes(q)
      );
    });
  }, [sourceNode, anchor.sourceHandle, query]);

  const maxW = 264;
  const maxH = 310;
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
  const left = Math.max(12, Math.min(anchor.clientX + 8, vw - maxW - 12));
  const top = Math.max(56, Math.min(anchor.clientY - 12, vh - maxH - 12));

  return (
    <div
      style={{ position: 'fixed', left, top, width: maxW, zIndex: 60 }}
      data-testid="quick-add-popover"
      role="dialog"
      aria-label="Quick add compatible node"
      className="rounded-lg border border-[var(--rf-line)] bg-[var(--rf-panel)] shadow-2xl overflow-hidden flex flex-col"
    >
      <div className="px-2.5 py-2 border-b border-[var(--rf-line)] flex items-center gap-1.5">
        <Search className="w-3.5 h-3.5 text-[var(--rf-mut)] shrink-0" aria-hidden="true" />
        <input
          ref={inputRef}
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && compatiblePlugins.length > 0) {
              e.preventDefault();
              onSelect(compatiblePlugins[0].type);
            }
          }}
          placeholder="Add next compatible node..."
          data-testid="quick-add-search"
          className="flex-1 min-w-0 bg-transparent text-[12px] text-[var(--rf-fg)] focus:outline-none"
        />
        <button
          type="button"
          onClick={onClose}
          aria-label="Close quick add"
          className="p-0.5 rounded text-[var(--rf-mut)] hover:text-[var(--rf-fg)]"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
      <div className="max-h-[248px] overflow-y-auto p-1.5 space-y-0.5">
        {compatiblePlugins.length === 0 ? (
          <div className="px-2 py-4 text-center text-[11.5px] text-[var(--rf-mut)]">
            No compatible downstream nodes found.
          </div>
        ) : (
          compatiblePlugins.map((p) => {
            const m = getNodeManifest(p.type);
            const eff = m ? effectiveRisk(m, p.defaultConfig) : undefined;
            return (
              <button
                key={p.type}
                type="button"
                onClick={() => onSelect(p.type)}
                data-testid={`quick-add-item-${p.type}`}
                className="w-full text-left px-2 py-1.5 rounded hover:bg-[var(--rf-panel2)] flex items-center justify-between gap-2 transition-colors group"
              >
                <div className="min-w-0">
                  <div className="font-mono text-[11.5px] font-medium text-[var(--rf-fg)] group-hover:text-[var(--rf-accent)] truncate">
                    {p.label}
                  </div>
                  <div className="text-[10px] text-[var(--rf-mut)] truncate">{p.description}</div>
                </div>
                {eff && <RiskBadge result={eff} compact />}
              </button>
            );
          })
        )}
      </div>
    </div>
  );
}

interface FlowCanvasInnerProps {
  workflowId: string;
  canonicalNodes: Node[];
  workflowNodeCount: number;
  rfEdges: Edge[];
  dotStyle: { color: string; size: number } | null;
  fitViewNonce: number;
  layoutRecenterNonce: number;
  hasNodes: boolean;
  hasTrigger: boolean;
  leftOverlayOffset: number;
  rightOverlayOffset: number;
  measuredMapRef: React.MutableRefObject<Record<string, { width?: number; height?: number }>>;
  onCommitNodes: (reconNodes: Node[], isRemoval: boolean) => void;
  onEdgesChange: OnEdgesChange<Edge>;
  onConnect: (conn: Connection) => void;
  onSelectNode: (nodeId: string) => void;
  onSelectEdge: (edgeId: string) => void;
  onDoubleClickNode: (nodeId: string) => void;
  onPaneClear: () => void;
}

const FlowCanvasInner = memo(function FlowCanvasInner({
  workflowId,
  canonicalNodes,
  workflowNodeCount,
  rfEdges,
  dotStyle,
  fitViewNonce,
  layoutRecenterNonce,
  hasNodes,
  hasTrigger,
  leftOverlayOffset,
  rightOverlayOffset,
  measuredMapRef,
  onCommitNodes,
  onEdgesChange,
  onConnect,
  onSelectNode,
  onSelectEdge,
  onDoubleClickNode,
  onPaneClear,
}: FlowCanvasInnerProps) {
  const { screenToFlowPosition, getViewport, setViewport, zoomIn, zoomOut, zoomTo, fitView } =
    useReactFlow();
  const workflow = useReconStore((s) => s.workflow);
  const theme = useReconStore((s) => s.theme);
  const edgeStyle = useReconStore((s) => s.edgeStyle);
  const addNode = useReconStore((s) => s.addNode);
  const addNodeAndConnect = useReconStore((s) => s.addNodeAndConnect);
  const insertNodeOnEdge = useReconStore((s) => s.insertNodeOnEdge);
  const clearEdgeRoutes = useReconStore((s) => s.clearEdgeRoutes);
  const setQuickAddAnchor = useReconStore((s) => s.setQuickAddAnchor);
  const setToast = useReconStore((s) => s.setToast);
  const layoutAnimating = useReconStore((s) => s.layoutAnimating);

  const canvasWrapperRef = useRef<HTMLDivElement | null>(null);
  const smoothZoomRafRef = useRef<number | null>(null);
  const smoothZoomTargetRef = useRef<number | null>(null);
  const smoothZoomCursorRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const smoothZoomLastTsRef = useRef<number>(0);
  const applyingSmoothZoomRef = useRef(false);

  const cancelSmoothZoom = useCallback(() => {
    if (smoothZoomRafRef.current !== null) {
      cancelAnimationFrame(smoothZoomRafRef.current);
      smoothZoomRafRef.current = null;
    }
    smoothZoomTargetRef.current = null;
    smoothZoomLastTsRef.current = 0;
  }, []);

  useEffect(() => {
    const el = canvasWrapperRef.current;
    if (!el) return;

    const stepLoop = (ts: number) => {
      const targetZoom = smoothZoomTargetRef.current;
      if (targetZoom === null) {
        smoothZoomRafRef.current = null;
        return;
      }

      const currentVp = getViewport();
      const dtMs = smoothZoomLastTsRef.current > 0 ? ts - smoothZoomLastTsRef.current : 16;
      smoothZoomLastTsRef.current = ts;

      const { zoom: nextZoom, done } = stepExponentialZoom(currentVp.zoom, targetZoom, dtMs);
      const { x: cursorX, y: cursorY } = smoothZoomCursorRef.current;
      const nextVp = computeZoomAroundPoint(currentVp, nextZoom, cursorX, cursorY);

      applyingSmoothZoomRef.current = true;
      void setViewport(nextVp);
      applyingSmoothZoomRef.current = false;

      if (done) {
        smoothZoomRafRef.current = null;
        smoothZoomTargetRef.current = null;
        smoothZoomLastTsRef.current = 0;
      } else {
        smoothZoomRafRef.current = requestAnimationFrame(stepLoop);
      }
    };

    const handleWheel = (e: WheelEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target?.closest(
          '.nowheel, .react-flow__minimap, .react-flow__controls, .react-flow__panel',
        )
      ) {
        return;
      }
      if (e.deltaY === 0) return;

      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const cursorX = e.clientX - rect.left;
      const cursorY = e.clientY - rect.top;
      const factor = normalizeWheelZoomFactor(e.deltaY, e.deltaMode, e.ctrlKey);
      const currentVp = getViewport();
      const baseZoom = smoothZoomTargetRef.current ?? currentVp.zoom;
      const nextTarget = clampZoom(baseZoom * factor, CANVAS_MIN_ZOOM, CANVAS_MAX_ZOOM);

      const prefersReducedMotion =
        typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;

      if (prefersReducedMotion) {
        cancelSmoothZoom();
        applyingSmoothZoomRef.current = true;
        void setViewport(computeZoomAroundPoint(currentVp, nextTarget, cursorX, cursorY));
        applyingSmoothZoomRef.current = false;
        return;
      }

      smoothZoomTargetRef.current = nextTarget;
      smoothZoomCursorRef.current = { x: cursorX, y: cursorY };

      if (smoothZoomRafRef.current === null) {
        smoothZoomLastTsRef.current = performance.now();
        smoothZoomRafRef.current = requestAnimationFrame(stepLoop);
      }
    };

    el.addEventListener('wheel', handleWheel, { passive: false });
    return () => {
      el.removeEventListener('wheel', handleWheel);
      cancelSmoothZoom();
    };
  }, [getViewport, setViewport, cancelSmoothZoom]);

  const handleSmoothZoomIn = useCallback(() => {
    cancelSmoothZoom();
    void zoomIn({ duration: 220 });
  }, [cancelSmoothZoom, zoomIn]);

  const handleSmoothZoomOut = useCallback(() => {
    cancelSmoothZoom();
    void zoomOut({ duration: 220 });
  }, [cancelSmoothZoom, zoomOut]);

  const handleSmoothResetZoom = useCallback(() => {
    cancelSmoothZoom();
    void zoomTo(DEFAULT_CANVAS_ZOOM, { duration: 220 });
  }, [cancelSmoothZoom, zoomTo]);

  const handleSmoothFitView = useCallback(() => {
    cancelSmoothZoom();
    void fitView({
      padding: 0.08,
      minZoom: CANVAS_MIN_ZOOM,
      maxZoom: DEFAULT_CANVAS_ZOOM,
      duration: 240,
    });
  }, [cancelSmoothZoom, fitView]);

  const connectStartRef = useRef<OnConnectStartParams | null>(null);
  const [dropHintEdgeId, setDropHintEdgeId] = useState<string | null>(null);

  // High-frequency node drag state stays strictly local to FlowCanvasInner so dragging
  // never re-renders the surrounding WorkflowEditor shell, inspector, palette, or console.
  const [localNodes, setLocalNodes] = useState<Node[]>(canonicalNodes);
  const localNodesRef = useRef<Node[]>(canonicalNodes);
  const isDraggingRef = useRef(false);

  useEffect(() => {
    if (isDraggingRef.current) return;
    localNodesRef.current = canonicalNodes;
    setLocalNodes(canonicalNodes);
  }, [canonicalNodes]);

  const onNodesChange: OnNodesChange<Node> = useCallback(
    (changes) => {
      const prevNodes = localNodesRef.current;
      const nextRfNodes = changes.applyTo(prevNodes);
      localNodesRef.current = nextRfNodes;
      setLocalNodes(nextRfNodes);

      let measuredChanged = false;
      for (const n of nextRfNodes) {
        if (
          n.measured &&
          (n.measured.width !== measuredMapRef.current[n.id]?.width ||
            n.measured.height !== measuredMapRef.current[n.id]?.height)
        ) {
          if (!measuredChanged) {
            measuredMapRef.current = { ...measuredMapRef.current };
            measuredChanged = true;
          }
          measuredMapRef.current[n.id] = n.measured;
        }
      }

      if (nextRfNodes.length !== prevNodes.length) {
        const reconOnly = nextRfNodes.filter((n) => n.type === 'reconNode');
        if (reconOnly.length !== workflowNodeCount) {
          onCommitNodes(reconOnly, true);
        }
      }
    },
    [measuredMapRef, workflowNodeCount, onCommitNodes],
  );

  const onNodeDragStart = useCallback(() => {
    isDraggingRef.current = true;
    clearEdgeRoutes();
  }, [clearEdgeRoutes]);

  const onNodeDragStop = useCallback(() => {
    isDraggingRef.current = false;
    const reconOnly = localNodesRef.current.filter((n) => n.type === 'reconNode');
    onCommitNodes(reconOnly, false);
  }, [onCommitNodes]);

  const findClosestEdge = useCallback(
    (flowPos: { x: number; y: number }): WorkflowEdgeInstance | null => {
      if (!workflow) return null;
      const nodeById = new Map(workflow.nodes.map((n) => [n.id, n]));
      let bestEdge: WorkflowEdgeInstance | null = null;
      let bestDist = 34;

      for (const edge of workflow.edges) {
        const src = nodeById.get(edge.source);
        const dst = nodeById.get(edge.target);
        if (!src || !dst) continue;
        const srcW = measuredMapRef.current[src.id]?.width ?? 224;
        const srcH = measuredMapRef.current[src.id]?.height ?? 92;
        const dstH = measuredMapRef.current[dst.id]?.height ?? 92;
        const dist = pointToSegmentDistance(
          flowPos.x,
          flowPos.y,
          src.position.x + srcW,
          src.position.y + srcH / 2,
          dst.position.x,
          dst.position.y + dstH / 2,
        );
        if (dist < bestDist) {
          bestDist = dist;
          bestEdge = edge;
        }
      }
      return bestEdge;
    },
    [workflow, measuredMapRef],
  );

  const findNearbyCompatibleOutput = useCallback(
    (
      flowPos: { x: number; y: number },
      targetType: string,
    ): { nodeId: string; handleId: string } | null => {
      if (!workflow) return null;
      const dstPlugin = getNodePlugin(targetType);
      const dstPort = dstPlugin?.inputs[0];
      if (!dstPlugin || !dstPort) return null;

      let best: { nodeId: string; handleId: string; dist: number } | null = null;
      for (const n of workflow.nodes) {
        const srcPlugin = getNodePlugin(n.data.type);
        const srcPort = srcPlugin?.outputs[0];
        if (!srcPlugin || !srcPort) continue;
        const compat = checkEdgeCompatibility(srcPort.type, dstPort.type, {
          sourceNodeType: n.data.type,
          targetNodeType: targetType,
        });
        if (!compat.compatible) continue;
        const w = measuredMapRef.current[n.id]?.width ?? 224;
        const h = measuredMapRef.current[n.id]?.height ?? 92;
        const handleX = n.position.x + w;
        const handleY = n.position.y + h / 2;
        const dist = Math.hypot(flowPos.x - handleX, flowPos.y - handleY);
        if (dist <= 95 && (!best || dist < best.dist)) {
          best = { nodeId: n.id, handleId: srcPort.id, dist };
        }
      }
      return best ? { nodeId: best.nodeId, handleId: best.handleId } : null;
    },
    [workflow, measuredMapRef],
  );

  const handleDragOver = useCallback(
    (e: React.DragEvent<HTMLDivElement>) => {
      if (!e.dataTransfer.types.includes(DRAG_DATA_MIME)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      const flowPos = screenToFlowPosition({ x: e.clientX, y: e.clientY });
      const edge = findClosestEdge(flowPos);
      setDropHintEdgeId((prev) => (prev === (edge?.id ?? null) ? prev : (edge?.id ?? null)));
    },
    [screenToFlowPosition, findClosestEdge],
  );

  const handleDragLeave = useCallback(() => {
    setDropHintEdgeId(null);
  }, []);

  const handleDrop = useCallback(
    (e: React.DragEvent<HTMLDivElement>) => {
      e.preventDefault();
      setDropHintEdgeId(null);
      const nodeType = e.dataTransfer.getData(DRAG_DATA_MIME);
      if (!nodeType) return;
      const plugin = getNodePlugin(nodeType);
      if (!plugin) return;
      if (plugin.comingSoon) {
        setToast({ kind: 'info', message: `${plugin.label}: Coming soon — Needs Meta business setup.` });
        return;
      }
      // Enforce trigger-first rule (Section C): nothing except a trigger can be added until a trigger exists
      if (!hasTrigger && !plugin.isTrigger && !nodeType.startsWith('trigger_')) {
        setToast({ kind: 'info', message: 'Add a trigger first before adding other nodes.' });
        return;
      }

      const flowPos = screenToFlowPosition({ x: e.clientX, y: e.clientY });
      const snappedPos = {
        x: snapToGrid(flowPos.x - 100),
        y: snapToGrid(flowPos.y - 40),
      };

      const hitEdge = findClosestEdge(flowPos);
      if (hitEdge) {
        const res = insertNodeOnEdge({
          type: nodeType,
          edgeId: hitEdge.id,
          position: snappedPos,
        });
        if (!res.ok && res.reason) {
          setToast({ kind: 'err', message: res.reason });
        }
        return;
      }

      const nearby = findNearbyCompatibleOutput(flowPos, nodeType);
      if (nearby) {
        addNodeAndConnect({
          type: nodeType,
          position: snappedPos,
          sourceNodeId: nearby.nodeId,
          sourceHandle: nearby.handleId,
        });
        return;
      }

      addNode(nodeType, snappedPos);
    },
    [
      hasTrigger,
      screenToFlowPosition,
      findClosestEdge,
      findNearbyCompatibleOutput,
      insertNodeOnEdge,
      addNodeAndConnect,
      addNode,
      setToast,
    ],
  );

  const decoratedEdges = useMemo<Edge[]>(() => {
    if (!dropHintEdgeId) return rfEdges;
    return rfEdges.map((edge) =>
      edge.id === dropHintEdgeId
        ? {
            ...edge,
            animated: true,
            style: { ...(edge.style ?? {}), stroke: 'var(--rf-accent)', strokeWidth: 3 },
          }
        : edge,
    );
  }, [rfEdges, dropHintEdgeId]);

  const minimapMaskColor = theme === 'dark' ? 'rgba(12, 18, 24, 0.62)' : 'rgba(226, 232, 240, 0.62)';

  return (
    <div
      ref={canvasWrapperRef}
      className={`absolute inset-0 w-full h-full ${layoutAnimating ? 'rf-layout-animating' : ''}`}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <ReactFlow
        nodes={localNodes}
        edges={decoratedEdges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        connectionLineType={edgeStyle === 'curved' ? ConnectionLineType.Bezier : ConnectionLineType.SmoothStep}
        proOptions={{ hideAttribution: HIDE_REACT_FLOW_ATTRIBUTION }}
        onNodesChange={onNodesChange}
        onNodeDragStart={onNodeDragStart}
        onNodeDragStop={onNodeDragStop}
        onEdgesChange={onEdgesChange}
        onMoveStart={(event) => {
          if (event && !applyingSmoothZoomRef.current) {
            cancelSmoothZoom();
          }
        }}
        onConnect={(conn) => {
          connectStartRef.current = null;
          onConnect(conn);
        }}
        onConnectStart={(_event, params) => {
          connectStartRef.current = params;
        }}
        onConnectEnd={(event) => {
          const start = connectStartRef.current;
          connectStartRef.current = null;
          if (!start || start.handleType !== 'source' || !start.nodeId) return;
          const targetEl = event.target as HTMLElement | null;
          if (!targetEl?.classList.contains('react-flow__pane')) return;
          const clientX =
            'clientX' in event
              ? event.clientX
              : event.changedTouches?.[0]?.clientX ?? 0;
          const clientY =
            'clientY' in event
              ? event.clientY
              : event.changedTouches?.[0]?.clientY ?? 0;
          const flowPos = screenToFlowPosition({ x: clientX, y: clientY });
          setQuickAddAnchor({
            sourceNodeId: start.nodeId,
            sourceHandle: start.handleId ?? 'out',
            clientX,
            clientY,
            flowX: snapToGrid(flowPos.x),
            flowY: snapToGrid(flowPos.y - 36),
          });
        }}
        onNodeClick={(_e, node) => {
          if (node.type !== 'reconNode') return;
          onSelectNode(node.id);
        }}
        onEdgeClick={(_e, edge) => onSelectEdge(edge.id)}
        onNodeDoubleClick={(_e, node) => {
          if (node.type !== 'reconNode') return;
          onDoubleClickNode(node.id);
        }}
        onPaneClick={onPaneClear}
        deleteKeyCode={['Backspace', 'Delete']}
        edgesFocusable
        zoomOnScroll={false}
        minZoom={CANVAS_MIN_ZOOM}
        maxZoom={CANVAS_MAX_ZOOM}
        defaultViewport={{ x: 60, y: 60, zoom: DEFAULT_CANVAS_ZOOM }}
        fitViewOptions={{ padding: 0.08, minZoom: CANVAS_MIN_ZOOM, maxZoom: DEFAULT_CANVAS_ZOOM }}
      >
        {dotStyle && (
          <Background
            variant={BackgroundVariant.Dots}
            gap={20}
            size={dotStyle.size}
            color={dotStyle.color}
          />
        )}
        <Controls
          showZoom={false}
          showFitView={false}
          showInteractive={false}
          style={{
            marginLeft: `${leftOverlayOffset + 12}px`,
            marginBottom: '12px',
            transition: 'margin-left 150ms ease',
          }}
        >
          <ControlButton
            onClick={handleSmoothZoomIn}
            title="Zoom in"
            aria-label="Zoom in"
            data-testid="canvas-zoom-in"
          >
            <Plus className="w-3.5 h-3.5" aria-hidden="true" />
          </ControlButton>
          <ControlButton
            onClick={handleSmoothZoomOut}
            title="Zoom out"
            aria-label="Zoom out"
            data-testid="canvas-zoom-out"
          >
            <Minus className="w-3.5 h-3.5" aria-hidden="true" />
          </ControlButton>
          <ControlButton
            onClick={handleSmoothFitView}
            title="Fit view"
            aria-label="Fit view"
            data-testid="canvas-fit-view"
          >
            <Maximize2 className="w-3.5 h-3.5" aria-hidden="true" />
          </ControlButton>
        </Controls>
        <CanvasZoomBadge leftOffset={leftOverlayOffset} onResetZoom={handleSmoothResetZoom} />
        <CanvasAutoFit
          workflowId={workflowId}
          hasNodes={hasNodes}
          fitViewNonce={fitViewNonce}
          layoutRecenterNonce={layoutRecenterNonce}
          canonicalNodes={canonicalNodes}
          measuredMapRef={measuredMapRef}
          containerRef={canvasWrapperRef}
          leftOverlayOffset={leftOverlayOffset}
          rightOverlayOffset={rightOverlayOffset}
          onCancelSmoothZoom={cancelSmoothZoom}
        />

        {/* Always-On Canvas Minimap (hidden < 640px, never clipped by console or right floating inspector) */}
        <Panel
          position="bottom-right"
          className="hidden sm:block"
          style={{
            marginRight: `${rightOverlayOffset + 12}px`,
            marginBottom: '12px',
            transition: 'margin-right 150ms ease',
          }}
        >
          <div
            data-testid="canvas-minimap-frame"
            className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-panel)]/95 shadow-lg overflow-hidden"
            style={{ width: 160, height: 100 }}
          >
            <MiniMap
              pannable
              zoomable
              style={{
                position: 'static',
                margin: 0,
                width: 160,
                height: 100,
                border: 'none',
                borderRadius: 0,
              }}
              nodeColor={(n) =>
                n.type === 'stageGroup' || n.type === 'chainLabel'
                  ? 'transparent'
                  : 'var(--rf-mut)'
              }
              maskColor={minimapMaskColor}
            />
          </div>
        </Panel>
      </ReactFlow>
    </div>
  );
});

export function WorkflowEditor() {
  const workflow = useReconStore((s) => s.workflow);
  const workflowTab = useReconStore((s) => s.workflowTab);
  const setWorkflowTab = useReconStore((s) => s.setWorkflowTab);
  const setView = useReconStore((s) => s.setView);
  const selectedNodeId = useReconStore((s) => s.selectedNodeId);
  const activeRun = useReconStore((s) => s.activeRun);
  const dotIntensity = useReconStore((s) => s.dotIntensity);
  const theme = useReconStore((s) => s.theme);
  const toggleTheme = useReconStore((s) => s.toggleTheme);
  const past = useReconStore((s) => s.past);
  const future = useReconStore((s) => s.future);
  const servers = useReconStore((s) => s.servers);
  const workspaceApiKeyMeta = useReconStore((s) => s.workspaceApiKeyMeta);
  const setNodesAndEdges = useReconStore((s) => s.setNodesAndEdges);
  const clearEdgeRoutes = useReconStore((s) => s.clearEdgeRoutes);
  const addNode = useReconStore((s) => s.addNode);
  const addNodeAndConnect = useReconStore((s) => s.addNodeAndConnect);
  const setSelectedNodeId = useReconStore((s) => s.setSelectedNodeId);
  const undo = useReconStore((s) => s.undo);
  const redo = useReconStore((s) => s.redo);
  const autoLayout = useReconStore((s) => s.autoLayout);
  const fitViewNonce = useReconStore((s) => s.fitViewNonce);
  const layoutRecenterNonce = useReconStore((s) => s.layoutRecenterNonce);
  const quickAddAnchor = useReconStore((s) => s.quickAddAnchor);
  const setQuickAddAnchor = useReconStore((s) => s.setQuickAddAnchor);
  const triggerMigrationNotice = useReconStore((s) => s.triggerMigrationNotice);
  const dismissTriggerMigrationNotice = useReconStore((s) => s.dismissTriggerMigrationNotice);
  const ensureManualTriggerIfLegacy = useReconStore((s) => s.ensureManualTriggerIfLegacy);
  const layoutChainLabels = useReconStore((s) => s.layoutChainLabels);
  const setCommandPaletteOpen = useReconStore((s) => s.setCommandPaletteOpen);
  const requestWorkflowExit = useReconStore((s) => s.requestWorkflowExit);
  const openWorkflowVersion = useReconStore((s) => s.openWorkflowVersion);
  const conflictBanner = useReconStore((s) => s.conflictBanner);
  const dismissConflictBanner = useReconStore((s) => s.dismissConflictBanner);
  const keepLocalDraftAfterConflict = useReconStore((s) => s.keepLocalDraftAfterConflict);
  const pauseActiveRun = useReconStore((s) => s.pauseActiveRun);
  const resumeActiveRun = useReconStore((s) => s.resumeActiveRun);
  const updateServerTool = useReconStore((s) => s.updateServerTool);
  const assignServerModalOpen = useReconStore((s) => s.assignServerModalOpen);
  const setAssignServerModalOpen = useReconStore((s) => s.setAssignServerModalOpen);
  const issuesPanelOpen = useReconStore((s) => s.issuesPanelOpen);
  const setIssuesPanelOpen = useReconStore((s) => s.setIssuesPanelOpen);
  const preRunIssues = useReconStore((s) => s.preRunIssues);
  const clearPreRunIssues = useReconStore((s) => s.clearPreRunIssues);
  const setSelectedServerId = useReconStore((s) => s.setSelectedServerId);
  const bulkAssignServerToUnassignedNodes = useReconStore((s) => s.bulkAssignServerToUnassignedNodes);
  const saveWorkflowSettings = useReconStore((s) => s.saveWorkflowSettings);
  const setToast = useReconStore((s) => s.setToast);
  const jsEditorNodeId = useReconStore((s) => s.jsEditorNodeId);
  const setJsEditorNodeId = useReconStore((s) => s.setJsEditorNodeId);

  const [paletteSearch, setPaletteSearch] = useState('');
  const [triggersSectionOpen, setTriggersSectionOpen] = useState(false);
  const [jsDocsPlugin, setJsDocsPlugin] = useState<ReconNodePlugin | null>(null);
  const [bulkServerId, setBulkServerId] = useState<string>('');
  const [installDrawerState, setInstallDrawerState] = useState<{
    server: ServerRecord;
    tools: string[];
  } | null>(null);
  const [editingName, setEditingName] = useState(false);
  const [explorerOpen, setExplorerOpen] = useState(false);
  const [draftName, setDraftName] = useState('');
  const nameInputRef = useRef<HTMLInputElement>(null);
  const canvasContainerRef = useRef<HTMLElement>(null);
  const [canvasReady, setCanvasReady] = useState(false);

  const startEditingName = useCallback(() => {
    if (!workflow) return;
    setDraftName(workflow.name);
    setEditingName(true);
    window.requestAnimationFrame(() => {
      nameInputRef.current?.focus();
      nameInputRef.current?.select();
    });
  }, [workflow]);

  const commitWorkflowRename = useCallback(() => {
    if (!workflow) {
      setEditingName(false);
      return;
    }
    const trimmed = draftName.trim();
    setEditingName(false);
    if (!trimmed || trimmed === workflow.name) return;
    const baseSettings = workflow.settings ?? {
      scopeIn: workflow.scope.inScope,
      scopeOut: workflow.scope.outOfScope,
      defaultServerId: null,
      defaultRate: 50,
      concurrencyPerServer: 3,
      nodeTimeoutMin: 30,
      runTimeoutMin: 240,
      schedule: 'manual',
      schedulePinnedVersionId: null,
      notifyOnNew: true,
      notifyChannels: [],
      authorizedAckAt: workflow.scope.authorizedAt,
      authorizedAckBy: workflow.scope.authorizedBy,
      passiveOnly: false,
    };
    void saveWorkflowSettings(
      workflow.id,
      { name: trimmed, settings: baseSettings },
      { silent: true },
    ).catch((err) => {
      setToast({
        kind: 'err',
        message: err instanceof Error ? err.message : 'Failed to rename workflow',
      });
    });
  }, [workflow, draftName, saveWorkflowSettings, setToast]);

  // Auto-insert Manual trigger on legacy non-empty workflows without a trigger
  useEffect(() => {
    if (!workflow?.id || workflow.nodes.length === 0) return;
    ensureManualTriggerIfLegacy();
  }, [workflow?.id, ensureManualTriggerIfLegacy]);

  // Measure canvas host so ReactFlow never mounts into 0x0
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

  // Floating Overlay Side Panels (Section D): persisted widths & pinned state, never resizing canvas <main>
  const PANE_STORAGE_KEY = 'reconflow.editor.panes.v2';
  const [paletteWidth, setPaletteWidth] = useState<number>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(PANE_STORAGE_KEY) || '{}') as { paletteWidth?: number };
      if (typeof saved.paletteWidth === 'number' && saved.paletteWidth >= 160 && saved.paletteWidth <= 320) {
        return saved.paletteWidth;
      }
    } catch {
      // ignore storage errors
    }
    return 204;
  });
  const [inspectorWidth, setInspectorWidth] = useState<number>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(PANE_STORAGE_KEY) || '{}') as { inspectorWidth?: number };
      if (typeof saved.inspectorWidth === 'number' && saved.inspectorWidth >= 220 && saved.inspectorWidth <= 460) {
        return saved.inspectorWidth;
      }
    } catch {
      // ignore storage errors
    }
    return 292;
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
      // Default collapsed on fresh open so full canvas breathes, remembers user pin choice
      if (typeof saved.inspectorCollapsed === 'boolean') return saved.inspectorCollapsed;
      return true;
    } catch {
      return true;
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
          const next = Math.max(160, Math.min(320, startW + delta));
          setPaletteWidth(next);
        } else {
          const next = Math.max(220, Math.min(460, startW - delta));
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

  const logicMenuOpen = issuesPanelOpen;
  const setLogicMenuOpen = useCallback(
    (next: boolean | ((prev: boolean) => boolean)) => {
      const value = typeof next === 'function' ? next(issuesPanelOpen) : next;
      setIssuesPanelOpen(value);
    },
    [issuesPanelOpen, setIssuesPanelOpen],
  );

  useEffect(() => {
    clearPreRunIssues();
    setIssuesPanelOpen(false);
  }, [workflow?.id, clearPreRunIssues, setIssuesPanelOpen]);

  const configuredApiKeyIds = useMemo(
    () => new Set(workspaceApiKeyMeta.map((k) => k.id)),
    [workspaceApiKeyMeta],
  );

  const dagValidation = useMemo(() => {
    if (!workflow) return null;
    return validateAndPlanDag(workflow, {
      servers,
      configuredApiKeyIds,
    });
  }, [workflow, servers, configuredApiKeyIds]);

  const unassignedToolNodes = useMemo(() => {
    if (!workflow) return [];
    const defaultSrv = workflow.settings?.defaultServerId ?? null;
    return workflow.nodes.filter((n) => {
      const p = getNodePlugin(n.data.type);
      return Boolean(p?.requiresServer && !n.data.serverId && !defaultSrv);
    });
  }, [workflow]);

  // Pre-select first online/available server when Bulk Assign Server modal opens
  useEffect(() => {
    if (!assignServerModalOpen) return;
    if (!bulkServerId || !servers.some((s) => s.id === bulkServerId)) {
      const preferred = servers.find((s) => s.status === 'online') ?? servers[0];
      setBulkServerId(preferred?.id ?? '');
    }
  }, [assignServerModalOpen, servers, bulkServerId]);

  const issueNodeMap = useMemo(
    () => buildPerNodeIssuesMap(dagValidation),
    [dagValidation],
  );

  const measuredMapRef = useRef<Record<string, { width?: number; height?: number }>>({});
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);

  const canonicalNodes = useMemo<Node[]>(() => {
    if (!workflow) return [];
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
    const chainLabelNodes: Node[] =
      layoutChainLabels.length > 1
        ? layoutChainLabels.map((cl) => ({
            id: `chain-lbl-${cl.index}`,
            type: 'chainLabel',
            position: { x: cl.x, y: cl.y },
            data: { label: cl.label },
            selectable: false,
            draggable: false,
            focusable: false,
            zIndex: -1,
          }))
        : [];
    const reconNodes: Node[] = workflow.nodes.map((n) => {
      const issue = issueNodeMap.get(n.id);
      return {
        id: n.id,
        type: 'reconNode',
        position: n.position,
        data: {
          ...(n.data as unknown as Record<string, unknown>),
          __issueSeverity: issue?.severity ?? null,
          __issueTooltip: issue?.tooltip ?? null,
          __issueMessages: issue?.messages ?? [],
        },
        selected: n.id === selectedNodeId,
        ...(measuredMapRef.current[n.id] ? { measured: measuredMapRef.current[n.id] } : {}),
      };
    });
    return [...stageNodes, ...chainLabelNodes, ...reconNodes];
  }, [workflow, selectedNodeId, issueNodeMap, layoutChainLabels]);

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
    const alpha = (theme === 'dark' ? 0.1 + t * 0.72 : 0.14 + t * 0.65).toFixed(2);
    const color = theme === 'dark' ? `rgba(110, 145, 178, ${alpha})` : `rgba(80, 102, 124, ${alpha})`;
    const size = Number((1.4 + t * 1.8).toFixed(2));
    return { color, size };
  }, [dotIntensity, theme]);

  const stripTransientNodeData = (raw: Record<string, unknown>): WorkflowNodeInstance['data'] => {
    const clean = { ...raw };
    delete clean.__issueSeverity;
    delete clean.__issueTooltip;
    delete clean.__issueMessages;
    return clean as unknown as WorkflowNodeInstance['data'];
  };

  const handleCommitNodes = useCallback(
    (reconOnly: Node[], isRemoval: boolean) => {
      if (!workflow) return;
      if (isRemoval) {
        const nextNodes: WorkflowNodeInstance[] = reconOnly.map((n: Node) => ({
          id: n.id,
          type: 'reconNode',
          position: n.position,
          data: stripTransientNodeData(n.data as Record<string, unknown>),
        }));
        clearEdgeRoutes();
        setNodesAndEdges(nextNodes, workflow.edges, true);
        return;
      }

      const moved = reconOnly.some((n) => {
        const orig = workflow.nodes.find((wn) => wn.id === n.id);
        return (
          !orig ||
          Math.abs(orig.position.x - n.position.x) > 0.01 ||
          Math.abs(orig.position.y - n.position.y) > 0.01
        );
      });
      if (!moved) return;

      const nextNodes: WorkflowNodeInstance[] = reconOnly.map((n: Node) => ({
        id: n.id,
        type: 'reconNode',
        position: {
          x: Math.round(n.position.x * 10) / 10,
          y: Math.round(n.position.y * 10) / 10,
        },
        data: stripTransientNodeData(n.data as Record<string, unknown>),
      }));
      setNodesAndEdges(nextNodes, workflow.edges, true);
    },
    [workflow, setNodesAndEdges, clearEdgeRoutes],
  );

  const handleSelectNode = useCallback(
    (nodeId: string) => {
      setSelectedEdgeId(null);
      setSelectedNodeId(nodeId);
      setQuickAddAnchor(null);
      if (inspectorCollapsed) openInspectorPeek();
    },
    [setSelectedNodeId, setQuickAddAnchor, inspectorCollapsed, openInspectorPeek],
  );

  const handleSelectEdge = useCallback(
    (edgeId: string) => {
      setSelectedNodeId(null);
      setSelectedEdgeId(edgeId);
      setQuickAddAnchor(null);
    },
    [setSelectedNodeId, setQuickAddAnchor],
  );

  const handleDoubleClickNode = useCallback(
    (nodeId: string) => {
      const wfNode = workflow?.nodes.find((n) => n.id === nodeId);
      if (wfNode?.data.type === 'javascript') {
        setSelectedNodeId(wfNode.id);
        setJsEditorNodeId(wfNode.id);
      }
    },
    [workflow, setSelectedNodeId],
  );

  const handlePaneClear = useCallback(() => {
    setSelectedNodeId(null);
    setSelectedEdgeId(null);
    setLogicMenuOpen(false);
    setQuickAddAnchor(null);
    if (inspectorCollapsed) setInspectorPeekOpen(false);
  }, [setSelectedNodeId, setLogicMenuOpen, setQuickAddAnchor, inspectorCollapsed]);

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
      const compat = checkEdgeCompatibility(srcPort.type, dstPort.type, {
        sourceNodeType: srcNode.data.type,
        targetNodeType: dstNode.data.type,
      });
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

  // Trigger-First Panel Rules (Section C)
  const isEmptyCanvas = Boolean(workflow && workflow.nodes.length === 0);
  const triggerNode = useMemo(
    () => workflow?.nodes.find((n) => n.data.type.startsWith('trigger_')) ?? null,
    [workflow],
  );
  const hasTrigger = Boolean(triggerNode);

  // Reset triggers dropdown to collapsed whenever we transition into having a trigger
  const prevHasTriggerRef = useRef<boolean>(hasTrigger);
  useEffect(() => {
    if (!prevHasTriggerRef.current && hasTrigger) {
      setTriggersSectionOpen(false);
    }
    prevHasTriggerRef.current = hasTrigger;
  }, [hasTrigger]);

  const filteredPlugins = useMemo(() => {
    const q = paletteSearch.trim().toLowerCase();
    return ALL_NODE_PLUGINS.filter((p) => {
      // Strict Rule 1: before a trigger exists, ONLY triggers are shown (other categories completely hidden)
      if (!hasTrigger && !p.isTrigger && !p.type.startsWith('trigger_')) {
        return false;
      }
      if (!q) return true;
      return (
        p.label.toLowerCase().includes(q) ||
        p.type.toLowerCase().includes(q) ||
        p.description.toLowerCase().includes(q) ||
        (p.paletteCategory ?? p.category).toLowerCase().includes(q)
      );
    });
  }, [paletteSearch, hasTrigger]);

  const triggerPlugins = useMemo(
    () => filteredPlugins.filter((p) => p.isTrigger || p.type.startsWith('trigger_')),
    [filteredPlugins],
  );

  // Non-trigger categories ordered with Target first (in Core / Input -> Target listed first)
  const nonTriggerCategories = useMemo(() => {
    if (!hasTrigger) return [];
    const cats = NODE_PALETTE_CATEGORIES.filter((c) => c !== 'Triggers');
    return cats
      .map((cat) => {
        const items = filteredPlugins.filter((p) => (p.paletteCategory ?? 'Utilities') === cat);
        // Ensure Target is always first in its category
        items.sort((a, b) => {
          if (a.type === 'target') return -1;
          if (b.type === 'target') return 1;
          return 0;
        });
        return { cat, items };
      })
      .filter((entry) => entry.items.length > 0)
      .sort((a, b) => {
        const aHasTarget = a.items.some((i) => i.type === 'target');
        const bHasTarget = b.items.some((i) => i.type === 'target');
        if (aHasTarget && !bHasTarget) return -1;
        if (!aHasTarget && bHasTarget) return 1;
        return 0;
      });
  }, [hasTrigger, filteredPlugins]);

  const isRunning = activeRun?.workflowId === workflow?.id && activeRun?.status === 'running';
  const isPaused = activeRun?.workflowId === workflow?.id && activeRun?.status === 'paused';

  const getMeasuredNodeDimensions = useCallback((): Record<string, NodeDimensions> => {
    const dims: Record<string, NodeDimensions> = {};
    for (const [id, m] of Object.entries(measuredMapRef.current)) {
      if (m.width && m.height) {
        dims[id] = { width: m.width, height: m.height };
      }
    }
    return dims;
  }, []);

  const handleAutoLayout = useCallback(() => {
    void autoLayout(getMeasuredNodeDimensions());
  }, [autoLayout, getMeasuredNodeDimensions]);

  // Keyboard shortcut: Shift+L triggers Auto layout (Section A1)
  useEffect(() => {
    if (workflowTab !== 'graph') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (!e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key !== 'L' && e.key !== 'l') return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      e.preventDefault();
      handleAutoLayout();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [workflowTab, handleAutoLayout]);

  const handlePaletteDragStart = useCallback((e: React.DragEvent, plugin: ReconNodePlugin) => {
    if (plugin.comingSoon) {
      e.preventDefault();
      return;
    }
    e.dataTransfer.setData(DRAG_DATA_MIME, plugin.type);
    e.dataTransfer.effectAllowed = 'copy';

    const ghost = document.createElement('div');
    ghost.textContent = plugin.label;
    ghost.style.position = 'fixed';
    ghost.style.top = '-999px';
    ghost.style.left = '-999px';
    ghost.style.padding = '6px 10px';
    ghost.style.borderRadius = '6px';
    ghost.style.border = '1px solid var(--rf-accent)';
    ghost.style.background = 'var(--rf-panel)';
    ghost.style.color = 'var(--rf-fg)';
    ghost.style.fontFamily = 'var(--rf-mono)';
    ghost.style.fontSize = '11.5px';
    ghost.style.fontWeight = '600';
    ghost.style.boxShadow = '0 6px 18px rgba(0,0,0,0.35)';
    document.body.appendChild(ghost);
    e.dataTransfer.setDragImage(ghost, 24, 14);
    requestAnimationFrame(() => ghost.remove());
  }, []);

  const handleFixIssueGroup = useCallback(
    (group: GroupedValidationIssue) => {
      const action = group.fixAction;
      if (!action) return;
      if (action.type === 'assign_server_bulk') {
        setLogicMenuOpen(false);
        setAssignServerModalOpen(true);
        return;
      }
      if (action.type === 'open_servers') {
        setLogicMenuOpen(false);
        if (action.serverId) {
          setSelectedServerId(action.serverId);
        }
        setView('servers');
        return;
      }
      if (action.type === 'install_tools') {
        const srv = (action.serverId ? servers.find((s) => s.id === action.serverId) : undefined) ?? servers[0];
        if (srv) {
          setInstallDrawerState({ server: srv, tools: action.tools });
          setLogicMenuOpen(false);
        }
        return;
      }
      if (action.type === 'open_api_keys') {
        setLogicMenuOpen(false);
        setView('settings');
        return;
      }
      if (action.type === 'open_scope') {
        setLogicMenuOpen(false);
        setWorkflowTab('settings');
        return;
      }
      if (action.type === 'focus_node') {
        setSelectedNodeId(action.nodeId);
        if (inspectorCollapsed) openInspectorPeek();
        setLogicMenuOpen(false);
      }
    },
    [
      servers,
      setAssignServerModalOpen,
      setLogicMenuOpen,
      setSelectedServerId,
      setView,
      setWorkflowTab,
      setSelectedNodeId,
      inspectorCollapsed,
      openInspectorPeek,
    ],
  );

  const issueGroups = useMemo(() => {
    const base = dagValidation?.issueGroups ?? [];
    if (preRunIssues.length === 0) return base;
    const seenIds = new Set(base.map((g) => g.id));
    const merged = [...base];
    for (const extra of preRunIssues) {
      if (!seenIds.has(extra.id)) {
        seenIds.add(extra.id);
        merged.unshift(extra);
      }
    }
    return merged;
  }, [dagValidation, preRunIssues]);
  const blockingGroupCount = issueGroups.filter((g) => g.severity === 'blocking').length;
  const totalGroupCount = issueGroups.length;

  const renderPaletteItem = (p: ReconNodePlugin, isPeek: boolean) => {
    const manifest = getNodeManifest(p.type);
    const effRisk = manifest ? effectiveRisk(manifest, p.defaultConfig) : undefined;
    const comingSoon = Boolean(p.comingSoon);

    return (
      <div
        key={p.type}
        draggable={!comingSoon}
        onDragStart={(e) => handlePaletteDragStart(e, p)}
        className={`rounded-md border bg-[var(--rf-bg)] transition-colors ${
          comingSoon
            ? 'border-[var(--rf-line)]/60 opacity-65'
            : 'border-[var(--rf-line)] hover:border-[var(--rf-accent)] cursor-grab active:cursor-grabbing'
        }`}
      >
        <button
          type="button"
          onClick={() => {
            if (comingSoon) {
              setToast({
                kind: 'info',
                message: `${p.label}: Coming soon — Needs Meta business setup.`,
              });
              return;
            }
            if (!hasTrigger && !p.isTrigger && !p.type.startsWith('trigger_')) {
              setToast({ kind: 'info', message: 'Add a trigger first before adding other nodes.' });
              return;
            }
            addNode(p.type);
            if (manifest?.binary && p.requiresServer) {
              const defSrvId = workflow?.settings?.defaultServerId;
              const targetSrv = defSrvId ? servers.find((s) => s.id === defSrvId) : undefined;
              const toolState = targetSrv?.tools?.[manifest.binary];
              if (targetSrv && toolState && toolState.installed === false) {
                setToast({
                  kind: 'info',
                  message: `${manifest.binary} is not installed on "${targetSrv.name}". Open the inspector to install it before running.`,
                });
              }
            }
          }}
          data-testid={isPeek ? `peek-palette-node-${p.type}` : `palette-node-${p.type}`}
          className="w-full text-left px-2 py-1.5 group"
        >
          <div className="flex items-center justify-between gap-1">
            <span className="font-mono text-[11.5px] font-medium text-[var(--rf-fg)] group-hover:text-[var(--rf-accent)] truncate">
              {p.label}
            </span>
            {comingSoon ? (
              <span className="font-mono text-[9px] uppercase px-1 py-0.5 rounded bg-[var(--rf-panel2)] text-[var(--rf-mut)] shrink-0">
                Soon
              </span>
            ) : effRisk ? (
              <RiskBadge result={effRisk} compact />
            ) : null}
          </div>
          <div className="text-[10px] text-[var(--rf-mut)] line-clamp-1 mt-0.5">
            {comingSoon ? 'Coming soon — Needs Meta business setup' : p.description}
          </div>
        </button>
      </div>
    );
  };

  const renderPaletteBody = (isPeek: boolean) => {
    const showTriggersExpanded = !hasTrigger || triggersSectionOpen || Boolean(paletteSearch.trim());

    return (
      <div className="flex-1 overflow-y-auto p-2 space-y-2.5" data-testid={isPeek ? 'peek-palette-list' : 'palette-list'}>
        {!hasTrigger ? (
          /* Rule 1: Before a trigger exists, ONLY Triggers are shown */
          <div data-testid="palette-cat-triggers" className="space-y-1.5">
            <div className="rounded-md border border-[var(--rf-accent)]/35 bg-[var(--rf-accent)]/8 px-2 py-1.5 text-[10.5px] text-[var(--rf-fg)]">
              Add a trigger to start this workflow.
            </div>
            <div className="font-mono text-[10px] uppercase tracking-wider text-[var(--rf-mut)] px-0.5 flex items-center justify-between">
              <span>Triggers</span>
              <span className="opacity-60">{triggerPlugins.length}</span>
            </div>
            <div className="space-y-1">
              {triggerPlugins.map((p) => renderPaletteItem(p, isPeek))}
              {!paletteSearch.trim() && (
                <div className="pt-1 space-y-1" data-testid="palette-coming-soon-triggers">
                  <div className="font-mono text-[9px] uppercase tracking-wider text-[var(--rf-mut)]/75 px-0.5">
                    Coming soon
                  </div>
                  {COMING_SOON_TRIGGER_TILES.map((tile) => {
                    const TileIcon = tile.icon;
                    return (
                      <div
                        key={tile.id}
                        aria-disabled="true"
                        className="rounded-md border border-dashed border-[var(--rf-line)]/70 bg-[var(--rf-bg)]/50 px-2 py-1.5 opacity-60 select-none"
                      >
                        <div className="flex items-center justify-between gap-1">
                          <span className="inline-flex items-center gap-1.5 font-mono text-[11px] text-[var(--rf-mut)] truncate">
                            <TileIcon className="w-3 h-3 shrink-0" aria-hidden="true" />
                            {tile.label}
                          </span>
                          <span className="font-mono text-[8.5px] uppercase text-[var(--rf-mut)]">Soon</span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        ) : (
          /* Rule 2: Once a trigger exists, Triggers collapses into a dropdown (collapsed by default) & Target is first */
          <>
            {triggerPlugins.length > 0 && (
              <div
                data-testid="palette-triggers-dropdown"
                className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)]/50 overflow-hidden"
              >
                <button
                  type="button"
                  onClick={() => setTriggersSectionOpen((o) => !o)}
                  aria-expanded={showTriggersExpanded}
                  data-testid={isPeek ? 'peek-palette-triggers-toggle' : 'palette-triggers-toggle'}
                  className="w-full px-2 py-1.5 flex items-center justify-between gap-1 font-mono text-[10px] uppercase tracking-wider text-[var(--rf-mut)] hover:text-[var(--rf-fg)] hover:bg-[var(--rf-panel2)]/60 transition-colors"
                >
                  <span className="inline-flex items-center gap-1">
                    {showTriggersExpanded ? (
                      <ChevronDown className="w-3 h-3" aria-hidden="true" />
                    ) : (
                      <ChevronRight className="w-3 h-3" aria-hidden="true" />
                    )}
                    Triggers
                  </span>
                  <span className="opacity-60">{triggerPlugins.length}</span>
                </button>
                {showTriggersExpanded && (
                  <div className="p-1.5 pt-0 space-y-1">
                    {triggerPlugins.map((p) => renderPaletteItem(p, isPeek))}
                  </div>
                )}
              </div>
            )}

            {nonTriggerCategories.map(({ cat, items }) => (
              <div key={cat} data-testid={`palette-cat-${cat.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`}>
                <div className="font-mono text-[10px] uppercase tracking-wider text-[var(--rf-mut)] mb-1 px-0.5 flex items-center justify-between">
                  <span>{cat}</span>
                  <span className="opacity-60">{items.length}</span>
                </div>
                <div className="space-y-1">{items.map((p) => renderPaletteItem(p, isPeek))}</div>
              </div>
            ))}
          </>
        )}
      </div>
    );
  };

  const quickAddSourceNode = useMemo(
    () => (quickAddAnchor ? workflow?.nodes.find((n) => n.id === quickAddAnchor.sourceNodeId) : undefined),
    [quickAddAnchor, workflow],
  );

  // Offsets for bottom-left controls / bottom-right minimap so floating panels never cover them
  const leftOverlayOffset = !paletteCollapsed ? paletteWidth : 0;
  const rightOverlayOffset = !inspectorCollapsed ? inspectorWidth : 0;

  return (
    <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
      {/* Quieter Workflow Top Bar (Section B1) */}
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
          {editingName ? (
            <input
              ref={nameInputRef}
              type="text"
              value={draftName}
              maxLength={120}
              aria-label="Workflow name"
              data-testid="editor-workflow-name-input"
              onChange={(e) => setDraftName(e.target.value)}
              onBlur={commitWorkflowRename}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  commitWorkflowRename();
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  setEditingName(false);
                }
              }}
              className="text-[13px] font-semibold text-[var(--rf-fg)] bg-[var(--rf-bg)] border border-[var(--rf-accent)] rounded px-1.5 py-0.5 w-[220px] max-w-[300px] focus:outline-none"
            />
          ) : (
            <button
              type="button"
              onClick={startEditingName}
              data-testid="editor-workflow-name"
              title="Click to rename workflow"
              className="text-[13px] font-semibold text-[var(--rf-fg)] truncate max-w-[260px] px-1.5 py-0.5 -ml-1 rounded hover:bg-[var(--rf-panel2)] cursor-text text-left transition-colors"
            >
              {workflow?.name ?? 'Untitled workflow'}
            </button>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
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
              {/* Grouped Issues Pill */}
              {totalGroupCount > 0 && (
                <button
                  type="button"
                  onClick={() => setLogicMenuOpen((o) => !o)}
                  data-testid="workflow-logic-status-btn"
                  title="Inspect grouped workflow issues"
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded border text-[11px] font-mono whitespace-nowrap transition-colors ${
                    blockingGroupCount > 0
                      ? 'border-[var(--rf-bad)]/60 bg-[var(--rf-bad)]/10 text-[var(--rf-bad)] hover:bg-[var(--rf-bad)]/15'
                      : 'border-[var(--rf-warn)]/60 bg-[var(--rf-warn)]/10 text-[var(--rf-warn)] hover:bg-[var(--rf-warn)]/15'
                  }`}
                >
                  <AlertTriangle className="w-3 h-3 shrink-0" aria-hidden="true" />
                  <span>
                    {blockingGroupCount > 0
                      ? `Fix ${totalGroupCount} ${totalGroupCount === 1 ? 'issue' : 'issues'}`
                      : `${totalGroupCount} ${totalGroupCount === 1 ? 'warning' : 'warnings'}`}
                  </span>
                </button>
              )}

              {/* Undo / Redo */}
              <button
                type="button"
                onClick={undo}
                disabled={past.length === 0}
                aria-label="Undo"
                title="Undo (Ctrl+Z)"
                data-testid="undo-btn"
                className="p-1.5 rounded text-[var(--rf-mut)] hover:text-[var(--rf-fg)] hover:bg-[var(--rf-panel2)] disabled:opacity-40"
              >
                <Undo2 className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={redo}
                disabled={future.length === 0}
                aria-label="Redo"
                title="Redo (Ctrl+Shift+Z)"
                data-testid="redo-btn"
                className="p-1.5 rounded text-[var(--rf-mut)] hover:text-[var(--rf-fg)] hover:bg-[var(--rf-panel2)] disabled:opacity-40"
              >
                <Redo2 className="w-3.5 h-3.5" aria-hidden="true" />
              </button>

              {/* Single Icon-Only Auto Layout Button (Section A1) */}
              <button
                type="button"
                onClick={handleAutoLayout}
                aria-label="Auto layout"
                title="Auto layout (Shift+L)"
                data-testid="layout-auto-btn"
                className="p-1.5 rounded text-[var(--rf-mut)] hover:text-[var(--rf-fg)] hover:bg-[var(--rf-panel2)] transition-colors"
              >
                <LayoutGrid className="w-3.5 h-3.5" aria-hidden="true" />
              </button>

              {/* Icon-Only Export Button (Section B1) */}
              <button
                type="button"
                onClick={handleExportWorkflowJson}
                aria-label="Export workflow"
                title="Export workflow JSON (no server secrets)"
                data-testid="editor-export-btn"
                className="p-1.5 rounded text-[var(--rf-mut)] hover:text-[var(--rf-fg)] hover:bg-[var(--rf-panel2)] transition-colors"
              >
                <Download className="w-3.5 h-3.5" aria-hidden="true" />
              </button>

              {/* Icon-Only Workflow File Explorer Button (Section G) */}
              <button
                type="button"
                onClick={() => setExplorerOpen(true)}
                aria-label="Explorer"
                title="Explorer"
                data-testid="editor-explorer-btn"
                className="p-1.5 rounded text-[var(--rf-mut)] hover:text-[var(--rf-fg)] hover:bg-[var(--rf-panel2)] transition-colors"
              >
                <Folder className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </>
          )}

          {/* Sun/Moon Theme Toggle (Section G1) */}
          <ThemeToggleButton
            theme={theme}
            onToggle={toggleTheme}
            className="p-1.5 rounded text-[var(--rf-mut)] hover:text-[var(--rf-fg)] hover:bg-[var(--rf-panel2)] transition-colors"
          />

          <button
            type="button"
            onClick={() => setCommandPaletteOpen(true)}
            title="Open command palette (Ctrl+K)"
            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[11px] font-mono text-[var(--rf-mut)] hover:text-[var(--rf-fg)] whitespace-nowrap"
          >
            <Command className="w-3 h-3" aria-hidden="true" />
            Ctrl+K
          </button>
        </div>
      </div>

      {/* Legacy Workflow Trigger Auto-Insert One-Line Notice */}
      {triggerMigrationNotice && !isEmptyCanvas && workflowTab === 'graph' && (
        <div
          data-testid="trigger-migration-notice"
          className="shrink-0 px-4 py-1.5 border-b border-[var(--rf-line)] bg-[var(--rf-panel2)]/70 flex items-center justify-between gap-2 text-[11.5px] text-[var(--rf-fg)]"
        >
          <div className="flex items-center gap-2 min-w-0">
            <Info className="w-3.5 h-3.5 text-[var(--rf-accent)] shrink-0" aria-hidden="true" />
            <span className="truncate">{triggerMigrationNotice}</span>
          </div>
          <button
            type="button"
            onClick={dismissTriggerMigrationNotice}
            aria-label="Dismiss trigger notice"
            className="p-0.5 rounded text-[var(--rf-mut)] hover:text-[var(--rf-fg)] shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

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
        <RunsView workflowId={workflow?.id} lockedWorkflowName={workflow?.name} />
      ) : workflowTab === 'versions' ? (
        <WorkflowVersionsTab />
      ) : (
        <>
          {/* Full-size Canvas Host with Floating Overlay Panels (Section D) */}
          <div className="relative flex-1 min-h-[140px] overflow-hidden">
            {/* Full-size React Flow Canvas — NEVER resized by side panels */}
            <main
              ref={canvasContainerRef}
              className="absolute inset-0 w-full h-full overflow-hidden bg-[var(--rf-bg)]"
              data-testid="workflow-canvas"
            >
              {canvasReady && workflow && (
                <ReactFlowProvider>
                  <FlowCanvasInner
                    workflowId={workflow.id}
                    canonicalNodes={canonicalNodes}
                    workflowNodeCount={workflow.nodes.length}
                    rfEdges={rfEdges}
                    dotStyle={dotStyle}
                    fitViewNonce={fitViewNonce}
                    layoutRecenterNonce={layoutRecenterNonce}
                    hasNodes={workflow.nodes.length > 0}
                    hasTrigger={hasTrigger}
                    leftOverlayOffset={leftOverlayOffset}
                    rightOverlayOffset={rightOverlayOffset}
                    measuredMapRef={measuredMapRef}
                    onCommitNodes={handleCommitNodes}
                    onEdgesChange={onEdgesChange}
                    onConnect={onConnect}
                    onSelectNode={handleSelectNode}
                    onSelectEdge={handleSelectEdge}
                    onDoubleClickNode={handleDoubleClickNode}
                    onPaneClear={handlePaneClear}
                  />
                </ReactFlowProvider>
              )}

              {/* Empty Canvas Trigger-First Start Picker (Section C — NO "Add Target directly" bypass) */}
              {isEmptyCanvas && (
                <div
                  className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center p-6"
                  data-testid="blank-canvas-overlay"
                >
                  <div
                    data-testid="start-step-picker"
                    className="pointer-events-auto w-full max-w-md rounded-xl border border-[var(--rf-line)] bg-[var(--rf-panel)]/95 backdrop-blur-sm px-5 py-5 shadow-xl"
                  >
                    <div>
                      <h2 className="text-[14.5px] font-semibold text-[var(--rf-fg)]">Add a trigger to start</h2>
                      <p className="mt-0.5 text-[12px] text-[var(--rf-mut)]">
                        Choose how this reconnaissance workflow is triggered.
                      </p>
                    </div>

                    <div className="mt-3.5 grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => addNode('trigger_manual', { x: 120, y: 180 })}
                        data-testid="start-trigger-manual"
                        className="text-left rounded-lg border border-[var(--rf-line)] bg-[var(--rf-bg)] p-2.5 hover:border-[var(--rf-accent)] transition-colors group"
                      >
                        <div className="flex items-center gap-1.5 font-mono text-[12px] font-medium text-[var(--rf-fg)] group-hover:text-[var(--rf-accent)]">
                          <Play className="w-3.5 h-3.5 text-[var(--rf-accent)] shrink-0" aria-hidden="true" />
                          Manual
                        </div>
                        <div className="mt-1 text-[10.5px] text-[var(--rf-mut)]">Run on demand from the toolbar</div>
                      </button>

                      <button
                        type="button"
                        onClick={() => addNode('trigger_schedule', { x: 120, y: 180 })}
                        data-testid="start-trigger-schedule"
                        className="text-left rounded-lg border border-[var(--rf-line)] bg-[var(--rf-bg)] p-2.5 hover:border-[var(--rf-accent)] transition-colors group"
                      >
                        <div className="flex items-center gap-1.5 font-mono text-[12px] font-medium text-[var(--rf-fg)] group-hover:text-[var(--rf-accent)]">
                          <Clock className="w-3.5 h-3.5 text-[var(--rf-accent)] shrink-0" aria-hidden="true" />
                          Schedule
                        </div>
                        <div className="mt-1 text-[10.5px] text-[var(--rf-mut)]">Run on a signed cron cadence</div>
                      </button>

                      <button
                        type="button"
                        onClick={() => addNode('trigger_webhook', { x: 120, y: 180 })}
                        data-testid="start-trigger-webhook"
                        className="text-left rounded-lg border border-[var(--rf-line)] bg-[var(--rf-bg)] p-2.5 hover:border-[var(--rf-accent)] transition-colors group"
                      >
                        <div className="flex items-center gap-1.5 font-mono text-[12px] font-medium text-[var(--rf-fg)] group-hover:text-[var(--rf-accent)]">
                          <Webhook className="w-3.5 h-3.5 text-[var(--rf-accent)] shrink-0" aria-hidden="true" />
                          Webhook
                        </div>
                        <div className="mt-1 text-[10.5px] text-[var(--rf-mut)]">Signed HTTP POST with HMAC</div>
                      </button>

                      <button
                        type="button"
                        onClick={() => addNode('trigger_telegram', { x: 120, y: 180 })}
                        data-testid="start-trigger-telegram"
                        className="text-left rounded-lg border border-[var(--rf-line)] bg-[var(--rf-bg)] p-2.5 hover:border-[var(--rf-accent)] transition-colors group"
                      >
                        <div className="flex items-center gap-1.5 font-mono text-[12px] font-medium text-[var(--rf-fg)] group-hover:text-[var(--rf-accent)]">
                          <Send className="w-3.5 h-3.5 text-[var(--rf-accent)] shrink-0" aria-hidden="true" />
                          Telegram
                        </div>
                        <div className="mt-1 text-[10.5px] text-[var(--rf-mut)]">Allowlisted /recon bot command</div>
                      </button>
                    </div>

                    <div className="mt-2.5 rounded-lg border border-dashed border-[var(--rf-line)]/80 bg-[var(--rf-bg)]/50 px-2.5 py-2 flex items-center justify-between gap-2 opacity-70">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <MessageSquare className="w-3.5 h-3.5 text-[var(--rf-mut)] shrink-0" aria-hidden="true" />
                        <span className="font-mono text-[11px] text-[var(--rf-mut)] truncate">
                          WhatsApp — Coming soon (Needs Meta business setup)
                        </span>
                      </div>
                      <span className="font-mono text-[9.5px] uppercase text-[var(--rf-mut)] shrink-0">Soon</span>
                    </div>
                  </div>
                </div>
              )}

              {/* Grouped Issues Panel */}
              {logicMenuOpen && issueGroups.length > 0 && (
                <div
                  data-testid="workflow-logic-popover"
                  style={{ right: `${rightOverlayOffset + 12}px` }}
                  className="absolute top-3 z-40 w-[390px] max-w-[calc(100%-24px)] rounded-lg border border-[var(--rf-line)] bg-[var(--rf-panel)] shadow-2xl overflow-hidden"
                >
                  <div className="px-3.5 py-2.5 border-b border-[var(--rf-line)] flex items-center justify-between gap-2">
                    <span className="font-mono text-[11px] uppercase tracking-wider text-[var(--rf-fg)] font-semibold">
                      Workflow issues ({issueGroups.length})
                    </span>
                    <button
                      type="button"
                      onClick={() => setLogicMenuOpen(false)}
                      aria-label="Close issues panel"
                      className="text-[var(--rf-mut)] hover:text-[var(--rf-fg)]"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <div className="max-h-80 overflow-y-auto divide-y divide-[var(--rf-line)]/70">
                    {issueGroups.map((group) => (
                      <div
                        key={group.id}
                        data-testid={`issue-group-${group.cause}`}
                        className="p-3 space-y-1.5"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <span
                            className={`text-[12px] font-medium leading-snug ${
                              group.severity === 'blocking' ? 'text-[var(--rf-bad)]' : 'text-[var(--rf-warn)]'
                            }`}
                          >
                            {group.title}
                          </span>
                          <span className="font-mono text-[9.5px] uppercase text-[var(--rf-mut)] shrink-0">
                            {group.severity}
                          </span>
                        </div>
                        <p className="text-[11px] text-[var(--rf-mut)] leading-snug">{group.fixHint}</p>

                        {group.nodeIds.length > 0 && workflow && (
                          <div className="flex flex-wrap gap-1 pt-0.5">
                            {group.nodeIds.slice(0, 6).map((nid) => {
                              const node = workflow.nodes.find((n) => n.id === nid);
                              return (
                                <button
                                  key={nid}
                                  type="button"
                                  onClick={() => {
                                    setSelectedNodeId(nid);
                                    if (inspectorCollapsed) openInspectorPeek();
                                    setLogicMenuOpen(false);
                                  }}
                                  className="px-1.5 py-0.5 rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] font-mono text-[10px] text-[var(--rf-fg)] hover:border-[var(--rf-accent)]"
                                >
                                  {node?.data.label ?? nid}
                                </button>
                              );
                            })}
                            {group.nodeIds.length > 6 && (
                              <span className="px-1.5 py-0.5 font-mono text-[10px] text-[var(--rf-mut)]">
                                +{group.nodeIds.length - 6} more
                              </span>
                            )}
                          </div>
                        )}

                        {group.fixAction && (
                          <div className="pt-1 flex flex-wrap items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => handleFixIssueGroup(group)}
                              data-testid={`issue-group-fix-${group.cause}`}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[11px] font-medium hover:brightness-105 transition-all"
                            >
                              {group.fixAction.type === 'assign_server_bulk'
                                ? 'Assign server to unassigned nodes'
                                : group.fixAction.type === 'open_servers'
                                  ? 'Open Servers'
                                  : group.fixAction.type === 'install_tools'
                                    ? `Install ${group.fixAction.tools.length === 1 ? group.fixAction.tools[0] : `${group.fixAction.tools.length} tools`}`
                                    : group.fixAction.type === 'open_api_keys'
                                      ? 'Configure API keys'
                                      : group.fixAction.type === 'open_scope'
                                        ? 'Open Scope settings'
                                        : 'Inspect node'}
                            </button>
                            {group.fixAction.type === 'open_servers' && (
                              <button
                                type="button"
                                onClick={() => {
                                  setLogicMenuOpen(false);
                                  setWorkflowTab('settings');
                                }}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[var(--rf-fg)] text-[11px] font-medium hover:border-[var(--rf-accent)] transition-colors"
                              >
                                Switch server
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Quick Add from Handle Popover */}
              {quickAddAnchor && (
                <QuickAddPopover
                  anchor={quickAddAnchor}
                  sourceNode={quickAddSourceNode}
                  onSelect={(pluginType) => {
                    addNodeAndConnect({
                      type: pluginType,
                      position: {
                        x: snapToGrid(quickAddAnchor.flowX),
                        y: snapToGrid(quickAddAnchor.flowY),
                      },
                      sourceNodeId: quickAddAnchor.sourceNodeId,
                      sourceHandle: quickAddAnchor.sourceHandle,
                    });
                    setQuickAddAnchor(null);
                  }}
                  onClose={() => setQuickAddAnchor(null)}
                />
              )}
            </main>

            {/* Left Node Palette — Floating Overlay (Section D) */}
            {!paletteCollapsed && (
              <aside
                style={{ width: paletteWidth }}
                data-testid="node-palette-pane"
                className="absolute top-0 bottom-0 left-0 z-30 border-r border-[var(--rf-line)] bg-[var(--rf-panel)]/98 backdrop-blur-sm shadow-xl flex flex-col min-h-0 overflow-hidden"
                aria-label="Node palette"
              >
                <div className="p-2 border-b border-[var(--rf-line)] flex items-center gap-1.5">
                  <div className="relative flex-1 min-w-0">
                    <Search className="w-3.5 h-3.5 absolute left-2 top-2 text-[var(--rf-mut)]" aria-hidden="true" />
                    <input
                      type="text"
                      value={paletteSearch}
                      onChange={(e) => setPaletteSearch(e.target.value)}
                      placeholder={hasTrigger ? 'Search nodes...' : 'Search triggers...'}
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
                    title="Hide node palette"
                    aria-label="Hide node palette"
                    data-testid="minimize-palette-btn"
                    className="p-1.5 rounded-md text-[var(--rf-mut)] hover:text-[var(--rf-fg)] hover:bg-[var(--rf-panel2)] transition-colors shrink-0"
                  >
                    <PanelLeftClose className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                </div>
                {renderPaletteBody(false)}

                {/* Right-edge Resize Handle inside floating panel */}
                <div
                  role="separator"
                  aria-orientation="vertical"
                  aria-label="Resize node palette"
                  data-testid="resize-palette-handle"
                  onPointerDown={(e) => startResize('left', e)}
                  title="Drag to resize node palette"
                  className={`absolute top-0 bottom-0 right-0 w-1.5 cursor-col-resize z-40 transition-colors ${
                    resizingSide === 'left' ? 'bg-[var(--rf-accent)]/60' : 'hover:bg-[var(--rf-accent)]/40'
                  }`}
                />
              </aside>
            )}

            {/* Left Collapsed Tab + Hover-Peek Overlay */}
            {paletteCollapsed && (
              <>
                <div
                  onMouseEnter={openPalettePeek}
                  onMouseLeave={schedulePalettePeekClose}
                  data-testid="palette-edge-sensor"
                  className="absolute left-0 inset-y-0 w-3 z-20"
                />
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
                <aside
                  style={{ width: Math.max(204, paletteWidth) }}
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
                        placeholder={hasTrigger ? 'Search nodes...' : 'Search triggers...'}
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
                  {renderPaletteBody(true)}
                </aside>
              </>
            )}

            {/* Right Node Inspector — Floating Overlay (Section D) */}
            {!inspectorCollapsed && (
              <div
                style={{ width: inspectorWidth }}
                data-testid="inspector-pane"
                className="absolute top-0 bottom-0 right-0 z-30 shadow-2xl overflow-hidden"
              >
                {/* Left-edge Resize Handle inside floating inspector */}
                <div
                  role="separator"
                  aria-orientation="vertical"
                  aria-label="Resize inspector"
                  data-testid="resize-inspector-handle"
                  onPointerDown={(e) => startResize('right', e)}
                  title="Drag to resize inspector"
                  className={`absolute top-0 bottom-0 left-0 w-1.5 cursor-col-resize z-40 transition-colors ${
                    resizingSide === 'right' ? 'bg-[var(--rf-accent)]/60' : 'hover:bg-[var(--rf-accent)]/40'
                  }`}
                />
                <NodeInspector
                  headerAction={
                    <button
                      type="button"
                      onClick={() => {
                        setInspectorCollapsed(true);
                        setInspectorPeekOpen(false);
                      }}
                      title="Hide inspector"
                      aria-label="Hide inspector"
                      data-testid="minimize-inspector-btn"
                      className="p-1 rounded text-[var(--rf-mut)] hover:text-[var(--rf-fg)] hover:bg-[var(--rf-panel2)] transition-colors"
                    >
                      <PanelRightClose className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                  }
                />
              </div>
            )}

            {/* Right Collapsed Tab + Hover-Peek Overlay */}
            {inspectorCollapsed && (
              <>
                <div
                  onMouseEnter={openInspectorPeek}
                  onMouseLeave={scheduleInspectorPeekClose}
                  data-testid="inspector-edge-sensor"
                  className="absolute right-0 inset-y-0 w-3 z-20"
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
                    Inspector
                  </span>
                </button>
                <div
                  style={{ width: Math.max(276, inspectorWidth) }}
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

      {/* Bulk Assign Server Dialog (Section E3) */}
      {assignServerModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/55 backdrop-blur-[1px] flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Assign server to unassigned tool nodes"
          data-testid="bulk-assign-server-modal"
          onClick={(e) => {
            if (e.target === e.currentTarget) setAssignServerModalOpen(false);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setAssignServerModalOpen(false);
          }}
        >
          <div className="w-full max-w-md rounded-xl border border-[var(--rf-line)] bg-[var(--rf-panel)] shadow-2xl overflow-hidden">
            <div className="px-4 py-3 border-b border-[var(--rf-line)] flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Server className="w-4 h-4 text-[var(--rf-accent)]" aria-hidden="true" />
                <h2 className="text-[14px] font-semibold text-[var(--rf-fg)]">
                  Assign execution server
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setAssignServerModalOpen(false)}
                aria-label="Close server assignment dialog"
                className="p-1 rounded text-[var(--rf-mut)] hover:text-[var(--rf-fg)]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 space-y-3.5">
              <p className="text-[12.5px] text-[var(--rf-mut)] leading-relaxed">
                <strong className="text-[var(--rf-fg)]">{unassignedToolNodes.length}</strong> tool{' '}
                {unassignedToolNodes.length === 1 ? 'node has' : 'nodes have'} no server assigned yet. Choose a server
                to bind directly to each of them.
              </p>

              {servers.length === 0 ? (
                <div className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] p-3 text-[12px] text-[var(--rf-mut)] space-y-2.5">
                  <p>No execution servers are connected yet. Add an SSH or Agent server first.</p>
                  <div className="flex items-center justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setAssignServerModalOpen(false)}
                      className="px-3 py-1.5 rounded border border-[var(--rf-line)] text-[12px] text-[var(--rf-mut)] hover:text-[var(--rf-fg)]"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setAssignServerModalOpen(false);
                        setView('servers');
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[12px] font-medium"
                    >
                      Connect a server
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <label className="block text-[12px] font-medium text-[var(--rf-mut)]">
                    Target server (BYOS)
                    <select
                      aria-label="Choose server to apply"
                      data-testid="bulk-assign-server-select"
                      value={bulkServerId}
                      onChange={(e) => setBulkServerId(e.target.value)}
                      className="mt-1 block w-full rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-2.5 py-2 font-mono text-[12.5px] text-[var(--rf-fg)] focus:border-[var(--rf-accent)] focus:outline-none"
                    >
                      {servers.map((srv) => (
                        <option key={srv.id} value={srv.id}>
                          {srv.name} ({srv.host})
                        </option>
                      ))}
                    </select>
                  </label>

                  {(() => {
                    const toolboxSrv = servers.find((s) => s.isBuiltinToolbox);
                    if (!toolboxSrv) return null;
                    return (
                      <button
                        type="button"
                        data-testid="bulk-use-toolbox-btn"
                        onClick={() => bulkAssignServerToUnassignedNodes(toolboxSrv.id)}
                        className="w-full py-1.5 rounded border border-[var(--rf-accent)]/50 bg-[var(--rf-accent)]/10 text-[var(--rf-accent)] font-mono text-[11.5px] font-medium hover:bg-[var(--rf-accent)]/20"
                      >
                        Use the Kali toolbox for all nodes
                      </button>
                    );
                  })()}

                  <div className="flex items-center justify-end gap-2 pt-2">
                    <button
                      type="button"
                      onClick={() => setAssignServerModalOpen(false)}
                      className="px-3 py-1.5 rounded border border-[var(--rf-line)] text-[12px] text-[var(--rf-mut)] hover:text-[var(--rf-fg)]"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={!bulkServerId || unassignedToolNodes.length === 0}
                      data-testid="bulk-assign-apply-btn"
                      onClick={() => {
                        if (!bulkServerId) return;
                        bulkAssignServerToUnassignedNodes(bulkServerId);
                      }}
                      className="px-3.5 py-1.5 rounded bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[12px] font-medium hover:brightness-105 disabled:opacity-40"
                    >
                      Apply to all {unassignedToolNodes.length}{' '}
                      {unassignedToolNodes.length === 1 ? 'node' : 'nodes'}
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Floating JavaScript Advanced Editor Window */}
      {activeJsEditorNode && (
        <JavaScriptInspectorModal
          node={activeJsEditorNode}
          onClose={() => setJsEditorNodeId(null)}
          onOpenDocs={() => setJsDocsPlugin(getNodePlugin('javascript') ?? null)}
        />
      )}
      <NodeDocsModal plugin={jsDocsPlugin} onClose={() => setJsDocsPlugin(null)} />
      {installDrawerState && (
        <ToolInstallDrawer
          server={installDrawerState.server}
          tools={installDrawerState.tools}
          onClose={() => setInstallDrawerState(null)}
        />
      )}
      {explorerOpen && workflow && (
        <WorkflowExplorerModal
          workflowId={workflow.id}
          workflowName={workflow.name}
          onClose={() => setExplorerOpen(false)}
        />
      )}
    </div>
  );
}
