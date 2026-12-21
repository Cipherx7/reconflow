import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { getDownstreamSubgraph, validateAndPlanDag } from '../shared/dag';
import { runJsInNodeSandbox } from './jsSandboxNode';
import { getNodeManifest, getNodePlugin } from '../shared/nodes';
import { parseTargetList } from '../shared/nodes/inputNodes';
import { formatItemsExport } from '../shared/nodes/outputNodes';
import { applyFilterConfig, applyMergeAndDedupe, applySortAndLimit } from '../shared/nodes/transformNodes';
import { NoActionableTargetsError, redactSecrets, renderCommandPreview } from '../shared/safeCommand';
import { maskSecretsInLogLine } from '../../packages/nodes/secretMask';
import { extractValidDomains } from '../../packages/nodes/commandBuilder';
import { effectiveRisk as computeNodeEffectiveRisk } from '../../packages/nodes/risk';
import { ScopeEngine } from '../shared/scope';
import { getEffectiveNextCronDate } from '../shared/cron';
import { getGeneratedRecipe, sortToolsByDependencyOrder } from '../shared/generatedRecipes';
import { isVersionBelowMin } from '../shared/semver';
import { validateToolboxTargets } from '../shared/toolboxGuard';
import {
  computeDiffCounts,
  computeItemCounts,
  computeMovingAverageEta,
  computeWeightedRunProgress,
  deriveWorkflowStatus,
  parseToolProgressSignal,
  type ProgressSample,
} from '../shared/progress';
import type {
  ActivityEntry,
  ActivityType,
  DiffSummary,
  LogEntry,
  NodeRunResult,
  ReconItem,
  RunRecord,
  RunTrigger,
  ScopeConfig,
  ServerHealthSummary,
  WorkflowGraph,
  WorkflowSummary,
  WorkspaceDashboardSummary,
  WorkspaceRecord,
} from '../shared/types';
import { validateSafeWebhookUrl } from './crypto';
import { db, DEFAULT_USER_EMAIL, DEFAULT_USER_ID, normalizeWorkflowGraph, type StoredServerSecrets } from './db';
import { ensureToolInstalled } from './onboarding';
import {
  createTransport,
  SshDisconnectError,
  type DetachedLaunchInfo,
  type ExecutionTransport,
} from './transport';
import {
  canonicalJson,
  SignedAgentJobSchema,
  type AgentJobPayload,
  type AllowlistedTool,
  type SignedAgentJob,
} from '../../packages/core/agentProtocol';
import type { Realtime } from '../../packages/core/providers';
import { sanitizeToolsRecord } from '../shared/toolVersion';
import { agentRelay, verifyEcdsaP256Signature, type AgentRelayHub } from './agentRelay';
import { mapToolBinaryToAllowlisted } from './agentTransport';

export interface RunSignRequestEvent {
  requestId: string;
  runId: string;
  nodeId: string;
  nodeLabel: string;
  serverId: string;
  serverName: string;
  payload: AgentJobPayload;
}

export interface RunStreamEvent {
  type: 'snapshot' | 'log' | 'node_update' | 'run_status' | 'sign_request';
  runId: string;
  payload: unknown;
}

export interface WorkspaceStreamEvent {
  type: 'workspace_snapshot' | 'workflow_update' | 'activity' | 'servers_health' | 'sign_request';
  workspaceId: string;
  payload: unknown;
}

export interface WorkspaceSnapshotPayload {
  workspace: WorkspaceRecord;
  summary: WorkspaceDashboardSummary;
  workflows: WorkflowSummary[];
  serversHealth: ServerHealthSummary[];
  activities: ActivityEntry[];
}

interface PendingSignRequest {
  request: RunSignRequestEvent;
  resolve: (job: SignedAgentJob) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface ActiveRunControl {
  abortController: AbortController;
  paused: boolean;
  resumeResolvers: Array<() => void>;
  transport: ExecutionTransport;
  workspaceId: string;
  detachedHandles: Map<string, { serverId: string; handle: DetachedLaunchInfo }>;
  ephemeralServerSecrets?: Record<string, StoredServerSecrets>;
  pendingSignRequests: Map<string, PendingSignRequest>;
}

const runBus = new EventEmitter();
runBus.setMaxListeners(100);
const workspaceBus = new EventEmitter();
workspaceBus.setMaxListeners(100);
const activeRuns = new Map<string, ActiveRunControl>();
const liveRunCache = new Map<string, RunRecord>();
let externalRealtime: Realtime | null = null;

/**
 * Attaches a PostgreSQL LISTEN/NOTIFY Realtime hub so SSE subscribers on
 * multiple server replicas receive live workspace and run progress updates.
 */
export function attachRealtimeHub(hub: Realtime | null): void {
  externalRealtime = hub;
}

// ---- Global Cross-Workflow Per-Server Concurrency Queue ----
class ServerConcurrencyPool {
  private active = new Map<string, number>();
  private queues = new Map<string, Array<{ onPositionChange?: (pos: number) => void; resolve: () => void }>>();

  getStats(serverId: string): { runningJobs: number; queuedJobs: number } {
    return {
      runningJobs: this.active.get(serverId) ?? 0,
      queuedJobs: this.queues.get(serverId)?.length ?? 0,
    };
  }

