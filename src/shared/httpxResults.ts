import { extractRootDomain } from './scope';
import type {
  HttpxAsnInfo,
  HttpxCpeEntry,
  HttpxResultData,
  HttpxTlsInfo,
  ReconItem,
} from './types';

export type HttpxStatusClass = '2xx' | '3xx' | '4xx' | '5xx' | 'other';
export type HttpxGroupBy = 'none' | 'ip' | 'tech' | 'status' | 'title';

export type HttpxColumnId =
  | 'host'
  | 'status'
  | 'title'
  | 'ip'
  | 'finalUrl'
  | 'tech'
  | 'size'
  | 'source'
  | 'contentType'
  | 'method'
  | 'scheme'
  | 'port'
  | 'responseTime'
  | 'cpe'
  | 'hashes'
  | 'resolvers'
  | 'timestamp';

export interface HttpxColumnDef {
  id: HttpxColumnId;
  label: string;
  defaultVisible: boolean;
  sortable: boolean;
}

export const HTTPX_COLUMNS: readonly HttpxColumnDef[] = [
  // Default visible columns
  { id: 'host', label: 'Host / URL', defaultVisible: true, sortable: true },
  { id: 'status', label: 'Status', defaultVisible: true, sortable: true },
  { id: 'title', label: 'Title', defaultVisible: true, sortable: true },
  { id: 'ip', label: 'IP', defaultVisible: true, sortable: true },
  { id: 'finalUrl', label: 'Final URL & Chain', defaultVisible: true, sortable: true },
  { id: 'tech', label: 'Tech & Server', defaultVisible: true, sortable: true },
  { id: 'size', label: 'Length / W / L', defaultVisible: true, sortable: true },
  { id: 'source', label: 'Source', defaultVisible: true, sortable: true },
  // Optional columns (hidden by default)
  { id: 'contentType', label: 'Content-Type', defaultVisible: false, sortable: true },
  { id: 'method', label: 'Method', defaultVisible: false, sortable: true },
  { id: 'scheme', label: 'Scheme', defaultVisible: false, sortable: true },
  { id: 'port', label: 'Port', defaultVisible: false, sortable: true },
  { id: 'responseTime', label: 'Resp. Time', defaultVisible: false, sortable: true },
  { id: 'cpe', label: 'CPE', defaultVisible: false, sortable: true },
  { id: 'hashes', label: 'pHash / Favicon', defaultVisible: false, sortable: true },
  { id: 'resolvers', label: 'Resolvers', defaultVisible: false, sortable: true },
  { id: 'timestamp', label: 'Timestamp', defaultVisible: false, sortable: true },
] as const;

export const DEFAULT_HTTPX_VISIBLE_COLUMNS: Record<HttpxColumnId, boolean> = HTTPX_COLUMNS.reduce(
  (acc, col) => {
    acc[col.id] = col.defaultVisible;
    return acc;
  },
  {} as Record<HttpxColumnId, boolean>,
);

export interface HttpxAttentionSignals {
  is5xx: boolean;
  isCrossDomainRedirect: boolean;
  isLoginPage: boolean;
  isNonProdHost: boolean;
  reasons: string[];
  hasAny: boolean;
}

export interface NormalizedHttpxRow {
  key: string;
  item: ReconItem;
  host: string;
  url: string;
  statusCode: number | null;
  statusClass: HttpxStatusClass;
  title: string | null;
  primaryIp: string | null;
  ips: string[];
  finalUrl: string | null;
  hasDifferentFinalUrl: boolean;
  chainStatusCodes: number[];
  tech: string[];
  webserver: string | null;
  contentLength: number | null;
  words: number | null;
  lines: number | null;
  sources: string[];
  sourceLabel: string;
  contentType: string | null;
  method: string | null;
  scheme: string | null;
  port: string | null;
  path: string | null;
  responseTime: string | null;
  responseTimeMs: number | null;
  cpeEntries: HttpxCpeEntry[];
  cpeLabels: string[];
  pHash: string | null;
  favicon: string | null;
  faviconPath: string | null;
  resolvers: string[];
  timestamp: string | null;
  cname: string[];
  cdn: boolean | null;
  cdnName: string | null;
  cdnType: string | null;
  asn: HttpxAsnInfo | null;
  tls: HttpxTlsInfo | null;
  jarm: string | null;
  headers: Array<[string, string]>;
  failed: boolean | null;
  raw: Record<string, unknown>;
  attention: HttpxAttentionSignals;
  searchBlob: string;
}

