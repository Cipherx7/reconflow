import ELK, { type ElkNode } from 'elkjs/lib/elk.bundled.js';
import type { StageGroup, WorkflowEdgeInstance, WorkflowNodeInstance } from './types';

export interface NodeDimensions {
  width: number;
  height: number;
}

export interface Point {
  x: number;
  y: number;
}

export interface EdgeRoute {
  edgeId: string;
  points: Point[];
  /** Shared trunk junction point when 3+ edges merge into the same target input. */
  trunkJunction?: Point;
  isMergedTrunk?: boolean;
}

export interface LayoutOptions {
  nodeSizes?: Record<string, NodeDimensions>;
  stageGroups?: StageGroup[];
  colGap?: number;
  rowGap?: number;
  bandPadding?: number;
  bandHeaderHeight?: number;
  chainGap?: number;
  marginX?: number;
  marginY?: number;
}

export interface ChainLayoutLabel {
  index: number;
  label: string;
  x: number;
  y: number;
  nodeIds: string[];
}

export interface LayoutMetrics {
  crossings: number;
  nonOrthogonalSegments: number;
  nodeOverlaps: number;
  edgesCrossingNodes: number;
  stageGroupOverlaps: number;
  spineStraight: boolean;
  spineLength: number;
  minColGap: number;
  durationMs: number;
}

export interface LayoutResult {
  nodes: WorkflowNodeInstance[];
  stageGroups?: StageGroup[];
  chains: ChainLayoutLabel[];
  edgeRoutes: Record<string, EdgeRoute>;
  crossingCount: number;
  metrics: LayoutMetrics;
}

const DEFAULT_NODE_WIDTH = 224;
const DEFAULT_NODE_HEIGHT = 86;
const HANDLE_OFFSET_Y = 44; // Matches single input/output Handle top in ReconNodeCard
const MIN_COL_GAP = 160;
const MIN_ROW_GAP = 48;
const DEFAULT_BAND_PADDING = 24;
const DEFAULT_BAND_HEADER_HEIGHT = 38;
const TRUNK_OFFSET_X = 44;

const elkInstance = new ELK();

function getNodeSize(id: string, nodeSizes?: Record<string, NodeDimensions>): NodeDimensions {
  const s = nodeSizes?.[id];
  if (s && s.width > 40 && s.height > 30) {
    return { width: Math.ceil(s.width), height: Math.ceil(s.height) };
  }
  return { width: DEFAULT_NODE_WIDTH, height: DEFAULT_NODE_HEIGHT };
}

function getHandleY(nodeTopY: number, nodeHeight: number): number {
  return Math.round(nodeTopY + Math.min(HANDLE_OFFSET_Y, nodeHeight / 2));
}

function roundPx(v: number): number {
  return Math.round(v);
}

/**
 * Checks whether any two nodes overlap (returns pair of overlapping node IDs).
 */
export function findOverlappingNodes(
  nodes: WorkflowNodeInstance[],
  nodeSizes?: Record<string, NodeDimensions>,
  minPadding = 0,
): Array<[string, string]> {
  const overlaps: Array<[string, string]> = [];
  for (let i = 0; i < nodes.length; i++) {
    const a = nodes[i]!;
    const sa = getNodeSize(a.id, nodeSizes);
    for (let j = i + 1; j < nodes.length; j++) {
      const b = nodes[j]!;
      const sb = getNodeSize(b.id, nodeSizes);
      const ax1 = a.position.x - minPadding;
      const ay1 = a.position.y - minPadding;
      const ax2 = a.position.x + sa.width + minPadding;
      const ay2 = a.position.y + sa.height + minPadding;

      const bx1 = b.position.x;
      const by1 = b.position.y;
      const bx2 = b.position.x + sb.width;
      const by2 = b.position.y + sb.height;

      if (ax1 < bx2 && ax2 > bx1 && ay1 < by2 && ay2 > by1) {
        overlaps.push([a.id, b.id]);
      }
    }
  }
  return overlaps;
}

/**
 * Checks whether any two stage group backdrops overlap.
 */
export function findOverlappingStageGroups(stageGroups: StageGroup[]): Array<[string, string]> {
  const overlaps: Array<[string, string]> = [];
  for (let i = 0; i < stageGroups.length; i++) {
    const a = stageGroups[i]!;
    for (let j = i + 1; j < stageGroups.length; j++) {
      const b = stageGroups[j]!;
      if (a.x < b.x + b.width - 0.5 && a.x + a.width > b.x + 0.5 && a.y < b.y + b.height - 0.5 && a.y + a.height > b.y + 0.5) {
        overlaps.push([a.id, b.id]);
      }
    }
  }
  return overlaps;
}

function findConnectedComponents(
  nodes: WorkflowNodeInstance[],
  edges: WorkflowEdgeInstance[],
): WorkflowNodeInstance[][] {
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const undirected = new Map<string, Set<string>>();
  for (const n of nodes) undirected.set(n.id, new Set());
  for (const e of edges) {
    if (undirected.has(e.source) && undirected.has(e.target)) {
      undirected.get(e.source)!.add(e.target);
      undirected.get(e.target)!.add(e.source);
    }
  }

  const sorted = [...nodes].sort((a, b) => {
    const aRank = a.data.type.startsWith('trigger_') ? 0 : a.data.type === 'target' ? 1 : 2;
    const bRank = b.data.type.startsWith('trigger_') ? 0 : b.data.type === 'target' ? 1 : 2;
    if (aRank !== bRank) return aRank - bRank;
    return a.id.localeCompare(b.id);
  });

  const visited = new Set<string>();
  const components: WorkflowNodeInstance[][] = [];
  for (const start of sorted) {
    if (visited.has(start.id)) continue;
    const comp: WorkflowNodeInstance[] = [];
    const queue = [start.id];
    visited.add(start.id);
    while (queue.length > 0) {
      const cur = queue.shift()!;
      const node = nodeMap.get(cur);
      if (node) comp.push(node);
      const neighbors = Array.from(undirected.get(cur) ?? []).sort();
      for (const nxt of neighbors) {
        if (!visited.has(nxt)) {
          visited.add(nxt);
          queue.push(nxt);
        }
      }
    }
    components.push(comp);
  }

  return components.sort((a, b) => {
    const aHasEntry = a.some((n) => n.data.type === 'target' || n.data.type.startsWith('trigger_')) ? 0 : 1;
    const bHasEntry = b.some((n) => n.data.type === 'target' || n.data.type.startsWith('trigger_')) ? 0 : 1;
    if (aHasEntry !== bHasEntry) return aHasEntry - bHasEntry;
    if (b.length !== a.length) return b.length - a.length;
    return (a[0]?.id ?? '').localeCompare(b[0]?.id ?? '');
  });
}

