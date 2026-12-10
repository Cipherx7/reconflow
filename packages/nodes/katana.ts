import { validateNodeManifest, type NodeManifest } from './schema';
import { extractValidUrls, finalizeManifestCommand } from './commandBuilder';
import { extractApexDomain, nowIso, parseUrlParts } from './parserHelpers';
import { buildSafeCommand, validateSafeExtensions } from '../../src/shared/safeCommand';
import type { ParseOutputOptions, ReconItem } from '../../src/shared/types';

export const katanaManifest: NodeManifest = validateNodeManifest({
  id: 'katana',
  label: 'katana',
  description: 'Next-generation web crawler extracting live endpoints, forms, and JavaScript routes (headless OFF by default).',
  category: 'Crawl and URLs',
  legacyCategory: 'Recon',
  riskClass: 'active-light',
  binary: 'katana',
  executionKind: 'cli',
  manDocUrl: 'https://docs.projectdiscovery.io/tools/katana/overview',
  manIsExternal: true,
  installRecipeId: 'katana',
  minVersion: '1.1.0',
  inputTypes: ['host', 'url'],
  outputItemType: 'endpoint',
  extraOutputTypes: ['url'],
  outputSchema: {
    summary: 'Crawled endpoints and JavaScript URLs parsed from Katana JSONL output.',
    fields: [
      { path: 'type', type: '"endpoint"', description: 'Endpoint item type' },
      { path: 'value', type: 'string', description: 'Discovered endpoint URL' },
      { path: 'meta.method', type: 'string', description: 'HTTP method (GET/POST)' },
      { path: 'meta.sourceUrl', type: 'string?', description: 'Referring page or JS file' },
    ],
    sample: {
      type: 'endpoint',
      value: 'https://app.example.com/api/v2/profile',
      source: 'katana',
      firstSeen: '2026-12-09T12:00:00.000Z',
      meta: { method: 'GET', host: 'app.example.com', path: '/api/v2/profile', params: [] },
    },
  },
  options: [
    {
      key: 'depth',
      label: 'Crawl depth (-d)',
      group: 'Basic',
      type: 'int',
      flag: '-d',
      range: { min: 1, max: 6 },
      default: 2,
      helpText: 'Maximum link depth to follow.',
    },
    {
      key: 'jsCrawl',
      label: 'Parse JavaScript endpoints (-jc)',
      group: 'Basic',
      type: 'bool',
      flag: '-jc',
      flagMode: 'presence',
      default: true,
      helpText: 'Extract endpoints and paths from JavaScript files.',
    },
    {
      key: 'knownFiles',
      label: 'Check known files (-kf)',
      group: 'Basic',
      type: 'enum',
      flag: '-kf',
      allowedValues: ['none', 'robotstxt', 'sitemapxml', 'all'],
      default: 'all',
      helpText: 'Parse robots.txt and sitemap.xml for additional endpoints.',
    },
    {
      key: 'extensionFilter',
      label: 'Exclude extensions (-ef)',
      group: 'Basic',
      type: 'list',
      flag: '-ef',
      default: 'png,jpg,jpeg,gif,svg,woff,woff2,ttf,css,ico',
      placeholder: 'png,jpg,css,woff2',
      helpText: 'Skip static asset extensions during output.',
    },
    {
      key: 'rateLimit',
      label: 'Rate limit (-rl req/s)',
      group: 'Performance',
      type: 'int',
      flag: '-rl',
      range: { min: 1, max: 300 },
      default: 50,
      helpText: 'Maximum crawl requests per second.',
    },
    {
      key: 'concurrency',
      label: 'Concurrency (-c)',
      group: 'Performance',
      type: 'int',
      flag: '-c',
      range: { min: 1, max: 50 },
      default: 10,
      helpText: 'Concurrent crawler goroutines.',
    },
    {
      key: 'crawlDurationSec',
      label: 'Max crawl duration (-ct sec)',
      group: 'Performance',
      type: 'int',
      flag: '-ct',
      range: { min: 15, max: 600 },
      default: 180,
      helpText: 'Stop crawling automatically after this many seconds.',
    },
    {
      key: 'headless',
      label: 'Headless browser mode (-hl)',
      group: 'Advanced',
      type: 'bool',
      flag: '-hl',
      flagMode: 'presence',
      default: false,
      helpText: 'OFF by default. Requires Chromium installed on the recon server.',
    },
  ],
  requiredApiKeys: [],
  defaultRate: 50,
  maxRate: 300,
  notes: 'Stays strictly within input host scope. Headless mode is off by default.',
  provenance: {
    installRecipeId: 'katana',
    installMethod: 'go',
    installSource: 'https://github.com/projectdiscovery/katana',
    verifiedOn: '2026-12-09',
    verifiedVersion: 'v1.1.x',
    minGoVersion: '1.22',
    requiresRoot: false,
    systemPackages: ['build-essential'],
    notes: 'Requires CGO/build-essential when compiling from source; falls back to official GitHub release binary if unavailable.',
  },
  tool: {
    binary: 'katana',
    versionArgs: ['-version'],
    versionRegex: 'v?([0-9]+\\.[0-9]+\\.[0-9]+)',
    githubRepo: 'projectdiscovery/katana',
    recipes: [
      {
        id: 'go-install',
        method: 'go',
        label: 'CGO_ENABLED=1 go install github.com/projectdiscovery/katana/cmd/katana@latest',
        command: buildSafeCommand({
          binary: 'go',
          args: ['install', '-v', 'github.com/projectdiscovery/katana/cmd/katana@latest'],
          env: { CGO_ENABLED: '1' },
          timeoutSec: 420,
        }),
      },
    ],
  },
  summarizeConfig(cfg) {
    return `depth ${Number(cfg.depth ?? 2)}${cfg.jsCrawl !== false ? ' · js-crawl' : ''}${cfg.headless ? ' · headless' : ''} · ${Number(cfg.rateLimit ?? 50)} req/s`;
  },
  buildCommand(cfg, input, ctx) {
    const urls = extractValidUrls(input, 'katana', true);
    const args: string[] = [
      '-silent',
      '-jsonl',
      '-d',
      String(Number(cfg.depth ?? 2)),
      '-rl',
      String(Number(cfg.rateLimit ?? 50)),
      '-c',
      String(Number(cfg.concurrency ?? 10)),
      '-ct',
      `${Number(cfg.crawlDurationSec ?? 180)}s`,
    ];
    if (cfg.jsCrawl !== false) args.push('-jc');
    if (cfg.knownFiles && cfg.knownFiles !== 'none') args.push('-kf', String(cfg.knownFiles));
    const ef = validateSafeExtensions(String(cfg.extensionFilter ?? ''));
    if (ef.length > 0) args.push('-ef', ef.join(','));
    if (cfg.headless) args.push('-hl', '-nos');
    return finalizeManifestCommand({
      manifest: katanaManifest,
      binary: 'katana',
      args,
      stdinLines: urls,
      timeoutSec: Number(cfg.crawlDurationSec ?? 180) + 60,
      ctx,
    });
  },
  async *parseOutput(stdout: AsyncIterable<string>, sourceNode: string, options?: ParseOutputOptions): AsyncIterable<ReconItem> {
    const seen = new Set<string>();
    const ts = nowIso();
    for await (const rawLine of stdout) {
      const line = rawLine.trim();
      if (!line) continue;
      let endpoint = '';
      let method = 'GET';
      let sourceUrl: string | undefined;
      if (line.startsWith('{')) {
        try {
          const obj = JSON.parse(line) as { request?: { endpoint?: string; method?: string; source?: string }; endpoint?: string };
          endpoint = String(obj.request?.endpoint ?? obj.endpoint ?? '').trim();
          method = String(obj.request?.method ?? 'GET').toUpperCase();
          sourceUrl = typeof obj.request?.source === 'string' ? obj.request.source : undefined;
        } catch {
          options?.onMalformedLine?.(line, 'Malformed JSON line from katana');
          continue;
        }
      } else if (/^https?:\/\//i.test(line)) {
        endpoint = line;
      } else {
        options?.onMalformedLine?.(line, 'Unrecognized output line from katana');
        continue;
      }
      if (!endpoint || seen.has(endpoint)) continue;
      const parts = parseUrlParts(endpoint);
      if (!parts) {
        options?.onMalformedLine?.(line, 'Invalid URL from katana');
        continue;
      }
      seen.add(endpoint);
      yield {
        key: `endpoint:${endpoint}`,
        kind: 'endpoint',
        type: 'endpoint',
        value: endpoint,
        rootDomain: extractApexDomain(parts.host),
        source: sourceNode,
        sources: [sourceNode],
        firstSeen: ts,
        meta: {
          method,
          host: parts.host,
          path: parts.path,
          params: parts.params,
          ext: parts.ext,
          isJs: parts.isJs,
          sourceUrl,
        },
        metadata: {
          probeableHost: parts.host,
          params: parts.params,
          isJs: parts.isJs,
          assetClass: 'target_asset',
        },
      };
    }
  },
});
