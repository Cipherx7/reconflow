import express from 'express';
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import { createServer as createViteServer } from 'vite';
import { z } from 'zod';
import {
  AuthLoginSchema,
  AuthRegisterSchema,
  CreateServerSchema,
  CreateWorkflowSchema,
  ReplaceServerSecretSchema,
  WorkflowGraphSchema,
  WorkflowSettingsSchema,
} from './src/shared/schemas';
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
import { db } from './src/server/db';
import {
  buildWorkflowSummary,
  buildWorkspaceSnapshot,
  emitWorkspaceWorkflowUpdate,
  pauseRun,
  recordWorkspaceActivity,
  recoverRunningRuns,
  resumeRun,
  retryFromFailedNode,
  startWorkflowRun,
  stopRun,
  subscribeRun,
  subscribeWorkspace,
} from './src/server/engine';
import { startScheduler } from './src/server/scheduler';
import {
  checkAllServerTools,
  ensureToolInstalled,
  getOnboardingSession,
  runServerOnboarding,
  subscribeOnboarding,
} from './src/server/onboarding';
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

  app.use(express.json({ limit: '2mb' }));

  const apiLimiter = createRateLimiter(360, 60_000);
  const authLimiter = createRateLimiter(30, 60_000);

  // ---- Health ----
  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, service: 'reconflow', time: new Date().toISOString() });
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
    res.json({
      hasRegisteredUsers: userCount > 0,
      authenticated: Boolean(user) || userCount === 0,
      previewMode: !user && userCount === 0,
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
    const primarySrv = servers[0]?.id ?? 'srv-recon-01';
    const secondarySrv = servers[1]?.id ?? primarySrv;
    const templates = buildTemplates(primarySrv, secondarySrv);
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

  app.get('/api/workspace/activities', (req: AuthenticatedRequest, res) => {
    const limit = Math.min(100, Math.max(1, Number(req.query.limit || 40)));
    res.json({ activities: db.listActivities(req.user!.workspaceId, limit) });
  });

  app.get('/api/workspace/stream', (req: AuthenticatedRequest, res) => {
    const wsId = req.user!.workspaceId;
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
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

  app.put('/api/workflows/:id', (req: AuthenticatedRequest, res) => {
    const parsed = WorkflowGraphSchema.safeParse({ ...req.body, id: req.params.id });
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid workflow graph' });
      return;
    }
    const saved = db.saveWorkflow(req.user!.workspaceId, parsed.data);
    emitWorkspaceWorkflowUpdate(req.user!.workspaceId, saved.id);
    res.json({ workflow: saved, summary: buildWorkflowSummary(req.user!.workspaceId, saved) });
  });

  app.put('/api/workflows/:id/settings', (req: AuthenticatedRequest, res) => {
    const bodySchema = z.object({
      name: z.string().min(1).max(120).optional(),
      description: z.string().max(1000).optional(),
      targetLabel: z.string().max(120).optional(),
      settings: WorkflowSettingsSchema,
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
    const updated = db.updateWorkflowSettings(
      req.user!.workspaceId,
      String(req.params.id),
      parsed.data.settings,
      {
        name: parsed.data.name,
        description: parsed.data.description,
        targetLabel: parsed.data.targetLabel,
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

  app.post('/api/workflows/:id/run', async (req: AuthenticatedRequest, res) => {
    const wf = db.getWorkflow(req.user!.workspaceId, String(req.params.id));
    if (!wf) {
      res.status(404).json({ error: 'Workflow not found' });
      return;
    }
    try {
      const run = await startWorkflowRun({
        workspaceId: req.user!.workspaceId,
        userId: req.user!.id,
        userEmail: req.user!.email,
        graph: wf,
        trigger: 'manual',
      });
      res.status(202).json({ run, summary: buildWorkflowSummary(req.user!.workspaceId, wf) });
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
      parsed.data.secret,
      parsed.data.passphrase,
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

  // ---- Onboarding & Tool Management ----
  app.post('/api/servers/:id/onboard', (req: AuthenticatedRequest, res) => {
    const serverId = String(req.params.id);
    const server = db.getServer(req.user!.workspaceId, serverId);
    if (!server) {
      res.status(404).json({ error: 'Server not found' });
      return;
    }
    const bodySchema = z.object({
      acceptNewHostKey: z.boolean().optional().default(true),
      fromStepIndex: z.number().int().min(0).max(7).optional().default(0),
    });
    const parsed = bodySchema.safeParse(req.body ?? {});
    const opts = parsed.success ? parsed.data : { acceptNewHostKey: true, fromStepIndex: 0 };
    const settings = db.getSettings(req.user!.workspaceId);
    const transport = createTransport(settings.transportMode);

    void runServerOnboarding({
      workspaceId: req.user!.workspaceId,
      userId: req.user!.id,
      userEmail: req.user!.email,
      serverId,
      transport,
      acceptNewHostKey: opts.acceptNewHostKey,
      fromStepIndex: opts.fromStepIndex,
    });

    res.status(202).json({ ok: true, serverId });
  });

  app.get('/api/servers/:id/onboard/status', (req: AuthenticatedRequest, res) => {
    const session = getOnboardingSession(String(req.params.id));
    res.json({ session });
  });

  app.get('/api/servers/:id/onboard/stream', (req: AuthenticatedRequest, res) => {
    const serverId = String(req.params.id);
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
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
    try {
      const settings = db.getSettings(req.user!.workspaceId);
      const server = await checkAllServerTools({
        workspaceId: req.user!.workspaceId,
        serverId: String(req.params.id),
        transport: createTransport(settings.transportMode),
      });
      res.json({ server });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Tool check failed' });
    }
  });

  app.post('/api/servers/:id/update-tool', async (req: AuthenticatedRequest, res) => {
    const parsed = z.object({ binary: z.string().min(1) }).safeParse(req.body);
    if (!parsed.success || !TOOL_SPECS[parsed.data.binary]) {
      res.status(400).json({ error: `Unknown tool binary. Supported: ${CORE_TOOL_BINARIES.join(', ')}` });
      return;
    }
    const server = db.getServer(req.user!.workspaceId, String(req.params.id));
    const secrets = db.getServerDecryptedSecrets(req.user!.workspaceId, String(req.params.id));
    if (!server || !secrets) {
      res.status(404).json({ error: 'Server not found' });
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
    });
    const parsed = bodySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid run request' });
      return;
    }
    try {
      db.saveWorkflow(req.user!.workspaceId, parsed.data.graph);
      const run = await startWorkflowRun({
        workspaceId: req.user!.workspaceId,
        userId: req.user!.id,
        userEmail: req.user!.email,
        graph: parsed.data.graph,
        mode: parsed.data.mode,
        targetNodeId: parsed.data.targetNodeId,
        pinnedInput: parsed.data.pinnedInput,
        trigger: parsed.data.trigger,
      });
      res.status(202).json({ run });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to start workflow run' });
    }
  });

  app.post('/api/runs/:id/retry', async (req: AuthenticatedRequest, res) => {
    try {
      const run = await retryFromFailedNode({
        workspaceId: req.user!.workspaceId,
        runId: String(req.params.id),
        userId: req.user!.id,
        userEmail: req.user!.email,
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

  app.post('/api/runs/:id/stop', (req, res) => {
    res.json({ ok: stopRun(String(req.params.id)) });
  });

  app.get('/api/runs/:id/stream', (req: AuthenticatedRequest, res) => {
    const runId = String(req.params.id);
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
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
    console.log(`[ReconFlow] listening on http://0.0.0.0:${PORT} (${IS_PROD ? 'prod' : 'dev'})`);
  });
}

bootstrap().catch((err) => {
  console.error('[ReconFlow] fatal startup error:', err);
  process.exit(1);
});