export interface HttpxFilterState {
  query: string;
  statusClass: 'all' | HttpxStatusClass;
  tech: string;
  ip: string;
  attentionOnly: boolean;
}

export interface HttpxSortState {
  column: HttpxColumnId;
  asc: boolean;
}

export interface HttpxSummaryStats {
  totalHosts: number;
  statusCounts: Record<HttpxStatusClass, number>;
  uniqueIps: number;
  topTechs: Array<{ name: string; count: number }>;
  attentionCount: number;
}

export interface HttpxRowGroup {
  groupKey: string;
  label: string;
  rows: NormalizedHttpxRow[];
}

const IPV4_LIKE_RE = /^(?:\d{1,3}\.){3}\d{1,3}$/;
const IPV6_LIKE_RE = /^[0-9a-fA-F:]+:[0-9a-fA-F:]+$/;
const LOGIN_TITLE_RE = /\b(log\s*in|sign\s*in|signin|login|sso\s+login)\b/i;
const NON_PROD_HOST_RE = /(^|[.-])(dev|staging|test|uat)\d*([.-]|$)/i;

function isIpLike(v: string): boolean {
  const s = v.trim();
  return IPV4_LIKE_RE.test(s) || IPV6_LIKE_RE.test(s);
}

/**
 * Allows only http:// or https:// URLs for clickable links (blocks javascript:, data:, etc.).
 */
