export const DETAILED_NODE_MIN_ZOOM = 0.5;

/**
 * Detailed nodes stay visible down to and including 50% zoom (`Math.round(zoom * 100) >= 50`).
 * Only zooms strictly below 50% (49% and lower) switch to compact node cards.
 */
export function isCompactNodeZoom(zoom: number): boolean {
  if (!Number.isFinite(zoom)) return false;
  return Math.round(zoom * 100) < 50;
}

export interface CompactNodeTypography {
  fontSizePx: number;
  iconSizePx: number;
  apparentScreenFontPx: number;
}

/**
 * Computes world-space font & icon sizes for compact zoomed-out nodes (< 50% zoom).
 * Targets ~10.5px apparent screen size so node titles remain crisp and readable at
 * 25%-49% zoom without overflowing the 224x82 compact card.
 */
export function computeCompactNodeTypography(zoom: number): CompactNodeTypography {
  const safeZoom = Math.max(0.25, Number.isFinite(zoom) ? zoom : 0.4);
  const clampedForScale = Math.max(safeZoom, 0.34);
  const fontSizePx = Math.min(28, Math.max(18, Math.round(10.5 / clampedForScale)));
  const iconSizePx = Math.min(22, Math.max(15, Math.round(8.2 / clampedForScale)));
  const apparentScreenFontPx = Number((fontSizePx * safeZoom).toFixed(2));
  return { fontSizePx, iconSizePx, apparentScreenFontPx };
}
