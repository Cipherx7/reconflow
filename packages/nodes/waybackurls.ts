import { validateNodeManifest, type NodeManifest } from './schema';
import { extractValidDomains, finalizeManifestCommand } from './commandBuilder';
import { parseUrlLines } from './parserHelpers';
import { buildSafeCommand } from '../../src/shared/safeCommand';

export const waybackurlsManifest: NodeManifest = validateNodeManifest({
  id: 'waybackurls',
  label: 'waybackurls',
  description: 'Fetches historical URLs from the Wayback Machine for target domains without contacting the target.',
  category: 'Crawl and URLs',
  legacyCategory: 'Recon',
  riskClass: 'passive',
  binary: 'waybackurls',
  executionKind: 'cli',
  manDocUrl: 'https://github.com/tomnomnom/waybackurls',
  manIsExternal: true,
  installRecipeId: 'waybackurls',
  minVersion: '0.1.0',
  inputTypes: ['domain', 'host'],
  outputItemType: 'url',
  outputSchema: {
    summary: 'Historical URLs from Archive.org Wayback Machine.',
    fields: [
      { path: 'type', type: '"url"', description: 'URL item type' },
      { path: 'value', type: 'string', description: 'Archived URL' },
      { path: 'meta.params', type: 'string[]', description: 'Extracted query parameters' },
    ],
    sample: {
      type: 'url',
      value: 'https://example.com/old-login?next=/dashboard',
      source: 'waybackurls',
      firstSeen: '2026-12-09T12:00:00.000Z',
      meta: { host: 'example.com', path: '/old-login', params: ['next'] },
    },
  },
  options: [
    {
      key: 'noSubs',
      label: 'Exclude subdomains (-no-subs)',
      group: 'Basic',
      type: 'bool',
      flag: '-no-subs',
      flagMode: 'presence',
      default: false,
      helpText: 'Fetch Wayback URLs only for the exact input hostname (skip subdomains).',
    },
    {
      key: 'timeoutSec',
      label: 'Execution timeout (sec)',
      group: 'Performance',
      type: 'int',
      range: { min: 15, max: 600 },
      default: 240,
      helpText: 'Maximum run duration in seconds.',
    },
  ],
  requiredApiKeys: [],
  defaultRate: null,
  notes: 'Purely passive.',
  provenance: {
    installRecipeId: 'waybackurls',
    installMethod: 'go',
    installSource: 'https://github.com/tomnomnom/waybackurls',
    verifiedOn: '2026-12-09',
    verifiedVersion: 'v0.1.0',
    minGoVersion: '1.21',
    requiresRoot: false,
  },
  tool: {
    binary: 'waybackurls',
    versionArgs: ['-h'],
    versionRegex: 'no-subs|waybackurls',
    githubRepo: 'tomnomnom/waybackurls',
    recipes: [
      {
        id: 'go-install',
        method: 'go',
        label: 'go install github.com/tomnomnom/waybackurls@latest',
        command: buildSafeCommand({
          binary: 'go',
          args: ['install', 'github.com/tomnomnom/waybackurls@latest'],
          timeoutSec: 300,
        }),
      },
    ],
  },
  summarizeConfig(cfg) {
    return cfg.noSubs ? 'exact host (-no-subs) · passive' : 'include subdomains · passive';
  },
  buildCommand(cfg, input, ctx) {
    const domains = extractValidDomains(input, 'waybackurls');
    const args: string[] = [];
    if (cfg.noSubs) args.push('-no-subs');
    return finalizeManifestCommand({
      manifest: waybackurlsManifest,
      binary: 'waybackurls',
      args,
      stdinLines: domains,
      timeoutSec: Number(cfg.timeoutSec ?? 240),
      ctx,
    });
  },
  parseOutput(stdout, sourceNode, options) {
    return parseUrlLines(stdout, sourceNode, 'waybackurls', options, 'url');
  },
});
