import { validateNodeManifest, type NodeManifest } from './schema';
import { extractValidUrls, finalizeManifestCommand } from './commandBuilder';
import { extractApexDomain, nowIso } from './parserHelpers';
import { buildSafeCommand } from '../../src/shared/safeCommand';
import type { ParseOutputOptions, ReconItem } from '../../src/shared/types';

export const webanalyzeManifest: NodeManifest = validateNodeManifest({
  id: 'webanalyze',
  label: 'webanalyze',
  description: 'Go port of Wappalyzer fingerprinting web frameworks, CMS platforms, JS libraries, and server stacks in JSON.',
  category: 'Fingerprint',
  legacyCategory: 'Transform',
  riskClass: 'active-light',
  binary: 'webanalyze',
  executionKind: 'cli',
  manDocUrl: 'https://github.com/rverton/webanalyze',
  manIsExternal: true,
  installRecipeId: 'webanalyze',
  minVersion: '0.3.0',
  inputTypes: ['host', 'url'],
  outputItemType: 'tech',
  outputSchema: {
    summary: 'Detected technologies and versions per live URL.',
    fields: [
      { path: 'type', type: '"tech"', description: 'Technology fingerprint item type' },
      { path: 'value', type: 'string', description: 'Host and detected technology stack' },
      { path: 'meta.technologies', type: 'string[]', description: 'Detected product names and versions' },
    ],
    sample: {
      type: 'tech',
      value: 'https://www.example.com [Nginx, Next.js, React]',
      source: 'webanalyze',
      firstSeen: '2026-12-09T12:00:00.000Z',
      meta: { url: 'https://www.example.com', technologies: ['Nginx', 'Next.js', 'React'] },
    },
  },
  options: [
    {
      key: 'crawlDepth',
      label: 'Crawl links (-crawl)',
      group: 'Basic',
      type: 'int',
      flag: '-crawl',
      range: { min: 0, max: 3 },
      default: 0,
      helpText: 'Optional number of linked pages to inspect for extra fingerprints.',
    },
    {
      key: 'workers',
      label: 'Workers (-worker)',
      group: 'Performance',
      type: 'int',
      flag: '-worker',
      range: { min: 1, max: 20 },
      default: 4,
      helpText: 'Concurrent analysis workers.',
    },
    {
      key: 'redirect',
      label: 'Follow redirects (-redirect)',
      group: 'Basic',
      type: 'bool',
      flag: '-redirect',
      flagMode: 'presence',
      default: true,
      helpText: 'Follow HTTP redirects when fingerprinting.',
    },
  ],
  requiredApiKeys: [],
  defaultRate: 10,
  notes: 'Uses local Wappalyzer technologies.json downloaded during install.',
  provenance: {
    installRecipeId: 'webanalyze',
    installMethod: 'go',
    installSource: 'https://github.com/rverton/webanalyze',
    verifiedOn: '2026-12-09',
    verifiedVersion: 'v0.4.x',
    minGoVersion: '1.21',
    requiresRoot: false,
  },
  tool: {
    binary: 'webanalyze',
    versionArgs: ['-h'],
    versionRegex: 'webanalyze|worker',
    githubRepo: 'rverton/webanalyze',
    recipes: [
      {
        id: 'go-install',
        method: 'go',
        label: 'go install github.com/rverton/webanalyze/cmd/webanalyze@latest',
        command: buildSafeCommand({
          binary: 'go',
          args: ['install', '-v', 'github.com/rverton/webanalyze/cmd/webanalyze@latest'],
          timeoutSec: 300,
        }),
      },
    ],
  },
  summarizeConfig(cfg) {
    return `${Number(cfg.workers ?? 4)} workers · crawl ${Number(cfg.crawlDepth ?? 0)}`;
  },
  buildCommand(cfg, input, ctx) {
    const urls = extractValidUrls(input, 'webanalyze', true);
    const args: string[] = [
      '-host',
      urls[0]!,
      '-output',
      'json',
      '-worker',
      String(Number(cfg.workers ?? 4)),
      '-crawl',
      String(Number(cfg.crawlDepth ?? 0)),
    ];
    if (cfg.redirect !== false) args.push('-redirect');
    return finalizeManifestCommand({
      manifest: webanalyzeManifest,
      binary: 'webanalyze',
      args,
      timeoutSec: 240,
      ctx,
    });
  },
  async *parseOutput(stdout: AsyncIterable<string>, sourceNode: string, options?: ParseOutputOptions): AsyncIterable<ReconItem> {
    const ts = nowIso();
    for await (const rawLine of stdout) {
      const line = rawLine.trim();
      if (!line) continue;
      if (!line.startsWith('{')) {
        options?.onMalformedLine?.(line, 'Non-JSON line from webanalyze');
        continue;
      }
      try {
        const obj = JSON.parse(line) as { hostname?: string; matches?: Array<{ app_name?: string; version?: string }> };
        const hostUrl = String(obj.hostname ?? '').trim();
        if (!hostUrl) continue;
        const techs = (obj.matches ?? [])
          .map((m) => (m.version ? `${m.app_name} ${m.version}` : m.app_name ?? ''))
          .filter(Boolean);
        let host = hostUrl;
        try {
          host = new URL(hostUrl).hostname;
        } catch {
          // keep hostUrl
        }
        yield {
          key: `tech:${hostUrl}`,
          kind: 'tech',
          type: 'tech',
          value: `${hostUrl} [${techs.join(', ') || 'none'}]`,
          rootDomain: extractApexDomain(host),
          source: sourceNode,
          sources: [sourceNode],
          firstSeen: ts,
          meta: { url: hostUrl, host, technologies: techs },
          metadata: { tech: techs, probeableHost: host, assetClass: 'target_asset' },
        };
      } catch {
        options?.onMalformedLine?.(line, 'Malformed JSON line from webanalyze');
      }
    }
  },
});
