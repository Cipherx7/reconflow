import { validateNodeManifest, type NodeManifest } from './schema';
import { extractApexDomain, normalizeHostname, nowIso } from './parserHelpers';
import { isValidDomain } from '../../src/shared/safeCommand';
import type { ParseOutputOptions, ReconItem } from '../../src/shared/types';

export const shodanSubdomainsManifest: NodeManifest = validateNodeManifest({
  id: 'shodan_subdomains',
  label: 'Shodan Subdomains',
  description: 'Built-in HTTPS query to Shodan DNS Domain API (replaces shosubgo CLI so API key never appears in process argv).',
  category: 'Sources',
  legacyCategory: 'Recon',
  riskClass: 'passive',
  binary: null,
  executionKind: 'builtin-http',
  manDocUrl: 'https://developer.shodan.io/api#shodan-dns-domain',
  manIsExternal: true,
  installRecipeId: null,
  minVersion: null,
  inputTypes: ['domain', 'host'],
  outputItemType: 'host',
  outputSchema: {
    summary: 'Passive subdomains and DNS records returned by the Shodan DNS domain API.',
    fields: [
      { path: 'type', type: '"subdomain"', description: 'Subdomain item type' },
      { path: 'value', type: 'string', description: 'Discovered hostname' },
      { path: 'meta.recordTypes', type: 'string[]?', description: 'DNS record types observed by Shodan' },
    ],
    sample: {
      type: 'subdomain',
      value: 'vpn.example.com',
      source: 'shodan_subdomains',
      firstSeen: '2026-12-09T12:00:00.000Z',
      meta: { sources: ['shodan'] },
    },
  },
  options: [
    {
      key: 'includeHistory',
      label: 'Include historical records',
      group: 'Basic',
      type: 'bool',
      default: false,
      helpText: 'Request historical DNS records from Shodan.',
    },
    {
      key: 'maxPages',
      label: 'Max API pages',
      group: 'Performance',
      type: 'int',
      range: { min: 1, max: 10 },
      default: 2,
      helpText: 'Cap pagination to conserve Shodan API query credits.',
    },
  ],
  requiredApiKeys: [
    {
      id: 'shodan_api_key',
      label: 'Shodan API Key',
      envVar: 'SHODAN_API_KEY',
      providerUrl: 'https://account.shodan.io/',
      required: true,
      description: 'Required for Shodan DNS domain lookups. Never placed in command arguments or logs.',
      delivery: 'env',
    },
  ],
  defaultRate: 1,
  notes: 'Uses built-in HTTPS instead of shosubgo because shosubgo requires passing the API key in -s argv.',
  provenance: {
    installRecipeId: null,
    installMethod: 'built-in',
    installSource: 'https://api.shodan.io/dns/domain/{domain}',
    verifiedOn: '2026-12-09',
    verifiedVersion: 'built-in',
    requiresRoot: false,
  },
  summarizeConfig(cfg) {
    return `Shodan DNS API · max ${Number(cfg.maxPages ?? 2)} pages · passive`;
  },
  async *parseOutput(stdout: AsyncIterable<string>, sourceNode: string, options?: ParseOutputOptions): AsyncIterable<ReconItem> {
    const chunks: string[] = [];
    for await (const line of stdout) chunks.push(line);
    const raw = chunks.join('\n').trim();
    if (!raw) return;
    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      options?.onMalformedLine?.(raw.slice(0, 200), 'Invalid JSON response from Shodan DNS API');
      return;
    }
    const domain = normalizeHostname(String(obj.domain ?? ''));
    const subs = Array.isArray(obj.subdomains) ? obj.subdomains : [];
    const seen = new Set<string>();
    const ts = nowIso();
    for (const sub of subs) {
      const s = String(sub ?? '').trim();
      if (!s) continue;
      const fqdn = domain ? normalizeHostname(`${s}.${domain}`) : normalizeHostname(s);
      if (!fqdn || !isValidDomain(fqdn) || seen.has(fqdn)) continue;
      seen.add(fqdn);
      yield {
        key: `subdomain:${fqdn}`,
        kind: 'subdomain',
        type: 'subdomain',
        value: fqdn,
        rootDomain: domain || extractApexDomain(fqdn),
        source: sourceNode,
        sources: [sourceNode],
        firstSeen: ts,
        meta: { sources: ['shodan'] },
        metadata: { probeableHost: fqdn, assetClass: 'target_asset' },
      };
    }
  },
});
