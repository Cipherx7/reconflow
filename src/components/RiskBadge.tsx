import { AlertTriangle } from 'lucide-react';
import {
  effectiveRisk,
  normalizeBaseRisk,
  RISK_LEVEL_DESCRIPTIONS,
  type EffectiveRiskLevel,
  type EffectiveRiskResult,
} from '../../packages/nodes/risk';
import type { NodeManifest } from '../../packages/nodes/schema';
import type { NodeRiskClass } from '../shared/types';

export const RISK_SYMBOL_META: Record<
  Exclude<EffectiveRiskLevel, 'none'>,
  { label: string; colorClass: string; badgeClass: string; description: string }
> = {
  passive: {
    label: 'Passive',
    colorClass: 'text-sky-700 dark:text-sky-400',
    badgeClass: 'border-sky-600/40 dark:border-sky-500/40 bg-sky-500/10 text-sky-800 dark:text-sky-300',
    description: RISK_LEVEL_DESCRIPTIONS.passive.description,
  },
  active: {
    label: 'Active',
    colorClass: 'text-amber-700 dark:text-amber-400',
    badgeClass: 'border-amber-600/40 dark:border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-300',
    description: RISK_LEVEL_DESCRIPTIONS.active.description,
  },
  'third-party': {
    label: 'Third-party probe',
    colorClass: 'text-violet-700 dark:text-violet-400',
    badgeClass: 'border-violet-600/40 dark:border-violet-500/40 bg-violet-500/10 text-violet-800 dark:text-violet-300',
    description: RISK_LEVEL_DESCRIPTIONS['third-party'].description,
  },
};

function RiskGlyph({
  level,
  dangerOverride,
  size = 11,
}: {
  level: Exclude<EffectiveRiskLevel, 'none'>;
  dangerOverride?: boolean;
  size?: number;
}) {
  if (dangerOverride) {
    return (
      <AlertTriangle
        width={size + 2}
        height={size + 2}
        className="text-red-700 dark:text-red-400 shrink-0"
        aria-hidden="true"
      />
    );
  }
  if (level === 'passive') {
    // Hollow ring (blue)
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 12 12"
        className="text-sky-700 dark:text-sky-400 shrink-0"
        aria-hidden="true"
      >
        <circle cx="6" cy="6" r="4.2" fill="none" stroke="currentColor" strokeWidth="1.8" />
      </svg>
    );
  }
  if (level === 'active') {
    // Filled dot (amber)
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 12 12"
        className="text-amber-700 dark:text-amber-400 shrink-0"
        aria-hidden="true"
      >
        <circle cx="6" cy="6" r="4.4" fill="currentColor" />
      </svg>
    );
  }
  // Diamond (violet) — third-party probe
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 12 12"
      className="text-violet-700 dark:text-violet-400 shrink-0"
      aria-hidden="true"
    >
      <polygon points="6,1.2 10.8,6 6,10.8 1.2,6" fill="currentColor" />
    </svg>
  );
}

/**
 * Renders either:
 * - Symbol-only indicator (default on canvas nodes & palette items — NO text words), OR
 * - Symbol + word label (`showLabel={true}` for Inspector header, templates, and docs).
 *
 * When effective risk is `none`, renders NOTHING (`null`) so local/control nodes
 * (Target, Filter, Merge, Triggers, etc.) have zero risk clutter (Part A1/A2).
 */
