import { TargetConfigSchema, ScopeGuardConfigSchema } from '../schemas';
import { normalizeAndValidateDomain, isValidIpOrCidr } from '../safeCommand';
import { extractRootDomain } from '../scope';
import type { ReconItem, ReconNodePlugin } from '../types';
import type { z } from 'zod';

type TargetCfg = z.infer<typeof TargetConfigSchema>;
type ScopeGuardCfg = z.infer<typeof ScopeGuardConfigSchema>;

export function parseTargetList(raw: string, sourceNode: string, deduplicate = true): ReconItem[] {
  const now = new Date().toISOString();
  const seen = new Set<string>();
  const items: ReconItem[] = [];

  const tokens = raw
    .split(/[\n,;]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && !s.startsWith('#'));

  for (const token of tokens) {
    if (isValidIpOrCidr(token)) {
      const key = `ip:${token.toLowerCase()}`;
      if (deduplicate && seen.has(key)) continue;
      seen.add(key);
      items.push({
        key,
        kind: 'ip',
        value: token.toLowerCase(),
        rootDomain: token.toLowerCase(),
        source: sourceNode,
        sources: [sourceNode],
        firstSeen: now,
      });
      continue;
    }

    const normalized = normalizeAndValidateDomain(token);
    const bare = normalized.startsWith('*.') ? normalized.slice(2) : normalized;
    const key = `domain:${bare}`;
    if (deduplicate && seen.has(key)) continue;
    seen.add(key);

    items.push({
      key,
      kind: 'domain',
      value: bare,
      rootDomain: extractRootDomain(bare),
      source: sourceNode,
      sources: [sourceNode],
      firstSeen: now,
      metadata: normalized.startsWith('*.') ? { tags: ['wildcard'] } : undefined,
    });
  }

  return items;
}

export const targetNode: ReconNodePlugin<TargetCfg> = {
  type: 'target',
  category: 'Input',
  label: 'Target',
  description: 'Root domain(s), wildcards, or list input. Validates and normalizes targets.',
  docs: {
    man: 'internal://target',
    isExternal: false,
    help: 'Entry point for every reconnaissance workflow. Accepts root domains, wildcards (*.example.com), or IPv4/IPv6 CIDR blocks separated by newlines or commas. Every emitted item is normalized, deduplicated, and checked against the workflow Scope before downstream nodes execute.',
    example: 'example.com\n*.api.example.com\n93.184.216.0/24',
  },
  requiresServer: false,
  configSchema: TargetConfigSchema,
  defaultConfig: {
    targetSource: 'fixed',
    targets: 'example.com',
    expandWildcards: true,
    deduplicate: true,
  },
  fields: [
    {
      key: 'targets',
      label: 'Target domains / wildcards (one per line)',
      type: 'textarea',
      placeholder: 'example.com\n*.api.example.com',
      help: 'Accepts domains, wildcard roots, or IPv4/IPv6 addresses.',
    },
    {
      key: 'expandWildcards',
      label: 'Normalize wildcard roots (*.domain -> domain)',
      type: 'boolean',
    },
    {
      key: 'deduplicate',
      label: 'Deduplicate targets',
      type: 'boolean',
    },
  ],
  inputs: [],
  outputs: [{ id: 'out', label: 'domains', type: 'domains' }],
  summarizeConfig(cfg) {
    const lines = cfg.targets
      .split(/[\n,;]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (lines.length === 0) return 'No targets configured';
    if (lines.length === 1) return lines[0] ?? '';
    return `${lines[0]} (+${lines.length - 1} more)`;
  },
};

export const scopeGuardNode: ReconNodePlugin<ScopeGuardCfg> = {
  type: 'scope_guard',
  category: 'Input',
  label: 'Scope guard',
  description: 'Drops any item outside the workflow Scope rules and logs every exclusion.',
  docs: {
    man: 'internal://scope_guard',
    isExternal: false,
    help: 'Enforces workflow in-scope and out-of-scope rules plus optional extra exclusions right inside the graph. Out-of-scope rules always take precedence over in-scope wildcards. Dropped hosts are counted and optionally logged to the run console.',
    example: 'extraOutOfScope: "billing.example.com, *.internal.example.com"',
  },
  requiresServer: false,
  configSchema: ScopeGuardConfigSchema,
  defaultConfig: {
    strict: true,
    extraOutOfScope: '',
    logDropped: true,
  },
  fields: [
    {
      key: 'strict',
      label: 'Strict mode (drop unmatched hosts)',
      type: 'boolean',
    },
    {
      key: 'extraOutOfScope',
      label: 'Additional out-of-scope rules (comma separated)',
      type: 'text',
      placeholder: 'billing.example.com, *.legacy.example.com',
    },
    {
      key: 'logDropped',
      label: 'Log dropped targets to console',
      type: 'boolean',
    },
  ],
  inputs: [{ id: 'in', label: 'items', type: 'any', multiple: true }],
  outputs: [{ id: 'out', label: 'in-scope', type: 'any' }],
  summarizeConfig(cfg) {
    return cfg.extraOutOfScope ? `exclude ${cfg.extraOutOfScope}` : cfg.strict ? 'strict scope' : 'permissive';
  },
};
