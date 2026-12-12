export interface CompactNodeTypography {
  fontSizePx: number;
  iconSizePx: number;
  apparentScreenFontPx: number;
}

/**
 * Computes world-space font & icon sizes for compact zoomed-out nodes (< 55% zoom).
 * Targets ~10.5px apparent screen size so node titles remain crisp and readable at
 * 30%-54% zoom without overflowing the 224x82 compact card.
 */
export function computeCompactNodeTypography(zoom: number): CompactNodeTypography {
  const safeZoom = Math.max(0.25, Number.isFinite(zoom) ? zoom : 0.4);
  const clampedForScale = Math.max(safeZoom, 0.34);
  const fontSizePx = Math.min(28, Math.max(18, Math.round(10.5 / clampedForScale)));
  const iconSizePx = Math.min(22, Math.max(15, Math.round(8.2 / clampedForScale)));
  const apparentScreenFontPx = Number((fontSizePx * safeZoom).toFixed(2));
  return { fontSizePx, iconSizePx, apparentScreenFontPx };
}
