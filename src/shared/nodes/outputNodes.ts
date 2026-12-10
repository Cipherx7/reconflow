import { buildAttackSurfaceMapMarkdown } from '../../../packages/nodes/parserHelpers';
import { ExportConfigSchema, WebhookConfigSchema, SaveWorkspaceConfigSchema } from '../schemas';
import type { ReconItem, ReconNodePlugin } from '../types';
import type { z } from 'zod';

type ExportCfg = z.infer<typeof ExportConfigSchema>;
type WebhookCfg = z.infer<typeof WebhookConfigSchema>;
type SaveWorkspaceCfg = z.infer<typeof SaveWorkspaceConfigSchema>;

export function formatItemsExport(
  items: ReconItem[],
  format: ExportCfg['format'] | 'attack_surface_map',
  workflowName: string,
  itemTypeFilter?: string,
): string {
  const filtered =
    itemTypeFilter && itemTypeFilter !== 'all'
      ? items.filter((i) => i.kind === itemTypeFilter || i.type === itemTypeFilter)
      : items;

  if (format === 'attack_surface_map') {
    return buildAttackSurfaceMapMarkdown(filtered, workflowName);
  }
  if (format === 'json') {
    return JSON.stringify(filtered, null, 2);
  }
  if (format === 'txt') {
    return filtered.map((i) => i.value).join('\n');
  }
  if (format === 'csv') {
    const header = ['kind', 'value', 'rootDomain', 'sources', 'statusCode', 'severity', 'firstSeen'];
    const escCsv = (s: unknown) => `"${String(s ?? '').replace(/"/g, '""')}"`;
    const rows = filtered.map((i) =>
      [
        i.kind,
        i.value,
        i.rootDomain ?? '',
        i.sources.join('|'),
        i.metadata?.statusCode ?? '',
        i.metadata?.severity ?? '',
        i.firstSeen,
      ]
        .map(escCsv)
        .join(','),
    );
    return [header.join(','), ...rows].join('\n');
  }

  // Markdown report
  const byKind = new Map<string, ReconItem[]>();
  for (const i of items) {
    const list = byKind.get(i.kind) ?? [];
    list.push(i);
    byKind.set(i.kind, list);
  }
  const lines: string[] = [
    `# ReconFlow Report — ${workflowName}`,
    '',
    `Generated: ${new Date().toISOString()}`,
    `Total unique items: ${items.length}`,
    '',
  ];
  for (const [kind, list] of byKind.entries()) {
    lines.push(`## ${kind} (${list.length})`, '');
    for (const item of list.slice(0, 200)) {
      const extra = item.metadata?.statusCode
        ? ` [${item.metadata.statusCode}${item.metadata.title ? ` · ${item.metadata.title}` : ''}]`
        : item.metadata?.severity
          ? ` [${item.metadata.severity.toUpperCase()}]`
          : '';
      lines.push(`- \`${item.value}\`${extra} — via ${item.sources.join(', ')}`);
    }
    if (list.length > 200) {
      lines.push(`- ... and ${list.length - 200} more`);
    }
    lines.push('');
  }
  return lines.join('\n');
}

export const exportNode: ReconNodePlugin<ExportCfg> = {
  type: 'export',
  category: 'Output',
  label: 'Export',
  description: 'Render collected assets and findings as JSON, CSV, TXT, or Markdown report.',
  docs: {
    man: 'internal://export',
    isExternal: false,
    help: 'Converts canonical JSON item envelopes into a downloadable JSON, CSV, plain-text (TXT), or Markdown report. Tool nodes always emit JSON internally; use Export when you need flat text, spreadsheets, or human-readable reports.',
    example: 'format: "markdown" · filename: "recon-report"',
  },
  requiresServer: false,
  configSchema: ExportConfigSchema,
  defaultConfig: {
    format: 'markdown',
    filename: 'recon-report',
    includeMetadata: true,
  },
  fields: [
    { key: 'format', label: 'Output format', type: 'select', options: ['markdown', 'json', 'csv', 'txt'] },
    { key: 'filename', label: 'Base filename', type: 'text', placeholder: 'recon-report' },
    { key: 'includeMetadata', label: 'Include tool provenance & metadata', type: 'boolean' },
  ],
  inputs: [{ id: 'in', label: 'items', type: 'any', multiple: true }],
  outputs: [],
  summarizeConfig(cfg) {
    const ext = cfg.format === 'markdown' ? 'md' : cfg.format;
    return `${cfg.filename}.${ext}`;
  },
};

export const webhookNode: ReconNodePlugin<WebhookCfg> = {
  type: 'webhook',
  category: 'Output',
  label: 'Notify',
  description: 'Send Webhook, Slack, Discord, or Telegram alerts (new findings only by default).',
  docs: {
    man: 'internal://webhook',
    isExternal: false,
    help: 'Dispatches alerts over HTTPS to Slack, Discord, Telegram, or a custom webhook when items match the configured minimum severity. Enable diff-only mode to alert strictly on newly discovered findings.',
    example: 'channel: "slack" · minSeverity: "medium" · onlyNewFindings: true',
  },
  requiresServer: false,
  configSchema: WebhookConfigSchema,
  defaultConfig: {
    channel: 'slack',
    endpointUrl: '',
    onlyNewFindings: true,
    minSeverity: 'medium',
  },
  fields: [
    { key: 'channel', label: 'Channel', type: 'select', options: ['slack', 'discord', 'telegram', 'webhook'] },
    { key: 'endpointUrl', label: 'HTTPS webhook URL', type: 'text', placeholder: 'https://hooks.slack.com/services/...' },
    { key: 'onlyNewFindings', label: 'Only notify on newly discovered items (diff)', type: 'boolean' },
    { key: 'minSeverity', label: 'Minimum finding severity', type: 'select', options: ['info', 'low', 'medium', 'high', 'critical'] },
  ],
  inputs: [{ id: 'in', label: 'findings / items', type: 'any', multiple: true }],
  outputs: [],
  summarizeConfig(cfg) {
    return `${cfg.channel} · >= ${cfg.minSeverity}${cfg.onlyNewFindings ? ' · diff only' : ''}`;
  },
};

export const saveWorkspaceNode: ReconNodePlugin<SaveWorkspaceCfg> = {
  type: 'save_workspace',
  category: 'Output',
  label: 'Save to workspace',
  description: 'Persist snapshot and compute diff against the previous run (new/removed assets).',
  docs: {
    man: 'internal://save_workspace',
    isExternal: false,
    help: 'Records a named run baseline inside the workspace and computes an asset diff against the previous completed run so scheduled monitoring workflows only surface newly appeared hosts, URLs, or findings.',
    example: 'label: "daily-baseline" · computeDiff: true',
  },
  requiresServer: false,
  configSchema: SaveWorkspaceConfigSchema,
  defaultConfig: {
    label: 'baseline',
    computeDiff: true,
    notifyOnNewCount: 1,
  },
  fields: [
    { key: 'label', label: 'Snapshot label', type: 'text', placeholder: 'daily-monitor' },
    { key: 'computeDiff', label: 'Diff against previous run', type: 'boolean' },
    { key: 'notifyOnNewCount', label: 'Flag when new assets >=', type: 'number', min: 0, max: 10000 },
  ],
  inputs: [{ id: 'in', label: 'items', type: 'any', multiple: true }],
  outputs: [{ id: 'out', label: 'new items', type: 'any' }],
  summarizeConfig(cfg) {
    return `${cfg.label}${cfg.computeDiff ? ' · diff' : ''}`;
  },
};