  async acquire(
    serverId: string,
    maxConcurrency: number,
    onPositionChange?: (pos: number) => void,
    signal?: AbortSignal,
  ): Promise<() => void> {
    const cap = Math.max(1, maxConcurrency);
    const cur = this.active.get(serverId) ?? 0;
    if (cur < cap) {
      this.active.set(serverId, cur + 1);
      onPositionChange?.(0);
      return () => this.release(serverId);
    }

    let queue = this.queues.get(serverId);
    if (!queue) {
      queue = [];
      this.queues.set(serverId, queue);
    }

    await new Promise<void>((resolve, reject) => {
      if (signal?.aborted) {
        reject(new Error('Aborted while queued'));
        return;
      }
      const entry = { onPositionChange, resolve };
      queue!.push(entry);
      this.notifyPositions(serverId);

      const onAbort = () => {
        const idx = queue!.indexOf(entry);
        if (idx >= 0) {
          queue!.splice(idx, 1);
          this.notifyPositions(serverId);
        }
        reject(new Error('Aborted while queued'));
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      const origResolve = entry.resolve;
      entry.resolve = () => {
        signal?.removeEventListener('abort', onAbort);
        origResolve();
      };
    });

    this.active.set(serverId, (this.active.get(serverId) ?? 0) + 1);
    onPositionChange?.(0);
    return () => this.release(serverId);
  }

  private release(serverId: string): void {
    const cur = this.active.get(serverId) ?? 0;
    this.active.set(serverId, Math.max(0, cur - 1));
    const queue = this.queues.get(serverId);
    if (queue && queue.length > 0) {
      const next = queue.shift()!;
      this.notifyPositions(serverId);
      next.resolve();
    }
  }

  private notifyPositions(serverId: string): void {
    const queue = this.queues.get(serverId);
    if (!queue) return;
    queue.forEach((entry, idx) => entry.onPositionChange?.(idx + 1));
  }
}

export const globalServerPool = new ServerConcurrencyPool();

// ---- Workspace Summaries & Live Bus ----
export function buildServersHealth(workspaceId: string): ServerHealthSummary[] {
  const servers = db.listServers(workspaceId);
  return servers.map((s) => {
    const q = globalServerPool.getStats(s.id);
    const loadLabel =
      q.queuedJobs > 0
        ? `${q.runningJobs} jobs · ${q.queuedJobs} queued`
        : `${q.runningJobs} ${q.runningJobs === 1 ? 'job' : 'jobs'}`;
    return {
      serverId: s.id,
      name: s.name,
      host: s.host,
      status: s.status,
      runningJobs: q.runningJobs,
      queuedJobs: q.queuedJobs,
      maxConcurrency: s.maxConcurrency,
      latencyMs: s.latencyMs,
      loadLabel,
    };
  });
}

function getLatestRunForWorkflowLiveFirst(workspaceId: string, workflowId: string): RunRecord | null {
  let liveMatch: RunRecord | null = null;
  for (const r of liveRunCache.values()) {
    if (r.workspaceId === workspaceId && r.workflowId === workflowId) {
      if (!liveMatch || r.startedAt > liveMatch.startedAt) {
        liveMatch = r;
      }
    }
  }
  if (liveMatch) return liveMatch;
  return db.getLatestRunForWorkflow(workspaceId, workflowId);
}

export function buildWorkflowSummary(workspaceId: string, wf: WorkflowGraph): WorkflowSummary {
  const normalized = normalizeWorkflowGraph(wf, workspaceId);
  const latest = getLatestRunForWorkflowLiveFirst(workspaceId, normalized.id);
  const servers = db.listServers(workspaceId);
  const serverMap = new Map(servers.map((s) => [s.id, s]));

  const boundMap = new Map<string, { id: string; name: string }>();
  for (const node of normalized.nodes) {
    if (node.data.serverId) {
      const srv = serverMap.get(node.data.serverId);
      boundMap.set(node.data.serverId, { id: node.data.serverId, name: srv?.name ?? node.data.serverId });
    }
  }

  const schedule = normalized.settings?.schedule ?? 'manual';
  const nextDate =
    schedule !== 'manual'
      ? getEffectiveNextCronDate(schedule, new Date(), normalized.settings?.skipNextScheduledAt)
      : null;
  const displayStatus = deriveWorkflowStatus(normalized, latest);

  let latestRunSummary: WorkflowSummary['latestRun'] = null;
  if (latest) {
    const weighted = computeWeightedRunProgress(latest.nodeResults);
    const counts = latest.counts ?? computeItemCounts(latest.mergedItems);
    const failedNode = Object.values(latest.nodeResults).find((n) => n.status === 'failed');
    latestRunSummary = {
      id: latest.id,
      versionId: latest.versionId ?? null,
      versionNumber: latest.versionNumber ?? null,
      status: latest.status,
      trigger: latest.trigger ?? 'manual',
      startedAt: latest.startedAt,
      finishedAt: latest.finishedAt,
      durationMs: latest.durationMs,
      progress: latest.status === 'done' ? 100 : (latest.progress ?? weighted.progress),
      hasIndeterminateActiveNode: latest.hasIndeterminateActiveNode ?? weighted.hasIndeterminateActiveNode,
      etaSec: latest.etaSec ?? null,
      nodesDone: latest.nodesDone ?? weighted.nodesDone,
      nodesTotal: latest.nodesTotal ?? weighted.nodesTotal,
      currentNodeLabel: latest.currentNodeLabel ?? weighted.currentNodeLabel,
      failedNodeId: latest.failedNodeId ?? failedNode?.nodeId ?? null,
      failedNodeLabel: latest.failedNodeLabel ?? failedNode?.nodeLabel ?? null,
      failedReason: latest.failedReason ?? failedNode?.error ?? null,
      counts,
      diffCounts: latest.diffCounts ?? (latest.diff ? computeDiffCounts(latest.diff) : null),
      totalDroppedOutOfScope: latest.totalDroppedOutOfScope,
    };
  }

  const pinnedVersionId = normalized.settings?.schedulePinnedVersionId ?? null;
  const pinnedVer = pinnedVersionId ? db.getWorkflowVersion(workspaceId, normalized.id, pinnedVersionId) : null;
  const latestVersionNumber = db.getLatestVersionNumber(workspaceId, normalized.id);

  return {
    id: normalized.id,
    workspaceId,
    name: normalized.name,
    description: normalized.description,
    targetLabel: normalized.targetLabel ?? 'unassigned target',
    displayStatus,
    authorized: Boolean(normalized.scope.authorized && normalized.settings?.authorizedAckAt),
    schedule,
    schedulePinnedVersionId: pinnedVer ? pinnedVer.id : null,
    schedulePinnedVersionNumber: pinnedVer ? pinnedVer.number : null,
    latestVersionNumber,
    nextScheduledAt: nextDate ? nextDate.toISOString() : null,
    boundServers: Array.from(boundMap.values()),
    nodeCount: normalized.nodes.length,
    createdAt: normalized.createdAt ?? normalized.updatedAt,
    updatedAt: normalized.updatedAt,
    archivedAt: normalized.archivedAt ?? null,
    latestRun: latestRunSummary,
  };
}

export function buildWorkspaceSnapshot(workspaceId: string, includeArchived = false): WorkspaceSnapshotPayload {
  const workspace = db.getWorkspace(workspaceId);
  const workflows = db.listWorkflows(workspaceId, { includeArchived });
  const workflowSummaries = workflows.map((wf) => buildWorkflowSummary(workspaceId, wf));
  const serversHealth = buildServersHealth(workspaceId);
  const activities = db.listActivities(workspaceId, 35);

  const recentRuns = db.listRuns(workspaceId, 200);
  const cutoff24h = Date.now() - 24 * 60 * 60 * 1000;
  let runningNow = 0;
  let queuedNow = 0;
  let completed24h = 0;
  let failed24h = 0;
  let newFindings24h = 0;

  // Deduplicate active live runs against DB rows
  const seenRunIds = new Set<string>();
  const allRuns: RunRecord[] = [];
  for (const r of liveRunCache.values()) {
    if (r.workspaceId === workspaceId) {
      seenRunIds.add(r.id);
      allRuns.push(r);
    }
  }
  for (const r of recentRuns) {
    if (!seenRunIds.has(r.id)) {
      allRuns.push(r);
    }
  }

  for (const r of allRuns) {
    const startedMs = new Date(r.startedAt).getTime();
    if (r.status === 'running' || r.status === 'paused') runningNow++;
    if (r.status === 'queued') queuedNow++;
    if (startedMs >= cutoff24h) {
      if (r.status === 'done') {
        completed24h++;
        const fCount = r.diffCounts ? r.diffCounts.findings : (r.counts?.findings ?? 0);
        newFindings24h += fCount;
      } else if (r.status === 'failed') {
        failed24h++;
      }
    }
  }

  // Also include queued remote nodes across servers
  for (const sh of serversHealth) {
    queuedNow += sh.queuedJobs;
  }

  const summary: WorkspaceDashboardSummary = {
    runningNow,
    queuedNow,
    completed24h,
    failed24h,
    newFindings24h,
    serversOnline: serversHealth.filter((s) => s.status === 'online').length,
    serversTotal: serversHealth.length,
  };

  return {
    workspace,
    summary,
    workflows: workflowSummaries,
    serversHealth,
    activities,
  };
}

export function subscribeWorkspace(
  workspaceId: string,
  listener: (evt: WorkspaceStreamEvent) => void,
): () => void {
  const channel = `ws:${workspaceId}`;
  workspaceBus.on(channel, listener);
  const unsubRemote = externalRealtime
    ? externalRealtime.subscribe<WorkspaceStreamEvent>(channel, (evt) => {
        if (evt.payload) listener(evt.payload);
      })
    : null;
  listener({
    type: 'workspace_snapshot',
    workspaceId,
    payload: buildWorkspaceSnapshot(workspaceId),
  });
  return () => {
    workspaceBus.off(channel, listener);
    unsubRemote?.();
  };
}

function broadcastWorkspaceEvent(evt: WorkspaceStreamEvent): void {
  const channel = `ws:${evt.workspaceId}`;
  if (externalRealtime) {
    externalRealtime.publish(channel, evt.type, evt);
  } else {
    workspaceBus.emit(channel, evt);
  }
}

export function emitWorkspaceSnapshot(workspaceId: string): void {
  broadcastWorkspaceEvent({
    type: 'workspace_snapshot',
    workspaceId,
    payload: buildWorkspaceSnapshot(workspaceId),
  });
}

export function emitWorkspaceWorkflowUpdate(workspaceId: string, workflowId: string): void {
  const wf = db.getWorkflow(workspaceId, workflowId);
  if (!wf) {
    emitWorkspaceSnapshot(workspaceId);
    return;
  }
  const summary = buildWorkflowSummary(workspaceId, wf);
  broadcastWorkspaceEvent({
    type: 'workflow_update',
    workspaceId,
    payload: {
      workflow: summary,
      summary: buildWorkspaceSnapshot(workspaceId).summary,
      serversHealth: buildServersHealth(workspaceId),
    },
  });
}

export function emitWorkspaceServersHealth(workspaceId: string): void {
  broadcastWorkspaceEvent({
    type: 'servers_health',
    workspaceId,
    payload: buildServersHealth(workspaceId),
  });
}

export function recordWorkspaceActivity(entry: Omit<ActivityEntry, 'id' | 'createdAt'>): ActivityEntry {
  const saved = db.appendActivity(entry);
  broadcastWorkspaceEvent({
    type: 'activity',
    workspaceId: entry.workspaceId,
    payload: saved,
  });
  return saved;
}

// ---- Per-Run SSE Subscriptions & Browser Signing Bridge ----
export function getPendingSignRequests(runId: string): RunSignRequestEvent[] {
  const ctrl = activeRuns.get(runId);
  if (!ctrl) return [];
  return Array.from(ctrl.pendingSignRequests.values()).map((p) => p.request);
}

export function getWorkspacePendingSignRequests(workspaceId: string): RunSignRequestEvent[] {
  const out: RunSignRequestEvent[] = [];
  for (const ctrl of activeRuns.values()) {
    if (ctrl.workspaceId !== workspaceId) continue;
    for (const p of ctrl.pendingSignRequests.values()) {
      out.push(p.request);
    }
  }
  return out;
}

export function submitSignedRunJob(
  workspaceId: string,
  runId: string,
  requestId: string,
  rawSignedJob: unknown,
): { ok: true } | { ok: false; status: number; error: string } {
  const ctrl = activeRuns.get(runId);
  if (!ctrl || ctrl.workspaceId !== workspaceId) {
    return { ok: false, status: 404, error: 'Active workflow run not found.' };
  }
  const pending = ctrl.pendingSignRequests.get(requestId);
  if (!pending) {
    return { ok: false, status: 404, error: 'Sign request expired or already fulfilled.' };
  }
  const parsed = SignedAgentJobSchema.safeParse(rawSignedJob);
  if (!parsed.success) {
    return { ok: false, status: 400, error: parsed.error.issues[0]?.message ?? 'Invalid signed job payload.' };
  }
  const signedJob = parsed.data;
  if (canonicalJson(signedJob.payload) !== canonicalJson(pending.request.payload)) {
    return { ok: false, status: 400, error: 'Signed job payload does not match the requested workflow node job.' };
  }
  const wsKey = db.getWorkspaceSigningKey(workspaceId);
  if (wsKey) {
    const sigOk = verifyEcdsaP256Signature(
      wsKey.publicKeyPem,
      canonicalJson(signedJob.payload),
      signedJob.signature,
    );
    if (!sigOk) {
      return { ok: false, status: 400, error: 'Browser ECDSA P-256 job signature verification failed.' };
    }
  }

  clearTimeout(pending.timer);
  ctrl.pendingSignRequests.delete(requestId);
  pending.resolve(signedJob);
  return { ok: true };
}

export function subscribeRun(runId: string, listener: (evt: RunStreamEvent) => void): () => void {
  const channel = `run:${runId}`;
  runBus.on(channel, listener);
  const unsubRemote = externalRealtime
    ? externalRealtime.subscribe<RunStreamEvent>(channel, (evt) => {
        if (evt.payload) listener(evt.payload);
      })
    : null;
  const current = liveRunCache.get(runId);
  if (current) {
    listener({ type: 'snapshot', runId, payload: current });
  }
  for (const req of getPendingSignRequests(runId)) {
    listener({ type: 'sign_request', runId, payload: req });
  }
  return () => {
    runBus.off(channel, listener);
    unsubRemote?.();
  };
}

function emitEvent(runId: string, type: RunStreamEvent['type'], payload: unknown): void {
  const evt: RunStreamEvent = { type, runId, payload };
  if (externalRealtime) {
    externalRealtime.publish(`run:${runId}`, type, evt);
  } else {
    runBus.emit(`run:${runId}`, evt);
  }
}

export function pauseRun(runId: string): boolean {
  const ctrl = activeRuns.get(runId);
  if (!ctrl) return false;
  ctrl.paused = true;
  const run = liveRunCache.get(runId);
  if (run && run.status === 'running') {
    run.status = 'paused';
    db.saveRun(run);
    emitEvent(runId, 'run_status', { status: 'paused' });
    emitWorkspaceWorkflowUpdate(run.workspaceId, run.workflowId);
  }
  return true;
}

export function resumeRun(runId: string): boolean {
  const ctrl = activeRuns.get(runId);
  if (!ctrl) return false;
  ctrl.paused = false;
  while (ctrl.resumeResolvers.length > 0) {
    ctrl.resumeResolvers.shift()?.();
  }
  const run = liveRunCache.get(runId);
  if (run && run.status === 'paused') {
    run.status = 'running';
    db.saveRun(run);
    emitEvent(runId, 'run_status', { status: 'running' });
    emitWorkspaceWorkflowUpdate(run.workspaceId, run.workflowId);
  }
  return true;
}

export function stopRun(runId: string, options?: { force?: boolean; workspaceId?: string }): boolean {
  const force = Boolean(options?.force);
  const ctrl = activeRuns.get(runId);

  if (!ctrl) {
    // Handle orphaned/persisted active runs (e.g. after server restart)
    if (!options?.workspaceId) return false;
    const persisted = db.getRun(options.workspaceId, runId);
    if (!persisted) return false;
    if (persisted.status !== 'running' && persisted.status !== 'queued' && persisted.status !== 'paused') {
      return false;
    }
    const nowIso = new Date().toISOString();
    persisted.status = 'stopped';
    persisted.finishedAt = nowIso;
    persisted.durationMs = Date.now() - new Date(persisted.startedAt).getTime();
    for (const nr of Object.values(persisted.nodeResults)) {
      if (nr.status === 'running' || nr.status === 'queued' || nr.status === 'installing' || nr.status === 'reconnecting') {
        nr.status = 'stopped';
        nr.finishedAt = nowIso;
        if (force && !nr.error) {
          nr.error = 'Force-stopped by operator';
        }
      }
    }
    db.saveRun(persisted);
    liveRunCache.delete(runId);
    emitEvent(runId, 'run_status', { status: 'stopped' });
    recordWorkspaceActivity({
      workspaceId: persisted.workspaceId,
      workflowId: persisted.workflowId,
      workflowName: persisted.workflowName,
      runId: persisted.id,
      type: 'run_stopped',
      message: `${force ? 'Force-stopped' : 'Stopped'} run ${persisted.id} on ${persisted.workflowName}`,
    });
    emitWorkspaceWorkflowUpdate(persisted.workspaceId, persisted.workflowId);
    return true;
  }

  ctrl.paused = false;
  while (ctrl.resumeResolvers.length > 0) {
    ctrl.resumeResolvers.shift()?.();
  }
  for (const pending of ctrl.pendingSignRequests.values()) {
    clearTimeout(pending.timer);
    pending.reject(new Error('Run stopped while waiting for browser job signature.'));
  }
  ctrl.pendingSignRequests.clear();
  ctrl.abortController.abort();

  // Terminate any detached remote process groups (SIGKILL immediately on force, SIGTERM -> SIGKILL otherwise)
  for (const { serverId, handle } of ctrl.detachedHandles.values()) {
    const server = db.getServer(ctrl.workspaceId, serverId);
    const secrets =
      ctrl.ephemeralServerSecrets?.[serverId] ??
      (server ? db.getServerDecryptedSecrets(ctrl.workspaceId, serverId) : null);
    if (server && secrets) {
      void ctrl.transport.stopRemoteProcessGroup(server, secrets, handle.remotePid, { force }).catch(() => undefined);
    }
  }

  const run = liveRunCache.get(runId);
  if (run) {
    const nowIso = new Date().toISOString();
    run.status = 'stopped';
    run.finishedAt = nowIso;
    run.durationMs = Date.now() - new Date(run.startedAt).getTime();
    if (force) {
      for (const nr of Object.values(run.nodeResults)) {
        if (nr.status === 'running' || nr.status === 'queued' || nr.status === 'installing' || nr.status === 'reconnecting') {
          nr.status = 'stopped';
          nr.finishedAt = nowIso;
        }
      }
    }
    db.saveRun(run);
    emitEvent(runId, 'run_status', { status: 'stopped' });
    recordWorkspaceActivity({
      workspaceId: run.workspaceId,
      workflowId: run.workflowId,
      workflowName: run.workflowName,
      runId: run.id,
      type: 'run_stopped',
      message: `${force ? 'Force-stopped' : 'Stopped'} run ${run.id} on ${run.workflowName}`,
    });
    emitWorkspaceWorkflowUpdate(run.workspaceId, run.workflowId);
  }
  return true;
}

export function stopActiveRunsForWorkflow(workspaceId: string, workflowId: string, force = true): number {
  let stopped = 0;
  for (const [runId, run] of liveRunCache.entries()) {
    if (
      run.workspaceId === workspaceId &&
      run.workflowId === workflowId &&
      (run.status === 'running' || run.status === 'queued' || run.status === 'paused')
    ) {
      if (stopRun(runId, { force, workspaceId })) stopped++;
    }
  }
  const latest = db.getLatestRunForWorkflow(workspaceId, workflowId);
  if (
    latest &&
    (latest.status === 'running' || latest.status === 'queued' || latest.status === 'paused')
  ) {
    if (stopRun(latest.id, { force, workspaceId })) stopped++;
  }
  return stopped;
}

async function waitIfPaused(ctrl: ActiveRunControl): Promise<void> {
  if (!ctrl.paused) return;
  await new Promise<void>((resolve) => {
    ctrl.resumeResolvers.push(resolve);
  });
}

class LineStream implements AsyncIterable<string> {
  private buffer: string[] = [];
  private waiters: Array<(r: IteratorResult<string>) => void> = [];
  private closed = false;

