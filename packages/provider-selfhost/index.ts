/**
 * ReconFlow SQLite Development Provider (`packages/provider-selfhost`).
 *
 * Retained ONLY as an optional zero-config local development and test adapter
 * when DATABASE_URL is not set outside production. PostgreSQL (`packages/provider-postgres`)
 * is the primary database everywhere.
 */

import { EventEmitter } from 'node:events';
import type {
  DatabaseHealthResult,
  Realtime,
  RealtimeEvent,
  ReconFlowProviderBundle,
  RunStore,
  Scheduler,
  ServerStore,
  WorkflowStore,
  WorkspaceSettingsRecord,
  WorkspaceSigningKeyRecord,
  WorkspaceStore,
} from '../core/providers';
import { ReconDatabase } from '../../src/server/db';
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
} from '../../src/shared/types';

export interface SqliteDevProviderOptions {
  dbPath?: string;
  existingDb?: ReconDatabase;
}

class InProcessRealtime implements Realtime {
  readonly engine = 'sqlite' as const;
  private readonly emitter = new EventEmitter();

  constructor() {
    this.emitter.setMaxListeners(200);
  }

  publish<T = unknown>(channel: string, type: string, payload: T): void {
    const evt: RealtimeEvent<T> = {
      channel,
      type,
      ts: new Date().toISOString(),
      payload,
    };
    this.emitter.emit(channel, evt);
  }

  subscribe<T = unknown>(channel: string, listener: (event: RealtimeEvent<T>) => void): () => void {
    this.emitter.on(channel, listener);
    return () => this.emitter.off(channel, listener);
  }
}