export function findLongestPathSpine(
  nodes: WorkflowNodeInstance[],
  edges: WorkflowEdgeInstance[],
): string[] {
  const idSet = new Set(nodes.map((n) => n.id));
  const out = new Map<string, string[]>();
  const inDeg = new Map<string, number>();
  for (const n of nodes) {
    out.set(n.id, []);
    inDeg.set(n.id, 0);
  }
  for (const e of edges) {
    if (idSet.has(e.source) && idSet.has(e.target) && e.source !== e.target) {
      out.get(e.source)!.push(e.target);
      inDeg.set(e.target, (inDeg.get(e.target) ?? 0) + 1);
    }
  }
  for (const arr of out.values()) arr.sort();

  const order: string[] = [];
  const queue = nodes
    .filter((n) => (inDeg.get(n.id) ?? 0) === 0)
    .map((n) => n.id)
    .sort();
  const deg = new Map(inDeg);
  while (queue.length > 0) {
    const cur = queue.shift()!;
    order.push(cur);
    for (const nxt of out.get(cur) ?? []) {
      const d = (deg.get(nxt) ?? 1) - 1;
      deg.set(nxt, d);
      if (d === 0) queue.push(nxt);
    }
  }

  const dist = new Map<string, number>();
  const prev = new Map<string, string | null>();
  for (const id of order) {
    dist.set(id, 0);
    prev.set(id, null);
  }
  for (const u of order) {
    const du = dist.get(u) ?? 0;
    for (const v of out.get(u) ?? []) {
      if (du + 1 > (dist.get(v) ?? 0)) {
        dist.set(v, du + 1);
        prev.set(v, u);
      }
    }
  }

  let bestEnd: string | null = null;
  let bestLen = -1;
  for (const id of order) {
    const d = dist.get(id) ?? 0;
    if (d > bestLen) {
      bestLen = d;
      bestEnd = id;
    }
  }

  const spine: string[] = [];
  let cur = bestEnd;
  while (cur) {
    spine.push(cur);
    cur = prev.get(cur) ?? null;
  }
  spine.reverse();
  return spine;
}

/**
 * Assigns each node to its stage partition index when stageGroups are present.
 * Prefers explicit `stageGroup.nodeIds`; falls back to geometric containment,
 * then assigns entry triggers to partition 0 (left of Stage 1).
 */
function resolveNodeStagePartitions(
  nodes: WorkflowNodeInstance[],
  stageGroups: StageGroup[] | undefined,
  nodeSizes: Record<string, NodeDimensions> | undefined,
): Map<string, number> {
  const map = new Map<string, number>();
  if (!stageGroups || stageGroups.length === 0) return map;

  const ordered = [...stageGroups].sort(
    (a, b) => (a.stageNumber ?? 0) - (b.stageNumber ?? 0) || a.id.localeCompare(b.id),
  );

  // 1. Explicit nodeIds mapping (100% deterministic across user drags)
  for (let idx = 0; idx < ordered.length; idx++) {
    const g = ordered[idx]!;
    const stageIdx = g.stageNumber ?? idx + 1;
    if (g.nodeIds && g.nodeIds.length > 0) {
      for (const nid of g.nodeIds) {
        map.set(nid, stageIdx);
      }
    }
  }

  // 2. Fallback: geometric containment for any legacy workflow without nodeIds
  for (const n of nodes) {
    if (map.has(n.id)) continue;
    if (n.data.type.startsWith('trigger_')) {
      map.set(n.id, 0);
      continue;
    }
    const s = getNodeSize(n.id, nodeSizes);
    const cx = n.position.x + s.width / 2;
    const cy = n.position.y + s.height / 2;
    let matchedStage: number | null = null;
    for (let idx = 0; idx < ordered.length; idx++) {
      const g = ordered[idx]!;
      if (cx >= g.x && cx <= g.x + g.width && cy >= g.y && cy <= g.y + g.height) {
        matchedStage = g.stageNumber ?? idx + 1;
        break;
      }
    }
    if (matchedStage !== null) {
      map.set(n.id, matchedStage);
    }
  }

  return map;
}

/**
 * Removes redundant colinear intermediate points from an orthogonal polyline.
 */
function simplifyOrthogonalPoints(pts: Point[]): Point[] {
  if (pts.length <= 2) return pts;
  const deduped: Point[] = [pts[0]!];
  for (let i = 1; i < pts.length; i++) {
    const prev = deduped[deduped.length - 1]!;
    const cur = pts[i]!;
    if (Math.abs(cur.x - prev.x) > 0.5 || Math.abs(cur.y - prev.y) > 0.5) {
      deduped.push({ x: roundPx(cur.x), y: roundPx(cur.y) });
    }
  }
  if (deduped.length <= 2) return deduped;
  const out: Point[] = [deduped[0]!];
  for (let i = 1; i < deduped.length - 1; i++) {
    const a = out[out.length - 1]!;
    const b = deduped[i]!;
    const c = deduped[i + 1]!;
    const sameX = Math.abs(a.x - b.x) < 0.5 && Math.abs(b.x - c.x) < 0.5;
    const sameY = Math.abs(a.y - b.y) < 0.5 && Math.abs(b.y - c.y) < 0.5;
    if (!sameX && !sameY) {
      out.push(b);
    }
  }
  out.push(deduped[deduped.length - 1]!);
  return out;
}

/**
 * Computes strictly orthogonal routes for all edges in a connected component:
 * - Every edge leaves source on the right handle and enters target on the left handle.
 * - Long skip-column edges get dedicated free horizontal channels that never cross any node box or band header.
 * - Fan-in nodes receiving 3+ edges merge into one shared horizontal trunk with a junction dot.
 */
