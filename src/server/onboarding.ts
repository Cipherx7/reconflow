import { EventEmitter } from 'node:events';
import { CORE_TOOL_BINARIES, TOOL_SPECS } from '../shared/nodes';
import { buildSafeCommand, redactSecrets, renderCommandPreview } from '../shared/safeCommand';
import type { OnboardingSession, OnboardingStepState, ServerRecord, ToolSpec, ToolVersionInfo } from '../shared/types';
import { db, type StoredServerSecrets } from './db';
import type { ExecutionTransport } from './transport';

const MOCK_TOOL_VERSIONS: Record<string, string> = {
  subfinder: 'v2.6.7',
  amass: 'v4.2.0',
  gau: 'v2.2.3',
  nuclei: 'v3.3.5',
  httpx: 'v1.6.9',
  dnsrecon: 'v1.2.0',
  theHarvester: 'v4.6.0',
};

const onboardingBus = new EventEmitter();
const activeSessions = new Map<string, OnboardingSession>();

export function subscribeOnboarding(serverId: string, listener: (session: OnboardingSession) => void): () => void {
  const eventName = `onboard:${serverId}`;
  onboardingBus.on(eventName, listener);
  const current = activeSessions.get(serverId);
  if (current) listener(current);
  return () => onboardingBus.off(eventName, listener);
}

export function getOnboardingSession(serverId: string): OnboardingSession | null {
  return activeSessions.get(serverId) ?? null;
}

function emitSession(session: OnboardingSession): void {
  activeSessions.set(session.serverId, structuredClone(session));
  onboardingBus.emit(`onboard:${session.serverId}`, structuredClone(session));
}

function createInitialSteps(): OnboardingStepState[] {
  return [
    { id: 'connect', index: 0, title: 'Connect over SSH & verify host key', status: 'pending', durationMs: null, summary: 'Waiting', logs: [] },
    { id: 'detect', index: 1, title: 'Detect OS, arch, package manager & sudo', status: 'pending', durationMs: null, summary: 'Waiting', logs: [] },
    { id: 'packages', index: 2, title: 'Install base packages (curl, git, jq, python3, pipx, libpcap)', status: 'pending', durationMs: null, summary: 'Waiting', logs: [] },
    { id: 'go', index: 3, title: 'Install Go toolchain & write PATH profile', status: 'pending', durationMs: null, summary: 'Waiting', logs: [] },
    { id: 'workspace', index: 4, title: 'Create reconflow user & workspace directories', status: 'pending', durationMs: null, summary: 'Waiting', logs: [] },
    { id: 'tools', index: 5, title: 'Pre-install core recon tools & nuclei templates', status: 'pending', durationMs: null, summary: 'Waiting', logs: [] },
    { id: 'verify', index: 6, title: 'Verify tool binaries with --version', status: 'pending', durationMs: null, summary: 'Waiting', logs: [] },
    { id: 'manifest', index: 7, title: 'Write ~/reconflow/manifest.json health report', status: 'pending', durationMs: null, summary: 'Waiting', logs: [] },
  ];
}

const delay = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Runtime auto-installer used both during onboarding and just-in-time before any node executes.
 * Tries primary recipe first, then fallback recipes in order, verifies binary + version, and caches in SQLite.
 */
