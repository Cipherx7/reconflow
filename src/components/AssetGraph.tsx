import { useMemo, useRef, useState } from 'react';
import { RotateCcw, ZoomIn, ZoomOut } from 'lucide-react';
import type { ReconItem } from '../shared/types';

interface GraphNode {
  id: string;
  label: string;
  kind: string;
  x: number;
  y: number;
}

interface GraphEdge {
  from: string;
  to: string;
  label: string;
}

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 3;

/**
 * Deterministic radial/force-relaxed SVG asset graph rendered from amass edges and merged recon items.
 * Supports interactive zoom (buttons + mouse wheel) and click-drag panning.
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

  const { nodes, edges } = useMemo(() => {
    const nodeMap = new Map<string, { id: string; label: string; kind: string }>();
    const edgeList: GraphEdge[] = [];
    const edgeKeys = new Set<string>();

    const addNode = (id: string, kind: string) => {
      if (!id || nodeMap.has(id)) return;
      nodeMap.set(id, { id, label: id.length > 32 ? `${id.slice(0, 29)}…` : id, kind });
    };

    const addEdge = (from: string, to: string, label: string) => {
      if (!from || !to || from === to) return;
      const k = `${from}|${label}|${to}`;
      if (edgeKeys.has(k)) return;
      edgeKeys.add(k);
      edgeList.push({ from, to, label });
    };

    for (const item of items.slice(0, 120)) {
      if (item.kind === 'graph_edge' && item.metadata?.targetNode) {
        addNode(item.value, 'subdomain');
        addNode(item.metadata.targetNode, item.metadata.recordType === 'IPAddress' ? 'ip' : 'subdomain');
        addEdge(item.value, item.metadata.targetNode, item.metadata.relation ?? 'rel');
        if (item.rootDomain && item.rootDomain !== item.value) {
          addNode(item.rootDomain, 'domain');
          addEdge(item.rootDomain, item.value, 'sub');
        }
      } else if (item.kind === 'subdomain' || item.kind === 'host') {
        const clean = item.value.replace(/^https?:\/\//, '').split('/')[0] ?? item.value;
        addNode(clean, item.kind);
        if (item.rootDomain && item.rootDomain !== clean) {
          addNode(item.rootDomain, 'domain');
          addEdge(item.rootDomain, clean, 'subdomain');
        }
        if (item.metadata?.ip) {
          addNode(item.metadata.ip, 'ip');
          addEdge(clean, item.metadata.ip, 'resolves');
        }
      } else if (item.kind === 'finding' && item.metadata?.matchedAt) {
        const host = item.metadata.matchedAt.replace(/^https?:\/\//, '').split('/')[0] ?? item.value;
        addNode(host, 'host');
        const fid = item.metadata.templateId ?? item.key;
        addNode(fid, 'finding');
        addEdge(host, fid, item.metadata.severity ?? 'finding');
      } else if (item.kind === 'dns_record') {
        const rt = String(item.metadata?.recordType ?? item.meta?.recordType ?? '').toUpperCase();
        const rv = String(item.metadata?.recordValue ?? item.meta?.target ?? '').trim();
        const host = item.value.toLowerCase().replace(/\.$/, '');
        if (rt === 'A' || rt === 'AAAA') {
          const isRoot = !item.rootDomain || item.rootDomain === host;
          addNode(host, isRoot ? 'domain' : 'subdomain');
          if (item.rootDomain && item.rootDomain !== host) {
            addNode(item.rootDomain, 'domain');
            addEdge(item.rootDomain, host, 'subdomain');
          }
          if (rv) {
            addNode(rv, 'ip');
            addEdge(host, rv, rt);
          }
        } else if (rt === 'CNAME') {
          addNode(host, 'subdomain');
          if (item.rootDomain && item.rootDomain !== host) {
            addNode(item.rootDomain, 'domain');
            addEdge(item.rootDomain, host, 'subdomain');
          }
          if (rv) {
            const alias = rv.toLowerCase().replace(/\.$/, '');
            addNode(alias, 'host');
            addEdge(host, alias, 'CNAME');
          }
        } else if (rt === 'NS' || rt === 'MX') {
          if (item.rootDomain) {
            addNode(item.rootDomain, 'domain');
            addNode(host, 'host');
            addEdge(item.rootDomain, host, rt);
          }
        } else if (rt === 'SRV' && item.rootDomain) {
          addNode(item.rootDomain, 'domain');
          addNode(host, 'host');
          addEdge(item.rootDomain, host, 'SRV');
        }
      } else if (item.kind === 'domain') {
        addNode(item.value, 'domain');
      }
    }

    const rawNodes = Array.from(nodeMap.values()).slice(0, 48);
    const allowedIds = new Set(rawNodes.map((n) => n.id));
    const filteredEdges = edgeList.filter((e) => allowedIds.has(e.from) && allowedIds.has(e.to));

    // Deterministic ring initialization + lightweight Fruchterman-Reingold force layout
    const W = 1100;
    const H = 400;
    const cx = W / 2 - 40;
    const cy = H / 2;

    const positioned: GraphNode[] = rawNodes.map((n, i) => {
      const ring = n.kind === 'domain' ? 0 : n.kind === 'subdomain' || n.kind === 'host' ? 125 : 220;
      const angle = (2 * Math.PI * i) / Math.max(1, rawNodes.length) - Math.PI / 6;
      return {
        ...n,
        x: cx + Math.cos(angle) * ring * 1.45,
        y: cy + Math.sin(angle) * ring * 0.72,
      };
    });

    const byId = new Map(positioned.map((n) => [n.id, n]));
    const area = W * H;
    const k = Math.sqrt(area / Math.max(1, positioned.length)) * 0.62;

    for (let iter = 0; iter < 40; iter++) {
      const disp = new Map<string, { dx: number; dy: number }>();
      for (const n of positioned) disp.set(n.id, { dx: 0, dy: 0 });

      // Repulsion
      for (let i = 0; i < positioned.length; i++) {
        for (let j = i + 1; j < positioned.length; j++) {
          const u = positioned[i]!;
          const v = positioned[j]!;
          const dx = u.x - v.x || 0.01;
          const dy = u.y - v.y || 0.01;
          const dist = Math.max(24, Math.hypot(dx, dy));
          const force = (k * k) / dist;
          const fx = (dx / dist) * force * 0.12;
          const fy = (dy / dist) * force * 0.14;
          disp.get(u.id)!.dx += fx;
          disp.get(u.id)!.dy += fy;
          disp.get(v.id)!.dx -= fx;
          disp.get(v.id)!.dy -= fy;
        }
      }

      // Attraction along edges
      for (const e of filteredEdges) {
        const u = byId.get(e.from);
        const v = byId.get(e.to);
        if (!u || !v) continue;
        const dx = u.x - v.x;
        const dy = u.y - v.y;
        const dist = Math.max(24, Math.hypot(dx, dy));
        const force = (dist * dist) / k;
        const fx = (dx / dist) * force * 0.035;
        const fy = (dy / dist) * force * 0.035;
        disp.get(u.id)!.dx -= fx;
        disp.get(u.id)!.dy -= fy;
        disp.get(v.id)!.dx += fx;
        disp.get(v.id)!.dy += fy;
      }

      // Gravity toward center + clamp inside viewport (leaving room on right for text labels)
      for (const n of positioned) {
        const d = disp.get(n.id)!;
        d.dx += (cx - n.x) * 0.02;
        d.dy += (cy - n.y) * 0.02;
        n.x = Math.max(48, Math.min(W - 190, n.x + Math.max(-20, Math.min(20, d.dx))));
        n.y = Math.max(32, Math.min(H - 32, n.y + Math.max(-20, Math.min(20, d.dy))));
      }
    }

    // Label bounding-box de-overlap pass so monospace labels never collide
    for (let pass = 0; pass < 18; pass++) {
      for (let i = 0; i < positioned.length; i++) {
        for (let j = i + 1; j < positioned.length; j++) {
          const u = positioned[i]!;
          const v = positioned[j]!;
          const minDx = Math.max(130, (Math.max(u.label.length, v.label.length) * 6.4) + 22);
          const minDy = 24;
          const dx = u.x - v.x;
          const dy = u.y - v.y;
          if (Math.abs(dx) < minDx && Math.abs(dy) < minDy) {
            const pushY = (minDy - Math.abs(dy)) * 0.55;
            const signY = dy >= 0 ? 1 : -1;
            u.y = Math.max(28, Math.min(H - 28, u.y + signY * pushY));
            v.y = Math.max(28, Math.min(H - 28, v.y - signY * pushY));
            const pushX = (minDx - Math.abs(dx)) * 0.18;
            const signX = dx >= 0 ? 1 : -1;
            u.x = Math.max(48, Math.min(W - 190, u.x + signX * pushX));
            v.x = Math.max(48, Math.min(W - 190, v.x - signX * pushX));
          }
        }
      }
    }

    return { nodes: positioned, edges: filteredEdges };
  }, [items]);

  if (nodes.length === 0) {
    return (
      <div className="p-6 text-center text-[13px] text-[var(--rf-mut)]">
        Run a workflow with amass, subfinder, or httpx to build the asset relationship graph.
      </div>
    );
  }

  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const colorForKind = (kind: string) => {
    switch (kind) {
      case 'domain':
        return 'var(--rf-accent)';
      case 'ip':
        return 'var(--rf-ok)';
      case 'finding':
        return 'var(--rf-bad)';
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

  return (
    <div className="h-full flex flex-col">
      <div className="px-3 py-1.5 border-b border-[var(--rf-line)] flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-[var(--rf-mut)] font-mono">
        <span>
          {nodes.length} assets · {edges.length} relationships
        </span>
        <div className="flex items-center gap-3">
          <span>Root domain</span>
          <span className="text-[var(--rf-ok)]">IP</span>
          <span className="text-[var(--rf-bad)]">Finding</span>
          {selectedId && <span className="text-[var(--rf-accent)]">Selected: {selectedId}</span>}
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
      <div className="flex-1 overflow-hidden bg-[var(--rf-bg)] relative">
        <svg
          viewBox="0 0 1100 400"
          onWheel={handleWheel}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          className={`w-full h-full min-h-[160px] select-none ${dragging ? 'cursor-grabbing' : 'cursor-grab'}`}
          role="img"
          aria-label="Asset relationship graph"
        >
          <g transform={`translate(${550 + pan.x}, ${200 + pan.y}) scale(${zoom}) translate(-550, -200)`}>
            {edges.map((e, idx) => {
              const a = nodeById.get(e.from);
              const b = nodeById.get(e.to);
              if (!a || !b) return null;
              const highlighted = selectedId === e.from || selectedId === e.to;
              return (
                <g key={`${e.from}-${e.to}-${idx}`}>
                  <line
                    x1={a.x}
                    y1={a.y}
                    x2={b.x}
                    y2={b.y}
                    stroke={highlighted ? 'var(--rf-accent)' : 'var(--rf-line)'}
                    strokeWidth={highlighted ? 1.8 : 1.1}
                  />
                </g>
              );
            })}
            {nodes.map((n) => {
              const isSel = selectedId === n.id;
              const r = n.kind === 'domain' ? 8 : n.kind === 'finding' ? 7 : 5.5;
              return (
                <g
                  key={n.id}
                  data-graph-node="true"
                  transform={`translate(${n.x},${n.y})`}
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
    </div>
  );
}
