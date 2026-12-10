import { validateNodeManifest, type NodeManifest } from './schema';
import { extractValidUrls, finalizeManifestCommand } from './commandBuilder';
import { parseUrlLines } from './parserHelpers';
import { buildSafeCommand } from '../../src/shared/safeCommand';

export const jsFinderManifest: NodeManifest = validateNodeManifest({
  id: 'js_finder',
  label: 'JS File Finder',
  description: 'Unified JavaScript file discovery node supporting both subjs and getJS engines to collect .js asset URLs from live hosts.',
  category: 'JavaScript',
  legacyCategory: 'Recon',
  riskClass: 'active-light',
  binary: 'subjs',
  executionKind: 'cli',
  manDocUrl: 'https://github.com/lc/subjs',
  manIsExternal: true,
  installRecipeId: 'subjs',
  minVersion: '1.0.0',
  inputTypes: ['host', 'url'],
  outputItemType: 'url',
  outputSchema: {
    summary: 'Discovered JavaScript (.js / .mjs) asset URLs ready for LinkFinder and SecretFinder.',
    fields: [
      { path: 'type', type: '"url"', description: 'JavaScript asset URL' },
      { path: 'value', type: 'string', description: 'Full URL to JavaScript file' },
      { path: 'meta.isJs', type: 'boolean', description: 'Always true for JS bundles' },
    ],
    sample: {
      type: 'url',
      value: 'https://app.example.com/static/js/main.chunk.js',
      source: 'js_finder',
      firstSeen: '2026-12-09T12:00:00.000Z',
      meta: { host: 'app.example.com', path: '/static/js/main.chunk.js', ext: 'js', isJs: true },
    },
  },
  options: [
    {
      key: 'engine',
      label: 'Engine (subjs / getJS)',
      group: 'Basic',
      type: 'enum',
      allowedValues: ['subjs', 'getJS'],
      default: 'subjs',
      helpText: 'Choose lc/subjs (default) or 003random/getJS (supports -complete and -resolve).',
    },
    {
      key: 'completeRelative',
      label: 'Complete relative URLs (getJS -complete)',
      group: 'Basic',
      type: 'bool',
      flag: '-complete',
      flagMode: 'presence',
      default: true,
      helpText: 'When using getJS, prepend origin to relative script src paths.',
    },
    {
      key: 'resolveJs',
      label: 'Verify JS URLs resolve (getJS -resolve)',
      group: 'Basic',
      type: 'bool',
      flag: '-resolve',
      flagMode: 'presence',
      default: false,
      helpText: 'When using getJS, verify extracted JavaScript URLs return HTTP responses.',
    },
    {
      key: 'concurrency',
      label: 'Concurrency (-c / -threads)',
      group: 'Performance',
      type: 'int',
      range: { min: 1, max: 40 },
      default: 10,
      helpText: 'Concurrent HTTP fetch workers.',
    },
    {
      key: 'timeoutSec',
      label: 'Request timeout (sec)',
      group: 'Performance',
      type: 'int',
      range: { min: 5, max: 60 },
      default: 15,
      helpText: 'Per-request timeout in seconds.',
    },
  ],
  requiredApiKeys: [],
  defaultRate: 20,
  notes: 'Combines lc/subjs and 003random/getJS into one node. Uses stdin (no broken --url-file flag).',
  provenance: {
    installRecipeId: 'subjs',
    installMethod: 'go',
    installSource: 'https://github.com/lc/subjs & https://github.com/003random/getJS',
    verifiedOn: '2026-12-09',
    verifiedVersion: 'latest',
    minGoVersion: '1.21',
    requiresRoot: false,
  },
  tool: {
    binary: 'subjs',
    versionArgs: ['-h'],
    versionRegex: 'subjs|concurrency',
    githubRepo: 'lc/subjs',
    recipes: [
      {
        id: 'go-install',
        method: 'go',
        label: 'go install github.com/lc/subjs@latest',
        command: buildSafeCommand({
          binary: 'go',
          args: ['install', '-v', 'github.com/lc/subjs@latest'],
          timeoutSec: 300,
        }),
      },
    ],
  },
  summarizeConfig(cfg) {
    const eng = String(cfg.engine ?? 'subjs');
    return `${eng} · ${Number(cfg.concurrency ?? 10)} workers`;
  },
  buildCommand(cfg, input, ctx) {
    const urls = extractValidUrls(input, 'js_finder', true);
    const engine = String(cfg.engine ?? 'subjs');
    if (engine === 'getJS') {
      const args: string[] = [
        '-threads',
        String(Number(cfg.concurrency ?? 10)),
        '-timeout',
        `${Number(cfg.timeoutSec ?? 15)}s`,
      ];
      if (cfg.completeRelative !== false) args.push('-complete');
      if (cfg.resolveJs) args.push('-resolve');
      return finalizeManifestCommand({
        manifest: jsFinderManifest,
        binary: 'getJS',
        args,
        stdinLines: urls,
        timeoutSec: 300,
        ctx,
      });
    }
    const args: string[] = [
      '-c',
      String(Number(cfg.concurrency ?? 10)),
      '-t',
      String(Number(cfg.timeoutSec ?? 15)),
    ];
    return finalizeManifestCommand({
      manifest: jsFinderManifest,
      binary: 'subjs',
      args,
      stdinLines: urls,
      timeoutSec: 300,
      ctx,
    });
  },
  parseOutput(stdout, sourceNode, options) {
    return parseUrlLines(stdout, sourceNode, 'js_finder', options, 'url');
  },
});
