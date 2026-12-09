import { EventEmitter } from 'node:events';
import { CORE_TOOL_BINARIES, TOOL_SPECS } from '../shared/nodes';
import {
  buildFullManualSetupScript,
  buildGoInstallScript,
  buildPathPrefix,
  buildPrereqInstallCommands,
  buildToolInstallScript,
  buildToolUninstallScript,
  DEFAULT_SELECTED_TOOL_IDS,
  evaluateStepOutcome,
  MIN_DISK_FREE_MB,
  propagateBlockedSteps,
  scrubSensitiveStrings,
  SELECTABLE_TOOLS,
  type SelectableToolInfo,
} from '../shared/onboardingLogic';
import {
  classifyToolInstallScope,
  evaluateToolUninstallSafety,
  planRepairInstall,
} from '../shared/toolInstallPaths';
import type {
  ConnectionProbeReport,
  OnboardingManifest,
  OnboardingMode,
  OnboardingSession,
  OnboardingStepState,
  OnboardingToolPhase,
  PreflightItem,
  PreflightReport,
  PrivilegeLevel,
  ServerRecord,
  ToolSpec,
  ToolVersionInfo,
} from '../shared/types';
import { db, type StoredServerSecrets } from './db';
import type { ExecutionTransport } from './transport';

const MOCK_TOOL_VERSIONS: Record<string, string> = {
  subfinder: 'v2.7.0',
  amass: 'v5.0.0',
  gau: 'v2.2.4',
  nuclei: 'v3.4.1',
  httpx: 'v1.6.10',
  dnsrecon: 'v1.3.1',
  theHarvester: 'v4.7.1',
};

const onboardingBus = new EventEmitter();
const activeSessions = new Map<string, OnboardingSession>();
const connectionReports = new Map<string, ConnectionProbeReport>();
const preflightReports = new Map<string, PreflightReport>();

interface SudoVaultEntry {
  buffer: Buffer;
  timer: ReturnType<typeof setTimeout>;
}

interface PendingRunContext {
  workspaceId: string;
  userId: string;
  userEmail: string;
  serverId: string;
  transport: ExecutionTransport;
  mode: OnboardingMode;
  selectedTools: SelectableToolInfo['id'][];
  upgradeTools: string[];
  ephemeralSecrets?: StoredServerSecrets;
  skippedStepIds: Set<string>;
}

/**
 * Ephemeral in-memory sudo password vault.
 * - Stored strictly as a Node.js Buffer in RAM (never SQLite, never logs, never API responses).
 * - Explicitly zeroed (`buffer.fill(0)`) on completion, failure, cancellation, or 15 min TTL.
 */
const sudoVault = new Map<string, SudoVaultEntry>();
const pendingRunContexts = new Map<string, PendingRunContext>();

function storeSudoPasswordInMemory(serverId: string, password: string): void {
  clearSudoPasswordFromMemory(serverId);
  const buffer = Buffer.from(password, 'utf8');
  const timer = setTimeout(() => {
    clearSudoPasswordFromMemory(serverId);
  }, 15 * 60 * 1000);
  timer.unref?.();
  sudoVault.set(serverId, { buffer, timer });
}

function readSudoPasswordFromMemory(serverId: string): string | null {
  const entry = sudoVault.get(serverId);
  if (!entry) return null;
  return entry.buffer.toString('utf8');
}

export function clearSudoPasswordFromMemory(serverId: string): void {
  const entry = sudoVault.get(serverId);
  if (!entry) return;
  clearTimeout(entry.timer);
  entry.buffer.fill(0);
  sudoVault.delete(serverId);
}

export function subscribeOnboarding(serverId: string, listener: (session: OnboardingSession) => void): () => void {
  const eventName = `onboard:${serverId}`;
  onboardingBus.on(eventName, listener);
  const current = activeSessions.get(serverId);
  if (current) listener(structuredClone(current));
  return () => onboardingBus.off(eventName, listener);
}

export function getOnboardingSession(serverId: string): OnboardingSession | null {
  const session = activeSessions.get(serverId);
  return session ? structuredClone(session) : null;
}

export function getConnectionReport(serverId: string): ConnectionProbeReport | null {
  const report = connectionReports.get(serverId);
  return report ? structuredClone(report) : null;
}

export function getPreflightReport(serverId: string): PreflightReport | null {
  const report = preflightReports.get(serverId);
  return report ? structuredClone(report) : null;
}

function emitSession(session: OnboardingSession): void {
  const cloned = structuredClone(session);
  activeSessions.set(session.serverId, cloned);
  onboardingBus.emit(`onboard:${session.serverId}`, structuredClone(cloned));
}

function parsePhaseFromLine(line: string): OnboardingToolPhase | null {
  const m = /\[phase:(downloading|compiling|installing|verifying)\]/i.exec(line);
  if (!m?.[1]) return null;
  return m[1].toLowerCase() as OnboardingToolPhase;
}

function extractVersion(text: string, regexSource: string): string | null {
  const m = new RegExp(regexSource, 'i').exec(text);
  if (!m?.[1]) return null;
  return m[1].startsWith('v') ? m[1] : `v${m[1]}`;
}

/**
 * Stage A: 8-check SSH connection verification (Reachability, SSH Handshake, TOFU Host Key,
 * Authentication, Shell/UID/Groups, Privileges, 5-RTT Latency, System Info & Outbound HTTPS).
 */
export async function runConnectionProbe(params: {
  workspaceId: string;
  userId: string;
  userEmail: string;
  serverId: string;
  transport: ExecutionTransport;
  acceptNewHostKey?: boolean;
  ephemeralSecrets?: StoredServerSecrets;
}): Promise<ConnectionProbeReport> {
  const { workspaceId, userId, userEmail, serverId, transport, acceptNewHostKey = false, ephemeralSecrets } = params;
  const server = db.getServer(workspaceId, serverId);
  const secrets = ephemeralSecrets ?? db.getServerDecryptedSecrets(workspaceId, serverId);
  if (!server || !secrets) {
    throw new Error(`Server ${serverId} credentials unavailable. Ensure your recovery key is loaded in this browser.`);
  }

  const report = await transport.runConnectionCheck(server, secrets, {
    acceptNewHostKey,
    onProgress: (partial) => {
      connectionReports.set(serverId, structuredClone(partial));
    },
  });

  connectionReports.set(serverId, structuredClone(report));

  if (report.ok) {
    const hasSudo =
      report.privilegeLevel === 'root' ||
      report.privilegeLevel === 'passwordless_sudo' ||
      report.privilegeLevel === 'password_sudo';
    db.updateServerRuntime(workspaceId, serverId, {
      status: server.onboarded ? 'online' : 'needs_attention',
      hostKeyFingerprint: report.hostKeyFingerprint ?? server.hostKeyFingerprint,
      hostKeyTrusted: true,
      osInfo: report.system?.osInfo ?? server.osInfo,
      arch: report.system?.arch ?? server.arch,
      packageManager: report.system?.packageManager ?? server.packageManager,
      hasSudo,
      latencyMs: report.latency?.avgMs ?? server.latencyMs,
      lastSeenAt: new Date().toISOString(),
    });
  } else if (report.hostKeyChanged) {
    db.updateServerRuntime(workspaceId, serverId, { status: 'needs_attention' });
  } else if (!report.requiresHostKeyTrust) {
    db.updateServerRuntime(workspaceId, serverId, { status: 'offline' });
  }

  db.appendAuditLog({
    workspaceId,
    userId,
    userEmail,
    runId: null,
    nodeId: null,
    serverId: server.id,
    serverName: server.name,
    action: 'server.connection_check',
    commandRedacted: report.ok
      ? `connection check passed (${report.privilegeLevel}, ${report.latency?.avgMs ?? 0} ms)`
      : report.requiresHostKeyTrust
        ? `awaiting TOFU confirmation (${report.hostKeyFingerprint ?? 'unknown'})`
        : `connection check failed at ${report.failedCheckId ?? 'unknown'}`,
  });

  return report;
}

/**
 * Stage D: Preflight inventory check (go, git, curl, jq, unzip, uv, python3, disk free >= 3 GB,
 * and every selected tool) returning "Already installed / Will install / Will skip".
 */
