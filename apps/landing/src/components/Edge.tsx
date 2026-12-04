import { clamp } from '../lib/timeline';

export interface EdgeProps {
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
  /** 0..1 draw progress */
  readonly progress?: number;
  readonly tone?: 'default' | 'accent' | 'ok' | 'warn';
  readonly dashed?: boolean;
  readonly showPacket?: boolean;
  readonly packetT?: number;
}

/**
 * Cubic bezier connector drawn in SVG coordinate space.
 * Purely deterministic from `progress` so scrubbing works both forward and backward.
 */
export function Edge({
  x1,
  y1,
  x2,
  y2,
  progress = 1,
  tone = 'default',
  dashed = false,
  showPacket = false,
  packetT = 0.5,
}: EdgeProps) {
  const p = clamp(progress, 0, 1);
  const dx = Math.max(Math.abs(x2 - x1) * 0.45, 36);
  const cx1 = x1 + dx;
  const cy1 = y1;
  const cx2 = x2 - dx;
  const cy2 = y2;
  const d = `M ${x1} ${y1} C ${cx1} ${cy1}, ${cx2} ${cy2}, ${x2} ${y2}`;

  const strokeColor =
    tone === 'accent'
      ? 'var(--accent)'
      : tone === 'ok'
        ? 'var(--ok)'
        : tone === 'warn'
          ? 'var(--warn)'
          : 'var(--line-strong)';

  // Evaluate cubic bezier at t for optional moving packet dot
  const t = clamp(packetT, 0, 1);
  const u = 1 - t;
  const px = u * u * u * x1 + 3 * u * u * t * cx1 + 3 * u * t * t * cx2 + t * t * t * x2;
  const py = u * u * u * y1 + 3 * u * u * t * cy1 + 3 * u * t * t * cy2 + t * t * t * y2;

  return (
    <g>
      <path
        d={d}
        fill="none"
        stroke={strokeColor}
        strokeWidth={tone === 'default' ? 1.5 : 1.8}
        strokeDasharray={dashed ? '4 4' : undefined}
        pathLength={100}
        strokeDashoffset={dashed ? 0 : (1 - p) * 100}
        style={{ opacity: p <= 0.01 ? 0 : dashed ? p * 0.75 : 0.92 }}
      />
      {showPacket && p > 0.2 && (
        <circle cx={px} cy={py} r={3.5} fill={strokeColor} style={{ opacity: p }} />
      )}
    </g>
  );
}
