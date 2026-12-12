import { z } from 'zod';
import type { ItemKind, ReconItem } from './types';

const KNOWN_NODE_META: Record<string, { label: string; toolBinary?: string }> = {
  target: { label: 'Target' },
  scope_guard: { label: 'Scope Guard' },
  subfinder: { label: 'subfinder', toolBinary: 'subfinder' },
  amass: { label: 'amass', toolBinary: 'amass' },
  dnsrecon: { label: 'dnsrecon', toolBinary: 'dnsrecon' },
  theharvester: { label: 'theHarvester', toolBinary: 'theHarvester' },
  gau: { label: 'gau', toolBinary: 'gau' },
  nuclei: { label: 'nuclei', toolBinary: 'nuclei' },
  javascript: { label: 'JavaScript' },
  filter: { label: 'Filter' },
  merge: { label: 'Dedupe / Merge' },
  sort_limit: { label: 'Sort / Limit' },
  httpx: { label: 'httpx', toolBinary: 'httpx' },
  export: { label: 'Export' },
  webhook: { label: 'Webhook' },
  save_workspace: { label: 'Save to Workspace' },
};

/**
 * Canonical fixed JSON item envelope produced by every tool node and required
 * by JavaScript transform nodes.
 */
export const ItemEnvelopeTypeSchema = z.enum([
  'domain',
  'subdomain',
  'url',
  'endpoint',
  'param',
  'port',
  'tech',
  'dns_record',
  'email',
  'host',
  'finding',
  'secret',
  'screenshot',
  'asn',
]);

export type ItemEnvelopeType = z.infer<typeof ItemEnvelopeTypeSchema>;

export const ItemEnvelopeSchema = z.object({
  type: ItemEnvelopeTypeSchema,
  value: z.string().min(1, 'value must be a non-empty string'),
  source: z.string().min(1, 'source must be a non-empty string'),
  firstSeen: z.string().min(1, 'firstSeen must be an ISO timestamp string'),
  meta: z.record(z.string(), z.unknown()).default({}),
});

export type ItemEnvelope = z.infer<typeof ItemEnvelopeSchema>;

// Per-tool strict meta schemas (Requirement 8)
export const SubfinderAmassMetaSchema = z
  .object({
    sources: z.array(z.string()).default([]),
    ip: z.string().optional(),
  })
  .passthrough();

export const DnsreconMetaSchema = z
  .object({
    recordType: z.string().min(1),
    target: z.string().min(1),
    ttl: z.number().optional(),
  })
  .passthrough();

export const TheHarvesterMetaSchema = z
  .object({
    sourceEngine: z.string().min(1),
  })
  .passthrough();

export const GauMetaSchema = z
  .object({
    host: z.string().min(1),
    path: z.string(),
    params: z.array(z.string()).default([]),
    ext: z.string().default(''),
    provider: z.string().optional(),
  })
  .passthrough();

export const HttpxMetaSchema = z
  .object({
    statusCode: z.number().int().optional(),
    title: z.string().optional(),
    tech: z.array(z.string()).default([]),
    ip: z.string().optional(),
    contentLength: z.number().int().optional(),
    tls: z.record(z.string(), z.unknown()).optional(),
    input: z.string().optional(),
    host: z.string().optional(),
    hostIp: z.string().optional(),
    port: z.string().optional(),
    scheme: z.string().optional(),
    path: z.string().optional(),
    method: z.string().optional(),
    webserver: z.string().optional(),
    contentType: z.string().optional(),
    finalUrl: z.string().optional(),
    responseTime: z.string().optional(),
    responseTimeMs: z.number().optional(),
    chainStatusCodes: z.array(z.number().int()).optional(),
    a: z.array(z.string()).optional(),
    cname: z.array(z.string()).optional(),
    words: z.number().int().optional(),
    lines: z.number().int().optional(),
    failed: z.boolean().optional(),
    pHash: z.union([z.number(), z.string()]).optional(),
    favicon: z.string().optional(),
    faviconPath: z.string().optional(),
    resolvers: z.array(z.string()).optional(),
    cpe: z.array(z.record(z.string(), z.unknown())).optional(),
    cdn: z.boolean().optional(),
    cdnName: z.string().optional(),
    cdnType: z.string().optional(),
    asn: z.record(z.string(), z.unknown()).optional(),
    jarm: z.string().optional(),
    headers: z.record(z.string(), z.union([z.string(), z.array(z.string())])).optional(),
    timestamp: z.string().optional(),
    raw: z.record(z.string(), z.unknown()).optional(),
  })
  .passthrough();

