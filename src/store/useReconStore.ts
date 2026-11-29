import { create } from 'zustand';
import {
  isCloudUserVerified,
  saveWorkflowVersionToCloud,
  type CloudVersionTrigger,
  type CloudWorkflowVersionRecord,
} from '../firebase';
import { computeAutoLayout } from '../shared/dag';
import { getNodePlugin } from '../shared/nodes';
import type {
  ActivityEntry,
  AuditEntry,
  LogEntry,
  OnboardingSession,
  RateLimitDefaults,
  ReconItem,
  RunRecord,
  ScopeConfig,
  ServerHealthSummary,
  ServerRecord,
  WorkflowEdgeInstance,
  WorkflowGraph,
  WorkflowNodeInstance,
  WorkflowSettings,
  WorkflowSummary,
  WorkflowTemplate,
  WorkspaceDashboardSummary,
  WorkspaceRecord,
  WorkspaceUser,
} from '../shared/types';

export type AppView = 'workspace' | 'workflow' | 'servers' | 'runs' | 'templates' | 'settings';
export type WorkflowEditorTab = 'graph' | 'settings' | 'runs';
export type EdgeLineStyle = 'straight' | 'curved';

function loadInitialEdgeStyle(): EdgeLineStyle {
  try {
    const saved = window.localStorage.getItem('reconflow-edge-style');
    if (saved === 'curved' || saved === 'straight') return saved;
  } catch {
    // Ignore storage unavailability
  }
  return 'straight';
}

function updateUrlHash(hash: string): void {
  try {
    if (window.location.hash !== hash) {
      window.history.replaceState(null, '', hash);
    }
  } catch {
    // Ignore in restricted iframe origins
  }
}

interface HistoryEntry {
  nodes: WorkflowNodeInstance[];
  edges: WorkflowEdgeInstance[];
}

interface WorkspaceSnapshotResponse {
  workspace: WorkspaceRecord;
  summary: WorkspaceDashboardSummary;
  workflows: WorkflowSummary[];
  serversHealth: ServerHealthSummary[];
  activities: ActivityEntry[];
}

interface ReconStoreState {
  // Navigation & Theme
  view: AppView;
  workflowTab: WorkflowEditorTab;
  theme: 'dark' | 'light';
  edgeStyle: EdgeLineStyle;
  commandPaletteOpen: boolean;
  newWorkflowModalOpen: boolean;
  authModalOpen: boolean;
  pendingRunAction: (() => Promise<void>) | null;
  toast: { kind: 'ok' | 'err' | 'info'; message: string } | null;

  // Auth (in-memory Bearer token only — never localStorage)
  authToken: string | null;
  hasRegisteredUsers: boolean;
  previewMode: boolean;
  user: WorkspaceUser | null;

  // Workspace Data
  loading: boolean;
  workspace: WorkspaceRecord | null;
  workspaceSummary: WorkspaceDashboardSummary | null;
  workflowSummaries: WorkflowSummary[];
  workflows: WorkflowGraph[];
  serversHealth: ServerHealthSummary[];
  activities: ActivityEntry[];
  workspaceSseConnected: boolean;

  workflow: WorkflowGraph | null;
  selectedNodeId: string | null;
  servers: ServerRecord[];
  selectedServerId: string | null;
  runs: RunRecord[];
  activeRun: RunRecord | null;
  templates: WorkflowTemplate[];
  auditLogs: AuditEntry[];
  transportMode: 'mock' | 'ssh';
  rateLimits: RateLimitDefaults;

  // Undo / Redo, Unsaved Guard & Cloud Version History
  past: HistoryEntry[];
  future: HistoryEntry[];
  clipboardNode: WorkflowNodeInstance | null;
  hasUnsavedChanges: boolean;
  lastSavedWorkflowSnapshot: WorkflowGraph | null;
  pendingNavigationTarget: AppView | null;
  cloudHistoryOpen: boolean;

  // Onboarding live session
  onboardingSessions: Record<string, OnboardingSession>;
  onboardingModalServerId: string | null;

  // Console UI
  consoleOpen: boolean;
  consoleHeight: number;
  consoleTab: 'logs' | 'table' | 'tree' | 'graph' | 'findings' | 'diff';
  selectedLogNodeId: string | 'all';

  // Actions
  setView: (v: AppView) => void;
  setWorkflowTab: (tab: WorkflowEditorTab) => void;
  setTheme: (t: 'dark' | 'light') => void;
  setEdgeStyle: (style: EdgeLineStyle) => void;
  setCommandPaletteOpen: (open: boolean) => void;
  setNewWorkflowModalOpen: (open: boolean) => void;
  setCloudHistoryOpen: (open: boolean) => void;
  requestWorkflowExit: (target: AppView, opts?: { alwaysPrompt?: boolean }) => void;
  cancelWorkflowExit: () => void;
  confirmSaveAndExit: () => Promise<void>;
  discardChangesAndExit: () => void;
  restoreWorkflowFromCloudVersion: (version: CloudWorkflowVersionRecord) => Promise<void>;
  setToast: (toast: { kind: 'ok' | 'err' | 'info'; message: string } | null) => void;
  setConsoleOpen: (open: boolean) => void;
  setConsoleHeight: (h: number) => void;
  setConsoleTab: (tab: ReconStoreState['consoleTab']) => void;
  setSelectedLogNodeId: (id: string | 'all') => void;
  setSelectedNodeId: (id: string | null) => void;
  setSelectedServerId: (id: string | null) => void;
  setOnboardingModalServerId: (id: string | null) => void;
  closeAuthAckModal: () => void;

  // API & Lifecycle
  bootstrap: () => Promise<void>;
  applyHashRoute: () => Promise<void>;
  refreshWorkspaceSummary: () => Promise<void>;
  login: (email: string, password: string) => Promise<void>;
  register: (email: string, password: string) => Promise<void>;
  logout: () => Promise<void>;

  // Multi-Workflow Workspace Actions
  openWorkflow: (workflowId: string, tab?: WorkflowEditorTab) => Promise<void>;
  createWorkflow: (input: {
    name: string;
    description?: string;
    targetLabel?: string;
    templateId?: string;
  }) => Promise<WorkflowGraph>;
  duplicateWorkflow: (workflowId: string) => Promise<void>;
  archiveWorkflow: (workflowId: string) => Promise<void>;
  saveWorkflowSettings: (
    workflowId: string,
    payload: { name?: string; description?: string; targetLabel?: string; settings: WorkflowSettings },
  ) => Promise<void>;
  runWorkflowById: (workflowId: string) => Promise<void>;
  pauseRunById: (runId: string) => Promise<void>;
  resumeRunById: (runId: string) => Promise<void>;
  stopRunById: (runId: string) => Promise<void>;
  retryRunFromFailedNode: (runId: string) => Promise<void>;

