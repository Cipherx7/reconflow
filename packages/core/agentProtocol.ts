/**
 * ReconFlow Agent Protocol, Canonical Job Signing, Allowlist Validation,
 * and Schedule Grant Contracts (Track B: B1, B3, B4, B5).
 *
 * Security guarantees:
 * - Jobs are structured data (never arbitrary shell strings).
 * - Every job is canonically serialized and signed by the workspace ECDSA P-256
 *   key in the browser; the relay is untrusted for command authority.
 * - Both the backend AND the Go agent independently enforce strict allowlists
 *   on job types, tool names, and argument schemas.
 * - Unattended scheduled runs require an explicit, time-bounded ScheduleGrant
 *   signed by the user's browser key.
 */

import { z } from 'zod';

export const RELAY_PROTOCOL_VERSION = 1 as const;
export const MIN_SUPPORTED_AGENT_VERSION = '0.1.0';
export const LATEST_AGENT_VERSION = '0.1.0';
export const MAX_JOB_TTL_MS = 10 * 60 * 1000; // 10 minutes max job expiry
export const MAX_RELAY_MESSAGE_BYTES = 256 * 1024; // 256 KiB per WS frame
export const ENROLL_TOKEN_TTL_MS = 15 * 60 * 1000; // 15 minutes
export const DEFAULT_SCHEDULE_GRANT_DAYS = 30;

export const ALLOWLISTED_JOB_TYPES = [
  'health',
  'system_info',
  'tool_install',
  'tool_update',
  'tool_uninstall',
  'tool_repair',
  'tool_run',
  'nuclei_templates_update',
  'cancel',
  'fetch_result',
  'fetch_artifact',
  'tool_probe',
  'agent_update',
] as const;

export type AgentJobType = (typeof ALLOWLISTED_JOB_TYPES)[number];

export const ALLOWLISTED_TOOLS = [
  'subfinder',
  'amass',
  'gau',
  'nuclei',
  'dnsrecon',
  'httpx',
  'theHarvester',
  'dnsx',
  'assetfinder',
  'chaos',
  'bbot',
  'waybackurls',
  'waymore',
  'paramspider',
  'katana',
  'uro',
  'gf',
  'unfurl',
  'arjun',
  'subjs',
  'getJS',
  'linkfinder',
  'secretfinder',
  'webanalyze',
  'wafw00f',
  'naabu',
  'nmap',
  'gowitness',
  'subzy',
  'socialhunter',
  'nikto',
  'cloud_enum',
  's3scanner',
] as const;

export type AllowlistedTool = (typeof ALLOWLISTED_TOOLS)[number];

export const ALLOWLISTED_INSTALL_TARGETS = [
  'base-packages',
  'go-toolchain',
  'uv',
  ...ALLOWLISTED_TOOLS,
] as const;

export type AgentInstallTarget = (typeof ALLOWLISTED_INSTALL_TARGETS)[number];

export const RELAY_MESSAGE_TYPES = [
  'hello',
  'challenge',
  'auth',
  'auth_ok',
  'job',
  'job_ack',
  'progress',
  'log',
  'result',
  'cancel',
  'ping',
  'pong',
  'error',
] as const;

export type RelayMessageType = (typeof RELAY_MESSAGE_TYPES)[number];

const DOMAIN_RE = /^(?:\*\.)?[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$/;
const SAFE_FLAG_VALUE_RE = /^[a-zA-Z0-9._:/,@=+-]{1,256}$/;

export const ToolRunArgsSchema = z.object({
  targets: z.array(z.string().min(1).max(255)).max(5000).default([]),
  args: z.array(z.string().min(1).max(256).regex(SAFE_FLAG_VALUE_RE, 'Unsafe argument token')).max(64).default([]),
  stdinLines: z.array(z.string().max(1024)).max(10000).optional(),
  timeoutSec: z.number().int().min(10).max(3600).default(300),
  maxOutputBytes: z.number().int().min(1024).max(100 * 1024 * 1024).default(25 * 1024 * 1024),
  rateLimit: z.number().int().min(1).max(5000).optional(),
});

export const ToolInstallArgsSchema = z.object({
  target: z.enum(ALLOWLISTED_INSTALL_TARGETS),
  upgrade: z.boolean().optional().default(false),
  reinstall: z.boolean().optional().default(false),
  allowSystemHelper: z.boolean().optional().default(false),
  confirmUnmanaged: z.boolean().optional().default(false),
  cleanupLegacy: z.boolean().optional().default(false),
});

export const CancelJobArgsSchema = z.object({
  targetJobId: z.string().regex(/^[a-zA-Z0-9_-]{4,128}$/),
  force: z.boolean().optional().default(false),
});

export const FetchResultArgsSchema = z.object({
  targetJobId: z.string().regex(/^[a-zA-Z0-9_-]{4,128}$/),
  fromSeq: z.number().int().min(0).optional().default(0),
});

export const AgentUpdateArgsSchema = z.object({
  version: z.string().regex(/^v?[0-9]+\.[0-9]+\.[0-9]+(?:-[a-zA-Z0-9.-]+)?$/),
  checksumsUrl: z.string().url().startsWith('https://'),
});

export const AgentJobPayloadSchema = z.object({
  v: z.literal(RELAY_PROTOCOL_VERSION).optional(),
  jobId: z.string().regex(/^[a-zA-Z0-9_-]{6,128}$/),
  workspaceId: z.string().min(3).max(128).optional(),
  serverId: z.string().regex(/^[a-zA-Z0-9_-]{4,128}$/),
  workspaceKeyId: z.string().min(8).max(128),
  type: z.enum(ALLOWLISTED_JOB_TYPES),
  tool: z.enum(ALLOWLISTED_TOOLS).nullable().optional(),
  args: z.record(z.string(), z.unknown()).default({}),
  runId: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/).nullable().optional(),
  nonce: z.string().min(16).max(128),
  issuedAt: z.string().datetime(),
  expiresAt: z.string().datetime(),
});

