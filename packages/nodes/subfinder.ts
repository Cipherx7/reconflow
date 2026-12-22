import { validateNodeManifest, type NodeManifest } from './schema';
import { extractValidDomains, finalizeManifestCommand } from './commandBuilder';
import { validateSafeTokenList } from '../../src/shared/safeCommand';
import { subfinderNode } from '../../src/shared/nodes/reconNodes';

export const subfinderManifest: NodeManifest = validateNodeManifest({
  id: 'subfinder',
  label: 'subfinder',
  description: 'Fast passive subdomain enumeration using public certificate and OSINT sources.',
  category: 'Sources',
  legacyCategory: 'Recon',
  riskClass: 'passive',
  riskRules: [
    {
      optionKey: 'activeResolve',
      when: 'truthy',
      raisesTo: 'active',
      reason: 'Active resolve is on',
    },
  ],
  binary: 'subfinder',
  executionKind: 'cli',
  manDocUrl: 'https://docs.projectdiscovery.io/tools/subfinder/overview',
  manIsExternal: true,
  installRecipeId: 'subfinder',
  minVersion: '2.6.0',
  inputTypes: ['domain', 'host'],
  outputItemType: 'host',
  outputSchema: {
    summary: 'Deduplicated subdomain envelopes with passive source attribution and optional resolved IP.',
    fields: [
      { path: 'type', type: '"subdomain"', description: 'Item type' },
      { path: 'value', type: 'string', description: 'Lowercase hostname' },
      { path: 'meta.sources', type: 'string[]', description: 'Passive sources that discovered the host' },
      { path: 'meta.ip', type: 'string?', description: 'Resolved IP when active resolve is enabled' },
    ],
    sample: {
      type: 'subdomain',
      value: 'api.example.com',
      source: 'subfinder',
      firstSeen: '2026-12-09T12:00:00.000Z',
      meta: { sources: ['crtsh', 'chaos'] },
    },
  },
  options: [
    {
      key: 'allSources',
      label: 'Use all sources (-all)',
      group: 'Basic',
      type: 'bool',
      flag: '-all',
      flagMode: 'presence',
      default: false,
      helpText: 'Query every configured passive source (slower, broader coverage).',
    },
    {
      key: 'recursive',
      label: 'Recursive only (-recursive)',
      group: 'Basic',
      type: 'bool',
      flag: '-recursive',
      flagMode: 'presence',
      default: false,
      helpText: 'Restrict to sources that support recursive subdomain discovery.',
    },
    {
      key: 'activeResolve',
      label: 'Active DNS resolve (-active)',
      group: 'Basic',
      type: 'bool',
      flag: '-active',
      flagMode: 'presence',
      default: false,
      riskClass: 'active-light',
      helpText: 'Only output subdomains that actively resolve via DNS.',
    },
    {
      key: 'silent',
      label: 'Silent mode (-silent)',
      group: 'Basic',
      type: 'bool',
      flag: '-silent',
      flagMode: 'presence',
      default: true,
      helpText: 'Suppress banners and emit clean JSON lines.',
    },
    {
      key: 'rateLimit',
      label: 'Rate limit (req/s)',
      group: 'Performance',
      type: 'int',
      flag: '-rl',
      flagAliases: ['-rate-limit'],
      range: { min: 1, max: 500 },
      default: 50,
      helpText: 'Maximum passive source requests per second.',
    },
    {
      key: 'threads',
      label: 'Concurrent threads (-t)',
      group: 'Performance',
      type: 'int',
      flag: '-t',
      range: { min: 1, max: 100 },
      default: 10,
      helpText: 'Number of concurrent goroutines for resolving.',
    },
    {
      key: 'timeoutSec',
      label: 'Source timeout (sec)',
      group: 'Performance',
      type: 'int',
      flag: '-timeout',
      range: { min: 5, max: 120 },
      default: 30,
      helpText: 'Per-source request timeout in seconds.',
    },
    {
      key: 'maxTimeMin',
      label: 'Max wait time (min)',
      group: 'Performance',
      type: 'int',
      flag: '-max-time',
      range: { min: 1, max: 60 },
      default: 10,
      helpText: 'Maximum minutes to wait for passive enumeration results.',
    },
    {
      key: 'includeSources',
      label: 'Include sources (-s)',
      group: 'Advanced',
      type: 'list',
      flag: '-s',
      flagAliases: ['-sources'],
      default: '',
      placeholder: 'crtsh,hackertarget,virustotal',
      helpText: 'Comma-separated allowlist of specific passive sources.',
    },
    {
      key: 'excludeSources',
      label: 'Exclude sources (-es)',
      group: 'Advanced',
      type: 'list',
      flag: '-es',
      flagAliases: ['-exclude-sources'],
      default: '',
      placeholder: 'digitorus,waybackarchive',
      helpText: 'Comma-separated sources to skip.',
    },
    {
      key: 'removeWildcard',
      label: 'Remove wildcard domains (-nW)',
      group: 'Advanced',
      type: 'bool',
      flag: '-nW',
      flagMode: 'presence',
      default: false,
      helpText: 'Filter out wildcard DNS entries (requires active resolution).',
    },
    {
      key: 'useProviderConfig',
      label: 'Use workspace API keys',
      group: 'Advanced',
      type: 'bool',
      default: true,
      helpText: 'Attach encrypted workspace provider keys (Chaos, Shodan, VirusTotal) via temporary 0600 provider-config.yaml.',
    },
  ],
  requiredApiKeys: [
    {
      id: 'pdcp_api_key',
      label: 'ProjectDiscovery Cloud / Chaos API Key',
      envVar: 'PDCP_API_KEY',
      providerUrl: 'https://cloud.projectdiscovery.io/',
      required: false,
      description: 'Optional: unlocks Chaos and PDCP passive subdomain sources.',
      delivery: 'env',
    },
  ],
  defaultRate: 50,
  maxRate: 500,
  notes: 'Purely passive unless "Active DNS resolve" is turned on.',
  provenance: {
    installRecipeId: 'subfinder',
    installMethod: 'go',
    installSource: 'https://github.com/projectdiscovery/subfinder',
    verifiedOn: '2026-12-09',
    verifiedVersion: 'v2.6.x',
    minGoVersion: '1.22',
    requiresRoot: false,
  },
  tool: subfinderNode.tool,
  summarizeConfig(cfg) {
    const parts = [
      cfg.allSources ? 'all sources' : 'default sources',
      cfg.activeResolve ? 'active DNS' : 'passive',
      `${Number(cfg.rateLimit ?? 50)} req/s`,
    ];
    if (cfg.recursive) parts.push('recursive');
    return parts.join(' · ');
  },
  buildCommand(cfg, input, ctx) {
    const domains = extractValidDomains(input, 'subfinder');
    const args: string[] = ['-json'];
    if (cfg.silent !== false) args.push('-silent');
    if (cfg.allSources) args.push('-all');
    if (cfg.recursive) args.push('-recursive');
    if (cfg.activeResolve) args.push('-active');
    if (cfg.removeWildcard) args.push('-nW');
    args.push('-rl', String(Number(cfg.rateLimit ?? 50)));
    args.push('-t', String(Number(cfg.threads ?? 10)));
    args.push('-timeout', String(Number(cfg.timeoutSec ?? 30)));
    args.push('-max-time', String(Number(cfg.maxTimeMin ?? 10)));

    const inc = validateSafeTokenList(String(cfg.includeSources ?? ''), 'subfinder sources');
    if (inc.length > 0) args.push('-s', inc.join(','));
    const exc = validateSafeTokenList(String(cfg.excludeSources ?? ''), 'subfinder exclude sources');
    if (exc.length > 0) args.push('-es', exc.join(','));
    if (cfg.useProviderConfig && ctx?.providerConfigPath) {
      args.push('-pc', ctx.providerConfigPath);
    }

    return finalizeManifestCommand({
      manifest: subfinderManifest,
      binary: 'subfinder',
      args,
      stdinLines: domains,
      timeoutSec: Number(cfg.maxTimeMin ?? 10) * 60 + 60,
      ctx,
    });
  },
  parseOutput: subfinderNode.parseOutput,
});
