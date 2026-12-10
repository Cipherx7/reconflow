import { validateNodeManifest, type NodeManifest } from './schema';
import { assertNoShellMetacharacters, extractValidDomains, finalizeManifestCommand } from './commandBuilder';
import { parseUrlLines } from './parserHelpers';
import { buildSafeCommand } from '../../src/shared/safeCommand';

export const paramspiderManifest: NodeManifest = validateNodeManifest({
  id: 'paramspider',
  label: 'ParamSpider',
  description: 'Mines parameterized URLs from Wayback Machine archives without touching target servers.',
  category: 'Params',
  legacyCategory: 'Recon',
  riskClass: 'passive',
  binary: 'paramspider',
  executionKind: 'cli',
  manDocUrl: 'https://github.com/devanshbatham/ParamSpider',
  manIsExternal: true,
  installRecipeId: 'paramspider',
  minVersion: '1.0.0',
  inputTypes: ['domain', 'host'],
  outputItemType: 'param',
  extraOutputTypes: ['url'],
  outputSchema: {
    summary: 'Parameterized URL leads mined from web archives.',
    fields: [
      { path: 'type', type: '"param"', description: 'Parameter item type' },
      { path: 'value', type: 'string', description: 'Parameterized URL' },
      { path: 'meta.params', type: 'string[]', description: 'Discovered query parameter names' },
    ],
    sample: {
      type: 'param',
      value: 'https://app.example.com/search?q=FUZZ&page=FUZZ',
      source: 'paramspider',
      firstSeen: '2026-12-09T12:00:00.000Z',
      meta: { host: 'app.example.com', path: '/search', params: ['q', 'page'] },
    },
  },
  options: [
    {
      key: 'placeholder',
      label: 'Value placeholder (-p)',
      group: 'Basic',
      type: 'string',
      flag: '-p',
      default: 'FUZZ',
      placeholder: 'FUZZ',
      helpText: 'Static placeholder used to normalize query parameter values (no payloads).',
    },
    {
      key: 'stream',
      label: 'Stream output (-s)',
      group: 'Basic',
      type: 'bool',
      flag: '-s',
      flagMode: 'presence',
      default: true,
      helpText: 'Stream discovered URLs to stdout.',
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
  notes: 'Purely passive; queries Wayback Machine CDX API.',
  provenance: {
    installRecipeId: 'paramspider',
    installMethod: 'uv',
    installSource: 'https://github.com/devanshbatham/ParamSpider',
    verifiedOn: '2026-12-09',
    verifiedVersion: '1.x',
    minPythonVersion: '3.10',
    requiresRoot: false,
  },
  tool: {
    binary: 'paramspider',
    versionArgs: ['--help'],
    versionRegex: 'paramspider|domain',
    githubRepo: 'devanshbatham/ParamSpider',
    recipes: [
      {
        id: 'uv-tool',
        method: 'uv',
        label: 'uv tool install git+https://github.com/devanshbatham/ParamSpider.git',
        command: buildSafeCommand({
          binary: 'uv',
          args: ['tool', 'install', 'git+https://github.com/devanshbatham/ParamSpider.git'],
          timeoutSec: 300,
        }),
      },
    ],
  },
  summarizeConfig(cfg) {
    return `placeholder=${String(cfg.placeholder || 'FUZZ')} · passive`;
  },
  buildCommand(cfg, input, ctx) {
    const domains = extractValidDomains(input, 'paramspider');
    const placeholder = assertNoShellMetacharacters(String(cfg.placeholder ?? 'FUZZ').trim() || 'FUZZ', 'placeholder');
    const args: string[] = ['-d', domains[0]!, '-p', placeholder];
    if (cfg.stream !== false) args.push('-s');
    return finalizeManifestCommand({
      manifest: paramspiderManifest,
      binary: 'paramspider',
      args,
      timeoutSec: Number(cfg.timeoutSec ?? 240),
      ctx,
    });
  },
  parseOutput(stdout, sourceNode, options) {
    return parseUrlLines(stdout, sourceNode, 'paramspider', options, 'param');
  },
});
