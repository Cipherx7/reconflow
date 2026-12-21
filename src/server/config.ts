/**
 * ReconFlow Startup Configuration (Zod-validated, Single Mode).
 *
 * PostgreSQL (`DATABASE_URL`) is the primary database:
 *   - Whenever `DATABASE_URL` is provided, it is strictly validated at boot and PostgreSQL is used.
 *   - Set `REQUIRE_POSTGRES=true` (default in docker-compose.yml) to fail fast if `DATABASE_URL` is absent.
 *   - When `DATABASE_URL` is omitted and `REQUIRE_POSTGRES` is not set (e.g. single-container preview or
 *     local development), an embedded SQLite fallback store is used so startup never crashes.
 *
 * Security invariants enforced at boot:
 *   - PUBLIC_MODE=true unconditionally disables backend-initiated SSH (ALLOW_BACKEND_SSH=false).
 *   - PUBLIC_MODE=true in NODE_ENV=production refuses to start unless HTTPS is configured.
 *   - AUTH_MODE=none on a non-loopback BIND_HOST emits a prominent startup warning and UI banner flag.
 */

import { z } from 'zod';
import { LATEST_AGENT_VERSION, MIN_SUPPORTED_AGENT_VERSION } from '../../packages/core/agentProtocol';
import { isGitHubPlaceholderReleaseUrl } from '../shared/serverReachability';
import { validateDatabaseUrl, type PgSslMode } from './pg/pool';

const BoolEnvSchema = z
  .union([z.boolean(), z.string()])
  .optional()
  .transform((val) => {
    if (typeof val === 'boolean') return val;
    if (!val) return false;
    return ['1', 'true', 'yes', 'on'].includes(val.trim().toLowerCase());
  });

const RawConfigSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).optional().default('development'),
  PUBLIC_MODE: BoolEnvSchema,
  ALLOW_BACKEND_SSH: z.string().optional(),
  SSH_ALLOW_PRIVATE_RANGES: BoolEnvSchema,
  AUTH_MODE: z.enum(['none', 'password']).optional().default('none'),
  ADMIN_PASSWORD: z.string().optional().default(''),
  ADMIN_PASSWORD_HASH: z.string().optional().default(''),
  BIND_HOST: z.string().optional().default('0.0.0.0'),
  PORT: z.coerce.number().int().min(1).max(65535).optional().default(3000),
  APP_URL: z.string().optional().default('http://localhost:3000'),
  APP_NAME: z.string().min(1).max(64).optional().default('ReconFlow'),
  RELAY_PUBLIC_URL: z.string().optional().default(''),
  AGENT_RELEASE_BASE_URL: z
    .string()
    .optional()
    .default(''),
  AGENT_RELEASE_REPO: z.string().optional().default('reconflow/reconflow'),
  ENABLE_DIRECT_TRANSPORT: BoolEnvSchema,
  DATABASE_URL: z.string().optional().default(''),
  REQUIRE_POSTGRES: BoolEnvSchema,
  DATABASE_SSL: z.enum(['disable', 'prefer', 'require', 'no-verify']).optional().default('prefer'),
  DATABASE_POOL_MAX: z.coerce.number().int().min(2).max(100).optional().default(20),
  DATABASE_STATEMENT_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120000).optional().default(15000),
  RECONFLOW_DATA_DIR: z.string().optional().default(''),
  RECONFLOW_DB_PATH: z.string().optional().default(''),
  RECONFLOW_ALLOW_MOCK: BoolEnvSchema,
  ALLOWED_ORIGINS: z.string().optional().default(''),
  PRICING_URL: z.string().optional().default(''),
  TOOLBOX_ENABLED: BoolEnvSchema,
  TOOLBOX_IMAGE: z.string().optional().default('ghcr.io/reconflow/kali-toolbox:latest'),
  TOOLBOX_CPUS: z.string().optional().default('2'),
  TOOLBOX_MEMORY: z.string().optional().default('2g'),
  TOOLBOX_PIDS: z.coerce.number().int().min(32).max(4096).optional().default(256),
  TOOLBOX_ALLOW_RAW_SOCKETS: BoolEnvSchema,
  TOOLBOX_ALLOW_INTERNAL_TARGETS: BoolEnvSchema,
  TOOLBOX_BOOTSTRAP_DIR: z.string().optional().default('/bootstrap'),
  TOOLBOX_DATA_DIR: z.string().optional().default('/toolbox-data'),
});