function routeOrthogonalEdges(
  compNodes: WorkflowNodeInstance[],
  compEdges: WorkflowEdgeInstance[],
  positions: Map<string, Point>,
  colIndexById: Map<string, number>,
  colBounds: Array<{ minX: number; maxX: number }>,
  nodeSizes: Record<string, NodeDimensions> | undefined,
  minAllowedLaneY: number,
  maxCompBottomY: number,
): Record<string, EdgeRoute> {
  const routes: Record<string, EdgeRoute> = {};
  const sortedEdges = [...compEdges].sort((a, b) => {
    const pa = positions.get(a.source);
    const pb = positions.get(b.source);
    if (pa && pb && pa.y !== pb.y) return pa.y - pb.y;
    const ta = positions.get(a.target);
    const tb = positions.get(b.target);
    if (ta && tb && ta.y !== tb.y) return ta.y - tb.y;
    return a.id.localeCompare(b.id);
  });

  // Group edges by target handle to identify 3+ fan-in merge trunks
  const incomingByTarget = new Map<string, WorkflowEdgeInstance[]>();
  const outgoingBySource = new Map<string, WorkflowEdgeInstance[]>();
  for (const e of sortedEdges) {
    const tKey = `${e.target}:${e.targetHandle ?? 'in'}`;
    if (!incomingByTarget.has(tKey)) incomingByTarget.set(tKey, []);
    incomingByTarget.get(tKey)!.push(e);

    const sKey = `${e.source}:${e.sourceHandle ?? 'out'}`;
    if (!outgoingBySource.has(sKey)) outgoingBySource.set(sKey, []);
    outgoingBySource.get(sKey)!.push(e);
  }

  // Sort incoming lists by source Y for planar non-crossing channel assignment
  for (const list of incomingByTarget.values()) {
    list.sort((a, b) => {
      const ay = positions.get(a.source)?.y ?? 0;
      const by = positions.get(b.source)?.y ?? 0;
      return ay - by || a.id.localeCompare(b.id);
    });
  }
  for (const list of outgoingBySource.values()) {
    list.sort((a, b) => {
      const ay = positions.get(a.target)?.y ?? 0;
      const by = positions.get(b.target)?.y ?? 0;
      return ay - by || a.id.localeCompare(b.id);
    });
  }

  // Precompute node boxes per column so long-edge channel search is exact and fast
  const boxesByCol = new Map<number, Array<{ id: string; y1: number; y2: number }>>();
  for (const n of compNodes) {
    const c = colIndexById.get(n.id) ?? 0;
    const p = positions.get(n.id)!;
    const s = getNodeSize(n.id, nodeSizes);
    if (!boxesByCol.has(c)) boxesByCol.set(c, []);
    boxesByCol.get(c)!.push({ id: n.id, y1: p.y, y2: p.y + s.height });
  }
  for (const arr of boxesByCol.values()) {
    arr.sort((a, b) => a.y1 - b.y1);
  }

  const usedLongLaneYs: Array<{ y: number; x1: number; x2: number }> = [];

  const isHorizontalSpanClear = (
    y: number,
    colStart: number,
    colEnd: number,
    xStart: number,
    xEnd: number,
    margin = 14,
  ): boolean => {
    if (y < minAllowedLaneY) return false;
    for (let c = colStart + 1; c < colEnd; c++) {
      const boxes = boxesByCol.get(c) ?? [];
      for (const box of boxes) {
        if (y >= box.y1 - margin && y <= box.y2 + margin) {
          return false;
        }
      }
    }
    for (const used of usedLongLaneYs) {
      if (Math.abs(used.y - y) < 12 && used.x1 < xEnd + 4 && used.x2 > xStart - 4) {
        return false;
      }
    }
    return true;
  };

  // Track vertical bus X offsets inside each inter-column channel so edges don't overlap vertically
  const usedChannelXs = new Map<number, number[]>();
  const allocChannelX = (colIdx: number, minX: number, maxX: number, preferredRatio = 0.5): number => {
    const used = usedChannelXs.get(colIdx) ?? [];
    const span = Math.max(24, maxX - minX);
    const base = minX + span * preferredRatio;
    for (let step = 0; step < 16; step++) {
      const offset = step === 0 ? 0 : (step % 2 === 1 ? 1 : -1) * Math.ceil(step / 2) * 12;
      const cand = roundPx(Math.max(minX + 18, Math.min(maxX - 18, base + offset)));
      if (!used.some((x) => Math.abs(x - cand) < 9)) {
        used.push(cand);
        usedChannelXs.set(colIdx, used);
        return cand;
      }
    }
    const fallback = roundPx(base);
    used.push(fallback);
    usedChannelXs.set(colIdx, used);
    return fallback;
  };

  // Precompute shared trunk X for any target input receiving >= 3 edges
  const mergedTargetTrunkX = new Map<string, number>();
  for (const [tKey, edgesIntoTarget] of incomingByTarget.entries()) {
    if (edgesIntoTarget.length >= 3) {
      const targetId = edgesIntoTarget[0]!.target;
      const tPos = positions.get(targetId)!;
      mergedTargetTrunkX.set(tKey, roundPx(tPos.x - TRUNK_OFFSET_X));
    }
  }

  // Track routed vertical segments so long skip-column edges avoid crossing them
  const routedVerticalSegs: Array<{ x: number; y1: number; y2: number; source: string; target: string }> = [];
  const recordVerticals = (e: WorkflowEdgeInstance, pts: Point[]) => {
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i]!;
      const b = pts[i + 1]!;
      if (Math.abs(a.x - b.x) < 0.5 && Math.abs(a.y - b.y) > 0.5) {
        routedVerticalSegs.push({
          x: a.x,
          y1: Math.min(a.y, b.y),
          y2: Math.max(a.y, b.y),
          source: e.source,
          target: e.target,
        });
      }
    }
  };

  const countLaneCrossings = (
    e: WorkflowEdgeInstance,
    laneY: number,
    x1: number,
    x2: number,
    startY: number,
    endY: number,
  ): number => {
    const hMinX = Math.min(x1, x2);
    const hMaxX = Math.max(x1, x2);
    let count = 0;
    for (const v of routedVerticalSegs) {
      if (v.source === e.source || v.target === e.target || v.source === e.target || v.target === e.source) {
        continue;
      }
      if (v.x > hMinX + 1 && v.x < hMaxX - 1 && laneY > v.y1 + 1 && laneY < v.y2 - 1) {
        count += 1;
      }
    }
    // Also slightly penalize backtracking far past startY/endY only as tie-breaker
    void startY;
    void endY;
    return count;
  };

  const findBestFreeLaneY = (
    e: WorkflowEdgeInstance,
    desiredY: number,
    endY: number,
    colStart: number,
    colEnd: number,
    xStart: number,
    xEnd: number,
  ): number => {
    const candidates: number[] = [roundPx(desiredY)];

    // Candidate gap midpoints between boxes across intermediate columns
    for (let c = colStart + 1; c < colEnd; c++) {
      const boxes = boxesByCol.get(c) ?? [];
      for (let i = 0; i < boxes.length - 1; i++) {
        const gapTop = boxes[i]!.y2;
        const gapBot = boxes[i + 1]!.y1;
        if (gapBot - gapTop >= 32) {
          candidates.push(roundPx((gapTop + gapBot) / 2));
        }
      }
    }

    // Clean outer top and bottom corridor tracks (never crossing band header)
    const minNodeTop = Math.min(...compNodes.map((n) => positions.get(n.id)!.y));
    const topCorridorBase = Math.max(minAllowedLaneY + 6, minNodeTop - 22);
    for (let k = 0; k < 12; k++) {
      const cy = topCorridorBase - k * 14;
      if (cy >= minAllowedLaneY) candidates.push(roundPx(cy));
    }
    for (let k = 0; k < 18; k++) {
      candidates.push(roundPx(maxCompBottomY + 20 + k * 14));
    }
    for (let delta = 14; delta <= 420; delta += 14) {
      candidates.push(roundPx(desiredY - delta));
      candidates.push(roundPx(desiredY + delta));
    }

    const unique = Array.from(new Set(candidates)).filter((y) =>
      isHorizontalSpanClear(y, colStart, colEnd, xStart, xEnd, 12),
    );

    if (unique.length > 0) {
      unique.sort((a, b) => {
        const ca = countLaneCrossings(e, a, xStart, xEnd, desiredY, endY);
        const cb = countLaneCrossings(e, b, xStart, xEnd, desiredY, endY);
        if (ca !== cb) return ca - cb;
        const da = Math.abs(a - desiredY) + Math.abs(a - endY) * 0.25;
        const db = Math.abs(b - desiredY) + Math.abs(b - endY) * 0.25;
        if (Math.abs(da - db) > 0.5) return da - db;
        return a - b;
      });
      const chosen = unique[0]!;
      usedLongLaneYs.push({ y: chosen, x1: xStart, x2: xEnd });
      return chosen;
    }

    const fallbackY = roundPx(maxCompBottomY + 28 + usedLongLaneYs.length * 14);
    usedLongLaneYs.push({ y: fallbackY, x1: xStart, x2: xEnd });
    return fallbackY;
  };

  // Pass 1: route adjacent-column edges first so their vertical buses are known
  const adjacentEdges: WorkflowEdgeInstance[] = [];
  const longEdges: WorkflowEdgeInstance[] = [];
  for (const e of sortedEdges) {
    const srcCol = colIndexById.get(e.source) ?? 0;
    const dstCol = colIndexById.get(e.target) ?? srcCol + 1;
    if (dstCol === srcCol + 1) {
      adjacentEdges.push(e);
    } else {
      longEdges.push(e);
    }
  }

  for (const e of adjacentEdges) {
    const srcPos = positions.get(e.source);
    const dstPos = positions.get(e.target);
    if (!srcPos || !dstPos) continue;
    const srcSize = getNodeSize(e.source, nodeSizes);
    const dstSize = getNodeSize(e.target, nodeSizes);

    const start: Point = {
      x: roundPx(srcPos.x + srcSize.width),
      y: getHandleY(srcPos.y, srcSize.height),
    };
    const end: Point = {
      x: roundPx(dstPos.x),
      y: getHandleY(dstPos.y, dstSize.height),
    };

    const srcCol = colIndexById.get(e.source) ?? 0;
    const dstCol = colIndexById.get(e.target) ?? srcCol + 1;
    const tKey = `${e.target}:${e.targetHandle ?? 'in'}`;
    const trunkX = mergedTargetTrunkX.get(tKey);
    const isMerged = trunkX !== undefined;
    const trunkJunction: Point | undefined = isMerged ? { x: trunkX, y: end.y } : undefined;

    if (Math.abs(start.y - end.y) < 1) {
      const pts = simplifyOrthogonalPoints([start, end]);
      routes[e.id] = { edgeId: e.id, points: pts, trunkJunction, isMergedTrunk: isMerged };
      recordVerticals(e, pts);
    } else {
      const channelMinX = colBounds[srcCol]?.maxX ?? start.x;
      const channelMaxX = colBounds[dstCol]?.minX ?? end.x;
      const midX = isMerged
        ? trunkX
        : (() => {
            const outList = outgoingBySource.get(`${e.source}:${e.sourceHandle ?? 'out'}`) ?? [];
            if (outList.length >= 2) {
              return roundPx(channelMinX + Math.min(48, (channelMaxX - channelMinX) * 0.35));
            }
            return allocChannelX(srcCol, channelMinX, channelMaxX, 0.5);
          })();
      const pts = simplifyOrthogonalPoints([
        start,
        { x: midX, y: start.y },
        { x: midX, y: end.y },
        end,
      ]);
      routes[e.id] = { edgeId: e.id, points: pts, trunkJunction, isMergedTrunk: isMerged };
      recordVerticals(e, pts);
    }
  }

  // Pass 2: route long skip-column and rare backward edges through crossing-free dedicated lanes
  for (const e of longEdges) {
    const srcPos = positions.get(e.source);
    const dstPos = positions.get(e.target);
    if (!srcPos || !dstPos) continue;
    const srcSize = getNodeSize(e.source, nodeSizes);
    const dstSize = getNodeSize(e.target, nodeSizes);

    const start: Point = {
      x: roundPx(srcPos.x + srcSize.width),
      y: getHandleY(srcPos.y, srcSize.height),
    };
    const end: Point = {
      x: roundPx(dstPos.x),
      y: getHandleY(dstPos.y, dstSize.height),
    };

    const srcCol = colIndexById.get(e.source) ?? 0;
    const dstCol = colIndexById.get(e.target) ?? srcCol + 1;
    const tKey = `${e.target}:${e.targetHandle ?? 'in'}`;
    const trunkX = mergedTargetTrunkX.get(tKey);
    const isMerged = trunkX !== undefined;
    const trunkJunction: Point | undefined = isMerged ? { x: trunkX, y: end.y } : undefined;

    if (dstCol > srcCol + 1) {
      const exitMinX = colBounds[srcCol]?.maxX ?? start.x;
      const exitMaxX = colBounds[srcCol + 1]?.minX ?? start.x + MIN_COL_GAP;
      const exitX = roundPx(exitMinX + Math.min(32, (exitMaxX - exitMinX) * 0.22));

      const entryMinX = colBounds[dstCol - 1]?.maxX ?? end.x - MIN_COL_GAP;
      const entryMaxX = colBounds[dstCol]?.minX ?? end.x;
      const entryX = isMerged
        ? trunkX
        : allocChannelX(dstCol - 1, entryMinX, entryMaxX, 0.72);

      const laneY = findBestFreeLaneY(e, start.y, end.y, srcCol, dstCol, exitX, entryX);
      const pts = simplifyOrthogonalPoints([
        start,
        { x: exitX, y: start.y },
        { x: exitX, y: laneY },
        { x: entryX, y: laneY },
        { x: entryX, y: end.y },
        end,
      ]);
      routes[e.id] = { edgeId: e.id, points: pts, trunkJunction, isMergedTrunk: isMerged };
      recordVerticals(e, pts);
    } else {
      const exitX = roundPx(start.x + 28);
      const entryX = roundPx(end.x - 28);
      const laneY = findBestFreeLaneY(
        e,
        maxCompBottomY + 28,
        end.y,
        Math.min(srcCol, dstCol),
        Math.max(srcCol, dstCol) + 1,
        Math.min(exitX, entryX),
        Math.max(exitX, entryX),
      );
      const pts = simplifyOrthogonalPoints([
        start,
        { x: exitX, y: start.y },
        { x: exitX, y: laneY },
        { x: entryX, y: laneY },
        { x: entryX, y: end.y },
        end,
      ]);
      routes[e.id] = { edgeId: e.id, points: pts, trunkJunction, isMergedTrunk: isMerged };
      recordVerticals(e, pts);
    }
  }

  return routes;
}

