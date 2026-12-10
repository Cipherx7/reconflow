import { validateNodeManifest, type NodeManifest } from './schema';

export const mergeManifest: NodeManifest = validateNodeManifest({
  id: 'merge',
  label: 'Merge / Dedupe',
  description: 'Combines multiple branches, normalizes hosts and URLs, collapses duplicates, and records per-source discovery counts.',
  category: 'Utilities',
  legacyCategory: 'Transform',
  riskClass: 'passive',
  binary: null,
  executionKind: 'local',
  manDocUrl: 'reconflow://docs/merge',
  manIsExternal: false,
  installRecipeId: null,
  minVersion: null,
  inputTypes: ['domain', 'host', 'url', 'endpoint', 'param', 'port', 'tech', 'finding', 'secret', 'screenshot', 'asn'],
  outputItemType: 'host',
  outputSchema: {
    summary: 'Deduplicated items with normalized values and per-source count breakdown in meta.sourceCounts.',
    fields: [
      { path: 'value', type: 'string', description: 'Normalized unique item value' },
      { path: 'sources', type: 'string[]', description: 'All upstream nodes that discovered this item' },
      { path: 'meta.sourceCounts', type: 'Record<string, number>', description: 'Per-source hit counts' },
    ],
    sample: {
      type: 'subdomain',
      value: 'api.example.com',
      source: 'subfinder',
      sources: ['subfinder', 'assetfinder', 'crtsh'],
      firstSeen: '2026-12-09T12:00:00.000Z',
      meta: { sourceCounts: { subfinder: 1, assetfinder: 1, crtsh: 1 } },
    },
  },
  options: [
    {
      key: 'dedupeBy',
      label: 'Dedupe key',
      group: 'Basic',
      type: 'enum',
      allowedValues: ['key', 'value', 'host'],
      default: 'value',
      helpText: 'Collapse duplicates by normalized value, item key, or hostname.',
    },
    {
      key: 'normalizeLowercase',
      label: 'Lowercase hostnames',
      group: 'Basic',
      type: 'bool',
      default: true,
      helpText: 'Convert hostnames and schemes to lowercase before deduplication.',
    },
    {
      key: 'stripTrailingDot',
      label: 'Strip trailing dot',
      group: 'Basic',
      type: 'bool',
      default: true,
      helpText: 'Remove trailing DNS root dots (e.g. api.example.com. -> api.example.com).',
    },
    {
      key: 'stripWildcardPrefix',
      label: 'Strip wildcard prefix (*.)',
      group: 'Basic',
      type: 'bool',
      default: true,
      helpText: 'Normalize *.example.com to example.com when deduplicating.',
    },
    {
      key: 'canonicalizeUrls',
      label: 'URL canonical form',
      group: 'Advanced',
      type: 'bool',
      default: true,
      helpText: 'Strip default ports (:80/:443), drop fragments, and sort query parameters.',
    },
    {
      key: 'trackSources',
      label: 'Track per-source counts',
      group: 'Advanced',
      type: 'bool',
      default: true,
      helpText: 'Record which tools discovered each item and per-source counts.',
    },
  ],
  requiredApiKeys: [],
  defaultRate: null,
  notes: 'Ideal fan-in node after parallel subdomain or URL discovery sources.',
  provenance: {
    installRecipeId: null,
    installMethod: 'none',
    installSource: 'built-in',
    verifiedOn: '2026-12-09',
    verifiedVersion: '1.0.0',
    requiresRoot: false,
  },
  summarizeConfig(cfg) {
    const norms: string[] = [];
    if (cfg.normalizeLowercase !== false) norms.push('lower');
    if (cfg.stripTrailingDot !== false) norms.push('no-dot');
    if (cfg.stripWildcardPrefix !== false) norms.push('no-wildcard');
    if (cfg.canonicalizeUrls !== false) norms.push('canon-url');
    return `by ${String(cfg.dedupeBy ?? 'value')} · ${norms.join(',')}`;
  },
});
