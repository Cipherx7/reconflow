import express from 'express';
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import { createServer as createViteServer } from 'vite';
import { z } from 'zod';
import crypto from 'node:crypto';
import {
  AuthLoginSchema,
  AuthRegisterSchema,
  CreateServerSchema,
  CreateWorkflowSchema,
  ReplaceServerSecretSchema,
  UpdateServerSchema,
  WorkflowGraphSchema,
  WorkflowSettingsSchema,
} from './src/shared/schemas';
import { parseAndPreviewWorkflowImport } from './src/shared/envelope';
import { CORE_TOOL_BINARIES, TOOL_SPECS } from './src/shared/nodes';
import { buildTemplates } from './src/shared/templates';
import { validateScheduleExpression } from './src/shared/cron';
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
import {
  buildWorkflowSummary,
  buildWorkspaceSnapshot,
  emitWorkspaceSnapshot,
  emitWorkspaceWorkflowUpdate,
  pauseRun,
  recordWorkspaceActivity,
  recoverRunningRuns,
  resumeRun,
  retryFromFailedNode,
  startWorkflowRun,
  stopActiveRunsForWorkflow,
  stopRun,
  subscribeRun,
  subscribeWorkspace,
} from './src/server/engine';
import { getNextCronDate } from './src/shared/cron';
import { startScheduler, stopScheduler } from './src/server/scheduler';
import {
  checkAllServerTools,
  ensureToolInstalled,
  generateManualSetupScript,
  getConnectionReport,
  getOnboardingSession,
  getPreflightReport,
  runConnectionProbe,
  runPreflightCheck,
  runServerOnboarding,
  skipFailedOnboardingStep,
  submitOnboardingSudoPassword,
  subscribeOnboarding,
} from './src/server/onboarding';
import type { SelectableToolInfo } from './src/shared/onboardingLogic';
import { createTransport } from './src/server/transport';

const PORT = Number(process.env.PORT || 3000);
const IS_PROD = process.env.NODE_ENV === 'production';

