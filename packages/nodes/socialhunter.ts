import { validateNodeManifest, type NodeManifest } from './schema';
import { extractValidUrls, finalizeManifestCommand } from './commandBuilder';
import { extractApexDomain, nowIso } from './parserHelpers';
import { buildSafeCommand } from '../../src/shared/safeCommand';
import type { ParseOutputOptions, ReconItem } from '../../src/shared/types';

export const socialhunterManifest: NodeManifest = validateNodeManifest({
  id: 'socialhunter',
  label: 'socialhunter',
  description: 'Check-only scanner detecting broken or unclaimed social media profile links embedded on target web pages.',
  category: 'Takeover and hijack',
  legacyCategory: 'Scan',
  riskClass: 'active-light',
  binary: 'socialhunter',
  executionKind: 'cli',
  manDocUrl: 'https://github.com/utkusen/socialhunter',
  manIsExternal: true,
  installRecipeId: 'socialhunter',
  minVersion: '0.1.0',
  inputTypes: ['host', 'url'],
  outputItemType: 'finding',
  outputSchema: {
    summary: 'Broken social link hijack leads (check-only).',
    fields: [
      { path: 'type', type: '"finding"', description: 'Finding item type' },
      { path: 'value', type: 'string', description: 'Page URL and broken social link' },
      { path: 'meta.brokenLink', type: 'string', description: 'Unclaimed social profile URL' },
    ],
    sample: {
      type: 'finding',
      value: '[low] Broken social link on https://www.example.com -> https://twitter.com/old_handle',
      source: 'socialhunter',
      firstSeen: '2026-12-09T12:00:00.000Z',
      meta: { pageUrl: 'https://www.example.com', brokenLink: 'https://twitter.com/old_handle' },
    },
  },
  options: [
    {
      key: 'workers',
      label: 'Workers (-w)',
      group: 'Performance',
      type: 'int',
      flag: '-w',
      range: { min: 1, max: 15 },
      default: 5,
      helpText: 'Concurrent page crawl workers.',
    },
    {
      key: 'timeoutSec',
      label: 'Execution timeout (sec)',
      group: 'Performance',
      type: 'int',
      range: { min: 15, max: 300 },
      default: 180,
      helpText: 'Maximum run duration in seconds.',
    },
  ],
  requiredApiKeys: [],
  defaultRate: 5,
  notes: 'Check-only. Note: upstream utkusen/socialhunter repo is archived; install works via go install.',
  provenance: {
    installRecipeId: 'socialhunter',
    installMethod: 'go',
    installSource: 'https://github.com/utkusen/socialhunter',
    verifiedOn: '2026-12-09',
    verifiedVersion: 'latest (archived upstream)',
    minGoVersion: '1.21',
    requiresRoot: false,
  },
  tool: {
    binary: 'socialhunter',
    versionArgs: ['-h'],
    versionRegex: 'socialhunter|workers',
    githubRepo: 'utkusen/socialhunter',
    recipes: [
      {
        id: 'go-install',
        method: 'go',
        label: 'go install github.com/utkusen/socialhunter@latest',
        command: buildSafeCommand({
          binary: 'go',
          args: ['install', 'github.com/utkusen/socialhunter@latest'],
          timeoutSec: 240,
        }),
      },
    ],
  },
  summarizeConfig(cfg) {
    return `check-only · ${Number(cfg.workers ?? 5)} workers`;
  },
  buildCommand(cfg, input, ctx) {
    const urls = extractValidUrls(input, 'socialhunter', true);
    const args: string[] = ['-f', '/dev/stdin', '-w', String(Number(cfg.workers ?? 5))];
    return finalizeManifestCommand({
      manifest: socialhunterManifest,
      binary: 'socialhunter',
      args,
      stdinLines: urls,
      timeoutSec: Number(cfg.timeoutSec ?? 180),
      ctx,
    });
  },
  async *parseOutput(stdout: AsyncIterable<string>, sourceNode: string, options?: ParseOutputOptions): AsyncIterable<ReconItem> {
    const ts = nowIso();
    for await (const rawLine of stdout) {
      const line = rawLine.replace(/\x1b\[[0-9;]*m/g, '').trim();
      if (!line) continue;
      // Typical format: "Takeover Possible! https://example.com -> https://twitter.com/dead"
      const m = line.match(/(https?:\/\/\S+).*?(https?:\/\/(?:twitter|x|facebook|instagram|tiktok|linkedin|youtube|github)\.com\/\S+)/i);
      if (m) {
        const pageUrl = m[1]!;
        const brokenLink = m[2]!;
        let host = pageUrl;
        try {
          host = new URL(pageUrl).hostname;
        } catch {
          // ignore
        }
        yield {
          key: `finding:social:${pageUrl}:${brokenLink}`,
          kind: 'finding',
          type: 'finding',
          value: `[low] Broken social link on ${pageUrl} -> ${brokenLink}`,
          rootDomain: extractApexDomain(host),
          source: sourceNode,
          sources: [sourceNode],
          firstSeen: ts,
          meta: { pageUrl, brokenLink, templateId: 'social-link-hijack', severity: 'low', matchedAt: pageUrl },
          metadata: { severity: 'low', templateId: 'social-link-hijack', matchedAt: pageUrl, tags: ['hijack', 'social'] },
        };
      } else if (/error|panic/i.test(line)) {
        options?.onMalformedLine?.(line, 'Error line from socialhunter');
      }
    }
  },
});
