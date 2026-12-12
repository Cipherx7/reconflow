import { parseAndPreviewWorkflowImport } from '../shared/envelope';
import { deriveWorkflowStatus } from '../shared/progress';
import { buildTemplates } from '../shared/templates';
import type {
  ActivityEntry,
  AuditEntry,
  RateLimitDefaults,
  RunRecord,
  ScopeConfig,
  ServerHealthSummary,
  ServerRecord,
  WorkflowGraph,
  WorkflowSettings,
  WorkflowSummary,
  WorkflowVersionRecord,
  WorkspaceDashboardSummary,
  WorkspaceRecord,
} from '../shared/types';

export interface LocalWorkspaceBlob {
  workspace: WorkspaceRecord;
  workflows: WorkflowGraph[];
  workflowVersions: Record<string, WorkflowVersionRecord[]>;
  servers: ServerRecord[];
  runs: RunRecord[];
  activities: ActivityEntry[];
  auditLogs: AuditEntry[];
  rateLimits: RateLimitDefaults;
}

const LOCAL_STATE_PREFIX = 'reconflow_local_ws_v1:';

export const DEFAULT_LOCAL_RATE_LIMITS: RateLimitDefaults = {
  subfinderRate: 50,
  nucleiRate: 75,
  nucleiConcurrency: 20,
  gauThreads: 5,
  httpxThreads: 30,
  defaultTimeoutSec: 300,
  maxOutputMb: 25,
  perServerConcurrency: 3,
};

export function createDefaultWorkflowSettings(targetLabel = ''): WorkflowSettings {
  const clean = targetLabel.trim().replace(/^\*\./, '');
  const scopeIn = clean ? [`*.${clean}`, clean] : [];
  return {
    scopeIn,
    scopeOut: [],
    defaultServerId: null,
    defaultRate: 50,
    concurrencyPerServer: 3,
    nodeTimeoutMin: 30,
    runTimeoutMin: 180,
    schedule: 'manual',
    notifyOnNew: false,
    notifyChannels: [],
    authorizedAckAt: null,
    authorizedAckBy: null,
    passiveOnly: false,
  };
}

function defaultBlob(workspaceId: string, createdAt: string): LocalWorkspaceBlob {
  return {
    workspace: {
      id: workspaceId,
      name: 'Recon workspace',
      ownerId: workspaceId,
      createdAt,
    },
    workflows: [],
    workflowVersions: {},
    servers: [],
    runs: [],
    activities: [],
    auditLogs: [],
    rateLimits: { ...DEFAULT_LOCAL_RATE_LIMITS },
  };
}

export function loadLocalWorkspaceBlob(workspaceId: string, createdAt: string): LocalWorkspaceBlob {
  if (typeof window === 'undefined') return defaultBlob(workspaceId, createdAt);
  try {
    const raw = window.localStorage.getItem(`${LOCAL_STATE_PREFIX}${workspaceId}`);
    if (!raw) return defaultBlob(workspaceId, createdAt);
    const parsed = JSON.parse(raw) as Partial<LocalWorkspaceBlob>;
    return {
      workspace: parsed.workspace ?? defaultBlob(workspaceId, createdAt).workspace,
      workflows: Array.isArray(parsed.workflows) ? parsed.workflows : [],
      workflowVersions:
        parsed.workflowVersions && typeof parsed.workflowVersions === 'object'
          ? parsed.workflowVersions
          : {},
      servers: Array.isArray(parsed.servers) ? parsed.servers : [],
      runs: Array.isArray(parsed.runs) ? parsed.runs : [],
      activities: Array.isArray(parsed.activities) ? parsed.activities : [],
      auditLogs: Array.isArray(parsed.auditLogs) ? parsed.auditLogs : [],
      rateLimits: parsed.rateLimits ?? { ...DEFAULT_LOCAL_RATE_LIMITS },
    };
  } catch {
    return defaultBlob(workspaceId, createdAt);
  }
}

export function saveLocalWorkspaceBlob(workspaceId: string, blob: LocalWorkspaceBlob): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(`${LOCAL_STATE_PREFIX}${workspaceId}`, JSON.stringify(blob));
  } catch {
    // Ignore storage quota errors
  }
}

