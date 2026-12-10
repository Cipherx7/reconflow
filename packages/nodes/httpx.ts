import { validateNodeManifest, type NodeManifest } from './schema';
import {
  assertNoShellMetacharacters,
  extractValidHostsOrIps,
  finalizeManifestCommand,
  validatePortSpec,
} from './commandBuilder';
import { httpxNode } from '../../src/shared/nodes/transformNodes';

export const httpxManifest: NodeManifest = validateNodeManifest({
  id: 'httpx',
  label: 'httpx',
  description: 'Fast HTTP/HTTPS probing, status codes, title, technology fingerprinting, TLS/JARM, ASN, CDN, and favicon hash extraction.',
  category: 'Resolve and probe',
  legacyCategory: 'Transform',
  riskClass: 'active-light',
  binary: 'httpx',
  executionKind: 'cli',
  manDocUrl: 'https://docs.projectdiscovery.io/tools/httpx/overview',
  manIsExternal: true,
  installRecipeId: 'httpx',
  minVersion: '1.6.0',
  inputTypes: ['domain', 'host', 'url', 'port'],
  outputItemType: 'url',
  extraOutputTypes: ['host', 'tech'],
  outputSchema: {
    summary: 'Full HTTP probe metadata including status, title, redirect chain, IP/A/CNAME records, tech stack, webserver, CDN, ASN, JARM, and favicon.',
    fields: [
      { path: 'type', type: '"host"', description: 'Live HTTP service envelope' },
      { path: 'value', type: 'string', description: 'Live URL (e.g. https://app.example.com:443)' },
      { path: 'meta.statusCode', type: 'number', description: 'HTTP status code' },
      { path: 'meta.title', type: 'string?', description: 'HTML page title' },
      { path: 'meta.tech', type: 'string[]', description: 'Detected technologies' },
      { path: 'meta.hostIp', type: 'string?', description: 'Resolved IP address' },
      { path: 'meta.cdnName', type: 'string?', description: 'Detected CDN provider' },
    ],
    sample: {
      type: 'host',
      value: 'https://www.example.com:443',
      source: 'httpx',
      firstSeen: '2026-12-09T12:00:00.000Z',
      meta: { statusCode: 200, title: 'Example', tech: ['Nginx', 'HSTS'], hostIp: '93.184.216.34' },
    },
  },
  options: [
    {
      key: 'statusCode',
      label: 'Status code (-sc)',
      group: 'Basic',
      type: 'bool',
      flag: '-sc',
      flagMode: 'presence',
      default: true,
      helpText: 'Display response HTTP status code.',
    },
    {
      key: 'title',
      label: 'Page title (-title)',
      group: 'Basic',
      type: 'bool',
      flag: '-title',
      flagMode: 'presence',
      default: true,
      helpText: 'Extract HTML <title> from responses.',
    },
    {
      key: 'techDetect',
      label: 'Tech detect (-td)',
      group: 'Basic',
      type: 'bool',
      flag: '-td',
      flagAliases: ['-tech-detect'],
      flagMode: 'presence',
      default: true,
      helpText: 'Fingerprint web frameworks and technologies using Wappalyzer signatures.',
    },
    {
      key: 'contentLength',
      label: 'Content length (-cl)',
      group: 'Basic',
      type: 'bool',
      flag: '-cl',
      flagMode: 'presence',
      default: true,
      helpText: 'Include response content length, word count, and line count.',
    },
    {
      key: 'webServer',
      label: 'Web server (-server)',
      group: 'Basic',
      type: 'bool',
      flag: '-server',
      flagAliases: ['-web-server'],
      flagMode: 'presence',
      default: true,
      helpText: 'Extract Server response header.',
    },
    {
      key: 'followRedirects',
      label: 'Follow redirects (-fr)',
      group: 'Basic',
      type: 'bool',
      flag: '-fr',
      flagAliases: ['-follow-redirects'],
      flagMode: 'presence',
      default: true,
      helpText: 'Follow HTTP 3xx redirects and capture final URL + chain status codes.',
    },
    {
      key: 'ports',
      label: 'Custom ports (-p)',
      group: 'Basic',
      type: 'string',
      flag: '-p',
      default: '80,443',
      placeholder: '80,443,8080,8443',
      helpText: 'Comma-separated ports or ranges to probe.',
    },
    {
      key: 'threads',
      label: 'Threads (-threads)',
      group: 'Performance',
      type: 'int',
      flag: '-threads',
      flagAliases: ['-t'],
      range: { min: 1, max: 200 },
      default: 40,
      helpText: 'Concurrent HTTP worker threads.',
    },
    {
      key: 'rateLimit',
      label: 'Rate limit (-rl req/s)',
      group: 'Performance',
      type: 'int',
      flag: '-rl',
      flagAliases: ['-rate-limit'],
      range: { min: 1, max: 1000 },
      default: 150,
      helpText: 'Maximum HTTP requests per second.',
    },
    {
      key: 'timeoutSec',
      label: 'Timeout (-timeout sec)',
      group: 'Performance',
      type: 'int',
      flag: '-timeout',
      range: { min: 2, max: 60 },
      default: 10,
      helpText: 'Per-request timeout in seconds.',
    },
    {
      key: 'retries',
      label: 'Retries (-retries)',
      group: 'Performance',
      type: 'int',
      flag: '-retries',
      range: { min: 0, max: 5 },
      default: 1,
      helpText: 'Number of retries for transient failures.',
    },
    {
      key: 'includeIp',
      label: 'Resolve IP (-ip)',
      group: 'Advanced',
      type: 'bool',
      flag: '-ip',
      flagMode: 'presence',
      default: true,
      helpText: 'Include resolved host IP and A records.',
    },
    {
      key: 'includeCname',
      label: 'Include CNAME (-cname)',
      group: 'Advanced',
      type: 'bool',
      flag: '-cname',
      flagMode: 'presence',
      default: true,
      helpText: 'Include CNAME chain for each host.',
    },
    {
      key: 'includeCdn',
      label: 'Detect CDN (-cdn)',
      group: 'Advanced',
      type: 'bool',
      flag: '-cdn',
      flagMode: 'presence',
      default: true,
      helpText: 'Identify CDN/WAF edge provider.',
    },
    {
      key: 'includeAsn',
      label: 'Include ASN (-asn)',
      group: 'Advanced',
      type: 'bool',
      flag: '-asn',
      flagMode: 'presence',
      default: false,
      helpText: 'Attach ASN number, org name, and CIDR range.',
    },
    {
      key: 'includeJarm',
      label: 'JARM fingerprint (-jarm)',
      group: 'Advanced',
      type: 'bool',
      flag: '-jarm',
      flagMode: 'presence',
      default: false,
      helpText: 'Compute TLS JARM fingerprint (adds ~10 TLS handshakes per host).',
    },
    {
      key: 'includeFavicon',
      label: 'Favicon hash (-favicon)',
      group: 'Advanced',
      type: 'bool',
      flag: '-favicon',
      flagMode: 'presence',
      default: false,
      helpText: 'Fetch and compute mmh3 hash of /favicon.ico.',
    },
    {
      key: 'includeLocation',
      label: 'Extract Location header (-location)',
      group: 'Advanced',
      type: 'bool',
      flag: '-location',
      flagMode: 'presence',
      default: true,
      helpText: 'Record redirect Location header.',
    },
    {
      key: 'pathList',
      label: 'Custom paths (-path)',
      group: 'Advanced',
      type: 'string',
      flag: '-path',
      default: '',
      placeholder: '/robots.txt,/sitemap.xml,/.well-known/security.txt',
      helpText: 'Optional comma-separated paths to probe on each live host.',
    },
    {
      key: 'matchCodes',
      label: 'Match status codes (-mc)',
      group: 'Advanced',
      type: 'list',
      flag: '-mc',
      default: '',
      placeholder: '200,204,301,302,403',
      helpText: 'Only output responses matching these status codes.',
    },
    {
      key: 'filterCodes',
      label: 'Filter status codes (-fc)',
      group: 'Advanced',
      type: 'list',
      flag: '-fc',
      default: '',
      placeholder: '404,502,503',
      helpText: 'Exclude responses matching these status codes.',
    },
  ],
  requiredApiKeys: [],
  defaultRate: 150,
  maxRate: 1000,
  notes: 'Acts as the primary domain/host -> live URL adapter for downstream web tools.',
  provenance: {
    installRecipeId: 'httpx',
    installMethod: 'go',
    installSource: 'https://github.com/projectdiscovery/httpx',
    verifiedOn: '2026-12-09',
    verifiedVersion: 'v1.6.x',
    minGoVersion: '1.22',
    requiresRoot: false,
  },
  tool: httpxNode.tool,
  summarizeConfig(cfg) {
    const parts = [
      `ports ${String(cfg.ports || '80,443')}`,
      `${Number(cfg.rateLimit ?? 150)} req/s`,
      `${Number(cfg.threads ?? 40)} threads`,
    ];
    if (cfg.techDetect !== false) parts.push('tech');
    if (cfg.includeAsn) parts.push('asn');
    if (cfg.includeJarm) parts.push('jarm');
    return parts.join(' · ');
  },
  buildCommand(cfg, input, ctx) {
    const targets = extractValidHostsOrIps(input, 'httpx');
    const args: string[] = ['-silent', '-json'];
    if (cfg.statusCode !== false) args.push('-sc');
    if (cfg.title !== false) args.push('-title');
    if (cfg.techDetect !== false) args.push('-td');
    if (cfg.contentLength !== false) args.push('-cl');
    if (cfg.webServer !== false) args.push('-server');
    if (cfg.followRedirects !== false) args.push('-fr');
    if (cfg.includeIp !== false) args.push('-ip');
    if (cfg.includeCname !== false) args.push('-cname');
    if (cfg.includeCdn !== false) args.push('-cdn');
    if (cfg.includeAsn) args.push('-asn');
    if (cfg.includeJarm) args.push('-jarm');
    if (cfg.includeFavicon) args.push('-favicon');
    if (cfg.includeLocation !== false) args.push('-location');

    const ports = validatePortSpec(String(cfg.ports ?? '80,443'));
    if (ports) args.push('-p', ports);

    if (cfg.pathList && String(cfg.pathList).trim()) {
      const p = assertNoShellMetacharacters(String(cfg.pathList).trim(), 'pathList');
      args.push('-path', p);
    }
    if (cfg.matchCodes && String(cfg.matchCodes).trim()) {
      const mc = assertNoShellMetacharacters(String(cfg.matchCodes).trim(), 'matchCodes');
      args.push('-mc', mc);
    }
    if (cfg.filterCodes && String(cfg.filterCodes).trim()) {
      const fc = assertNoShellMetacharacters(String(cfg.filterCodes).trim(), 'filterCodes');
      args.push('-fc', fc);
    }

    args.push('-threads', String(Number(cfg.threads ?? 40)));
    args.push('-rl', String(Number(cfg.rateLimit ?? 150)));
    args.push('-timeout', String(Number(cfg.timeoutSec ?? 10)));
    args.push('-retries', String(Number(cfg.retries ?? 1)));

    return finalizeManifestCommand({
      manifest: httpxManifest,
      binary: 'httpx',
      args,
      stdinLines: targets,
      timeoutSec: 420,
      ctx,
    });
  },
  parseOutput: httpxNode.parseOutput,
});