export async function runPreflightCheck(params: {
  workspaceId: string;
  serverId: string;
  transport: ExecutionTransport;
  mode: OnboardingMode;
  selectedTools: SelectableToolInfo['id'][];
  upgradeTools?: string[];
  ephemeralSecrets?: StoredServerSecrets;
}): Promise<PreflightReport> {
  const { workspaceId, serverId, transport, mode, selectedTools, upgradeTools = [], ephemeralSecrets } = params;
  const server = db.getServer(workspaceId, serverId);
  const secrets = ephemeralSecrets ?? db.getServerDecryptedSecrets(workspaceId, serverId);
  if (!server || !secrets) {
    throw new Error('Server credentials unavailable.');
  }

  const probeScript = [
    buildPathPrefix(),
    'echo "__RF_PREFLIGHT__"',
    'DISK=$(df -Pm "$HOME" 2>/dev/null | awk \'NR==2 {print $4}\'); echo "DISK_MB=${DISK:-0}"',
    'for c in curl git unzip jq python3 uv; do',
    '  if command -v "$c" >/dev/null 2>&1; then',
    '    V=$("$c" --version 2>&1 | head -n 1 | tr -d "\\r")',
    '    echo "CMD:${c}=${V:-installed}"',
    '  else',
    '    echo "CMD:${c}=missing"',
    '  fi',
    'done',
    'if [ -x /usr/local/go/bin/go ]; then echo "CMD:go=$(/usr/local/go/bin/go version 2>&1)"; elif [ -x "$HOME/.local/go/bin/go" ]; then echo "CMD:go=$("$HOME/.local/go/bin/go" version 2>&1)"; elif command -v go >/dev/null 2>&1; then echo "CMD:go=$(go version 2>&1)"; else echo "CMD:go=missing"; fi',
    'for b in subfinder amass gau nuclei; do',
    '  P=$(command -v "$b" 2>/dev/null || true)',
    '  if [ -n "$P" ]; then',
    '    FLAG="-version"; [ "$b" = "gau" ] && FLAG="--version"',
    '    V=$(NO_COLOR=1 "$P" "$FLAG" </dev/null 2>&1 | head -n 3 | tr "\\n" " ")',
    '    echo "TOOL:${b}=${V}|${P}"',
    '  else',
    '    echo "TOOL:${b}=missing"',
    '  fi',
    'done',
    'HTTPX_P=""; HTTPX_V=""',
    'for C in /usr/local/bin/httpx "$HOME/go/bin/httpx" "$HOME/.local/bin/httpx" $(command -v httpx 2>/dev/null || true); do',
    '  [ -x "$C" ] || continue',
    '  HV=$(NO_COLOR=1 "$C" -version </dev/null 2>&1; NO_COLOR=1 "$C" -h </dev/null 2>&1 | head -n 12)',
    '  if printf "%s" "$HV" | grep -qiE "projectdiscovery|-status-code"; then',
    '    HTTPX_P="$C"; HTTPX_V=$(printf "%s" "$HV" | head -n 4 | tr "\\n" " "); break',
    '  fi',
    'done',
    'if [ -n "$HTTPX_P" ]; then echo "TOOL:httpx=${HTTPX_V}|${HTTPX_P}"; else echo "TOOL:httpx=missing"; fi',
    'for b in dnsrecon theHarvester; do',
    '  P=$(command -v "$b" 2>/dev/null || true)',
    '  if [ -n "$P" ]; then',
    '    FLAG="--version"; [ "$b" = "theHarvester" ] && FLAG="-h"',
    '    V=$(NO_COLOR=1 "$P" "$FLAG" </dev/null 2>&1 | head -n 4 | tr "\\n" " ")',
    '    echo "TOOL:${b}=${V}|${P}"',
    '  else',
    '    echo "TOOL:${b}=missing"',
    '  fi',
    'done',
  ].join('\n');

  const res = await transport.execScript(server, secrets, probeScript, { timeoutMs: 30_000 });
  const cmdMap = new Map<string, string>();
  const toolMap = new Map<string, { raw: string; path: string | null }>();
  let diskFreeMb = 0;

  for (const line of res.stdout.split(/\r?\n/)) {
    if (line.startsWith('DISK_MB=')) {
      diskFreeMb = Number.parseInt(line.slice(8).trim(), 10) || 0;
    } else if (line.startsWith('CMD:')) {
      const rest = line.slice(4);
      const eq = rest.indexOf('=');
      if (eq > 0) cmdMap.set(rest.slice(0, eq), rest.slice(eq + 1).trim());
    } else if (line.startsWith('TOOL:')) {
      const rest = line.slice(5);
      const eq = rest.indexOf('=');
      if (eq > 0) {
        const key = rest.slice(0, eq);
        const val = rest.slice(eq + 1).trim();
        if (val === 'missing') {
          toolMap.set(key, { raw: 'missing', path: null });
        } else {
          const [rawVer, binPath] = val.split('|');
          toolMap.set(key, { raw: rawVer ?? 'installed', path: binPath ?? null });
        }
      }
    }
  }

  const items: PreflightItem[] = [];
  const missingSystemPackages: string[] = [];
  const diskOk = diskFreeMb === 0 ? true : diskFreeMb >= MIN_DISK_FREE_MB;

  items.push({
    id: 'disk_space',
    label: 'Free disk space (≥ 3 GB recommended)',
    category: 'resource',
    installed: diskOk,
    currentVersion: diskFreeMb > 0 ? `${(diskFreeMb / 1024).toFixed(1)} GB free` : 'Unknown',
    action: diskOk ? 'already_installed' : 'warning',
    detail: diskOk ? 'Sufficient space for Go toolchain and nuclei templates.' : 'Low disk space — free up space before installing all tools.',
  });

  for (const prereq of ['curl', 'git', 'unzip', 'jq', 'python3', 'uv'] as const) {
    const raw = cmdMap.get(prereq) ?? 'missing';
    const installed = raw !== 'missing' && raw.length > 0;
    const ver = installed ? extractVersion(raw, '([0-9]+\\.[0-9]+(?:\\.[0-9]+)?)') ?? raw.slice(0, 32) : null;
    if (!installed && prereq !== 'uv' && prereq !== 'python3') {
      missingSystemPackages.push(prereq);
    }
    items.push({
      id: `prereq_${prereq}`,
      label: prereq,
      category: 'prerequisite',
      installed,
      currentVersion: ver,
      action: installed
        ? 'already_installed'
        : prereq === 'uv'
          ? selectedTools.includes('dnsrecon') || selectedTools.includes('theHarvester')
            ? 'will_install'
            : 'will_skip'
          : mode === 'full'
            ? 'will_install'
            : 'warning',
      detail:
        !installed && mode === 'user_only' && prereq !== 'uv' && prereq !== 'python3'
          ? `Ask a server admin to install "${prereq}" if missing.`
          : undefined,
    });
  }

  // Go toolchain
  const rawGo = cmdMap.get('go') ?? 'missing';
  const goInstalled = rawGo !== 'missing' && /go[0-9]+\.[0-9]+/i.test(rawGo);
  const goVer = goInstalled ? extractVersion(rawGo, 'go([0-9]+\\.[0-9]+(?:\\.[0-9]+)?)') : null;
  const wantGo = selectedTools.includes('go');
  const upgradeGo = upgradeTools.includes('go');
  items.push({
    id: 'go',
    label: 'Go toolchain',
    category: 'toolchain',
    installed: goInstalled,
    currentVersion: goVer,
    action: !wantGo
      ? 'will_skip'
      : goInstalled && !upgradeGo
        ? 'already_installed'
        : 'will_install',
    detail: goInstalled && !upgradeGo ? 'Already installed — will skip unless upgrade is selected.' : undefined,
  });

  // Recon tools
  const updatedTools: Record<string, ToolVersionInfo> = { ...server.tools };
  for (const toolMeta of SELECTABLE_TOOLS) {
    if (toolMeta.id === 'go') continue;
    const found = toolMap.get(toolMeta.binary);
    const installed = Boolean(found && found.raw !== 'missing');
    const ver = installed && found ? extractVersion(found.raw, toolMeta.versionRegex) ?? 'installed' : null;
    const selected = selectedTools.includes(toolMeta.id);
    const forceUpgrade = upgradeTools.includes(toolMeta.id);

    const existing = server.tools[toolMeta.binary];
    const resolvedPath = found?.path ?? undefined;
    updatedTools[toolMeta.binary] = {
      installed,
      version: ver,
      checkedAt: new Date().toISOString(),
      path: resolvedPath,
      scope: resolvedPath ? classifyToolInstallScope(resolvedPath) : undefined,
      managedByReconFlow: existing?.managedByReconFlow ?? false,
      installedAt: existing?.installedAt,
    };

    items.push({
      id: toolMeta.id,
      label: toolMeta.label,
      category: 'tool',
      installed,
      currentVersion: ver,
      path: found?.path ?? null,
      action: !selected
        ? 'will_skip'
        : installed && !forceUpgrade
          ? 'already_installed'
          : 'will_install',
    });
  }

  db.updateServerRuntime(workspaceId, serverId, {
    tools: updatedTools,
    lastSeenAt: new Date().toISOString(),
  });

  const report: PreflightReport = {
    serverId,
    checkedAt: new Date().toISOString(),
    mode,
    diskFreeMb,
    diskOk,
    items,
    missingSystemPackages,
  };
  preflightReports.set(serverId, structuredClone(report));
  return report;
}

