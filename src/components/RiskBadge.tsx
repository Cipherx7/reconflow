import type { NodeRiskClass } from '../shared/types';

export const RISK_BADGE_META: Record<
  NodeRiskClass,
  { label: string; shortLabel: string; className: string; title: string }
> = {
  passive: {
    label: 'Passive',
    shortLabel: 'Passive',
    className: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-400',
    title: 'Passive: queries public/external data only; sends zero packets to the target.',
  },
  'active-light': {
    label: 'Active-light',
    shortLabel: 'Active',
    className: 'border-amber-500/40 bg-amber-500/10 text-amber-400',
    title: 'Active-light: connects to the target using read-only, rate-limited requests (no exploitation).',
  },
  'third-party': {
    label: 'Third-party',
    shortLabel: '3rd-party',
    className: 'border-sky-500/40 bg-sky-500/10 text-sky-400',
    title: 'Third-party: queries external cloud storage/providers (AWS/Azure/GCP) by target keyword.',
  },
};

export function RiskBadge({
  riskClass,
  compact = false,
}: {
  riskClass?: NodeRiskClass;
  compact?: boolean;
}) {
  const rc: NodeRiskClass = riskClass ?? 'passive';
  const meta = RISK_BADGE_META[rc];
  return (
    <span
      title={meta.title}
      data-testid={`risk-badge-${rc}`}
      className={`inline-flex items-center rounded border font-mono leading-none shrink-0 ${meta.className} ${
        compact ? 'px-1 py-0.5 text-[9.5px]' : 'px-1.5 py-0.5 text-[10px]'
      }`}
    >
      {compact ? meta.shortLabel : meta.label}
    </span>
  );
}
