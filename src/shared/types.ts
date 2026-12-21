import type { ZodType } from 'zod';

export type NodeCategory = 'Trigger' | 'Input' | 'Recon' | 'Scan' | 'Transform' | 'Output';

export type PaletteCategory =
  | 'Triggers'
  | 'Input'
  | 'Sources'
  | 'Resolve and probe'
  | 'Ports'
  | 'Crawl and URLs'
  | 'Params'
  | 'JavaScript'
  | 'Fingerprint'
  | 'Screenshots'
  | 'Takeover and hijack'
  | 'Cloud'
  | 'Checks'
  | 'Utilities';

export type NodeRiskClass = 'none' | 'passive' | 'active-light' | 'third-party';

export type PortType =
  | 'any'
  | 'trigger'
  | 'domains'
  | 'hosts'
  | 'urls'
  | 'ips'
  | 'dns_records'
  | 'emails'
  | 'findings'
  | 'graph'
  | 'endpoints'
  | 'params'
  | 'ports'
  | 'tech'
  | 'secrets'
  | 'screenshots'
  | 'asns';

export type ItemKind =
  | 'trigger'
  | 'domain'
  | 'subdomain'
  | 'host'
  | 'ip'
  | 'url'
  | 'endpoint'
  | 'param'
  | 'port'
  | 'tech'
  | 'dns_record'
  | 'email'
  | 'finding'
  | 'secret'
  | 'screenshot'
  | 'asn'
  | 'cloud_asset'
  | 'js_file'
  | 'graph_edge';

export type FindingSeverity = 'info' | 'low' | 'medium' | 'high' | 'critical';

export type ItemEnvelopeKind =
  | 'trigger'
  | 'domain'
  | 'subdomain'
  | 'url'
  | 'endpoint'
  | 'param'
  | 'port'
  | 'tech'
  | 'dns_record'
  | 'email'
  | 'host'
  | 'finding'
  | 'secret'
  | 'screenshot'
  | 'asn';

export interface HttpxCpeEntry {
  product?: string;
  vendor?: string;
  version?: string;
  cpe?: string;
  [k: string]: unknown;
}

export interface HttpxTlsInfo {
  host?: string;
  port?: string;
  probe_status?: boolean;
  tls_version?: string;
  cipher?: string;
  not_before?: string;
  not_after?: string;
  subject_dn?: string;
  subject_cn?: string;
  subject_an?: string[];
  issuer_dn?: string;
  issuer_cn?: string;
  issuer_org?: string[];
  fingerprint_hash?: Record<string, string>;
  wildcard_certificate?: boolean;
  [k: string]: unknown;
}

export interface HttpxAsnInfo {
  as_number?: string;
  as_name?: string;
  as_country?: string;
  as_range?: string[];
  [k: string]: unknown;
}

export interface HttpxResultData {
  timestamp?: string;
  port?: string;
  url?: string;
  input?: string;
  title?: string;
  scheme?: string;
  webserver?: string;
  contentType?: string;
  method?: string;
  host?: string;
  hostIp?: string;
  path?: string;
  finalUrl?: string;
  responseTime?: string;
  responseTimeMs?: number;
  chainStatusCodes?: number[];
  a?: string[];
  cname?: string[];
  tech?: string[];
  words?: number;
  lines?: number;
  statusCode?: number;
  contentLength?: number;
  failed?: boolean;
  pHash?: number | string;
  favicon?: string;
  faviconPath?: string;
  resolvers?: string[];
  cpe?: HttpxCpeEntry[];
  cdn?: boolean;
  cdnName?: string;
  cdnType?: string;
  asn?: HttpxAsnInfo;
  tls?: HttpxTlsInfo;
  jarm?: string;
  headers?: Record<string, string | string[]>;
  raw?: Record<string, unknown>;
}

