import { validateNodeManifest, type NodeManifest } from './schema';

export const triggerManualManifest: NodeManifest = validateNodeManifest({
  id: 'trigger_manual',
  label: 'Manual trigger',
  description: 'Starts the workflow when you click Run. Default entry point with zero setup.',
  category: 'Triggers',
  legacyCategory: 'Trigger',
  riskClass: 'none',
  isTrigger: true,
  binary: null,
  executionKind: 'local',
  manDocUrl: 'reconflow://docs/trigger_manual',
  manIsExternal: false,
  installRecipeId: null,
  minVersion: null,
  inputTypes: [],
  outputItemType: 'trigger',
  outputSchema: {
    summary: 'Emits one trigger envelope recording the manual start timestamp.',
    fields: [
      { path: 'source', type: '"manual"', description: 'Trigger source type' },
      { path: 'receivedAt', type: 'string', description: 'ISO-8601 UTC start timestamp' },
      { path: 'targetsFromPayload', type: 'string[]', description: 'Always empty for manual trigger' },
    ],
    sample: { source: 'manual', receivedAt: '2026-12-10T12:00:00.000Z', payload: {}, targetsFromPayload: [] },
  },
  options: [
    {
      key: 'note',
      label: 'Run note (optional)',
      group: 'Basic',
      type: 'string',
      default: '',
      placeholder: 'e.g. Weekly scope check',
      helpText: 'Optional label recorded in the run trigger metadata.',
    },
  ],
  requiredApiKeys: [],
  defaultRate: null,
  notes: 'Starts the workflow on demand when the user clicks Run. Never contacts any target.',
  provenance: {
    installRecipeId: null,
    installMethod: 'none',
    installSource: 'built-in',
    verifiedOn: '2026-12-10',
    verifiedVersion: '1.0.0',
    requiresRoot: false,
  },
  summarizeConfig(cfg) {
    const note = String(cfg.note ?? '').trim();
    return note ? `manual · ${note}` : 'Click Run to start';
  },
});
