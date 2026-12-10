import { validateNodeManifest, type NodeManifest } from './schema';
import { extractValidDomains, finalizeManifestCommand } from './commandBuilder';
import { extractApexDomain, nowIso } from './parserHelpers';
import { buildSafeCommand } from '../../src/shared/safeCommand';
import type { ParseOutputOptions, ReconItem } from '../../src/shared/types';

export const subzyManifest: NodeManifest = validateNodeManifest({
  id: 'subzy',
  label: 'subzy',
  description: 'Read-only subdomain takeover fingerprint checker (detects dangling CNAMEs and unclaimed SaaS endpoints; never claims resources).',
  category: 'Takeover and hijack',
  legacyCategory: 'Scan',
  riskClass: 'active-light',
  binary: 'subzy',
  executionKind: 'cli',
  manDocUrl: 'https://github.com/PentestPad/subzy',
  manIsExternal: true,
  installRecipeId: 'subzy',
  minVersion: '1.1.0',
  inputTypes: ['domain', 'host'],
  outputItemType: 'finding',
  outputSchema: {
    summary: 'Potential dangling subdomain takeover findings (check-only).',
    fields: [
      { path: 'type', type: '"finding"', description: 'Finding item type' },
      { path: 'value', type: 'string', description: 'Subdomain and matched takeover fingerprint' },
      { path: 'meta.service', type: 'string', description: 'Matched SaaS/cloud provider fingerprint' },
      { path: 'meta.status', type: 'string', description: 'vulnerable / edge-case' },
    ],
    sample: {
      type: 'finding',
      value: '[high] Subdomain takeover candidate: blog.example.com (GitHub Pages)',
      source: 'subzy',
      firstSeen: '2026-12-09T12:00:00.000Z',
      meta: { host: 'blog.example.com', service: 'GitHub Pages', status: 'vulnerable' },
    },
  },
  options: [
    {
      key: 'https',
      label: 'Check HTTPS (--https)',
      group: 'Basic',
      type: 'bool',
      flag: '--https',
      flagMode: 'presence',
      default: true,
      helpText: 'Test targets over HTTPS in addition to HTTP.',
    },
    {
      key: 'hideFails',
      label: 'Hide non-vulnerable hosts (--hide_fails)',
      group: 'Basic',
      type: 'bool',
      flag: '--hide_fails',
      flagMode: 'presence',
      default: true,
      helpText: 'Only emit potential takeover candidates.',
    },
    {
      key: 'concurrency',
      label: 'Concurrency (--concurrency)',
      group: 'Performance',
      type: 'int',
      flag: '--concurrency',
      range: { min: 1, max: 50 },
      default: 10,
      helpText: 'Concurrent takeover checks.',
    },
    {
      key: 'timeoutSec',
      label: 'Timeout (--timeout sec)',
      group: 'Performance',
      type: 'int',
      flag: '--timeout',
      range: { min: 3, max: 30 },
      default: 10,
      helpText: 'HTTP timeout per target.',
    },
  ],
  requiredApiKeys: [],
  defaultRate: 10,
  notes: 'Check-only. Never registers or claims third-party accounts or domains.',
  provenance: {
    installRecipeId: 'subzy',
    installMethod: 'go',
    installSource: 'https://github.com/PentestPad/subzy',
    verifiedOn: '2026-12-09',
    verifiedVersion: 'v1.1.x',
    minGoVersion: '1.21',
    requiresRoot: false,
  },
  tool: {
    binary: 'subzy',
    versionArgs: ['--help'],
    versionRegex: 'subzy|run',
    githubRepo: 'PentestPad/subzy',
    recipes: [
      {
        id: 'go-install',
        method: 'go',
        label: 'go install github.com/PentestPad/subzy@latest',
        command: buildSafeCommand({
          binary: 'go',
          args: ['install', '-v', 'github.com/PentestPad/subzy@latest'],
          timeoutSec: 300,
        }),
      },
    ],
  },
  summarizeConfig(cfg) {
    return `check-only · ${Number(cfg.concurrency ?? 10)} threads${cfg.https !== false ? ' · https' : ''}`;
  },
  buildCommand(cfg, input, ctx) {
    const domains = extractValidDomains(input, 'subzy');
    const args: string[] = [
      'run',
      '--targets',
      '/dev/stdin',
      '--concurrency',
      String(Number(cfg.concurrency ?? 10)),
      '--timeout',
      String(Number(cfg.timeoutSec ?? 10)),
    ];
    if (cfg.https !== false) args.push('--https');
    if (cfg.hideFails !== false) args.push('--hide_fails');
    return finalizeManifestCommand({
      manifest: subzyManifest,
      binary: 'subzy',
      args,
      stdinLines: domains,
      timeoutSec: 300,
      ctx,
    });
  },
  async *parseOutput(stdout: AsyncIterable<string>, sourceNode: string, options?: ParseOutputOptions): AsyncIterable<ReconItem> {
    const ts = nowIso();
    for await (const rawLine of stdout) {
      const line = rawLine.replace(/\x1b\[[0-9;]*m/g, '').trim();
      if (!line) continue;
      // Match "[ VULNERABLE ] - sub.example.com [ ServiceName ]"
      const m = line.match(/\[\s*VULNERABLE\s*]\s*[-:]?\s*([a-zA-Z0-9._-]+)(?:\s*\[\s*([^\]]+)\s*])?/i);
      if (m) {
        const host = m[1]!.toLowerCase();
        const service = m[2]?.trim() || 'Unknown Provider';
        yield {
          key: `finding:subzy:${host}`,
          kind: 'finding',
          type: 'finding',
          value: `[high] Subdomain takeover candidate: ${host} (${service})`,
          rootDomain: extractApexDomain(host),
          source: sourceNode,
          sources: [sourceNode],
          firstSeen: ts,
          meta: { host, service, status: 'vulnerable', templateId: 'subzy-takeover', severity: 'high', matchedAt: host },
          metadata: { severity: 'high', templateId: 'subzy-takeover', matchedAt: host, tags: ['takeover'] },
        };
      } else if (/ERROR|FAIL/i.test(line) && !/NOT VULNERABLE/i.test(line)) {
        options?.onMalformedLine?.(line, 'Error line from subzy');
      }
    }
  },
});
