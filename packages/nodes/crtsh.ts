import { validateNodeManifest, type NodeManifest } from './schema';
import { extractApexDomain, normalizeHostname, nowIso } from './parserHelpers';
import { isValidDomain } from '../../src/shared/safeCommand';
import type { ParseOutputOptions, ReconItem } from '../../src/shared/types';

export const crtshManifest: NodeManifest = validateNodeManifest({
  id: 'crtsh',
  label: 'crt.sh (CT Logs)',
  description: 'Built-in HTTPS Certificate Transparency log query against crt.sh (no shell or CLI install required).',
  category: 'Sources',
  legacyCategory: 'Recon',
  riskClass: 'passive',
  binary: null,
  executionKind: 'builtin-http',
  manDocUrl: 'https://crt.sh/',
  manIsExternal: true,
  installRecipeId: null,
  minVersion: null,
  inputTypes: ['domain', 'host'],
  outputItemType: 'host',
  outputSchema: {
    summary: 'Deduplicated hostnames extracted from X.509 certificate CN and SAN fields in crt.sh.',
    fields: [
      { path: 'type', type: '"subdomain"', description: 'Subdomain item type' },
      { path: 'value', type: 'string', description: 'Normalized lowercase hostname' },
      { path: 'meta.issuer', type: 'string?', description: 'Certificate issuer name' },
    ],
    sample: {
      type: 'subdomain',
      value: 'portal.example.com',
      source: 'crtsh',
      firstSeen: '2026-12-09T12:00:00.000Z',
      meta: { sources: ['crtsh'], issuer: "Let's Encrypt" },
    },
  },
  options: [
    {
      key: 'excludeExpired',
      label: 'Exclude expired certificates',
      group: 'Basic',
      type: 'bool',
      default: false,
      helpText: 'Skip historical expired certificates and return only currently valid certs.',
    },
    {
      key: 'stripWildcards',
      label: 'Strip wildcard prefix (*.)',
      group: 'Basic',
      type: 'bool',
      default: true,
      helpText: 'Convert *.sub.example.com SAN entries to sub.example.com.',
    },
    {
      key: 'timeoutSec',
      label: 'HTTP timeout (sec)',
      group: 'Performance',
      type: 'int',
      range: { min: 5, max: 90 },
      default: 30,
      helpText: 'Timeout per crt.sh HTTPS query.',
    },
  ],
  requiredApiKeys: [],
  defaultRate: 1,
  notes: 'Runs via ReconFlow built-in HTTPS client — zero external binary or shell required.',
  provenance: {
    installRecipeId: null,
    installMethod: 'built-in',
    installSource: 'https://crt.sh/?output=json',
    verifiedOn: '2026-12-09',
    verifiedVersion: 'built-in',
    requiresRoot: false,
  },
  summarizeConfig(cfg) {
    return `${cfg.excludeExpired ? 'active certs only' : 'all CT certs'} · built-in HTTPS`;
  },
  async *parseOutput(stdout: AsyncIterable<string>, sourceNode: string, options?: ParseOutputOptions): AsyncIterable<ReconItem> {
    const chunks: string[] = [];
    for await (const line of stdout) chunks.push(line);
    const raw = chunks.join('\n').trim();
    if (!raw) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      options?.onMalformedLine?.(raw.slice(0, 200), 'Invalid JSON response from crt.sh');
      return;
    }
    if (!Array.isArray(parsed)) {
      options?.onMalformedLine?.(raw.slice(0, 200), 'Expected JSON array from crt.sh');
      return;
    }
    const seen = new Set<string>();
    const ts = nowIso();
    for (const row of parsed) {
      if (!row || typeof row !== 'object') {
        options?.onMalformedLine?.(JSON.stringify(row), 'Malformed crt.sh entry');
        continue;
      }
      const rec = row as Record<string, unknown>;
      const names = `${String(rec.name_value ?? '')}\n${String(rec.common_name ?? '')}`
        .split(/[\r\n]+/)
        .map((s) => normalizeHostname(s))
        .filter(Boolean);
      for (const host of names) {
        if (!isValidDomain(host) || seen.has(host)) continue;
        seen.add(host);
        yield {
          key: `subdomain:${host}`,
          kind: 'subdomain',
          type: 'subdomain',
          value: host,
          rootDomain: extractApexDomain(host),
          source: sourceNode,
          sources: [sourceNode],
          firstSeen: ts,
          meta: {
            sources: ['crtsh'],
            issuer: typeof rec.issuer_name === 'string' ? rec.issuer_name : undefined,
            notAfter: typeof rec.not_after === 'string' ? rec.not_after : undefined,
          },
          metadata: { probeableHost: host, assetClass: 'target_asset' },
        };
      }
    }
  },
});