/**
 * Runtime JIT auto-installer used before a workflow node executes or when clicking Install/Update
 * on a single tool in the Servers panel. Uses the exact Nov 2026 recipes + inline GitHub release fallback
 * (zero `reconflow-fetch-release` references!).
 */
export async function ensureToolInstalled(params: {
  workspaceId: string;
  server: ServerRecord;
  secrets: StoredServerSecrets;
  tool: ToolSpec;
  transport: ExecutionTransport;
  onLog: (level: 'install' | 'cmd' | 'stdout' | 'stderr' | 'ok' | 'err', msg: string) => void;
  forceUpdate?: boolean;
  reinstall?: boolean;
  mode?: OnboardingMode;
  sudoPassword?: string;
  signal?: AbortSignal;
}): Promise<ToolVersionInfo> {
  const { workspaceId, server, secrets, tool, transport, onLog, forceUpdate, reinstall, sudoPassword, signal } = params;
  const effectiveMode: OnboardingMode =
    params.mode ?? (server.hasSudo || server.username === 'root' ? 'full' : 'user_only');
  const useSudo = effectiveMode === 'full' && server.username !== 'root';

  if (!forceUpdate && !reinstall) {
    const check = await transport.checkTool(server, secrets, tool);
    if (check.installed && check.version) {
      const existing = server.tools[tool.binary];
      const info: ToolVersionInfo = {
        installed: true,
        version: check.version,
        checkedAt: new Date().toISOString(),
        path: check.path,
        scope: check.scope ?? classifyToolInstallScope(check.path),
        managedByReconFlow: existing?.managedByReconFlow ?? false,
        installedAt: existing?.installedAt,
      };
      const freshServer = db.getServer(workspaceId, server.id) ?? server;
      db.updateServerRuntime(workspaceId, server.id, {
        tools: { ...freshServer.tools, [tool.binary]: info },
        lastSeenAt: new Date().toISOString(),
      });
      return info;
    }
  }

  const toolId = tool.binary as SelectableToolInfo['id'];
  const plan = buildToolInstallScript(toolId, { mode: effectiveMode, useSudo });
  const nowIso = new Date().toISOString();
  onLog(
    'install',
    `${reinstall ? 'Reinstalling' : forceUpdate ? 'Updating' : 'Installing'} ${tool.binary} into standard ${plan.scope} location (${plan.expectedBinaryPath}) on ${server.name}...`,
  );

  const attempts: Array<{ label: string; script: string }> = [
    { label: 'official install recipe', script: plan.primaryScript },
    ...(plan.fallbackScript ? [{ label: 'GitHub release archive fallback', script: plan.fallbackScript }] : []),
  ];

  const sudoStdin = useSudo && sudoPassword ? `${sudoPassword}\n${sudoPassword}\n${sudoPassword}\n` : undefined;
  const redactSecrets = sudoPassword ? [sudoPassword] : [];

  let lastError = 'All install methods failed.';
  for (const attempt of attempts) {
    onLog('cmd', `$ [${attempt.label}] ${tool.binary}`);
    const res = await transport.execScript(server, secrets, attempt.script, {
      stdinData: sudoStdin,
      redactSecrets,
      timeoutMs: 600_000,
      onStdout: (line) => onLog('stdout', line),
      onStderr: (line) => onLog('stderr', line),
      signal,
    });
    if (res.exitCode === 0) {
      const verify = await transport.execScript(server, secrets, plan.verifyScript, {
        timeoutMs: 30_000,
        redactSecrets,
        onStdout: (line) => onLog('stdout', line),
        onStderr: (line) => onLog('stderr', line),
        signal,
      });
      if (verify.exitCode === 0) {
        const version =
          transport.mode === 'mock'
            ? MOCK_TOOL_VERSIONS[tool.binary] ?? 'v2.0.0'
            : extractVersion(`${verify.stdout}\n${verify.stderr}`, tool.versionRegex) ?? 'installed';
        const resolvedPath = plan.expectedBinaryPath.replace('$HOME', `/home/${server.username}`);
        const info: ToolVersionInfo = {
          installed: true,
          version,
          checkedAt: nowIso,
          installedAt: nowIso,
          path: resolvedPath,
          scope: classifyToolInstallScope(resolvedPath),
          managedByReconFlow: true,
        };
        const freshServer = db.getServer(workspaceId, server.id) ?? server;
        db.updateServerRuntime(workspaceId, server.id, {
          tools: { ...freshServer.tools, [tool.binary]: info },
          status: 'online',
          lastSeenAt: nowIso,
        });
        onLog('ok', `${tool.binary} ${info.version} verified at ${resolvedPath} (${info.scope}) on ${server.name}.`);
        return info;
      }
      lastError = `Verification failed (exit ${verify.exitCode}): ${verify.stderr || verify.stdout}`;
      onLog('stderr', lastError);
    } else {
      lastError = `${attempt.label} exited with code ${res.exitCode}: ${res.stderr.split('\n').slice(-3).join(' ')}`;
      onLog('stderr', lastError);
    }
  }

  throw new Error(
    `Failed to install ${tool.binary} on ${server.name}: ${lastError} Fix hint: open the Server Setup Wizard to inspect Go, uv, PATH, and outbound HTTPS access.`,
  );
}

