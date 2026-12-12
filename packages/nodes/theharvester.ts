import { validateNodeManifest, type NodeManifest } from './schema';
import { extractValidDomains, finalizeManifestCommand } from './commandBuilder';
import { validateSafeTokenList } from '../../src/shared/safeCommand';
import { theHarvesterNode } from '../../src/shared/nodes/reconNodes';

export const theharvesterManifest: NodeManifest = validateNodeManifest({
  id: 'theharvester',
  label: 'theHarvester',
  description: 'OSINT gathering for subdomains, emails, and hostnames across public search and threat-intel sources.',
  category: 'Sources',
  legacyCategory: 'Recon',
  riskClass: 'passive',
  riskRules: [
    {
      optionKey: 'dnsLookup',
      when: 'truthy',
      raisesTo: 'active',
      reason: 'DNS resolution (-n) is on',
    },
    {
      optionKey: 'dnsBrute',
      when: 'truthy',
      raisesTo: 'active',
      reason: 'DNS brute-force (-c) is on',
    },
    {
      optionKey: 'virtualHost',
      when: 'truthy',
      raisesTo: 'active',
      reason: 'Virtual host check (-v) is on',
    },
    {
      optionKey: 'takeOver',
      when: 'truthy',
      raisesTo: 'active',
      reason: 'Takeover check (-t) is on',
    },
  ],
  binary: 'theHarvester',
  executionKind: 'cli',
  manDocUrl: 'https://github.com/laramies/theHarvester',
  manIsExternal: true,
  installRecipeId: 'theHarvester',
  minVersion: '4.5.0',
  inputTypes: ['domain', 'host'],
  outputItemType: 'host',
  outputSchema: {
    summary: 'Discovered emails and hostnames attributed to theHarvester OSINT sources.',
    fields: [
      { path: 'type', type: '"email" | "subdomain"', description: 'Entity type' },
      { path: 'value', type: 'string', description: 'Email address or hostname' },
      { path: 'meta.sourceEngine', type: 'string', description: 'OSINT source engine' },
    ],
    sample: {
      type: 'email',
      value: 'security@example.com',
      source: 'theHarvester',
      firstSeen: '2026-12-09T12:00:00.000Z',
      meta: { sourceEngine: 'crtsh' },
    },
  },
  options: [
    {
      key: 'sources',
      label: 'Sources (-b)',
      group: 'Basic',
      type: 'list',
      flag: '-b',
      default: 'crtsh,dnsdumpster,hackertarget,rapiddns,anubis',
      placeholder: 'crtsh,dnsdumpster,hackertarget',
      helpText: 'Comma-separated passive OSINT sources to query.',
    },
    {
      key: 'limit',
      label: 'Result limit (-l)',
      group: 'Performance',
      type: 'int',
      flag: '-l',
      range: { min: 10, max: 1000 },
      default: 200,
      helpText: 'Maximum number of results per source.',
    },
    {
      key: 'dnsLookup',
      label: 'DNS resolution (-n)',
      group: 'Advanced',
      type: 'bool',
      flag: '-n',
      flagMode: 'presence',
      default: false,
      riskClass: 'active-light',
      helpText: 'Enable active DNS lookup on discovered hosts.',
    },
    {
      key: 'dnsBrute',
      label: 'DNS brute-force (-c)',
      group: 'Advanced',
      type: 'bool',
      flag: '-c',
      flagMode: 'presence',
      default: false,
      riskClass: 'active-light',
      helpText: 'Perform DNS brute-force on the target domain (raises risk to Active).',
    },
    {
      key: 'virtualHost',
      label: 'Virtual host check (-v)',
      group: 'Advanced',
      type: 'bool',
      flag: '-v',
      flagMode: 'presence',
      default: false,
      riskClass: 'active-light',
      helpText: 'Verify hostnames via DNS resolution and virtual-host search (raises risk to Active).',
    },
    {
      key: 'takeOver',
      label: 'Takeover check (-t)',
      group: 'Advanced',
      type: 'bool',
      flag: '-t',
      flagMode: 'presence',
      default: false,
      riskClass: 'active-light',
      helpText: 'Check discovered hosts for subdomain takeover fingerprints (raises risk to Active).',
    },
  ],
  requiredApiKeys: [],
  defaultRate: null,
  notes: 'Passive by default; enabling DNS resolution or virtual host check sends active queries.',
  provenance: {
    installRecipeId: 'theHarvester',
    installMethod: 'uv',
    installSource: 'https://github.com/laramies/theHarvester',
    verifiedOn: '2026-12-09',
    verifiedVersion: '4.6.x',
    minPythonVersion: '3.10',
    requiresRoot: false,
  },
  tool: theHarvesterNode.tool,
  summarizeConfig(cfg) {
    const parts = [String(cfg.sources ?? 'crtsh'), `limit ${Number(cfg.limit ?? 200)}`];
    if (cfg.dnsLookup) parts.push('dns-resolve');
    if (cfg.virtualHost) parts.push('vhost');
    return parts.join(' · ');
  },
  buildCommand(cfg, input, ctx) {
    const domains = extractValidDomains(input, 'theHarvester');
    const sources = validateSafeTokenList(String(cfg.sources ?? 'crtsh'), 'theHarvester sources');
    const args: string[] = [
      '-d',
      domains[0]!,
      '-b',
      sources.length > 0 ? sources.join(',') : 'crtsh',
      '-l',
      String(Number(cfg.limit ?? 200)),
    ];
    if (cfg.dnsLookup) args.push('-n');
    if (cfg.dnsBrute) args.push('-c');
    if (cfg.virtualHost) args.push('-v');
    if (cfg.takeOver) args.push('-t');
    return finalizeManifestCommand({
      manifest: theharvesterManifest,
      binary: 'theHarvester',
      args,
      timeoutSec: 300,
      ctx,
    });
  },
  parseOutput: theHarvesterNode.parseOutput,
});
