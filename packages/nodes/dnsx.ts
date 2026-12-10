import { validateNodeManifest, type NodeManifest } from './schema';
import { extractValidDomains, finalizeManifestCommand } from './commandBuilder';
import { extractApexDomain, normalizeHostname, nowIso } from './parserHelpers';
import { buildSafeCommand, isValidDomain } from '../../src/shared/safeCommand';
import type { ParseOutputOptions, ReconItem } from '../../src/shared/types';

export const dnsxManifest: NodeManifest = validateNodeManifest({
  id: 'dnsx',
  label: 'dnsx',
  description: 'Fast multi-purpose DNS resolver extracting A, AAAA, CNAME, MX, TXT, NS, CDN, and ASN metadata in JSON.',
  category: 'Resolve and probe',
  legacyCategory: 'Recon',
  riskClass: 'active-light',
  binary: 'dnsx',
  executionKind: 'cli',
  manDocUrl: 'https://docs.projectdiscovery.io/tools/dnsx/overview',
  manIsExternal: true,
  installRecipeId: 'dnsx',
  minVersion: '1.2.0',
  inputTypes: ['domain', 'host'],
  outputItemType: 'host',
  outputSchema: {
    summary: 'Resolved host envelopes with A/AAAA/CNAME records, status code, CDN, and ASN info.',
    fields: [
      { path: 'type', type: '"host"', description: 'Resolved host envelope' },
      { path: 'value', type: 'string', description: 'Resolved hostname' },
      { path: 'meta.a', type: 'string[]?', description: 'Resolved IPv4 addresses' },
      { path: 'meta.cname', type: 'string[]?', description: 'CNAME chain' },
      { path: 'meta.cdn', type: 'string?', description: 'Detected CDN provider' },
    ],
    sample: {
      type: 'host',
      value: 'api.example.com',
      source: 'dnsx',
      firstSeen: '2026-12-09T12:00:00.000Z',
      meta: { a: ['93.184.216.34'], cname: ['edge.example.net'], cdn: 'cloudflare' },
    },
  },
  options: [
    {
      key: 'queryA',
      label: 'A records (-a)',
      group: 'Basic',
      type: 'bool',
      flag: '-a',
      flagMode: 'presence',
      default: true,
      helpText: 'Resolve IPv4 A records.',
    },
    {
      key: 'queryAaaa',
      label: 'AAAA records (-aaaa)',
      group: 'Basic',
      type: 'bool',
      flag: '-aaaa',
      flagMode: 'presence',
      default: false,
      helpText: 'Resolve IPv6 AAAA records.',
    },
    {
      key: 'queryCname',
      label: 'CNAME records (-cname)',
      group: 'Basic',
      type: 'bool',
      flag: '-cname',
      flagMode: 'presence',
      default: true,
      helpText: 'Resolve CNAME chains (useful for dangling CNAME / takeover detection).',
    },
    {
      key: 'queryMxTxtNs',
      label: 'Full recon records (-recon)',
      group: 'Basic',
      type: 'bool',
      flag: '-recon',
      flagMode: 'presence',
      default: false,
      helpText: 'Query all standard DNS record types (A, AAAA, CNAME, NS, TXT, SRV, PTR, MX, SOA, CAA).',
    },
    {
      key: 'includeResp',
      label: 'Include DNS response (-resp)',
      group: 'Basic',
      type: 'bool',
      flag: '-resp',
      flagMode: 'presence',
      default: true,
      helpText: 'Include resolved record values in output.',
    },
    {
      key: 'threads',
      label: 'Threads (-t)',
      group: 'Performance',
      type: 'int',
      flag: '-t',
      range: { min: 1, max: 200 },
      default: 50,
      helpText: 'Number of concurrent DNS resolver goroutines.',
    },
    {
      key: 'rateLimit',
      label: 'Rate limit (-rl qps)',
      group: 'Performance',
      type: 'int',
      flag: '-rl',
      range: { min: 1, max: 2000 },
      default: 200,
      helpText: 'Maximum DNS queries per second.',
    },
    {
      key: 'retry',
      label: 'Retries (-retry)',
      group: 'Performance',
      type: 'int',
      flag: '-retry',
      range: { min: 0, max: 5 },
      default: 2,
      helpText: 'Number of DNS retry attempts.',
    },
    {
      key: 'includeCdn',
      label: 'Detect CDN (-cdn)',
      group: 'Advanced',
      type: 'bool',
      flag: '-cdn',
      flagMode: 'presence',
      default: true,
      helpText: 'Identify CDN name for resolved IPs.',
    },
    {
      key: 'includeAsn',
      label: 'Include ASN (-asn)',
      group: 'Advanced',
      type: 'bool',
      flag: '-asn',
      flagMode: 'presence',
      default: false,
      helpText: 'Attach ASN metadata for resolved IPs.',
    },
  ],
  requiredApiKeys: [],
  defaultRate: 200,
  maxRate: 2000,
  notes: 'Fast bulk DNS resolution stage between passive subdomain sources and httpx/naabu.',
  provenance: {
    installRecipeId: 'dnsx',
    installMethod: 'go',
    installSource: 'https://github.com/projectdiscovery/dnsx',
    verifiedOn: '2026-12-09',
    verifiedVersion: 'v1.2.x',
    minGoVersion: '1.22',
    requiresRoot: false,
  },
  tool: {
    binary: 'dnsx',
    versionArgs: ['-version'],
    versionRegex: 'v?([0-9]+\\.[0-9]+\\.[0-9]+)',
    githubRepo: 'projectdiscovery/dnsx',
    recipes: [
      {
        id: 'go-install',
        method: 'go',
        label: 'go install github.com/projectdiscovery/dnsx/cmd/dnsx@latest',
        command: buildSafeCommand({
          binary: 'go',
          args: ['install', '-v', 'github.com/projectdiscovery/dnsx/cmd/dnsx@latest'],
          timeoutSec: 300,
        }),
      },
    ],
  },
  summarizeConfig(cfg) {
    const recs = cfg.queryMxTxtNs ? 'all-recon' : [cfg.queryA !== false ? 'A' : '', cfg.queryCname !== false ? 'CNAME' : ''].filter(Boolean).join(',');
    return `${recs || 'A'} · ${Number(cfg.rateLimit ?? 200)} qps`;
  },
  buildCommand(cfg, input, ctx) {
    const domains = extractValidDomains(input, 'dnsx');
    const args: string[] = ['-silent', '-json'];
    if (cfg.queryMxTxtNs) {
      args.push('-recon');
    } else {
      if (cfg.queryA !== false) args.push('-a');
      if (cfg.queryAaaa) args.push('-aaaa');
      if (cfg.queryCname !== false) args.push('-cname');
    }
    if (cfg.includeResp !== false) args.push('-resp');
    if (cfg.includeCdn !== false) args.push('-cdn');
    if (cfg.includeAsn) args.push('-asn');
    args.push('-t', String(Number(cfg.threads ?? 50)));
    args.push('-rl', String(Number(cfg.rateLimit ?? 200)));
    args.push('-retry', String(Number(cfg.retry ?? 2)));
    return finalizeManifestCommand({
      manifest: dnsxManifest,
      binary: 'dnsx',
      args,
      stdinLines: domains,
      timeoutSec: 360,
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
        options?.onMalformedLine?.(line, 'Malformed non-JSON line from dnsx');
        continue;
      }
      try {
        const obj = JSON.parse(line) as Record<string, unknown>;
        const host = normalizeHostname(String(obj.host ?? ''));
        if (!host || !isValidDomain(host) || seen.has(host)) continue;
        seen.add(host);
        const aRecs = Array.isArray(obj.a) ? obj.a.map(String) : [];
        const cnames = Array.isArray(obj.cname) ? obj.cname.map(String) : [];
        const cdnName = typeof obj.cdn_name === 'string' ? obj.cdn_name : typeof obj.cdn === 'string' ? obj.cdn : undefined;
        yield {
          key: `host:${host}`,
          kind: 'host',
          type: 'host',
          value: host,
          rootDomain: extractApexDomain(host),
          source: sourceNode,
          sources: [sourceNode],
          firstSeen: ts,
          meta: {
            a: aRecs,
            cname: cnames,
            statusCode: obj.status_code,
            cdn: Boolean(obj.cdn),
            cdnName,
            asn: obj.asn,
          },
          metadata: {
            probeableHost: host,
            ip: aRecs[0],
            ips: aRecs,
            cname: cnames,
            assetClass: 'target_asset',
          },
        };
      } catch {
        options?.onMalformedLine?.(line, 'Invalid JSON line from dnsx');
      }
    }
  },
});