function buildInstallSteps(params: {
  mode: OnboardingMode;
  selectedTools: SelectableToolInfo['id'][];
  packageManager: string;
  useSudo: boolean;
}): OnboardingStepState[] {
  const { mode, selectedTools, packageManager, useSudo } = params;
  const steps: OnboardingStepState[] = [];
  let idx = 0;

  // Stage E: Prerequisites
  const prereqCmds = buildPrereqInstallCommands({ packageManager, useSudo });
  steps.push({
    id: 'prereqs',
    stage: 'E',
    index: idx++,
    title: mode === 'full' ? 'Install system prerequisites' : 'Prepare standard user directories',
    why:
      mode === 'full'
        ? 'Installs curl, git, unzip, jq, build-essential, and CA certificates, plus ReconFlow metadata directories (tools install into /usr/local/bin and /opt).'
        : 'Creates standard user directories (~/go/bin, ~/.local/bin, ~/.local/share) and ReconFlow metadata folders without requiring root privileges.',
    status: 'pending',
    durationMs: null,
    summary: 'Waiting',
    logs: [],
    manualCommand:
      mode === 'full'
        ? prereqCmds.displayCommand.replaceAll("sudo -S -p '' ", 'sudo ')
        : 'mkdir -p "$HOME/reconflow/runs" "$HOME/reconflow/wordlists" "$HOME/reconflow/configs" "$HOME/go/bin" "$HOME/.local/bin" "$HOME/.local/share" && chmod 700 "$HOME/reconflow/configs"',
    canSkip: false,
  });

  // Stage F: Go toolchain
  const needGo =
    selectedTools.includes('go') ||
    selectedTools.some((t) => ['subfinder', 'amass', 'gau', 'nuclei', 'httpx'].includes(t));
  if (needGo) {
    steps.push({
      id: 'go',
      stage: 'F',
      index: idx++,
      title: 'Install Go toolchain (official go.dev tarball)',
      why:
        mode === 'full'
          ? 'Downloads the latest stable Go release into /usr/local/go, verifies SHA-256, and registers /etc/profile.d/go.sh.'
          : 'Downloads the latest stable Go release into ~/.local/go, verifies SHA-256, and adds ~/.local/go/bin, ~/go/bin, and ~/.local/bin to ~/.profile and ~/.bashrc.',
      toolId: 'go',
      dependsOn: ['prereqs'],
      status: 'pending',
      durationMs: null,
      summary: 'Waiting',
      logs: [],
      manualCommand: buildGoInstallScript({ mode, useSudo: mode === 'full' }).replaceAll("sudo -S -p '' ", 'sudo '),
      canSkip: false,
    });
  }

  // Stage G: Individual recon tools
  for (const toolId of selectedTools) {
    if (toolId === 'go') continue;
    const meta = SELECTABLE_TOOLS.find((t) => t.id === toolId);
    if (!meta) continue;
    const plan = buildToolInstallScript(toolId, { mode, useSudo });
    const deps = meta.category === 'go_tool' ? ['prereqs', 'go'] : ['prereqs'];
    steps.push({
      id: `tool_${toolId}`,
      stage: 'G',
      index: idx++,
      title: `Install ${meta.label} (${plan.scope})`,
      why: `${meta.purpose} Installed to ${plan.expectedBinaryPath}.`,
      toolId,
      dependsOn: deps,
      status: 'pending',
      phase: 'idle',
      durationMs: null,
      summary: 'Waiting',
      logs: [],
      manualCommand: `${plan.primaryScript.replaceAll("sudo -S -p '' ", 'sudo ')}\n${plan.verifyScript}`,
      canSkip: true,
    });
  }

  // Stage H: Verify & save manifest
  steps.push({
    id: 'verify_manifest',
    stage: 'H',
    index: idx++,
    title: 'Verify versions & write ~/reconflow/manifest.json',
    why: 'Runs every tool version check in a fresh non-interactive SSH session and records the health report.',
    dependsOn: ['prereqs'],
    status: 'pending',
    durationMs: null,
    summary: 'Waiting',
    logs: [],
    canSkip: false,
  });

  return steps;
}

/**
 * Verifies a user-supplied sudo password using `sudo -S -p '' -v` over SSH stdin (never CLI args/env),
 * enforces a 3-attempt limit, detects "not in the sudoers file", and resumes onboarding when verified.
 */
export async function submitOnboardingSudoPassword(params: {
  workspaceId: string;
  serverId: string;
  sudoPassword: string;
}): Promise<{
  ok: boolean;
  status: 'verified' | 'rejected' | 'not_in_sudoers';
  attemptsUsed: number;
  maxAttempts: number;
  message: string;
  session: OnboardingSession;
}> {
  const { workspaceId, serverId, sudoPassword } = params;
  const session = activeSessions.get(serverId);
  const ctx = pendingRunContexts.get(serverId);
  const server = db.getServer(workspaceId, serverId);
  if (!session || !ctx || !server) {
    throw new Error('No active onboarding session waiting for sudo verification.');
  }
  const secrets = ctx.ephemeralSecrets ?? db.getServerDecryptedSecrets(workspaceId, serverId);
  if (!secrets) {
    throw new Error('Server SSH credentials unavailable.');
  }

  const maxAttempts = session.sudoPrompt?.maxAttempts ?? 3;
  const attemptsUsed = (session.sudoPrompt?.attemptsUsed ?? 0) + 1;
  if (attemptsUsed > maxAttempts) {
    clearSudoPasswordFromMemory(serverId);
    const msg = 'Maximum sudo password attempts (3) reached. Switch to User-only setup or check your sudo password.';
    session.sudoPrompt = {
      required: true,
      status: 'rejected',
      attemptsUsed: maxAttempts,
      maxAttempts,
      message: msg,
      canOfferSshPassword: server.authType === 'password',
    };
    session.status = 'failed';
    session.completedAt = new Date().toISOString();
    emitSession(session);
    return { ok: false, status: 'rejected', attemptsUsed: maxAttempts, maxAttempts, message: msg, session };
  }

  session.sudoPrompt = {
    required: true,
    status: 'verifying',
    attemptsUsed: attemptsUsed - 1,
    maxAttempts,
    message: 'Verifying sudo privileges with sudo -S -p \'\' -v...',
    canOfferSshPassword: server.authType === 'password',
  };
  emitSession(session);

  const checkRes = await ctx.transport.execScript(
    server,
    secrets,
    "sudo -S -p '' -v",
    {
      stdinData: `${sudoPassword}\n`,
      timeoutMs: 15_000,
      redactSecrets: [sudoPassword],
    },
  );

  const combined = `${checkRes.stdout}\n${checkRes.stderr}`.toLowerCase();
  if (
    combined.includes('not in the sudoers file') ||
    combined.includes('may not run sudo') ||
    combined.includes('not allowed to execute')
  ) {
    clearSudoPasswordFromMemory(serverId);
    const msg = `User "${server.username}" is not in the sudoers file. Switch to User-only setup (no root required).`;
    session.privilegeLevel = 'no_sudo';
    session.sudoPrompt = {
      required: false,
      status: 'not_in_sudoers',
      attemptsUsed,
      maxAttempts,
      message: msg,
      canOfferSshPassword: false,
    };
    emitSession(session);
    return { ok: false, status: 'not_in_sudoers', attemptsUsed, maxAttempts, message: msg, session };
  }

  if (checkRes.exitCode !== 0) {
    clearSudoPasswordFromMemory(serverId);
    const remaining = maxAttempts - attemptsUsed;
    const msg =
      remaining > 0
        ? `Incorrect sudo password (${remaining} ${remaining === 1 ? 'try' : 'tries'} remaining).`
        : 'Incorrect sudo password — stopped after 3 attempts without hanging. Verify your password or switch to User-only setup.';
    session.sudoPrompt = {
      required: true,
      status: 'rejected',
      attemptsUsed,
      maxAttempts,
      message: msg,
      canOfferSshPassword: server.authType === 'password',
    };
    if (remaining <= 0) {
      session.status = 'failed';
      session.completedAt = new Date().toISOString();
    }
    emitSession(session);
    return { ok: false, status: 'rejected', attemptsUsed, maxAttempts, message: msg, session };
  }

  // Verified! Store in zeroable memory buffer only for this session and resume execution.
  storeSudoPasswordInMemory(serverId, sudoPassword);
  session.sudoPrompt = {
    required: true,
    status: 'verified',
    attemptsUsed,
    maxAttempts,
    message: 'Sudo access verified for this setup session.',
    canOfferSshPassword: server.authType === 'password',
  };
  session.status = 'running';
  session.activeStage = 'D';
  emitSession(session);

  void executeOnboardingPipeline(ctx, session, 0);
  return {
    ok: true,
    status: 'verified',
    attemptsUsed,
    maxAttempts,
    message: 'Sudo access verified.',
    session,
  };
}

/**
 * Skips a failed optional tool step and resumes execution from the next step.
 */
export async function skipFailedOnboardingStep(params: {
  workspaceId: string;
  serverId: string;
  stepId: string;
}): Promise<OnboardingSession> {
  const { serverId, stepId } = params;
  const session = activeSessions.get(serverId);
  const ctx = pendingRunContexts.get(serverId);
  if (!session || !ctx) {
    throw new Error('No active onboarding session found.');
  }
  const idx = session.steps.findIndex((s) => s.id === stepId);
  if (idx < 0) {
    throw new Error(`Step "${stepId}" not found.`);
  }
  const targetStep = session.steps[idx]!;
  if (!targetStep.canSkip) {
    throw new Error(`Step "${targetStep.title}" is required and cannot be skipped.`);
  }
  ctx.skippedStepIds.add(stepId);
  targetStep.status = 'skipped';
  targetStep.phase = 'skipped';
  targetStep.summary = 'Skipped by user';
  targetStep.reason = undefined;
  targetStep.fixHint = undefined;

  // Unblock subsequent steps that were only blocked or pending after this step
  for (let i = idx + 1; i < session.steps.length; i++) {
    const s = session.steps[i]!;
    if (s.status === 'blocked' || s.status === 'failed') {
      s.status = 'pending';
      s.summary = 'Waiting';
      s.reason = undefined;
      s.fixHint = undefined;
    }
  }
  session.status = 'running';
  session.completedAt = null;
  emitSession(session);

  void executeOnboardingPipeline(ctx, session, idx + 1);
  return session;
}

