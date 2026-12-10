import { validateNodeManifest, type NodeManifest } from './schema';

export const filterManifest: NodeManifest = validateNodeManifest({
  id: 'filter',
  label: 'Filter',
  description: 'Filter items by regex on any field, HTTP status code, CDN flag, technology stack, parameter class, or keyword list.',
  category: 'Utilities',
  legacyCategory: 'Transform',
  riskClass: 'passive',
  binary: null,
  executionKind: 'local',
  manDocUrl: 'reconflow://docs/filter',
  manIsExternal: false,
  installRecipeId: null,
  minVersion: null,
  inputTypes: ['domain', 'host', 'url', 'endpoint', 'param', 'port', 'tech', 'finding', 'secret', 'screenshot', 'asn'],
  outputItemType: 'host',
  outputSchema: {
    summary: 'Subset of incoming items matching all configured filter predicates.',
    fields: [{ path: 'value', type: 'string', description: 'Matched item value' }],
    sample: { type: 'url', value: 'https://admin.example.com/config', source: 'Filter', firstSeen: '2026-12-09T12:00:00.000Z', meta: { statusCode: 200 } },
  },
  options: [
    {
      key: 'field',
      label: 'Regex target field',
      group: 'Basic',
      type: 'enum',
      allowedValues: ['value', 'title', 'tech', 'url', 'path', 'source', 'any'],
      default: 'value',
      helpText: 'Item field to test against the include/exclude regex.',
    },
    {
      key: 'includeRegex',
      label: 'Include regex',
      group: 'Basic',
      type: 'string',
      default: '',
      placeholder: 'api|admin|staging',
      helpText: 'Keep items where the target field matches this case-insensitive regex.',
    },
    {
      key: 'excludeRegex',
      label: 'Exclude regex',
      group: 'Basic',
      type: 'string',
      default: '',
      placeholder: '\\.(png|jpg|css|woff2)$',
      helpText: 'Drop items where the target field matches this regex.',
    },
    {
      key: 'keywords',
      label: 'Keyword list (any match)',
      group: 'Basic',
      type: 'list',
      default: '',
      placeholder: 'config,admin,ini,backup,debug',
      helpText: 'Comma-separated keywords (e.g. config,admin,ini); keeps items matching any keyword.',
    },
    {
      key: 'statusCodes',
      label: 'HTTP status codes',
      group: 'Basic',
      type: 'list',
      default: '',
      placeholder: '200,301,302,403',
      helpText: 'Keep only items with one of these HTTP status codes.',
    },
    {
      key: 'cdnFilter',
      label: 'CDN status',
      group: 'Advanced',
      type: 'enum',
      allowedValues: ['any', 'cdn_only', 'non_cdn_only'],
      default: 'any',
      helpText: 'Filter hosts by whether they sit behind a CDN (e.g. Cloudflare/Akamai).',
    },
    {
      key: 'techContains',
      label: 'Tech contains',
      group: 'Advanced',
      type: 'string',
      default: '',
      placeholder: 'nginx,next.js,wordpress',
      helpText: 'Keep items whose detected technology list contains any of these substrings.',
    },
    {
      key: 'paramClassEquals',
      label: 'Parameter class equals',
      group: 'Advanced',
      type: 'string',
      default: '',
      placeholder: 'ssrf,redirect,idor,lfi',
      helpText: 'Keep items classified by gf with matching parameter class(es).',
    },
    {
      key: 'minSeverity',
      label: 'Minimum finding severity',
      group: 'Advanced',
      type: 'enum',
      allowedValues: ['any', 'info', 'low', 'medium', 'high', 'critical'],
      default: 'any',
      helpText: 'For findings, drop items below this severity level.',
    },
    {
      key: 'onlyJs',
      label: 'JavaScript URLs only',
      group: 'Advanced',
      type: 'bool',
      default: false,
      helpText: 'Keep only .js / .mjs URLs.',
    },
    {
      key: 'onlyWithParams',
      label: 'Parameterized URLs only',
      group: 'Advanced',
      type: 'bool',
      default: false,
      helpText: 'Keep only URLs that include query parameters.',
    },
  ],
  requiredApiKeys: [],
  defaultRate: null,
  notes: 'All active predicates are combined with logical AND.',
  provenance: {
    installRecipeId: null,
    installMethod: 'none',
    installSource: 'built-in',
    verifiedOn: '2026-12-09',
    verifiedVersion: '1.0.0',
    requiresRoot: false,
  },
  summarizeConfig(cfg) {
    const parts: string[] = [];
    if (cfg.includeRegex) parts.push(`/${String(cfg.includeRegex)}/`);
    if (cfg.keywords) parts.push(`kw:${String(cfg.keywords).slice(0, 20)}`);
    if (cfg.statusCodes) parts.push(`HTTP ${String(cfg.statusCodes)}`);
    if (cfg.cdnFilter && cfg.cdnFilter !== 'any') parts.push(String(cfg.cdnFilter));
    if (cfg.techContains) parts.push(`tech:${String(cfg.techContains)}`);
    if (cfg.paramClassEquals) parts.push(`class:${String(cfg.paramClassEquals)}`);
    if (cfg.onlyJs) parts.push('JS only');
    return parts.length > 0 ? parts.join(' · ') : 'pass all';
  },
});
