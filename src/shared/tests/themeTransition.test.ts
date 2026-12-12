import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeThemeTransitionGeometry,
  extractOriginFromEvent,
  getThemeTransitionSpec,
} from '../../utils/themeTransition';

test('computeThemeTransitionGeometry covers all four viewport corners from any toggle origin', () => {
  const geom = computeThemeTransitionGeometry({ x: 1860, y: 24 }, { width: 1920, height: 1080 });
  assert.equal(geom.x, 1860);
  assert.equal(geom.y, 24);
  // Distance to farthest corner (0, 1080)
  const expectedMinRadius = Math.hypot(1860, 1056);
  assert.ok(
    geom.radius >= expectedMinRadius,
    `radius ${geom.radius} must cover farthest corner (${expectedMinRadius})`,
  );

  // Center click produces symmetric minimum covering radius
  const center = computeThemeTransitionGeometry({ x: 720, y: 450 }, { width: 1440, height: 900 });
  assert.equal(center.radius, Math.ceil(Math.hypot(720, 450)));

  // Out-of-bounds coordinates clamp cleanly to viewport bounds
  const clamped = computeThemeTransitionGeometry({ x: -50, y: 5000 }, { width: 1440, height: 900 });
  assert.equal(clamped.x, 0);
  assert.equal(clamped.y, 900);
  assert.equal(clamped.radius, Math.ceil(Math.hypot(1440, 900)));

  // Missing origin falls back near top-right header area
  const fallback = computeThemeTransitionGeometry(undefined, { width: 1440, height: 900 });
  assert.equal(fallback.x, 1392);
  assert.equal(fallback.y, 24);
});

test('getThemeTransitionSpec tunes dark->light for gradual eye-comfort brightness ramp and honors reduced motion', () => {
  const toLight = getThemeTransitionSpec('dark', 'light', false);
  const toDark = getThemeTransitionSpec('light', 'dark', false);

  assert.equal(toLight.direction, 'to-light');
  assert.equal(toDark.direction, 'to-dark');

  // Dark -> Light should be intentionally gentler (longer duration + staged brightness ramp)
  assert.ok(toLight.durationMs > toDark.durationMs, 'dark -> light should ease in more gradually than light -> dark');
  assert.ok(toLight.durationMs >= 600 && toLight.durationMs <= 800, 'dark -> light duration should feel calm without sluggishness');
  assert.ok(
    toLight.startBrightness < toLight.midBrightness && toLight.midBrightness < 1,
    'dark -> light must ramp brightness progressively instead of snapping to full luminance',
  );

  // Reduced motion disables animation completely
  const reduced = getThemeTransitionSpec('dark', 'light', true);
  assert.equal(reduced.direction, 'none');
  assert.equal(reduced.durationMs, 0);

  // No-op same-theme switch produces no transition
  const noop = getThemeTransitionSpec('dark', 'dark', false);
  assert.equal(noop.direction, 'none');
  assert.equal(noop.durationMs, 0);
});

test('extractOriginFromEvent uses pointer coordinates and falls back to button center on keyboard activation', () => {
  assert.deepEqual(extractOriginFromEvent({ clientX: 1200, clientY: 28 }), { x: 1200, y: 28 });

  // Keyboard Enter/Space emits clientX=0, clientY=0 -> use currentTarget bounding box center
  const kbOrigin = extractOriginFromEvent({
    clientX: 0,
    clientY: 0,
    currentTarget: {
      getBoundingClientRect: () => ({ left: 1320, top: 10, width: 32, height: 32 } as DOMRect),
    } as unknown as EventTarget,
  });
  assert.deepEqual(kbOrigin, { x: 1336, y: 26 });

  assert.equal(extractOriginFromEvent(undefined), undefined);
});