  push(line: string): void {
    if (this.closed) return;
    const waiter = this.waiters.shift();
    if (waiter) {
      waiter({ value: line, done: false });
    } else {
      this.buffer.push(line);
    }
  }

  end(): void {
    if (this.closed) return;
    this.closed = true;
    while (this.waiters.length > 0) {
      this.waiters.shift()?.({ value: undefined as unknown as string, done: true });
    }
  }

  [Symbol.asyncIterator](): AsyncIterator<string> {
    return {
      next: () => {
        if (this.buffer.length > 0) {
          return Promise.resolve({ value: this.buffer.shift()!, done: false });
        }
        if (this.closed) {
          return Promise.resolve({ value: undefined as unknown as string, done: true });
        }
        return new Promise((resolve) => {
          this.waiters.push(resolve);
        });
      },
    };
  }
}

export function computeDiffAgainstPrevious(currentItems: ReconItem[], previousRun: RunRecord | null): DiffSummary {
  if (!previousRun) {
    return {
      previousRunId: null,
      added: currentItems,
      removed: [],
      unchangedCount: 0,
    };
  }
  const prevMap = new Map(previousRun.mergedItems.map((i) => [i.key, i]));
  const curMap = new Map(currentItems.map((i) => [i.key, i]));
  const added: ReconItem[] = [];
  const removed: ReconItem[] = [];
  let unchangedCount = 0;

  for (const [k, item] of curMap.entries()) {
    if (prevMap.has(k)) unchangedCount++;
    else added.push(item);
  }
  for (const [k, item] of prevMap.entries()) {
    if (!curMap.has(k)) removed.push(item);
  }

  return {
    previousRunId: previousRun.id,
    added,
    removed,
    unchangedCount,
  };
}

export interface StartRunOptions {
  workspaceId: string;
  userId: string;
  userEmail: string;
  graph: WorkflowGraph;
  pinnedVersionId?: string | null;
  transport?: ExecutionTransport;
  mode?: 'all' | 'from_node' | 'single_node';
  targetNodeId?: string;
  pinnedInput?: ReconItem[];
  carryOverNodeResults?: Record<string, NodeRunResult>;
  trigger?: RunTrigger;
  triggerSourceId?: string | null;
  triggerPayloadTargets?: string[];
  waitForCompletion?: boolean;
  fastReconnectBackoff?: boolean;
  ephemeralServerSecrets?: Record<string, StoredServerSecrets>;
  ephemeralApiKeys?: Record<string, string>;
  passiveOnly?: boolean;
  agentRelayHub?: AgentRelayHub;
  signRequestTimeoutMs?: number;
}

export async function startWorkflowRun(options: StartRunOptions): Promise<RunRecord> {
  const {
    workspaceId,
    userId,
    userEmail,
    pinnedVersionId,
    mode = 'all',
    targetNodeId,
    pinnedInput,
    carryOverNodeResults,
    trigger = 'manual',
    triggerSourceId = null,
    triggerPayloadTargets = [],
    fastReconnectBackoff = false,
    ephemeralServerSecrets,
    ephemeralApiKeys,
    passiveOnly,
    agentRelayHub = agentRelay,
    signRequestTimeoutMs = 30_000,
  } = options;

  // If pinnedVersionId is supplied (e.g. scheduled run pinned to vN), resolve that immutable snapshot
  let resolvedPinnedVersion = pinnedVersionId
    ? db.getWorkflowVersion(workspaceId, options.graph.id, pinnedVersionId)
    : null;
  if (pinnedVersionId && !resolvedPinnedVersion) {
    throw new Error(`Pinned version "${pinnedVersionId}" no longer exists. Update the workflow schedule pin.`);
  }

  const graphSource = resolvedPinnedVersion?.snapshot
    ? {
        ...structuredClone(resolvedPinnedVersion.snapshot),
        id: options.graph.id,
        workspaceId,
        name: options.graph.name,
        // Preserve current authorization acknowledgement from workflow settings when running a pinned version
        scope: {
          ...resolvedPinnedVersion.snapshot.scope,
          authorized: Boolean(options.graph.scope.authorized || resolvedPinnedVersion.snapshot.scope.authorized),
          authorizedAt: options.graph.scope.authorizedAt ?? resolvedPinnedVersion.snapshot.scope.authorizedAt,
          authorizedBy: options.graph.scope.authorizedBy ?? resolvedPinnedVersion.snapshot.scope.authorizedBy,
        },
        settings: resolvedPinnedVersion.snapshot.settings
          ? {
              ...resolvedPinnedVersion.snapshot.settings,
              authorizedAckAt:
                options.graph.settings?.authorizedAckAt ?? resolvedPinnedVersion.snapshot.settings.authorizedAckAt,
              authorizedAckBy:
                options.graph.settings?.authorizedAckBy ?? resolvedPinnedVersion.snapshot.settings.authorizedAckBy,
            }
          : options.graph.settings,
      }
    : options.graph;

  const graph = normalizeWorkflowGraph(graphSource, workspaceId);

  // ---- VALIDATION MUST PASS BEFORE ANY VERSION IS CREATED ----
  if (!graph.scope.authorized || !graph.settings?.authorizedAckAt) {
    throw new Error(
      'Authorization acknowledgement is required before running this workflow. Tick "I am authorised to test these targets" in Workflow Settings.',
    );
  }

  const servers = db.listServers(workspaceId);
  const serverMap = new Map(servers.map((s) => [s.id, s]));
  const serverIds = new Set(servers.map((s) => s.id));

  let targetNodeIds: Set<string> | undefined;
  if (mode === 'single_node' && targetNodeId) {
    targetNodeIds = new Set([targetNodeId]);
  } else if (mode === 'from_node' && targetNodeId) {
    targetNodeIds = getDownstreamSubgraph(graph.edges, targetNodeId);
  }

  const resolveNodeServerId = (node: { data: { serverId: string | null } }): string | null =>
    node.data.serverId || graph.settings?.defaultServerId || null;

  const plan = validateAndPlanDag(graph, { serverIds, targetNodeIds });
  if (!plan.valid) {
    const first = plan.errors[0]!;
    throw new Error(`${first.message} ${first.fixHint}`);
  }

  // ---- VALIDATION PASSED: CREATE OR REUSE IMMUTABLE VERSION ----
  const runVersion = resolvedPinnedVersion ?? db.ensureVersionForRun(workspaceId, graph);
  const executionSnapshot = structuredClone(runVersion.snapshot ?? graph);

  const wsSettings = db.getSettings(workspaceId);
  const transport = options.transport ?? createTransport(wsSettings.transportMode);

  const runId = `run-${crypto.randomUUID().slice(0, 8)}`;
  const startedAt = new Date().toISOString();

  const nodeResults: Record<string, NodeRunResult> = {};
  const nodeOutputs = new Map<string, ReconItem[]>();

  for (const node of graph.nodes) {
    const plugin = getNodePlugin(node.data.type);
    const boundServerId = plugin?.requiresServer ? resolveNodeServerId(node) : node.data.serverId;
    const srv = boundServerId ? serverMap.get(boundServerId) : null;
    const isIncluded = !targetNodeIds || targetNodeIds.has(node.id);
    const carried = !isIncluded && carryOverNodeResults?.[node.id]?.status === 'done' ? carryOverNodeResults[node.id] : null;

    if (carried) {
      nodeResults[node.id] = structuredClone(carried);
      nodeOutputs.set(node.id, structuredClone(carried.items));
    } else {
      nodeResults[node.id] = {
        nodeId: node.id,
        nodeType: node.data.type,
        nodeLabel: node.data.label,
        serverId: boundServerId,
        serverName: srv?.name ?? null,
        status: isIncluded ? 'queued' : 'skipped',
        progress: 0,
        progressNote: null,
        queuePosition: null,
        exitCode: null,
        remotePid: null,
        remoteLogPath: null,
        commandPreview: null,
        startedAt: null,
        finishedAt: null,
        durationMs: null,
        itemCount: 0,
        droppedOutOfScope: 0,
        malformedLines: 0,
        error: null,
        fixHint: null,
        items: [],
        logs: [],
      };
    }
  }

  const usesAgentServer =
    transport.mode !== 'mock' &&
    graph.nodes.some((n) => {
      if (targetNodeIds && !targetNodeIds.has(n.id)) return false;
      const plugin = getNodePlugin(n.data.type);
      if (!plugin?.requiresServer) return false;
      const effSrvId = resolveNodeServerId(n);
      const srv = effSrvId ? serverMap.get(effSrvId) : null;
      return srv?.connectionType === 'agent';
    });

  const initialWeighted = computeWeightedRunProgress(nodeResults);
  const run: RunRecord = {
    id: runId,
    workspaceId,
    workflowId: graph.id,
    workflowName: graph.name,
    versionId: runVersion.id,
    versionNumber: runVersion.number,
    status: 'running',
    trigger,
    triggerSourceId,
    transportMode: usesAgentServer ? 'agent' : transport.mode,
    startedAt,
    finishedAt: null,
    durationMs: null,
    graphSnapshot: executionSnapshot,
    settingsSnapshot: structuredClone(graph.settings!),
    progress: initialWeighted.progress,
    hasIndeterminateActiveNode: false,
    etaSec: null,
    nodesDone: initialWeighted.nodesDone,
    nodesTotal: initialWeighted.nodesTotal,
    currentNodeLabel: null,
    failedNodeId: null,
    failedNodeLabel: null,
    failedReason: null,
    failureReason: null,
    counts: { subdomains: 0, urls: 0, findings: 0, emails: 0 },
    diffCounts: null,
    nodeResults,
    mergedItems: [],
    diff: null,
    totalDroppedOutOfScope: 0,
  };

  // ---- PREFLIGHT: Verify every bound server is reachable/online before starting nodes ----
  // Failing early prevents cascading 0.00s "failed" nodes with empty commands when a server is offline.
  if (transport.mode !== 'mock' || usesAgentServer) {
    const checkedServerIds = new Set<string>();
    let preflightFailure: { reason: string; serverName?: string; nodeId: string; nodeLabel: string } | null = null;

    for (const layer of plan.layers) {
      if (preflightFailure) break;
      for (const nid of layer) {
        const node = graph.nodes.find((n) => n.id === nid);
        if (!node) continue;
        const plugin = getNodePlugin(node.data.type);
        if (!plugin?.requiresServer) continue;

        const effSrvId = resolveNodeServerId(node);
        const srv = effSrvId ? serverMap.get(effSrvId) : null;
        if (!srv) {
          preflightFailure = {
            nodeId: node.id,
            nodeLabel: node.data.label,
            reason: `Bound server for node "${node.data.label}" no longer exists. Bind an online server in the Editor.`,
          };
          break;
        }

        if (srv.connectionType === 'agent') {
          if (srv.agentRevokedAt) {
            preflightFailure = {
              nodeId: node.id,
              nodeLabel: node.data.label,
              serverName: srv.name,
              reason: `Server "${srv.name}" has been revoked. Rotate its key or re-enroll the agent in Servers.`,
            };
            break;
          }
          if (!agentRelayHub.isAgentConnected(srv.id)) {
            preflightFailure = {
              nodeId: node.id,
              nodeLabel: node.data.label,
              serverName: srv.name,
              reason: `Server "${srv.name}" is offline. Reconnect the agent or choose another server.`,
            };
            break;
          }
          if (!checkedServerIds.has(srv.id)) {
            const wsKey = db.getWorkspaceSigningKey(workspaceId);
            if (!wsKey) {
              preflightFailure = {
                nodeId: node.id,
                nodeLabel: node.data.label,
                serverName: srv.name,
                reason: `Workspace trust key is not initialized. Open Servers and initialize the trust key before running on "${srv.name}".`,
              };
              break;
            }
          }
        } else {
          if (srv.status === 'offline') {
            preflightFailure = {
              nodeId: node.id,
              nodeLabel: node.data.label,
              serverName: srv.name,
              reason: `Server "${srv.name}" is offline. Verify SSH connectivity in Servers or choose another server.`,
            };
            break;
          }
          if (!checkedServerIds.has(srv.id)) {
            const unlocked = ephemeralServerSecrets?.[srv.id] ?? db.getServerDecryptedSecrets(workspaceId, srv.id);
            if (!unlocked) {
              preflightFailure = {
                nodeId: node.id,
                nodeLabel: node.data.label,
                serverName: srv.name,
                reason: `Credentials for server "${srv.name}" could not be unlocked. Load your workspace recovery key in this browser or update credentials in Servers.`,
              };
              break;
            }
          }
        }
        checkedServerIds.add(srv.id);
      }
    }

    // Consolidated tool/version & Kali toolbox target-guard preflight across all servers
    if (!preflightFailure) {
      const missingOrOldByServer = new Map<
        string,
        { serverName: string; missing: Set<string>; outdated: Set<string>; firstNodeId: string; firstNodeLabel: string }
      >();
      let usesToolbox = false;
      let toolboxAllowsInternal = false;

      for (const layer of plan.layers) {
        for (const nid of layer) {
          const node = graph.nodes.find((n) => n.id === nid);
          if (!node) continue;
          const plugin = getNodePlugin(node.data.type);
          const manifest = getNodeManifest(node.data.type);
          if (!plugin?.requiresServer) continue;
          const effSrvId = resolveNodeServerId(node);
          const srv = effSrvId ? serverMap.get(effSrvId) : null;
          if (!srv) continue;
          if (srv.isBuiltinToolbox) {
            usesToolbox = true;
            if (srv.toolboxAllowInternalTargets) toolboxAllowsInternal = true;
          }
          if (!manifest?.binary) continue;
          const toolState = srv.tools?.[manifest.binary];
          const recipe = getGeneratedRecipe(manifest.binary);
          const isReconOnlyAgent = srv.connectionType === 'agent' && srv.agentMode === 'recon-only';
          const isExplicitlyMissing = Boolean(
            !isReconOnlyAgent && toolState && toolState.installed === false,
          );
          const isOutdated = Boolean(
            toolState?.installed === true &&
              recipe?.minVersion &&
              isVersionBelowMin(toolState.version, recipe.minVersion),
          );
          if (isExplicitlyMissing || isOutdated) {
            let entry = missingOrOldByServer.get(srv.id);
            if (!entry) {
              entry = {
                serverName: srv.name,
                missing: new Set<string>(),
                outdated: new Set<string>(),
                firstNodeId: node.id,
                firstNodeLabel: node.data.label,
              };
              missingOrOldByServer.set(srv.id, entry);
            }
            if (isExplicitlyMissing) entry.missing.add(manifest.binary);
            if (isOutdated) entry.outdated.add(`${manifest.binary} (${toolState?.version} < ${recipe?.minVersion})`);
          }
        }
      }

      if (usesToolbox && !toolboxAllowsInternal) {
        const candidateTargets: string[] = [...(graph.scope?.inScope ?? [])];
        for (const n of graph.nodes) {
          if (n.data.type === 'target' && typeof n.data.config?.targets === 'string') {
            candidateTargets.push(...parseTargetList(n.data.config.targets, n.id).map((item) => item.value));
          }
        }
        const guard = validateToolboxTargets(candidateTargets, false);
        if (!guard.ok) {
          const targetNode = graph.nodes.find((n) => n.data.type === 'target') ?? graph.nodes[0];
          preflightFailure = {
            nodeId: targetNode?.id ?? 'workflow',
            nodeLabel: targetNode?.data.label ?? 'Workflow',
            reason: guard.reason,
          };
        }
      }

      if (!preflightFailure && missingOrOldByServer.size > 0) {
        const parts: string[] = [];
        let firstEntry: { firstNodeId: string; firstNodeLabel: string; serverName: string } | null = null;
        for (const info of missingOrOldByServer.values()) {
          if (!firstEntry) firstEntry = info;
          const segments: string[] = [];
          if (info.missing.size > 0) {
            segments.push(`missing: ${sortToolsByDependencyOrder(Array.from(info.missing)).join(', ')}`);
          }
          if (info.outdated.size > 0) {
            segments.push(`outdated: ${Array.from(info.outdated).join(', ')}`);
          }
          parts.push(`${info.serverName} (${segments.join('; ')})`);
        }
        preflightFailure = {
          nodeId: firstEntry!.firstNodeId,
          nodeLabel: firstEntry!.firstNodeLabel,
          serverName: firstEntry!.serverName,
          reason: `Preflight tool check failed — ${parts.join(' | ')}. Install or update them in the Issues panel or Servers before running.`,
        };
      }
    }

    if (preflightFailure) {
      const finishedAt = new Date().toISOString();
      for (const nr of Object.values(nodeResults)) {
        if (nr.status === 'queued') {
          nr.status = 'skipped';
          nr.durationMs = null;
          nr.skippedReason = preflightFailure.reason;
        }
      }
      const failedNodeResult = nodeResults[preflightFailure.nodeId];
      if (failedNodeResult) {
        failedNodeResult.error = preflightFailure.reason;
        failedNodeResult.logs.push({
          id: `log-preflight-${crypto.randomUUID().slice(0, 8)}`,
          ts: finishedAt,
          nodeId: preflightFailure.nodeId,
          level: 'err',
          message: `Preflight check failed: ${preflightFailure.reason}`,
        });
      }
      run.status = 'failed';
      run.failureReason = preflightFailure.reason;
      run.failedReason = preflightFailure.reason;
      run.failedNodeId = preflightFailure.nodeId;
      run.failedNodeLabel = preflightFailure.nodeLabel;
      run.finishedAt = finishedAt;
      run.durationMs = Math.max(0, Date.parse(finishedAt) - Date.parse(startedAt));
      run.progress = 0;
      db.saveRun(run);
      liveRunCache.set(runId, run);
      recordWorkspaceActivity({
        workspaceId,
        workflowId: graph.id,
        workflowName: graph.name,
        runId,
        type: 'run_failed',
        message: `${graph.name} failed preflight: ${preflightFailure.reason}`,
      });
      emitWorkspaceWorkflowUpdate(workspaceId, graph.id);
      emitEvent(runId, 'run_status', run);
      return run;
    }
  }

  db.saveRun(run);
  liveRunCache.set(runId, run);

  const ctrl: ActiveRunControl = {
    abortController: new AbortController(),
    paused: false,
    resumeResolvers: [],
    transport,
    workspaceId,
    detachedHandles: new Map(),
    ephemeralServerSecrets,
    pendingSignRequests: new Map(),
  };
  activeRuns.set(runId, ctrl);

  const requestBrowserSignedJob = (
    nodeId: string,
    nodeLabel: string,
    serverId: string,
    serverName: string,
    payload: AgentJobPayload,
  ): Promise<SignedAgentJob> => {
    const requestId = `sreq-${crypto.randomUUID().slice(0, 12)}`;
    const reqEvent: RunSignRequestEvent = {
      requestId,
      runId,
      nodeId,
      nodeLabel,
      serverId,
      serverName,
      payload,
    };
    return new Promise<SignedAgentJob>((resolve, reject) => {
      if (ctrl.abortController.signal.aborted) {
        reject(new Error('Run was stopped before signing job.'));
        return;
      }
      const timer = setTimeout(() => {
        ctrl.pendingSignRequests.delete(requestId);
        reject(
          new Error(
            `Timed out waiting for your browser to sign the "${payload.tool ?? payload.type}" job for agent "${serverName}". Keep the ReconFlow tab open while running workflows on agent servers.`,
          ),
        );
      }, signRequestTimeoutMs);
      ctrl.pendingSignRequests.set(requestId, {
        request: reqEvent,
        resolve,
        reject,
        timer,
      });
      emitEvent(runId, 'sign_request', reqEvent);
      broadcastWorkspaceEvent({
        type: 'sign_request',
        workspaceId,
        payload: reqEvent,
      });
    });
  };

  recordWorkspaceActivity({
    workspaceId,
    workflowId: graph.id,
    workflowName: graph.name,
    runId,
    type: trigger === 'schedule' ? 'schedule_triggered' : 'run_started',
    message:
      trigger === 'schedule'
        ? `Scheduled run started for ${graph.name}`
        : mode === 'from_node' && targetNodeId
          ? `Retrying ${graph.name} from ${nodeResults[targetNodeId]?.nodeLabel ?? targetNodeId}`
          : `Started recon run for ${graph.name}`,
  });
  emitWorkspaceWorkflowUpdate(workspaceId, graph.id);

  const progressSamples: ProgressSample[] = [{ tsMs: Date.now(), progress: run.progress ?? 0 }];
  let lastWorkspacePushMs = 0;

  const refreshRunMetrics = (forceBroadcast = false) => {
    const weighted = computeWeightedRunProgress(nodeResults);
    run.progress = weighted.progress;
    run.hasIndeterminateActiveNode = weighted.hasIndeterminateActiveNode;
    run.nodesDone = weighted.nodesDone;
    run.nodesTotal = weighted.nodesTotal;
    run.currentNodeLabel = weighted.currentNodeLabel;

    const nowMs = Date.now();
    const lastSample = progressSamples[progressSamples.length - 1];
    if (!lastSample || Math.abs(lastSample.progress - weighted.progress) >= 0.5 || nowMs - lastSample.tsMs >= 1000) {
      progressSamples.push({ tsMs: nowMs, progress: weighted.progress });
      if (progressSamples.length > 24) progressSamples.shift();
    }
    run.etaSec = weighted.hasIndeterminateActiveNode ? null : computeMovingAverageEta(progressSamples, weighted.progress);

    // Live item counts across completed + running nodes
    const allItems: ReconItem[] = [];
    for (const nr of Object.values(nodeResults)) {
      allItems.push(...nr.items);
    }
    const merged = applyMergeAndDedupe(allItems, { dedupeBy: 'key', trackSources: true });
    run.counts = computeItemCounts(merged);

    if (forceBroadcast || nowMs - lastWorkspacePushMs >= 250) {
      lastWorkspacePushMs = nowMs;
      emitWorkspaceWorkflowUpdate(workspaceId, graph.id);
    }
  };

  const effectivePassiveOnly = Boolean(passiveOnly ?? graph.settings?.passiveOnly);

  const pushLog = (nodeId: string, level: LogEntry['level'], message: string) => {
    const nodeType = nodeResults[nodeId]?.nodeType;
    const scrubbed = nodeType === 'secretfinder' ? maskSecretsInLogLine(message) : message;
    const extraRedactions = ephemeralApiKeys ? Object.values(ephemeralApiKeys).filter(Boolean) : [];
    const entry: LogEntry = {
      id: `log-${crypto.randomUUID().slice(0, 8)}`,
      ts: new Date().toISOString(),
      nodeId,
      level,
      message: redactSecrets(scrubbed, extraRedactions),
    };
    nodeResults[nodeId]?.logs.push(entry);
    emitEvent(runId, 'log', entry);
  };

  const emitNode = (nodeId: string, forceWorkspace = false) => {
    const nr = nodeResults[nodeId];
    if (!nr) return;
    refreshRunMetrics(forceWorkspace);
    emitEvent(runId, 'node_update', {
      nodeId: nr.nodeId,
      status: nr.status,
      progress: nr.progress,
      progressNote: nr.progressNote,
      queuePosition: nr.queuePosition,
      exitCode: nr.exitCode,
      remotePid: nr.remotePid,
      remoteLogPath: nr.remoteLogPath,
      commandPreview: nr.commandPreview,
      startedAt: nr.startedAt,
      finishedAt: nr.finishedAt,
      durationMs: nr.durationMs,
      itemCount: nr.itemCount,
      droppedOutOfScope: nr.droppedOutOfScope,
      malformedLines: nr.malformedLines ?? 0,
      error: nr.error,
      fixHint: nr.fixHint,
      runProgress: run.progress,
      runEtaSec: run.etaSec,
      runCounts: run.counts,
    });
  };

  const scopeEngine = new ScopeEngine(graph.scope);
  const logScopeDrops = (
    nodeId: string,
    serverId: string | null,
    serverName: string | null,
    dropped: Array<{ item: ReconItem; reason: string; matchedRule?: string }>,
    prefix: string,
  ) => {
    for (const d of dropped) {
      const ruleText = d.matchedRule ? ` [rule: ${d.matchedRule}]` : '';
      pushLog(nodeId, 'scope', `${prefix} "${d.item.value}": ${d.reason}${ruleText}`);
      db.appendAuditLog({
        workspaceId,
        userId,
        userEmail,
        runId,
        nodeId,
        serverId,
        serverName,
        action: 'scope.drop',
        commandRedacted: `dropped ${d.item.value} (${d.reason}${ruleText})`,
      });
    }
  };

  const nodeMap = new Map(graph.nodes.map((n) => [n.id, n]));
  const previousRun = db.getLatestCompletedRunForWorkflow(workspaceId, graph.id, runId);

  // Enforce workflow-level run timeout
  const runTimeoutMs = Math.max(1, graph.settings?.runTimeoutMin ?? 240) * 60_000;
  const runTimeoutTimer = setTimeout(() => {
    if (activeRuns.has(runId)) {
      stopRun(runId);
    }
  }, runTimeoutMs);

  const executePromise = (async () => {
    try {
      for (const layer of plan.layers) {
        if (ctrl.abortController.signal.aborted) break;
        await waitIfPaused(ctrl);
        if (ctrl.abortController.signal.aborted) break;

        await Promise.all(
          layer.map(async (nodeId) => {
            const node = nodeMap.get(nodeId)!;
            const plugin = getNodePlugin(node.data.type)!;
            const nr = nodeResults[nodeId]!;
            const t0 = Date.now();
            nr.startedAt = new Date().toISOString();
            nr.status = 'running';
            nr.progress = null;
            emitNode(nodeId, true);

            const upstreamEdges = graph.edges.filter((e) => e.target === nodeId);
            let incoming: ReconItem[] = [];
            for (const edge of upstreamEdges) {
              const out = nodeOutputs.get(edge.source);
              if (out) incoming = incoming.concat(out);
            }
            if (incoming.length === 0 && nodeId === targetNodeId && pinnedInput && pinnedInput.length > 0) {
              incoming = pinnedInput;
              pushLog(nodeId, 'sys', `Using ${pinnedInput.length} pinned/upstream input item(s).`);
            }

            const manifest = getNodeManifest(node.data.type);
            nr.inputCount = incoming.length;

            // Global Passive-Only Run Mode (Part G + Part 14 dynamic risk):
            // Never skip 'none' or 'passive' nodes; skip active-light / third-party nodes (including passive tools upgraded by active options).
            const riskEval = manifest ? computeNodeEffectiveRisk(manifest, node.data.config) : null;
            const nodeEffRisk = riskEval?.level ?? plugin.riskClass ?? 'none';
            if (effectivePassiveOnly && nodeEffRisk !== 'passive' && nodeEffRisk !== 'none') {
              nr.status = 'skipped';
              nr.skippedReason = `Skipped by Passive-Only run mode (${riskEval?.reasons.join('; ') || nodeEffRisk}).`;
              nr.finishedAt = new Date().toISOString();
              nr.durationMs = 0;
              nodeOutputs.set(nodeId, []);
              pushLog(nodeId, 'sys', nr.skippedReason);
              emitNode(nodeId, true);
              return;
            }

            // Required API Key check (Part B5): skip cleanly with clear reason when a required provider key is absent
            const missingRequiredKey = (manifest?.requiredApiKeys ?? []).find(
              (k) => k.required && !(ephemeralApiKeys?.[k.id] || process.env[k.envVar]),
            );
            if (missingRequiredKey && transport.mode !== 'mock') {
              nr.status = 'skipped';
              nr.skippedReason = `Missing required API key: ${missingRequiredKey.label} (${missingRequiredKey.envVar}). Add it in Settings -> API Keys.`;
              nr.finishedAt = new Date().toISOString();
              nr.durationMs = 0;
              nodeOutputs.set(nodeId, []);
              pushLog(nodeId, 'sys', nr.skippedReason);
              emitNode(nodeId, true);
              return;
            }

            try {
              const cfg = plugin.configSchema.parse(node.data.config);
              let produced: ReconItem[] = [];

              if (plugin.isTrigger || node.data.type.startsWith('trigger_')) {
                const triggerEvent: ReconItem = {
                  key: `trigger:${runId}:${node.id}`,
                  kind: 'trigger',
                  value: `${trigger}${triggerSourceId ? ` (${triggerSourceId})` : ''}`,
                  source: node.data.label,
                  sources: [node.data.label],
                  firstSeen: startedAt,
                  metadata: {
                    triggerType: trigger,
                    triggerSourceId: triggerSourceId ?? undefined,
                    payloadTargets: triggerPayloadTargets,
                  },
                };
                produced = [triggerEvent];
                pushLog(
                  nodeId,
                  'ok',
                  `Triggered via ${trigger}${triggerSourceId ? ` (${triggerSourceId})` : ''}${triggerPayloadTargets.length > 0 ? ` with ${triggerPayloadTargets.length} candidate target(s)` : ''}.`,
                );
              } else if (node.data.type === 'target') {
                const targetSource = String(cfg.targetSource ?? 'fixed');
                const incomingTriggerTargets: string[] = [];
                for (const inc of incoming) {
                  if (inc.kind === 'trigger' && Array.isArray(inc.metadata?.payloadTargets)) {
                    for (const t of inc.metadata.payloadTargets) {
                      if (typeof t === 'string' && t.trim()) incomingTriggerTargets.push(t.trim());
                    }
                  }
                }
                if (incomingTriggerTargets.length === 0 && triggerPayloadTargets.length > 0) {
                  incomingTriggerTargets.push(...triggerPayloadTargets);
                }

                const combinedLines: string[] = [];
                if (targetSource === 'fixed' || targetSource === 'both') {
                  combinedLines.push(String(cfg.targets ?? ''));
                }
                if (targetSource === 'trigger' || targetSource === 'both') {
                  combinedLines.push(...incomingTriggerTargets);
                }

                const rawTargets = parseTargetList(
                  combinedLines.join('\n'),
                  node.data.label,
                  Boolean(cfg.deduplicate),
                );
                const scoped = scopeEngine.filterItems(rawTargets);
                produced = scoped.kept;
                nr.droppedOutOfScope += scoped.dropped.length;
                run.totalDroppedOutOfScope += scoped.dropped.length;
                logScopeDrops(nodeId, null, null, scoped.dropped, 'Dropped out-of-scope target');
                pushLog(nodeId, 'ok', `Validated ${produced.length} target(s) (${targetSource}): ${produced.map((i) => i.value).join(', ')}`);
              } else if (node.data.type === 'scope_guard') {
                const extraOut = String(cfg.extraOutOfScope ?? '')
                  .split(',')
                  .map((s) => s.trim())
                  .filter(Boolean);
                const effectiveScope: ScopeConfig = {
                  ...graph.scope,
                  outOfScope: [...graph.scope.outOfScope, ...extraOut],
                };
                const guardEngine = new ScopeEngine(effectiveScope);
                const scoped = guardEngine.filterItems(incoming);
                produced = scoped.kept;
                nr.droppedOutOfScope += scoped.dropped.length;
                run.totalDroppedOutOfScope += scoped.dropped.length;
                if (cfg.logDropped) {
                  logScopeDrops(nodeId, null, null, scoped.dropped, 'Scope guard dropped');
                }
                pushLog(nodeId, 'ok', `Scope guard passed ${produced.length} item(s), dropped ${scoped.dropped.length}.`);
              } else if (node.data.type === 'merge') {
                produced = applyMergeAndDedupe(incoming, cfg as Parameters<typeof applyMergeAndDedupe>[1]);
                pushLog(
                  nodeId,
                  'ok',
                  `Merged ${incoming.length} items -> ${produced.length} unique (${incoming.length - produced.length} duplicates collapsed).`,
                );
              } else if (node.data.type === 'filter') {
                produced = applyFilterConfig(incoming, cfg as Parameters<typeof applyFilterConfig>[1]);
                pushLog(
                  nodeId,
                  'ok',
                  `Filter kept ${produced.length} of ${incoming.length} items (${incoming.length - produced.length} filtered out).`,
                );
              } else if (node.data.type === 'sort_limit') {
                produced = applySortAndLimit(incoming, cfg as Parameters<typeof applySortAndLimit>[1]);
                pushLog(nodeId, 'ok', `Sorted/limited ${incoming.length} -> ${produced.length} items.`);
              } else if (node.data.type === 'javascript') {
                const outputsByLabel: Record<string, ReconItem[]> = {};
                for (const [id, items] of nodeOutputs.entries()) {
                  const lbl = nodeMap.get(id)?.data.label ?? id;
                  outputsByLabel[lbl] = items;
                }
                const res = await runJsInNodeSandbox(String(cfg.code), {
                  items: incoming,
                  nodeOutputs: outputsByLabel,
                  timeoutMs: Number(cfg.timeoutMs ?? 5000),
                });
                for (const l of res.logs) pushLog(nodeId, 'stdout', l);
                const scoped = scopeEngine.filterItems(res.items);
                produced = scoped.kept;
                nr.droppedOutOfScope += scoped.dropped.length;
                run.totalDroppedOutOfScope += scoped.dropped.length;
                logScopeDrops(nodeId, null, null, scoped.dropped, 'Dropped out-of-scope JS output');
                pushLog(nodeId, 'ok', `JavaScript sandbox returned ${produced.length} item(s) in ${res.durationMs}ms.`);
              } else if (node.data.type === 'export') {
                produced = incoming;
                const format = String(cfg.format) as 'json' | 'csv' | 'txt' | 'markdown' | 'attack_surface_map';
                const filename = String(cfg.filename || 'attack-surface-map');
                const ext = format === 'markdown' || format === 'attack_surface_map' ? 'md' : format;
                const rendered = formatItemsExport(
                  incoming,
                  format,
                  graph.name,
                  typeof cfg.itemTypeFilter === 'string' ? cfg.itemTypeFilter : undefined,
                );
                pushLog(nodeId, 'ok', `Generated ${filename}.${ext} (${incoming.length} items, ${rendered.length} bytes).`);
              } else if (plugin.executionKind === 'builtin-http' && plugin.parseOutput) {
                const scopedIn = scopeEngine.filterItems(incoming);
                nr.droppedOutOfScope += scopedIn.dropped.length;
                run.totalDroppedOutOfScope += scopedIn.dropped.length;
                logScopeDrops(nodeId, null, null, scopedIn.dropped, `Blocked out-of-scope input before ${plugin.label}`);

                if (scopedIn.kept.length === 0) {
                  pushLog(nodeId, 'sys', `No in-scope domains arrived for ${plugin.label}; skipping.`);
                  produced = [];
                } else {
                  const domains = extractValidDomains(scopedIn.kept, plugin.label);
                  const collected: ReconItem[] = [];
                  for (const domain of domains.slice(0, 10)) {
                    let bodyText = '';
                    if (transport.mode === 'mock') {
                      bodyText =
                        node.data.type === 'crtsh'
                          ? JSON.stringify([{ name_value: `portal.${domain}\napi.${domain}`, issuer_name: "Let's Encrypt" }])
                          : JSON.stringify({ domain, subdomains: ['vpn', 'dev'] });
                    } else if (node.data.type === 'crtsh') {
                      const q = encodeURIComponent(`%.${domain}`);
                      const url = `https://crt.sh/?q=${q}&output=json${cfg.excludeExpired ? '&exclude=expired' : ''}`;
                      nr.commandPreview = `HTTPS GET https://crt.sh/?q=%25.${domain}&output=json`;
                      const resp = await fetch(url, { signal: AbortSignal.timeout(Number(cfg.timeoutSec ?? 30) * 1000) });
                      if (!resp.ok) throw new Error(`crt.sh returned HTTP ${resp.status}`);
                      bodyText = await resp.text();
                    } else if (node.data.type === 'shodan_subdomains') {
                      const shodanKey = ephemeralApiKeys?.shodan_api_key || process.env.SHODAN_API_KEY || '';
                      nr.commandPreview = `HTTPS GET https://api.shodan.io/dns/domain/${domain}?key=[REDACTED]`;
                      const url = `https://api.shodan.io/dns/domain/${encodeURIComponent(domain)}?key=${encodeURIComponent(shodanKey)}${cfg.includeHistory ? '&history=true' : ''}`;
                      const resp = await fetch(url, { signal: AbortSignal.timeout(30_000) });
                      if (!resp.ok) throw new Error(`Shodan DNS API returned HTTP ${resp.status}`);
                      bodyText = await resp.text();
                    }
                    async function* singleChunk() {
                      yield bodyText;
                    }
                    for await (const item of plugin.parseOutput(singleChunk(), node.data.label, {
                      onMalformedLine: () => {
                        nr.malformedLines = (nr.malformedLines ?? 0) + 1;
                      },
                    })) {
                      collected.push(item);
                    }
                  }
                  const scopedOut = scopeEngine.filterItems(collected);
                  produced = scopedOut.kept;
                  nr.droppedOutOfScope += scopedOut.dropped.length;
                  run.totalDroppedOutOfScope += scopedOut.dropped.length;
                  logScopeDrops(nodeId, null, null, scopedOut.dropped, `Dropped out-of-scope hit from ${plugin.label}`);
                  nr.toolVersion = 'built-in HTTPS';
                  pushLog(nodeId, 'ok', `${plugin.label} returned ${produced.length} in-scope item(s).`);
                }
              } else if (node.data.type === 'save_workspace') {
                const diff = computeDiffAgainstPrevious(incoming, previousRun);
                run.diff = diff;
                run.diffCounts = computeDiffCounts(diff);
                produced = diff.added;
                pushLog(
                  nodeId,
                  'ok',
                  `Saved snapshot "${String(cfg.label)}": ${diff.added.length} new, ${diff.removed.length} removed, ${diff.unchangedCount} unchanged since ${previousRun ? previousRun.id : 'initial baseline'}.`,
                );
              } else if (node.data.type === 'webhook') {
                const diff = computeDiffAgainstPrevious(incoming, previousRun);
                const toNotify = cfg.onlyNewFindings ? diff.added : incoming;
                const endpoint = String(cfg.endpointUrl || '').trim();
                if (!endpoint) {
                  pushLog(
                    nodeId,
                    'sys',
                    `[${String(cfg.channel)}] Preview dry-run: ${toNotify.length} item(s) queued for notification (set an HTTPS webhook URL to deliver live).`,
                  );
                } else {
                  const safeUrl = validateSafeWebhookUrl(endpoint);
                  if (transport.mode === 'mock') {
                    pushLog(nodeId, 'ok', `[${String(cfg.channel)}] Mock delivery to ${safeUrl.hostname}: ${toNotify.length} item(s).`);
                  } else {
                    const resp = await fetch(safeUrl.toString(), {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({
                        text: `ReconFlow "${graph.name}": ${toNotify.length} new item(s) discovered.`,
                        items: toNotify.slice(0, 25).map((i) => i.value),
                      }),
                    });
                    if (!resp.ok) {
                      throw new Error(`Webhook responded with HTTP ${resp.status}`);
                    }
                    pushLog(nodeId, 'ok', `[${String(cfg.channel)}] Delivered ${toNotify.length} item(s) to ${safeUrl.hostname}.`);
                  }
                }
                produced = toNotify;
              } else if (plugin.requiresServer && plugin.buildCommand && plugin.parseOutput && plugin.tool) {
                const resolvedServerId = resolveNodeServerId(node);
                const server = resolvedServerId ? db.getServer(workspaceId, resolvedServerId) : null;
                if (!server) {
                  throw new Error(`Bound server not found for node "${node.data.label}".`);
                }

                const isAgentServer = server.connectionType === 'agent' && transport.mode !== 'mock';
                let secrets: StoredServerSecrets | null = null;
                if (isAgentServer) {
                  if (server.agentRevokedAt) {
                    throw new Error(`Agent server "${server.name}" has been revoked. Rotate key or re-enroll in Servers.`);
                  }
                  if (!agentRelayHub.isAgentConnected(server.id)) {
                    throw new Error(
                      `Agent "${server.name}" is currently offline. Start reconflow-agent on the host and verify it shows online in Servers.`,
                    );
                  }
                } else {
                  secrets =
                    ephemeralServerSecrets?.[server.id] ?? db.getServerDecryptedSecrets(workspaceId, server.id);
                  if (!secrets) {
                    throw new Error(
                      `Credentials for server "${server.name}" could not be unlocked. Ensure your workspace recovery key is loaded in this browser or update credentials in Servers.`,
                    );
                  }
                }

                // Mandatory pre-flight scope enforcement
                const scopedIn = scopeEngine.filterItems(incoming);
                nr.droppedOutOfScope += scopedIn.dropped.length;
                run.totalDroppedOutOfScope += scopedIn.dropped.length;
                logScopeDrops(nodeId, server.id, server.name, scopedIn.dropped, `Blocked out-of-scope input before ${plugin.label}`);

                if (scopedIn.kept.length === 0) {
                  pushLog(nodeId, 'sys', `No allowed inputs arrived for ${plugin.label}; skipping remote execution.`);
                  produced = [];
                } else {
                  let safeCmd: ReturnType<NonNullable<typeof plugin.buildCommand>> | null = null;
                  const cachedToolMeta = server.tools[plugin.tool.binary];
                  nr.toolVersion = cachedToolMeta?.version ?? null;
                  try {
                    safeCmd = plugin.buildCommand(cfg, scopedIn.kept, {
                      // Agent isolates each job in its own working directory and rejects `~/` paths
                      runDir: isAgentServer ? undefined : `~/reconflow/runs/${runId}`,
                      providerConfigPath:
                        !isAgentServer && server.hasProviderConfig ? '~/reconflow/configs/providers.yaml' : undefined,
                      supportedFlags:
                        cachedToolMeta?.supportedFlags && cachedToolMeta.supportedFlags.length > 0
                          ? new Set(cachedToolMeta.supportedFlags)
                          : undefined,
                      detectedVersion: cachedToolMeta?.version ?? null,
                      apiKeys: ephemeralApiKeys,
                    });
                  } catch (buildErr) {
                    if (buildErr instanceof NoActionableTargetsError) {
                      pushLog(
                        nodeId,
                        'sys',
                        `${buildErr.message} Skipping remote execution so no out-of-scope host is scanned.`,
                      );
                      produced = [];
                    } else {
                      throw buildErr;
                    }
                  }

                  // Hard defense-in-depth scope check on command stdin targets before execution
                  if (safeCmd && safeCmd.stdinLines && safeCmd.stdinLines.length > 0) {
                    const allowedStdin: string[] = [];
                    for (const line of safeCmd.stdinLines) {
                      const check = scopeEngine.check(line);
                      if (check.allowed) {
                        allowedStdin.push(line);
                      } else {
                        nr.droppedOutOfScope += 1;
                        run.totalDroppedOutOfScope += 1;
                        pushLog(nodeId, 'scope', `Blocked out-of-scope target "${line}" before ${plugin.label}: ${check.reason}`);
                      }
                    }
                    if (allowedStdin.length === 0) {
                      pushLog(nodeId, 'sys', `All candidate targets for ${plugin.label} were out of scope; skipping remote execution.`);
                      safeCmd = null;
                      produced = [];
                    } else {
                      safeCmd = { ...safeCmd, stdinLines: allowedStdin };
                    }
                  }

                  if (safeCmd) {
                    const maxConc = Math.min(
                      server.maxConcurrency || wsSettings.rateLimits.perServerConcurrency,
                      graph.settings?.concurrencyPerServer ?? wsSettings.rateLimits.perServerConcurrency,
                    );

                    nr.status = 'queued';
                    const release = await globalServerPool.acquire(
                      server.id,
                      maxConc,
                      (pos) => {
                        nr.queuePosition = pos > 0 ? pos : null;
                        if (pos > 0) {
                          nr.progressNote = `queued (#${pos} on ${server.name})`;
                        }
                        emitNode(nodeId, true);
                        emitWorkspaceServersHealth(workspaceId);
                      },
                      ctrl.abortController.signal,
                    );
                    emitWorkspaceServersHealth(workspaceId);

                    try {
                      if (isAgentServer) {
                        const allowlistedTool = mapToolBinaryToAllowlisted(plugin.tool.binary);
                        if (!allowlistedTool) {
                          throw new Error(`Tool "${plugin.tool.binary}" is not allowlisted for BYOS Agent execution.`);
                        }
                        const wsKey = db.getWorkspaceSigningKey(workspaceId);
                        if (!wsKey) {
                          throw new Error(
                            `Workspace signing key is not initialized. Open Servers and initialize the workspace trust key before running workflows on agent "${server.name}".`,
                          );
                        }

                        pushLog(
                          nodeId,
                          'sys',
                          `Dispatching to ${server.name} (${server.agentHostname || server.host}) via signed BYOS Agent relay...`,
                        );

                        // Tool installation check / auto-install over signed agent job
                        nr.status = 'installing';
                        nr.progressNote = `checking ${plugin.tool.binary}`;
                        emitNode(nodeId, true);

                        const cachedTool = server.tools[plugin.tool.binary];
                        if (cachedTool?.installed) {
                          pushLog(
                            nodeId,
                            'sys',
                            `${plugin.tool.binary} ${cachedTool.version ?? 'ready'} confirmed on ${server.name}.`,
                          );
                        } else if (server.agentMode === 'allow-installs') {
                          pushLog(
                            nodeId,
                            'sys',
                            `${plugin.tool.binary} not yet installed on ${server.name} — requesting browser signature to auto-install...`,
                          );
                          const installPayload: AgentJobPayload = {
                            v: 1,
                            jobId: `job-${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`,
                            workspaceId,
                            serverId: server.id,
                            workspaceKeyId: wsKey.fingerprint,
                            type: 'tool_install',
                            tool: allowlistedTool,
                            args: {
                              target: allowlistedTool,
                              upgrade: false,
                              allowSystemHelper: true,
                            },
                            runId,
                            nonce: crypto.randomBytes(16).toString('hex'),
                            issuedAt: new Date().toISOString(),
                            expiresAt: new Date(Date.now() + 9 * 60_000).toISOString(),
                          };
                          const signedInstall = await requestBrowserSignedJob(
                            nodeId,
                            node.data.label,
                            server.id,
                            server.name,
                            installPayload,
                          );
                          const installRes = await agentRelayHub.submitSignedJob(signedInstall, {
                            onLog: (s, line) => pushLog(nodeId, s === 'stderr' ? 'stderr' : 'stdout', line),
                          });
                          if (installRes.exitCode !== 0) {
                            throw new Error(
                              installRes.error || `Failed to auto-install ${plugin.tool.binary} on agent "${server.name}".`,
                            );
                          }
                          if (installRes.data?.tools) {
                            const sanitized = sanitizeToolsRecord(
                              installRes.data.tools as Record<
                                string,
                                { installed: boolean; version: string | null; path?: string; checkedAt: string }
                              >,
                            );
                            db.updateServerRuntime(workspaceId, server.id, { tools: sanitized });
                            const installedVer = sanitized[plugin.tool.binary]?.version ?? 'installed';
                            recordWorkspaceActivity({
                              workspaceId,
                              workflowId: graph.id,
                              workflowName: graph.name,
                              runId,
                              type: 'tool_installed',
                              message: `${plugin.tool.binary} installed ${installedVer} on ${server.name}`.trim(),
                            });
                            pushLog(nodeId, 'ok', `${plugin.tool.binary} ${installedVer} installed and verified on ${server.name}.`);
                          }
                        } else {
                          pushLog(
                            nodeId,
                            'sys',
                            `${plugin.tool.binary} is not cached as installed on ${server.name} (recon-only mode) — attempting direct run...`,
                          );
                        }

                        nr.status = 'running';
                        nr.progress = null;
                        nr.progressNote = 'signing job in browser';
                        emitNode(nodeId, true);

                        const nodeTimeoutSec = Math.min(
                          safeCmd.timeoutSec,
                          Math.max(60, (graph.settings?.nodeTimeoutMin ?? 30) * 60),
                        );
                        safeCmd.timeoutSec = nodeTimeoutSec;

                        const cmdPreview = renderCommandPreview(safeCmd);
                        nr.commandPreview = cmdPreview;
                        emitNode(nodeId);
                        pushLog(nodeId, 'cmd', `$ ${cmdPreview}`);

                        db.appendAuditLog({
                          workspaceId,
                          userId,
                          userEmail,
                          runId,
                          nodeId,
                          serverId: server.id,
                          serverName: server.name,
                          action: `node.exec.${plugin.type}`,
                          commandRedacted: cmdPreview,
                        });

                        const jobPayload: AgentJobPayload = {
                          v: 1,
                          jobId: `job-${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`,
                          workspaceId,
                          serverId: server.id,
                          workspaceKeyId: wsKey.fingerprint,
                          type: 'tool_run',
                          tool: allowlistedTool as AllowlistedTool,
                          args: {
                            targets: [],
                            args: safeCmd.args,
                            ...(safeCmd.stdinLines && safeCmd.stdinLines.length > 0
                              ? { stdinLines: safeCmd.stdinLines }
                              : {}),
                            timeoutSec: nodeTimeoutSec,
                            maxOutputBytes: 25 * 1024 * 1024,
                          },
                          runId,
                          nonce: crypto.randomBytes(16).toString('hex'),
                          issuedAt: new Date().toISOString(),
                          expiresAt: new Date(Date.now() + 9 * 60_000).toISOString(),
                        };

                        const signedRunJob = await requestBrowserSignedJob(
                          nodeId,
                          node.data.label,
                          server.id,
                          server.name,
                          jobPayload,
                        );

                        nr.progressNote = null;
                        emitNode(nodeId);

                        // Stream stdout lines into parser concurrently
                        const stream = new LineStream();
                        const parsedItems: ReconItem[] = [];
                        let malformedLines = 0;
                        const malformedReasons: string[] = [];
                        const parseTask = (async () => {
                          for await (const item of plugin.parseOutput!(stream, node.data.label, {
                            onMalformedLine: (_rawLine, reason) => {
                              malformedLines += 1;
                              nr.malformedLines = malformedLines;
                              if (reason && malformedReasons.length < 2 && !malformedReasons.includes(reason)) {
                                malformedReasons.push(reason);
                              }
                            },
                          })) {
                            parsedItems.push(item);
                            nr.items = parsedItems;
                            nr.itemCount = parsedItems.length;
                          }
                        })();

                        const handleOutputLine = (line: string, isStderr: boolean) => {
                          pushLog(nodeId, isStderr ? 'stderr' : 'stdout', line);
                          if (!isStderr) stream.push(line);
                          const sig = parseToolProgressSignal(plugin.type, line);
                          if (sig) {
                            nr.progress = sig.ratio;
                            nr.progressNote = sig.note ?? null;
                            emitNode(nodeId);
                          }
                        };

                        let agentResult: Awaited<ReturnType<AgentRelayHub['submitSignedJob']>>;
                        try {
                          agentResult = await agentRelayHub.submitSignedJob(signedRunJob, {
                            onAck: () => {
                              nr.remoteLogPath = `agent://${server.id}/jobs/${signedRunJob.payload.jobId}`;
                              emitNode(nodeId);
                              pushLog(nodeId, 'sys', `Agent "${server.name}" verified signature & started job ${signedRunJob.payload.jobId}.`);
                            },
                            onLog: (streamName, line) => handleOutputLine(line, streamName === 'stderr'),
                            timeoutMs: Math.max(60_000, (nodeTimeoutSec + 60) * 1000),
                          });
                        } finally {
                          stream.end();
                          await parseTask;
                        }

                        if (ctrl.abortController.signal.aborted) {
                          nr.status = 'stopped';
                          nr.exitCode = 143;
                          nr.finishedAt = new Date().toISOString();
                          nr.durationMs = Date.now() - t0;
                          emitNode(nodeId, true);
                          return;
                        }

                        nr.exitCode = agentResult.exitCode;
                        if (agentResult.exitCode !== 0) {
                          throw new Error(
                            agentResult.error ||
                              `${plugin.label} exited with code ${agentResult.exitCode} on agent "${server.name}".`,
                          );
                        }

                        const scopedOut = scopeEngine.filterItems(parsedItems);
                        produced = scopedOut.kept;
                        nr.droppedOutOfScope += scopedOut.dropped.length;
                        run.totalDroppedOutOfScope += scopedOut.dropped.length;
                        logScopeDrops(nodeId, server.id, server.name, scopedOut.dropped, 'Dropped out-of-scope hit');

                        const findingsFound = produced.filter((i) => i.kind === 'finding');
                        if (findingsFound.length > 0) {
                          const top = findingsFound[0]!;
                          const sev = String(top.metadata?.severity ?? 'info');
                          recordWorkspaceActivity({
                            workspaceId,
                            workflowId: graph.id,
                            workflowName: graph.name,
                            runId,
                            type: 'finding_discovered',
                            message: `${plugin.label} found ${findingsFound.length} finding${findingsFound.length === 1 ? '' : 's'} (${sev}) on ${graph.targetLabel ?? graph.name}`,
                          });
                        }

                        if (malformedLines > 0) {
                          const suffix = malformedReasons.length > 0 ? ` (${malformedReasons.join('; ')})` : '';
                          pushLog(
                            nodeId,
                            'sys',
                            `Skipped ${malformedLines} unrecognized/malformed output line${malformedLines === 1 ? '' : 's'} from ${plugin.label}${suffix}.`,
                          );
                        }
                        pushLog(
                          nodeId,
                          'ok',
                          `${plugin.label} completed in ${((agentResult.durationMs || Date.now() - t0) / 1000).toFixed(1)}s — ${produced.length} in-scope item(s).`,
                        );
                      } else {
                        const sshSecrets = secrets!;
                        pushLog(nodeId, 'sys', `Connecting to ${server.name} (${server.host}:${server.port}) via ${transport.mode.toUpperCase()}...`);

                        // Runtime tool auto-install check
                        nr.status = 'installing';
                        nr.progressNote = `checking ${plugin.tool.binary}`;
                        emitNode(nodeId, true);
                        const wasInstalled = Boolean(server.tools[plugin.tool.binary]?.installed);
                        const toolInfo = await ensureToolInstalled({
                          workspaceId,
                          server,
                          secrets: sshSecrets,
                          tool: plugin.tool,
                          transport,
                          onLog: (lvl, msg) => pushLog(nodeId, lvl, msg),
                          signal: ctrl.abortController.signal,
                        });
                        if (!wasInstalled && toolInfo.installed) {
                          recordWorkspaceActivity({
                            workspaceId,
                            workflowId: graph.id,
                            workflowName: graph.name,
                            runId,
                            type: 'tool_installed',
                            message: `${plugin.tool.binary} installed ${toolInfo.version ?? ''} on ${server.name}`.trim(),
                          });
                        }
                        pushLog(nodeId, 'sys', `${plugin.tool.binary} ${toolInfo.version ?? 'ready'} confirmed on ${server.name}.`);

                        nr.status = 'running';
                        nr.progress = null; // null until the tool reports an explicit signal
                        nr.progressNote = null;
                        emitNode(nodeId, true);

                        const nodeTimeoutSec = Math.min(safeCmd.timeoutSec, Math.max(60, (graph.settings?.nodeTimeoutMin ?? 30) * 60));
                        safeCmd.timeoutSec = nodeTimeoutSec;

                        const cmdPreview = renderCommandPreview(safeCmd);
                        nr.commandPreview = cmdPreview;
                        emitNode(nodeId);
                        pushLog(nodeId, 'cmd', `$ ${cmdPreview}`);

                        db.appendAuditLog({
                          workspaceId,
                          userId,
                          userEmail,
                          runId,
                          nodeId,
                          serverId: server.id,
                          serverName: server.name,
                          action: `node.exec.${plugin.type}`,
                          commandRedacted: cmdPreview,
                        });

                        // Stream stdout lines into parser concurrently, counting malformed lines without throwing
                        const stream = new LineStream();
                        const parsedItems: ReconItem[] = [];
                        let malformedLines = 0;
                        const malformedReasons: string[] = [];
                        const parseTask = (async () => {
                          for await (const item of plugin.parseOutput!(stream, node.data.label, {
                            onMalformedLine: (_rawLine, reason) => {
                              malformedLines += 1;
                              nr.malformedLines = malformedLines;
                              if (reason && malformedReasons.length < 2 && !malformedReasons.includes(reason)) {
                                malformedReasons.push(reason);
                              }
                            },
                          })) {
                            parsedItems.push(item);
                            nr.items = parsedItems;
                            nr.itemCount = parsedItems.length;
                          }
                        })();

                        const handleOutputLine = (line: string, isStderr: boolean) => {
                          deliveredLines++;
                          pushLog(nodeId, isStderr ? 'stderr' : 'stdout', line);
                          if (!isStderr) stream.push(line);

                          const sig = parseToolProgressSignal(plugin.type, line);
                          if (sig) {
                            nr.progress = sig.ratio;
                            nr.progressNote = sig.note ?? null;
                            emitNode(nodeId);
                          }
                        };

                        const handleRef: { current: DetachedLaunchInfo | null } = { current: null };
                        let deliveredLines = 0;
                        let execRes: { exitCode: number; durationMs: number; truncated: boolean } | null = null;
                        try {
                          execRes = await transport.runDetachedCommand(server, sshSecrets, safeCmd, {
                            runId,
                            nodeId,
                            onLaunched: (info) => {
                              handleRef.current = info;
                              nr.remotePid = info.remotePid;
                              nr.remoteLogPath = info.remoteLogPath;
                              ctrl.detachedHandles.set(nodeId, { serverId: server.id, handle: info });
                              db.saveRun(run);
                              pushLog(nodeId, 'sys', `Detached remote process started (PID ${info.remotePid}, log ${info.remoteLogPath}).`);
                            },
                            onStdout: (line) => handleOutputLine(line, false),
                            onStderr: (line) => handleOutputLine(line, true),
                            signal: ctrl.abortController.signal,
                          });
                        } catch (err) {
                          const launched = handleRef.current;
                          if (err instanceof SshDisconnectError && launched) {
                            // Resilient reconnect loop with exponential backoff
                            deliveredLines = err.linesDelivered;
                            const maxAttempts = 4;
                            let reattached = false;
                            for (let attempt = 1; attempt <= maxAttempts; attempt++) {
                              if (ctrl.abortController.signal.aborted) break;
                              nr.status = 'reconnecting';
                              nr.progressNote = `SSH dropped — reconnecting (${attempt}/${maxAttempts})`;
                              emitNode(nodeId, true);
                              pushLog(
                                nodeId,
                                'stderr',
                                `SSH connection to ${server.name} dropped (${err.message}). Reconnecting to PID ${launched.remotePid} (attempt ${attempt}/${maxAttempts})...`,
                              );
                              if (attempt === 1) {
                                recordWorkspaceActivity({
                                  workspaceId,
                                  workflowId: graph.id,
                                  workflowName: graph.name,
                                  runId,
                                  type: 'server_dropped',
                                  message: `SSH dropped on ${server.name} during ${plugin.label} — reattaching to PID ${launched.remotePid}`,
                                });
                              }
                              const delayMs = fastReconnectBackoff ? 25 * attempt : 1000 * Math.pow(2, attempt - 1);
                              await new Promise((r) => setTimeout(r, delayMs));
                              if (ctrl.abortController.signal.aborted) break;

                              try {
                                nr.status = 'running';
                                nr.progressNote = `reattached to PID ${launched.remotePid}`;
                                emitNode(nodeId, true);
                                execRes = await transport.reattachDetachedCommand(server, sshSecrets, launched, {
                                  fromLine: deliveredLines,
                                  onStdout: (line) => handleOutputLine(line, false),
                                  onStderr: (line) => handleOutputLine(line, true),
                                  signal: ctrl.abortController.signal,
                                });
                                pushLog(nodeId, 'ok', `Reattached to PID ${launched.remotePid} on ${server.name} cleanly.`);
                                reattached = true;
                                break;
                              } catch (reErr) {
                                if (reErr instanceof SshDisconnectError) {
                                  deliveredLines = reErr.linesDelivered;
                                  continue;
                                }
                                throw reErr;
                              }
                            }
                            if (!reattached && !ctrl.abortController.signal.aborted) {
                              throw new Error(
                                `SSH connection to ${server.name} dropped and could not reattach to PID ${launched.remotePid} after ${maxAttempts} attempts.`,
                              );
                            }
                          } else {
                            throw err;
                          }
                        } finally {
                          ctrl.detachedHandles.delete(nodeId);
                        }

                        stream.end();
                        await parseTask;

                        if (ctrl.abortController.signal.aborted) {
                          nr.status = 'stopped';
                          nr.exitCode = 143;
                          nr.finishedAt = new Date().toISOString();
                          nr.durationMs = Date.now() - t0;
                          emitNode(nodeId, true);
                          return;
                        }

                        nr.exitCode = execRes?.exitCode ?? 0;
                        if (!execRes || execRes.exitCode !== 0) {
                          throw new Error(
                            `${plugin.label} exited with code ${execRes?.exitCode ?? 1} on ${server.name}.`,
                          );
                        }

                        // Mandatory post-flight scope filter
                        const scopedOut = scopeEngine.filterItems(parsedItems);
                        produced = scopedOut.kept;
                        nr.droppedOutOfScope += scopedOut.dropped.length;
                        run.totalDroppedOutOfScope += scopedOut.dropped.length;
                        logScopeDrops(nodeId, server.id, server.name, scopedOut.dropped, 'Dropped out-of-scope hit');

                        // Record finding discovery activity if nuclei found anything
                        const findingsFound = produced.filter((i) => i.kind === 'finding');
                        if (findingsFound.length > 0) {
                          const top = findingsFound[0]!;
                          const sev = String(top.metadata?.severity ?? 'info');
                          recordWorkspaceActivity({
                            workspaceId,
                            workflowId: graph.id,
                            workflowName: graph.name,
                            runId,
                            type: 'finding_discovered',
                            message: `${plugin.label} found ${findingsFound.length} finding${findingsFound.length === 1 ? '' : 's'} (${sev}) on ${graph.targetLabel ?? graph.name}`,
                          });
                        }

                        if (malformedLines > 0) {
                          const suffix = malformedReasons.length > 0 ? ` (${malformedReasons.join('; ')})` : '';
                          pushLog(
                            nodeId,
                            'sys',
                            `Skipped ${malformedLines} unrecognized/malformed output line${malformedLines === 1 ? '' : 's'} from ${plugin.label}${suffix}.`,
                          );
                        }
                        pushLog(
                          nodeId,
                          'ok',
                          `${plugin.label} completed in ${((execRes.durationMs || Date.now() - t0) / 1000).toFixed(1)}s — ${produced.length} in-scope item(s).`,
                        );
                      }
                    } finally {
                      release();
                      emitWorkspaceServersHealth(workspaceId);
                    }
                  }
                }
              }

              nodeOutputs.set(nodeId, produced);
              nr.items = produced;
              nr.itemCount = produced.length;
              nr.progress = 1;
              nr.progressNote = null;
              nr.exitCode = nr.exitCode ?? 0;
              nr.status = 'done';
              nr.finishedAt = new Date().toISOString();
              nr.durationMs = Date.now() - t0;
              emitNode(nodeId, true);
            } catch (err) {
              const msg = err instanceof Error ? err.message : String(err);
              nr.status = ctrl.abortController.signal.aborted ? 'stopped' : 'failed';
              nr.error = redactSecrets(msg);
              nr.exitCode = nr.exitCode ?? 1;
              nr.fixHint = nr.serverName
                ? `Check server "${nr.serverName}" connectivity, installed tool version, and node configuration.`
                : `Inspect node "${node.data.label}" settings and upstream input data.`;
              nr.stderrTail = nr.logs
                .filter((l) => l.level === 'stderr' || l.level === 'err')
                .map((l) => l.message)
                .slice(-20);
              nr.finishedAt = new Date().toISOString();
              nr.durationMs = Date.now() - t0;
              if (nr.status === 'failed' && !run.failedNodeId) {
                run.failedNodeId = nodeId;
                run.failedNodeLabel = node.data.label;
                run.failedReason = nr.error;
                run.failureReason = nr.error;
              }
              pushLog(nodeId, 'err', `${nr.error} (${nr.fixHint})`);
              emitNode(nodeId, true);
            }
          }),
        );
      }

      // Merge all unique discovered items across the run
      const allItems: ReconItem[] = [];
      for (const nr of Object.values(nodeResults)) {
        allItems.push(...nr.items);
      }
      run.mergedItems = applyMergeAndDedupe(allItems, { dedupeBy: 'key', trackSources: true });
      run.counts = computeItemCounts(run.mergedItems);
      if (!run.diff) {
        run.diff = computeDiffAgainstPrevious(run.mergedItems, previousRun);
      }
      run.diffCounts = computeDiffCounts(run.diff);

      const failedNode = Object.values(nodeResults).find((r) => r.status === 'failed');
      if (ctrl.abortController.signal.aborted) {
        run.status = 'stopped';
      } else if (failedNode) {
        run.status = 'failed';
        run.failedNodeId = failedNode.nodeId;
        run.failedNodeLabel = failedNode.nodeLabel;
        run.failedReason = failedNode.error;
        run.failureReason = run.failureReason ?? failedNode.error;
      } else {
        run.status = 'done';
        run.progress = 100;
      }
      run.etaSec = null;
      run.currentNodeLabel = null;
      run.finishedAt = new Date().toISOString();
      run.durationMs = Date.now() - new Date(run.startedAt).getTime();
      db.saveRun(run);

      // Dispatch workflow-level notifications only on new items if configured
      if (run.status === 'done' && graph.settings?.notifyChannels?.length && run.diff.added.length > 0) {
        await dispatchWorkflowNotifications(graph, run, transport.mode);
      }

      // Record terminal workspace activity
      if (run.status === 'done') {
        const dc = run.diffCounts;
        const diffSummary =
          dc && dc.totalAdded > 0
            ? `, +${dc.subdomains} subdomains, +${dc.findings} findings since last run`
            : '';
        recordWorkspaceActivity({
          workspaceId,
          workflowId: graph.id,
          workflowName: graph.name,
          runId,
          type: 'run_completed',
          message: `Run finished for ${graph.name}${diffSummary}`,
        });
      } else if (run.status === 'failed' && failedNode) {
        recordWorkspaceActivity({
          workspaceId,
          workflowId: graph.id,
          workflowName: graph.name,
          runId,
          type: 'run_failed',
          message: `${failedNode.nodeLabel} failed: ${failedNode.error ?? 'execution error'}`,
        });
      }

      emitEvent(runId, 'snapshot', run);
      emitEvent(runId, 'run_status', { status: run.status });
      emitWorkspaceWorkflowUpdate(workspaceId, graph.id);
    } finally {
      clearTimeout(runTimeoutTimer);
      activeRuns.delete(runId);
      liveRunCache.delete(runId);
      emitWorkspaceWorkflowUpdate(workspaceId, graph.id);
    }
  })();

  if (options.waitForCompletion) {
    await executePromise;
  }

  return run;
}

async function dispatchWorkflowNotifications(
  graph: WorkflowGraph,
  run: RunRecord,
  transportMode: 'mock' | 'ssh' | 'agent' | 'direct',
): Promise<void> {
  const channels = graph.settings?.notifyChannels ?? [];
  const added = run.diff?.added ?? [];
  if (added.length === 0) return;

  for (const ch of channels) {
    if (!ch.enabled || !ch.endpointUrl.trim()) continue;
    try {
      const safeUrl = validateSafeWebhookUrl(ch.endpointUrl.trim());
      if (transportMode !== 'mock') {
        await fetch(safeUrl.toString(), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            text: `ReconFlow [${graph.name}]: ${added.length} new asset(s) discovered (+${run.diffCounts?.subdomains ?? 0} subs, +${run.diffCounts?.findings ?? 0} findings).`,
            workflowId: graph.id,
            runId: run.id,
            newItems: added.slice(0, 25).map((i) => i.value),
          }),
        });
      }
      db.appendAuditLog({
        workspaceId: run.workspaceId,
        userId: DEFAULT_USER_ID,
        userEmail: DEFAULT_USER_EMAIL,
        runId: run.id,
        nodeId: null,
        serverId: null,
        serverName: null,
        action: `notify.${ch.type}`,
        commandRedacted: `${transportMode === 'mock' ? '[mock] ' : ''}notified ${safeUrl.hostname} (${added.length} new items)`,
      });
    } catch {
      // Never crash run completion on webhook error
    }
  }
}