export type AgentJobPayload = z.infer<typeof AgentJobPayloadSchema>;

export const ScheduleGrantPayloadSchema = z.object({
  grantId: z.string().regex(/^[a-zA-Z0-9_-]{6,128}$/),
  workspaceId: z.string().min(3).max(128),
  workspaceKeyId: z.string().min(8).max(128),
  workflowId: z.string().min(3).max(128),
  workflowVersionHash: z.string().regex(/^[a-fA-F0-9]{64}$/),
  serverId: z.string().regex(/^[a-zA-Z0-9_-]{4,128}$/),
  allowedJobTypes: z.array(z.enum(ALLOWLISTED_JOB_TYPES)).min(1).max(16),
  allowedTools: z.array(z.enum(ALLOWLISTED_TOOLS)).max(16),
  cron: z.string().min(5).max(100),
  maxRuns: z.number().int().min(1).max(10000),
  issuedAt: z.string().datetime(),
  expiresAt: z.string().datetime(),
});

export type ScheduleGrantPayload = z.infer<typeof ScheduleGrantPayloadSchema>;

export const SignedScheduleGrantSchema = z.object({
  payload: ScheduleGrantPayloadSchema,
  signature: z.string().min(32).max(512),
  alg: z.literal('ES256').default('ES256'),
  runsUsed: z.number().int().min(0).optional(),
  revokedAt: z.string().nullable().optional(),
});

export interface SignedScheduleGrant {
  payload: ScheduleGrantPayload;
  signature: string; // base64url ECDSA P-256 SHA-256 signature over canonical JSON
  alg: 'ES256';
  runsUsed?: number;
  revokedAt?: string | null;
}

export const SignedAgentJobSchema = z.object({
  payload: AgentJobPayloadSchema,
  signature: z.string().min(32).max(512),
  alg: z.literal('ES256').default('ES256'),
  scheduleGrant: SignedScheduleGrantSchema.optional(),
});

export interface SignedAgentJob {
  payload: AgentJobPayload;
  signature: string; // base64url ECDSA P-256 SHA-256 signature over canonical JSON
  alg: 'ES256';
  scheduleGrant?: SignedScheduleGrant;
}

export const RelayEnvelopeSchema = z.object({
  v: z.literal(RELAY_PROTOCOL_VERSION),
  type: z.enum(RELAY_MESSAGE_TYPES),
  id: z.string().min(1).max(128),
  serverId: z.string().max(128).default(''),
  seq: z.number().int().min(0).default(0),
  ts: z.string().min(1).max(64),
  payload: z.unknown(),
});

export type RelayEnvelope<T = unknown> = {
  v: typeof RELAY_PROTOCOL_VERSION;
  type: RelayMessageType;
  id: string;
  serverId: string;
  seq: number;
  ts: string;
  payload: T;
};

export interface AgentSystemFacts {
  os: string;
  distro: string;
  version: string;
  arch: string;
  kernel: string;
  hostname: string;
  initSystem: string;
  agentVersion: string;
  runAsUser: string;
  mode: 'recon-only' | 'allow-installs';
}

export const AgentSystemFactsSchema = z.object({
  os: z.string().min(1).max(64),
  distro: z.string().max(128).default('unknown'),
  version: z.string().max(128).default('unknown'),
  arch: z.string().min(1).max(32),
  kernel: z.string().max(128).default('unknown'),
  hostname: z.string().min(1).max(255),
  initSystem: z.string().max(64).default('unknown'),
  agentVersion: z.string().min(1).max(64),
  runAsUser: z.string().min(1).max(64),
  mode: z.enum(['recon-only', 'allow-installs']).default('recon-only'),
});

/**
 * Deterministic canonical JSON serialization (keys sorted recursively, no whitespace).
 * Matches the Go agent's canonical serializer byte-for-byte.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(',')}}`;
}

const DISALLOWED_SHELL_META = /[;&|`$<>()\n\r\\]/;

/**
 * Strict allowlist validation for structured agent jobs.
 * Runs in both backend and Go agent (defense in depth).
 */
