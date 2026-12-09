import {
  JavaScriptConfigSchema,
  FilterConfigSchema,
  MergeConfigSchema,
  SortLimitConfigSchema,
  HttpxConfigSchema,
} from '../schemas';
import { HttpxEnvelopeSchema } from '../envelope';
import { NoActionableTargetsError, buildSafeCommand } from '../safeCommand';
import { extractProbeableHost } from '../dnsClassification';
import { parseRawHttpxJsonObject } from '../httpxResults';
import { extractHostFromValue, extractRootDomain } from '../scope';
import type { FindingSeverity, ReconItem, ReconNodePlugin } from '../types';
import type { z } from 'zod';

type JsCfg = z.infer<typeof JavaScriptConfigSchema>;
type FilterCfg = z.infer<typeof FilterConfigSchema>;
type MergeCfg = z.infer<typeof MergeConfigSchema>;
type SortLimitCfg = z.infer<typeof SortLimitConfigSchema>;
type HttpxCfg = z.infer<typeof HttpxConfigSchema>;

const SEVERITY_RANK: Record<FindingSeverity, number> = {
  info: 0,
  low: 1,
  medium: 2,
  high: 3,
  critical: 4,
};

export const JS_SNIPPETS: Array<{ id: string; label: string; description: string; code: string }> = [
  {
    id: 'extract-params',
    label: 'Extract parameters from URLs',
    description: 'Keep URLs containing query parameters and attach parameter names in meta.',
    code: `// Input items follow { type, value, source, firstSeen, meta }
// Must return an array of valid item envelopes.
return items
  .filter(item => item.value.includes("?"))
  .map(item => ({
    ...item,
    meta: {
      ...(item.meta || {}),
      params: helpers.extractParams(item.value),
      tags: ["has-params"],
    },
  }));`,
  },
  {
    id: 'group-root-domain',
    label: 'Group by root domain',
    description: 'Attach root-domain asset counts in meta and sort by root domain.',
    code: `// Group and tag assets by root domain
const grouped = helpers.groupBy(items, item => helpers.getRootDomain(item.value));
return items
  .map(item => {
    const root = helpers.getRootDomain(item.value);
    return {
      ...item,
      meta: {
        ...(item.meta || {}),
        rootDomain: root,
        rootAssetCount: (grouped[root] || []).length,
      },
    };
  })
  .sort((a, b) => String(a.meta.rootDomain).localeCompare(String(b.meta.rootDomain)));`,
  },
  {
    id: 'interesting-paths',
    label: 'Filter interesting paths',
    description: 'Keep URLs containing admin, api, internal, .git, backup, debug, or graphql.',
    code: `// Keep high-signal reconnaissance paths
const interesting = /\\/(admin|api|internal|\\.git|backup|swagger|graphql|debug|staging|config)/i;
return items
  .filter(item => interesting.test(item.value))
  .map(item => ({
    ...item,
    meta: { ...(item.meta || {}), tags: ["interesting-path"] },
  }));`,
  },
  {
    id: 'extract-js',
    label: 'Extract JS file URLs',
    description: 'Isolate JavaScript bundle URLs for endpoint and secret review.',
    code: `// Extract JavaScript asset URLs
return items
  .filter(item => /\\.m?js(\\?|$)/i.test(item.value))
  .map(item => ({
    ...item,
    meta: { ...(item.meta || {}), isJs: true, tags: ["js-asset"] },
  }));`,
  },
];

