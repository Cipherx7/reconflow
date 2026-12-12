export type ThemeMode = 'dark' | 'light';

export interface ThemeTransitionOrigin {
  x: number;
  y: number;
}

export interface ThemeTransitionGeometry {
  x: number;
  y: number;
  radius: number;
}

export interface ThemeTransitionSpec {
  direction: 'to-light' | 'to-dark' | 'none';
  durationMs: number;
  easing: string;
  startBrightness: number;
  midBrightness: number;
}

/**
 * Computes the radial reveal geometry (origin point + farthest-corner radius)
 * so the expanding reveal always covers 100% of the viewport cleanly.
 */
export function computeThemeTransitionGeometry(
  origin: ThemeTransitionOrigin | null | undefined,
  viewport: { width: number; height: number },
): ThemeTransitionGeometry {
  const width = Math.max(1, Number.isFinite(viewport.width) ? viewport.width : 1440);
  const height = Math.max(1, Number.isFinite(viewport.height) ? viewport.height : 900);

  const rawX = origin && Number.isFinite(origin.x) ? origin.x : width - 48;
  const rawY = origin && Number.isFinite(origin.y) ? origin.y : 24;

  const x = Math.min(Math.max(0, rawX), width);
  const y = Math.min(Math.max(0, rawY), height);

  const maxDx = Math.max(x, width - x);
  const maxDy = Math.max(y, height - y);
  const radius = Math.ceil(Math.hypot(maxDx, maxDy));

  return { x: Math.round(x), y: Math.round(y), radius };
}

/**
 * Returns asymmetric, eye-comfort-tuned animation parameters:
 * - Dark -> Light ("sunrise") is intentionally gentler & slightly longer (680ms)
 *   with a staged brightness ramp so dark-adapted eyes never suffer a sudden flash.
 * - Light -> Dark ("dusk") settles smoothly in 460ms.
 * - Reduced motion returns durationMs = 0 (instant switch, zero spatial motion).
 */
export function getThemeTransitionSpec(
  fromTheme: ThemeMode,
  toTheme: ThemeMode,
  prefersReducedMotion: boolean,
): ThemeTransitionSpec {
  if (fromTheme === toTheme || prefersReducedMotion) {
    return {
      direction: 'none',
      durationMs: 0,
      easing: 'linear',
      startBrightness: 1,
      midBrightness: 1,
    };
  }

  if (toTheme === 'light') {
    return {
      direction: 'to-light',
      durationMs: 680,
      easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
      startBrightness: 0.54,
      midBrightness: 0.78,
    };
  }

  return {
    direction: 'to-dark',
    durationMs: 460,
    easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
    startBrightness: 1,
    midBrightness: 1,
  };
}

/**
 * Extracts a reliable viewport origin from a pointer click or keyboard activation
 * on a button element (keyboard clicks emit clientX=0, clientY=0, so we fall
 * back to the button's geometric center).
 */
export function extractOriginFromEvent(
  event?: { clientX?: number; clientY?: number; currentTarget?: EventTarget | null } | null,
): ThemeTransitionOrigin | undefined {
  if (!event) return undefined;
  const hasPointerCoords =
    typeof event.clientX === 'number' &&
    typeof event.clientY === 'number' &&
    (event.clientX > 0 || event.clientY > 0);
  if (hasPointerCoords) {
    return { x: event.clientX!, y: event.clientY! };
  }
  const el = event.currentTarget as { getBoundingClientRect?: () => DOMRect } | null | undefined;
  if (el && typeof el.getBoundingClientRect === 'function') {
    const rect = el.getBoundingClientRect();
    if (rect.width > 0 || rect.height > 0) {
      return {
        x: rect.left + rect.width / 2,
        y: rect.top + rect.height / 2,
      };
    }
  }
  return undefined;
}

interface ViewTransitionLike {
  ready: Promise<void>;
  finished: Promise<void>;
  skipTransition?: () => void;
}

type DocumentWithViewTransition = Document & {
  startViewTransition?: (updateCallback: () => void) => ViewTransitionLike;
};

let activeFallbackTimer: ReturnType<typeof setTimeout> | null = null;
let activeVeilEl: HTMLDivElement | null = null;
let activeTransitionToken = 0;

function cleanupFallbackVeil(): void {
  if (activeVeilEl && activeVeilEl.parentNode) {
    activeVeilEl.parentNode.removeChild(activeVeilEl);
  }
  activeVeilEl = null;
}

function cleanupTransitionState(root: HTMLElement): void {
  root.classList.remove('rf-theme-transitioning', 'rf-theme-vt-active');
  delete root.dataset.themeTransition;
  cleanupFallbackVeil();
}

/**
 * Orchestrates an eye-comfort animated transition between dark and light themes.
 * Uses the View Transitions API with a soft luminance-ramped radial reveal when
 * available, and falls back to smooth CSS color transitions + a fading dark veil
 * on browsers without View Transitions so night->light never flashes the eyes.
 */
