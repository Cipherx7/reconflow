import { validateNodeManifest, type NodeManifest } from './schema';
import { extractValidDomains, finalizeManifestCommand } from './commandBuilder';
import { parseUrlLines } from './parserHelpers';
import { buildSafeCommand } from '../../src/shared/safeCommand';

export const waymoreManifest: NodeManifest = validateNodeManifest({
  id: 'waymore',
  label: 'waymore',
  description: 'Extended passive archive URL harvesting across Wayback Machine, Common Crawl, AlienVault OTX, URLScan, and VirusTotal (URL mode -mode U).',
  category: 'Crawl and URLs',
  legacyCategory: 'Recon',
  riskClass: 'passive',
  binary: 'waymore',
  executionKind: 'cli',
  manDocUrl: 'https://github.com/xnl-h4ck3r/waymore',
  manIsExternal: true,
  installRecipeId: 'waymore',
  minVersion: '3.0.0',
  inputTypes: ['domain', 'host'],
  outputItemType: 'url',
  outputSchema: {
    summary: 'Archived URLs collected in non-downloading URL mode (-mode U).',
    fields: [
      { path: 'type', type: '"url"', description: 'Archived URL item type' },
      { path: 'value', type: 'string', description: 'Archived URL' },
      { path: 'meta.params', type: 'string[]', description: 'Query parameter names' },
    ],
    sample: {
      type: 'url',
      value: 'https://api.example.com/v2/export?format=csv',
      source: 'waymore',
      firstSeen: '2026-12-09T12:00:00.000Z',
      meta: { host: 'api.example.com', path: '/v2/export', params: ['format'] },
    },
  },
  options: [
    {
      key: 'noSubs',
      label: 'Skip subdomains (-n)',
      group: 'Basic',
      type: 'bool',
      flag: '-n',
      flagMode: 'presence',
      default: false,
      helpText: 'Do not include subdomains in archive queries.',
    },
    {
      key: 'limitCc',
      label: 'Common Crawl index limit (-lcc)',
      group: 'Performance',
      type: 'int',
      flag: '-lcc',
      range: { min: 0, max: 10 },
      default: 2,
      helpText: 'Number of recent Common Crawl indexes to query (0 disables Common Crawl).',
    },
    {
      key: 'processes',
      label: 'Processes (-p)',
      group: 'Performance',
      type: 'int',
      flag: '-p',
      range: { min: 1, max: 5 },
      default: 2,
      helpText: 'Concurrent archive query workers.',
    },
    {
      key: 'timeoutSec',
      label: 'Execution timeout (sec)',
      group: 'Performance',
      type: 'int',
      range: { min: 30, max: 900 },
      default: 360,
      helpText: 'Maximum run duration in seconds.',
    },
  ],
  requiredApiKeys: [],
  defaultRate: 2,
  notes: 'Always runs in -mode U (URL listing only; does not download archived response bodies).',
  provenance: {
    installRecipeId: 'waymore',
    installMethod: 'uv',
    installSource: 'https://github.com/xnl-h4ck3r/waymore',
    verifiedOn: '2026-12-09',
    verifiedVersion: '5.x',
    minPythonVersion: '3.10',
    requiresRoot: false,
  },
  tool: {
    binary: 'waymore',
    versionArgs: ['--help'],
    versionRegex: 'waymore',
    githubRepo: 'xnl-h4ck3r/waymore',
    recipes: [
      {
        id: 'uv-tool',
        method: 'uv',
        label: 'uv tool install waymore',
        command: buildSafeCommand({
          binary: 'uv',
          args: ['tool', 'install', 'waymore'],
          timeoutSec: 360,
        }),
      },
    ],
  },
  summarizeConfig(cfg) {
    return `-mode U · CC limit ${Number(cfg.limitCc ?? 2)} · passive`;
  },
  buildCommand(cfg, input, ctx) {
    const domains = extractValidDomains(input, 'waymore');
    const args: string[] = [
      '-i',
      domains[0]!,
      '-mode',
      'U',
      '-oU',
      '/dev/stdout',
      '-lcc',
      String(Number(cfg.limitCc ?? 2)),
      '-p',
      String(Number(cfg.processes ?? 2)),
    ];
    if (cfg.noSubs) args.push('-n');
    return finalizeManifestCommand({
      manifest: waymoreManifest,
      binary: 'waymore',
      args,
      timeoutSec: Number(cfg.timeoutSec ?? 360),
      ctx,
    });
  },
  parseOutput(stdout, sourceNode, options) {
    return parseUrlLines(stdout, sourceNode, 'waymore', options, 'url');
  },
});
