import { flushSync } from 'react-dom';
import { create } from 'zustand';
import { apiUrl, detectWorkingApiBase } from '../client/apiBase';
import { runAnimatedThemeChange, type ThemeTransitionOrigin } from '../utils/themeTransition';
import {
  buildRecoveryLink,
  computeClientFingerprint,
  decryptSecretsFromCloud,
  deriveAuthVerifier,
  encryptSecretsForCloud,
  generateClientRandomId,
  generateRecoveryKey,
  generateWorkspaceId,
  loadLocalWorkspaceSession,
  parseRecoveryHash,
  saveLocalWorkspaceSession,
} from '../client/cryptoVault';
import {
  decryptWorkspaceApiKeys,
  deleteWorkspaceApiKey,
  loadApiKeyMeta,
  reencryptWorkspaceApiKeys,
  saveWorkspaceApiKey,
  type StoredApiKeyMeta,
} from '../client/apiKeyVault';
import {
  enqueueOfflineMutation,
  listOfflineMutations,
  removeOfflineMutation,
} from '../client/offlineQueue';
import {
  fetchRuntimeConfig,
  type RuntimePublicConfig,
} from '../client/runtimeConfig';
import {
  generateJobNonce,
  generateWorkspaceSigningKeyPair,
  signAgentJob,
  signScheduleGrant,
  unlockWorkspaceSigningKey,
  type WorkspaceSigningKeyBundle,
} from '../client/signingVault';
import type { AgentJobType, AllowlistedTool } from '../../packages/core/agentProtocol';
import {
  buildLocalWorkspaceSummary,
  createDefaultWorkflowSettings,
  createLocalWorkflowRecord,
  createLocalWorkflowVersion,
  importLocalWorkflowRecord,
  loadLocalWorkspaceBlob,
  saveLocalWorkspaceBlob,
} from '../client/localWorkspaceFallback';
import {
  applyDefaultServerToWorkflowNodes,
  getDownstreamSubgraph,
  isServerRequiringNode,
  validateAndPlanDag,
  type GroupedValidationIssue,
} from '../shared/dag';
import {
  computeLayeredLayout,
  type ChainLayoutLabel,
  type EdgeRoute,
  type NodeDimensions,
} from '../shared/layout';
import { checkEdgeCompatibility, getNodePlugin } from '../shared/nodes';
import { buildTemplates } from '../shared/templates';
import { buildFullManualSetupScript, DEFAULT_SELECTED_TOOL_IDS, type SelectableToolInfo } from '../shared/onboardingLogic';
import { SingleFlightWorkflowSaver, type SaveExecutionResult } from '../shared/workflowSync';
import { computeCanonicalVersionHash, diffWorkflowSnapshots } from '../shared/versioning';
import type {
  ActivityEntry,
  AuditEntry,
  ConnectionProbeReport,
  DeploymentMode,
  GlobalRetentionSettings,
  LogEntry,
  OnboardingMode,
  OnboardingSession,
  PreflightReport,
  RateLimitDefaults,
  ReconItem,
  RetentionDryRunResult,
  RunRecord,
  ScheduleGrantSummary,
  ScopeConfig,
  ServerHealthSummary,
  ServerInstallLogEntry,
  ServerRecord,
  ServerSystemFamily,
  StageGroup,
  StorageDiagnostics,
  WorkflowEdgeInstance,
  WorkflowGraph,
  WorkflowNodeInstance,
  WorkflowSettings,
  WorkflowSummary,
  WorkflowTemplate,
  WorkflowVersionRecord,
  WorkspaceDashboardSummary,
  WorkspaceRecord,
  WorkspaceUser,
} from '../shared/types';

export interface AgentEnrollResponse {
  server: ServerRecord;
  enrollToken: string;
  enrollTokenExpiresAt: string;
  workspaceTrustFingerprint: string | null;
  serverUrl?: string;
  releaseBaseUrl?: string;
  releaseSource?: 'self-hosted' | 'custom-mirror';
  agentBinariesBundled?: boolean;
  checkCommand: string;
  installCommand: string;
  manualDownloadCommand: string;
  uninstallCommand: string;
}

export interface AgentJobRunResponse {
  ok: boolean;
  latencyMs?: number;
  error?: string;
  result?: {
    jobId: string;
    exitCode: number;
    durationMs: number;
    data?: Record<string, unknown>;
    error?: string;
  };
  logs?: Array<{ stream: 'stdout' | 'stderr'; line: string }>;
  server?: ServerRecord | null;
}

export const settingsCategories = ['API keys', 'Appearance', 'Recovery', 'Storage & retention', 'Execution', 'Audit log', 'Plan & usage', 'About'] as const;
type SettingsCategory = (typeof settingsCategories)[number];
export type AppView = 'workspace' | 'workflow' | 'servers' | 'runs' | 'templates' | 'settings' | 'admin';
export type WorkflowEditorTab = 'graph' | 'settings' | 'runs' | 'versions';
export type EdgeLineStyle = 'straight' | 'curved';
export type CloudSyncStatus = 'idle' | 'saving' | 'saved' | 'offline' | 'conflict';

function loadInitialEdgeStyle(): EdgeLineStyle {
  try {
    const saved = window.localStorage.getItem('reconflow-edge-style');
    if (saved === 'curved' || saved === 'straight') return saved;
  } catch {
    // Ignore storage unavailability
  }
  return 'curved';
}

function loadInitialDotIntensity(): number {
  try {
    const raw = window.localStorage.getItem('reconflow-dot-intensity');
    if (raw !== null) {
      const n = Number(raw);
      if (Number.isFinite(n) && n >= 0 && n <= 100) return Math.round(n);
    }
  } catch {
    // Ignore storage unavailability
  }
  return 50;
}

function loadInitialTheme(): 'dark' | 'light' {
  if (typeof window === 'undefined') return 'dark';
  try {
    const saved = window.localStorage.getItem('reconflow-theme');
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {
    // Ignore storage unavailability
  }
  try {
    if (typeof window.matchMedia === 'function') {
      return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    }
  } catch {
    // Ignore matchMedia failure
  }
  return 'dark';
}

function applyThemeToDom(theme: 'dark' | 'light'): void {
  if (typeof document === 'undefined') return;
  document.documentElement.classList.toggle('dark', theme === 'dark');
  document.documentElement.dataset.theme = theme;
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
  stageGroups?: StageGroup[];
  edgeRoutes?: Record<string, EdgeRoute>;
}

export interface QuickAddAnchor {
  sourceNodeId: string;
  sourceHandle: string;
  clientX: number;
  clientY: number;
  flowX: number;
  flowY: number;
}

interface WorkspaceSnapshotResponse {
  workspace: WorkspaceRecord;
  summary: WorkspaceDashboardSummary;
  workflows: WorkflowSummary[];
  serversHealth: ServerHealthSummary[];
  activities: ActivityEntry[];
}

interface EphemeralServerSecret {
  secret: string;
  passphrase: string;
  providerConfigYaml: string;
}

export interface ConflictBannerState {
  message: string;
  previousVersionId: string | null;
  latestRevision: number;
  overwrittenDraft?: WorkflowGraph | null;
}

class ApiError extends Error {
  readonly status: number;
  readonly payload: Record<string, unknown>;
  constructor(message: string, status: number, payload: Record<string, unknown>) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.payload = payload;
  }
}

class BackendUnavailableError extends Error {
  constructor(message = 'ReconFlow backend API is unreachable') {
    super(message);
    this.name = 'BackendUnavailableError';
  }
}

function isBackendUnavailableErr(err: unknown): boolean {
  if (err instanceof BackendUnavailableError) return true;
  if (err instanceof TypeError) return true;
  if (err instanceof ApiError && (err.status === 404 || err.status === 405 || err.status === 502 || err.status === 503 || err.status === 504)) {
    return true;
  }
  return false;
}

interface ReconStoreState {
  // Navigation & Theme
  view: AppView;
  settingsCategory: SettingsCategory;
  setSettingsCategory: (category: SettingsCategory) => void;
  workflowTab: WorkflowEditorTab;
  theme: 'dark' | 'light';
  edgeStyle: EdgeLineStyle;
  dotIntensity: number;
  commandPaletteOpen: boolean;
  newWorkflowModalOpen: boolean;
  importWorkflowModalOpen: boolean;
  jsEditorNodeId: string | null;
  authModalOpen: boolean;
  pendingRunAction: (() => Promise<void>) | null;
  toast: { kind: 'ok' | 'err' | 'info'; message: string } | null;

  // Runtime Deployment Config, Instance Password Gate & Workspace Signing Key
  runtimeConfig: RuntimePublicConfig | null;
  adminAuthRequired: boolean;
  adminUnlocked: boolean;
  workspaceSigningKey: WorkspaceSigningKeyBundle | null;
  scheduleGrants: Record<string, ScheduleGrantSummary[]>;

  // Anonymous Recovery-Key Workspace Auth (zero sign-in / zero sign-up)
  workspaceId: string | null;
  recoveryKey: string | null;
  authVerifier: string | null;
  recoveryBannerDismissed: boolean;
  allowMockTransport: boolean;
  user: WorkspaceUser | null;

  // Automatic Cloud / Self-Hosted Sync Status
  backendAvailable: boolean;
  deploymentMode: DeploymentMode;
  storageInfo: StorageDiagnostics | null;
  syncStatus: CloudSyncStatus;
  lastSavedAt: string | null;
  pendingOfflineCount: number;
  conflictBanner: ConflictBannerState | null;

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
  startingRun: boolean;
  templates: WorkflowTemplate[];
  customTemplates: WorkflowTemplate[];
  workspaceApiKeyMeta: StoredApiKeyMeta[];
  auditLogs: AuditEntry[];
  transportMode: 'mock' | 'ssh';
  rateLimits: RateLimitDefaults;
  retentionSettings: GlobalRetentionSettings;

  // Undo / Redo & Immutable Version History
  past: HistoryEntry[];
  future: HistoryEntry[];
  clipboardNode: WorkflowNodeInstance | null;
  cloudHistoryOpen: boolean;
  focusedVersionId: string | null;
  workflowVersions: WorkflowVersionRecord[];
  workflowVersionsLoading: boolean;

  // Canvas Interaction & Layout UI State
  quickAddAnchor: QuickAddAnchor | null;
  triggerMigrationNotice: string | null;
  layoutChainLabels: ChainLayoutLabel[];
  layoutAnimating: boolean;
  edgeRoutes: Record<string, EdgeRoute>;
  hoveredNodeId: string | null;
  fitViewNonce: number;
  layoutRecenterNonce: number;
  lastChosenServerIdByWorkflow: Record<string, string>;
  assignServerModalOpen: boolean;
  issuesPanelOpen: boolean;
  preRunIssues: GroupedValidationIssue[];

  // Onboarding live session & guided wizard
  onboardingSessions: Record<string, OnboardingSession>;
  connectionReports: Record<string, ConnectionProbeReport>;
  preflightReports: Record<string, PreflightReport>;
  connectionCheckingId: string | null;
  preflightCheckingId: string | null;
  onboardingModalServerId: string | null;
  onboardingWizardServerId: string | null;

  // Console UI
  consoleOpen: boolean;
  consoleHeight: number;
  consoleTab: 'logs' | 'table' | 'tree' | 'graph' | 'findings' | 'diff';
  selectedLogNodeId: string | 'all';

  // Actions
  setView: (v: AppView, category?: SettingsCategory) => void;
  setWorkflowTab: (tab: WorkflowEditorTab) => void;
  setFocusedVersionId: (versionId: string | null) => void;
  setTheme: (t: 'dark' | 'light', origin?: ThemeTransitionOrigin) => void;
  toggleTheme: (origin?: ThemeTransitionOrigin) => void;
  setEdgeStyle: (style: EdgeLineStyle) => void;
  setDotIntensity: (intensity: number) => void;
  setCommandPaletteOpen: (open: boolean) => void;
  setNewWorkflowModalOpen: (open: boolean) => void;
  setImportWorkflowModalOpen: (open: boolean) => void;
  setJsEditorNodeId: (nodeId: string | null) => void;
  setHoveredNodeId: (nodeId: string | null) => void;
  setAssignServerModalOpen: (open: boolean) => void;
  setIssuesPanelOpen: (open: boolean) => void;
  clearPreRunIssues: () => void;
  clearEdgeRoutes: () => void;
  setCloudHistoryOpen: (open: boolean) => void;
  dismissRecoveryBanner: () => void;
  dismissConflictBanner: () => void;
  keepLocalDraftAfterConflict: () => Promise<void>;
  requestWorkflowExit: (target: AppView) => void;
  setToast: (toast: { kind: 'ok' | 'err' | 'info'; message: string } | null) => void;
  setConsoleOpen: (open: boolean) => void;
  setConsoleHeight: (h: number) => void;
  setConsoleTab: (tab: ReconStoreState['consoleTab']) => void;
  setSelectedLogNodeId: (id: string | 'all') => void;
  setSelectedNodeId: (id: string | null) => void;
  setSelectedServerId: (id: string | null) => void;
  setOnboardingModalServerId: (id: string | null) => void;
  closeAuthAckModal: () => void;

  // Lifecycle, Admin Gate & Recovery Key
  bootstrap: () => Promise<void>;
  unlockAdminPassword: (password: string) => Promise<void>;
  applyHashRoute: () => Promise<void>;
  refreshWorkspaceSummary: () => Promise<void>;
  getRecoveryLink: () => string | null;
  rotateRecoveryKey: () => Promise<string>;
  downloadWorkspaceBackup: () => Promise<void>;
  flushOfflineQueue: () => Promise<void>;

  // Agent Servers (Default Connection Method) & Signed Schedule Grants
  createAgentServer: (payload: {
    name: string;
    systemFamily: ServerSystemFamily;
    agentMode: 'recon-only' | 'allow-installs';
    tags?: string[];
  }) => Promise<AgentEnrollResponse>;
  regenerateAgentEnrollToken: (
    serverId: string,
    agentMode?: 'recon-only' | 'allow-installs',
  ) => Promise<AgentEnrollResponse>;
  subscribeAgentStatus: (
    serverId: string,
    onUpdate: (evt: { state: string; server?: ServerRecord | null }) => void,
  ) => () => void;
  runSignedAgentJob: (
    serverId: string,
    spec: {
      type: AgentJobType;
      tool?: AllowlistedTool;
      args?: string[];
      stdinLines?: string[];
      timeoutSec?: number;
      targetVersion?: string;
      reinstall?: boolean;
      confirmUnmanaged?: boolean;
      cleanupLegacy?: boolean;
      onStart?: (evt: { jobId: string; agentOnline: boolean; ts: string }) => void;
      onAck?: (evt: { jobId: string; seq: number; ts: string }) => void;
      onLog?: (evt: { jobId: string; stream: 'stdout' | 'stderr'; line: string; ts: string }) => void;
      onProgress?: (evt: { jobId: string; percent: number | null; message: string; ts: string }) => void;
    },
  ) => Promise<AgentJobRunResponse>;
  initializeWorkspaceSigningKey: () => Promise<WorkspaceSigningKeyBundle>;
  saveServerInstallLogs: (serverId: string, entries: ServerInstallLogEntry[]) => Promise<void>;
  clearServerInstallLogs: (serverId: string) => Promise<void>;
  revokeAgentServer: (serverId: string) => Promise<void>;
  rotateAgentKey: (serverId: string) => Promise<AgentEnrollResponse>;
  loadScheduleGrants: (workflowId: string) => Promise<ScheduleGrantSummary[]>;
  createScheduleGrant: (
    workflowId: string,
    serverId: string,
    cron: string,
    opts?: { daysValid?: number; maxRuns?: number },
  ) => Promise<ScheduleGrantSummary[]>;
  revokeScheduleGrant: (grantId: string, workflowId: string) => Promise<void>;

  // Multi-Workflow Workspace Actions
  openWorkflow: (
    workflowId: string,
    tab?: WorkflowEditorTab,
    opts?: { openVersions?: boolean; focusVersionId?: string | null },
  ) => Promise<void>;
  openWorkflowVersion: (workflowId: string, versionId?: string | null) => Promise<void>;
  createWorkflow: (input: {
    name: string;
    description?: string;
    targetLabel?: string;
    templateId?: string;
  }) => Promise<WorkflowGraph>;
  importWorkflowFromJson: (rawJson: string) => Promise<{
    workflow: WorkflowGraph;
    unknownNodeTypes: string[];
  }>;
  duplicateWorkflow: (workflowId: string) => Promise<void>;
  archiveWorkflow: (workflowId: string) => Promise<void>;
  deleteWorkflow: (workflowId: string) => Promise<void>;
  saveWorkflowSettings: (
    workflowId: string,
    payload: {
      name?: string;
      description?: string;
      targetLabel?: string;
      settings: WorkflowSettings;
      applyDefaultServerToAllNodes?: boolean;
    },
    opts?: { silent?: boolean },
  ) => Promise<void>;
  loadWorkflowVersions: (workflowId: string) => Promise<void>;
  createWorkflowCheckpoint: (workflowId: string, label?: string | null) => Promise<WorkflowVersionRecord | null>;
  renameWorkflowVersion: (workflowId: string, versionId: string, label: string | null) => Promise<void>;
  restoreWorkflowVersion: (workflowId: string, versionId: string) => Promise<void>;
  duplicateWorkflowFromVersion: (workflowId: string, versionId: string) => Promise<WorkflowGraph | null>;
  runWorkflowById: (workflowId: string, opts?: { skipNextScheduledRun?: boolean }) => Promise<void>;
  rerunHistoricalRun: (run: RunRecord) => Promise<RunRecord | null>;
  fetchFilteredRuns: (queryString: string) => Promise<import('../shared/types').RunsListResponse>;
  pauseRunById: (runId: string) => Promise<void>;
  resumeRunById: (runId: string) => Promise<void>;
  stopRunById: (runId: string, opts?: { force?: boolean }) => Promise<void>;
  retryRunFromFailedNode: (runId: string) => Promise<void>;

  // Workflow mutations (all trigger debounced cloud autosave)
  setNodesAndEdges: (nodes: WorkflowNodeInstance[], edges: WorkflowEdgeInstance[], pushHistory?: boolean) => void;
  addNode: (type: string, position?: { x: number; y: number }) => string | null;
  addNodeAndConnect: (params: {
    type: string;
    position: { x: number; y: number };
    sourceNodeId: string;
    sourceHandle?: string;
  }) => string | null;
  insertNodeOnEdge: (params: {
    type: string;
    edgeId: string;
    position: { x: number; y: number };
  }) => { ok: boolean; nodeId?: string; reason?: string };
  updateNodeConfig: (nodeId: string, patch: Record<string, unknown>) => void;
  resetNodeConfig: (nodeId: string) => void;
  updateNodeServer: (nodeId: string, serverId: string | null) => void;
  bulkAssignServerToUnassignedNodes: (serverId: string) => void;
  updateNodeLabel: (nodeId: string, label: string) => void;
  setQuickAddAnchor: (anchor: QuickAddAnchor | null) => void;
  dismissTriggerMigrationNotice: () => void;
  ensureManualTriggerIfLegacy: () => void;
  deleteNode: (nodeId: string) => void;
  deleteEdge: (edgeId: string) => void;
  copySelectedNode: () => void;
  pasteNode: () => void;
  undo: () => void;
  redo: () => void;
  autoLayout: (nodeSizes?: Record<string, NodeDimensions>) => Promise<void>;
  updateScope: (patch: Partial<ScopeConfig>) => void;
  toggleWorkflowPassiveOnly: () => void;
  acknowledgeAuthorization: () => Promise<void>;
  flushWorkflowAutosaveNow: () => Promise<void>;

  // Encrypted Workspace Provider API Keys & Custom Templates
  setWorkspaceApiKey: (keyId: string, rawValue: string) => Promise<void>;
  removeWorkspaceApiKey: (keyId: string) => Promise<void>;
  saveWorkflowAsCustomTemplate: (tpl: WorkflowTemplate) => void;
  deleteCustomTemplate: (templateId: string) => void;
  createWorkflowFromTemplate: (
    tpl: WorkflowTemplate,
    options: {
      name: string;
      targets: string;
      inScope: string[];
      outOfScope: string[];
      serverId: string | null;
      passiveOnly?: boolean;
    },
  ) => Promise<WorkflowGraph>;

  // Execution
  runWorkflow: (opts?: { mode?: 'all' | 'from_node' | 'single_node'; targetNodeId?: string; pinnedInput?: ReconItem[] }) => Promise<void>;
  pauseActiveRun: () => Promise<void>;
  resumeActiveRun: () => Promise<void>;
  stopActiveRun: () => Promise<void>;
  selectRun: (runId: string) => void;