export interface ReconItem {
  key: string;
  kind: ItemKind;
  type?: ItemEnvelopeKind;
  value: string;
  rootDomain?: string;
  source: string;
  sources: string[];
  firstSeen: string;
  meta?: Record<string, unknown>;
  metadata?: {
    statusCode?: number;
    title?: string;
    tech?: string[];
    ip?: string;
    ips?: string[];
    cname?: string[];
    httpx?: HttpxResultData;
    recordType?: string;
    recordValue?: string;
    assetClass?: 'target_asset' | 'dns_intel' | 'third_party_infra';
    assetReason?: string;
    probeableHost?: string;
    severity?: FindingSeverity;
    templateId?: string;
    templateName?: string;
    matchedAt?: string;
    requestSnippet?: string;
    responseSnippet?: string;
    relation?: string;
    targetNode?: string;
    params?: string[];
    isJs?: boolean;
    tags?: string[];
    [k: string]: unknown;
  };
}

export interface NodeDocsSpec {
  man: string;
  help?: string;
  example?: string;
  isExternal?: boolean;
}

export interface PortSpec {
  id: string;
  label: string;
  type: PortType;
  multiple?: boolean;
}

export interface InstallRecipe {
  id: string;
  method: 'go' | 'uv' | 'binary';
  label: string;
  command: SafeCommand;
}

export interface ToolSpec {
  binary: string;
  versionArgs: string[];
  versionRegex: string;
  githubRepo?: string;
  verifyContains?: string;
  preferredAbsPath?: string;
  recipes: InstallRecipe[];
  postInstall?: SafeCommand;
}

export interface SafeCommand {
  binary: string;
  args: string[];
  stdinLines?: string[];
  env?: Record<string, string>;
  timeoutSec: number;
  maxOutputBytes: number;
  workDirRel?: string;
  redactPatterns?: string[];
}

export interface FieldDescriptor {
  key: string;
  label: string;
  type: 'text' | 'number' | 'boolean' | 'select' | 'textarea' | 'code' | 'tags';
  placeholder?: string;
  help?: string;
  options?: string[];
  min?: number;
  max?: number;
}

export interface ParseOutputOptions {
  onMalformedLine?: (line: string, reason?: string) => void;
}

export interface ReconNodePlugin<
  Cfg extends Record<string, unknown> = Record<string, unknown>,
  In = ReconItem[],
  Out = ReconItem,
> {
  type: string;
  category: NodeCategory;
  paletteCategory?: PaletteCategory;
  riskClass?: NodeRiskClass;
  executionKind?: 'cli' | 'builtin-http' | 'local';
  label: string;
  description: string;
  docs: NodeDocsSpec;
  tool?: ToolSpec;
  requiresServer: boolean;
  requiresSudo?: boolean;
  offByDefault?: boolean;
  isTrigger?: boolean;
  comingSoon?: boolean;
  configSchema: ZodType<Cfg>;
  defaultConfig: Cfg;
  fields: FieldDescriptor[];
  inputs: PortSpec[];
  outputs: PortSpec[];
  summarizeConfig(cfg: Cfg): string;
  buildCommand?(cfg: Cfg, input: In, ctx?: CommandBuildContext): SafeCommand;
  parseOutput?(
    stdout: AsyncIterable<string>,
    sourceNode: string,
    options?: ParseOutputOptions,
  ): AsyncIterable<Out>;
}

export interface CommandBuildContext {
  runDir?: string;
  providerConfigPath?: string;
  supportedFlags?: Set<string>;
  detectedVersion?: string | null;
  apiKeys?: Record<string, string>;
}

export interface ScopeConfig {
  inScope: string[];
  outOfScope: string[];
  notes: string;
  authorized: boolean;
  authorizedAt: string | null;
  authorizedBy: string | null;
}

export interface NotifyChannelConfig {
  type: 'discord' | 'slack' | 'telegram' | 'webhook';
  enabled: boolean;
  endpointUrl: string;
}

export interface GlobalRetentionSettings {
  maxRunsPerWorkflow: number;
  maxRunAgeDays: number;
}

export interface RetentionDryRunResult {
  runsToDelete: number;
  versionsToDelete: number;
}

export interface SettingsMigrationReport {
  migratedDefaultServerWorkflows: number;
  migratedDefaultServerNodes: number;
  migratedGlobalExclusionsWorkflows: number;
  migratedRetentionWorkflows: number;
  retentionOldValues: Array<{
    workflowId: string;
    workflowName: string;
    maxCount: number;
    maxDays: number;
  }>;
  chosenGlobalRetention: GlobalRetentionSettings;
}

