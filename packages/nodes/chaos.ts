import { validateNodeManifest, type NodeManifest } from './schema';
import { extractValidDomains, finalizeManifestCommand } from './commandBuilder';
import { extractApexDomain, normalizeHostname, nowIso } from './parserHelpers';
import { buildSafeCommand, isValidDomain } from '../../src/shared/safeCommand';
import type { ParseOutputOptions, ReconItem } from '../../src/shared/types';

export const chaosManifest: NodeManifest = validateNodeManifest({
  id: 'chaos',
  label: 'chaos',
  description: 'Queries ProjectDiscovery Chaos public subdomain dataset via PDCP API key (env-injected, never in argv).',
  category: 'Sources',
  legacyCategory: 'Recon',
  riskClass: 'passive',
  binary: 'chaos',
  executionKind: 'cli',
  manDocUrl: 'https://github.com/projectdiscovery/chaos-client',
  manIsExternal: true,
  installRecipeId: 'chaos',
  minVersion: '0.5.0',
  inputTypes: ['domain', 'host'],
  outputItemType: 'host',
  outputSchema: {
    summary: 'Subdomains returned by ProjectDiscovery Chaos dataset.',
    fields: [
      { path: 'type', type: '"subdomain"', description: 'Subdomain item type' },
      { path: 'value', type: 'string', description: 'Discovered hostname' },
    ],
    sample: {
      type: 'subdomain',
      value: 'auth.example.com',
      source: 'chaos',
      firstSeen: '2026-12-09T12:00:00.000Z',
      meta: { sources: ['chaos'] },
    },
  },
  options: [
    {
      key: 'silent',
      label: 'Silent mode (-silent)',
      group: 'Basic',
      type: 'bool',
      flag: '-silent',
      flagMode: 'presence',
      default: true,
      helpText: 'Suppress banners and emit clean JSON output.',
    },
    {
      key: 'timeoutSec',
      label: 'Execution timeout (sec)',
      group: 'Performance',
      type: 'int',
      range: { min: 15, max: 300 },
      default: 120,
      helpText: 'Maximum run duration in seconds.',
    },
  ],
  requiredApiKeys: [
    {
      id: 'pdcp_api_key',
      label: 'ProjectDiscovery Cloud / Chaos API Key',
      envVar: 'PDCP_API_KEY',
      providerUrl: 'https://cloud.projectdiscovery.io/',
      required: true,
      description: 'Injected solely via PDCP_API_KEY environment variable (never passed via -key argv).',
      delivery: 'env',
    },
  ],
  defaultRate: 10,
  notes: 'Requires PDCP_API_KEY stored in encrypted Workspace API Keys. Never passes -key on command line.',
  provenance: {
    installRecipeId: 'chaos',
    installMethod: 'go',
    installSource: 'https://github.com/projectdiscovery/chaos-client',
    verifiedOn: '2026-12-09',
    verifiedVersion: 'v0.5.x',
    minGoVersion: '1.22',
    requiresRoot: false,
  },
  tool: {
    binary: 'chaos',
    versionArgs: ['-version'],
    versionRegex: 'v?([0-9]+\\.[0-9]+\\.[0-9]+)',
    githubRepo: 'projectdiscovery/chaos-client',
    recipes: [
      {
        id: 'go-install',
        method: 'go',
        label: 'go install github.com/projectdiscovery/chaos-client/cmd/chaos@latest',
        command: buildSafeCommand({
          binary: 'go',
          args: ['install', '-v', 'github.com/projectdiscovery/chaos-client/cmd/chaos@latest'],
          timeoutSec: 300,
        }),
      },
    ],
  },
  summarizeConfig() {
    return 'PDCP Chaos dataset · passive (env key)';
  },
  buildCommand(cfg, input, ctx) {
    const domains = extractValidDomains(input, 'chaos');
    const args: string[] = ['-json'];
    if (cfg.silent !== false) args.push('-silent');
    // Note: API key is injected ONLY via PDCP_API_KEY env var in finalizeManifestCommand (never -key argv!)
    return finalizeManifestCommand({
      manifest: chaosManifest,
      binary: 'chaos',
      args,
      stdinLines: domains,
      timeoutSec: Number(cfg.timeoutSec ?? 120),
      ctx,
    });
  },
  async *parseOutput(stdout: AsyncIterable<string>, sourceNode: string, options?: ParseOutputOptions): AsyncIterable<ReconItem> {
    const seen = new Set<string>();
    const ts = nowIso();
    for await (const rawLine of stdout) {
      const line = rawLine.trim();
      if (!line) continue;
      if (line.startsWith('{')) {
        try {
          const obj = JSON.parse(line) as { domain?: string; subdomains?: string[] };
          const root = normalizeHostname(String(obj.domain ?? ''));
          const subs = Array.isArray(obj.subdomains) ? obj.subdomains : [];
          for (const s of subs) {
            const full = s.includes('.') ? normalizeHostname(s) : root ? normalizeHostname(`${s}.${root}`) : '';
            if (!full || !isValidDomain(full) || seen.has(full)) continue;
            seen.add(full);
            yield {
              key: `subdomain:${full}`,
              kind: 'subdomain',
              type: 'subdomain',
              value: full,
              rootDomain: root || extractApexDomain(full),
              source: sourceNode,
              sources: [sourceNode],
              firstSeen: ts,
              meta: { sources: ['chaos'] },
              metadata: { probeableHost: full, assetClass: 'target_asset' },
            };
          }
          continue;
        } catch {
          options?.onMalformedLine?.(line, 'Malformed JSON line from chaos');
          continue;
        }
      }
      const host = normalizeHostname(line);
      if (!host || !isValidDomain(host)) {
        options?.onMalformedLine?.(line, 'Malformed hostname from chaos');
        continue;
      }
      if (seen.has(host)) continue;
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
        meta: { sources: ['chaos'] },
        metadata: { probeableHost: host, assetClass: 'target_asset' },
      };
    }
  },
});