/**
 * Starts or resumes the guided onboarding installation pipeline (Stages C -> D -> E -> F -> G -> H).
 */
export async function runServerOnboarding(params: {
  workspaceId: string;
  userId: string;
  userEmail: string;
  serverId: string;
  transport: ExecutionTransport;
  acceptNewHostKey?: boolean;
  mode?: OnboardingMode;
  selectedTools?: SelectableToolInfo['id'][];
  upgradeTools?: string[];
  sudoPassword?: string;
  fromStepIndex?: number;
  ephemeralSecrets?: StoredServerSecrets;
}): Promise<OnboardingSession> {
  const {
    workspaceId,
    userId,
    userEmail,
    serverId,
    transport,
    acceptNewHostKey = true,
    upgradeTools = [],
    sudoPassword,
    fromStepIndex = 0,
    ephemeralSecrets,
  } = params;

  const server = db.getServer(workspaceId, serverId);
  const secrets = ephemeralSecrets ?? db.getServerDecryptedSecrets(workspaceId, serverId);
  if (!server || !secrets) {
    throw new Error(`Server ${serverId} credentials unavailable. Decrypt in browser with your recovery key and retry.`);
  }

  // Ensure we have a valid Stage A connection probe report
  let connReport = connectionReports.get(serverId) ?? null;
  if (!connReport || !connReport.ok) {
    connReport = await runConnectionProbe({
      workspaceId,
      userId,
      userEmail,
      serverId,
      transport,
      acceptNewHostKey,
      ephemeralSecrets,
    });
  }

  const privilegeLevel: PrivilegeLevel = connReport.privilegeLevel ?? 'unknown';
  const requestedMode: OnboardingMode =
    params.mode ?? (privilegeLevel === 'no_sudo' ? 'user_only' : 'full');
  const effectiveMode: OnboardingMode =
    privilegeLevel === 'no_sudo' ? 'user_only' : requestedMode;

  const selectedTools: SelectableToolInfo['id'][] =
    params.selectedTools && params.selectedTools.length > 0
      ? params.selectedTools
      : [...DEFAULT_SELECTED_TOOL_IDS];

  const existing = activeSessions.get(serverId);
  const packageManager = connReport.system?.packageManager ?? server.packageManager ?? 'apt-get';
  const useSudo = effectiveMode === 'full' && privilegeLevel !== 'root';

  const steps =
    fromStepIndex > 0 && existing && existing.mode === effectiveMode
      ? existing.steps.map((s, idx) =>
          idx >= fromStepIndex
            ? {
                ...s,
                status: 'pending' as const,
                phase: 'idle' as const,
                durationMs: null,
                summary: 'Waiting',
                logs: [],
                stderrTail: undefined,
                reason: undefined,
                fixHint: undefined,
                exitCode: null,
                verified: undefined,
              }
            : s,
        )
      : buildInstallSteps({ mode: effectiveMode, selectedTools, packageManager, useSudo });

  const session: OnboardingSession = {
    serverId,
    mode: effectiveMode,
    selectedTools,
    status: 'running',
    activeStage: 'C',
    startedAt: new Date().toISOString(),
    completedAt: null,
    privilegeLevel,
    connectionReport: connReport,
    preflightReport: preflightReports.get(serverId) ?? null,
    manifest: null,
    steps,
  };

  const ctx: PendingRunContext = {
    workspaceId,
    userId,
    userEmail,
    serverId,
    transport,
    mode: effectiveMode,
    selectedTools,
    upgradeTools,
    ephemeralSecrets,
    skippedStepIds: new Set<string>(),
  };
  pendingRunContexts.set(serverId, ctx);

  db.updateServerRuntime(workspaceId, serverId, { status: 'onboarding' });
  db.appendAuditLog({
    workspaceId,
    userId,
    userEmail,
    runId: null,
    nodeId: null,
    serverId: server.id,
    serverName: server.name,
    action: 'server.onboarding.start',
    commandRedacted: `guided onboarding (${effectiveMode}, ${privilegeLevel}) tools=${selectedTools.join(',')}`,
  });

  // Stage C: Handle root / sudo privileges
  if (effectiveMode === 'full' && privilegeLevel === 'password_sudo') {
    if (sudoPassword) {
      session.sudoPrompt = {
        required: true,
        status: 'verifying',
        attemptsUsed: 0,
        maxAttempts: 3,
        canOfferSshPassword: server.authType === 'password',
      };
      emitSession(session);
      const verified = await submitOnboardingSudoPassword({ workspaceId, serverId, sudoPassword });
      return verified.session;
    }

    if (!readSudoPasswordFromMemory(serverId)) {
      session.status = 'waiting_sudo';
      session.activeStage = 'C';
      session.sudoPrompt = {
        required: true,
        status: 'awaiting_password',
        attemptsUsed: 0,
        maxAttempts: 3,
        message: 'Installing system packages and Go into /usr/local needs administrator rights. This is a one-time setup step.',
        canOfferSshPassword: server.authType === 'password',
      };
      emitSession(session);
      return session;
    }
  } else {
    session.sudoPrompt = {
      required: false,
      status: 'verified',
      attemptsUsed: 0,
      maxAttempts: 3,
      message:
        privilegeLevel === 'root'
          ? 'Connected as root — no sudo password needed.'
          : privilegeLevel === 'passwordless_sudo'
            ? 'Passwordless sudo detected — no password prompt needed.'
            : 'User-only setup selected — installing everything in your home directory without root.',
      canOfferSshPassword: false,
    };
  }

  emitSession(session);
  return executeOnboardingPipeline(ctx, session, fromStepIndex);
}