function evaluateCondition(item: ReconItem, field: string, operator: string, pattern: string): boolean {
  let raw: string | number = '';
  switch (field) {
    case 'value':
      raw = item.value;
      break;
    case 'kind':
      raw = item.type ?? item.kind;
      break;
    case 'source':
      raw = item.sources.join(',');
      break;
    case 'rootDomain':
      raw = item.rootDomain ?? '';
      break;
    case 'severity':
      raw = (item.meta?.severity as string | undefined) ?? item.metadata?.severity ?? 'info';
      break;
    case 'statusCode':
      raw = (item.meta?.statusCode as number | undefined) ?? item.metadata?.statusCode ?? 0;
      break;
    case 'title':
      raw = (item.meta?.title as string | undefined) ?? item.metadata?.title ?? '';
      break;
    default:
      raw = item.value;
  }

  const strVal = String(raw);
  switch (operator) {
    case 'contains':
      return strVal.toLowerCase().includes(pattern.toLowerCase());
    case 'not_contains':
      return !strVal.toLowerCase().includes(pattern.toLowerCase());
    case 'equals':
      return strVal.toLowerCase() === pattern.toLowerCase();
    case 'regex':
      try {
        return new RegExp(pattern, 'i').test(strVal);
      } catch {
        return false;
      }
    case 'not_regex':
      try {
        return !new RegExp(pattern, 'i').test(strVal);
      } catch {
        return true;
      }
    case 'gte': {
      if (field === 'severity') {
        const a = SEVERITY_RANK[strVal.toLowerCase() as FindingSeverity] ?? 0;
        const b = SEVERITY_RANK[pattern.toLowerCase() as FindingSeverity] ?? 0;
        return a >= b;
      }
      return Number(raw) >= Number(pattern);
    }
    case 'lte': {
      if (field === 'severity') {
        const a = SEVERITY_RANK[strVal.toLowerCase() as FindingSeverity] ?? 0;
        const b = SEVERITY_RANK[pattern.toLowerCase() as FindingSeverity] ?? 0;
        return a <= b;
      }
      return Number(raw) <= Number(pattern);
    }
    default:
      return true;
  }
}

export function applyFilterConfig(items: ReconItem[], cfg: FilterCfg): ReconItem[] {
  return items.filter((item) => {
    const first = evaluateCondition(item, cfg.field, cfg.operator, cfg.pattern);
    let matched = first;
    if (cfg.secondField !== 'none' && cfg.secondPattern.trim()) {
      const second = evaluateCondition(item, cfg.secondField, cfg.secondOperator, cfg.secondPattern);
      matched = cfg.combinator === 'AND' ? first && second : first || second;
    }
    return cfg.action === 'keep' ? matched : !matched;
  });
}

export function applyMergeAndDedupe(items: ReconItem[], cfg: MergeCfg): ReconItem[] {
  const map = new Map<string, ReconItem>();
  for (const item of items) {
    const dedupeKey =
      cfg.dedupeBy === 'value'
        ? item.value.toLowerCase()
        : cfg.dedupeBy === 'rootDomain'
          ? (item.rootDomain ?? extractRootDomain(item.value)).toLowerCase()
          : item.key;

    const existing = map.get(dedupeKey);
    if (!existing) {
      map.set(dedupeKey, {
        ...item,
        sources: Array.from(new Set(item.sources.length > 0 ? item.sources : [item.source])),
      });
    } else if (cfg.trackSources) {
      const mergedSources = Array.from(new Set([...existing.sources, ...item.sources, item.source]));
      const mergedMeta: Record<string, unknown> = { ...(existing.meta ?? {}) };
      for (const [k, v] of Object.entries(item.meta ?? {})) {
        if (v !== undefined) mergedMeta[k] = v;
      }
      const mergedMetadata: NonNullable<ReconItem['metadata']> = { ...(existing.metadata ?? {}) };
      for (const [k, v] of Object.entries(item.metadata ?? {})) {
        if (v !== undefined) mergedMetadata[k] = v;
      }
      const combinedIps = Array.from(
        new Set([
          ...(existing.metadata?.ip ? [existing.metadata.ip] : []),
          ...(existing.metadata?.ips ?? []),
          ...(item.metadata?.ip ? [item.metadata.ip] : []),
          ...(item.metadata?.ips ?? []),
        ]),
      );
      if (combinedIps.length > 0) {
        mergedMetadata.ip = mergedMetadata.ip ?? combinedIps[0];
        mergedMetadata.ips = combinedIps;
      }
      const combinedCnames = Array.from(
        new Set([...(existing.metadata?.cname ?? []), ...(item.metadata?.cname ?? [])]),
      );
      if (combinedCnames.length > 0) {
        mergedMetadata.cname = combinedCnames;
      }
      const combinedTech = Array.from(
        new Set([...(existing.metadata?.tech ?? []), ...(item.metadata?.tech ?? [])]),
      );
      if (combinedTech.length > 0) {
        mergedMetadata.tech = combinedTech;
      }
      map.set(dedupeKey, {
        ...existing,
        sources: mergedSources,
        meta: mergedMeta,
        metadata: mergedMetadata,
      });
    }
  }
  return Array.from(map.values());
}