export const NucleiMetaSchema = z
  .object({
    templateId: z.string().min(1),
    severity: z.enum(['info', 'low', 'medium', 'high', 'critical']),
    matchedAt: z.string().min(1),
    tags: z.array(z.string()).default([]),
    evidence: z.string().optional(),
  })
  .passthrough();

export const SubfinderEnvelopeSchema = ItemEnvelopeSchema.extend({
  type: z.literal('subdomain'),
  meta: SubfinderAmassMetaSchema,
});

export const AmassEnvelopeSchema = ItemEnvelopeSchema.extend({
  type: z.enum(['subdomain', 'host']),
  meta: SubfinderAmassMetaSchema,
});

export const DnsreconEnvelopeSchema = ItemEnvelopeSchema.extend({
  type: z.literal('dns_record'),
  meta: DnsreconMetaSchema,
});

export const TheHarvesterEnvelopeSchema = ItemEnvelopeSchema.extend({
  type: z.enum(['email', 'subdomain', 'host']),
  meta: TheHarvesterMetaSchema,
});

export const GauEnvelopeSchema = ItemEnvelopeSchema.extend({
  type: z.literal('url'),
  meta: GauMetaSchema,
});

export const HttpxEnvelopeSchema = ItemEnvelopeSchema.extend({
  type: z.literal('host'),
  meta: HttpxMetaSchema,
});

export const NucleiEnvelopeSchema = ItemEnvelopeSchema.extend({
  type: z.literal('finding'),
  meta: NucleiMetaSchema,
});

export interface ToolFixedJsonSchemaDoc {
  schemaSummary: string;
  fields: Array<{ path: string; type: string; description: string }>;
  example: ItemEnvelope;
}

