import { validateNodeManifest, type NodeManifest } from './schema';
import { extractValidUrls, finalizeManifestCommand } from './commandBuilder';
import { extractApexDomain, nowIso } from './parserHelpers';
import { buildSafeCommand } from '../../src/shared/safeCommand';
import type { ParseOutputOptions, ReconItem } from '../../src/shared/types';

export const gowitnessManifest: NodeManifest = validateNodeManifest({
  id: 'gowitness',
  label: 'gowitness',
  description: 'Headless Chrome visual screenshot triage returning lightweight metadata JSON (file ref, hash, title); thumbnails load on demand.',
  category: 'Screenshots',
  legacyCategory: 'Transform',
  riskClass: 'active-light',
  binary: 'gowitness',
  executionKind: 'cli',
  manDocUrl: 'https://github.com/sensepost/gowitness/wiki',
  manIsExternal: true,
  installRecipeId: 'gowitness',
  minVersion: '3.0.0',
  inputTypes: ['host', 'url'],
  outputItemType: 'screenshot',
  outputSchema: {
    summary: 'Screenshot metadata envelopes (URL, HTTP status, title, server-side file reference, and perceptual/image hash). Raw PNG bytes are never embedded in run JSON.',
    fields: [
      { path: 'type', type: '"screenshot"', description: 'Screenshot item type' },
      { path: 'value', type: 'string', description: 'Captured URL' },
      { path: 'meta.fileRef', type: 'string', description: 'Allowlisted artifact path on recon server' },
      { path: 'meta.hash', type: 'string', description: 'Screenshot hash for visual grouping' },
      { path: 'meta.title', type: 'string?', description: 'Rendered page title' },
    ],
    sample: {
      type: 'screenshot',
      value: 'https://portal.example.com/',
      source: 'gowitness',
      firstSeen: '2026-12-09T12:00:00.000Z',
      meta: { fileRef: 'screenshots/https---portal.example.com.png', hash: 'a1b2c3d4', title: 'Portal Sign In', statusCode: 200 },
    },
  },
  options: [
    {
      key: 'threads',
      label: 'Concurrent tabs (-t)',
      group: 'Performance',
      type: 'int',
      flag: '-t',
      range: { min: 1, max: 12 },
      default: 4,
      helpText: 'Number of concurrent Chromium browser tabs.',
    },
    {
      key: 'timeoutSec',
      label: 'Page load timeout (--timeout sec)',
      group: 'Performance',
      type: 'int',
      flag: '--timeout',
      range: { min: 5, max: 60 },
      default: 15,
      helpText: 'Seconds to wait for page rendering.',
    },
    {
      key: 'fullPage',
      label: 'Full page capture (--screenshot-fullpage)',
      group: 'Advanced',
      type: 'bool',
      flag: '--screenshot-fullpage',
      flagAliases: ['-F', '--fullpage'],
      flagMode: 'presence',
      default: false,
      helpText: 'Capture full scrollable height instead of viewport only.',
    },
  ],
  requiredApiKeys: [],
  defaultRate: 4,
  notes: 'Requires Chrome/Chromium on the recon server. Handles v3 ("scan file") vs v2 ("file") via version probe. Thumbnails are fetched on demand via allowlisted artifact job.',
  provenance: {
    installRecipeId: 'gowitness',
    installMethod: 'go',
    installSource: 'https://github.com/sensepost/gowitness',
    verifiedOn: '2026-12-09',
    verifiedVersion: 'v3.0.x',
    minGoVersion: '1.22',
    requiresRoot: false,
    systemPackages: ['chromium'],
  },
  tool: {
    binary: 'gowitness',
    versionArgs: ['version'],
    versionRegex: 'v?([0-9]+\\.[0-9]+\\.[0-9]+)',
    githubRepo: 'sensepost/gowitness',
    recipes: [
      {
        id: 'go-install',
        method: 'go',
        label: 'go install github.com/sensepost/gowitness@latest',
        command: buildSafeCommand({
          binary: 'go',
          args: ['install', '-v', 'github.com/sensepost/gowitness@latest'],
          timeoutSec: 360,
        }),
      },
    ],
  },
  summarizeConfig(cfg) {
    return `${Number(cfg.threads ?? 4)} tabs · ${Number(cfg.timeoutSec ?? 15)}s timeout · metadata JSON`;
  },
  buildCommand(cfg, input, ctx) {
    const urls = extractValidUrls(input, 'gowitness', true).slice(0, 100);
    const isV2 = Boolean(ctx?.detectedVersion && /^v?2\./.test(ctx.detectedVersion));
    const args: string[] = isV2
      ? ['file', '-f', '-', '--timeout', String(Number(cfg.timeoutSec ?? 15)), '--threads', String(Number(cfg.threads ?? 4))]
      : [
          'scan',
          'file',
          '-f',
          '-',
          '--write-jsonl',
          '--write-jsonl-file',
          '/dev/stdout',
          '--screenshot-path',
          'screenshots',
          '-t',
          String(Number(cfg.threads ?? 4)),
          '--timeout',
          String(Number(cfg.timeoutSec ?? 15)),
        ];
    if (cfg.fullPage) args.push(isV2 ? '-F' : '--screenshot-fullpage');
    return finalizeManifestCommand({
      manifest: gowitnessManifest,
      binary: 'gowitness',
      args,
      stdinLines: urls,
      timeoutSec: 420,
      ctx,
    });
  },
  async *parseOutput(stdout: AsyncIterable<string>, sourceNode: string, options?: ParseOutputOptions): AsyncIterable<ReconItem> {
    const seen = new Set<string>();
    const ts = nowIso();
    for await (const rawLine of stdout) {
      const line = rawLine.trim();
      if (!line) continue;
      if (!line.startsWith('{')) {
        options?.onMalformedLine?.(line, 'Non-JSON line from gowitness');
        continue;
      }
      try {
        const obj = JSON.parse(line) as Record<string, unknown>;
        const url = String(obj.url ?? obj.final_url ?? '').trim();
        if (!url || seen.has(url)) continue;
        seen.add(url);
        let host = url;
        try {
          host = new URL(url).hostname;
        } catch {
          // ignore
        }
        const fileRef = String(obj.file_name ?? obj.filename ?? obj.screenshot_path ?? '').replace(/\.\./g, '');
        const hash = String(obj.perception_hash ?? obj.hash ?? '');
        const title = String(obj.title ?? '');
        const statusCode = typeof obj.response_code === 'number' ? obj.response_code : undefined;
        yield {
          key: `screenshot:${url}`,
          kind: 'screenshot',
          type: 'screenshot',
          value: url,
          rootDomain: extractApexDomain(host),
          source: sourceNode,
          sources: [sourceNode],
          firstSeen: ts,
          meta: {
            url,
            fileRef,
            hash,
            title,
            statusCode,
          },
          metadata: {
            title,
            statusCode,
            probeableHost: host,
            assetClass: 'target_asset',
          },
        };
      } catch {
        options?.onMalformedLine?.(line, 'Malformed JSON line from gowitness');
      }
    }
  },
});
