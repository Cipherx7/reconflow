import express from 'express';
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import { z } from 'zod';
import crypto from 'node:crypto';
import {
  AuthLoginSchema,
  AuthRegisterSchema,
  CreateServerSchema,
  CreateWorkflowSchema,
  EphemeralApiKeysSchema,
  ReplaceServerSecretSchema,
  UpdateServerSchema,
  WorkflowGraphSchema,
  WorkflowSettingsSchema,
} from './src/shared/schemas';
import { parseAndPreviewWorkflowImport } from './src/shared/envelope';
import { CORE_TOOL_BINARIES, TOOL_SPECS } from './src/shared/nodes';
import { buildTemplates } from './src/shared/templates';
import { validateScheduleExpression } from './src/shared/cron';
import { buildAgentInstallCommands, isGitHubPlaceholderReleaseUrl } from './src/shared/serverReachability';
import { RunsQueryInputSchema } from './src/shared/runsQuery';
import {
  formatSafeChatReply,
  isTelegramChatAllowed,
  maskTriggerSourceId,
  parseTelegramCommand,
  safeTimingEqualHex,
  verifyWebhookRequest,
} from './packages/nodes/triggerSecurity';
import type { ServerInstallLogEntry } from './src/shared/types';
import { runJsInNodeSandbox } from './src/server/jsSandboxNode';
import {
  csrfProtection,
  createRateLimiter,
  hashPassword,
  resolveWorkspaceAuth,
  verifyPassword,
  type AuthenticatedRequest,
} from './src/server/auth';
import { db, isMockTransportAllowed, RevisionConflictError, type StoredServerSecrets } from './src/server/db';
import { mountOpenCoreRoutes } from './src/server/openCoreRoutes';
import {
  attachRealtimeHub,
  buildWorkflowSummary,
  buildWorkspaceSnapshot,
  emitWorkspaceSnapshot,
  emitWorkspaceWorkflowUpdate,
  getWorkspacePendingSignRequests,
  pauseRun,
  recordWorkspaceActivity,
  recoverRunningRuns,
  resumeRun,
  retryFromFailedNode,
  startWorkflowRun,
  stopActiveRunsForWorkflow,
  stopRun,
  submitSignedRunJob,
  subscribeRun,
  subscribeWorkspace,
} from './src/server/engine';
import { sanitizeToolsRecord } from './src/shared/toolVersion';
import { getNextCronDate } from './src/shared/cron';
import { quickCheckServersOnline } from './src/server/serverStatusCheck';
import { startScheduler, stopScheduler } from './src/server/scheduler';
import {
  checkAllServerTools,
  ensureToolInstalled,
  generateManualSetupScript,
  getConnectionReport,
  getOnboardingSession,
  getPreflightReport,
  repairServerTools,
  runConnectionProbe,
  runPreflightCheck,
  runServerOnboarding,
  skipFailedOnboardingStep,
  submitOnboardingSudoPassword,
  subscribeOnboarding,
  uninstallServerTool,
} from './src/server/onboarding';
import type { SelectableToolInfo } from './src/shared/onboardingLogic';
import { createTransport } from './src/server/transport';
import { buildRuntimePublicConfig, loadAndValidateConfig } from './src/server/config';
import {
  collectToolboxDataArchiveJson,
  getToolboxStatus,
  syncToolboxBootstrap,
  wipeToolboxDataDirectory,
} from './src/server/toolbox';
import { AdminPasswordGate } from './src/server/adminPasswordGate';
import { agentRelay, verifyEcdsaP256Signature } from './src/server/agentRelay';
import {
  canonicalJson,
  LATEST_AGENT_VERSION,
  MIN_SUPPORTED_AGENT_VERSION,
  SignedAgentJobSchema,
  SignedScheduleGrantSchema,
} from './packages/core/agentProtocol';
import {
  closePgPool,
  createPgPool,
  createPostgresProvider,
  pingPgPool,
  resolvePgSslConfig,
  runPgMigrations,
} from './packages/provider-postgres/index';
import type pg from 'pg';
import { formatPgStartupErrorHint } from './src/server/pg/pool';
import type { PostgresRealtimeHub } from './src/server/pg/realtime';

const appConfig = loadAndValidateConfig();
const PORT = appConfig.port;
const IS_PROD = appConfig.nodeEnv === 'production';

function getRequestOrigin(req: express.Request): string {
  const protoHeader = typeof req.headers['x-forwarded-proto'] === 'string'
    ? req.headers['x-forwarded-proto'].split(',')[0]?.trim()
    : req.protocol;
  const hostHeader = typeof req.headers['x-forwarded-host'] === 'string'
    ? req.headers['x-forwarded-host'].split(',')[0]?.trim()
    : req.headers.host;
  if (hostHeader) {
    return `${protoHeader || 'http'}://${hostHeader}`;
  }
  return appConfig.appUrl;
}

const AGENT_RELEASES_DIR = path.resolve(process.cwd(), 'dist', 'agent-releases');
const ALLOWED_AGENT_ASSET_NAMES = new Set([
  'SHA256SUMS',
  'reconflow-agent_linux_amd64',
  'reconflow-agent_linux_arm64',
]);

function hasBundledAgentBinaries(): boolean {
  const tagDir = path.join(AGENT_RELEASES_DIR, `agent-v${LATEST_AGENT_VERSION}`);
  return (
    fs.existsSync(path.join(tagDir, 'SHA256SUMS')) &&
    (fs.existsSync(path.join(tagDir, 'reconflow-agent_linux_amd64')) ||
      fs.existsSync(path.join(tagDir, 'reconflow-agent_linux_arm64')))
  );
}

function buildAgentCommands(
  origin: string,
  enrollToken: string,
  trustFingerprint: string | null,
  mode: 'recon-only' | 'allow-installs',
) {
  const useSelfHostedReleases =
    !appConfig.agentReleaseBaseUrl || isGitHubPlaceholderReleaseUrl(appConfig.agentReleaseBaseUrl);
  const built = buildAgentInstallCommands({
    serverUrl: origin,
    enrollToken,
    trustFingerprint,
    mode,
    releaseBaseUrl: useSelfHostedReleases ? 'self-hosted' : appConfig.agentReleaseBaseUrl,
    agentVersion: LATEST_AGENT_VERSION,
  });
  return {
    ...built,
    agentBinariesBundled: hasBundledAgentBinaries(),
  };
}