export interface RuntimePublicConfig {
  appName: string;
  publicMode: boolean;
  authMode: 'none' | 'password';
  databaseEngine: 'postgresql' | 'sqlite';
  allowBackendSsh: boolean;
  defaultConnectionType: 'agent' | 'ssh';
  relayUrl: string;
  pricingUrl: string;
  agentReleaseRepo: string;
  agentReleaseBaseUrl: string;
  agentReleaseSource: 'self-hosted' | 'custom-mirror';
  agentBinariesBundled: boolean;
  minAgentVersion: string;
  latestAgentVersion: string;
  toolbox?: {
    enabled: boolean;
    image: string;
    allowRawSockets: boolean;
    allowInternalTargets: boolean;
  };
  features: {
    directTransport: boolean;
    unauthenticatedExposureWarning: boolean;
  };
}

export interface ServerAppConfig {
  nodeEnv: 'development' | 'production' | 'test';
  publicMode: boolean;
  allowBackendSsh: boolean;
  sshAllowPrivateRanges: boolean;
  authMode: 'none' | 'password';
  adminPassword: string;
  adminPasswordHash: string;
  bindHost: string;
  port: number;
  appUrl: string;
  pricingUrl: string;
  appName: string;
  relayPublicUrl: string;
  agentReleaseBaseUrl: string;
  agentReleaseRepo: string;
  enableDirectTransport: boolean;
  databaseUrl: string;
  databaseEngine: 'postgresql' | 'sqlite';
  databaseSsl: PgSslMode;
  databasePoolMax: number;
  databaseStatementTimeoutMs: number;
  allowMockTransport: boolean;
  allowedOrigins: string[];
  unauthenticatedExposureWarning: boolean;
  toolboxEnabled: boolean;
  toolboxImage: string;
  toolboxCpus: string;
  toolboxMemory: string;
  toolboxPids: number;
  toolboxAllowRawSockets: boolean;
  toolboxAllowInternalTargets: boolean;
  toolboxBootstrapDir: string;
  toolboxDataDir: string;
}

export function isLoopbackBindHost(host: string): boolean {
  const normalized = host.trim().toLowerCase();
  return normalized === '127.0.0.1' || normalized === 'localhost' || normalized === '::1';
}

export function deriveRelayUrl(appUrl: string, explicitRelayUrl?: string): string {
  const explicit = (explicitRelayUrl ?? '').trim().replace(/\/+$/, '');
  if (explicit) return explicit;
  const base = (appUrl || 'http://localhost:3000').trim().replace(/\/+$/, '');
  if (base.startsWith('https://')) return `wss://${base.slice('https://'.length)}/agent/connect`;
  if (base.startsWith('http://')) return `ws://${base.slice('http://'.length)}/agent/connect`;
  return `wss://${base}/agent/connect`;
}

