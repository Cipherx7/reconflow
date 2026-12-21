import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import Database from 'better-sqlite3';
import {
  encryptSecretEnvelope,
  decryptSecretEnvelope,
  computeCredentialFingerprint,
  getMasterKeySource,
} from './crypto';
import { buildTemplates } from '../shared/templates';
import { applyDefaultServerToWorkflowNodes } from '../shared/dag';
import { getNodePlugin } from '../shared/nodes';
import { computeItemCounts, computeWeightedRunProgress } from '../shared/progress';
import { computeWorkflowFingerprint, evaluateRevisionConflict } from '../shared/workflowSync';
import { computeCanonicalVersionHash, diffWorkflowSnapshots } from '../shared/versioning';
import { migrateLegacyVersions } from './versionMigration';
import {
  getConservativeUtcDateBounds,
  matchesLocalDateRange,
  matchesTimeOfDayWindow,
  normalizeStatusFilterToDbStatuses,
  resolveRunDisplayStatus,
  type ParsedRunsQuery,
} from '../shared/runsQuery';
import type {
  ActivityEntry,
  ActivityType,
  AuditEntry,
  DeploymentMode,
  GlobalRetentionSettings,
  NodeRunResult,
  RateLimitDefaults,
  RetentionDryRunResult,
  RunCounts,
  RunRecord,
  RunsListResponse,
  ServerInstallLogEntry,
  ServerRecord,
  ServerStatus,
  SettingsMigrationReport,
  StorageDiagnostics,
  ToolVersionInfo,
  WorkflowGraph,
  WorkflowRunStatus,
  WorkflowSettings,
  WorkflowVersionCreator,
  WorkflowVersionRecord,
  WorkspaceRecord,
} from '../shared/types';

export class RevisionConflictError extends Error {
  readonly latestWorkflow: WorkflowGraph;
  readonly previousVersionId: string | null;
  constructor(latestWorkflow: WorkflowGraph, previousVersionId: string | null) {
    super(`Workflow was modified in another session (latest revision ${latestWorkflow.revision ?? 1}).`);
    this.name = 'RevisionConflictError';
    this.latestWorkflow = latestWorkflow;
    this.previousVersionId = previousVersionId;
  }
}

export function isMockTransportAllowed(): boolean {
  return process.env.RECONFLOW_ALLOW_MOCK === 'true' || process.env.NODE_ENV === 'test';
}

export interface StoredServerSecrets {
  secret: string;
  passphrase: string;
  providerConfigYaml: string;
}

export interface DbUser {
  id: string;
  email: string;
  passwordHash: string;
  workspaceId: string;
  role: 'owner' | 'member';
  createdAt: string;
}

export interface RunNodeRow {
  id: string;
  runId: string;
  nodeId: string;
  status: string;
  serverId: string | null;
  progress: number | null;
  startedAt: string | null;
  finishedAt: string | null;
  exitCode: number | null;
  remotePid: number | null;
  remoteLogPath: string | null;
  itemsOut: number;
  errorMessage: string | null;
}

export const DEFAULT_RATE_LIMITS: RateLimitDefaults = {
  subfinderRate: 50,
  nucleiRate: 75,
  nucleiConcurrency: 20,
  gauThreads: 5,
  httpxThreads: 30,
  defaultTimeoutSec: 300,
  maxOutputMb: 25,
  perServerConcurrency: 3,
};

export const DEFAULT_WORKSPACE_ID = 'ws-default';
export const DEFAULT_WORKSPACE_NAME = 'Bounty workspace';
export const DEFAULT_USER_ID = 'usr-preview';
export const DEFAULT_USER_EMAIL = 'researcher@reconflow.local';

export function getDefaultGlobalRetention(): GlobalRetentionSettings {
  const envRuns = Number(process.env.RECONFLOW_RETENTION_MAX_RUNS);
  const envDays = Number(process.env.RECONFLOW_RETENTION_MAX_DAYS);
  return {
    maxRunsPerWorkflow:
      Number.isFinite(envRuns) && envRuns >= 10 && envRuns <= 5000 ? Math.floor(envRuns) : 200,
    maxRunAgeDays:
      Number.isFinite(envDays) && envDays >= 1 && envDays <= 3650 ? Math.floor(envDays) : 90,
  };
}

export function buildDefaultWorkflowSettings(wf?: Partial<WorkflowGraph>): WorkflowSettings {
  const existing = wf?.settings;
  const scopeIn = existing?.scopeIn ?? wf?.scope?.inScope ?? [];
  const scopeOut = existing?.scopeOut ?? wf?.scope?.outOfScope ?? [];
  const authorizedAckAt = existing?.authorizedAckAt ?? wf?.scope?.authorizedAt ?? null;
  const authorizedAckBy = existing?.authorizedAckBy ?? wf?.scope?.authorizedBy ?? null;
  return {
    scopeIn: [...scopeIn],
    scopeOut: [...scopeOut],
    defaultServerId: existing?.defaultServerId ?? null,
    defaultRate: existing?.defaultRate ?? 50,
    concurrencyPerServer: existing?.concurrencyPerServer ?? 3,
    nodeTimeoutMin: existing?.nodeTimeoutMin ?? 30,
    runTimeoutMin: existing?.runTimeoutMin ?? 240,
    schedule: existing?.schedule ?? wf?.scheduleCron ?? 'manual',
    schedulePinnedVersionId: existing?.schedulePinnedVersionId ?? null,
    skipNextScheduledAt: existing?.skipNextScheduledAt ?? null,
    notifyOnNew: existing?.notifyOnNew ?? true,
    notifyChannels: existing?.notifyChannels ?? [],
    authorizedAckAt: wf?.scope?.authorized === false ? null : authorizedAckAt,
    authorizedAckBy: wf?.scope?.authorized === false ? null : authorizedAckBy,
    passiveOnly: Boolean(existing?.passiveOnly),
  };
}

export function deriveTargetLabel(wf: Pick<WorkflowGraph, 'targetLabel' | 'scope' | 'settings' | 'nodes'>): string {
  if (wf.targetLabel && wf.targetLabel.trim()) return wf.targetLabel.trim();
  const inScope = wf.settings?.scopeIn ?? wf.scope?.inScope ?? [];
  if (inScope.length > 0) {
    const cleaned = inScope[0]!.replace(/^\*\./, '');
    return inScope.length > 1 ? `${cleaned} +${inScope.length - 1}` : cleaned;
  }
  const targetNode = wf.nodes.find((n) => n.data.type === 'target');
  const rawTargets = String(targetNode?.data.config.targets ?? '').trim();
  if (rawTargets) {
    const first = rawTargets.split(/[\n,]/).map((s) => s.trim()).filter(Boolean)[0];
    if (first) return first.replace(/^\*\./, '');
  }
  return 'unassigned target';
}

export function normalizeWorkflowGraph(
  workflow: WorkflowGraph,
  workspaceId: string,
): WorkflowGraph {
  const settings = buildDefaultWorkflowSettings(workflow);
  const authorized = Boolean(workflow.scope.authorized || settings.authorizedAckAt);
  const authorizedAt = authorized ? (settings.authorizedAckAt ?? workflow.scope.authorizedAt ?? new Date().toISOString()) : null;
  const authorizedBy = authorized ? (settings.authorizedAckBy ?? workflow.scope.authorizedBy ?? DEFAULT_USER_EMAIL) : null;

  const syncedSettings: WorkflowSettings = {
    ...settings,
    scopeIn: settings.scopeIn.length > 0 ? settings.scopeIn : workflow.scope.inScope,
    scopeOut: settings.scopeOut.length > 0 ? settings.scopeOut : workflow.scope.outOfScope,
    authorizedAckAt: authorizedAt,
    authorizedAckBy: authorizedBy,
  };

  const syncedScope = {
    ...workflow.scope,
    inScope: [...syncedSettings.scopeIn],
    outOfScope: [...syncedSettings.scopeOut],
    authorized,
    authorizedAt,
    authorizedBy,
  };

  const now = new Date().toISOString();
  return {
    ...workflow,
    workspaceId: workflow.workspaceId ?? workspaceId,
    targetLabel: deriveTargetLabel({ ...workflow, scope: syncedScope, settings: syncedSettings }),
    scope: syncedScope,
    settings: syncedSettings,
    scheduleCron: syncedSettings.schedule === 'manual' ? null : syncedSettings.schedule,
    createdAt: workflow.createdAt ?? workflow.updatedAt ?? now,
    updatedAt: workflow.updatedAt ?? now,
    archivedAt: workflow.archivedAt ?? null,
  };
}

export interface ResolvedStorageConfig {
  selfHosted: boolean;
  deploymentMode: DeploymentMode;
  dataDir: string;
  dbPath: string;
}

export function isSelfHostedMode(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env.RECONFLOW_SELF_HOSTED?.trim().toLowerCase();
  return raw === 'true' || raw === '1' || raw === 'yes';
}

export function resolveStorageConfig(env: NodeJS.ProcessEnv = process.env): ResolvedStorageConfig {
  const selfHosted = isSelfHostedMode(env);
  const explicitDb = env.RECONFLOW_DB_PATH?.trim();
  const explicitDataDir = env.RECONFLOW_DATA_DIR?.trim();

  if (explicitDb === ':memory:') {
    return {
      selfHosted,
      deploymentMode: selfHosted ? 'self-hosted' : 'cloud',
      dataDir: explicitDataDir ? path.resolve(explicitDataDir) : path.resolve(process.cwd(), 'data'),
      dbPath: ':memory:',
    };
  }

  const dataDir = explicitDataDir
    ? path.resolve(explicitDataDir)
    : explicitDb
      ? path.dirname(path.resolve(explicitDb))
      : path.resolve(process.cwd(), 'data');

  const dbPath = explicitDb ? path.resolve(explicitDb) : path.join(dataDir, 'reconflow.sqlite');

  return {
    selfHosted,
    deploymentMode: selfHosted ? 'self-hosted' : 'cloud',
    dataDir,
    dbPath,
  };
}

export class ReconDatabase {
  private db: Database.Database;
  private lastEditorTabByWorkflow = new Map<string, string>();
  private readonly selfHosted: boolean;
  private actualDbPath = ':memory:';
  private dataDir = '';
  private persistent = false;
  private walMode = false;
  private migrationReport: SettingsMigrationReport = {
    migratedDefaultServerWorkflows: 0,
    migratedDefaultServerNodes: 0,
    migratedGlobalExclusionsWorkflows: 0,
    migratedRetentionWorkflows: 0,
    retentionOldValues: [],
    chosenGlobalRetention: getDefaultGlobalRetention(),
  };

  constructor(dbPath?: string, options?: { selfHosted?: boolean }) {
    const resolved = resolveStorageConfig();
    this.selfHosted = options?.selfHosted ?? resolved.selfHosted;
    const preferredPath = dbPath ?? resolved.dbPath;
    this.dataDir =
      preferredPath === ':memory:' ? resolved.dataDir : path.dirname(path.resolve(preferredPath));
    this.db = this.openDatabase(preferredPath);
    this.migrate();
  }

  getMigrationReport(): SettingsMigrationReport {
    return structuredClone(this.migrationReport);
  }

  close(): void {
    this.db.close();
  }

  private openDatabase(preferredPath: string): Database.Database {
    if (preferredPath === ':memory:') {
      const memDb = new Database(':memory:');
      memDb.pragma('foreign_keys = ON');
      this.actualDbPath = ':memory:';
      this.persistent = false;
      this.walMode = false;
      return memDb;
    }

    const primaryPath = path.resolve(preferredPath);
    const fallbackPath = path.join(
      os.tmpdir(),
      'reconflow',
      path.basename(preferredPath) || 'reconflow.sqlite',
    );
    // In self-hosted / Docker mode, never silently fall back to ephemeral /tmp or :memory:
    // because silent fallback would lose all saved workflows, versions, and runs on restart.
    const candidates = this.selfHosted
      ? [primaryPath]
      : primaryPath === fallbackPath
        ? [primaryPath]
        : [primaryPath, fallbackPath];

    let lastError: unknown = null;
    for (const candidate of candidates) {
      let instance: Database.Database | null = null;
      try {
        const dir = path.dirname(candidate);
        if (!fs.existsSync(dir)) {
          fs.mkdirSync(dir, { recursive: true });
        }
        instance = new Database(candidate);
        const mode = String(instance.pragma('journal_mode = WAL', { simple: true }) ?? '').toLowerCase();
        instance.pragma('foreign_keys = ON');
        instance.pragma('busy_timeout = 5000');
        this.actualDbPath = candidate;
        this.dataDir = dir;
        this.persistent = true;
        this.walMode = mode === 'wal';
        if (candidate !== primaryPath) {
          console.warn(
            `[ReconFlow] Could not open SQLite at ${primaryPath}; using writable fallback ${candidate}`,
          );
        }
        return instance;
      } catch (err) {
        lastError = err;
        try {
          instance?.close();
        } catch {
          // ignore close error on failed handle
        }
      }
    }

    if (this.selfHosted) {
      const reason = lastError instanceof Error ? lastError.message : String(lastError);
      throw new Error(
        `[ReconFlow] Self-hosted storage initialization failed for "${primaryPath}": ${reason}. ` +
          `Ensure the persistent volume/directory is mounted and writable by the container user (e.g. chown -R 1001:1001 ./data).`,
      );
    }

    console.warn(
      `[ReconFlow] Could not open SQLite on disk (${lastError instanceof Error ? lastError.message : String(lastError)}); falling back to :memory:`,
    );
    const memDb = new Database(':memory:');
    memDb.pragma('foreign_keys = ON');
    this.actualDbPath = ':memory:';
    this.persistent = false;
    this.walMode = false;
    return memDb;
  }

  getStorageDiagnostics(): StorageDiagnostics {
    return {
      deploymentMode: this.selfHosted ? 'self-hosted' : 'cloud',
      engine: 'sqlite',
      dbPath: this.actualDbPath,
      dataDir: this.dataDir,
      persistent: this.persistent,
      walMode: this.walMode,
      masterKeySource: getMasterKeySource(),
    };
  }

  checkpointAndClose(): void {
    try {
      if (this.persistent && this.walMode && this.db.open) {
        this.db.pragma('wal_checkpoint(TRUNCATE)');
      }
    } catch (err) {
      console.warn('[ReconFlow] WAL checkpoint warning on shutdown:', err instanceof Error ? err.message : String(err));
    } finally {
      if (this.db.open) {
        this.db.close();
      }
    }
  }

  private hasColumn(table: string, column: string): boolean {
    const cols = this.db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    return cols.some((c) => c.name === column);
  }

