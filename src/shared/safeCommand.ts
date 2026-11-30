import type { SafeCommand } from './types';

// Strict allowlists — zero shell metacharacters permitted
const SAFE_BINARY_RE = /^[a-zA-Z0-9._-]+$/;
const SAFE_DOMAIN_RE = /^(?:\*\.)?[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$/;
const SAFE_IPV4_RE = /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?:\/(?:3[0-2]|[12]?\d))?$/;
const SAFE_IPV6_RE = /^[0-9a-fA-F:]{2,45}(?:\/(?:12[0-8]|1[01]?\d|[1-9]?\d))?$/;
const SAFE_ASN_RE = /^AS?\d{1,10}$/i;
const SAFE_TAG_RE = /^[a-zA-Z0-9_-]+$/;
const SAFE_PATH_RE = /^[a-zA-Z0-9._/~-]+$/;
const SAFE_EXT_RE = /^[a-zA-Z0-9]+$/;
const SAFE_DATE_RE = /^\d{6}$/; // YYYYMM for gau

export const FORBIDDEN_NUCLEI_TAGS = new Set([
  'dos',
  'fuzz',
  'fuzzing',
  'intrusive',
  'brute-force',
  'bruteforce',
  'exploit',
  'rce-exploit',
  'sqli-exploit',
  'takeover-active',
]);

export const SAFE_DEFAULT_NUCLEI_EXCLUDE_TAGS = [
  'dos',
  'fuzz',
  'intrusive',
  'brute-force',
  'exploit',
];

/**
 * Thrown by a tool node's `buildCommand` when upstream items contain zero valid,
 * actionable targets for that tool. The execution engine catches this error and
 * cleanly skips remote execution instead of ever scanning a placeholder host.
 */
export class NoActionableTargetsError extends Error {
  constructor(
    public readonly tool: string,
    message?: string,
  ) {
    super(message ?? `No actionable in-scope targets extracted for ${tool}.`);
    this.name = 'NoActionableTargetsError';
  }
}

/**
 * POSIX single-quote shell escaper. Wraps any string in single quotes and escapes
 * embedded single quotes safely (`' -> '\''`), preventing command substitution,
 * variable expansion, globbing, and pipeline injection.
 */
export function posixQuote(arg: string): string {
  if (/^[a-zA-Z0-9_./:=,@+-]+$/.test(arg)) {
    return arg;
  }
  return `'${arg.replace(/'/g, `'\\''`)}'`;
}

export function validateBinaryName(binary: string): string {
  if (!SAFE_BINARY_RE.test(binary)) {
    throw new Error(`Invalid binary name "${binary}": must match ${SAFE_BINARY_RE.source}`);
  }
  return binary;
}

export function normalizeAndValidateDomain(raw: string): string {
  const cleaned = raw.trim().toLowerCase().replace(/^https?:\/\//, '').split('/')[0]?.split(':')[0] ?? '';
  if (!cleaned) {
    throw new Error('Empty domain target');
  }
  const withoutWildcard = cleaned.startsWith('*.') ? cleaned.slice(2) : cleaned;
  if (!SAFE_DOMAIN_RE.test(withoutWildcard)) {
    throw new Error(`Invalid domain "${raw}": contains disallowed characters or malformed labels`);
  }
  return cleaned;
}

export function isValidDomain(raw: string): boolean {
  try {
    normalizeAndValidateDomain(raw);
    return true;
  } catch {
    return false;
  }
}

export function isValidIpOrCidr(raw: string): boolean {
  const t = raw.trim();
  if (SAFE_IPV4_RE.test(t)) return true;
  if (t.includes(':') && SAFE_IPV6_RE.test(t)) return true;
  return false;
}

export function isValidAsn(raw: string): boolean {
  return SAFE_ASN_RE.test(raw.trim());
}

export function validateSafeTokenList(raw: string, label: string): string[] {
  if (!raw.trim()) return [];
  const items = raw
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  for (const item of items) {
    if (!SAFE_TAG_RE.test(item)) {
      throw new Error(`Invalid ${label} entry "${item}": only alphanumeric, hyphen, underscore allowed`);
    }
  }
  return items;
}

export function validateSafeExtensions(raw: string): string[] {
  if (!raw.trim()) return [];
  const items = raw
    .split(',')
    .map((s) => s.trim().toLowerCase().replace(/^\./, ''))
    .filter(Boolean);
  for (const ext of items) {
    if (!SAFE_EXT_RE.test(ext)) {
      throw new Error(`Invalid extension "${ext}"`);
    }
  }
  return items;
}

export function validateSafePath(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed.includes('..') || !SAFE_PATH_RE.test(trimmed)) {
    throw new Error(`Unsafe file path "${raw}"`);
  }
  return trimmed;
}

export function validateGauDate(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (!SAFE_DATE_RE.test(trimmed)) {
    throw new Error(`Invalid date "${raw}": expected YYYYMM format`);
  }
  return trimmed;
}

export function validateNucleiTags(tags: string[]): string[] {
  for (const tag of tags) {
    if (FORBIDDEN_NUCLEI_TAGS.has(tag.toLowerCase())) {
      throw new Error(
        `Tag "${tag}" is blocked by ReconFlow's recon-only policy (no exploitation, DoS, fuzzing, or brute-force).`,
      );
    }
  }
  return tags;
}