async function bootstrap() {
  if (appConfig.unauthenticatedExposureWarning) {
    console.warn(
      '\n========================================================================\n' +
      '  [ReconFlow SECURITY WARNING]\n' +
      `  AUTH_MODE=none on non-loopback BIND_HOST=${appConfig.bindHost} in production!\n` +
      '  Anyone who can reach this port can access ReconFlow.\n' +
      '  Fix: set AUTH_MODE=password and ADMIN_PASSWORD, or bind 127.0.0.1.\n' +
      '========================================================================\n',
    );
  }

  // Initialize PostgreSQL connection pool, advisory-locked migrations, and LISTEN/NOTIFY hub
  let pgPool: pg.Pool | null = null;
  let pgRealtimeHub: PostgresRealtimeHub | null = null;
  if (appConfig.databaseUrl) {
    pgPool = createPgPool({
      databaseUrl: appConfig.databaseUrl,
      sslMode: appConfig.databaseSsl,
      maxConnections: appConfig.databasePoolMax,
      statementTimeoutMs: appConfig.databaseStatementTimeoutMs,
    });
    const migResult = await runPgMigrations(pgPool);
    console.log(
      `[ReconFlow] PostgreSQL ready (applied=${migResult.applied.length}, skipped=${migResult.skipped.length})`,
    );
    const pgProvider = createPostgresProvider({
      pool: pgPool,
      ownsPool: false,
      realtimeOptions: {
        databaseUrl: appConfig.databaseUrl,
        ssl: resolvePgSslConfig(appConfig.databaseUrl, appConfig.databaseSsl),
      },
    });
    pgRealtimeHub = pgProvider.realtimeHub;
    await pgRealtimeHub.start();
    attachRealtimeHub(pgRealtimeHub);
  } else {
    console.warn(
      '[ReconFlow] DATABASE_URL not set; using embedded SQLite fallback store. Set DATABASE_URL=postgres://... for PostgreSQL.',
    );
  }

  // Recover any detached runs left active before a restart, then start the cron scheduler
  void recoverRunningRuns().catch((err) => console.error('[ReconFlow] recovery error:', err));
  startScheduler(30_000);
  if (!appConfig.publicMode && appConfig.toolboxEnabled) {
    const sync = syncToolboxBootstrap(appConfig);
    console.log(
      `[ReconFlow] Kali toolbox bootstrap ${sync.ready ? 'ready' : `pending (${sync.reason ?? 'waiting'})`}`,
    );
  }

  const app = express();
  app.set('trust proxy', 1);
  const adminGate = new AdminPasswordGate(appConfig);

  // Security headers (strict self-hosted CSP — zero third-party Google or CDN origins)
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    if (IS_PROD) {
      res.setHeader(
        'Content-Security-Policy',
        [
          "default-src 'self'",
          "script-src 'self' 'unsafe-inline' 'unsafe-eval'",
          "style-src 'self' 'unsafe-inline'",
          "font-src 'self' data:",
          "img-src 'self' data: blob:",
          "connect-src 'self' ws: wss:",
          "worker-src 'self' blob:",
          "object-src 'none'",
          "base-uri 'self'",
          "form-action 'self'",
        ].join('; '),
      );
      if (appConfig.appUrl.startsWith('https://')) {
        res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
      }
    }
    next();
  });

  // CORS allowlist for split frontend/backend deployments
  const allowedOrigins = Array.from(new Set(appConfig.allowedOrigins));
  app.use((req, res, next) => {
    const origin = typeof req.headers.origin === 'string' ? req.headers.origin.replace(/\/+$/, '') : '';
    if (origin && (allowedOrigins.includes('*') || allowedOrigins.includes(origin))) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Content-Type,Authorization,If-Match,X-Requested-With,X-ReconFlow-Workspace,X-ReconFlow-Tab-Id,X-ReconFlow-Admin-Token',
      );
      res.setHeader('Access-Control-Max-Age', '86400');
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  interface RawBodyRequest extends express.Request {
    rawBody?: string;
  }

  app.use(
    express.json({
      limit: '1mb',
      verify: (req, _res, buf) => {
        (req as RawBodyRequest).rawBody = buf.toString('utf8');
      },
    }),
  );

  const apiLimiter = createRateLimiter(360, 60_000);
  const authLimiter = createRateLimiter(30, 60_000);
  const agentEnrollLimiter = createRateLimiter(20, 60_000);

  const EphemeralSecretSchema = z.object({
    secret: z.string().max(65536).default(''),
    passphrase: z.string().max(4096).default(''),
    providerConfigYaml: z.string().max(65536).default(''),
  });
  const EphemeralSecretMapSchema = z.record(z.string(), EphemeralSecretSchema);

  // ---- Health (/healthz + /api/health with live database ping) & Runtime Public Config (/config.json) ----
  const healthHandler: express.RequestHandler = async (_req, res) => {
    const storage = db.getStorageDiagnostics();
    let dbHealth: { ok: boolean; engine: 'postgresql' | 'sqlite'; latencyMs: number; error?: string };

    if (pgPool) {
      dbHealth = await pingPgPool(pgPool);
    } else {
      const start = Date.now();
      try {
        db.getRawDatabase().prepare('SELECT 1').get();
        dbHealth = { ok: true, engine: 'sqlite', latencyMs: Date.now() - start };
      } catch (err) {
        dbHealth = {
          ok: false,
          engine: 'sqlite',
          latencyMs: Date.now() - start,
          error: err instanceof Error ? err.message : 'Database ping failed',
        };
      }
    }

    const status = dbHealth.ok ? 200 : 503;
    res.status(status).json({
      ok: dbHealth.ok,
      service: 'reconflow',
      publicMode: appConfig.publicMode,
      deploymentMode: storage.deploymentMode,
      database: dbHealth,
      storage: {
        engine: dbHealth.engine,
        persistent: pgPool ? true : storage.persistent,
        realtimeListenActive: pgRealtimeHub ? pgRealtimeHub.isListening() : false,
      },
      uptimeSec: Math.floor(process.uptime()),
      time: new Date().toISOString(),
    });
  };
  app.get('/healthz', healthHandler);
  app.get('/api/health', healthHandler);

  app.get('/config.json', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(
      buildRuntimePublicConfig(appConfig, getRequestOrigin(req), {
        agentBinariesBundled: hasBundledAgentBinaries(),
      }),
    );
  });

  // ---- POSIX Agent Install & Check Scripts ----
  const serveScript = (filename: string): express.RequestHandler => (_req, res) => {
    const scriptPath = path.resolve(process.cwd(), 'scripts', filename);
    if (!fs.existsSync(scriptPath)) {
      res.status(404).type('text/plain').send(`# Script ${filename} not found on server.\n`);
      return;
    }
    res.setHeader('Content-Type', 'text/x-shellscript; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.sendFile(scriptPath);
  };
  app.get('/install.sh', serveScript('install.sh'));
  app.get('/check.sh', serveScript('check.sh'));

  // ---- Self-Hosted Bundled Agent Binaries (/downloads/agent/agent-vX.Y.Z/<asset>) ----
  app.get('/downloads/agent/:tag/:asset', (req, res) => {
    const tag = String(req.params.tag || '').trim();
    const asset = String(req.params.asset || '').trim();
    if (!/^agent-v[0-9]+\.[0-9]+\.[0-9]+$/.test(tag) || !ALLOWED_AGENT_ASSET_NAMES.has(asset)) {
      res.status(400).type('text/plain').send('Invalid agent release tag or asset name.\n');
      return;
    }
    const resolved = path.resolve(AGENT_RELEASES_DIR, tag, asset);
    if (!resolved.startsWith(AGENT_RELEASES_DIR + path.sep)) {
      res.status(400).type('text/plain').send('Invalid asset path.\n');
      return;
    }
    if (!fs.existsSync(resolved)) {
      res
        .status(404)
        .type('text/plain')
        .send(
          `Self-hosted agent artifact ${tag}/${asset} is not bundled in this server build.\n` +
            `Run "docker compose up -d --build" (Docker builds both amd64 & arm64 binaries automatically) ` +
            `or run "sh scripts/build-agent.sh" on the host.\n`,
        );
      return;
    }
    res.setHeader('Cache-Control', 'public, max-age=300');
    if (asset === 'SHA256SUMS') {
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    } else {
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Content-Disposition', `attachment; filename="${asset}"`);
    }
    res.sendFile(resolved);
  });

  // ---- Single-Password Instance Gate (AUTH_MODE=password) ----
  app.get('/api/admin-auth/status', (req, res) => {
    res.json({
      required: adminGate.isEnabled(),
      unlocked: adminGate.isRequestUnlocked(req),
      authMode: appConfig.authMode,
      unauthenticatedExposureWarning: appConfig.unauthenticatedExposureWarning,
    });
  });

  app.post('/api/admin-auth/login', authLimiter, csrfProtection, (req, res) => {
    const parsed = z.object({ password: z.string().min(1).max(256) }).safeParse(req.body);
    if (!parsed.success || !adminGate.verify(parsed.data.password)) {
      res.status(401).json({ error: 'Incorrect administrator password.' });
      return;
    }
    const token = adminGate.issueSession(res, req);
    res.json({ ok: true, unlocked: true, token });
  });

  app.post('/api/admin-auth/logout', csrfProtection, (_req, res) => {
    adminGate.clearSession(res);
    res.json({ ok: true });
  });

  // ---- Public Agent Enrollment & Preflight Endpoints (token-authenticated, no workspace recovery key) ----
  app.get('/api/agent/workspace-key/:workspaceId', agentEnrollLimiter, (req, res) => {
    const wsId = String(req.params.workspaceId || '').trim();
    const keyInfo = db.getWorkspaceSigningKey(wsId);
    if (!keyInfo) {
      res.status(404).json({ error: 'Workspace signing key not initialized.' });
      return;
    }
    res.json({
      workspaceId: wsId,
      publicKeyPem: keyInfo.publicKeyPem,
      fingerprint: keyInfo.fingerprint,
    });
  });

  app.post('/api/agent/preflight', agentEnrollLimiter, (req, res) => {
    const parsed = z
      .object({
        token: z.string().min(16).max(256),
        os: z.string().max(128).default('unknown'),
        distro: z.string().max(128).default('unknown'),
        arch: z.string().max(64).default('unknown'),
        initSystem: z.string().max(64).default('unknown'),
        diskFreeMb: z.number().nonnegative().default(0),
        ramTotalMb: z.number().nonnegative().default(0),
        outboundHttpsOk: z.boolean().default(false),
        outboundWssOk: z.boolean().default(false),
        hasSudo: z.boolean().default(false),
        isRoot: z.boolean().default(false),
        inContainer: z.boolean().default(false),
        isWsl: z.boolean().default(false),
        blockers: z.array(z.string().max(240)).max(20).default([]),
        warnings: z.array(z.string().max(240)).max(20).default([]),
      })
      .safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid preflight report payload' });
      return;
    }
    const found = db.findServerByEnrollToken(parsed.data.token);
    if (!found || found.expired || found.alreadyUsed) {
      res.status(401).json({ error: 'Enrollment token is invalid, expired, or already used.' });
      return;
    }
    const report = {
      checkedAt: new Date().toISOString(),
      os: parsed.data.os,
      distro: parsed.data.distro,
      arch: parsed.data.arch,
      initSystem: parsed.data.initSystem,
      diskFreeMb: parsed.data.diskFreeMb,
      ramTotalMb: parsed.data.ramTotalMb,
      outboundHttpsOk: parsed.data.outboundHttpsOk,
      outboundWssOk: parsed.data.outboundWssOk,
      hasSudo: parsed.data.hasSudo,
      isRoot: parsed.data.isRoot,
      inContainer: parsed.data.inContainer,
      isWsl: parsed.data.isWsl,
      blockers: parsed.data.blockers,
      warnings: parsed.data.warnings,
    };
    db.saveAgentPreflightReport(found.server.id, report);
    res.json({ ok: true, serverId: found.server.id, report });
  });

  app.post('/api/agent/enroll', agentEnrollLimiter, (req, res) => {
    const parsed = z
      .object({
        token: z.string().min(16).max(256),
        agentPublicKey: z.string().min(32).max(2048),
        osInfo: z.string().min(1).max(160),
        arch: z.string().min(1).max(64),
        hostname: z.string().min(1).max(128),
        initSystem: z.string().max(64).default('systemd'),
        agentVersion: z.string().min(1).max(64),
        runAsUser: z.string().min(1).max(64).default('reconflow-agent'),
        mode: z.enum(['recon-only', 'allow-installs']).default('recon-only'),
        packageManager: z.string().max(32).nullable().optional(),
      })
      .safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid enrollment payload' });
      return;
    }

    const found = db.findServerByEnrollToken(parsed.data.token);
    if (!found) {
      res.status(401).json({ error: 'Unknown enrollment token.' });
      return;
    }
    if (found.alreadyUsed) {
      res.status(409).json({ error: 'Enrollment token has already been used. Generate a fresh token in ReconFlow.' });
      return;
    }
    if (found.expired) {
      res.status(410).json({ error: 'Enrollment token has expired (15-minute limit). Generate a fresh token in ReconFlow.' });
      return;
    }

    const wsKey = db.getWorkspaceSigningKey(found.server.workspaceId);
    if (!wsKey) {
      res.status(412).json({
        error:
          'Workspace trust key is not initialized yet. Open this workspace in your browser and click "Initialize trust key" (HTTPS or an SSH tunnel to http://127.0.0.1:<port> is recommended for TLS transport security), then retry enrollment. Your enrollment token was not consumed.',
      });
      return;
    }

    const fp = `sha256:${crypto.createHash('sha256').update(parsed.data.agentPublicKey.trim(), 'utf8').digest('hex')}`;
    const updated = db.completeAgentEnrollment(found.server.id, {
      agentPublicKey: parsed.data.agentPublicKey.trim(),
      agentKeyFingerprint: fp,
      osInfo: parsed.data.osInfo,
      arch: parsed.data.arch,
      hostname: parsed.data.hostname,
      initSystem: parsed.data.initSystem,
      agentVersion: parsed.data.agentVersion,
      runAsUser: parsed.data.runAsUser,
      mode: parsed.data.mode,
      packageManager: parsed.data.packageManager ?? null,
    });
    if (!updated) {
      res.status(409).json({ error: 'Enrollment token already consumed.' });
      return;
    }

    const runtimeCfg = buildRuntimePublicConfig(appConfig, getRequestOrigin(req));
    db.appendAuditLog({
      workspaceId: updated.workspaceId,
      userId: 'agent-enroll',
      userEmail: `agent@${updated.agentHostname ?? updated.host}`,
      runId: null,
      nodeId: null,
      serverId: updated.id,
      serverName: updated.name,
      action: 'server.agent.enroll',
      commandRedacted: `enrolled agent ${updated.agentHostname} (${updated.osInfo} ${updated.arch}, mode=${updated.agentMode}, fp=${fp.slice(0, 20)}...)`,
    });

    res.status(200).json({
      serverId: updated.id,
      workspaceId: updated.workspaceId,
      relayUrl: runtimeCfg.relayUrl,
      minAgentVersion: MIN_SUPPORTED_AGENT_VERSION,
      latestAgentVersion: LATEST_AGENT_VERSION,
      workspaceSigningKey: { publicKeyPem: wsKey.publicKeyPem, fingerprint: wsKey.fingerprint },
    });
  });

  // Mount Open-Core API routes (plans, webhooks, entitlements, license, billing, orgs, engagements, approvals, explorer, vendor admin)
  mountOpenCoreRoutes(app, { resolveWorkspaceAuth, csrfProtection });

  // Enforce AUTH_MODE=password gate on all /api routes (except health, admin-auth, and public /api/agent/*)
  app.use('/api', adminGate.middleware);

  // ---- Anonymous Workspace Creation (no sign-in / no sign-up) ----
  app.post('/api/workspaces/anonymous', authLimiter, csrfProtection, (req, res) => {
    const parsed = z
      .object({
        workspaceId: z.string().regex(/^ws-[a-zA-Z0-9_-]{8,64}$/, 'Invalid workspace ID format'),
        authVerifier: z.string().min(32).max(256),
        name: z.string().min(1).max(80).optional(),
      })
      .safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid workspace creation payload' });
      return;
    }

    const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
    const createdLast24h = db.countWorkspaceCreationsByIpLast24h(clientIp);
    if (createdLast24h >= 20) {
      res.status(429).json({
        error: 'Workspace creation limit reached (20 anonymous workspaces per IP per 24 hours). Open an existing workspace with its recovery link.',
      });
      return;
    }

    if (db.workspaceExists(parsed.data.workspaceId)) {
      res.status(409).json({ error: 'Workspace ID already exists.' });
      return;
    }

    const recoveryKeyHash = hashPassword(parsed.data.authVerifier);
    const workspace = db.createAnonymousWorkspace({
      workspaceId: parsed.data.workspaceId,
      name: parsed.data.name,
      recoveryKeyHash,
      ip: clientIp,
    });
    res.status(201).json({ workspace });
  });

  // ---- Auth routes (email + password, Bearer token in memory) ----
  app.get('/api/auth/status', (req: AuthenticatedRequest, res) => {
    const authHeader = req.headers.authorization;
    let user = null;
    if (authHeader?.startsWith('Bearer ')) {
      const found = db.getUserBySessionToken(authHeader.slice(7).trim());
      if (found) {
        user = { id: found.id, email: found.email, workspaceId: found.workspaceId, role: found.role };
      }
    }
    const userCount = db.countUsers();
    const storage = db.getStorageDiagnostics();
    res.json({
      hasRegisteredUsers: userCount > 0,
      authenticated: Boolean(user) || userCount === 0,
      previewMode: !user && userCount === 0,
      deploymentMode: storage.deploymentMode,
      user: user ?? (userCount === 0 ? { id: 'usr-preview', email: 'researcher@reconflow.local', workspaceId: 'ws-default', role: 'owner' } : null),
    });
  });

  app.post('/api/auth/register', authLimiter, csrfProtection, (req, res) => {
    const parsed = AuthRegisterSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid registration payload' });
      return;
    }
    const existing = db.getUserByEmail(parsed.data.email);
    if (existing) {
      res.status(409).json({ error: 'An account with this email already exists.' });
      return;
    }
    const user = db.createUser(parsed.data.email, hashPassword(parsed.data.password));
    const session = db.createSession(user.id);
    db.appendAuditLog({
      workspaceId: user.workspaceId,
      userId: user.id,
      userEmail: user.email,
      runId: null,
      nodeId: null,
      serverId: null,
      serverName: null,
      action: 'auth.register',
      commandRedacted: `registered workspace ${user.workspaceId}`,
    });
    res.status(201).json({
      token: session.token,
      user: { id: user.id, email: user.email, workspaceId: user.workspaceId, role: user.role },
    });
  });

  app.post('/api/auth/login', authLimiter, csrfProtection, (req, res) => {
    const parsed = AuthLoginSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid login payload' });
      return;
    }
    const user = db.getUserByEmail(parsed.data.email);
    if (!user || !verifyPassword(parsed.data.password, user.passwordHash)) {
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }
    const session = db.createSession(user.id);
    res.json({
      token: session.token,
      user: { id: user.id, email: user.email, workspaceId: user.workspaceId, role: user.role },
    });
  });

  app.post('/api/auth/logout', csrfProtection, (req, res) => {
    const authHeader = req.headers.authorization;
    if (authHeader?.startsWith('Bearer ')) {
      db.deleteSession(authHeader.slice(7).trim());
    }
    res.json({ ok: true });
  });

  // ---- Public signed Trigger receivers (Webhook & Telegram — authenticated via HMAC/secret, NOT session cookies) ----
  const webhookNoncesByWorkflow = new Map<string, Map<string, number>>();
  const webhookRateBucketsByWorkflow = new Map<string, number[]>();

  function redactRequestHeaders(headers: express.Request['headers']): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [key, val] of Object.entries(headers)) {
      const lower = key.toLowerCase();
      if (
        lower.includes('secret') ||
        lower.includes('signature') ||
        lower.includes('authorization') ||
        lower.includes('cookie') ||
        lower.includes('token') ||
        lower.includes('key')
      ) {
        out[key] = '[REDACTED]';
      } else {
        out[key] = Array.isArray(val) ? val.join(', ') : String(val ?? '');
      }
    }
    return out;
  }

  app.post('/api/webhooks/:token', async (req: RawBodyRequest, res) => {
    const token = String(req.params.token ?? '').trim();
    const record = token ? db.getWorkflowWebhookByToken(token) : null;
    if (!record) {
      res.status(404).json({ error: 'Webhook endpoint not found' });
      return;
    }

    const workflow = db.getWorkflow(record.workspaceId, record.workflowId);
    if (!workflow) {
      res.status(404).json({ error: 'Target workflow no longer exists' });
      return;
    }

    const webhookNode = workflow.nodes.find((n) => n.data.type === 'trigger_webhook');
    const authMode = webhookNode?.data.config?.authMode === 'secret_header' ? 'secret_header' : 'hmac_sha256';
    const maxBodyKb = Number(webhookNode?.data.config?.maxBodyKb ?? 64);
    const rateLimitPerMin = Number(webhookNode?.data.config?.rateLimitPerMin ?? 10);
    const replayWindowSec = Number(webhookNode?.data.config?.replayWindowSec ?? 300);
    const allowPayloadTargets = Boolean(webhookNode?.data.config?.allowPayloadTargets);

    let nonces = webhookNoncesByWorkflow.get(record.workflowId);
    if (!nonces) {
      nonces = new Map<string, number>();
      webhookNoncesByWorkflow.set(record.workflowId, nonces);
    }
    let rateBucket = webhookRateBucketsByWorkflow.get(record.workflowId);
    if (!rateBucket) {
      rateBucket = [];
      webhookRateBucketsByWorkflow.set(record.workflowId, rateBucket);
    }

    const rawBody = req.rawBody ?? (typeof req.body === 'string' ? req.body : JSON.stringify(req.body ?? {}));
    const redactedHeaders = redactRequestHeaders(req.headers);
    const sourceIp = req.ip ?? req.socket.remoteAddress ?? null;

    const verified = verifyWebhookRequest({
      rawBody,
      headers: req.headers,
      secret: record.secret,
      authMode,
      maxBodyBytes: Math.max(1, maxBodyKb) * 1024,
      replayWindowSec: Math.max(30, replayWindowSec),
      seenNonces: nonces,
      rateBucket,
      rateLimitPerMin: Math.max(1, rateLimitPerMin),
    });

    if (!verified.ok) {
      db.appendWebhookRequestLog({
        workspaceId: record.workspaceId,
        workflowId: record.workflowId,
        statusCode: verified.statusCode,
        accepted: false,
        reason: verified.reason ?? 'Rejected',
        sourceIp,
        redactedHeaders,
        payloadBytes: Buffer.byteLength(rawBody, 'utf8'),
      });
      res.status(verified.statusCode).json({ error: verified.reason ?? 'Webhook request rejected' });
      return;
    }

    const payloadTargets = allowPayloadTargets ? (verified.targets ?? []) : [];
    const scopeInCount = (workflow.scope?.inScope ?? []).filter((s) => s.trim().length > 0).length;
    if (allowPayloadTargets && scopeInCount === 0) {
      db.appendWebhookRequestLog({
        workspaceId: record.workspaceId,
        workflowId: record.workflowId,
        statusCode: 400,
        accepted: false,
        reason: 'Workflow accepts webhook targets but has an empty in-scope allowlist',
        sourceIp,
        redactedHeaders,
        payloadBytes: Buffer.byteLength(rawBody, 'utf8'),
      });
      res.status(400).json({ error: 'Workflow Scope is empty; cannot accept trigger-supplied targets.' });
      return;
    }

    try {
      const run = await startWorkflowRun({
        workspaceId: record.workspaceId,
        userId: 'trigger:webhook',
        userEmail: 'webhook@reconflow.local',
        graph: workflow,
        trigger: 'webhook',
        triggerSourceId: `wh:${maskTriggerSourceId(record.token)}`,
        triggerPayloadTargets: payloadTargets,
      });
      db.appendWebhookRequestLog({
        workspaceId: record.workspaceId,
        workflowId: record.workflowId,
        statusCode: 202,
        accepted: true,
        reason: `Accepted (${payloadTargets.length} payload target(s))`,
        sourceIp,
        redactedHeaders,
        payloadBytes: Buffer.byteLength(rawBody, 'utf8'),
        runId: run.id,
      });
      res.status(202).json({ ok: true, runId: run.id, status: run.status });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to start workflow';
      db.appendWebhookRequestLog({
        workspaceId: record.workspaceId,
        workflowId: record.workflowId,
        statusCode: 400,
        accepted: false,
        reason: msg.slice(0, 240),
        sourceIp,
        redactedHeaders,
        payloadBytes: Buffer.byteLength(rawBody, 'utf8'),
      });
      res.status(400).json({ error: msg });
    }
  });

  app.post('/api/triggers/telegram/:token', async (req: RawBodyRequest, res) => {
    const token = String(req.params.token ?? '').trim();
    const record = token ? db.getWorkflowWebhookByToken(token) : null;
    if (!record) {
      res.status(404).json({ error: 'Telegram trigger endpoint not found' });
      return;
    }
    const secretHeader = String(req.headers['x-telegram-bot-api-secret-token'] ?? '').trim();
    if (!secretHeader || !safeTimingEqualHex(secretHeader, record.secret)) {
      res.status(401).json({ error: 'Invalid Telegram webhook secret token' });
      return;
    }
    const workflow = db.getWorkflow(record.workspaceId, record.workflowId);
    if (!workflow) {
      res.status(404).json({ error: 'Workflow not found' });
      return;
    }
    const tgNode = workflow.nodes.find((n) => n.data.type === 'trigger_telegram');
    const allowedChatIds = String(tgNode?.data.config?.allowedChatIds ?? '');
    const commandPrefix = String(tgNode?.data.config?.commandPrefix ?? '/recon');

    const body = (req.body ?? {}) as Record<string, unknown>;
    const message = (body.message ?? body.edited_message) as Record<string, unknown> | undefined;
    const chat = message?.chat as Record<string, unknown> | undefined;
    const chatId = chat?.id;
    const text = String(message?.text ?? '');

    if (chatId === undefined || chatId === null || !isTelegramChatAllowed(String(chatId), allowedChatIds)) {
      res.status(403).json({ error: 'Chat ID is not in the required allowlist' });
      return;
    }
    const parsedCmd = parseTelegramCommand(text, commandPrefix);
    if (!parsedCmd.ok) {
      res.status(400).json({ error: parsedCmd.reason ?? 'Invalid command' });
      return;
    }
    const scopeInCount = (workflow.scope?.inScope ?? []).filter((s) => s.trim().length > 0).length;
    if (scopeInCount === 0) {
      res.status(400).json({ error: 'Workflow Scope is empty; add authorized domains before triggering from Telegram.' });
      return;
    }
    try {
      const run = await startWorkflowRun({
        workspaceId: record.workspaceId,
        userId: 'trigger:telegram',
        userEmail: 'telegram@reconflow.local',
        graph: workflow,
        trigger: 'telegram',
        triggerSourceId: `tg:${maskTriggerSourceId(String(chatId))}`,
        triggerPayloadTargets: parsedCmd.targets,
      });
      const reply = formatSafeChatReply({
        phase: 'started',
        workflowName: workflow.name,
        runId: run.id,
      });
      res.status(202).json({ ok: true, runId: run.id, reply });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to trigger workflow' });
    }
  });

  // ---- Protected API middleware ----
  app.use('/api', apiLimiter, resolveWorkspaceAuth, csrfProtection);

  const reconcileLiveServers = <T extends { id: string; connectionType?: string; status: string; agentOnline?: boolean; agentRevokedAt?: string | null }>(
    list: T[],
  ): T[] =>
    list.map((srv) => {
      if (srv.connectionType !== 'agent') return srv;
      const connected = agentRelay.isAgentConnected(srv.id);
      const nextStatus = srv.agentRevokedAt
        ? 'needs_attention'
        : connected
          ? 'online'
          : srv.status === 'online'
            ? 'offline'
            : srv.status;
      if (srv.agentOnline === connected && srv.status === nextStatus) return srv;
      return { ...srv, agentOnline: connected, status: nextStatus };
    });

  // ---- Bootstrap payload ----
  app.get('/api/bootstrap', (req: AuthenticatedRequest, res) => {
    const ws = req.user!.workspaceId;
    const servers = reconcileLiveServers(db.listServers(ws));
    const workflows = db.listWorkflows(ws);
    const runs = db.listRuns(ws, 50);
    const settings = db.getSettings(ws);
    const auditLogs = db.listAuditLogs(ws, 100);
    const workspaceSnapshot = buildWorkspaceSnapshot(ws);
    const templates = buildTemplates(null, null);
    const storage = db.getStorageDiagnostics();
    const signingKey = db.getWorkspaceSigningKey(ws);
    const runtimeConfig = buildRuntimePublicConfig(appConfig, getRequestOrigin(req));
    res.json({
      user: req.user,
      workspace: workspaceSnapshot.workspace,
      workspaceSnapshot,
      servers,
      workflows,
      runs,
      settings,
      auditLogs,
      templates,
      signingKey,
      runtimeConfig,
      allowMockTransport: isMockTransportAllowed(),
      deploymentMode: storage.deploymentMode,
      storage,
    });
  });

  // ---- Workspace Signing Key (ECDSA P-256 public key + browser-encrypted private key) ----
  app.get('/api/workspace/signing-key', (req: AuthenticatedRequest, res) => {
    const key = db.getWorkspaceSigningKey(req.user!.workspaceId);
    res.json({ signingKey: key });
  });

  app.put('/api/workspace/signing-key', (req: AuthenticatedRequest, res) => {
    const parsed = z
      .object({
        publicKeyPem: z.string().min(40).max(4096),
        fingerprint: z.string().regex(/^sha256:[a-f0-9]{64}$/),
        encryptedPrivateKey: z.string().min(16).max(16384),
      })
      .safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid workspace signing key payload' });
      return;
    }
    db.setWorkspaceSigningKey(req.user!.workspaceId, parsed.data);
    if (!appConfig.publicMode && appConfig.toolboxEnabled) {
      syncToolboxBootstrap(appConfig, req.user!.workspaceId);
    }
    res.json({ signingKey: db.getWorkspaceSigningKey(req.user!.workspaceId) });
  });

  // ---- Schedule Grants (Browser-signed unattended execution grants) ----
  app.get('/api/workflows/:id/schedule-grants', (req: AuthenticatedRequest, res) => {
    const grants = db.listScheduleGrants(req.user!.workspaceId, String(req.params.id));
    res.json({ grants });
  });

  app.post('/api/workflows/:id/schedule-grants', (req: AuthenticatedRequest, res) => {
    const parsed = SignedScheduleGrantSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid signed schedule grant' });
      return;
    }
    const wsKey = db.getWorkspaceSigningKey(req.user!.workspaceId);
    if (!wsKey) {
      res.status(400).json({ error: 'Workspace signing key must be initialized before creating a schedule grant.' });
      return;
    }
    const sigOk = verifyEcdsaP256Signature(
      wsKey.publicKeyPem,
      canonicalJson(parsed.data.payload),
      parsed.data.signature,
    );
    if (!sigOk) {
      res.status(400).json({ error: 'Schedule grant ECDSA signature verification failed.' });
      return;
    }
    db.saveScheduleGrant(req.user!.workspaceId, parsed.data);
    res.status(201).json({
      grants: db.listScheduleGrants(req.user!.workspaceId, String(req.params.id)),
    });
  });

  app.delete('/api/schedule-grants/:grantId', (req: AuthenticatedRequest, res) => {
    const revoked = db.revokeScheduleGrant(req.user!.workspaceId, String(req.params.grantId));
    if (!revoked) {
      res.status(404).json({ error: 'Schedule grant not found' });
      return;
    }
    res.json({ ok: true });
  });

  // ---- Workspace Dashboard & Live SSE ----
  app.get('/api/workspace/summary', (req: AuthenticatedRequest, res) => {
    const includeArchived = req.query.archived === 'true';
    res.json(buildWorkspaceSnapshot(req.user!.workspaceId, includeArchived));
  });

  app.put('/api/workspace', (req: AuthenticatedRequest, res) => {
    const parsed = z.object({ name: z.string().min(1).max(80) }).safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Workspace name must be between 1 and 80 characters.' });
      return;
    }
    const workspace = db.updateWorkspaceName(req.user!.workspaceId, parsed.data.name);
    res.json({ workspace });
  });

  app.post('/api/workspace/rotate-recovery-key', authLimiter, (req: AuthenticatedRequest, res) => {
    const parsed = z
      .object({
        newAuthVerifier: z.string().min(32).max(256),
        reEncryptedServers: z
          .array(
            z.object({
              id: z.string().min(1),
              clientEncryptedSecrets: z.string().min(16),
            }),
          )
          .default([]),
      })
      .safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid recovery key rotation payload' });
      return;
    }
    const newHash = hashPassword(parsed.data.newAuthVerifier);
    db.rotateWorkspaceRecoveryKey(req.user!.workspaceId, newHash, parsed.data.reEncryptedServers);
    db.appendAuditLog({
      workspaceId: req.user!.workspaceId,
      userId: req.user!.id,
      userEmail: req.user!.email,
      runId: null,
      nodeId: null,
      serverId: null,
      serverName: null,
      action: 'workspace.recovery_key.rotate',
      commandRedacted: `rotated recovery key and re-encrypted ${parsed.data.reEncryptedServers.length} server secret envelope(s)`,
    });
    res.json({ ok: true, servers: db.listServers(req.user!.workspaceId) });
  });

  app.get('/api/workspace/activities', (req: AuthenticatedRequest, res) => {
    const limit = Math.min(100, Math.max(1, Number(req.query.limit || 40)));
    res.json({ activities: db.listActivities(req.user!.workspaceId, limit) });
  });

  app.get('/api/workspace/backup', (req: AuthenticatedRequest, res) => {
    const wsId = req.user!.workspaceId;
    const workspace = db.getWorkspace(wsId);
    const workflows = db.listWorkflows(wsId, { includeArchived: true });
    const versionsByWorkflow: Record<string, ReturnType<typeof db.listWorkflowVersions>> = {};
    for (const wf of workflows) {
      versionsByWorkflow[wf.id] = db.listWorkflowVersions(wsId, wf.id);
    }
    const servers = db.listServers(wsId);
    const settings = db.getSettings(wsId);
    const auditLogs = db.listAuditLogs(wsId, 200);
    const exportedAt = new Date().toISOString();
    const dateStamp = exportedAt.slice(0, 10);

    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="reconflow-workspace-backup-${dateStamp}.json"`,
    );
    res.json({
      schemaVersion: 1,
      exportedAt,
      deploymentMode: db.getStorageDiagnostics().deploymentMode,
      workspace,
      workflows,
      versionsByWorkflow,
      servers,
      settings,
      auditLogs,
    });
  });

  app.get('/api/workspace/stream', (req: AuthenticatedRequest, res) => {
    const wsId = req.user!.workspaceId;
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();

    const unsub = subscribeWorkspace(wsId, (evt) => {
      res.write(`data: ${JSON.stringify(evt)}\n\n`);
    });
    for (const reqEvt of getWorkspacePendingSignRequests(wsId)) {
      res.write(`data: ${JSON.stringify({ type: 'sign_request', workspaceId: wsId, payload: reqEvt })}\n\n`);
    }
    const ping = setInterval(() => res.write(': ping\n\n'), 15000);
    req.on('close', () => {
      clearInterval(ping);
      unsub();
    });
  });

  // ---- Workflows ----
  app.get('/api/workflows', (req: AuthenticatedRequest, res) => {
    const includeArchived = req.query.archived === 'true';
    const workflows = db.listWorkflows(req.user!.workspaceId, { includeArchived });
    const summaries = workflows.map((wf) => buildWorkflowSummary(req.user!.workspaceId, wf));
    res.json({ workflows, summaries });
  });

  app.get('/api/workflows/:id', (req: AuthenticatedRequest, res) => {
    const wf = db.getWorkflow(req.user!.workspaceId, String(req.params.id));
    if (!wf) {
      res.status(404).json({ error: 'Workflow not found' });
      return;
    }
    res.json({
      workflow: wf,
      summary: buildWorkflowSummary(req.user!.workspaceId, wf),
      runs: db.listRuns(req.user!.workspaceId, 30, wf.id),
    });
  });

  app.post('/api/workflows', (req: AuthenticatedRequest, res) => {
    const parsed = CreateWorkflowSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid workflow creation payload' });
      return;
    }
    const wf = db.createWorkflow(req.user!.workspaceId, {
      name: parsed.data.name,
      description: parsed.data.description,
      targetLabel: parsed.data.targetLabel,
      templateId: parsed.data.templateId ?? undefined,
    });
    recordWorkspaceActivity({
      workspaceId: req.user!.workspaceId,
      workflowId: wf.id,
      workflowName: wf.name,
      runId: null,
      type: 'workflow_created',
      message: `Created workflow "${wf.name}" (${wf.targetLabel ?? 'unassigned'})`,
    });
    emitWorkspaceWorkflowUpdate(req.user!.workspaceId, wf.id);
    res.status(201).json({
      workflow: wf,
      summary: buildWorkflowSummary(req.user!.workspaceId, wf),
    });
  });

  app.post('/api/workflows/import', (req: AuthenticatedRequest, res) => {
    const rawStr = typeof req.body?.rawJson === 'string' ? req.body.rawJson : JSON.stringify(req.body ?? {});
    const parsed = parseAndPreviewWorkflowImport(rawStr);
    if (!parsed.valid || !parsed.sanitized || !parsed.preview) {
      res.status(400).json({ error: parsed.error || 'Invalid workflow JSON' });
      return;
    }
    const newId = `wf-${crypto.randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();
    const toCreate = {
      ...parsed.sanitized,
      id: newId,
      workspaceId: req.user!.workspaceId,
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
    };
    const saved = db.saveWorkflow(req.user!.workspaceId, toCreate);
    recordWorkspaceActivity({
      workspaceId: req.user!.workspaceId,
      workflowId: saved.id,
      workflowName: saved.name,
      runId: null,
      type: 'workflow_created',
      message: `Imported workflow "${saved.name}" (${saved.nodes.length} nodes)`,
    });
    emitWorkspaceWorkflowUpdate(req.user!.workspaceId, saved.id);
    res.status(201).json({
      workflow: saved,
      summary: buildWorkflowSummary(req.user!.workspaceId, saved),
      unknownNodeTypes: parsed.preview.unknownNodeTypes,
    });
  });

  /**
   * Draft save route.
   * HARD RULE: NEVER writes to `workflow_versions` — neither on normal saves nor on 409 conflict.
   */
  app.put('/api/workflows/:id', (req: AuthenticatedRequest, res) => {
    const { expectedRevision, clientTabId, recordVersion: _ignoredRecord, versionLabel: _ignoredLabel, ...graphBody } =
      (req.body ?? {}) as Record<string, unknown>;
    const headerTabId =
      typeof req.headers['x-reconflow-tab-id'] === 'string' ? req.headers['x-reconflow-tab-id'] : undefined;
    const resolvedTabId = typeof clientTabId === 'string' && clientTabId.trim() ? clientTabId.trim() : headerTabId;

    // Support standard If-Match header (<draftRevision> or W/"<draftRevision>") in addition to expectedRevision body field
    let resolvedExpectedRevision: number | undefined =
      typeof expectedRevision === 'number' ? expectedRevision : undefined;
    const rawIfMatch = typeof req.headers['if-match'] === 'string' ? req.headers['if-match'].trim() : '';
    if (resolvedExpectedRevision === undefined && rawIfMatch) {
      const cleaned = rawIfMatch.replace(/^W\//i, '').replace(/^"|"$/g, '').trim();
      const parsedNum = Number.parseInt(cleaned, 10);
      if (Number.isFinite(parsedNum) && parsedNum > 0) {
        resolvedExpectedRevision = parsedNum;
      }
    }

    const parsed = WorkflowGraphSchema.safeParse({ ...graphBody, id: req.params.id });
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid workflow graph' });
      return;
    }
    try {
      const saved = db.saveWorkflow(req.user!.workspaceId, parsed.data, {
        expectedRevision: resolvedExpectedRevision,
        clientTabId: resolvedTabId,
      });
      emitWorkspaceWorkflowUpdate(req.user!.workspaceId, saved.id);
      res.json({ workflow: saved, summary: buildWorkflowSummary(req.user!.workspaceId, saved) });
    } catch (err) {
      if (err instanceof RevisionConflictError) {
        res.status(409).json({
          error: err.message,
          latestWorkflow: err.latestWorkflow,
          serverDraftRevision: err.latestWorkflow.draftRevision ?? err.latestWorkflow.revision ?? 1,
        });
        return;
      }
      throw err;
    }
  });

  app.get('/api/workflows/:id/versions', (req: AuthenticatedRequest, res) => {
    const wf = db.getWorkflow(req.user!.workspaceId, String(req.params.id));
    if (!wf) {
      res.status(404).json({ error: 'Workflow not found' });
      return;
    }
    res.json({ versions: db.listWorkflowVersions(req.user!.workspaceId, wf.id) });
  });

  app.post('/api/workflows/:id/versions', (req: AuthenticatedRequest, res) => {
    const bodySchema = z.object({
      label: z.string().max(120).nullable().optional(),
    });
    const parsed = bodySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid checkpoint payload' });
      return;
    }
    const created = db.createManualCheckpoint(
      req.user!.workspaceId,
      String(req.params.id),
      parsed.data.label ?? null,
    );
    if (!created) {
      res.status(404).json({ error: 'Workflow not found' });
      return;
    }
    const versions = db.listWorkflowVersions(req.user!.workspaceId, String(req.params.id));
    const enriched = versions.find((v) => v.id === created.id) ?? created;
    res.status(201).json({ version: enriched, versions });
  });

  app.get('/api/workflows/:id/versions/:versionId', (req: AuthenticatedRequest, res) => {
    const ver = db.getWorkflowVersion(
      req.user!.workspaceId,
      String(req.params.id),
      String(req.params.versionId),
    );
    if (!ver) {
      res.status(404).json({ error: 'Workflow version not found' });
      return;
    }
    res.json({ version: ver });
  });

  app.patch('/api/workflows/:id/versions/:versionId', (req: AuthenticatedRequest, res) => {
    const bodySchema = z.object({
      label: z.string().max(120).nullable(),
    });
    const parsed = bodySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid version label' });
      return;
    }
    const updated = db.renameWorkflowVersion(
      req.user!.workspaceId,
      String(req.params.id),
      String(req.params.versionId),
      parsed.data.label,
    );
    if (!updated) {
      res.status(404).json({ error: 'Workflow version not found' });
      return;
    }
    res.json({
      version: updated,
      versions: db.listWorkflowVersions(req.user!.workspaceId, String(req.params.id)),
    });
  });

  app.post('/api/workflows/:id/versions/:versionId/restore', (req: AuthenticatedRequest, res) => {
    const result = db.restoreWorkflowVersion(
      req.user!.workspaceId,
      String(req.params.id),
      String(req.params.versionId),
    );
    if (!result) {
      res.status(404).json({ error: 'Workflow version not found' });
      return;
    }
    emitWorkspaceWorkflowUpdate(req.user!.workspaceId, result.workflow.id);
    res.json({
      workflow: result.workflow,
      safetyCheckpoint: result.safetyCheckpoint,
      versions: db.listWorkflowVersions(req.user!.workspaceId, result.workflow.id),
      summary: buildWorkflowSummary(req.user!.workspaceId, result.workflow),
    });
  });

  app.post('/api/workflows/:id/versions/:versionId/duplicate', (req: AuthenticatedRequest, res) => {
    const copy = db.duplicateFromVersion(
      req.user!.workspaceId,
      String(req.params.id),
      String(req.params.versionId),
    );
    if (!copy) {
      res.status(404).json({ error: 'Workflow version not found' });
      return;
    }
    emitWorkspaceWorkflowUpdate(req.user!.workspaceId, copy.id);
    res.status(201).json({
      workflow: copy,
      summary: buildWorkflowSummary(req.user!.workspaceId, copy),
    });
  });

  app.put('/api/workflows/:id/settings', (req: AuthenticatedRequest, res) => {
    const bodySchema = z.object({
      name: z.string().min(1).max(120).optional(),
      description: z.string().max(1000).optional(),
      targetLabel: z.string().max(120).optional(),
      settings: WorkflowSettingsSchema,
      clientTabId: z.string().max(120).optional(),
      applyDefaultServerToAllNodes: z.boolean().optional(),
    });
    const parsed = bodySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid workflow settings' });
      return;
    }
    const schedCheck = validateScheduleExpression(parsed.data.settings.schedule);
    if (!schedCheck.valid) {
      res.status(400).json({ error: schedCheck.error ?? 'Invalid cron schedule expression' });
      return;
    }
    const headerTabId = typeof req.headers['x-reconflow-tab-id'] === 'string' ? req.headers['x-reconflow-tab-id'] : undefined;
    const updated = db.updateWorkflowSettings(
      req.user!.workspaceId,
      String(req.params.id),
      parsed.data.settings,
      {
        name: parsed.data.name,
        description: parsed.data.description,
        targetLabel: parsed.data.targetLabel,
        clientTabId: parsed.data.clientTabId ?? headerTabId,
        applyDefaultServerToAllNodes: parsed.data.applyDefaultServerToAllNodes,
      },
    );
    if (!updated) {
      res.status(404).json({ error: 'Workflow not found' });
      return;
    }
    db.appendAuditLog({
      workspaceId: req.user!.workspaceId,
      userId: req.user!.id,
      userEmail: req.user!.email,
      runId: null,
      nodeId: null,
      serverId: null,
      serverName: null,
      action: 'workflow.settings.update',
      commandRedacted: `updated settings for ${updated.name} (schedule=${updated.settings?.schedule}, authorized=${Boolean(updated.scope.authorized)})`,
    });
    emitWorkspaceWorkflowUpdate(req.user!.workspaceId, updated.id);
    res.json({ workflow: updated, summary: buildWorkflowSummary(req.user!.workspaceId, updated) });
  });

  app.post('/api/workflows/:id/duplicate', (req: AuthenticatedRequest, res) => {
    const copy = db.duplicateWorkflow(req.user!.workspaceId, String(req.params.id));
    if (!copy) {
      res.status(404).json({ error: 'Workflow not found' });
      return;
    }
    emitWorkspaceWorkflowUpdate(req.user!.workspaceId, copy.id);
    res.status(201).json({ workflow: copy, summary: buildWorkflowSummary(req.user!.workspaceId, copy) });
  });

  app.post('/api/workflows/:id/archive', (req: AuthenticatedRequest, res) => {
    const archived = req.body?.archived !== false;
    const wf = db.archiveWorkflow(req.user!.workspaceId, String(req.params.id), archived);
    if (!wf) {
      res.status(404).json({ error: 'Workflow not found' });
      return;
    }
    emitWorkspaceWorkflowUpdate(req.user!.workspaceId, wf.id);
    res.json({ workflow: wf });
  });

  app.delete('/api/workflows/:id', (req: AuthenticatedRequest, res) => {
    const workflowId = String(req.params.id);
    const existing = db.getWorkflow(req.user!.workspaceId, workflowId);
    if (!existing) {
      res.status(404).json({ error: 'Workflow not found' });
      return;
    }
    stopActiveRunsForWorkflow(req.user!.workspaceId, workflowId, true);
    const deleted = db.deleteWorkflow(req.user!.workspaceId, workflowId);
    if (!deleted) {
      res.status(404).json({ error: 'Workflow not found' });
      return;
    }
    db.appendAuditLog({
      workspaceId: req.user!.workspaceId,
      userId: req.user!.id,
      userEmail: req.user!.email,
      runId: null,
      nodeId: null,
      serverId: null,
      serverName: null,
      action: 'workflow.delete',
      commandRedacted: `permanently deleted workflow ${existing.name} (${workflowId})`,
    });
    emitWorkspaceSnapshot(req.user!.workspaceId);
    res.json({ ok: true, id: workflowId });
  });

  app.post('/api/workflows/:id/run', async (req: AuthenticatedRequest, res) => {
    let wf = db.getWorkflow(req.user!.workspaceId, String(req.params.id));
    if (!wf) {
      res.status(404).json({ error: 'Workflow not found' });
      return;
    }
    const skipNextScheduledRun = req.body?.skipNextScheduledRun === true;
    const ephParsed = EphemeralSecretMapSchema.safeParse(req.body?.ephemeralServerSecrets);
    const ephemeralServerSecrets: Record<string, StoredServerSecrets> | undefined = ephParsed.success
      ? ephParsed.data
      : undefined;
    const apiKeysParsed = EphemeralApiKeysSchema.safeParse(req.body?.ephemeralApiKeys);
    const ephemeralApiKeys = apiKeysParsed.success ? apiKeysParsed.data : undefined;
    const passiveOnly = typeof req.body?.passiveOnly === 'boolean' ? req.body.passiveOnly : undefined;
    try {
      let skippedScheduledAt: string | null = null;
      if (skipNextScheduledRun && wf.settings?.schedule && wf.settings.schedule !== 'manual') {
        const nextSlot = getNextCronDate(wf.settings.schedule, new Date());
        if (nextSlot) {
          skippedScheduledAt = nextSlot.toISOString();
          wf = db.saveWorkflow(req.user!.workspaceId, {
            ...wf,
            settings: {
              ...wf.settings,
              skipNextScheduledAt: skippedScheduledAt,
            },
          });
          emitWorkspaceWorkflowUpdate(req.user!.workspaceId, wf.id);
        }
      }

      const run = await startWorkflowRun({
        workspaceId: req.user!.workspaceId,
        userId: req.user!.id,
        userEmail: req.user!.email,
        graph: wf,
        trigger: 'manual',
        ephemeralServerSecrets,
        ephemeralApiKeys,
        passiveOnly,
      });
      res.status(202).json({
        run,
        skippedScheduledAt,
        summary: buildWorkflowSummary(req.user!.workspaceId, wf),
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to start workflow run' });
    }
  });

  // ---- Servers & Credentials (Agent Default + Private Self-Host SSH) ----
  app.get('/api/servers', (req: AuthenticatedRequest, res) => {
    res.json({ servers: reconcileLiveServers(db.listServers(req.user!.workspaceId)) });
  });

  // Fast pre-run server reachability check (instant WebSocket check for agents, fast 2s TCP probe for SSH)
  app.post('/api/servers/quick-status', async (req: AuthenticatedRequest, res) => {
    const parsed = z
      .object({
        serverIds: z.array(z.string().min(1).max(120)).max(50),
      })
      .safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid serverIds payload' });
      return;
    }
    const workspaceId = req.user!.workspaceId;
    const settings = db.getSettings(workspaceId);
    const simulated = settings.transportMode === 'mock' && isMockTransportAllowed();
    const summary = await quickCheckServersOnline({
      serverIds: parsed.data.serverIds,
      getServer: (id) => db.getServer(workspaceId, id),
      isAgentConnected: (id) => agentRelay.isAgentConnected(id),
      updateServerStatus: (id, status, latencyMs) => {
        const srv = db.getServer(workspaceId, id);
        if (!srv) return;
        if (srv.connectionType === 'agent') {
          db.setAgentConnectionState(id, status === 'online', latencyMs != null ? { latencyMs } : undefined);
        } else {
          db.updateServerRuntime(workspaceId, id, {
            status,
            ...(latencyMs != null ? { latencyMs } : {}),
          });
        }
      },
      simulated,
      sshTimeoutMs: 2000,
    });
    res.json({
      ...summary,
      servers: reconcileLiveServers(db.listServers(workspaceId)),
    });
  });

  // Create an Agent-based server (default in both public & self-hosted modes)
  app.post('/api/servers/agent', (req: AuthenticatedRequest, res) => {
    const parsed = z
      .object({
        name: z.string().min(1).max(80),
        systemFamily: z
          .enum(['debian', 'ubuntu', 'kali', 'arch', 'fedora', 'rhel', 'alpine', 'wsl2', 'macos', 'unknown'])
          .optional()
          .default('unknown'),
        agentMode: z.enum(['recon-only', 'allow-installs']).optional().default('recon-only'),
        tags: z.array(z.string().max(40)).max(12).optional().default([]),
        maxConcurrency: z.number().int().min(1).max(16).optional().default(3),
      })
      .safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid agent server configuration' });
      return;
    }

    const created = db.createAgentServer(req.user!.workspaceId, parsed.data);
    const wsKey = db.getWorkspaceSigningKey(req.user!.workspaceId);
    const origin = getRequestOrigin(req);
    const commands = buildAgentCommands(
      origin,
      created.enrollToken,
      wsKey?.fingerprint ?? null,
      created.server.agentMode ?? 'recon-only',
    );
    db.appendAuditLog({
      workspaceId: req.user!.workspaceId,
      userId: req.user!.id,
      userEmail: req.user!.email,
      runId: null,
      nodeId: null,
      serverId: created.server.id,
      serverName: created.server.name,
      action: 'server.agent.create',
      commandRedacted: `created agent server "${created.server.name}" (mode=${created.server.agentMode}, system=${created.server.systemFamily})`,
    });
    res.status(201).json({
      server: created.server,
      enrollToken: created.enrollToken,
      enrollTokenExpiresAt: created.enrollTokenExpiresAt,
      workspaceTrustFingerprint: wsKey?.fingerprint ?? null,
      ...commands,
    });
  });

  app.post('/api/servers/:id/enroll-token', (req: AuthenticatedRequest, res) => {
    const parsed = z
      .object({
        agentMode: z.enum(['recon-only', 'allow-installs']).optional(),
      })
      .safeParse(req.body ?? {});
    const regenerated = db.regenerateAgentEnrollToken(req.user!.workspaceId, String(req.params.id), {
      agentMode: parsed.success ? parsed.data.agentMode : undefined,
    });
    if (!regenerated) {
      res.status(404).json({ error: 'Agent server not found' });
      return;
    }
    const wsKey = db.getWorkspaceSigningKey(req.user!.workspaceId);
    const commands = buildAgentCommands(
      getRequestOrigin(req),
      regenerated.enrollToken,
      wsKey?.fingerprint ?? null,
      regenerated.server.agentMode ?? 'recon-only',
    );
    res.json({
      server: regenerated.server,
      enrollToken: regenerated.enrollToken,
      enrollTokenExpiresAt: regenerated.enrollTokenExpiresAt,
      workspaceTrustFingerprint: wsKey?.fingerprint ?? null,
      ...commands,
    });
  });

  app.get('/api/servers/:id/agent-status/stream', (req: AuthenticatedRequest, res) => {
    const serverId = String(req.params.id);
    const server = db.getServer(req.user!.workspaceId, serverId);
    if (!server) {
      res.status(404).json({ error: 'Server not found' });
      return;
    }
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();

    const info = agentRelay.getConnectedAgentInfo(serverId);
    const initialState = server.agentRevokedAt
      ? 'revoked'
      : info.connected
        ? 'authenticated'
        : 'waiting';
    res.write(
      `data: ${JSON.stringify({
        type: 'status',
        state: initialState,
        server,
        ts: new Date().toISOString(),
      })}\n\n`,
    );

    const unsub = agentRelay.subscribeServerStatus(serverId, (evt) => {
      const latest = db.getServer(req.user!.workspaceId, serverId);
      res.write(`data: ${JSON.stringify({ type: 'status', ...evt, server: latest })}\n\n`);
    });
    const pollPreflight = setInterval(() => {
      const latest = db.getServer(req.user!.workspaceId, serverId);
      if (latest) {
        res.write(
          `data: ${JSON.stringify({
            type: 'snapshot',
            state: latest.agentRevokedAt
              ? 'revoked'
              : agentRelay.isAgentConnected(serverId)
                ? 'authenticated'
                : 'waiting',
            server: latest,
            ts: new Date().toISOString(),
          })}\n\n`,
        );
      }
    }, 3000);
    req.on('close', () => {
      clearInterval(pollPreflight);
      unsub();
    });
  });

  const verifySignedAgentJobRequest = (req: AuthenticatedRequest, res: express.Response) => {
    const serverId = String(req.params.id);
    const server = db.getServer(req.user!.workspaceId, serverId);
    if (!server || server.connectionType !== 'agent') {
      res.status(404).json({ error: 'Agent server not found' });
      return null;
    }
    const parsed = SignedAgentJobSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid signed agent job' });
      return null;
    }
    if (parsed.data.payload.serverId !== serverId) {
      res.status(403).json({ error: 'Signed job serverId does not match target server.' });
      return null;
    }
    const wsKey = db.getWorkspaceSigningKey(req.user!.workspaceId);
    if (wsKey) {
      if (parsed.data.payload.workspaceKeyId !== wsKey.fingerprint) {
        res.status(403).json({ error: 'Signed job workspaceKeyId does not match workspace signing key.' });
        return null;
      }
      const sigOk = verifyEcdsaP256Signature(
        wsKey.publicKeyPem,
        canonicalJson(parsed.data.payload),
        parsed.data.signature,
      );
      if (!sigOk) {
        res.status(400).json({ error: 'Browser job signature verification failed.' });
        return null;
      }
    }
    return { serverId, server, signedJob: parsed.data };
  };

  const applyAgentJobServerState = (
    workspaceId: string,
    serverId: string,
    jobType: string,
    result: { exitCode: number; data?: Record<string, unknown> },
    latencyMs: number,
  ) => {
    if (jobType === 'health' && result.exitCode === 0) {
      db.setAgentConnectionState(serverId, true, { latencyMs });
    }
    if (jobType === 'system_info' && result.data) {
      const rawTools = result.data.tools as
        | Record<
            string,
            {
              installed: boolean;
              version: string | null;
              path?: string;
              scope?: 'system' | 'user' | 'legacy';
              managedByReconFlow?: boolean;
              installedAt?: string;
              checkedAt: string;
            }
          >
        | undefined;
      const tools = rawTools ? sanitizeToolsRecord(rawTools) : undefined;
      db.updateServerRuntime(workspaceId, serverId, {
        osInfo: typeof result.data.osInfo === 'string' ? result.data.osInfo : undefined,
        arch: typeof result.data.arch === 'string' ? result.data.arch : undefined,
        packageManager: typeof result.data.packageManager === 'string' ? result.data.packageManager : undefined,
        latencyMs,
        onboarded: true,
        ...(tools ? { tools } : {}),
      });
    }
    if (
      (jobType === 'tool_install' ||
        jobType === 'tool_update' ||
        jobType === 'tool_uninstall' ||
        jobType === 'tool_repair') &&
      result.exitCode === 0 &&
      result.data?.tools
    ) {
      const rawTools = result.data.tools as Record<
        string,
        {
          installed: boolean;
          version: string | null;
          path?: string;
          scope?: 'system' | 'user' | 'legacy';
          managedByReconFlow?: boolean;
          installedAt?: string;
          checkedAt: string;
        }
      >;
      db.updateServerRuntime(workspaceId, serverId, { tools: sanitizeToolsRecord(rawTools) });
    }
  };

  app.post('/api/servers/:id/agent-job', async (req: AuthenticatedRequest, res) => {
    const verified = verifySignedAgentJobRequest(req, res);
    if (!verified) return;
    const { serverId, signedJob } = verified;

    const logs: Array<{ stream: 'stdout' | 'stderr'; line: string }> = [];
    const started = Date.now();
    try {
      const result = await agentRelay.submitSignedJob(signedJob, {
        onLog: (stream, line) => {
          if (logs.length < 1000) logs.push({ stream, line });
        },
      });
      const latencyMs = Math.max(1, Date.now() - started);
      applyAgentJobServerState(req.user!.workspaceId, serverId, signedJob.payload.type, result, latencyMs);
      res.json({
        ok: result.exitCode === 0,
        latencyMs,
        result,
        logs,
        server: db.getServer(req.user!.workspaceId, serverId),
      });
    } catch (err) {
      res.status(502).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Agent job failed',
        logs,
      });
    }
  });

  app.post('/api/servers/:id/agent-job/stream', async (req: AuthenticatedRequest, res) => {
    const verified = verifySignedAgentJobRequest(req, res);
    if (!verified) return;
    const { serverId, server, signedJob } = verified;

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    let closed = false;
    const writeSse = (payload: Record<string, unknown>) => {
      if (closed || res.writableEnded) return;
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
    };

    const keepAlive = setInterval(() => {
      if (!closed && !res.writableEnded) {
        res.write(': keep-alive\n\n');
      }
    }, 15_000);
    keepAlive.unref?.();

    req.on('close', () => {
      closed = true;
      clearInterval(keepAlive);
    });

    const logs: Array<{ stream: 'stdout' | 'stderr'; line: string }> = [];
    const started = Date.now();
    const agentOnline = agentRelay.isAgentConnected(serverId);
    writeSse({
      event: 'start',
      jobId: signedJob.payload.jobId,
      type: signedJob.payload.type,
      tool: signedJob.payload.tool ?? null,
      serverId,
      serverName: server.name,
      agentOnline,
      ts: new Date().toISOString(),
    });

    try {
      const result = await agentRelay.submitSignedJob(signedJob, {
        onAck: (seq) => {
          writeSse({
            event: 'ack',
            jobId: signedJob.payload.jobId,
            seq,
            ts: new Date().toISOString(),
          });
        },
        onLog: (stream, line) => {
          if (logs.length < 1500) logs.push({ stream, line });
          writeSse({
            event: 'log',
            jobId: signedJob.payload.jobId,
            stream,
            line,
            ts: new Date().toISOString(),
          });
        },
        onProgress: (percent, message) => {
          writeSse({
            event: 'progress',
            jobId: signedJob.payload.jobId,
            percent,
            message,
            ts: new Date().toISOString(),
          });
        },
      });
      const latencyMs = Math.max(1, Date.now() - started);
      applyAgentJobServerState(req.user!.workspaceId, serverId, signedJob.payload.type, result, latencyMs);
      const isInstallJob =
        signedJob.payload.type === 'tool_install' ||
        signedJob.payload.type === 'tool_update' ||
        signedJob.payload.type === 'nuclei_templates_update';
      if (isInstallJob && closed) {
        const toolName = signedJob.payload.tool ?? signedJob.payload.type;
        const jobId = signedJob.payload.jobId;
        const nowIso = new Date().toISOString();
        const persistedEntries: ServerInstallLogEntry[] = logs.map((l, idx) => ({
          id: `${jobId}-srv-${idx}`,
          ts: nowIso,
          tool: toolName,
          stream: l.stream,
          line: l.line,
        }));
        persistedEntries.push({
          id: `${jobId}-srv-done`,
          ts: nowIso,
          tool: toolName,
          stream: result.exitCode === 0 ? 'ok' : 'err',
          line:
            result.exitCode === 0
              ? `Finished ${toolName} (${(latencyMs / 1000).toFixed(1)}s).`
              : `ERROR: ${result.error || `Job exited with code ${result.exitCode}`}`,
        });
        db.appendServerInstallLogs(req.user!.workspaceId, serverId, persistedEntries);
      }
      writeSse({
        event: 'done',
        ok: result.exitCode === 0,
        latencyMs,
        result,
        logs,
        error: result.exitCode === 0 ? undefined : result.error || `Job exited with code ${result.exitCode}`,
        server: db.getServer(req.user!.workspaceId, serverId),
      });
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : 'Agent job failed';
      const isInstallJob =
        signedJob.payload.type === 'tool_install' ||
        signedJob.payload.type === 'tool_update' ||
        signedJob.payload.type === 'nuclei_templates_update';
      if (isInstallJob && closed) {
        const toolName = signedJob.payload.tool ?? signedJob.payload.type;
        const jobId = signedJob.payload.jobId;
        const nowIso = new Date().toISOString();
        const persistedEntries: ServerInstallLogEntry[] = logs.map((l, idx) => ({
          id: `${jobId}-srv-${idx}`,
          ts: nowIso,
          tool: toolName,
          stream: l.stream,
          line: l.line,
        }));
        persistedEntries.push({
          id: `${jobId}-srv-err`,
          ts: nowIso,
          tool: toolName,
          stream: 'err',
          line: `ERROR: ${errMsg}`,
        });
        db.appendServerInstallLogs(req.user!.workspaceId, serverId, persistedEntries);
      }
      writeSse({
        event: 'done',
        ok: false,
        latencyMs: Math.max(1, Date.now() - started),
        error: errMsg,
        logs,
      });
    } finally {
      clearInterval(keepAlive);
      if (!res.writableEnded) res.end();
    }
  });

  const ServerInstallLogEntrySchema = z.object({
    id: z.string().min(1).max(128),
    ts: z.string().min(1).max(64),
    tool: z.string().min(1).max(64),
    stream: z.enum(['stdout', 'stderr', 'system', 'ok', 'err']),
    line: z.string().max(4000),
  });

  const SaveServerInstallLogsSchema = z.object({
    mode: z.enum(['replace', 'append']).optional(),
    entries: z.array(ServerInstallLogEntrySchema).max(600),
  });

  app.put('/api/servers/:id/install-logs', (req: AuthenticatedRequest, res) => {
    const serverId = String(req.params.id);
    const parsed = SaveServerInstallLogsSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid install logs payload' });
      return;
    }
    const updated =
      parsed.data.mode === 'append'
        ? db.appendServerInstallLogs(req.user!.workspaceId, serverId, parsed.data.entries)
        : db.saveServerInstallLogs(req.user!.workspaceId, serverId, parsed.data.entries);
    if (!updated) {
      res.status(404).json({ error: 'Server not found' });
      return;
    }
    res.json({ ok: true, server: updated });
  });

  app.delete('/api/servers/:id/install-logs', (req: AuthenticatedRequest, res) => {
    const serverId = String(req.params.id);
    const updated = db.saveServerInstallLogs(req.user!.workspaceId, serverId, []);
    if (!updated) {
      res.status(404).json({ error: 'Server not found' });
      return;
    }
    res.json({ ok: true, server: updated });
  });

  app.post('/api/servers/:id/revoke', (req: AuthenticatedRequest, res) => {
    const serverId = String(req.params.id);
    const revoked = db.revokeAgentServer(req.user!.workspaceId, serverId);
    if (!revoked) {
      res.status(404).json({ error: 'Agent server not found' });
      return;
    }
    agentRelay.disconnectAndRevoke(serverId, 'Agent revoked by workspace operator');
    db.appendAuditLog({
      workspaceId: req.user!.workspaceId,
      userId: req.user!.id,
      userEmail: req.user!.email,
      runId: null,
      nodeId: null,
      serverId: revoked.id,
      serverName: revoked.name,
      action: 'server.agent.revoke',
      commandRedacted: `revoked agent key for ${revoked.name}`,
    });
    res.json({ server: revoked });
  });

  app.post('/api/servers/:id/rotate-key', (req: AuthenticatedRequest, res) => {
    const serverId = String(req.params.id);
    agentRelay.disconnectAndRevoke(serverId, 'Agent key rotated — re-enroll with new token');
    const rotated = db.rotateAgentKey(req.user!.workspaceId, serverId);
    if (!rotated) {
      res.status(404).json({ error: 'Agent server not found' });
      return;
    }
    const wsKey = db.getWorkspaceSigningKey(req.user!.workspaceId);
    const commands = buildAgentCommands(
      getRequestOrigin(req),
      rotated.enrollToken,
      wsKey?.fingerprint ?? null,
      rotated.server.agentMode ?? 'recon-only',
    );
    db.appendAuditLog({
      workspaceId: req.user!.workspaceId,
      userId: req.user!.id,
      userEmail: req.user!.email,
      runId: null,
      nodeId: null,
      serverId: rotated.server.id,
      serverName: rotated.server.name,
      action: 'server.agent.rotate_key',
      commandRedacted: `rotated agent key and issued fresh enrollment token for ${rotated.server.name}`,
    });
    res.json({
      server: rotated.server,
      enrollToken: rotated.enrollToken,
      enrollTokenExpiresAt: rotated.enrollTokenExpiresAt,
      workspaceTrustFingerprint: wsKey?.fingerprint ?? null,
      ...commands,
    });
  });

  // SSH server creation — disabled unconditionally when PUBLIC_MODE=true or ALLOW_BACKEND_SSH=false
  app.post('/api/servers', (req: AuthenticatedRequest, res) => {
    if (!appConfig.allowBackendSsh) {
      res.status(403).json({
        error:
          'Direct SSH from the backend is disabled in public mode. Use "Add server" to connect your server via the outbound ReconFlow agent.',
      });
      return;
    }
    const parsed = CreateServerSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid server configuration' });
      return;
    }
    const server = db.createServer(req.user!.workspaceId, parsed.data);
    db.appendAuditLog({
      workspaceId: req.user!.workspaceId,
      userId: req.user!.id,
      userEmail: req.user!.email,
      runId: null,
      nodeId: null,
      serverId: server.id,
      serverName: server.name,
      action: 'server.create',
      commandRedacted: `added ${server.username}@${server.host}:${server.port} (${server.authType}, ${server.credentialFingerprint})`,
    });
    res.status(201).json({ server });
  });

  app.put('/api/servers/:id', (req: AuthenticatedRequest, res) => {
    const parsed = UpdateServerSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid server update payload' });
      return;
    }
    const existing = db.getServer(req.user!.workspaceId, String(req.params.id));
    if (!existing) {
      res.status(404).json({ error: 'Server not found' });
      return;
    }
    if (existing.isBuiltinToolbox) {
      res.status(403).json({ error: 'The built-in Kali toolbox server is managed by Docker Compose and cannot be edited here. Use Settings > Toolbox.' });
      return;
    }
    const server = db.updateServer(req.user!.workspaceId, String(req.params.id), parsed.data);
    if (!server) {
      res.status(404).json({ error: 'Server not found' });
      return;
    }
    db.appendAuditLog({
      workspaceId: req.user!.workspaceId,
      userId: req.user!.id,
      userEmail: req.user!.email,
      runId: null,
      nodeId: null,
      serverId: server.id,
      serverName: server.name,
      action: 'server.update',
      commandRedacted: `updated ${server.username}@${server.host}:${server.port} (${server.credentialFingerprint})`,
    });
    res.json({ server });
  });

  app.put('/api/servers/:id/secret', (req: AuthenticatedRequest, res) => {
    const parsed = ReplaceServerSecretSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid credential replacement payload' });
      return;
    }
    const server = db.replaceServerSecret(
      req.user!.workspaceId,
      String(req.params.id),
      parsed.data.authType,
      {
        clientEncryptedSecrets: parsed.data.clientEncryptedSecrets,
        credentialFingerprint: parsed.data.credentialFingerprint,
        hasProviderConfig: parsed.data.hasProviderConfig,
        secret: parsed.data.secret,
        passphrase: parsed.data.passphrase,
      },
    );
    if (!server) {
      res.status(404).json({ error: 'Server not found' });
      return;
    }
    db.appendAuditLog({
      workspaceId: req.user!.workspaceId,
      userId: req.user!.id,
      userEmail: req.user!.email,
      runId: null,
      nodeId: null,
      serverId: server.id,
      serverName: server.name,
      action: 'server.secret.rotate',
      commandRedacted: `rotated credential -> ${server.credentialFingerprint}`,
    });
    res.json({ server });
  });

  app.delete('/api/servers/:id', (req: AuthenticatedRequest, res) => {
    const server = db.getServer(req.user!.workspaceId, String(req.params.id));
    if (!server) {
      res.status(404).json({ error: 'Server not found' });
      return;
    }
    if (server.isBuiltinToolbox) {
      res.status(403).json({ error: 'The built-in Kali toolbox container cannot be deleted from ReconFlow. Disable it in Settings > Toolbox or stop the toolbox Compose service.' });
      return;
    }
    if (server.connectionType === 'agent') {
      agentRelay.disconnectAndRevoke(server.id, 'Server removed from workspace');
    }
    db.deleteServer(req.user!.workspaceId, server.id);
    db.appendAuditLog({
      workspaceId: req.user!.workspaceId,
      userId: req.user!.id,
      userEmail: req.user!.email,
      runId: null,
      nodeId: null,
      serverId: server.id,
      serverName: server.name,
      action: 'server.delete',
      commandRedacted: `removed server ${server.name}`,
    });
    res.json({ ok: true, uninstallCommand: 'sudo reconflow-agent uninstall || reconflow-agent uninstall' });
  });

  // ---- Guided Onboarding & Connection Checks (Stages A-H) ----
  const ToolIdEnum = z.enum(['go', 'subfinder', 'amass', 'gau', 'nuclei', 'dnsrecon', 'httpx', 'theHarvester']);

  app.post('/api/servers/:id/check-connection', async (req: AuthenticatedRequest, res) => {
    if (!appConfig.allowBackendSsh) {
      res.status(403).json({ error: 'Backend SSH checks are disabled in public mode. Use the ReconFlow agent.' });
      return;
    }
    const serverId = String(req.params.id);
    const server = db.getServer(req.user!.workspaceId, serverId);
    if (!server) {
      res.status(404).json({ error: 'Server not found' });
      return;
    }
    const parsed = z
      .object({
        acceptNewHostKey: z.boolean().optional().default(false),
        ephemeralSecrets: EphemeralSecretSchema.optional(),
      })
      .safeParse(req.body ?? {});
    const opts = parsed.success ? parsed.data : { acceptNewHostKey: false, ephemeralSecrets: undefined };
    const settings = db.getSettings(req.user!.workspaceId);
    const transport = createTransport(settings.transportMode);
    try {
      const report = await runConnectionProbe({
        workspaceId: req.user!.workspaceId,
        userId: req.user!.id,
        userEmail: req.user!.email,
        serverId,
        transport,
        acceptNewHostKey: opts.acceptNewHostKey,
        ephemeralSecrets: opts.ephemeralSecrets,
      });
      const updatedServer = db.getServer(req.user!.workspaceId, serverId);
      res.json({ report, server: updatedServer });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Connection check failed' });
    }
  });

  app.post('/api/servers/:id/preflight', async (req: AuthenticatedRequest, res) => {
    if (!appConfig.allowBackendSsh) {
      res.status(403).json({ error: 'Backend SSH preflight is disabled in public mode. Use the ReconFlow agent.' });
      return;
    }
    const serverId = String(req.params.id);
    const server = db.getServer(req.user!.workspaceId, serverId);
    if (!server) {
      res.status(404).json({ error: 'Server not found' });
      return;
    }
    const parsed = z
      .object({
        mode: z.enum(['full', 'user_only']).optional().default('full'),
        selectedTools: z.array(ToolIdEnum).optional(),
        upgradeTools: z.array(z.string()).optional(),
        ephemeralSecrets: EphemeralSecretSchema.optional(),
      })
      .safeParse(req.body ?? {});
    const opts = parsed.success ? parsed.data : { mode: 'full' as const };
    const settings = db.getSettings(req.user!.workspaceId);
    const transport = createTransport(settings.transportMode);
    try {
      const report = await runPreflightCheck({
        workspaceId: req.user!.workspaceId,
        serverId,
        transport,
        mode: opts.mode,
        selectedTools: (opts.selectedTools ?? ['go', 'subfinder', 'amass', 'gau', 'nuclei', 'dnsrecon', 'httpx', 'theHarvester']) as SelectableToolInfo['id'][],
        upgradeTools: opts.upgradeTools,
        ephemeralSecrets: opts.ephemeralSecrets,
      });
      const updatedServer = db.getServer(req.user!.workspaceId, serverId);
      res.json({ report, server: updatedServer });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Preflight check failed' });
    }
  });

  app.post('/api/servers/:id/onboard', (req: AuthenticatedRequest, res) => {
    if (!appConfig.allowBackendSsh) {
      res.status(403).json({ error: 'Backend SSH onboarding is disabled in public mode. Use the ReconFlow agent.' });
      return;
    }
    const serverId = String(req.params.id);
    const server = db.getServer(req.user!.workspaceId, serverId);
    if (!server) {
      res.status(404).json({ error: 'Server not found' });
      return;
    }
    const bodySchema = z.object({
      acceptNewHostKey: z.boolean().optional().default(true),
      mode: z.enum(['full', 'user_only']).optional(),
      selectedTools: z.array(ToolIdEnum).optional(),
      upgradeTools: z.array(z.string()).optional(),
      sudoPassword: z.string().max(4096).optional(),
      fromStepIndex: z.number().int().min(0).max(20).optional().default(0),
      ephemeralSecrets: EphemeralSecretSchema.optional(),
    });
    const parsed = bodySchema.safeParse(req.body ?? {});
    const opts = parsed.success
      ? parsed.data
      : { acceptNewHostKey: true, fromStepIndex: 0 };
    const settings = db.getSettings(req.user!.workspaceId);
    const transport = createTransport(settings.transportMode);

    void runServerOnboarding({
      workspaceId: req.user!.workspaceId,
      userId: req.user!.id,
      userEmail: req.user!.email,
      serverId,
      transport,
      acceptNewHostKey: opts.acceptNewHostKey,
      mode: opts.mode,
      selectedTools: opts.selectedTools as SelectableToolInfo['id'][] | undefined,
      upgradeTools: opts.upgradeTools,
      sudoPassword: opts.sudoPassword,
      fromStepIndex: opts.fromStepIndex,
      ephemeralSecrets: opts.ephemeralSecrets,
    }).catch((err) => {
      console.error('[ReconFlow] onboarding error:', err instanceof Error ? err.message : 'unknown error');
    });

    res.status(202).json({ ok: true, serverId });
  });

  app.post('/api/servers/:id/onboard/sudo', async (req: AuthenticatedRequest, res) => {
    const serverId = String(req.params.id);
    const server = db.getServer(req.user!.workspaceId, serverId);
    if (!server) {
      res.status(404).json({ error: 'Server not found' });
      return;
    }
    const parsed = z
      .object({
        sudoPassword: z.string().min(1).max(4096),
      })
      .safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Sudo password is required' });
      return;
    }
    try {
      const result = await submitOnboardingSudoPassword({
        workspaceId: req.user!.workspaceId,
        serverId,
        sudoPassword: parsed.data.sudoPassword,
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Sudo verification failed' });
    }
  });

  app.post('/api/servers/:id/onboard/skip', async (req: AuthenticatedRequest, res) => {
    const serverId = String(req.params.id);
    const server = db.getServer(req.user!.workspaceId, serverId);
    if (!server) {
      res.status(404).json({ error: 'Server not found' });
      return;
    }
    const parsed = z.object({ stepId: z.string().min(1) }).safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'stepId is required' });
      return;
    }
    try {
      const session = await skipFailedOnboardingStep({
        workspaceId: req.user!.workspaceId,
        serverId,
        stepId: parsed.data.stepId,
      });
      res.json({ session });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Could not skip step' });
    }
  });

  app.get('/api/servers/:id/onboard/manual-script', (req: AuthenticatedRequest, res) => {
    const serverId = String(req.params.id);
    const server = db.getServer(req.user!.workspaceId, serverId);
    if (!server) {
      res.status(404).json({ error: 'Server not found' });
      return;
    }
    const mode = req.query.mode === 'user_only' ? 'user_only' : req.query.mode === 'full' ? 'full' : undefined;
    const script = generateManualSetupScript({
      workspaceId: req.user!.workspaceId,
      serverId,
      mode,
    });
    res.json({ script });
  });

  app.get('/api/servers/:id/onboard/status', (req: AuthenticatedRequest, res) => {
    const serverId = String(req.params.id);
    res.json({
      session: getOnboardingSession(serverId),
      connectionReport: getConnectionReport(serverId),
      preflightReport: getPreflightReport(serverId),
    });
  });

  app.get('/api/servers/:id/onboard/stream', (req: AuthenticatedRequest, res) => {
    const serverId = String(req.params.id);
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();

    const unsub = subscribeOnboarding(serverId, (session) => {
      res.write(`data: ${JSON.stringify(session)}\n\n`);
    });
    const ping = setInterval(() => res.write(': ping\n\n'), 15000);
    req.on('close', () => {
      clearInterval(ping);
      unsub();
    });
  });

  app.post('/api/servers/:id/check-tools', async (req: AuthenticatedRequest, res) => {
    const ephParsed = EphemeralSecretSchema.safeParse(req.body?.ephemeralSecrets);
    try {
      const settings = db.getSettings(req.user!.workspaceId);
      const server = await checkAllServerTools({
        workspaceId: req.user!.workspaceId,
        serverId: String(req.params.id),
        transport: createTransport(settings.transportMode),
        ephemeralSecrets: ephParsed.success ? ephParsed.data : undefined,
      });
      res.json({ server });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Tool check failed' });
    }
  });

  app.post('/api/servers/:id/update-tool', async (req: AuthenticatedRequest, res) => {
    const parsed = z
      .object({
        binary: z.string().min(1),
        reinstall: z.boolean().optional(),
        sudoPassword: z.string().max(256).optional(),
        ephemeralSecrets: EphemeralSecretSchema.optional(),
      })
      .safeParse(req.body);
    if (!parsed.success || !TOOL_SPECS[parsed.data.binary]) {
      res.status(400).json({ error: `Unknown tool binary. Supported: ${CORE_TOOL_BINARIES.join(', ')}` });
      return;
    }
    const server = db.getServer(req.user!.workspaceId, String(req.params.id));
    const secrets = parsed.data.ephemeralSecrets ?? db.getServerDecryptedSecrets(req.user!.workspaceId, String(req.params.id));
    if (!server || !secrets) {
      res.status(404).json({ error: 'Server or credentials not available' });
      return;
    }
    if (server.isBuiltinToolbox) {
      res.status(403).json({ error: 'Managed by the toolbox image. Rebuild or upgrade the Kali toolbox container instead.' });
      return;
    }
    const settings = db.getSettings(req.user!.workspaceId);
    const logs: string[] = [];
    try {
      const info = await ensureToolInstalled({
        workspaceId: req.user!.workspaceId,
        server,
        secrets,
        tool: TOOL_SPECS[parsed.data.binary]!,
        transport: createTransport(settings.transportMode),
        forceUpdate: true,
        reinstall: parsed.data.reinstall,
        sudoPassword: parsed.data.sudoPassword,
        onLog: (_lvl, msg) => logs.push(msg),
      });
      const updated = db.getServer(req.user!.workspaceId, server.id);
      res.json({ server: updated, tool: info, logs });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Tool update failed', logs });
    }
  });

  app.post('/api/servers/:id/uninstall-tool', async (req: AuthenticatedRequest, res) => {
    const parsed = z
      .object({
        binary: z.string().min(1),
        confirmUnmanaged: z.boolean().optional(),
        sudoPassword: z.string().max(256).optional(),
        ephemeralSecrets: EphemeralSecretSchema.optional(),
      })
      .safeParse(req.body);
    if (!parsed.success || !TOOL_SPECS[parsed.data.binary]) {
      res.status(400).json({ error: `Unknown tool binary. Supported: ${CORE_TOOL_BINARIES.join(', ')}` });
      return;
    }
    try {
      const targetSrv = db.getServer(req.user!.workspaceId, String(req.params.id));
      if (targetSrv?.isBuiltinToolbox) {
        res.status(403).json({ error: 'Managed by the toolbox image. Individual tools cannot be uninstalled from the Kali toolbox container.' });
        return;
      }
      const settings = db.getSettings(req.user!.workspaceId);
      const out = await uninstallServerTool({
        workspaceId: req.user!.workspaceId,
        userId: req.user!.id,
        userEmail: req.user!.email,
        serverId: String(req.params.id),
        binary: parsed.data.binary as SelectableToolInfo['id'],
        transport: createTransport(settings.transportMode),
        confirmUnmanaged: parsed.data.confirmUnmanaged ?? false,
        sudoPassword: parsed.data.sudoPassword,
        ephemeralSecrets: parsed.data.ephemeralSecrets,
      });
      res.json(out);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Tool uninstall failed' });
    }
  });

  app.post('/api/servers/:id/repair-tools', async (req: AuthenticatedRequest, res) => {
    const parsed = z
      .object({
        cleanupLegacy: z.boolean().optional(),
        sudoPassword: z.string().max(256).optional(),
        ephemeralSecrets: EphemeralSecretSchema.optional(),
      })
      .safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid repair request payload' });
      return;
    }
    try {
      const settings = db.getSettings(req.user!.workspaceId);
      const out = await repairServerTools({
        workspaceId: req.user!.workspaceId,
        userId: req.user!.id,
        userEmail: req.user!.email,
        serverId: String(req.params.id),
        transport: createTransport(settings.transportMode),
        cleanupLegacy: parsed.data.cleanupLegacy ?? false,
        sudoPassword: parsed.data.sudoPassword,
        ephemeralSecrets: parsed.data.ephemeralSecrets,
      });
      res.json(out);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Repair install failed' });
    }
  });

  app.post('/api/servers/:id/tool-help', async (req: AuthenticatedRequest, res) => {
    const parsed = z
      .object({
        binary: z.string().min(1),
        ephemeralSecrets: EphemeralSecretSchema.optional(),
      })
      .safeParse(req.body);
    if (!parsed.success || !TOOL_SPECS[parsed.data.binary]) {
      res.status(400).json({ error: `Unknown tool binary. Supported: ${CORE_TOOL_BINARIES.join(', ')}` });
      return;
    }
    const server = db.getServer(req.user!.workspaceId, String(req.params.id));
    const secrets = parsed.data.ephemeralSecrets ?? db.getServerDecryptedSecrets(req.user!.workspaceId, String(req.params.id));
    if (!server || !secrets) {
      res.status(404).json({ error: 'Server or credentials not available. Bind a server with valid credentials first.' });
      return;
    }
    const settings = db.getSettings(req.user!.workspaceId);
    const transport = createTransport(settings.transportMode);
    const spec = TOOL_SPECS[parsed.data.binary]!;
    try {
      const stdoutLines: string[] = [];
      const stderrLines: string[] = [];
      const result = await transport.runCommand(
        server,
        secrets,
        { binary: spec.binary, args: ['--help'], timeoutSec: 20, maxOutputBytes: 256 * 1024 },
        {
          onStdout: (line) => stdoutLines.push(line),
          onStderr: (line) => stderrLines.push(line),
        },
      );
      const output = [...stdoutLines, ...stderrLines].filter(Boolean).join('\n').trim();
      res.json({ binary: spec.binary, exitCode: result.exitCode, output: output || '(no output returned)' });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to fetch --help output over SSH' });
    }
  });

  // ---- Runs & Live Streaming ----
  const ReconItemPayloadSchema = z.object({
    key: z.string().min(1),
    kind: z.enum([
      'domain',
      'subdomain',
      'host',
      'ip',
      'port',
      'url',
      'endpoint',
      'js_file',
      'param',
      'secret',
      'tech',
      'dns_record',
      'email',
      'screenshot',
      'cloud_asset',
      'finding',
      'graph_edge',
    ]),
    value: z.string().min(1),
    rootDomain: z.string().optional(),
    source: z.string(),
    sources: z.array(z.string()),
    firstSeen: z.string(),
    metadata: z.record(z.string(), z.unknown()).optional(),
  });

  // ---- Workflow Webhook Trigger management (authenticated) ----
  app.get('/api/workflows/:id/webhook', (req: AuthenticatedRequest, res) => {
    const wf = db.getWorkflow(req.user!.workspaceId, String(req.params.id));
    if (!wf) {
      res.status(404).json({ error: 'Workflow not found' });
      return;
    }
    const wh = db.getOrCreateWorkflowWebhook(req.user!.workspaceId, wf.id);
    const logs = db.listWebhookRequestLogs(req.user!.workspaceId, wf.id, 25);
    res.json({
      workflowId: wh.workflowId,
      token: wh.token,
      webhookPath: `/api/webhooks/${wh.token}`,
      telegramWebhookPath: `/api/triggers/telegram/${wh.token}`,
      secretMasked: wh.secretMasked,
      newlyCreatedSecret: wh.newlyCreatedSecret,
      createdAt: wh.createdAt,
      rotatedAt: wh.rotatedAt,
      logs,
    });
  });

  app.post('/api/workflows/:id/webhook/rotate', (req: AuthenticatedRequest, res) => {
    const wf = db.getWorkflow(req.user!.workspaceId, String(req.params.id));
    if (!wf) {
      res.status(404).json({ error: 'Workflow not found' });
      return;
    }
    const rotated = db.rotateWorkflowWebhookSecret(req.user!.workspaceId, wf.id);
    res.json({
      workflowId: rotated.workflowId,
      token: rotated.token,
      webhookPath: `/api/webhooks/${rotated.token}`,
      telegramWebhookPath: `/api/triggers/telegram/${rotated.token}`,
      secret: rotated.secret,
      secretMasked: rotated.secretMasked,
      rotatedAt: rotated.rotatedAt,
    });
  });

  app.get('/api/workflows/:id/webhook/logs', (req: AuthenticatedRequest, res) => {
    const wf = db.getWorkflow(req.user!.workspaceId, String(req.params.id));
    if (!wf) {
      res.status(404).json({ error: 'Workflow not found' });
      return;
    }
    res.json({ logs: db.listWebhookRequestLogs(req.user!.workspaceId, wf.id, 50) });
  });

  app.get('/api/runs', (req: AuthenticatedRequest, res) => {
    const parsed = RunsQueryInputSchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid runs filter query' });
      return;
    }
    const wsId = req.user!.workspaceId;
    // Server-side workflow lock enforcement: verify every requested workflowId belongs to this workspace
    const requestedWfIds = Array.from(
      new Set([...(parsed.data.workflowIds ?? []), ...(parsed.data.workflowId ? [parsed.data.workflowId] : [])]),
    );
    if (requestedWfIds.length > 0) {
      const ownedWfIds = requestedWfIds.filter((wfId) => Boolean(db.getWorkflow(wsId, wfId)));
      if (ownedWfIds.length === 0) {
        res.json({
          runs: [],
          total: 0,
          limit: parsed.data.limit,
          offset: parsed.data.offset,
          hasMore: false,
          nextOffset: null,
        });
        return;
      }
      parsed.data.workflowIds = ownedWfIds;
      parsed.data.workflowId = ownedWfIds.length === 1 ? ownedWfIds[0] : undefined;
    }
    const result = db.queryRuns(wsId, parsed.data);
    res.json(result);
  });

  app.get('/api/runs/:id', (req: AuthenticatedRequest, res) => {
    const run = db.getRun(req.user!.workspaceId, String(req.params.id));
    if (!run) {
      res.status(404).json({ error: 'Run not found' });
      return;
    }
    res.json({ run });
  });

  app.post('/api/runs', async (req: AuthenticatedRequest, res) => {
    const bodySchema = z.object({
      graph: WorkflowGraphSchema,
      pinnedVersionId: z.string().nullable().optional(),
      mode: z.enum(['all', 'from_node', 'single_node']).optional().default('all'),
      targetNodeId: z.string().optional(),
      pinnedInput: z.array(ReconItemPayloadSchema).optional(),
      trigger: z.enum(['manual', 'schedule', 'webhook', 'telegram', 'whatsapp', 'api']).optional().default('manual'),
      ephemeralServerSecrets: EphemeralSecretMapSchema.optional(),
      ephemeralApiKeys: EphemeralApiKeysSchema.optional(),
      passiveOnly: z.boolean().optional(),
    });
    const parsed = bodySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid run request' });
      return;
    }
    try {
      // Decouple execution from editor revision counter (n8n Save vs Execute model):
      // only create the workflow record if it doesn't exist yet; never silently bump revision behind the editor.
      if (!db.getWorkflow(req.user!.workspaceId, parsed.data.graph.id)) {
        db.saveWorkflow(req.user!.workspaceId, parsed.data.graph);
      }
      const run = await startWorkflowRun({
        workspaceId: req.user!.workspaceId,
        userId: req.user!.id,
        userEmail: req.user!.email,
        graph: parsed.data.graph,
        pinnedVersionId: parsed.data.pinnedVersionId ?? undefined,
        mode: parsed.data.mode,
        targetNodeId: parsed.data.targetNodeId,
        pinnedInput: parsed.data.pinnedInput,
        trigger: parsed.data.trigger,
        ephemeralServerSecrets: parsed.data.ephemeralServerSecrets,
        ephemeralApiKeys: parsed.data.ephemeralApiKeys,
        passiveOnly: parsed.data.passiveOnly,
      });
      res.status(202).json({ run });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to start workflow run' });
    }
  });

  /**
   * Re-runs a historical run using the exact same workflow version (default for reproducibility).
   * Returns a clear error if the run is still active, or if its workflow or bound server was removed.
   */
  app.post('/api/runs/:id/rerun', async (req: AuthenticatedRequest, res) => {
    const workspaceId = req.user!.workspaceId;
    const sourceRun = db.getRun(workspaceId, String(req.params.id));
    if (!sourceRun) {
      res.status(404).json({ error: 'Original run was not found.' });
      return;
    }
    if (sourceRun.status === 'running' || sourceRun.status === 'queued') {
      res.status(409).json({ error: 'Cannot re-run while this execution is still in progress.' });
      return;
    }
    const wf = db.getWorkflow(workspaceId, sourceRun.workflowId);
    if (!wf) {
      res.status(404).json({
        error: `Workflow "${sourceRun.workflowName}" has been deleted and can no longer be re-run.`,
      });
      return;
    }

    const ephParsed = EphemeralSecretMapSchema.safeParse(req.body?.ephemeralServerSecrets);
    const targetGraph = sourceRun.graphSnapshot ?? wf;

    // Verify any bound servers still exist so the user gets an explicit message
    const existingServerIds = new Set(db.listServers(workspaceId).map((s) => s.id));
    for (const node of targetGraph.nodes) {
      if (node.data.serverId && !existingServerIds.has(node.data.serverId)) {
        res.status(400).json({
          error: `A server bound to node "${node.data.label}" was removed. Rebind that node in "${wf.name}" before re-running.`,
        });
        return;
      }
    }

    try {
      const hasPinnedVersion = Boolean(
        sourceRun.versionId && db.getWorkflowVersion(workspaceId, wf.id, sourceRun.versionId),
      );
      const run = await startWorkflowRun({
        workspaceId,
        userId: req.user!.id,
        userEmail: req.user!.email,
        graph: hasPinnedVersion ? wf : { ...targetGraph, id: wf.id, name: wf.name, scope: wf.scope, settings: wf.settings },
        pinnedVersionId: hasPinnedVersion ? sourceRun.versionId : undefined,
        trigger: 'manual',
        ephemeralServerSecrets: ephParsed.success ? ephParsed.data : undefined,
      });
      res.status(202).json({ run });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to re-run workflow' });
    }
  });

  app.post('/api/runs/:id/retry', async (req: AuthenticatedRequest, res) => {
    const ephParsed = EphemeralSecretMapSchema.safeParse(req.body?.ephemeralServerSecrets);
    try {
      const run = await retryFromFailedNode({
        workspaceId: req.user!.workspaceId,
        runId: String(req.params.id),
        userId: req.user!.id,
        userEmail: req.user!.email,
        ephemeralServerSecrets: ephParsed.success ? ephParsed.data : undefined,
      });
      res.status(202).json({ run });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to retry from failed node' });
    }
  });

  app.post('/api/runs/:id/pause', (req, res) => {
    res.json({ ok: pauseRun(String(req.params.id)) });
  });

  app.post('/api/runs/:id/resume', (req, res) => {
    res.json({ ok: resumeRun(String(req.params.id)) });
  });

  app.post('/api/runs/:id/stop', (req: AuthenticatedRequest, res) => {
    const runId = String(req.params.id);
    const run = db.getRun(req.user!.workspaceId, runId);
    if (!run) {
      res.status(404).json({ error: 'Run not found' });
      return;
    }
    const force = req.body?.force === true;
    res.json({ ok: stopRun(runId, { force, workspaceId: req.user!.workspaceId }), force });
  });

  app.post('/api/runs/:id/sign-job', (req: AuthenticatedRequest, res) => {
    const runId = String(req.params.id);
    const requestId = typeof req.body?.requestId === 'string' ? req.body.requestId : '';
    if (!requestId) {
      res.status(400).json({ error: 'Missing requestId' });
      return;
    }
    const verdict = submitSignedRunJob(req.user!.workspaceId, runId, requestId, req.body?.signedJob);
    if (!verdict.ok) {
      res.status(verdict.status).json({ error: verdict.error });
      return;
    }
    res.json({ ok: true });
  });

  app.get('/api/runs/:id/stream', (req: AuthenticatedRequest, res) => {
    const runId = String(req.params.id);
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();

    const persisted = db.getRun(req.user!.workspaceId, runId);
    if (persisted) {
      res.write(`data: ${JSON.stringify({ type: 'snapshot', runId, payload: persisted })}\n\n`);
    }

    const unsub = subscribeRun(runId, (evt) => {
      res.write(`data: ${JSON.stringify(evt)}\n\n`);
    });
    const ping = setInterval(() => res.write(': ping\n\n'), 15000);
    req.on('close', () => {
      clearInterval(ping);
      unsub();
    });
  });

  // ---- JS Sandbox Server Test Route ----
  app.post('/api/sandbox/js', async (req: AuthenticatedRequest, res) => {
    const parsed = z
      .object({
        code: z.string().min(1).max(50000),
        items: z.array(ReconItemPayloadSchema).max(5000),
        timeoutMs: z.number().int().min(100).max(5000).optional().default(5000),
      })
      .safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid JS sandbox payload' });
      return;
    }
    try {
      const result = await runJsInNodeSandbox(parsed.data.code, {
        items: parsed.data.items,
        timeoutMs: parsed.data.timeoutMs,
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'JS sandbox execution failed' });
    }
  });

  // ---- Settings & Audit Logs ----
  app.get('/api/settings', (req: AuthenticatedRequest, res) => {
    res.json({
      settings: db.getSettings(req.user!.workspaceId),
      auditLogs: db.listAuditLogs(req.user!.workspaceId, 100),
      migrationReport: db.getMigrationReport(),
    });
  });

  app.post('/api/settings/retention/dry-run', (req: AuthenticatedRequest, res) => {
    const parsed = z
      .object({
        maxRunsPerWorkflow: z.coerce.number().int().min(10).max(5000),
        maxRunAgeDays: z.coerce.number().int().min(1).max(3650),
      })
      .safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid retention settings' });
      return;
    }
    const preview = db.previewRetentionDryRun(req.user!.workspaceId, parsed.data);
    res.json(preview);
  });

  app.put('/api/settings', (req: AuthenticatedRequest, res) => {
    const parsed = z
      .object({
        transportMode: z.enum(['mock', 'ssh']).optional(),
        rateLimits: z
          .object({
            subfinderRate: z.number().int().min(1).max(500),
            nucleiRate: z.number().int().min(1).max(300),
            nucleiConcurrency: z.number().int().min(1).max(100),
            gauThreads: z.number().int().min(1).max(20),
            httpxThreads: z.number().int().min(1).max(100),
            defaultTimeoutSec: z.number().int().min(30).max(3600),
            maxOutputMb: z.number().int().min(1).max(100),
            perServerConcurrency: z.number().int().min(1).max(16),
          })
          .optional(),
        retention: z
          .object({
            maxRunsPerWorkflow: z.coerce.number().int().min(10).max(5000),
            maxRunAgeDays: z.coerce.number().int().min(1).max(3650),
          })
          .optional(),
      })
      .safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid settings' });
      return;
    }
    if (parsed.data.transportMode === 'mock' && !isMockTransportAllowed()) {
      res.status(403).json({
        error: 'Mock transport is disabled in production. Set RECONFLOW_ALLOW_MOCK=true for automated tests.',
      });
      return;
    }
    const updated = db.updateSettings(req.user!.workspaceId, parsed.data);
    db.appendAuditLog({
      workspaceId: req.user!.workspaceId,
      userId: req.user!.id,
      userEmail: req.user!.email,
      runId: null,
      nodeId: null,
      serverId: null,
      serverName: null,
      action: 'settings.update',
      commandRedacted: `transport=${updated.transportMode}, perServerConcurrency=${updated.rateLimits.perServerConcurrency}, retention=${updated.retention.maxRunsPerWorkflow}runs/${updated.retention.maxRunAgeDays}d`,
    });
    res.json({ settings: updated });
  });

  app.get('/api/audit-logs', (req: AuthenticatedRequest, res) => {
    res.json({ auditLogs: db.listAuditLogs(req.user!.workspaceId, 150) });
  });

  // ---- Optional Self-Host Kali Toolbox Management (never exposed in PUBLIC_MODE=true) ----
  const requireSelfHostToolboxAdmin = (req: AuthenticatedRequest, res: express.Response): boolean => {
    if (appConfig.publicMode) {
      res.status(403).json({ error: 'Kali toolbox is strictly self-host only and disabled in PUBLIC_MODE=true.' });
      return false;
    }
    if (appConfig.authMode === 'password' && !adminGate.isRequestUnlocked(req)) {
      res.status(401).json({ error: 'Administrator unlock required to modify toolbox settings.' });
      return false;
    }
    return true;
  };

  app.get('/api/toolbox/status', (req: AuthenticatedRequest, res) => {
    if (appConfig.publicMode) {
      res.status(404).json({ error: 'Toolbox is not available in public mode.' });
      return;
    }
    if (appConfig.toolboxEnabled) {
      syncToolboxBootstrap(appConfig, req.user!.workspaceId);
    }
    res.json(getToolboxStatus(appConfig, req.user!.workspaceId));
  });

  app.put('/api/toolbox/workspace-access', (req: AuthenticatedRequest, res) => {
    if (!requireSelfHostToolboxAdmin(req, res)) return;
    const parsed = z.object({ enabled: z.boolean() }).safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Boolean "enabled" field is required.' });
      return;
    }
    const existing =
      db.getBuiltinToolboxServer(req.user!.workspaceId) ??
      (appConfig.toolboxEnabled
        ? syncToolboxBootstrap(appConfig, req.user!.workspaceId).server
        : null);
    if (!existing) {
      res.status(404).json({
        error: 'Kali toolbox is not enabled in this deployment. Start ReconFlow with docker-compose.toolbox.yml and TOOLBOX_ENABLED=true.',
      });
      return;
    }
    const updated = db.updateToolboxServerSettings(req.user!.workspaceId, existing.id, {
      workspaceEnabled: parsed.data.enabled,
    });
    db.appendAuditLog({
      workspaceId: req.user!.workspaceId,
      userId: req.user!.id,
      userEmail: req.user!.email,
      runId: null,
      nodeId: null,
      serverId: existing.id,
      serverName: existing.name,
      action: 'toolbox.workspace_access',
      commandRedacted: `toolbox workspaceEnabled=${parsed.data.enabled}`,
    });
    res.json({ status: getToolboxStatus(appConfig, req.user!.workspaceId), server: updated });
  });

  app.put('/api/toolbox/settings', (req: AuthenticatedRequest, res) => {
    if (!requireSelfHostToolboxAdmin(req, res)) return;
    const parsed = z
      .object({
        allowRawSockets: z.boolean().optional(),
        allowInternalTargets: z.boolean().optional(),
      })
      .safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid toolbox settings payload.' });
      return;
    }
    const existing =
      db.getBuiltinToolboxServer(req.user!.workspaceId) ??
      (appConfig.toolboxEnabled
        ? syncToolboxBootstrap(appConfig, req.user!.workspaceId).server
        : null);
    if (!existing) {
      res.status(404).json({ error: 'Kali toolbox server is not attached to this workspace yet.' });
      return;
    }
    const updated = db.updateToolboxServerSettings(req.user!.workspaceId, existing.id, parsed.data);
    db.appendAuditLog({
      workspaceId: req.user!.workspaceId,
      userId: req.user!.id,
      userEmail: req.user!.email,
      runId: null,
      nodeId: null,
      serverId: existing.id,
      serverName: existing.name,
      action: 'toolbox.settings',
      commandRedacted: `allowRawSockets=${updated?.toolboxAllowRawSockets ?? false}, allowInternalTargets=${updated?.toolboxAllowInternalTargets ?? false}`,
    });
    res.json({ status: getToolboxStatus(appConfig, req.user!.workspaceId), server: updated });
  });

  app.post('/api/toolbox/restart', (req: AuthenticatedRequest, res) => {
    if (!requireSelfHostToolboxAdmin(req, res)) return;
    const status = getToolboxStatus(appConfig, req.user!.workspaceId);
    res.json({
      ok: true,
      requiresHostCommand: true,
      command: status.restartCommand,
      message: 'ReconFlow never mounts the Docker socket. Run this command on your Docker host to restart the toolbox container.',
    });
  });

  app.post('/api/toolbox/upgrade', (req: AuthenticatedRequest, res) => {
    if (!requireSelfHostToolboxAdmin(req, res)) return;
    const status = getToolboxStatus(appConfig, req.user!.workspaceId);
    res.json({
      ok: true,
      requiresHostCommand: true,
      command: status.upgradeCommand,
      message: 'ReconFlow never mounts the Docker socket. Run this command on your Docker host to pull and restart the latest Kali toolbox image.',
    });
  });

  app.post('/api/toolbox/wipe-data', (req: AuthenticatedRequest, res) => {
    if (!requireSelfHostToolboxAdmin(req, res)) return;
    try {
      const result = wipeToolboxDataDirectory(appConfig);
      db.appendAuditLog({
        workspaceId: req.user!.workspaceId,
        userId: req.user!.id,
        userEmail: req.user!.email,
        runId: null,
        nodeId: null,
        serverId: null,
        serverName: 'Kali toolbox (container)',
        action: 'toolbox.wipe_data',
        commandRedacted: `removed=${result.removedEntries}`,
      });
      res.json({ ...result, status: getToolboxStatus(appConfig, req.user!.workspaceId) });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to wipe toolbox data' });
    }
  });

  app.get('/api/toolbox/download-data', (req: AuthenticatedRequest, res) => {
    if (!requireSelfHostToolboxAdmin(req, res)) return;
    const archive = collectToolboxDataArchiveJson(appConfig);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="reconflow-toolbox-data-index-${new Date().toISOString().slice(0, 10)}.json"`,
    );
    res.json(archive);
  });

  const httpServer = http.createServer(app);
  // Mount outbound-only Agent WebSocket Relay at /agent/connect
  agentRelay.attach(httpServer);

  // Ensure unknown /api/* paths always return JSON 404 instead of SPA index.html
  app.all('/api/*', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found' });
  });

  // ---- Temporary Landing Page Preview at /landing ----
  const landingDistDir = path.resolve(process.cwd(), 'apps', 'landing', 'dist');
  if (fs.existsSync(landingDistDir)) {
    app.use((req, res, next) => {
      const [pathname, query] = req.originalUrl.split('?');
      if (pathname === '/landing') {
        res.redirect(302, query ? `/landing/?${query}` : '/landing/');
        return;
      }
      next();
    });
    app.use('/landing', express.static(landingDistDir));
    app.get('/landing/*', (_req, res) => {
      res.sendFile(path.join(landingDistDir, 'index.html'));
    });
  }

  // ---- Frontend Serving (Vite dev middleware or built dist/) ----
  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const disableHmr = process.env.DISABLE_HMR === 'true';
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: !disableHmr,
        ws: { server: httpServer },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexPath = path.join(distDir, 'index.html');
      if (fs.existsSync(indexPath)) {
        res.sendFile(indexPath);
      } else {
        res.status(404).send('Build dist/ not found.');
      }
    });
  }

  httpServer.listen(PORT, appConfig.bindHost, () => {
    const storage = db.getStorageDiagnostics();
    console.log(
      `[ReconFlow] listening on http://${appConfig.bindHost}:${PORT} (${IS_PROD ? 'prod' : 'dev'}, dbEngine=${appConfig.databaseEngine}, publicMode=${appConfig.publicMode}, sshAllowed=${appConfig.allowBackendSsh}, fallbackDb=${storage.dbPath})`,
    );
  });

  // Graceful shutdown for Docker (`docker stop` / SIGTERM) and Ctrl+C (SIGINT):
  // stop cron scheduler, close agent WebSocket relay, drain HTTP server, close PG pool/LISTEN, and checkpoint SQLite.
  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[ReconFlow] received ${signal}; shutting down cleanly...`);
    stopScheduler();
    agentRelay.close();
    attachRealtimeHub(null);

    const closeStorage = async () => {
      if (pgRealtimeHub) {
        try {
          await pgRealtimeHub.close();
        } catch {
          // ignore
        }
      }
      if (pgPool) {
        try {
          await closePgPool(pgPool);
        } catch {
          // ignore
        }
      }
      db.checkpointAndClose();
    };

    const forceTimer = setTimeout(() => {
      void closeStorage().finally(() => process.exit(0));
    }, 10_000);
    forceTimer.unref?.();
    httpServer.close(() => {
      clearTimeout(forceTimer);
      void closeStorage().finally(() => process.exit(0));
    });
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

bootstrap().catch((err) => {
  const hint = formatPgStartupErrorHint(err);
  if (hint) {
    console.error(hint);
  }
  console.error('[ReconFlow] fatal startup error:', err);
  process.exit(1);
});