export interface WorkflowSettings {
  scopeIn: string[];
  scopeOut: string[];
  defaultServerId?: string | null;
  defaultRate: number;
  concurrencyPerServer: number;
  nodeTimeoutMin: number;
  runTimeoutMin: number;
  schedule: string; // 'manual' or 5-field cron string
  schedulePinnedVersionId?: string | null; // null = always run latest draft; string = run pinned versionId
  skipNextScheduledAt?: string | null; // ISO UTC timestamp of next scheduled occurrence to skip once
  notifyOnNew: boolean;
  notifyChannels: NotifyChannelConfig[];
  authorizedAckAt: string | null;
  authorizedAckBy: string | null;
  passiveOnly?: boolean;
}

export interface WorkspaceRecord {
  id: string;
  name: string;
  ownerId: string;
  createdAt: string;
}

export interface WorkflowNodeData {
  type: string;
  label: string;
  serverId: string | null;
  config: Record<string, unknown>;
  pinnedInput?: ReconItem[];
  pinnedOutput?: ReconItem[];
}

export interface WorkflowNodeInstance {
  id: string;
  type: string;
  position: { x: number; y: number };
  data: WorkflowNodeData;
}

export interface WorkflowEdgeInstance {
  id: string;
  source: string;
  sourceHandle?: string;
  target: string;
  targetHandle?: string;
}

export interface StageGroup {
  id: string;
  label: string;
  stageNumber?: number;
  color: string;
  x: number;
  y: number;
  width: number;
  height: number;
  nodeIds?: string[];
}

export interface WorkflowGraph {
  id: string;
  workspaceId?: string;
  name: string;
  description: string;
  targetLabel?: string;
  revision?: number;
  draftRevision?: number;
  draftUpdatedAt?: string;
  nodes: WorkflowNodeInstance[];
  edges: WorkflowEdgeInstance[];
  scope: ScopeConfig;
  settings?: WorkflowSettings;
  scheduleCron?: string | null;
  sourceTemplateId?: string | null;
  sourceTemplateVersion?: string | number | null;
  stageGroups?: StageGroup[];
  createdAt?: string;
  updatedAt: string;
  archivedAt?: string | null;
}

export type WorkflowVersionCreator = 'run' | 'manual' | 'restore';

export interface WorkflowVersionRecord {
  id: string;
  workspaceId: string;
  workflowId: string;
  number: number; // sequential v1, v2, v3... per workflow
  revision?: number; // legacy compatibility alias (= number)
  hash: string; // SHA-256 canonical hash (excludes node positions, name, zoom, notes)
  label: string | null;
  createdBy: WorkflowVersionCreator;
  trigger?: WorkflowVersionCreator | 'autosave' | 'import' | 'conflict-backup';
  nodeCount: number;
  edgeCount: number;
  changeSummary?: string;
  runCount?: number;
  lastRunId?: string | null;
  lastRunStatus?: WorkflowRunStatus | null;
  lastRunAt?: string | null;
  createdAt: string;
  snapshot?: WorkflowGraph;
  graph?: WorkflowGraph;
}

export type ServerStatus = 'online' | 'offline' | 'onboarding' | 'needs_attention';

export type ToolInstallScope = 'system' | 'user' | 'legacy';

export interface ToolVersionInfo {
  installed: boolean;
  version: string | null;
  pinnedVersion?: string | null;
  checkedAt: string;
  path?: string;
  scope?: ToolInstallScope;
  managedByReconFlow?: boolean;
  commitOrChecksum?: string;
  installedAt?: string;
  supportedFlags?: string[];
}

export type PrivilegeLevel = 'root' | 'passwordless_sudo' | 'password_sudo' | 'no_sudo' | 'unknown';
export type LatencyRating = 'good' | 'slow_but_fine' | 'high';
export type OnboardingMode = 'full' | 'user_only';
export type OnboardingStageId = 'A' | 'B' | 'C' | 'D' | 'E' | 'F' | 'G' | 'H';
export type OnboardingToolPhase = 'idle' | 'downloading' | 'compiling' | 'installing' | 'verifying' | 'done' | 'failed' | 'skipped';

