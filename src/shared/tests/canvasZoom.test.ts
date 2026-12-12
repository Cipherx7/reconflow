import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CANVAS_MAX_ZOOM,
  CANVAS_MIN_ZOOM,
  DEFAULT_CANVAS_ZOOM,
  computeCenteredViewportAtZoom,
  computeZoomAroundPoint,
  normalizeWheelZoomFactor,
  stepExponentialZoom,
} from '../../utils/canvasZoom';
import { DETAILED_NODE_MIN_ZOOM, isCompactNodeZoom } from '../../utils/compactNodeSizing';

test('default canvas zoom is 80% and detailed nodes remain visible down to 50%', () => {
  assert.equal(DEFAULT_CANVAS_ZOOM, 0.8);
  assert.equal(DETAILED_NODE_MIN_ZOOM, 0.5);

  // Detailed at >= 50% (including floating-point values that round to 50%)
  assert.equal(isCompactNodeZoom(1.0), false);
  assert.equal(isCompactNodeZoom(0.8), false);
  assert.equal(isCompactNodeZoom(0.55), false);
  assert.equal(isCompactNodeZoom(0.5), false);
  assert.equal(isCompactNodeZoom(0.499), false);

  // Compact strictly below 50%
  assert.equal(isCompactNodeZoom(0.49), true);
  assert.equal(isCompactNodeZoom(0.45), true);
  assert.equal(isCompactNodeZoom(0.35), true);
  assert.equal(isCompactNodeZoom(0.2), true);
});

test('normalizeWheelZoomFactor provides gentle bounded zoom increments for wheel and trackpad', () => {
  // Standard wheel tick down (zoom out) -> gentle ~8-12% reduction
  const wheelOut = normalizeWheelZoomFactor(120, 0, false);
  assert.ok(wheelOut > 0.88 && wheelOut < 0.94, `Expected gentle wheel-out factor, got ${wheelOut}`);

  // Standard wheel tick up (zoom in) -> reciprocal gentle increase
  const wheelIn = normalizeWheelZoomFactor(-120, 0, false);
  assert.ok(wheelIn > 1.07 && wheelIn < 1.14, `Expected gentle wheel-in factor, got ${wheelIn}`);

  // Trackpad small delta -> subtle smooth step
  const trackpadSmall = normalizeWheelZoomFactor(-10, 0, false);
  assert.ok(trackpadSmall > 1.004 && trackpadSmall < 1.02);

  // Extreme flick is clamped so zoom never teleports
  const extremeFlick = normalizeWheelZoomFactor(2000, 0, false);
  const clampedFlick = normalizeWheelZoomFactor(160, 0, false);
  assert.equal(extremeFlick, clampedFlick);
});

test('computeZoomAroundPoint keeps world point under cursor stationary', () => {
  const current = { x: 120, y: 80, zoom: 0.8 };
  const cursorX = 500;
  const cursorY = 340;
  const worldBeforeX = (cursorX - current.x) / current.zoom;
  const worldBeforeY = (cursorY - current.y) / current.zoom;

  const next = computeZoomAroundPoint(current, 1.15, cursorX, cursorY);
  assert.equal(next.zoom, 1.15);

  const worldAfterX = (cursorX - next.x) / next.zoom;
  const worldAfterY = (cursorY - next.y) / next.zoom;
  assert.ok(Math.abs(worldBeforeX - worldAfterX) < 1e-6);
  assert.ok(Math.abs(worldBeforeY - worldAfterY) < 1e-6);

  // Clamps to bounds
  assert.equal(computeZoomAroundPoint(current, 9, cursorX, cursorY).zoom, CANVAS_MAX_ZOOM);
  assert.equal(computeZoomAroundPoint(current, 0.01, cursorX, cursorY).zoom, CANVAS_MIN_ZOOM);
});

test('stepExponentialZoom converges monotonically and smoothly toward target zoom', () => {
  let z = 0.8;
  const target = 1.0;
  const steps: number[] = [];
  for (let i = 0; i < 40; i++) {
    const res = stepExponentialZoom(z, target, 16);
    assert.ok(res.zoom >= z && res.zoom <= target);
    z = res.zoom;
    steps.push(z);
    if (res.done) break;
  }
  assert.equal(z, target);
  assert.ok(steps.length >= 6, `Expected multi-frame smooth convergence, got ${steps.length} frames`);
});

test('computeCenteredViewportAtZoom preserves exact zoom level for default 80% and auto layout', () => {
  const nodes = [
    { position: { x: 80, y: 100 }, measured: { width: 224, height: 92 } },
    { position: { x: 420, y: 100 }, measured: { width: 224, height: 92 } },
  ];

  const defaultVp = computeCenteredViewportAtZoom(nodes, 1440, 800, DEFAULT_CANVAS_ZOOM);
  assert.equal(defaultVp.zoom, 0.8);

  // Auto layout at custom zoom (e.g. 64% or 125%) must preserve zoom identically
  const customZoomVp = computeCenteredViewportAtZoom(nodes, 1440, 800, 0.64);
  assert.equal(customZoomVp.zoom, 0.64);

  const zoomedInVp = computeCenteredViewportAtZoom(nodes, 1440, 800, 1.25);
  assert.equal(zoomedInVp.zoom, 1.25);
});
