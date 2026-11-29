import {
  JavaScriptConfigSchema,
  FilterConfigSchema,
  MergeConfigSchema,
  SortLimitConfigSchema,
  HttpxConfigSchema,
} from '../schemas';
import { buildSafeCommand } from '../safeCommand';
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
    description: 'Keep URLs containing query parameters and tag parameter names.',
    code: `// items: ReconItem[] — return ReconItem[]
return items
  .filter(item => item.value.includes("?"))
  .map(item => {
    const query = item.value.split("?")[1] || "";
    const params = query.split("&").map(p => p.split("=")[0]).filter(Boolean);
    return {
      ...item,
      metadata: { ...(item.metadata || {}), params, tags: ["has-params"] }
    };
  });`,
  },
  {
    id: 'group-root-domain',
    label: 'Group by root domain',
    description: 'Attach rootDomain counts and sort assets by root domain.',
    code: `// Group and tag assets by root domain
const counts = {};
for (const item of items) {
  const root = item.rootDomain || "unknown";
  counts[root] = (counts[root] || 0) + 1;
}
return items
  .map(item => ({
    ...item,
    metadata: {
      ...(item.metadata || {}),
      rootAssetCount: counts[item.rootDomain || "unknown"] || 1
    }
  }))
  .sort((a, b) => (a.rootDomain || "").localeCompare(b.rootDomain || ""));`,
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
    metadata: { ...(item.metadata || {}), tags: ["interesting-path"] }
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
    metadata: { ...(item.metadata || {}), isJs: true, tags: ["js-asset"] }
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
      raw = item.kind;
      break;
    case 'source':
      raw = item.sources.join(',');
      break;
    case 'rootDomain':
      raw = item.rootDomain ?? '';
      break;
    case 'severity':
      raw = item.metadata?.severity ?? 'info';
      break;
    case 'statusCode':
      raw = item.metadata?.statusCode ?? 0;
      break;
    case 'title':
      raw = item.metadata?.title ?? '';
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
        const a = SEVERITY_RANK[(strVal.toLowerCase() as FindingSeverity)] ?? 0;
        const b = SEVERITY_RANK[(pattern.toLowerCase() as FindingSeverity)] ?? 0;
        return a >= b;
      }
      return Number(raw) >= Number(pattern);
    }
    case 'lte': {
      if (field === 'severity') {
        const a = SEVERITY_RANK[(strVal.toLowerCase() as FindingSeverity)] ?? 0;
        const b = SEVERITY_RANK[(pattern.toLowerCase() as FindingSeverity)] ?? 0;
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
      map.set(dedupeKey, {
        ...existing,
        sources: mergedSources,
        metadata: { ...existing.metadata, ...item.metadata },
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
  requiresServer: false,
  configSchema: JavaScriptConfigSchema,
  defaultConfig: {
    code: JS_SNIPPETS[0]!.code,
    timeoutMs: 5000,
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
  requiresServer: true,
  tool: {
    binary: 'httpx',
    versionArgs: ['-version'],
    versionRegex: 'v?([0-9]+\\.[0-9]+\\.[0-9]+)',
    recipes: [
      {
        id: 'go',
        method: 'go',
        label: 'go install',
        command: buildSafeCommand({
          binary: 'go',
          args: ['install', '-v', 'github.com/projectdiscovery/httpx/cmd/httpx@latest'],
          timeoutSec: 300,
        }),
      },
      {
        id: 'binary',
        method: 'binary',
        label: 'GitHub release binary',
        command: buildSafeCommand({
          binary: 'reconflow-fetch-release',
          args: ['projectdiscovery/httpx', 'httpx'],
          timeoutSec: 180,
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
    ports: '80,443,8080,8443',
    timeoutSec: 180,
  },
  fields: [
    { key: 'ports', label: 'HTTP ports', type: 'text', placeholder: '80,443,8080,8443' },
    { key: 'threads', label: 'Threads', type: 'number', min: 1, max: 100 },
    { key: 'rateLimit', label: 'Rate limit (req/s)', type: 'number', min: 1, max: 300 },
    { key: 'statusCode', label: 'Capture status code', type: 'boolean' },
    { key: 'title', label: 'Capture page title', type: 'boolean' },
    { key: 'techDetect', label: 'Detect technologies (-td)', type: 'boolean' },
    { key: 'followRedirects', label: 'Follow redirects', type: 'boolean' },
  ],
  inputs: [{ id: 'in', label: 'hosts', type: 'hosts', multiple: true }],
  outputs: [{ id: 'out', label: 'alive hosts', type: 'hosts' }],
  summarizeConfig(cfg) {
    return `httpx · ${cfg.threads}t${cfg.techDetect ? ' · tech' : ''}`;
  },
  buildCommand(cfg, input) {
    const hosts = Array.from(
      new Set(
        input
          .map((i) => extractHostFromValue(i.value))
          .filter(Boolean),
      ),
    );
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
    if (portsClean) args.push('-p', portsClean);

    return buildSafeCommand({
      binary: 'httpx',
      args,
      stdinLines: hosts.length > 0 ? hosts : ['example.com'],
      timeoutSec: cfg.timeoutSec,
    });
  },
  async *parseOutput(stdout, sourceNode) {
    const seen = new Set<string>();
    for await (const rawLine of stdout) {
      const line = rawLine.trim();
      if (!line) continue;
      if (line.startsWith('{')) {
        try {
          const obj = JSON.parse(line) as Record<string, unknown>;
          const url = String(obj.url ?? obj.input ?? '');
          if (!url) continue;
          const key = `host:${url.toLowerCase()}`;
          if (seen.has(key)) continue;
          seen.add(key);
          yield {
            key,
            kind: 'host',
            value: url,
            rootDomain: extractRootDomain(url),
            source: sourceNode,
            sources: [sourceNode],
            firstSeen: new Date().toISOString(),
            metadata: {
              statusCode: typeof obj.status_code === 'number' ? obj.status_code : undefined,
              title: typeof obj.title === 'string' ? obj.title : undefined,
              tech: Array.isArray(obj.tech) ? obj.tech.map(String) : undefined,
              ip: typeof obj.host === 'string' ? obj.host : undefined,
            },
          };
        } catch {
          continue;
        }
      } else if (line.startsWith('http://') || line.startsWith('https://')) {
        const key = `host:${line.toLowerCase()}`;
        if (seen.has(key)) continue;
        seen.add(key);
        yield {
          key,
          kind: 'host',
          value: line,
          rootDomain: extractRootDomain(line),
          source: sourceNode,
          sources: [sourceNode],
          firstSeen: new Date().toISOString(),
        };
      }
    }
  },
};
