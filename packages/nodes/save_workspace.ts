import { validateNodeManifest, type NodeManifest } from './schema';

export const saveWorkspaceManifest: NodeManifest = validateNodeManifest({
  id: 'save_workspace',
  label: 'Save Snapshot & Diff',
  description: 'Saves the run output as a workspace baseline snapshot and computes newly discovered vs removed assets.',
  category: 'Utilities',
  legacyCategory: 'Output',
  riskClass: 'passive',
  binary: null,
  executionKind: 'local',
  manDocUrl: 'reconflow://docs/save_workspace',
  manIsExternal: false,
  installRecipeId: null,
  minVersion: null,
  inputTypes: ['domain', 'host', 'url', 'endpoint', 'param', 'port', 'tech', 'finding', 'secret', 'screenshot', 'asn'],
  outputItemType: 'host',
  outputSchema: {
    summary: 'Emits newly discovered items compared against the prior completed run.',
    fields: [{ path: 'value', type: 'string', description: 'Newly discovered asset value' }],
    sample: { type: 'host', value: 'new-beta.example.com', source: 'Save Snapshot & Diff', firstSeen: '2026-12-09T12:00:00.000Z', meta: {} },
  },
  options: [
    {
      key: 'label',
      label: 'Snapshot label',
      group: 'Basic',
      type: 'string',
      default: 'baseline',
      placeholder: 'weekly-baseline',
      helpText: 'Label attached to this saved workspace baseline.',
    },
  ],
  requiredApiKeys: [],
  defaultRate: null,
  notes: 'Enables continuous recon diffing across scheduled runs.',
  provenance: {
    installRecipeId: null,
    installMethod: 'none',
    installSource: 'built-in',
    verifiedOn: '2026-12-09',
    verifiedVersion: '1.0.0',
    requiresRoot: false,
  },
  summarizeConfig(cfg) {
    return `snapshot "${String(cfg.label ?? 'baseline')}"`;
  },
});