export function isSafeHttpUrl(raw: string | null | undefined): boolean {
  if (!raw) return false;
  try {
    const u = new URL(raw.trim());
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Parses Go/httpx duration strings like "349.88ms", "1.25s", "520µs" into milliseconds.
 */
export function parseHttpxDurationMs(raw: unknown): number | undefined {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  if (typeof raw !== 'string') return undefined;
  const s = raw.trim().toLowerCase();
  if (!s) return undefined;
  const m = s.match(/^([0-9]+(?:\.[0-9]+)?)\s*(ns|µs|μs|us|ms|s|m)$/);
  if (!m) return undefined;
  const num = Number(m[1]);
  if (!Number.isFinite(num)) return undefined;
  switch (m[2]) {
    case 'ns':
      return num / 1_000_000;
    case 'µs':
    case 'μs':
    case 'us':
      return num / 1_000;
    case 'ms':
      return num;
    case 's':
      return num * 1_000;
    case 'm':
      return num * 60_000;
    default:
      return undefined;
  }
}

function asString(v: unknown): string | undefined {
  if (typeof v === 'string') {
    const trimmed = v.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  if (typeof v === 'number' && Number.isFinite(v)) {
    return String(v);
  }
  return undefined;
}

function asInt(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) return Math.trunc(v);
  if (typeof v === 'string' && /^-?\d+$/.test(v.trim())) return Number.parseInt(v.trim(), 10);
  return undefined;
}

function asStringArray(v: unknown): string[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out = v
    .map((x) => (typeof x === 'string' ? x.trim() : typeof x === 'number' ? String(x) : ''))
    .filter(Boolean);
  return out.length > 0 ? Array.from(new Set(out)) : undefined;
}

function asNumberArray(v: unknown): number[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out = v.map((x) => asInt(x)).filter((n): n is number => n !== undefined);
  return out.length > 0 ? out : undefined;
}

function parseHeadersField(obj: Record<string, unknown>): Record<string, string | string[]> | undefined {
  const candidate = obj.header ?? obj.headers ?? obj.response_headers;
  if (!candidate) return undefined;
  if (typeof candidate === 'object' && !Array.isArray(candidate)) {
    const out: Record<string, string | string[]> = {};
    for (const [k, val] of Object.entries(candidate as Record<string, unknown>)) {
      if (Array.isArray(val)) {
        out[k] = val.map((v) => String(v));
      } else if (val !== null && val !== undefined) {
        out[k] = String(val);
      }
    }
    return Object.keys(out).length > 0 ? out : undefined;
  }
  if (typeof candidate === 'string' && candidate.trim()) {
    const out: Record<string, string> = {};
    for (const line of candidate.split(/\r?\n/)) {
      const idx = line.indexOf(':');
      if (idx > 0) {
        const k = line.slice(0, idx).trim();
        const v = line.slice(idx + 1).trim();
        if (k) out[k] = out[k] ? `${out[k]}, ${v}` : v;
      }
    }
    return Object.keys(out).length > 0 ? out : undefined;
  }
  return undefined;
}

function parseCpeList(v: unknown): HttpxCpeEntry[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out: HttpxCpeEntry[] = [];
  for (const entry of v) {
    if (typeof entry === 'string' && entry.trim()) {
      out.push({ cpe: entry.trim() });
    } else if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
      const rec = entry as Record<string, unknown>;
      out.push({
        ...rec,
        product: asString(rec.product),
        vendor: asString(rec.vendor),
        version: asString(rec.version),
        cpe: asString(rec.cpe),
      });
    }
  }
  return out.length > 0 ? out : undefined;
}

/**
 * Extracts all known ProjectDiscovery httpx JSON fields while preserving the complete raw object.
 */
export function parseRawHttpxJsonObject(obj: Record<string, unknown>): HttpxResultData {
  const url = asString(obj.url) ?? asString(obj.input);
  const input = asString(obj.input);
  const hostField = asString(obj.host);
  const aRecords = asStringArray(obj.a);
  const hostIp =
    asString(obj.host_ip) ??
    asString(obj.hostIp) ??
    asString(obj.ip) ??
    aRecords?.[0] ??
    (hostField && isIpLike(hostField) ? hostField : undefined);

  const kb =
    obj.knowledgebase && typeof obj.knowledgebase === 'object' && !Array.isArray(obj.knowledgebase)
      ? (obj.knowledgebase as Record<string, unknown>)
      : undefined;
  const rawPHash = kb?.pHash ?? kb?.phash ?? obj.pHash ?? obj.phash;
  const pHash =
    typeof rawPHash === 'number' || typeof rawPHash === 'string' ? rawPHash : undefined;

  const responseTime = asString(obj.time) ?? asString(obj.responseTime);
  const responseTimeMs =
    typeof obj.responseTimeMs === 'number'
      ? obj.responseTimeMs
      : parseHttpxDurationMs(responseTime);

  const tls =
    obj.tls && typeof obj.tls === 'object' && !Array.isArray(obj.tls)
      ? (obj.tls as HttpxTlsInfo)
      : undefined;

  const asn =
    obj.asn && typeof obj.asn === 'object' && !Array.isArray(obj.asn)
      ? (obj.asn as HttpxAsnInfo)
      : undefined;

  const cname = asStringArray(obj.cname) ?? (asString(obj.cname) ? [asString(obj.cname)!] : undefined);
  const headers = parseHeadersField(obj);
  const cpe = parseCpeList(obj.cpe);

  const favicon =
    asString(obj.favicon) ?? asString(obj.favicon_mmh3) ?? asString(obj.favicon_md5);
  const faviconPath = asString(obj.favicon_path) ?? asString(obj.faviconPath);

  return {
    timestamp: asString(obj.timestamp),
    port: asString(obj.port),
    url,
    input,
    title: typeof obj.title === 'string' ? obj.title : undefined,
    scheme: asString(obj.scheme),
    webserver: asString(obj.webserver),
    contentType: asString(obj.content_type) ?? asString(obj.contentType),
    method: asString(obj.method),
    host: hostField && !isIpLike(hostField) ? hostField : input,
    hostIp,
    path: typeof obj.path === 'string' ? obj.path : undefined,
    finalUrl: asString(obj.final_url) ?? asString(obj.finalUrl),
    responseTime,
    responseTimeMs,
    chainStatusCodes: asNumberArray(obj.chain_status_codes) ?? asNumberArray(obj.chainStatusCodes),
    a: aRecords,
    cname,
    tech: asStringArray(obj.tech),
    words: asInt(obj.words),
    lines: asInt(obj.lines),
    statusCode: asInt(obj.status_code) ?? asInt(obj.statusCode),
    contentLength: asInt(obj.content_length) ?? asInt(obj.contentLength),
    failed: typeof obj.failed === 'boolean' ? obj.failed : undefined,
    pHash,
    favicon,
    faviconPath,
    resolvers: asStringArray(obj.resolvers),
    cpe,
    cdn: typeof obj.cdn === 'boolean' ? obj.cdn : undefined,
    cdnName: asString(obj.cdn_name) ?? asString(obj.cdnName),
    cdnType: asString(obj.cdn_type) ?? asString(obj.cdnType),
    asn,
    tls,
    jarm: asString(obj.jarm),
    headers,
    raw: obj,
  };
}

export function classifyStatusCode(statusCode: number | null): HttpxStatusClass {
  if (statusCode === null) return 'other';
  if (statusCode >= 200 && statusCode < 300) return '2xx';
  if (statusCode >= 300 && statusCode < 400) return '3xx';
  if (statusCode >= 400 && statusCode < 500) return '4xx';
  if (statusCode >= 500 && statusCode < 600) return '5xx';
  return 'other';
}

function normalizeUrlForComparison(raw: string): string {
  try {
    const u = new URL(raw.trim());
    const protocol = u.protocol.toLowerCase();
    const host = u.hostname.toLowerCase();
    const port =
      (protocol === 'https:' && u.port === '443') || (protocol === 'http:' && u.port === '80')
        ? ''
        : u.port;
    const pathname = u.pathname === '/' ? '' : u.pathname.replace(/\/+$/, '');
    return `${protocol}//${host}${port ? `:${port}` : ''}${pathname}${u.search}`;
  } catch {
    return raw.trim().toLowerCase().replace(/\/+$/, '');
  }
}

export function extractHostname(raw: string | null | undefined): string {
  if (!raw) return '';
  try {
    return new URL(raw.trim()).hostname.toLowerCase();
  } catch {
    return raw.trim().toLowerCase().replace(/^https?:\/\//, '').split('/')[0]?.split(':')[0] ?? '';
  }
}

export function getRowAttentionSignals(row: {
  host: string;
  url: string;
  finalUrl: string | null;
  statusCode: number | null;
  title: string | null;
}): HttpxAttentionSignals {
  const is5xx = row.statusCode !== null && row.statusCode >= 500 && row.statusCode < 600;
  let isCrossDomainRedirect = false;
  if (row.finalUrl) {
    const origRoot = extractRootDomain(row.url);
    const finalRoot = extractRootDomain(row.finalUrl);
    if (origRoot && finalRoot && origRoot !== finalRoot) {
      isCrossDomainRedirect = true;
    }
  }
  const isLoginPage = Boolean(row.title && LOGIN_TITLE_RE.test(row.title));
  const hostName = extractHostname(row.host || row.url);
  const isNonProdHost = Boolean(hostName && NON_PROD_HOST_RE.test(hostName));

  const reasons: string[] = [];
  if (is5xx) reasons.push(`5xx server error (${row.statusCode})`);
  if (isCrossDomainRedirect) reasons.push(`Redirects to external domain (${extractHostname(row.finalUrl)})`);
  if (isLoginPage) reasons.push('Login / Sign-in page');
  if (isNonProdHost) reasons.push('Non-production host (dev/staging/test/uat)');

  return {
    is5xx,
    isCrossDomainRedirect,
    isLoginPage,
    isNonProdHost,
    reasons,
    hasAny: reasons.length > 0,
  };
}

export function formatCpeLabel(entry: HttpxCpeEntry): string {
  if (entry.vendor && entry.product) {
    return entry.version ? `${entry.vendor}/${entry.product} ${entry.version}` : `${entry.vendor}/${entry.product}`;
  }
  if (entry.product) return entry.version ? `${entry.product} ${entry.version}` : entry.product;
  return entry.cpe ?? '-';
}

/**
 * Normalizes a ReconItem (`kind === 'host'`) into a structured table row.
 * Safely handles both extended httpx JSON items and legacy/partial host items.
 */
export function normalizeHttpxRow(item: ReconItem): NormalizedHttpxRow {
  const meta = (item.meta ?? {}) as Record<string, unknown>;
  const metadata = item.metadata ?? {};
  const structured = metadata.httpx;
  const rawObj =
    structured?.raw ??
    (meta.raw && typeof meta.raw === 'object' && !Array.isArray(meta.raw)
      ? (meta.raw as Record<string, unknown>)
      : undefined);
  const parsedFromRaw = rawObj ? parseRawHttpxJsonObject(rawObj) : undefined;
  const parsedFromMeta = parseRawHttpxJsonObject(meta);

  const pick = <T,>(...vals: Array<T | undefined | null>): T | null => {
    for (const v of vals) {
      if (v !== undefined && v !== null) return v;
    }
    return null;
  };

  const url = pick(structured?.url, parsedFromRaw?.url, item.value) ?? item.value;
  let parsedUrl: URL | null = null;
  try {
    parsedUrl = new URL(url);
  } catch {
    parsedUrl = null;
  }

  const host =
    pick(
      structured?.input,
      parsedFromRaw?.input,
      structured?.host,
      parsedFromRaw?.host,
      parsedFromMeta.input,
      parsedFromMeta.host,
      parsedUrl?.hostname,
    ) ?? extractHostname(url);

  const statusCode = pick(
    structured?.statusCode,
    parsedFromRaw?.statusCode,
    metadata.statusCode,
    parsedFromMeta.statusCode,
  );

  const title = pick(
    structured?.title,
    parsedFromRaw?.title,
    metadata.title,
    parsedFromMeta.title,
  );

  const aRecords = structured?.a ?? parsedFromRaw?.a ?? parsedFromMeta.a ?? [];
  const legacyIp =
    metadata.ip && isIpLike(metadata.ip)
      ? metadata.ip
      : typeof meta.ip === 'string' && isIpLike(meta.ip)
        ? meta.ip
        : undefined;
  const hostIp = pick(structured?.hostIp, parsedFromRaw?.hostIp, parsedFromMeta.hostIp, legacyIp, aRecords[0]);
  const ips = Array.from(new Set([...(hostIp ? [hostIp] : []), ...aRecords]));

  const finalUrl = pick(structured?.finalUrl, parsedFromRaw?.finalUrl, parsedFromMeta.finalUrl);
  const chainStatusCodes =
    structured?.chainStatusCodes ??
    parsedFromRaw?.chainStatusCodes ??
    parsedFromMeta.chainStatusCodes ??
    [];
  const hasDifferentFinalUrl = Boolean(
    finalUrl &&
      (normalizeUrlForComparison(finalUrl) !== normalizeUrlForComparison(url) ||
        chainStatusCodes.length > 1),
  );

  const tech = Array.from(
    new Set(
      structured?.tech ??
        parsedFromRaw?.tech ??
        metadata.tech ??
        parsedFromMeta.tech ??
        [],
    ),
  );
  const webserver = pick(structured?.webserver, parsedFromRaw?.webserver, parsedFromMeta.webserver);
  const contentLength = pick(
    structured?.contentLength,
    parsedFromRaw?.contentLength,
    parsedFromMeta.contentLength,
  );
  const words = pick(structured?.words, parsedFromRaw?.words, parsedFromMeta.words);
  const lines = pick(structured?.lines, parsedFromRaw?.lines, parsedFromMeta.lines);
  const contentType = pick(structured?.contentType, parsedFromRaw?.contentType, parsedFromMeta.contentType);
  const method = pick(structured?.method, parsedFromRaw?.method, parsedFromMeta.method);
  const scheme = pick(
    structured?.scheme,
    parsedFromRaw?.scheme,
    parsedFromMeta.scheme,
    parsedUrl ? parsedUrl.protocol.replace(/:$/, '') : undefined,
  );
  const port = pick(
    structured?.port,
    parsedFromRaw?.port,
    parsedFromMeta.port,
    parsedUrl?.port || (scheme === 'https' ? '443' : scheme === 'http' ? '80' : undefined),
  );
  const path = pick(
    structured?.path,
    parsedFromRaw?.path,
    parsedFromMeta.path,
    parsedUrl?.pathname,
  );
  const responseTime = pick(structured?.responseTime, parsedFromRaw?.responseTime, parsedFromMeta.responseTime);
  const responseTimeMs = pick(
    structured?.responseTimeMs,
    parsedFromRaw?.responseTimeMs,
    parsedFromMeta.responseTimeMs,
    parseHttpxDurationMs(responseTime),
  );
  const cpeEntries = structured?.cpe ?? parsedFromRaw?.cpe ?? parsedFromMeta.cpe ?? [];
  const cpeLabels = cpeEntries.map(formatCpeLabel);
  const rawPHash = pick(structured?.pHash, parsedFromRaw?.pHash, parsedFromMeta.pHash);
  const pHash = rawPHash !== null ? String(rawPHash) : null;
  const favicon = pick(structured?.favicon, parsedFromRaw?.favicon, parsedFromMeta.favicon);
  const faviconPath = pick(structured?.faviconPath, parsedFromRaw?.faviconPath, parsedFromMeta.faviconPath);
  const resolvers = structured?.resolvers ?? parsedFromRaw?.resolvers ?? parsedFromMeta.resolvers ?? [];
  const timestamp = pick(structured?.timestamp, parsedFromRaw?.timestamp, parsedFromMeta.timestamp, item.firstSeen);
  const cname = structured?.cname ?? parsedFromRaw?.cname ?? parsedFromMeta.cname ?? [];
  const cdn = pick(structured?.cdn, parsedFromRaw?.cdn, parsedFromMeta.cdn);
  const cdnName = pick(structured?.cdnName, parsedFromRaw?.cdnName, parsedFromMeta.cdnName);
  const cdnType = pick(structured?.cdnType, parsedFromRaw?.cdnType, parsedFromMeta.cdnType);
  const asn = pick(structured?.asn, parsedFromRaw?.asn, parsedFromMeta.asn);
  const tls = pick(structured?.tls, parsedFromRaw?.tls, parsedFromMeta.tls);
  const jarm = pick(structured?.jarm, parsedFromRaw?.jarm, parsedFromMeta.jarm);
  const failed = pick(structured?.failed, parsedFromRaw?.failed, parsedFromMeta.failed);

  const headerObj = pick(structured?.headers, parsedFromRaw?.headers, parsedFromMeta.headers);
  const headers: Array<[string, string]> = headerObj
    ? Object.entries(headerObj).map(([k, v]) => [k, Array.isArray(v) ? v.join(', ') : String(v)])
    : [];

  const sources = Array.from(new Set(item.sources.length > 0 ? item.sources : [item.source]));
  const sourceLabel = sources.join(' · ');

  const raw: Record<string, unknown> =
    rawObj ??
    ({
      url,
      input: host,
      ...(statusCode !== null ? { status_code: statusCode } : {}),
      ...(title !== null ? { title } : {}),
      ...(tech.length > 0 ? { tech } : {}),
      ...(hostIp ? { host_ip: hostIp } : {}),
      ...(contentLength !== null ? { content_length: contentLength } : {}),
      ...meta,
    } as Record<string, unknown>);

  const attention = getRowAttentionSignals({
    host,
    url,
    finalUrl,
    statusCode,
    title,
  });

  // Pre-build search blob across all visible, optional, and raw fields for instant filtering
  const searchParts: string[] = [
    host,
    url,
    statusCode !== null ? String(statusCode) : '',
    title ?? '',
    ips.join(' '),
    finalUrl ?? '',
    chainStatusCodes.join(' '),
    tech.join(' '),
    webserver ?? '',
    contentType ?? '',
    method ?? '',
    scheme ?? '',
    port ?? '',
    responseTime ?? '',
    cpeLabels.join(' '),
    cpeEntries.map((c) => c.cpe ?? '').join(' '),
    pHash ?? '',
    favicon ?? '',
    resolvers.join(' '),
    cname.join(' '),
    cdnName ?? '',
    asn?.as_number ?? '',
    asn?.as_name ?? '',
    jarm ?? '',
    sourceLabel,
    headers.map(([k, v]) => `${k}:${v}`).join(' '),
    tls?.issuer_cn ?? '',
    tls?.subject_cn ?? '',
    Array.isArray(tls?.subject_an) ? tls.subject_an.join(' ') : '',
  ];

  return {
    key: item.key,
    item,
    host,
    url,
    statusCode,
    statusClass: classifyStatusCode(statusCode),
    title,
    primaryIp: hostIp,
    ips,
    finalUrl,
    hasDifferentFinalUrl,
    chainStatusCodes,
    tech,
    webserver,
    contentLength,
    words,
    lines,
    sources,
    sourceLabel,
    contentType,
    method,
    scheme,
    port,
    path,
    responseTime,
    responseTimeMs,
    cpeEntries,
    cpeLabels,
    pHash,
    favicon,
    faviconPath,
    resolvers,
    timestamp,
    cname,
    cdn,
    cdnName,
    cdnType,
    asn,
    tls,
    jarm,
    headers,
    failed,
    raw,
    attention,
    searchBlob: searchParts.join(' ').toLowerCase(),
  };
}

export function computeHttpxSummary(rows: NormalizedHttpxRow[]): HttpxSummaryStats {
  const statusCounts: Record<HttpxStatusClass, number> = {
    '2xx': 0,
    '3xx': 0,
    '4xx': 0,
    '5xx': 0,
    other: 0,
  };
  const ipSet = new Set<string>();
  const techCounts = new Map<string, number>();
  let attentionCount = 0;

  for (const row of rows) {
    statusCounts[row.statusClass]++;
    for (const ip of row.ips) ipSet.add(ip);
    for (const t of row.tech) {
      techCounts.set(t, (techCounts.get(t) ?? 0) + 1);
    }
    if (row.attention.hasAny) attentionCount++;
  }

  const topTechs = Array.from(techCounts.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 5)
    .map(([name, count]) => ({ name, count }));

  return {
    totalHosts: rows.length,
    statusCounts,
    uniqueIps: ipSet.size,
    topTechs,
    attentionCount,
  };
}

function compareNullableNum(a: number | null, b: number | null, dir: number): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return (a - b) * dir;
}

function compareNullableStr(a: string | null, b: string | null, dir: number): number {
  if (!a && !b) return 0;
  if (!a) return 1;
  if (!b) return -1;
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }) * dir;
}

