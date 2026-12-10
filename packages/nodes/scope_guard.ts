import { validateNodeManifest, type NodeManifest } from './schema';

export const scopeGuardManifest: NodeManifest = validateNodeManifest({
  id: 'scope_guard',
  label: 'Scope Guard',
  description: 'Explicitly filters items against workflow scope plus optional extra out-of-scope rules.',
  category: 'Utilities',
  legacyCategory: 'Input',
  riskClass: 'passive',
  binary: null,
  executionKind: 'local',
  manDocUrl: 'reconflow://docs/scope_guard',
  manIsExternal: false,
  installRecipeId: null,
  minVersion: null,
  inputTypes: ['domain', 'host', 'url', 'endpoint', 'param', 'port', 'tech', 'finding', 'secret', 'screenshot', 'asn'],
  outputItemType: 'host',
  outputSchema: {
    summary: 'Passes only in-scope items and logs dropped out-of-scope items to the audit trail.',
    fields: [
      { path: 'value', type: 'string', description: 'In-scope asset value' },
      { path: 'meta.scopeChecked', type: 'boolean', description: 'Confirmed in-scope marker' },
    ],
    sample: { type: 'host', value: 'api.example.com', source: 'Scope Guard', firstSeen: '2026-12-09T12:00:00.000Z', meta: { scopeChecked: true } },
  },
  options: [
    {
      key: 'extraOutOfScope',
      label: 'Extra out-of-scope patterns',
      group: 'Basic',
      type: 'list',
      default: '',
      placeholder: 'prod-payments.example.com,*.thirdparty.net',
      helpText: 'Additional comma-separated domains/patterns blocked at this stage.',
    },
    {
      key: 'logDropped',
      label: 'Log dropped items',
      group: 'Advanced',
      type: 'bool',
      default: true,
      helpText: 'Record every dropped out-of-scope item in run logs and audit trail.',
    },
  ],
  requiredApiKeys: [],
  defaultRate: null,
  notes: 'Scope enforcement also runs automatically before and after every tool node.',
  provenance: {
    installRecipeId: null,
    installMethod: 'none',
    installSource: 'built-in',
    verifiedOn: '2026-12-09',
    verifiedVersion: '1.0.0',
    requiresRoot: false,
  },
  summarizeConfig(cfg) {
    const extra = String(cfg.extraOutOfScope ?? '').trim();
    return extra ? `extra block: ${extra.slice(0, 32)}` : 'workspace scope rules';
  },
});
