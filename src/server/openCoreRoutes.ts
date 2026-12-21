// SPDX-License-Identifier: AGPL-3.0-only
/**
 * ReconFlow Open-Core API Routes (Licensing, Entitlements, Billing, Orgs,
 * Engagements, Approvals, Telemetry, Vendor Admin Console & Workflow File Explorer).
 */

import crypto from 'node:crypto';
import type { Express, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import {
  PLAN_IDS,
  PLAN_LIST,
  PLANS_CONFIG,
  type BillingInterval,
  type CurrencyCode,
  type FeatureKey,
  type PlanId,
} from '../../packages/entitlements/plans.config';
import {
  checkSeatAddition,
  evaluateFeatureGate,
  hasFeature,
  limitFor,
} from '../../packages/entitlements/index';
import { loadEnterpriseExtensions } from '../../packages/entitlements/eeBridge';
import { signLicenseKey } from '../../packages/license/index';
import {
  createBillingProvider,
  exportInvoicesCsv,
  reconcileSettlements,
  renderPrintableInvoiceHtml,
  RazorpayBillingProvider,
} from '../../packages/billing/index';
import { db } from './db';
import { RunsQueryInputSchema } from '../shared/runsQuery';
import { createRateLimiter, type AuthenticatedRequest } from './auth';
import { OpenCoreStore, ROLE_RANK, type OrgRole } from './orgs/openCoreStore';
import {
  buildVirtualTree,
  FileExplorerStore,
  MAX_PREVIEW_BYTES,
} from './explorer/fileExplorer';

interface RawBodyReq extends Request {
  rawBody?: string | Buffer;
}

export function mountOpenCoreRoutes(
  app: Express,
  deps: {
    resolveWorkspaceAuth: (req: AuthenticatedRequest, res: Response, next: NextFunction) => void;
    csrfProtection: (req: Request, res: Response, next: NextFunction) => void;
  },
): { openCore: OpenCoreStore; explorer: FileExplorerStore } {
  const openCore = new OpenCoreStore(db.getRawDatabase());
  const explorer = new FileExplorerStore(db.getRawDatabase());
  const billingProvider = createBillingProvider(process.env);
  const downloadLimiter = createRateLimiter(60, 60_000);

  // Guard for vendor admin endpoints: requires VENDOR_ADMIN_TOKEN header in production.
  const requireVendorAdmin = (req: Request, res: Response, next: NextFunction): void => {
    const configuredToken = (process.env.VENDOR_ADMIN_TOKEN || '').trim();
    const provided = String(req.headers['x-vendor-admin-token'] || '').trim();
    if (configuredToken) {
      const a = Buffer.from(configuredToken, 'utf8');
      const b = Buffer.from(provided, 'utf8');
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
        res.status(403).json({ error: 'Vendor admin token invalid or missing.' });
        return;
      }
      next();
      return;
    }
    if (process.env.NODE_ENV === 'production') {
      res.status(403).json({ error: 'Configure VENDOR_ADMIN_TOKEN on the server to access the vendor admin console.' });
      return;
    }
    next();
  };

  // Helper: enforce feature gate server-side
  const enforceFeature = (req: AuthenticatedRequest, res: Response, feature: FeatureKey): boolean => {
    const wsId = req.user!.workspaceId;
    const ent = openCore.resolveEntitlementsForWorkspace(wsId);
    const check = evaluateFeatureGate(ent, feature);
    if (!check.allowed) {
      res.status(check.denial.statusCode).json(check.denial);
      return false;
    }
    return true;
  };

  // ---- PUBLIC: Plans & Enterprise Sales Form ----
  app.get('/api/plans', (_req, res) => {
    res.json({
      plans: PLAN_LIST,
      billingProvider: billingProvider.id,
      billingCapabilities: billingProvider.capabilities,
      taxMode: process.env.TAX_MODE || billingProvider.capabilities.defaultTaxMode,
      mode: (process.env.RAZORPAY_KEY_ID || '').startsWith('rzp_live_') ? 'live' : 'test',
    });
  });

  app.post('/api/sales/inquiry', deps.csrfProtection, (req, res) => {
    const schema = z.object({
      name: z.string().min(1).max(120),
      email: z.string().email().max(180),
      company: z.string().min(1).max(160),
      teamSize: z.string().min(1).max(60),
      message: z.string().min(1).max(2000),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Please complete all contact fields with a valid email.' });
      return;
    }
    const result = openCore.recordSalesInquiry(parsed.data);
    res.status(201).json({ ok: true, ...result });
  });

  // ---- PUBLIC (HMAC-verified): Billing Webhook ----
  app.post('/api/billing/webhook', async (req: RawBodyReq, res) => {
    const raw = req.rawBody ?? (typeof req.body === 'string' ? req.body : JSON.stringify(req.body ?? {}));
    const parsed = billingProvider.parseWebhook(raw, req.headers);
    if (!parsed.valid) {
      res.status(401).json({ error: parsed.reason || 'Webhook signature verification failed.' });
      return;
    }

    const results: Array<Record<string, unknown>> = [];
    for (const ev of parsed.events) {
      try {
        // Tolerate out-of-order events by refetching authoritative subscription state when supported.
        let effectiveEvent = ev;
        if (ev.requiresRefetch && ev.subscriptionId && billingProvider.fetchSubscription) {
          try {
            const snap = await billingProvider.fetchSubscription(ev.subscriptionId);
            effectiveEvent = {
              ...ev,
              status: snap.status,
              seats: snap.seats,
              currentPeriodStart: snap.currentPeriodStart ?? ev.currentPeriodStart,
              currentPeriodEnd: snap.currentPeriodEnd ?? ev.currentPeriodEnd,
              cancelAtPeriodEnd: snap.cancelAtPeriodEnd,
            };
          } catch {
            // Keep webhook payload if refetch fails temporarily
          }
        }
        const privateKeyPem = process.env.LICENSE_SIGNING_PRIVATE_KEY?.replace(/\\n/g, '\n');
        const applied = openCore.applyBillingEvent(effectiveEvent, {
          haltedGraceDays: 7,
          issueSelfHostLicense: Boolean(privateKeyPem),
          signingPrivateKeyPem: privateKeyPem,
          signingKid: process.env.LICENSE_SIGNING_KID || `rf-${new Date().getUTCFullYear()}-01`,
        });
        results.push({ eventId: ev.eventId, applied: applied.applied, duplicate: applied.duplicate });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Webhook processing failed';
        openCore.recordWebhookFailure(ev.eventId, ev.provider, ev.rawSummary, msg);
        results.push({ eventId: ev.eventId, error: msg });
      }
    }
    res.json({ ok: true, processed: results });
  });

  // ---- AUTHENTICATED: Entitlements, License, Org, Telemetry ----
  app.get('/api/entitlements', deps.resolveWorkspaceAuth, async (req: AuthenticatedRequest, res) => {
    const wsId = req.user!.workspaceId;
    const org = openCore.ensureOrgForWorkspace(wsId);
    const ent = openCore.resolveEntitlementsForWorkspace(wsId);
    const ee = await loadEnterpriseExtensions();
    const workflows = db.listWorkflows(wsId);
    const members = openCore.listOrgMembers(org.id);
    const storageBytes = explorer.getWorkspaceStorageBytes(wsId);
    const scheduledCount = workflows.filter((w) => w.scheduleCron && w.scheduleCron !== 'manual').length;
    const runsRes = db.queryRuns(wsId, RunsQueryInputSchema.parse({ limit: 1 }));

    res.json({
      entitlements: ent,
      plan: PLANS_CONFIG[ent.status === 'valid' || ent.status === 'grace' ? ent.planId : 'community'],
      eeAvailable: Boolean(ee),
      encryptionMode: org.encryptionMode,
      orgId: org.id,
      orgName: org.name,
      telemetryOptIn: openCore.getTelemetryOptIn(),
      usage: {
        workflows: { used: workflows.length, limit: limitFor(ent, 'maxWorkflows') },
        runs: { used: runsRes.total, limit: limitFor(ent, 'maxRunsPerMonth') },
        schedules: { used: scheduledCount, limit: limitFor(ent, 'maxSchedules') },
        seats: { used: members.length, limit: limitFor(ent, 'maxUsers') },
        storageGb: { used: Number((storageBytes / (1024 ** 3)).toFixed(4)), limit: limitFor(ent, 'storageGb'), usedBytes: storageBytes },
        retentionDays: { used: db.getSettings(wsId).retention.maxRunAgeDays, limit: limitFor(ent, 'runRetentionDays') },
        auditRetentionDays: { limit: limitFor(ent, 'auditRetentionDays') },
      },
      billingProvider: billingProvider.id,
      billingMode: (process.env.RAZORPAY_KEY_ID || '').startsWith('rzp_live_') ? 'live' : 'test',
    });
  });

  app.get('/api/license/status', deps.resolveWorkspaceAuth, (req: AuthenticatedRequest, res) => {
    const result = openCore.verifyCurrentInstanceLicense();
    const wsId = req.user!.workspaceId;
    const org = openCore.ensureOrgForWorkspace(wsId);
    const members = openCore.listOrgMembers(org.id);
    res.json({
      ...result,
      seatsUsed: members.length,
      seatsAllowed: result.claims?.seats ?? 1,
      configuredViaEnv: Boolean(process.env.RECONFLOW_LICENSE_KEY),
    });
  });

  app.put('/api/license', deps.resolveWorkspaceAuth, deps.csrfProtection, (req: AuthenticatedRequest, res) => {
    const token = typeof req.body?.licenseKey === 'string' ? req.body.licenseKey.trim() : '';
    const onlineCheck = typeof req.body?.onlineCheckEnabled === 'boolean' ? req.body.onlineCheckEnabled : undefined;
    openCore.setInstanceLicenseToken(token, { onlineCheckEnabled: onlineCheck });
    const result = openCore.verifyCurrentInstanceLicense();
    openCore.appendAuditEntry({
      workspaceId: req.user!.workspaceId,
      actorEmail: req.user!.email,
      action: 'license.updated',
      target: result.claims?.licenseId ?? 'community',
      meta: { status: result.status, plan: result.claims?.plan ?? 'community' },
    });
    res.json(result);
  });

  app.get('/api/telemetry/settings', deps.resolveWorkspaceAuth, (_req, res) => {
    res.json({ optIn: openCore.getTelemetryOptIn() });
  });

  app.put('/api/telemetry/settings', deps.resolveWorkspaceAuth, deps.csrfProtection, (req: AuthenticatedRequest, res) => {
    const optIn = Boolean(req.body?.optIn);
    openCore.setTelemetryOptIn(optIn);
    res.json({ optIn });
  });

  // ---- Orgs, Roles & ZK -> Managed Migration ----
  app.get('/api/org', deps.resolveWorkspaceAuth, (req: AuthenticatedRequest, res) => {
    const org = openCore.ensureOrgForWorkspace(req.user!.workspaceId);
    const members = openCore.listOrgMembers(org.id);
    res.json({ org, members });
  });

  app.post('/api/org/upgrade-to-managed', deps.resolveWorkspaceAuth, deps.csrfProtection, (req: AuthenticatedRequest, res) => {
    if (req.body?.confirmed !== true) {
      res.status(400).json({ error: 'Explicit confirmation required before migrating from zero-knowledge to managed encryption.' });
      return;
    }
    const org = openCore.upgradeWorkspaceToManaged(
      req.user!.workspaceId,
      typeof req.body?.orgName === 'string' ? req.body.orgName : undefined,
    );
    openCore.appendAuditEntry({
      workspaceId: req.user!.workspaceId,
      actorEmail: req.user!.email,
      action: 'org.upgraded_to_managed',
      target: org.id,
    });
    res.json({ org });
  });

  app.post('/api/org/members', deps.resolveWorkspaceAuth, deps.csrfProtection, (req: AuthenticatedRequest, res) => {
    if (!enforceFeature(req, res, 'roles_and_shared_workspaces')) return;
    const schema = z.object({
      email: z.string().email(),
      role: z.enum(['admin', 'member', 'viewer']),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Provide a valid email and role (admin, member, or viewer).' });
      return;
    }
    const wsId = req.user!.workspaceId;
    const org = openCore.ensureOrgForWorkspace(wsId);
    const ent = openCore.resolveEntitlementsForWorkspace(wsId);
    const members = openCore.listOrgMembers(org.id);
    const seatCheck = checkSeatAddition(ent, members.length);
    if (!seatCheck.allowed) {
      res.status(402).json({ error: seatCheck.message, ...seatCheck });
      return;
    }
    const member = openCore.addOrgMember(org.id, parsed.data.email, parsed.data.role);
    openCore.appendAuditEntry({
      workspaceId: wsId,
      actorEmail: req.user!.email,
      action: 'org.member_invited',
      target: member.email,
      meta: { role: member.role },
    });
    res.status(201).json({ member, seatWarning: seatCheck.softWarning ? seatCheck.message : null });
  });

  // ---- Billing Customer Portal APIs ----
  app.get('/api/billing/overview', deps.resolveWorkspaceAuth, (req: AuthenticatedRequest, res) => {
    const wsId = req.user!.workspaceId;
    const org = openCore.ensureOrgForWorkspace(wsId);
    const sub = openCore.getSubscription(org.id);
    const invoices = openCore.listInvoices(org.id);
    const ent = openCore.resolveEntitlementsForWorkspace(wsId);
    res.json({
      provider: billingProvider.id,
      capabilities: billingProvider.capabilities,
      taxMode: process.env.TAX_MODE || billingProvider.capabilities.defaultTaxMode,
      mode: (process.env.RAZORPAY_KEY_ID || '').startsWith('rzp_live_') ? 'live' : 'test',
      org,
      subscription: sub,
      entitlements: ent,
      invoices,
    });
  });

  app.put('/api/billing/profile', deps.resolveWorkspaceAuth, deps.csrfProtection, (req: AuthenticatedRequest, res) => {
    const schema = z.object({
      name: z.string().min(1).max(160).optional(),
      country: z.string().min(2).max(2),
      billingAddress: z.string().max(500),
      taxId: z.string().max(64).optional().nullable(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid billing profile fields.' });
      return;
    }
    const org = openCore.ensureOrgForWorkspace(req.user!.workspaceId);
    const updated = openCore.updateOrgBillingProfile(org.id, parsed.data);
    res.json({ org: updated });
  });

  app.post('/api/billing/start-trial', deps.resolveWorkspaceAuth, deps.csrfProtection, (req: AuthenticatedRequest, res) => {
    const wsId = req.user!.workspaceId;
    const sub = openCore.startTeamTrial(wsId, 5);
    openCore.appendAuditEntry({
      workspaceId: wsId,
      actorEmail: req.user!.email,
      action: 'billing.trial_started',
      target: sub.orgId,
      meta: { plan: 'team', trialEndsAt: sub.trialEndsAt },
    });
    res.status(201).json({ subscription: sub });
  });

  app.post('/api/billing/checkout', deps.resolveWorkspaceAuth, deps.csrfProtection, async (req: AuthenticatedRequest, res) => {
    const schema = z.object({
      planId: z.enum(PLAN_IDS),
      interval: z.enum(['monthly', 'annual']),
      seats: z.coerce.number().int().min(1).max(500).default(1),
      currency: z.enum(['INR', 'USD']).default('USD'),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid checkout parameters.' });
      return;
    }
    if (parsed.data.planId === 'community') {
      res.status(400).json({ error: 'Community is free forever — no checkout required.' });
      return;
    }
    if (parsed.data.planId === 'enterprise') {
      res.status(400).json({ error: 'Enterprise plans use Contact Sales and bank-transfer/manual invoicing.' });
      return;
    }
    try {
      const org = openCore.ensureOrgForWorkspace(req.user!.workspaceId);
      const returnUrl = `${req.protocol}://${req.get('host')}/#settings`;
      const checkout = await billingProvider.createCheckout({
        orgId: org.id,
        planId: parsed.data.planId as PlanId,
        interval: parsed.data.interval as BillingInterval,
        seats: parsed.data.seats,
        currency: parsed.data.currency as CurrencyCode,
        customerEmail: req.user!.email,
        returnUrl,
      });
      res.json(checkout);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Checkout creation failed.' });
    }
  });

  app.post('/api/billing/cancel', deps.resolveWorkspaceAuth, deps.csrfProtection, async (req: AuthenticatedRequest, res) => {
    const org = openCore.ensureOrgForWorkspace(req.user!.workspaceId);
    const sub = openCore.getSubscription(org.id);
    if (!sub) {
      res.status(404).json({ error: 'No active subscription found.' });
      return;
    }
    try {
      const snap = await billingProvider.cancel(sub.subscriptionId, { atPeriodEnd: true });
      const updated = openCore.upsertSubscription({
        ...sub,
        cancelAtPeriodEnd: true,
        currentPeriodEnd: snap.currentPeriodEnd ?? sub.currentPeriodEnd,
      });
      res.json({ subscription: updated, appliesLabel: 'applies at renewal' });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Cancel failed.' });
    }
  });

  app.post('/api/billing/seats', deps.resolveWorkspaceAuth, deps.csrfProtection, async (req: AuthenticatedRequest, res) => {
    const seats = Math.max(1, Math.min(500, Math.floor(Number(req.body?.seats ?? 1))));
    const org = openCore.ensureOrgForWorkspace(req.user!.workspaceId);
    const sub = openCore.getSubscription(org.id);
    if (!sub) {
      res.status(404).json({ error: 'No active subscription found.' });
      return;
    }
    try {
      const out = await billingProvider.changeSeats(sub.subscriptionId, seats, { scheduleChangeAt: 'cycle_end' });
      const updated = openCore.upsertSubscription({ ...sub, seats: out.snapshot.seats });
      res.json({ subscription: updated, appliesLabel: out.appliesLabel });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Seat update failed.' });
    }
  });

  app.get('/api/billing/invoices/:id/html', deps.resolveWorkspaceAuth, (req: AuthenticatedRequest, res) => {
    const org = openCore.ensureOrgForWorkspace(req.user!.workspaceId);
    const inv = openCore.getInvoiceById(req.params.id!);
    if (!inv || inv.orgId !== org.id) {
      res.status(404).json({ error: 'Invoice not found.' });
      return;
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'");
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(renderPrintableInvoiceHtml(inv));
  });

  app.get('/api/billing/invoices.csv', deps.resolveWorkspaceAuth, (req: AuthenticatedRequest, res) => {
    const org = openCore.ensureOrgForWorkspace(req.user!.workspaceId);
    const csv = exportInvoicesCsv(openCore.listInvoices(org.id));
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="reconflow-invoices.csv"');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(csv);
  });

  // ---- Engagement Workspaces (Team+) ----
  app.get('/api/engagements', deps.resolveWorkspaceAuth, (req: AuthenticatedRequest, res) => {
    const wsId = req.user!.workspaceId;
    const ent = openCore.resolveEntitlementsForWorkspace(wsId);
    res.json({
      allowed: hasFeature(ent, 'engagement_workspaces'),
      engagements: openCore.listEngagements(wsId),
    });
  });

  app.post('/api/engagements', deps.resolveWorkspaceAuth, deps.csrfProtection, (req: AuthenticatedRequest, res) => {
    if (!enforceFeature(req, res, 'engagement_workspaces')) return;
    const schema = z.object({
      clientName: z.string().min(1).max(160),
      inScope: z.array(z.string()).default([]),
      outOfScope: z.array(z.string()).default([]),
      roeDocument: z.string().max(10000).default(''),
      sowReference: z.string().max(200).default(''),
      startDate: z.string().min(4),
      endDate: z.string().min(4),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid engagement scope record.' });
      return;
    }
    const created = openCore.createEngagement({
      workspaceId: req.user!.workspaceId,
      ...parsed.data,
      approvedBy: req.user!.email,
    });
    openCore.appendAuditEntry({
      workspaceId: req.user!.workspaceId,
      actorEmail: req.user!.email,
      action: 'engagement.created',
      target: created.id,
      meta: { clientName: created.clientName },
    });
    res.status(201).json({ engagement: created });
  });

  // ---- Approval Gates Before Active Nodes (Team+ / Enterprise multi-step) ----
  app.get('/api/approvals', deps.resolveWorkspaceAuth, (req: AuthenticatedRequest, res) => {
    const wsId = req.user!.workspaceId;
    const ent = openCore.resolveEntitlementsForWorkspace(wsId);
    res.json({
      allowed: hasFeature(ent, 'approval_before_active'),
      multiStep: hasFeature(ent, 'approval_multi_step'),
      approvals: openCore.listApprovals(wsId),
    });
  });

  app.post('/api/approvals', deps.resolveWorkspaceAuth, deps.csrfProtection, (req: AuthenticatedRequest, res) => {
    if (!enforceFeature(req, res, 'approval_before_active')) return;
    const wsId = req.user!.workspaceId;
    const ent = openCore.resolveEntitlementsForWorkspace(wsId);
    const workflowId = String(req.body?.workflowId || '');
    const nodeNames = Array.isArray(req.body?.nodeNames) ? req.body.nodeNames.map(String) : [];
    const created = openCore.createApproval(wsId, workflowId, nodeNames, req.user!.email, hasFeature(ent, 'approval_multi_step'));
    res.status(201).json({ approval: created });
  });

  app.post('/api/approvals/:id/decide', deps.resolveWorkspaceAuth, deps.csrfProtection, (req: AuthenticatedRequest, res) => {
    if (!enforceFeature(req, res, 'approval_before_active')) return;
    const updated = openCore.decideApproval(
      req.user!.workspaceId,
      req.params.id!,
      Boolean(req.body?.approve),
      req.user!.email,
      String(req.body?.note ?? ''),
    );
    if (!updated) {
      res.status(404).json({ error: 'Approval request not found.' });
      return;
    }
    res.json({ approval: updated });
  });

  // ---- Audit Chain (always recorded in every edition; view filtered by plan retention) ----
  app.get('/api/audit-chain', deps.resolveWorkspaceAuth, (req: AuthenticatedRequest, res) => {
    const wsId = req.user!.workspaceId;
    const ent = openCore.resolveEntitlementsForWorkspace(wsId);
    res.json({
      retentionDays: limitFor(ent, 'auditRetentionDays'),
      tamperEvident: hasFeature(ent, 'audit_log_tamper_evident'),
      canExport: hasFeature(ent, 'audit_log_export'),
      entries: openCore.listAuditEntries(wsId, ent),
    });
  });

  // ---- Workflow File Explorer (Section G) ----
  app.post('/api/workflows/:id/explorer/sync-runs', deps.resolveWorkspaceAuth, deps.csrfProtection, (req: AuthenticatedRequest, res) => {
    const wsId = req.user!.workspaceId;
    const wf = db.getWorkflow(wsId, req.params.id!);
    if (!wf) {
      res.status(404).json({ error: 'Workflow not found.' });
      return;
    }
    const ent = openCore.resolveEntitlementsForWorkspace(wsId);
    const storageLimitBytes = limitFor(ent, 'storageGb') * (1024 ** 3);
    const existing = explorer.queryArtifacts({ workspaceId: wsId, workflowId: wf.id, pageSize: 1 }).total;
    const runs = db.queryRuns(wsId, RunsQueryInputSchema.parse({ workflowIds: [wf.id], limit: 25 })).runs;

    let created = 0;
    let skipped = 0;
    const existingSet = new Set(
      explorer.queryArtifacts({ workspaceId: wsId, workflowId: wf.id, pageSize: 200 }).items.map((i) => `${i.runId}:${i.nodeId}:${i.name}`),
    );
    for (const run of runs) {
      const runDate = (run.startedAt || new Date().toISOString()).slice(0, 10);
      const summaryKey = `${run.id}:__run__:summary.json`;
      if (!existingSet.has(summaryKey)) {
        const out = explorer.indexArtifact({
          workspaceId: wsId,
          workflowId: wf.id,
          workflowName: wf.name,
          runId: run.id,
          runDate,
          nodeId: '__run__',
          nodeName: 'summary',
          kind: 'summary',
          name: 'summary.json',
          contentType: 'application/json',
          storageLocation: 'reconflow',
          storageLimitBytes,
          contentText: JSON.stringify(
            { runId: run.id, status: run.status, startedAt: run.startedAt, finishedAt: run.finishedAt, itemsCount: run.mergedItems?.length ?? 0 },
            null,
            2,
          ),
        });
        created += 1;
        if (out.skippedForStorageCap) skipped += 1;
      }
      for (const nr of Object.values(run.nodeResults ?? {})) {
        const parsedKey = `${run.id}:${nr.nodeId}:parsed.json`;
        if (!existingSet.has(parsedKey)) {
          const out = explorer.indexArtifact({
            workspaceId: wsId,
            workflowId: wf.id,
            workflowName: wf.name,
            runId: run.id,
            runDate,
            nodeId: nr.nodeId,
            nodeName: nr.nodeLabel || nr.nodeId,
            kind: 'parsed',
            name: 'parsed.json',
            contentType: 'application/json',
            storageLocation: 'reconflow',
            storageLimitBytes,
            contentText: JSON.stringify({ nodeId: nr.nodeId, status: nr.status, itemCount: nr.itemCount ?? 0, sample: (nr.items ?? []).slice(0, 200) }, null, 2),
          });
          created += 1;
          if (out.skippedForStorageCap) skipped += 1;
        }
      }
    }
    res.json({ created, skippedForStorageCap: skipped, totalBefore: existing });
  });

  app.get('/api/workflows/:id/explorer', deps.resolveWorkspaceAuth, (req: AuthenticatedRequest, res) => {
    const wsId = req.user!.workspaceId;
    const wf = db.getWorkflow(wsId, req.params.id!);
    if (!wf) {
      res.status(404).json({ error: 'Workflow not found.' });
      return;
    }
    const ent = openCore.resolveEntitlementsForWorkspace(wsId);
    const result = explorer.queryArtifacts({
      workspaceId: wsId,
      workflowId: wf.id,
      search: typeof req.query.search === 'string' ? req.query.search : undefined,
      contentType: typeof req.query.contentType === 'string' ? req.query.contentType : undefined,
      runId: typeof req.query.runId === 'string' ? req.query.runId : undefined,
      nodeId: typeof req.query.nodeId === 'string' ? req.query.nodeId : undefined,
      page: Number(req.query.page ?? 1) || 1,
      pageSize: Number(req.query.pageSize ?? 50) || 50,
      sortBy: (req.query.sortBy as 'name' | 'size_bytes' | 'created_at' | 'kind') || 'created_at',
      sortDir: req.query.sortDir === 'asc' ? 'asc' : 'desc',
    });
    const tree = buildVirtualTree(result.items, wf.name);
    const limitBytes = limitFor(ent, 'storageGb') * (1024 ** 3);
    res.json({
      workflowId: wf.id,
      workflowName: wf.name,
      tree,
      ...result,
      storageLimitBytes: limitBytes,
      maxFilesPerWorkflow: limitFor(ent, 'maxFilesPerWorkflow'),
    });
  });

  app.get('/api/explorer/artifacts/:artifactId/preview', deps.resolveWorkspaceAuth, (req: AuthenticatedRequest, res) => {
    const found = explorer.getArtifactContent(req.user!.workspaceId, req.params.artifactId!);
    if (!found) {
      res.status(404).json({ error: 'Artifact not found in this workspace.' });
      return;
    }
    // Strict CSP: never execute or inline-render HTML or SVG from artifacts.
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (found.artifact.removedByRetention) {
      res.json({ artifact: found.artifact, previewState: 'removed_by_retention', content: null });
      return;
    }
    if (found.artifact.storageLocation === 'server' || found.content === null) {
      res.json({ artifact: found.artifact, previewState: 'server_offline', content: null });
      return;
    }
    if (found.artifact.sizeBytes > MAX_PREVIEW_BYTES) {
      res.json({ artifact: found.artifact, previewState: 'too_large', content: null });
      return;
    }
    res.json({ artifact: found.artifact, previewState: 'ok', content: found.content });
  });

  app.get('/api/explorer/artifacts/:artifactId/download', downloadLimiter, deps.resolveWorkspaceAuth, (req: AuthenticatedRequest, res) => {
    const wsId = req.user!.workspaceId;
    const found = explorer.getArtifactContent(wsId, req.params.artifactId!);
    if (!found || found.content === null) {
      res.status(404).json({ error: 'Artifact not found or stored only on remote server.' });
      return;
    }
    openCore.appendAuditEntry({
      workspaceId: wsId,
      actorEmail: req.user!.email,
      action: 'artifact.downloaded',
      target: found.artifact.id,
      meta: { name: found.artifact.name, sizeBytes: found.artifact.sizeBytes },
    });
    res.setHeader('Content-Disposition', `attachment; filename="${found.artifact.name.replace(/"/g, '_')}"`);
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(found.content);
  });

  app.post('/api/explorer/artifacts/bundle', downloadLimiter, deps.resolveWorkspaceAuth, deps.csrfProtection, (req: AuthenticatedRequest, res) => {
    const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(String) : [];
    try {
      const bundle = explorer.buildFolderBundleManifest(req.user!.workspaceId, ids);
      openCore.appendAuditEntry({
        workspaceId: req.user!.workspaceId,
        actorEmail: req.user!.email,
        action: 'artifact.bundle_downloaded',
        target: `${ids.length} files`,
        meta: { totalBytes: bundle.totalBytes },
      });
      res.setHeader('Content-Disposition', 'attachment; filename="reconflow-artifacts-bundle.json"');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.json(bundle);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Bundle failed.' });
    }
  });

  app.delete('/api/explorer/artifacts/:artifactId', deps.resolveWorkspaceAuth, deps.csrfProtection, (req: AuthenticatedRequest, res) => {
    const wsId = req.user!.workspaceId;
    const org = openCore.ensureOrgForWorkspace(wsId);
    const role = (openCore.getMemberRole(org.id, req.user!.email) ?? req.user!.role ?? 'owner') as OrgRole;
    if ((ROLE_RANK[role] ?? 4) < ROLE_RANK.admin) {
      res.status(403).json({ error: 'Admin role is required to delete artifacts.' });
      return;
    }
    const del = explorer.deleteByIds(wsId, [req.params.artifactId!]);
    openCore.appendAuditEntry({
      workspaceId: wsId,
      actorEmail: req.user!.email,
      action: 'artifact.deleted',
      target: req.params.artifactId!,
      meta: del,
    });
    res.json({ ok: true, ...del });
  });

  // ---- Vendor Admin Console (Founder Operations) ----
  app.get('/api/vendor-admin/overview', requireVendorAdmin, async (_req, res) => {
    const orgs = openCore.listAllOrgs();
    const licenses = openCore.listIssuedLicenses();
    const dlq = openCore.listWebhookDlq();
    const invoices = openCore.listInvoices();
    const sellerTax = openCore.getSellerTaxConfig();
    const mode = (process.env.RAZORPAY_KEY_ID || '').startsWith('rzp_live_') ? 'live' : 'test';
    let settlements: Array<{ settlementId: string; amountMinor: number; currency: CurrencyCode; createdAt: string }> = [];
    if (billingProvider instanceof RazorpayBillingProvider && process.env.RAZORPAY_KEY_ID) {
      try {
        settlements = await billingProvider.listSettlements();
      } catch {
        settlements = [];
      }
    }
    const reconciliation = reconcileSettlements(
      invoices,
      settlements.map((s) => ({ paymentId: '', ...s })),
    );
    res.json({
      mode,
      billingProvider: billingProvider.id,
      billingCapabilities: billingProvider.capabilities,
      orgs,
      licenses,
      dlq,
      invoices,
      sellerTax,
      reconciliation,
    });
  });

  app.post('/api/vendor-admin/licenses/issue', requireVendorAdmin, deps.csrfProtection, (req, res) => {
    const schema = z.object({
      customer: z.string().min(1).max(160),
      orgId: z.string().optional(),
      plan: z.enum(['pro', 'team', 'enterprise']),
      seats: z.coerce.number().int().min(1).max(100000).default(5),
      durationDays: z.coerce.number().int().min(1).max(3650).default(365),
      reason: z.string().min(1).max(300).default('Manual license'),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid manual license request.' });
      return;
    }
    const privateKeyPem = process.env.LICENSE_SIGNING_PRIVATE_KEY?.replace(/\\n/g, '\n');
    if (!privateKeyPem) {
      res.status(400).json({
        error: 'LICENSE_SIGNING_PRIVATE_KEY is not configured on the server. Run `node scripts/generate-license-keypair.mjs` and set it in env.',
      });
      return;
    }
    const now = new Date();
    const expiresAt = new Date(now.getTime() + parsed.data.durationDays * 86400_000).toISOString();
    const licenseId = `LIC-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
    const kid = process.env.LICENSE_SIGNING_KID || `rf-${now.getUTCFullYear()}-01`;
    const token = signLicenseKey(
      {
        licenseId,
        customer: parsed.data.customer,
        plan: parsed.data.plan,
        seats: parsed.data.seats,
        features: [],
        limits: {},
        issuedAt: now.toISOString(),
        notBefore: now.toISOString(),
        expiresAt,
      },
      privateKeyPem,
      kid,
    );
    openCore.recordIssuedLicense({
      licenseId,
      orgId: parsed.data.orgId,
      customer: parsed.data.customer,
      planId: parsed.data.plan,
      seats: parsed.data.seats,
      token,
      issuedAt: now.toISOString(),
      expiresAt,
      issuedBy: 'vendor-admin',
      reason: parsed.data.reason,
    });
    res.status(201).json({ licenseId, token, expiresAt, kid });
  });

  app.post('/api/vendor-admin/licenses/:licenseId/revoke', requireVendorAdmin, deps.csrfProtection, (req, res) => {
    const ok = openCore.revokeIssuedLicense(req.params.licenseId!);
    res.json({ ok });
  });

  app.post('/api/vendor-admin/dlq/:id/retry', requireVendorAdmin, deps.csrfProtection, (req, res) => {
    openCore.deleteDlqEntry(req.params.id!);
    res.json({ ok: true, message: 'Marked for replay — re-deliver event from provider dashboard if needed.' });
  });

  app.put('/api/vendor-admin/seller-tax', requireVendorAdmin, deps.csrfProtection, (req, res) => {
    const schema = z.object({
      legalName: z.string().min(1).max(200),
      address: z.string().min(1).max(500),
      gstin: z.string().max(32).default(''),
      sacCode: z.string().max(32).default('998314'),
      domesticGstRatePct: z.coerce.number().min(0).max(50).default(18),
      lutReference: z.string().max(120).default(''),
      defaultPurposeCode: z.string().max(20).default('P0802'),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid seller tax configuration.' });
      return;
    }
    res.json({ sellerTax: openCore.saveSellerTaxConfig(parsed.data) });
  });

  return { openCore, explorer };
}