export interface ConnectionCheckItem {
  id:
    | 'reachability'
    | 'ssh_handshake'
    | 'host_key'
    | 'authentication'
    | 'shell_access'
    | 'privileges'
    | 'latency'
    | 'system_info';
  label: string;
  description: string;
  status: 'pending' | 'running' | 'passed' | 'failed' | 'waiting_confirm';
  summary: string;
  detail?: string;
  reason?: string;
  fixHint?: string;
  durationMs?: number;
}

export interface OutboundCheckResult {
  host: string;
  ok: boolean;
  detail?: string;
}

export interface ConnectionProbeReport {
  serverId: string;
  ok: boolean;
  checkedAt: string;
  checks: ConnectionCheckItem[];
  requiresHostKeyTrust?: boolean;
  hostKeyChanged?: boolean;
  hostKeyFingerprint?: string;
  expectedHostKeyFingerprint?: string | null;
  sshBanner?: string;
  username?: string;
  uid?: number;
  groups?: string[];
  shell?: string;
  restrictedShell?: boolean;
  privilegeLevel: PrivilegeLevel;
  latency?: {
    minMs: number;
    avgMs: number;
    maxMs: number;
    samplesMs: number[];
    rating: LatencyRating;
    label: string;
  };
  system?: {
    osInfo: string;
    arch: string;
    goArch: string;
    packageManager: string;
    diskFreeMb: number;
    ramMb: number;
    outbound: OutboundCheckResult[];
  };
  successSummary?: string;
  failedCheckId?: ConnectionCheckItem['id'];
  failureReason?: string;
  failureFixHint?: string;
}

export interface PreflightItem {
  id: string;
  label: string;
  category: 'prerequisite' | 'toolchain' | 'tool' | 'resource';
  installed: boolean;
  currentVersion: string | null;
  path?: string | null;
  action: 'already_installed' | 'will_install' | 'will_skip' | 'warning';
  detail?: string;
}

export interface PreflightReport {
  serverId: string;
  checkedAt: string;
  mode: OnboardingMode;
  diskFreeMb: number;
  diskOk: boolean;
  items: PreflightItem[];
  missingSystemPackages: string[];
}

export type ServerConnectionType = 'agent' | 'ssh';
export type AgentPermissionMode = 'recon-only' | 'allow-installs';
export type ServerSystemFamily =
  | 'ubuntu'
  | 'debian'
  | 'kali'
  | 'fedora'
  | 'rhel'
  | 'fedora_rhel'
  | 'alpine'
  | 'arch'
  | 'opensuse'
  | 'other_linux'
  | 'wsl2'
  | 'windows_wsl2'
  | 'macos'
  | 'unknown';

export interface AgentPreflightReport {
  checkedAt: string;
  os: string;
  distro: string;
  distroVersion?: string;
  arch: string;
  supported?: boolean;
  initSystem: string;
  packageManager?: string;
  downloader?: string;
  diskFreeMb: number;
  ramTotalMb?: number;
  diskOk?: boolean;
  outboundHttpsOk?: boolean;
  outboundWssOk?: boolean;
  relayReachable?: boolean;
  githubReachable?: boolean;
  hasProxy?: boolean;
  isRoot?: boolean;
  runningAsRoot?: boolean;
  hasSudo: boolean;
  inContainer?: boolean;
  isWsl?: boolean;
  blockers?: string[];
  warnings: string[];
}

export interface ScheduleGrantSummary {
  grantId: string;
  workflowId: string;
  workflowVersionHash: string;
  serverId: string;
  cron: string;
  allowedTools?: string[];
  maxRuns: number;
  runsUsed: number;
  issuedAt: string;
  expiresAt: string;
  revokedAt: string | null;
  revoked?: boolean;
  daysRemaining: number;
  expired: boolean;
}

export interface ServerInstallLogEntry {
  id: string;
  ts: string;
  tool: string;
  stream: 'stdout' | 'stderr' | 'system' | 'ok' | 'err';
  line: string;
}