export function applySortAndLimit(items: ReconItem[], cfg: SortLimitCfg): ReconItem[] {
  const copy = [...items];
  const dir = cfg.direction === 'asc' ? 1 : -1;
  copy.sort((a, b) => {
    switch (cfg.sortBy) {
      case 'kind':
        return a.kind.localeCompare(b.kind) * dir;
      case 'firstSeen':
        return a.firstSeen.localeCompare(b.firstSeen) * dir;
      case 'sourcesCount':
        return (a.sources.length - b.sources.length) * dir;
      case 'severity': {
        const ra = SEVERITY_RANK[a.metadata?.severity ?? 'info'] ?? 0;
        const rb = SEVERITY_RANK[b.metadata?.severity ?? 'info'] ?? 0;
        return (ra - rb) * dir;
      }
      default:
        return a.value.localeCompare(b.value) * dir;
    }
  });
  return cfg.limit > 0 ? copy.slice(0, cfg.limit) : copy;
}

export const javascriptNode: ReconNodePlugin<JsCfg> = {
  type: 'javascript',
  category: 'Transform',
  label: 'JavaScript',
  description: 'Sandboxed code transform (no network, no filesystem, 5s timeout).',
  docs: {
    man: 'internal://javascript',
    isExternal: false,
    help: 'Executes custom JavaScript inside an isolated sandbox (Web Worker in browser tests, Node VM on workflow runs) with no network or filesystem access and a 5-second CPU limit. Available globals: items, $input, $node["NodeName"].items, $env, helpers, and console. Must return a JSON-serialisable array of valid item envelopes ({ type, value, source, firstSeen, meta }).',
    example: 'return items.filter(i => i.type === "url" && i.value.includes("?"));',
  },
  requiresServer: false,
  configSchema: JavaScriptConfigSchema,
  defaultConfig: {
    code: JS_SNIPPETS[0]!.code,
    timeoutMs: 5000,
    validationState: 'not_run',
    validatedCodeHash: '',
    lastValidationErrors: [],
    lastValidationSummary: '',
  },
  fields: [
    { key: 'code', label: 'Transform script', type: 'code' },
    { key: 'timeoutMs', label: 'Execution timeout (ms, max 5000)', type: 'number', min: 100, max: 5000 },
  ],
  inputs: [{ id: 'in', label: 'items', type: 'any', multiple: true }],
  outputs: [{ id: 'out', label: 'items', type: 'any' }],
  summarizeConfig(cfg) {
    const firstLine = cfg.code.split('\n').find((l) => l.trim() && !l.trim().startsWith('//')) ?? 'custom script';
    return firstLine.trim().slice(0, 32);
  },
};