export async function retryFromFailedNode(opts: {
  workspaceId: string;
  runId: string;
  userId: string;
  userEmail: string;
  transport?: ExecutionTransport;
  waitForCompletion?: boolean;
  ephemeralServerSecrets?: Record<string, StoredServerSecrets>;
}): Promise<RunRecord> {
  const previous = db.getRun(opts.workspaceId, opts.runId);
  if (!previous) {
    throw new Error('Original run not found');
  }
  const failedNode =
    (previous.failedNodeId ? previous.nodeResults[previous.failedNodeId] : undefined) ??
    Object.values(previous.nodeResults).find((n) => n.status === 'failed');

  if (!failedNode) {
    throw new Error('No failed node found on this run to retry from.');
  }

  const wf = db.getWorkflow(opts.workspaceId, previous.workflowId) ?? previous.graphSnapshot;
  // Collect upstream items from the failed run so the retried node receives them cleanly
  const upstreamEdges = wf.edges.filter((e) => e.target === failedNode.nodeId);
  let pinnedInput: ReconItem[] = [];
  for (const edge of upstreamEdges) {
    const up = previous.nodeResults[edge.source];
    if (up && up.items.length > 0) {
      pinnedInput = pinnedInput.concat(up.items);
    }
  }

  return startWorkflowRun({
    workspaceId: opts.workspaceId,
    userId: opts.userId,
    userEmail: opts.userEmail,
    graph: wf,
    transport: opts.transport,
    mode: 'from_node',
    targetNodeId: failedNode.nodeId,
    pinnedInput,
    carryOverNodeResults: previous.nodeResults,
    trigger: 'manual',
    waitForCompletion: opts.waitForCompletion,
    ephemeralServerSecrets: opts.ephemeralServerSecrets,
  });
}