export const TOOL_FIXED_JSON_DOCS: Record<string, ToolFixedJsonSchemaDoc> = {
  subfinder: {
    schemaSummary: 'Array of subdomain envelopes with discovery sources and optional IP.',
    fields: [
      { path: 'type', type: '"subdomain"', description: 'Fixed item type' },
      { path: 'value', type: 'string', description: 'Discovered lowercase hostname' },
      { path: 'source', type: 'string', description: 'Node label or "subfinder"' },
      { path: 'firstSeen', type: 'ISO-8601 string', description: 'Discovery timestamp' },
      { path: 'meta.sources', type: 'string[]', description: 'Passive providers that reported the host' },
      { path: 'meta.ip', type: 'string?', description: 'Optional resolved IP address' },
    ],
    example: {
      type: 'subdomain',
      value: 'api.example.com',
      source: 'subfinder',
      firstSeen: '2026-01-15T12:00:00.000Z',
      meta: { sources: ['crtsh', 'virustotal'] },
    },
  },
  amass: {
    schemaSummary: 'Array of subdomain envelopes with source tags and optional IP/ASN context.',
    fields: [
      { path: 'type', type: '"subdomain"', description: 'Fixed item type' },
      { path: 'value', type: 'string', description: 'Discovered lowercase hostname' },
      { path: 'source', type: 'string', description: 'Node label or "amass"' },
      { path: 'firstSeen', type: 'ISO-8601 string', description: 'Discovery timestamp' },
      { path: 'meta.sources', type: 'string[]', description: 'Amass data sources' },
      { path: 'meta.ip', type: 'string?', description: 'Optional resolved IP address' },
    ],
    example: {
      type: 'subdomain',
      value: 'staging.example.com',
      source: 'amass',
      firstSeen: '2026-01-15T12:00:00.000Z',
      meta: { sources: ['CertSpotter', 'DNS'], ip: '93.184.216.34' },
    },
  },
  dnsrecon: {
    schemaSummary: 'Array of DNS record envelopes parsed from dnsrecon JSON output.',
    fields: [
      { path: 'type', type: '"dns_record"', description: 'Fixed item type' },
      { path: 'value', type: 'string', description: 'Record name and value summary' },
      { path: 'source', type: 'string', description: 'Node label or "dnsrecon"' },
      { path: 'firstSeen', type: 'ISO-8601 string', description: 'Discovery timestamp' },
      { path: 'meta.recordType', type: 'string', description: 'DNS record type (A, AAAA, CNAME, MX, TXT, NS, SRV)' },
      { path: 'meta.target', type: 'string', description: 'Resolved record target or address' },
      { path: 'meta.ttl', type: 'number?', description: 'Optional record TTL in seconds' },
    ],
    example: {
      type: 'dns_record',
      value: 'api.example.com -> 93.184.216.34',
      source: 'dnsrecon',
      firstSeen: '2026-01-15T12:00:00.000Z',
      meta: { recordType: 'A', target: '93.184.216.34', ttl: 300 },
    },
  },
  theHarvester: {
    schemaSummary: 'Array of email and subdomain envelopes attributed to each OSINT engine.',
    fields: [
      { path: 'type', type: '"email" | "subdomain"', description: 'Discovered entity type' },
      { path: 'value', type: 'string', description: 'Email address or hostname' },
      { path: 'source', type: 'string', description: 'Node label or "theHarvester"' },
      { path: 'firstSeen', type: 'ISO-8601 string', description: 'Discovery timestamp' },
      { path: 'meta.sourceEngine', type: 'string', description: 'OSINT engine that returned the record' },
    ],
    example: {
      type: 'email',
      value: 'security@example.com',
      source: 'theHarvester',
      firstSeen: '2026-01-15T12:00:00.000Z',
      meta: { sourceEngine: 'crtsh' },
    },
  },
  gau: {
    schemaSummary: 'Array of archived URL envelopes with parsed host, path, query parameter names, and extension.',
    fields: [
      { path: 'type', type: '"url"', description: 'Fixed item type' },
      { path: 'value', type: 'string', description: 'Full archived URL' },
      { path: 'source', type: 'string', description: 'Node label or "gau"' },
      { path: 'firstSeen', type: 'ISO-8601 string', description: 'Discovery timestamp' },
      { path: 'meta.host', type: 'string', description: 'URL hostname' },
      { path: 'meta.path', type: 'string', description: 'URL pathname' },
      { path: 'meta.params', type: 'string[]', description: 'Query parameter keys' },
      { path: 'meta.ext', type: 'string', description: 'Lowercase file extension without dot (or empty)' },
      { path: 'meta.provider', type: 'string?', description: 'Archive provider if reported' },
    ],
    example: {
      type: 'url',
      value: 'https://api.example.com/v1/export.js?token=1&format=json',
      source: 'gau',
      firstSeen: '2026-01-15T12:00:00.000Z',
      meta: { host: 'api.example.com', path: '/v1/export.js', params: ['token', 'format'], ext: 'js' },
    },
  },
  httpx: {
    schemaSummary: 'Array of live HTTP host envelopes parsed from httpx -json output.',
    fields: [
      { path: 'type', type: '"host"', description: 'Fixed item type' },
      { path: 'value', type: 'string', description: 'Live service URL' },
      { path: 'source', type: 'string', description: 'Node label or "httpx"' },
      { path: 'firstSeen', type: 'ISO-8601 string', description: 'Probe timestamp' },
      { path: 'meta.statusCode', type: 'number?', description: 'HTTP response status code' },
      { path: 'meta.title', type: 'string?', description: 'HTML document title' },
      { path: 'meta.tech', type: 'string[]', description: 'Detected web technologies' },
      { path: 'meta.ip', type: 'string?', description: 'Resolved server IP' },
      { path: 'meta.contentLength', type: 'number?', description: 'Response content length in bytes' },
      { path: 'meta.tls', type: 'object?', description: 'TLS certificate metadata when available' },
    ],
    example: {
      type: 'host',
      value: 'https://api.example.com',
      source: 'httpx',
      firstSeen: '2026-01-15T12:00:00.000Z',
      meta: { statusCode: 200, title: 'Example API', tech: ['nginx', 'React'], ip: '93.184.216.34', contentLength: 4210 },
    },
  },
  nuclei: {
    schemaSummary: 'Array of non-intrusive finding envelopes parsed from nuclei -jsonl output.',
    fields: [
      { path: 'type', type: '"finding"', description: 'Fixed item type' },
      { path: 'value', type: 'string', description: 'Finding summary (template and matched location)' },
      { path: 'source', type: 'string', description: 'Node label or "nuclei"' },
      { path: 'firstSeen', type: 'ISO-8601 string', description: 'Match timestamp' },
      { path: 'meta.templateId', type: 'string', description: 'Nuclei template identifier' },
      { path: 'meta.severity', type: '"info"|"low"|"medium"|"high"|"critical"', description: 'Normalized severity' },
      { path: 'meta.matchedAt', type: 'string', description: 'Matched URL or host' },
      { path: 'meta.tags', type: 'string[]', description: 'Template tags' },
      { path: 'meta.evidence', type: 'string?', description: 'Matched extractor or snippet evidence' },
    ],
    example: {
      type: 'finding',
      value: '[medium] exposed-swagger-ui @ https://api.example.com/swagger.json',
      source: 'nuclei',
      firstSeen: '2026-01-15T12:00:00.000Z',
      meta: {
        templateId: 'exposed-swagger-ui',
        severity: 'medium',
        matchedAt: 'https://api.example.com/swagger.json',
        tags: ['exposure', 'swagger'],
        evidence: 'HTTP 200 application/json',
      },
    },
  },
};
TOOL_FIXED_JSON_DOCS.theharvester = TOOL_FIXED_JSON_DOCS.theHarvester;