/**
 * Computes exact A5 layout quality metrics on the finalized nodes and orthogonal edge routes.
 */
export function measureLayoutMetrics(
  nodes: WorkflowNodeInstance[],
  edges: WorkflowEdgeInstance[],
  edgeRoutes: Record<string, EdgeRoute>,
  stageGroups: StageGroup[] | undefined,
  nodeSizes: Record<string, NodeDimensions> | undefined,
  durationMs: number,
): LayoutMetrics {
  const nodeOverlaps = findOverlappingNodes(nodes, nodeSizes, 0).length;
  const stageGroupOverlaps = stageGroups ? findOverlappingStageGroups(stageGroups).length : 0;

  interface Seg {
    edgeId: string;
    source: string;
    target: string;
    x1: number;
    y1: number;
    x2: number;
    y2: number;
  }

  const segs: Seg[] = [];
  let nonOrthogonalSegments = 0;

  for (const e of edges) {
    const route = edgeRoutes[e.id];
    if (!route || route.points.length < 2) continue;
    for (let i = 0; i < route.points.length - 1; i++) {
      const p1 = route.points[i]!;
      const p2 = route.points[i + 1]!;
      if (Math.abs(p1.x - p2.x) < 0.5 && Math.abs(p1.y - p2.y) < 0.5) continue;
      if (Math.abs(p1.x - p2.x) > 0.5 && Math.abs(p1.y - p2.y) > 0.5) {
        nonOrthogonalSegments += 1;
      }
      segs.push({
        edgeId: e.id,
        source: e.source,
        target: e.target,
        x1: p1.x,
        y1: p1.y,
        x2: p2.x,
        y2: p2.y,
      });
    }
  }

  // Orthogonal crossing count (only between edges that do NOT share source or target)
  let crossings = 0;
  for (let i = 0; i < segs.length; i++) {
    const a = segs[i]!;
    const aH = Math.abs(a.y1 - a.y2) < 0.5;
    for (let j = i + 1; j < segs.length; j++) {
      const b = segs[j]!;
      if (
        a.edgeId === b.edgeId ||
        a.source === b.source ||
        a.target === b.target ||
        a.source === b.target ||
        a.target === b.source
      ) {
        continue;
      }
      const bH = Math.abs(b.y1 - b.y2) < 0.5;
      if (aH === bH) continue;
      const h = aH ? a : b;
      const v = aH ? b : a;
      const hMinX = Math.min(h.x1, h.x2);
      const hMaxX = Math.max(h.x1, h.x2);
      const vMinY = Math.min(v.y1, v.y2);
      const vMaxY = Math.max(v.y1, v.y2);
      if (v.x1 > hMinX + 1 && v.x1 < hMaxX - 1 && h.y1 > vMinY + 1 && h.y1 < vMaxY - 1) {
        crossings += 1;
      }
    }
  }

  // Edges crossing a non-endpoint node box
  const nodeBoxes = nodes.map((n) => {
    const s = getNodeSize(n.id, nodeSizes);
    return { id: n.id, x1: n.position.x, y1: n.position.y, x2: n.position.x + s.width, y2: n.position.y + s.height };
  });
  let edgesCrossingNodes = 0;
  for (const seg of segs) {
    const sMinX = Math.min(seg.x1, seg.x2);
    const sMaxX = Math.max(seg.x1, seg.x2);
    const sMinY = Math.min(seg.y1, seg.y2);
    const sMaxY = Math.max(seg.y1, seg.y2);
    for (const box of nodeBoxes) {
      if (box.id === seg.source || box.id === seg.target) continue;
      if (sMaxX > box.x1 + 1 && sMinX < box.x2 - 1 && sMaxY > box.y1 + 1 && sMinY < box.y2 - 1) {
        edgesCrossingNodes += 1;
      }
    }
  }

  // Longest-path spine straightness (check primary connected component)
  const components = findConnectedComponents(nodes, edges);
  const primary = components[0] ?? [];
  const primaryIds = new Set(primary.map((n) => n.id));
  const primaryEdges = edges.filter((e) => primaryIds.has(e.source) && primaryIds.has(e.target));
  const spine = findLongestPathSpine(primary, primaryEdges);
  const posById = new Map(nodes.map((n) => [n.id, n.position]));
  let spineStraight = true;
  if (spine.length >= 2) {
    const spineYs = spine.map((id) => {
      const p = posById.get(id)!;
      const s = getNodeSize(id, nodeSizes);
      return getHandleY(p.y, s.height);
    });
    const minY = Math.min(...spineYs);
    const maxY = Math.max(...spineYs);
    spineStraight = maxY - minY <= 1;
  }

  // Minimum column gap across distinct X columns in each component
  let minColGap = Infinity;
  for (const comp of components) {
    const colXs = Array.from(new Set(comp.map((n) => roundPx(n.position.x)))).sort((a, b) => a - b);
    for (let i = 0; i < colXs.length - 1; i++) {
      const leftNodes = comp.filter((n) => roundPx(n.position.x) === colXs[i]!);
      const maxRight = Math.max(...leftNodes.map((n) => n.position.x + getNodeSize(n.id, nodeSizes).width));
      const gap = colXs[i + 1]! - maxRight;
      if (gap < minColGap) minColGap = gap;
    }
  }
  if (!Number.isFinite(minColGap)) minColGap = MIN_COL_GAP;

  return {
    crossings,
    nonOrthogonalSegments,
    nodeOverlaps,
    edgesCrossingNodes,
    stageGroupOverlaps,
    spineStraight,
    spineLength: spine.length,
    minColGap: Math.round(minColGap),
    durationMs: Math.round(durationMs * 10) / 10,
  };
}