export function filterAndSortHttpxRows(
  rows: NormalizedHttpxRow[],
  filter: HttpxFilterState,
  sort: HttpxSortState,
): NormalizedHttpxRow[] {
  const q = filter.query.trim().toLowerCase();
  const techFilter = filter.tech.trim().toLowerCase();
  const ipFilter = filter.ip.trim().toLowerCase();

  const filtered = rows.filter((row) => {
    if (filter.statusClass !== 'all' && row.statusClass !== filter.statusClass) return false;
    if (filter.attentionOnly && !row.attention.hasAny) return false;
    if (techFilter && !row.tech.some((t) => t.toLowerCase() === techFilter)) return false;
    if (ipFilter && !row.ips.some((ip) => ip.toLowerCase() === ipFilter)) return false;
    if (q && !row.searchBlob.includes(q)) return false;
    return true;
  });

  const dir = sort.asc ? 1 : -1;
  filtered.sort((a, b) => {
    let cmp = 0;
    switch (sort.column) {
      case 'host':
        cmp = compareNullableStr(a.host || a.url, b.host || b.url, dir);
        break;
      case 'status':
        cmp = compareNullableNum(a.statusCode, b.statusCode, dir);
        break;
      case 'title':
        cmp = compareNullableStr(a.title, b.title, dir);
        break;
      case 'ip':
        cmp = compareNullableStr(a.primaryIp, b.primaryIp, dir);
        break;
      case 'finalUrl':
        cmp = compareNullableStr(
          a.hasDifferentFinalUrl ? a.finalUrl : null,
          b.hasDifferentFinalUrl ? b.finalUrl : null,
          dir,
        );
        break;
      case 'tech':
        cmp = compareNullableStr(
          a.tech.join(', ') || a.webserver,
          b.tech.join(', ') || b.webserver,
          dir,
        );
        break;
      case 'size':
        cmp = compareNullableNum(a.contentLength, b.contentLength, dir);
        break;
      case 'source':
        cmp = compareNullableStr(a.sourceLabel, b.sourceLabel, dir);
        break;
      case 'contentType':
        cmp = compareNullableStr(a.contentType, b.contentType, dir);
        break;
      case 'method':
        cmp = compareNullableStr(a.method, b.method, dir);
        break;
      case 'scheme':
        cmp = compareNullableStr(a.scheme, b.scheme, dir);
        break;
      case 'port':
        cmp = compareNullableNum(
          a.port ? Number(a.port) : null,
          b.port ? Number(b.port) : null,
          dir,
        );
        break;
      case 'responseTime':
        cmp = compareNullableNum(a.responseTimeMs, b.responseTimeMs, dir);
        break;
      case 'cpe':
        cmp = compareNullableStr(a.cpeLabels.join(', ') || null, b.cpeLabels.join(', ') || null, dir);
        break;
      case 'hashes':
        cmp = compareNullableStr(a.favicon ?? a.pHash, b.favicon ?? b.pHash, dir);
        break;
      case 'resolvers':
        cmp = compareNullableStr(a.resolvers.join(', ') || null, b.resolvers.join(', ') || null, dir);
        break;
      case 'timestamp':
        cmp = compareNullableStr(a.timestamp, b.timestamp, dir);
        break;
    }
    if (cmp !== 0) return cmp;
    return a.url.localeCompare(b.url);
  });

  return filtered;
}