async function executeOnboardingPipeline(
  ctx: PendingRunContext,
  session: OnboardingSession,
  fromStepIndex: number,
): Promise<OnboardingSession> {
  const { workspaceId, serverId, transport, mode, selectedTools, upgradeTools, ephemeralSecrets } = ctx;
  const server = db.getServer(workspaceId, serverId);
  const secrets = ephemeralSecrets ?? db.getServerDecryptedSecrets(workspaceId, serverId);
  if (!server || !secrets) {
    clearSudoPasswordFromMemory(serverId);
    session.status = 'failed';
    session.completedAt = new Date().toISOString();
    emitSession(session);
    return session;
  }

  const sudoPassword = readSudoPasswordFromMemory(serverId);
  const secretsToScrub = [
    ...(sudoPassword ? [sudoPassword] : []),
    ...(secrets.secret && server.authType === 'password' ? [secrets.secret] : []),
    ...(secrets.passphrase ? [secrets.passphrase] : []),
  ];
  const useSudo = mode === 'full' && session.privilegeLevel !== 'root';
  const packageManager = session.connectionReport?.system?.packageManager ?? server.packageManager ?? 'apt-get';

  try {
    // Stage D: Preflight check before executing install steps
    session.activeStage = 'D';
    emitSession(session);
    const preflight = await runPreflightCheck({
      workspaceId,
      serverId,
      transport,
      mode,
      selectedTools,
      upgradeTools,
      ephemeralSecrets,
    });
    session.preflightReport = preflight;
    emitSession(session);

    const installedMethods: Record<string, string> = {};
    const verifiedTools: Record<string, ToolVersionInfo> = { ...server.tools };
    let detectedGoVersion: string | null =
      preflight.items.find((i) => i.id === 'go')?.currentVersion ?? null;

    let hardFailure = false;

    for (let i = fromStepIndex; i < session.steps.length; i++) {
      const step = session.steps[i]!;
      if (step.status === 'skipped' || step.status === 'done' || step.status === 'blocked') {
        continue;
      }

      session.activeStage = step.stage;
      step.status = 'running';
      step.startedAt = new Date().toISOString();
      step.summary = 'Running...';
      step.logs = [];
      step.stderrTail = undefined;
      step.reason = undefined;
      step.fixHint = undefined;
      emitSession(session);

      const t0 = Date.now();
      const stderrLines: string[] = [];
      const stdoutLines: string[] = [];
      const pushLog = (line: string, isErr = false) => {
        const clean = scrubSensitiveStrings(line, secretsToScrub);
        if (!clean.trim()) return;
        const phase = parsePhaseFromLine(clean);
        if (phase) step.phase = phase;
        if (isErr) stderrLines.push(clean);
        else stdoutLines.push(clean);
        step.logs.push(isErr ? `[stderr] ${clean}` : clean);
        if (
          clean.toLowerCase().includes('waiting for cache lock') ||
          clean.toLowerCase().includes('could not get lock') ||
          clean.toLowerCase().includes('dpkg frontend lock')
        ) {
          step.summary = 'Another package process is running, waiting...';
        }
        emitSession(session);
      };

      let exitCode = 0;
      let verifyPassed = false;
      let verifyFailureReason: string | undefined;

      try {
        // ---- Stage E: Prerequisites & metadata directories (no tool binaries under ~/reconflow) ----
        if (step.id === 'prereqs') {
          const dirScript =
            mode === 'full'
              ? [
                  'set -eu',
                  'mkdir -p "$HOME/reconflow/runs" "$HOME/reconflow/wordlists" "$HOME/reconflow/configs"',
                  'chmod 700 "$HOME/reconflow/configs"',
                ].join('\n')
              : [
                  'set -eu',
                  'mkdir -p "$HOME/reconflow/runs" "$HOME/reconflow/wordlists" "$HOME/reconflow/configs" "$HOME/go/bin" "$HOME/.local/bin" "$HOME/.local/share"',
                  'chmod 700 "$HOME/reconflow/configs"',
                ].join('\n');

          if (mode === 'full') {
            const prereq = buildPrereqInstallCommands({ packageManager, useSudo });
            for (const cmd of prereq.commands) {
              pushLog(`$ ${cmd.replaceAll("sudo -S -p '' ", 'sudo ')}`);
              const r = await transport.execScript(server, secrets, cmd, {
                stdinData: useSudo && sudoPassword ? `${sudoPassword}\n` : undefined,
                timeoutMs: 360_000,
                redactSecrets: secretsToScrub,
                onStdout: (l) => pushLog(l, false),
                onStderr: (l) => pushLog(l, true),
              });
              if (r.exitCode !== 0) {
                exitCode = r.exitCode;
                break;
              }
            }
            if (exitCode === 0) {
              const dirRes = await transport.execScript(server, secrets, dirScript, {
                timeoutMs: 30_000,
                redactSecrets: secretsToScrub,
                onStdout: (l) => pushLog(l, false),
                onStderr: (l) => pushLog(l, true),
              });
              exitCode = dirRes.exitCode;
            }
            if (exitCode === 0) {
              // Verify required binaries exist
              const verifyRes = await transport.execScript(
                server,
                secrets,
                'command -v curl >/dev/null && command -v git >/dev/null && command -v unzip >/dev/null && command -v jq >/dev/null && test -d "$HOME/reconflow/runs"',
                { timeoutMs: 20_000, redactSecrets: secretsToScrub },
              );
              verifyPassed = verifyRes.exitCode === 0;
              if (!verifyPassed) {
                verifyFailureReason = 'One or more base packages (curl, git, unzip, jq) are still missing on PATH after install.';
              } else {
                step.summary = 'Base packages & ReconFlow metadata directory verified';
              }
            }
          } else {
            const dirRes = await transport.execScript(server, secrets, dirScript, {
              timeoutMs: 30_000,
              redactSecrets: secretsToScrub,
              onStdout: (l) => pushLog(l, false),
              onStderr: (l) => pushLog(l, true),
            });
            exitCode = dirRes.exitCode;
            verifyPassed = exitCode === 0;
            step.summary =
              preflight.missingSystemPackages.length > 0
                ? `Standard user directories ready (missing admin packages: ${preflight.missingSystemPackages.join(', ')})`
                : 'Standard user directories (~/go/bin, ~/.local/bin, ~/.local/share) ready';
          }
        }
        // ---- Stage F: Install Go ----
        else if (step.id === 'go') {
          const goPreflight = preflight.items.find((p) => p.id === 'go');
          if (goPreflight?.action === 'already_installed' && !upgradeTools.includes('go')) {
            step.status = 'done';
            step.phase = 'done';
            step.exitCode = 0;
            step.verified = true;
            step.durationMs = Date.now() - t0;
            step.summary = `Already installed (${goPreflight.currentVersion ?? 'Go'}) — skipped reinstall`;
            pushLog(`Go ${goPreflight.currentVersion ?? ''} is already installed; skipping reinstall (idempotent).`);
            emitSession(session);
            continue;
          }

          const goScript = buildGoInstallScript({ mode, useSudo });
          step.phase = 'downloading';
          emitSession(session);

          const goRes = await transport.execScript(server, secrets, goScript, {
            stdinData: useSudo && sudoPassword ? `${sudoPassword}\n${sudoPassword}\n${sudoPassword}\n${sudoPassword}\n` : undefined,
            timeoutMs: 300_000,
            redactSecrets: secretsToScrub,
            onStdout: (l) => pushLog(l, false),
            onStderr: (l) => pushLog(l, true),
          });
          exitCode = goRes.exitCode;

          if (exitCode === 0) {
            step.phase = 'verifying';
            emitSession(session);
            const goAbs = mode === 'full' ? '/usr/local/go/bin/go' : '$HOME/.local/go/bin/go';
            const verRes = await transport.execScript(server, secrets, `"${goAbs}" version`, {
              timeoutMs: 20_000,
              redactSecrets: secretsToScrub,
              onStdout: (l) => pushLog(l, false),
              onStderr: (l) => pushLog(l, true),
            });
            const ver = extractVersion(verRes.stdout, 'go([0-9]+\\.[0-9]+(?:\\.[0-9]+)?)');
            verifyPassed = verRes.exitCode === 0 && Boolean(ver);
            if (verifyPassed) {
              detectedGoVersion = ver;
              step.summary = `Go ${ver} verified at ${goAbs}`;
            } else {
              verifyFailureReason = `Expected "${goAbs} version" to return a valid Go version, got: ${verRes.stderr || verRes.stdout}`;
            }
          }
        }
        // ---- Stage G: Recon Tools ----
        else if (step.id.startsWith('tool_') && step.toolId) {
          const toolId = step.toolId as SelectableToolInfo['id'];
          const meta = SELECTABLE_TOOLS.find((t) => t.id === toolId)!;
          const pfItem = preflight.items.find((p) => p.id === toolId);

          if (pfItem?.action === 'already_installed' && !upgradeTools.includes(toolId)) {
            step.status = 'done';
            step.phase = 'done';
            step.exitCode = 0;
            step.verified = true;
            step.durationMs = Date.now() - t0;
            const existingPath = pfItem.path ?? undefined;
            const existingScope = classifyToolInstallScope(existingPath);
            step.summary = `Already installed (${pfItem.currentVersion ?? 'installed'}) at ${existingPath ?? 'PATH'} [${existingScope}] — reused`;
            installedMethods[meta.binary] = 'existing';
            verifiedTools[meta.binary] = {
              installed: true,
              version: pfItem.currentVersion ?? 'installed',
              checkedAt: new Date().toISOString(),
              path: existingPath,
              scope: existingScope,
              managedByReconFlow: server.tools[meta.binary]?.managedByReconFlow ?? false,
              installedAt: server.tools[meta.binary]?.installedAt,
            };
            pushLog(`${meta.binary} ${pfItem.currentVersion ?? ''} is already installed at ${existingPath ?? 'PATH'}; reusing without duplicating.`);
            emitSession(session);
            continue;
          }

          const plan = buildToolInstallScript(toolId, { mode, useSudo });
          step.phase = meta.category === 'go_tool' ? 'compiling' : 'downloading';
          step.summary = meta.compileWarning
            ? `Compiling ${meta.binary} into ${plan.expectedBinaryPath} (can take 1–4 min)...`
            : `Installing ${meta.binary} via uv into ${plan.expectedBinaryPath}...`;
          emitSession(session);

          const sudoStdin =
            useSudo && sudoPassword
              ? `${sudoPassword}\n${sudoPassword}\n${sudoPassword}\n${sudoPassword}\n`
              : undefined;

          let methodUsed = meta.category === 'go_tool' ? 'go_install' : 'uv_sync';
          let res = await transport.execScript(server, secrets, plan.primaryScript, {
            stdinData: sudoStdin,
            timeoutMs: 600_000,
            redactSecrets: secretsToScrub,
            onStdout: (l) => pushLog(l, false),
            onStderr: (l) => pushLog(l, true),
          });
          exitCode = res.exitCode;

          if (exitCode !== 0 && plan.fallbackScript) {
            pushLog(`Primary install exited with code ${exitCode}; trying GitHub release archive fallback...`, true);
            step.phase = 'downloading';
            step.summary = `Downloading GitHub release binary for ${meta.binary}...`;
            emitSession(session);
            methodUsed = 'github_release';
            res = await transport.execScript(server, secrets, plan.fallbackScript, {
              stdinData: sudoStdin,
              timeoutMs: 300_000,
              redactSecrets: secretsToScrub,
              onStdout: (l) => pushLog(l, false),
              onStderr: (l) => pushLog(l, true),
            });
            exitCode = res.exitCode;
          }

          if (exitCode === 0) {
            step.phase = 'verifying';
            step.summary = `Verifying ${meta.binary} in a fresh session...`;
            emitSession(session);
            const verRes = await transport.execScript(server, secrets, plan.verifyScript, {
              timeoutMs: 30_000,
              redactSecrets: secretsToScrub,
              onStdout: (l) => pushLog(l, false),
              onStderr: (l) => pushLog(l, true),
            });
            const verOut = `${verRes.stdout}\n${verRes.stderr}`;
            const parsedVer =
              transport.mode === 'mock'
                ? MOCK_TOOL_VERSIONS[meta.binary] ?? 'v2.0.0'
                : extractVersion(verOut, meta.versionRegex) ?? (verRes.exitCode === 0 ? 'installed' : null);

            if (verRes.exitCode === 0 && parsedVer) {
              verifyPassed = true;
              const nowIso = new Date().toISOString();
              const resolvedPath = plan.expectedBinaryPath.replace('$HOME', `/home/${server.username}`);
              installedMethods[meta.binary] = methodUsed;
              verifiedTools[meta.binary] = {
                installed: true,
                version: parsedVer,
                checkedAt: nowIso,
                installedAt: nowIso,
                path: resolvedPath,
                scope: classifyToolInstallScope(resolvedPath),
                managedByReconFlow: true,
              };
              step.summary = `${meta.binary} ${parsedVer} verified at ${resolvedPath} (${plan.scope})`;
            } else {
              verifyPassed = false;
              verifyFailureReason =
                toolId === 'httpx'
                  ? `Verification failed: ${plan.expectedBinaryPath} did not confirm ProjectDiscovery httpx.`
                  : `Verification command for ${meta.binary} exited with code ${verRes.exitCode}.`;
            }
          }
        }
        // ---- Stage H: Fresh non-interactive verification + manifest.json ----
        else if (step.id === 'verify_manifest') {
          step.phase = 'verifying';
          emitSession(session);

          const manifestTools: OnboardingManifest['tools'] = {};
          const nowIso = new Date().toISOString();

          for (const bin of CORE_TOOL_BINARIES) {
            const spec = TOOL_SPECS[bin];
            if (!spec) continue;
            const toolStep = session.steps.find((s) => s.toolId === bin);
            if (toolStep && (toolStep.status === 'skipped' || toolStep.status === 'failed' || toolStep.status === 'blocked')) {
              manifestTools[bin] = {
                installed: false,
                version: null,
                path: null,
                scope: 'legacy',
                managedByReconFlow: false,
                installedAt: nowIso,
                method: toolStep.status,
              };
              continue;
            }
            const checked =
              transport.mode === 'mock'
                ? {
                    installed: Boolean(verifiedTools[bin]?.installed),
                    version: verifiedTools[bin]?.version ?? null,
                    path: verifiedTools[bin]?.path,
                    scope: verifiedTools[bin]?.scope,
                  }
                : await transport.checkTool(server, secrets, spec);

            const method = installedMethods[bin] ?? (checked.installed ? 'verified' : 'not_installed');
            const managedByReconFlow =
              method === 'go_install' || method === 'uv_sync' || method === 'github_release'
                ? true
                : Boolean(verifiedTools[bin]?.managedByReconFlow);
            const scope = checked.scope ?? classifyToolInstallScope(checked.path);

            const info: ToolVersionInfo = {
              installed: checked.installed,
              version: checked.version,
              checkedAt: nowIso,
              installedAt: verifiedTools[bin]?.installedAt ?? (checked.installed ? nowIso : undefined),
              path: checked.path,
              scope: checked.installed ? scope : undefined,
              managedByReconFlow,
            };
            verifiedTools[bin] = info;
            manifestTools[bin] = {
              installed: checked.installed,
              version: checked.version,
              path: checked.path ?? null,
              scope,
              managedByReconFlow,
              installedAt: info.installedAt ?? nowIso,
              method,
            };
            pushLog(
              `${bin.padEnd(14)} ${checked.installed ? `${checked.version ?? 'installed'} (${checked.path ?? 'PATH'} · ${scope})` : 'not installed'}`,
            );
          }

          if (mode === 'user_only') {
            pushLog(
              'Note (User-only mode): ~/.local/go/bin, ~/go/bin, and ~/.local/bin were added to ~/.profile and ~/.bashrc. Open a new login shell to run tools manually by bare name; ReconFlow sets PATH automatically.',
            );
          }

          const manifest: OnboardingManifest = {
            schemaVersion: 3,
            serverName: server.name,
            host: server.host,
            username: server.username,
            mode,
            os: session.connectionReport?.system?.osInfo ?? server.osInfo ?? 'Linux',
            arch: session.connectionReport?.system?.arch ?? server.arch ?? 'x86_64',
            goVersion: detectedGoVersion,
            onboardedAt: nowIso,
            tools: manifestTools,
          };

          const manifestB64 = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8').toString('base64');
          const writeRes = await transport.execScript(
            server,
            secrets,
            `set -eu; mkdir -p "$HOME/reconflow"; printf '%s' '${manifestB64}' | base64 -d > "$HOME/reconflow/manifest.json"; test -s "$HOME/reconflow/manifest.json"`,
            { timeoutMs: 20_000, redactSecrets: secretsToScrub },
          );
          exitCode = writeRes.exitCode;
          verifyPassed = exitCode === 0;
          if (verifyPassed) {
            session.manifest = manifest;
            step.summary = 'Health report verified & saved to ~/reconflow/manifest.json';
            db.updateServerRuntime(workspaceId, serverId, {
              status: 'online',
              onboarded: true,
              tools: verifiedTools,
              lastSeenAt: nowIso,
            });
          } else {
            verifyFailureReason = 'Could not write ~/reconflow/manifest.json on the server.';
          }
        }
      } catch (err) {
        exitCode = exitCode || 1;
        verifyPassed = false;
        pushLog(err instanceof Error ? err.message : String(err), true);
      }

      // Strict Section 2 Step Status Rules evaluation
      const evaluation = evaluateStepOutcome({
        exitCode,
        verifyPassed,
        verifyFailureReason,
        stderrLines,
        stdoutLines,
        stepTitle: step.title,
      });

      step.exitCode = exitCode;
      step.verified = verifyPassed;
      step.durationMs = Date.now() - t0;

      if (evaluation.status === 'done') {
        step.status = 'done';
        step.phase = 'done';
        emitSession(session);
      } else {
        step.status = 'failed';
        step.phase = 'failed';
        step.summary = 'Failed';
        step.stderrTail = evaluation.stderrTail;
        step.reason = evaluation.reason;
        step.fixHint = evaluation.fixHint;
        session.steps = propagateBlockedSteps(session.steps);
        hardFailure = true;
        session.status = 'failed';
        session.completedAt = new Date().toISOString();
        emitSession(session);
        db.updateServerRuntime(workspaceId, serverId, {
          status: 'needs_attention',
          tools: verifiedTools,
          lastSeenAt: new Date().toISOString(),
        });
        break;
      }
    }

    if (!hardFailure) {
      session.status = 'done';
      session.activeStage = 'H';
      session.completedAt = new Date().toISOString();
      emitSession(session);
    }
    return session;
  } finally {
    // Always zero the sudo password buffer as soon as the pipeline completes or stops
    if (session.status !== 'waiting_sudo') {
      clearSudoPasswordFromMemory(serverId);
    }
  }
}