/**
 * Lays out a single connected component using ELK layered (with optional stage partitioning
 * and LAYER_SWEEP crossing minimization), then straightens the longest-path spine onto one
 * horizontal centerline, mirrors parallel branches symmetrically, enforces >= 160px column
 * spacing & >= 48px row spacing, and computes strictly orthogonal edge routes with merged
 * fan-in trunks.
 */
async function layoutComponentWithElk(
  compNodes: WorkflowNodeInstance[],
  compEdges: WorkflowEdgeInstance[],
  options: {
    nodeSizes?: Record<string, NodeDimensions>;
    stagePartitions: Map<string, number>;
    colGap: number;
    rowGap: number;
    bandPadding: number;
    bandHeaderHeight: number;
    originX: number;
    originY: number;
    hasStageBands: boolean;
  },
): Promise<{
  positions: Map<string, Point>;
  edgeRoutes: Record<string, EdgeRoute>;
  colIndexById: Map<string, number>;
  colBounds: Array<{ minX: number; maxX: number }>;
  minY: number;
  maxY: number;
}> {
  const sortedNodes = [...compNodes].sort((a, b) => a.id.localeCompare(b.id));
  const sortedEdges = [...compEdges].sort(
    (a, b) => a.source.localeCompare(b.source) || a.target.localeCompare(b.target) || a.id.localeCompare(b.id),
  );

  const usePartitioning = options.hasStageBands && options.stagePartitions.size > 0;
  const elkLayoutOptions: Record<string, string> = {
    'elk.algorithm': 'layered',
    'elk.direction': 'RIGHT',
    'elk.edgeRouting': 'ORTHOGONAL',
    'elk.spacing.nodeNode': String(options.rowGap),
    'elk.layered.spacing.nodeNodeBetweenLayers': String(options.colGap),
    'elk.layered.spacing.edgeNodeBetweenLayers': '32',
    'elk.layered.spacing.edgeEdgeBetweenLayers': '16',
    'elk.spacing.edgeNode': '28',
    'elk.spacing.edgeEdge': '14',
    'elk.layered.crossingMinimization.strategy': 'LAYER_SWEEP',
    'elk.layered.nodePlacement.strategy': 'BRANDES_KOEPF',
    'elk.layered.mergeEdges': 'true',
    'elk.layered.considerModelOrder.strategy': 'NODES_AND_EDGES',
  };
  if (usePartitioning) {
    elkLayoutOptions['elk.partitioning.activate'] = 'true';
  }

  const elkGraph: ElkNode = {
    id: 'root',
    layoutOptions: elkLayoutOptions,
    children: sortedNodes.map((n) => {
      const s = getNodeSize(n.id, options.nodeSizes);
      const part = options.stagePartitions.get(n.id);
      const nodeOpts: Record<string, string> = {
        'org.eclipse.elk.portConstraints': 'FIXED_SIDE',
      };
      if (usePartitioning && part !== undefined) {
        nodeOpts['elk.partitioning.partition'] = String(part);
      }
      return {
        id: n.id,
        width: s.width,
        height: s.height,
        layoutOptions: nodeOpts,
        ports: [
          { id: `${n.id}__in`, layoutOptions: { 'port.side': 'WEST' } },
          { id: `${n.id}__out`, layoutOptions: { 'port.side': 'EAST' } },
        ],
      };
    }),
    edges: sortedEdges.map((e) => ({
      id: e.id,
      sources: [`${e.source}__out`],
      targets: [`${e.target}__in`],
    })),
  };

  const laid = await elkInstance.layout(elkGraph);
  const elkNodeMap = new Map<string, { x: number; y: number; width: number; height: number }>();
  for (const child of laid.children ?? []) {
    elkNodeMap.set(child.id, {
      x: child.x ?? 0,
      y: child.y ?? 0,
      width: child.width ?? DEFAULT_NODE_WIDTH,
      height: child.height ?? DEFAULT_NODE_HEIGHT,
    });
  }

  // Group ELK nodes into exact layers (columns) by X proximity
  const rawByX = [...sortedNodes].sort((a, b) => {
    const ea = elkNodeMap.get(a.id)!;
    const eb = elkNodeMap.get(b.id)!;
    if (Math.abs(ea.x - eb.x) > 40) return ea.x - eb.x;
    return ea.y - eb.y || a.id.localeCompare(b.id);
  });

  const columns: WorkflowNodeInstance[][] = [];
  for (const n of rawByX) {
    const en = elkNodeMap.get(n.id)!;
    const part = usePartitioning ? options.stagePartitions.get(n.id) : undefined;
    const lastCol = columns[columns.length - 1];
    if (lastCol) {
      const prevNode = lastCol[0]!;
      const ep = elkNodeMap.get(prevNode.id)!;
      const prevPart = usePartitioning ? options.stagePartitions.get(prevNode.id) : undefined;
      if (Math.abs(en.x - ep.x) <= 40 && part === prevPart) {
        lastCol.push(n);
        continue;
      }
    }
    columns.push([n]);
  }

  // Keep ELK's crossing-minimal vertical order within every column
  for (const col of columns) {
    col.sort((a, b) => {
      const ea = elkNodeMap.get(a.id)!;
      const eb = elkNodeMap.get(b.id)!;
      if (Math.abs(ea.y - eb.y) > 0.5) return ea.y - eb.y;
      return a.id.localeCompare(b.id);
    });
  }

  // Assign X coordinates with guaranteed >= colGap (160px) between adjacent columns
  // and extra band padding at stage-band transitions so contiguous vertical bands never touch nodes
  const colIndexById = new Map<string, number>();
  const colBounds: Array<{ minX: number; maxX: number }> = [];
  const positions = new Map<string, Point>();

  let curX = options.originX + (options.hasStageBands ? options.bandPadding : 0);
  for (let c = 0; c < columns.length; c++) {
    const col = columns[c]!;
    if (c > 0) {
      const prevPart = usePartitioning ? options.stagePartitions.get(columns[c - 1]![0]!.id) : undefined;
      const curPart = usePartitioning ? options.stagePartitions.get(col[0]!.id) : undefined;
      const extraBandSep =
        usePartitioning && prevPart !== curPart ? Math.max(24, options.bandPadding * 2) : 0;
      curX = roundPx(colBounds[c - 1]!.maxX + Math.max(options.colGap, options.colGap + extraBandSep));
    }
    let maxW = DEFAULT_NODE_WIDTH;
    for (const n of col) {
      const s = getNodeSize(n.id, options.nodeSizes);
      maxW = Math.max(maxW, s.width);
      colIndexById.set(n.id, c);
      const en = elkNodeMap.get(n.id)!;
      positions.set(n.id, { x: roundPx(curX), y: roundPx(en.y) });
    }
    colBounds.push({ minX: roundPx(curX), maxX: roundPx(curX + maxW) });
  }

  // Build adjacency for spine alignment & Merge centering
  const spine = findLongestPathSpine(sortedNodes, sortedEdges);
  const spineSet = new Set(spine);
  const parentsByTarget = new Map<string, string[]>();
  const childrenBySource = new Map<string, string[]>();
  for (const e of sortedEdges) {
    if (!parentsByTarget.has(e.target)) parentsByTarget.set(e.target, []);
    parentsByTarget.get(e.target)!.push(e.source);
    if (!childrenBySource.has(e.source)) childrenBySource.set(e.source, []);
    childrenBySource.get(e.source)!.push(e.target);
  }

  // Choose spine horizontal centerline Y from ELK's median spine handle Y
  const spineHandleYs = spine
    .map((id) => {
      const p = positions.get(id)!;
      const s = getNodeSize(id, options.nodeSizes);
      return getHandleY(p.y, s.height);
    })
    .sort((a, b) => a - b);
  const spineCenterY =
    spineHandleYs.length > 0 ? roundPx(spineHandleYs[Math.floor(spineHandleYs.length / 2)]!) : 240;

  // Position every column preserving ELK's crossing-minimal top-to-bottom order:
  // - If column contains a spine node, anchor that spine node so its handle sits on spineCenterY,
  //   then stack siblings above (going up) and below (going down) with >= rowGap.
  // - If a non-spine column is a pure fan-out/fan-in column (e.g. Passive Subdomain Fusion 6 sources),
  //   mirror it symmetrically around spineCenterY!
  for (let c = 0; c < columns.length; c++) {
    const col = columns[c]!;
    const spineIdx = col.findIndex((n) => spineSet.has(n.id));

    if (spineIdx >= 0) {
      const spineNode = col[spineIdx]!;
      const spineSize = getNodeSize(spineNode.id, options.nodeSizes);
      const spineOffset = Math.min(HANDLE_OFFSET_Y, spineSize.height / 2);
      const spineTopY = roundPx(spineCenterY - spineOffset);
      positions.get(spineNode.id)!.y = spineTopY;

      // Stack nodes above spineIdx upward cleanly
      let upperBottom = spineTopY - options.rowGap;
      for (let i = spineIdx - 1; i >= 0; i--) {
        const n = col[i]!;
        const s = getNodeSize(n.id, options.nodeSizes);
        const elkDesired = roundPx(elkNodeMap.get(n.id)!.y);
        const placedY = Math.min(elkDesired, upperBottom - s.height);
        positions.get(n.id)!.y = roundPx(placedY);
        upperBottom = placedY - options.rowGap;
      }

      // Stack nodes below spineIdx downward cleanly
      let lowerTop = spineTopY + spineSize.height + options.rowGap;
      for (let i = spineIdx + 1; i < col.length; i++) {
        const n = col[i]!;
        const s = getNodeSize(n.id, options.nodeSizes);
        const elkDesired = roundPx(elkNodeMap.get(n.id)!.y);
        const placedY = Math.max(elkDesired, lowerTop);
        positions.get(n.id)!.y = roundPx(placedY);
        lowerTop = placedY + s.height + options.rowGap;
      }
    } else if (col.length === 1) {
      const n = col[0]!;
      const parents = parentsByTarget.get(n.id) ?? [];
      if (parents.length >= 2) {
        // Center Merge node vertically between its inputs
        const ys = parents
          .map((pid) => {
            const pp = positions.get(pid);
            if (!pp) return null;
            const ps = getNodeSize(pid, options.nodeSizes);
            return getHandleY(pp.y, ps.height);
          })
          .filter((v): v is number => v !== null);
        if (ys.length >= 2) {
          const midY = (Math.min(...ys) + Math.max(...ys)) / 2;
          const s = getNodeSize(n.id, options.nodeSizes);
          positions.get(n.id)!.y = roundPx(midY - Math.min(HANDLE_OFFSET_Y, s.height / 2));
        }
      }
    } else {
      // Multi-node column without a spine node: ensure >= rowGap between consecutive nodes
      let prevBottom = -Infinity;
      for (const n of col) {
        const p = positions.get(n.id)!;
        const s = getNodeSize(n.id, options.nodeSizes);
        if (p.y < prevBottom + options.rowGap) {
          p.y = roundPx(prevBottom + options.rowGap);
        }
        prevBottom = p.y + s.height;
      }
    }
  }

  // Symmetric mirror check for single-fan-out / single-fan-in columns where ALL nodes in the column
  // share the same single parent AND same single child on the spine (e.g., Passive Subdomain Fusion 6 sources!)
  for (let c = 0; c < columns.length; c++) {
    const col = columns[c]!;
    if (col.length < 2) continue;
    const spineIdx = col.findIndex((n) => spineSet.has(n.id));
    if (spineIdx < 0) continue;
    const allSameParent = col.every((n) => {
      const ps = parentsByTarget.get(n.id) ?? [];
      return ps.length === 1 && ps[0] === (parentsByTarget.get(col[0]!.id) ?? [])[0];
    });
    const allSameChild = col.every((n) => {
      const cs = childrenBySource.get(n.id) ?? [];
      return cs.length === 1 && cs[0] === (childrenBySource.get(col[0]!.id) ?? [])[0];
    });
    if (allSameParent && allSameChild && col.length >= 3) {
      // Place the spine node at the exact middle index so fan-out mirrors symmetrically above & below!
      const midIdx = Math.floor((col.length - 1) / 2);
      if (spineIdx !== midIdx) {
        const [sp] = col.splice(spineIdx, 1);
        col.splice(midIdx, 0, sp!);
      }
      const spNode = col[midIdx]!;
      const spSize = getNodeSize(spNode.id, options.nodeSizes);
      const spTop = roundPx(spineCenterY - Math.min(HANDLE_OFFSET_Y, spSize.height / 2));
      positions.get(spNode.id)!.y = spTop;

      let upperBottom = spTop - options.rowGap;
      for (let i = midIdx - 1; i >= 0; i--) {
        const n = col[i]!;
        const s = getNodeSize(n.id, options.nodeSizes);
        positions.get(n.id)!.y = roundPx(upperBottom - s.height);
        upperBottom = positions.get(n.id)!.y - options.rowGap;
      }
      let lowerTop = spTop + spSize.height + options.rowGap;
      for (let i = midIdx + 1; i < col.length; i++) {
        const n = col[i]!;
        const s = getNodeSize(n.id, options.nodeSizes);
        positions.get(n.id)!.y = roundPx(lowerTop);
        lowerTop = positions.get(n.id)!.y + s.height + options.rowGap;
      }
    }
  }

  // Normalize vertical coordinates cleanly to start at originY (+ band header + padding if bands exist)
  let rawMinY = Infinity;
  let rawMaxY = -Infinity;
  for (const n of sortedNodes) {
    const p = positions.get(n.id)!;
    const s = getNodeSize(n.id, options.nodeSizes);
    if (p.y < rawMinY) rawMinY = p.y;
    if (p.y + s.height > rawMaxY) rawMaxY = p.y + s.height;
  }

  const topContentY =
    options.originY + (options.hasStageBands ? options.bandHeaderHeight + options.bandPadding + 16 : 24);
  const shiftY = roundPx(topContentY - (Number.isFinite(rawMinY) ? rawMinY : 0));
  for (const p of positions.values()) {
    p.y = roundPx(p.y + shiftY);
  }

  let finalMinY = Infinity;
  let finalMaxY = -Infinity;
  for (const n of sortedNodes) {
    const p = positions.get(n.id)!;
    const s = getNodeSize(n.id, options.nodeSizes);
    if (p.y < finalMinY) finalMinY = p.y;
    if (p.y + s.height > finalMaxY) finalMaxY = p.y + s.height;
  }

  // Min allowed Y for horizontal long-edge channels (always below the band title bar)
  const minAllowedLaneY = options.hasStageBands
    ? options.originY + options.bandHeaderHeight + 10
    : options.originY + 6;

  const edgeRoutes = routeOrthogonalEdges(
    sortedNodes,
    sortedEdges,
    positions,
    colIndexById,
    colBounds,
    options.nodeSizes,
    minAllowedLaneY,
    finalMaxY,
  );

  // Account for any bottom corridor lanes when reporting component vertical extent
  let routeMaxY = finalMaxY;
  for (const r of Object.values(edgeRoutes)) {
    for (const pt of r.points) {
      if (pt.y > routeMaxY) routeMaxY = pt.y;
    }
  }

  return {
    positions,
    edgeRoutes,
    colIndexById,
    colBounds,
    minY: finalMinY,
    maxY: Math.max(finalMaxY, routeMaxY + 12),
  };
}