export function RiskBadge({
  riskClass,
  manifest,
  config,
  result,
  showLabel = false,
  compact = false,
  tooltipScale = 1,
}: {
  riskClass?: NodeRiskClass | EffectiveRiskLevel;
  manifest?: NodeManifest;
  config?: Record<string, unknown>;
  result?: EffectiveRiskResult;
  showLabel?: boolean;
  /** Kept for backwards compatibility; symbol-only is the default when showLabel is false. */
  compact?: boolean;
  /** Optional inverse scale factor for readable tooltips when rendered inside zoomed canvas nodes. */
  tooltipScale?: number;
}) {
  const computed: EffectiveRiskResult =
    result ??
    (manifest
      ? effectiveRisk(manifest, config)
      : (() => {
          const level = normalizeBaseRisk(riskClass);
          const meta = RISK_LEVEL_DESCRIPTIONS[level];
          return {
            level,
            baseLevel: level,
            reasons: [],
            dangerOverride: false,
            label: meta.label,
            tooltip: `${meta.label} — ${meta.description}`,
          };
        })());

  if (computed.level === 'none' && !computed.dangerOverride) {
    return null;
  }

  const displayLevel: Exclude<EffectiveRiskLevel, 'none'> =
    computed.level === 'none' ? 'active' : computed.level;
  const meta = RISK_SYMBOL_META[displayLevel];
  const testId = computed.dangerOverride
    ? 'risk-indicator-danger'
    : `risk-indicator-${displayLevel}`;

  if (!showLabel) {
    const titleLine = computed.dangerOverride ? 'Unsafe override' : meta.label;
    const detailLine =
      computed.reasons.length > 0 ? computed.reasons.join(' · ') : meta.description;

    return (
      <span
        tabIndex={0}
        role="img"
        aria-label={computed.tooltip}
        data-testid={testId}
        data-risk-level={displayLevel}
        className="group/risk relative inline-flex items-center justify-center shrink-0 p-1 -m-0.5 rounded hover:bg-[var(--rf-panel2)]/70 focus:outline-none focus-visible:ring-1 focus-visible:ring-[var(--rf-accent)] cursor-help transition-colors"
      >
        <RiskGlyph level={displayLevel} dangerOverride={computed.dangerOverride} size={compact ? 10 : 11} />
        <span
          role="tooltip"
          data-testid="indicator-tooltip"
          className="pointer-events-none absolute bottom-full right-0 mb-1.5 z-50 opacity-0 group-hover/risk:opacity-100 group-focus-visible/risk:opacity-100 transition-opacity duration-150"
        >
          <span
            style={
              tooltipScale > 1.05
                ? { transform: `scale(${tooltipScale})`, transformOrigin: 'bottom right' }
                : undefined
            }
            className="block w-max max-w-[230px] whitespace-normal rounded-md border border-[var(--rf-line)] bg-[var(--rf-panel)] px-2.5 py-1.5 text-left shadow-lg"
          >
            <span className={`block font-mono text-[10.5px] font-semibold leading-tight ${computed.dangerOverride ? 'text-red-700 dark:text-red-400' : meta.colorClass}`}>
              {titleLine}
            </span>
            <span className="mt-0.5 block text-[10.5px] leading-snug text-[var(--rf-mut)] font-sans font-normal">
              {detailLine}
            </span>
          </span>
        </span>
      </span>
    );
  }

  const labelText = computed.dangerOverride ? 'Unsafe override' : meta.label;
  const badgeStyle = computed.dangerOverride
    ? 'border-red-500/50 bg-red-500/10 text-red-300'
    : meta.badgeClass;

  return (
    <span
      title={computed.tooltip}
      aria-label={computed.tooltip}
      data-testid={testId}
      data-risk-level={displayLevel}
      className={`inline-flex items-center gap-1.5 rounded border font-mono leading-none shrink-0 px-1.5 py-0.5 text-[10px] ${badgeStyle}`}
    >
      <RiskGlyph level={displayLevel} dangerOverride={computed.dangerOverride} size={10} />
      <span>{labelText}</span>
    </span>
  );
}

/**
 * Compact palette legend explaining the three target-network symbols (Part A2).
 */
export function RiskLegend() {
  return (
    <div
      data-testid="palette-risk-legend"
      aria-label="Target network risk legend"
      className="flex flex-wrap items-center gap-x-2.5 gap-y-1 px-2 py-1.5 border-b border-[var(--rf-line)] bg-[var(--rf-bg)]/60 text-[10px] text-[var(--rf-mut)] font-mono"
    >
      <span
        className="inline-flex items-center gap-1"
        title={RISK_LEVEL_DESCRIPTIONS.passive.description}
      >
        <RiskGlyph level="passive" size={9} />
        <span>Passive</span>
      </span>
      <span
        className="inline-flex items-center gap-1"
        title={RISK_LEVEL_DESCRIPTIONS.active.description}
      >
        <RiskGlyph level="active" size={9} />
        <span>Active</span>
      </span>
      <span
        className="inline-flex items-center gap-1"
        title={RISK_LEVEL_DESCRIPTIONS['third-party'].description}
      >
        <RiskGlyph level="third-party" size={9} />
        <span>3rd-party</span>
      </span>
    </div>
  );
}
