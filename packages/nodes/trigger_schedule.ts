import { validateNodeManifest, type NodeManifest } from './schema';

export const triggerScheduleManifest: NodeManifest = validateNodeManifest({
  id: 'trigger_schedule',
  label: 'Schedule trigger',
  description: 'Runs this workflow on a recurring cadence using a time-bounded 30-day schedule grant.',
  category: 'Triggers',
  legacyCategory: 'Trigger',
  riskClass: 'none',
  isTrigger: true,
  binary: null,
  executionKind: 'local',
  manDocUrl: 'reconflow://docs/trigger_schedule',
  manIsExternal: false,
  installRecipeId: null,
  minVersion: null,
  inputTypes: [],
  outputItemType: 'trigger',
  outputSchema: {
    summary: 'Emits one trigger envelope with the scheduled run timestamp and cron cadence.',
    fields: [
      { path: 'source', type: '"schedule"', description: 'Trigger source type' },
      { path: 'receivedAt', type: 'string', description: 'Scheduled UTC execution time' },
      { path: 'payload.cron', type: 'string', description: '5-field cron expression' },
    ],
    sample: { source: 'schedule', receivedAt: '2026-12-10T02:00:00.000Z', payload: { cron: '0 2 * * *' }, targetsFromPayload: [] },
  },
  options: [
    {
      key: 'cadence',
      label: 'Cadence',
      group: 'Basic',
      type: 'enum',
      allowedValues: ['every_6h', 'every_12h', 'daily', 'weekly', 'custom'],
      default: 'daily',
      helpText: 'Preset interval or custom 5-field cron expression.',
    },
    {
      key: 'cron',
      label: 'Cron expression (UTC)',
      group: 'Basic',
      type: 'string',
      default: '0 2 * * *',
      placeholder: '0 2 * * *',
      helpText: '5-field cron expression used when Cadence is set to custom.',
    },
    {
      key: 'grantDays',
      label: 'Schedule grant expiry (days)',
      group: 'Performance',
      type: 'int',
      range: { min: 1, max: 30 },
      default: 30,
      helpText: 'Scheduled runs require re-confirmation after 30 days (existing schedule-grant policy).',
    },
    {
      key: 'enabled',
      label: 'Schedule active',
      group: 'Basic',
      type: 'bool',
      default: false,
      helpText: 'Requires workflow authorization acknowledgement before activating.',
    },
  ],
  requiredApiKeys: [],
  defaultRate: null,
  notes: 'Uses the existing 30-day schedule grant design; re-confirmation is required on expiry.',
  provenance: {
    installRecipeId: null,
    installMethod: 'none',
    installSource: 'built-in',
    verifiedOn: '2026-12-10',
    verifiedVersion: '1.0.0',
    requiresRoot: false,
  },
  summarizeConfig(cfg) {
    const cadence = String(cfg.cadence ?? 'daily');
    const cron = String(cfg.cron ?? '0 2 * * *');
    const on = Boolean(cfg.enabled);
    const label = cadence === 'custom' ? cron : cadence.replace('_', ' ');
    return `${label} · ${on ? 'active' : 'paused'}`;
  },
});