export function buildLocalWorkflowSummary(
  wf: WorkflowGraph,
  servers: ServerRecord[],
  runs: RunRecord[],
): WorkflowSummary {
  const wfRuns = runs.filter((r) => r.workflowId === wf.id);
  const latestRun = wfRuns[0] ?? null;
  const displayStatus = deriveWorkflowStatus(wf, latestRun);

  const serverIds = Array.from(
    new Set(wf.nodes.map((n) => n.data.serverId).filter((id): id is string => Boolean(id))),
  );
  const boundServers = serverIds
    .map((id) => servers.find((s) => s.id === id))
    .filter((s): s is ServerRecord => Boolean(s))
    .map((s) => ({ id: s.id, name: s.name }));

  const nodesDone = latestRun
    ? Object.values(latestRun.nodeResults).filter((n) => n.status === 'done').length
    : 0;

  return {
    id: wf.id,
    workspaceId: wf.workspaceId ?? '',
    name: wf.name,
    description: wf.description,
    targetLabel: wf.targetLabel ?? wf.scope.inScope[0] ?? '',
    displayStatus,
    authorized: Boolean(wf.settings?.authorizedAckAt || wf.scope.authorized),
    schedule: wf.settings?.schedule ?? wf.scheduleCron ?? 'manual',
    nextScheduledAt: null,
    boundServers,
    nodeCount: wf.nodes.length,
    createdAt: wf.createdAt ?? wf.updatedAt,
    updatedAt: wf.updatedAt,
    archivedAt: wf.archivedAt ?? null,
    latestRun: latestRun
      ? {
          id: latestRun.id,
          status: latestRun.status,
          trigger: latestRun.trigger ?? 'manual',
          startedAt: latestRun.startedAt,
          finishedAt: latestRun.finishedAt,
          durationMs: latestRun.durationMs ?? null,
          progress: latestRun.progress ?? 0,
          hasIndeterminateActiveNode: Boolean(latestRun.hasIndeterminateActiveNode),
          etaSec: latestRun.etaSec ?? null,
          nodesDone,
          nodesTotal: wf.nodes.length,
          currentNodeLabel: latestRun.currentNodeLabel ?? null,
          failedNodeId: latestRun.failedNodeId ?? null,
          failedNodeLabel: latestRun.failedNodeLabel ?? null,
          failedReason: latestRun.failedReason ?? null,
          counts: latestRun.counts ?? { subdomains: 0, urls: 0, findings: 0, emails: 0 },
          diffCounts: latestRun.diffCounts ?? null,
          totalDroppedOutOfScope: latestRun.totalDroppedOutOfScope ?? 0,
        }
      : null,
  };
}

export function buildLocalWorkspaceSummary(
  workflows: WorkflowGraph[],
  servers: ServerRecord[],
  runs: RunRecord[],
): {
  summary: WorkspaceDashboardSummary;
  workflowSummaries: WorkflowSummary[];
  serversHealth: ServerHealthSummary[];
} {
  const activeWfs = workflows.filter((w) => !w.archivedAt);
  const workflowSummaries = activeWfs.map((w) => buildLocalWorkflowSummary(w, servers, runs));
  const cutoff24h = Date.now() - 24 * 60 * 60 * 1000;

  const runs24h = runs.filter((r) => new Date(r.startedAt).getTime() >= cutoff24h);
  const summary: WorkspaceDashboardSummary = {
    runningNow: runs.filter((r) => r.status === 'running' || r.status === 'paused').length,
    queuedNow: runs.filter((r) => r.status === 'queued').length,
    completed24h: runs24h.filter((r) => r.status === 'done').length,
    failed24h: runs24h.filter((r) => r.status === 'failed').length,
    newFindings24h: runs24h.reduce((acc, r) => acc + (r.counts?.findings ?? 0), 0),
    serversOnline: servers.filter((s) => s.status === 'online').length,
    serversTotal: servers.length,
  };

  const serversHealth: ServerHealthSummary[] = servers.map((s) => ({
    serverId: s.id,
    name: s.name,
    host: s.host,
    status: s.status,
    runningJobs: 0,
    queuedJobs: 0,
    maxConcurrency: s.maxConcurrency,
    latencyMs: s.latencyMs,
    loadLabel: s.status === 'online' ? 'idle' : s.status,
  }));

  return { summary, workflowSummaries, serversHealth };
}

