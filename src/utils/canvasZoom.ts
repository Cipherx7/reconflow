/**
 * Pure canvas zoom, smooth wheel interpolation, and viewport centering helpers.
 * Decoupled from React Flow UI components so zoom math can be deterministically unit-tested.
 */

export const DEFAULT_CANVAS_ZOOM = 0.8;
export const CANVAS_MIN_ZOOM = 0.15;
export const CANVAS_MAX_ZOOM = 2;

export interface ViewportRect {
  x: number;
  y: number;
  zoom: number;
}

export interface NodeBoxLike {
  position: { x: number; y: number };
  measured?: { width?: number; height?: number };
}

export function clampZoom(zoom: number, min = CANVAS_MIN_ZOOM, max = CANVAS_MAX_ZOOM): number {
  if (!Number.isFinite(zoom)) return DEFAULT_CANVAS_ZOOM;
  return Math.min(max, Math.max(min, zoom));
}

/**
 * Converts a raw WheelEvent delta into a gentle, smooth logarithmic scale multiplier.
 * - Discrete mouse wheel ticks (~100-120px) zoom ~9% per notch instead of abrupt 20-25% jumps.
 * - High-precision trackpads & pinch gestures zoom proportionally and smoothly.
 * - Clamped per event so rapid wheel flicks never teleport across the whole canvas.
 */
export function normalizeWheelZoomFactor(
  deltaY: number,
  deltaMode = 0,
  ctrlKey = false,
): number {
  if (!Number.isFinite(deltaY) || deltaY === 0) return 1;

  // Normalize line/page wheel modes into approximate pixel deltas
  let pixels = deltaY;
  if (deltaMode === 1) {
    pixels = deltaY * 32;
  } else if (deltaMode === 2) {
    pixels = deltaY * 240;
  }

  // Clamp extreme single-event spikes for consistent smooth feel
  const clampedPixels = Math.max(-160, Math.min(160, pixels));

  // Trackpad pinch sets ctrlKey=true with smaller raw deltas (~2-20px)
  const sensitivity = ctrlKey ? 0.0045 : 0.00085;
  const exponent = -clampedPixels * sensitivity;
  return Math.exp(exponent);
}

/**
 * Computes the exact viewport `{ x, y, zoom }` that keeps the world coordinate
 * directly under `(cursorX, cursorY)` (container-relative CSS px) stationary when
 * zooming from `current.zoom` to `nextZoom`.
 */
export function computeZoomAroundPoint(
  current: ViewportRect,
  nextZoomRaw: number,
  cursorX: number,
  cursorY: number,
): ViewportRect {
  const nextZoom = clampZoom(nextZoomRaw);
  const safeCurrentZoom = current.zoom > 0 ? current.zoom : DEFAULT_CANVAS_ZOOM;
  const worldX = (cursorX - current.x) / safeCurrentZoom;
  const worldY = (cursorY - current.y) / safeCurrentZoom;

  return {
    x: cursorX - worldX * nextZoom,
    y: cursorY - worldY * nextZoom,
    zoom: nextZoom,
  };
}

/**
 * Frame-rate-independent exponential smoothing step toward `targetZoom`.
 * Returns `done: true` once within sub-pixel epsilon so the rAF loop terminates cleanly.
 */
export function stepExponentialZoom(
  currentZoom: number,
  targetZoom: number,
  dtMs: number,
  timeConstantMs = 68,
): { zoom: number; done: boolean } {
  const diff = targetZoom - currentZoom;
  if (Math.abs(diff) < 0.0008) {
    return { zoom: targetZoom, done: true };
  }
  const safeDt = Math.max(1, Math.min(64, Number.isFinite(dtMs) ? dtMs : 16));
  const alpha = 1 - Math.exp(-safeDt / Math.max(1, timeConstantMs));
  const next = currentZoom + diff * alpha;
  if (Math.abs(targetZoom - next) < 0.0008) {
    return { zoom: targetZoom, done: true };
  }
  return { zoom: next, done: false };
}

/**
 * Computes a clean centered viewport for `nodes` at an explicit `zoom` level
 * WITHOUT altering `zoom`.
 * - If the graph fits inside the available container width at `zoom`, centers horizontally.
 * - If the graph is wider than the viewport at `zoom`, left-aligns the starting nodes with
 *   clean breathing room so triggers/targets are immediately visible at `zoom`.
 */
export function computeCenteredViewportAtZoom(
  nodes: NodeBoxLike[],
  containerWidth: number,
  containerHeight: number,
  zoom: number,
  options?: { leftOffset?: number; rightOffset?: number; padding?: number },
): ViewportRect {
  const safeZoom = clampZoom(zoom);
  const leftOffset = options?.leftOffset ?? 0;
  const rightOffset = options?.rightOffset ?? 0;
  const padding = options?.padding ?? 48;

  if (!nodes.length || containerWidth <= 0 || containerHeight <= 0) {
    return { x: leftOffset + 60, y: 60, zoom: safeZoom };
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const n of nodes) {
    const w = n.measured?.width ?? 224;
    const h = n.measured?.height ?? 92;
    minX = Math.min(minX, n.position.x);
    minY = Math.min(minY, n.position.y);
    maxX = Math.max(maxX, n.position.x + w);
    maxY = Math.max(maxY, n.position.y + h);
  }

  const graphW = Math.max(1, maxX - minX);
  const graphH = Math.max(1, maxY - minY);
  const availW = Math.max(240, containerWidth - leftOffset - rightOffset);
  const availH = Math.max(180, containerHeight);

  const scaledW = graphW * safeZoom;
  const scaledH = graphH * safeZoom;

  const x =
    scaledW + padding * 2 <= availW
      ? leftOffset + (availW - scaledW) / 2 - minX * safeZoom
      : leftOffset + padding - minX * safeZoom;

  const y =
    scaledH + padding * 2 <= availH
      ? (availH - scaledH) / 2 - minY * safeZoom
      : padding - minY * safeZoom;

  return {
    x: Number(x.toFixed(2)),
    y: Number(y.toFixed(2)),
    zoom: safeZoom,
  };
}