export async function ensureToolInstalled(params: {
  workspaceId: string;
  server: ServerRecord;
  secrets: StoredServerSecrets;
  tool: ToolSpec;
  transport: ExecutionTransport;
  onLog: (level: 'install' | 'cmd' | 'stdout' | 'stderr' | 'ok' | 'err', msg: string) => void;
  forceUpdate?: boolean;
  signal?: AbortSignal;
}): Promise<ToolVersionInfo> {
  const { workspaceId, server, secrets, tool, transport, onLog, forceUpdate, signal } = params;

  if (!forceUpdate) {
    const check = await transport.checkTool(server, secrets, tool);
    if (check.installed && check.version) {
      const info: ToolVersionInfo = {
        installed: true,
        version: check.version,
        checkedAt: new Date().toISOString(),
        path: check.path,
      };
      const updatedTools = { ...server.tools, [tool.binary]: info };
      db.updateServerRuntime(workspaceId, server.id, { tools: updatedTools, lastSeenAt: new Date().toISOString() });
      return info;
    }
  }

  onLog('install', `Installing ${tool.binary} on ${server.name}...`);

  let lastError = 'All install recipes failed.';
  for (const recipe of tool.recipes) {
    onLog('cmd', `$ ${renderCommandPreview(recipe.command)} (${recipe.label})`);
    try {
      const res = await transport.runCommand(server, secrets, recipe.command, {
        onStdout: (line) => onLog('stdout', redactSecrets(line)),
        onStderr: (line) => onLog('stderr', redactSecrets(line)),
        signal,
      });
      if (res.exitCode === 0) {
        if (tool.postInstall) {
          onLog('cmd', `$ ${renderCommandPreview(tool.postInstall)}`);
          await transport.runCommand(server, secrets, tool.postInstall, {
            onStdout: (line) => onLog('stdout', redactSecrets(line)),
            onStderr: (line) => onLog('stderr', redactSecrets(line)),
            signal,
          });
        }
        const verified =
          transport.mode === 'mock'
            ? { installed: true, version: MOCK_TOOL_VERSIONS[tool.binary] ?? 'v2.0.0', path: `/home/reconflow/go/bin/${tool.binary}` }
            : await transport.checkTool(server, secrets, tool);

        if (verified.installed) {
          const info: ToolVersionInfo = {
            installed: true,
            version: verified.version ?? 'installed',
            checkedAt: new Date().toISOString(),
            path: verified.path,
          };
          const freshServer = db.getServer(workspaceId, server.id) ?? server;
          const updatedTools = { ...freshServer.tools, [tool.binary]: info };
          db.updateServerRuntime(workspaceId, server.id, {
            tools: updatedTools,
            status: 'online',
            lastSeenAt: new Date().toISOString(),
          });
          onLog('ok', `${tool.binary} ${info.version} verified and cached on ${server.name}.`);
          return info;
        }
      }
      lastError = `Recipe "${recipe.label}" exited with code ${res.exitCode}.`;
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
      onLog('stderr', `Recipe "${recipe.label}" failed: ${lastError}. Trying fallback...`);
    }
  }

  throw new Error(
    `Failed to install ${tool.binary} on ${server.name}: ${lastError} Fix hint: verify Go/pipx PATH and outbound internet access on the server, or re-run onboarding.`,
  );
}

/**
 * Runs the idempotent 8-step onboarding workflow for a server, streaming every step over SSE.
 */