  // Workflow mutations
  setNodesAndEdges: (nodes: WorkflowNodeInstance[], edges: WorkflowEdgeInstance[], pushHistory?: boolean) => void;
  addNode: (type: string, position?: { x: number; y: number }) => void;
  updateNodeConfig: (nodeId: string, patch: Record<string, unknown>) => void;
  updateNodeServer: (nodeId: string, serverId: string | null) => void;
  updateNodeLabel: (nodeId: string, label: string) => void;
  deleteNode: (nodeId: string) => void;
  copySelectedNode: () => void;
  pasteNode: () => void;
  undo: () => void;
  redo: () => void;
  autoLayout: () => void;
  updateScope: (patch: Partial<ScopeConfig>) => void;
  acknowledgeAuthorization: () => Promise<void>;
  loadTemplate: (templateId: string) => void;
  importWorkflowJson: (jsonText: string) => void;
  saveWorkflowNow: (opts?: {
    notify?: boolean;
    versionLabel?: string;
    trigger?: CloudVersionTrigger;
    skipCloud?: boolean;
  }) => Promise<void>;

  // Execution
  runWorkflow: (opts?: { mode?: 'all' | 'from_node' | 'single_node'; targetNodeId?: string; pinnedInput?: ReconItem[] }) => Promise<void>;
  pauseActiveRun: () => Promise<void>;
  resumeActiveRun: () => Promise<void>;
  stopActiveRun: () => Promise<void>;
  selectRun: (runId: string) => void;

  // Servers & Onboarding
  addServer: (payload: Record<string, unknown>) => Promise<ServerRecord>;
  replaceServerSecret: (serverId: string, payload: { authType: 'private_key' | 'password'; secret: string; passphrase: string }) => Promise<void>;
  deleteServer: (serverId: string) => Promise<void>;
  startOnboarding: (serverId: string, fromStepIndex?: number) => Promise<void>;
  checkServerTools: (serverId: string) => Promise<void>;
  updateServerTool: (serverId: string, binary: string) => Promise<void>;

  // Settings
  updateWorkspaceSettings: (patch: Partial<{ transportMode: 'mock' | 'ssh'; rateLimits: RateLimitDefaults }>) => Promise<void>;
  refreshAuditLogs: () => Promise<void>;
}

let saveTimer: ReturnType<typeof setTimeout> | null = null;
let runStreamAbort: AbortController | null = null;
let onboardStreamAbort: AbortController | null = null;
let workspaceStreamAbort: AbortController | null = null;
let workspacePollTimer: ReturnType<typeof setInterval> | null = null;