/**
 * Startup recovery: inspects SQLite for runs left in 'running'/'queued'/'paused' before a backend restart.
 * Re-attaches to any remote detached PID still alive on the target server, or cleanly fails unrecoverable nodes.
 */
export async function recoverRunningRuns(transportOverride?: ExecutionTransport): Promise<number> {
  const incomplete = db.listIncompleteRuns();
  let recoveredCount = 0;

  for (const run of incomplete) {
    if (activeRuns.has(run.id)) continue;
    recoveredCount++;

    const wsSettings = db.getSettings(run.workspaceId);
    const transport = transportOverride ?? createTransport(wsSettings.transportMode);
    const scopeEngine = new ScopeEngine(run.graphSnapshot.scope);
    let anyFailed = false;

    for (const nr of Object.values(run.nodeResults)) {
      if (nr.status === 'done' || nr.status === 'skipped' || nr.status === 'failed' || nr.status === 'stopped') {
        continue;
      }

      if (nr.remotePid && nr.remoteLogPath && nr.serverId) {
        const server = db.getServer(run.workspaceId, nr.serverId);
        const secrets = server ? db.getServerDecryptedSecrets(run.workspaceId, nr.serverId) : null;
        const plugin = getNodePlugin(nr.nodeType);

        if (server && secrets && plugin?.parseOutput) {
          nr.status = 'reconnecting';
          nr.progressNote = `reattaching to PID ${nr.remotePid} after restart`;
          db.saveRun(run);

          const stream = new LineStream();
          const parsedItems: ReconItem[] = [];
          const parseTask = (async () => {
            for await (const item of plugin.parseOutput!(stream, nr.nodeLabel)) {
              parsedItems.push(item);
            }
          })();

          try {
            const donePath = nr.remoteLogPath.replace(/\.log$/, '.done');
            const res = await transport.reattachDetachedCommand(
              server,
              secrets,
              { remotePid: nr.remotePid, remoteLogPath: nr.remoteLogPath, remoteDonePath: donePath },
              {
                fromLine: 0,
                onStdout: (line) => {
                  stream.push(line);
                  nr.logs.push({
                    id: `log-${crypto.randomUUID().slice(0, 8)}`,
                    ts: new Date().toISOString(),
                    nodeId: nr.nodeId,
                    level: 'stdout',
                    message: redactSecrets(line),
                  });
                },
                onStderr: (line) => {
                  nr.logs.push({
                    id: `log-${crypto.randomUUID().slice(0, 8)}`,
                    ts: new Date().toISOString(),
                    nodeId: nr.nodeId,
                    level: 'stderr',
                    message: redactSecrets(line),
                  });
                },
              },
            );
            stream.end();
            await parseTask;

            nr.exitCode = res.exitCode;
            if (res.exitCode === 0) {
              const scoped = scopeEngine.filterItems(parsedItems);
              nr.items = scoped.kept;
              nr.itemCount = scoped.kept.length;
              nr.droppedOutOfScope += scoped.dropped.length;
              run.totalDroppedOutOfScope += scoped.dropped.length;
              nr.status = 'done';
              nr.progress = 1;
              nr.progressNote = null;
              nr.finishedAt = new Date().toISOString();
              continue;
            } else {
              nr.status = 'failed';
              nr.error = `Remote process ${nr.remotePid} exited with code ${res.exitCode} during restart recovery.`;
              nr.fixHint = `Retry from ${nr.nodeLabel} or inspect ${nr.remoteLogPath} on ${server.name}.`;
              nr.finishedAt = new Date().toISOString();
              anyFailed = true;
              continue;
            }
          } catch (err) {
            stream.end();
            await parseTask;
            nr.status = 'failed';
            nr.error = `Could not reattach to PID ${nr.remotePid} after restart: ${err instanceof Error ? err.message : String(err)}`;
            nr.fixHint = `Verify SSH reachability on ${server.name} and retry from ${nr.nodeLabel}.`;
            nr.finishedAt = new Date().toISOString();
            anyFailed = true;
            continue;
          }
        }
      }

      // Node had no remote PID to reattach to (e.g., queued or local transform)
      nr.status = 'failed';
      nr.error = 'Interrupted by server restart before remote execution started.';
      nr.fixHint = `Use "Retry from ${nr.nodeLabel}" to resume this workflow.`;
      nr.finishedAt = new Date().toISOString();
      anyFailed = true;
    }

    const allItems: ReconItem[] = [];
    for (const nr of Object.values(run.nodeResults)) {
      allItems.push(...nr.items);
    }
    run.mergedItems = applyMergeAndDedupe(allItems, { dedupeBy: 'key', trackSources: true });
    run.counts = computeItemCounts(run.mergedItems);
    const prev = db.getLatestCompletedRunForWorkflow(run.workspaceId, run.workflowId, run.id);
    run.diff = computeDiffAgainstPrevious(run.mergedItems, prev);
    run.diffCounts = computeDiffCounts(run.diff);

    const failedNode = Object.values(run.nodeResults).find((n) => n.status === 'failed');
    run.status = anyFailed || failedNode ? 'failed' : 'done';
    run.progress = run.status === 'done' ? 100 : computeWeightedRunProgress(run.nodeResults).progress;
    run.failedNodeId = failedNode?.nodeId ?? null;
    run.failedNodeLabel = failedNode?.nodeLabel ?? null;
    run.failedReason = failedNode?.error ?? null;
    run.finishedAt = new Date().toISOString();
    run.durationMs = Date.now() - new Date(run.startedAt).getTime();
    db.saveRun(run);

    recordWorkspaceActivity({
      workspaceId: run.workspaceId,
      workflowId: run.workflowId,
      workflowName: run.workflowName,
      runId: run.id,
      type: run.status === 'done' ? 'run_completed' : 'run_failed',
      message:
        run.status === 'done'
          ? `Recovered detached run ${run.id} for ${run.workflowName} cleanly after restart`
          : `Run ${run.id} interrupted on restart (${failedNode?.nodeLabel ?? 'node'} marked failed)`,
    });
    emitWorkspaceWorkflowUpdate(run.workspaceId, run.workflowId);
  }

  return recoveredCount;
}
