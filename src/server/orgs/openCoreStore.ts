// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Open-Core Persistence Layer (SQLite additive schema — zero breaking changes).
 *
 * Houses:
 *   - Organizations, RBAC members (owner | admin | member | viewer), managed per-org DEK encryption
 *   - Cloud subscriptions, webhook idempotency & dead-letter queue
 *   - Indian FY sequential invoices & Razorpay settlement reconciliation metadata
 *   - Issued/revoked Ed25519 licenses & self-host license key settings
 *   - Engagement workspaces (scope/ROE records), active-node approval requests
 *   - Continuous monitoring baselines & diff records
 *   - Opt-in anonymous telemetry preference (OFF by default)
 *   - Sales/Enterprise inquiries
 *   - Hash-chained tamper-evident audit metadata (via eeBridge when ee/ present)
 */

import crypto from 'node:crypto';
import type Database from 'better-sqlite3';
import {
  COMMUNITY_ENTITLEMENTS,
  hasFeature,
  limitFor,
  type EntitlementSubject,
} from '../../../packages/entitlements/index';
import {
  PLANS_CONFIG,
  type BillingInterval,
  type CurrencyCode,
  type PlanId,
} from '../../../packages/entitlements/plans.config';
import {
  licenseResultToEntitlements,
  parseLicensePublicKeysEnv,
  signLicenseKey,
  verifyLicenseKey,
  type LicenseVerificationResult,
} from '../../../packages/license/index';
import {
  buildInvoiceRecord,
  getIndianFinancialYear,
  type CustomerBillingProfile,
  type InvoiceRecord,
  type SellerTaxConfig,
} from '../../../packages/billing/invoicing';
import type { NormalisedBillingEvent, SubscriptionStatus } from '../../../packages/billing/types';
import { encryptSecretEnvelope, decryptSecretEnvelope } from '../crypto';

export type OrgRole = 'owner' | 'admin' | 'member' | 'viewer';

export const ROLE_RANK: Record<OrgRole, number> = {
  viewer: 1,
  member: 2,
  admin: 3,
  owner: 4,
};

export interface OrgRecord {
  id: string;
  workspaceId: string;
  name: string;
  encryptionMode: 'zero_knowledge' | 'managed';
  hasCustomerManagedKey: boolean;
  country: string;
  billingAddress: string;
  taxId: string | null;
  createdAt: string;
}

export interface SubscriptionRow {
  orgId: string;
  provider: string;
  subscriptionId: string;
  planId: PlanId;
  interval: BillingInterval;
  seats: number;
  currency: CurrencyCode;
  status: SubscriptionStatus;
  currentPeriodStart: string | null;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  graceEndsAt: string | null;
  trialEndsAt: string | null;
  updatedAt: string;
}

export class OpenCoreStore {
  private readonly db: Database.Database;