async function apiFetch<T>(
  url: string,
  options: RequestInit = {},
  token?: string | null,
): Promise<T> {
  const headers: Record<string, string> = {
    'X-Requested-With': 'ReconFlow',
    ...(options.body ? { 'Content-Type': 'application/json' } : {}),
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...((options.headers as Record<string, string> | undefined) ?? {}),
  };
  const res = await fetch(url, { ...options, headers });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

async function consumeSseStream(
  url: string,
  token: string | null,
  signal: AbortSignal,
  onMessage: (data: unknown) => void,
  onOpen?: () => void,
  onClose?: () => void,
): Promise<void> {
  const headers: Record<string, string> = {
    Accept: 'text/event-stream',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
  try {
    const resp = await fetch(url, { headers, signal });
    if (!resp.ok || !resp.body) {
      onClose?.();
      return;
    }
    onOpen?.();
    const reader = resp.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const frames = buffer.split('\n\n');
      buffer = frames.pop() ?? '';
      for (const frame of frames) {
        for (const line of frame.split('\n')) {
          if (line.startsWith('data: ')) {
            try {
              onMessage(JSON.parse(line.slice(6)));
            } catch {
              // ignore malformed chunk
            }
          }
        }
      }
    }
  } catch {
    // Stream aborted or disconnected
  } finally {
    onClose?.();
  }
}

export const useReconStore = create<ReconStoreState>((set, get) => {
  const showToast = (kind: 'ok' | 'err' | 'info', message: string) => {
    set({ toast: { kind, message } });
    setTimeout(() => {
      if (get().toast?.message === message) set({ toast: null });
    }, 4500);
  };

  const attachRunStream = (runId: string) => {
    runStreamAbort?.abort();
    runStreamAbort = new AbortController();
    void consumeSseStream(
      `/api/runs/${encodeURIComponent(runId)}/stream`,
      get().authToken,
      runStreamAbort.signal,
      (rawEvt) => {
        const evt = rawEvt as { type: string; runId: string; payload: unknown };
        const current = get().activeRun;
        if (!current || current.id !== evt.runId) return;

        if (evt.type === 'snapshot') {
          const snap = evt.payload as RunRecord;
          set({
            activeRun: snap,
            runs: [snap, ...get().runs.filter((r) => r.id !== snap.id)],
          });
          if (snap.status === 'done' || snap.status === 'failed' || snap.status === 'stopped') {
            void apiFetch<{ servers: ServerRecord[] }>('/api/servers', {}, get().authToken)
              .then((s) => set({ servers: s.servers }))
              .catch(() => {});
            void get().refreshAuditLogs();
          }
        } else if (evt.type === 'log') {
          const entry = evt.payload as LogEntry;
          const nr = current.nodeResults[entry.nodeId];
          if (!nr) return;
          if (nr.logs.some((l) => l.id === entry.id)) return;
          set({
            activeRun: {
              ...current,
              nodeResults: {
                ...current.nodeResults,
                [entry.nodeId]: { ...nr, logs: [...nr.logs, entry] },
              },
            },
          });
        } else if (evt.type === 'node_update') {
          const patch = evt.payload as {
            nodeId: string;
            runProgress?: number;
            runEtaSec?: number | null;
            runCounts?: RunRecord['counts'];
          } & Partial<RunRecord['nodeResults'][string]>;
          const nr = current.nodeResults[patch.nodeId];
          if (!nr) return;
          set({
            activeRun: {
              ...current,
              progress: patch.runProgress ?? current.progress,
              etaSec: patch.runEtaSec !== undefined ? patch.runEtaSec : current.etaSec,
              counts: patch.runCounts ?? current.counts,
              nodeResults: {
                ...current.nodeResults,
                [patch.nodeId]: { ...nr, ...patch },
              },
            },
          });
        } else if (evt.type === 'run_status') {
          const st = (evt.payload as { status: RunRecord['status'] }).status;
          set({ activeRun: { ...current, status: st } });
        }
      },
    );
  };

  const startWorkspaceStream = () => {
    workspaceStreamAbort?.abort();
    workspaceStreamAbort = new AbortController();
    const signal = workspaceStreamAbort.signal;

    const connect = () => {
      if (signal.aborted) return;
      void consumeSseStream(
        '/api/workspace/stream',
        get().authToken,
        signal,
        (rawEvt) => {
          const evt = rawEvt as { type: string; payload: unknown };
          if (evt.type === 'workspace_snapshot') {
            const snap = evt.payload as WorkspaceSnapshotResponse;
            set({
              workspace: snap.workspace,
              workspaceSummary: snap.summary,
              workflowSummaries: snap.workflows,
              serversHealth: snap.serversHealth,
              activities: snap.activities,
            });
          } else if (evt.type === 'workflow_update') {
            const data = evt.payload as {
              workflow: WorkflowSummary;
              summary: WorkspaceDashboardSummary;
              serversHealth: ServerHealthSummary[];
            };
            const list = get().workflowSummaries;
            const exists = list.some((w) => w.id === data.workflow.id);
            const nextList = data.workflow.archivedAt
              ? list.filter((w) => w.id !== data.workflow.id)
              : exists
                ? list.map((w) => (w.id === data.workflow.id ? data.workflow : w))
                : [data.workflow, ...list];
            set({
              workflowSummaries: nextList,
              workspaceSummary: data.summary,
              serversHealth: data.serversHealth,
            });
          } else if (evt.type === 'activity') {
            const act = evt.payload as ActivityEntry;
            const existing = get().activities;
            if (!existing.some((a) => a.id === act.id)) {
              set({ activities: [act, ...existing].slice(0, 40) });
            }
          } else if (evt.type === 'servers_health') {
            set({ serversHealth: evt.payload as ServerHealthSummary[] });
          }
        },
        () => set({ workspaceSseConnected: true }),
        () => {
          set({ workspaceSseConnected: false });
          if (!signal.aborted) {
            setTimeout(connect, 3000);
          }
        },
      );
    };

    connect();

    // Fallback polling when SSE is temporarily disconnected
    if (workspacePollTimer) clearInterval(workspacePollTimer);
    workspacePollTimer = setInterval(() => {
      if (!get().workspaceSseConnected && !get().loading) {
        void get().refreshWorkspaceSummary();
      }
    }, 5000);
  };

  return {
    view: 'workspace',
    workflowTab: 'graph',
    theme: 'dark',
    edgeStyle: loadInitialEdgeStyle(),
    commandPaletteOpen: false,
    newWorkflowModalOpen: false,
    authModalOpen: false,
    pendingRunAction: null,
    toast: null,

    authToken: null,
    hasRegisteredUsers: false,
    previewMode: true,
    user: null,

    loading: true,
    workspace: null,
    workspaceSummary: null,
    workflowSummaries: [],
    workflows: [],
    serversHealth: [],
    activities: [],
    workspaceSseConnected: false,

    workflow: null,
    selectedNodeId: null,
    servers: [],
    selectedServerId: null,
    runs: [],
    activeRun: null,
    templates: [],
    auditLogs: [],
    transportMode: 'mock',
    rateLimits: {
      subfinderRate: 50,
      nucleiRate: 75,
      nucleiConcurrency: 20,
      gauThreads: 5,
      httpxThreads: 30,
      defaultTimeoutSec: 300,
      maxOutputMb: 25,
      perServerConcurrency: 3,
    },

    past: [],
    future: [],
    clipboardNode: null,
    hasUnsavedChanges: false,
    lastSavedWorkflowSnapshot: null,
    pendingNavigationTarget: null,
    cloudHistoryOpen: false,

    onboardingSessions: {},
    onboardingModalServerId: null,

    consoleOpen: true,
    consoleHeight: 245,
    consoleTab: 'logs',
    selectedLogNodeId: 'all',

    setView: (view) => {
      set({ view, pendingNavigationTarget: null });
      if (view === 'workflow' && get().workflow) {
        const tab = get().workflowTab;
        updateUrlHash(tab === 'graph' ? `#workflow/${get().workflow!.id}` : `#workflow/${get().workflow!.id}/${tab}`);
      } else {
        updateUrlHash(`#${view}`);
      }
    },
    setWorkflowTab: (workflowTab) => {
      set({ workflowTab });
      const wf = get().workflow;
      if (wf && get().view === 'workflow') {
        updateUrlHash(workflowTab === 'graph' ? `#workflow/${wf.id}` : `#workflow/${wf.id}/${workflowTab}`);
      }
    },
    setTheme: (theme) => {
      document.documentElement.classList.toggle('dark', theme === 'dark');
      set({ theme });
    },
    setEdgeStyle: (edgeStyle) => {
      try {
        window.localStorage.setItem('reconflow-edge-style', edgeStyle);
      } catch {
        // Ignore storage unavailability
      }
      set({ edgeStyle });
      showToast('info', `Connector style switched to ${edgeStyle === 'curved' ? 'curved' : 'straight'} lines`);
    },
    setCommandPaletteOpen: (commandPaletteOpen) => set({ commandPaletteOpen }),
    setNewWorkflowModalOpen: (newWorkflowModalOpen) => set({ newWorkflowModalOpen }),
    setCloudHistoryOpen: (cloudHistoryOpen) => set({ cloudHistoryOpen }),
    requestWorkflowExit: (target, opts) => {
      const { view, workflow, hasUnsavedChanges } = get();
      if (view === 'workflow' && workflow && (opts?.alwaysPrompt || hasUnsavedChanges)) {
        set({ pendingNavigationTarget: target });
        return;
      }
      get().setView(target);
    },
    cancelWorkflowExit: () => set({ pendingNavigationTarget: null }),
    confirmSaveAndExit: async () => {
      const target = get().pendingNavigationTarget;
      await get().saveWorkflowNow({
        notify: true,
        versionLabel: 'Saved before leaving editor',
        trigger: 'pre_navigate',
      });
      set({ pendingNavigationTarget: null });
      if (target) {
        get().setView(target);
      }
    },
    discardChangesAndExit: () => {
      const { pendingNavigationTarget, lastSavedWorkflowSnapshot, workflow } = get();
      if (saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = null;
      }
      if (lastSavedWorkflowSnapshot && workflow && lastSavedWorkflowSnapshot.id === workflow.id) {
        const restored = structuredClone(lastSavedWorkflowSnapshot);
        set({
          workflow: restored,
          workflows: get().workflows.map((w) => (w.id === restored.id ? restored : w)),
          hasUnsavedChanges: false,
          past: [],
          future: [],
          selectedNodeId: null,
          pendingNavigationTarget: null,
        });
      } else {
        set({
          hasUnsavedChanges: false,
          pendingNavigationTarget: null,
        });
      }
      showToast('info', 'Discarded unsaved workflow changes');
      if (pendingNavigationTarget) {
        get().setView(pendingNavigationTarget);
      }
    },
    restoreWorkflowFromCloudVersion: async (version) => {
      const wf = get().workflow;
      if (!wf) return;
      const previousState: HistoryEntry = {
        nodes: structuredClone(wf.nodes),
        edges: structuredClone(wf.edges),
      };
      const restoredSettings: WorkflowSettings | undefined = wf.settings
        ? {
            ...wf.settings,
            scopeIn: [...version.scope.inScope],
            scopeOut: [...version.scope.outOfScope],
            schedule: version.settings.schedule,
            defaultRate: version.settings.defaultRate,
            concurrencyPerServer: version.settings.concurrencyPerServer,
            nodeTimeoutMin: version.settings.nodeTimeoutMin,
            runTimeoutMin: version.settings.runTimeoutMin,
            notifyOnNew: version.settings.notifyOnNew,
          }
        : undefined;
      const restoredWorkflow: WorkflowGraph = {
        ...wf,
        name: version.name || wf.name,
        description: version.description,
        targetLabel: version.targetLabel,
        nodes: structuredClone(version.nodes),
        edges: structuredClone(version.edges),
        scope: {
          ...wf.scope,
          inScope: [...version.scope.inScope],
          outOfScope: [...version.scope.outOfScope],
          notes: version.scope.notes,
          authorized: version.scope.authorized,
        },
        settings: restoredSettings,
        updatedAt: new Date().toISOString(),
      };
      set({
        workflow: restoredWorkflow,
        selectedNodeId: null,
        past: [...get().past.slice(-24), previousState],
        future: [],
        hasUnsavedChanges: true,
      });
      await get().saveWorkflowNow({
        notify: false,
        versionLabel: `Restored from v${version.versionNumber}`,
        trigger: 'restore',
      });
      showToast('ok', `Restored cloud version v${version.versionNumber} ("${version.label}")`);
    },
    setToast: (toast) => set({ toast }),
    setConsoleOpen: (consoleOpen) => set({ consoleOpen }),
    setConsoleHeight: (consoleHeight) => set({ consoleHeight: Math.max(140, Math.min(540, consoleHeight)) }),
    setConsoleTab: (consoleTab) => set({ consoleTab }),
    setSelectedLogNodeId: (selectedLogNodeId) => set({ selectedLogNodeId }),
    setSelectedNodeId: (selectedNodeId) => set({ selectedNodeId }),
    setSelectedServerId: (selectedServerId) => set({ selectedServerId }),
    setOnboardingModalServerId: (onboardingModalServerId) => set({ onboardingModalServerId }),
    closeAuthAckModal: () => set({ authModalOpen: false, pendingRunAction: null }),

    refreshWorkspaceSummary: async () => {
      try {
        const snap = await apiFetch<WorkspaceSnapshotResponse>('/api/workspace/summary', {}, get().authToken);
        set({
          workspace: snap.workspace,
          workspaceSummary: snap.summary,
          workflowSummaries: snap.workflows,
          serversHealth: snap.serversHealth,
          activities: snap.activities,
        });
      } catch {
        // ignore transient refresh error
      }
    },

    applyHashRoute: async () => {
      const hash = window.location.hash.replace(/^#\/?/, '').trim();
      if (!hash || hash === 'workspace') {
        set({ view: 'workspace' });
        return;
      }
      if (hash === 'servers' || hash === 'runs' || hash === 'templates' || hash === 'settings') {
        set({ view: hash });
        return;
      }
      if (hash.startsWith('workflow/')) {
        const parts = hash.split('/');
        const wfId = parts[1];
        const subTab = parts[2] === 'settings' || parts[2] === 'runs' ? parts[2] : 'graph';
        if (wfId) {
          await get().openWorkflow(wfId, subTab);
        }
        return;
      }
      if (hash.startsWith('run/')) {
        const runId = hash.slice(4);
        if (runId) {
          try {
            const res = await apiFetch<{ run: RunRecord }>(`/api/runs/${encodeURIComponent(runId)}`, {}, get().authToken);
            const wf = get().workflows.find((w) => w.id === res.run.workflowId) ?? res.run.graphSnapshot;
            set({
              workflow: wf,
              activeRun: res.run,
              runs: [res.run, ...get().runs.filter((r) => r.id !== res.run.id)],
              view: 'workflow',
              workflowTab: 'graph',
              consoleOpen: true,
            });
            if (res.run.status === 'running' || res.run.status === 'paused' || res.run.status === 'queued') {
              attachRunStream(res.run.id);
            }
          } catch {
            // ignore missing run
          }
        }
      }
    },

    bootstrap: async () => {
      set({ loading: true });
      try {
        const status = await apiFetch<{
          hasRegisteredUsers: boolean;
          authenticated: boolean;
          previewMode: boolean;
          user: WorkspaceUser | null;
        }>('/api/auth/status', {}, get().authToken);

        set({
          hasRegisteredUsers: status.hasRegisteredUsers,
          previewMode: status.previewMode,
          user: status.user,
        });

        if (!status.authenticated) {
          set({ loading: false });
          return;
        }

        const data = await apiFetch<{
          user: WorkspaceUser;
          workspace: WorkspaceRecord;
          workspaceSnapshot: WorkspaceSnapshotResponse;
          servers: ServerRecord[];
          workflows: WorkflowGraph[];
          runs: RunRecord[];
          settings: { transportMode: 'mock' | 'ssh'; rateLimits: RateLimitDefaults };
          auditLogs: AuditEntry[];
          templates: WorkflowTemplate[];
        }>('/api/bootstrap', {}, get().authToken);

        const wf = data.workflows[0] ?? null;
        set({
          user: data.user,
          workspace: data.workspace,
          workspaceSummary: data.workspaceSnapshot.summary,
          workflowSummaries: data.workspaceSnapshot.workflows,
          serversHealth: data.workspaceSnapshot.serversHealth,
          activities: data.workspaceSnapshot.activities,
          servers: data.servers,
          selectedServerId: data.servers[0]?.id ?? null,
          workflows: data.workflows,
          workflow: wf,
          lastSavedWorkflowSnapshot: wf ? structuredClone(wf) : null,
          hasUnsavedChanges: false,
          pendingNavigationTarget: null,
          runs: data.runs,
          activeRun: wf ? (data.runs.find((r) => r.workflowId === wf.id) ?? null) : (data.runs[0] ?? null),
          templates: data.templates,
          auditLogs: data.auditLogs,
          transportMode: data.settings.transportMode,
          rateLimits: data.settings.rateLimits,
          loading: false,
        });

        startWorkspaceStream();
        await get().applyHashRoute();
      } catch (err) {
        set({ loading: false });
        showToast('err', err instanceof Error ? err.message : 'Failed to load workspace');
      }
    },

    login: async (email, password) => {
      const res = await apiFetch<{ token: string; user: WorkspaceUser }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password }),
      });
      set({ authToken: res.token, user: res.user, previewMode: false, hasRegisteredUsers: true });
      await get().bootstrap();
      showToast('ok', `Signed in as ${res.user.email}`);
    },

    register: async (email, password) => {
      const res = await apiFetch<{ token: string; user: WorkspaceUser }>('/api/auth/register', {
        method: 'POST',
        body: JSON.stringify({ email, password }),
      });
      set({ authToken: res.token, user: res.user, previewMode: false, hasRegisteredUsers: true });
      await get().bootstrap();
      showToast('ok', `Workspace claimed by ${res.user.email}`);
    },

    logout: async () => {
      workspaceStreamAbort?.abort();
      try {
        await apiFetch('/api/auth/logout', { method: 'POST' }, get().authToken);
      } catch {
        // ignore
      }
      set({ authToken: null, user: null });
      await get().bootstrap();
      showToast('info', 'Signed out');
    },

    openWorkflow: async (workflowId, tab = 'graph') => {
      try {
        const res = await apiFetch<{
          workflow: WorkflowGraph;
          summary: WorkflowSummary;
          runs: RunRecord[];
        }>(`/api/workflows/${encodeURIComponent(workflowId)}`, {}, get().authToken);
        const latest = res.runs[0] ?? null;
        set({
          workflow: res.workflow,
          lastSavedWorkflowSnapshot: structuredClone(res.workflow),
          hasUnsavedChanges: false,
          pendingNavigationTarget: null,
          workflows: [res.workflow, ...get().workflows.filter((w) => w.id !== res.workflow.id)],
          selectedNodeId: null,
          past: [],
          future: [],
          activeRun: latest,
          runs: [
            ...res.runs,
            ...get().runs.filter((r) => !res.runs.some((nr) => nr.id === r.id)),
          ],
          view: 'workflow',
          workflowTab: tab,
        });
        updateUrlHash(tab === 'graph' ? `#workflow/${workflowId}` : `#workflow/${workflowId}/${tab}`);
        if (latest && (latest.status === 'running' || latest.status === 'paused' || latest.status === 'queued')) {
          attachRunStream(latest.id);
        }
      } catch (err) {
        showToast('err', err instanceof Error ? err.message : 'Unable to open workflow');
      }
    },

    createWorkflow: async (input) => {
      const res = await apiFetch<{ workflow: WorkflowGraph; summary: WorkflowSummary }>(
        '/api/workflows',
        { method: 'POST', body: JSON.stringify(input) },
        get().authToken,
      );
      set({
        workflows: [res.workflow, ...get().workflows],
        workflowSummaries: [res.summary, ...get().workflowSummaries.filter((w) => w.id !== res.summary.id)],
        newWorkflowModalOpen: false,
      });
      showToast('ok', `Created workflow "${res.workflow.name}"`);
      return res.workflow;
    },

    duplicateWorkflow: async (workflowId) => {
      try {
        const res = await apiFetch<{ workflow: WorkflowGraph; summary: WorkflowSummary }>(
          `/api/workflows/${encodeURIComponent(workflowId)}/duplicate`,
          { method: 'POST' },
          get().authToken,
        );
        set({
          workflows: [res.workflow, ...get().workflows],
          workflowSummaries: [res.summary, ...get().workflowSummaries.filter((w) => w.id !== res.summary.id)],
        });
        showToast('ok', `Duplicated "${res.workflow.name}"`);
      } catch (err) {
        showToast('err', err instanceof Error ? err.message : 'Failed to duplicate workflow');
      }
    },

    archiveWorkflow: async (workflowId) => {
      try {
        await apiFetch(
          `/api/workflows/${encodeURIComponent(workflowId)}/archive`,
          { method: 'POST', body: JSON.stringify({ archived: true }) },
          get().authToken,
        );
        set({
          workflowSummaries: get().workflowSummaries.filter((w) => w.id !== workflowId),
          workflows: get().workflows.filter((w) => w.id !== workflowId),
        });
        if (get().workflow?.id === workflowId) {
          set({ view: 'workspace' });
          updateUrlHash('#workspace');
        }
        showToast('info', 'Workflow archived');
      } catch (err) {
        showToast('err', err instanceof Error ? err.message : 'Failed to archive workflow');
      }
    },

    saveWorkflowSettings: async (workflowId, payload) => {
      const res = await apiFetch<{ workflow: WorkflowGraph; summary: WorkflowSummary }>(
        `/api/workflows/${encodeURIComponent(workflowId)}/settings`,
        { method: 'PUT', body: JSON.stringify(payload) },
        get().authToken,
      );
      const isCurrent = get().workflow?.id === workflowId;
      set({
        workflow: isCurrent ? res.workflow : get().workflow,
        lastSavedWorkflowSnapshot: isCurrent ? structuredClone(res.workflow) : get().lastSavedWorkflowSnapshot,
        hasUnsavedChanges: isCurrent ? false : get().hasUnsavedChanges,
        workflows: [res.workflow, ...get().workflows.filter((w) => w.id !== workflowId)],
        workflowSummaries: get().workflowSummaries.map((w) => (w.id === workflowId ? res.summary : w)),
      });
      showToast('ok', `Saved settings for "${res.workflow.name}"`);
    },

    runWorkflowById: async (workflowId) => {
      const summary = get().workflowSummaries.find((w) => w.id === workflowId);
      if (summary && !summary.authorized) {
        await get().openWorkflow(workflowId, 'settings');
        showToast('info', `Tick "I am authorised to test these targets" before running "${summary.name}".`);
        return;
      }
      try {
        const res = await apiFetch<{ run: RunRecord; summary: WorkflowSummary }>(
          `/api/workflows/${encodeURIComponent(workflowId)}/run`,
          { method: 'POST' },
          get().authToken,
        );
        set({
          runs: [res.run, ...get().runs.filter((r) => r.id !== res.run.id)],
          workflowSummaries: get().workflowSummaries.map((w) => (w.id === workflowId ? res.summary : w)),
        });
        if (get().workflow?.id === workflowId) {
          set({ activeRun: res.run });
          attachRunStream(res.run.id);
        }
        showToast('ok', `Started "${res.summary.name}"`);
      } catch (err) {
        showToast('err', err instanceof Error ? err.message : 'Unable to start workflow');
      }
    },

    pauseRunById: async (runId) => {
      await apiFetch(`/api/runs/${encodeURIComponent(runId)}/pause`, { method: 'POST' }, get().authToken);
    },

    resumeRunById: async (runId) => {
      await apiFetch(`/api/runs/${encodeURIComponent(runId)}/resume`, { method: 'POST' }, get().authToken);
    },

    stopRunById: async (runId) => {
      await apiFetch(`/api/runs/${encodeURIComponent(runId)}/stop`, { method: 'POST' }, get().authToken);
      showToast('info', 'Stop signal sent (SIGTERM -> SIGKILL)');
    },

    retryRunFromFailedNode: async (runId) => {
      try {
        const res = await apiFetch<{ run: RunRecord }>(
          `/api/runs/${encodeURIComponent(runId)}/retry`,
          { method: 'POST' },
          get().authToken,
        );
        set({
          runs: [res.run, ...get().runs.filter((r) => r.id !== res.run.id)],
        });
        if (get().workflow?.id === res.run.workflowId) {
          set({ activeRun: res.run, consoleOpen: true });
          attachRunStream(res.run.id);
        }
        showToast('ok', `Retrying "${res.run.workflowName}" from failed node`);
      } catch (err) {
        showToast('err', err instanceof Error ? err.message : 'Unable to retry run');
      }
    },

    setNodesAndEdges: (nodes, edges, pushHistory = true) => {
      const wf = get().workflow;
      if (!wf) return;
      const past = pushHistory
        ? [...get().past.slice(-24), { nodes: wf.nodes, edges: wf.edges }]
        : get().past;
      set({
        workflow: { ...wf, nodes, edges, updatedAt: new Date().toISOString() },
        past,
        future: pushHistory ? [] : get().future,
        hasUnsavedChanges: true,
      });
    },

    addNode: (type, position) => {
      const wf = get().workflow;
      const plugin = getNodePlugin(type);
      if (!wf || !plugin) return;
      const id = `n-${Date.now().toString(36).slice(-4)}-${Math.floor(Math.random() * 90 + 10)}`;
      const defaultSrv = plugin.requiresServer
        ? (wf.settings?.defaultServerId ?? get().servers[0]?.id ?? null)
        : null;
      const idx = wf.nodes.length;
      const node: WorkflowNodeInstance = {
        id,
        type: 'reconNode',
        position: position ?? { x: 140 + (idx % 5) * 60, y: 110 + (idx % 4) * 55 },
        data: {
          type,
          label: plugin.label,
          serverId: defaultSrv,
          config: structuredClone(plugin.defaultConfig),
        },
      };
      get().setNodesAndEdges([...wf.nodes, node], wf.edges, true);
      set({ selectedNodeId: id });
    },

    updateNodeConfig: (nodeId, patch) => {
      const wf = get().workflow;
      if (!wf) return;
      const nodes = wf.nodes.map((n) =>
        n.id === nodeId ? { ...n, data: { ...n.data, config: { ...n.data.config, ...patch } } } : n,
      );
      get().setNodesAndEdges(nodes, wf.edges, false);
    },

    updateNodeServer: (nodeId, serverId) => {
      const wf = get().workflow;
      if (!wf) return;
      const nodes = wf.nodes.map((n) =>
        n.id === nodeId ? { ...n, data: { ...n.data, serverId } } : n,
      );
      get().setNodesAndEdges(nodes, wf.edges, true);
    },

    updateNodeLabel: (nodeId, label) => {
      const wf = get().workflow;
      if (!wf) return;
      const nodes = wf.nodes.map((n) =>
        n.id === nodeId ? { ...n, data: { ...n.data, label } } : n,
      );
      get().setNodesAndEdges(nodes, wf.edges, false);
    },

    deleteNode: (nodeId) => {
      const wf = get().workflow;
      if (!wf) return;
      const nodes = wf.nodes.filter((n) => n.id !== nodeId);
      const edges = wf.edges.filter((e) => e.source !== nodeId && e.target !== nodeId);
      get().setNodesAndEdges(nodes, edges, true);
      if (get().selectedNodeId === nodeId) set({ selectedNodeId: null });
    },

    copySelectedNode: () => {
      const wf = get().workflow;
      const sel = get().selectedNodeId;
      if (!wf || !sel) return;
      const found = wf.nodes.find((n) => n.id === sel);
      if (found) {
        set({ clipboardNode: structuredClone(found) });
        showToast('info', `Copied "${found.data.label}"`);
      }
    },

    pasteNode: () => {
      const wf = get().workflow;
      const clip = get().clipboardNode;
      if (!wf || !clip) return;
      const id = `n-${Date.now().toString(36).slice(-4)}-${Math.floor(Math.random() * 90 + 10)}`;
      const cloned: WorkflowNodeInstance = {
        ...structuredClone(clip),
        id,
        position: { x: clip.position.x + 48, y: clip.position.y + 48 },
      };
      get().setNodesAndEdges([...wf.nodes, cloned], wf.edges, true);
      set({ selectedNodeId: id });
    },

    undo: () => {
      const { past, workflow } = get();
      if (!workflow || past.length === 0) return;
      const prev = past[past.length - 1]!;
      set({
        workflow: { ...workflow, nodes: prev.nodes, edges: prev.edges },
        past: past.slice(0, -1),
        future: [{ nodes: workflow.nodes, edges: workflow.edges }, ...get().future.slice(0, 24)],
        hasUnsavedChanges: true,
      });
    },

    redo: () => {
      const { future, workflow } = get();
      if (!workflow || future.length === 0) return;
      const next = future[0]!;
      set({
        workflow: { ...workflow, nodes: next.nodes, edges: next.edges },
        past: [...get().past.slice(-24), { nodes: workflow.nodes, edges: workflow.edges }],
        future: future.slice(1),
        hasUnsavedChanges: true,
      });
    },

    autoLayout: () => {
      const wf = get().workflow;
      if (!wf) return;
      const laidOut = computeAutoLayout(wf.nodes, wf.edges);
      get().setNodesAndEdges(laidOut, wf.edges, true);
      showToast('info', 'Auto-laid out workflow graph');
    },

    updateScope: (patch) => {
      const wf = get().workflow;
      if (!wf) return;
      const nextScope = { ...wf.scope, ...patch };
      const nextSettings: WorkflowSettings | undefined = wf.settings
        ? {
            ...wf.settings,
            scopeIn: nextScope.inScope,
            scopeOut: nextScope.outOfScope,
            authorizedAckAt: nextScope.authorized ? (nextScope.authorizedAt ?? new Date().toISOString()) : null,
            authorizedAckBy: nextScope.authorized ? nextScope.authorizedBy : null,
          }
        : undefined;
      set({
        workflow: { ...wf, scope: nextScope, settings: nextSettings, updatedAt: new Date().toISOString() },
        hasUnsavedChanges: true,
      });
    },

    acknowledgeAuthorization: async () => {
      const wf = get().workflow;
      if (!wf) return;
      const now = new Date().toISOString();
      const email = get().user?.email ?? 'researcher@reconflow.local';
      const updatedScope: ScopeConfig = {
        ...wf.scope,
        authorized: true,
        authorizedAt: now,
        authorizedBy: email,
      };
      const updatedSettings: WorkflowSettings | undefined = wf.settings
        ? { ...wf.settings, authorizedAckAt: now, authorizedAckBy: email }
        : undefined;
      set({ workflow: { ...wf, scope: updatedScope, settings: updatedSettings }, authModalOpen: false });
      await get().saveWorkflowNow();
      const pending = get().pendingRunAction;
      set({ pendingRunAction: null });
      if (pending) {
        await pending();
      }
    },

    loadTemplate: (templateId) => {
      const tpl = get().templates.find((t) => t.id === templateId);
      const cur = get().workflow;
      if (!tpl) return;
      const primarySrv = get().servers[0]?.id ?? null;
      const secondarySrv = get().servers[1]?.id ?? primarySrv;
      const remappedNodes = tpl.nodes.map((n) => {
        const plugin = getNodePlugin(n.data.type);
        if (!plugin?.requiresServer) return structuredClone(n);
        const targetSrv = n.data.serverId === 'srv-lab-02' ? secondarySrv : primarySrv;
        return { ...structuredClone(n), data: { ...structuredClone(n.data), serverId: targetSrv } };
      });
      const nextWf: WorkflowGraph = {
        ...(cur ?? {}),
        id: cur?.id ?? 'wf-main',
        name: cur?.name ?? tpl.name,
        description: tpl.description,
        nodes: remappedNodes,
        edges: structuredClone(tpl.edges),
        scope: cur?.scope.authorized ? cur.scope : structuredClone(tpl.scope),
        updatedAt: new Date().toISOString(),
      };
      set({
        workflow: nextWf,
        selectedNodeId: null,
        view: 'workflow',
        workflowTab: 'graph',
        past: [],
        future: [],
        hasUnsavedChanges: true,
      });
      updateUrlHash(`#workflow/${nextWf.id}`);
      showToast('ok', `Loaded template "${tpl.name}" (unsaved)`);
    },

    importWorkflowJson: (jsonText) => {
      try {
        const parsed = JSON.parse(jsonText) as WorkflowGraph;
        if (!Array.isArray(parsed.nodes) || !Array.isArray(parsed.edges)) {
          throw new Error('JSON must contain nodes and edges arrays.');
        }
        const cur = get().workflow;
        set({
          workflow: {
            ...parsed,
            id: cur?.id ?? parsed.id ?? 'wf-main',
            scope: parsed.scope ?? cur?.scope ?? {
              inScope: ['*.example.com'],
              outOfScope: [],
              notes: '',
              authorized: false,
              authorizedAt: null,
              authorizedBy: null,
            },
            updatedAt: new Date().toISOString(),
          },
          selectedNodeId: null,
          hasUnsavedChanges: true,
        });
        showToast('ok', `Imported workflow "${parsed.name || 'Untitled'}" (unsaved)`);
      } catch (err) {
        showToast('err', err instanceof Error ? err.message : 'Invalid workflow JSON');
      }
    },

    saveWorkflowNow: async (opts) => {
      const wf = get().workflow;
      if (!wf) return;
      if (saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = null;
      }
      try {
        const res = await apiFetch<{ workflow: WorkflowGraph; summary: WorkflowSummary }>(
          `/api/workflows/${encodeURIComponent(wf.id)}`,
          {
            method: 'PUT',
            body: JSON.stringify(wf),
          },
          get().authToken,
        );
        set({
          workflow: res.workflow,
          lastSavedWorkflowSnapshot: structuredClone(res.workflow),
          hasUnsavedChanges: false,
          workflows: [res.workflow, ...get().workflows.filter((w) => w.id !== res.workflow.id)],
          workflowSummaries: get().workflowSummaries.map((s) => (s.id === res.summary.id ? res.summary : s)),
        });

        let cloudSavedVersion: number | null = null;
        if (!opts?.skipCloud && isCloudUserVerified()) {
          try {
            const ver = await saveWorkflowVersionToCloud(res.workflow, {
              label: opts?.versionLabel ?? 'Manual save',
              trigger: opts?.trigger ?? 'manual',
            });
            cloudSavedVersion = ver.versionNumber;
          } catch (cloudErr) {
            showToast(
              'err',
              cloudErr instanceof Error
                ? `Saved locally, but cloud sync failed: ${cloudErr.message}`
                : 'Saved locally, but Firebase cloud version sync failed',
            );
            return;
          }
        }

        if (opts?.notify) {
          showToast(
            'ok',
            cloudSavedVersion !== null
              ? `Saved "${res.workflow.name}" (cloud v${cloudSavedVersion})`
              : `Saved workflow "${res.workflow.name}"`,
          );
        }
      } catch (err) {
        if (opts?.notify) {
          showToast('err', err instanceof Error ? err.message : 'Failed to save workflow');
        }
      }
    },

    runWorkflow: async (opts) => {
      const wf = get().workflow;
      if (!wf) return;

      if (!wf.scope.authorized) {
        set({
          authModalOpen: true,
          pendingRunAction: async () => {
            await get().runWorkflow(opts);
          },
        });
        return;
      }

      try {
        const res = await apiFetch<{ run: RunRecord }>(
          '/api/runs',
          {
            method: 'POST',
            body: JSON.stringify({
              graph: wf,
              mode: opts?.mode ?? 'all',
              targetNodeId: opts?.targetNodeId,
              pinnedInput: opts?.pinnedInput,
            }),
          },
          get().authToken,
        );

        set({
          activeRun: res.run,
          runs: [res.run, ...get().runs.filter((r) => r.id !== res.run.id)],
          consoleOpen: true,
          consoleTab: 'logs',
          selectedLogNodeId: opts?.targetNodeId ?? 'all',
          view: 'workflow',
          workflowTab: 'graph',
        });

        attachRunStream(res.run.id);
      } catch (err) {
        showToast('err', err instanceof Error ? err.message : 'Unable to start workflow');
      }
    },

    pauseActiveRun: async () => {
      const run = get().activeRun;
      if (!run) return;
      await get().pauseRunById(run.id);
    },

    resumeActiveRun: async () => {
      const run = get().activeRun;
      if (!run) return;
      await get().resumeRunById(run.id);
    },

    stopActiveRun: async () => {
      const run = get().activeRun;
      if (!run) return;
      await get().stopRunById(run.id);
    },

    selectRun: (runId) => {
      const found = get().runs.find((r) => r.id === runId);
      if (found) {
        const wf = get().workflows.find((w) => w.id === found.workflowId) ?? found.graphSnapshot;
        set({
          workflow: wf,
          activeRun: found,
          consoleOpen: true,
          view: 'workflow',
          workflowTab: 'graph',
        });
        updateUrlHash(`#run/${runId}`);
        if (found.status === 'running' || found.status === 'paused' || found.status === 'queued') {
          attachRunStream(found.id);
        }
      }
    },

    addServer: async (payload) => {
      const res = await apiFetch<{ server: ServerRecord }>(
        '/api/servers',
        { method: 'POST', body: JSON.stringify(payload) },
        get().authToken,
      );
      set({
        servers: [...get().servers, res.server],
        selectedServerId: res.server.id,
      });
      void get().refreshWorkspaceSummary();
      showToast('ok', `Added server "${res.server.name}" (credentials encrypted at rest)`);
      return res.server;
    },

    replaceServerSecret: async (serverId, payload) => {
      const res = await apiFetch<{ server: ServerRecord }>(
        `/api/servers/${encodeURIComponent(serverId)}/secret`,
        { method: 'PUT', body: JSON.stringify(payload) },
        get().authToken,
      );
      set({
        servers: get().servers.map((s) => (s.id === serverId ? res.server : s)),
      });
      showToast('ok', `Rotated credential on ${res.server.name}`);
    },

    deleteServer: async (serverId) => {
      await apiFetch(`/api/servers/${encodeURIComponent(serverId)}`, { method: 'DELETE' }, get().authToken);
      const next = get().servers.filter((s) => s.id !== serverId);
      set({
        servers: next,
        selectedServerId: get().selectedServerId === serverId ? (next[0]?.id ?? null) : get().selectedServerId,
      });
      void get().refreshWorkspaceSummary();
      showToast('info', 'Server removed');
    },

    startOnboarding: async (serverId, fromStepIndex = 0) => {
      set({ onboardingModalServerId: serverId });
      await apiFetch(
        `/api/servers/${encodeURIComponent(serverId)}/onboard`,
        { method: 'POST', body: JSON.stringify({ acceptNewHostKey: true, fromStepIndex }) },
        get().authToken,
      );

      onboardStreamAbort?.abort();
      onboardStreamAbort = new AbortController();
      void consumeSseStream(
        `/api/servers/${encodeURIComponent(serverId)}/onboard/stream`,
        get().authToken,
        onboardStreamAbort.signal,
        (rawSession) => {
          const session = rawSession as OnboardingSession;
          set({
            onboardingSessions: { ...get().onboardingSessions, [serverId]: session },
          });
          if (session.status === 'done' || session.status === 'failed') {
            void apiFetch<{ servers: ServerRecord[] }>('/api/servers', {}, get().authToken)
              .then((s) => set({ servers: s.servers }))
              .catch(() => {});
            void get().refreshWorkspaceSummary();
          }
        },
      );
    },

    checkServerTools: async (serverId) => {
      const res = await apiFetch<{ server: ServerRecord }>(
        `/api/servers/${encodeURIComponent(serverId)}/check-tools`,
        { method: 'POST' },
        get().authToken,
      );
      set({ servers: get().servers.map((s) => (s.id === serverId ? res.server : s)) });
      showToast('ok', `Verified tool versions on ${res.server.name}`);
    },

    updateServerTool: async (serverId, binary) => {
      const res = await apiFetch<{ server: ServerRecord }>(
        `/api/servers/${encodeURIComponent(serverId)}/update-tool`,
        { method: 'POST', body: JSON.stringify({ binary }) },
        get().authToken,
      );
      set({ servers: get().servers.map((s) => (s.id === serverId ? res.server : s)) });
      showToast('ok', `Updated ${binary} on ${res.server.name}`);
    },

    updateWorkspaceSettings: async (patch) => {
      const res = await apiFetch<{ settings: { transportMode: 'mock' | 'ssh'; rateLimits: RateLimitDefaults } }>(
        '/api/settings',
        { method: 'PUT', body: JSON.stringify(patch) },
        get().authToken,
      );
      set({
        transportMode: res.settings.transportMode,
        rateLimits: res.settings.rateLimits,
      });
      showToast('ok', 'Workspace settings saved');
      void get().refreshAuditLogs();
    },

    refreshAuditLogs: async () => {
      try {
        const res = await apiFetch<{ auditLogs: AuditEntry[] }>('/api/audit-logs', {}, get().authToken);
        set({ auditLogs: res.auditLogs });
      } catch {
        // ignore
      }
    },
  };
});
