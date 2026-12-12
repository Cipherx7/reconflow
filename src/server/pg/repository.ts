/**
 * PostgreSQL Repository & Provider Implementation.
 *
 * Security & correctness invariants:
 * - Parameterized SQL queries ONLY (`$1, $2, ...`) — zero string concatenation.
 * - Workspace isolation enforced at BOTH repository level (`forWorkspace(workspaceId)`
 *   always binds `workspace_id = $1`) AND PostgreSQL Row Level Security
 *   (`SET LOCAL app.workspace_id = $1` inside workspace transactions).
 * - Multi-row mutations (version snapshot + run linkage; version restore + safety
 *   checkpoint) execute inside ACID transactions (`BEGIN` / `COMMIT` / `ROLLBACK`).
 * - Optimistic concurrency enforced via `draft_revision`.
 * - Server credentials stored as ciphertext only; plaintext secrets never touch disk.
 */

import crypto from 'node:crypto';
import type pg from 'pg';
import type {
  DatabaseHealthResult,
  ReconFlowProviderBundle,
  RunStore,
  Scheduler,
  ServerStore,
  WorkflowStore,
  WorkspaceSettingsRecord,
  WorkspaceSigningKeyRecord,
  WorkspaceStore,
} from '../../../packages/core/providers';
import { DEFAULT_RATE_LIMITS, RevisionConflictError } from '../db';
import { applyDefaultServerToWorkflowNodes } from '../../shared/dag';
import { computeCanonicalVersionHash } from '../../shared/versioning';
import type {
  ActivityEntry,
  AuditEntry,
  RunRecord,
  ServerRecord,
  WorkflowGraph,
  WorkflowSettings,
  WorkflowVersionCreator,
  WorkflowVersionRecord,
  WorkspaceRecord,
} from '../../shared/types';
import { pingPgPool } from './pool';
import { PostgresRealtimeHub, type PostgresRealtimeOptions } from './realtime';

export interface PostgresProviderOptions {
  pool: pg.Pool;
  /** Set true ONLY for in-memory pg-mem unit tests (real PostgreSQL uses SET LOCAL RLS). */
  inMemoryTestMode?: boolean;
  realtimeOptions?: Omit<PostgresRealtimeOptions, 'pool'>;
  /** When false, close() does not end the caller-owned pool. Defaults to true. */
  ownsPool?: boolean;
}

class PgInProcessScheduler implements Scheduler {
  readonly engine = 'postgresql' as const;
  private timer: ReturnType<typeof setInterval> | null = null;

  start(onTick: (now: Date) => Promise<void> | void, intervalMs = 30_000): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void Promise.resolve(onTick(new Date())).catch(() => {
        // Tick errors handled by caller
      });
    }, intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = null;
  }

  isRunning(): boolean {
    return this.timer !== null;
  }
}

function toIso(val: unknown): string {
  if (val instanceof Date) return val.toISOString();
  if (typeof val === 'string') return val;
  return new Date().toISOString();
}

function toIsoOrNull(val: unknown): string | null {
  if (val == null) return null;
  if (val instanceof Date) return val.toISOString();
  if (typeof val === 'string') return val;
  return null;
}

function parseJsonColumn<T>(val: unknown, fallback: T): T {
  if (val == null) return fallback;
  if (typeof val === 'string') {
    try {
      return JSON.parse(val) as T;
    } catch {
      return fallback;
    }
  }
  return val as T;
}

/**
 * Workspace-scoped SQL helper so callers cannot accidentally omit `workspace_id`.
 * Wraps transactions with `SET LOCAL app.workspace_id` for PostgreSQL RLS defence-in-depth.
 */
export class ScopedWorkspaceContext {
  constructor(
    private readonly pool: pg.Pool,
    readonly workspaceId: string,
    private readonly inMemoryTestMode: boolean,
  ) {
    if (!workspaceId || !workspaceId.trim()) {
      throw new Error('ScopedWorkspaceContext requires a non-empty workspaceId');
    }
  }

  async withTransaction<T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      if (!this.inMemoryTestMode) {
        // SET LOCAL scopes app.workspace_id strictly to this transaction for PostgreSQL RLS
        await client.query(`SELECT set_config('app.workspace_id', $1, true)`, [this.workspaceId]);
      }
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // ignore rollback error
      }
      throw err;
    } finally {
      client.release();
    }
  }
}

