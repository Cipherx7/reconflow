import { validateNodeManifest, type NodeManifest } from './schema';

export const javascriptManifest: NodeManifest = validateNodeManifest({
  id: 'javascript',
  label: 'JavaScript',
  description: 'Sandboxed JavaScript transform node with strict JSON envelope validation and zero network/filesystem access.',
  category: 'Utilities',
  legacyCategory: 'Transform',
  riskClass: 'passive',
  binary: null,
  executionKind: 'local',
  manDocUrl: 'reconflow://docs/javascript',
  manIsExternal: false,
  installRecipeId: null,
  minVersion: null,
  inputTypes: ['domain', 'host', 'url', 'endpoint', 'param', 'port', 'tech', 'finding', 'secret', 'screenshot', 'asn'],
  outputItemType: 'host',
  outputSchema: {
    summary: 'User-transformed array of valid ReconFlow item envelopes.',
    fields: [
      { path: 'type', type: 'string', description: 'Valid ReconFlow item type' },
      { path: 'value', type: 'string', description: 'Transformed value' },
    ],
    sample: { type: 'host', value: 'api.example.com', source: 'JavaScript', firstSeen: '2026-12-09T12:00:00.000Z', meta: {} },
  },
  options: [
    {
      key: 'code',
      label: 'Transform script',
      group: 'Basic',
      type: 'string',
      codeEditor: true,
      default: '// items: ReconItem[]\nreturn items;',
      helpText: 'Runs in an isolated Node vm sandbox with no network or filesystem access.',
    },
    {
      key: 'timeoutMs',
      label: 'Sandbox timeout (ms)',
      group: 'Performance',
      type: 'int',
      range: { min: 200, max: 15000 },
      default: 5000,
      helpText: 'Maximum execution time in milliseconds.',
    },
  ],
  requiredApiKeys: [],
  defaultRate: null,
  notes: 'Imported templates containing JavaScript nodes require explicit code review before running.',
  provenance: {
    installRecipeId: null,
    installMethod: 'none',
    installSource: 'built-in',
    verifiedOn: '2026-12-09',
    verifiedVersion: '1.0.0',
    requiresRoot: false,
  },
  summarizeConfig(cfg) {
    const lines = String(cfg.code ?? '').split('\n').length;
    return `${lines} lines · ${Number(cfg.timeoutMs ?? 5000)}ms cap`;
  },
});