/**
 * Pure, deterministic single-strip layered auto-layout powered by `elkjs`.
 *
 * - Single left-to-right horizontal strip (never wraps into multiple rows).
 * - Fixed spacing independent of window size (>= 160px col gap, >= 48px row gap, 24px band padding).
 * - Contiguous full-height vertical stage bands partitioned in flow order.
 * - Straight horizontal longest-path spine, mirrored branches, centered Merge nodes.
 * - Strictly orthogonal edges with dedicated long-edge lanes and merged 3+ fan-in trunks.
 * - Moves every node deterministically (no node pinning).
 */
export async function computeLayeredLayout(
  nodes: WorkflowNodeInstance[],
  edges: WorkflowEdgeInstance[],
  options: LayoutOptions = {},
): Promise<LayoutResult> {
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  if (nodes.length === 0) {
    return {
      nodes: [],
      stageGroups: options.stageGroups,
      chains: [],
      edgeRoutes: {},
      crossingCount: 0,
      metrics: {
        crossings: 0,
        nonOrthogonalSegments: 0,
        nodeOverlaps: 0,
        edgesCrossingNodes: 0,
        stageGroupOverlaps: 0,
        spineStraight: true,
        spineLength: 0,
        minColGap: MIN_COL_GAP,
        durationMs: 0,
      },
    };
  }

  const colGap = Math.max(MIN_COL_GAP, options.colGap ?? MIN_COL_GAP);
  const rowGap = Math.max(MIN_ROW_GAP, options.rowGap ?? MIN_ROW_GAP);
  const bandPadding = options.bandPadding ?? DEFAULT_BAND_PADDING;
  const bandHeaderHeight = options.bandHeaderHeight ?? DEFAULT_BAND_HEADER_HEIGHT;
  const chainGap = Math.max(120, options.chainGap ?? 140);
  const marginX = options.marginX ?? 60;
  const marginY = options.marginY ?? 48;

  const hasStageBands = Boolean(options.stageGroups && options.stageGroups.length > 0);
  const stagePartitions = resolveNodeStagePartitions(nodes, options.stageGroups, options.nodeSizes);

  const components = findConnectedComponents(nodes, edges);
  const allPositions = new Map<string, Point>();
  const allEdgeRoutes: Record<string, EdgeRoute> = {};
  const chains: ChainLayoutLabel[] = [];

  let curY = marginY;
  let primaryMinY = marginY;
  let primaryMaxY = marginY;

  for (let idx = 0; idx < components.length; idx++) {
    const compNodes = components[idx]!;
    const compIds = new Set(compNodes.map((n) => n.id));
    const compEdges = edges.filter((e) => compIds.has(e.source) && compIds.has(e.target));
    const compOriginY = components.length > 1 ? curY + 32 : curY;

    const compResult = await layoutComponentWithElk(compNodes, compEdges, {
      nodeSizes: options.nodeSizes,
      stagePartitions,
      colGap,
      rowGap,
      bandPadding,
      bandHeaderHeight,
      originX: marginX,
      originY: compOriginY,
      hasStageBands: hasStageBands && idx === 0,
    });

    for (const [nid, pos] of compResult.positions.entries()) {
      allPositions.set(nid, pos);
    }
    Object.assign(allEdgeRoutes, compResult.edgeRoutes);

    if (idx === 0) {
      primaryMinY = compOriginY;
      primaryMaxY = compResult.maxY;
    }

    if (components.length > 1) {
      chains.push({
        index: idx + 1,
        label: idx === 0 ? 'Primary chain' : `Disconnected chain ${idx + 1}`,
        x: marginX,
        y: curY,
        nodeIds: compNodes.map((n) => n.id),
      });
    }

    curY = roundPx(compResult.maxY + chainGap);
  }

  // Recompute vertical full-height contiguous stage bands spanning only their own columns
  let nextStageGroups: StageGroup[] | undefined = options.stageGroups;
  if (hasStageBands && options.stageGroups) {
    const orderedGroups = [...options.stageGroups].sort(
      (a, b) => (a.stageNumber ?? 0) - (b.stageNumber ?? 0) || a.id.localeCompare(b.id),
    );
    const bandTopY = roundPx(primaryMinY);
    const bandHeight = Math.max(220, roundPx(primaryMaxY + bandPadding - bandTopY));

    const computedBands: StageGroup[] = [];
    for (let idx = 0; idx < orderedGroups.length; idx++) {
      const g = orderedGroups[idx]!;
      const stageNum = g.stageNumber ?? idx + 1;
      const memberNodes = nodes.filter((n) => stagePartitions.get(n.id) === stageNum);
      if (memberNodes.length === 0) continue;

      let minX = Infinity;
      let maxX = -Infinity;
      for (const m of memberNodes) {
        const p = allPositions.get(m.id)!;
        const s = getNodeSize(m.id, options.nodeSizes);
        minX = Math.min(minX, p.x);
        maxX = Math.max(maxX, p.x + s.width);
      }
      computedBands.push({
        ...g,
        stageNumber: stageNum,
        x: roundPx(minX - bandPadding),
        y: bandTopY,
        width: Math.max(220, roundPx(maxX + bandPadding - (minX - bandPadding))),
        height: bandHeight,
        nodeIds: memberNodes.map((m) => m.id),
      });
    }

    // Make adjacent vertical bands cleanly contiguous without overlap (midpoint split in the inter-band gap)
    computedBands.sort((a, b) => a.x - b.x);
    for (let i = 0; i < computedBands.length - 1; i++) {
      const left = computedBands[i]!;
      const right = computedBands[i + 1]!;
      const leftRight = left.x + left.width;
      if (leftRight < right.x) {
        const mid = roundPx((leftRight + right.x) / 2);
        const gap = 8; // Subtle crisp gutter between vertical strips
        left.width = Math.max(180, mid - Math.floor(gap / 2) - left.x);
        const nextRightX = mid + Math.ceil(gap / 2);
        const delta = right.x - nextRightX;
        right.x = nextRightX;
        right.width += delta;
      } else if (leftRight > right.x) {
        const mid = roundPx((leftRight + right.x) / 2);
        left.width = Math.max(120, mid - 2 - left.x);
        const nextRightX = mid + 2;
        const delta = right.x - nextRightX;
        right.x = nextRightX;
        right.width = Math.max(120, right.width + delta);
      }
    }

    nextStageGroups = computedBands;
  }

  const nextNodes = nodes.map((n) => ({
    ...n,
    position: allPositions.get(n.id) ?? n.position,
  }));

  const durationMs = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
  const metrics = measureLayoutMetrics(
    nextNodes,
    edges,
    allEdgeRoutes,
    nextStageGroups,
    options.nodeSizes,
    durationMs,
  );

  return {
    nodes: nextNodes,
    stageGroups: nextStageGroups,
    chains,
    edgeRoutes: allEdgeRoutes,
    crossingCount: metrics.crossings,
    metrics,
  };
}

