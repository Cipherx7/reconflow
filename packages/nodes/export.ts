import { validateNodeManifest, type NodeManifest } from './schema';

export const exportManifest: NodeManifest = validateNodeManifest({
  id: 'export',
  label: 'Export / Attack Surface Map',
  description: 'Exports deduplicated results as JSON, CSV, plain text list per item type, or a Markdown Attack Surface Map report.',
  category: 'Utilities',
  legacyCategory: 'Output',
  riskClass: 'passive',
  binary: null,
  executionKind: 'local',
  manDocUrl: 'reconflow://docs/export',
  manIsExternal: false,
  installRecipeId: null,
  minVersion: null,
  inputTypes: ['domain', 'host', 'url', 'endpoint', 'param', 'port', 'tech', 'finding', 'secret', 'screenshot', 'asn'],
  outputItemType: null,
  outputSchema: {
    summary: 'Generates downloadable artifact in JSON, CSV, TXT, or Markdown Attack Surface Map format (secrets always masked).',
    fields: [
      { path: 'format', type: '"json"|"csv"|"txt"|"markdown"|"attack_surface_map"', description: 'Export format' },
      { path: 'filename', type: 'string', description: 'Output artifact basename' },
    ],
    sample: { format: 'attack_surface_map', filename: 'attack-surface-map.md', itemCount: 142 },
  },
  options: [
    {
      key: 'format',
      label: 'Export format',
      group: 'Basic',
      type: 'enum',
      allowedValues: ['attack_surface_map', 'markdown', 'json', 'csv', 'txt'],
      default: 'attack_surface_map',
      helpText: 'Attack Surface Map produces a ranked, deduplicated recon-only Markdown report.',
    },
    {
      key: 'filename',
      label: 'Filename (without extension)',
      group: 'Basic',
      type: 'string',
      default: 'attack-surface-map',
      placeholder: 'recon-report',
      helpText: 'Base filename used when downloading the report.',
    },
    {
      key: 'itemTypeFilter',
      label: 'Plain text item type',
      group: 'Advanced',
      type: 'enum',
      allowedValues: ['all', 'host', 'url', 'endpoint', 'param', 'port', 'finding', 'secret', 'asn'],
      default: 'all',
      helpText: 'Optional filter when exporting a plain text list for a single item type.',
    },
  ],
  requiredApiKeys: [],
  defaultRate: null,
  notes: 'Never exports raw secrets or workspace API keys.',
  provenance: {
    installRecipeId: null,
    installMethod: 'none',
    installSource: 'built-in',
    verifiedOn: '2026-12-09',
    verifiedVersion: '1.0.0',
    requiresRoot: false,
  },
  summarizeConfig(cfg) {
    return `${String(cfg.format ?? 'attack_surface_map')} -> ${String(cfg.filename ?? 'attack-surface-map')}`;
  },
});
