import { validateNodeManifest, type NodeManifest } from './schema';
import { extractValidUrls, finalizeManifestCommand } from './commandBuilder';
import { parseUrlLines } from './parserHelpers';
import { buildSafeCommand, validateSafeExtensions, validateSafeTokenList } from '../../src/shared/safeCommand';

export const uroManifest: NodeManifest = validateNodeManifest({
  id: 'uro',
  label: 'uro',
  description: 'Declutters URL lists by collapsing redundant pagination, blog slugs, and static assets offline without sending HTTP requests.',
  category: 'Params',
  legacyCategory: 'Transform',
  riskClass: 'passive',
  binary: 'uro',
  executionKind: 'cli',
  manDocUrl: 'https://github.com/s0md3v/uro',
  manIsExternal: true,
  installRecipeId: 'uro',
  minVersion: '1.0.0',
  inputTypes: ['url', 'endpoint', 'param'],
  outputItemType: 'url',
  outputSchema: {
    summary: 'Decluttered, unique URL leads with static noise removed.',
    fields: [
      { path: 'type', type: '"url"', description: 'URL item type' },
      { path: 'value', type: 'string', description: 'Unique decluttered URL' },
    ],
    sample: {
      type: 'url',
      value: 'https://app.example.com/item?id=1',
      source: 'uro',
      firstSeen: '2026-12-09T12:00:00.000Z',
      meta: { host: 'app.example.com', path: '/item', params: ['id'] },
    },
  },
  options: [
    {
      key: 'filters',
      label: 'Structural filters (-f)',
      group: 'Basic',
      type: 'list',
      flag: '-f',
      flagAliases: ['--filter'],
      default: 'hasparams',
      placeholder: 'hasparams,hasext,noext,keepcontent,keepslash',
      helpText: 'Optional uro filter presets (e.g. hasparams, hasext, noext).',
    },
    {
      key: 'whitelist',
      label: 'Whitelist extensions (-w)',
      group: 'Advanced',
      type: 'list',
      flag: '-w',
      flagAliases: ['--whitelist'],
      default: '',
      placeholder: 'js,json,php,aspx',
      helpText: 'Only retain URLs ending with these extensions.',
    },
    {
      key: 'blacklist',
      label: 'Blacklist extensions (-b)',
      group: 'Advanced',
      type: 'list',
      flag: '-b',
      flagAliases: ['--blacklist'],
      default: 'png,jpg,jpeg,gif,svg,css,woff,woff2',
      placeholder: 'png,jpg,gif,css',
      helpText: 'Drop URLs matching these static extensions.',
    },
  ],
  requiredApiKeys: [],
  defaultRate: null,
  notes: '100% offline/passive URL normalization.',
  provenance: {
    installRecipeId: 'uro',
    installMethod: 'uv',
    installSource: 'https://github.com/s0md3v/uro',
    verifiedOn: '2026-12-09',
    verifiedVersion: '1.x',
    minPythonVersion: '3.10',
    requiresRoot: false,
  },
  tool: {
    binary: 'uro',
    versionArgs: ['--help'],
    versionRegex: 'uro|whitelist',
    githubRepo: 's0md3v/uro',
    recipes: [
      {
        id: 'uv-tool',
        method: 'uv',
        label: 'uv tool install uro',
        command: buildSafeCommand({
          binary: 'uv',
          args: ['tool', 'install', 'uro'],
          timeoutSec: 240,
        }),
      },
    ],
  },
  summarizeConfig(cfg) {
    return cfg.filters ? `filter=${String(cfg.filters)} · offline` : 'dedupe URLs · offline';
  },
  buildCommand(cfg, input, ctx) {
    const urls = extractValidUrls(input, 'uro', false);
    const args: string[] = [];
    const filters = validateSafeTokenList(String(cfg.filters ?? ''), 'uro filters');
    if (filters.length > 0) args.push('--filter', ...filters);
    const wl = validateSafeExtensions(String(cfg.whitelist ?? ''));
    if (wl.length > 0) args.push('--whitelist', ...wl);
    const bl = validateSafeExtensions(String(cfg.blacklist ?? ''));
    if (bl.length > 0) args.push('--blacklist', ...bl);
    return finalizeManifestCommand({
      manifest: uroManifest,
      binary: 'uro',
      args,
      stdinLines: urls,
      timeoutSec: 120,
      ctx,
    });
  },
  parseOutput(stdout, sourceNode, options) {
    return parseUrlLines(stdout, sourceNode, 'uro', options, 'url');
  },
});