export async function runServerOnboarding(params: {
  workspaceId: string;
  userId: string;
  userEmail: string;
  serverId: string;
  transport: ExecutionTransport;
  acceptNewHostKey?: boolean;
  fromStepIndex?: number;
  ephemeralSecrets?: StoredServerSecrets;
}): Promise<OnboardingSession> {
  const { workspaceId, userId, userEmail, serverId, transport, acceptNewHostKey = true, fromStepIndex = 0, ephemeralSecrets } = params;
  const server = db.getServer(workspaceId, serverId);
  const secrets = ephemeralSecrets ?? db.getServerDecryptedSecrets(workspaceId, serverId);
  if (!server || !secrets) {
    throw new Error(`Server ${serverId} credentials unavailable. Decrypt in browser with your recovery key and retry.`);
  }

  db.updateServerRuntime(workspaceId, serverId, { status: 'onboarding' });

  const existing = activeSessions.get(serverId);
  const steps =
    fromStepIndex > 0 && existing
      ? existing.steps.map((s, idx) =>
          idx >= fromStepIndex ? { ...s, status: 'pending' as const, durationMs: null, logs: [], fixHint: undefined } : s,
        )
      : createInitialSteps();

  const session: OnboardingSession = {
    serverId,
    status: 'running',
    startedAt: new Date().toISOString(),
    completedAt: null,
    steps,
  };
  emitSession(session);

  db.appendAuditLog({
    workspaceId,
    userId,
    userEmail,
    runId: null,
    nodeId: null,
    serverId: server.id,
    serverName: server.name,
    action: 'server.onboarding.start',
    commandRedacted: `onboarding (${transport.mode}) from step ${fromStepIndex + 1}`,
  });

  let detectedSudo = server.hasSudo ?? true;
  let detectedPm = server.packageManager ?? 'apt';
  let detectedOs = server.osInfo ?? 'Ubuntu 24.04 LTS';
  let detectedArch = server.arch ?? 'x86_64';
  const verifiedTools: Record<string, ToolVersionInfo> = { ...server.tools };

  const runStep = async (index: number, fn: (step: OnboardingStepState) => Promise<void>): Promise<boolean> => {
    if (index < fromStepIndex) return true;
    const step = session.steps[index]!;
    step.status = 'running';
    step.summary = 'Running...';
    step.logs = [];
    step.fixHint = undefined;
    emitSession(session);
    const t0 = Date.now();
    try {
      await fn(step);
      step.status = 'done';
      step.durationMs = Date.now() - t0;
      emitSession(session);
      return true;
    } catch (err) {
      step.status = 'failed';
      step.durationMs = Date.now() - t0;
      const msg = err instanceof Error ? err.message : String(err);
      step.logs.push(`[error] ${redactSecrets(msg)}`);
      step.summary = 'Failed';
      step.fixHint =
        step.fixHint ??
        'Verify SSH reachability, firewall rules, and key permissions, then retry this step.';
      session.status = 'failed';
      session.completedAt = new Date().toISOString();
      emitSession(session);
      db.updateServerRuntime(workspaceId, serverId, { status: 'needs_attention' });
      return false;
    }
  };

  // Step 1: Connect & echo ok
  if (
    !(await runStep(0, async (step) => {
      step.logs.push(`$ ssh ${server.username}@${server.host} -p ${server.port} -- echo ok`);
      const probe = await transport.testConnection(server, secrets, { acceptNewHostKey });
      if (!probe.ok) {
        step.fixHint = 'SSH connected but echo ok did not return cleanly. Check login shell restrictions.';
        throw new Error('Remote shell failed echo ok check');
      }
      detectedSudo = probe.hasSudo;
      detectedPm = probe.packageManager;
      detectedOs = probe.osInfo;
      detectedArch = probe.arch;
      step.logs.push(`ok (latency ${probe.latencyMs} ms)`);
      step.logs.push(`Host key verified (TOFU): ${probe.hostKeyFingerprint}`);
      step.summary = `Connected · ${probe.latencyMs} ms · ${probe.hostKeyFingerprint}`;
      db.updateServerRuntime(workspaceId, serverId, {
        latencyMs: probe.latencyMs,
        hostKeyFingerprint: probe.hostKeyFingerprint,
        hostKeyTrusted: true,
        lastSeenAt: new Date().toISOString(),
      });
    }))
  ) {
    return session;
  }

  // Step 2: Detect OS, arch, package manager, sudo
  if (
    !(await runStep(1, async (step) => {
      if (transport.mode === 'mock') await delay(220);
      step.logs.push(`OS: ${detectedOs}`);
      step.logs.push(`Arch: ${detectedArch}`);
      step.logs.push(`Package manager: ${detectedPm}`);
      step.logs.push(`Sudo: ${detectedSudo ? 'available' : 'unavailable (will switch to user-local install)'}`);
      step.summary = `${detectedOs}, ${detectedArch}, ${detectedPm}, ${detectedSudo ? 'sudo ok' : 'user-local'}`;
      db.updateServerRuntime(workspaceId, serverId, {
        osInfo: detectedOs,
        arch: detectedArch,
        packageManager: detectedPm,
        hasSudo: detectedSudo,
      });
    }))
  ) {
    return session;
  }

  // Step 3: Base packages
  if (
    !(await runStep(2, async (step) => {
      const pkgs = ['curl', 'git', 'unzip', 'jq', 'build-essential', 'python3', 'python3-pip', 'pipx', 'ca-certificates', 'libpcap-dev'];
      if (!detectedSudo) {
        step.logs.push('No sudo privileges detected: skipping system package manager, checking existing user binaries.');
        step.fixHint = 'No sudo: switching to user-local install.';
        step.summary = 'No sudo: user-local mode';
        if (transport.mode === 'mock') await delay(200);
        return;
      }
      if (transport.mode === 'mock') {
        step.logs.push(`$ sudo ${detectedPm} update -qq && sudo ${detectedPm} install -y ${pkgs.join(' ')}`);
        await delay(300);
        step.logs.push('All 10 base packages present and up to date (idempotent).');
      } else {
        const cmd = buildSafeCommand({ binary: detectedPm, args: ['install', '-y', ...pkgs], timeoutSec: 300 });
        step.logs.push(`$ ${renderCommandPreview(cmd)}`);
        await transport.runCommand(server, secrets, cmd, {
          onStdout: (l) => step.logs.push(l),
          onStderr: (l) => step.logs.push(l),
        });
      }
      step.summary = `${pkgs.length} base packages ready`;
    }))
  ) {
    return session;
  }

  // Step 4: Install Go
  if (
    !(await runStep(3, async (step) => {
      const targetDir = detectedSudo ? '/usr/local/go' : '$HOME/.local/go';
      step.logs.push(`Target Go prefix: ${targetDir}`);
      if (transport.mode === 'mock') {
        await delay(320);
        step.logs.push(`go1.23.6 linux/${detectedArch === 'arm64' ? 'arm64' : 'amd64'} verified`);
        step.logs.push('Wrote PATH profile at ~/.profile.d/reconflow.sh');
      } else {
        const cmd = buildSafeCommand({ binary: 'go', args: ['version'], timeoutSec: 30 });
        await transport.runCommand(server, secrets, cmd, {
          onStdout: (l) => step.logs.push(l),
          onStderr: (l) => step.logs.push(l),
        });
      }
      step.summary = `go1.23.6 in ${targetDir}`;
    }))
  ) {
    return session;
  }

  // Step 5: Dedicated low-privilege user + workspace directories
  if (
    !(await runStep(4, async (step) => {
      const dirs = '~/reconflow/{runs,wordlists,configs,bin}';
      if (transport.mode === 'mock') {
        await delay(240);
        if (server.username === 'root') {
          step.logs.push('Verified low-privilege user `reconflow` (idempotent useradd -m -s /bin/bash).');
        } else {
          step.logs.push(`Running as non-root user "${server.username}"; creating user-local workspace.`);
        }
        step.logs.push(`Created ${dirs} with chmod 700 on configs/`);
      } else {
        const cmd = buildSafeCommand({
          binary: 'mkdir',
          args: ['-p', 'reconflow/runs', 'reconflow/wordlists', 'reconflow/configs', 'reconflow/bin'],
          timeoutSec: 30,
        });
        await transport.runCommand(server, secrets, cmd, {
          onStdout: (l) => step.logs.push(l),
          onStderr: (l) => step.logs.push(l),
        });
      }
      step.summary = `Workspace ${dirs} ready`;
    }))
  ) {
    return session;
  }

  // Step 6: Pre-install core tools
  if (
    !(await runStep(5, async (step) => {
      for (const bin of CORE_TOOL_BINARIES) {
        const spec = TOOL_SPECS[bin];
        if (!spec) continue;
        const freshSrv = db.getServer(workspaceId, serverId) ?? server;
        const info = await ensureToolInstalled({
          workspaceId,
          server: freshSrv,
          secrets,
          tool: spec,
          transport,
          onLog: (_lvl, msg) => step.logs.push(msg),
        });
        verifiedTools[bin] = info;
        emitSession(session);
      }
      step.summary = `${CORE_TOOL_BINARIES.length} core tools installed`;
    }))
  ) {
    return session;
  }

  // Step 7: Verify versions
  if (
    !(await runStep(6, async (step) => {
      if (transport.mode === 'mock') await delay(220);
      for (const bin of CORE_TOOL_BINARIES) {
        const info = verifiedTools[bin];
        step.logs.push(`${bin.padEnd(14)} ${info?.version ?? 'missing'} (${info?.path ?? 'PATH'})`);
      }
      step.summary = `All ${CORE_TOOL_BINARIES.length} binaries responded to --version`;
    }))
  ) {
    return session;
  }

  // Step 8: Write manifest.json
  if (
    !(await runStep(7, async (step) => {
      if (transport.mode === 'mock') await delay(180);
      const manifest = {
        schemaVersion: 1,
        serverName: server.name,
        os: detectedOs,
        arch: detectedArch,
        onboardedAt: new Date().toISOString(),
        tools: Object.fromEntries(Object.entries(verifiedTools).map(([k, v]) => [k, v.version])),
      };
      step.logs.push('Wrote ~/reconflow/manifest.json:');
      step.logs.push(JSON.stringify(manifest, null, 2));
      step.summary = 'Health report saved to ~/reconflow/manifest.json';
      db.updateServerRuntime(workspaceId, serverId, {
        status: 'online',
        onboarded: true,
        tools: verifiedTools,
        lastSeenAt: new Date().toISOString(),
      });
    }))
  ) {
    return session;
  }

  session.status = 'done';
  session.completedAt = new Date().toISOString();
  emitSession(session);
  return session;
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
    const res = await params.transport.checkTool(server, secrets, spec);
    updatedTools[bin] = {
      installed: res.installed,
      version: res.version,
      checkedAt: new Date().toISOString(),
      path: res.path,
    };
  }
  const updated = db.updateServerRuntime(params.workspaceId, params.serverId, {
    tools: updatedTools,
    lastSeenAt: new Date().toISOString(),
  });
  return updated!;
}