export function loadAndValidateConfig(env: NodeJS.ProcessEnv = process.env): ServerAppConfig {
  const parsed = RawConfigSchema.safeParse(env);
  if (!parsed.success) {
    const details = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`[ReconFlow] Invalid startup configuration:\n${details}`);
  }
  const raw = parsed.data;

  // Hard refusal: Kali toolbox is strictly self-host only (never allowed in PUBLIC_MODE=true).
  if (raw.PUBLIC_MODE && raw.TOOLBOX_ENABLED) {
    throw new Error(
      '[ReconFlow] Refusing to start: TOOLBOX_ENABLED=true is forbidden when PUBLIC_MODE=true. The optional Kali toolbox container is strictly self-host only.',
    );
  }

  // Validate PostgreSQL DATABASE_URL:
  // - Always validated when supplied
  // - Strictly required when REQUIRE_POSTGRES=true (set in docker-compose.yml)
  // - Falls back to embedded SQLite otherwise so single-container deployments boot cleanly
  const trimmedDbUrl = raw.DATABASE_URL.trim();
  if (raw.REQUIRE_POSTGRES && !trimmedDbUrl) {
    throw new Error(
      '[ReconFlow] DATABASE_URL is required when REQUIRE_POSTGRES=true. Set DATABASE_URL=postgres://user:pass@host:5432/reconflow.',
    );
  }
  if (trimmedDbUrl) {
    validateDatabaseUrl(trimmedDbUrl);
  }

  // PUBLIC_MODE=true unconditionally disables backend-initiated SSH connections
  const requestedSsh =
    raw.ALLOW_BACKEND_SSH !== undefined
      ? ['1', 'true', 'yes', 'on'].includes(raw.ALLOW_BACKEND_SSH.trim().toLowerCase())
      : !raw.PUBLIC_MODE;
  const allowBackendSsh = raw.PUBLIC_MODE ? false : requestedSsh;

  // Enforce HTTPS in production public mode
  if (raw.PUBLIC_MODE && raw.NODE_ENV === 'production') {
    const appIsHttps = raw.APP_URL.trim().toLowerCase().startsWith('https://');
    const relayIsSecure =
      !raw.RELAY_PUBLIC_URL.trim() ||
      raw.RELAY_PUBLIC_URL.trim().toLowerCase().startsWith('wss://') ||
      raw.RELAY_PUBLIC_URL.trim().toLowerCase().startsWith('https://');
    if (!appIsHttps || !relayIsSecure) {
      throw new Error(
        '[ReconFlow] PUBLIC_MODE=true in production requires HTTPS: set APP_URL=https://... (and RELAY_PUBLIC_URL=wss://... if overridden).',
      );
    }
  }

  // Validate AUTH_MODE=password
  if (raw.AUTH_MODE === 'password' && !raw.ADMIN_PASSWORD.trim() && !raw.ADMIN_PASSWORD_HASH.trim()) {
    throw new Error(
      '[ReconFlow] AUTH_MODE=password requires ADMIN_PASSWORD (or pre-hashed ADMIN_PASSWORD_HASH) in environment.',
    );
  }

  const allowedOrigins = raw.ALLOWED_ORIGINS.split(',')
    .map((o) => o.trim().replace(/\/+$/, ''))
    .filter(Boolean);

  const isNonLoopback = !isLoopbackBindHost(raw.BIND_HOST);
  const unauthenticatedExposureWarning =
    !raw.PUBLIC_MODE &&
    raw.AUTH_MODE === 'none' &&
    isNonLoopback &&
    raw.NODE_ENV === 'production';

  return {
    nodeEnv: raw.NODE_ENV,
    publicMode: raw.PUBLIC_MODE,
    allowBackendSsh,
    sshAllowPrivateRanges: raw.SSH_ALLOW_PRIVATE_RANGES,
    authMode: raw.AUTH_MODE,
    adminPassword: raw.ADMIN_PASSWORD,
    adminPasswordHash: raw.ADMIN_PASSWORD_HASH,
    bindHost: raw.BIND_HOST,
    port: raw.PORT,
    appUrl: raw.APP_URL.trim().replace(/\/+$/, ''),
    pricingUrl: raw.PRICING_URL.trim().replace(/\/+$/, '') || 'https://reconflow.io/pricing',
    appName: raw.APP_NAME,
    relayPublicUrl: deriveRelayUrl(raw.APP_URL, raw.RELAY_PUBLIC_URL),
    agentReleaseBaseUrl: raw.AGENT_RELEASE_BASE_URL.replace(/\/+$/, ''),
    agentReleaseRepo: raw.AGENT_RELEASE_REPO,
    enableDirectTransport: raw.ENABLE_DIRECT_TRANSPORT,
    databaseUrl: trimmedDbUrl,
    databaseEngine: trimmedDbUrl ? 'postgresql' : 'sqlite',
    databaseSsl: raw.DATABASE_SSL,
    databasePoolMax: raw.DATABASE_POOL_MAX,
    databaseStatementTimeoutMs: raw.DATABASE_STATEMENT_TIMEOUT_MS,
    allowMockTransport: raw.RECONFLOW_ALLOW_MOCK || raw.NODE_ENV === 'test',
    allowedOrigins,
    unauthenticatedExposureWarning,
    toolboxEnabled: raw.PUBLIC_MODE ? false : raw.TOOLBOX_ENABLED,
    toolboxImage: raw.TOOLBOX_IMAGE.trim() || 'ghcr.io/reconflow/kali-toolbox:latest',
    toolboxCpus: raw.TOOLBOX_CPUS.trim() || '2',
    toolboxMemory: raw.TOOLBOX_MEMORY.trim() || '2g',
    toolboxPids: raw.TOOLBOX_PIDS,
    toolboxAllowRawSockets: raw.TOOLBOX_ALLOW_RAW_SOCKETS,
    toolboxAllowInternalTargets: raw.TOOLBOX_ALLOW_INTERNAL_TARGETS,
    toolboxBootstrapDir: raw.TOOLBOX_BOOTSTRAP_DIR.trim() || '/bootstrap',
    toolboxDataDir: raw.TOOLBOX_DATA_DIR.trim() || '/toolbox-data',
  };
}