class InProcessScheduler implements Scheduler {
  readonly engine = 'sqlite' as const;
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

export function createSqliteDevProvider(options: SqliteDevProviderOptions = {}): ReconFlowProviderBundle {
  const database = options.existingDb ?? new ReconDatabase(options.dbPath ?? ':memory:');
  const signingKeys = new Map<string, WorkspaceSigningKeyRecord>();
  const serverCiphertexts = new Map<string, string>();
  const realtime = new InProcessRealtime();
  const scheduler = new InProcessScheduler();

  const workspaces: WorkspaceStore = {
    engine: 'sqlite',
    async workspaceExists(workspaceId) {
      return database.workspaceExists(workspaceId);
    },
    async getWorkspace(workspaceId): Promise<WorkspaceRecord | null> {
      if (!database.workspaceExists(workspaceId)) return null;
      return database.getWorkspace(workspaceId);
    },
    async createAnonymousWorkspace(input) {
      return database.createAnonymousWorkspace(input);
    },
    async getWorkspaceRecoveryHash(workspaceId) {
      return database.getWorkspaceRecoveryHash(workspaceId);
    },
    async countWorkspaceCreationsByIpLast24h(ip) {
      return database.countWorkspaceCreationsByIpLast24h(ip);
    },
    async getSettings(workspaceId): Promise<WorkspaceSettingsRecord> {
      const s = database.getSettings(workspaceId);
      return {
        transportMode: s.transportMode as WorkspaceSettingsRecord['transportMode'],
        rateLimits: s.rateLimits,
      };
    },
    async updateSettings(workspaceId, patch): Promise<WorkspaceSettingsRecord> {
      const updated = database.updateSettings(workspaceId, {
        transportMode: patch.transportMode === 'agent' ? 'ssh' : patch.transportMode,
        rateLimits: patch.rateLimits,
      });
      return {
        transportMode: (patch.transportMode ?? updated.transportMode) as WorkspaceSettingsRecord['transportMode'],
        rateLimits: updated.rateLimits,
      };
    },
    async getWorkspaceSigningKey(workspaceId) {
      const persisted = database.getWorkspaceSigningKey?.(workspaceId);
      if (persisted) return persisted;
      return signingKeys.get(workspaceId) ?? null;
    },
    async setWorkspaceSigningKey(workspaceId, key) {
      if (database.setWorkspaceSigningKey) {
        database.setWorkspaceSigningKey(workspaceId, key);
      }
      signingKeys.set(workspaceId, key);
    },
  };

  const workflows: WorkflowStore = {
    async listWorkflows(workspaceId, opts) {
      return database.listWorkflows(workspaceId, opts);
    },
    async getWorkflow(workspaceId, workflowId) {
      return database.getWorkflow(workspaceId, workflowId);
    },
    async saveDraft(workspaceId, workflow, opts) {
      return database.saveWorkflow(workspaceId, workflow, {
        expectedRevision: opts?.expectedRevision,
        clientTabId: opts?.tabId ?? undefined,
      });
    },
    async updateWorkflowSettings(workspaceId, workflowId, settings: WorkflowSettings, opts) {
      return database.updateWorkflowSettings(workspaceId, workflowId, settings, opts);
    },
    async deleteWorkflow(workspaceId, workflowId) {
      return database.deleteWorkflow(workspaceId, workflowId);
    },
    async listVersions(workspaceId, workflowId, limit = 50): Promise<WorkflowVersionRecord[]> {
      return database.listWorkflowVersions(workspaceId, workflowId).slice(0, limit);
    },
    async getVersion(workspaceId, workflowId, versionId) {
      return database.getWorkflowVersion(workspaceId, workflowId, versionId);
    },
    async createVersionSnapshot(input: {
      workspaceId: string;
      workflowId: string;
      snapshot: WorkflowGraph;
      hash: string;
      createdBy: WorkflowVersionCreator;
      label?: string | null;
    }): Promise<WorkflowVersionRecord> {
      const existing = database.listWorkflowVersions(input.workspaceId, input.workflowId);
      const dedup = existing.find((v) => v.hash === input.hash && input.createdBy === 'run');
      if (dedup) return dedup;
      const created = database.createManualCheckpoint(
        input.workspaceId,
        input.workflowId,
        input.label ?? undefined,
      );
      if (!created) {
        throw new Error(`Workflow ${input.workflowId} not found in workspace ${input.workspaceId}`);
      }
      return created;
    },
    async restoreVersion(workspaceId, workflowId, versionId) {
      const result = database.restoreWorkflowVersion(workspaceId, workflowId, versionId);
      if (!result) return null;
      return {
        workflow: result.workflow,
        safetyCheckpoint: result.safetyCheckpoint,
      };
    },
  };

  const runs: RunStore = {
    async listRuns(workspaceId, opts) {
      const all = database.listRuns(workspaceId, opts?.limit ?? 50);
      return opts?.workflowId ? all.filter((r) => r.workflowId === opts.workflowId) : all;
    },
    async getRun(workspaceId, runId) {
      return database.getRun(workspaceId, runId);
    },
    async saveRun(workspaceId, run: RunRecord) {
      database.saveRun({ ...run, workspaceId });
    },
    async createRunWithVersion(input) {
      const version = await workflows.createVersionSnapshot({
        workspaceId: input.workspaceId,
        workflowId: input.workflowId,
        snapshot: input.snapshot,
        hash: input.hash,
        createdBy: input.createdBy,
      });
      const linked: RunRecord = {
        ...input.run,
        workspaceId: input.workspaceId,
        workflowId: input.workflowId,
        versionId: version.id,
        versionNumber: version.number,
      };
      database.saveRun(linked);
      return { version, run: linked };
    },
    async listActivities(workspaceId, limit = 100) {
      return database.listActivities(workspaceId, limit);
    },
    async appendActivity(workspaceId, entry: ActivityEntry) {
      database.appendActivity({
        workspaceId,
        workflowId: entry.workflowId,
        runId: entry.runId,
        type: entry.type,
        message: entry.message,
      });
    },
    async listAuditLogs(workspaceId, limit = 100) {
      return database.listAuditLogs(workspaceId, limit);
    },
    async appendAuditLog(entry: Omit<AuditEntry, 'id' | 'createdAt'>) {
      database.appendAuditLog(entry);
    },
  };

  const servers: ServerStore = {
    async listServers(workspaceId) {
      return database.listServers(workspaceId);
    },
    async getServer(workspaceId, serverId) {
      return database.getServer(workspaceId, serverId);
    },
    async saveServer(workspaceId, server: ServerRecord, ciphertextEnvelope?: string | null) {
      const existing = database.getServer(workspaceId, server.id);
      if (ciphertextEnvelope) {
        serverCiphertexts.set(`${workspaceId}:${server.id}`, ciphertextEnvelope);
      }
      if (!existing) {
        return database.createServer(workspaceId, {
          name: server.name,
          host: server.host,
          port: server.port,
          username: server.username,
          authType: server.authType,
          secret: '',
          passphrase: '',
          providerConfigYaml: '',
          clientEncryptedSecrets: ciphertextEnvelope ?? server.clientEncryptedSecrets ?? undefined,
          credentialFingerprint: server.credentialFingerprint || 'agent-enrolled',
          jumpHost: server.jumpHost ?? '',
          tags: server.tags,
          maxConcurrency: server.maxConcurrency,
          idOverride: server.id,
        });
      }
      const updated = database.updateServer(workspaceId, server.id, {
        name: server.name,
        host: server.host,
        port: server.port,
        username: server.username,
        authType: server.authType,
        jumpHost: server.jumpHost,
        tags: server.tags,
        maxConcurrency: server.maxConcurrency,
        clientEncryptedSecrets: ciphertextEnvelope ?? server.clientEncryptedSecrets ?? undefined,
      });
      return updated ?? server;
    },
    async getServerCiphertext(workspaceId, serverId) {
      const mem = serverCiphertexts.get(`${workspaceId}:${serverId}`);
      if (mem) return mem;
      const srv = database.getServer(workspaceId, serverId);
      return srv?.clientEncryptedSecrets ?? null;
    },
    async deleteServer(workspaceId, serverId) {
      serverCiphertexts.delete(`${workspaceId}:${serverId}`);
      return database.deleteServer(workspaceId, serverId);
    },
  };

  return {
    engine: 'sqlite',
    workspaces,
    workflows,
    runs,
    servers,
    realtime,
    scheduler,
    async ping(): Promise<DatabaseHealthResult> {
      const start = Date.now();
      try {
        database.getRawDatabase().prepare('SELECT 1').get();
        return { ok: true, engine: 'sqlite', latencyMs: Date.now() - start };
      } catch (err) {
        return {
          ok: false,
          engine: 'sqlite',
          latencyMs: Date.now() - start,
          error: err instanceof Error ? err.message : 'SQLite ping failed',
        };
      }
    },
    async close() {
      scheduler.stop();
      if (!options.existingDb) {
        database.checkpointAndClose();
      }
    },
  };
}

export const createSelfHostProvider = createSqliteDevProvider;