export const filterNode: ReconNodePlugin<FilterCfg> = {
  type: 'filter',
  category: 'Transform',
  label: 'Filter',
  description: 'Keep or drop items using AND/OR field conditions and regex rules.',
  docs: {
    man: 'internal://filter',
    isExternal: false,
    help: 'Evaluates one or two field conditions combined with AND/OR logic to either keep or drop matching items. Supports contains, regex, equals, and numeric/severity comparisons (gte/lte) across value, kind, source, severity, statusCode, title, and rootDomain.',
    example: 'action: keep · field: value · operator: not_regex · pattern: "\\.(png|jpg|css|svg)$"',
  },
  requiresServer: false,
  configSchema: FilterConfigSchema,
  defaultConfig: {
    combinator: 'AND',
    action: 'keep',
    field: 'value',
    operator: 'not_regex',
    pattern: '\\.(png|jpg|jpeg|gif|css|svg|ico|woff2?)$',
    secondField: 'none',
    secondOperator: 'contains',
    secondPattern: '',
  },
  fields: [
    { key: 'action', label: 'Action', type: 'select', options: ['keep', 'drop'] },
    { key: 'field', label: 'Primary field', type: 'select', options: ['value', 'kind', 'source', 'severity', 'statusCode', 'title', 'rootDomain'] },
    { key: 'operator', label: 'Operator', type: 'select', options: ['contains', 'not_contains', 'regex', 'not_regex', 'equals', 'gte', 'lte'] },
    { key: 'pattern', label: 'Value / Regex', type: 'text', placeholder: '\\.(png|jpg|css)$' },
    { key: 'combinator', label: 'Group logic', type: 'select', options: ['AND', 'OR'] },
    { key: 'secondField', label: 'Second field (optional)', type: 'select', options: ['none', 'value', 'kind', 'source', 'severity', 'statusCode'] },
    { key: 'secondOperator', label: 'Second operator', type: 'select', options: ['contains', 'not_contains', 'regex', 'equals', 'gte'] },
    { key: 'secondPattern', label: 'Second value', type: 'text', placeholder: '?' },
  ],
  inputs: [{ id: 'in', label: 'items', type: 'any', multiple: true }],
  outputs: [{ id: 'out', label: 'filtered', type: 'any' }],
  summarizeConfig(cfg) {
    return `${cfg.action} ${cfg.field} ${cfg.operator} ${cfg.pattern.slice(0, 18)}`;
  },
};

export const mergeNode: ReconNodePlugin<MergeCfg> = {
  type: 'merge',
  category: 'Transform',
  label: 'Dedupe / Merge',
  description: 'Merge multiple upstream branches, deduplicate by key, and track tool provenance.',
  docs: {
    man: 'internal://merge',
    isExternal: false,
    help: 'Combines items from multiple parallel upstream branches (e.g. subfinder + amass + dnsrecon), removes duplicates by key, value, or rootDomain, and merges metadata and contributing tool sources.',
    example: 'dedupeBy: "key" · trackSources: true',
  },
  requiresServer: false,
  configSchema: MergeConfigSchema,
  defaultConfig: {
    dedupeBy: 'key',
    trackSources: true,
  },
  fields: [
    { key: 'dedupeBy', label: 'Deduplicate by', type: 'select', options: ['key', 'value', 'rootDomain'] },
    { key: 'trackSources', label: 'Preserve all contributing tool sources', type: 'boolean' },
  ],
  inputs: [{ id: 'in', label: 'inputs', type: 'any', multiple: true }],
  outputs: [{ id: 'out', label: 'merged', type: 'any' }],
  summarizeConfig(cfg) {
    return `dedupe by ${cfg.dedupeBy}`;
  },
};

