import { validateNodeManifest, type NodeManifest } from './schema';

export const triggerTelegramManifest: NodeManifest = validateNodeManifest({
  id: 'trigger_telegram',
  label: 'Telegram trigger',
  description: 'Starts the workflow when an allowlisted Telegram chat sends a strict command (e.g. /recon example.com) to your BotFather bot.',
  category: 'Triggers',
  legacyCategory: 'Trigger',
  riskClass: 'none',
  isTrigger: true,
  binary: null,
  executionKind: 'local',
  manDocUrl: 'https://core.telegram.org/bots/api',
  manIsExternal: true,
  installRecipeId: null,
  minVersion: null,
  inputTypes: [],
  outputItemType: 'trigger',
  outputSchema: {
    summary: 'Emits one trigger envelope from an allowlisted Telegram chat ID with scope-checked targets.',
    fields: [
      { path: 'source', type: '"telegram"', description: 'Trigger source type' },
      { path: 'receivedAt', type: 'string', description: 'ISO-8601 UTC message receipt time' },
      { path: 'sourceIdMasked', type: 'string', description: 'Masked Telegram chat ID' },
      { path: 'targetsFromPayload', type: 'string[]', description: 'Validated targets parsed from strict command format' },
    ],
    sample: { source: 'telegram', receivedAt: '2026-12-10T12:00:00.000Z', sourceIdMasked: '12••••89', payload: { command: '/recon' }, targetsFromPayload: ['example.com'] },
  },
  options: [
    {
      key: 'allowedChatIds',
      label: 'Allowed chat IDs (required)',
      group: 'Basic',
      type: 'string',
      default: '',
      placeholder: '123456789, -1009876543210',
      helpText: 'Required comma-separated list of numeric Telegram chat IDs permitted to trigger runs.',
    },
    {
      key: 'commandPrefix',
      label: 'Command prefix',
      group: 'Basic',
      type: 'string',
      default: '/recon',
      placeholder: '/recon',
      helpText: 'Strict command format: "<prefix> <domain>". All other messages are ignored.',
    },
    {
      key: 'allowPayloadTargets',
      label: 'Accept targets from command',
      group: 'Basic',
      type: 'bool',
      default: true,
      helpText: 'Targets supplied in chat commands are strictly checked against workflow scope; empty scope blocks activation.',
    },
    {
      key: 'replyWithStatus',
      label: 'Reply with short status only',
      group: 'Basic',
      type: 'bool',
      default: true,
      helpText: 'Sends "Run started" and "Done: N items, M new" only — never raw findings or secrets.',
    },
    {
      key: 'transportMode',
      label: 'Delivery mode',
      group: 'Advanced',
      type: 'enum',
      allowedValues: ['long_polling', 'webhook'],
      default: 'long_polling',
      helpText: 'Use Long Polling for self-hosted instances without a public HTTPS URL, or Webhook when publicly reachable.',
    },
    {
      key: 'enabled',
      label: 'Bot trigger active',
      group: 'Basic',
      type: 'bool',
      default: false,
      helpText: 'Requires an encrypted Telegram Bot Token in Settings -> API Keys and at least one allowed chat ID.',
    },
  ],
  requiredApiKeys: [
    {
      id: 'telegram_bot_token',
      label: 'Telegram Bot Token (BotFather)',
      envVar: 'TELEGRAM_BOT_TOKEN',
      providerUrl: 'https://t.me/BotFather',
      required: true,
      description: 'Encrypted BotFather token used for Telegram trigger polling/webhook and short status replies.',
      delivery: 'env',
    },
  ],
  defaultRate: null,
  notes: 'Requires a user-created BotFather token stored in the encrypted vault and an explicit allowlist of chat IDs. Never sends raw findings or secrets in chat replies.',
  provenance: {
    installRecipeId: null,
    installMethod: 'built-in',
    installSource: 'https://core.telegram.org/bots/api',
    verifiedOn: '2026-12-10',
    verifiedVersion: 'Bot API 7.x',
    requiresRoot: false,
  },
  summarizeConfig(cfg) {
    const cmd = String(cfg.commandPrefix ?? '/recon');
    const chats = String(cfg.allowedChatIds ?? '')
      .split(/[\s,;]+/)
      .filter(Boolean).length;
    const mode = cfg.transportMode === 'webhook' ? 'webhook' : 'long-poll';
    return `${cmd} · ${chats} chat${chats === 1 ? '' : 's'} · ${mode}`;
  },
});