export function createPostgresProvider(options: PostgresProviderOptions): ReconFlowProviderBundle & {
  forWorkspace: (workspaceId: string) => ScopedWorkspaceContext;
  realtimeHub: PostgresRealtimeHub;
} {
  const { pool, inMemoryTestMode = false, ownsPool = true } = options;
  const realtime = new PostgresRealtimeHub({
    pool,
    ...options.realtimeOptions,
  });
  const scheduler = new PgInProcessScheduler();

  const forWorkspace = (workspaceId: string) =>
    new ScopedWorkspaceContext(pool, workspaceId, inMemoryTestMode);

  const mapWorkflowRow = (row: Record<string, unknown>): WorkflowGraph => {
    const draft = parseJsonColumn<WorkflowGraph>(row.draft, {} as WorkflowGraph);
    const settings = parseJsonColumn<WorkflowSettings | undefined>(row.settings, draft.settings);
    const draftRev = Number(row.draft_revision ?? draft.draftRevision ?? 1);
    return {
      ...draft,
      id: String(row.id),
      workspaceId: String(row.workspace_id),
      name: String(row.name),
      description: String(row.description ?? ''),
      targetLabel: String(row.target_label ?? draft.targetLabel ?? ''),
      settings: settings ?? draft.settings,
      revision: draftRev,
      draftRevision: draftRev,
      draftUpdatedAt: toIso(row.draft_updated_at ?? row.updated_at),
      createdAt: toIso(row.created_at),
      updatedAt: toIso(row.updated_at),
      archivedAt: toIsoOrNull(row.archived_at),
    };
  };

  const mapVersionRow = (row: Record<string, unknown>): WorkflowVersionRecord => {
    const snapshot = parseJsonColumn<WorkflowGraph>(row.snapshot, {} as WorkflowGraph);
    const num = Number(row.number ?? 1);
    const createdBy = String(row.created_by ?? 'run') as WorkflowVersionCreator;
    return {
      id: String(row.id),
      workspaceId: String(row.workspace_id),
      workflowId: String(row.workflow_id),
      number: num,
      revision: num,
      hash: String(row.hash ?? ''),
      label: row.label != null ? String(row.label) : null,
      createdBy,
      trigger: createdBy,
      nodeCount: Array.isArray(snapshot.nodes) ? snapshot.nodes.length : 0,
      edgeCount: Array.isArray(snapshot.edges) ? snapshot.edges.length : 0,
      createdAt: toIso(row.created_at),
      snapshot,
    };
  };

  const mapServerRow = (row: Record<string, unknown>): ServerRecord => ({
    id: String(row.id),
    workspaceId: String(row.workspace_id),
    name: String(row.name),
    connectionType: (String(row.connection_type ?? 'agent') as 'agent' | 'ssh'),
    systemFamily: (String(row.system_family ?? 'unknown') as ServerRecord['systemFamily']),
    host: String(row.host),
    port: Number(row.port ?? 22),
    username: String(row.username),
    authType: String(row.auth_type) as ServerRecord['authType'],
    credentialFingerprint: String(row.credential_fingerprint),
    hostKeyFingerprint: row.host_key_fingerprint != null ? String(row.host_key_fingerprint) : null,
    hostKeyTrusted: Boolean(row.host_key_trusted),
    jumpHost: row.jump_host != null ? String(row.jump_host) : null,
    tags: parseJsonColumn<string[]>(row.tags, []),
    status: String(row.status) as ServerRecord['status'],
    osInfo: row.os_info != null ? String(row.os_info) : null,
    arch: row.arch != null ? String(row.arch) : null,
    packageManager: row.package_manager != null ? String(row.package_manager) : null,
    hasSudo: row.has_sudo != null ? Boolean(row.has_sudo) : null,
    latencyMs: row.latency_ms != null ? Number(row.latency_ms) : null,
    onboarded: Boolean(row.onboarded),
    maxConcurrency: Number(row.max_concurrency ?? 3),
    tools: parseJsonColumn<ServerRecord['tools']>(row.tools, {}),
    hasProviderConfig: Boolean(row.has_provider_config),
    clientEncryptedSecrets: row.client_encrypted_secrets != null ? String(row.client_encrypted_secrets) : null,
    agentPublicKey: row.agent_public_key != null ? String(row.agent_public_key) : null,
    agentKeyFingerprint: row.agent_key_fingerprint != null ? String(row.agent_key_fingerprint) : null,
    agentVersion: row.agent_version != null ? String(row.agent_version) : null,
    agentMode: (String(row.agent_mode ?? 'recon-only') as ServerRecord['agentMode']),
    agentHostname: row.agent_hostname != null ? String(row.agent_hostname) : null,
    agentRunAsUser: row.agent_run_as_user != null ? String(row.agent_run_as_user) : null,
    agentInitSystem: row.agent_init_system != null ? String(row.agent_init_system) : null,
    agentRevokedAt: toIsoOrNull(row.agent_revoked_at),
    agentOnline: Boolean(row.agent_online),
    lastSeenAt: toIsoOrNull(row.last_seen_at),
    createdAt: toIso(row.created_at),
    installLogs: parseJsonColumn<NonNullable<ServerRecord['installLogs']>>(row.install_logs, []),
  });

  const workspaces: WorkspaceStore = {
    engine: 'postgresql',

    async workspaceExists(workspaceId: string): Promise<boolean> {
      const res = await pool.query('SELECT 1 FROM workspaces WHERE id = $1', [workspaceId]);
      return res.rowCount !== null && res.rowCount > 0;
    },

    async getWorkspace(workspaceId: string): Promise<WorkspaceRecord | null> {
      const res = await pool.query('SELECT id, name, owner_id, created_at FROM workspaces WHERE id = $1', [
        workspaceId,
      ]);
      const row = res.rows[0];
      if (!row) return null;
      return {
        id: String(row.id),
        name: String(row.name),
        ownerId: String(row.owner_id),
        createdAt: toIso(row.created_at),
      };
    },

    async createAnonymousWorkspace(input): Promise<WorkspaceRecord> {
      const now = new Date().toISOString();
      const wsName = input.name?.trim() || 'Recon workspace';
      const ctx = forWorkspace(input.workspaceId);

      return ctx.withTransaction(async (client) => {
        await client.query(
          `INSERT INTO workspaces (id, name, owner_id, recovery_key_hash, created_by_ip, created_at)
           VALUES ($1, $2, 'anon', $3, $4, $5)`,
          [input.workspaceId, wsName, input.recoveryKeyHash, input.ip, now],
        );
        await client.query(
          `INSERT INTO workspace_settings (workspace_id, transport_mode, rate_limits_json, updated_at)
           VALUES ($1, 'agent', $2::jsonb, $3)
           ON CONFLICT (workspace_id) DO NOTHING`,
          [input.workspaceId, JSON.stringify(DEFAULT_RATE_LIMITS), now],
        );
        await client.query(
          `INSERT INTO workspace_creations (id, ip, created_at) VALUES ($1, $2, $3)`,
          [`wc-${crypto.randomUUID().slice(0, 12)}`, input.ip, now],
        );
        return {
          id: input.workspaceId,
          name: wsName,
          ownerId: 'anon',
          createdAt: now,
        };
      });
    },

    async getWorkspaceRecoveryHash(workspaceId: string): Promise<string | null> {
      const res = await pool.query('SELECT recovery_key_hash FROM workspaces WHERE id = $1', [workspaceId]);
      const row = res.rows[0];
      return row?.recovery_key_hash ? String(row.recovery_key_hash) : null;
    },

    async countWorkspaceCreationsByIpLast24h(ip: string): Promise<number> {
      const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
      const res = await pool.query<{ c: string | number }>(
        'SELECT COUNT(*)::int AS c FROM workspace_creations WHERE ip = $1 AND created_at >= $2',
        [ip, cutoff],
      );
      return Number(res.rows[0]?.c ?? 0);
    },

    async getSettings(workspaceId: string): Promise<WorkspaceSettingsRecord> {
      const ctx = forWorkspace(workspaceId);
      return ctx.withTransaction(async (client) => {
        const res = await client.query(
          'SELECT transport_mode, rate_limits_json FROM workspace_settings WHERE workspace_id = $1',
          [workspaceId],
        );
        const row = res.rows[0];
        if (!row) {
          return { transportMode: 'agent', rateLimits: { ...DEFAULT_RATE_LIMITS } };
        }
        return {
          transportMode: String(row.transport_mode) as WorkspaceSettingsRecord['transportMode'],
          rateLimits: {
            ...DEFAULT_RATE_LIMITS,
            ...parseJsonColumn(row.rate_limits_json, DEFAULT_RATE_LIMITS),
          },
        };
      });
    },

    async updateSettings(workspaceId: string, patch: Partial<WorkspaceSettingsRecord>): Promise<WorkspaceSettingsRecord> {
      const ctx = forWorkspace(workspaceId);
      return ctx.withTransaction(async (client) => {
        const curRes = await client.query(
          'SELECT transport_mode, rate_limits_json FROM workspace_settings WHERE workspace_id = $1',
          [workspaceId],
        );
        const cur = curRes.rows[0];
        const nextMode = (patch.transportMode ?? cur?.transport_mode ?? 'agent') as WorkspaceSettingsRecord['transportMode'];
        const nextLimits = {
          ...DEFAULT_RATE_LIMITS,
          ...parseJsonColumn(cur?.rate_limits_json, DEFAULT_RATE_LIMITS),
          ...(patch.rateLimits ?? {}),
        };
        const now = new Date().toISOString();
        await client.query(
          `INSERT INTO workspace_settings (workspace_id, transport_mode, rate_limits_json, updated_at)
           VALUES ($1, $2, $3::jsonb, $4)
           ON CONFLICT (workspace_id)
           DO UPDATE SET transport_mode = EXCLUDED.transport_mode,
                         rate_limits_json = EXCLUDED.rate_limits_json,
                         updated_at = EXCLUDED.updated_at`,
          [workspaceId, nextMode, JSON.stringify(nextLimits), now],
        );
        return { transportMode: nextMode, rateLimits: nextLimits };
      });
    },

    async getWorkspaceSigningKey(workspaceId: string): Promise<WorkspaceSigningKeyRecord | null> {
      const res = await pool.query(
        `SELECT signing_public_key_pem, signing_key_fingerprint, signing_private_key_encrypted, signing_key_updated_at
         FROM workspaces WHERE id = $1`,
        [workspaceId],
      );
      const row = res.rows[0];
      if (!row?.signing_public_key_pem || !row?.signing_key_fingerprint) return null;
      return {
        publicKeyPem: String(row.signing_public_key_pem),
        fingerprint: String(row.signing_key_fingerprint),
        encryptedPrivateKey: String(row.signing_private_key_encrypted ?? ''),
        updatedAt: toIso(row.signing_key_updated_at),
      };
    },

    async setWorkspaceSigningKey(workspaceId: string, key: WorkspaceSigningKeyRecord): Promise<void> {
      await pool.query(
        `UPDATE workspaces
         SET signing_public_key_pem = $2,
             signing_key_fingerprint = $3,
             signing_private_key_encrypted = $4,
             signing_key_updated_at = $5
         WHERE id = $1`,
        [workspaceId, key.publicKeyPem, key.fingerprint, key.encryptedPrivateKey, key.updatedAt || new Date().toISOString()],
      );
    },
  };

  async function createVersionTx(
    client: pg.PoolClient,
    input: {
      workspaceId: string;
      workflowId: string;
      snapshot: WorkflowGraph;
      hash: string;
      createdBy: WorkflowVersionCreator;
      label?: string | null;
    },
  ): Promise<WorkflowVersionRecord> {
    // Verify workflow exists inside this workspace
    const wfCheck = await client.query(
      'SELECT id FROM workflows WHERE id = $1 AND workspace_id = $2',
      [input.workflowId, input.workspaceId],
    );
    if (!wfCheck.rows[0]) {
      throw new Error(`Workflow ${input.workflowId} not found in workspace ${input.workspaceId}`);
    }

    // Reuse existing immutable version when semantic hash matches on run triggers
    if (input.createdBy === 'run') {
      const existing = await client.query(
        `SELECT * FROM workflow_versions
         WHERE workspace_id = $1 AND workflow_id = $2 AND hash = $3
         ORDER BY number DESC
         LIMIT 1`,
        [input.workspaceId, input.workflowId, input.hash],
      );
      if (existing.rows[0]) {
        return mapVersionRow(existing.rows[0]);
      }
    }

    const maxRes = await client.query<{ max_num: number | null }>(
      `SELECT COALESCE(MAX(number), 0)::int AS max_num
       FROM workflow_versions
       WHERE workspace_id = $1 AND workflow_id = $2`,
      [input.workspaceId, input.workflowId],
    );
    const nextNum = Number(maxRes.rows[0]?.max_num ?? 0) + 1;
    const versionId = `ver-${crypto.randomUUID().slice(0, 12)}`;
    const now = new Date().toISOString();

    const inserted = await client.query(
      `INSERT INTO workflow_versions (id, workspace_id, workflow_id, number, hash, snapshot, label, created_by, created_at)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9)
       RETURNING *`,
      [
        versionId,
        input.workspaceId,
        input.workflowId,
        nextNum,
        input.hash,
        JSON.stringify(input.snapshot),
        input.label ?? null,
        input.createdBy,
        now,
      ],
    );
    return mapVersionRow(inserted.rows[0]);
  }

  const workflows: WorkflowStore = {
    async listWorkflows(workspaceId: string, opts?: { includeArchived?: boolean }): Promise<WorkflowGraph[]> {
      const ctx = forWorkspace(workspaceId);
      return ctx.withTransaction(async (client) => {
        const sql = opts?.includeArchived
          ? 'SELECT * FROM workflows WHERE workspace_id = $1 ORDER BY updated_at DESC'
          : 'SELECT * FROM workflows WHERE workspace_id = $1 AND archived_at IS NULL ORDER BY updated_at DESC';
        const res = await client.query(sql, [workspaceId]);
        return res.rows.map(mapWorkflowRow);
      });
    },

    async getWorkflow(workspaceId: string, workflowId: string): Promise<WorkflowGraph | null> {
      const ctx = forWorkspace(workspaceId);
      return ctx.withTransaction(async (client) => {
        const res = await client.query(
          'SELECT * FROM workflows WHERE workspace_id = $1 AND id = $2',
          [workspaceId, workflowId],
        );
        return res.rows[0] ? mapWorkflowRow(res.rows[0]) : null;
      });
    },

    async saveDraft(
      workspaceId: string,
      workflow: WorkflowGraph,
      opts?: { expectedRevision?: number; tabId?: string | null },
    ): Promise<WorkflowGraph> {
      const ctx = forWorkspace(workspaceId);
      return ctx.withTransaction(async (client) => {
        const existingRes = await client.query(
          'SELECT * FROM workflows WHERE workspace_id = $1 AND id = $2',
          [workspaceId, workflow.id],
        );
        const now = new Date().toISOString();

        if (!existingRes.rows[0]) {
          // Ensure workflow ID does not collide with another workspace
          const nextRev = 1;
          const stored: WorkflowGraph = {
            ...workflow,
            workspaceId,
            revision: nextRev,
            draftRevision: nextRev,
            draftUpdatedAt: now,
            createdAt: workflow.createdAt ?? now,
            updatedAt: now,
          };
          await client.query(
            `INSERT INTO workflows
               (id, workspace_id, name, description, target_label, draft, settings, draft_revision, draft_updated_at, created_at, updated_at, archived_at)
             VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8, $9, $10, $11, $12)`,
            [
              stored.id,
              workspaceId,
              stored.name,
              stored.description ?? '',
              stored.targetLabel ?? '',
              JSON.stringify(stored),
              JSON.stringify(stored.settings ?? {}),
              nextRev,
              now,
              stored.createdAt,
              now,
              stored.archivedAt ?? null,
            ],
          );
          return stored;
        }

        const existing = mapWorkflowRow(existingRes.rows[0]);
        const currentRev = existing.draftRevision ?? existing.revision ?? 1;

        if (opts?.expectedRevision !== undefined && opts.expectedRevision !== currentRev) {
          throw new RevisionConflictError(existing, null);
        }

        const nextRev = currentRev + 1;
        const stored: WorkflowGraph = {
          ...workflow,
          workspaceId,
          revision: nextRev,
          draftRevision: nextRev,
          draftUpdatedAt: now,
          createdAt: existing.createdAt ?? now,
          updatedAt: now,
        };

        const updateRes = await client.query(
          `UPDATE workflows
           SET name = $3,
               description = $4,
               target_label = $5,
               draft = $6::jsonb,
               settings = $7::jsonb,
               draft_revision = $8,
               draft_updated_at = $9,
               updated_at = $9,
               archived_at = $10
           WHERE workspace_id = $1 AND id = $2 AND draft_revision = $11`,
          [
            workspaceId,
            stored.id,
            stored.name,
            stored.description ?? '',
            stored.targetLabel ?? '',
            JSON.stringify(stored),
            JSON.stringify(stored.settings ?? {}),
            nextRev,
            now,
            stored.archivedAt ?? null,
            currentRev,
          ],
        );

        if (updateRes.rowCount === 0) {
          const latestRes = await client.query(
            'SELECT * FROM workflows WHERE workspace_id = $1 AND id = $2',
            [workspaceId, workflow.id],
          );
          throw new RevisionConflictError(
            latestRes.rows[0] ? mapWorkflowRow(latestRes.rows[0]) : existing,
            null,
          );
        }

        return stored;
      });
    },

    async updateWorkflowSettings(
      workspaceId: string,
      workflowId: string,
      settings: WorkflowSettings,
    ): Promise<WorkflowGraph | null> {
      const ctx = forWorkspace(workspaceId);
      return ctx.withTransaction(async (client) => {
        const res = await client.query(
          'SELECT * FROM workflows WHERE workspace_id = $1 AND id = $2',
          [workspaceId, workflowId],
        );
        if (!res.rows[0]) return null;
        const existing = mapWorkflowRow(res.rows[0]);
        const nextRev = (existing.draftRevision ?? existing.revision ?? 1) + 1;
        const now = new Date().toISOString();

        const prevDefaultServerId = existing.settings?.defaultServerId ?? null;
        const nextDefaultServerId = settings.defaultServerId ?? null;
        const nextNodes =
          nextDefaultServerId !== prevDefaultServerId
            ? applyDefaultServerToWorkflowNodes(existing.nodes, nextDefaultServerId, prevDefaultServerId)
            : existing.nodes;

        const nextWf: WorkflowGraph = {
          ...existing,
          nodes: nextNodes,
          settings: {
            ...settings,
            defaultServerId: nextDefaultServerId,
          },
          scope: {
            ...existing.scope,
            inScope: [...settings.scopeIn],
            outOfScope: [...settings.scopeOut],
          },
          revision: nextRev,
          draftRevision: nextRev,
          draftUpdatedAt: now,
          updatedAt: now,
        };

        await client.query(
          `UPDATE workflows
           SET draft = $3::jsonb,
               settings = $4::jsonb,
               draft_revision = $5,
               draft_updated_at = $6,
               updated_at = $6
           WHERE workspace_id = $1 AND id = $2`,
          [workspaceId, workflowId, JSON.stringify(nextWf), JSON.stringify(settings), nextRev, now],
        );
        return nextWf;
      });
    },

    async deleteWorkflow(workspaceId: string, workflowId: string): Promise<boolean> {
      const ctx = forWorkspace(workspaceId);
      return ctx.withTransaction(async (client) => {
        const res = await client.query(
          'DELETE FROM workflows WHERE workspace_id = $1 AND id = $2',
          [workspaceId, workflowId],
        );
        return (res.rowCount ?? 0) > 0;
      });
    },

    async listVersions(workspaceId: string, workflowId: string, limit = 50): Promise<WorkflowVersionRecord[]> {
      const ctx = forWorkspace(workspaceId);
      return ctx.withTransaction(async (client) => {
        const res = await client.query(
          `SELECT * FROM workflow_versions
           WHERE workspace_id = $1 AND workflow_id = $2
           ORDER BY number DESC
           LIMIT $3`,
          [workspaceId, workflowId, Math.max(1, Math.min(500, limit))],
        );
        return res.rows.map(mapVersionRow);
      });
    },

    async getVersion(workspaceId: string, workflowId: string, versionId: string): Promise<WorkflowVersionRecord | null> {
      const ctx = forWorkspace(workspaceId);
      return ctx.withTransaction(async (client) => {
        const res = await client.query(
          `SELECT * FROM workflow_versions
           WHERE workspace_id = $1 AND workflow_id = $2 AND id = $3`,
          [workspaceId, workflowId, versionId],
        );
        return res.rows[0] ? mapVersionRow(res.rows[0]) : null;
      });
    },

    async createVersionSnapshot(input): Promise<WorkflowVersionRecord> {
      const ctx = forWorkspace(input.workspaceId);
      return ctx.withTransaction((client) => createVersionTx(client, input));
    },

    async restoreVersion(
      workspaceId: string,
      workflowId: string,
      versionId: string,
    ): Promise<{ workflow: WorkflowGraph; safetyCheckpoint: WorkflowVersionRecord | null } | null> {
      const ctx = forWorkspace(workspaceId);
      return ctx.withTransaction(async (client) => {
        const wfRes = await client.query(
          'SELECT * FROM workflows WHERE workspace_id = $1 AND id = $2',
          [workspaceId, workflowId],
        );
        const verRes = await client.query(
          'SELECT * FROM workflow_versions WHERE workspace_id = $1 AND workflow_id = $2 AND id = $3',
          [workspaceId, workflowId, versionId],
        );
        if (!wfRes.rows[0] || !verRes.rows[0]) return null;

        const currentDraft = mapWorkflowRow(wfRes.rows[0]);
        const targetVersion = mapVersionRow(verRes.rows[0]);

        // Create a safety checkpoint if current draft differs from the latest recorded version
        const latestVerRes = await client.query(
          `SELECT hash FROM workflow_versions
           WHERE workspace_id = $1 AND workflow_id = $2
           ORDER BY number DESC LIMIT 1`,
          [workspaceId, workflowId],
        );
        const currentHash = computeCanonicalVersionHash(currentDraft);
        let safetyCheckpoint: WorkflowVersionRecord | null = null;
        if (!latestVerRes.rows[0] || String(latestVerRes.rows[0].hash) !== currentHash) {
          safetyCheckpoint = await createVersionTx(client, {
            workspaceId,
            workflowId,
            snapshot: currentDraft,
            hash: currentHash,
            createdBy: 'restore',
            label: `Safety backup before restoring v${targetVersion.number}`,
          });
        }

        const nextRev = (currentDraft.draftRevision ?? currentDraft.revision ?? 1) + 1;
        const now = new Date().toISOString();
        const restored: WorkflowGraph = {
          ...currentDraft,
          ...targetVersion.snapshot,
          id: workflowId,
          workspaceId,
          revision: nextRev,
          draftRevision: nextRev,
          draftUpdatedAt: now,
          updatedAt: now,
        };

        await client.query(
          `UPDATE workflows
           SET name = $3,
               description = $4,
               target_label = $5,
               draft = $6::jsonb,
               settings = $7::jsonb,
               draft_revision = $8,
               draft_updated_at = $9,
               updated_at = $9
           WHERE workspace_id = $1 AND id = $2`,
          [
            workspaceId,
            workflowId,
            restored.name,
            restored.description ?? '',
            restored.targetLabel ?? '',
            JSON.stringify(restored),
            JSON.stringify(restored.settings ?? {}),
            nextRev,
            now,
          ],
        );

        return { workflow: restored, safetyCheckpoint };
      });
    },
  };

  const runs: RunStore = {
    async listRuns(workspaceId: string, opts?: { workflowId?: string; limit?: number }): Promise<RunRecord[]> {
      const ctx = forWorkspace(workspaceId);
      return ctx.withTransaction(async (client) => {
        const limit = Math.max(1, Math.min(500, opts?.limit ?? 50));
        const res = opts?.workflowId
          ? await client.query(
              `SELECT run_data FROM runs
               WHERE workspace_id = $1 AND workflow_id = $2
               ORDER BY started_at DESC
               LIMIT $3`,
              [workspaceId, opts.workflowId, limit],
            )
          : await client.query(
              `SELECT run_data FROM runs
               WHERE workspace_id = $1
               ORDER BY started_at DESC
               LIMIT $2`,
              [workspaceId, limit],
            );
        return res.rows.map((r) => parseJsonColumn<RunRecord>(r.run_data, {} as RunRecord));
      });
    },

    async getRun(workspaceId: string, runId: string): Promise<RunRecord | null> {
      const ctx = forWorkspace(workspaceId);
      return ctx.withTransaction(async (client) => {
        const res = await client.query(
          'SELECT run_data FROM runs WHERE workspace_id = $1 AND id = $2',
          [workspaceId, runId],
        );
        return res.rows[0] ? parseJsonColumn<RunRecord>(res.rows[0].run_data, {} as RunRecord) : null;
      });
    },

    async saveRun(workspaceId: string, run: RunRecord): Promise<void> {
      const ctx = forWorkspace(workspaceId);
      await ctx.withTransaction(async (client) => {
        const scopedRun: RunRecord = { ...run, workspaceId };
        await client.query(
          `INSERT INTO runs
             (id, workspace_id, workflow_id, workflow_name, version_id, version_number, trigger, status, transport_mode, progress, counts, run_data, started_at, finished_at, duration_ms)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12::jsonb, $13, $14, $15)
           ON CONFLICT (id) DO UPDATE
           SET status = EXCLUDED.status,
               progress = EXCLUDED.progress,
               counts = EXCLUDED.counts,
               run_data = EXCLUDED.run_data,
               finished_at = EXCLUDED.finished_at,
               duration_ms = EXCLUDED.duration_ms
           WHERE runs.workspace_id = $2`,
          [
            scopedRun.id,
            workspaceId,
            scopedRun.workflowId,
            scopedRun.workflowName,
            scopedRun.versionId ?? null,
            scopedRun.versionNumber ?? null,
            scopedRun.trigger ?? 'manual',
            scopedRun.status,
            scopedRun.transportMode,
            scopedRun.progress ?? 0,
            JSON.stringify(scopedRun.counts ?? {}),
            JSON.stringify(scopedRun),
            scopedRun.startedAt,
            scopedRun.finishedAt ?? null,
            scopedRun.durationMs ?? null,
          ],
        );
      });
    },

    async createRunWithVersion(input): Promise<{ version: WorkflowVersionRecord; run: RunRecord }> {
      const ctx = forWorkspace(input.workspaceId);
      return ctx.withTransaction(async (client) => {
        const version = await createVersionTx(client, {
          workspaceId: input.workspaceId,
          workflowId: input.workflowId,
          snapshot: input.snapshot,
          hash: input.hash,
          createdBy: input.createdBy,
        });

        const linkedRun: RunRecord = {
          ...input.run,
          workspaceId: input.workspaceId,
          workflowId: input.workflowId,
          versionId: version.id,
          versionNumber: version.number,
        };

        await client.query(
          `INSERT INTO runs
             (id, workspace_id, workflow_id, workflow_name, version_id, version_number, trigger, status, transport_mode, progress, counts, run_data, started_at, finished_at, duration_ms)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12::jsonb, $13, $14, $15)`,
          [
            linkedRun.id,
            input.workspaceId,
            linkedRun.workflowId,
            linkedRun.workflowName,
            version.id,
            version.number,
            linkedRun.trigger ?? 'manual',
            linkedRun.status,
            linkedRun.transportMode,
            linkedRun.progress ?? 0,
            JSON.stringify(linkedRun.counts ?? {}),
            JSON.stringify(linkedRun),
            linkedRun.startedAt,
            linkedRun.finishedAt ?? null,
            linkedRun.durationMs ?? null,
          ],
        );

        return { version, run: linkedRun };
      });
    },

    async listActivities(workspaceId: string, limit = 100): Promise<ActivityEntry[]> {
      const ctx = forWorkspace(workspaceId);
      return ctx.withTransaction(async (client) => {
        const res = await client.query(
          `SELECT * FROM activities WHERE workspace_id = $1 ORDER BY created_at DESC LIMIT $2`,
          [workspaceId, Math.max(1, Math.min(500, limit))],
        );
        return res.rows.map((r) => ({
          id: String(r.id),
          workspaceId: String(r.workspace_id),
          workflowId: r.workflow_id != null ? String(r.workflow_id) : null,
          workflowName: r.workflow_name != null ? String(r.workflow_name) : null,
          runId: r.run_id != null ? String(r.run_id) : null,
          type: String(r.type) as ActivityEntry['type'],
          message: String(r.message),
          createdAt: toIso(r.created_at),
        }));
      });
    },

    async appendActivity(workspaceId: string, entry: ActivityEntry): Promise<void> {
      const ctx = forWorkspace(workspaceId);
      await ctx.withTransaction(async (client) => {
        await client.query(
          `INSERT INTO activities (id, workspace_id, workflow_id, workflow_name, run_id, type, message, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [
            entry.id || `act-${crypto.randomUUID().slice(0, 12)}`,
            workspaceId,
            entry.workflowId ?? null,
            entry.workflowName ?? null,
            entry.runId ?? null,
            entry.type,
            entry.message,
            entry.createdAt || new Date().toISOString(),
          ],
        );
      });
    },

    async listAuditLogs(workspaceId: string, limit = 100): Promise<AuditEntry[]> {
      const ctx = forWorkspace(workspaceId);
      return ctx.withTransaction(async (client) => {
        const res = await client.query(
          `SELECT * FROM audit_logs WHERE workspace_id = $1 ORDER BY created_at DESC LIMIT $2`,
          [workspaceId, Math.max(1, Math.min(500, limit))],
        );
        return res.rows.map((r) => ({
          id: String(r.id),
          workspaceId: String(r.workspace_id),
          userId: String(r.user_id),
          userEmail: String(r.user_email),
          runId: r.run_id != null ? String(r.run_id) : null,
          nodeId: r.node_id != null ? String(r.node_id) : null,
          serverId: r.server_id != null ? String(r.server_id) : null,
          serverName: r.server_name != null ? String(r.server_name) : null,
          action: String(r.action),
          commandRedacted: String(r.command_redacted),
          createdAt: toIso(r.created_at),
        }));
      });
    },

    async appendAuditLog(entry: Omit<AuditEntry, 'id' | 'createdAt'>): Promise<void> {
      const ctx = forWorkspace(entry.workspaceId);
      await ctx.withTransaction(async (client) => {
        await client.query(
          `INSERT INTO audit_logs
             (id, workspace_id, user_id, user_email, run_id, node_id, server_id, server_name, action, command_redacted, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
          [
            `aud-${crypto.randomUUID().slice(0, 12)}`,
            entry.workspaceId,
            entry.userId,
            entry.userEmail,
            entry.runId ?? null,
            entry.nodeId ?? null,
            entry.serverId ?? null,
            entry.serverName ?? null,
            entry.action,
            entry.commandRedacted,
            new Date().toISOString(),
          ],
        );
      });
    },
  };

  const servers: ServerStore = {
    async listServers(workspaceId: string): Promise<ServerRecord[]> {
      const ctx = forWorkspace(workspaceId);
      return ctx.withTransaction(async (client) => {
        const res = await client.query(
          'SELECT * FROM servers WHERE workspace_id = $1 ORDER BY created_at DESC',
          [workspaceId],
        );
        return res.rows.map(mapServerRow);
      });
    },

    async getServer(workspaceId: string, serverId: string): Promise<ServerRecord | null> {
      const ctx = forWorkspace(workspaceId);
      return ctx.withTransaction(async (client) => {
        const res = await client.query(
          'SELECT * FROM servers WHERE workspace_id = $1 AND id = $2',
          [workspaceId, serverId],
        );
        return res.rows[0] ? mapServerRow(res.rows[0]) : null;
      });
    },

    async saveServer(
      workspaceId: string,
      server: ServerRecord,
      ciphertextEnvelope?: string | null,
    ): Promise<ServerRecord> {
      const ctx = forWorkspace(workspaceId);
      return ctx.withTransaction(async (client) => {
        const ciphertext = ciphertextEnvelope ?? server.clientEncryptedSecrets ?? null;
        const now = server.createdAt || new Date().toISOString();
        const existing = await client.query(
          'SELECT id FROM servers WHERE workspace_id = $1 AND id = $2',
          [workspaceId, server.id],
        );

        if (!existing.rows[0]) {
          const inserted = await client.query(
            `INSERT INTO servers (
               id, workspace_id, name, connection_type, system_family, host, port, username, auth_type,
               encrypted_secrets, client_encrypted_secrets, credential_fingerprint, host_key_fingerprint,
               host_key_trusted, jump_host, tags, status, os_info, arch, package_manager, has_sudo,
               latency_ms, onboarded, max_concurrency, tools, has_provider_config,
               agent_public_key, agent_key_fingerprint, agent_version, agent_mode,
               agent_hostname, agent_run_as_user, agent_init_system, agent_revoked_at, agent_online,
               last_seen_at, created_at
             ) VALUES (
               $1, $2, $3, $4, $5, $6, $7, $8, $9,
               '', $10, $11, $12,
               $13, $14, $15::jsonb, $16, $17, $18, $19, $20,
               $21, $22, $23, $24::jsonb, $25,
               $26, $27, $28, $29,
               $30, $31, $32, $33, $34,
               $35, $36
             ) RETURNING *`,
            [
              server.id,
              workspaceId,
              server.name,
              server.connectionType ?? 'agent',
              server.systemFamily ?? 'unknown',
              server.host,
              server.port,
              server.username,
              server.authType,
              ciphertext,
              server.credentialFingerprint || 'agent-enrolled',
              server.hostKeyFingerprint ?? null,
              Boolean(server.hostKeyTrusted),
              server.jumpHost ?? null,
              JSON.stringify(server.tags ?? []),
              server.status ?? 'needs_attention',
              server.osInfo ?? null,
              server.arch ?? null,
              server.packageManager ?? null,
              server.hasSudo ?? null,
              server.latencyMs ?? null,
              Boolean(server.onboarded),
              server.maxConcurrency ?? 3,
              JSON.stringify(server.tools ?? {}),
              Boolean(server.hasProviderConfig),
              server.agentPublicKey ?? null,
              server.agentKeyFingerprint ?? null,
              server.agentVersion ?? null,
              server.agentMode ?? 'recon-only',
              server.agentHostname ?? null,
              server.agentRunAsUser ?? null,
              server.agentInitSystem ?? null,
              server.agentRevokedAt ?? null,
              Boolean(server.agentOnline),
              server.lastSeenAt ?? null,
              now,
            ],
          );
          return mapServerRow(inserted.rows[0]);
        }

        const updated = await client.query(
          `UPDATE servers
           SET name = $3,
               host = $4,
               port = $5,
               username = $6,
               auth_type = $7,
               client_encrypted_secrets = COALESCE($8, client_encrypted_secrets),
               jump_host = $9,
               tags = $10::jsonb,
               status = $11,
               max_concurrency = $12,
               tools = $13::jsonb,
               last_seen_at = $14
           WHERE workspace_id = $1 AND id = $2
           RETURNING *`,
          [
            workspaceId,
            server.id,
            server.name,
            server.host,
            server.port,
            server.username,
            server.authType,
            ciphertext,
            server.jumpHost ?? null,
            JSON.stringify(server.tags ?? []),
            server.status,
            server.maxConcurrency,
            JSON.stringify(server.tools ?? {}),
            server.lastSeenAt ?? null,
          ],
        );
        return updated.rows[0] ? mapServerRow(updated.rows[0]) : server;
      });
    },

    async getServerCiphertext(workspaceId: string, serverId: string): Promise<string | null> {
      const ctx = forWorkspace(workspaceId);
      return ctx.withTransaction(async (client) => {
        const res = await client.query(
          'SELECT client_encrypted_secrets FROM servers WHERE workspace_id = $1 AND id = $2',
          [workspaceId, serverId],
        );
        return res.rows[0]?.client_encrypted_secrets != null
          ? String(res.rows[0].client_encrypted_secrets)
          : null;
      });
    },

    async deleteServer(workspaceId: string, serverId: string): Promise<boolean> {
      const ctx = forWorkspace(workspaceId);
      return ctx.withTransaction(async (client) => {
        const res = await client.query(
          'DELETE FROM servers WHERE workspace_id = $1 AND id = $2',
          [workspaceId, serverId],
        );
        return (res.rowCount ?? 0) > 0;
      });
    },
  };

  return {
    engine: 'postgresql',
    workspaces,
    workflows,
    runs,
    servers,
    realtime,
    realtimeHub: realtime,
    scheduler,
    forWorkspace,
    async ping(): Promise<DatabaseHealthResult> {
      return pingPgPool(pool);
    },
    async close(): Promise<void> {
      scheduler.stop();
      await realtime.close();
      if (ownsPool) {
        await pool.end();
      }
    },
  };
}
