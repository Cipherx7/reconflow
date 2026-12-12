import { memo, useMemo, useRef, useState } from 'react';
import {
  Handle,
  Position,
  useReactFlow,
  useViewportStore as useFlowStore,
  type NodeProps,
} from '@xyflow/react';
import {
  AlertTriangle,
  Code2,
  Crosshair,
  Download,
  Filter,
  GitMerge,
  Globe,
  Radar,
  Server,
  Shield,
  Terminal,
  Zap,
} from 'lucide-react';
import { getNodeManifest } from '../../packages/nodes/registry';
import { effectiveRisk } from '../../packages/nodes/risk';
import { isJsNodeValidated, isServerRequiringNode } from '../shared/dag';
import { getNodePlugin } from '../shared/nodes';
import type { WorkflowNodeData } from '../shared/types';
import { useReconStore } from '../store/useReconStore';
import { computeCompactNodeTypography, isCompactNodeZoom } from '../utils/compactNodeSizing';
import { RiskBadge } from './RiskBadge';

function getNodeTypeIcon(nodeType: string, isTrigger: boolean) {
  if (isTrigger) return Zap;
  if (nodeType === 'target') return Crosshair;
  if (nodeType === 'javascript') return Code2;
  if (nodeType === 'filter') return Filter;
  if (nodeType === 'merge') return GitMerge;
  if (nodeType === 'export') return Download;
  if (nodeType === 'nuclei' || nodeType === 'dalfox') return Shield;
  if (nodeType === 'httpx' || nodeType === 'katana' || nodeType === 'gau' || nodeType === 'waybackurls') return Globe;
  if (nodeType === 'subfinder' || nodeType === 'amass' || nodeType === 'dnsx' || nodeType === 'dnsrecon') return Radar;
  return Terminal;
}

