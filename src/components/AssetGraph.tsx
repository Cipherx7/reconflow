import { useMemo, useRef, useState } from 'react';
import { RotateCcw, ZoomIn, ZoomOut } from 'lucide-react';
import { buildAssetGraph, type AssetGraphNodeKind } from '../shared/assetGraph';
import type { ReconItem } from '../shared/types';

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 3;

/**
 * Deterministic radial/force-relaxed SVG asset graph rendered from all recon items
 * (Target, subfinder, amass, dnsrecon, theHarvester, gau, httpx, nuclei).
 * Supports interactive zoom (buttons + mouse wheel), click-drag panning, and relationship inspection.
 */
export function AssetGraph({ items }: { items: ReconItem[] }) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const dragOriginRef = useRef<{ x: number; y: number; panX: number; panY: number } | null>(null);

  const clampZoom = (next: number) => Math.round(Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, next)) * 100) / 100;
  const zoomIn = () => setZoom((z) => clampZoom(z + 0.25));
  const zoomOut = () => setZoom((z) => clampZoom(z - 0.25));
  const resetView = () => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };

  const graph = useMemo(() => buildAssetGraph(items), [items]);
  const { nodes, edges } = graph;

  const selectedRelations = useMemo(() => {
    if (!selectedId) return [];
    return edges
      .filter((e) => e.from === selectedId || e.to === selectedId)
      .map((e) => ({
        direction: e.from === selectedId ? ('out' as const) : ('in' as const),
        relation: e.label,
        peer: e.from === selectedId ? e.to : e.from,
      }));
  }, [edges, selectedId]);

  if (nodes.length === 0) {
    return (
      <div className="p-6 text-center text-[13px] text-[var(--rf-mut)]">
        Run a workflow with amass, subfinder, dnsrecon, or httpx to build the asset relationship graph.
      </div>
    );
  }

  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const colorForKind = (kind: AssetGraphNodeKind) => {
    switch (kind) {
      case 'domain':
        return 'var(--rf-accent)';
      case 'ip':
        return 'var(--rf-ok)';
      case 'finding':
        return 'var(--rf-bad)';
      case 'asn':
      case 'email':
        return 'var(--rf-warn)';
      case 'subdomain':
        return 'var(--rf-mut)';
      default:
        return 'var(--rf-fg)';
    }
  };

  const handleWheel = (e: React.WheelEvent<SVGSVGElement>) => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.12 : 0.88;
    setZoom((z) => clampZoom(z * factor));
  };

  const handlePointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if ((e.target as Element).closest('[data-graph-node="true"]')) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
    dragOriginRef.current = { x: e.clientX, y: e.clientY, panX: pan.x, panY: pan.y };
  };

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!dragOriginRef.current) return;
    const dx = e.clientX - dragOriginRef.current.x;
    const dy = e.clientY - dragOriginRef.current.y;
    setPan({ x: dragOriginRef.current.panX + dx, y: dragOriginRef.current.panY + dy });
  };

  const handlePointerUp = () => {
    setDragging(false);
    dragOriginRef.current = null;
  };

  const showAllEdgeLabels = edges.length <= 18;

  return (
    <div className="h-full flex flex-col">
      <div className="px-3 py-1.5 border-b border-[var(--rf-line)] flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-[var(--rf-mut)] font-mono">
        <span>
          {nodes.length} assets{graph.truncated ? ` (of ${graph.totalNodes})` : ''} · {edges.length} relationships
        </span>
        <div className="flex items-center gap-3 flex-wrap">
          <span className="text-[var(--rf-accent)]">Domain</span>
          <span className="text-[var(--rf-fg)]">Host</span>
          <span className="text-[var(--rf-ok)]">IP</span>
          <span className="text-[var(--rf-warn)]">ASN/Email</span>
          <span className="text-[var(--rf-bad)]">Finding</span>
          <div className="flex items-center gap-1 pl-2 border-l border-[var(--rf-line)]">
            <button
              type="button"
              onClick={zoomOut}
              disabled={zoom <= MIN_ZOOM}
              aria-label="Zoom out asset graph"
              title="Zoom out"
              className="p-1 rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[var(--rf-fg)] hover:border-[var(--rf-accent)] disabled:opacity-40"
            >
              <ZoomOut className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
            <span className="w-11 text-center tabular-nums text-[var(--rf-fg)]" data-testid="graph-zoom-level">
              {Math.round(zoom * 100)}%
            </span>
            <button
              type="button"
              onClick={zoomIn}
              disabled={zoom >= MAX_ZOOM}
              aria-label="Zoom in asset graph"
              title="Zoom in"
              className="p-1 rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[var(--rf-fg)] hover:border-[var(--rf-accent)] disabled:opacity-40"
            >
              <ZoomIn className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={resetView}
              aria-label="Reset asset graph zoom and pan"
              title="Reset zoom"
              className="p-1 rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[var(--rf-fg)] hover:border-[var(--rf-accent)]"
            >
              <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>
      </div>

      <div className="flex-1 overflow-hidden bg-[var(--rf-bg)] relative min-h-0">
        <svg
          viewBox="0 0 1100 420"
          onWheel={handleWheel}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          className={`w-full h-full min-h-[160px] select-none ${dragging ? 'cursor-grabbing' : 'cursor-grab'}`}
          role="img"
          aria-label="Asset relationship graph"
        >
          <g transform={`translate(${550 + pan.x}, ${210 + pan.y}) scale(${zoom}) translate(-550, -210)`}>
            {(() => {
              const pairTotals = new Map<string, number>();
              const pairIndices: number[] = [];
              for (const e of edges) {
                const key = e.from < e.to ? `${e.from}::${e.to}` : `${e.to}::${e.from}`;
                const idx = pairTotals.get(key) ?? 0;
                pairIndices.push(idx);
                pairTotals.set(key, idx + 1);
              }
              return edges.map((e, idx) => {
                const a = nodeById.get(e.from);
                const b = nodeById.get(e.to);
                if (!a || !b) return null;
                const key = e.from < e.to ? `${e.from}::${e.to}` : `${e.to}::${e.from}`;
                const countInPair = pairTotals.get(key) ?? 1;
                const indexInPair = pairIndices[idx] ?? 0;
                const highlighted = selectedId === e.from || selectedId === e.to;
                const dimmed = Boolean(selectedId && !highlighted);

                // Canonical orientation so parallel/opposite edges fan out symmetrically.
                const p1 = e.from < e.to ? a : b;
                const p2 = e.from < e.to ? b : a;
                const dx = p2.x - p1.x;
                const dy = p2.y - p1.y;
                const dist = Math.hypot(dx, dy) || 1;
                const nx = -dy / dist;
                const ny = dx / dist;
                const mx = (a.x + b.x) / 2;
                const my = (a.y + b.y) / 2;
                const slot = indexInPair - (countInPair - 1) / 2;
                const curveOffset = countInPair > 1 ? slot * 28 : 0;
                const cx = mx + nx * curveOffset;
                const cy = my + ny * curveOffset;
                // Quadratic midpoint at t=0.5 is 0.25*a + 0.5*c + 0.25*b = m + 0.5*normal*curveOffset.
                const lx = countInPair > 1 ? mx + nx * (curveOffset * 0.6 + Math.sign(slot || 1) * 7) : mx;
                const ly = countInPair > 1 ? my + ny * (curveOffset * 0.6 + Math.sign(slot || 1) * 7) : my - 5;

                return (
                  <g key={`${e.from}-${e.label}-${e.to}-${idx}`} opacity={dimmed ? 0.25 : 1}>
                    {countInPair > 1 ? (
                      <path
                        d={`M ${a.x} ${a.y} Q ${cx} ${cy} ${b.x} ${b.y}`}
                        fill="none"
                        stroke={highlighted ? 'var(--rf-accent)' : 'var(--rf-line)'}
                        strokeWidth={highlighted ? 1.9 : 1.15}
                      />
                    ) : (
                      <line
                        x1={a.x}
                        y1={a.y}
                        x2={b.x}
                        y2={b.y}
                        stroke={highlighted ? 'var(--rf-accent)' : 'var(--rf-line)'}
                        strokeWidth={highlighted ? 1.9 : 1.15}
                      />
                    )}
                    {(highlighted || showAllEdgeLabels) && (
                      <text
                        x={lx}
                        y={ly}
                        textAnchor="middle"
                        fontSize="8.5"
                        fontFamily="var(--rf-mono)"
                        fill={highlighted ? 'var(--rf-accent)' : 'var(--rf-mut)'}
                        className="pointer-events-none"
                      >
                        {e.label}
                      </text>
                    )}
                  </g>
                );
              });
            })()}
            {nodes.map((n) => {
              const isSel = selectedId === n.id;
              const isNeighbor =
                Boolean(selectedId) &&
                !isSel &&
                edges.some(
                  (e) =>
                    (e.from === selectedId && e.to === n.id) ||
                    (e.to === selectedId && e.from === n.id),
                );
              const dimmed = Boolean(selectedId && !isSel && !isNeighbor);
              const r = n.kind === 'domain' ? 8 : n.kind === 'finding' ? 7 : n.kind === 'ip' ? 6 : 5.5;
              return (
                <g
                  key={n.id}
                  data-graph-node="true"
                  data-node-id={n.id}
                  transform={`translate(${n.x},${n.y})`}
                  opacity={dimmed ? 0.35 : 1}
                  onClick={() => setSelectedId(isSel ? null : n.id)}
                  className="cursor-pointer"
                >
                  <circle
                    r={r}
                    fill={colorForKind(n.kind)}
                    stroke={isSel ? 'var(--rf-accent)' : 'var(--rf-panel)'}
                    strokeWidth={isSel ? 2.5 : 1.5}
                  />
                  <text
                    x={r + 5}
                    y={3.5}
                    fontSize="10"
                    fontFamily="var(--rf-mono)"
                    fontWeight={isSel || n.kind === 'domain' ? 600 : 400}
                    fill="var(--rf-fg)"
                  >
                    {n.label}
                  </text>
                </g>
              );
            })}
          </g>
        </svg>
      </div>

      {/* Selected asset relationship bar */}
      {selectedId && (
        <div
          className="px-3 py-1.5 border-t border-[var(--rf-line)] bg-[var(--rf-panel)] flex flex-wrap items-center gap-2 text-[11px] font-mono shrink-0"
          data-testid="graph-selected-relations"
        >
          <span className="font-semibold text-[var(--rf-accent)]">{selectedId}</span>
          <span className="text-[var(--rf-mut)]">({selectedRelations.length} links):</span>
          {selectedRelations.length === 0 ? (
            <span className="text-[var(--rf-mut)]">No linked edges</span>
          ) : (
            selectedRelations.slice(0, 10).map((rel, i) => (
              <button
                key={`${rel.direction}-${rel.relation}-${rel.peer}-${i}`}
                type="button"
                onClick={() => setSelectedId(rel.peer)}
                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] hover:border-[var(--rf-accent)] text-[var(--rf-fg)] transition-colors"
              >
                <span className="text-[var(--rf-mut)]">{rel.direction === 'out' ? `${rel.relation} →` : `← ${rel.relation}`}</span>
                <span>{rel.peer}</span>
              </button>
            ))
          )}
          {selectedRelations.length > 10 && (
            <span className="text-[var(--rf-mut)]">+{selectedRelations.length - 10} more</span>
          )}
        </div>
      )}
    </div>
  );
}