export interface ServerRecord {
  id: string;
  workspaceId: string;
  name: string;
  connectionType?: ServerConnectionType;
  systemFamily?: ServerSystemFamily;
  host: string;
  port: number;
  username: string;
  authType: 'private_key' | 'password';
  credentialFingerprint: string;
  clientEncryptedSecrets?: string | null;
  hostKeyFingerprint: string | null;
  hostKeyTrusted: boolean;
  jumpHost: string | null;
  tags: string[];
  status: ServerStatus;
  osInfo: string | null;
  arch: string | null;
  packageManager: string | null;
  hasSudo: boolean | null;
  privilegeLevel?: PrivilegeLevel;
  latencyMs: number | null;
  onboarded: boolean;
  maxConcurrency: number;
  tools: Record<string, ToolVersionInfo>;
  hasProviderConfig: boolean;
  lastSeenAt: string | null;
  createdAt: string;
  // Agent-mode identity & status fields (Track B)
  agentPublicKey?: string | null;
  agentKeyFingerprint?: string | null;
  agentVersion?: string | null;
  agentMode?: AgentPermissionMode;
  agentHostname?: string | null;
  agentRunAsUser?: string | null;
  agentInitSystem?: string | null;
  agentRevokedAt?: string | null;
  agentOnline?: boolean;
  enrollTokenExpiresAt?: string | null;
  enrollTokenUsedAt?: string | null;
  preflightReport?: AgentPreflightReport | null;
  installLogs?: ServerInstallLogEntry[];
  // Optional built-in Kali toolbox container fields (self-host only)
  isBuiltinToolbox?: boolean;
  toolboxImage?: string | null;
  toolboxAllowRawSockets?: boolean;
  toolboxAllowInternalTargets?: boolean;
  toolboxWorkspaceEnabled?: boolean;
}

export interface ServerSummary {
  id: string;
  name: string;
  connectionType?: 'ssh' | 'agent';
  agentOnline?: boolean;
  agentRevokedAt?: string | null;
  status?: ServerStatus;
  tools?: Record<string, ToolVersionInfo>;
  installedTools?: Record<string, ToolVersionInfo>;
  isBuiltinToolbox?: boolean;
  toolboxWorkspaceEnabled?: boolean;
}

export interface ServerHealthSummary {
  serverId: string;
  name: string;
  host: string;
  status: ServerStatus;
  runningJobs: number;
  queuedJobs: number;
  maxConcurrency: number;
  latencyMs: number | null;
  loadLabel: string;
}

export type OnboardingStepStatus = 'pending' | 'running' | 'done' | 'failed' | 'blocked' | 'skipped' | 'waiting_sudo';

export interface OnboardingStepState {
  id: string;
  stage: OnboardingStageId;
  index: number;
  title: string;
  why: string;
  toolId?: string;
  dependsOn?: string[];
  status: OnboardingStepStatus;
  phase?: OnboardingToolPhase;
  durationMs: number | null;
  startedAt?: string | null;
  summary: string;
  exitCode?: number | null;
  verified?: boolean;
  logs: string[];
  stderrTail?: string[];
  reason?: string;
  fixHint?: string;
  manualCommand?: string;
  canSkip?: boolean;
}

export interface SudoPromptState {
  required: boolean;
  status: 'idle' | 'awaiting_password' | 'verifying' | 'verified' | 'rejected' | 'not_in_sudoers';
  attemptsUsed: number;
  maxAttempts: number;
  message?: string;
  canOfferSshPassword?: boolean;
}

export interface OnboardingManifest {
  schemaVersion: 2 | 3;
  serverName: string;
  host: string;
  username: string;
  mode: OnboardingMode;
  os: string;
  arch: string;
  goVersion: string | null;
  onboardedAt: string;
  tools: Record<
    string,
    {
      installed: boolean;
      version: string | null;
      path: string | null;
      scope?: ToolInstallScope;
      managedByReconFlow?: boolean;
      installedAt: string;
      method: string;
    }
  >;
}