export const sortLimitNode: ReconNodePlugin<SortLimitCfg> = {
  type: 'sort_limit',
  category: 'Transform',
  label: 'Sort / Limit',
  description: 'Sort items, cap volume, or split into manageable execution batches.',
  docs: {
    man: 'internal://sort_limit',
    isExternal: false,
    help: 'Deterministically orders items by value, kind, severity, firstSeen, or source count and optionally caps the total volume passed to downstream scanners.',
    example: 'sortBy: "severity" · direction: "desc" · limit: 500',
  },
  requiresServer: false,
  configSchema: SortLimitConfigSchema,
  defaultConfig: {
    sortBy: 'value',
    direction: 'asc',
    limit: 500,
    batchSize: 0,
  },
  fields: [
    { key: 'sortBy', label: 'Sort by', type: 'select', options: ['value', 'kind', 'severity', 'firstSeen', 'sourcesCount'] },
    { key: 'direction', label: 'Order', type: 'select', options: ['asc', 'desc'] },
    { key: 'limit', label: 'Limit (0 = unlimited)', type: 'number', min: 0, max: 100000 },
    { key: 'batchSize', label: 'Batch size (0 = single batch)', type: 'number', min: 0, max: 10000 },
  ],
  inputs: [{ id: 'in', label: 'items', type: 'any', multiple: true }],
  outputs: [{ id: 'out', label: 'items', type: 'any' }],
  summarizeConfig(cfg) {
    return `${cfg.sortBy} ${cfg.direction}${cfg.limit > 0 ? ` · top ${cfg.limit}` : ''}`;
  },
};