  // Servers & Onboarding (browser-encrypted zero-knowledge secrets)
  addServer: (payload: {
    name: string;
    host: string;
    port: number;
    username: string;
    authType: 'private_key' | 'password';
    secret: string;
    passphrase?: string;
    jumpHost?: string;
    tags?: string[];
    maxConcurrency?: number;
    providerConfigYaml?: string;
  }) => Promise<ServerRecord>;
  updateServer: (
    serverId: string,
    payload: {
      name?: string;
      host?: string;
      port?: number;
      username?: string;
      authType?: 'private_key' | 'password';
      jumpHost?: string | null;
      tags?: string[];
      maxConcurrency?: number;
      secret?: string;
      passphrase?: string;
      providerConfigYaml?: string;
    },
  ) => Promise<ServerRecord>;
  replaceServerSecret: (
    serverId: string,
    payload: { authType: 'private_key' | 'password'; secret: string; passphrase: string; providerConfigYaml?: string },
  ) => Promise<void>;
  deleteServer: (serverId: string) => Promise<void>;
  openOnboardingWizard: (serverId: string, opts?: { autoCheck?: boolean }) => void;
  closeOnboardingWizard: () => void;
  loadOnboardingStatus: (serverId: string) => Promise<void>;
  runConnectionCheck: (serverId: string, acceptNewHostKey?: boolean) => Promise<ConnectionProbeReport | null>;
  runPreflightCheck: (
    serverId: string,
    opts: { mode: OnboardingMode; selectedTools: SelectableToolInfo['id'][]; upgradeTools?: string[] },
  ) => Promise<PreflightReport | null>;
  startGuidedOnboarding: (
    serverId: string,
    opts?: {
      mode?: OnboardingMode;
      selectedTools?: SelectableToolInfo['id'][];
      upgradeTools?: string[];
      sudoPassword?: string;
      useSshPasswordForSudo?: boolean;
      fromStepIndex?: number;
      acceptNewHostKey?: boolean;
    },
  ) => Promise<void>;
  submitOnboardingSudo: (
    serverId: string,
    opts: { sudoPassword?: string; useSshPassword?: boolean },
  ) => Promise<{
    ok: boolean;
    status: 'verified' | 'rejected' | 'not_in_sudoers';
    attemptsUsed: number;
    maxAttempts: number;
    message: string;
    session?: OnboardingSession;
  }>;
  skipOnboardingStep: (serverId: string, stepId: string) => Promise<void>;
  fetchManualSetupScript: (serverId: string, mode?: OnboardingMode) => Promise<string>;
  startOnboarding: (serverId: string, fromStepIndex?: number) => Promise<void>;
  checkServerTools: (serverId: string) => Promise<void>;
  updateServerTool: (serverId: string, binary: string, opts?: { reinstall?: boolean }) => Promise<void>;
  uninstallServerTool: (serverId: string, binary: string, opts?: { confirmUnmanaged?: boolean }) => Promise<void>;
  repairServerTools: (serverId: string, opts?: { cleanupLegacy?: boolean }) => Promise<{ repaired: string[]; cleanedLegacy: boolean }>;
  fetchToolHelp: (serverId: string, binary: string) => Promise<{ binary: string; exitCode: number; output: string }>;

  // Settings (autosaved)
  updateWorkspaceSettings: (
    patch: Partial<{
      transportMode: 'mock' | 'ssh';
      rateLimits: RateLimitDefaults;
      retention: GlobalRetentionSettings;
    }>,
  ) => Promise<void>;
  previewRetentionDryRun: (next: GlobalRetentionSettings) => Promise<RetentionDryRunResult>;
  refreshAuditLogs: () => Promise<void>;
}

function getOrCreateClientTabId(): string {
  try {
    const existing = window.sessionStorage.getItem('reconflow-tab-id');
    if (existing) return existing;
    const fresh = generateClientRandomId('tab', 6);
    window.sessionStorage.setItem('reconflow-tab-id', fresh);
    return fresh;
  } catch {
    return `tab-${Math.random().toString(36).slice(2, 12)}`;
  }
}

const CLIENT_TAB_ID = typeof window !== 'undefined' ? getOrCreateClientTabId() : 'tab-server';

let offlineRetryTimer: ReturnType<typeof setTimeout> | null = null;
let offlineRetryAttempt = 0;
let onlineListenerBound = false;
let runStreamAbort: AbortController | null = null;
let onboardStreamAbort: AbortController | null = null;
let workspaceStreamAbort: AbortController | null = null;
let workspacePollTimer: ReturnType<typeof setInterval> | null = null;
let crossTabChannel: BroadcastChannel | null = null;
let crossTabChannelWorkspaceId: string | null = null;

interface AuthContext {
  workspaceId: string | null;
  authVerifier: string | null;
}

async function apiFetch<T>(
  url: string,
  options: RequestInit = {},
  auth?: AuthContext,
  retries = 1,
): Promise<T> {
  const headers: Record<string, string> = {
    'X-Requested-With': 'ReconFlow',
    'X-ReconFlow-Tab-Id': CLIENT_TAB_ID,
    ...(options.body ? { 'Content-Type': 'application/json' } : {}),
    ...(auth?.workspaceId ? { 'X-ReconFlow-Workspace': auth.workspaceId } : {}),
    ...(auth?.authVerifier ? { Authorization: `Bearer ${auth.authVerifier}` } : {}),
    ...((options.headers as Record<string, string> | undefined) ?? {}),
  };

  let res: Response;
  try {
    res = await fetch(apiUrl(url), { ...options, headers });
  } catch (err) {
    if (retries > 0) {
      await new Promise((r) => setTimeout(r, 350));
      return apiFetch<T>(url, options, auth, retries - 1);
    }
    throw new BackendUnavailableError(
      err instanceof Error ? err.message : 'NetworkError when attempting to fetch resource',
    );
  }

  const contentType = res.headers.get('content-type') || '';
  if (!contentType.includes('application/json')) {
    if (res.status === 404 || res.status === 405 || res.status >= 500 || contentType.includes('text/html')) {
      throw new BackendUnavailableError(`API endpoint ${url} returned non-JSON (${res.status})`);
    }
  }

  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) {
    throw new ApiError(
      data.error || `Request failed (${res.status})`,
      res.status,
      data as unknown as Record<string, unknown>,
    );
  }
  return data;
}

