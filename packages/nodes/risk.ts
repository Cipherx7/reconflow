import type { NodeManifest, RiskClass, RiskRule } from './schema';

export type EffectiveRiskLevel = 'none' | 'passive' | 'active' | 'third-party';

export interface EffectiveRiskResult {
  level: EffectiveRiskLevel;
  baseLevel: EffectiveRiskLevel;
  reasons: string[];
  dangerOverride: boolean;
  dangerReason?: string;
  label: string;
  tooltip: string;
}

export const RISK_LEVEL_DESCRIPTIONS: Record<EffectiveRiskLevel, { label: string; description: string }> = {
  none: {
    label: 'None',
    description: 'Works only on data already collected, or controls the workflow.',
  },
  passive: {
    label: 'Passive',
    description: 'Reads public or third-party data. Sends nothing to the target.',
  },
  active: {
    label: 'Active',
    description: 'Sends requests to the target (DNS, HTTP or ports). Needs the target to be in scope.',
  },
  'third-party': {
    label: 'Third-party probe',
    description: 'Probes public cloud services by keyword. Off by default, needs confirmation.',
  },
};

const LEVEL_RANK: Record<EffectiveRiskLevel, number> = {
  none: 0,
  passive: 1,
  active: 2,
  'third-party': 3,
};

export function normalizeBaseRisk(riskClass: RiskClass | string | undefined): EffectiveRiskLevel {
  if (!riskClass || riskClass === 'none') return 'none';
  if (riskClass === 'passive') return 'passive';
  if (riskClass === 'third-party') return 'third-party';
  if (riskClass === 'active-light' || riskClass === 'active') return 'active';
  return 'none';
}

function evaluateRiskRule(rule: RiskRule, rawValue: unknown): boolean {
  const mode = rule.when ?? 'truthy';
  switch (mode) {
    case 'truthy':
      return Boolean(rawValue);
    case 'falsy':
      return rawValue === false || rawValue === '' || rawValue === 0 || rawValue === null || rawValue === undefined;
    case 'equals':
      return rawValue === rule.value;
    case 'not_equals':
      return rawValue !== rule.value;
    default:
      return false;
  }
}

/**
 * Computes a node's effective target-network risk from its manifest and current
 * option values (Part A3). Option values fall back to manifest option defaults
 * so default-config evaluation is consistent everywhere (canvas, palette, engine, docs).
 */
export function effectiveRisk(
  manifest: Pick<NodeManifest, 'id' | 'riskClass' | 'riskRules' | 'options'>,
  options?: Record<string, unknown> | null,
): EffectiveRiskResult {
  const baseLevel = normalizeBaseRisk(manifest.riskClass);
  let level: EffectiveRiskLevel = baseLevel;
  const reasons: string[] = [];
  let dangerOverride = false;
  let dangerReason: string | undefined;

  const defaultsByKey = new Map<string, unknown>();
  for (const opt of manifest.options ?? []) {
    defaultsByKey.set(opt.key, opt.default);
  }

  for (const rule of manifest.riskRules ?? []) {
    const val =
      options && Object.prototype.hasOwnProperty.call(options, rule.optionKey) && options[rule.optionKey] !== undefined
        ? options[rule.optionKey]
        : defaultsByKey.get(rule.optionKey);

    if (evaluateRiskRule(rule, val)) {
      const targetLevel: EffectiveRiskLevel = rule.raisesTo ?? 'active';
      if (rule.dangerOverride) {
        dangerOverride = true;
        dangerReason = rule.reason;
      }
      if (LEVEL_RANK[targetLevel] > LEVEL_RANK[level]) {
        level = targetLevel;
      }
      if (LEVEL_RANK[targetLevel] > LEVEL_RANK[baseLevel] || rule.dangerOverride) {
        reasons.push(rule.reason);
      }
    }
  }

  const meta = RISK_LEVEL_DESCRIPTIONS[level];
  let tooltip = `${meta.label} — ${meta.description}`;
  if (dangerOverride && dangerReason) {
    tooltip = `Warning: ${dangerReason}. ${tooltip}`;
  } else if (reasons.length > 0 && level !== baseLevel) {
    tooltip = `${meta.label} because: ${reasons.join('; ')}. ${meta.description}`;
  }

  return {
    level,
    baseLevel,
    reasons,
    dangerOverride,
    dangerReason,
    label: meta.label,
    tooltip,
  };
}

export interface WorkflowRiskSummary {
  isFullyPassive: boolean;
  activeNodes: Array<{
    id: string;
    label: string;
    type: string;
    level: EffectiveRiskLevel;
    reasons: string[];
    dangerOverride: boolean;
  }>;
}

export function summarizeWorkflowRisk(
  nodes: Array<{ id: string; data: { type: string; label: string; config?: Record<string, unknown> } }>,
  resolveManifest: (type: string) => NodeManifest | undefined,
): WorkflowRiskSummary {
  const activeNodes: WorkflowRiskSummary['activeNodes'] = [];
  for (const n of nodes) {
    const m = resolveManifest(n.data.type);
    if (!m) continue;
    const eff = effectiveRisk(m, n.data.config);
    if (eff.level === 'active' || eff.level === 'third-party' || eff.dangerOverride) {
      activeNodes.push({
        id: n.id,
        label: n.data.label,
        type: n.data.type,
        level: eff.level,
        reasons: eff.reasons,
        dangerOverride: eff.dangerOverride,
      });
    }
  }
  return {
    isFullyPassive: activeNodes.length === 0,
    activeNodes,
  };
}