async function bootstrap() {
  // Recover any detached runs left active before a restart, then start the cron scheduler
  void recoverRunningRuns().catch((err) => console.error('[ReconFlow] recovery error:', err));
  startScheduler(30_000);

  const app = express();
  app.set('trust proxy', 1);

  // Security headers (compatible with AI Studio preview iframe)
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    next();
  });

  // CORS allowlist for split frontend/backend deployments (Vercel frontend + persistent Node/SSH backend)
  const defaultAllowedOrigins = ['https://reconflow-ruddy.vercel.app'];
  const envAllowedOrigins = (process.env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((o) => o.trim().replace(/\/+$/, ''))
    .filter(Boolean);
  const allowedOrigins = Array.from(new Set([...defaultAllowedOrigins, ...envAllowedOrigins]));
  app.use((req, res, next) => {
    const origin = typeof req.headers.origin === 'string' ? req.headers.origin.replace(/\/+$/, '') : '';
    if (origin && (allowedOrigins.includes('*') || allowedOrigins.includes(origin))) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Content-Type,Authorization,If-Match,X-Requested-With,X-ReconFlow-Workspace,X-ReconFlow-Tab-Id',
      );
      res.setHeader('Access-Control-Max-Age', '86400');
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  app.use(express.json({ limit: '1mb' }));

  const apiLimiter = createRateLimiter(360, 60_000);
  const authLimiter = createRateLimiter(30, 60_000);

  const EphemeralSecretSchema = z.object({
    secret: z.string().max(65536).default(''),
    passphrase: z.string().max(4096).default(''),
    providerConfigYaml: z.string().max(65536).default(''),
  });
  const EphemeralSecretMapSchema = z.record(z.string(), EphemeralSecretSchema);

  // ---- Health ----
  app.get('/api/health', (_req, res) => {
    const storage = db.getStorageDiagnostics();
    res.json({
      ok: true,
      service: 'reconflow',
      deploymentMode: storage.deploymentMode,
      storage: {
        engine: storage.engine,
        persistent: storage.persistent,
        walMode: storage.walMode,
      },
      uptimeSec: Math.floor(process.uptime()),
      time: new Date().toISOString(),
    });
  });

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

  // ---- Protected API middleware ----
  app.use('/api', apiLimiter, resolveWorkspaceAuth, csrfProtection);

  // ---- Bootstrap payload ----
  app.get('/api/bootstrap', (req: AuthenticatedRequest, res) => {
    const ws = req.user!.workspaceId;
    const servers = db.listServers(ws);
    const workflows = db.listWorkflows(ws);
    const runs = db.listRuns(ws, 50);
    const settings = db.getSettings(ws);
    const auditLogs = db.listAuditLogs(ws, 100);
    const workspaceSnapshot = buildWorkspaceSnapshot(ws);
    const templates = buildTemplates(null, null);
    const storage = db.getStorageDiagnostics();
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
      allowMockTransport: isMockTransportAllowed(),
      deploymentMode: storage.deploymentMode,
      storage,
    });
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
      applyDefaultServerToNodes: z.boolean().optional(),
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
        applyDefaultServerToNodes: parsed.data.applyDefaultServerToNodes,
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

  // ---- Servers & Credentials ----
  app.get('/api/servers', (req: AuthenticatedRequest, res) => {
    res.json({ servers: db.listServers(req.user!.workspaceId) });
  });

  app.post('/api/servers', (req: AuthenticatedRequest, res) => {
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
    res.json({ ok: true });
  });

  // ---- Guided Onboarding & Connection Checks (Stages A-H) ----
  const ToolIdEnum = z.enum(['go', 'subfinder', 'amass', 'gau', 'nuclei', 'dnsrecon', 'httpx', 'theHarvester']);

  app.post('/api/servers/:id/check-connection', async (req: AuthenticatedRequest, res) => {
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
        onLog: (_lvl, msg) => logs.push(msg),
      });
      const updated = db.getServer(req.user!.workspaceId, server.id);
      res.json({ server: updated, tool: info, logs });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Tool update failed', logs });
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
    kind: z.enum(['domain', 'subdomain', 'host', 'ip', 'url', 'dns_record', 'email', 'finding', 'graph_edge']),
    value: z.string().min(1),
    rootDomain: z.string().optional(),
    source: z.string(),
    sources: z.array(z.string()),
    firstSeen: z.string(),
    metadata: z.record(z.string(), z.unknown()).optional(),
  });

  app.get('/api/runs', (req: AuthenticatedRequest, res) => {
    const workflowId = typeof req.query.workflowId === 'string' ? req.query.workflowId : undefined;
    res.json({ runs: db.listRuns(req.user!.workspaceId, 60, workflowId) });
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
      mode: z.enum(['all', 'from_node', 'single_node']).optional().default('all'),
      targetNodeId: z.string().optional(),
      pinnedInput: z.array(ReconItemPayloadSchema).optional(),
      trigger: z.enum(['manual', 'schedule', 'api']).optional().default('manual'),
      ephemeralServerSecrets: EphemeralSecretMapSchema.optional(),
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
        mode: parsed.data.mode,
        targetNodeId: parsed.data.targetNodeId,
        pinnedInput: parsed.data.pinnedInput,
        trigger: parsed.data.trigger,
        ephemeralServerSecrets: parsed.data.ephemeralServerSecrets,
      });
      res.status(202).json({ run });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to start workflow run' });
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
    });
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
      commandRedacted: `transport=${updated.transportMode}, perServerConcurrency=${updated.rateLimits.perServerConcurrency}`,
    });
    res.json({ settings: updated });
  });

  app.get('/api/audit-logs', (req: AuthenticatedRequest, res) => {
    res.json({ auditLogs: db.listAuditLogs(req.user!.workspaceId, 150) });
  });

  const httpServer = http.createServer(app);

  // Ensure unknown /api/* paths always return JSON 404 instead of SPA index.html
  app.all('/api/*', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found' });
  });

  // ---- Frontend Serving (Vite dev middleware or built dist/) ----
  if (!IS_PROD) {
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

  httpServer.listen(PORT, '0.0.0.0', () => {
    const storage = db.getStorageDiagnostics();
    console.log(
      `[ReconFlow] listening on http://0.0.0.0:${PORT} (${IS_PROD ? 'prod' : 'dev'}, mode=${storage.deploymentMode}, db=${storage.dbPath})`,
    );
  });

  // Graceful shutdown for Docker (`docker stop` / SIGTERM) and Ctrl+C (SIGINT):
  // stop cron scheduler, drain HTTP server, and checkpoint SQLite WAL cleanly.
  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[ReconFlow] received ${signal}; shutting down cleanly...`);
    stopScheduler();
    const forceTimer = setTimeout(() => {
      try {
        db.checkpointAndClose();
      } finally {
        process.exit(0);
      }
    }, 10_000);
    forceTimer.unref?.();
    httpServer.close(() => {
      clearTimeout(forceTimer);
      db.checkpointAndClose();
      process.exit(0);
    });
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

bootstrap().catch((err) => {
  console.error('[ReconFlow] fatal startup error:', err);
  process.exit(1);
});