async function consumeSseStream(
  url: string,
  auth: AuthContext,
  signal: AbortSignal,
  onMessage: (data: unknown) => void,
  onOpen?: () => void,
  onClose?: () => void,
): Promise<void> {
  const headers: Record<string, string> = {
    Accept: 'text/event-stream',
    ...(auth.workspaceId ? { 'X-ReconFlow-Workspace': auth.workspaceId } : {}),
    ...(auth.authVerifier ? { Authorization: `Bearer ${auth.authVerifier}` } : {}),
  };
  try {
    const resp = await fetch(apiUrl(url), { headers, signal });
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
  const initialTheme = loadInitialTheme();
  applyThemeToDom(initialTheme);

  const getAuth = (): AuthContext => ({
    workspaceId: get().workspaceId,
    authVerifier: get().authVerifier,
  });

  const showToast = (kind: 'ok' | 'err' | 'info', message: string) => {
    set({ toast: { kind, message } });
    setTimeout(() => {
      if (get().toast?.message === message) set({ toast: null });
    }, 4500);
  };

  const decryptEphemeralSecretsForServers = async (
    serverIds: string[],
  ): Promise<Record<string, EphemeralServerSecret>> => {
    const key = get().recoveryKey;
    if (!key) return {};
    const out: Record<string, EphemeralServerSecret> = {};
    const unique = Array.from(new Set(serverIds.filter(Boolean)));
    for (const id of unique) {
      const srv = get().servers.find((s) => s.id === id);
      if (!srv?.clientEncryptedSecrets) continue;
      try {
        const plain = await decryptSecretsFromCloud(key, srv.clientEncryptedSecrets);
        out[id] = {
          secret: plain.secret ?? '',
          passphrase: plain.passphrase ?? '',
          providerConfigYaml: plain.providerConfigYaml ?? '',
        };
      } catch {
        // Skip undecryptable entries
      }
    }
    return out;
  };

  const scheduleOfflineRetry = () => {
    if (offlineRetryTimer) clearTimeout(offlineRetryTimer);
    const delayMs = Math.min(30_000, 1000 * 2 ** Math.min(offlineRetryAttempt, 5));
    offlineRetryAttempt += 1;
    offlineRetryTimer = setTimeout(() => {
      void get().flushOfflineQueue();
    }, delayMs);
  };

  const refreshPendingOfflineCount = async () => {
    const wsId = get().workspaceId ?? undefined;
    const queued = await listOfflineMutations(wsId);
    set({ pendingOfflineCount: queued.length });
    return queued;
  };

  const syncCurrentStateToLocalStorage = (overrideVersionsByWf?: Record<string, WorkflowVersionRecord[]>) => {
    const st = get();
    const wsId = st.workspaceId;
    if (!wsId) return;
    const createdAt = st.workspace?.createdAt ?? new Date().toISOString();
    const prevBlob = loadLocalWorkspaceBlob(wsId, createdAt);
    const nextVersions = overrideVersionsByWf ?? prevBlob.workflowVersions;
    saveLocalWorkspaceBlob(wsId, {
      workspace: st.workspace ?? { id: wsId, name: 'Recon workspace', ownerId: wsId, createdAt },
      workflows: st.workflows,
      workflowVersions: nextVersions,
      servers: st.servers,
      runs: st.runs,
      activities: st.activities,
      auditLogs: st.auditLogs,
      rateLimits: st.rateLimits,
    });
  };

  const broadcastWorkflowSynced = (wf: WorkflowGraph) => {
    const wsId = get().workspaceId;
    if (!wsId || typeof BroadcastChannel === 'undefined') return;
    try {
      if (!crossTabChannel || crossTabChannelWorkspaceId !== wsId) {
        ensureCrossTabChannel(wsId);
      }
      crossTabChannel?.postMessage({
        type: 'workflow_synced',
        fromTabId: CLIENT_TAB_ID,
        workflow: wf,
      });
    } catch {
      // Ignore BroadcastChannel errors in restricted origins
    }
  };

  const ensureCrossTabChannel = (wsId: string) => {
    if (typeof BroadcastChannel === 'undefined') return;
    if (crossTabChannel && crossTabChannelWorkspaceId === wsId) return;
    try {
      crossTabChannel?.close();
      crossTabChannel = new BroadcastChannel(`reconflow-wf-sync:${wsId}`);
      crossTabChannelWorkspaceId = wsId;
      crossTabChannel.onmessage = (evt: MessageEvent) => {
        const data = evt.data as { type?: string; fromTabId?: string; workflow?: WorkflowGraph } | null;
        if (!data || data.type !== 'workflow_synced' || !data.workflow || data.fromTabId === CLIENT_TAB_ID) {
          return;
        }
        const incoming = data.workflow;
        const cur = get().workflow;
        const nextWorkflows = [incoming, ...get().workflows.filter((w) => w.id !== incoming.id)];
        if (cur && cur.id === incoming.id && !workflowSaver.isDirty(incoming.id)) {
          workflowSaver.markSynced(incoming);
          set({
            workflow: incoming,
            workflows: nextWorkflows,
            conflictBanner: null,
            syncStatus: 'saved',
            lastSavedAt: incoming.updatedAt,
          });
        } else {
          set({ workflows: nextWorkflows });
        }
      };
    } catch {
      // BroadcastChannel unavailable
    }
  };

  const persistWorkflowToCloud = async (wf: WorkflowGraph, seqAtStart: number): Promise<SaveExecutionResult> => {
    const wsId = get().workspaceId;
    if (!wsId) return {};
    const queueKey = `workflow:${wf.id}`;
    const draftRev = wf.draftRevision ?? wf.revision ?? 1;
    // Draft save ONLY — never requests or creates a WorkflowVersion row
    const body = {
      ...wf,
      expectedRevision: draftRev,
      clientTabId: CLIENT_TAB_ID,
    };

    if (!get().backendAvailable) {
      const now = new Date().toISOString();
      const nextRev = draftRev + 1;
      const updatedWf: WorkflowGraph = {
        ...wf,
        revision: nextRev,
        draftRevision: nextRev,
        updatedAt: now,
        draftUpdatedAt: now,
      };
      const nextWorkflows = [updatedWf, ...get().workflows.filter((w) => w.id !== updatedWf.id)];
      const computed = buildLocalWorkspaceSummary(nextWorkflows, get().servers, get().runs);
      const cur = get().workflow;
      set({
        workflow:
          cur && cur.id === updatedWf.id
            ? seqAtStart === workflowSaver.getMutationSeq()
              ? updatedWf
              : { ...cur, revision: nextRev, draftRevision: nextRev, updatedAt: now, draftUpdatedAt: now }
            : cur,
        workflows: nextWorkflows,
        workspaceSummary: computed.summary,
        workflowSummaries: computed.workflowSummaries,
        syncStatus: 'saved',
        lastSavedAt: now,
        conflictBanner: null,
      });
      syncCurrentStateToLocalStorage();
      broadcastWorkflowSynced(updatedWf);
      return { savedWorkflow: updatedWf };
    }

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      await enqueueOfflineMutation({
        key: queueKey,
        workspaceId: wsId,
        method: 'PUT',
        url: `/api/workflows/${encodeURIComponent(wf.id)}`,
        body,
        updatedAt: new Date().toISOString(),
        attempts: 1,
      });
      await refreshPendingOfflineCount();
      set({ syncStatus: 'offline' });
      scheduleOfflineRetry();
      return { offline: true };
    }

    try {
      const res = await apiFetch<{ workflow: WorkflowGraph; summary: WorkflowSummary }>(
        `/api/workflows/${encodeURIComponent(wf.id)}`,
        {
          method: 'PUT',
          headers: {
            'If-Match': String(draftRev),
          },
          body: JSON.stringify(body),
        },
        getAuth(),
      );
      await removeOfflineMutation(queueKey);
      offlineRetryAttempt = 0;
      const remaining = await refreshPendingOfflineCount();

      const cur = get().workflow;
      const savedRev = res.workflow.draftRevision ?? res.workflow.revision ?? 1;
      const updatedCurrent =
        cur && cur.id === res.workflow.id
          ? seqAtStart === workflowSaver.getMutationSeq()
            ? res.workflow
            : {
                ...cur,
                revision: savedRev,
                draftRevision: savedRev,
                updatedAt: res.workflow.updatedAt,
                draftUpdatedAt: res.workflow.draftUpdatedAt ?? res.workflow.updatedAt,
              }
          : cur;

      set({
        workflow: updatedCurrent,
        workflows: [res.workflow, ...get().workflows.filter((w) => w.id !== res.workflow.id)],
        workflowSummaries: get().workflowSummaries.some((s) => s.id === res.summary.id)
          ? get().workflowSummaries.map((s) => (s.id === res.summary.id ? res.summary : s))
          : [res.summary, ...get().workflowSummaries],
        syncStatus: remaining.length > 0 ? 'offline' : 'saved',
        lastSavedAt: new Date().toISOString(),
        conflictBanner: null,
      });
      broadcastWorkflowSynced(res.workflow);
      return { savedWorkflow: res.workflow };
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        const latest = err.payload.latestWorkflow as WorkflowGraph | undefined;
        await removeOfflineMutation(queueKey);
        await refreshPendingOfflineCount();
        if (latest) {
          const latestRev = latest.draftRevision ?? latest.revision ?? 1;
          set({
            workflow: latest,
            workflows: [latest, ...get().workflows.filter((w) => w.id !== latest.id)],
            syncStatus: 'conflict',
            conflictBanner: {
              message: `Draft updated in another tab — loaded the newest draft (no version was created).`,
              previousVersionId: null,
              latestRevision: latestRev,
              overwrittenDraft: structuredClone(wf),
            },
          });
        }
        return { savedWorkflow: latest, conflict: true };
      }

      // Network or transient server failure: queue in IndexedDB for retry with backoff
      await enqueueOfflineMutation({
        key: queueKey,
        workspaceId: wsId,
        method: 'PUT',
        url: `/api/workflows/${encodeURIComponent(wf.id)}`,
        body,
        updatedAt: new Date().toISOString(),
        attempts: 1,
      });
      await refreshPendingOfflineCount();
      set({ syncStatus: 'offline' });
      scheduleOfflineRetry();
      return { offline: true };
    }
  };

  // Calmer autosave: 2s debounce after last edit, 15s maxWait during continuous editing,
  // and "Saving…" indicator ONLY if request takes > 400ms (zero flicker).
  const workflowSaver = new SingleFlightWorkflowSaver({
    debounceMs: 2000,
    maxWaitMs: 15_000,
    savingIndicatorDelayMs: 400,
    getCurrentWorkflow: () => get().workflow,
    performSave: persistWorkflowToCloud,
    onSavingIndicatorChange: (visible) => {
      if (visible) {
        set({ syncStatus: 'saving' });
      }
    },
  });

  const scheduleWorkflowAutosave = () => {
    const wf = get().workflow;
    if (!wf) return;
    workflowSaver.schedule();
  };

  const flushDraftOnPageUnload = () => {
    const wf = get().workflow;
    if (!wf || !workflowSaver.isDirty(wf.id)) return;
    if (!get().backendAvailable) {
      syncCurrentStateToLocalStorage();
      return;
    }
    const auth = getAuth();
    const draftRev = wf.draftRevision ?? wf.revision ?? 1;
    const payload = JSON.stringify({
      ...wf,
      expectedRevision: draftRev,
      clientTabId: CLIENT_TAB_ID,
    });
    try {
      void fetch(apiUrl(`/api/workflows/${encodeURIComponent(wf.id)}`), {
        method: 'PUT',
        keepalive: true,
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'ReconFlow',
          'X-ReconFlow-Tab-Id': CLIENT_TAB_ID,
          'If-Match': String(draftRev),
          ...(auth.workspaceId ? { 'X-ReconFlow-Workspace': auth.workspaceId } : {}),
          ...(auth.authVerifier ? { Authorization: `Bearer ${auth.authVerifier}` } : {}),
        },
        body: payload,
      });
    } catch {
      // ignore unload network errors
    }
  };

  const handledSignRequestIds = new Set<string>();
  const handleRunSignRequest = async (rawPayload: unknown) => {
    const req = rawPayload as {
      requestId?: string;
      runId?: string;
      payload?: import('../../packages/core/agentProtocol').AgentJobPayload;
    };
    if (!req?.requestId || !req.runId || !req.payload) return;
    if (handledSignRequestIds.has(req.requestId)) return;
    handledSignRequestIds.add(req.requestId);
    if (handledSignRequestIds.size > 500) {
      const first = handledSignRequestIds.values().next().value;
      if (first) handledSignRequestIds.delete(first);
    }
    try {
      let signingKey = get().workspaceSigningKey;
      if (!signingKey && get().recoveryKey) {
        signingKey = await get().initializeWorkspaceSigningKey();
      }
      if (!signingKey) return;
      const signedJob = await signAgentJob(signingKey.privateKeyCrypto, req.payload);
      await apiFetch(
        `/api/runs/${encodeURIComponent(req.runId)}/sign-job`,
        {
          method: 'POST',
          body: JSON.stringify({ requestId: req.requestId, signedJob }),
        },
        getAuth(),
      );
    } catch {
      // If sign-job fails (e.g. run stopped), allow retry only if server re-emits a new requestId
    }
  };

  const attachRunStream = (runId: string) => {
    runStreamAbort?.abort();
    runStreamAbort = new AbortController();
    void consumeSseStream(
      `/api/runs/${encodeURIComponent(runId)}/stream`,
      getAuth(),
      runStreamAbort.signal,
      (rawEvt) => {
        const evt = rawEvt as { type: string; runId: string; payload: unknown };
        if (evt.type === 'sign_request') {
          void handleRunSignRequest(evt.payload);
          return;
        }
        const current = get().activeRun;
        if (!current || current.id !== evt.runId) return;

        if (evt.type === 'snapshot') {
          const snap = evt.payload as RunRecord;
          set({
            activeRun: snap,
            runs: [snap, ...get().runs.filter((r) => r.id !== snap.id)],
          });
          if (snap.status === 'done' || snap.status === 'failed' || snap.status === 'stopped') {
            void apiFetch<{ servers: ServerRecord[] }>('/api/servers', {}, getAuth())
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
    const wsId = get().workspaceId;
    if (wsId) ensureCrossTabChannel(wsId);
    if (!get().backendAvailable) return;
    workspaceStreamAbort?.abort();
    workspaceStreamAbort = new AbortController();
    const signal = workspaceStreamAbort.signal;

    const connect = () => {
      if (signal.aborted || !get().backendAvailable || !get().workspaceId || !get().authVerifier) return;
      void consumeSseStream(
        '/api/workspace/stream',
        getAuth(),
        signal,
        (rawEvt) => {
          const evt = rawEvt as { type: string; payload: unknown };
          if (evt.type === 'sign_request') {
            void handleRunSignRequest(evt.payload);
            return;
          }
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

    if (workspacePollTimer) clearInterval(workspacePollTimer);
    workspacePollTimer = setInterval(() => {
      if (!get().backendAvailable) return;
      if (!get().workspaceSseConnected && !get().loading && get().workspaceId) {
        void get().refreshWorkspaceSummary();
      }
    }, 5000);
  };

  return {
    view: 'workspace',
    settingsCategory: 'API keys',
    setSettingsCategory: (settingsCategory) => set({ settingsCategory }),
    workflowTab: 'graph',
    theme: initialTheme,
    edgeStyle: loadInitialEdgeStyle(),
    dotIntensity: loadInitialDotIntensity(),
    commandPaletteOpen: false,
    newWorkflowModalOpen: false,
    importWorkflowModalOpen: false,
    jsEditorNodeId: null,
    authModalOpen: false,
    pendingRunAction: null,
    toast: null,

    runtimeConfig: null,
    adminAuthRequired: false,
    adminUnlocked: true,
    workspaceSigningKey: null,
    scheduleGrants: {},

    workspaceId: null,
    recoveryKey: null,
    authVerifier: null,
    recoveryBannerDismissed: true,
    allowMockTransport: false,
    user: null,

    backendAvailable: true,
    deploymentMode: 'cloud',
    storageInfo: null,
    syncStatus: 'idle',
    lastSavedAt: null,
    pendingOfflineCount: 0,
    conflictBanner: null,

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
    startingRun: false,
    templates: [],
    customTemplates: [],
    workspaceApiKeyMeta: [],
    auditLogs: [],
    transportMode: 'ssh',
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
    retentionSettings: {
      maxRunsPerWorkflow: 200,
      maxRunAgeDays: 90,
    },

    past: [],
    future: [],
    clipboardNode: null,
    cloudHistoryOpen: false,
    focusedVersionId: null,
    workflowVersions: [],
    workflowVersionsLoading: false,

    quickAddAnchor: null,
    triggerMigrationNotice: null,
    layoutChainLabels: [],
    layoutAnimating: false,
    edgeRoutes: {},
    hoveredNodeId: null,
    fitViewNonce: 0,
    layoutRecenterNonce: 0,
    lastChosenServerIdByWorkflow: {},
    assignServerModalOpen: false,
    issuesPanelOpen: false,
    preRunIssues: [],

    onboardingSessions: {},
    connectionReports: {},
    preflightReports: {},
    connectionCheckingId: null,
    preflightCheckingId: null,
    onboardingModalServerId: null,
    onboardingWizardServerId: null,

    consoleOpen: true,
    consoleHeight: 245,
    consoleTab: 'logs',
    selectedLogNodeId: 'all',

    setView: (view, settingsCategory = 'API keys') => {
      if (get().view === 'workflow' && view !== 'workflow') {
        void get().flushWorkflowAutosaveNow();
      }
      set({ view, settingsCategory });
      if (view === 'workflow' && get().workflow) {
        const tab = get().workflowTab;
        updateUrlHash(tab === 'graph' ? `#workflow/${get().workflow!.id}` : `#workflow/${get().workflow!.id}/${tab}`);
      } else {
        updateUrlHash(`#${view}`);
      }
    },
    setWorkflowTab: (workflowTab) => {
      const prevTab = get().workflowTab;
      if (prevTab === 'graph' && workflowTab !== 'graph') {
        void get().flushWorkflowAutosaveNow();
      }
      set({ workflowTab });
      const wf = get().workflow;
      if (wf && get().view === 'workflow') {
        updateUrlHash(workflowTab === 'graph' ? `#workflow/${wf.id}` : `#workflow/${wf.id}/${workflowTab}`);
        if (workflowTab === 'versions' || workflowTab === 'settings') {
          void get().loadWorkflowVersions(wf.id);
        }
      }
    },
    setFocusedVersionId: (focusedVersionId) => set({ focusedVersionId }),
    setTheme: (theme, origin) => {
      const prevTheme = get().theme;
      if (prevTheme === theme) {
        applyThemeToDom(theme);
        try {
          window.localStorage.setItem('reconflow-theme', theme);
        } catch {
          // ignore
        }
        return;
      }
      runAnimatedThemeChange({
        fromTheme: prevTheme,
        toTheme: theme,
        origin,
        commitTheme: () => {
          applyThemeToDom(theme);
          try {
            window.localStorage.setItem('reconflow-theme', theme);
          } catch {
            // ignore
          }
          try {
            flushSync(() => {
              set({ theme });
            });
          } catch {
            set({ theme });
          }
        },
      });
    },
    toggleTheme: (origin) => {
      const next = get().theme === 'dark' ? 'light' : 'dark';
      get().setTheme(next, origin);
    },
    setEdgeStyle: (edgeStyle) => {
      try {
        window.localStorage.setItem('reconflow-edge-style', edgeStyle);
      } catch {
        // Ignore storage unavailability
      }
      set({ edgeStyle });
    },
    setDotIntensity: (intensity) => {
      const clamped = Math.max(0, Math.min(100, Math.round(intensity)));
      try {
        window.localStorage.setItem('reconflow-dot-intensity', String(clamped));
      } catch {
        // Ignore storage unavailability
      }
      set({ dotIntensity: clamped });
    },
    setCommandPaletteOpen: (commandPaletteOpen) => set({ commandPaletteOpen }),
    setNewWorkflowModalOpen: (newWorkflowModalOpen) => set({ newWorkflowModalOpen }),
    setImportWorkflowModalOpen: (importWorkflowModalOpen) => set({ importWorkflowModalOpen }),
    setJsEditorNodeId: (jsEditorNodeId) => set({ jsEditorNodeId }),
    setHoveredNodeId: (hoveredNodeId) => set({ hoveredNodeId }),
    setAssignServerModalOpen: (assignServerModalOpen) => set({ assignServerModalOpen }),
    setIssuesPanelOpen: (issuesPanelOpen) => set({ issuesPanelOpen }),
    clearPreRunIssues: () => set({ preRunIssues: [] }),
    clearEdgeRoutes: () => set({ edgeRoutes: {} }),
    setCloudHistoryOpen: (cloudHistoryOpen) => {
      // Legacy trigger now navigates directly to the dedicated Versions tab
      if (cloudHistoryOpen && get().workflow) {
        get().setWorkflowTab('versions');
      }
      set({ cloudHistoryOpen: false });
    },
    dismissRecoveryBanner: () => {
      const { workspaceId, recoveryKey } = get();
      if (workspaceId && recoveryKey) {
        saveLocalWorkspaceSession({
          workspaceId,
          recoveryKey,
          bannerDismissed: true,
          createdAt: get().workspace?.createdAt ?? new Date().toISOString(),
        });
      }
      set({ recoveryBannerDismissed: true });
    },
    dismissConflictBanner: () =>
      set((state) => ({
        conflictBanner: null,
        syncStatus: state.syncStatus === 'conflict' ? 'saved' : state.syncStatus,
      })),
    keepLocalDraftAfterConflict: async () => {
      const banner = get().conflictBanner;
      const current = get().workflow;
      if (!banner?.overwrittenDraft || !current) return;
      const mergedDraft: WorkflowGraph = {
        ...structuredClone(banner.overwrittenDraft),
        revision: current.draftRevision ?? current.revision ?? banner.latestRevision,
        draftRevision: current.draftRevision ?? current.revision ?? banner.latestRevision,
      };
      set({
        workflow: mergedDraft,
        conflictBanner: null,
      });
      workflowSaver.schedule();
      await workflowSaver.flushNow();
      showToast('ok', 'Kept your local draft and synced to cloud');
    },
    requestWorkflowExit: (target) => {
      void get().flushWorkflowAutosaveNow();
      get().setView(target);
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

    getRecoveryLink: () => {
      const { workspaceId, recoveryKey } = get();
      if (!workspaceId || !recoveryKey) return null;
      return buildRecoveryLink(workspaceId, recoveryKey);
    },

    flushOfflineQueue: async () => {
      const wsId = get().workspaceId;
      if (!wsId || !get().backendAvailable) return;
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        set({ syncStatus: 'offline' });
        return;
      }
      const queued = await listOfflineMutations(wsId);
      if (queued.length === 0) {
        set({ pendingOfflineCount: 0 });
        return;
      }
      set({ syncStatus: 'saving' });
      let hadFailure = false;
      for (const item of queued) {
        try {
          const res = await apiFetch<Record<string, unknown>>(
            item.url,
            {
              method: item.method,
              body: JSON.stringify(item.body),
            },
            getAuth(),
          );
          await removeOfflineMutation(item.key);
          if (item.key.startsWith('workflow:') && res.workflow) {
            const savedWf = res.workflow as WorkflowGraph;
            workflowSaver.markSynced(savedWf);
            broadcastWorkflowSynced(savedWf);
            const cur = get().workflow;
            set({
              workflow: cur?.id === savedWf.id ? savedWf : cur,
              workflows: [savedWf, ...get().workflows.filter((w) => w.id !== savedWf.id)],
            });
          }
        } catch (err) {
          if (err instanceof ApiError && err.status === 409) {
            const latest = err.payload.latestWorkflow as WorkflowGraph | undefined;
            const previousVersionId =
              typeof err.payload.previousVersionId === 'string' ? err.payload.previousVersionId : null;
            await removeOfflineMutation(item.key);
            if (latest) {
              workflowSaver.markSynced(latest);
              set({
                workflow: latest,
                workflows: [latest, ...get().workflows.filter((w) => w.id !== latest.id)],
                syncStatus: 'conflict',
                conflictBanner: {
                  message: `Updated in another tab (Rev ${latest.revision ?? 1}) — keeping newest version.`,
                  previousVersionId,
                  latestRevision: latest.revision ?? 1,
                },
              });
            }
          } else {
            hadFailure = true;
          }
        }
      }
      const remaining = await refreshPendingOfflineCount();
      if (hadFailure || remaining.length > 0) {
        set({ syncStatus: 'offline' });
        scheduleOfflineRetry();
      } else {
        offlineRetryAttempt = 0;
        set({ syncStatus: 'saved', lastSavedAt: new Date().toISOString() });
      }
    },

    refreshWorkspaceSummary: async () => {
      if (!get().workspaceId || !get().authVerifier) return;
      if (!get().backendAvailable) {
        const computed = buildLocalWorkspaceSummary(get().workflows, get().servers, get().runs);
        set({
          workspaceSummary: computed.summary,
          workflowSummaries: computed.workflowSummaries,
          serversHealth: computed.serversHealth,
        });
        return;
      }
      try {
        const snap = await apiFetch<WorkspaceSnapshotResponse>('/api/workspace/summary', {}, getAuth());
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
      if (!hash || hash === 'workspace' || hash.startsWith('recovery/')) {
        set({ view: 'workspace' });
        return;
      }
      if (hash === 'servers' || hash === 'runs' || hash === 'templates' || hash === 'settings' || hash === 'admin') {
        set({ view: hash });
        return;
      }
      if (hash.startsWith('workflow/')) {
        const parts = hash.split('/');
        const wfId = parts[1];
        const subTab: WorkflowEditorTab =
          parts[2] === 'settings' || parts[2] === 'runs' || parts[2] === 'versions' ? parts[2] : 'graph';
        const focusVer = parts[2] === 'versions' && parts[3] ? parts[3] : null;
        if (wfId) {
          await get().openWorkflow(wfId, subTab, { focusVersionId: focusVer });
        }
        return;
      }
      if (hash.startsWith('run/')) {
        const runId = hash.slice(4);
        if (runId) {
          try {
            const res = await apiFetch<{ run: RunRecord }>(
              `/api/runs/${encodeURIComponent(runId)}`,
              {},
              getAuth(),
            );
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
      applyThemeToDom(get().theme);

      if (typeof window !== 'undefined' && !onlineListenerBound) {
        onlineListenerBound = true;
        window.addEventListener('online', () => {
          if (get().backendAvailable) {
            void get().flushOfflineQueue();
          }
        });
        window.addEventListener('blur', () => {
          void get().flushWorkflowAutosaveNow();
        });
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'hidden') {
            void get().flushWorkflowAutosaveNow();
          }
        });
        window.addEventListener('pagehide', () => {
          flushDraftOnPageUnload();
        });
      }

      const fetchBootstrapFor = async (workspaceId: string, authVerifier: string) =>
        apiFetch<{
          user: WorkspaceUser;
          workspace: WorkspaceRecord;
          workspaceSnapshot: WorkspaceSnapshotResponse;
          servers: ServerRecord[];
          workflows: WorkflowGraph[];
          runs: RunRecord[];
          settings: {
            transportMode: 'mock' | 'ssh';
            rateLimits: RateLimitDefaults;
            retention?: GlobalRetentionSettings;
          };
          auditLogs: AuditEntry[];
          templates: WorkflowTemplate[];
          signingKey?: { publicKeyPem: string; fingerprint: string; encryptedPrivateKey: string } | null;
          runtimeConfig?: RuntimePublicConfig;
          allowMockTransport?: boolean;
          deploymentMode?: DeploymentMode;
          storage?: StorageDiagnostics;
        }>('/api/bootstrap', {}, { workspaceId, authVerifier });

      // Load runtime /config.json first (zero build-time host baking)
      const runtimeCfg = await fetchRuntimeConfig();
      set({ runtimeConfig: runtimeCfg });

      // Step 0: Always guarantee a valid local recovery key & workspace ID first
      // (never leaves recoveryKey null / "Not initialized" even if backend is offline or static Vercel).
      const fromHash = typeof window !== 'undefined' ? parseRecoveryHash(window.location.hash) : null;
      const existingLocal = loadLocalWorkspaceSession();
      let ensuredWsId = fromHash?.workspaceId ?? existingLocal?.workspaceId ?? generateWorkspaceId();
      let ensuredKey = fromHash?.recoveryKey ?? existingLocal?.recoveryKey ?? generateRecoveryKey();
      let ensuredBannerDismissed = fromHash ? true : (existingLocal?.bannerDismissed ?? false);
      const ensuredCreatedAt = existingLocal?.createdAt ?? new Date().toISOString();
      let ensuredVerifier = await deriveAuthVerifier(ensuredKey);

      saveLocalWorkspaceSession({
        workspaceId: ensuredWsId,
        recoveryKey: ensuredKey,
        bannerDismissed: ensuredBannerDismissed,
        createdAt: ensuredCreatedAt,
      });

      try {
        const hasBackend = await detectWorkingApiBase();
        if (!hasBackend) {
          throw new BackendUnavailableError('No live ReconFlow backend detected; using browser-local workspace.');
        }

        // Check AUTH_MODE=password gate before calling workspace APIs
        try {
          const gate = await apiFetch<{ required: boolean; unlocked: boolean }>('/api/admin-auth/status', {}, undefined, 0);
          if (gate.required && !gate.unlocked) {
            set({
              adminAuthRequired: true,
              adminUnlocked: false,
              loading: false,
            });
            return;
          }
          set({ adminAuthRequired: gate.required, adminUnlocked: true });
        } catch {
          // ignore if endpoint not present on older backend
        }

        let bootstrapData: Awaited<ReturnType<typeof fetchBootstrapFor>> | null = null;

        // 1. Recovery link in URL fragment (#recovery/<wsId>.<key>)
        if (fromHash) {
          try {
            bootstrapData = await fetchBootstrapFor(ensuredWsId, ensuredVerifier);
            window.history.replaceState(null, '', `${window.location.pathname}#workspace`);
            showToast('ok', `Opened workspace "${bootstrapData.workspace.name}" via recovery link`);
          } catch (err) {
            if (isBackendUnavailableErr(err)) throw err;
            showToast('err', 'Recovery link is invalid or workspace was not found. Opening local workspace.');
            // Fall back to existing local session or new workspace
            ensuredWsId = existingLocal?.workspaceId ?? generateWorkspaceId();
            ensuredKey = existingLocal?.recoveryKey ?? generateRecoveryKey();
            ensuredVerifier = await deriveAuthVerifier(ensuredKey);
            ensuredBannerDismissed = existingLocal?.bannerDismissed ?? false;
          }
        }

        // 2. Try loading existing workspace from backend (only if we had a saved local session)
        if (!bootstrapData && existingLocal) {
          try {
            bootstrapData = await fetchBootstrapFor(ensuredWsId, ensuredVerifier);
          } catch (err) {
            if (isBackendUnavailableErr(err)) throw err;
            // Workspace ID not registered on server yet -> register it below
          }
        }

        // 3. First visit or new server DB: provision workspace on backend using our ensured key
        if (!bootstrapData) {
          try {
            await apiFetch<{ workspace: WorkspaceRecord }>('/api/workspaces/anonymous', {
              method: 'POST',
              body: JSON.stringify({
                workspaceId: ensuredWsId,
                authVerifier: ensuredVerifier,
                name: 'Recon workspace',
              }),
            });
          } catch (err) {
            if (isBackendUnavailableErr(err)) throw err;
            // If workspace ID collided (409), generate a brand-new ID + key and retry once
            ensuredWsId = generateWorkspaceId();
            ensuredKey = generateRecoveryKey();
            ensuredVerifier = await deriveAuthVerifier(ensuredKey);
            ensuredBannerDismissed = false;
            await apiFetch<{ workspace: WorkspaceRecord }>('/api/workspaces/anonymous', {
              method: 'POST',
              body: JSON.stringify({
                workspaceId: ensuredWsId,
                authVerifier: ensuredVerifier,
                name: 'Recon workspace',
              }),
            });
          }
          bootstrapData = await fetchBootstrapFor(ensuredWsId, ensuredVerifier);
          saveLocalWorkspaceSession({
            workspaceId: ensuredWsId,
            recoveryKey: ensuredKey,
            bannerDismissed: ensuredBannerDismissed,
            createdAt: bootstrapData.workspace.createdAt,
          });
        }

        const wf = bootstrapData.workflows[0] ?? null;

        // Unlock or initialize browser-side ECDSA P-256 workspace signing key (zero-knowledge encrypted with recoveryKey)
        let signingBundle: WorkspaceSigningKeyBundle | null = null;
        try {
          if (bootstrapData.signingKey) {
            signingBundle = await unlockWorkspaceSigningKey(ensuredKey, bootstrapData.signingKey);
          } else {
            signingBundle = await generateWorkspaceSigningKeyPair(ensuredKey);
            await apiFetch(
              '/api/workspace/signing-key',
              {
                method: 'PUT',
                body: JSON.stringify({
                  publicKeyPem: signingBundle.publicKeyPem,
                  fingerprint: signingBundle.fingerprint,
                  encryptedPrivateKey: signingBundle.encryptedPrivateKey,
                }),
              },
              { workspaceId: ensuredWsId, authVerifier: ensuredVerifier },
            );
          }
        } catch {
          // SubtleCrypto unavailable in insecure non-localhost HTTP context
        }

        set({
          backendAvailable: true,
          runtimeConfig: bootstrapData.runtimeConfig ?? runtimeCfg,
          workspaceSigningKey: signingBundle,
          deploymentMode: bootstrapData.deploymentMode ?? 'cloud',
          storageInfo: bootstrapData.storage ?? null,
          workspaceId: ensuredWsId,
          recoveryKey: ensuredKey,
          authVerifier: ensuredVerifier,
          recoveryBannerDismissed: ensuredBannerDismissed,
          allowMockTransport: Boolean(bootstrapData.allowMockTransport),
          user: bootstrapData.user,
          workspace: bootstrapData.workspace,
          workspaceSummary: bootstrapData.workspaceSnapshot.summary,
          workflowSummaries: bootstrapData.workspaceSnapshot.workflows,
          serversHealth: bootstrapData.workspaceSnapshot.serversHealth,
          activities: bootstrapData.workspaceSnapshot.activities,
          servers: bootstrapData.servers,
          selectedServerId: bootstrapData.servers[0]?.id ?? null,
          workflows: bootstrapData.workflows,
          workflow: wf,
          runs: bootstrapData.runs,
          activeRun: wf ? (bootstrapData.runs.find((r) => r.workflowId === wf.id) ?? null) : (bootstrapData.runs[0] ?? null),
          templates: bootstrapData.templates,
          customTemplates: (() => {
            try {
              const raw = window.localStorage.getItem(`reconflow.custom-templates.v1:${ensuredWsId}`);
              return raw ? (JSON.parse(raw) as WorkflowTemplate[]) : [];
            } catch {
              return [];
            }
          })(),
          workspaceApiKeyMeta: loadApiKeyMeta(ensuredWsId),
          auditLogs: bootstrapData.auditLogs,
          transportMode: bootstrapData.settings.transportMode,
          rateLimits: bootstrapData.settings.rateLimits,
          retentionSettings: bootstrapData.settings.retention ?? {
            maxRunsPerWorkflow: 200,
            maxRunAgeDays: 90,
          },
          syncStatus: 'saved',
          lastSavedAt: new Date().toISOString(),
          loading: false,
        });
        for (const item of bootstrapData.workflows) {
          workflowSaver.markSynced(item);
        }

        startWorkspaceStream();
        await get().flushOfflineQueue();
        await get().applyHashRoute();
      } catch {
        // Standalone static hosting (e.g. Vercel frontend without external Node/SSH backend)
        // or temporary network disconnect: boot cleanly in persistent browser-local mode
        // with recovery key fully initialized and zero NetworkError crashes.
        const localBlob = loadLocalWorkspaceBlob(ensuredWsId, ensuredCreatedAt);
        const computed = buildLocalWorkspaceSummary(localBlob.workflows, localBlob.servers, localBlob.runs);
        const wf = localBlob.workflows[0] ?? null;
        set({
          backendAvailable: false,
          deploymentMode: 'cloud',
          storageInfo: null,
          workspaceId: ensuredWsId,
          recoveryKey: ensuredKey,
          authVerifier: ensuredVerifier,
          recoveryBannerDismissed: ensuredBannerDismissed,
          allowMockTransport: false,
          user: {
            id: ensuredWsId,
            email: 'anonymous@workspace.local',
            workspaceId: ensuredWsId,
            role: 'owner',
          },
          workspace: localBlob.workspace,
          workspaceSummary: computed.summary,
          workflowSummaries: computed.workflowSummaries,
          serversHealth: computed.serversHealth,
          activities: localBlob.activities,
          servers: localBlob.servers,
          selectedServerId: localBlob.servers[0]?.id ?? null,
          workflows: localBlob.workflows,
          workflow: wf,
          runs: localBlob.runs,
          activeRun: wf ? (localBlob.runs.find((r) => r.workflowId === wf.id) ?? null) : null,
          templates: buildTemplates(),
          customTemplates: (() => {
            try {
              const raw = window.localStorage.getItem(`reconflow.custom-templates.v1:${ensuredWsId}`);
              return raw ? (JSON.parse(raw) as WorkflowTemplate[]) : [];
            } catch {
              return [];
            }
          })(),
          workspaceApiKeyMeta: loadApiKeyMeta(ensuredWsId),
          auditLogs: localBlob.auditLogs,
          transportMode: 'ssh',
          rateLimits: localBlob.rateLimits,
          syncStatus: 'saved',
          lastSavedAt: new Date().toISOString(),
          loading: false,
        });
        for (const item of localBlob.workflows) {
          workflowSaver.markSynced(item);
        }
        await get().applyHashRoute();
      }
    },

    rotateRecoveryKey: async () => {
      let oldKey = get().recoveryKey;
      let wsId = get().workspaceId;
      if (!oldKey || !wsId) {
        const local = loadLocalWorkspaceSession();
        wsId = local?.workspaceId ?? generateWorkspaceId();
        oldKey = local?.recoveryKey ?? generateRecoveryKey();
      }
      const newKey = generateRecoveryKey();
      const newVerifier = await deriveAuthVerifier(newKey);

      // Re-encrypt every server's browser-encrypted secret envelope locally before uploading
      const reEncryptedServers: Array<{ id: string; clientEncryptedSecrets: string }> = [];
      const updatedLocalServers: ServerRecord[] = [];
      for (const srv of get().servers) {
        if (!srv.clientEncryptedSecrets) {
          updatedLocalServers.push(srv);
          continue;
        }
        const plain = await decryptSecretsFromCloud(oldKey, srv.clientEncryptedSecrets);
        const reCipher = await encryptSecretsForCloud(newKey, plain);
        reEncryptedServers.push({ id: srv.id, clientEncryptedSecrets: reCipher });
        updatedLocalServers.push({ ...srv, clientEncryptedSecrets: reCipher });
      }

      if (!get().backendAvailable) {
        saveLocalWorkspaceSession({
          workspaceId: wsId,
          recoveryKey: newKey,
          bannerDismissed: false,
          createdAt: get().workspace?.createdAt ?? new Date().toISOString(),
        });
        set({
          workspaceId: wsId,
          recoveryKey: newKey,
          authVerifier: newVerifier,
          recoveryBannerDismissed: false,
          servers: updatedLocalServers,
        });
        syncCurrentStateToLocalStorage();
        showToast('ok', 'Recovery key rotated and server secrets re-encrypted. Save your new key.');
        return newKey;
      }

      const res = await apiFetch<{ ok: boolean; servers: ServerRecord[] }>(
        '/api/workspace/rotate-recovery-key',
        {
          method: 'POST',
          body: JSON.stringify({
            newAuthVerifier: newVerifier,
            reEncryptedServers,
          }),
        },
        getAuth(),
      );

      if (oldKey) {
        try {
          await reencryptWorkspaceApiKeys(wsId, oldKey, newKey);
        } catch {
          // Ignore if no API keys were stored
        }
      }

      saveLocalWorkspaceSession({
        workspaceId: wsId,
        recoveryKey: newKey,
        bannerDismissed: false,
        createdAt: get().workspace?.createdAt ?? new Date().toISOString(),
      });

      set({
        recoveryKey: newKey,
        authVerifier: newVerifier,
        recoveryBannerDismissed: false,
        servers: res.servers,
      });

      startWorkspaceStream();
      void get().refreshAuditLogs();
      showToast('ok', 'Recovery key rotated and server secrets re-encrypted. Save your new key.');
      return newKey;
    },

    downloadWorkspaceBackup: async () => {
      if (!get().backendAvailable) {
        showToast('err', 'Workspace backup export requires a running ReconFlow server.');
        return;
      }
      try {
        const backup = await apiFetch<Record<string, unknown>>(
          '/api/workspace/backup',
          {},
          getAuth(),
        );
        const dateStamp = new Date().toISOString().slice(0, 10);
        const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `reconflow-workspace-backup-${dateStamp}.json`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
        showToast('ok', 'Downloaded workspace JSON backup from server.');
      } catch (err) {
        showToast('err', err instanceof Error ? err.message : 'Failed to export workspace backup.');
      }
    },

    openWorkflow: async (workflowId, tab = 'graph', opts) => {
      const targetTab: WorkflowEditorTab = opts?.openVersions ? 'versions' : tab;
      if (!get().backendAvailable) {
        const found = get().workflows.find((w) => w.id === workflowId);
        if (!found) {
          showToast('err', 'Workflow not found in local workspace.');
          return;
        }
        workflowSaver.markSynced(found);
        const wfRuns = get().runs.filter((r) => r.workflowId === workflowId);
        set({
          workflow: found,
          selectedNodeId: null,
          past: [],
          future: [],
          conflictBanner: null,
          triggerMigrationNotice: null,
          layoutChainLabels: [],
          quickAddAnchor: null,
          activeRun: wfRuns[0] ?? null,
          view: 'workflow',
          workflowTab: targetTab,
          focusedVersionId: opts?.focusVersionId ?? null,
        });
        updateUrlHash(targetTab === 'graph' ? `#workflow/${workflowId}` : `#workflow/${workflowId}/${targetTab}`);
        if (targetTab === 'versions' || targetTab === 'settings') {
          await get().loadWorkflowVersions(workflowId);
        }
        return;
      }
      try {
        if (get().workflow && get().workflow!.id !== workflowId) {
          await workflowSaver.flushNow();
        }
        const res = await apiFetch<{
          workflow: WorkflowGraph;
          summary: WorkflowSummary;
          runs: RunRecord[];
        }>(`/api/workflows/${encodeURIComponent(workflowId)}`, {}, getAuth());
        workflowSaver.markSynced(res.workflow);
        const latest = res.runs[0] ?? null;
        set({
          workflow: res.workflow,
          workflows: [res.workflow, ...get().workflows.filter((w) => w.id !== res.workflow.id)],
          selectedNodeId: null,
          past: [],
          future: [],
          conflictBanner: null,
          triggerMigrationNotice: null,
          layoutChainLabels: [],
          quickAddAnchor: null,
          activeRun: latest,
          runs: [
            ...res.runs,
            ...get().runs.filter((r) => !res.runs.some((nr) => nr.id === r.id)),
          ],
          view: 'workflow',
          workflowTab: targetTab,
          focusedVersionId: opts?.focusVersionId ?? null,
        });
        updateUrlHash(targetTab === 'graph' ? `#workflow/${workflowId}` : `#workflow/${workflowId}/${targetTab}`);
        if (latest && (latest.status === 'running' || latest.status === 'paused' || latest.status === 'queued')) {
          attachRunStream(latest.id);
        }
        if (targetTab === 'versions' || targetTab === 'settings') {
          await get().loadWorkflowVersions(workflowId);
        }
      } catch (err) {
        showToast('err', err instanceof Error ? err.message : 'Unable to open workflow');
      }
    },

    openWorkflowVersion: async (workflowId, versionId = null) => {
      await get().openWorkflow(workflowId, 'versions', { focusVersionId: versionId });
    },

    createWorkflow: async (input) => {
      if (!get().backendAvailable) {
        const wsId = get().workspaceId ?? generateWorkspaceId();
        const wf = createLocalWorkflowRecord(wsId, input);
        const nextWorkflows = [wf, ...get().workflows];
        const computed = buildLocalWorkspaceSummary(nextWorkflows, get().servers, get().runs);
        set({
          workflows: nextWorkflows,
          workspaceSummary: computed.summary,
          workflowSummaries: computed.workflowSummaries,
          newWorkflowModalOpen: false,
          syncStatus: 'saved',
          lastSavedAt: new Date().toISOString(),
        });
        syncCurrentStateToLocalStorage();
        showToast('ok', `Created workflow "${wf.name}"`);
        return wf;
      }
      const res = await apiFetch<{ workflow: WorkflowGraph; summary: WorkflowSummary }>(
        '/api/workflows',
        { method: 'POST', body: JSON.stringify(input) },
        getAuth(),
      );
      workflowSaver.markSynced(res.workflow);
      set({
        workflows: [res.workflow, ...get().workflows],
        workflowSummaries: [res.summary, ...get().workflowSummaries.filter((w) => w.id !== res.summary.id)],
        newWorkflowModalOpen: false,
        syncStatus: 'saved',
        lastSavedAt: new Date().toISOString(),
      });
      showToast('ok', `Created workflow "${res.workflow.name}"`);
      return res.workflow;
    },

    importWorkflowFromJson: async (rawJson) => {
      if (!get().backendAvailable) {
        const wsId = get().workspaceId ?? generateWorkspaceId();
        const { workflow: rawImported, unknownNodeTypes } = importLocalWorkflowRecord(wsId, rawJson);
        const laid = await computeLayeredLayout(rawImported.nodes, rawImported.edges, {
          stageGroups: rawImported.stageGroups,
        });
        const workflow: WorkflowGraph = {
          ...rawImported,
          nodes: laid.nodes,
          stageGroups: laid.stageGroups ?? rawImported.stageGroups,
        };
        const nextWorkflows = [workflow, ...get().workflows];
        const computed = buildLocalWorkspaceSummary(nextWorkflows, get().servers, get().runs);
        set((state) => ({
          workflows: nextWorkflows,
          workspaceSummary: computed.summary,
          workflowSummaries: computed.workflowSummaries,
          edgeRoutes: laid.edgeRoutes,
          layoutChainLabels: laid.chains,
          fitViewNonce: state.fitViewNonce + 1,
          importWorkflowModalOpen: false,
          syncStatus: 'saved',
          lastSavedAt: new Date().toISOString(),
        }));
        syncCurrentStateToLocalStorage();
        showToast('ok', `Imported workflow "${workflow.name}" (server bindings reset)`);
        return { workflow, unknownNodeTypes };
      }
      const res = await apiFetch<{
        workflow: WorkflowGraph;
        summary: WorkflowSummary;
        unknownNodeTypes: string[];
      }>(
        '/api/workflows/import',
        { method: 'POST', body: JSON.stringify({ rawJson }) },
        getAuth(),
      );
      const laid = await computeLayeredLayout(res.workflow.nodes, res.workflow.edges, {
        stageGroups: res.workflow.stageGroups,
      });
      const laidWorkflow: WorkflowGraph = {
        ...res.workflow,
        nodes: laid.nodes,
        stageGroups: laid.stageGroups ?? res.workflow.stageGroups,
      };
      set((state) => ({
        workflows: [laidWorkflow, ...state.workflows.filter((w) => w.id !== laidWorkflow.id)],
        workflowSummaries: [res.summary, ...state.workflowSummaries.filter((w) => w.id !== res.summary.id)],
        edgeRoutes: laid.edgeRoutes,
        layoutChainLabels: laid.chains,
        fitViewNonce: state.fitViewNonce + 1,
        importWorkflowModalOpen: false,
        syncStatus: 'saved',
        lastSavedAt: new Date().toISOString(),
      }));
      // Persist the auto-laid-out coordinates back to the server cleanly
      try {
        await apiFetch(`/api/workflows/${encodeURIComponent(laidWorkflow.id)}`, {
          method: 'PUT',
          body: JSON.stringify(laidWorkflow),
        }, getAuth());
      } catch {
        // Non-fatal: layout is already applied in memory
      }
      showToast('ok', `Imported workflow "${laidWorkflow.name}" (server bindings reset)`);
      return { workflow: laidWorkflow, unknownNodeTypes: res.unknownNodeTypes };
    },

    duplicateWorkflow: async (workflowId) => {
      if (!get().backendAvailable) {
        const orig = get().workflows.find((w) => w.id === workflowId);
        if (!orig) return;
        const now = new Date().toISOString();
        const copy: WorkflowGraph = {
          ...structuredClone(orig),
          id: `wf-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
          name: `${orig.name} (copy)`,
          revision: 1,
          draftRevision: 1,
          createdAt: now,
          updatedAt: now,
          draftUpdatedAt: now,
          archivedAt: null,
        };
        const nextWorkflows = [copy, ...get().workflows];
        const computed = buildLocalWorkspaceSummary(nextWorkflows, get().servers, get().runs);
        set({
          workflows: nextWorkflows,
          workspaceSummary: computed.summary,
          workflowSummaries: computed.workflowSummaries,
          syncStatus: 'saved',
          lastSavedAt: now,
        });
        syncCurrentStateToLocalStorage();
        showToast('ok', `Duplicated "${copy.name}"`);
        return;
      }
      try {
        const res = await apiFetch<{ workflow: WorkflowGraph; summary: WorkflowSummary }>(
          `/api/workflows/${encodeURIComponent(workflowId)}/duplicate`,
          { method: 'POST' },
          getAuth(),
        );
        set({
          workflows: [res.workflow, ...get().workflows],
          workflowSummaries: [res.summary, ...get().workflowSummaries.filter((w) => w.id !== res.summary.id)],
          syncStatus: 'saved',
          lastSavedAt: new Date().toISOString(),
        });
        showToast('ok', `Duplicated "${res.workflow.name}"`);
      } catch (err) {
        showToast('err', err instanceof Error ? err.message : 'Failed to duplicate workflow');
      }
    },

    archiveWorkflow: async (workflowId) => {
      if (!get().backendAvailable) {
        const nextWorkflows = get().workflows.filter((w) => w.id !== workflowId);
        const computed = buildLocalWorkspaceSummary(nextWorkflows, get().servers, get().runs);
        set({
          workflows: nextWorkflows,
          workspaceSummary: computed.summary,
          workflowSummaries: computed.workflowSummaries,
          syncStatus: 'saved',
          lastSavedAt: new Date().toISOString(),
        });
        if (get().workflow?.id === workflowId) {
          set({ view: 'workspace', workflow: nextWorkflows[0] ?? null });
          updateUrlHash('#workspace');
        }
        syncCurrentStateToLocalStorage();
        showToast('info', 'Workflow archived');
        return;
      }
      try {
        await apiFetch(
          `/api/workflows/${encodeURIComponent(workflowId)}/archive`,
          { method: 'POST', body: JSON.stringify({ archived: true }) },
          getAuth(),
        );
        set({
          workflowSummaries: get().workflowSummaries.filter((w) => w.id !== workflowId),
          workflows: get().workflows.filter((w) => w.id !== workflowId),
          syncStatus: 'saved',
          lastSavedAt: new Date().toISOString(),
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

    deleteWorkflow: async (workflowId) => {
      if (!get().backendAvailable) {
        const nextWorkflows = get().workflows.filter((w) => w.id !== workflowId);
        const nextRuns = get().runs.filter((r) => r.workflowId !== workflowId);
        const computed = buildLocalWorkspaceSummary(nextWorkflows, get().servers, nextRuns);
        set({
          workflows: nextWorkflows,
          runs: nextRuns,
          workspaceSummary: computed.summary,
          workflowSummaries: computed.workflowSummaries,
          syncStatus: 'saved',
          lastSavedAt: new Date().toISOString(),
        });
        if (get().workflow?.id === workflowId) {
          set({ view: 'workspace', workflow: nextWorkflows[0] ?? null, activeRun: null });
          updateUrlHash('#workspace');
        }
        syncCurrentStateToLocalStorage();
        showToast('info', 'Workflow deleted permanently');
        return;
      }
      try {
        await apiFetch(
          `/api/workflows/${encodeURIComponent(workflowId)}`,
          { method: 'DELETE' },
          getAuth(),
        );
        set({
          workflowSummaries: get().workflowSummaries.filter((w) => w.id !== workflowId),
          workflows: get().workflows.filter((w) => w.id !== workflowId),
          runs: get().runs.filter((r) => r.workflowId !== workflowId),
          syncStatus: 'saved',
          lastSavedAt: new Date().toISOString(),
        });
        if (get().workflow?.id === workflowId) {
          set({ view: 'workspace', workflow: null, activeRun: null });
          updateUrlHash('#workspace');
        }
        showToast('info', 'Workflow deleted permanently');
      } catch (err) {
        showToast('err', err instanceof Error ? err.message : 'Failed to delete workflow');
      }
    },

    saveWorkflowSettings: async (workflowId, payload, opts) => {
      set({ syncStatus: 'saving' });
      const queueKey = `workflow-settings:${workflowId}`;
      const wsId = get().workspaceId;

      if (!get().backendAvailable) {
        const existing = get().workflows.find((w) => w.id === workflowId);
        if (!existing) {
          set({ syncStatus: 'idle' });
          return;
        }
        const now = new Date().toISOString();
        const prevDefaultServerId = existing.settings?.defaultServerId ?? null;
        const nextSettings: WorkflowSettings = {
          ...(existing.settings ?? createDefaultWorkflowSettings(existing.targetLabel ?? '')),
          ...(payload.settings ?? {}),
        };
        const nextDefaultServerId = nextSettings.defaultServerId ?? null;
        const shouldPropagate =
          payload.applyDefaultServerToAllNodes === true ||
          nextDefaultServerId !== prevDefaultServerId;
        const nextNodes = shouldPropagate
          ? applyDefaultServerToWorkflowNodes(existing.nodes, nextDefaultServerId, prevDefaultServerId)
          : existing.nodes;
        const updatedWf: WorkflowGraph = {
          ...existing,
          name: payload.name ?? existing.name,
          description: payload.description ?? existing.description,
          targetLabel: payload.targetLabel ?? existing.targetLabel,
          nodes: nextNodes,
          settings: nextSettings,
          scope: {
            ...existing.scope,
            inScope: nextSettings.scopeIn,
            outOfScope: nextSettings.scopeOut,
            authorized: Boolean(nextSettings.authorizedAckAt),
            authorizedAt: nextSettings.authorizedAckAt,
            authorizedBy: nextSettings.authorizedAckBy,
          },
          revision: (existing.revision ?? 1) + 1,
          updatedAt: now,
        };
        const nextWorkflows = [updatedWf, ...get().workflows.filter((w) => w.id !== workflowId)];
        const computed = buildLocalWorkspaceSummary(nextWorkflows, get().servers, get().runs);
        const isCurrent = get().workflow?.id === workflowId;
        set({
          workflow: isCurrent ? updatedWf : get().workflow,
          workflows: nextWorkflows,
          workspaceSummary: computed.summary,
          workflowSummaries: computed.workflowSummaries,
          syncStatus: 'saved',
          lastSavedAt: now,
        });
        syncCurrentStateToLocalStorage();
        if (!opts?.silent) {
          showToast('ok', `Saved settings for "${updatedWf.name}"`);
        }
        return;
      }

      // Optimistically reflect workflow settings (and default server propagation) in UI immediately
      const currentExisting = get().workflows.find((w) => w.id === workflowId) ?? (get().workflow?.id === workflowId ? get().workflow : null);
      if (currentExisting) {
        const prevDefaultSrv = currentExisting.settings?.defaultServerId ?? null;
        const nextDefaultSrv = payload.settings?.defaultServerId ?? null;
        const shouldProp =
          payload.applyDefaultServerToAllNodes === true ||
          nextDefaultSrv !== prevDefaultSrv;
        const optimisticWf: WorkflowGraph = {
          ...currentExisting,
          name: payload.name ?? currentExisting.name,
          description: payload.description ?? currentExisting.description,
          targetLabel: payload.targetLabel ?? currentExisting.targetLabel,
          nodes: shouldProp
            ? applyDefaultServerToWorkflowNodes(currentExisting.nodes, nextDefaultSrv, prevDefaultSrv)
            : currentExisting.nodes,
          settings: {
            ...(currentExisting.settings ?? createDefaultWorkflowSettings(currentExisting.targetLabel ?? '')),
            ...payload.settings,
            defaultServerId: nextDefaultSrv,
          },
          scope: {
            ...currentExisting.scope,
            inScope: payload.settings.scopeIn,
            outOfScope: payload.settings.scopeOut,
            authorized: Boolean(payload.settings.authorizedAckAt),
            authorizedAt: payload.settings.authorizedAckAt,
            authorizedBy: payload.settings.authorizedAckBy,
          },
        };
        const isCurrent = get().workflow?.id === workflowId;
        set({
          workflow: isCurrent ? optimisticWf : get().workflow,
          workflows: [optimisticWf, ...get().workflows.filter((w) => w.id !== workflowId)],
        });
      }

      try {
        await workflowSaver.flushNow();
        const res = await apiFetch<{ workflow: WorkflowGraph; summary: WorkflowSummary }>(
          `/api/workflows/${encodeURIComponent(workflowId)}/settings`,
          { method: 'PUT', body: JSON.stringify({ ...payload, clientTabId: CLIENT_TAB_ID }) },
          getAuth(),
        );
        await removeOfflineMutation(queueKey);
        await refreshPendingOfflineCount();
        workflowSaver.markSynced(res.workflow);
        broadcastWorkflowSynced(res.workflow);
        const isCurrent = get().workflow?.id === workflowId;
        set({
          workflow: isCurrent ? res.workflow : get().workflow,
          workflows: [res.workflow, ...get().workflows.filter((w) => w.id !== workflowId)],
          workflowSummaries: get().workflowSummaries.map((w) => (w.id === workflowId ? res.summary : w)),
          syncStatus: 'saved',
          lastSavedAt: new Date().toISOString(),
          conflictBanner: null,
        });
        if (!opts?.silent) {
          showToast('ok', `Saved settings for "${res.workflow.name}"`);
        }
      } catch (err) {
        if (wsId && (!(err instanceof ApiError) || err.status >= 500)) {
          await enqueueOfflineMutation({
            key: queueKey,
            workspaceId: wsId,
            method: 'PUT',
            url: `/api/workflows/${encodeURIComponent(workflowId)}/settings`,
            body: payload,
            updatedAt: new Date().toISOString(),
            attempts: 1,
          });
          await refreshPendingOfflineCount();
          set({ syncStatus: 'offline' });
          scheduleOfflineRetry();
          return;
        }
        set({ syncStatus: 'idle' });
        throw err;
      }
    },

    loadWorkflowVersions: async (workflowId) => {
      if (!get().backendAvailable) {
        const wsId = get().workspaceId;
        if (!wsId) {
          set({ workflowVersions: [], workflowVersionsLoading: false });
          return;
        }
        const blob = loadLocalWorkspaceBlob(wsId, get().workspace?.createdAt ?? new Date().toISOString());
        const rawList = blob.workflowVersions[workflowId] ?? [];
        const enriched = rawList.map((ver, idx) => {
          const snap = ver.snapshot ?? ver.graph;
          const prevSnap = rawList[idx + 1]?.snapshot ?? rawList[idx + 1]?.graph ?? null;
          return {
            ...ver,
            number: ver.number ?? ver.revision ?? rawList.length - idx,
            createdBy: ver.createdBy ?? 'manual',
            hash: ver.hash || (snap ? computeCanonicalVersionHash(snap) : ''),
            changeSummary: snap ? diffWorkflowSnapshots(prevSnap, snap).summary : ver.changeSummary,
          };
        });
        set({ workflowVersions: enriched, workflowVersionsLoading: false });
        return;
      }
      set({ workflowVersionsLoading: true });
      try {
        const res = await apiFetch<{ versions: WorkflowVersionRecord[] }>(
          `/api/workflows/${encodeURIComponent(workflowId)}/versions`,
          {},
          getAuth(),
        );
        set({ workflowVersions: res.versions, workflowVersionsLoading: false });
      } catch {
        set({ workflowVersionsLoading: false });
      }
    },

    createWorkflowCheckpoint: async (workflowId, label = null) => {
      await workflowSaver.flushNow();
      if (!get().backendAvailable) {
        const wsId = get().workspaceId;
        const wf = get().workflows.find((w) => w.id === workflowId) ?? get().workflow;
        if (!wsId || !wf) return null;
        const blob = loadLocalWorkspaceBlob(wsId, get().workspace?.createdAt ?? new Date().toISOString());
        const existing = blob.workflowVersions[workflowId] ?? [];
        const hash = computeCanonicalVersionHash(wf);
        const { version, list } = createLocalWorkflowVersion(existing, wf, 'manual', hash, label);
        syncCurrentStateToLocalStorage({ ...blob.workflowVersions, [workflowId]: list });
        await get().loadWorkflowVersions(workflowId);
        showToast('ok', `Created checkpoint v${version.number}${version.label ? ` — ${version.label}` : ''}`);
        return version;
      }
      const res = await apiFetch<{ version: WorkflowVersionRecord; versions: WorkflowVersionRecord[] }>(
        `/api/workflows/${encodeURIComponent(workflowId)}/versions`,
        { method: 'POST', body: JSON.stringify({ label }) },
        getAuth(),
      );
      set({ workflowVersions: res.versions });
      showToast('ok', `Created checkpoint v${res.version.number}${res.version.label ? ` — ${res.version.label}` : ''}`);
      return res.version;
    },

    renameWorkflowVersion: async (workflowId, versionId, label) => {
      if (!get().backendAvailable) {
        const wsId = get().workspaceId;
        if (!wsId) return;
        const blob = loadLocalWorkspaceBlob(wsId, get().workspace?.createdAt ?? new Date().toISOString());
        const existing = blob.workflowVersions[workflowId] ?? [];
        const updated = existing.map((v) =>
          v.id === versionId ? { ...v, label: label && label.trim() ? label.trim() : null } : v,
        );
        syncCurrentStateToLocalStorage({ ...blob.workflowVersions, [workflowId]: updated });
        await get().loadWorkflowVersions(workflowId);
        showToast('ok', 'Version label updated');
        return;
      }
      const res = await apiFetch<{ version: WorkflowVersionRecord; versions: WorkflowVersionRecord[] }>(
        `/api/workflows/${encodeURIComponent(workflowId)}/versions/${encodeURIComponent(versionId)}`,
        { method: 'PATCH', body: JSON.stringify({ label }) },
        getAuth(),
      );
      set({ workflowVersions: res.versions });
      showToast('ok', `Updated label for v${res.version.number}`);
    },

    restoreWorkflowVersion: async (workflowId, versionId) => {
      await workflowSaver.flushNow();
      if (!get().backendAvailable) {
        const wsId = get().workspaceId;
        if (!wsId) return;
        const blob = loadLocalWorkspaceBlob(wsId, get().workspace?.createdAt ?? new Date().toISOString());
        const versions = blob.workflowVersions[workflowId] ?? [];
        const match = versions.find((v) => v.id === versionId);
        const snap = match?.snapshot ?? match?.graph;
        if (!match || !snap) {
          showToast('err', 'Version snapshot is unavailable.');
          return;
        }
        const curWf = get().workflows.find((w) => w.id === workflowId) ?? get().workflow;
        let nextList = versions;
        let createdSafety = false;
        if (curWf) {
          const curHash = computeCanonicalVersionHash(curWf);
          const alreadyExists = versions.some((v) => v.hash === curHash);
          if (!alreadyExists) {
            const safety = createLocalWorkflowVersion(versions, curWf, 'restore', curHash, 'Before restore');
            nextList = safety.list;
            createdSafety = true;
          }
        }
        const now = new Date().toISOString();
        const nextRev = (curWf?.draftRevision ?? curWf?.revision ?? 1) + 1;
        const restored: WorkflowGraph = {
          ...structuredClone(snap),
          id: workflowId,
          name: curWf?.name ?? snap.name,
          revision: nextRev,
          draftRevision: nextRev,
          updatedAt: now,
          draftUpdatedAt: now,
        };
        const nextWorkflows = [restored, ...get().workflows.filter((w) => w.id !== workflowId)];
        const computed = buildLocalWorkspaceSummary(nextWorkflows, get().servers, get().runs);
        workflowSaver.markSynced(restored);
        set({
          workflow: get().workflow?.id === workflowId ? restored : get().workflow,
          workflows: nextWorkflows,
          workspaceSummary: computed.summary,
          workflowSummaries: computed.workflowSummaries,
          conflictBanner: null,
          syncStatus: 'saved',
          lastSavedAt: now,
        });
        syncCurrentStateToLocalStorage({ ...blob.workflowVersions, [workflowId]: nextList });
        await get().loadWorkflowVersions(workflowId);
        showToast(
          'ok',
          createdSafety
            ? `Restored v${match.number} as draft (saved previous draft as "Before restore")`
            : `Restored v${match.number} as draft`,
        );
        return;
      }
      const res = await apiFetch<{
        workflow: WorkflowGraph;
        safetyCheckpoint: WorkflowVersionRecord | null;
        versions: WorkflowVersionRecord[];
        summary: WorkflowSummary;
      }>(
        `/api/workflows/${encodeURIComponent(workflowId)}/versions/${encodeURIComponent(versionId)}/restore`,
        { method: 'POST' },
        getAuth(),
      );
      workflowSaver.markSynced(res.workflow);
      broadcastWorkflowSynced(res.workflow);
      const restoredTarget = res.versions.find((v) => v.id === versionId);
      set({
        workflow: get().workflow?.id === workflowId ? res.workflow : get().workflow,
        workflows: [res.workflow, ...get().workflows.filter((w) => w.id !== workflowId)],
        workflowSummaries: get().workflowSummaries.map((w) => (w.id === workflowId ? res.summary : w)),
        workflowVersions: res.versions,
        conflictBanner: null,
        syncStatus: 'saved',
        lastSavedAt: new Date().toISOString(),
      });
      showToast(
        'ok',
        res.safetyCheckpoint
          ? `Restored v${restoredTarget?.number ?? ''} as draft (saved previous draft as v${res.safetyCheckpoint.number} "Before restore")`
          : `Restored v${restoredTarget?.number ?? ''} as draft`,
      );
    },

    duplicateWorkflowFromVersion: async (workflowId, versionId) => {
      if (!get().backendAvailable) {
        const wsId = get().workspaceId;
        if (!wsId) return null;
        const blob = loadLocalWorkspaceBlob(wsId, get().workspace?.createdAt ?? new Date().toISOString());
        const match = (blob.workflowVersions[workflowId] ?? []).find((v) => v.id === versionId);
        const snap = match?.snapshot ?? match?.graph;
        if (!match || !snap) return null;
        const now = new Date().toISOString();
        const copy: WorkflowGraph = {
          ...structuredClone(snap),
          id: `wf-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
          name: `${snap.name} (v${match.number} copy)`,
          revision: 1,
          draftRevision: 1,
          createdAt: now,
          updatedAt: now,
          draftUpdatedAt: now,
          archivedAt: null,
        };
        const nextWorkflows = [copy, ...get().workflows];
        const computed = buildLocalWorkspaceSummary(nextWorkflows, get().servers, get().runs);
        set({
          workflows: nextWorkflows,
          workspaceSummary: computed.summary,
          workflowSummaries: computed.workflowSummaries,
          syncStatus: 'saved',
          lastSavedAt: now,
        });
        syncCurrentStateToLocalStorage();
        showToast('ok', `Duplicated v${match.number} as "${copy.name}"`);
        return copy;
      }
      const res = await apiFetch<{ workflow: WorkflowGraph; summary: WorkflowSummary }>(
        `/api/workflows/${encodeURIComponent(workflowId)}/versions/${encodeURIComponent(versionId)}/duplicate`,
        { method: 'POST' },
        getAuth(),
      );
      set({
        workflows: [res.workflow, ...get().workflows],
        workflowSummaries: [res.summary, ...get().workflowSummaries.filter((w) => w.id !== res.summary.id)],
      });
      showToast('ok', `Duplicated version as "${res.workflow.name}"`);
      return res.workflow;
    },

    runWorkflowById: async (workflowId, opts) => {
      const wfLocal = get().workflows.find((w) => w.id === workflowId);
      if (wfLocal) {
        const plan = validateAndPlanDag(wfLocal, {
          serverIds: new Set(get().servers.map((s) => s.id)),
        });
        if (!plan.valid) {
          const first = plan.errors[0]!;
          showToast('err', `Workflow logic error: ${first.message} ${first.fixHint}`);
          return;
        }
      }
      if (!get().backendAvailable) {
        showToast(
          'info',
          'Live SSH runs require a ReconFlow Node backend. Set VITE_API_BASE_URL in Vercel to connect your server.',
        );
        return;
      }
      const summary = get().workflowSummaries.find((w) => w.id === workflowId);
      if (summary && !summary.authorized) {
        await get().openWorkflow(workflowId, 'settings');
        showToast('info', `Tick "I am authorised to test these targets" before running "${summary.name}".`);
        return;
      }
      try {
        const wf = get().workflows.find((w) => w.id === workflowId);
        const allServerIds = wf ? wf.nodes.map((n) => n.data.serverId).filter((id): id is string => Boolean(id)) : get().servers.map((s) => s.id);
        const sshServerIds = allServerIds.filter((id) => {
          const srv = get().servers.find((s) => s.id === id);
          return !srv || srv.connectionType !== 'agent';
        });
        const ephemeralServerSecrets = sshServerIds.length > 0 ? await decryptEphemeralSecretsForServers(sshServerIds) : {};
        const ephemeralApiKeys = await decryptWorkspaceApiKeys(get().workspaceId, get().recoveryKey);
        const skipNextScheduledRun = Boolean(opts?.skipNextScheduledRun);
        const res = await apiFetch<{ run: RunRecord; summary: WorkflowSummary; skippedScheduledAt?: string | null }>(
          `/api/workflows/${encodeURIComponent(workflowId)}/run`,
          {
            method: 'POST',
            body: JSON.stringify({
              ephemeralServerSecrets,
              ephemeralApiKeys: Object.keys(ephemeralApiKeys).length > 0 ? ephemeralApiKeys : undefined,
              passiveOnly: wf?.settings?.passiveOnly ?? false,
              skipNextScheduledRun,
            }),
          },
          getAuth(),
        );
        set({
          runs: [res.run, ...get().runs.filter((r) => r.id !== res.run.id)],
          workflowSummaries: get().workflowSummaries.map((w) => (w.id === workflowId ? res.summary : w)),
        });
        if (get().workflow?.id === workflowId) {
          set({ activeRun: res.run });
          attachRunStream(res.run.id);
          if (get().workflowTab === 'versions') {
            void get().loadWorkflowVersions(workflowId);
          }
        }
        const verSuffix = res.run.versionNumber ? ` (v${res.run.versionNumber})` : '';
        if (skipNextScheduledRun && res.skippedScheduledAt) {
          showToast('ok', `Started "${res.summary.name}"${verSuffix} (next scheduled run skipped)`);
        } else {
          showToast('ok', `Started "${res.summary.name}"${verSuffix}`);
        }
      } catch (err) {
        showToast('err', err instanceof Error ? err.message : 'Unable to start workflow');
      }
    },

    rerunHistoricalRun: async (sourceRun) => {
      if (sourceRun.status === 'running' || sourceRun.status === 'queued') {
        showToast('info', 'This run is still in progress. Wait for it to finish before re-running.');
        return null;
      }
      if (!get().backendAvailable) {
        showToast('err', 'Backend is unavailable — cannot start a re-run right now.');
        return null;
      }
      try {
        const wf = get().workflows.find((w) => w.id === sourceRun.workflowId);
        const snap = sourceRun.graphSnapshot ?? wf;
        const allServerIds = snap
          ? snap.nodes.map((n) => n.data.serverId).filter((id): id is string => Boolean(id))
          : [];
        const sshServerIds = allServerIds.filter((id) => {
          const srv = get().servers.find((s) => s.id === id);
          return !srv || srv.connectionType !== 'agent';
        });
        const ephemeralServerSecrets = sshServerIds.length > 0 ? await decryptEphemeralSecretsForServers(sshServerIds) : {};
        const res = await apiFetch<{ run: RunRecord }>(
          `/api/runs/${encodeURIComponent(sourceRun.id)}/rerun`,
          {
            method: 'POST',
            body: JSON.stringify({ ephemeralServerSecrets }),
          },
          getAuth(),
        );
        set({
          runs: [res.run, ...get().runs.filter((r) => r.id !== res.run.id)],
        });
        if (get().workflow?.id === res.run.workflowId) {
          set({ activeRun: res.run });
          attachRunStream(res.run.id);
        }
        const verSuffix = res.run.versionNumber ? ` (v${res.run.versionNumber})` : '';
        showToast('ok', `Re-ran "${res.run.workflowName}"${verSuffix}`);
        return res.run;
      } catch (err) {
        showToast('err', err instanceof Error ? err.message : 'Unable to re-run workflow');
        return null;
      }
    },

    fetchFilteredRuns: async (queryString) => {
      const qs = queryString ? `?${queryString}` : '';
      return apiFetch<import('../shared/types').RunsListResponse>(`/api/runs${qs}`, {}, getAuth());
    },

    pauseRunById: async (runId) => {
      if (!get().backendAvailable) return;
      await apiFetch(`/api/runs/${encodeURIComponent(runId)}/pause`, { method: 'POST' }, getAuth());
    },

    resumeRunById: async (runId) => {
      if (!get().backendAvailable) return;
      await apiFetch(`/api/runs/${encodeURIComponent(runId)}/resume`, { method: 'POST' }, getAuth());
    },

    stopRunById: async (runId, opts) => {
      if (!get().backendAvailable) return;
      const force = Boolean(opts?.force);
      await apiFetch(
        `/api/runs/${encodeURIComponent(runId)}/stop`,
        { method: 'POST', body: JSON.stringify({ force }) },
        getAuth(),
      );
      showToast('info', force ? 'Force stop sent (immediate SIGKILL)' : 'Stop signal sent (SIGTERM -> SIGKILL)');
    },

    retryRunFromFailedNode: async (runId) => {
      if (!get().backendAvailable) {
        showToast(
          'info',
          'Live SSH runs require a ReconFlow Node backend. Set VITE_API_BASE_URL in Vercel to connect your server.',
        );
        return;
      }
      try {
        const runRecord = get().runs.find((r) => r.id === runId);
        const allServerIds = runRecord
          ? runRecord.graphSnapshot.nodes.map((n) => n.data.serverId).filter((id): id is string => Boolean(id))
          : get().servers.map((s) => s.id);
        const sshServerIds = allServerIds.filter((id) => {
          const srv = get().servers.find((s) => s.id === id);
          return !srv || srv.connectionType !== 'agent';
        });
        const ephemeralServerSecrets = sshServerIds.length > 0 ? await decryptEphemeralSecretsForServers(sshServerIds) : {};
        const res = await apiFetch<{ run: RunRecord }>(
          `/api/runs/${encodeURIComponent(runId)}/retry`,
          { method: 'POST', body: JSON.stringify({ ephemeralServerSecrets }) },
          getAuth(),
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
        ? [
            ...get().past.slice(-24),
            {
              nodes: wf.nodes,
              edges: wf.edges,
              stageGroups: wf.stageGroups,
              edgeRoutes: get().edgeRoutes,
            },
          ]
        : get().past;
      // Clear cached layout routes for edges whose endpoints moved or changed
      const curRoutes = get().edgeRoutes;
      let nextRoutes = curRoutes;
      if (Object.keys(curRoutes).length > 0) {
        const oldPos = new Map(wf.nodes.map((n) => [n.id, n.position]));
        const movedIds = new Set<string>();
        for (const n of nodes) {
          const prev = oldPos.get(n.id);
          if (!prev || prev.x !== n.position.x || prev.y !== n.position.y) {
            movedIds.add(n.id);
          }
        }
        const edgeIds = new Set(edges.map((e) => e.id));
        const filtered: Record<string, EdgeRoute> = {};
        for (const [eid, route] of Object.entries(curRoutes)) {
          if (!edgeIds.has(eid)) continue;
          const e = edges.find((x) => x.id === eid);
          if (e && !movedIds.has(e.source) && !movedIds.has(e.target)) {
            filtered[eid] = route;
          }
        }
        nextRoutes = filtered;
      }
      set({
        workflow: { ...wf, nodes, edges, updatedAt: new Date().toISOString() },
        edgeRoutes: nextRoutes,
        past,
        future: pushHistory ? [] : get().future,
      });
      scheduleWorkflowAutosave();
    },

    setQuickAddAnchor: (anchor) => set({ quickAddAnchor: anchor }),
    dismissTriggerMigrationNotice: () => set({ triggerMigrationNotice: null }),

    addNode: (type, position) => {
      const wf = get().workflow;
      const plugin = getNodePlugin(type);
      if (!wf || !plugin) return null;
      const id = `n-${Date.now().toString(36).slice(-4)}-${Math.floor(Math.random() * 90 + 10)}`;
      // E2: Copy the most recently chosen server in this workflow (or from any existing tool node)
      const fallbackSrv =
        get().lastChosenServerIdByWorkflow[wf.id] ??
        wf.nodes.find((n) => Boolean(n.data.serverId))?.data.serverId ??
        null;
      const inheritedSrv = plugin.requiresServer ? fallbackSrv : null;
      const idx = wf.nodes.length;
      const pos = position ?? { x: 140 + (idx % 5) * 60, y: 110 + (idx % 4) * 55 };
      const snappedPos = { x: Math.round(pos.x / 20) * 20, y: Math.round(pos.y / 20) * 20 };
      const node: WorkflowNodeInstance = {
        id,
        type: 'reconNode',
        position: snappedPos,
        data: {
          type,
          label: plugin.label,
          serverId: inheritedSrv,
          config: structuredClone(plugin.defaultConfig),
        },
      };
      get().setNodesAndEdges([...wf.nodes, node], wf.edges, true);
      set({ selectedNodeId: id });
      return id;
    },

    addNodeAndConnect: ({ type, position, sourceNodeId, sourceHandle }) => {
      const wf = get().workflow;
      const plugin = getNodePlugin(type);
      const srcNode = wf?.nodes.find((n) => n.id === sourceNodeId);
      const srcPlugin = srcNode ? getNodePlugin(srcNode.data.type) : undefined;
      if (!wf || !plugin || !srcNode || !srcPlugin) return null;

      const srcPort = srcPlugin.outputs.find((p) => p.id === (sourceHandle ?? 'out')) ?? srcPlugin.outputs[0];
      const dstPort = plugin.inputs[0];
      if (!srcPort || !dstPort) {
        showToast('err', `Cannot connect "${srcNode.data.label}" to "${plugin.label}".`);
        return null;
      }
      const compat = checkEdgeCompatibility(srcPort.type, dstPort.type, {
        sourceNodeType: srcNode.data.type,
        targetNodeType: plugin.type,
        sourceLabel: srcNode.data.label,
        targetLabel: plugin.label,
      });
      if (!compat.compatible) {
        showToast('err', compat.reason ?? 'Incompatible node connection.');
        return null;
      }

      const id = `n-${Date.now().toString(36).slice(-4)}-${Math.floor(Math.random() * 90 + 10)}`;
      // E2: Copy server from the node it follows, or most recently chosen server in workflow
      const copiedSrv = plugin.requiresServer
        ? (srcNode.data.serverId ||
            get().lastChosenServerIdByWorkflow[wf.id] ||
            wf.nodes.find((n) => Boolean(n.data.serverId))?.data.serverId ||
            null)
        : null;
      const snappedPos = { x: Math.round(position.x / 20) * 20, y: Math.round(position.y / 20) * 20 };
      const node: WorkflowNodeInstance = {
        id,
        type: 'reconNode',
        position: snappedPos,
        data: {
          type,
          label: plugin.label,
          serverId: copiedSrv,
          config: structuredClone(plugin.defaultConfig),
        },
      };
      const edge: WorkflowEdgeInstance = {
        id: `e-${sourceNodeId}-${id}-${Date.now().toString(36).slice(-3)}`,
        source: sourceNodeId,
        sourceHandle: srcPort.id,
        target: id,
        targetHandle: dstPort.id,
      };
      get().setNodesAndEdges([...wf.nodes, node], [...wf.edges, edge], true);
      set({ selectedNodeId: id, quickAddAnchor: null });
      return id;
    },

    insertNodeOnEdge: ({ type, edgeId, position }) => {
      const wf = get().workflow;
      const plugin = getNodePlugin(type);
      const targetEdge = wf?.edges.find((e) => e.id === edgeId);
      if (!wf || !plugin || !targetEdge) return { ok: false, reason: 'Edge not found' };

      const srcNode = wf.nodes.find((n) => n.id === targetEdge.source);
      const dstNode = wf.nodes.find((n) => n.id === targetEdge.target);
      const srcPlugin = srcNode ? getNodePlugin(srcNode.data.type) : undefined;
      const dstPlugin = dstNode ? getNodePlugin(dstNode.data.type) : undefined;
      if (!srcNode || !dstNode || !srcPlugin || !dstPlugin) return { ok: false, reason: 'Connected nodes missing' };

      const srcPort = srcPlugin.outputs.find((p) => p.id === (targetEdge.sourceHandle ?? 'out')) ?? srcPlugin.outputs[0];
      const newInPort = plugin.inputs[0];
      const newOutPort = plugin.outputs[0];
      const dstPort = dstPlugin.inputs.find((p) => p.id === (targetEdge.targetHandle ?? 'in')) ?? dstPlugin.inputs[0];

      if (!srcPort || !newInPort || !newOutPort || !dstPort) {
        const reason = `"${plugin.label}" cannot be inserted between "${srcNode.data.label}" and "${dstNode.data.label}" because it lacks matching input/output ports.`;
        showToast('err', reason);
        return { ok: false, reason };
      }

      const inCheck = checkEdgeCompatibility(srcPort.type, newInPort.type, {
        sourceNodeType: srcNode.data.type,
        targetNodeType: plugin.type,
        sourceLabel: srcNode.data.label,
        targetLabel: plugin.label,
      });
      if (!inCheck.compatible) {
        const reason = inCheck.reason ?? `Cannot connect "${srcNode.data.label}" into "${plugin.label}".`;
        showToast('err', reason);
        return { ok: false, reason };
      }

      const outCheck = checkEdgeCompatibility(newOutPort.type, dstPort.type, {
        sourceNodeType: plugin.type,
        targetNodeType: dstNode.data.type,
        sourceLabel: plugin.label,
        targetLabel: dstNode.data.label,
      });
      if (!outCheck.compatible) {
        const reason = outCheck.reason ?? `Cannot connect "${plugin.label}" into "${dstNode.data.label}".`;
        showToast('err', reason);
        return { ok: false, reason };
      }

      const id = `n-${Date.now().toString(36).slice(-4)}-${Math.floor(Math.random() * 90 + 10)}`;
      // E2: Copy server from preceding node, downstream node, or most recently chosen server
      const copiedSrv = plugin.requiresServer
        ? (srcNode.data.serverId ||
            dstNode.data.serverId ||
            get().lastChosenServerIdByWorkflow[wf.id] ||
            null)
        : null;
      const MIN_GAP = 280;
      const horizontalSpan = dstNode.position.x - srcNode.position.x;
      let nextNodes = wf.nodes;
      let insertPos: { x: number; y: number };

      if (horizontalSpan >= MIN_GAP * 2) {
        const clampedX = Math.max(
          srcNode.position.x + MIN_GAP,
          Math.min(dstNode.position.x - MIN_GAP, position.x),
        );
        insertPos = {
          x: Math.round(clampedX / 20) * 20,
          y: Math.round(position.y / 20) * 20,
        };
      } else {
        const shiftX = Math.ceil((srcNode.position.x + MIN_GAP * 2 - dstNode.position.x) / 20) * 20;
        const thresholdX = dstNode.position.x - 10;
        nextNodes = wf.nodes.map((n) =>
          n.id !== srcNode.id && n.position.x >= thresholdX
            ? { ...n, position: { x: n.position.x + shiftX, y: n.position.y } }
            : n,
        );
        insertPos = {
          x: Math.round((srcNode.position.x + MIN_GAP) / 20) * 20,
          y: Math.round(((srcNode.position.y + dstNode.position.y) / 2) / 20) * 20,
        };
      }

      const node: WorkflowNodeInstance = {
        id,
        type: 'reconNode',
        position: insertPos,
        data: {
          type,
          label: plugin.label,
          serverId: copiedSrv,
          config: structuredClone(plugin.defaultConfig),
        },
      };
      const remainingEdges = wf.edges.filter((e) => e.id !== edgeId);
      const edgeA: WorkflowEdgeInstance = {
        id: `e-${srcNode.id}-${id}`,
        source: srcNode.id,
        sourceHandle: srcPort.id,
        target: id,
        targetHandle: newInPort.id,
      };
      const edgeB: WorkflowEdgeInstance = {
        id: `e-${id}-${dstNode.id}`,
        source: id,
        sourceHandle: newOutPort.id,
        target: dstNode.id,
        targetHandle: dstPort.id,
      };
      get().setNodesAndEdges([...nextNodes, node], [...remainingEdges, edgeA, edgeB], true);
      set({ selectedNodeId: id });
      showToast('ok', `Inserted "${plugin.label}" between "${srcNode.data.label}" and "${dstNode.data.label}".`);
      return { ok: true, nodeId: id };
    },

    updateNodeConfig: (nodeId, patch) => {
      const wf = get().workflow;
      if (!wf) return;
      const nodes = wf.nodes.map((n) =>
        n.id === nodeId ? { ...n, data: { ...n.data, config: { ...n.data.config, ...patch } } } : n,
      );
      get().setNodesAndEdges(nodes, wf.edges, false);
    },

    resetNodeConfig: (nodeId) => {
      const wf = get().workflow;
      if (!wf) return;
      const target = wf.nodes.find((n) => n.id === nodeId);
      if (!target) return;
      const plugin = getNodePlugin(target.data.type);
      if (!plugin) return;
      const nodes = wf.nodes.map((n) =>
        n.id === nodeId ? { ...n, data: { ...n.data, config: structuredClone(plugin.defaultConfig) } } : n,
      );
      get().setNodesAndEdges(nodes, wf.edges, true);
      showToast('info', `Reset "${target.data.label}" options to defaults`);
    },

    updateNodeServer: (nodeId, serverId) => {
      const wf = get().workflow;
      if (!wf) return;
      const nodes = wf.nodes.map((n) =>
        n.id === nodeId ? { ...n, data: { ...n.data, serverId } } : n,
      );
      if (serverId) {
        set((state) => ({
          lastChosenServerIdByWorkflow: {
            ...state.lastChosenServerIdByWorkflow,
            [wf.id]: serverId,
          },
        }));
      }
      get().setNodesAndEdges(nodes, wf.edges, true);
    },

    bulkAssignServerToUnassignedNodes: (serverId) => {
      const wf = get().workflow;
      if (!wf || !serverId) return;
      const knownIds = new Set(get().servers.map((s) => s.id));
      let updatedCount = 0;
      const nodes = wf.nodes.map((n) => {
        const plugin = getNodePlugin(n.data.type);
        if (!plugin?.requiresServer) return n;
        const hasValid = Boolean(n.data.serverId && (knownIds.size === 0 || knownIds.has(n.data.serverId)));
        if (hasValid) return n;
        updatedCount += 1;
        return {
          ...n,
          data: {
            ...n.data,
            serverId,
          },
        };
      });
      if (updatedCount === 0) {
        set({ assignServerModalOpen: false });
        return;
      }
      set((state) => ({
        assignServerModalOpen: false,
        lastChosenServerIdByWorkflow: {
          ...state.lastChosenServerIdByWorkflow,
          [wf.id]: serverId,
        },
      }));
      get().setNodesAndEdges(nodes, wf.edges, true);
      const srv = get().servers.find((s) => s.id === serverId);
      showToast(
        'ok',
        `Assigned "${srv?.name ?? serverId}" to ${updatedCount} unassigned node${updatedCount === 1 ? '' : 's'}.`,
      );
    },

    updateNodeLabel: (nodeId, label) => {
      const wf = get().workflow;
      if (!wf) return;
      const nodes = wf.nodes.map((n) =>
        n.id === nodeId ? { ...n, data: { ...n.data, label } } : n,
      );
      get().setNodesAndEdges(nodes, wf.edges, false);
    },

    ensureManualTriggerIfLegacy: () => {
      const wf = get().workflow;
      if (!wf || wf.nodes.length === 0) return;
      const hasTrigger = wf.nodes.some((n) => n.data.type.startsWith('trigger_'));
      if (hasTrigger) return;

      const plugin = getNodePlugin('trigger_manual');
      if (!plugin) return;

      const targetNode = wf.nodes.find((n) => n.data.type === 'target');
      const anchorNode =
        targetNode ??
        [...wf.nodes].sort((a, b) => a.position.x - b.position.x || a.position.y - b.position.y)[0]!;

      const trigId = `n-trig-${Date.now().toString(36).slice(-4)}`;
      const triggerNode: WorkflowNodeInstance = {
        id: trigId,
        type: 'reconNode',
        position: {
          x: Math.round((anchorNode.position.x - 310) / 20) * 20,
          y: Math.round(anchorNode.position.y / 20) * 20,
        },
        data: {
          type: 'trigger_manual',
          label: 'Manual trigger',
          serverId: null,
          config: structuredClone(plugin.defaultConfig),
        },
      };

      const nextEdges = targetNode
        ? [
            {
              id: `e-${trigId}-${targetNode.id}`,
              source: trigId,
              sourceHandle: 'out',
              target: targetNode.id,
              targetHandle: 'in',
            },
            ...wf.edges,
          ]
        : wf.edges;

      set({
        workflow: {
          ...wf,
          nodes: [triggerNode, ...wf.nodes],
          edges: nextEdges,
          updatedAt: new Date().toISOString(),
        },
        triggerMigrationNotice: 'Added a Manual trigger to start this existing workflow.',
      });
      scheduleWorkflowAutosave();
    },

    deleteNode: (nodeId) => {
      const wf = get().workflow;
      if (!wf) return;
      const nodes = wf.nodes.filter((n) => n.id !== nodeId);
      const edges = wf.edges.filter((e) => e.source !== nodeId && e.target !== nodeId);
      get().setNodesAndEdges(nodes, edges, true);
      if (get().selectedNodeId === nodeId) set({ selectedNodeId: null });
    },

    deleteEdge: (edgeId) => {
      const wf = get().workflow;
      if (!wf) return;
      const edges = wf.edges.filter((e) => e.id !== edgeId);
      if (edges.length === wf.edges.length) return;
      get().setNodesAndEdges(wf.nodes, edges, true);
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
      const { past, workflow, edgeRoutes } = get();
      if (!workflow || past.length === 0) return;
      const prev = past[past.length - 1]!;
      set({
        workflow: {
          ...workflow,
          nodes: prev.nodes,
          edges: prev.edges,
          stageGroups: prev.stageGroups ?? workflow.stageGroups,
          updatedAt: new Date().toISOString(),
        },
        edgeRoutes: prev.edgeRoutes ?? {},
        past: past.slice(0, -1),
        future: [
          { nodes: workflow.nodes, edges: workflow.edges, stageGroups: workflow.stageGroups, edgeRoutes },
          ...get().future.slice(0, 24),
        ],
      });
      scheduleWorkflowAutosave();
    },

    redo: () => {
      const { future, workflow, edgeRoutes } = get();
      if (!workflow || future.length === 0) return;
      const next = future[0]!;
      set({
        workflow: {
          ...workflow,
          nodes: next.nodes,
          edges: next.edges,
          stageGroups: next.stageGroups ?? workflow.stageGroups,
          updatedAt: new Date().toISOString(),
        },
        edgeRoutes: next.edgeRoutes ?? {},
        past: [
          ...get().past.slice(-24),
          { nodes: workflow.nodes, edges: workflow.edges, stageGroups: workflow.stageGroups, edgeRoutes },
        ],
        future: future.slice(1),
      });
      scheduleWorkflowAutosave();
    },

    autoLayout: async (nodeSizes) => {
      const wf = get().workflow;
      if (!wf) return;
      const result = await computeLayeredLayout(wf.nodes, wf.edges, {
        nodeSizes,
        stageGroups: wf.stageGroups,
      });
      // Re-fetch current workflow in case user switched workflows while async layout computed
      const latestWf = get().workflow;
      if (!latestWf || latestWf.id !== wf.id) return;
      const past = [
        ...get().past.slice(-24),
        {
          nodes: latestWf.nodes,
          edges: latestWf.edges,
          stageGroups: latestWf.stageGroups,
          edgeRoutes: get().edgeRoutes,
        },
      ];
      set((state) => ({
        workflow: {
          ...latestWf,
          nodes: result.nodes,
          stageGroups: result.stageGroups ?? latestWf.stageGroups,
          updatedAt: new Date().toISOString(),
        },
        edgeRoutes: result.edgeRoutes,
        past,
        future: [],
        layoutChainLabels: result.chains,
        layoutAnimating: true,
        layoutRecenterNonce: state.layoutRecenterNonce + 1,
      }));
      setTimeout(() => {
        set({ layoutAnimating: false });
      }, 320);
      scheduleWorkflowAutosave();
      showToast(
        'info',
        `Auto layout complete (${result.crossingCount} crossing${result.crossingCount === 1 ? '' : 's'})`,
      );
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
      });
      scheduleWorkflowAutosave();
    },

    toggleWorkflowPassiveOnly: () => {
      const wf = get().workflow;
      if (!wf) return;
      const baseSettings = wf.settings ?? createDefaultWorkflowSettings(wf.targetLabel ?? wf.scope.inScope[0] ?? '');
      const nextPassive = !Boolean(baseSettings.passiveOnly);
      const nextSettings: WorkflowSettings = {
        ...baseSettings,
        passiveOnly: nextPassive,
      };
      set({
        workflow: { ...wf, settings: nextSettings, updatedAt: new Date().toISOString() },
      });
      scheduleWorkflowAutosave();
      showToast(
        'info',
        nextPassive
          ? 'Passive-only mode enabled — active-light and third-party nodes will be skipped on run.'
          : 'Passive-only mode disabled — all enabled nodes in the workflow will run.',
      );
    },

    setWorkspaceApiKey: async (keyId, rawValue) => {
      const wsId = get().workspaceId;
      const recKey = get().recoveryKey;
      if (!wsId || !recKey) {
        showToast('err', 'Workspace encryption key not initialized.');
        return;
      }
      const nextMeta = await saveWorkspaceApiKey(wsId, recKey, keyId, rawValue);
      set({ workspaceApiKeyMeta: nextMeta });
      showToast('ok', rawValue.trim() ? `Encrypted API key "${keyId}" saved in browser vault.` : `Removed API key "${keyId}".`);
    },

    removeWorkspaceApiKey: async (keyId) => {
      const wsId = get().workspaceId;
      const recKey = get().recoveryKey;
      if (!wsId || !recKey) return;
      const nextMeta = await deleteWorkspaceApiKey(wsId, recKey, keyId);
      set({ workspaceApiKeyMeta: nextMeta });
      showToast('info', `Removed API key "${keyId}".`);
    },

    saveWorkflowAsCustomTemplate: (tpl) => {
      const wsId = get().workspaceId ?? 'local';
      const next = [tpl, ...get().customTemplates.filter((t) => t.id !== tpl.id)];
      set({ customTemplates: next });
      try {
        window.localStorage.setItem(`reconflow.custom-templates.v1:${wsId}`, JSON.stringify(next));
      } catch {
        // Ignore storage errors
      }
      showToast('ok', `Saved template "${tpl.name}" (targets, servers, and API keys stripped).`);
    },

    deleteCustomTemplate: (templateId) => {
      const wsId = get().workspaceId ?? 'local';
      const next = get().customTemplates.filter((t) => t.id !== templateId);
      set({ customTemplates: next });
      try {
        window.localStorage.setItem(`reconflow.custom-templates.v1:${wsId}`, JSON.stringify(next));
      } catch {
        // Ignore storage errors
      }
      showToast('info', 'Removed custom template.');
    },

    createWorkflowFromTemplate: async (tpl, options) => {
      const created = await get().createWorkflow({
        name: options.name.trim() || tpl.name,
        description: tpl.description,
        targetLabel: options.targets.split(/[\n,;]+/)[0]?.trim() || '',
        templateId: undefined,
      });
      const clonedNodes: WorkflowNodeInstance[] = structuredClone(tpl.nodes).map((n) => {
        const nextConfig = { ...(n.data.config ?? {}) };
        if (n.data.type === 'target' && options.targets.trim()) {
          nextConfig.targets = options.targets.trim();
        }
        return {
          ...n,
          data: {
            ...n.data,
            serverId: isServerRequiringNode(n.data.type) ? (options.serverId ?? null) : null,
            config: nextConfig,
          },
        };
      });
      const clonedEdges = structuredClone(tpl.edges);
      const clonedGroups = tpl.stageGroups ? structuredClone(tpl.stageGroups) : undefined;
      const laid = await computeLayeredLayout(clonedNodes, clonedEdges, {
        stageGroups: clonedGroups,
      });
      const nextScope: ScopeConfig = {
        inScope: options.inScope.length > 0 ? options.inScope : tpl.scope.inScope,
        outOfScope: options.outOfScope,
        notes: tpl.scope.notes,
        authorized: false,
        authorizedAt: null,
        authorizedBy: null,
      };
      const baseSettings = created.settings ?? createDefaultWorkflowSettings(nextScope.inScope[0] ?? '');
      const updatedWf: WorkflowGraph = {
        ...created,
        name: options.name.trim() || tpl.name,
        description: tpl.description,
        targetLabel: options.targets.split(/[\n,;]+/)[0]?.trim() || '',
        nodes: laid.nodes,
        edges: clonedEdges,
        scope: nextScope,
        stageGroups: laid.stageGroups ?? clonedGroups,
        sourceTemplateId: tpl.id,
        sourceTemplateVersion: tpl.templateVersion ?? '1.0.0',
        settings: {
          ...baseSettings,
          defaultServerId: options.serverId ?? null,
          scopeIn: nextScope.inScope,
          scopeOut: nextScope.outOfScope,
          passiveOnly: Boolean(options.passiveOnly),
        },
        updatedAt: new Date().toISOString(),
      };
      set((state) => ({
        workflow: updatedWf,
        workflows: [updatedWf, ...state.workflows.filter((w) => w.id !== updatedWf.id)],
        edgeRoutes: laid.edgeRoutes,
        layoutChainLabels: laid.chains,
        fitViewNonce: state.fitViewNonce + 1,
        selectedNodeId: null,
        past: [],
        future: [],
        lastChosenServerIdByWorkflow: options.serverId
          ? { ...state.lastChosenServerIdByWorkflow, [updatedWf.id]: options.serverId }
          : state.lastChosenServerIdByWorkflow,
      }));
      scheduleWorkflowAutosave();
      await get().flushWorkflowAutosaveNow();
      return updatedWf;
    },

    acknowledgeAuthorization: async () => {
      const wf = get().workflow;
      if (!wf) return;
      const now = new Date().toISOString();
      const email = get().user?.email ?? 'workspace-owner';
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
      await get().flushWorkflowAutosaveNow();
      const pending = get().pendingRunAction;
      set({ pendingRunAction: null });
      if (pending) {
        await pending();
      }
    },

    flushWorkflowAutosaveNow: async () => {
      await workflowSaver.flushNow();
    },

    runWorkflow: async (opts) => {
      const wf = get().workflow;
      if (!wf || get().startingRun) return;

      // Enforce workflow logic rules immediately (blank canvas, missing Target node, disconnected nodes, etc.)
      let targetNodeIds: Set<string> | undefined;
      if (opts?.mode === 'single_node' && opts.targetNodeId) {
        targetNodeIds = new Set([opts.targetNodeId]);
      } else if (opts?.mode === 'from_node' && opts.targetNodeId) {
        targetNodeIds = getDownstreamSubgraph(wf.edges, opts.targetNodeId);
      }
      const plan = validateAndPlanDag(wf, {
        serverIds: new Set(get().servers.map((s) => s.id)),
        targetNodeIds,
      });
      if (!plan.valid) {
        const hasMissingServer = plan.issueGroups.some((g) => g.cause === 'no_server');
        if (hasMissingServer) {
          set({ assignServerModalOpen: true });
          showToast('info', 'Assign an execution server to run this workflow.');
          return;
        }
        set({ issuesPanelOpen: true });
        return;
      }

      if (!get().backendAvailable) {
        showToast(
          'info',
          'Live SSH execution requires a ReconFlow Node backend. Set VITE_API_BASE_URL in Vercel to your ReconFlow server.',
        );
        return;
      }

      if (!wf.scope.authorized) {
        set({
          authModalOpen: true,
          pendingRunAction: async () => {
            await get().runWorkflow(opts);
          },
        });
        return;
      }

      set({ startingRun: true, preRunIssues: [] });
      try {
        // Flush any pending local graph edits cleanly via the single-flight saver before checking/launching
        await workflowSaver.flushNow();
        const latestWf = get().workflow ?? wf;
        const nodesToExecute = targetNodeIds
          ? latestWf.nodes.filter((n) => targetNodeIds!.has(n.id))
          : latestWf.nodes;
        const defaultSrvId = latestWf.settings?.defaultServerId ?? null;
        const requiredServerNodeMap = new Map<string, string[]>();
        for (const n of nodesToExecute) {
          if (!isServerRequiringNode(n.data.type)) continue;
          const sid = n.data.serverId || defaultSrvId || null;
          if (!sid) continue;
          const list = requiredServerNodeMap.get(sid) ?? [];
          list.push(n.id);
          requiredServerNodeMap.set(sid, list);
        }
        const requiredServerIds = Array.from(requiredServerNodeMap.keys());

        // Fast live server-online check BEFORE starting any workflow run
        if (requiredServerIds.length > 0) {
          const checkRes = await apiFetch<{
            allOnline: boolean;
            offlineServers: Array<{
              serverId: string;
              serverName: string;
              connectionType: 'agent' | 'ssh';
              online: boolean;
              reason: string | null;
            }>;
            servers?: ServerRecord[];
          }>(
            '/api/servers/quick-status',
            {
              method: 'POST',
              body: JSON.stringify({ serverIds: requiredServerIds }),
            },
            getAuth(),
          );
          if (Array.isArray(checkRes.servers)) {
            set({ servers: checkRes.servers });
          }
          if (!checkRes.allOnline && checkRes.offlineServers.length > 0) {
            const offlineIssues: GroupedValidationIssue[] = checkRes.offlineServers.map((off) => {
              const affectedNodeIds = requiredServerNodeMap.get(off.serverId) ?? [];
              return {
                id: `group:server_offline:${off.serverId}`,
                cause: 'server_offline',
                severity: 'blocking',
                title: `Server "${off.serverName}" is offline`,
                description: `${affectedNodeIds.length} ${affectedNodeIds.length === 1 ? 'node uses' : 'nodes use'} "${off.serverName}".`,
                fixHint:
                  off.reason ||
                  `Bring "${off.serverName}" online in Servers or switch affected nodes to an online server.`,
                nodeIds: affectedNodeIds,
                edgeIds: [],
                fixAction: { type: 'open_servers', serverId: off.serverId },
              };
            });
            set({
              preRunIssues: offlineIssues,
              issuesPanelOpen: true,
              view: 'workflow',
              workflowTab: 'graph',
            });
            return;
          }
        }

        const sshServerIds = requiredServerIds.filter((id) => {
          const srv = get().servers.find((s) => s.id === id);
          return !srv || srv.connectionType !== 'agent';
        });
        const ephemeralServerSecrets = sshServerIds.length > 0 ? await decryptEphemeralSecretsForServers(sshServerIds) : {};
        const ephemeralApiKeys = await decryptWorkspaceApiKeys(get().workspaceId, get().recoveryKey);
        const res = await apiFetch<{ run: RunRecord }>(
          '/api/runs',
          {
            method: 'POST',
            body: JSON.stringify({
              graph: latestWf,
              mode: opts?.mode ?? 'all',
              targetNodeId: opts?.targetNodeId,
              pinnedInput: opts?.pinnedInput,
              ephemeralServerSecrets,
              ephemeralApiKeys: Object.keys(ephemeralApiKeys).length > 0 ? ephemeralApiKeys : undefined,
              passiveOnly: latestWf.settings?.passiveOnly ?? false,
            }),
          },
          getAuth(),
        );

        if (res.run.status === 'failed' && (res.run.failureReason || res.run.failedReason)) {
          const reason = res.run.failureReason || res.run.failedReason || 'Workflow could not start.';
          set({
            runs: [res.run, ...get().runs.filter((r) => r.id !== res.run.id)],
            preRunIssues: [
              {
                id: `group:server_offline:run-${res.run.id}`,
                cause: 'server_offline',
                severity: 'blocking',
                title: 'Execution server preflight failed',
                description: reason,
                fixHint: reason,
                nodeIds: res.run.failedNodeId ? [res.run.failedNodeId] : [],
                edgeIds: [],
                fixAction: { type: 'open_servers' },
              },
            ],
            issuesPanelOpen: true,
            view: 'workflow',
            workflowTab: 'graph',
          });
          return;
        }

        set({
          activeRun: res.run,
          runs: [res.run, ...get().runs.filter((r) => r.id !== res.run.id)],
          preRunIssues: [],
          issuesPanelOpen: false,
          consoleOpen: true,
          consoleTab: 'logs',
          selectedLogNodeId: opts?.targetNodeId ?? 'all',
          view: 'workflow',
          workflowTab: 'graph',
        });

        showToast('ok', `Started "${latestWf.name}"`);
        attachRunStream(res.run.id);
        void get().loadWorkflowVersions(latestWf.id);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Unable to start workflow';
        set({
          preRunIssues: [
            {
              id: 'group:server_offline:start-error',
              cause: 'server_offline',
              severity: 'blocking',
              title: 'Unable to start workflow',
              description: msg,
              fixHint: msg,
              nodeIds: [],
              edgeIds: [],
              fixAction: { type: 'open_servers' },
            },
          ],
          issuesPanelOpen: true,
        });
      } finally {
        set({ startingRun: false });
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
        if (
          get().backendAvailable &&
          (found.status === 'running' || found.status === 'paused' || found.status === 'queued')
        ) {
          attachRunStream(found.id);
        }
      }
    },

    addServer: async (payload) => {
      const key = get().recoveryKey;
      if (!key) throw new Error('Workspace recovery key missing.');
      set({ syncStatus: 'saving' });

      // Encrypt secrets strictly in the browser before upload (server never sees plaintext)
      const clientEncryptedSecrets = await encryptSecretsForCloud(key, {
        secret: payload.secret,
        passphrase: payload.passphrase ?? '',
        providerConfigYaml: payload.providerConfigYaml ?? '',
      });
      const credentialFingerprint = await computeClientFingerprint(payload.secret);

      if (!get().backendAvailable) {
        const now = new Date().toISOString();
        const server: ServerRecord = {
          id: `srv-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
          workspaceId: get().workspaceId ?? '',
          name: payload.name,
          host: payload.host,
          port: payload.port,
          username: payload.username,
          authType: payload.authType,
          credentialFingerprint,
          clientEncryptedSecrets,
          hostKeyFingerprint: null,
          hostKeyTrusted: false,
          jumpHost: payload.jumpHost?.trim() ? payload.jumpHost.trim() : null,
          tags: payload.tags ?? [],
          status: 'offline',
          osInfo: null,
          arch: null,
          packageManager: null,
          hasSudo: null,
          latencyMs: null,
          onboarded: false,
          maxConcurrency: payload.maxConcurrency ?? 3,
          tools: {},
          hasProviderConfig: Boolean(payload.providerConfigYaml?.trim()),
          lastSeenAt: null,
          createdAt: now,
        };
        const nextServers = [...get().servers, server];
        const computed = buildLocalWorkspaceSummary(get().workflows, nextServers, get().runs);
        set({
          servers: nextServers,
          selectedServerId: server.id,
          workspaceSummary: computed.summary,
          serversHealth: computed.serversHealth,
          syncStatus: 'saved',
          lastSavedAt: now,
        });
        syncCurrentStateToLocalStorage();
        showToast('ok', `Added "${server.name}" (encrypted in browser with your recovery key)`);
        return server;
      }

      const res = await apiFetch<{ server: ServerRecord }>(
        '/api/servers',
        {
          method: 'POST',
          body: JSON.stringify({
            name: payload.name,
            host: payload.host,
            port: payload.port,
            username: payload.username,
            authType: payload.authType,
            jumpHost: payload.jumpHost ?? '',
            tags: payload.tags ?? [],
            maxConcurrency: payload.maxConcurrency ?? 3,
            clientEncryptedSecrets,
            credentialFingerprint,
            hasProviderConfig: Boolean(payload.providerConfigYaml?.trim()),
          }),
        },
        getAuth(),
      );
      set({
        servers: [...get().servers, res.server],
        selectedServerId: res.server.id,
        syncStatus: 'saved',
        lastSavedAt: new Date().toISOString(),
      });
      void get().refreshWorkspaceSummary();
      showToast('ok', `Added "${res.server.name}" (encrypted in browser before upload)`);
      return res.server;
    },

    updateServer: async (serverId, payload) => {
      const key = get().recoveryKey;
      set({ syncStatus: 'saving' });
      const body: Record<string, unknown> = {
        name: payload.name,
        host: payload.host,
        port: payload.port,
        username: payload.username,
        authType: payload.authType,
        jumpHost: payload.jumpHost,
        tags: payload.tags,
        maxConcurrency: payload.maxConcurrency,
      };
      let nextEncrypted: string | undefined;
      let nextFingerprint: string | undefined;
      let nextHasProvider: boolean | undefined;
      if (payload.secret && payload.secret.trim()) {
        if (!key) throw new Error('Workspace recovery key missing.');
        nextEncrypted = await encryptSecretsForCloud(key, {
          secret: payload.secret,
          passphrase: payload.passphrase ?? '',
          providerConfigYaml: payload.providerConfigYaml ?? '',
        });
        nextFingerprint = await computeClientFingerprint(payload.secret);
        nextHasProvider = Boolean(payload.providerConfigYaml?.trim());
        body.clientEncryptedSecrets = nextEncrypted;
        body.credentialFingerprint = nextFingerprint;
        body.hasProviderConfig = nextHasProvider;
      }

      if (!get().backendAvailable) {
        const existing = get().servers.find((s) => s.id === serverId);
        if (!existing) throw new Error('Server not found.');
        const updated: ServerRecord = {
          ...existing,
          name: payload.name ?? existing.name,
          host: payload.host ?? existing.host,
          port: payload.port ?? existing.port,
          username: payload.username ?? existing.username,
          authType: payload.authType ?? existing.authType,
          jumpHost: payload.jumpHost !== undefined ? payload.jumpHost : existing.jumpHost,
          tags: payload.tags ?? existing.tags,
          maxConcurrency: payload.maxConcurrency ?? existing.maxConcurrency,
          ...(nextEncrypted ? { clientEncryptedSecrets: nextEncrypted } : {}),
          ...(nextFingerprint ? { credentialFingerprint: nextFingerprint } : {}),
          ...(nextHasProvider !== undefined ? { hasProviderConfig: nextHasProvider } : {}),
        };
        const nextServers = get().servers.map((s) => (s.id === serverId ? updated : s));
        const computed = buildLocalWorkspaceSummary(get().workflows, nextServers, get().runs);
        set({
          servers: nextServers,
          workspaceSummary: computed.summary,
          serversHealth: computed.serversHealth,
          syncStatus: 'saved',
          lastSavedAt: new Date().toISOString(),
        });
        syncCurrentStateToLocalStorage();
        showToast('ok', `Updated server "${updated.name}"`);
        return updated;
      }

      const res = await apiFetch<{ server: ServerRecord }>(
        `/api/servers/${encodeURIComponent(serverId)}`,
        { method: 'PUT', body: JSON.stringify(body) },
        getAuth(),
      );
      set({
        servers: get().servers.map((s) => (s.id === serverId ? res.server : s)),
        syncStatus: 'saved',
        lastSavedAt: new Date().toISOString(),
      });
      void get().refreshWorkspaceSummary();
      showToast('ok', `Updated server "${res.server.name}"`);
      return res.server;
    },

    replaceServerSecret: async (serverId, payload) => {
      const key = get().recoveryKey;
      if (!key) throw new Error('Workspace recovery key missing.');
      set({ syncStatus: 'saving' });
      const clientEncryptedSecrets = await encryptSecretsForCloud(key, {
        secret: payload.secret,
        passphrase: payload.passphrase ?? '',
        providerConfigYaml: payload.providerConfigYaml ?? '',
      });
      const credentialFingerprint = await computeClientFingerprint(payload.secret);

      if (!get().backendAvailable) {
        const existing = get().servers.find((s) => s.id === serverId);
        if (!existing) throw new Error('Server not found.');
        const updated: ServerRecord = {
          ...existing,
          authType: payload.authType,
          clientEncryptedSecrets,
          credentialFingerprint,
          hasProviderConfig: Boolean(payload.providerConfigYaml?.trim()),
        };
        set({
          servers: get().servers.map((s) => (s.id === serverId ? updated : s)),
          syncStatus: 'saved',
          lastSavedAt: new Date().toISOString(),
        });
        syncCurrentStateToLocalStorage();
        showToast('ok', `Rotated credential on ${updated.name}`);
        return;
      }

      const res = await apiFetch<{ server: ServerRecord }>(
        `/api/servers/${encodeURIComponent(serverId)}/secret`,
        {
          method: 'PUT',
          body: JSON.stringify({
            authType: payload.authType,
            clientEncryptedSecrets,
            credentialFingerprint,
            hasProviderConfig: Boolean(payload.providerConfigYaml?.trim()),
          }),
        },
        getAuth(),
      );
      set({
        servers: get().servers.map((s) => (s.id === serverId ? res.server : s)),
        syncStatus: 'saved',
        lastSavedAt: new Date().toISOString(),
      });
      showToast('ok', `Rotated credential on ${res.server.name}`);
    },

    deleteServer: async (serverId) => {
      set({ syncStatus: 'saving' });
      if (!get().backendAvailable) {
        const next = get().servers.filter((s) => s.id !== serverId);
        const computed = buildLocalWorkspaceSummary(get().workflows, next, get().runs);
        set({
          servers: next,
          selectedServerId: get().selectedServerId === serverId ? (next[0]?.id ?? null) : get().selectedServerId,
          workspaceSummary: computed.summary,
          serversHealth: computed.serversHealth,
          syncStatus: 'saved',
          lastSavedAt: new Date().toISOString(),
        });
        syncCurrentStateToLocalStorage();
        showToast('info', 'Server removed');
        return;
      }
      await apiFetch(`/api/servers/${encodeURIComponent(serverId)}`, { method: 'DELETE' }, getAuth());
      const next = get().servers.filter((s) => s.id !== serverId);
      set({
        servers: next,
        selectedServerId: get().selectedServerId === serverId ? (next[0]?.id ?? null) : get().selectedServerId,
        syncStatus: 'saved',
        lastSavedAt: new Date().toISOString(),
      });
      void get().refreshWorkspaceSummary();
      showToast('info', 'Server removed');
    },

    openOnboardingWizard: (serverId, opts) => {
      set({ onboardingWizardServerId: serverId, selectedServerId: serverId });
      if (get().backendAvailable) {
        void get().loadOnboardingStatus(serverId);
        if (opts?.autoCheck) {
          void get().runConnectionCheck(serverId, false);
        }
      }
    },

    closeOnboardingWizard: () => {
      set({ onboardingWizardServerId: null });
    },

    loadOnboardingStatus: async (serverId) => {
      if (!get().backendAvailable) return;
      try {
        const res = await apiFetch<{
          session: OnboardingSession | null;
          connectionReport: ConnectionProbeReport | null;
          preflightReport: PreflightReport | null;
        }>(`/api/servers/${encodeURIComponent(serverId)}/onboard/status`, {}, getAuth());
        set((state) => ({
          onboardingSessions: res.session
            ? { ...state.onboardingSessions, [serverId]: res.session }
            : state.onboardingSessions,
          connectionReports: res.connectionReport
            ? { ...state.connectionReports, [serverId]: res.connectionReport }
            : state.connectionReports,
          preflightReports: res.preflightReport
            ? { ...state.preflightReports, [serverId]: res.preflightReport }
            : state.preflightReports,
        }));
      } catch {
        // Ignore status prefetch failures
      }
    },

    runConnectionCheck: async (serverId, acceptNewHostKey = false) => {
      if (!get().backendAvailable) {
        showToast(
          'info',
          'Live SSH checks require a ReconFlow Node backend (VITE_API_BASE_URL). You can still copy the manual setup script below.',
        );
        return null;
      }
      set({ connectionCheckingId: serverId });
      try {
        const ephMap = await decryptEphemeralSecretsForServers([serverId]);
        const res = await apiFetch<{ report: ConnectionProbeReport; server: ServerRecord | null }>(
          `/api/servers/${encodeURIComponent(serverId)}/check-connection`,
          {
            method: 'POST',
            body: JSON.stringify({
              acceptNewHostKey,
              ephemeralSecrets: ephMap[serverId],
            }),
          },
          getAuth(),
        );
        set((state) => ({
          connectionReports: { ...state.connectionReports, [serverId]: res.report },
          servers: res.server
            ? state.servers.map((s) => (s.id === serverId ? res.server! : s))
            : state.servers,
        }));
        void get().refreshWorkspaceSummary();
        return res.report;
      } catch (err) {
        showToast('err', err instanceof Error ? err.message : 'Connection check failed');
        return null;
      } finally {
        set((state) => (state.connectionCheckingId === serverId ? { connectionCheckingId: null } : {}));
      }
    },

    runPreflightCheck: async (serverId, opts) => {
      if (!get().backendAvailable) {
        showToast('info', 'Preflight checks require a ReconFlow Node backend (VITE_API_BASE_URL).');
        return null;
      }
      set({ preflightCheckingId: serverId });
      try {
        const ephMap = await decryptEphemeralSecretsForServers([serverId]);
        const res = await apiFetch<{ report: PreflightReport; server: ServerRecord | null }>(
          `/api/servers/${encodeURIComponent(serverId)}/preflight`,
          {
            method: 'POST',
            body: JSON.stringify({
              mode: opts.mode,
              selectedTools: opts.selectedTools,
              upgradeTools: opts.upgradeTools,
              ephemeralSecrets: ephMap[serverId],
            }),
          },
          getAuth(),
        );
        set((state) => ({
          preflightReports: { ...state.preflightReports, [serverId]: res.report },
          servers: res.server
            ? state.servers.map((s) => (s.id === serverId ? res.server! : s))
            : state.servers,
        }));
        return res.report;
      } catch (err) {
        showToast('err', err instanceof Error ? err.message : 'Preflight check failed');
        return null;
      } finally {
        set((state) => (state.preflightCheckingId === serverId ? { preflightCheckingId: null } : {}));
      }
    },

    startGuidedOnboarding: async (serverId, opts = {}) => {
      if (!get().backendAvailable) {
        showToast(
          'info',
          'SSH server onboarding requires a ReconFlow Node backend. Set VITE_API_BASE_URL in Vercel to connect.',
        );
        return;
      }
      const ephMap = await decryptEphemeralSecretsForServers([serverId]);
      const eph = ephMap[serverId];
      // Only reuse SSH password for sudo if the user explicitly checked the option.
      const resolvedSudo = opts.useSshPasswordForSudo
        ? eph?.secret || undefined
        : opts.sudoPassword || undefined;

      await apiFetch(
        `/api/servers/${encodeURIComponent(serverId)}/onboard`,
        {
          method: 'POST',
          body: JSON.stringify({
            acceptNewHostKey: opts.acceptNewHostKey ?? true,
            mode: opts.mode,
            selectedTools: opts.selectedTools,
            upgradeTools: opts.upgradeTools,
            sudoPassword: resolvedSudo,
            fromStepIndex: opts.fromStepIndex ?? 0,
            ephemeralSecrets: eph,
          }),
        },
        getAuth(),
      );

      onboardStreamAbort?.abort();
      onboardStreamAbort = new AbortController();
      void consumeSseStream(
        `/api/servers/${encodeURIComponent(serverId)}/onboard/stream`,
        getAuth(),
        onboardStreamAbort.signal,
        (rawSession) => {
          const session = rawSession as OnboardingSession;
          set({
            onboardingSessions: { ...get().onboardingSessions, [serverId]: session },
          });
          if (session.status === 'done' || session.status === 'failed') {
            void apiFetch<{ servers: ServerRecord[] }>('/api/servers', {}, getAuth())
              .then((s) => set({ servers: s.servers }))
              .catch(() => {});
            void get().refreshWorkspaceSummary();
          }
        },
      );
    },

    submitOnboardingSudo: async (serverId, opts) => {
      let pwd = opts.sudoPassword ?? '';
      if (opts.useSshPassword && !pwd) {
        const ephMap = await decryptEphemeralSecretsForServers([serverId]);
        pwd = ephMap[serverId]?.secret ?? '';
      }
      if (!pwd) {
        return {
          ok: false,
          status: 'rejected',
          attemptsUsed: 0,
          maxAttempts: 3,
          message: 'Enter a sudo password to continue.',
        };
      }
      const res = await apiFetch<{
        ok: boolean;
        status: 'verified' | 'rejected' | 'not_in_sudoers';
        attemptsUsed: number;
        maxAttempts: number;
        message: string;
        session: OnboardingSession;
      }>(
        `/api/servers/${encodeURIComponent(serverId)}/onboard/sudo`,
        {
          method: 'POST',
          body: JSON.stringify({ sudoPassword: pwd }),
        },
        getAuth(),
      );
      if (res.session) {
        set((state) => ({
          onboardingSessions: { ...state.onboardingSessions, [serverId]: res.session },
        }));
      }
      return res;
    },

    skipOnboardingStep: async (serverId, stepId) => {
      const res = await apiFetch<{ session: OnboardingSession }>(
        `/api/servers/${encodeURIComponent(serverId)}/onboard/skip`,
        {
          method: 'POST',
          body: JSON.stringify({ stepId }),
        },
        getAuth(),
      );
      set((state) => ({
        onboardingSessions: { ...state.onboardingSessions, [serverId]: res.session },
      }));
    },

    fetchManualSetupScript: async (serverId, mode) => {
      const srv = get().servers.find((s) => s.id === serverId);
      const report = get().connectionReports[serverId];
      if (!get().backendAvailable) {
        return buildFullManualSetupScript({
          mode: mode ?? (report?.privilegeLevel === 'no_sudo' ? 'user_only' : 'full'),
          packageManager: report?.system?.packageManager ?? srv?.packageManager ?? 'apt',
          selectedTools: [...DEFAULT_SELECTED_TOOL_IDS],
        });
      }
      const qs = mode ? `?mode=${encodeURIComponent(mode)}` : '';
      const res = await apiFetch<{ script: string }>(
        `/api/servers/${encodeURIComponent(serverId)}/onboard/manual-script${qs}`,
        {},
        getAuth(),
      );
      return res.script;
    },

    startOnboarding: async (serverId, fromStepIndex = 0) => {
      if (fromStepIndex > 0) {
        await get().startGuidedOnboarding(serverId, { fromStepIndex });
        return;
      }
      get().openOnboardingWizard(serverId, { autoCheck: true });
    },

    checkServerTools: async (serverId) => {
      if (!get().backendAvailable) {
        showToast(
          'info',
          'SSH tool checks require a ReconFlow Node backend. Set VITE_API_BASE_URL in Vercel to connect.',
        );
        return;
      }
      const ephMap = await decryptEphemeralSecretsForServers([serverId]);
      const res = await apiFetch<{ server: ServerRecord }>(
        `/api/servers/${encodeURIComponent(serverId)}/check-tools`,
        { method: 'POST', body: JSON.stringify({ ephemeralSecrets: ephMap[serverId] }) },
        getAuth(),
      );
      set({ servers: get().servers.map((s) => (s.id === serverId ? res.server : s)) });
      showToast('ok', `Verified tool versions on ${res.server.name}`);
    },

    updateServerTool: async (serverId, binary, opts) => {
      if (!get().backendAvailable) {
        showToast(
          'info',
          'Remote tool installation requires a ReconFlow Node backend. Set VITE_API_BASE_URL in Vercel to connect.',
        );
        return;
      }
      const ephMap = await decryptEphemeralSecretsForServers([serverId]);
      const res = await apiFetch<{ server: ServerRecord }>(
        `/api/servers/${encodeURIComponent(serverId)}/update-tool`,
        {
          method: 'POST',
          body: JSON.stringify({
            binary,
            reinstall: Boolean(opts?.reinstall),
            ephemeralSecrets: ephMap[serverId],
          }),
        },
        getAuth(),
      );
      set({ servers: get().servers.map((s) => (s.id === serverId ? res.server : s)) });
      showToast('ok', `${opts?.reinstall ? 'Reinstalled' : 'Installed / updated'} ${binary} on ${res.server.name}`);
    },

    uninstallServerTool: async (serverId, binary, opts) => {
      if (!get().backendAvailable) {
        showToast('info', 'Remote tool management requires a ReconFlow Node backend.');
        return;
      }
      const ephMap = await decryptEphemeralSecretsForServers([serverId]);
      const res = await apiFetch<{ server: ServerRecord }>(
        `/api/servers/${encodeURIComponent(serverId)}/uninstall-tool`,
        {
          method: 'POST',
          body: JSON.stringify({
            binary,
            confirmUnmanaged: Boolean(opts?.confirmUnmanaged),
            ephemeralSecrets: ephMap[serverId],
          }),
        },
        getAuth(),
      );
      set({ servers: get().servers.map((s) => (s.id === serverId ? res.server : s)) });
      showToast('ok', `Uninstalled ${binary} from ${res.server.name}`);
    },

    repairServerTools: async (serverId, opts) => {
      if (!get().backendAvailable) {
        showToast('info', 'Remote tool repair requires a ReconFlow Node backend.');
        return { repaired: [], cleanedLegacy: false };
      }
      const ephMap = await decryptEphemeralSecretsForServers([serverId]);
      const res = await apiFetch<{ server: ServerRecord; repaired: string[]; cleanedLegacy: boolean }>(
        `/api/servers/${encodeURIComponent(serverId)}/repair-tools`,
        {
          method: 'POST',
          body: JSON.stringify({
            cleanupLegacy: Boolean(opts?.cleanupLegacy),
            ephemeralSecrets: ephMap[serverId],
          }),
        },
        getAuth(),
      );
      set({ servers: get().servers.map((s) => (s.id === serverId ? res.server : s)) });
      showToast(
        'ok',
        res.repaired.length > 0
          ? `Repaired ${res.repaired.length} tool(s) into standard locations on ${res.server.name}.`
          : `No legacy tool installations required repair on ${res.server.name}.`,
      );
      return { repaired: res.repaired, cleanedLegacy: res.cleanedLegacy };
    },

    fetchToolHelp: async (serverId, binary) => {
      if (!get().backendAvailable) {
        return {
          binary,
          exitCode: 1,
          output: 'Connect a ReconFlow Node backend (VITE_API_BASE_URL) to inspect live SSH tool flags.',
        };
      }
      const ephMap = await decryptEphemeralSecretsForServers([serverId]);
      return apiFetch<{ binary: string; exitCode: number; output: string }>(
        `/api/servers/${encodeURIComponent(serverId)}/tool-help`,
        { method: 'POST', body: JSON.stringify({ binary, ephemeralSecrets: ephMap[serverId] }) },
        getAuth(),
      );
    },

    updateWorkspaceSettings: async (patch) => {
      set({ syncStatus: 'saving' });
      const wsId = get().workspaceId;
      if (!get().backendAvailable) {
        const nextRates: RateLimitDefaults = {
          ...get().rateLimits,
          ...(patch.rateLimits ?? {}),
        };
        const nextRetention: GlobalRetentionSettings = {
          ...get().retentionSettings,
          ...(patch.retention ?? {}),
        };
        set({
          transportMode: patch.transportMode ?? get().transportMode,
          rateLimits: nextRates,
          retentionSettings: nextRetention,
          syncStatus: 'saved',
          lastSavedAt: new Date().toISOString(),
        });
        syncCurrentStateToLocalStorage();
        return;
      }
      try {
        const res = await apiFetch<{
          settings: {
            transportMode: 'mock' | 'ssh';
            rateLimits: RateLimitDefaults;
            retention?: GlobalRetentionSettings;
          };
        }>(
          '/api/settings',
          { method: 'PUT', body: JSON.stringify(patch) },
          getAuth(),
        );
        await removeOfflineMutation('settings');
        await refreshPendingOfflineCount();
        set({
          transportMode: res.settings.transportMode,
          rateLimits: res.settings.rateLimits,
          retentionSettings: res.settings.retention ?? get().retentionSettings,
          syncStatus: 'saved',
          lastSavedAt: new Date().toISOString(),
        });
        void get().refreshAuditLogs();
      } catch (err) {
        if (wsId && (!(err instanceof ApiError) || err.status >= 500)) {
          await enqueueOfflineMutation({
            key: 'settings',
            workspaceId: wsId,
            method: 'PUT',
            url: '/api/settings',
            body: patch,
            updatedAt: new Date().toISOString(),
            attempts: 1,
          });
          await refreshPendingOfflineCount();
          set({ syncStatus: 'offline' });
          scheduleOfflineRetry();
          return;
        }
        set({ syncStatus: 'idle' });
        showToast('err', err instanceof Error ? err.message : 'Failed to update settings');
      }
    },

    previewRetentionDryRun: async (next) => {
      if (!get().backendAvailable) {
        const cutoffMs = Date.now() - next.maxRunAgeDays * 24 * 60 * 60 * 1000;
        const byWf = new Map<string, RunRecord[]>();
        for (const r of get().runs) {
          if (r.status === 'running' || r.status === 'queued' || r.status === 'paused') continue;
          const arr = byWf.get(r.workflowId) ?? [];
          arr.push(r);
          byWf.set(r.workflowId, arr);
        }
        let runsToDelete = 0;
        for (const arr of byWf.values()) {
          arr.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
          runsToDelete += arr.filter(
            (r, idx) => idx >= next.maxRunsPerWorkflow || Date.parse(r.startedAt) < cutoffMs,
          ).length;
        }
        return { runsToDelete, versionsToDelete: 0 };
      }
      return apiFetch<RetentionDryRunResult>(
        '/api/settings/retention/dry-run',
        { method: 'POST', body: JSON.stringify(next) },
        getAuth(),
      );
    },

    refreshAuditLogs: async () => {
      if (!get().backendAvailable || !get().workspaceId || !get().authVerifier) return;
      try {
        const res = await apiFetch<{ auditLogs: AuditEntry[] }>('/api/audit-logs', {}, getAuth());
        set({ auditLogs: res.auditLogs });
      } catch {
        // ignore
      }
    },

    unlockAdminPassword: async (password) => {
      await apiFetch<{ ok: boolean }>('/api/admin-auth/login', {
        method: 'POST',
        body: JSON.stringify({ password }),
      });
      set({ adminUnlocked: true });
      await get().bootstrap();
    },

    createAgentServer: async (payload) => {
      const res = await apiFetch<AgentEnrollResponse>(
        '/api/servers/agent',
        { method: 'POST', body: JSON.stringify(payload) },
        getAuth(),
      );
      set((state) => ({
        servers: [...state.servers, res.server],
        selectedServerId: res.server.id,
      }));
      void get().refreshWorkspaceSummary();
      return res;
    },

    regenerateAgentEnrollToken: async (serverId, agentMode) => {
      const res = await apiFetch<AgentEnrollResponse>(
        `/api/servers/${encodeURIComponent(serverId)}/enroll-token`,
        { method: 'POST', body: JSON.stringify({ agentMode }) },
        getAuth(),
      );
      set((state) => ({
        servers: state.servers.map((s) => (s.id === serverId ? res.server : s)),
      }));
      return res;
    },

    subscribeAgentStatus: (serverId, onUpdate) => {
      const ctrl = new AbortController();
      void consumeSseStream(
        `/api/servers/${encodeURIComponent(serverId)}/agent-status/stream`,
        getAuth(),
        ctrl.signal,
        (raw) => {
          const evt = raw as { state?: string; server?: ServerRecord | null };
          if (evt.server) {
            set((state) => ({
              servers: state.servers.map((s) => (s.id === serverId ? evt.server! : s)),
            }));
          }
          if (evt.state) {
            onUpdate({ state: evt.state, server: evt.server });
          }
        },
      );
      return () => ctrl.abort();
    },

    initializeWorkspaceSigningKey: async () => {
      const existing = get().workspaceSigningKey;
      if (existing) return existing;
      const wsId = get().workspaceId;
      const recoveryKey = get().recoveryKey;
      if (!wsId || !recoveryKey) {
        throw new Error('Workspace session is not ready yet.');
      }
      const existingRemote = await apiFetch<{
        signingKey: { publicKeyPem: string; fingerprint: string; encryptedPrivateKey: string } | null;
      }>('/api/workspace/signing-key', { method: 'GET' }, getAuth()).catch(() => ({ signingKey: null }));
      let bundle: WorkspaceSigningKeyBundle;
      if (existingRemote.signingKey) {
        bundle = await unlockWorkspaceSigningKey(recoveryKey, existingRemote.signingKey);
      } else {
        bundle = await generateWorkspaceSigningKeyPair(recoveryKey);
        await apiFetch(
          '/api/workspace/signing-key',
          {
            method: 'PUT',
            body: JSON.stringify({
              publicKeyPem: bundle.publicKeyPem,
              fingerprint: bundle.fingerprint,
              encryptedPrivateKey: bundle.encryptedPrivateKey,
            }),
          },
          getAuth(),
        );
      }
      set({ workspaceSigningKey: bundle });
      return bundle;
    },

    runSignedAgentJob: async (serverId, spec) => {
      const wsId = get().workspaceId;
      let signingKey = get().workspaceSigningKey;
      const recoveryKey = get().recoveryKey;
      if (!wsId) throw new Error('Workspace is not initialized');
      if (!signingKey && recoveryKey) {
        signingKey = await get().initializeWorkspaceSigningKey();
      }
      if (!signingKey) {
        throw new Error('Workspace signing key is unavailable in this browser context.');
      }

      const now = Date.now();
      const jobArgs: Record<string, unknown> =
        spec.type === 'tool_install' || spec.type === 'tool_update'
          ? {
              target: spec.tool ?? 'subfinder',
              upgrade: spec.type === 'tool_update',
              ...(spec.reinstall ? { reinstall: true } : {}),
            }
          : spec.type === 'tool_uninstall'
            ? {
                target: spec.tool ?? 'subfinder',
                confirmUnmanaged: Boolean(spec.confirmUnmanaged),
              }
            : spec.type === 'tool_repair'
              ? {
                  cleanupLegacy: Boolean(spec.cleanupLegacy),
                }
              : spec.type === 'agent_update'
                ? {
                    version: spec.targetVersion ?? get().runtimeConfig?.latestAgentVersion ?? '0.1.0',
                    checksumsUrl: `${(get().runtimeConfig?.agentReleaseBaseUrl || (typeof window !== 'undefined' ? `${window.location.origin}/downloads/agent` : '')).replace(/\/+$/, '')}/agent-v${spec.targetVersion ?? get().runtimeConfig?.latestAgentVersion ?? '0.1.0'}/SHA256SUMS`,
                  }
                : spec.type === 'tool_run'
                  ? {
                      targets: [],
                      args: spec.args ?? [],
                      ...(spec.stdinLines ? { stdinLines: spec.stdinLines } : {}),
                      timeoutSec: spec.timeoutSec ?? 180,
                      maxOutputBytes: 25 * 1024 * 1024,
                    }
                  : {};
      const isLongInstall =
        spec.type === 'tool_install' ||
        spec.type === 'tool_update' ||
        spec.type === 'tool_uninstall' ||
        spec.type === 'tool_repair' ||
        spec.type === 'nuclei_templates_update';
      const ttlMs = isLongInstall ? 9 * 60 * 1000 : 5 * 60 * 1000;
      const jobPayload = {
        v: 1 as const,
        jobId: generateClientRandomId('job', 6),
        workspaceId: wsId,
        serverId,
        workspaceKeyId: signingKey.fingerprint,
        type: spec.type,
        tool: spec.tool ?? null,
        args: jobArgs,
        nonce: generateJobNonce(),
        issuedAt: new Date(now).toISOString(),
        expiresAt: new Date(now + ttlMs).toISOString(),
      };
      const signed = await signAgentJob(signingKey.privateKeyCrypto, jobPayload);

      const useStreaming = Boolean(spec.onLog || spec.onAck || spec.onProgress || spec.onStart || isLongInstall);
      if (useStreaming) {
        const auth = getAuth();
        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
          'X-Requested-With': 'ReconFlow',
          'X-ReconFlow-Tab-Id': CLIENT_TAB_ID,
          ...(auth.workspaceId ? { 'X-ReconFlow-Workspace': auth.workspaceId } : {}),
          ...(auth.authVerifier ? { Authorization: `Bearer ${auth.authVerifier}` } : {}),
        };
        const resp = await fetch(apiUrl(`/api/servers/${encodeURIComponent(serverId)}/agent-job/stream`), {
          method: 'POST',
          headers,
          body: JSON.stringify(signed),
        });
        if (!resp.ok || !resp.body) {
          const errJson = (await resp.json().catch(() => ({}))) as { error?: string };
          throw new Error(errJson.error || `Agent job stream rejected (${resp.status})`);
        }
        const reader = resp.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let finalResponse: AgentJobRunResponse | null = null;
        const collectedLogs: Array<{ stream: 'stdout' | 'stderr'; line: string }> = [];

        const processFrame = (frame: string) => {
          let sseEventName: string | undefined;
          const dataLines: string[] = [];
          for (const rawLine of frame.split('\n')) {
            const line = rawLine.replace(/\r$/, '');
            if (line.startsWith('event:')) {
              sseEventName = line.slice(6).trim();
            } else if (line.startsWith('data:')) {
              dataLines.push(line.slice(5).trimStart());
            }
          }
          if (dataLines.length === 0) return;
          try {
            const evt = JSON.parse(dataLines.join('\n')) as {
              event?: string;
              jobId?: string;
              agentOnline?: boolean;
              seq?: number;
              stream?: 'stdout' | 'stderr';
              line?: string;
              percent?: number | null;
              message?: string;
              ts?: string;
              ok?: boolean;
              latencyMs?: number;
              result?: AgentJobRunResponse['result'];
              logs?: Array<{ stream: 'stdout' | 'stderr'; line: string }>;
              error?: string;
              server?: ServerRecord | null;
            };
            const eventType = evt.event ?? sseEventName;
            if (eventType === 'start') {
              spec.onStart?.({
                jobId: evt.jobId ?? jobPayload.jobId,
                agentOnline: Boolean(evt.agentOnline),
                ts: evt.ts ?? new Date().toISOString(),
              });
            } else if (eventType === 'ack') {
              spec.onAck?.({
                jobId: evt.jobId ?? jobPayload.jobId,
                seq: evt.seq ?? 0,
                ts: evt.ts ?? new Date().toISOString(),
              });
            } else if (eventType === 'log' && typeof evt.line === 'string') {
              const stream = evt.stream === 'stderr' ? 'stderr' : 'stdout';
              collectedLogs.push({ stream, line: evt.line });
              spec.onLog?.({
                jobId: evt.jobId ?? jobPayload.jobId,
                stream,
                line: evt.line,
                ts: evt.ts ?? new Date().toISOString(),
              });
            } else if (eventType === 'progress') {
              spec.onProgress?.({
                jobId: evt.jobId ?? jobPayload.jobId,
                percent: typeof evt.percent === 'number' ? evt.percent : null,
                message: evt.message ?? '',
                ts: evt.ts ?? new Date().toISOString(),
              });
            } else if (eventType === 'done') {
              finalResponse = {
                ok: Boolean(evt.ok),
                latencyMs: evt.latencyMs,
                result: evt.result,
                logs: evt.logs ?? collectedLogs,
                error: evt.error,
                server: evt.server,
              };
            }
          } catch {
            // ignore malformed SSE chunk
          }
        };

        while (true) {
          const { value, done } = await reader.read();
          if (done) {
            buffer += decoder.decode();
            if (buffer.trim()) {
              for (const frame of buffer.replace(/\r\n/g, '\n').split('\n\n')) {
                if (frame.trim()) processFrame(frame);
              }
            }
            break;
          }
          buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
          const frames = buffer.split('\n\n');
          buffer = frames.pop() ?? '';
          for (const frame of frames) {
            if (frame.trim()) processFrame(frame);
          }
        }

        const resolved: AgentJobRunResponse = finalResponse ?? {
          ok: false,
          error: 'Live job stream ended unexpectedly before receiving completion status.',
          logs: collectedLogs,
        };
        if (resolved.server) {
          set((state) => ({
            servers: state.servers.map((s) => (s.id === serverId ? resolved.server! : s)),
          }));
        }
        return resolved;
      }

      const res = await apiFetch<AgentJobRunResponse>(
        `/api/servers/${encodeURIComponent(serverId)}/agent-job`,
        { method: 'POST', body: JSON.stringify(signed) },
        getAuth(),
      );
      if (res.server) {
        set((state) => ({
          servers: state.servers.map((s) => (s.id === serverId ? res.server! : s)),
        }));
      }
      return res;
    },

    saveServerInstallLogs: async (serverId, entries) => {
      const capped = entries.slice(-600);
      set((state) => ({
        servers: state.servers.map((s) =>
          s.id === serverId ? { ...s, installLogs: capped } : s,
        ),
      }));
      if (!get().backendAvailable) return;
      try {
        const res = await apiFetch<{ ok: boolean; server: ServerRecord }>(
          `/api/servers/${encodeURIComponent(serverId)}/install-logs`,
          { method: 'PUT', body: JSON.stringify({ mode: 'replace', entries: capped }) },
          getAuth(),
        );
        if (res.server) {
          set((state) => ({
            servers: state.servers.map((s) => (s.id === serverId ? res.server : s)),
          }));
        }
      } catch {
        // Best-effort persistence; local state already updated
      }
    },

    clearServerInstallLogs: async (serverId) => {
      set((state) => ({
        servers: state.servers.map((s) =>
          s.id === serverId ? { ...s, installLogs: [] } : s,
        ),
      }));
      if (!get().backendAvailable) return;
      try {
        const res = await apiFetch<{ ok: boolean; server: ServerRecord }>(
          `/api/servers/${encodeURIComponent(serverId)}/install-logs`,
          { method: 'DELETE' },
          getAuth(),
        );
        if (res.server) {
          set((state) => ({
            servers: state.servers.map((s) => (s.id === serverId ? res.server : s)),
          }));
        }
      } catch {
        // Best-effort clear; local state already updated
      }
    },

    revokeAgentServer: async (serverId) => {
      const res = await apiFetch<{ server: ServerRecord }>(
        `/api/servers/${encodeURIComponent(serverId)}/revoke`,
        { method: 'POST' },
        getAuth(),
      );
      set((state) => ({
        servers: state.servers.map((s) => (s.id === serverId ? res.server : s)),
      }));
      showToast('info', `Revoked agent key for ${res.server.name}. Tunnel dropped immediately.`);
    },

    rotateAgentKey: async (serverId) => {
      const res = await apiFetch<AgentEnrollResponse>(
        `/api/servers/${encodeURIComponent(serverId)}/rotate-key`,
        { method: 'POST' },
        getAuth(),
      );
      set((state) => ({
        servers: state.servers.map((s) => (s.id === serverId ? res.server : s)),
      }));
      showToast('info', `Rotated key for ${res.server.name}. Run the new enroll command on the server.`);
      return res;
    },

    loadScheduleGrants: async (workflowId) => {
      if (!get().backendAvailable) return [];
      try {
        const res = await apiFetch<{ grants: ScheduleGrantSummary[] }>(
          `/api/workflows/${encodeURIComponent(workflowId)}/schedule-grants`,
          {},
          getAuth(),
        );
        set((state) => ({
          scheduleGrants: { ...state.scheduleGrants, [workflowId]: res.grants },
        }));
        return res.grants;
      } catch {
        return [];
      }
    },

    createScheduleGrant: async (workflowId, serverId, cron, opts) => {
      const wsId = get().workspaceId;
      const signingKey = get().workspaceSigningKey;
      const wf = get().workflows.find((w) => w.id === workflowId) ?? get().workflow;
      if (!wsId || !signingKey || !wf) {
        throw new Error('Workspace signing key and workflow must be loaded before approving a schedule grant.');
      }
      const versionHash = await computeCanonicalVersionHash(wf);
      const allowedTools = Array.from(
        new Set(
          wf.nodes
            .map((n) => n.type)
            .filter((t): t is AllowlistedTool =>
              ['subfinder', 'amass', 'gau', 'nuclei', 'dnsrecon', 'httpx', 'theHarvester'].includes(t),
            ),
        ),
      );
      const daysValid = Math.min(90, Math.max(1, opts?.daysValid ?? 30));
      const now = Date.now();
      const payload = {
        grantId: generateClientRandomId('grant', 6),
        workspaceId: wsId,
        workspaceKeyId: signingKey.fingerprint,
        workflowId,
        workflowVersionHash: versionHash,
        serverId,
        allowedJobTypes: ['health', 'tool_run'] as Array<'health' | 'tool_run'>,
        allowedTools: allowedTools.length > 0 ? allowedTools : (['subfinder'] as AllowlistedTool[]),
        cron,
        maxRuns: opts?.maxRuns ?? 120,
        issuedAt: new Date(now).toISOString(),
        expiresAt: new Date(now + daysValid * 24 * 60 * 60 * 1000).toISOString(),
      };
      const signed = await signScheduleGrant(signingKey.privateKeyCrypto, payload);
      const res = await apiFetch<{ grants: ScheduleGrantSummary[] }>(
        `/api/workflows/${encodeURIComponent(workflowId)}/schedule-grants`,
        { method: 'POST', body: JSON.stringify(signed) },
        getAuth(),
      );
      set((state) => ({
        scheduleGrants: { ...state.scheduleGrants, [workflowId]: res.grants },
      }));
      showToast('ok', `Signed Schedule Grant approved (${daysValid} days validity).`);
      return res.grants;
    },

    revokeScheduleGrant: async (grantId, workflowId) => {
      await apiFetch(`/api/schedule-grants/${encodeURIComponent(grantId)}`, { method: 'DELETE' }, getAuth());
      await get().loadScheduleGrants(workflowId);
      showToast('info', 'Schedule grant revoked.');
    },
  };
});