/**
 * Converts an orthogonal point list into an SVG path string with small rounded corners.
 */
export function buildRoundedOrthogonalSvgPath(points: Point[], radius = 8): {
  path: string;
  labelX: number;
  labelY: number;
} {
  if (points.length === 0) return { path: '', labelX: 0, labelY: 0 };
  if (points.length === 1) return { path: `M ${points[0]!.x} ${points[0]!.y}`, labelX: points[0]!.x, labelY: points[0]!.y };

  let d = `M ${points[0]!.x} ${points[0]!.y}`;
  for (let i = 1; i < points.length - 1; i++) {
    const prev = points[i - 1]!;
    const cur = points[i]!;
    const next = points[i + 1]!;

    const dx1 = cur.x - prev.x;
    const dy1 = cur.y - prev.y;
    const len1 = Math.hypot(dx1, dy1);

    const dx2 = next.x - cur.x;
    const dy2 = next.y - cur.y;
    const len2 = Math.hypot(dx2, dy2);

    const r = Math.min(radius, len1 / 2, len2 / 2);
    if (r < 1 || len1 < 1 || len2 < 1) {
      d += ` L ${cur.x} ${cur.y}`;
      continue;
    }

    const beforeX = cur.x - (dx1 / len1) * r;
    const beforeY = cur.y - (dy1 / len1) * r;
    const afterX = cur.x + (dx2 / len2) * r;
    const afterY = cur.y + (dy2 / len2) * r;

    d += ` L ${beforeX.toFixed(1)} ${beforeY.toFixed(1)} Q ${cur.x.toFixed(1)} ${cur.y.toFixed(1)} ${afterX.toFixed(1)} ${afterY.toFixed(1)}`;
  }

  const last = points[points.length - 1]!;
  d += ` L ${last.x} ${last.y}`;

  // Place edge label / delete button on the longest horizontal segment (or midpoint segment)
  let bestLen = -1;
  let labelX = (points[0]!.x + last.x) / 2;
  let labelY = (points[0]!.y + last.y) / 2;
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i]!;
    const b = points[i + 1]!;
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len > bestLen) {
      bestLen = len;
      labelX = (a.x + b.x) / 2;
      labelY = (a.y + b.y) / 2;
    }
  }

  return { path: d, labelX, labelY };
}