export function groupHttpxRows(rows: NormalizedHttpxRow[], groupBy: HttpxGroupBy): HttpxRowGroup[] {
  if (groupBy === 'none') {
    return [{ groupKey: '__all__', label: 'All hosts', rows }];
  }

  const map = new Map<string, { label: string; rows: NormalizedHttpxRow[] }>();
  const addTo = (key: string, label: string, row: NormalizedHttpxRow) => {
    const existing = map.get(key);
    if (existing) {
      existing.rows.push(row);
    } else {
      map.set(key, { label, rows: [row] });
    }
  };

  for (const row of rows) {
    if (groupBy === 'ip') {
      const ip = row.primaryIp ?? '(no IP)';
      addTo(ip, ip, row);
    } else if (groupBy === 'status') {
      const label = row.statusCode !== null ? `HTTP ${row.statusCode}` : 'No status';
      addTo(label, label, row);
    } else if (groupBy === 'title') {
      const label = row.title?.trim() || '(no title)';
      addTo(label.toLowerCase(), label, row);
    } else if (groupBy === 'tech') {
      if (row.tech.length === 0) {
        addTo('__no_tech__', '(no detected tech)', row);
      } else {
        for (const t of row.tech) {
          addTo(t.toLowerCase(), t, row);
        }
      }
    }
  }

  return Array.from(map.entries())
    .map(([groupKey, v]) => ({ groupKey, label: v.label, rows: v.rows }))
    .sort((a, b) => b.rows.length - a.rows.length || a.label.localeCompare(b.label));
}

