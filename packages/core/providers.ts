/**
 * ReconFlow Core — Storage, Realtime, and Scheduler Provider Interfaces.
 *
 * All application persistence and real-time orchestration depend on these
 * contracts. PostgreSQL is the primary database everywhere; an optional
 * SQLite dev adapter remains available for zero-config local development.
 */

import type {
  ActivityEntry,
  AuditEntry,
  RateLimitDefaults,
  RunRecord,
  ServerRecord,
  WorkflowGraph,
  WorkflowSettings,
  WorkflowVersionCreator,
  WorkflowVersionRecord,
  WorkspaceRecord,
} from '../../src/shared/types';

export type DatabaseEngine = 'postgresql' | 'sqlite';

export interface DatabaseHealthResult {
  ok: boolean;
  engine: DatabaseEngine;
  latencyMs: number;
  error?: string;
}

export interface WorkspaceSigningKeyRecord {
  publicKeyPem: string;
  fingerprint: string;
  encryptedPrivateKey: string;
  updatedAt: string;
}

export interface WorkspaceSettingsRecord {
  transportMode: 'agent' | 'ssh' | 'mock';
  rateLimits: RateLimitDefaults;
}

export interface WorkspaceStore {
  readonly engine: DatabaseEngine;
  workspaceExists(workspaceId: string): Promise<boolean>;
  getWorkspace(workspaceId: string): Promise<WorkspaceRecord | null>;
  createAnonymousWorkspace(input: {
    workspaceId: string;
    name?: string;
    recoveryKeyHash: string;
    ip: string;
  }): Promise<WorkspaceRecord>;
  getWorkspaceRecoveryHash(workspaceId: string): Promise<string | null>;
  countWorkspaceCreationsByIpLast24h(ip: string): Promise<number>;
  getSettings(workspaceId: string): Promise<WorkspaceSettingsRecord>;
  updateSettings(workspaceId: string, patch: Partial<WorkspaceSettingsRecord>): Promise<WorkspaceSettingsRecord>;
  getWorkspaceSigningKey(workspaceId: string): Promise<WorkspaceSigningKeyRecord | null>;
  setWorkspaceSigningKey(workspaceId: string, key: WorkspaceSigningKeyRecord): Promise<void>;
}

export interface WorkflowStore {
  listWorkflows(workspaceId: string, opts?: { includeArchived?: boolean }): Promise<WorkflowGraph[]>;
  getWorkflow(workspaceId: string, workflowId: string): Promise<WorkflowGraph | null>;
  saveDraft(
    workspaceId: string,
    workflow: WorkflowGraph,
    opts?: { expectedRevision?: number; tabId?: string | null },
  ): Promise<WorkflowGraph>;
  updateWorkflowSettings(
    workspaceId: string,
    workflowId: string,
    settings: WorkflowSettings,
    opts?: { applyDefaultServerToNodes?: boolean },
  ): Promise<WorkflowGraph | null>;
  deleteWorkflow(workspaceId: string, workflowId: string): Promise<boolean>;
  listVersions(workspaceId: string, workflowId: string, limit?: number): Promise<WorkflowVersionRecord[]>;
  getVersion(workspaceId: string, workflowId: string, versionId: string): Promise<WorkflowVersionRecord | null>;
  createVersionSnapshot(input: {
    workspaceId: string;
    workflowId: string;
    snapshot: WorkflowGraph;
    hash: string;
    createdBy: WorkflowVersionCreator;
    label?: string | null;
  }): Promise<WorkflowVersionRecord>;
  restoreVersion(
    workspaceId: string,
    workflowId: string,
    versionId: string,
  ): Promise<{ workflow: WorkflowGraph; safetyCheckpoint: WorkflowVersionRecord | null } | null>;
}

export interface RunStore {
  listRuns(workspaceId: string, opts?: { workflowId?: string; limit?: number }): Promise<RunRecord[]>;
  getRun(workspaceId: string, runId: string): Promise<RunRecord | null>;
  saveRun(workspaceId: string, run: RunRecord): Promise<void>;
  createRunWithVersion(input: {
    workspaceId: string;
    workflowId: string;
    snapshot: WorkflowGraph;
    hash: string;
    createdBy: WorkflowVersionCreator;
    run: RunRecord;
  }): Promise<{ version: WorkflowVersionRecord; run: RunRecord }>;
  listActivities(workspaceId: string, limit?: number): Promise<ActivityEntry[]>;
  appendActivity(workspaceId: string, entry: ActivityEntry): Promise<void>;
  listAuditLogs(workspaceId: string, limit?: number): Promise<AuditEntry[]>;
  appendAuditLog(entry: Omit<AuditEntry, 'id' | 'createdAt'>): Promise<void>;
}

export interface ServerStore {
  listServers(workspaceId: string): Promise<ServerRecord[]>;
  getServer(workspaceId: string, serverId: string): Promise<ServerRecord | null>;
  saveServer(
    workspaceId: string,
    server: ServerRecord,
    ciphertextEnvelope?: string | null,
  ): Promise<ServerRecord>;
  getServerCiphertext(workspaceId: string, serverId: string): Promise<string | null>;
  deleteServer(workspaceId: string, serverId: string): Promise<boolean>;
}

export interface RealtimeEvent<T = unknown> {
  channel: string;
  type: string;
  ts: string;
  payload: T;
  instanceId?: string;
}

export interface Realtime {
  readonly engine: DatabaseEngine;
  publish<T = unknown>(channel: string, type: string, payload: T): void;
  subscribe<T = unknown>(channel: string, listener: (event: RealtimeEvent<T>) => void): () => void;
  close?(): Promise<void>;
}

export interface ScheduledTaskTrigger {
  workspaceId: string;
  workflowId: string;
  cron: string;
  scheduledAtIso: string;
}

export interface Scheduler {
  readonly engine: DatabaseEngine;
  start(onTick: (now: Date) => Promise<void> | void, intervalMs?: number): void;
  stop(): void;
  isRunning(): boolean;
}

export interface ReconFlowProviderBundle {
  readonly engine: DatabaseEngine;
  workspaces: WorkspaceStore;
  workflows: WorkflowStore;
  runs: RunStore;
  servers: ServerStore;
  realtime: Realtime;
  scheduler: Scheduler;
  ping(): Promise<DatabaseHealthResult>;
  close(): Promise<void>;
}