export function mapKindToEnvelopeType(kind: ItemKind): ItemEnvelopeType {
  switch (kind) {
    case 'subdomain':
    case 'domain':
      return 'subdomain';
    case 'url':
      return 'url';
    case 'dns_record':
      return 'dns_record';
    case 'email':
      return 'email';
    case 'finding':
      return 'finding';
    case 'host':
    case 'ip':
    case 'graph_edge':
    default:
      return 'host';
  }
}

export function mapEnvelopeTypeToKind(type: ItemEnvelopeType): ItemKind {
  return type;
}

export function toItemEnvelope(item: ReconItem): ItemEnvelope {
  const type = item.type && item.type !== 'trigger' ? item.type : mapKindToEnvelopeType(item.kind);
  const meta: Record<string, unknown> = {
    ...(item.metadata ?? {}),
    ...(item.meta ?? {}),
  };
  return {
    type,
    value: item.value,
    source: item.source || 'reconflow',
    firstSeen: item.firstSeen || new Date().toISOString(),
    meta,
  };
}

export function fromItemEnvelope(env: ItemEnvelope, fallbackSource = 'javascript'): ReconItem {
  const kind = mapEnvelopeTypeToKind(env.type);
  const meta = env.meta ?? {};
  let rootDomain: string | undefined;
  try {
    const rawHost = env.value.includes('://')
      ? new URL(env.value).hostname
      : env.value.includes('@')
        ? env.value.split('@')[1] ?? ''
        : env.value.split(/\s+/)[0] ?? '';
    const cleaned = rawHost.toLowerCase().replace(/^\.+|\.+$/g, '');
    const parts = cleaned.split('.');
    if (parts.length >= 2 && /^[a-z0-9-]+$/.test(parts[parts.length - 1] ?? '')) {
      rootDomain = parts.slice(-2).join('.');
    }
  } catch {
    rootDomain = undefined;
  }

  return {
    key: `${kind}:${env.value.toLowerCase()}`,
    kind,
    type: env.type,
    value: env.value,
    rootDomain,
    source: env.source || fallbackSource,
    sources: Array.isArray(meta.sources) ? meta.sources.map(String) : [env.source || fallbackSource],
    firstSeen: env.firstSeen || new Date().toISOString(),
    meta,
    metadata: meta as ReconItem['metadata'],
  };
}