export function buildRuntimePublicConfig(
  cfg: ServerAppConfig,
  requestOrigin?: string,
  opts?: { agentBinariesBundled?: boolean },
): RuntimePublicConfig {
  const effectiveOrigin = requestOrigin?.trim().replace(/\/+$/, '') || cfg.appUrl;
  const relayUrl = cfg.relayPublicUrl.includes('localhost') && requestOrigin
    ? deriveRelayUrl(effectiveOrigin)
    : cfg.relayPublicUrl;

  const useSelfHostedReleases =
    !cfg.agentReleaseBaseUrl || isGitHubPlaceholderReleaseUrl(cfg.agentReleaseBaseUrl);
  const agentReleaseBaseUrl = useSelfHostedReleases
    ? `${effectiveOrigin}/downloads/agent`
    : cfg.agentReleaseBaseUrl;

  return {
    appName: cfg.appName,
    publicMode: cfg.publicMode,
    authMode: cfg.authMode,
    databaseEngine: cfg.databaseEngine,
    allowBackendSsh: cfg.allowBackendSsh,
    defaultConnectionType: 'agent',
    relayUrl,
    pricingUrl: cfg.pricingUrl,
    agentReleaseRepo: cfg.agentReleaseRepo,
    agentReleaseBaseUrl,
    agentReleaseSource: useSelfHostedReleases ? 'self-hosted' : 'custom-mirror',
    agentBinariesBundled: opts?.agentBinariesBundled ?? false,
    minAgentVersion: MIN_SUPPORTED_AGENT_VERSION,
    latestAgentVersion: LATEST_AGENT_VERSION,
    ...(cfg.publicMode
      ? {}
      : {
          toolbox: {
            enabled: cfg.toolboxEnabled,
            image: cfg.toolboxImage,
            allowRawSockets: cfg.toolboxAllowRawSockets,
            allowInternalTargets: cfg.toolboxAllowInternalTargets,
          },
        }),
    features: {
      directTransport: cfg.enableDirectTransport,
      unauthenticatedExposureWarning: cfg.unauthenticatedExposureWarning,
    },
  };
}