export function runAnimatedThemeChange(opts: {
  fromTheme: ThemeMode;
  toTheme: ThemeMode;
  origin?: ThemeTransitionOrigin;
  commitTheme: () => void;
}): void {
  const { fromTheme, toTheme, origin, commitTheme } = opts;

  if (typeof window === 'undefined' || typeof document === 'undefined') {
    commitTheme();
    return;
  }

  const prefersReducedMotion =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const spec = getThemeTransitionSpec(fromTheme, toTheme, prefersReducedMotion);
  const root = document.documentElement;
  const token = ++activeTransitionToken;

  if (activeFallbackTimer !== null) {
    clearTimeout(activeFallbackTimer);
    activeFallbackTimer = null;
  }
  cleanupTransitionState(root);

  if (spec.direction === 'none' || spec.durationMs === 0) {
    commitTheme();
    return;
  }

  const geom = computeThemeTransitionGeometry(origin, {
    width: window.innerWidth,
    height: window.innerHeight,
  });

  root.style.setProperty('--rf-theme-x', `${geom.x}px`);
  root.style.setProperty('--rf-theme-y', `${geom.y}px`);
  root.style.setProperty('--rf-theme-r', `${geom.radius}px`);
  root.style.setProperty('--rf-theme-duration', `${spec.durationMs}ms`);
  root.dataset.themeTransition = spec.direction;

  const docWithVT = document as DocumentWithViewTransition;

  if (typeof docWithVT.startViewTransition === 'function') {
    root.classList.add('rf-theme-vt-active');
    try {
      const vt = docWithVT.startViewTransition(() => {
        commitTheme();
      });

      vt.ready
        .then(() => {
          if (token !== activeTransitionToken) return;
          const clipStart = `circle(0px at ${geom.x}px ${geom.y}px)`;
          const clipEnd = `circle(${geom.radius}px at ${geom.x}px ${geom.y}px)`;

          if (spec.direction === 'to-light') {
            // Sunrise eye-comfort curve: gradually lifts brightness while softly expanding
            // from the toggle origin so bright light never hits dark-adapted eyes suddenly.
            root.animate(
              [
                {
                  clipPath: clipStart,
                  opacity: 0.15,
                  filter: `brightness(${spec.startBrightness}) contrast(0.92)`,
                },
                {
                  clipPath: `circle(${Math.round(geom.radius * 0.55)}px at ${geom.x}px ${geom.y}px)`,
                  opacity: 0.85,
                  filter: `brightness(${spec.midBrightness}) contrast(0.96)`,
                  offset: 0.45,
                },
                {
                  clipPath: `circle(${Math.round(geom.radius * 0.92)}px at ${geom.x}px ${geom.y}px)`,
                  opacity: 0.98,
                  filter: 'brightness(0.93) contrast(0.99)',
                  offset: 0.78,
                },
                {
                  clipPath: clipEnd,
                  opacity: 1,
                  filter: 'brightness(1) contrast(1)',
                },
              ],
              {
                duration: spec.durationMs,
                easing: spec.easing,
                pseudoElement: '::view-transition-new(root)',
                fill: 'both',
              },
            );
          } else {
            // Dusk settle: smooth darkened veil gliding across the workspace
            root.animate(
              [
                {
                  clipPath: clipStart,
                  opacity: 0.25,
                },
                {
                  clipPath: clipEnd,
                  opacity: 1,
                },
              ],
              {
                duration: spec.durationMs,
                easing: spec.easing,
                pseudoElement: '::view-transition-new(root)',
                fill: 'both',
              },
            );
          }
        })
        .catch(() => {
          // Ignore aborted transition when user toggles rapidly
        });

      vt.finished
        .catch(() => {
          // Ignore aborted transition
        })
        .finally(() => {
          if (token === activeTransitionToken) {
            cleanupTransitionState(root);
          }
        });
      return;
    } catch {
      root.classList.remove('rf-theme-vt-active');
      // Fall through to CSS transition + eye-comfort veil fallback
    }
  }

  // Fallback for browsers without View Transitions API:
  // Smoothly interpolate surface/text/border colors + fade a soft dark luminance cushion
  // when going dark -> light so the screen eases into daylight without glare.
  root.classList.add('rf-theme-transitioning');

  if (spec.direction === 'to-light' && document.body) {
    const veil = document.createElement('div');
    veil.className = 'rf-theme-eye-veil';
    veil.setAttribute('aria-hidden', 'true');
    document.body.appendChild(veil);
    activeVeilEl = veil;
  }

  commitTheme();

  if (activeVeilEl) {
    // Force initial opacity paint, then fade smoothly to 0 over durationMs
    void activeVeilEl.offsetHeight;
    activeVeilEl.classList.add('rf-theme-eye-veil--fade');
  }

  activeFallbackTimer = setTimeout(() => {
    if (token === activeTransitionToken) {
      cleanupTransitionState(root);
      activeFallbackTimer = null;
    }
  }, spec.durationMs + 40);
}