function ReconNodeCardInner({ id, data, selected, dragging }: NodeProps) {
  const rawData = data as unknown as WorkflowNodeData & {
    __issueSeverity?: 'blocking' | 'warning' | null;
    __issueTooltip?: string | null;
    __issueMessages?: string[];
  };
  const nodeData = rawData;
  const plugin = getNodePlugin(nodeData.type);
  const manifest = getNodeManifest(nodeData.type);
  const passiveOnly = useReconStore((s) => Boolean(s.workflow?.settings?.passiveOnly));
  const workflowDefaultServerId = useReconStore((s) => s.workflow?.settings?.defaultServerId ?? null);
  const servers = useReconStore((s) => s.servers);
  const runNode = useReconStore((s) => s.activeRun?.nodeResults[id]);
  const setQuickAddAnchor = useReconStore((s) => s.setQuickAddAnchor);
  const setHoveredNodeId = useReconStore((s) => s.setHoveredNodeId);
  const layoutAnimating = useReconStore((s) => s.layoutAnimating);
  const zoom = useFlowStore((s) => s.transform[2]);
  const { getInternalNode } = useReactFlow();

  const cardRef = useRef<HTMLDivElement>(null);
  const [hoveredPlusPort, setHoveredPlusPort] = useState<string | null>(null);
  const [cardHovered, setCardHovered] = useState(false);

  const isCompactZoom = isCompactNodeZoom(zoom);
  const requiresExecutionServer = isServerRequiringNode(nodeData.type);
  const effectiveServerId = nodeData.serverId || workflowDefaultServerId || null;
  const server = effectiveServerId ? (servers.find((srv) => srv.id === effectiveServerId) ?? null) : null;
  const isUsingDefaultServer = Boolean(
    server &&
      workflowDefaultServerId &&
      effectiveServerId === workflowDefaultServerId &&
      (!nodeData.serverId || nodeData.serverId === workflowDefaultServerId),
  );
  const status = runNode?.status ?? 'idle';

  const riskEval = useMemo(() => {
    if (!manifest) return null;
    return effectiveRisk(manifest, nodeData.config ?? {});
  }, [manifest, nodeData.config]);

  const nodeIssueSeverity = rawData.__issueSeverity ?? null;
  const nodeIssueMessages = useMemo(() => {
    if (Array.isArray(rawData.__issueMessages) && rawData.__issueMessages.length > 0) {
      return rawData.__issueMessages;
    }
    if (rawData.__issueTooltip) {
      return [rawData.__issueTooltip];
    }
    return [];
  }, [rawData.__issueMessages, rawData.__issueTooltip]);
  const nodeIssueTooltip =
    nodeIssueMessages.length > 0
      ? nodeIssueMessages.join(' · ')
      : nodeIssueSeverity === 'blocking'
        ? 'This node has a blocking error.'
        : nodeIssueSeverity === 'warning'
          ? 'This node has a warning.'
          : null;

  const summary = useMemo(() => {
    if (!plugin) return '';
    try {
      const parsed = plugin.configSchema.safeParse(nodeData.config);
      return plugin.summarizeConfig(parsed.success ? parsed.data : plugin.defaultConfig);
    } catch {
      return plugin.description;
    }
  }, [plugin, nodeData.config]);

  const isJsNode = nodeData.type === 'javascript';
  const jsValidation = isJsNode ? isJsNodeValidated(nodeData.config) : null;
  const jsValid = !isJsNode || jsValidation?.status === 'valid';
  const jsState = jsValidation ? jsValidation.status : 'valid';
  const malformedCount = runNode?.malformedLines ?? 0;

  const effRiskClass = riskEval?.level ?? plugin?.riskClass ?? 'none';
  const willBeSkippedByPassive = passiveOnly && effRiskClass !== 'passive' && effRiskClass !== 'none';
  const isTrigger = Boolean(plugin?.isTrigger || nodeData.type.startsWith('trigger_'));
  const TypeIcon = getNodeTypeIcon(nodeData.type, isTrigger);

  const statusDotClass =
    status === 'running' || status === 'installing'
      ? 'bg-[var(--rf-warn)] animate-pulse'
      : status === 'done'
        ? 'bg-[var(--rf-ok)]'
        : status === 'failed'
          ? 'bg-[var(--rf-bad)]'
          : status === 'skipped' || status === 'stopped'
            ? 'bg-[var(--rf-mut)]'
            : 'bg-[var(--rf-line)]';

  const statusText =
    status === 'installing'
      ? 'installing'
      : status === 'running'
        ? 'running'
        : status === 'done'
          ? `${runNode?.itemCount ?? 0} items`
          : status === 'skipped'
            ? 'skipped'
            : status === 'failed'
              ? 'failed'
              : null;

  const inputs = plugin?.inputs ?? [];
  const outputs = plugin?.outputs ?? [];
  const showQuickAddControls = cardHovered || Boolean(selected);

  // Balanced inverse-scale in compact mode so tool titles stay crisp & readable when zoomed out
  const { fontSizePx: compactFontPx, iconSizePx: compactIconPx } = computeCompactNodeTypography(zoom);
  const tooltipScale = zoom < 0.85 ? Math.min(2.3, Number((1 / Math.max(zoom, 0.35)).toFixed(2))) : 1;

  const handlePlusPointerDown = (
    e: React.PointerEvent<HTMLButtonElement>,
    portId: string,
  ) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    const startX = e.clientX;
    const startY = e.clientY;
    let dragStarted = false;

    const onMove = (moveEv: PointerEvent) => {
      if (dragStarted) return;
      const dist = Math.hypot(moveEv.clientX - startX, moveEv.clientY - startY);
      if (dist > 4) {
        dragStarted = true;
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        const handleEl = cardRef.current?.querySelector<HTMLElement>(
          `.react-flow__handle.source[data-handleid="${portId}"]`,
        );
        if (handleEl) {
          handleEl.dispatchEvent(
            new MouseEvent('mousedown', {
              bubbles: true,
              cancelable: true,
              clientX: moveEv.clientX,
              clientY: moveEv.clientY,
              button: 0,
              buttons: 1,
            }),
          );
        }
      }
    };

    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  return (
    <div
      ref={cardRef}
      data-testid={`recon-node-${id}`}
      data-node-type={nodeData.type}
      data-effective-risk={effRiskClass}
      data-compact-view={isCompactZoom ? 'true' : 'false'}
      onMouseEnter={() => {
        if (dragging) return;
        setCardHovered(true);
        setHoveredNodeId(id);
      }}
      onMouseLeave={() => {
        setCardHovered(false);
        setHoveredPlusPort(null);
        setHoveredNodeId(null);
      }}
      className={`group relative w-[224px] min-h-[82px] rounded-lg border bg-[var(--rf-panel)] select-none ${
        dragging
          ? 'cursor-grabbing'
          : layoutAnimating
            ? 'cursor-grab transition-all duration-300 ease-out'
            : 'cursor-grab transition-[border-color,box-shadow] duration-150 ease-out'
      } ${
        willBeSkippedByPassive ? 'opacity-65 border-dashed' : ''
      } ${
        selected
          ? 'border-[var(--rf-accent)] ring-2 ring-[var(--rf-accent)]/30'
          : riskEval?.dangerOverride
            ? 'border-[var(--rf-bad)]/80'
            : isJsNode && !jsValid
              ? 'border-[var(--rf-bad)]/70'
              : isTrigger
                ? 'border-[var(--rf-accent)]/45 hover:border-[var(--rf-accent)]'
                : 'border-[var(--rf-line)] hover:border-[var(--rf-mut)]'
      }`}
    >
      {/* Input Ports */}
      {inputs.map((port, idx) => (
        <Handle
          key={port.id}
          id={port.id}
          type="target"
          position={Position.Left}
          title={`Input: ${port.label} (${port.type})`}
          style={{ top: inputs.length === 1 ? '44px' : `${32 + idx * 24}px` }}
        />
      ))}

      {/* Output Ports + Precision SVG Dashed Stub + Centered '+' Button */}
      {outputs.map((port, idx) => {
        const topPx = outputs.length === 1 ? 44 : 32 + idx * 24;
        const isPlusHovered = hoveredPlusPort === port.id;
        const stubWidth = isCompactZoom ? 0 : 40;
        const buttonLeftOffset = stubWidth;

        return (
          <div key={port.id}>
            <Handle
              id={port.id}
              type="source"
              position={Position.Right}
              title={`Output: ${port.label} (${port.type})`}
              style={{ top: `${topPx}px` }}
            />
            <div
              style={{
                position: 'absolute',
                left: '100%',
                top: `${topPx - 12}px`,
                width: `${stubWidth + 24}px`,
                height: '24px',
                pointerEvents: 'none',
              }}
              className={`z-10 transition-opacity duration-150 ${
                showQuickAddControls
                  ? 'opacity-100'
                  : 'opacity-0 group-focus-within:opacity-100'
              }`}
            >
              {/* Dashed stub (omitted in compact view < 55% zoom) */}
              {!isCompactZoom && (
                <svg
                  width={stubWidth}
                  height={24}
                  viewBox={`0 0 ${stubWidth} 24`}
                  aria-hidden="true"
                  data-testid={`handle-stub-${id}`}
                  style={{
                    position: 'absolute',
                    left: 0,
                    top: 0,
                    display: 'block',
                    pointerEvents: 'none',
                  }}
                >
                  <line
                    x1={0}
                    y1={12}
                    x2={stubWidth}
                    y2={12}
                    stroke={isPlusHovered ? 'var(--rf-accent)' : 'var(--rf-mut)'}
                    strokeWidth={1.5}
                    strokeDasharray="4 4"
                    style={{ transition: 'stroke 120ms ease' }}
                  />
                </svg>
              )}

              {/* Circular 24px '+' button with exact symmetric SVG centering */}
              <button
                type="button"
                data-testid={`handle-quick-add-${id}`}
                data-port-id={port.id}
                title={`Click to add node after "${nodeData.label}" · Drag to connect`}
                aria-label={`Add node after ${nodeData.label}`}
                onMouseEnter={() => setHoveredPlusPort(port.id)}
                onMouseLeave={() => setHoveredPlusPort((prev) => (prev === port.id ? null : prev))}
                onPointerDown={(e) => handlePlusPointerDown(e, port.id)}
                onClick={(e) => {
                  e.stopPropagation();
                  const rect = e.currentTarget.getBoundingClientRect();
                  const internalNode = getInternalNode(id);
                  const absPos = internalNode?.internals.positionAbsolute ?? { x: 0, y: 0 };
                  setQuickAddAnchor({
                    sourceNodeId: id,
                    sourceHandle: port.id,
                    clientX: rect.right + 10,
                    clientY: rect.top - 12,
                    flowX: Math.round((absPos.x + 380) / 20) * 20,
                    flowY: Math.round(absPos.y / 20) * 20,
                  });
                }}
                style={{
                  position: 'absolute',
                  left: `${buttonLeftOffset}px`,
                  top: 0,
                  width: '24px',
                  height: '24px',
                  padding: 0,
                  margin: 0,
                  borderRadius: '9999px',
                  display: 'grid',
                  placeItems: 'center',
                  pointerEvents: showQuickAddControls ? 'auto' : 'none',
                }}
                className={`nodrag nopan box-border border shadow-sm cursor-pointer transition-colors ${
                  isPlusHovered
                    ? 'border-[var(--rf-accent)] bg-[var(--rf-accent)] text-[var(--rf-accent-fg)]'
                    : 'border-[var(--rf-line)] bg-[var(--rf-panel)] text-[var(--rf-mut)] hover:border-[var(--rf-accent)] hover:text-[var(--rf-accent)]'
                }`}
              >
                <svg
                  width="12"
                  height="12"
                  viewBox="0 0 12 12"
                  fill="none"
                  aria-hidden="true"
                  data-testid={`handle-quick-add-svg-${id}`}
                  style={{ display: 'block', width: '12px', height: '12px' }}
                >
                  <path
                    d="M6 2.25V9.75M2.25 6H9.75"
                    stroke="currentColor"
                    strokeWidth="1.75"
                    strokeLinecap="round"
                  />
                </svg>
              </button>
            </div>
          </div>
        );
      })}

      {/* Smooth, fast cross-fade between Full Detail View and Compact Name-Only View (< 55% zoom) */}
      <div
        aria-hidden={isCompactZoom}
        className={`transition-[opacity,transform] duration-150 ease-out ${
          isCompactZoom
            ? 'opacity-0 scale-[0.97] pointer-events-none select-none'
            : 'opacity-100 scale-100'
        }`}
      >
        {/* Header Row: Category + Corner Risk Symbol + Issue Marker Dot + Status */}
        <div className="px-2.5 pt-2 pb-1 flex items-center justify-between gap-1.5">
          <div className="flex items-center gap-1.5 min-w-0">
            {isTrigger && <Zap className="w-3 h-3 text-[var(--rf-accent)] shrink-0" aria-hidden="true" />}
            <span className="font-mono text-[9.5px] tracking-wider uppercase text-[var(--rf-mut)] truncate">
              {plugin?.paletteCategory ?? plugin?.category ?? 'Node'}
            </span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {riskEval && <RiskBadge result={riskEval} compact tooltipScale={tooltipScale} />}
            {nodeIssueSeverity && (
              <span
                tabIndex={0}
                role="status"
                data-testid={`node-issue-marker-${id}`}
                aria-label={nodeIssueTooltip ?? 'Node issue'}
                className="group/issue relative inline-flex items-center justify-center p-1 -m-0.5 rounded hover:bg-[var(--rf-panel2)]/70 cursor-help focus:outline-none focus-visible:ring-1 focus-visible:ring-[var(--rf-accent)]"
              >
                <span
                  className={`w-2 h-2 rounded-full shrink-0 ${
                    nodeIssueSeverity === 'blocking' ? 'bg-[var(--rf-bad)]' : 'bg-[var(--rf-warn)]'
                  }`}
                />
                {nodeIssueTooltip && (
                  <span
                    role="tooltip"
                    data-testid="indicator-tooltip"
                    className="pointer-events-none absolute bottom-full right-0 mb-1.5 z-50 opacity-0 group-hover/issue:opacity-100 group-focus-visible/issue:opacity-100 transition-opacity duration-150"
                  >
                    <span
                      style={
                        tooltipScale > 1.05
                          ? { transform: `scale(${tooltipScale})`, transformOrigin: 'bottom right' }
                          : undefined
                      }
                      className="block w-max max-w-[240px] whitespace-normal rounded-md border border-[var(--rf-line)] bg-[var(--rf-panel)] px-2.5 py-1.5 text-left shadow-lg"
                    >
                      <span
                        className={`block font-mono text-[10.5px] font-semibold leading-tight ${
                          nodeIssueSeverity === 'blocking' ? 'text-[var(--rf-bad)]' : 'text-[var(--rf-warn)]'
                        }`}
                      >
                        {nodeIssueSeverity === 'blocking'
                          ? nodeIssueMessages.length > 1
                            ? `${nodeIssueMessages.length} node errors`
                            : 'Node error'
                          : nodeIssueMessages.length > 1
                            ? `${nodeIssueMessages.length} node warnings`
                            : 'Node warning'}
                      </span>
                      {nodeIssueMessages.length > 0 ? (
                        <span className="mt-1 flex flex-col gap-1 text-[10.5px] leading-snug text-[var(--rf-mut)] font-sans font-normal">
                          {nodeIssueMessages.map((msg, idx) => (
                            <span key={idx} className="block">
                              {msg}
                            </span>
                          ))}
                        </span>
                      ) : (
                        <span className="mt-0.5 block text-[10.5px] leading-snug text-[var(--rf-mut)] font-sans font-normal">
                          {nodeIssueTooltip}
                        </span>
                      )}
                    </span>
                  </span>
                )}
              </span>
            )}
            {statusText && (
              <span
                className={`font-mono text-[10px] tabular-nums ${
                  status === 'failed'
                    ? 'text-[var(--rf-bad)]'
                    : status === 'done'
                      ? 'text-[var(--rf-ok)]'
                      : status === 'skipped'
                        ? 'text-[var(--rf-mut)]'
                        : 'text-[var(--rf-warn)]'
                }`}
              >
                {statusText}
              </span>
            )}
            {status !== 'idle' && (
              <span
                tabIndex={0}
                role="status"
                data-testid={`node-status-marker-${id}`}
                aria-label={`Run status: ${status}`}
                className="group/stat relative inline-flex items-center justify-center p-1 -m-0.5 rounded cursor-help"
              >
                <span className={`w-2 h-2 rounded-full shrink-0 ${statusDotClass}`} />
                <span
                  role="tooltip"
                  data-testid="indicator-tooltip"
                  className="pointer-events-none absolute bottom-full right-0 mb-1.5 z-50 opacity-0 group-hover/stat:opacity-100 group-focus-visible/stat:opacity-100 transition-opacity duration-150"
                >
                  <span
                    style={
                      tooltipScale > 1.05
                        ? { transform: `scale(${tooltipScale})`, transformOrigin: 'bottom right' }
                        : undefined
                    }
                    className="block w-max max-w-[200px] whitespace-normal rounded-md border border-[var(--rf-line)] bg-[var(--rf-panel)] px-2 py-1 text-left shadow-lg"
                  >
                    <span className="block font-mono text-[10.5px] font-semibold text-[var(--rf-fg)] capitalize">
                      {status}
                    </span>
                    {statusText && (
                      <span className="block text-[10px] text-[var(--rf-mut)]">{statusText}</span>
                    )}
                  </span>
                </span>
              </span>
            )}
          </div>
        </div>

        {/* Title */}
        <div className="px-2.5 font-mono text-[13px] font-medium text-[var(--rf-fg)] truncate">
          {nodeData.label}
        </div>

        {/* Config Summary */}
        <div className="px-2.5 pt-0.5 pb-2 text-[11.5px] text-[var(--rf-mut)] truncate" title={summary}>
          {summary}
        </div>

        {/* Passive-only skip notice */}
        {willBeSkippedByPassive && (
          <div className="px-2.5 pb-2">
            <div className="inline-flex items-center gap-1 max-w-full font-mono text-[10px] px-1.5 py-0.5 rounded border border-[var(--rf-line)] text-[var(--rf-mut)] bg-[var(--rf-bg)] truncate">
              Skipped in Passive-only mode
            </div>
          </div>
        )}

        {/* JavaScript Validation Warning Badge */}
        {isJsNode && !jsValid && (
          <div className="px-2.5 pb-2">
            <div
              data-testid="js-node-invalid-badge"
              className={`inline-flex items-center gap-1 max-w-full font-mono text-[10.5px] px-1.5 py-0.5 rounded border truncate ${
                jsState === 'invalid'
                  ? 'border-[var(--rf-bad)]/70 text-[var(--rf-bad)] bg-[var(--rf-bad)]/10'
                  : 'border-[var(--rf-warn)]/70 text-[var(--rf-warn)] bg-[var(--rf-warn)]/10'
              }`}
            >
              <AlertTriangle className="w-3 h-3 shrink-0" aria-hidden="true" />
              <span>{jsState === 'invalid' ? 'invalid JSON output' : 'test required'}</span>
            </div>
          </div>
        )}

        {/* Malformed lines warning badge */}
        {malformedCount > 0 && (
          <div className="px-2.5 pb-2">
            <div className="inline-flex items-center gap-1 font-mono text-[10.5px] px-1.5 py-0.5 rounded border border-[var(--rf-warn)]/60 text-[var(--rf-warn)] bg-[var(--rf-warn)]/10">
              {malformedCount} parse error{malformedCount === 1 ? '' : 's'}
            </div>
          </div>
        )}

        {/* Bound Server Row — clearly shows server name on every server-requiring tool node */}
        {requiresExecutionServer && (server || effectiveServerId) && (
          <div className="px-2.5 pb-2">
            <div
              data-testid={`node-server-chip-${id}`}
              title={
                server
                  ? isUsingDefaultServer
                    ? `Workflow default server: ${server.name} (${server.host})`
                    : `Assigned server: ${server.name} (${server.host})`
                  : 'Assigned server no longer exists'
              }
              className="inline-flex items-center gap-1.5 max-w-full font-mono text-[10.5px] px-1.5 py-0.5 rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] truncate"
            >
              {server ? (
                <>
                  <span
                    className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                      (server.connectionType === 'agent'
                        ? Boolean(server.agentOnline)
                        : server.status === 'online')
                        ? 'bg-[var(--rf-ok)]'
                        : server.status === 'needs_attention' || Boolean(server.agentRevokedAt)
                          ? 'bg-[var(--rf-bad)]'
                          : 'bg-[var(--rf-warn)]'
                    }`}
                  />
                  <Server className="w-2.5 h-2.5 shrink-0 text-[var(--rf-mut)]" aria-hidden="true" />
                  <span className="truncate font-medium text-[var(--rf-fg)]">{server.name}</span>
                </>
              ) : (
                <>
                  <Server className="w-2.5 h-2.5 shrink-0 text-[var(--rf-bad)]" aria-hidden="true" />
                  <span className="truncate text-[var(--rf-bad)]">Missing server</span>
                </>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Compact Zoom Overlay (< 55% zoom): Crisp readable icon + node title, smoothly cross-faded */}
      <div
        aria-hidden={!isCompactZoom}
        className={`absolute inset-0 flex items-center justify-center gap-2 px-3 py-2 transition-[opacity,transform] duration-150 ease-out ${
          isCompactZoom
            ? 'opacity-100 scale-100 pointer-events-auto'
            : 'opacity-0 scale-[1.03] pointer-events-none'
        }`}
      >
        <TypeIcon
          style={{ width: `${compactIconPx}px`, height: `${compactIconPx}px` }}
          className={`shrink-0 ${isTrigger ? 'text-[var(--rf-accent)]' : 'text-[var(--rf-mut)]'}`}
          aria-hidden="true"
        />
        <span
          data-testid={`compact-node-title-${id}`}
          style={{ fontSize: `${compactFontPx}px`, lineHeight: 1.15 }}
          className="font-sans font-semibold tracking-tight text-[var(--rf-fg)] line-clamp-2 text-center break-words"
        >
          {nodeData.label}
        </span>
        {nodeIssueSeverity && isCompactZoom && (
          <span
            tabIndex={0}
            role="status"
            data-testid={`node-issue-marker-${id}`}
            aria-label={nodeIssueTooltip ?? 'Node issue'}
            className="group/cissue absolute top-1 right-1 inline-flex items-center justify-center p-1 rounded cursor-help"
          >
            <span
              className={`w-2.5 h-2.5 rounded-full ${
                nodeIssueSeverity === 'blocking' ? 'bg-[var(--rf-bad)]' : 'bg-[var(--rf-warn)]'
              }`}
            />
            {nodeIssueTooltip && (
              <span
                role="tooltip"
                data-testid="indicator-tooltip"
                className="pointer-events-none absolute bottom-full right-0 mb-1.5 z-50 opacity-0 group-hover/cissue:opacity-100 group-focus-visible/cissue:opacity-100 transition-opacity duration-150"
              >
                <span
                  style={
                    tooltipScale > 1.05
                      ? { transform: `scale(${tooltipScale})`, transformOrigin: 'bottom right' }
                      : undefined
                  }
                  className="block w-max max-w-[240px] whitespace-normal rounded-md border border-[var(--rf-line)] bg-[var(--rf-panel)] px-2.5 py-1.5 text-left shadow-lg"
                >
                  <span
                    className={`block font-mono text-[10.5px] font-semibold leading-tight ${
                      nodeIssueSeverity === 'blocking' ? 'text-[var(--rf-bad)]' : 'text-[var(--rf-warn)]'
                    }`}
                  >
                    {nodeIssueSeverity === 'blocking'
                      ? nodeIssueMessages.length > 1
                        ? `${nodeIssueMessages.length} node errors`
                        : 'Node error'
                      : nodeIssueMessages.length > 1
                        ? `${nodeIssueMessages.length} node warnings`
                        : 'Node warning'}
                  </span>
                  {nodeIssueMessages.length > 0 ? (
                    <span className="mt-1 flex flex-col gap-1 text-[10.5px] leading-snug text-[var(--rf-mut)] font-sans font-normal">
                      {nodeIssueMessages.map((msg, idx) => (
                        <span key={idx} className="block">
                          {msg}
                        </span>
                      ))}
                    </span>
                  ) : (
                    <span className="mt-0.5 block text-[10.5px] leading-snug text-[var(--rf-mut)] font-sans font-normal">
                      {nodeIssueTooltip}
                    </span>
                  )}
                </span>
              </span>
            )}
          </span>
        )}
      </div>
    </div>
  );
}

export const ReconNodeCard = memo(
  ReconNodeCardInner,
  (prev, next) =>
    prev.id === next.id &&
    prev.data === next.data &&
    prev.selected === next.selected &&
    prev.dragging === next.dragging,
);