export const httpxNode: ReconNodePlugin<HttpxCfg> = {
  type: 'httpx',
  category: 'Transform',
  label: 'Resolve alive',
  description: 'Probe hosts via httpx to keep live HTTP services with status code, title, and tech stack.',
  docs: {
    man: 'https://docs.projectdiscovery.io/opensource/httpx/overview',
    isExternal: true,
  },
  requiresServer: true,
  tool: {
    binary: 'httpx',
    versionArgs: ['-version'],
    versionRegex: 'v?([0-9]+\\.[0-9]+\\.[0-9]+)',
    githubRepo: 'projectdiscovery/httpx',
    preferredAbsPath: '$HOME/go/bin/httpx',
    verifyContains: 'projectdiscovery',
    recipes: [
      {
        id: 'go',
        method: 'go',
        label: 'go install',
        command: buildSafeCommand({
          binary: 'go',
          args: ['install', '-v', 'github.com/projectdiscovery/httpx/cmd/httpx@latest'],
          timeoutSec: 360,
        }),
      },
    ],
  },
  configSchema: HttpxConfigSchema,
  defaultConfig: {
    threads: 30,
    rateLimit: 100,
    techDetect: true,
    title: true,
    statusCode: true,
    followRedirects: true,
    tlsGrab: true,
    cname: true,
    cdn: true,
    asn: true,
    favicon: true,
    includeResponseHeader: false,
    jarm: false,
    ports: '80,443,8080,8443',
    timeoutSec: 180,
  },
  fields: [
    { key: 'ports', label: 'HTTP ports', type: 'text', placeholder: '80,443,8080,8443' },
    { key: 'threads', label: 'Threads', type: 'number', min: 1, max: 100 },
    { key: 'rateLimit', label: 'Rate limit (req/s)', type: 'number', min: 1, max: 300 },
    { key: 'statusCode', label: 'Capture status code (-sc)', type: 'boolean' },
    { key: 'title', label: 'Capture page title (-title)', type: 'boolean' },
    { key: 'techDetect', label: 'Detect technologies (-td)', type: 'boolean' },
    { key: 'followRedirects', label: 'Follow redirects (-follow-redirects)', type: 'boolean' },
    { key: 'tlsGrab', label: 'Grab TLS cert info (-tls-grab)', type: 'boolean' },
    { key: 'cname', label: 'Resolve CNAME records (-cname)', type: 'boolean' },
    { key: 'cdn', label: 'Detect CDN provider (-cdn)', type: 'boolean' },
    { key: 'asn', label: 'Lookup ASN details (-asn)', type: 'boolean' },
    { key: 'favicon', label: 'Hash favicon (-favicon)', type: 'boolean' },
    {
      key: 'includeResponseHeader',
      label: 'Include response headers (-include-response-header)',
      type: 'boolean',
    },
    { key: 'jarm', label: 'TLS JARM fingerprint (-jarm)', type: 'boolean' },
  ],
  inputs: [{ id: 'in', label: 'hosts', type: 'hosts', multiple: true }],
  outputs: [{ id: 'out', label: 'alive hosts', type: 'hosts' }],
  summarizeConfig(cfg) {
    const extras: string[] = [];
    if (cfg.techDetect) extras.push('tech');
    if (cfg.tlsGrab) extras.push('tls');
    if (cfg.cdn) extras.push('cdn');
    if (cfg.asn) extras.push('asn');
    if (cfg.jarm) extras.push('jarm');
    return `httpx · ${cfg.threads}t${extras.length > 0 ? ` · ${extras.join('/')}` : ''}`;
  },
  buildCommand(cfg, input) {
    const hosts = Array.from(
      new Set(
        input
          .map((i) => extractProbeableHost(i))
          .filter((h): h is string => Boolean(h)),
      ),
    );
    if (hosts.length === 0) {
      throw new NoActionableTargetsError(
        'httpx',
        'No probeable in-scope hosts received for httpx.',
      );
    }
    const portsClean = cfg.ports
      .split(',')
      .map((p) => p.trim())
      .filter((p) => /^\d{1,5}$/.test(p))
      .join(',');

    const args = ['-silent', '-json', '-threads', String(cfg.threads), '-rl', String(cfg.rateLimit)];
    if (cfg.statusCode) args.push('-sc');
    if (cfg.title) args.push('-title');
    if (cfg.techDetect) args.push('-td');
    if (cfg.followRedirects) args.push('-follow-redirects');
    if (cfg.tlsGrab) args.push('-tls-grab');
    if (cfg.cname) args.push('-cname');
    if (cfg.cdn) args.push('-cdn');
    if (cfg.asn) args.push('-asn');
    if (cfg.favicon) args.push('-favicon');
    if (cfg.includeResponseHeader) args.push('-include-response-header');
    if (cfg.jarm) args.push('-jarm');
    if (portsClean) args.push('-p', portsClean);

    return buildSafeCommand({
      binary: 'httpx',
      args,
      stdinLines: hosts,
      timeoutSec: cfg.timeoutSec,
    });
  },
  async *parseOutput(stdout, sourceNode, options) {
    const seen = new Set<string>();
    for await (const rawLine of stdout) {
      const line = rawLine.trim();
      if (!line) continue;
      if (line.startsWith('{')) {
        try {
          const obj = JSON.parse(line) as Record<string, unknown>;
          const parsed = parseRawHttpxJsonObject(obj);
          const url = String(parsed.url ?? obj.url ?? obj.input ?? '').trim();
          if (!url) {
            options?.onMalformedLine?.(line, 'Missing url in httpx JSON');
            continue;
          }
          const key = `host:${url.toLowerCase()}`;
          if (seen.has(key)) continue;
          seen.add(key);

          const tech = parsed.tech ?? [];
          const env = HttpxEnvelopeSchema.safeParse({
            type: 'host',
            value: url,
            source: sourceNode,
            firstSeen: new Date().toISOString(),
            meta: {
              ...(parsed.statusCode !== undefined ? { statusCode: parsed.statusCode } : {}),
              ...(parsed.title !== undefined ? { title: parsed.title } : {}),
              tech,
              ...(parsed.hostIp ? { ip: parsed.hostIp } : {}),
              ...(parsed.contentLength !== undefined ? { contentLength: parsed.contentLength } : {}),
              ...(parsed.tls ? { tls: parsed.tls } : {}),
              ...(parsed.input ? { input: parsed.input } : {}),
              ...(parsed.host ? { host: parsed.host } : {}),
              ...(parsed.hostIp ? { hostIp: parsed.hostIp } : {}),
              ...(parsed.port ? { port: parsed.port } : {}),
              ...(parsed.scheme ? { scheme: parsed.scheme } : {}),
              ...(parsed.path !== undefined ? { path: parsed.path } : {}),
              ...(parsed.method ? { method: parsed.method } : {}),
              ...(parsed.webserver ? { webserver: parsed.webserver } : {}),
              ...(parsed.contentType ? { contentType: parsed.contentType } : {}),
              ...(parsed.finalUrl ? { finalUrl: parsed.finalUrl } : {}),
              ...(parsed.responseTime ? { responseTime: parsed.responseTime } : {}),
              ...(parsed.responseTimeMs !== undefined ? { responseTimeMs: parsed.responseTimeMs } : {}),
              ...(parsed.chainStatusCodes ? { chainStatusCodes: parsed.chainStatusCodes } : {}),
              ...(parsed.a ? { a: parsed.a } : {}),
              ...(parsed.cname ? { cname: parsed.cname } : {}),
              ...(parsed.words !== undefined ? { words: parsed.words } : {}),
              ...(parsed.lines !== undefined ? { lines: parsed.lines } : {}),
              ...(parsed.failed !== undefined ? { failed: parsed.failed } : {}),
              ...(parsed.pHash !== undefined ? { pHash: parsed.pHash } : {}),
              ...(parsed.favicon ? { favicon: parsed.favicon } : {}),
              ...(parsed.faviconPath ? { faviconPath: parsed.faviconPath } : {}),
              ...(parsed.resolvers ? { resolvers: parsed.resolvers } : {}),
              ...(parsed.cpe ? { cpe: parsed.cpe } : {}),
              ...(parsed.cdn !== undefined ? { cdn: parsed.cdn } : {}),
              ...(parsed.cdnName ? { cdnName: parsed.cdnName } : {}),
              ...(parsed.cdnType ? { cdnType: parsed.cdnType } : {}),
              ...(parsed.asn ? { asn: parsed.asn } : {}),
              ...(parsed.jarm ? { jarm: parsed.jarm } : {}),
              ...(parsed.headers ? { headers: parsed.headers } : {}),
              ...(parsed.timestamp ? { timestamp: parsed.timestamp } : {}),
              raw: obj,
            },
          });
          if (!env.success) {
            options?.onMalformedLine?.(line, env.error.issues[0]?.message);
            continue;
          }

          const allIps = Array.from(
            new Set([...(parsed.hostIp ? [parsed.hostIp] : []), ...(parsed.a ?? [])]),
          );
          yield {
            key,
            kind: 'host',
            type: 'host',
            value: env.data.value,
            rootDomain: extractRootDomain(url),
            source: env.data.source,
            sources: [sourceNode],
            firstSeen: env.data.firstSeen,
            meta: env.data.meta,
            metadata: {
              statusCode: parsed.statusCode,
              title: parsed.title,
              tech: tech.length > 0 ? tech : undefined,
              ip: parsed.hostIp ?? allIps[0],
              ips: allIps.length > 0 ? allIps : undefined,
              cname: parsed.cname && parsed.cname.length > 0 ? parsed.cname : undefined,
              httpx: parsed,
            },
          };
        } catch {
          options?.onMalformedLine?.(line, 'Malformed JSON line from httpx');
        }
      } else if (line.startsWith('http://') || line.startsWith('https://')) {
        const key = `host:${line.toLowerCase()}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const env = HttpxEnvelopeSchema.safeParse({
          type: 'host',
          value: line,
          source: sourceNode,
          firstSeen: new Date().toISOString(),
          meta: { tech: [] },
        });
        if (env.success) {
          yield {
            key,
            kind: 'host',
            type: 'host',
            value: env.data.value,
            rootDomain: extractRootDomain(line),
            source: env.data.source,
            sources: [sourceNode],
            firstSeen: env.data.firstSeen,
            meta: env.data.meta,
          };
        }
      } else {
        options?.onMalformedLine?.(line, 'Unrecognized non-JSON line from httpx');
      }
    }
  },
};