export function createLocalWorkflowRecord(
  workspaceId: string,
  input: { name: string; description?: string; targetLabel?: string; templateId?: string },
): WorkflowGraph {
  const now = new Date().toISOString();
  const id = `wf-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  const target = (input.targetLabel ?? '').trim().replace(/^\*\./, '');

  if (input.templateId) {
    const tpl = buildTemplates().find((t) => t.id === input.templateId);
    if (tpl) {
      const nodes = tpl.nodes.map((n) => ({
        ...n,
        data: {
          ...n.data,
          serverId: null,
          config:
            n.data.type === 'target' && target
              ? { ...n.data.config, targets: target }
              : { ...n.data.config },
        },
      }));
      const scopeIn = target ? [`*.${target}`, target] : [...tpl.scope.inScope];
      const settings = createDefaultWorkflowSettings(target || tpl.scope.inScope[0] || '');
      settings.scopeIn = scopeIn;
      settings.scopeOut = [...tpl.scope.outOfScope];
      return {
        id,
        workspaceId,
        name: input.name.trim() || tpl.name,
        description: input.description?.trim() ?? tpl.description,
        targetLabel: target || scopeIn[0] || '',
        nodes,
        edges: tpl.edges.map((e) => ({ ...e })),
        scope: {
          inScope: scopeIn,
          outOfScope: [...tpl.scope.outOfScope],
          notes: tpl.scope.notes ?? '',
          authorized: false,
          authorizedAt: null,
          authorizedBy: null,
        },
        settings,
        revision: 1,
        createdAt: now,
        updatedAt: now,
        archivedAt: null,
      };
    }
  }

  const settings = createDefaultWorkflowSettings(target);
  const scope: ScopeConfig = {
    inScope: settings.scopeIn,
    outOfScope: [],
    notes: '',
    authorized: false,
    authorizedAt: null,
    authorizedBy: null,
  };

  return {
    id,
    workspaceId,
    name: input.name.trim() || 'Untitled workflow',
    description: input.description?.trim() ?? '',
    targetLabel: target,
    nodes: [],
    edges: [],
    scope,
    settings,
    revision: 1,
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
  };
}

export function importLocalWorkflowRecord(
  workspaceId: string,
  rawJson: string,
): { workflow: WorkflowGraph; unknownNodeTypes: string[] } {
  const parsed = parseAndPreviewWorkflowImport(rawJson);
  if (!parsed.valid || !parsed.sanitized || !parsed.preview) {
    throw new Error(parsed.error ?? 'Invalid workflow JSON');
  }
  const now = new Date().toISOString();
  const id = `wf-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  const settings = createDefaultWorkflowSettings(parsed.sanitized.targetLabel);
  settings.scopeIn = parsed.sanitized.scope.inScope;
  settings.scopeOut = parsed.sanitized.scope.outOfScope;

  const workflow: WorkflowGraph = {
    id,
    workspaceId,
    name: parsed.sanitized.name,
    description: parsed.sanitized.description,
    targetLabel: parsed.sanitized.targetLabel,
    nodes: parsed.sanitized.nodes.map((n) => ({
      id: n.id,
      type: 'reconNode',
      position: n.position,
      data: {
        type: n.data.type,
        label: n.data.label,
        serverId: null,
        config: n.data.config,
      },
    })),
    edges: parsed.sanitized.edges,
    scope: parsed.sanitized.scope,
    settings,
    revision: 1,
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
  };

  return { workflow, unknownNodeTypes: parsed.preview.unknownNodeTypes };
}

export function createLocalWorkflowVersion(
  existing: WorkflowVersionRecord[],
  wf: WorkflowGraph,
  createdBy: WorkflowVersionRecord['createdBy'],
  hash: string,
  label: string | null = null,
): { version: WorkflowVersionRecord; list: WorkflowVersionRecord[] } {
  const maxNum = existing.reduce((m, v) => Math.max(m, v.number ?? v.revision ?? 0), 0);
  const nextNum = maxNum + 1;
  const snap = structuredClone(wf);
  const ver: WorkflowVersionRecord = {
    id: `ver-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    workspaceId: wf.workspaceId ?? '',
    workflowId: wf.id,
    number: nextNum,
    revision: nextNum,
    hash,
    label: label && label.trim() ? label.trim() : null,
    createdBy,
    trigger: createdBy,
    nodeCount: snap.nodes.length,
    edgeCount: snap.edges.length,
    runCount: 0,
    lastRunId: null,
    lastRunStatus: null,
    lastRunAt: null,
    createdAt: new Date().toISOString(),
    snapshot: snap,
    graph: snap,
  };
  return { version: ver, list: [ver, ...existing].slice(0, 20) };
}
