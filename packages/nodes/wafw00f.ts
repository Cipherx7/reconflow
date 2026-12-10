import { validateNodeManifest, type NodeManifest } from './schema';
import { extractValidUrls, finalizeManifestCommand } from './commandBuilder';
import { extractApexDomain, nowIso } from './parserHelpers';
import { buildSafeCommand } from '../../src/shared/safeCommand';
import type { ParseOutputOptions, ReconItem } from '../../src/shared/types';

export const wafw00fManifest: NodeManifest = validateNodeManifest({
  id: 'wafw00f',
  label: 'WAFW00F',
  description: 'Identifies Web Application Firewalls (Cloudflare, AWS WAF, Akamai, Imperva, etc.) protecting target web services.',
  category: 'Fingerprint',
  legacyCategory: 'Transform',
  riskClass: 'active-light',
  binary: 'wafw00f',
  executionKind: 'cli',
  manDocUrl: 'https://github.com/EnableSecurity/wafw00f',
  manIsExternal: true,
  installRecipeId: 'wafw00f',
  minVersion: '2.2.0',
  inputTypes: ['host', 'url'],
  outputItemType: 'tech',
  outputSchema: {
    summary: 'WAF detection results per URL parsed from wafw00f JSON output.',
    fields: [
      { path: 'type', type: '"tech"', description: 'Fingerprint item type' },
      { path: 'value', type: 'string', description: 'Target URL and detected WAF vendor' },
      { path: 'meta.waf', type: 'string', description: 'Detected WAF name (or "None")' },
      { path: 'meta.manufacturer', type: 'string?', description: 'WAF vendor' },
    ],
    sample: {
      type: 'tech',
      value: 'https://www.example.com — WAF: Cloudflare',
      source: 'wafw00f',
      firstSeen: '2026-12-09T12:00:00.000Z',
      meta: { url: 'https://www.example.com', detected: true, waf: 'Cloudflare', manufacturer: 'Cloudflare Inc.' },
    },
  },
  options: [
    {
      key: 'findAll',
      label: 'Test all WAF signatures (-a)',
      group: 'Basic',
      type: 'bool',
      flag: '-a',
      flagMode: 'presence',
      default: false,
      helpText: 'Do not stop at the first detected WAF; check all signatures.',
    },
    {
      key: 'noRedirect',
      label: 'Do not follow redirects (-r)',
      group: 'Advanced',
      type: 'bool',
      flag: '-r',
      flagMode: 'presence',
      default: false,
      helpText: 'Inspect initial response without following 3xx redirects.',
    },
    {
      key: 'timeoutSec',
      label: 'Timeout (-T sec)',
      group: 'Performance',
      type: 'int',
      flag: '-T',
      range: { min: 3, max: 30 },
      default: 10,
      helpText: 'HTTP request timeout in seconds.',
    },
  ],
  requiredApiKeys: [],
  defaultRate: 10,
  notes: 'Sends a small set of benign WAF-fingerprinting requests to identify edge defenses.',
  provenance: {
    installRecipeId: 'wafw00f',
    installMethod: 'uv',
    installSource: 'https://github.com/EnableSecurity/wafw00f',
    verifiedOn: '2026-12-09',
    verifiedVersion: '2.2.x',
    minPythonVersion: '3.10',
    requiresRoot: false,
  },
  tool: {
    binary: 'wafw00f',
    versionArgs: ['--version'],
    versionRegex: '([0-9]+\\.[0-9]+\\.[0-9]+)',
    githubRepo: 'EnableSecurity/wafw00f',
    recipes: [
      {
        id: 'uv-tool',
        method: 'uv',
        label: 'uv tool install wafw00f',
        command: buildSafeCommand({
          binary: 'uv',
          args: ['tool', 'install', 'wafw00f'],
          timeoutSec: 240,
        }),
      },
    ],
  },
  summarizeConfig(cfg) {
    return `${cfg.findAll ? 'all signatures' : 'first match'} · ${Number(cfg.timeoutSec ?? 10)}s timeout`;
  },
  buildCommand(cfg, input, ctx) {
    const urls = extractValidUrls(input, 'wafw00f', true).slice(0, 50);
    const args: string[] = ['-f', 'json', '-o', '-', '-T', String(Number(cfg.timeoutSec ?? 10))];
    if (cfg.findAll) args.push('-a');
    if (cfg.noRedirect) args.push('-r');
    args.push(...urls);
    return finalizeManifestCommand({
      manifest: wafw00fManifest,
      binary: 'wafw00f',
      args,
      timeoutSec: 240,
      ctx,
    });
  },
  async *parseOutput(stdout: AsyncIterable<string>, sourceNode: string, options?: ParseOutputOptions): AsyncIterable<ReconItem> {
    const chunks: string[] = [];
    for await (const line of stdout) chunks.push(line);
    const raw = chunks.join('\n').trim();
    if (!raw) return;
    const jsonStart = raw.indexOf('[');
    const jsonSlice = jsonStart >= 0 ? raw.slice(jsonStart) : raw;
    let rows: unknown;
    try {
      rows = JSON.parse(jsonSlice);
    } catch {
      options?.onMalformedLine?.(raw.slice(0, 200), 'Invalid JSON output from wafw00f');
      return;
    }
    if (!Array.isArray(rows)) return;
    const ts = nowIso();
    for (const r of rows) {
      if (!r || typeof r !== 'object') continue;
      const rec = r as { url?: string; detected?: boolean; firewall?: string; manufacturer?: string };
      const url = String(rec.url ?? '').trim();
      if (!url) continue;
      let host = url;
      try {
        host = new URL(url).hostname;
      } catch {
        // ignore
      }
      const waf = rec.detected ? String(rec.firewall || 'Unknown WAF') : 'None';
      yield {
        key: `tech:waf:${url}:${waf}`,
        kind: 'tech',
        type: 'tech',
        value: `${url} — WAF: ${waf}`,
        rootDomain: extractApexDomain(host),
        source: sourceNode,
        sources: [sourceNode],
        firstSeen: ts,
        meta: {
          url,
          detected: Boolean(rec.detected),
          waf,
          manufacturer: rec.manufacturer ?? '',
        },
        metadata: {
          tech: rec.detected ? [`WAF:${waf}`] : [],
          probeableHost: host,
          assetClass: 'target_asset',
        },
      };
    }
  },
});