export interface OnboardingSession {
  serverId: string;
  mode: OnboardingMode;
  selectedTools: string[];
  status: 'idle' | 'running' | 'waiting_sudo' | 'done' | 'failed';
  activeStage: OnboardingStageId;
  startedAt: string;
  completedAt: string | null;
  privilegeLevel: PrivilegeLevel;
  sudoPrompt?: SudoPromptState;
  connectionReport?: ConnectionProbeReport | null;
  preflightReport?: PreflightReport | null;
  manifest?: OnboardingManifest | null;
  steps: OnboardingStepState[];
}

export type NodeRunStatus =
  | 'idle'
  | 'queued'
  | 'installing'
  | 'running'
  | 'reconnecting'
  | 'done'
  | 'failed'
  | 'stopped'
  | 'skipped';

export type WorkflowRunStatus =
  | 'queued'
  | 'running'
  | 'paused'
  | 'done'
  | 'failed'
  | 'stopped';

export type WorkflowDisplayStatus =
  | 'running'
  | 'scheduled'
  | 'idle'
  | 'failed'
  | 'completed'
  | 'needs-attention';

export type RunTrigger = 'manual' | 'schedule' | 'webhook' | 'telegram' | 'whatsapp' | 'api';

export interface RunCounts {
  subdomains: number;
  urls: number;
  findings: number;
  emails: number;
}

export interface LogEntry {
  id: string;
  ts: string;
  nodeId: string;
  level: 'sys' | 'cmd' | 'install' | 'stdout' | 'stderr' | 'scope' | 'ok' | 'err';
  message: string;
}

export interface NodeRunResult {
  nodeId: string;
  nodeType: string;
  nodeLabel: string;
  serverId: string | null;
  serverName: string | null;
  status: NodeRunStatus;
  progress?: number | null; // 0..1 when tool reports signal, null = indeterminate
  progressNote?: string | null;
  queuePosition?: number | null;
  exitCode?: number | null;
  remotePid?: number | null;
  remoteLogPath?: string | null;
  commandPreview: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  durationMs: number | null;
  inputCount?: number;
  itemCount: number;
  droppedOutOfScope: number;
  malformedLines?: number;
  toolVersion?: string | null;
  skippedReason?: string | null;
  error: string | null;
  fixHint: string | null;
  stderrTail?: string[];
  items: ReconItem[];
  logs: LogEntry[];
}

export interface DiffSummary {
  previousRunId: string | null;
  added: ReconItem[];
  removed: ReconItem[];
  unchangedCount: number;
}

export interface DiffCounts {
  subdomains: number;
  urls: number;
  findings: number;
  emails: number;
  totalAdded: number;
  totalRemoved: number;
}

export interface RunRecord {
  id: string;
  workspaceId: string;
  workflowId: string;
  workflowName: string;
  versionId?: string | null;
  versionNumber?: number | null;
  status: WorkflowRunStatus;
  trigger?: RunTrigger;
  triggerSourceId?: string | null;
  transportMode: 'mock' | 'ssh' | 'agent' | 'direct';
  startedAt: string;
  finishedAt: string | null;
  durationMs: number | null;
  graphSnapshot: WorkflowGraph;
  settingsSnapshot?: WorkflowSettings;
  progress?: number; // 0..100 weighted progress
  hasIndeterminateActiveNode?: boolean;
  etaSec?: number | null;
  nodesDone?: number;
  nodesTotal?: number;
  currentNodeLabel?: string | null;
  failedNodeId?: string | null;
  failedNodeLabel?: string | null;
  failedReason?: string | null;
  failureReason?: string | null;
  counts?: RunCounts;
  diffCounts?: DiffCounts | null;
  nodeResults: Record<string, NodeRunResult>;
  mergedItems: ReconItem[];
  diff: DiffSummary | null;
  totalDroppedOutOfScope: number;
}

export interface RunsListFacets {
  workflows: Array<{ id: string; name: string }>;
  nodeTypes: Array<{ type: string; label: string }>;
}

export interface RunsListResponse {
  runs: RunRecord[];
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
  facets: RunsListFacets;
}