/**
 * Deterministic 32-bit FNV-1a hash used to bind a JS node's validated status to the exact code text.
 */
export function hashJsCode(code: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < code.length; i += 1) {
    hash ^= code.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `fnv1a_${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

export interface JsValidationIssue {
  step: 1 | 2 | 3 | 4 | 5;
  path: string;
  message: string;
  line?: number;
  column?: number;
}

export interface JsOutputValidationResult {
  valid: boolean;
  stepFailed: 1 | 2 | 3 | 4 | 5 | null;
  errors: JsValidationIssue[];
  truncatedErrorCount: number;
  overflowCount: number;
  summary: string;
  envelopes: ItemEnvelope[];
  sizeBytes: number;
  itemCount: number;
}

export const JS_MAX_OUTPUT_BYTES = 10 * 1024 * 1024; // 10 MB
export const JS_MAX_OUTPUT_ITEMS = 50_000;
const MAX_REPORTED_ERRORS = 20;

function checkJsonSerialisable(
  value: unknown,
  path: string,
  ancestors: Set<object>,
  errors: JsValidationIssue[],
): void {
  if (errors.length >= MAX_REPORTED_ERRORS + 1) return;

  if (value === undefined) {
    errors.push({ step: 2, path, message: `${path}: contains undefined (not valid JSON)` });
    return;
  }
  if (typeof value === 'function') {
    errors.push({ step: 2, path, message: `${path}: contains a function (not JSON-serialisable)` });
    return;
  }
  if (typeof value === 'symbol') {
    errors.push({ step: 2, path, message: `${path}: contains a Symbol (not JSON-serialisable)` });
    return;
  }
  if (typeof value === 'bigint') {
    errors.push({ step: 2, path, message: `${path}: contains a BigInt (not JSON-serialisable)` });
    return;
  }
  if (typeof value === 'number' && !Number.isFinite(value)) {
    errors.push({ step: 2, path, message: `${path}: contains non-finite number ${String(value)}` });
    return;
  }
  if (value === null || typeof value !== 'object') return;

  if (ancestors.has(value)) {
    errors.push({ step: 2, path, message: `${path}: contains a circular reference` });
    return;
  }

  ancestors.add(value);
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      checkJsonSerialisable(value[i], `${path}[${i}]`, ancestors, errors);
      if (errors.length >= MAX_REPORTED_ERRORS + 1) break;
    }
  } else {
    if (!isPlainObject(value)) {
      const ctorName = (value as { constructor?: { name?: string } }).constructor?.name ?? 'Object';
      errors.push({
        step: 2,
        path,
        message: `${path}: contains non-plain object (${ctorName}); convert to plain JSON values`,
      });
      ancestors.delete(value);
      return;
    }
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      checkJsonSerialisable(v, `${path}.${k}`, ancestors, errors);
      if (errors.length >= MAX_REPORTED_ERRORS + 1) break;
    }
  }
  ancestors.delete(value);
}

function isPlainObject(val: unknown): val is Record<string, unknown> {
  if (val === null || typeof val !== 'object' || Array.isArray(val)) return false;
  if (Object.prototype.toString.call(val) !== '[object Object]') return false;
  const proto = Object.getPrototypeOf(val);
  if (proto === null || proto === Object.prototype) return true;
  // Support plain objects returned from cross-realm sandboxes (node:vm / Web Worker)
  const ctor = (proto as { constructor?: { name?: string } }).constructor;
  return Object.getPrototypeOf(proto) === null && ctor?.name === 'Object';
}

function formatZodIssue(index: number, issue: z.ZodIssue, rawItem: Record<string, unknown>): string {
  const fieldPath = issue.path.length > 0 ? `.${issue.path.join('.')}` : '';
  const fullPath = `items[${index}]${fieldPath}`;
  if (issue.code === 'invalid_type') {
    const key = issue.path[0];
    const actualVal = typeof key === 'string' ? rawItem[key] : undefined;
    const gotType = actualVal === null ? 'null' : Array.isArray(actualVal) ? 'array' : typeof actualVal;
    return `${fullPath}: expected ${issue.expected}, got ${gotType}`;
  }
  return `${fullPath}: ${issue.message}`;
}

/**
 * Runs checks 2 through 5 of the mandatory JavaScript node output validator
 * (check 1 is syntax/runtime error caught during sandbox execution).
 */
export function validateJsOutput(
  raw: unknown,
  opts?: { maxBytes?: number; maxItems?: number; defaultSource?: string },
): JsOutputValidationResult {
  const maxBytes = opts?.maxBytes ?? JS_MAX_OUTPUT_BYTES;
  const maxItems = opts?.maxItems ?? JS_MAX_OUTPUT_ITEMS;

  // Step 2: JSON-serialisable check
  const serialErrors: JsValidationIssue[] = [];
  checkJsonSerialisable(raw, 'output', new Set<object>(), serialErrors);
  if (serialErrors.length > 0) {
    const overflow = Math.max(0, serialErrors.length - MAX_REPORTED_ERRORS);
    return {
      valid: false,
      stepFailed: 2,
      errors: serialErrors.slice(0, MAX_REPORTED_ERRORS),
      truncatedErrorCount: overflow,
      overflowCount: overflow,
      summary: serialErrors[0]?.message ?? 'Output is not JSON-serialisable.',
      envelopes: [],
      sizeBytes: 0,
      itemCount: Array.isArray(raw) ? raw.length : 0,
    };
  }

  // Step 3: Top-level array of plain objects
  if (!Array.isArray(raw)) {
    const gotType = raw === null ? 'null' : typeof raw;
    const msg = `output: expected top-level array of plain objects, got ${gotType}`;
    return {
      valid: false,
      stepFailed: 3,
      errors: [
        {
          step: 3,
          path: 'output',
          message: msg,
        },
      ],
      truncatedErrorCount: 0,
      overflowCount: 0,
      summary: msg,
      envelopes: [],
      sizeBytes: 0,
      itemCount: 0,
    };
  }

  const shapeErrors: JsValidationIssue[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    if (!isPlainObject(raw[i])) {
      const got = raw[i] === null ? 'null' : Array.isArray(raw[i]) ? 'array' : typeof raw[i];
      shapeErrors.push({
        step: 3,
        path: `items[${i}]`,
        message: `items[${i}]: expected plain object, got ${got}`,
      });
    }
  }
  if (shapeErrors.length > 0) {
    const overflow = Math.max(0, shapeErrors.length - MAX_REPORTED_ERRORS);
    return {
      valid: false,
      stepFailed: 3,
      errors: shapeErrors.slice(0, MAX_REPORTED_ERRORS),
      truncatedErrorCount: overflow,
      overflowCount: overflow,
      summary: shapeErrors[0]?.message ?? 'Output must be an array of plain objects.',
      envelopes: [],
      sizeBytes: 0,
      itemCount: raw.length,
    };
  }

  // Step 5 early item-count guard before walking huge arrays
  if (raw.length > maxItems) {
    const msg = `output: returned ${raw.length.toLocaleString()} items, exceeding the ${maxItems.toLocaleString()} item limit`;
    return {
      valid: false,
      stepFailed: 5,
      errors: [
        {
          step: 5,
          path: 'output',
          message: msg,
        },
      ],
      truncatedErrorCount: 0,
      overflowCount: 0,
      summary: msg,
      envelopes: [],
      sizeBytes: 0,
      itemCount: raw.length,
    };
  }

  // Step 4: Item envelope Zod validation
  const now = new Date().toISOString();
  const envelopeErrors: JsValidationIssue[] = [];
  const validEnvelopes: ItemEnvelope[] = [];

  for (let i = 0; i < raw.length; i += 1) {
    const obj = raw[i] as Record<string, unknown>;
    // Fill sensible defaults ONLY when omitted (never coerce wrong types)
    const candidate: Record<string, unknown> = {
      type: obj.type,
      value: obj.value,
      source: 'source' in obj ? obj.source : (opts?.defaultSource ?? 'javascript'),
      firstSeen: 'firstSeen' in obj ? obj.firstSeen : now,
      meta: 'meta' in obj ? obj.meta : {},
    };

    const parsed = ItemEnvelopeSchema.safeParse(candidate);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        envelopeErrors.push({
          step: 4,
          path: `items[${i}]${issue.path.length ? `.${issue.path.join('.')}` : ''}`,
          message: formatZodIssue(i, issue, candidate),
        });
      }
    } else {
      validEnvelopes.push(parsed.data);
    }
  }

  if (envelopeErrors.length > 0) {
    const overflow = Math.max(0, envelopeErrors.length - MAX_REPORTED_ERRORS);
    return {
      valid: false,
      stepFailed: 4,
      errors: envelopeErrors.slice(0, MAX_REPORTED_ERRORS),
      truncatedErrorCount: overflow,
      overflowCount: overflow,
      summary: `${envelopeErrors.length} envelope validation error(s): ${envelopeErrors[0]?.message ?? ''}`,
      envelopes: [],
      sizeBytes: 0,
      itemCount: raw.length,
    };
  }

  // Step 5: Serialized byte size check
  const serialized = JSON.stringify(validEnvelopes);
  const sizeBytes = new TextEncoder().encode(serialized).byteLength;
  if (sizeBytes > maxBytes) {
    const msg = `output: JSON size ${(sizeBytes / (1024 * 1024)).toFixed(2)} MB exceeds the ${(maxBytes / (1024 * 1024)).toFixed(0)} MB limit`;
    return {
      valid: false,
      stepFailed: 5,
      errors: [
        {
          step: 5,
          path: 'output',
          message: msg,
        },
      ],
      truncatedErrorCount: 0,
      overflowCount: 0,
      summary: msg,
      envelopes: [],
      sizeBytes,
      itemCount: validEnvelopes.length,
    };
  }

  return {
    valid: true,
    stepFailed: null,
    errors: [],
    truncatedErrorCount: 0,
    overflowCount: 0,
    summary: `Valid JSON output · ${validEnvelopes.length} item(s)`,
    envelopes: validEnvelopes,
    sizeBytes,
    itemCount: validEnvelopes.length,
  };
}

/**
 * Zod schema for importing a workflow JSON file or pasted JSON on the Workspace page.
 * Strips any server secrets and resets every node's serverId to null ("choose a server").
 */
export const ImportWorkflowSchema = z.object({
  name: z.string().min(1, 'Workflow must have a name').max(120),
  description: z.string().max(1000).optional().default(''),
  targetLabel: z.string().max(120).optional().default(''),
  nodes: z
    .array(
      z.object({
        id: z.string().min(1),
        type: z.string().min(1).optional().default('reconNode'),
        position: z.object({ x: z.number(), y: z.number() }).optional().default({ x: 80, y: 120 }),
        data: z.object({
          type: z.string().min(1),
          label: z.string().min(1).optional(),
          serverId: z.string().nullable().optional(),
          serverName: z.string().nullable().optional(),
          config: z.record(z.string(), z.unknown()).optional().default({}),
        }),
      }),
    )
    .max(200),
  edges: z
    .array(
      z.object({
        id: z.string().min(1),
        source: z.string().min(1),
        sourceHandle: z.string().optional(),
        target: z.string().min(1),
        targetHandle: z.string().optional(),
      }),
    )
    .max(500)
    .optional()
    .default([]),
  scope: z
    .object({
      inScope: z.array(z.string().min(1).max(255)).max(500).default([]),
      outOfScope: z.array(z.string().min(1).max(255)).max(500).default([]),
      notes: z.string().max(4000).optional().default(''),
    })
    .optional()
    .default({ inScope: [], outOfScope: [], notes: '' }),
});

export interface ParsedWorkflowImport {
  valid: boolean;
  error?: string;
  preview?: {
    name: string;
    description: string;
    targetLabel: string;
    nodeCount: number;
    edgeCount: number;
    toolsUsed: string[];
    unknownNodeTypes: string[];
    scopeIn: string[];
    scopeOut: string[];
    referencedServerNames: string[];
  };
  sanitized?: {
    name: string;
    description: string;
    targetLabel: string;
    nodes: Array<{
      id: string;
      type: string;
      position: { x: number; y: number };
      data: {
        type: string;
        label: string;
        serverId: null;
        config: Record<string, unknown>;
      };
    }>;
    edges: Array<{
      id: string;
      source: string;
      sourceHandle?: string;
      target: string;
      targetHandle?: string;
    }>;
    scope: {
      inScope: string[];
      outOfScope: string[];
      notes: string;
      authorized: false;
      authorizedAt: null;
      authorizedBy: null;
    };
  };
}

export function parseAndPreviewWorkflowImport(rawJson: string): ParsedWorkflowImport {
  let raw: unknown;
  try {
    raw = JSON.parse(rawJson);
  } catch (err) {
    return {
      valid: false,
      error: `Invalid JSON syntax: ${err instanceof Error ? err.message : 'Unable to parse JSON'}`,
    };
  }

  const parsed = ImportWorkflowSchema.safeParse(raw);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      valid: false,
      error: `Schema validation failed at ${first?.path.join('.') || 'root'}: ${first?.message ?? 'Invalid workflow JSON'}`,
    };
  }

  const data = parsed.data;
  const unknownSet = new Set<string>();
  const toolSet = new Set<string>();
  const serverNameSet = new Set<string>();

  const sanitizedNodes = data.nodes.map((node) => {
    const meta = KNOWN_NODE_META[node.data.type];
    if (!meta) {
      unknownSet.add(node.data.type);
    } else if (meta.toolBinary) {
      toolSet.add(meta.toolBinary);
    }
    if (typeof node.data.serverName === 'string' && node.data.serverName.trim()) {
      serverNameSet.add(node.data.serverName.trim());
    }
    return {
      id: node.id,
      type: 'reconNode',
      position: node.position,
      data: {
        type: node.data.type,
        label: node.data.label ?? meta?.label ?? node.data.type,
        // Always reset server bindings on import ("choose a server")
        serverId: null as null,
        config: node.data.config ?? {},
      },
    };
  });

  const nodeIds = new Set(sanitizedNodes.map((n) => n.id));
  const sanitizedEdges = data.edges.filter((e) => nodeIds.has(e.source) && nodeIds.has(e.target));

  return {
    valid: true,
    preview: {
      name: data.name,
      description: data.description,
      targetLabel: data.targetLabel || data.scope.inScope[0] || '',
      nodeCount: sanitizedNodes.length,
      edgeCount: sanitizedEdges.length,
      toolsUsed: Array.from(toolSet),
      unknownNodeTypes: Array.from(unknownSet),
      scopeIn: data.scope.inScope,
      scopeOut: data.scope.outOfScope,
      referencedServerNames: Array.from(serverNameSet),
    },
    sanitized: {
      name: data.name,
      description: data.description,
      targetLabel: data.targetLabel || data.scope.inScope[0] || '',
      nodes: sanitizedNodes,
      edges: sanitizedEdges,
      scope: {
        inScope: data.scope.inScope,
        outOfScope: data.scope.outOfScope,
        notes: data.scope.notes,
        authorized: false,
        authorizedAt: null,
        authorizedBy: null,
      },
    },
  };
}