export function validateAgentJobArgs(job: AgentJobPayload): { ok: true } | { ok: false; reason: string } {
  const issuedMs = Date.parse(job.issuedAt);
  const expiresMs = Date.parse(job.expiresAt);
  if (!Number.isFinite(issuedMs) || !Number.isFinite(expiresMs)) {
    return { ok: false, reason: 'Invalid issuedAt or expiresAt timestamp' };
  }
  if (expiresMs <= issuedMs) {
    return { ok: false, reason: 'Job expiresAt must be after issuedAt' };
  }
  if (expiresMs - issuedMs > MAX_JOB_TTL_MS) {
    return { ok: false, reason: 'Job expiry exceeds maximum allowed TTL (10 minutes)' };
  }

  switch (job.type) {
    case 'health':
    case 'system_info':
    case 'tool_probe':
    case 'fetch_artifact':
    case 'nuclei_templates_update':
      return { ok: true };

    case 'tool_install':
    case 'tool_update':
    case 'tool_uninstall':
    case 'tool_repair': {
      const parsed = ToolInstallArgsSchema.safeParse(job.args);
      if (!parsed.success) {
        return { ok: false, reason: `Invalid ${job.type} args: ${parsed.error.issues[0]?.message}` };
      }
      return { ok: true };
    }

    case 'cancel': {
      const parsed = CancelJobArgsSchema.safeParse(job.args);
      if (!parsed.success) {
        return { ok: false, reason: `Invalid cancel args: ${parsed.error.issues[0]?.message}` };
      }
      return { ok: true };
    }

    case 'fetch_result': {
      const parsed = FetchResultArgsSchema.safeParse(job.args);
      if (!parsed.success) {
        return { ok: false, reason: `Invalid fetch_result args: ${parsed.error.issues[0]?.message}` };
      }
      return { ok: true };
    }

    case 'agent_update': {
      const parsed = AgentUpdateArgsSchema.safeParse(job.args);
      if (!parsed.success) {
        return { ok: false, reason: `Invalid agent_update args: ${parsed.error.issues[0]?.message}` };
      }
      return { ok: true };
    }

    case 'tool_run': {
      if (!job.tool || !ALLOWLISTED_TOOLS.includes(job.tool)) {
        return { ok: false, reason: `Tool "${String(job.tool)}" is not in the ReconFlow allowlist` };
      }
      const parsed = ToolRunArgsSchema.safeParse(job.args);
      if (!parsed.success) {
        return { ok: false, reason: `Invalid tool_run args: ${parsed.error.issues[0]?.message}` };
      }
      // Reject any shell metacharacters in args or targets
      for (const arg of parsed.data.args) {
        if (DISALLOWED_SHELL_META.test(arg)) {
          return { ok: false, reason: `Shell metacharacter rejected in argument: ${arg}` };
        }
      }
      for (const t of parsed.data.targets) {
        if (DISALLOWED_SHELL_META.test(t)) {
          return { ok: false, reason: `Unsafe character in target: ${t}` };
        }
        const hostOnly = t.replace(/^https?:\/\//i, '').split('/')[0]?.split(':')[0] ?? '';
        if (hostOnly && !DOMAIN_RE.test(hostOnly) && !/^[0-9.]+(?:\/[0-9]{1,2})?$/.test(hostOnly)) {
          return { ok: false, reason: `Target "${t}" failed strict domain/IP syntax validation` };
        }
      }
      // Nuclei safety guardrail: block intrusive/dos/fuzz template tags
      if (job.tool === 'nuclei') {
        const joined = parsed.data.args.join(' ').toLowerCase();
        if (/\b(dos|fuzz|intrusive|bruteforce)\b/.test(joined) && !joined.includes('-etags')) {
          return { ok: false, reason: 'Intrusive/DoS nuclei tags are forbidden by ReconFlow policy' };
        }
      }
      return { ok: true };
    }

    default:
      return { ok: false, reason: `Unsupported agent job type "${String((job as { type?: unknown }).type)}"` };
  }
}

/**
 * Checks whether a job is permitted under a signed schedule grant.
 */
export function validateJobAgainstScheduleGrant(
  job: AgentJobPayload,
  grant: ScheduleGrantPayload,
  nowMs = Date.now(),
): { ok: true } | { ok: false; reason: string } {
  if (grant.serverId !== job.serverId) {
    return { ok: false, reason: 'Schedule grant serverId mismatch' };
  }
  if (grant.workspaceKeyId !== job.workspaceKeyId) {
    return { ok: false, reason: 'Schedule grant workspaceKeyId mismatch' };
  }
  const expiresMs = Date.parse(grant.expiresAt);
  if (!Number.isFinite(expiresMs) || nowMs > expiresMs) {
    return { ok: false, reason: 'Schedule grant has expired — renew it in Workflow Settings' };
  }
  if (!grant.allowedJobTypes.includes(job.type)) {
    return { ok: false, reason: `Job type "${job.type}" is not allowed by this schedule grant` };
  }
  if (job.type === 'tool_run' && job.tool && !grant.allowedTools.includes(job.tool)) {
    return { ok: false, reason: `Tool "${job.tool}" is not allowed by this schedule grant` };
  }
  return { ok: true };
}