  private ensureColumn(table: string, column: string, definition: string): void {
    if (!this.hasColumn(table, column)) {
      this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    }
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        email TEXT UNIQUE NOT NULL,
        password_hash TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'owner',
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS sessions (
        token TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS workspaces (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        owner_id TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS servers (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        name TEXT NOT NULL,
        host TEXT NOT NULL,
        port INTEGER NOT NULL DEFAULT 22,
        username TEXT NOT NULL,
        auth_type TEXT NOT NULL,
        encrypted_secrets TEXT NOT NULL,
        credential_fingerprint TEXT NOT NULL,
        host_key_fingerprint TEXT,
        host_key_trusted INTEGER NOT NULL DEFAULT 0,
        jump_host TEXT,
        tags_json TEXT NOT NULL DEFAULT '[]',
        status TEXT NOT NULL DEFAULT 'needs_attention',
        os_info TEXT,
        arch TEXT,
        package_manager TEXT,
        has_sudo INTEGER,
        latency_ms INTEGER,
        onboarded INTEGER NOT NULL DEFAULT 0,
        max_concurrency INTEGER NOT NULL DEFAULT 3,
        tools_json TEXT NOT NULL DEFAULT '{}',
        has_provider_config INTEGER NOT NULL DEFAULT 0,
        last_seen_at TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS workflows (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        graph_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS runs (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        workflow_id TEXT NOT NULL,
        workflow_name TEXT NOT NULL,
        status TEXT NOT NULL,
        transport_mode TEXT NOT NULL,
        started_at TEXT NOT NULL,
        finished_at TEXT,
        duration_ms INTEGER,
        run_json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS run_nodes (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        node_id TEXT NOT NULL,
        status TEXT NOT NULL,
        server_id TEXT,
        progress REAL,
        started_at TEXT,
        finished_at TEXT,
        exit_code INTEGER,
        remote_pid INTEGER,
        remote_log_path TEXT,
        items_out INTEGER NOT NULL DEFAULT 0,
        error_message TEXT
      );

      CREATE TABLE IF NOT EXISTS activities (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        workflow_id TEXT,
        workflow_name TEXT,
        run_id TEXT,
        type TEXT NOT NULL,
        message TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS audit_logs (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        user_email TEXT NOT NULL,
        run_id TEXT,
        node_id TEXT,
        server_id TEXT,
        server_name TEXT,
        action TEXT NOT NULL,
        command_redacted TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS workspace_settings (
        workspace_id TEXT PRIMARY KEY,
        transport_mode TEXT NOT NULL DEFAULT 'ssh',
        rate_limits_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS scheduler_state (
        workflow_id TEXT PRIMARY KEY,
        last_triggered_minute TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS workflow_versions (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        workflow_id TEXT NOT NULL,
        number INTEGER NOT NULL DEFAULT 1,
        revision INTEGER NOT NULL DEFAULT 1,
        hash TEXT NOT NULL DEFAULT '',
        label TEXT NOT NULL DEFAULT '',
        created_by TEXT NOT NULL DEFAULT 'run',
        trigger TEXT NOT NULL DEFAULT 'run',
        graph_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS workspace_creations (
        id TEXT PRIMARY KEY,
        ip TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS schedule_grants (
        grant_id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        workflow_id TEXT NOT NULL,
        server_id TEXT NOT NULL,
        workflow_version_hash TEXT NOT NULL,
        cron TEXT NOT NULL,
        max_runs INTEGER NOT NULL DEFAULT 1000,
        runs_used INTEGER NOT NULL DEFAULT 0,
        issued_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        revoked_at TEXT,
        grant_json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS workflow_webhooks (
        workflow_id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        token TEXT UNIQUE NOT NULL,
        secret_encrypted TEXT NOT NULL,
        created_at TEXT NOT NULL,
        rotated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS webhook_request_logs (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        workflow_id TEXT NOT NULL,
        received_at TEXT NOT NULL,
        status_code INTEGER NOT NULL,
        accepted INTEGER NOT NULL,
        reason TEXT NOT NULL,
        source_ip TEXT,
        redacted_headers_json TEXT NOT NULL,
        payload_bytes INTEGER NOT NULL,
        run_id TEXT
      );
    `);

    // Additive columns on existing tables (preserving existing user rows)
    this.ensureColumn('workspaces', 'recovery_key_hash', 'TEXT');
    this.ensureColumn('workspaces', 'created_by_ip', 'TEXT');
    this.ensureColumn('workspaces', 'signing_public_key_pem', 'TEXT');
    this.ensureColumn('workspaces', 'signing_key_fingerprint', 'TEXT');
    this.ensureColumn('workspaces', 'signing_private_key_encrypted', 'TEXT');
    this.ensureColumn('workspaces', 'signing_key_updated_at', 'TEXT');

    this.ensureColumn('servers', 'client_encrypted_secrets', 'TEXT');
    this.ensureColumn('servers', 'connection_type', "TEXT NOT NULL DEFAULT 'ssh'");
    this.ensureColumn('servers', 'system_family', "TEXT NOT NULL DEFAULT 'unknown'");
    this.ensureColumn('servers', 'agent_public_key', 'TEXT');
    this.ensureColumn('servers', 'agent_key_fingerprint', 'TEXT');
    this.ensureColumn('servers', 'agent_version', 'TEXT');
    this.ensureColumn('servers', 'agent_mode', "TEXT NOT NULL DEFAULT 'recon-only'");
    this.ensureColumn('servers', 'agent_hostname', 'TEXT');
    this.ensureColumn('servers', 'agent_run_as_user', 'TEXT');
    this.ensureColumn('servers', 'agent_init_system', 'TEXT');
    this.ensureColumn('servers', 'agent_revoked_at', 'TEXT');
    this.ensureColumn('servers', 'agent_online', 'INTEGER NOT NULL DEFAULT 0');
    this.ensureColumn('servers', 'enroll_token_hash', 'TEXT');
    this.ensureColumn('servers', 'enroll_token_expires_at', 'TEXT');
    this.ensureColumn('servers', 'enroll_token_used_at', 'TEXT');
    this.ensureColumn('servers', 'preflight_report_json', 'TEXT');
    this.ensureColumn('servers', 'install_logs_json', "TEXT NOT NULL DEFAULT '[]'");
    this.ensureColumn('servers', 'is_builtin_toolbox', 'INTEGER NOT NULL DEFAULT 0');
    this.ensureColumn('servers', 'toolbox_image', 'TEXT');
    this.ensureColumn('servers', 'toolbox_allow_raw_sockets', 'INTEGER NOT NULL DEFAULT 0');
    this.ensureColumn('servers', 'toolbox_allow_internal_targets', 'INTEGER NOT NULL DEFAULT 0');
    this.ensureColumn('servers', 'toolbox_workspace_enabled', 'INTEGER NOT NULL DEFAULT 1');

    this.ensureColumn('workflows', 'target_label', "TEXT NOT NULL DEFAULT ''");
    this.ensureColumn('workflows', 'settings_json', 'TEXT');
    this.ensureColumn('workflows', 'created_at', 'TEXT');
    this.ensureColumn('workflows', 'archived_at', 'TEXT');
    this.ensureColumn('workflows', 'revision', 'INTEGER NOT NULL DEFAULT 1');
    this.ensureColumn('workflows', 'draft_revision', 'INTEGER NOT NULL DEFAULT 1');
    this.ensureColumn('workflows', 'draft_updated_at', 'TEXT');

    this.ensureColumn('workflow_versions', 'number', 'INTEGER NOT NULL DEFAULT 1');
    this.ensureColumn('workflow_versions', 'hash', "TEXT NOT NULL DEFAULT ''");
    this.ensureColumn('workflow_versions', 'created_by', "TEXT NOT NULL DEFAULT 'run'");

    this.ensureColumn('runs', 'trigger', "TEXT NOT NULL DEFAULT 'manual'");
    this.ensureColumn('runs', 'progress', 'REAL NOT NULL DEFAULT 0');
    this.ensureColumn('runs', 'counts_json', 'TEXT');
    this.ensureColumn('runs', 'version_id', 'TEXT');
    this.ensureColumn('runs', 'version_number', 'INTEGER');
    this.ensureColumn('runs', 'failure_reason', 'TEXT');
    this.ensureColumn('runs', 'items_count', 'INTEGER NOT NULL DEFAULT 0');
    this.ensureColumn('runs', 'failed_node_count', 'INTEGER NOT NULL DEFAULT 0');
    this.ensureColumn('runs', 'ok_node_count', 'INTEGER NOT NULL DEFAULT 0');

    this.ensureColumn('run_nodes', 'node_type', 'TEXT');
    this.ensureColumn('run_nodes', 'node_label', 'TEXT');
    this.ensureColumn('run_nodes', 'fix_hint', 'TEXT');
    this.ensureColumn('run_nodes', 'stderr_tail_json', 'TEXT');

    this.ensureColumn('workspace_settings', 'run_retention_max_count', 'INTEGER NOT NULL DEFAULT 200');
    this.ensureColumn('workspace_settings', 'run_retention_max_days', 'INTEGER NOT NULL DEFAULT 90');

    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_runs_ws_started ON runs (workspace_id, started_at DESC);
      CREATE INDEX IF NOT EXISTS idx_runs_workspace_wf ON runs (workspace_id, workflow_id, started_at DESC);
      CREATE INDEX IF NOT EXISTS idx_runs_ws_status_started ON runs (workspace_id, status, started_at DESC);
      CREATE INDEX IF NOT EXISTS idx_runs_ws_items_started ON runs (workspace_id, items_count DESC, started_at DESC);
      CREATE INDEX IF NOT EXISTS idx_runs_version ON runs (version_id);
      CREATE INDEX IF NOT EXISTS idx_run_nodes_run ON run_nodes (run_id);
      CREATE INDEX IF NOT EXISTS idx_run_nodes_run_type_status ON run_nodes (run_id, node_type, status);
      CREATE INDEX IF NOT EXISTS idx_run_nodes_type_status_run ON run_nodes (node_type, status, run_id);
      CREATE INDEX IF NOT EXISTS idx_activities_ws ON activities (workspace_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_wf_versions_wf ON workflow_versions (workspace_id, workflow_id, number DESC, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_ws_creations_ip ON workspace_creations (ip, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_servers_enroll_hash ON servers (enroll_token_hash);
      CREATE INDEX IF NOT EXISTS idx_schedule_grants_wf ON schedule_grants (workspace_id, workflow_id);
      CREATE INDEX IF NOT EXISTS idx_workflow_webhooks_token ON workflow_webhooks (token);
      CREATE INDEX IF NOT EXISTS idx_webhook_logs_wf ON webhook_request_logs (workspace_id, workflow_id, received_at DESC);
    `);

    // Backfill newly added run_nodes.node_type & runs summary columns for pre-existing rows (idempotent)
    const missingNodeTypes = (
      this.db.prepare('SELECT COUNT(*) as c FROM run_nodes WHERE node_type IS NULL').get() as { c: number }
    ).c;
    if (missingNodeTypes > 0) {
      const existingRuns = this.db
        .prepare('SELECT id, run_json FROM runs')
        .all() as Array<{ id: string; run_json: string }>;
      const updRun = this.db.prepare(
        'UPDATE runs SET failure_reason = ?, items_count = ?, failed_node_count = ?, ok_node_count = ? WHERE id = ?',
      );
      const updNode = this.db.prepare(
        'UPDATE run_nodes SET node_type = ?, node_label = ?, fix_hint = ?, stderr_tail_json = ? WHERE id = ?',
      );
      const backfillTx = this.db.transaction(() => {
        for (const r of existingRuns) {
          try {
            const parsed = JSON.parse(r.run_json) as RunRecord;
            const nrs = Object.values(parsed.nodeResults ?? {});
            const failedCount = nrs.filter((n) => n.status === 'failed').length;
            const okCount = nrs.filter((n) => n.status === 'done').length;
            const itemsCount = parsed.mergedItems?.length ?? 0;
            const reason = parsed.failureReason ?? parsed.failedReason ?? null;
            updRun.run(reason, itemsCount, failedCount, okCount, r.id);
            for (const nr of nrs) {
              updNode.run(
                nr.nodeType ?? null,
                nr.nodeLabel ?? null,
                nr.fixHint ?? null,
                nr.stderrTail ? JSON.stringify(nr.stderrTail) : null,
                `${r.id}:${nr.nodeId}`,
              );
            }
          } catch {
            // skip malformed legacy json
          }
        }
      });
      backfillTx();
    }

    // Automatically migrate legacy autosave version clutter if present (idempotent, backed up first)
    const legacyCount = (
      this.db
        .prepare("SELECT COUNT(*) as c FROM workflow_versions WHERE trigger IN ('autosave', 'conflict-backup', 'import')")
        .get() as { c: number }
    ).c;
    if (legacyCount > 0) {
      migrateLegacyVersions(this.db, { dryRun: false });
    }

    // Run idempotent settings & defaultServerId migrations (E4, F1, F2)
    this.migrationReport = this.runCanvasCleanupMigrations();
  }

  /**
   * Idempotent migration for Canvas Clean-Up:
   * 1. E4: Copies any stored `workflow.settings.defaultServerId` onto unassigned CLI tool nodes, then drops the field.
   * 2. F1: If a legacy `global_exclusions_json` column exists on `workspace_settings`, copies exclusions into workflows once, then clears it.
   * 3. F2: Reads any legacy per-workflow `runRetentionMaxCount`/`runRetentionMaxDays`, picks the most common pair (mode) as the global default, strips the fields from workflows, and records the old values.
   */
  runCanvasCleanupMigrations(): SettingsMigrationReport {
    const defaultRet = getDefaultGlobalRetention();
    const report: SettingsMigrationReport = {
      migratedDefaultServerWorkflows: 0,
      migratedDefaultServerNodes: 0,
      migratedGlobalExclusionsWorkflows: 0,
      migratedRetentionWorkflows: 0,
      retentionOldValues: [],
      chosenGlobalRetention: { ...defaultRet },
    };

    const wfRows = this.db
      .prepare('SELECT id, workspace_id, name, graph_json, settings_json FROM workflows')
      .all() as Array<{
      id: string;
      workspace_id: string;
      name: string;
      graph_json: string;
      settings_json: string | null;
    }>;

    // F1: Check if legacy global_exclusions_json column exists on workspace_settings
    const wsCols = this.db.prepare('PRAGMA table_info(workspace_settings)').all() as Array<{ name: string }>;
    const hasGlobalExclCol = wsCols.some((c) => c.name === 'global_exclusions_json');
    const globalExclByWs = new Map<string, string[]>();
    if (hasGlobalExclCol) {
      const wsRows = this.db
        .prepare('SELECT workspace_id, global_exclusions_json FROM workspace_settings WHERE global_exclusions_json IS NOT NULL')
        .all() as Array<{ workspace_id: string; global_exclusions_json: string }>;
      for (const r of wsRows) {
        try {
          const arr = JSON.parse(r.global_exclusions_json) as unknown;
          if (Array.isArray(arr)) {
            const clean = arr.map((x) => String(x).trim()).filter(Boolean);
            if (clean.length > 0) globalExclByWs.set(r.workspace_id, clean);
          }
        } catch {
          // ignore malformed legacy json
        }
      }
    }

    // Track per-workspace retention frequencies to pick the mode
    const retentionFreqByWs = new Map<string, Map<string, { maxCount: number; maxDays: number; count: number }>>();

    const updWf = this.db.prepare('UPDATE workflows SET graph_json = ?, settings_json = ? WHERE id = ?');
    const tx = this.db.transaction(() => {
      for (const row of wfRows) {
        let graph: WorkflowGraph;
        try {
          graph = JSON.parse(row.graph_json) as WorkflowGraph;
        } catch {
          continue;
        }
        let rawSettings: Record<string, unknown> = {};
        if (row.settings_json) {
          try {
            rawSettings = JSON.parse(row.settings_json) as Record<string, unknown>;
          } catch {
            rawSettings = {};
          }
        } else if (graph.settings) {
          rawSettings = { ...(graph.settings as unknown as Record<string, unknown>) };
        }

        let dirty = false;

        // Preserve workflow.settings.defaultServerId (still supported in Workflow Settings).

        // Also strip legacy node `pinned` flag if present
        if (graph.nodes.some((n) => 'pinned' in (n.data as unknown as Record<string, unknown>))) {
          graph.nodes = graph.nodes.map((n) => {
            const nextData = { ...(n.data as unknown as Record<string, unknown>) };
            delete nextData.pinned;
            return { ...n, data: nextData as unknown as WorkflowGraph['nodes'][number]['data'] };
          });
          dirty = true;
        }

        // 2. F1: Legacy global exclusions -> copy into workflow scopeOut / scope.outOfScope
        const wsExcl = globalExclByWs.get(row.workspace_id);
        if (wsExcl && wsExcl.length > 0) {
          const curOut = Array.isArray(rawSettings.scopeOut)
            ? (rawSettings.scopeOut as string[])
            : graph.scope?.outOfScope ?? [];
          const merged = Array.from(new Set([...curOut, ...wsExcl]));
          rawSettings.scopeOut = merged;
          if (graph.scope) graph.scope.outOfScope = merged;
          report.migratedGlobalExclusionsWorkflows += 1;
          dirty = true;
        }

        // 3. F2: Legacy per-workflow retention -> record old values & strip
        const hasLegacyCount = 'runRetentionMaxCount' in rawSettings;
        const hasLegacyDays = 'runRetentionMaxDays' in rawSettings;
        if (hasLegacyCount || hasLegacyDays) {
          const mc =
            typeof rawSettings.runRetentionMaxCount === 'number' && rawSettings.runRetentionMaxCount >= 1
              ? Math.floor(rawSettings.runRetentionMaxCount)
              : defaultRet.maxRunsPerWorkflow;
          const md =
            typeof rawSettings.runRetentionMaxDays === 'number' && rawSettings.runRetentionMaxDays >= 1
              ? Math.floor(rawSettings.runRetentionMaxDays)
              : defaultRet.maxRunAgeDays;
          report.migratedRetentionWorkflows += 1;
          report.retentionOldValues.push({
            workflowId: row.id,
            workflowName: row.name,
            maxCount: mc,
            maxDays: md,
          });
          let freq = retentionFreqByWs.get(row.workspace_id);
          if (!freq) {
            freq = new Map();
            retentionFreqByWs.set(row.workspace_id, freq);
          }
          const key = `${mc}:${md}`;
          const prev = freq.get(key);
          freq.set(key, { maxCount: mc, maxDays: md, count: (prev?.count ?? 0) + 1 });

          delete rawSettings.runRetentionMaxCount;
          delete rawSettings.runRetentionMaxDays;
          dirty = true;
        }

        if (dirty) {
          graph.settings = rawSettings as unknown as WorkflowSettings;
          updWf.run(JSON.stringify(graph), JSON.stringify(rawSettings), row.id);
        }
      }

      // Apply computed retention mode per workspace
      const updWsRet = this.db.prepare(
        `INSERT INTO workspace_settings (workspace_id, transport_mode, rate_limits_json, run_retention_max_count, run_retention_max_days, updated_at)
         VALUES (?, 'ssh', ?, ?, ?, ?)
         ON CONFLICT(workspace_id) DO UPDATE SET
           run_retention_max_count = excluded.run_retention_max_count,
           run_retention_max_days = excluded.run_retention_max_days,
           updated_at = excluded.updated_at`,
      );
      const nowIso = new Date().toISOString();
      for (const [wsId, freq] of retentionFreqByWs.entries()) {
        const ranked = Array.from(freq.values()).sort(
          (a, b) => b.count - a.count || b.maxCount - a.maxCount || b.maxDays - a.maxDays,
        );
        const winner = ranked[0];
        if (winner) {
          updWsRet.run(wsId, JSON.stringify(DEFAULT_RATE_LIMITS), winner.maxCount, winner.maxDays, nowIso);
          report.chosenGlobalRetention = {
            maxRunsPerWorkflow: winner.maxCount,
            maxRunAgeDays: winner.maxDays,
          };
        }
      }

      if (hasGlobalExclCol && globalExclByWs.size > 0) {
        this.db.prepare('UPDATE workspace_settings SET global_exclusions_json = NULL').run();
      }
    });
    tx();

    return report;
  }

  getRawDatabase(): Database.Database {
    return this.db;
  }

  // ---- Anonymous Workspaces & Recovery Key Auth ----
  countWorkspaceCreationsByIpLast24h(ip: string): number {
    const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const row = this.db
      .prepare('SELECT COUNT(*) as c FROM workspace_creations WHERE ip = ? AND created_at >= ?')
      .get(ip, cutoff) as { c: number };
    return row.c;
  }

  createAnonymousWorkspace(params: {
    workspaceId: string;
    name?: string;
    recoveryKeyHash: string;
    ip: string;
  }): WorkspaceRecord {
    const now = new Date().toISOString();
    const wsName = params.name?.trim() || 'Recon workspace';
    this.db
      .prepare(
        'INSERT INTO workspaces (id, name, owner_id, recovery_key_hash, created_by_ip, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(params.workspaceId, wsName, 'anon', params.recoveryKeyHash, params.ip, now);

    this.db
      .prepare(
        'INSERT OR IGNORE INTO workspace_settings (workspace_id, transport_mode, rate_limits_json, updated_at) VALUES (?, ?, ?, ?)',
      )
      .run(params.workspaceId, 'ssh', JSON.stringify(DEFAULT_RATE_LIMITS), now);

    this.db
      .prepare('INSERT INTO workspace_creations (id, ip, created_at) VALUES (?, ?, ?)')
      .run(`wc-${crypto.randomUUID().slice(0, 10)}`, params.ip, now);

    return {
      id: params.workspaceId,
      name: wsName,
      ownerId: 'anon',
      createdAt: now,
    };
  }

  getWorkspaceRecoveryHash(workspaceId: string): string | null {
    const row = this.db
      .prepare('SELECT recovery_key_hash FROM workspaces WHERE id = ?')
      .get(workspaceId) as { recovery_key_hash: string | null } | undefined;
    return row?.recovery_key_hash ?? null;
  }

  workspaceExists(workspaceId: string): boolean {
    const row = this.db.prepare('SELECT id FROM workspaces WHERE id = ?').get(workspaceId);
    return Boolean(row);
  }

  rotateWorkspaceRecoveryKey(
    workspaceId: string,
    newRecoveryKeyHash: string,
    reEncryptedServers: Array<{ id: string; clientEncryptedSecrets: string }>,
  ): void {
    const tx = this.db.transaction(() => {
      this.db
        .prepare('UPDATE workspaces SET recovery_key_hash = ? WHERE id = ?')
        .run(newRecoveryKeyHash, workspaceId);
      const updateSrv = this.db.prepare(
        'UPDATE servers SET client_encrypted_secrets = ?, encrypted_secrets = ? WHERE workspace_id = ? AND id = ?',
      );
      for (const item of reEncryptedServers) {
        updateSrv.run(item.clientEncryptedSecrets, '', workspaceId, item.id);
      }
    });
    tx();
  }

  // ---- Workspaces ----
  getWorkspace(workspaceId: string): WorkspaceRecord {
    const row = this.db
      .prepare('SELECT id, name, owner_id, created_at FROM workspaces WHERE id = ?')
      .get(workspaceId) as { id: string; name: string; owner_id: string; created_at: string } | undefined;
    if (!row) {
      const now = new Date().toISOString();
      this.db
        .prepare('INSERT OR IGNORE INTO workspaces (id, name, owner_id, created_at) VALUES (?, ?, ?, ?)')
        .run(workspaceId, DEFAULT_WORKSPACE_NAME, DEFAULT_USER_ID, now);
      return { id: workspaceId, name: DEFAULT_WORKSPACE_NAME, ownerId: DEFAULT_USER_ID, createdAt: now };
    }
    return {
      id: row.id,
      name: row.name,
      ownerId: row.owner_id,
      createdAt: row.created_at,
    };
  }

  updateWorkspaceName(workspaceId: string, name: string): WorkspaceRecord {
    this.db.prepare('UPDATE workspaces SET name = ? WHERE id = ?').run(name.trim(), workspaceId);
    return this.getWorkspace(workspaceId);
  }

  // ---- Users & Sessions ----
  getUserByEmail(email: string): DbUser | null {
    const row = this.db
      .prepare('SELECT id, email, password_hash, workspace_id, role, created_at FROM users WHERE email = ?')
      .get(email.toLowerCase()) as
      | { id: string; email: string; password_hash: string; workspace_id: string; role: 'owner' | 'member'; created_at: string }
      | undefined;
    if (!row) return null;
    return {
      id: row.id,
      email: row.email,
      passwordHash: row.password_hash,
      workspaceId: row.workspace_id,
      role: row.role,
      createdAt: row.created_at,
    };
  }

  getUserById(id: string): DbUser | null {
    const row = this.db
      .prepare('SELECT id, email, password_hash, workspace_id, role, created_at FROM users WHERE id = ?')
      .get(id) as
      | { id: string; email: string; password_hash: string; workspace_id: string; role: 'owner' | 'member'; created_at: string }
      | undefined;
    if (!row) return null;
    return {
      id: row.id,
      email: row.email,
      passwordHash: row.password_hash,
      workspaceId: row.workspace_id,
      role: row.role,
      createdAt: row.created_at,
    };
  }

  countUsers(): number {
    const row = this.db.prepare('SELECT COUNT(*) as c FROM users').get() as { c: number };
    return row.c;
  }

  createUser(email: string, passwordHash: string, workspaceId?: string): DbUser {
    const id = `usr-${crypto.randomUUID().slice(0, 8)}`;
    const wsId = workspaceId ?? (this.countUsers() === 0 ? DEFAULT_WORKSPACE_ID : `ws-${crypto.randomUUID().slice(0, 8)}`);
    const now = new Date().toISOString();
    this.db
      .prepare('INSERT INTO users (id, email, password_hash, workspace_id, role, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, email.toLowerCase(), passwordHash, wsId, 'owner', now);

    if (wsId !== DEFAULT_WORKSPACE_ID) {
      this.db
        .prepare('INSERT OR IGNORE INTO workspaces (id, name, owner_id, created_at) VALUES (?, ?, ?, ?)')
        .run(wsId, DEFAULT_WORKSPACE_NAME, id, now);
      this.db
        .prepare(
          'INSERT OR IGNORE INTO workspace_settings (workspace_id, transport_mode, rate_limits_json, updated_at) VALUES (?, ?, ?, ?)',
        )
        .run(wsId, 'mock', JSON.stringify(DEFAULT_RATE_LIMITS), now);
    }

    return { id, email: email.toLowerCase(), passwordHash, workspaceId: wsId, role: 'owner', createdAt: now };
  }

  createSession(userId: string): { token: string; expiresAt: string } {
    const token = crypto.randomBytes(32).toString('base64url');
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000).toISOString();
    this.db
      .prepare('INSERT INTO sessions (token, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
      .run(token, userId, expiresAt, now.toISOString());
    return { token, expiresAt };
  }

  getUserBySessionToken(token: string): DbUser | null {
    const row = this.db
      .prepare(
        `SELECT u.id, u.email, u.password_hash, u.workspace_id, u.role, u.created_at, s.expires_at
         FROM sessions s JOIN users u ON u.id = s.user_id
         WHERE s.token = ?`,
      )
      .get(token) as
      | {
          id: string;
          email: string;
          password_hash: string;
          workspace_id: string;
          role: 'owner' | 'member';
          created_at: string;
          expires_at: string;
        }
      | undefined;
    if (!row) return null;
    if (new Date(row.expires_at).getTime() < Date.now()) {
      this.db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
      return null;
    }
    return {
      id: row.id,
      email: row.email,
      passwordHash: row.password_hash,
      workspaceId: row.workspace_id,
      role: row.role,
      createdAt: row.created_at,
    };
  }

  deleteSession(token: string): void {
    this.db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
  }

  // ---- Workspace Signing Keys (Zero-Knowledge ECDSA P-256) ----
  getWorkspaceSigningKey(workspaceId: string): {
    publicKeyPem: string;
    fingerprint: string;
    encryptedPrivateKey: string;
    updatedAt: string;
  } | null {
    const row = this.db
      .prepare(
        `SELECT signing_public_key_pem, signing_key_fingerprint, signing_private_key_encrypted, signing_key_updated_at
         FROM workspaces WHERE id = ?`,
      )
      .get(workspaceId) as
      | {
          signing_public_key_pem: string | null;
          signing_key_fingerprint: string | null;
          signing_private_key_encrypted: string | null;
          signing_key_updated_at: string | null;
        }
      | undefined;
    if (!row || !row.signing_public_key_pem || !row.signing_key_fingerprint || !row.signing_private_key_encrypted) {
      return null;
    }
    return {
      publicKeyPem: row.signing_public_key_pem,
      fingerprint: row.signing_key_fingerprint,
      encryptedPrivateKey: row.signing_private_key_encrypted,
      updatedAt: row.signing_key_updated_at ?? new Date().toISOString(),
    };
  }

  setWorkspaceSigningKey(
    workspaceId: string,
    key: { publicKeyPem: string; fingerprint: string; encryptedPrivateKey: string; updatedAt?: string },
  ): void {
    const updatedAt = key.updatedAt ?? new Date().toISOString();
    this.db
      .prepare(
        `UPDATE workspaces
         SET signing_public_key_pem = ?, signing_key_fingerprint = ?, signing_private_key_encrypted = ?, signing_key_updated_at = ?
         WHERE id = ?`,
      )
      .run(key.publicKeyPem, key.fingerprint, key.encryptedPrivateKey, updatedAt, workspaceId);
  }

  // ---- Servers ----
  private mapServerRow(row: Record<string, unknown>): ServerRecord {
    const connType = row.connection_type === 'agent' ? 'agent' : 'ssh';
    let preflightReport: ServerRecord['preflightReport'] = null;
    if (typeof row.preflight_report_json === 'string' && row.preflight_report_json) {
      try {
        preflightReport = JSON.parse(row.preflight_report_json) as ServerRecord['preflightReport'];
      } catch {
        preflightReport = null;
      }
    }
    let installLogs: ServerInstallLogEntry[] = [];
    if (typeof row.install_logs_json === 'string' && row.install_logs_json) {
      try {
        const parsed = JSON.parse(row.install_logs_json) as unknown;
        if (Array.isArray(parsed)) {
          installLogs = parsed as ServerInstallLogEntry[];
        }
      } catch {
        installLogs = [];
      }
    }
    return {
      id: String(row.id),
      workspaceId: String(row.workspace_id),
      name: String(row.name),
      connectionType: connType,
      systemFamily: (row.system_family ? String(row.system_family) : 'unknown') as ServerRecord['systemFamily'],
      host: String(row.host),
      port: Number(row.port),
      username: String(row.username),
      authType: row.auth_type === 'password' ? 'password' : 'private_key',
      credentialFingerprint: String(row.credential_fingerprint),
      clientEncryptedSecrets: row.client_encrypted_secrets ? String(row.client_encrypted_secrets) : null,
      hostKeyFingerprint: row.host_key_fingerprint ? String(row.host_key_fingerprint) : null,
      hostKeyTrusted: Boolean(row.host_key_trusted),
      jumpHost: row.jump_host ? String(row.jump_host) : null,
      tags: JSON.parse(String(row.tags_json || '[]')) as string[],
      status: String(row.status) as ServerStatus,
      osInfo: row.os_info ? String(row.os_info) : null,
      arch: row.arch ? String(row.arch) : null,
      packageManager: row.package_manager ? String(row.package_manager) : null,
      hasSudo: row.has_sudo === null ? null : Boolean(row.has_sudo),
      latencyMs: row.latency_ms === null ? null : Number(row.latency_ms),
      onboarded: Boolean(row.onboarded),
      maxConcurrency: Number(row.max_concurrency || 3),
      tools: JSON.parse(String(row.tools_json || '{}')) as Record<string, ToolVersionInfo>,
      hasProviderConfig: Boolean(row.has_provider_config),
      lastSeenAt: row.last_seen_at ? String(row.last_seen_at) : null,
      createdAt: String(row.created_at),
      agentPublicKey: row.agent_public_key ? String(row.agent_public_key) : null,
      agentKeyFingerprint: row.agent_key_fingerprint ? String(row.agent_key_fingerprint) : null,
      agentVersion: row.agent_version ? String(row.agent_version) : null,
      agentMode: row.agent_mode === 'allow-installs' ? 'allow-installs' : 'recon-only',
      agentHostname: row.agent_hostname ? String(row.agent_hostname) : null,
      agentRunAsUser: row.agent_run_as_user ? String(row.agent_run_as_user) : null,
      agentInitSystem: row.agent_init_system ? String(row.agent_init_system) : null,
      agentRevokedAt: row.agent_revoked_at ? String(row.agent_revoked_at) : null,
      agentOnline: Boolean(row.agent_online),
      enrollTokenExpiresAt: row.enroll_token_expires_at ? String(row.enroll_token_expires_at) : null,
      enrollTokenUsedAt: row.enroll_token_used_at ? String(row.enroll_token_used_at) : null,
      preflightReport,
      installLogs,
      isBuiltinToolbox: Boolean(row.is_builtin_toolbox),
      toolboxImage: row.toolbox_image ? String(row.toolbox_image) : undefined,
      toolboxAllowRawSockets: Boolean(row.toolbox_allow_raw_sockets),
      toolboxAllowInternalTargets: Boolean(row.toolbox_allow_internal_targets),
      toolboxWorkspaceEnabled: row.toolbox_workspace_enabled === undefined ? true : Boolean(row.toolbox_workspace_enabled),
    };
  }

  listServers(workspaceId: string): ServerRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM servers WHERE workspace_id = ? ORDER BY created_at ASC')
      .all(workspaceId) as Record<string, unknown>[];
    return rows.map((r) => this.mapServerRow(r));
  }

  getServer(workspaceId: string, serverId: string): ServerRecord | null {
    const row = this.db
      .prepare('SELECT * FROM servers WHERE workspace_id = ? AND id = ?')
      .get(workspaceId, serverId) as Record<string, unknown> | undefined;
    return row ? this.mapServerRow(row) : null;
  }

  getServerByIdAnyWorkspace(serverId: string): ServerRecord | null {
    const row = this.db
      .prepare('SELECT * FROM servers WHERE id = ?')
      .get(serverId) as Record<string, unknown> | undefined;
    return row ? this.mapServerRow(row) : null;
  }

  createAgentServer(
    workspaceId: string,
    input: {
      name: string;
      systemFamily?: ServerRecord['systemFamily'];
      agentMode?: 'recon-only' | 'allow-installs';
      tags?: string[];
      maxConcurrency?: number;
      enrollTokenTtlMs?: number;
    },
  ): { server: ServerRecord; enrollToken: string; enrollTokenExpiresAt: string } {
    const id = `srv-${crypto.randomUUID().slice(0, 8)}`;
    const now = new Date();
    const ttlMs = input.enrollTokenTtlMs ?? 15 * 60 * 1000;
    const expiresAt = new Date(now.getTime() + ttlMs).toISOString();
    const rawToken = `rfe_${crypto.randomBytes(32).toString('base64url')}`;
    const tokenHash = crypto.createHash('sha256').update(rawToken, 'utf8').digest('hex');

    this.db
      .prepare(
        `INSERT INTO servers (
          id, workspace_id, name, connection_type, system_family, host, port, username, auth_type,
          encrypted_secrets, client_encrypted_secrets, credential_fingerprint, host_key_fingerprint,
          host_key_trusted, jump_host, tags_json, status, onboarded, max_concurrency, tools_json,
          has_provider_config, created_at, agent_mode, agent_online, enroll_token_hash, enroll_token_expires_at
        ) VALUES (?, ?, ?, 'agent', ?, ?, 443, 'agent', 'private_key', '', NULL, 'agent-pending', NULL, 1, NULL, ?, 'onboarding', 0, ?, '{}', 0, ?, ?, 0, ?, ?)`,
      )
      .run(
        id,
        workspaceId,
        input.name.trim(),
        input.systemFamily ?? 'unknown',
        'pending-enrollment',
        JSON.stringify(input.tags ?? []),
        input.maxConcurrency ?? 3,
        now.toISOString(),
        input.agentMode ?? 'recon-only',
        tokenHash,
        expiresAt,
      );

    return {
      server: this.getServer(workspaceId, id)!,
      enrollToken: rawToken,
      enrollTokenExpiresAt: expiresAt,
    };
  }

  listAllWorkspaces(): Array<{ id: string; name: string; createdAt: string; signingKeyFingerprint: string | null }> {
    const rows = this.db
      .prepare('SELECT id, name, created_at, signing_key_fingerprint FROM workspaces ORDER BY created_at ASC')
      .all() as Array<{
      id: string;
      name: string;
      created_at: string;
      signing_key_fingerprint: string | null;
    }>;
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      createdAt: r.created_at,
      signingKeyFingerprint: r.signing_key_fingerprint,
    }));
  }

  getBuiltinToolboxServer(workspaceId: string): ServerRecord | null {
    const row = this.db
      .prepare('SELECT * FROM servers WHERE workspace_id = ? AND is_builtin_toolbox = 1 ORDER BY created_at ASC LIMIT 1')
      .get(workspaceId) as Record<string, unknown> | undefined;
    return row ? this.mapServerRow(row) : null;
  }

  ensureBuiltinToolboxServer(
    workspaceId: string,
    input: {
      name?: string;
      image: string;
      allowRawSockets: boolean;
      allowInternalTargets: boolean;
      workspaceEnabled?: boolean;
    },
  ): { server: ServerRecord; enrollToken: string | null; created: boolean } {
    const existing = this.getBuiltinToolboxServer(workspaceId);
    if (existing) {
      if (existing.toolboxImage !== input.image) {
        this.db
          .prepare('UPDATE servers SET toolbox_image = ? WHERE workspace_id = ? AND id = ?')
          .run(input.image, workspaceId, existing.id);
      }
      return { server: this.getServer(workspaceId, existing.id)!, enrollToken: null, created: false };
    }
    const id = `srv-toolbox-${crypto.createHash('sha256').update(workspaceId).digest('hex').slice(0, 8)}`;
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000).toISOString();
    const rawToken = `rfe_tb_${crypto.randomBytes(32).toString('base64url')}`;
    const tokenHash = crypto.createHash('sha256').update(rawToken, 'utf8').digest('hex');

    this.db
      .prepare(
        `INSERT INTO servers (
          id, workspace_id, name, connection_type, system_family, host, port, username, auth_type,
          encrypted_secrets, client_encrypted_secrets, credential_fingerprint, host_key_fingerprint,
          host_key_trusted, jump_host, tags_json, status, onboarded, max_concurrency, tools_json,
          has_provider_config, created_at, agent_mode, agent_online, enroll_token_hash, enroll_token_expires_at,
          is_builtin_toolbox, toolbox_image, toolbox_allow_raw_sockets, toolbox_allow_internal_targets, toolbox_workspace_enabled
        ) VALUES (?, ?, ?, 'agent', 'linux', 'toolbox', 443, 'recon', 'private_key', '', NULL, 'container-builtin', NULL, 1, NULL, ?, 'onboarding', 1, 3, '{}', 0, ?, 'allow-installs', 0, ?, ?, 1, ?, ?, ?, ?)`,
      )
      .run(
        id,
        workspaceId,
        input.name ?? 'Kali toolbox (container)',
        JSON.stringify(['container', 'kali', 'toolbox']),
        now.toISOString(),
        tokenHash,
        expiresAt,
        input.image,
        input.allowRawSockets ? 1 : 0,
        input.allowInternalTargets ? 1 : 0,
        input.workspaceEnabled === false ? 0 : 1,
      );

    return {
      server: this.getServer(workspaceId, id)!,
      enrollToken: rawToken,
      created: true,
    };
  }

  updateToolboxServerSettings(
    workspaceId: string,
    serverId: string,
    patch: Partial<{
      workspaceEnabled: boolean;
      allowRawSockets: boolean;
      allowInternalTargets: boolean;
      image: string;
    }>,
  ): ServerRecord | null {
    const current = this.getServer(workspaceId, serverId);
    if (!current || !current.isBuiltinToolbox) return null;
    this.db
      .prepare(
        `UPDATE servers SET
          toolbox_workspace_enabled = ?,
          toolbox_allow_raw_sockets = ?,
          toolbox_allow_internal_targets = ?,
          toolbox_image = ?
         WHERE workspace_id = ? AND id = ?`,
      )
      .run(
        patch.workspaceEnabled !== undefined ? (patch.workspaceEnabled ? 1 : 0) : current.toolboxWorkspaceEnabled === false ? 0 : 1,
        patch.allowRawSockets !== undefined ? (patch.allowRawSockets ? 1 : 0) : current.toolboxAllowRawSockets ? 1 : 0,
        patch.allowInternalTargets !== undefined ? (patch.allowInternalTargets ? 1 : 0) : current.toolboxAllowInternalTargets ? 1 : 0,
        patch.image !== undefined ? patch.image : current.toolboxImage ?? null,
        workspaceId,
        serverId,
      );
    return this.getServer(workspaceId, serverId);
  }

  regenerateAgentEnrollToken(
    workspaceId: string,
    serverId: string,
    opts?: { agentMode?: 'recon-only' | 'allow-installs'; ttlMs?: number },
  ): { server: ServerRecord; enrollToken: string; enrollTokenExpiresAt: string } | null {
    const current = this.getServer(workspaceId, serverId);
    if (!current || current.connectionType !== 'agent') return null;
    const ttlMs = opts?.ttlMs ?? 15 * 60 * 1000;
    const expiresAt = new Date(Date.now() + ttlMs).toISOString();
    const rawToken = `rfe_${crypto.randomBytes(32).toString('base64url')}`;
    const tokenHash = crypto.createHash('sha256').update(rawToken, 'utf8').digest('hex');

    this.db
      .prepare(
        `UPDATE servers SET
          enroll_token_hash = ?,
          enroll_token_expires_at = ?,
          enroll_token_used_at = NULL,
          agent_mode = COALESCE(?, agent_mode),
          agent_revoked_at = NULL
         WHERE workspace_id = ? AND id = ?`,
      )
      .run(tokenHash, expiresAt, opts?.agentMode ?? null, workspaceId, serverId);

    return {
      server: this.getServer(workspaceId, serverId)!,
      enrollToken: rawToken,
      enrollTokenExpiresAt: expiresAt,
    };
  }

  findServerByEnrollToken(rawToken: string): {
    server: ServerRecord;
    expired: boolean;
    alreadyUsed: boolean;
  } | null {
    const tokenHash = crypto.createHash('sha256').update(rawToken.trim(), 'utf8').digest('hex');
    const row = this.db
      .prepare('SELECT * FROM servers WHERE enroll_token_hash = ?')
      .get(tokenHash) as Record<string, unknown> | undefined;
    if (!row) return null;
    const server = this.mapServerRow(row);
    const expiresAtMs = server.enrollTokenExpiresAt ? Date.parse(server.enrollTokenExpiresAt) : 0;
    const expired = !expiresAtMs || Date.now() > expiresAtMs;
    const alreadyUsed = Boolean(server.enrollTokenUsedAt);
    return { server, expired, alreadyUsed };
  }

  completeAgentEnrollment(
    serverId: string,
    input: {
      agentPublicKey: string;
      agentKeyFingerprint: string;
      osInfo: string;
      arch: string;
      hostname: string;
      initSystem: string;
      agentVersion: string;
      runAsUser: string;
      mode: 'recon-only' | 'allow-installs';
      packageManager?: string | null;
    },
  ): ServerRecord | null {
    const now = new Date().toISOString();
    const res = this.db
      .prepare(
        `UPDATE servers SET
          host = ?,
          username = 'agent',
          credential_fingerprint = ?,
          agent_public_key = ?,
          agent_key_fingerprint = ?,
          agent_version = ?,
          agent_mode = ?,
          agent_hostname = ?,
          agent_run_as_user = ?,
          agent_init_system = ?,
          agent_revoked_at = NULL,
          os_info = ?,
          arch = ?,
          package_manager = COALESCE(?, package_manager),
          status = 'online',
          agent_online = 1,
          last_seen_at = ?,
          enroll_token_used_at = ?,
          enroll_token_hash = NULL
         WHERE id = ? AND enroll_token_used_at IS NULL`,
      )
      .run(
        input.hostname,
        input.agentKeyFingerprint,
        input.agentPublicKey,
        input.agentKeyFingerprint,
        input.agentVersion,
        input.mode,
        input.hostname,
        input.runAsUser,
        input.initSystem,
        input.osInfo,
        input.arch,
        input.packageManager ?? null,
        now,
        now,
        serverId,
      );
    if (res.changes === 0) return null;
    return this.getServerByIdAnyWorkspace(serverId);
  }

  saveAgentPreflightReport(serverId: string, report: ServerRecord['preflightReport']): ServerRecord | null {
    this.db
      .prepare('UPDATE servers SET preflight_report_json = ? WHERE id = ?')
      .run(report ? JSON.stringify(report) : null, serverId);
    return this.getServerByIdAnyWorkspace(serverId);
  }

  setAgentConnectionState(
    serverId: string,
    online: boolean,
    patch?: { latencyMs?: number | null; agentVersion?: string | null },
  ): ServerRecord | null {
    const now = new Date().toISOString();
    const current = this.getServerByIdAnyWorkspace(serverId);
    if (!current) return null;
    const nextStatus: ServerStatus = current.agentRevokedAt
      ? 'needs_attention'
      : online
        ? 'online'
        : 'offline';
    this.db
      .prepare(
        `UPDATE servers SET
          agent_online = ?,
          status = ?,
          last_seen_at = CASE WHEN ? = 1 THEN ? ELSE last_seen_at END,
          latency_ms = COALESCE(?, latency_ms),
          agent_version = COALESCE(?, agent_version)
         WHERE id = ?`,
      )
      .run(
        online ? 1 : 0,
        nextStatus,
        online ? 1 : 0,
        now,
        patch?.latencyMs ?? null,
        patch?.agentVersion ?? null,
        serverId,
      );
    return this.getServerByIdAnyWorkspace(serverId);
  }

  revokeAgentServer(workspaceId: string, serverId: string): ServerRecord | null {
    const now = new Date().toISOString();
    const res = this.db
      .prepare(
        `UPDATE servers SET
          agent_revoked_at = ?,
          agent_online = 0,
          status = 'needs_attention',
          enroll_token_hash = NULL
         WHERE workspace_id = ? AND id = ? AND connection_type = 'agent'`,
      )
      .run(now, workspaceId, serverId);
    if (res.changes === 0) return null;
    return this.getServer(workspaceId, serverId);
  }

  rotateAgentKey(workspaceId: string, serverId: string): { server: ServerRecord; enrollToken: string; enrollTokenExpiresAt: string } | null {
    const current = this.getServer(workspaceId, serverId);
    if (!current || current.connectionType !== 'agent') return null;
    this.db
      .prepare(
        `UPDATE servers SET
          agent_public_key = NULL,
          agent_key_fingerprint = NULL,
          agent_online = 0,
          agent_revoked_at = NULL,
          status = 'onboarding'
         WHERE workspace_id = ? AND id = ?`,
      )
      .run(workspaceId, serverId);
    return this.regenerateAgentEnrollToken(workspaceId, serverId);
  }

  // ---- Schedule Grants (Signed unattended execution authorization) ----
  saveScheduleGrant(
    workspaceId: string,
    grant: {
      payload: {
        grantId: string;
        workflowId: string;
        serverId: string;
        workflowVersionHash: string;
        cron: string;
        maxRuns: number;
        issuedAt: string;
        expiresAt: string;
      };
      signature: string;
      alg: 'ES256';
    },
  ): void {
    this.db
      .prepare(
        `INSERT INTO schedule_grants (
          grant_id, workspace_id, workflow_id, server_id, workflow_version_hash,
          cron, max_runs, runs_used, issued_at, expires_at, revoked_at, grant_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, NULL, ?)
        ON CONFLICT(grant_id) DO UPDATE SET
          workflow_version_hash = excluded.workflow_version_hash,
          cron = excluded.cron,
          max_runs = excluded.max_runs,
          expires_at = excluded.expires_at,
          revoked_at = NULL,
          grant_json = excluded.grant_json`,
      )
      .run(
        grant.payload.grantId,
        workspaceId,
        grant.payload.workflowId,
        grant.payload.serverId,
        grant.payload.workflowVersionHash,
        grant.payload.cron,
        grant.payload.maxRuns,
        grant.payload.issuedAt,
        grant.payload.expiresAt,
        JSON.stringify(grant),
      );
  }

  listScheduleGrants(workspaceId: string, workflowId?: string): Array<{
    grantId: string;
    workflowId: string;
    workflowVersionHash: string;
    serverId: string;
    cron: string;
    maxRuns: number;
    runsUsed: number;
    issuedAt: string;
    expiresAt: string;
    revokedAt: string | null;
    daysRemaining: number;
    expired: boolean;
    signedGrant: unknown;
  }> {
    const rows = (workflowId
      ? this.db
          .prepare('SELECT * FROM schedule_grants WHERE workspace_id = ? AND workflow_id = ? ORDER BY issued_at DESC')
          .all(workspaceId, workflowId)
      : this.db
          .prepare('SELECT * FROM schedule_grants WHERE workspace_id = ? ORDER BY issued_at DESC')
          .all(workspaceId)) as Array<Record<string, unknown>>;
    const now = Date.now();
    return rows.map((r) => {
      const expiresAt = String(r.expires_at);
      const diffMs = Date.parse(expiresAt) - now;
      const daysRemaining = Math.max(0, Math.ceil(diffMs / (24 * 60 * 60 * 1000)));
      return {
        grantId: String(r.grant_id),
        workflowId: String(r.workflow_id),
        workflowVersionHash: String(r.workflow_version_hash),
        serverId: String(r.server_id),
        cron: String(r.cron),
        maxRuns: Number(r.max_runs),
        runsUsed: Number(r.runs_used),
        issuedAt: String(r.issued_at),
        expiresAt,
        revokedAt: r.revoked_at ? String(r.revoked_at) : null,
        daysRemaining,
        expired: diffMs <= 0 || Boolean(r.revoked_at) || Number(r.runs_used) >= Number(r.max_runs),
        signedGrant: JSON.parse(String(r.grant_json)),
      };
    });
  }

  revokeScheduleGrant(workspaceId: string, grantId: string): boolean {
    const res = this.db
      .prepare('UPDATE schedule_grants SET revoked_at = ? WHERE workspace_id = ? AND grant_id = ?')
      .run(new Date().toISOString(), workspaceId, grantId);
    return res.changes > 0;
  }

  incrementScheduleGrantRuns(grantId: string): void {
    this.db.prepare('UPDATE schedule_grants SET runs_used = runs_used + 1 WHERE grant_id = ?').run(grantId);
  }

  getServerDecryptedSecrets(workspaceId: string, serverId: string): StoredServerSecrets | null {
    const row = this.db
      .prepare('SELECT encrypted_secrets FROM servers WHERE workspace_id = ? AND id = ?')
      .get(workspaceId, serverId) as { encrypted_secrets: string } | undefined;
    if (!row || !row.encrypted_secrets) return null;
    try {
      return JSON.parse(decryptSecretEnvelope(row.encrypted_secrets)) as StoredServerSecrets;
    } catch {
      return null;
    }
  }

  createServer(
    workspaceId: string,
    input: {
      name: string;
      host: string;
      port: number;
      username: string;
      authType: 'private_key' | 'password';
      clientEncryptedSecrets?: string;
      credentialFingerprint?: string;
      hasProviderConfig?: boolean;
      secret?: string;
      passphrase?: string;
      jumpHost?: string | null;
      tags: string[];
      maxConcurrency: number;
      providerConfigYaml?: string;
      idOverride?: string;
    },
  ): ServerRecord {
    const id = input.idOverride ?? `srv-${crypto.randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();

    let serverEncrypted = '';
    let clientEncrypted: string | null = null;
    let fingerprint = input.credentialFingerprint ?? 'sha256:client-encrypted';
    let hasProvider = Boolean(input.hasProviderConfig);

    if (input.clientEncryptedSecrets) {
      // Zero-knowledge path: server stores ONLY browser-encrypted ciphertext
      clientEncrypted = input.clientEncryptedSecrets;
      serverEncrypted = '';
    } else if (input.secret) {
      fingerprint = computeCredentialFingerprint(input.secret);
      serverEncrypted = encryptSecretEnvelope(
        JSON.stringify({
          secret: input.secret,
          passphrase: input.passphrase ?? '',
          providerConfigYaml: input.providerConfigYaml ?? '',
        }),
      );
      hasProvider = Boolean(input.providerConfigYaml && input.providerConfigYaml.trim().length > 0);
    }

    this.db
      .prepare(
        `INSERT INTO servers (
          id, workspace_id, name, host, port, username, auth_type, encrypted_secrets, client_encrypted_secrets,
          credential_fingerprint, host_key_fingerprint, host_key_trusted, jump_host,
          tags_json, status, onboarded, max_concurrency, tools_json, has_provider_config, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        workspaceId,
        input.name,
        input.host,
        input.port,
        input.username,
        input.authType,
        serverEncrypted,
        clientEncrypted,
        fingerprint,
        null,
        0,
        input.jumpHost ?? null,
        JSON.stringify(input.tags),
        'needs_attention',
        0,
        input.maxConcurrency,
        JSON.stringify({}),
        hasProvider ? 1 : 0,
        now,
      );

    return this.getServer(workspaceId, id)!;
  }

  updateServer(
    workspaceId: string,
    serverId: string,
    patch: {
      name?: string;
      host?: string;
      port?: number;
      username?: string;
      authType?: 'private_key' | 'password';
      jumpHost?: string | null;
      tags?: string[];
      maxConcurrency?: number;
      clientEncryptedSecrets?: string;
      credentialFingerprint?: string;
      hasProviderConfig?: boolean;
    },
  ): ServerRecord | null {
    const current = this.getServer(workspaceId, serverId);
    if (!current) return null;
    this.db
      .prepare(
        `UPDATE servers SET
          name = ?, host = ?, port = ?, username = ?, auth_type = ?,
          jump_host = ?, tags_json = ?, max_concurrency = ?,
          client_encrypted_secrets = ?, credential_fingerprint = ?, has_provider_config = ?
         WHERE workspace_id = ? AND id = ?`,
      )
      .run(
        patch.name ?? current.name,
        patch.host ?? current.host,
        patch.port ?? current.port,
        patch.username ?? current.username,
        patch.authType ?? current.authType,
        patch.jumpHost !== undefined ? patch.jumpHost : current.jumpHost,
        JSON.stringify(patch.tags ?? current.tags),
        patch.maxConcurrency ?? current.maxConcurrency,
        patch.clientEncryptedSecrets !== undefined ? patch.clientEncryptedSecrets : (current.clientEncryptedSecrets ?? null),
        patch.credentialFingerprint ?? current.credentialFingerprint,
        patch.hasProviderConfig !== undefined ? (patch.hasProviderConfig ? 1 : 0) : (current.hasProviderConfig ? 1 : 0),
        workspaceId,
        serverId,
      );
    return this.getServer(workspaceId, serverId);
  }

  replaceServerSecret(
    workspaceId: string,
    serverId: string,
    authType: 'private_key' | 'password',
    payload: {
      clientEncryptedSecrets?: string;
      credentialFingerprint?: string;
      hasProviderConfig?: boolean;
      secret?: string;
      passphrase?: string;
    },
  ): ServerRecord | null {
    const current = this.getServer(workspaceId, serverId);
    if (!current) return null;
    if (payload.clientEncryptedSecrets) {
      this.db
        .prepare(
          'UPDATE servers SET auth_type = ?, encrypted_secrets = ?, client_encrypted_secrets = ?, credential_fingerprint = ?, has_provider_config = ? WHERE workspace_id = ? AND id = ?',
        )
        .run(
          authType,
          '',
          payload.clientEncryptedSecrets,
          payload.credentialFingerprint ?? current.credentialFingerprint,
          payload.hasProviderConfig !== undefined ? (payload.hasProviderConfig ? 1 : 0) : (current.hasProviderConfig ? 1 : 0),
          workspaceId,
          serverId,
        );
      return this.getServer(workspaceId, serverId);
    }
    const existing = this.getServerDecryptedSecrets(workspaceId, serverId);
    const providerConfigYaml = existing?.providerConfigYaml ?? '';
    const secret = payload.secret ?? '';
    const passphrase = payload.passphrase ?? '';
    const fingerprint = computeCredentialFingerprint(secret);
    const encrypted = encryptSecretEnvelope(JSON.stringify({ secret, passphrase, providerConfigYaml }));
    this.db
      .prepare(
        'UPDATE servers SET auth_type = ?, encrypted_secrets = ?, credential_fingerprint = ? WHERE workspace_id = ? AND id = ?',
      )
      .run(authType, encrypted, fingerprint, workspaceId, serverId);
    return this.getServer(workspaceId, serverId);
  }

  updateServerRuntime(
    workspaceId: string,
    serverId: string,
    patch: Partial<{
      status: ServerStatus;
      osInfo: string | null;
      arch: string | null;
      packageManager: string | null;
      hasSudo: boolean | null;
      latencyMs: number | null;
      onboarded: boolean;
      tools: Record<string, ToolVersionInfo>;
      hostKeyFingerprint: string | null;
      hostKeyTrusted: boolean;
      lastSeenAt: string | null;
    }>,
  ): ServerRecord | null {
    const current = this.getServer(workspaceId, serverId);
    if (!current) return null;
    this.db
      .prepare(
        `UPDATE servers SET
          status = ?, os_info = ?, arch = ?, package_manager = ?, has_sudo = ?,
          latency_ms = ?, onboarded = ?, tools_json = ?, host_key_fingerprint = ?,
          host_key_trusted = ?, last_seen_at = ?
         WHERE workspace_id = ? AND id = ?`,
      )
      .run(
        patch.status ?? current.status,
        patch.osInfo !== undefined ? patch.osInfo : current.osInfo,
        patch.arch !== undefined ? patch.arch : current.arch,
        patch.packageManager !== undefined ? patch.packageManager : current.packageManager,
        patch.hasSudo !== undefined ? (patch.hasSudo === null ? null : patch.hasSudo ? 1 : 0) : current.hasSudo === null ? null : current.hasSudo ? 1 : 0,
        patch.latencyMs !== undefined ? patch.latencyMs : current.latencyMs,
        patch.onboarded !== undefined ? (patch.onboarded ? 1 : 0) : current.onboarded ? 1 : 0,
        JSON.stringify(patch.tools ?? current.tools),
        patch.hostKeyFingerprint !== undefined ? patch.hostKeyFingerprint : current.hostKeyFingerprint,
        patch.hostKeyTrusted !== undefined ? (patch.hostKeyTrusted ? 1 : 0) : current.hostKeyTrusted ? 1 : 0,
        patch.lastSeenAt !== undefined ? patch.lastSeenAt : current.lastSeenAt,
        workspaceId,
        serverId,
      );
    return this.getServer(workspaceId, serverId);
  }

  saveServerInstallLogs(
    workspaceId: string,
    serverId: string,
    entries: ServerInstallLogEntry[],
  ): ServerRecord | null {
    const current = this.getServer(workspaceId, serverId);
    if (!current) return null;
    const capped = entries.slice(-600);
    this.db
      .prepare('UPDATE servers SET install_logs_json = ? WHERE workspace_id = ? AND id = ?')
      .run(JSON.stringify(capped), workspaceId, serverId);
    return this.getServer(workspaceId, serverId);
  }

  appendServerInstallLogs(
    workspaceId: string,
    serverId: string,
    entries: ServerInstallLogEntry[],
  ): ServerRecord | null {
    const current = this.getServer(workspaceId, serverId);
    if (!current) return null;
    if (entries.length === 0) return current;
    const existing = current.installLogs ?? [];
    const seen = new Set(existing.map((e) => e.id));
    const merged = [...existing];
    for (const item of entries) {
      if (!seen.has(item.id)) {
        seen.add(item.id);
        merged.push(item);
      }
    }
    const capped = merged.slice(-600);
    this.db
      .prepare('UPDATE servers SET install_logs_json = ? WHERE workspace_id = ? AND id = ?')
      .run(JSON.stringify(capped), workspaceId, serverId);
    return this.getServer(workspaceId, serverId);
  }

  deleteServer(workspaceId: string, serverId: string): boolean {
    const res = this.db
      .prepare('DELETE FROM servers WHERE workspace_id = ? AND id = ?')
      .run(workspaceId, serverId);
    return res.changes > 0;
  }

  // ---- Workflows ----
  listWorkflows(workspaceId: string, options?: { includeArchived?: boolean }): WorkflowGraph[] {
    const sql = options?.includeArchived
      ? 'SELECT graph_json, settings_json, target_label, created_at, archived_at, revision FROM workflows WHERE workspace_id = ? ORDER BY updated_at DESC'
      : 'SELECT graph_json, settings_json, target_label, created_at, archived_at, revision FROM workflows WHERE workspace_id = ? AND archived_at IS NULL ORDER BY updated_at DESC';
    const rows = this.db.prepare(sql).all(workspaceId) as Array<{
      graph_json: string;
      settings_json: string | null;
      target_label: string;
      created_at: string | null;
      archived_at: string | null;
      revision: number | null;
    }>;
    return rows.map((r) => {
      const parsed = JSON.parse(r.graph_json) as WorkflowGraph;
      const settings = r.settings_json ? (JSON.parse(r.settings_json) as WorkflowSettings) : parsed.settings;
      return normalizeWorkflowGraph(
        {
          ...parsed,
          revision: r.revision ?? parsed.revision ?? 1,
          settings,
          targetLabel: r.target_label || parsed.targetLabel,
          createdAt: r.created_at ?? parsed.createdAt,
          archivedAt: r.archived_at ?? parsed.archivedAt ?? null,
        },
        workspaceId,
      );
    });
  }

  listAllScheduledWorkflows(): WorkflowGraph[] {
    const rows = this.db
      .prepare('SELECT workspace_id, graph_json, settings_json, target_label, created_at, archived_at, revision FROM workflows WHERE archived_at IS NULL')
      .all() as Array<{
      workspace_id: string;
      graph_json: string;
      settings_json: string | null;
      target_label: string;
      created_at: string | null;
      archived_at: string | null;
      revision: number | null;
    }>;
    const out: WorkflowGraph[] = [];
    for (const r of rows) {
      const parsed = JSON.parse(r.graph_json) as WorkflowGraph;
      const settings = r.settings_json ? (JSON.parse(r.settings_json) as WorkflowSettings) : parsed.settings;
      const normalized = normalizeWorkflowGraph(
        {
          ...parsed,
          revision: r.revision ?? parsed.revision ?? 1,
          settings,
          targetLabel: r.target_label || parsed.targetLabel,
          createdAt: r.created_at ?? parsed.createdAt,
          archivedAt: r.archived_at ?? null,
        },
        r.workspace_id,
      );
      if (normalized.settings?.schedule && normalized.settings.schedule !== 'manual') {
        out.push(normalized);
      }
    }
    return out;
  }

  getWorkflow(workspaceId: string, workflowId: string): WorkflowGraph | null {
    const row = this.db
      .prepare(
        'SELECT graph_json, settings_json, target_label, created_at, updated_at, draft_updated_at, archived_at, revision, draft_revision FROM workflows WHERE workspace_id = ? AND id = ?',
      )
      .get(workspaceId, workflowId) as
      | {
          graph_json: string;
          settings_json: string | null;
          target_label: string;
          created_at: string | null;
          updated_at: string | null;
          draft_updated_at: string | null;
          archived_at: string | null;
          revision: number | null;
          draft_revision: number | null;
        }
      | undefined;
    if (!row) return null;
    const parsed = JSON.parse(row.graph_json) as WorkflowGraph;
    const settings = row.settings_json ? (JSON.parse(row.settings_json) as WorkflowSettings) : parsed.settings;
    const draftRev = row.draft_revision ?? row.revision ?? parsed.draftRevision ?? parsed.revision ?? 1;
    return normalizeWorkflowGraph(
      {
        ...parsed,
        revision: draftRev,
        draftRevision: draftRev,
        draftUpdatedAt: row.draft_updated_at ?? row.updated_at ?? parsed.updatedAt,
        settings,
        targetLabel: row.target_label || parsed.targetLabel,
        createdAt: row.created_at ?? parsed.createdAt,
        archivedAt: row.archived_at ?? parsed.archivedAt ?? null,
      },
      workspaceId,
    );
  }

  // ---- Immutable Workflow Versions (ONLY created on Run, Manual Checkpoint, or Pre-Restore) ----
  private nextVersionNumber(workspaceId: string, workflowId: string): number {
    const row = this.db
      .prepare('SELECT MAX(number) AS max_num FROM workflow_versions WHERE workspace_id = ? AND workflow_id = ?')
      .get(workspaceId, workflowId) as { max_num: number | null };
    return (row?.max_num ?? 0) + 1;
  }

  private insertImmutableVersion(
    workspaceId: string,
    workflow: WorkflowGraph,
    createdBy: WorkflowVersionCreator,
    label: string | null,
    hash?: string,
  ): WorkflowVersionRecord {
    const versionId = `ver-${crypto.randomUUID().slice(0, 10)}`;
    const now = new Date().toISOString();
    const versionNumber = this.nextVersionNumber(workspaceId, workflow.id);
    const canonicalHash = hash ?? computeCanonicalVersionHash(workflow);
    const snapshot = structuredClone(workflow);
    const cleanLabel = label && label.trim().length > 0 ? label.trim().slice(0, 120) : null;

    this.db
      .prepare(
        `INSERT INTO workflow_versions (
          id, workspace_id, workflow_id, number, revision, hash, label, created_by, trigger, graph_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        versionId,
        workspaceId,
        workflow.id,
        versionNumber,
        versionNumber,
        canonicalHash,
        cleanLabel ?? '',
        createdBy,
        createdBy,
        JSON.stringify(snapshot),
        now,
      );

    return {
      id: versionId,
      workspaceId,
      workflowId: workflow.id,
      number: versionNumber,
      revision: versionNumber,
      hash: canonicalHash,
      label: cleanLabel,
      createdBy,
      trigger: createdBy,
      nodeCount: snapshot.nodes.length,
      edgeCount: snapshot.edges.length,
      runCount: 0,
      lastRunId: null,
      lastRunStatus: null,
      lastRunAt: null,
      createdAt: now,
      snapshot,
      graph: snapshot,
    };
  }

  /**
   * Called strictly when a run starts (AFTER validation passes).
   * Deduplicates by canonical SHA-256 hash against the latest version:
   * - If latest version hash matches the draft hash -> reuses it (no new version).
   * - Otherwise creates sequential v1, v2, v3...
   */
  ensureVersionForRun(workspaceId: string, workflow: WorkflowGraph): WorkflowVersionRecord {
    const draftHash = computeCanonicalVersionHash(workflow);
    const latest = this.db
      .prepare(
        `SELECT id, workspace_id, workflow_id, number, hash, label, created_by, graph_json, created_at
         FROM workflow_versions
         WHERE workspace_id = ? AND workflow_id = ?
         ORDER BY number DESC, created_at DESC
         LIMIT 1`,
      )
      .get(workspaceId, workflow.id) as
      | {
          id: string;
          workspace_id: string;
          workflow_id: string;
          number: number;
          hash: string;
          label: string;
          created_by: WorkflowVersionCreator;
          graph_json: string;
          created_at: string;
        }
      | undefined;

    if (latest && latest.hash === draftHash) {
      const snap = JSON.parse(latest.graph_json) as WorkflowGraph;
      return {
        id: latest.id,
        workspaceId: latest.workspace_id,
        workflowId: latest.workflow_id,
        number: latest.number,
        revision: latest.number,
        hash: latest.hash,
        label: latest.label ? latest.label : null,
        createdBy: latest.created_by,
        trigger: latest.created_by,
        nodeCount: snap.nodes.length,
        edgeCount: snap.edges.length,
        createdAt: latest.created_at,
        snapshot: snap,
        graph: snap,
      };
    }

    return this.insertImmutableVersion(workspaceId, workflow, 'run', null, draftHash);
  }

  createManualCheckpoint(
    workspaceId: string,
    workflowId: string,
    label?: string | null,
  ): WorkflowVersionRecord | null {
    const draft = this.getWorkflow(workspaceId, workflowId);
    if (!draft) return null;
    const created = this.insertImmutableVersion(workspaceId, draft, 'manual', label ?? null);
    this.pruneUnreferencedCheckpoints(workspaceId, workflowId, 20);
    return created;
  }

  renameWorkflowVersion(
    workspaceId: string,
    workflowId: string,
    versionId: string,
    label: string | null,
  ): WorkflowVersionRecord | null {
    const clean = label && label.trim().length > 0 ? label.trim().slice(0, 120) : '';
    const res = this.db
      .prepare(
        'UPDATE workflow_versions SET label = ? WHERE workspace_id = ? AND workflow_id = ? AND id = ?',
      )
      .run(clean, workspaceId, workflowId, versionId);
    if (res.changes === 0) return null;
    return this.getWorkflowVersion(workspaceId, workflowId, versionId);
  }

  getWorkflowVersion(
    workspaceId: string,
    workflowId: string,
    versionId: string,
  ): WorkflowVersionRecord | null {
    const row = this.db
      .prepare(
        `SELECT id, workspace_id, workflow_id, number, hash, label, created_by, graph_json, created_at
         FROM workflow_versions
         WHERE workspace_id = ? AND workflow_id = ? AND id = ?`,
      )
      .get(workspaceId, workflowId, versionId) as
      | {
          id: string;
          workspace_id: string;
          workflow_id: string;
          number: number;
          hash: string;
          label: string;
          created_by: WorkflowVersionCreator;
          graph_json: string;
          created_at: string;
        }
      | undefined;
    if (!row) return null;
    const snap = JSON.parse(row.graph_json) as WorkflowGraph;
    const runMeta = this.db
      .prepare(
        `SELECT COUNT(*) AS cnt,
                (SELECT id FROM runs WHERE version_id = ? ORDER BY started_at DESC LIMIT 1) AS last_id,
                (SELECT status FROM runs WHERE version_id = ? ORDER BY started_at DESC LIMIT 1) AS last_status,
                (SELECT started_at FROM runs WHERE version_id = ? ORDER BY started_at DESC LIMIT 1) AS last_at
         FROM runs WHERE version_id = ?`,
      )
      .get(row.id, row.id, row.id, row.id) as {
      cnt: number;
      last_id: string | null;
      last_status: WorkflowRunStatus | null;
      last_at: string | null;
    };

    return {
      id: row.id,
      workspaceId: row.workspace_id,
      workflowId: row.workflow_id,
      number: row.number,
      revision: row.number,
      hash: row.hash,
      label: row.label ? row.label : null,
      createdBy: row.created_by,
      trigger: row.created_by,
      nodeCount: snap.nodes.length,
      edgeCount: snap.edges.length,
      runCount: runMeta.cnt,
      lastRunId: runMeta.last_id,
      lastRunStatus: runMeta.last_status,
      lastRunAt: runMeta.last_at,
      createdAt: row.created_at,
      snapshot: snap,
      graph: snap,
    };
  }

  getLatestVersionNumber(workspaceId: string, workflowId: string): number | null {
    const row = this.db
      .prepare('SELECT MAX(number) AS max_num FROM workflow_versions WHERE workspace_id = ? AND workflow_id = ?')
      .get(workspaceId, workflowId) as { max_num: number | null };
    return row?.max_num ?? null;
  }

  countWorkflowVersions(workspaceId: string, workflowId: string): number {
    const row = this.db
      .prepare('SELECT COUNT(*) AS cnt FROM workflow_versions WHERE workspace_id = ? AND workflow_id = ?')
      .get(workspaceId, workflowId) as { cnt: number };
    return row.cnt;
  }

  listWorkflowVersions(workspaceId: string, workflowId: string): WorkflowVersionRecord[] {
    const rows = this.db
      .prepare(
        `SELECT id, workspace_id, workflow_id, number, hash, label, created_by, graph_json, created_at
         FROM workflow_versions
         WHERE workspace_id = ? AND workflow_id = ?
         ORDER BY number DESC, created_at DESC`,
      )
      .all(workspaceId, workflowId) as Array<{
      id: string;
      workspace_id: string;
      workflow_id: string;
      number: number;
      hash: string;
      label: string;
      created_by: WorkflowVersionCreator;
      graph_json: string;
      created_at: string;
    }>;

    // Gather run stats per version_id in one pass
    const runRows = this.db
      .prepare(
        `SELECT id, version_id, status, started_at
         FROM runs
         WHERE workspace_id = ? AND workflow_id = ? AND version_id IS NOT NULL
         ORDER BY started_at DESC`,
      )
      .all(workspaceId, workflowId) as Array<{
      id: string;
      version_id: string;
      status: WorkflowRunStatus;
      started_at: string;
    }>;

    const runStatsByVersion = new Map<
      string,
      { count: number; lastRunId: string; lastRunStatus: WorkflowRunStatus; lastRunAt: string }
    >();
    for (const r of runRows) {
      const cur = runStatsByVersion.get(r.version_id);
      if (!cur) {
        runStatsByVersion.set(r.version_id, {
          count: 1,
          lastRunId: r.id,
          lastRunStatus: r.status,
          lastRunAt: r.started_at,
        });
      } else {
        cur.count += 1;
      }
    }

    const parsedSnapshots = rows.map((r) => JSON.parse(r.graph_json) as WorkflowGraph);

    return rows.map((r, idx) => {
      const snap = parsedSnapshots[idx]!;
      const prevSnap = parsedSnapshots[idx + 1] ?? null;
      const diff = diffWorkflowSnapshots(prevSnap, snap);
      const stats = runStatsByVersion.get(r.id);
      return {
        id: r.id,
        workspaceId: r.workspace_id,
        workflowId: r.workflow_id,
        number: r.number,
        revision: r.number,
        hash: r.hash,
        label: r.label ? r.label : null,
        createdBy: r.created_by,
        trigger: r.created_by,
        nodeCount: snap.nodes.length,
        edgeCount: snap.edges.length,
        changeSummary: diff.summary,
        runCount: stats?.count ?? 0,
        lastRunId: stats?.lastRunId ?? null,
        lastRunStatus: stats?.lastRunStatus ?? null,
        lastRunAt: stats?.lastRunAt ?? null,
        createdAt: r.created_at,
        snapshot: snap,
        graph: snap,
      };
    });
  }

  /**
   * Restores a version into the workflow DRAFT only.
   * - If the current draft has unsaved functional changes whose hash differs from ALL existing versions,
   *   creates 1 automatic checkpoint labelled "Before restore" (`createdBy: 'restore'`) first.
   * - If the current draft already matches any existing version's hash, creates NO new version.
   * - Overwrites only the draft row; never creates a second "Restored from..." version.
   */
  restoreWorkflowVersion(
    workspaceId: string,
    workflowId: string,
    versionId: string,
  ): { workflow: WorkflowGraph; safetyCheckpoint: WorkflowVersionRecord | null } | null {
    const targetVer = this.getWorkflowVersion(workspaceId, workflowId, versionId);
    const currentDraft = this.getWorkflow(workspaceId, workflowId);
    if (!targetVer || !targetVer.snapshot || !currentDraft) return null;

    const currentDraftHash = computeCanonicalVersionHash(currentDraft);
    const existingMatch = this.db
      .prepare(
        'SELECT id FROM workflow_versions WHERE workspace_id = ? AND workflow_id = ? AND hash = ? LIMIT 1',
      )
      .get(workspaceId, workflowId, currentDraftHash) as { id: string } | undefined;

    let safetyCheckpoint: WorkflowVersionRecord | null = null;
    if (!existingMatch) {
      safetyCheckpoint = this.insertImmutableVersion(
        workspaceId,
        currentDraft,
        'restore',
        'Before restore',
        currentDraftHash,
      );
      this.pruneUnreferencedCheckpoints(workspaceId, workflowId, 20);
    }

    const restoredDraft = this.saveWorkflow(
      workspaceId,
      {
        ...structuredClone(targetVer.snapshot),
        id: currentDraft.id,
        workspaceId,
        name: currentDraft.name,
        archivedAt: currentDraft.archivedAt ?? null,
      },
      { forceBump: true },
    );

    return { workflow: restoredDraft, safetyCheckpoint };
  }

  duplicateFromVersion(
    workspaceId: string,
    workflowId: string,
    versionId: string,
  ): WorkflowGraph | null {
    const ver = this.getWorkflowVersion(workspaceId, workflowId, versionId);
    const sourceWf = this.getWorkflow(workspaceId, workflowId);
    if (!ver || !ver.snapshot) return null;
    const now = new Date().toISOString();
    const baseName = sourceWf?.name || ver.snapshot.name || 'Workflow';
    const copy: WorkflowGraph = {
      ...structuredClone(ver.snapshot),
      id: `wf-${crypto.randomUUID().slice(0, 8)}`,
      workspaceId,
      name: `${baseName} (v${ver.number} copy)`,
      revision: 1,
      draftRevision: 1,
      createdAt: now,
      updatedAt: now,
      draftUpdatedAt: now,
      archivedAt: null,
      scope: {
        ...ver.snapshot.scope,
        authorized: false,
        authorizedAt: null,
        authorizedBy: null,
      },
      settings: ver.snapshot.settings
        ? {
            ...structuredClone(ver.snapshot.settings),
            schedulePinnedVersionId: null,
            authorizedAckAt: null,
            authorizedAckBy: null,
          }
        : undefined,
    };
    return this.saveWorkflow(workspaceId, copy);
  }

  /**
   * Retention Rule: Keep the last 20 unreferenced checkpoints per workflow.
   * NEVER deletes a version referenced by a run or pinned by a schedule.
   */
  pruneUnreferencedCheckpoints(workspaceId: string, workflowId: string, maxUnreferenced = 20): number {
    const wf = this.getWorkflow(workspaceId, workflowId);
    const pinnedId = wf?.settings?.schedulePinnedVersionId ?? null;

    const unreferenced = this.db
      .prepare(
        `SELECT v.id
         FROM workflow_versions v
         WHERE v.workspace_id = ? AND v.workflow_id = ?
           AND NOT EXISTS (SELECT 1 FROM runs r WHERE r.version_id = v.id)
         ORDER BY v.number DESC, v.created_at DESC`,
      )
      .all(workspaceId, workflowId) as Array<{ id: string }>;

    const deletable = unreferenced
      .filter((row) => row.id !== pinnedId)
      .slice(maxUnreferenced);

    if (deletable.length === 0) return 0;
    const del = this.db.prepare('DELETE FROM workflow_versions WHERE id = ?');
    const tx = this.db.transaction(() => {
      for (const d of deletable) {
        del.run(d.id);
      }
    });
    tx();
    return deletable.length;
  }

  /**
   * Read-only dry-run preview of what a global retention change would prune across a workspace.
   */
  previewRetentionDryRun(
    workspaceId: string,
    retention: GlobalRetentionSettings,
    now: Date = new Date(),
  ): RetentionDryRunResult {
    const maxCount = Math.max(1, Math.floor(retention.maxRunsPerWorkflow));
    const maxDays = Math.max(1, Math.floor(retention.maxRunAgeDays));
    const cutoffIso = new Date(now.getTime() - maxDays * 24 * 60 * 60 * 1000).toISOString();

    const workflows = this.db
      .prepare('SELECT id, settings_json FROM workflows WHERE workspace_id = ?')
      .all(workspaceId) as Array<{ id: string; settings_json: string | null }>;

    let runsToDelete = 0;
    let versionsToDelete = 0;

    for (const wf of workflows) {
      let pinnedId: string | null = null;
      if (wf.settings_json) {
        try {
          const parsed = JSON.parse(wf.settings_json) as Partial<WorkflowSettings>;
          pinnedId = parsed.schedulePinnedVersionId ?? null;
        } catch {
          // ignore
        }
      }

      const allRuns = this.db
        .prepare(
          `SELECT id, status, started_at, version_id FROM runs
           WHERE workspace_id = ? AND workflow_id = ?
           ORDER BY started_at DESC`,
        )
        .all(workspaceId, wf.id) as Array<{
        id: string;
        status: string;
        started_at: string;
        version_id: string | null;
      }>;

      const finishedRuns = allRuns.filter(
        (r) => r.status !== 'running' && r.status !== 'queued' && r.status !== 'paused',
      );
      const doomedIds = new Set(
        finishedRuns
          .filter((r, idx) => idx >= maxCount || r.started_at < cutoffIso)
          .map((r) => r.id),
      );
      runsToDelete += doomedIds.size;

      // Surviving version references after doomed runs are removed
      const survivingVersionIds = new Set<string>();
      for (const r of allRuns) {
        if (!doomedIds.has(r.id) && r.version_id) {
          survivingVersionIds.add(r.version_id);
        }
      }

      const allVersions = this.db
        .prepare(
          `SELECT id, created_by, label, number, created_at FROM workflow_versions
           WHERE workspace_id = ? AND workflow_id = ?
           ORDER BY number DESC, created_at DESC`,
        )
        .all(workspaceId, wf.id) as Array<{
        id: string;
        created_by: string;
        label: string;
        number: number;
        created_at: string;
      }>;

      const deletedOrphanIds = new Set<string>();
      for (const v of allVersions) {
        if (v.id === pinnedId) continue;
        if (
          v.created_by === 'run' &&
          v.label.trim() === '' &&
          !survivingVersionIds.has(v.id)
        ) {
          deletedOrphanIds.add(v.id);
        }
      }

      // Excess unreferenced checkpoints beyond 20
      const remainingUnreferenced = allVersions.filter(
        (v) => v.id !== pinnedId && !deletedOrphanIds.has(v.id) && !survivingVersionIds.has(v.id),
      );
      const excessCheckpoints = Math.max(0, remainingUnreferenced.length - 20);
      versionsToDelete += deletedOrphanIds.size + excessCheckpoints;
    }

    return { runsToDelete, versionsToDelete };
  }

  /**
   * Daily retention & orphan version garbage collection:
   * - Reads ONLY the global retention setting from `workspace_settings` (never per-workflow retention).
   * - Deletes completed/failed/stopped runs exceeding global retention (default 200 runs or 90 days).
   * - Deletes any unlabelled run-created version whose referencing runs have all been deleted (never pinned).
   * - Enforces max 20 unreferenced checkpoints per workflow.
   */
  runRetentionGarbageCollection(now: Date = new Date()): { deletedRuns: number; deletedVersions: number } {
    const allWorkflows = this.db
      .prepare('SELECT id, workspace_id, settings_json FROM workflows')
      .all() as Array<{ id: string; workspace_id: string; settings_json: string | null }>;

    const retentionCache = new Map<string, GlobalRetentionSettings>();
    const getWsRetention = (workspaceId: string): GlobalRetentionSettings => {
      const cached = retentionCache.get(workspaceId);
      if (cached) return cached;
      const ret = this.getSettings(workspaceId).retention;
      retentionCache.set(workspaceId, ret);
      return ret;
    };

    let deletedRuns = 0;
    let deletedVersions = 0;

    for (const wf of allWorkflows) {
      const { maxRunsPerWorkflow: maxCount, maxRunAgeDays: maxDays } = getWsRetention(wf.workspace_id);
      let pinnedId: string | null = null;
      if (wf.settings_json) {
        try {
          const parsed = JSON.parse(wf.settings_json) as Partial<WorkflowSettings>;
          pinnedId = parsed.schedulePinnedVersionId ?? null;
        } catch {
          // ignore
        }
      }

      const cutoffIso = new Date(now.getTime() - maxDays * 24 * 60 * 60 * 1000).toISOString();

      const finishedRuns = this.db
        .prepare(
          `SELECT id, started_at FROM runs
           WHERE workspace_id = ? AND workflow_id = ?
             AND status NOT IN ('running', 'queued', 'paused')
           ORDER BY started_at DESC`,
        )
        .all(wf.workspace_id, wf.id) as Array<{ id: string; started_at: string }>;

      const runsToDelete = finishedRuns.filter(
        (r, idx) => idx >= maxCount || r.started_at < cutoffIso,
      );

      if (runsToDelete.length > 0) {
        const delRunNodes = this.db.prepare('DELETE FROM run_nodes WHERE run_id = ?');
        const delRun = this.db.prepare('DELETE FROM runs WHERE id = ?');
        const tx = this.db.transaction(() => {
          for (const r of runsToDelete) {
            delRunNodes.run(r.id);
            delRun.run(r.id);
          }
        });
        tx();
        deletedRuns += runsToDelete.length;
      }

      // Delete unlabelled run-created versions that now have 0 referencing runs and aren't pinned
      const orphanVersions = this.db
        .prepare(
          `SELECT v.id FROM workflow_versions v
           WHERE v.workspace_id = ? AND v.workflow_id = ?
             AND v.created_by = 'run'
             AND TRIM(COALESCE(v.label, '')) = ''
             AND NOT EXISTS (SELECT 1 FROM runs r WHERE r.version_id = v.id)`,
        )
        .all(wf.workspace_id, wf.id) as Array<{ id: string }>;

      const orphanDeletable = orphanVersions.filter((v) => v.id !== pinnedId);
      if (orphanDeletable.length > 0) {
        const delVer = this.db.prepare('DELETE FROM workflow_versions WHERE id = ?');
        const tx = this.db.transaction(() => {
          for (const v of orphanDeletable) {
            delVer.run(v.id);
          }
        });
        tx();
        deletedVersions += orphanDeletable.length;
      }

      deletedVersions += this.pruneUnreferencedCheckpoints(wf.workspace_id, wf.id, 20);
    }

    return { deletedRuns, deletedVersions };
  }

  /**
   * Saves the workflow DRAFT in place.
   * HARD RULE: This method NEVER writes to `workflow_versions` — not on autosave,
   * not on settings save, and not on 409 conflict.
   */
  saveWorkflow(
    workspaceId: string,
    workflow: WorkflowGraph,
    options?: {
      expectedRevision?: number;
      clientTabId?: string;
      forceBump?: boolean;
    },
  ): WorkflowGraph {
    const existing = this.getWorkflow(workspaceId, workflow.id);
    const now = new Date().toISOString();
    const tabKey = `${workspaceId}:${workflow.id}`;
    const existingRev = existing ? (existing.draftRevision ?? existing.revision ?? 1) : 1;

    // Normalize incoming candidate first so default fields align when comparing fingerprints
    const normalizedCandidate = normalizeWorkflowGraph(
      {
        ...workflow,
        revision: existingRev,
        draftRevision: existingRev,
        createdAt: existing?.createdAt ?? workflow.createdAt ?? now,
        updatedAt: existing?.updatedAt ?? now,
        draftUpdatedAt: existing?.draftUpdatedAt ?? existing?.updatedAt ?? now,
        archivedAt: workflow.archivedAt !== undefined ? workflow.archivedAt : existing?.archivedAt ?? null,
      },
      workspaceId,
    );

    if (existing) {
      const existingFingerprint = computeWorkflowFingerprint(existing);
      const incomingFingerprint = computeWorkflowFingerprint(normalizedCandidate);
      const decision = evaluateRevisionConflict({
        serverRevision: existingRev,
        expectedRevision: options?.expectedRevision,
        existingFingerprint,
        incomingFingerprint,
        lastEditorTabId: this.lastEditorTabByWorkflow.get(tabKey) ?? null,
        clientTabId: options?.clientTabId ?? null,
      });

      if (decision === 'idempotent_noop' && !options?.forceBump) {
        if (options?.clientTabId) {
          this.lastEditorTabByWorkflow.set(tabKey, options.clientTabId);
        }
        return existing;
      }

      if (decision === 'conflict') {
        // Genuine conflict from another tab/device: reject with 409 WITHOUT creating any version row
        throw new RevisionConflictError(existing, null);
      }
    }

    const nextRevision = existing ? existingRev + 1 : 1;
    const normalized: WorkflowGraph = {
      ...normalizedCandidate,
      revision: nextRevision,
      draftRevision: nextRevision,
      updatedAt: now,
      draftUpdatedAt: now,
    };

    this.db
      .prepare(
        `INSERT INTO workflows (
          id, workspace_id, name, description, target_label, settings_json, graph_json,
          revision, draft_revision, created_at, updated_at, draft_updated_at, archived_at
        )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           description = excluded.description,
           target_label = excluded.target_label,
           settings_json = excluded.settings_json,
           graph_json = excluded.graph_json,
           revision = excluded.revision,
           draft_revision = excluded.draft_revision,
           updated_at = excluded.updated_at,
           draft_updated_at = excluded.draft_updated_at,
           archived_at = excluded.archived_at`,
      )
      .run(
        normalized.id,
        workspaceId,
        normalized.name,
        normalized.description,
        normalized.targetLabel ?? '',
        JSON.stringify(normalized.settings),
        JSON.stringify(normalized),
        nextRevision,
        nextRevision,
        normalized.createdAt ?? now,
        normalized.updatedAt,
        normalized.draftUpdatedAt,
        normalized.archivedAt ?? null,
      );

    if (options?.clientTabId) {
      this.lastEditorTabByWorkflow.set(tabKey, options.clientTabId);
    }

    return normalized;
  }

  createWorkflow(
    workspaceId: string,
    input: {
      name: string;
      description?: string;
      targetLabel?: string;
      templateId?: string;
      nodes?: WorkflowGraph['nodes'];
      edges?: WorkflowGraph['edges'];
      scope?: WorkflowGraph['scope'];
    },
  ): WorkflowGraph {
    const servers = this.listServers(workspaceId);
    const primarySrv = servers[0]?.id ?? null;
    const templates = buildTemplates(primarySrv, primarySrv);
    const tpl = input.templateId ? templates.find((t) => t.id === input.templateId) : undefined;
    const id = `wf-${crypto.randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();
    const domain = (input.targetLabel ?? '').trim();

    let nodes = input.nodes
      ? structuredClone(input.nodes)
      : tpl
        ? structuredClone(tpl.nodes)
        : [];
    const edges = input.edges
      ? structuredClone(input.edges)
      : tpl
        ? structuredClone(tpl.edges)
        : [];

    if (tpl && domain) {
      nodes = nodes.map((n) =>
        n.data.type === 'target' ? { ...n, data: { ...n.data, config: { ...n.data.config, targets: domain } } } : n,
      );
    }

    const inScope =
      input.scope?.inScope && input.scope.inScope.length > 0
        ? input.scope.inScope
        : domain
          ? [`*.${domain.replace(/^\*\./, '')}`, domain.replace(/^\*\./, '')]
          : tpl?.scope.inScope ?? ['example.com'];
    const outOfScope =
      input.scope?.outOfScope
        ? input.scope.outOfScope
        : domain
          ? [`admin.${domain.replace(/^\*\./, '')}`]
          : tpl?.scope.outOfScope ?? [];

    const graph: WorkflowGraph = {
      id,
      workspaceId,
      name: input.name.trim(),
      description: input.description ?? tpl?.description ?? '',
      targetLabel: domain || inScope[0]?.replace(/^\*\./, '') || 'unassigned target',
      revision: 1,
      draftRevision: 1,
      nodes,
      edges,
      scope: {
        inScope,
        outOfScope,
        notes: input.scope?.notes ?? '',
        authorized: false,
        authorizedAt: null,
        authorizedBy: null,
      },
      settings: {
        scopeIn: inScope,
        scopeOut: outOfScope,
        defaultRate: 50,
        concurrencyPerServer: 3,
        nodeTimeoutMin: 30,
        runTimeoutMin: 240,
        schedule: 'manual',
        schedulePinnedVersionId: null,
        notifyOnNew: true,
        notifyChannels: [],
        authorizedAckAt: null,
        authorizedAckBy: null,
        passiveOnly: false,
      },
      createdAt: now,
      updatedAt: now,
      draftUpdatedAt: now,
      archivedAt: null,
    };

    // New workflows start as an unpublished Draft (0 versions until first Run or manual Checkpoint)
    return this.saveWorkflow(workspaceId, graph);
  }

  updateWorkflowSettings(
    workspaceId: string,
    workflowId: string,
    settings: WorkflowSettings,
    extra?: {
      name?: string;
      description?: string;
      targetLabel?: string;
      clientTabId?: string;
      applyDefaultServerToAllNodes?: boolean;
    },
  ): WorkflowGraph | null {
    const existing = this.getWorkflow(workspaceId, workflowId);
    if (!existing) return null;
    const authorized = Boolean(settings.authorizedAckAt);
    const prevDefaultServerId = existing.settings?.defaultServerId ?? null;
    const nextDefaultServerId = settings.defaultServerId ?? null;
    const shouldPropagateServer =
      extra?.applyDefaultServerToAllNodes === true ||
      nextDefaultServerId !== prevDefaultServerId;
    const nextNodes = shouldPropagateServer
      ? applyDefaultServerToWorkflowNodes(existing.nodes, nextDefaultServerId, prevDefaultServerId)
      : existing.nodes;
    const updated: WorkflowGraph = {
      ...existing,
      name: extra?.name?.trim() || existing.name,
      description: extra?.description !== undefined ? extra.description : existing.description,
      targetLabel: extra?.targetLabel !== undefined ? extra.targetLabel.trim() : existing.targetLabel,
      nodes: nextNodes,
      settings: {
        ...settings,
        defaultServerId: nextDefaultServerId,
      },
      scope: {
        ...existing.scope,
        inScope: Array.isArray(settings.scopeIn) ? [...settings.scopeIn] : [],
        outOfScope: Array.isArray(settings.scopeOut) ? [...settings.scopeOut] : [],
        authorized,
        authorizedAt: settings.authorizedAckAt,
        authorizedBy: settings.authorizedAckBy,
      },
      scheduleCron: settings.schedule === 'manual' ? null : settings.schedule,
    };
    return this.saveWorkflow(workspaceId, updated, { clientTabId: extra?.clientTabId });
  }

  duplicateWorkflow(workspaceId: string, workflowId: string): WorkflowGraph | null {
    const existing = this.getWorkflow(workspaceId, workflowId);
    if (!existing) return null;
    const now = new Date().toISOString();
    const copy: WorkflowGraph = {
      ...structuredClone(existing),
      id: `wf-${crypto.randomUUID().slice(0, 8)}`,
      name: `${existing.name} (copy)`,
      revision: 1,
      draftRevision: 1,
      createdAt: now,
      updatedAt: now,
      draftUpdatedAt: now,
      archivedAt: null,
      scope: {
        ...existing.scope,
        authorized: false,
        authorizedAt: null,
        authorizedBy: null,
      },
      settings: existing.settings
        ? {
            ...structuredClone(existing.settings),
            schedulePinnedVersionId: null,
            authorizedAckAt: null,
            authorizedAckBy: null,
          }
        : undefined,
    };
    return this.saveWorkflow(workspaceId, copy);
  }

  archiveWorkflow(workspaceId: string, workflowId: string, archived = true): WorkflowGraph | null {
    const existing = this.getWorkflow(workspaceId, workflowId);
    if (!existing) return null;
    return this.saveWorkflow(workspaceId, {
      ...existing,
      archivedAt: archived ? new Date().toISOString() : null,
    });
  }

  deleteWorkflow(workspaceId: string, workflowId: string): boolean {
    const existing = this.getWorkflow(workspaceId, workflowId);
    if (!existing) return false;
    const tx = this.db.transaction(() => {
      const runRows = this.db
        .prepare('SELECT id FROM runs WHERE workspace_id = ? AND workflow_id = ?')
        .all(workspaceId, workflowId) as Array<{ id: string }>;
      const delRunNodes = this.db.prepare('DELETE FROM run_nodes WHERE run_id = ?');
      for (const r of runRows) {
        delRunNodes.run(r.id);
      }
      this.db.prepare('DELETE FROM runs WHERE workspace_id = ? AND workflow_id = ?').run(workspaceId, workflowId);
      this.db
        .prepare('DELETE FROM workflow_versions WHERE workspace_id = ? AND workflow_id = ?')
        .run(workspaceId, workflowId);
      this.db.prepare('DELETE FROM scheduler_state WHERE workflow_id = ?').run(workflowId);
      this.db
        .prepare('DELETE FROM activities WHERE workspace_id = ? AND workflow_id = ?')
        .run(workspaceId, workflowId);
      this.db.prepare('DELETE FROM workflows WHERE workspace_id = ? AND id = ?').run(workspaceId, workflowId);
    });
    tx();
    return true;
  }

  // ---- Runs & RunNodes ----
  saveRun(run: RunRecord): void {
    const counts: RunCounts = run.counts ?? computeItemCounts(run.mergedItems);
    const progress = run.progress ?? (run.status === 'done' ? 100 : computeWeightedRunProgress(run.nodeResults).progress);
    const failureReason = run.failureReason ?? run.failedReason ?? null;
    const nodeVals = Object.values(run.nodeResults ?? {});
    const failedNodeCount = nodeVals.filter((n) => n.status === 'failed').length;
    const okNodeCount = nodeVals.filter((n) => n.status === 'done').length;
    const itemsCount = run.mergedItems?.length ?? 0;

    const enriched: RunRecord = {
      ...run,
      trigger: run.trigger ?? 'manual',
      progress,
      counts,
      failedReason: failureReason,
      failureReason,
    };
    this.db
      .prepare(
        `INSERT INTO runs (
          id, workspace_id, workflow_id, workflow_name, version_id, version_number,
          status, trigger, transport_mode, progress, counts_json, started_at, finished_at, duration_ms,
          failure_reason, items_count, failed_node_count, ok_node_count, run_json
        )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           version_id = COALESCE(excluded.version_id, runs.version_id),
           version_number = COALESCE(excluded.version_number, runs.version_number),
           status = excluded.status,
           trigger = excluded.trigger,
           progress = excluded.progress,
           counts_json = excluded.counts_json,
           finished_at = excluded.finished_at,
           duration_ms = excluded.duration_ms,
           failure_reason = excluded.failure_reason,
           items_count = excluded.items_count,
           failed_node_count = excluded.failed_node_count,
           ok_node_count = excluded.ok_node_count,
           run_json = excluded.run_json`,
      )
      .run(
        enriched.id,
        enriched.workspaceId,
        enriched.workflowId,
        enriched.workflowName,
        enriched.versionId ?? null,
        enriched.versionNumber ?? null,
        enriched.status,
        enriched.trigger,
        enriched.transportMode,
        enriched.progress,
        JSON.stringify(counts),
        enriched.startedAt,
        enriched.finishedAt,
        enriched.durationMs,
        failureReason,
        itemsCount,
        failedNodeCount,
        okNodeCount,
        JSON.stringify(enriched),
      );

    // Sync normalized run_nodes rows for recovery & indexed node-status filtering
    const upsertNode = this.db.prepare(
      `INSERT INTO run_nodes (
        id, run_id, node_id, node_type, node_label, status, server_id, progress, started_at, finished_at,
        exit_code, remote_pid, remote_log_path, items_out, error_message, fix_hint, stderr_tail_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        node_type = excluded.node_type,
        node_label = excluded.node_label,
        status = excluded.status,
        server_id = excluded.server_id,
        progress = excluded.progress,
        started_at = excluded.started_at,
        finished_at = excluded.finished_at,
        exit_code = excluded.exit_code,
        remote_pid = excluded.remote_pid,
        remote_log_path = excluded.remote_log_path,
        items_out = excluded.items_out,
        error_message = excluded.error_message,
        fix_hint = excluded.fix_hint,
        stderr_tail_json = excluded.stderr_tail_json`,
    );
    const tx = this.db.transaction((nodes: NodeRunResult[]) => {
      for (const nr of nodes) {
        upsertNode.run(
          `${enriched.id}:${nr.nodeId}`,
          enriched.id,
          nr.nodeId,
          nr.nodeType,
          nr.nodeLabel,
          nr.status,
          nr.serverId,
          nr.progress ?? null,
          nr.startedAt,
          nr.finishedAt,
          nr.exitCode ?? null,
          nr.remotePid ?? null,
          nr.remoteLogPath ?? null,
          nr.itemCount,
          nr.error,
          nr.fixHint,
          nr.stderrTail && nr.stderrTail.length > 0 ? JSON.stringify(nr.stderrTail.slice(-20)) : null,
        );
      }
    });
    tx(nodeVals);
  }

  listRuns(workspaceId: string, limit = 50, workflowId?: string): RunRecord[] {
    const rows = workflowId
      ? (this.db
          .prepare('SELECT run_json FROM runs WHERE workspace_id = ? AND workflow_id = ? ORDER BY started_at DESC LIMIT ?')
          .all(workspaceId, workflowId, limit) as Array<{ run_json: string }>)
      : (this.db
          .prepare('SELECT run_json FROM runs WHERE workspace_id = ? ORDER BY started_at DESC LIMIT ?')
          .all(workspaceId, limit) as Array<{ run_json: string }>);
    return rows.map((r) => JSON.parse(r.run_json) as RunRecord);
  }

  /**
   * Indexed, parameterized, workspace-scoped server-side search, filtering, sorting, and pagination
   * for the Runs page (`GET /api/runs`).
   */
  queryRuns(workspaceId: string, query: ParsedRunsQuery): RunsListResponse {
    const where: string[] = ['runs.workspace_id = ?'];
    const params: unknown[] = [workspaceId];

    // Workflow multi-select (also honors legacy single workflowId)
    const wfIds = Array.from(
      new Set([...(query.workflowIds ?? []), ...(query.workflowId ? [query.workflowId] : [])]),
    );
    if (wfIds.length > 0) {
      where.push(`runs.workflow_id IN (${wfIds.map(() => '?').join(', ')})`);
      params.push(...wfIds);
    }

    // Run ID case-insensitive prefix/substring match
    if (query.runId) {
      const escaped = query.runId.toLowerCase().replace(/[\\%_]/g, '\\$&');
      where.push("LOWER(runs.id) LIKE ? ESCAPE '\\'");
      params.push(`%${escaped}%`);
    }

    // Status multi-select (supports partial / cancelled mapped cleanly)
    const needsPartialPostFilter =
      query.statuses.length > 0 &&
      (query.statuses.includes('partial') || query.statuses.includes('failed')) &&
      !(query.statuses.includes('partial') && query.statuses.includes('failed'));
    if (query.statuses.length > 0) {
      const dbStatuses = normalizeStatusFilterToDbStatuses(query.statuses);
      if (dbStatuses.length > 0) {
        where.push(`runs.status IN (${dbStatuses.map(() => '?').join(', ')})`);
        params.push(...dbStatuses);
      }
    }

    // Included node + optional node status (indexed EXISTS against run_nodes)
    if (query.nodeTypes.length > 0) {
      const nodePlaceholders = query.nodeTypes.map(() => '?').join(', ');
      if (query.nodeStatus === 'done' || query.nodeStatus === 'failed') {
        where.push(
          `EXISTS (SELECT 1 FROM run_nodes rn WHERE rn.run_id = runs.id AND (rn.node_type IN (${nodePlaceholders}) OR LOWER(rn.node_label) IN (${nodePlaceholders})) AND rn.status = ?)`,
        );
        params.push(...query.nodeTypes, ...query.nodeTypes.map((n) => n.toLowerCase()), query.nodeStatus);
      } else {
        where.push(
          `EXISTS (SELECT 1 FROM run_nodes rn WHERE rn.run_id = runs.id AND (rn.node_type IN (${nodePlaceholders}) OR LOWER(rn.node_label) IN (${nodePlaceholders})))`,
        );
        params.push(...query.nodeTypes, ...query.nodeTypes.map((n) => n.toLowerCase()));
      }
    }

    // Start date range: push conservative UTC bounds to SQL index first, then refine in IANA TZ
    const { utcFrom, utcTo } = getConservativeUtcDateBounds(query.startDateFrom, query.startDateTo);
    if (utcFrom) {
      where.push('runs.started_at >= ?');
      params.push(utcFrom);
    }
    if (utcTo) {
      where.push('runs.started_at <= ?');
      params.push(utcTo);
    }

    // End time filter requires non-null finished_at
    if (query.endTimeFrom || query.endTimeTo) {
      where.push('runs.finished_at IS NOT NULL');
    }

    const whereSql = where.join(' AND ');
    const dir = query.order === 'asc' ? 'ASC' : 'DESC';

    let orderSql = `runs.started_at ${dir}`;
    switch (query.sort) {
      case 'status':
        orderSql = `runs.status ${dir}, runs.started_at DESC`;
        break;
      case 'workflow':
        orderSql = `LOWER(runs.workflow_name) ${dir}, runs.started_at DESC`;
        break;
      case 'start_date':
      case 'start_time':
        orderSql = `runs.started_at ${dir}`;
        break;
      case 'end_time':
        orderSql = `CASE WHEN runs.finished_at IS NULL THEN 1 ELSE 0 END ASC, runs.finished_at ${dir}, runs.started_at DESC`;
        break;
      case 'duration':
        orderSql = `CASE WHEN runs.duration_ms IS NULL THEN 1 ELSE 0 END ASC, runs.duration_ms ${dir}, runs.started_at DESC`;
        break;
      case 'items':
        orderSql = `runs.items_count ${dir}, runs.started_at DESC`;
        break;
    }

    const needsTzPostFilter = Boolean(
      (query.startDateFrom || query.startDateTo) && query.tz !== 'UTC' ||
        query.startTimeFrom ||
        query.startTimeTo ||
        query.endTimeFrom ||
        query.endTimeTo,
    );

    let runs: RunRecord[] = [];
    let total = 0;

    if (!needsTzPostFilter && !needsPartialPostFilter) {
      // Fast pure-SQL indexed path (executes in single-digit ms on 10,000+ rows)
      const countRow = this.db
        .prepare(`SELECT COUNT(*) as c FROM runs WHERE ${whereSql}`)
        .get(...params) as { c: number };
      total = countRow.c;

      const rows = this.db
        .prepare(`SELECT run_json FROM runs WHERE ${whereSql} ORDER BY ${orderSql} LIMIT ? OFFSET ?`)
        .all(...params, query.limit, query.offset) as Array<{ run_json: string }>;
      runs = rows.map((r) => JSON.parse(r.run_json) as RunRecord);
    } else {
      // Narrowed index scan on lightweight columns first, then hydrate only the requested page!
      const candidateRows = this.db
        .prepare(
          `SELECT id, started_at, finished_at, status, failed_node_count, ok_node_count
           FROM runs WHERE ${whereSql} ORDER BY ${orderSql}`,
        )
        .all(...params) as Array<{
        id: string;
        started_at: string;
        finished_at: string | null;
        status: string;
        failed_node_count: number;
        ok_node_count: number;
      }>;

      const matchedIds: string[] = [];
      for (const row of candidateRows) {
        if (query.startDateFrom || query.startDateTo) {
          if (!matchesLocalDateRange(row.started_at, query.startDateFrom, query.startDateTo, query.tz)) {
            continue;
          }
        }
        if (query.startTimeFrom || query.startTimeTo) {
          if (!matchesTimeOfDayWindow(row.started_at, query.startTimeFrom, query.startTimeTo, query.tz)) {
            continue;
          }
        }
        if (query.endTimeFrom || query.endTimeTo) {
          if (!matchesTimeOfDayWindow(row.finished_at, query.endTimeFrom, query.endTimeTo, query.tz)) {
            continue;
          }
        }
        if (needsPartialPostFilter && row.status === 'failed') {
          const isPartial = row.ok_node_count > 1 && row.failed_node_count > 0;
          if (query.statuses.includes('partial') && !isPartial) continue;
          if (query.statuses.includes('failed') && !query.statuses.includes('partial') && isPartial) continue;
        }
        matchedIds.push(row.id);
      }

      total = matchedIds.length;
      const pageIds = matchedIds.slice(query.offset, query.offset + query.limit);
      if (pageIds.length > 0) {
        const placeholders = pageIds.map(() => '?').join(', ');
        const fetched = this.db
          .prepare(`SELECT id, run_json FROM runs WHERE workspace_id = ? AND id IN (${placeholders})`)
          .all(workspaceId, ...pageIds) as Array<{ id: string; run_json: string }>;
        const byId = new Map(fetched.map((r) => [r.id, JSON.parse(r.run_json) as RunRecord]));
        runs = pageIds.map((id) => byId.get(id)).filter((r): r is RunRecord => Boolean(r));

        // Double-check partial classification accurately if requested
        if (needsPartialPostFilter) {
          runs = runs.filter((r) => {
            const disp = resolveRunDisplayStatus(r);
            return query.statuses.includes(disp);
          });
        }
      }
    }

    // Facets for filter dropdowns (workflows + distinct node types in workspace)
    const wfFacetRows = this.db
      .prepare(
        `SELECT workflow_id, MAX(workflow_name) as workflow_name
         FROM runs WHERE workspace_id = ?
         GROUP BY workflow_id
         ORDER BY LOWER(workflow_name) ASC
         LIMIT 200`,
      )
      .all(workspaceId) as Array<{ workflow_id: string; workflow_name: string }>;

    const existingWfs = this.db
      .prepare('SELECT id, name FROM workflows WHERE workspace_id = ? ORDER BY LOWER(name) ASC LIMIT 200')
      .all(workspaceId) as Array<{ id: string; name: string }>;

    const wfFacetMap = new Map<string, string>();
    for (const w of existingWfs) wfFacetMap.set(w.id, w.name);
    for (const w of wfFacetRows) {
      if (!wfFacetMap.has(w.workflow_id)) wfFacetMap.set(w.workflow_id, w.workflow_name);
    }

    const nodeFacetRows = this.db
      .prepare(
        `SELECT DISTINCT rn.node_type, COALESCE(MAX(rn.node_label), rn.node_type) as node_label
         FROM run_nodes rn
         JOIN runs r ON r.id = rn.run_id
         WHERE r.workspace_id = ? AND rn.node_type IS NOT NULL AND rn.node_type != ''
         GROUP BY rn.node_type
         ORDER BY LOWER(rn.node_type) ASC
         LIMIT 100`,
      )
      .all(workspaceId) as Array<{ node_type: string; node_label: string }>;

    return {
      runs,
      total,
      limit: query.limit,
      offset: query.offset,
      hasMore: query.offset + runs.length < total,
      facets: {
        workflows: Array.from(wfFacetMap.entries())
          .map(([id, name]) => ({ id, name }))
          .sort((a, b) => a.name.localeCompare(b.name)),
        nodeTypes: nodeFacetRows.map((n) => ({ type: n.node_type, label: n.node_label })),
      },
    };
  }

  listIncompleteRuns(): RunRecord[] {
    const rows = this.db
      .prepare("SELECT run_json FROM runs WHERE status IN ('running', 'queued', 'paused') ORDER BY started_at ASC")
      .all() as Array<{ run_json: string }>;
    return rows.map((r) => JSON.parse(r.run_json) as RunRecord);
  }

  listRunNodes(runId: string): RunNodeRow[] {
    const rows = this.db
      .prepare('SELECT * FROM run_nodes WHERE run_id = ?')
      .all(runId) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      runId: String(r.run_id),
      nodeId: String(r.node_id),
      status: String(r.status),
      serverId: r.server_id ? String(r.server_id) : null,
      progress: r.progress === null || r.progress === undefined ? null : Number(r.progress),
      startedAt: r.started_at ? String(r.started_at) : null,
      finishedAt: r.finished_at ? String(r.finished_at) : null,
      exitCode: r.exit_code === null || r.exit_code === undefined ? null : Number(r.exit_code),
      remotePid: r.remote_pid === null || r.remote_pid === undefined ? null : Number(r.remote_pid),
      remoteLogPath: r.remote_log_path ? String(r.remote_log_path) : null,
      itemsOut: Number(r.items_out || 0),
      errorMessage: r.error_message ? String(r.error_message) : null,
    }));
  }

  getRun(workspaceId: string, runId: string): RunRecord | null {
    const row = this.db
      .prepare('SELECT run_json FROM runs WHERE workspace_id = ? AND id = ?')
      .get(workspaceId, runId) as { run_json: string } | undefined;
    return row ? (JSON.parse(row.run_json) as RunRecord) : null;
  }

  getLatestRunForWorkflow(workspaceId: string, workflowId: string): RunRecord | null {
    const row = this.db
      .prepare('SELECT run_json FROM runs WHERE workspace_id = ? AND workflow_id = ? ORDER BY started_at DESC LIMIT 1')
      .get(workspaceId, workflowId) as { run_json: string } | undefined;
    return row ? (JSON.parse(row.run_json) as RunRecord) : null;
  }

  getLatestCompletedRunForWorkflow(workspaceId: string, workflowId: string, excludeRunId?: string): RunRecord | null {
    const rows = this.db
      .prepare(
        `SELECT run_json FROM runs
         WHERE workspace_id = ? AND workflow_id = ? AND status = 'done'
         ORDER BY started_at DESC LIMIT 5`,
      )
      .all(workspaceId, workflowId) as Array<{ run_json: string }>;
    for (const r of rows) {
      const parsed = JSON.parse(r.run_json) as RunRecord;
      if (parsed.id !== excludeRunId) return parsed;
    }
    return null;
  }

  // ---- Scheduler State ----
  getLastScheduledMinute(workflowId: string): string | null {
    const row = this.db
      .prepare('SELECT last_triggered_minute FROM scheduler_state WHERE workflow_id = ?')
      .get(workflowId) as { last_triggered_minute: string } | undefined;
    return row?.last_triggered_minute ?? null;
  }

  markScheduledMinute(workflowId: string, minuteKey: string): void {
    this.db
      .prepare(
        `INSERT INTO scheduler_state (workflow_id, last_triggered_minute, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(workflow_id) DO UPDATE SET
           last_triggered_minute = excluded.last_triggered_minute,
           updated_at = excluded.updated_at`,
      )
      .run(workflowId, minuteKey, new Date().toISOString());
  }

  // ---- Activities ----
  appendActivity(entry: Omit<ActivityEntry, 'id' | 'createdAt'>): ActivityEntry {
    const full: ActivityEntry = {
      ...entry,
      id: `act-${crypto.randomUUID().slice(0, 10)}`,
      createdAt: new Date().toISOString(),
    };
    this.db
      .prepare(
        `INSERT INTO activities (id, workspace_id, workflow_id, workflow_name, run_id, type, message, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        full.id,
        full.workspaceId,
        full.workflowId,
        full.workflowName ?? null,
        full.runId,
        full.type,
        full.message,
        full.createdAt,
      );
    return full;
  }

  listActivities(workspaceId: string, limit = 40): ActivityEntry[] {
    const rows = this.db
      .prepare('SELECT * FROM activities WHERE workspace_id = ? ORDER BY created_at DESC LIMIT ?')
      .all(workspaceId, limit) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      workspaceId: String(r.workspace_id),
      workflowId: r.workflow_id ? String(r.workflow_id) : null,
      workflowName: r.workflow_name ? String(r.workflow_name) : null,
      runId: r.run_id ? String(r.run_id) : null,
      type: String(r.type) as ActivityType,
      message: String(r.message),
      createdAt: String(r.created_at),
    }));
  }

  // ---- Append-only Audit Log ----
  appendAuditLog(entry: Omit<AuditEntry, 'id' | 'createdAt'>): AuditEntry {
    const full: AuditEntry = {
      ...entry,
      id: `aud-${crypto.randomUUID().slice(0, 10)}`,
      createdAt: new Date().toISOString(),
    };
    this.db
      .prepare(
        `INSERT INTO audit_logs (
          id, workspace_id, user_id, user_email, run_id, node_id, server_id, server_name, action, command_redacted, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        full.id,
        full.workspaceId,
        full.userId,
        full.userEmail,
        full.runId,
        full.nodeId,
        full.serverId,
        full.serverName,
        full.action,
        full.commandRedacted,
        full.createdAt,
      );
    return full;
  }

  listAuditLogs(workspaceId: string, limit = 100): AuditEntry[] {
    const rows = this.db
      .prepare('SELECT * FROM audit_logs WHERE workspace_id = ? ORDER BY created_at DESC LIMIT ?')
      .all(workspaceId, limit) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      workspaceId: String(r.workspace_id),
      userId: String(r.user_id),
      userEmail: String(r.user_email),
      runId: r.run_id ? String(r.run_id) : null,
      nodeId: r.node_id ? String(r.node_id) : null,
      serverId: r.server_id ? String(r.server_id) : null,
      serverName: r.server_name ? String(r.server_name) : null,
      action: String(r.action),
      commandRedacted: String(r.command_redacted),
      createdAt: String(r.created_at),
    }));
  }

  // ---- Settings ----
  getSettings(workspaceId: string): {
    transportMode: 'mock' | 'ssh';
    rateLimits: RateLimitDefaults;
    retention: GlobalRetentionSettings;
  } {
    const row = this.db
      .prepare(
        'SELECT transport_mode, rate_limits_json, run_retention_max_count, run_retention_max_days FROM workspace_settings WHERE workspace_id = ?',
      )
      .get(workspaceId) as
      | {
          transport_mode: string;
          rate_limits_json: string;
          run_retention_max_count?: number;
          run_retention_max_days?: number;
        }
      | undefined;
    const allowMock = isMockTransportAllowed();
    const defaultRet = getDefaultGlobalRetention();
    if (!row) {
      return {
        transportMode: 'ssh',
        rateLimits: DEFAULT_RATE_LIMITS,
        retention: defaultRet,
      };
    }
    const mode = row.transport_mode === 'mock' && allowMock ? 'mock' : 'ssh';
    return {
      transportMode: mode,
      rateLimits: { ...DEFAULT_RATE_LIMITS, ...(JSON.parse(row.rate_limits_json) as Partial<RateLimitDefaults>) },
      retention: {
        maxRunsPerWorkflow:
          typeof row.run_retention_max_count === 'number' && row.run_retention_max_count >= 1
            ? row.run_retention_max_count
            : defaultRet.maxRunsPerWorkflow,
        maxRunAgeDays:
          typeof row.run_retention_max_days === 'number' && row.run_retention_max_days >= 1
            ? row.run_retention_max_days
            : defaultRet.maxRunAgeDays,
      },
    };
  }

  updateSettings(
    workspaceId: string,
    patch: Partial<{
      transportMode: 'mock' | 'ssh';
      rateLimits: RateLimitDefaults;
      retention: GlobalRetentionSettings;
    }>,
  ): {
    transportMode: 'mock' | 'ssh';
    rateLimits: RateLimitDefaults;
    retention: GlobalRetentionSettings;
  } {
    const cur = this.getSettings(workspaceId);
    const requestedTransport = patch.transportMode ?? cur.transportMode;
    const nextTransport: 'mock' | 'ssh' =
      requestedTransport === 'mock' && isMockTransportAllowed() ? 'mock' : 'ssh';
    const nextRates = patch.rateLimits ?? cur.rateLimits;
    const nextRetention: GlobalRetentionSettings = {
      maxRunsPerWorkflow: Math.max(
        10,
        Math.min(5000, Math.floor(patch.retention?.maxRunsPerWorkflow ?? cur.retention.maxRunsPerWorkflow)),
      ),
      maxRunAgeDays: Math.max(
        1,
        Math.min(3650, Math.floor(patch.retention?.maxRunAgeDays ?? cur.retention.maxRunAgeDays)),
      ),
    };
    this.db
      .prepare(
        `INSERT INTO workspace_settings (workspace_id, transport_mode, rate_limits_json, run_retention_max_count, run_retention_max_days, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(workspace_id) DO UPDATE SET
           transport_mode = excluded.transport_mode,
           rate_limits_json = excluded.rate_limits_json,
           run_retention_max_count = excluded.run_retention_max_count,
           run_retention_max_days = excluded.run_retention_max_days,
           updated_at = excluded.updated_at`,
      )
      .run(
        workspaceId,
        nextTransport,
        JSON.stringify(nextRates),
        nextRetention.maxRunsPerWorkflow,
        nextRetention.maxRunAgeDays,
        new Date().toISOString(),
      );
    return { transportMode: nextTransport, rateLimits: nextRates, retention: nextRetention };
  }

  // ---- Workflow Webhook Triggers (AES-256-GCM encrypted secrets + redacted request logs) ----
  getOrCreateWorkflowWebhook(
    workspaceId: string,
    workflowId: string,
  ): {
    workflowId: string;
    token: string;
    secretMasked: string;
    createdAt: string;
    rotatedAt: string;
    newlyCreatedSecret?: string;
  } {
    const existing = this.db
      .prepare('SELECT workflow_id, token, secret_encrypted, created_at, rotated_at FROM workflow_webhooks WHERE workspace_id = ? AND workflow_id = ?')
      .get(workspaceId, workflowId) as
      | { workflow_id: string; token: string; secret_encrypted: string; created_at: string; rotated_at: string }
      | undefined;

    if (existing) {
      let secretMasked = 'rf_whsec_••••••••';
      try {
        const plain = decryptSecretEnvelope(existing.secret_encrypted);
        secretMasked = `${plain.slice(0, 12)}••••••••${plain.slice(-4)}`;
      } catch {
        // Fallback masked preview
      }
      return {
        workflowId: existing.workflow_id,
        token: existing.token,
        secretMasked,
        createdAt: existing.created_at,
        rotatedAt: existing.rotated_at,
      };
    }

    const token = crypto.randomBytes(24).toString('base64url');
    const secret = `rf_whsec_${crypto.randomBytes(24).toString('hex')}`;
    const encrypted = encryptSecretEnvelope(secret);
    const now = new Date().toISOString();

    this.db
      .prepare(
        `INSERT INTO workflow_webhooks (workflow_id, workspace_id, token, secret_encrypted, created_at, rotated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(workflowId, workspaceId, token, encrypted, now, now);

    return {
      workflowId,
      token,
      secretMasked: `${secret.slice(0, 12)}••••••••${secret.slice(-4)}`,
      createdAt: now,
      rotatedAt: now,
      newlyCreatedSecret: secret,
    };
  }

  rotateWorkflowWebhookSecret(
    workspaceId: string,
    workflowId: string,
  ): {
    workflowId: string;
    token: string;
    secret: string;
    secretMasked: string;
    rotatedAt: string;
  } {
    const existing = this.getOrCreateWorkflowWebhook(workspaceId, workflowId);
    const newSecret = `rf_whsec_${crypto.randomBytes(24).toString('hex')}`;
    const encrypted = encryptSecretEnvelope(newSecret);
    const now = new Date().toISOString();
    this.db
      .prepare(
        'UPDATE workflow_webhooks SET secret_encrypted = ?, rotated_at = ? WHERE workspace_id = ? AND workflow_id = ?',
      )
      .run(encrypted, now, workspaceId, workflowId);

    return {
      workflowId,
      token: existing.token,
      secret: newSecret,
      secretMasked: `${newSecret.slice(0, 12)}••••••••${newSecret.slice(-4)}`,
      rotatedAt: now,
    };
  }

  getWorkflowWebhookByToken(
    token: string,
  ): { workspaceId: string; workflowId: string; token: string; secret: string } | null {
    const row = this.db
      .prepare('SELECT workspace_id, workflow_id, token, secret_encrypted FROM workflow_webhooks WHERE token = ?')
      .get(token) as
      | { workspace_id: string; workflow_id: string; token: string; secret_encrypted: string }
      | undefined;
    if (!row) return null;
    const secret = decryptSecretEnvelope(row.secret_encrypted);
    return {
      workspaceId: row.workspace_id,
      workflowId: row.workflow_id,
      token: row.token,
      secret,
    };
  }

  appendWebhookRequestLog(entry: {
    workspaceId: string;
    workflowId: string;
    statusCode: number;
    accepted: boolean;
    reason: string;
    sourceIp: string | null;
    redactedHeaders: Record<string, string>;
    payloadBytes: number;
    runId?: string | null;
  }): void {
    const id = `whlog-${crypto.randomUUID().slice(0, 10)}`;
    this.db
      .prepare(
        `INSERT INTO webhook_request_logs (
          id, workspace_id, workflow_id, received_at, status_code, accepted, reason, source_ip, redacted_headers_json, payload_bytes, run_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        entry.workspaceId,
        entry.workflowId,
        new Date().toISOString(),
        entry.statusCode,
        entry.accepted ? 1 : 0,
        entry.reason,
        entry.sourceIp,
        JSON.stringify(entry.redactedHeaders),
        entry.payloadBytes,
        entry.runId ?? null,
      );
  }

  listWebhookRequestLogs(
    workspaceId: string,
    workflowId: string,
    limit = 25,
  ): Array<{
    id: string;
    receivedAt: string;
    statusCode: number;
    accepted: boolean;
    reason: string;
    sourceIp: string | null;
    redactedHeaders: Record<string, string>;
    payloadBytes: number;
    runId: string | null;
  }> {
    const rows = this.db
      .prepare(
        'SELECT * FROM webhook_request_logs WHERE workspace_id = ? AND workflow_id = ? ORDER BY received_at DESC LIMIT ?',
      )
      .all(workspaceId, workflowId, limit) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      receivedAt: String(r.received_at),
      statusCode: Number(r.status_code),
      accepted: Boolean(r.accepted),
      reason: String(r.reason),
      sourceIp: r.source_ip ? String(r.source_ip) : null,
      redactedHeaders: JSON.parse(String(r.redacted_headers_json || '{}')) as Record<string, string>,
      payloadBytes: Number(r.payload_bytes || 0),
      runId: r.run_id ? String(r.run_id) : null,
    }));
  }
}

export const db = new ReconDatabase();
