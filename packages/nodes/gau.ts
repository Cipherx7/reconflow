import { validateNodeManifest, type NodeManifest } from './schema';
import { assertNoShellMetacharacters, extractValidDomains, finalizeManifestCommand } from './commandBuilder';
import { validateGauDate, validateSafeExtensions, validateSafeTokenList } from '../../src/shared/safeCommand';
import { gauNode } from '../../src/shared/nodes/reconNodes';

export const gauManifest: NodeManifest = validateNodeManifest({
  id: 'gau',
  label: 'gau',
  description: 'Fetch known archived URLs from AlienVault OTX, Wayback Machine, Common Crawl, and URLScan.',
  category: 'Crawl and URLs',
  legacyCategory: 'Recon',
  riskClass: 'passive',
  binary: 'gau',
  executionKind: 'cli',
  manDocUrl: 'https://github.com/lc/gau',
  manIsExternal: true,
  installRecipeId: 'gau',
  minVersion: '2.2.0',
  inputTypes: ['domain', 'host'],
  outputItemType: 'url',
  outputSchema: {
    summary: 'Archived URL envelopes with parsed host, path, query parameters, and file extension.',
    fields: [
      { path: 'type', type: '"url"', description: 'URL item type' },
      { path: 'value', type: 'string', description: 'Full historical URL' },
      { path: 'meta.params', type: 'string[]', description: 'Extracted query parameter names' },
      { path: 'meta.ext', type: 'string', description: 'File extension (e.g. js, php, json)' },
    ],
    sample: {
      type: 'url',
      value: 'https://app.example.com/api/v1/users?id=42',
      source: 'gau',
      firstSeen: '2026-12-09T12:00:00.000Z',
      meta: { host: 'app.example.com', path: '/api/v1/users', params: ['id'], ext: '' },
    },
  },
  options: [
    {
      key: 'includeSubs',
      label: 'Include subdomains (--subs)',
      group: 'Basic',
      type: 'bool',
      flag: '--subs',
      flagMode: 'presence',
      default: true,
      helpText: 'Include archived URLs across all subdomains of the target domain.',
    },
    {
      key: 'providers',
      label: 'Providers (--providers)',
      group: 'Basic',
      type: 'list',
      flag: '--providers',
      default: 'wayback,commoncrawl,otx,urlscan',
      placeholder: 'wayback,commoncrawl,otx,urlscan',
      helpText: 'Archive providers to query.',
    },
    {
      key: 'blacklist',
      label: 'Blacklist extensions (--blacklist)',
      group: 'Basic',
      type: 'list',
      flag: '--blacklist',
      default: 'png,jpg,jpeg,gif,svg,woff,woff2,ttf,eot,ico,css',
      placeholder: 'png,jpg,gif,css,woff2',
      helpText: 'Skip noisy static asset extensions.',
    },
    {
      key: 'threads',
      label: 'Threads (--threads)',
      group: 'Performance',
      type: 'int',
      flag: '--threads',
      range: { min: 1, max: 20 },
      default: 5,
      helpText: 'Number of concurrent worker threads.',
    },
    {
      key: 'timeoutSec',
      label: 'Request timeout (sec)',
      group: 'Performance',
      type: 'int',
      flag: '--timeout',
      range: { min: 5, max: 120 },
      default: 45,
      helpText: 'HTTP timeout per archive provider.',
    },
    {
      key: 'matchStatus',
      label: 'Match status codes (--mc)',
      group: 'Advanced',
      type: 'list',
      flag: '--mc',
      default: '',
      placeholder: '200,301,302',
      helpText: 'Only include archived responses with these HTTP status codes (when supported by gau version).',
    },
    {
      key: 'filterStatus',
      label: 'Filter status codes (--fc)',
      group: 'Advanced',
      type: 'list',
      flag: '--fc',
      default: '',
      placeholder: '404,410',
      helpText: 'Exclude archived responses with these HTTP status codes.',
    },
    {
      key: 'matchMime',
      label: 'Match MIME types (--mt)',
      group: 'Advanced',
      type: 'list',
      flag: '--mt',
      default: '',
      placeholder: 'text/html,application/javascript,application/json',
      helpText: 'Only include responses matching these MIME types.',
    },
    {
      key: 'filterMime',
      label: 'Filter MIME types (--ft)',
      group: 'Advanced',
      type: 'list',
      flag: '--ft',
      default: '',
      placeholder: 'image/png,image/jpeg',
      helpText: 'Exclude responses matching these MIME types.',
    },
    {
      key: 'fromDate',
      label: 'From date (--from YYYYMM)',
      group: 'Advanced',
      type: 'string',
      flag: '--from',
      default: '',
      placeholder: '202401',
      helpText: 'Fetch archived URLs starting from YYYYMM.',
    },
    {
      key: 'toDate',
      label: 'To date (--to YYYYMM)',
      group: 'Advanced',
      type: 'string',
      flag: '--to',
      default: '',
      placeholder: '202612',
      helpText: 'Fetch archived URLs up to YYYYMM.',
    },
  ],
  requiredApiKeys: [],
  defaultRate: 5,
  notes: 'Purely passive; queries public web archives without contacting the target.',
  provenance: {
    installRecipeId: 'gau',
    installMethod: 'go',
    installSource: 'https://github.com/lc/gau',
    verifiedOn: '2026-12-09',
    verifiedVersion: 'v2.2.x',
    minGoVersion: '1.21',
    requiresRoot: false,
  },
  tool: gauNode.tool,
  summarizeConfig(cfg) {
    const parts = [cfg.includeSubs ? 'with subs' : 'root only', `${Number(cfg.threads ?? 5)} threads`];
    if (cfg.fromDate || cfg.toDate) parts.push(`${String(cfg.fromDate || '*')}..${String(cfg.toDate || '*')}`);
    return parts.join(' · ');
  },
  buildCommand(cfg, input, ctx) {
    const domains = extractValidDomains(input, 'gau');
    const args: string[] = ['--threads', String(Number(cfg.threads ?? 5)), '--timeout', String(Number(cfg.timeoutSec ?? 45))];
    if (cfg.includeSubs) args.push('--subs');
    const providers = validateSafeTokenList(String(cfg.providers ?? ''), 'gau providers');
    if (providers.length > 0) args.push('--providers', providers.join(','));
    const bl = validateSafeExtensions(String(cfg.blacklist ?? ''));
    if (bl.length > 0) args.push('--blacklist', bl.join(','));
    if (cfg.matchStatus && String(cfg.matchStatus).trim()) {
      const mc = assertNoShellMetacharacters(String(cfg.matchStatus).trim(), 'matchStatus');
      args.push('--mc', mc);
    }
    if (cfg.filterStatus && String(cfg.filterStatus).trim()) {
      const fc = assertNoShellMetacharacters(String(cfg.filterStatus).trim(), 'filterStatus');
      args.push('--fc', fc);
    }
    if (cfg.matchMime && String(cfg.matchMime).trim()) {
      const mt = assertNoShellMetacharacters(String(cfg.matchMime).trim(), 'matchMime');
      args.push('--mt', mt);
    }
    if (cfg.filterMime && String(cfg.filterMime).trim()) {
      const ft = assertNoShellMetacharacters(String(cfg.filterMime).trim(), 'filterMime');
      args.push('--ft', ft);
    }
    const fromD = validateGauDate(String(cfg.fromDate ?? ''));
    if (fromD) args.push('--from', fromD);
    const toD = validateGauDate(String(cfg.toDate ?? ''));
    if (toD) args.push('--to', toD);

    return finalizeManifestCommand({
      manifest: gauManifest,
      binary: 'gau',
      args,
      stdinLines: domains,
      timeoutSec: 420,
      ctx,
    });
  },
  parseOutput: gauNode.parseOutput,
});