export interface WorkflowSummary {
  id: string;
  workspaceId: string;
  name: string;
  description: string;
  targetLabel: string;
  displayStatus: WorkflowDisplayStatus;
  authorized: boolean;
  schedule: string;
  schedulePinnedVersionId?: string | null;
  schedulePinnedVersionNumber?: number | null;
  latestVersionNumber?: number | null;
  nextScheduledAt: string | null;
  boundServers: Array<{ id: string; name: string }>;
  nodeCount: number;
  createdAt: string;
  updatedAt: string;
  archivedAt: string | null;
  latestRun: {
    id: string;
    versionId?: string | null;
    versionNumber?: number | null;
    status: WorkflowRunStatus;
    trigger: RunTrigger;
    startedAt: string;
    finishedAt: string | null;
    durationMs: number | null;
    progress: number;
    hasIndeterminateActiveNode: boolean;
    etaSec: number | null;
    nodesDone: number;
    nodesTotal: number;
    currentNodeLabel: string | null;
    failedNodeId: string | null;
    failedNodeLabel: string | null;
    failedReason: string | null;
    counts: RunCounts;
    diffCounts: DiffCounts | null;
    totalDroppedOutOfScope: number;
  } | null;
}

export type ActivityType =
  | 'run_started'
  | 'run_completed'
  | 'run_failed'
  | 'run_stopped'
  | 'node_finished'
  | 'finding_discovered'
  | 'server_dropped'
  | 'tool_installed'
  | 'schedule_triggered'
  | 'workflow_created';

export interface ActivityEntry {
  id: string;
  workspaceId: string;
  workflowId: string | null;
  workflowName?: string | null;
  runId: string | null;
  type: ActivityType;
  message: string;
  createdAt: string;
}

export interface WorkspaceDashboardSummary {
  runningNow: number;
  queuedNow: number;
  completed24h: number;
  failed24h: number;
  newFindings24h: number;
  serversOnline: number;
  serversTotal: number;
}

export interface AuditEntry {
  id: string;
  workspaceId: string;
  userId: string;
  userEmail: string;
  runId: string | null;
  nodeId: string | null;
  serverId: string | null;
  serverName: string | null;
  action: string;
  commandRedacted: string;
  createdAt: string;
}

export interface RateLimitDefaults {
  subfinderRate: number;
  nucleiRate: number;
  nucleiConcurrency: number;
  gauThreads: number;
  httpxThreads: number;
  defaultTimeoutSec: number;
  maxOutputMb: number;
  perServerConcurrency: number;
}

export interface WorkspaceUser {
  id: string;
  email: string;
  workspaceId: string;
  role: 'owner' | 'member';
}

export interface TemplateStageGroup {
  id: string;
  label: string;
  stageNumber?: number;
  color: string;
  x: number;
  y: number;
  width: number;
  height: number;
  nodeIds?: string[];
}

export interface TemplateParameterSpec {
  key: string;
  label: string;
  type?: 'domain' | 'cidr' | 'string' | 'bool';
  required?: boolean;
  default?: string | boolean;
  defaultValue?: string;
  description?: string;
}

export interface WorkflowTemplate {
  schemaVersion?: number;
  templateVersion?: string | number;
  id: string;
  name: string;
  category: string;
  description: string;
  estimatedTime: string;
  difficulty?: 'beginner' | 'intermediate' | 'advanced' | 'Beginner' | 'Intermediate' | 'Advanced';
  riskSummary?: NodeRiskClass;
  stages?: string[];
  requiredTools?: string[];
  requiredApiKeys?: string[];
  parameters?: TemplateParameterSpec[];
  stageGroups?: TemplateStageGroup[];
  notes?: string;
  nodes: WorkflowNodeInstance[];
  edges: WorkflowEdgeInstance[];
  scope: ScopeConfig;
}

export type DeploymentMode = 'cloud' | 'self-hosted';

export interface StorageDiagnostics {
  deploymentMode: DeploymentMode;
  engine: 'sqlite';
  dbPath: string;
  dataDir: string;
  persistent: boolean;
  walMode: boolean;
  masterKeySource: 'env' | 'file' | 'ephemeral';
}

