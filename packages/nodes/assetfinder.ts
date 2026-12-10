import { validateNodeManifest, type NodeManifest } from './schema';
import { extractValidDomains, finalizeManifestCommand } from './commandBuilder';
import { parseHostLines } from './parserHelpers';
import { buildSafeCommand } from '../../src/shared/safeCommand';

export const assetfinderManifest: NodeManifest = validateNodeManifest({
  id: 'assetfinder',
  label: 'assetfinder',
  description: 'Passive subdomain and related domain discovery using public sources (crt.sh, CertSpotter, HackerTarget, Wayback).',
  category: 'Sources',
  legacyCategory: 'Recon',
  riskClass: 'passive',
  binary: 'assetfinder',
  executionKind: 'cli',
  manDocUrl: 'https://github.com/tomnomnom/assetfinder',
  manIsExternal: true,
  installRecipeId: 'assetfinder',
  minVersion: '0.1.0',
  inputTypes: ['domain', 'host'],
  outputItemType: 'host',
  outputSchema: {
    summary: 'Deduplicated passive hostnames discovered by assetfinder.',
    fields: [
      { path: 'type', type: '"subdomain"', description: 'Subdomain item type' },
      { path: 'value', type: 'string', description: 'Discovered hostname' },
    ],
    sample: {
      type: 'subdomain',
      value: 'cdn.example.com',
      source: 'assetfinder',
      firstSeen: '2026-12-09T12:00:00.000Z',
      meta: { sources: ['assetfinder'] },
    },
  },
  options: [
    {
      key: 'subsOnly',
      label: 'Subdomains only (--subs-only)',
      group: 'Basic',
      type: 'bool',
      flag: '--subs-only',
      flagMode: 'presence',
      default: true,
      helpText: 'Only emit subdomains of the target domain and suppress unrelated apex domains.',
    },
    {
      key: 'timeoutSec',
      label: 'Execution timeout (sec)',
      group: 'Performance',
      type: 'int',
      range: { min: 15, max: 600 },
      default: 180,
      helpText: 'Maximum run duration in seconds.',
    },
  ],
  requiredApiKeys: [],
  defaultRate: null,
  notes: 'Purely passive. Reads domains from stdin.',
  provenance: {
    installRecipeId: 'assetfinder',
    installMethod: 'go',
    installSource: 'https://github.com/tomnomnom/assetfinder',
    verifiedOn: '2026-12-09',
    verifiedVersion: 'v0.1.1',
    minGoVersion: '1.21',
    requiresRoot: false,
  },
  tool: {
    binary: 'assetfinder',
    versionArgs: ['-h'],
    versionRegex: 'assetfinder|subs-only',
    githubRepo: 'tomnomnom/assetfinder',
    recipes: [
      {
        id: 'go-install',
        method: 'go',
        label: 'go install github.com/tomnomnom/assetfinder@latest',
        command: buildSafeCommand({
          binary: 'go',
          args: ['install', 'github.com/tomnomnom/assetfinder@latest'],
          timeoutSec: 300,
        }),
      },
    ],
  },
  summarizeConfig(cfg) {
    return cfg.subsOnly !== false ? '--subs-only · passive' : 'all related domains · passive';
  },
  buildCommand(cfg, input, ctx) {
    const domains = extractValidDomains(input, 'assetfinder');
    const args: string[] = [];
    if (cfg.subsOnly !== false) args.push('--subs-only');
    return finalizeManifestCommand({
      manifest: assetfinderManifest,
      binary: 'assetfinder',
      args,
      stdinLines: domains,
      timeoutSec: Number(cfg.timeoutSec ?? 180),
      ctx,
    });
  },
  parseOutput(stdout, sourceNode, options) {
    return parseHostLines(stdout, sourceNode, 'assetfinder', options);
  },
});