export function generateManualSetupScript(params: {
  workspaceId: string;
  serverId: string;
  mode?: OnboardingMode;
  selectedTools?: SelectableToolInfo['id'][];
}): string {
  const server = db.getServer(params.workspaceId, params.serverId);
  const session = activeSessions.get(params.serverId);
  const conn = connectionReports.get(params.serverId);
  return buildFullManualSetupScript({
    mode: params.mode ?? session?.mode ?? (conn?.privilegeLevel === 'no_sudo' ? 'user_only' : 'full'),
    packageManager: conn?.system?.packageManager ?? server?.packageManager ?? 'apt-get',
    selectedTools:
      params.selectedTools ??
      ((session?.selectedTools as SelectableToolInfo['id'][] | undefined) ?? DEFAULT_SELECTED_TOOL_IDS),
  });
}

export async function checkAllServerTools(params: {
  workspaceId: string;
  serverId: string;
  transport: ExecutionTransport;
  ephemeralSecrets?: StoredServerSecrets;
}): Promise<ServerRecord> {
  const server = db.getServer(params.workspaceId, params.serverId);
  const secrets = params.ephemeralSecrets ?? db.getServerDecryptedSecrets(params.workspaceId, params.serverId);
  if (!server || !secrets) {
    throw new Error('Server credentials unavailable. Ensure your recovery key is loaded in this browser.');
  }

  const updatedTools: Record<string, ToolVersionInfo> = { ...server.tools };
  for (const bin of CORE_TOOL_BINARIES) {
    const spec = TOOL_SPECS[bin];
    if (!spec) continue;
    const prev = server.tools[bin];
    const res = await params.transport.checkTool(server, secrets, spec);
    updatedTools[bin] = {
      installed: res.installed,
      version: res.version,
      checkedAt: new Date().toISOString(),
      path: res.path,
      scope: res.installed ? (res.scope ?? classifyToolInstallScope(res.path)) : undefined,
      managedByReconFlow: prev?.managedByReconFlow ?? false,
      installedAt: prev?.installedAt,
    };
  }
  const updated = db.updateServerRuntime(params.workspaceId, params.serverId, {
    tools: updatedTools,
    lastSeenAt: new Date().toISOString(),
  });
  return updated!;
}