  constructor(rawDb: Database.Database) {
    this.db = rawDb;
    this.migrate();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS organizations (
        id TEXT PRIMARY KEY,
        workspace_id TEXT UNIQUE NOT NULL,
        name TEXT NOT NULL,
        encryption_mode TEXT NOT NULL DEFAULT 'zero_knowledge',
        wrapped_dek TEXT,
        cmk_key_ref TEXT,
        country TEXT NOT NULL DEFAULT 'IN',
        billing_address TEXT NOT NULL DEFAULT '',
        tax_id TEXT,
        migrated_from_zk_at TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS org_members (
        id TEXT PRIMARY KEY,
        org_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        email TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'member',
        invited_at TEXT NOT NULL,
        UNIQUE(org_id, email)
      );

      CREATE TABLE IF NOT EXISTS org_subscriptions (
        org_id TEXT PRIMARY KEY,
        provider TEXT NOT NULL,
        subscription_id TEXT NOT NULL,
        plan_id TEXT NOT NULL DEFAULT 'community',
        interval TEXT NOT NULL DEFAULT 'monthly',
        seats INTEGER NOT NULL DEFAULT 1,
        currency TEXT NOT NULL DEFAULT 'USD',
        status TEXT NOT NULL DEFAULT 'active',
        current_period_start TEXT,
        current_period_end TEXT,
        cancel_at_period_end INTEGER NOT NULL DEFAULT 0,
        grace_ends_at TEXT,
        trial_ends_at TEXT,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS billing_webhook_events (
        event_id TEXT PRIMARY KEY,
        provider TEXT NOT NULL,
        event_type TEXT NOT NULL,
        received_at TEXT NOT NULL,
        processed_at TEXT,
        status TEXT NOT NULL DEFAULT 'processed'
      );

      CREATE TABLE IF NOT EXISTS billing_webhook_dlq (
        id TEXT PRIMARY KEY,
        event_id TEXT NOT NULL,
        provider TEXT NOT NULL,
        payload_summary_json TEXT NOT NULL,
        error_message TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        last_attempt_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS billing_invoices (
        id TEXT PRIMARY KEY,
        invoice_number TEXT UNIQUE NOT NULL,
        financial_year TEXT NOT NULL,
        sequence_number INTEGER NOT NULL,
        org_id TEXT NOT NULL,
        subscription_id TEXT NOT NULL,
        payment_id TEXT UNIQUE NOT NULL,
        settlement_id TEXT,
        currency TEXT NOT NULL,
        subtotal_minor INTEGER NOT NULL,
        tax_total_minor INTEGER NOT NULL,
        total_minor INTEGER NOT NULL,
        is_export_zero_rated INTEGER NOT NULL DEFAULT 0,
        purpose_code TEXT,
        invoice_json TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'paid',
        issued_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS license_settings (
        scope_id TEXT PRIMARY KEY,
        license_token TEXT NOT NULL,
        online_check_enabled INTEGER NOT NULL DEFAULT 0,
        telemetry_opt_in INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS issued_licenses (
        license_id TEXT PRIMARY KEY,
        org_id TEXT,
        customer TEXT NOT NULL,
        plan_id TEXT NOT NULL,
        seats INTEGER NOT NULL,
        token_masked TEXT NOT NULL,
        issued_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        revoked_at TEXT,
        issued_by TEXT NOT NULL,
        reason TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS engagement_records (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        client_name TEXT NOT NULL,
        in_scope_json TEXT NOT NULL,
        out_of_scope_json TEXT NOT NULL,
        roe_document TEXT NOT NULL DEFAULT '',
        sow_reference TEXT NOT NULL DEFAULT '',
        start_date TEXT NOT NULL,
        end_date TEXT NOT NULL,
        approved_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS approval_requests (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        workflow_id TEXT NOT NULL,
        node_names_json TEXT NOT NULL,
        requested_by TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        decided_by TEXT,
        decision_note TEXT,
        step_required INTEGER NOT NULL DEFAULT 1,
        steps_approved INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        decided_at TEXT
      );

      CREATE TABLE IF NOT EXISTS monitoring_baselines (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        workflow_id TEXT NOT NULL,
        items_json TEXT NOT NULL,
        last_diff_json TEXT,
        updated_at TEXT NOT NULL,
        UNIQUE(workspace_id, workflow_id)
      );

      CREATE TABLE IF NOT EXISTS sales_inquiries (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        email TEXT NOT NULL,
        company TEXT NOT NULL,
        team_size TEXT NOT NULL,
        message TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS seller_tax_settings (
        id TEXT PRIMARY KEY,
        legal_name TEXT NOT NULL,
        address TEXT NOT NULL,
        gstin TEXT NOT NULL,
        sac_code TEXT NOT NULL,
        domestic_gst_rate_pct REAL NOT NULL,
        lut_reference TEXT NOT NULL,
        default_purpose_code TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS audit_chain_entries (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        actor_email TEXT NOT NULL,
        action TEXT NOT NULL,
        target TEXT NOT NULL,
        meta_json TEXT NOT NULL,
        prev_hash TEXT,
        entry_hash TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_org_members_org ON org_members (org_id);
      CREATE INDEX IF NOT EXISTS idx_billing_invoices_fy ON billing_invoices (financial_year, sequence_number DESC);
      CREATE INDEX IF NOT EXISTS idx_engagement_ws ON engagement_records (workspace_id);
      CREATE INDEX IF NOT EXISTS idx_approval_ws ON approval_requests (workspace_id, status);
      CREATE INDEX IF NOT EXISTS idx_audit_chain_ws ON audit_chain_entries (workspace_id, created_at DESC);
    `);
  }

  // ---- Organizations & Managed Encryption ----
  ensureOrgForWorkspace(workspaceId: string, name = 'Workspace'): OrgRecord {
    const existing = this.db
      .prepare('SELECT * FROM organizations WHERE workspace_id = ?')
      .get(workspaceId) as Record<string, unknown> | undefined;
    if (existing) return this.mapOrg(existing);

    const id = `org_${crypto.randomUUID().slice(0, 10)}`;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO organizations (id, workspace_id, name, encryption_mode, created_at)
         VALUES (?, ?, ?, 'zero_knowledge', ?)`,
      )
      .run(id, workspaceId, name, now);
    this.db
      .prepare(
        `INSERT OR IGNORE INTO org_members (id, org_id, user_id, email, role, invited_at)
         VALUES (?, ?, ?, ?, 'owner', ?)`,
      )
      .run(`mem_${crypto.randomUUID().slice(0, 8)}`, id, 'owner', 'owner@workspace.local', now);
    return this.getOrgByWorkspace(workspaceId)!;
  }

  getOrgByWorkspace(workspaceId: string): OrgRecord | null {
    const row = this.db
      .prepare('SELECT * FROM organizations WHERE workspace_id = ?')
      .get(workspaceId) as Record<string, unknown> | undefined;
    return row ? this.mapOrg(row) : null;
  }

  getOrgById(orgId: string): OrgRecord | null {
    const row = this.db
      .prepare('SELECT * FROM organizations WHERE id = ?')
      .get(orgId) as Record<string, unknown> | undefined;
    return row ? this.mapOrg(row) : null;
  }

  private mapOrg(row: Record<string, unknown>): OrgRecord {
    return {
      id: String(row.id),
      workspaceId: String(row.workspace_id),
      name: String(row.name),
      encryptionMode: row.encryption_mode === 'managed' ? 'managed' : 'zero_knowledge',
      hasCustomerManagedKey: Boolean(row.cmk_key_ref),
      country: String(row.country ?? 'IN'),
      billingAddress: String(row.billing_address ?? ''),
      taxId: row.tax_id ? String(row.tax_id) : null,
      createdAt: String(row.created_at),
    };
  }

  /**
   * Explicit, user-confirmed migration from zero-knowledge to managed org encryption.
   * Generates a fresh random 256-bit per-org DEK wrapped with the server master key.
   */
  upgradeWorkspaceToManaged(workspaceId: string, customerName?: string): OrgRecord {
    const org = this.ensureOrgForWorkspace(workspaceId, customerName);
    const dekHex = crypto.randomBytes(32).toString('hex');
    const wrappedDek = encryptSecretEnvelope(dekHex);
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE organizations
         SET encryption_mode = 'managed', wrapped_dek = ?, migrated_from_zk_at = ?, name = COALESCE(?, name)
         WHERE id = ?`,
      )
      .run(wrappedDek, now, customerName?.trim() || null, org.id);
    return this.getOrgById(org.id)!;
  }

  getOrgDek(orgId: string): Buffer | null {
    const row = this.db
      .prepare('SELECT wrapped_dek FROM organizations WHERE id = ?')
      .get(orgId) as { wrapped_dek: string | null } | undefined;
    if (!row?.wrapped_dek) return null;
    try {
      const hex = decryptSecretEnvelope(row.wrapped_dek);
      return Buffer.from(hex, 'hex');
    } catch {
      return null;
    }
  }

  updateOrgBillingProfile(orgId: string, profile: { name?: string; country: string; billingAddress: string; taxId?: string | null }): OrgRecord | null {
    this.db
      .prepare(
        `UPDATE organizations
         SET name = COALESCE(?, name), country = ?, billing_address = ?, tax_id = ?
         WHERE id = ?`,
      )
      .run(
        profile.name?.trim() || null,
        profile.country.trim().toUpperCase().slice(0, 2) || 'IN',
        profile.billingAddress.trim(),
        profile.taxId?.trim() || null,
        orgId,
      );
    return this.getOrgById(orgId);
  }

  listOrgMembers(orgId: string): Array<{ id: string; orgId: string; userId: string; email: string; role: OrgRole; invitedAt: string }> {
    const rows = this.db
      .prepare('SELECT * FROM org_members WHERE org_id = ? ORDER BY invited_at ASC')
      .all(orgId) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      orgId: String(r.org_id),
      userId: String(r.user_id),
      email: String(r.email),
      role: (String(r.role) as OrgRole) || 'member',
      invitedAt: String(r.invited_at),
    }));
  }

  addOrgMember(orgId: string, email: string, role: OrgRole): { id: string; email: string; role: OrgRole; invitedAt: string } {
    const id = `mem_${crypto.randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();
    const cleanEmail = email.trim().toLowerCase();
    this.db
      .prepare(
        `INSERT INTO org_members (id, org_id, user_id, email, role, invited_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(org_id, email) DO UPDATE SET role = excluded.role`,
      )
      .run(id, orgId, `usr_${crypto.randomUUID().slice(0, 8)}`, cleanEmail, role, now);
    return { id, email: cleanEmail, role, invitedAt: now };
  }

  getMemberRole(orgId: string, email: string): OrgRole | null {
    const row = this.db
      .prepare('SELECT role FROM org_members WHERE org_id = ? AND email = ?')
      .get(orgId, email.trim().toLowerCase()) as { role: string } | undefined;
    return row ? (row.role as OrgRole) : null;
  }

  // ---- License Key Settings & Revocation ----
  setInstanceLicenseToken(token: string, opts?: { onlineCheckEnabled?: boolean }): void {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO license_settings (scope_id, license_token, online_check_enabled, telemetry_opt_in, updated_at)
         VALUES ('instance', ?, ?, 0, ?)
         ON CONFLICT(scope_id) DO UPDATE SET
           license_token = excluded.license_token,
           online_check_enabled = COALESCE(?, license_settings.online_check_enabled),
           updated_at = excluded.updated_at`,
      )
      .run(
        token.trim(),
        opts?.onlineCheckEnabled ? 1 : 0,
        now,
        opts?.onlineCheckEnabled === undefined ? null : (opts.onlineCheckEnabled ? 1 : 0),
      );
  }

  getInstanceLicenseToken(): string {
    const row = this.db
      .prepare("SELECT license_token FROM license_settings WHERE scope_id = 'instance'")
      .get() as { license_token: string } | undefined;
    return row?.license_token || process.env.RECONFLOW_LICENSE_KEY || '';
  }

  getTelemetryOptIn(): boolean {
    const row = this.db
      .prepare("SELECT telemetry_opt_in FROM license_settings WHERE scope_id = 'instance'")
      .get() as { telemetry_opt_in: number } | undefined;
    return Boolean(row?.telemetry_opt_in);
  }

  setTelemetryOptIn(enabled: boolean): void {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO license_settings (scope_id, license_token, online_check_enabled, telemetry_opt_in, updated_at)
         VALUES ('instance', '', 0, ?, ?)
         ON CONFLICT(scope_id) DO UPDATE SET telemetry_opt_in = excluded.telemetry_opt_in, updated_at = excluded.updated_at`,
      )
      .run(enabled ? 1 : 0, now);
  }

  getRevokedLicenseIds(): Set<string> {
    const rows = this.db
      .prepare('SELECT license_id FROM issued_licenses WHERE revoked_at IS NOT NULL')
      .all() as Array<{ license_id: string }>;
    return new Set(rows.map((r) => r.license_id));
  }

  verifyCurrentInstanceLicense(now = new Date()): LicenseVerificationResult {
    const token = this.getInstanceLicenseToken();
    const keys = parseLicensePublicKeysEnv(process.env.LICENSE_PUBLIC_KEYS);
    return verifyLicenseKey(token, keys, {
      now,
      revokedLicenseIds: this.getRevokedLicenseIds(),
    });
  }

  recordIssuedLicense(params: {
    licenseId: string;
    orgId?: string;
    customer: string;
    planId: PlanId;
    seats: number;
    token: string;
    issuedAt: string;
    expiresAt: string;
    issuedBy: string;
    reason: string;
  }): void {
    const masked = params.token.length > 24
      ? `${params.token.slice(0, 14)}…${params.token.slice(-8)}`
      : '***';
    this.db
      .prepare(
        `INSERT INTO issued_licenses (license_id, org_id, customer, plan_id, seats, token_masked, issued_at, expires_at, issued_by, reason)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        params.licenseId,
        params.orgId ?? null,
        params.customer,
        params.planId,
        params.seats,
        masked,
        params.issuedAt,
        params.expiresAt,
        params.issuedBy,
        params.reason,
      );
  }

  revokeIssuedLicense(licenseId: string): boolean {
    const res = this.db
      .prepare('UPDATE issued_licenses SET revoked_at = ? WHERE license_id = ?')
      .run(new Date().toISOString(), licenseId);
    return res.changes > 0;
  }

  listIssuedLicenses(): Array<Record<string, unknown>> {
    return this.db
      .prepare('SELECT * FROM issued_licenses ORDER BY issued_at DESC LIMIT 200')
      .all() as Array<Record<string, unknown>>;
  }

  // ---- Subscriptions & Entitlement Resolution ----
  getSubscription(orgId: string): SubscriptionRow | null {
    const row = this.db
      .prepare('SELECT * FROM org_subscriptions WHERE org_id = ?')
      .get(orgId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      orgId: String(row.org_id),
      provider: String(row.provider),
      subscriptionId: String(row.subscription_id),
      planId: (String(row.plan_id) as PlanId) || 'community',
      interval: (String(row.interval) as BillingInterval) || 'monthly',
      seats: Math.max(1, Number(row.seats || 1)),
      currency: row.currency === 'INR' ? 'INR' : 'USD',
      status: String(row.status) as SubscriptionStatus,
      currentPeriodStart: row.current_period_start ? String(row.current_period_start) : null,
      currentPeriodEnd: row.current_period_end ? String(row.current_period_end) : null,
      cancelAtPeriodEnd: Boolean(row.cancel_at_period_end),
      graceEndsAt: row.grace_ends_at ? String(row.grace_ends_at) : null,
      trialEndsAt: row.trial_ends_at ? String(row.trial_ends_at) : null,
      updatedAt: String(row.updated_at),
    };
  }

  upsertSubscription(sub: Omit<SubscriptionRow, 'updatedAt'>): SubscriptionRow {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO org_subscriptions (
          org_id, provider, subscription_id, plan_id, interval, seats, currency, status,
          current_period_start, current_period_end, cancel_at_period_end, grace_ends_at, trial_ends_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(org_id) DO UPDATE SET
          provider = excluded.provider,
          subscription_id = excluded.subscription_id,
          plan_id = excluded.plan_id,
          interval = excluded.interval,
          seats = excluded.seats,
          currency = excluded.currency,
          status = excluded.status,
          current_period_start = COALESCE(excluded.current_period_start, org_subscriptions.current_period_start),
          current_period_end = COALESCE(excluded.current_period_end, org_subscriptions.current_period_end),
          cancel_at_period_end = excluded.cancel_at_period_end,
          grace_ends_at = excluded.grace_ends_at,
          trial_ends_at = COALESCE(excluded.trial_ends_at, org_subscriptions.trial_ends_at),
          updated_at = excluded.updated_at`,
      )
      .run(
        sub.orgId,
        sub.provider,
        sub.subscriptionId,
        sub.planId,
        sub.interval,
        Math.max(1, sub.seats),
        sub.currency,
        sub.status,
        sub.currentPeriodStart,
        sub.currentPeriodEnd,
        sub.cancelAtPeriodEnd ? 1 : 0,
        sub.graceEndsAt,
        sub.trialEndsAt,
        now,
      );
    return this.getSubscription(sub.orgId)!;
  }

  startTeamTrial(workspaceId: string, seats = 5): SubscriptionRow {
    const org = this.ensureOrgForWorkspace(workspaceId);
    const now = new Date();
    const trialEnd = new Date(now.getTime() + PLANS_CONFIG.team.trialDays * 86400_000).toISOString();
    return this.upsertSubscription({
      orgId: org.id,
      provider: 'trial',
      subscriptionId: `trial_${org.id}`,
      planId: 'team',
      interval: 'monthly',
      seats,
      currency: 'USD',
      status: 'trialing',
      currentPeriodStart: now.toISOString(),
      currentPeriodEnd: trialEnd,
      cancelAtPeriodEnd: false,
      graceEndsAt: null,
      trialEndsAt: trialEnd,
    });
  }

  /**
   * Resolves effective entitlements for a workspace using either:
   *   1. Valid/grace self-host Ed25519 license key, OR
   *   2. Active/trialing/grace cloud subscription, OR
   *   3. Community (AGPL-3.0) default.
   */
  resolveEntitlementsForWorkspace(workspaceId: string, now = new Date()): EntitlementSubject {
    const licResult = this.verifyCurrentInstanceLicense(now);
    if (licResult.status === 'valid' || licResult.status === 'grace') {
      return { ...licenseResultToEntitlements(licResult), workspaceId };
    }

    const org = this.getOrgByWorkspace(workspaceId);
    if (org) {
      const sub = this.getSubscription(org.id);
      if (sub) {
        const nowMs = now.getTime();
        const endMs = sub.currentPeriodEnd ? new Date(sub.currentPeriodEnd).getTime() : Infinity;
        const graceMs = sub.graceEndsAt ? new Date(sub.graceEndsAt).getTime() : endMs;

        if (sub.status === 'active' || sub.status === 'authenticated' || sub.status === 'trialing') {
          if (nowMs <= endMs) {
            return {
              workspaceId,
              orgId: org.id,
              planId: sub.planId,
              status: 'valid',
              seats: sub.seats,
              expiresAt: sub.currentPeriodEnd,
              source: sub.status === 'trialing' ? 'trial' : 'subscription',
              trialActive: sub.status === 'trialing',
              bannerMessage: sub.cancelAtPeriodEnd
                ? `Subscription canceled — access remains active until ${sub.currentPeriodEnd?.slice(0, 10) ?? 'period end'}.`
                : null,
            };
          }
        }

        if (sub.status === 'pending') {
          return {
            workspaceId,
            orgId: org.id,
            planId: sub.planId,
            status: 'grace',
            seats: sub.seats,
            expiresAt: sub.currentPeriodEnd,
            graceEndsAt: sub.graceEndsAt,
            source: 'subscription',
            bannerMessage: 'Payment retry in progress — update your payment method to avoid interruption.',
          };
        }

        if (sub.status === 'halted' && nowMs <= graceMs) {
          return {
            workspaceId,
            orgId: org.id,
            planId: sub.planId,
            status: 'grace',
            seats: sub.seats,
            expiresAt: sub.currentPeriodEnd,
            graceEndsAt: sub.graceEndsAt,
            source: 'subscription',
            bannerMessage: `Subscription halted — grace period active until ${sub.graceEndsAt?.slice(0, 10)}. Please update payment method.`,
          };
        }

        return {
          workspaceId,
          orgId: org.id,
          planId: 'community',
          status: 'expired',
          seats: 1,
          expiresAt: sub.currentPeriodEnd,
          source: 'subscription',
          bannerMessage: 'Subscription expired — running Community limits. All your data remains viewable and exportable.',
        };
      }
    }

    if (licResult.status === 'expired' || licResult.status === 'invalid') {
      return { ...licenseResultToEntitlements(licResult), workspaceId };
    }

    return { ...COMMUNITY_ENTITLEMENTS, workspaceId, orgId: org?.id ?? null };
  }

  // ---- Webhook Idempotency & DLQ ----
  hasProcessedWebhook(eventId: string): boolean {
    const row = this.db
      .prepare('SELECT event_id FROM billing_webhook_events WHERE event_id = ?')
      .get(eventId);
    return Boolean(row);
  }

  markWebhookProcessed(event: NormalisedBillingEvent): void {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT OR IGNORE INTO billing_webhook_events (event_id, provider, event_type, received_at, processed_at, status)
         VALUES (?, ?, ?, ?, ?, 'processed')`,
      )
      .run(event.eventId, event.provider, event.type, now, now);
  }

  recordWebhookFailure(eventId: string, provider: string, summary: Record<string, unknown>, errorMessage: string): void {
    const now = new Date().toISOString();
    const existing = this.db
      .prepare('SELECT id, attempts FROM billing_webhook_dlq WHERE event_id = ?')
      .get(eventId) as { id: string; attempts: number } | undefined;
    if (existing) {
      this.db
        .prepare('UPDATE billing_webhook_dlq SET error_message = ?, attempts = ?, last_attempt_at = ? WHERE id = ?')
        .run(errorMessage, existing.attempts + 1, now, existing.id);
      return;
    }
    this.db
      .prepare(
        `INSERT INTO billing_webhook_dlq (id, event_id, provider, payload_summary_json, error_message, attempts, created_at, last_attempt_at)
         VALUES (?, ?, ?, ?, ?, 1, ?, ?)`,
      )
      .run(`dlq_${crypto.randomUUID().slice(0, 8)}`, eventId, provider, JSON.stringify(summary), errorMessage, now, now);
  }

  listWebhookDlq(): Array<Record<string, unknown>> {
    return this.db
      .prepare('SELECT * FROM billing_webhook_dlq ORDER BY last_attempt_at DESC LIMIT 100')
      .all() as Array<Record<string, unknown>>;
  }

  deleteDlqEntry(id: string): void {
    this.db.prepare('DELETE FROM billing_webhook_dlq WHERE id = ?').run(id);
  }

  /** Applies a normalised billing event idempotently, issuing sequential FY invoices on payment success. */
  applyBillingEvent(
    event: NormalisedBillingEvent,
    options?: { haltedGraceDays?: number; issueSelfHostLicense?: boolean; signingPrivateKeyPem?: string; signingKid?: string },
  ): { applied: boolean; duplicate: boolean; invoice?: InvoiceRecord; issuedLicenseToken?: string } {
    if (this.hasProcessedWebhook(event.eventId)) {
      return { applied: false, duplicate: true };
    }

    const orgId = event.orgId || 'org_default';
    const existing = this.getSubscription(orgId);
    const haltedGraceDays = options?.haltedGraceDays ?? 7;
    const now = new Date(event.occurredAt || Date.now());
    const defaultPeriodEnd = new Date(now.getTime() + 30 * 86400_000).toISOString();
    let invoice: InvoiceRecord | undefined;
    let issuedLicenseToken: string | undefined;

    if (event.type === 'subscription.created' || event.type === 'subscription.updated' || event.type === 'subscription.resumed') {
      this.upsertSubscription({
        orgId,
        provider: event.provider,
        subscriptionId: event.subscriptionId || existing?.subscriptionId || 'unknown',
        planId: event.planId || existing?.planId || 'team',
        interval: event.interval || existing?.interval || 'monthly',
        seats: event.seats ?? existing?.seats ?? 1,
        currency: event.currency || existing?.currency || 'USD',
        status: event.status || 'active',
        currentPeriodStart: event.currentPeriodStart || existing?.currentPeriodStart || now.toISOString(),
        currentPeriodEnd: event.currentPeriodEnd || existing?.currentPeriodEnd || defaultPeriodEnd,
        cancelAtPeriodEnd: event.cancelAtPeriodEnd ?? false,
        graceEndsAt: null,
        trialEndsAt: null,
      });
    } else if (event.type === 'subscription.past_due') {
      const baseEnd = event.currentPeriodEnd || existing?.currentPeriodEnd || now.toISOString();
      const graceEnd = new Date(Math.max(now.getTime(), new Date(baseEnd).getTime()) + haltedGraceDays * 86400_000).toISOString();
      this.upsertSubscription({
        orgId,
        provider: event.provider,
        subscriptionId: event.subscriptionId || existing?.subscriptionId || 'unknown',
        planId: event.planId || existing?.planId || 'team',
        interval: event.interval || existing?.interval || 'monthly',
        seats: event.seats ?? existing?.seats ?? 1,
        currency: event.currency || existing?.currency || 'USD',
        status: event.providerEventName === 'subscription.pending' ? 'pending' : 'halted',
        currentPeriodStart: existing?.currentPeriodStart || now.toISOString(),
        currentPeriodEnd: baseEnd,
        cancelAtPeriodEnd: false,
        graceEndsAt: graceEnd,
        trialEndsAt: null,
      });
    } else if (event.type === 'subscription.canceled') {
      this.upsertSubscription({
        orgId,
        provider: event.provider,
        subscriptionId: event.subscriptionId || existing?.subscriptionId || 'unknown',
        planId: event.planId || existing?.planId || 'team',
        interval: event.interval || existing?.interval || 'monthly',
        seats: event.seats ?? existing?.seats ?? 1,
        currency: event.currency || existing?.currency || 'USD',
        status: event.currentPeriodEnd && new Date(event.currentPeriodEnd).getTime() > now.getTime() ? 'active' : 'canceled',
        currentPeriodStart: existing?.currentPeriodStart || now.toISOString(),
        currentPeriodEnd: event.currentPeriodEnd || existing?.currentPeriodEnd || now.toISOString(),
        cancelAtPeriodEnd: true,
        graceEndsAt: null,
        trialEndsAt: null,
      });
    } else if (event.type === 'payment.succeeded') {
      const updated = this.upsertSubscription({
        orgId,
        provider: event.provider,
        subscriptionId: event.subscriptionId || existing?.subscriptionId || 'unknown',
        planId: event.planId || existing?.planId || 'team',
        interval: event.interval || existing?.interval || 'monthly',
        seats: event.seats ?? existing?.seats ?? 1,
        currency: event.currency || existing?.currency || 'USD',
        status: 'active',
        currentPeriodStart: event.currentPeriodStart || now.toISOString(),
        currentPeriodEnd: event.currentPeriodEnd || defaultPeriodEnd,
        cancelAtPeriodEnd: false,
        graceEndsAt: null,
        trialEndsAt: null,
      });

      const paymentId = event.paymentId || `pay_${event.eventId}`;
      const org = this.getOrgById(orgId);
      const seller = this.getSellerTaxConfig();
      const customer: CustomerBillingProfile = {
        name: org?.name || orgId,
        address: org?.billingAddress || 'Address not provided',
        country: org?.country || 'IN',
        taxId: org?.taxId ?? undefined,
      };
      invoice = this.createInvoiceForPayment({
        orgId,
        subscriptionId: updated.subscriptionId,
        paymentId,
        currency: event.currency || updated.currency,
        subtotalMinor: event.amountMinor ?? 0,
        description: `ReconFlow ${PLANS_CONFIG[updated.planId].name} (${updated.interval})`,
        quantity: updated.seats,
        seller,
        customer,
        issuedAt: now,
      });

      if (options?.issueSelfHostLicense && options.signingPrivateKeyPem && options.signingKid) {
        const licId = `LIC-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
        const expiresAt = new Date(new Date(updated.currentPeriodEnd || defaultPeriodEnd).getTime() + 14 * 86400_000).toISOString();
        issuedLicenseToken = signLicenseKey(
          {
            licenseId: licId,
            customer: customer.name,
            plan: updated.planId,
            seats: updated.seats,
            features: [],
            limits: {},
            issuedAt: now.toISOString(),
            notBefore: now.toISOString(),
            expiresAt,
          },
          options.signingPrivateKeyPem,
          options.signingKid,
        );
        this.recordIssuedLicense({
          licenseId: licId,
          orgId,
          customer: customer.name,
          planId: updated.planId,
          seats: updated.seats,
          token: issuedLicenseToken,
          issuedAt: now.toISOString(),
          expiresAt,
          issuedBy: 'billing-webhook',
          reason: `Issued on ${event.providerEventName} (${paymentId})`,
        });
      }
    } else if (event.type === 'refund.created' && event.paymentId) {
      this.db
        .prepare("UPDATE billing_invoices SET status = 'refunded' WHERE payment_id = ?")
        .run(event.paymentId);
    }

    this.markWebhookProcessed(event);
    return { applied: true, duplicate: false, invoice, issuedLicenseToken };
  }

  // ---- Seller Tax Settings & Sequential FY Invoicing ----
  getSellerTaxConfig(): SellerTaxConfig {
    const row = this.db
      .prepare("SELECT * FROM seller_tax_settings WHERE id = 'default'")
      .get() as Record<string, unknown> | undefined;
    if (!row) {
      return {
        legalName: process.env.SELLER_LEGAL_NAME || 'ReconFlow (configure legal entity)',
        address: process.env.SELLER_ADDRESS || 'India (configure address)',
        gstin: process.env.SELLER_GSTIN || '',
        sacCode: process.env.SELLER_SAC_CODE || '998314', // editable placeholder — confirm with CA
        domesticGstRatePct: Number(process.env.SELLER_GST_RATE_PCT ?? 18),
        lutReference: process.env.SELLER_LUT_REFERENCE || '',
        defaultPurposeCode: process.env.SELLER_PURPOSE_CODE || 'P0802', // editable placeholder — confirm with bank/CA
      };
    }
    return {
      legalName: String(row.legal_name),
      address: String(row.address),
      gstin: String(row.gstin),
      sacCode: String(row.sac_code),
      domesticGstRatePct: Number(row.domestic_gst_rate_pct),
      lutReference: String(row.lut_reference),
      defaultPurposeCode: String(row.default_purpose_code),
    };
  }

  saveSellerTaxConfig(cfg: SellerTaxConfig): SellerTaxConfig {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO seller_tax_settings (id, legal_name, address, gstin, sac_code, domestic_gst_rate_pct, lut_reference, default_purpose_code, updated_at)
         VALUES ('default', ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           legal_name = excluded.legal_name,
           address = excluded.address,
           gstin = excluded.gstin,
           sac_code = excluded.sac_code,
           domestic_gst_rate_pct = excluded.domestic_gst_rate_pct,
           lut_reference = excluded.lut_reference,
           default_purpose_code = excluded.default_purpose_code,
           updated_at = excluded.updated_at`,
      )
      .run(
        cfg.legalName,
        cfg.address,
        cfg.gstin,
        cfg.sacCode,
        cfg.domesticGstRatePct,
        cfg.lutReference,
        cfg.defaultPurposeCode,
        now,
      );
    return this.getSellerTaxConfig();
  }

  createInvoiceForPayment(params: Omit<Parameters<typeof buildInvoiceRecord>[0], 'id' | 'sequenceNumber'>): InvoiceRecord {
    const existing = this.db
      .prepare('SELECT invoice_json FROM billing_invoices WHERE payment_id = ?')
      .get(params.paymentId) as { invoice_json: string } | undefined;
    if (existing) {
      return JSON.parse(existing.invoice_json) as InvoiceRecord;
    }

    const fy = getIndianFinancialYear(params.issuedAt);
    const maxRow = this.db
      .prepare('SELECT COALESCE(MAX(sequence_number), 0) AS max_seq FROM billing_invoices WHERE financial_year = ?')
      .get(fy) as { max_seq: number };
    const sequenceNumber = (maxRow?.max_seq ?? 0) + 1;
    const invoice = buildInvoiceRecord({
      ...params,
      id: `inv_${crypto.randomUUID().slice(0, 10)}`,
      sequenceNumber,
    });
    this.db
      .prepare(
        `INSERT INTO billing_invoices (
          id, invoice_number, financial_year, sequence_number, org_id, subscription_id, payment_id,
          settlement_id, currency, subtotal_minor, tax_total_minor, total_minor, is_export_zero_rated,
          purpose_code, invoice_json, status, issued_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        invoice.id,
        invoice.invoiceNumber,
        invoice.financialYear,
        invoice.sequenceNumber,
        invoice.orgId,
        invoice.subscriptionId,
        invoice.paymentId,
        invoice.settlementId ?? null,
        invoice.currency,
        invoice.subtotalMinor,
        invoice.taxTotalMinor,
        invoice.totalMinor,
        invoice.isExportZeroRated ? 1 : 0,
        invoice.purposeCode ?? null,
        JSON.stringify(invoice),
        invoice.status,
        invoice.issuedAt,
      );
    return invoice;
  }

  listInvoices(orgId?: string): InvoiceRecord[] {
    const rows = orgId
      ? (this.db.prepare('SELECT invoice_json FROM billing_invoices WHERE org_id = ? ORDER BY issued_at DESC').all(orgId) as Array<{ invoice_json: string }>)
      : (this.db.prepare('SELECT invoice_json FROM billing_invoices ORDER BY issued_at DESC LIMIT 500').all() as Array<{ invoice_json: string }>);
    return rows.map((r) => JSON.parse(r.invoice_json) as InvoiceRecord);
  }

  getInvoiceById(id: string): InvoiceRecord | null {
    const row = this.db
      .prepare('SELECT invoice_json FROM billing_invoices WHERE id = ?')
      .get(id) as { invoice_json: string } | undefined;
    return row ? (JSON.parse(row.invoice_json) as InvoiceRecord) : null;
  }

  // ---- Engagement Records (Team / Enterprise) ----
  listEngagements(workspaceId: string): Array<Record<string, unknown>> {
    const rows = this.db
      .prepare('SELECT * FROM engagement_records WHERE workspace_id = ? ORDER BY created_at DESC')
      .all(workspaceId) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      workspaceId: String(r.workspace_id),
      clientName: String(r.client_name),
      inScope: JSON.parse(String(r.in_scope_json || '[]')),
      outOfScope: JSON.parse(String(r.out_of_scope_json || '[]')),
      roeDocument: String(r.roe_document),
      sowReference: String(r.sow_reference),
      startDate: String(r.start_date),
      endDate: String(r.end_date),
      approvedBy: String(r.approved_by),
      createdAt: String(r.created_at),
    }));
  }

  createEngagement(input: {
    workspaceId: string;
    clientName: string;
    inScope: string[];
    outOfScope: string[];
    roeDocument: string;
    sowReference: string;
    startDate: string;
    endDate: string;
    approvedBy: string;
  }) {
    const id = `eng_${crypto.randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO engagement_records (id, workspace_id, client_name, in_scope_json, out_of_scope_json, roe_document, sow_reference, start_date, end_date, approved_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.workspaceId,
        input.clientName,
        JSON.stringify(input.inScope),
        JSON.stringify(input.outOfScope),
        input.roeDocument,
        input.sowReference,
        input.startDate,
        input.endDate,
        input.approvedBy,
        now,
        now,
      );
    return { id, ...input, createdAt: now };
  }

  // ---- Active-node Approval Requests ----
  listApprovals(workspaceId: string): Array<Record<string, unknown>> {
    return (
      this.db
        .prepare('SELECT * FROM approval_requests WHERE workspace_id = ? ORDER BY created_at DESC LIMIT 100')
        .all(workspaceId) as Array<Record<string, unknown>>
    ).map((r) => ({
      id: String(r.id),
      workflowId: String(r.workflow_id),
      nodeNames: JSON.parse(String(r.node_names_json || '[]')),
      requestedBy: String(r.requested_by),
      status: String(r.status),
      decidedBy: r.decided_by ? String(r.decided_by) : null,
      decisionNote: r.decision_note ? String(r.decision_note) : null,
      stepRequired: Number(r.step_required || 1),
      stepsApproved: Number(r.steps_approved || 0),
      createdAt: String(r.created_at),
      decidedAt: r.decided_at ? String(r.decided_at) : null,
    }));
  }

  createApproval(workspaceId: string, workflowId: string, nodeNames: string[], requestedBy: string, multiStep = false) {
    const id = `apr_${crypto.randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();
    const stepRequired = multiStep ? 2 : 1;
    this.db
      .prepare(
        `INSERT INTO approval_requests (id, workspace_id, workflow_id, node_names_json, requested_by, status, step_required, steps_approved, created_at)
         VALUES (?, ?, ?, ?, ?, 'pending', ?, 0, ?)`,
      )
      .run(id, workspaceId, workflowId, JSON.stringify(nodeNames), requestedBy, stepRequired, now);
    return { id, workflowId, nodeNames, requestedBy, status: 'pending', stepRequired, stepsApproved: 0, createdAt: now };
  }

  decideApproval(workspaceId: string, id: string, approve: boolean, decidedBy: string, note = '') {
    const row = this.db
      .prepare('SELECT * FROM approval_requests WHERE id = ? AND workspace_id = ?')
      .get(id, workspaceId) as Record<string, unknown> | undefined;
    if (!row) return null;
    const stepRequired = Number(row.step_required || 1);
    const nextApproved = approve ? Number(row.steps_approved || 0) + 1 : Number(row.steps_approved || 0);
    const status = !approve ? 'rejected' : (nextApproved >= stepRequired ? 'approved' : 'pending');
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE approval_requests
         SET status = ?, steps_approved = ?, decided_by = ?, decision_note = ?, decided_at = ?
         WHERE id = ? AND workspace_id = ?`,
      )
      .run(status, nextApproved, decidedBy, note, now, id, workspaceId);
    return { id, status, stepsApproved: nextApproved, stepRequired, decidedBy, decidedAt: now };
  }

  // ---- Hash-chained Audit Records ----
  appendAuditEntry(params: {
    workspaceId: string;
    actorEmail: string;
    action: string;
    target: string;
    meta?: Record<string, unknown>;
    chainHashFn?: (prevHash: string | null, payloadJson: string) => string;
  }): { id: string; entryHash: string } {
    const id = `aud_${crypto.randomUUID().slice(0, 10)}`;
    const now = new Date().toISOString();
    const prevRow = this.db
      .prepare('SELECT entry_hash FROM audit_chain_entries WHERE workspace_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1')
      .get(params.workspaceId) as { entry_hash: string } | undefined;
    const prevHash = prevRow?.entry_hash ?? null;
    const metaJson = JSON.stringify(params.meta ?? {});
    const payload = JSON.stringify({ id, workspaceId: params.workspaceId, actorEmail: params.actorEmail, action: params.action, target: params.target, metaJson, now });
    const entryHash = params.chainHashFn
      ? params.chainHashFn(prevHash, payload)
      : crypto.createHash('sha256').update(`${prevHash ?? 'GENESIS'}:${payload}`).digest('hex');

    this.db
      .prepare(
        `INSERT INTO audit_chain_entries (id, workspace_id, actor_email, action, target, meta_json, prev_hash, entry_hash, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, params.workspaceId, params.actorEmail, params.action, params.target, metaJson, prevHash, entryHash, now);
    return { id, entryHash };
  }

  listAuditEntries(workspaceId: string, ent: EntitlementSubject): Array<Record<string, unknown>> {
    const days = limitFor(ent, 'auditRetentionDays');
    const cutoff = new Date(Date.now() - days * 86400_000).toISOString();
    const rows = this.db
      .prepare('SELECT * FROM audit_chain_entries WHERE workspace_id = ? AND created_at >= ? ORDER BY created_at DESC LIMIT 500')
      .all(workspaceId, cutoff) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      actorEmail: String(r.actor_email),
      action: String(r.action),
      target: String(r.target),
      meta: JSON.parse(String(r.meta_json || '{}')),
      entryHash: hasFeature(ent, 'audit_log_tamper_evident') ? String(r.entry_hash) : undefined,
      createdAt: String(r.created_at),
    }));
  }

  recordSalesInquiry(input: { name: string; email: string; company: string; teamSize: string; message: string }) {
    const id = `inq_${crypto.randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO sales_inquiries (id, name, email, company, team_size, message, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, input.name.trim(), input.email.trim(), input.company.trim(), input.teamSize.trim(), input.message.trim(), now);
    return { id, createdAt: now };
  }

  listAllOrgs(): Array<Record<string, unknown>> {
    return this.db
      .prepare(
        `SELECT o.*, s.plan_id, s.status AS sub_status, s.seats, s.current_period_end, s.provider
         FROM organizations o
         LEFT JOIN org_subscriptions s ON s.org_id = o.id
         ORDER BY o.created_at DESC LIMIT 200`,
      )
      .all() as Array<Record<string, unknown>>;
  }

  // ---- Monitoring Baselines ----
  upsertMonitoringDiff(workspaceId: string, workflowId: string, currentItems: string[], added: string[], removed: string[]): void {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO monitoring_baselines (id, workspace_id, workflow_id, items_json, last_diff_json, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(workspace_id, workflow_id) DO UPDATE SET
           items_json = excluded.items_json,
           last_diff_json = excluded.last_diff_json,
           updated_at = excluded.updated_at`,
      )
      .run(
        `mon_${crypto.randomUUID().slice(0, 8)}`,
        workspaceId,
        workflowId,
        JSON.stringify(currentItems.slice(0, 5000)),
        JSON.stringify({ added, removed, detectedAt: now }),
        now,
      );
  }
}