export function buildSafeCommand(params: {
  binary: string;
  args: string[];
  stdinLines?: string[];
  env?: Record<string, string>;
  timeoutSec?: number;
  maxOutputBytes?: number;
  workDirRel?: string;
  redactPatterns?: string[];
}): SafeCommand {
  const binary = validateBinaryName(params.binary);
  const sanitizedArgs = params.args.map((a) => {
    if (a.includes('\0') || a.includes('\n') || a.includes('\r')) {
      throw new Error('Command argument contains illegal control characters');
    }
    return a;
  });
  return {
    binary,
    args: sanitizedArgs,
    stdinLines: params.stdinLines,
    env: params.env,
    timeoutSec: Math.min(Math.max(params.timeoutSec ?? 300, 5), 3600),
    maxOutputBytes: Math.min(Math.max(params.maxOutputBytes ?? 25 * 1024 * 1024, 65536), 100 * 1024 * 1024),
    workDirRel: params.workDirRel,
    redactPatterns: params.redactPatterns,
  };
}

/**
 * Converts a SafeCommand into an escaped POSIX shell invocation for ssh2 exec.
 * Every single argument is passed through posixQuote().
 */
export function renderSafeShellLine(cmd: SafeCommand): string {
  const parts = [posixQuote(cmd.binary), ...cmd.args.map(posixQuote)];
  return parts.join(' ');
}

/**
 * Redacts potential secrets (tokens, keys, passwords, API keys) from any command or log string.
 */
export function redactSecrets(input: string, extraPatterns: string[] = []): string {
  let out = input
    .replace(/-----BEGIN [A-Z ]+PRIVATE KEY-----[\s\S]*?-----END [A-Z ]+PRIVATE KEY-----/g, '[REDACTED_PRIVATE_KEY]')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
    .replace(/(password|passwd|passphrase|token|secret|api[_-]?key)\s*[:=]\s*['"]?[^\s'"]+['"]?/gi, '$1=[REDACTED]')
    .replace(/https?:\/\/[^:\s/]+:[^@\s/]+@/gi, 'https://[REDACTED]@');

  for (const secret of extraPatterns) {
    if (secret && secret.length >= 4) {
      out = out.split(secret).join('[REDACTED]');
    }
  }
  return out;
}

export function renderCommandPreview(cmd: SafeCommand): string {
  const line = renderSafeShellLine(cmd);
  const prefix = cmd.stdinLines && cmd.stdinLines.length > 0 ? `# stdin: ${cmd.stdinLines.length} target(s)\n` : '';
  return redactSecrets(`${prefix}${line}`, cmd.redactPatterns);
}