export function formatBytesCompact(bytes: number | null): string {
  if (bytes === null) return '-';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function escapeCsvCell(value: unknown): string {
  const raw = value === null || value === undefined ? '' : String(value);
  // Prevent spreadsheet formula injection while keeping normal "-" placeholder untouched
  const safe =
    raw.length > 1 && /^[=+@\t\r]/.test(raw)
      ? `'${raw}`
      : raw.length > 1 && raw.startsWith('-') && !/^-\d+(\.\d+)?$/.test(raw)
        ? `'${raw}`
        : raw;
  return `"${safe.replace(/"/g, '""')}"`;
}

export function exportHttpxRowsCsv(
  rows: NormalizedHttpxRow[],
  visibleColumns?: Record<HttpxColumnId, boolean>,
): string {
  const cols = HTTPX_COLUMNS.filter((c) => !visibleColumns || visibleColumns[c.id]);
  const header: string[] = [];
  for (const col of cols) {
    if (col.id === 'host') header.push('host', 'url');
    else if (col.id === 'finalUrl') header.push('final_url', 'chain_status_codes');
    else if (col.id === 'tech') header.push('tech', 'webserver');
    else if (col.id === 'size') header.push('content_length', 'words', 'lines');
    else if (col.id === 'hashes') header.push('phash', 'favicon');
    else header.push(col.id);
  }

  const lines = [header.map(escapeCsvCell).join(',')];
  for (const row of rows) {
    const cells: unknown[] = [];
    for (const col of cols) {
      switch (col.id) {
        case 'host':
          cells.push(row.host, row.url);
          break;
        case 'status':
          cells.push(row.statusCode ?? '');
          break;
        case 'title':
          cells.push(row.title ?? '');
          break;
        case 'ip':
          cells.push(row.ips.join('|'));
          break;
        case 'finalUrl':
          cells.push(row.hasDifferentFinalUrl ? (row.finalUrl ?? '') : '');
          cells.push(row.chainStatusCodes.join(' -> '));
          break;
        case 'tech':
          cells.push(row.tech.join('|'), row.webserver ?? '');
          break;
        case 'size':
          cells.push(row.contentLength ?? '', row.words ?? '', row.lines ?? '');
          break;
        case 'source':
          cells.push(row.sourceLabel);
          break;
        case 'contentType':
          cells.push(row.contentType ?? '');
          break;
        case 'method':
          cells.push(row.method ?? '');
          break;
        case 'scheme':
          cells.push(row.scheme ?? '');
          break;
        case 'port':
          cells.push(row.port ?? '');
          break;
        case 'responseTime':
          cells.push(row.responseTime ?? '');
          break;
        case 'cpe':
          cells.push(row.cpeEntries.map((c) => c.cpe ?? formatCpeLabel(c)).join('|'));
          break;
        case 'hashes':
          cells.push(row.pHash ?? '', row.favicon ?? '');
          break;
        case 'resolvers':
          cells.push(row.resolvers.join('|'));
          break;
        case 'timestamp':
          cells.push(row.timestamp ?? '');
          break;
      }
    }
    lines.push(cells.map(escapeCsvCell).join(','));
  }
  return lines.join('\n');
}

export function exportHttpxRowsJson(rows: NormalizedHttpxRow[]): string {
  return JSON.stringify(
    rows.map((r) => ({
      ...r.raw,
      _reconflow: {
        key: r.key,
        sources: r.sources,
        attention: r.attention.reasons,
      },
    })),
    null,
    2,
  );
}