/**
 * Manifest-gated tool uninstaller for SSH servers.
 * Refuses to delete unmanaged/pre-existing tools unless the user explicitly passed confirmUnmanaged=true.
 */
export async function uninstallServerTool(params: {
  workspaceId: string;
  userId: string;
  userEmail: string;
  serverId: string;
  binary: SelectableToolInfo['id'];
  transport: ExecutionTransport;
  confirmUnmanaged?: boolean;
  sudoPassword?: string;
  ephemeralSecrets?: StoredServerSecrets;
}): Promise<{ server: ServerRecord; logs: string[] }> {
  const { workspaceId, userId, userEmail, serverId, binary, transport, confirmUnmanaged = false, sudoPassword, ephemeralSecrets } = params;
  if (binary === 'go') {
    throw new Error('Uninstalling the Go toolchain is not supported from the tool list.');
  }
  const server = db.getServer(workspaceId, serverId);
  const secrets = ephemeralSecrets ?? db.getServerDecryptedSecrets(workspaceId, serverId);
  if (!server || !secrets) {
    throw new Error('Server credentials unavailable.');
  }
  const existing = server.tools[binary];
  const safety = evaluateToolUninstallSafety(binary, existing);
  if (safety.requiresUnmanagedConfirmation && !confirmUnmanaged) {
    throw new Error(safety.warningMessage || `${binary} was not installed by ReconFlow; explicit confirmation is required before removing it.`);
  }

  const scope = existing?.scope ?? classifyToolInstallScope(existing?.path);
  const useSudo = scope === 'system' && server.username !== 'root';
  const script = buildToolUninstallScript({
    toolId: binary as Exclude<SelectableToolInfo['id'], 'go'>,
    installedPath: existing?.path ?? null,
    useSudo,
  });
  const logs: string[] = [];

  const res = await transport.execScript(server, secrets, script, {
    stdinData: useSudo && sudoPassword ? `${sudoPassword}\n` : undefined,
    redactSecrets: sudoPassword ? [sudoPassword] : [],
    timeoutMs: 60_000,
    onStdout: (l) => logs.push(l),
    onStderr: (l) => logs.push(`[stderr] ${l}`),
  });
  if (res.exitCode !== 0) {
    throw new Error(`Failed to uninstall ${binary} on ${server.name}: ${res.stderr || res.stdout || `exit ${res.exitCode}`}`);
  }

  const nowIso = new Date().toISOString();
  const updatedTools: Record<string, ToolVersionInfo> = {
    ...server.tools,
    [binary]: {
      installed: false,
      version: null,
      checkedAt: nowIso,
      managedByReconFlow: false,
    },
  };
  const updated = db.updateServerRuntime(workspaceId, serverId, {
    tools: updatedTools,
    lastSeenAt: nowIso,
  });

  db.appendAuditLog({
    workspaceId,
    userId,
    userEmail,
    runId: null,
    nodeId: null,
    serverId: server.id,
    serverName: server.name,
    action: 'server.tool.uninstall',
    commandRedacted: `uninstall ${binary} (scope=${scope}, confirmUnmanaged=${confirmUnmanaged})`,
  });

  return { server: updated ?? server, logs };
}

/**
 * Repair Install (A5): moves any tools currently living in legacy ReconFlow directories
 * (~/reconflow/bin, ~/reconflow/tools) into standard system/user locations, verifies them,
 * and optionally cleans up legacy copies when cleanupLegacy=true.
 */
export async function repairServerTools(params: {
  workspaceId: string;
  userId: string;
  userEmail: string;
  serverId: string;
  transport: ExecutionTransport;
  cleanupLegacy?: boolean;
  sudoPassword?: string;
  ephemeralSecrets?: StoredServerSecrets;
}): Promise<{ server: ServerRecord; repaired: string[]; cleanedLegacy: boolean; logs: string[] }> {
  const { workspaceId, userId, userEmail, serverId, transport, cleanupLegacy = false, sudoPassword, ephemeralSecrets } = params;
  const server = db.getServer(workspaceId, serverId);
  const secrets = ephemeralSecrets ?? db.getServerDecryptedSecrets(workspaceId, serverId);
  if (!server || !secrets) {
    throw new Error('Server credentials unavailable.');
  }
  const targetMode: OnboardingMode = server.hasSudo || server.username === 'root' ? 'full' : 'user_only';
  const targetScope = targetMode === 'full' ? 'system' : 'user';
  const plan = planRepairInstall(server.tools, targetScope);
  const logs: string[] = [];
  const repaired: string[] = [];

  for (const item of plan.legacyTools) {
    const spec = TOOL_SPECS[item.tool];
    if (!spec) continue;
    await ensureToolInstalled({
      workspaceId,
      server,
      secrets,
      tool: spec,
      transport,
      reinstall: true,
      mode: targetMode,
      sudoPassword,
      onLog: (lvl, msg) => logs.push(`[${item.tool}:${lvl}] ${msg}`),
    });
    repaired.push(item.tool);
  }

  let cleanedLegacy = false;
  if (cleanupLegacy && repaired.length > 0) {
    const rmCmds = repaired.map(
      (bin) =>
        `rm -f "$HOME/reconflow/bin/${bin}"; [ -d "$HOME/reconflow/tools/${bin}" ] && rm -rf "$HOME/reconflow/tools/${bin}" || true`,
    );
    const cleanupRes = await transport.execScript(server, secrets, `set -eu\n${rmCmds.join('\n')}`, {
      timeoutMs: 30_000,
      onStdout: (l) => logs.push(l),
      onStderr: (l) => logs.push(`[stderr] ${l}`),
    });
    cleanedLegacy = cleanupRes.exitCode === 0;
  }

  const refreshed = db.getServer(workspaceId, serverId) ?? server;
  db.appendAuditLog({
    workspaceId,
    userId,
    userEmail,
    runId: null,
    nodeId: null,
    serverId: server.id,
    serverName: server.name,
    action: 'server.tool.repair',
    commandRedacted: `repair legacy tools=[${repaired.join(',')}] targetMode=${targetMode} cleanupLegacy=${cleanedLegacy}`,
  });

  return { server: refreshed, repaired, cleanedLegacy, logs };
}

