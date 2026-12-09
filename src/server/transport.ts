import crypto from 'node:crypto';
import net from 'node:net';
import { Client as SshClient, type ClientChannel } from 'ssh2';
import {
  buildPathPrefix,
  classifyLatency,
  classifySshAuthError,
  detectPrivilegeLevel,
  detectRestrictedShell,
  formatLatencyShort,
  mapArchitecture,
  OUTBOUND_CHECK_HOSTS,
  scrubSensitiveStrings,
} from '../shared/onboardingLogic';
import { posixQuote, renderSafeShellLine } from '../shared/safeCommand';
import { classifyToolInstallScope, isProjectDiscoveryHttpx } from '../shared/toolInstallPaths';
import type {
  ConnectionCheckItem,
  ConnectionProbeReport,
  OutboundCheckResult,
  PrivilegeLevel,
  SafeCommand,
  ServerRecord,
  ToolInstallScope,
  ToolSpec,
} from '../shared/types';
import type { StoredServerSecrets } from './db';
import {
  buildDetachedLaunchCommand,
  buildDetachedRunnerScript,
  buildDetachedTailCommand,
  parseDetachedTailLine,
} from './detachedScripts';
import { resolveAndPinSshTarget } from './ssrfGuard';

export interface CommandStreamHandlers {
  onStdout: (line: string) => void;
  onStderr: (line: string) => void;
  signal?: AbortSignal;
}

export interface DetachedLaunchInfo {
  remotePid: number;
  remoteLogPath: string;
  remoteDonePath: string;
}

export interface DetachedCommandHandlers extends CommandStreamHandlers {
  runId: string;
  nodeId: string;
  onLaunched?: (info: DetachedLaunchInfo) => void;
}

export interface ReattachHandlers extends CommandStreamHandlers {
  fromLine?: number;
}

export interface CommandExecResult {
  exitCode: number;
  durationMs: number;
  truncated: boolean;
  linesDelivered?: number;
}

export class SshDisconnectError extends Error {
  readonly linesDelivered: number;
  constructor(message: string, linesDelivered = 0) {
    super(message);
    this.name = 'SshDisconnectError';
    this.linesDelivered = linesDelivered;
  }
}

export interface HostProbeResult {
  ok: boolean;
  latencyMs: number;
  hostKeyFingerprint: string;
  osInfo: string;
  arch: string;
  packageManager: string;
  hasSudo: boolean;
}

export interface ToolCheckResult {
  installed: boolean;
  version: string | null;
  path?: string;
  scope?: ToolInstallScope;
}

export interface ScriptExecOptions {
  stdinData?: string;
  timeoutMs?: number;
  onStdout?: (line: string) => void;
  onStderr?: (line: string) => void;
  redactSecrets?: string[];
  signal?: AbortSignal;
  acceptNewHostKey?: boolean;
}

export interface ScriptExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  durationMs: number;
}

export interface ConnectionCheckOptions {
  acceptNewHostKey?: boolean;
  onProgress?: (report: ConnectionProbeReport) => void;
}

export interface ExecutionTransport {
  readonly mode: 'mock' | 'ssh' | 'agent' | 'direct';
  testConnection(
    server: ServerRecord,
    secrets: StoredServerSecrets,
    options?: { acceptNewHostKey?: boolean },
  ): Promise<HostProbeResult>;
  runConnectionCheck(
    server: ServerRecord,
    secrets: StoredServerSecrets,
    options?: ConnectionCheckOptions,
  ): Promise<ConnectionProbeReport>;
  execScript(
    server: ServerRecord,
    secrets: StoredServerSecrets,
    script: string,
    options?: ScriptExecOptions,
  ): Promise<ScriptExecResult>;
  checkTool(
    server: ServerRecord,
    secrets: StoredServerSecrets,
    tool: ToolSpec,
  ): Promise<ToolCheckResult>;
  runCommand(
    server: ServerRecord,
    secrets: StoredServerSecrets,
    cmd: SafeCommand,
    handlers: CommandStreamHandlers,
  ): Promise<CommandExecResult>;
  runDetachedCommand(
    server: ServerRecord,
    secrets: StoredServerSecrets,
    cmd: SafeCommand,
    handlers: DetachedCommandHandlers,
  ): Promise<CommandExecResult>;
  reattachDetachedCommand(
    server: ServerRecord,
    secrets: StoredServerSecrets,
    handle: DetachedLaunchInfo,
    handlers: ReattachHandlers,
  ): Promise<CommandExecResult>;
  stopRemoteProcessGroup(
    server: ServerRecord,
    secrets: StoredServerSecrets,
    remotePid: number,
    options?: { force?: boolean },
  ): Promise<void>;
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('Aborted'));
      return;
    }
    const t = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(t);
        reject(new Error('Aborted'));
      },
      { once: true },
    );
  });

interface MockDetachedJob {
  pid: number;
  logPath: string;
  donePath: string;
  stdoutLines: Array<{ stream: 'stdout' | 'stderr'; text: string }>;
  emittedCount: number;
  finished: boolean;
  exitCode: number;
  aborted: boolean;
  startedAt: number;
  timer?: ReturnType<typeof setInterval>;
}

// Module-level registry so simulated restart / reattach can find detached mock jobs by PID
const mockDetachedJobs = new Map<number, MockDetachedJob>();
let nextMockPid = 41200;

export function clearMockDetachedJobs(): void {
  for (const job of mockDetachedJobs.values()) {
    if (job.timer) clearInterval(job.timer);
  }
  mockDetachedJobs.clear();
}

export function registerMockDetachedJobForTest(opts: {
  pid: number;
  logPath: string;
  donePath: string;
  lines: string[];
  exitCode?: number;
  alreadyFinished?: boolean;
}): void {
  const job: MockDetachedJob = {
    pid: opts.pid,
    logPath: opts.logPath,
    donePath: opts.donePath,
    stdoutLines: opts.lines.map((text) => ({ stream: 'stdout', text })),
    emittedCount: opts.alreadyFinished ? opts.lines.length : Math.min(2, opts.lines.length),
    finished: Boolean(opts.alreadyFinished),
    exitCode: opts.exitCode ?? 0,
    aborted: false,
    startedAt: Date.now(),
  };
  if (!job.finished) {
    job.timer = setInterval(() => {
      if (job.aborted) {
        if (job.timer) clearInterval(job.timer);
        return;
      }
      if (job.emittedCount < job.stdoutLines.length) {
        job.emittedCount++;
      } else {
        job.finished = true;
        if (job.timer) clearInterval(job.timer);
      }
    }, 25);
  }
  mockDetachedJobs.set(opts.pid, job);
}

/**
 * Simulated transport for safe browser/preview execution & automated integration tests.
 * Supports detached job simulation, realistic progress signal lines, and injectable SSH disconnect testing.
 */
export class MockTransport implements ExecutionTransport {
  readonly mode = 'mock' as const;
  private readonly stepDelayMs: number;
  private disconnectOncePending: boolean;
  private readonly failBinary?: string;

  constructor(options?: { fast?: boolean; stepDelayMs?: number; simulateDisconnectOnce?: boolean; failBinary?: string }) {
    this.stepDelayMs = options?.stepDelayMs ?? (options?.fast ? 12 : 160);
    this.disconnectOncePending = Boolean(options?.simulateDisconnectOnce);
    this.failBinary = options?.failBinary;
  }

  async testConnection(server: ServerRecord): Promise<HostProbeResult> {
    await sleep(this.stepDelayMs * 2);
    const hash = crypto.createHash('sha256').update(`${server.host}:${server.port}`).digest('hex');
    return {
      ok: true,
      latencyMs: 24 + (hash.charCodeAt(0) % 45),
      hostKeyFingerprint: server.hostKeyFingerprint ?? `SHA256:${hash.slice(0, 16)}`,
      osInfo: server.osInfo ?? 'Ubuntu 24.04 LTS',
      arch: server.arch ?? 'x86_64',
      packageManager: server.packageManager ?? 'apt-get',
      hasSudo: server.hasSudo ?? server.username === 'root',
    };
  }

  async runConnectionCheck(
    server: ServerRecord,
    _secrets: StoredServerSecrets,
    options?: ConnectionCheckOptions,
  ): Promise<ConnectionProbeReport> {
    const hash = crypto.createHash('sha256').update(`${server.host}:${server.port}`).digest('base64').replace(/=+$/, '');
    const fp = server.hostKeyFingerprint ?? `SHA256:${hash.slice(0, 32)}`;
    const baseChecks: ConnectionCheckItem[] = [
      { id: 'reachability', label: 'Reachability', description: `TCP connect to ${server.host}:${server.port}`, status: 'pending', summary: 'Waiting' },
      { id: 'ssh_handshake', label: 'SSH handshake', description: 'Verify SSH-2.0 banner and key exchange algorithms', status: 'pending', summary: 'Waiting' },
      { id: 'host_key', label: 'Host key trust (TOFU)', description: 'Confirm server fingerprint to prevent MITM', status: 'pending', summary: 'Waiting' },
      { id: 'authentication', label: 'Authentication', description: `Authenticate as ${server.username} via ${server.authType.replace('_', ' ')}`, status: 'pending', summary: 'Waiting' },
      { id: 'shell_access', label: 'Shell access', description: 'Verify non-interactive POSIX shell, UID, and groups', status: 'pending', summary: 'Waiting' },
      { id: 'privileges', label: 'Privileges', description: 'Detect root, passwordless sudo, password sudo, or user-only', status: 'pending', summary: 'Waiting' },
      { id: 'latency', label: 'Latency (5 round trips)', description: 'Measure SSH round-trip latency min / avg / max', status: 'pending', summary: 'Waiting' },
      { id: 'system_info', label: 'System info & egress', description: 'Detect OS, arch, package manager, disk, RAM, and HTTPS reachability', status: 'pending', summary: 'Waiting' },
    ];

    const report: ConnectionProbeReport = {
      serverId: server.id,
      ok: false,
      checkedAt: new Date().toISOString(),
      checks: baseChecks,
      hostKeyFingerprint: fp,
      expectedHostKeyFingerprint: server.hostKeyFingerprint,
      privilegeLevel: 'unknown',
    };

    const emit = () => options?.onProgress?.(structuredClone(report));
    const setCheck = (idx: number, patch: Partial<ConnectionCheckItem>) => {
      report.checks[idx] = { ...report.checks[idx]!, ...patch };
      emit();
    };

    await sleep(this.stepDelayMs);
    setCheck(0, { status: 'passed', summary: `TCP ${server.host}:${server.port} reachable`, durationMs: 18 });
    await sleep(this.stepDelayMs);
    report.sshBanner = 'SSH-2.0-OpenSSH_9.9p1 Ubuntu-3ubuntu3';
    setCheck(1, { status: 'passed', summary: report.sshBanner, durationMs: 22 });

    if (!server.hostKeyTrusted && !options?.acceptNewHostKey) {
      report.requiresHostKeyTrust = true;
      setCheck(2, {
        status: 'waiting_confirm',
        summary: `New host key ${fp} — confirm trust to continue`,
        detail: fp,
      });
      return report;
    }

    setCheck(2, { status: 'passed', summary: `Trusted (${fp})`, detail: fp, durationMs: 8 });
    await sleep(this.stepDelayMs);
    setCheck(3, { status: 'passed', summary: `Logged in as ${server.username}`, durationMs: 31 });

    const uid = server.username === 'root' ? 0 : 1000;
    const priv: PrivilegeLevel =
      server.privilegeLevel && server.privilegeLevel !== 'unknown'
        ? server.privilegeLevel
        : uid === 0
          ? 'root'
          : server.hasSudo === false
            ? 'no_sudo'
            : 'password_sudo';
    const privInfo = detectPrivilegeLevel({
      uid,
      sudoBinaryPresent: priv !== 'no_sudo',
      sudoNonInteractiveExitCode: priv === 'passwordless_sudo' ? 0 : 1,
      sudoNonInteractiveStderr: priv === 'password_sudo' ? 'sudo: a password is required' : 'not in the sudoers file',
      groups: priv === 'no_sudo' ? [server.username] : [server.username, 'sudo'],
    });
    report.username = server.username;
    report.uid = uid;
    report.groups = priv === 'no_sudo' ? [server.username] : [server.username, 'sudo'];
    report.shell = '/bin/bash';
    report.restrictedShell = false;
    setCheck(4, { status: 'passed', summary: `${server.username} (uid=${uid}) · /bin/bash`, durationMs: 19 });

    report.privilegeLevel = privInfo.level;
    setCheck(5, { status: 'passed', summary: privInfo.label, durationMs: 24 });

    const samples = [42, 48, 51, 45, 49];
    const minMs = Math.min(...samples);
    const maxMs = Math.max(...samples);
    const avgMs = Math.round(samples.reduce((a, b) => a + b, 0) / samples.length);
    const lat = classifyLatency(avgMs);
    report.latency = { minMs, avgMs, maxMs, samplesMs: samples, rating: lat.rating, label: lat.label };
    setCheck(6, { status: 'passed', summary: `${minMs} / ${avgMs} / ${maxMs} ms (${lat.label})`, durationMs: avgMs * 5 });

    const osInfo = server.osInfo ?? 'Ubuntu 26.04.1 LTS';
    const arch = server.arch ?? 'x86_64';
    const pm = server.packageManager ?? 'apt-get';
    const outbound: OutboundCheckResult[] = OUTBOUND_CHECK_HOSTS.map((host) => ({ host, ok: true, detail: 'HTTPS 200' }));
    report.system = {
      osInfo,
      arch,
      goArch: mapArchitecture(arch).goArch,
      packageManager: pm,
      diskFreeMb: 24500,
      ramMb: 4096,
      outbound,
    };
    setCheck(7, {
      status: 'passed',
      summary: `${osInfo} ${arch} · ${pm} · 24.5 GB free · 4.0 GB RAM · HTTPS ok`,
      durationMs: 65,
    });

    report.ok = true;
    report.successSummary = `Connected to ${server.username}@${server.host}. Login works, host key trusted, latency ${formatLatencyShort(avgMs)} (${lat.label}), ${osInfo} ${arch}, ${privInfo.label}. Next: install the recon tools.`;
    emit();
    return report;
  }

  async execScript(
    server: ServerRecord,
    _secrets: StoredServerSecrets,
    script: string,
    options?: ScriptExecOptions,
  ): Promise<ScriptExecResult> {
    const started = Date.now();
    const secretsToScrub = options?.redactSecrets ?? [];
    const emitOut = (line: string) => options?.onStdout?.(scrubSensitiveStrings(line, secretsToScrub));
    const emitErr = (line: string) => options?.onStderr?.(scrubSensitiveStrings(line, secretsToScrub));

    await sleep(this.stepDelayMs, options?.signal);

    // Simulate sudo -S -p '' -v verification in mock mode
    if (script.includes("sudo -S -p '' -v")) {
      const provided = (options?.stdinData ?? '').replace(/\r?\n$/, '');
      if (server.privilegeLevel === 'no_sudo') {
        const msg = `${server.username} is not in the sudoers file. This incident will be reported.`;
        emitErr(msg);
        return { exitCode: 1, stdout: '', stderr: msg, durationMs: Date.now() - started };
      }
      if (!provided || provided === 'wrong-password' || provided === 'badpass') {
        const msg = 'Sorry, try again.';
        emitErr(msg);
        return { exitCode: 1, stdout: '', stderr: msg, durationMs: Date.now() - started };
      }
      emitOut('sudo verified');
      return { exitCode: 0, stdout: 'sudo verified', stderr: '', durationMs: Date.now() - started };
    }

    // Simulate preflight probe
    if (script.includes('__RF_PREFLIGHT__')) {
      const lines = [
        '__RF_PREFLIGHT__',
        'DISK_MB=24500',
        'CMD:curl=8.12.0',
        'CMD:git=2.48.1',
        'CMD:unzip=6.00',
        'CMD:jq=1.7.1',
        'CMD:python3=3.13.2',
        'CMD:uv=missing',
        'CMD:go=missing',
      ];
      for (const bin of ['subfinder', 'amass', 'gau', 'nuclei', 'httpx', 'dnsrecon', 'theHarvester']) {
        const t = server.tools[bin];
        const defaultPath =
          server.hasSudo || server.username === 'root'
            ? `/usr/local/bin/${bin}`
            : bin === 'dnsrecon' || bin === 'theHarvester'
              ? `/home/${server.username}/.local/bin/${bin}`
              : `/home/${server.username}/go/bin/${bin}`;
        lines.push(`TOOL:${bin}=${t?.installed ? `${t.version ?? 'installed'}|${t.path ?? defaultPath}` : 'missing'}`);
      }
      const stdout = lines.join('\n');
      return { exitCode: 0, stdout, stderr: '', durationMs: Date.now() - started };
    }

    // Simulate Go install / version check
    if (script.includes('go.dev/dl') || script.includes('/go version')) {
      emitOut('[phase:downloading] Downloading go1.24.2.linux-amd64.tar.gz...');
      await sleep(this.stepDelayMs, options?.signal);
      emitOut('[phase:verifying] SHA-256 verified');
      emitOut('[phase:installing] Extracted Go toolchain');
      const out = 'go version go1.24.2 linux/amd64';
      emitOut(out);
      return { exitCode: 0, stdout: out, stderr: '', durationMs: Date.now() - started };
    }

    // Simulate failing a specific binary if configured in tests
    if (this.failBinary && script.includes(this.failBinary)) {
      const msg = `mock failure installing ${this.failBinary}`;
      emitErr(msg);
      return { exitCode: 1, stdout: '', stderr: msg, durationMs: Date.now() - started };
    }

    // Simulate httpx version check
    if (script.includes('httpx') && script.includes('-version')) {
      const out = '[INF] Current Version: v1.6.10 (ProjectDiscovery)';
      emitOut(out);
      return { exitCode: 0, stdout: out, stderr: '', durationMs: Date.now() - started };
    }

    // Simulate tool version / install output
    if (script.includes('subfinder')) emitOut('subfinder v2.7.0');
    else if (script.includes('amass')) emitOut('amass v5.0.0');
    else if (script.includes('nuclei')) emitOut('nuclei v3.4.1');
    else if (script.includes('gau')) emitOut('gau v2.2.4');
    else if (script.includes('dnsrecon')) emitOut('dnsrecon 1.3.1');
    else if (script.includes('theHarvester')) emitOut('theHarvester 4.7.1');
    else emitOut('ok');

    return { exitCode: 0, stdout: 'ok', stderr: '', durationMs: Date.now() - started };
  }

  async checkTool(server: ServerRecord, _secrets: StoredServerSecrets, tool: ToolSpec): Promise<ToolCheckResult> {
    await sleep(this.stepDelayMs);
    const info = server.tools[tool.binary];
    if (info?.installed && info.version) {
      const defaultPath =
        server.hasSudo || server.username === 'root'
          ? `/usr/local/bin/${tool.binary}`
          : tool.binary === 'dnsrecon' || tool.binary === 'theHarvester'
            ? `/home/${server.username}/.local/bin/${tool.binary}`
            : `/home/${server.username}/go/bin/${tool.binary}`;
      const resolvedPath = info.path ?? defaultPath;
      return {
        installed: true,
        version: info.version,
        path: resolvedPath,
        scope: info.scope ?? classifyToolInstallScope(resolvedPath),
      };
    }
    return { installed: false, version: null };
  }

  async runCommand(
    server: ServerRecord,
    _secrets: StoredServerSecrets,
    cmd: SafeCommand,
    handlers: CommandStreamHandlers,
  ): Promise<CommandExecResult> {
    const started = Date.now();
    const signal = handlers.signal;
    const domain = this.extractPrimaryDomain(cmd);

    if (cmd.binary === 'go' || cmd.binary === 'uv') {
      handlers.onStdout(`[mock-ssh:${server.name}] resolving package metadata...`);
      await sleep(this.stepDelayMs * 2, signal);
      handlers.onStdout(`[mock-ssh:${server.name}] downloading & verifying checksums...`);
      await sleep(this.stepDelayMs * 3, signal);
      handlers.onStdout(`[mock-ssh:${server.name}] binary installed to ~/go/bin`);
      return { exitCode: 0, durationMs: Date.now() - started, truncated: false };
    }

    if (cmd.binary === 'nuclei' && cmd.args.includes('-update-templates')) {
      handlers.onStdout('[INF] Downloading nuclei-templates v10.1.4 (safe community templates)...');
      await sleep(this.stepDelayMs * 2, signal);
      handlers.onStdout('[INF] Templates updated cleanly.');
      return { exitCode: 0, durationMs: Date.now() - started, truncated: false };
    }

    const lines = this.generateRealisticToolOutput(cmd.binary, domain);
    let delivered = 0;
    for (const item of lines) {
      if (signal?.aborted) {
        handlers.onStderr('Process terminated by SIGTERM');
        return { exitCode: 143, durationMs: Date.now() - started, truncated: false, linesDelivered: delivered };
      }
      if (item.stream === 'stderr') handlers.onStderr(item.text);
      else handlers.onStdout(item.text);
      delivered++;
      await sleep(this.stepDelayMs, signal);
    }

    return { exitCode: 0, durationMs: Date.now() - started, truncated: false, linesDelivered: delivered };
  }

  async runDetachedCommand(
    server: ServerRecord,
    secrets: StoredServerSecrets,
    cmd: SafeCommand,
    handlers: DetachedCommandHandlers,
  ): Promise<CommandExecResult> {
    const domain = this.extractPrimaryDomain(cmd);
    const pid = ++nextMockPid;
    const safeRun = handlers.runId.replace(/[^a-zA-Z0-9_-]/g, '');
    const safeNode = handlers.nodeId.replace(/[^a-zA-Z0-9_-]/g, '');
    const logPath = `/home/reconflow/runs/${safeRun}/${safeNode}.log`;
    const donePath = `/home/reconflow/runs/${safeRun}/${safeNode}.done`;

    const allLines = this.generateRealisticToolOutput(cmd.binary, domain);
    const shouldFail = Boolean(this.failBinary && cmd.binary === this.failBinary);

    const job: MockDetachedJob = {
      pid,
      logPath,
      donePath,
      stdoutLines: shouldFail
        ? [
            ...allLines.slice(0, 2),
            { stream: 'stderr', text: `[${cmd.binary}] fatal: remote resolver socket closed unexpectedly on ${server.name}` },
          ]
        : allLines,
      emittedCount: 0,
      finished: false,
      exitCode: shouldFail ? 1 : 0,
      aborted: false,
      startedAt: Date.now(),
    };

    mockDetachedJobs.set(pid, job);
    handlers.onLaunched?.({ remotePid: pid, remoteLogPath: logPath, remoteDonePath: donePath });

    // Background producer simulates detached process continuing even if SSH drops!
    job.timer = setInterval(() => {
      if (job.aborted) {
        job.finished = true;
        job.exitCode = 143;
        if (job.timer) clearInterval(job.timer);
        return;
      }
      if (job.emittedCount < job.stdoutLines.length) {
        job.emittedCount++;
      } else {
        job.finished = true;
        if (job.timer) clearInterval(job.timer);
      }
    }, Math.max(8, this.stepDelayMs));

    return this.reattachDetachedCommand(
      server,
      secrets,
      { remotePid: pid, remoteLogPath: logPath, remoteDonePath: donePath },
      {
        fromLine: 0,
        onStdout: handlers.onStdout,
        onStderr: handlers.onStderr,
        signal: handlers.signal,
      },
    );
  }

  async reattachDetachedCommand(
    _server: ServerRecord,
    _secrets: StoredServerSecrets,
    handle: DetachedLaunchInfo,
    handlers: ReattachHandlers,
  ): Promise<CommandExecResult> {
    const started = Date.now();
    const job = mockDetachedJobs.get(handle.remotePid);
    if (!job) {
      handlers.onStderr(`Remote process ${handle.remotePid} not found on host (log ${handle.remoteLogPath}).`);
      return { exitCode: 1, durationMs: Date.now() - started, truncated: false, linesDelivered: handlers.fromLine ?? 0 };
    }

    let cursor = handlers.fromLine ?? 0;
    let disconnectTriggerAt = this.disconnectOncePending ? cursor + 2 : -1;

    while (true) {
      if (handlers.signal?.aborted) {
        job.aborted = true;
        handlers.onStderr('Process group terminated by SIGTERM');
        return { exitCode: 143, durationMs: Date.now() - started, truncated: false, linesDelivered: cursor };
      }

      while (cursor < job.emittedCount) {
        const entry = job.stdoutLines[cursor]!;
        if (entry.stream === 'stderr') handlers.onStderr(entry.text);
        else handlers.onStdout(entry.text);
        cursor++;

        if (disconnectTriggerAt > 0 && cursor >= disconnectTriggerAt) {
          this.disconnectOncePending = false;
          disconnectTriggerAt = -1;
          throw new SshDisconnectError('Simulated SSH keepalive timeout (transport dropped)', cursor);
        }
      }

      if (job.finished && cursor >= job.stdoutLines.length) {
        return {
          exitCode: job.exitCode,
          durationMs: Date.now() - started,
          truncated: false,
          linesDelivered: cursor,
        };
      }

      await sleep(Math.max(10, Math.floor(this.stepDelayMs / 2)), handlers.signal);
    }
  }

  async stopRemoteProcessGroup(
    _server: ServerRecord,
    _secrets: StoredServerSecrets,
    remotePid: number,
    options?: { force?: boolean },
  ): Promise<void> {
    const job = mockDetachedJobs.get(remotePid);
    if (job) {
      job.aborted = true;
      job.finished = true;
      job.exitCode = options?.force ? 137 : 143;
      if (job.timer) clearInterval(job.timer);
    }
  }

  private extractPrimaryDomain(cmd: SafeCommand): string {
    const dIdx = cmd.args.indexOf('-d');
    if (dIdx >= 0 && cmd.args[dIdx + 1]) {
      return cmd.args[dIdx + 1]!.split(',')[0]!.replace(/^https?:\/\//, '').split('/')[0]!;
    }
    if (cmd.stdinLines && cmd.stdinLines.length > 0) {
      const first = cmd.stdinLines[0]!.replace(/^https?:\/\//, '').split('/')[0]!;
      const parts = first.split('.');
      if (parts.length >= 2) return parts.slice(-2).join('.');
      return first;
    }
    return 'example.com';
  }

  private generateRealisticToolOutput(
    binary: string,
    domain: string,
  ): Array<{ stream: 'stdout' | 'stderr'; text: string }> {
    const out = (text: string) => ({ stream: 'stdout' as const, text });
    const err = (text: string) => ({ stream: 'stderr' as const, text });

    switch (binary) {
      case 'subfinder':
        return [
          err('[INF] Enumerating subdomains (1/4 providers queried: crtsh)'),
          out(JSON.stringify({ host: `api.${domain}`, source: 'crtsh' })),
          out(JSON.stringify({ host: `app.${domain}`, source: 'virustotal' })),
          err('[INF] Enumerating subdomains (2/4 providers queried: alienvault)'),
          out(JSON.stringify({ host: `staging.${domain}`, source: 'alienvault' })),
          out(JSON.stringify({ host: `cdn.${domain}`, source: 'hackertarget' })),
          err('[INF] Enumerating subdomains (3/4 providers queried: certspotter)'),
          out(JSON.stringify({ host: `auth.${domain}`, source: 'crtsh' })),
          out(JSON.stringify({ host: `admin.${domain}`, source: 'certspotter' })), // Intentionally hits out-of-scope guard!
          err('[INF] Enumerating subdomains (4/4 providers queried: rapiddns)'),
          out(JSON.stringify({ host: `mail.${domain}`, source: 'rapiddns' })),
        ];

      case 'amass':
        return [
          err('[amass] starting passive enumeration stage'),
          out(`api.${domain} (FQDN) --> a_record --> 93.184.216.34 (IPAddress)`),
          err('[amass] querying data sources (35% completed)'),
          out(`staging.${domain} (FQDN) --> a_record --> 93.184.216.35 (IPAddress)`),
          out(`vpn.${domain} (FQDN) --> a_record --> 93.184.216.40 (IPAddress)`),
          err('[amass] resolving dns records (72% completed)'),
          out(`docs.${domain} (FQDN) --> cname_record --> cdn.${domain} (FQDN)`),
          out(`git.${domain} (FQDN) --> a_record --> 93.184.216.41 (IPAddress)`),
          err('[amass] finalizing graph output (96% completed)'),
          out(`app.${domain} (FQDN) --> a_record --> 93.184.216.34 (IPAddress)`),
        ];

      case 'dnsrecon':
        return [
          out(
            JSON.stringify([
              { type: 'A', name: domain, address: '93.184.216.34' },
              { type: 'AAAA', name: domain, address: '2606:2800:220:1:248:1893:25c8:1946' },
              { type: 'MX', name: domain, exchange: `mail.${domain}` },
              { type: 'NS', name: domain, target: `ns1.${domain}` },
              { type: 'TXT', name: domain, strings: 'v=spf1 include:_spf.example.net ~all' },
              { type: 'CNAME', name: `docs.${domain}`, target: `cdn.${domain}` },
            ]),
          ),
        ];

      case 'theHarvester':
        return [
          out('[*] Searching crtsh, rapiddns, otx...'),
          out('[*] Emails found: 3'),
          out('------------------'),
          out(`security@${domain}`),
          out(`devops@${domain}`),
          out(`support@${domain}`),
          out('[*] Hosts found: 3'),
          out('------------------'),
          out(`beta.${domain}:93.184.216.48`),
          out(`status.${domain}:93.184.216.49`),
          out(`api.${domain}:93.184.216.34`),
        ];

      case 'httpx': {
        const ts = new Date().toISOString();
        return [
          out(
            JSON.stringify({
              timestamp: ts,
              port: '443',
              url: `https://www.${domain}:443`,
              input: `www.${domain}`,
              title: `${domain} — Main Web Application`,
              scheme: 'https',
              webserver: 'nginx',
              content_type: 'text/html',
              method: 'GET',
              host: `www.${domain}`,
              host_ip: '93.184.216.34',
              path: '/',
              final_url: `https://${domain}/`,
              time: '349.88ms',
              chain_status_codes: [301, 200],
              a: ['93.184.216.34', '93.184.216.39'],
              cname: [`edge.${domain}.cdn.cloudflare.net`],
              tech: ['HSTS', 'Nginx', 'Next.js'],
              words: 14072,
              lines: 214,
              status_code: 200,
              content_length: 235180,
              failed: false,
              knowledgebase: { pHash: 0 },
              favicon: '-1439222863',
              resolvers: ['8.8.8.8:53', '8.8.4.4:53'],
              cpe: [{ product: 'next.js', vendor: 'vercel', cpe: 'cpe:2.3:a:vercel:next.js:*:*:*:*:*:*:*:*' }],
              cdn: true,
              cdn_name: 'cloudflare',
              cdn_type: 'cdn',
              asn: { as_number: 'AS13335', as_name: 'CLOUDFLARENET', as_country: 'US', as_range: ['93.184.216.0/24'] },
              tls: {
                tls_version: 'tls13',
                cipher: 'TLS_AES_128_GCM_SHA256',
                issuer_cn: 'WE1',
                issuer_org: ['Google Trust Services'],
                subject_cn: `*.${domain}`,
                subject_an: [`*.${domain}`, domain],
                not_before: '2026-01-15T00:00:00Z',
                not_after: '2027-01-15T23:59:59Z',
              },
            }),
          ),
          out(
            JSON.stringify({
              timestamp: ts,
              port: '443',
              url: `https://api.${domain}`,
              input: `api.${domain}`,
              title: 'API Gateway v2',
              scheme: 'https',
              webserver: 'envoy',
              content_type: 'application/json',
              method: 'GET',
              host: `api.${domain}`,
              host_ip: '93.184.216.34',
              path: '/',
              time: '82.14ms',
              a: ['93.184.216.34'],
              tech: ['Envoy', 'Go'],
              words: 48,
              lines: 12,
              status_code: 200,
              content_length: 1420,
              failed: false,
              resolvers: ['1.1.1.1:53'],
              asn: { as_number: 'AS15133', as_name: 'EDGECAST', as_country: 'US' },
            }),
          ),
          out(
            JSON.stringify({
              timestamp: ts,
              port: '443',
              url: `https://app.${domain}`,
              input: `app.${domain}`,
              title: 'Sign In — Customer Portal',
              scheme: 'https',
              webserver: 'cloudflare',
              content_type: 'text/html; charset=utf-8',
              method: 'GET',
              host: `app.${domain}`,
              host_ip: '93.184.216.34',
              path: '/login',
              time: '214.50ms',
              a: ['93.184.216.34'],
              tech: ['React', 'Cloudflare', 'HSTS'],
              words: 610,
              lines: 88,
              status_code: 200,
              content_length: 18432,
              failed: false,
              favicon: '81586312',
              cdn: true,
              cdn_name: 'cloudflare',
              cdn_type: 'cdn',
              resolvers: ['8.8.8.8:53'],
              header: {
                server: 'cloudflare',
                'content-type': 'text/html; charset=utf-8',
                'strict-transport-security': 'max-age=31536000; includeSubDomains',
                'x-frame-options': 'DENY',
              },
            }),
          ),
          out(
            JSON.stringify({
              timestamp: ts,
              port: '443',
              url: `https://staging.${domain}`,
              input: `staging.${domain}`,
              title: 'Staging Environment',
              scheme: 'https',
              webserver: 'nginx/1.25.4',
              content_type: 'text/html',
              method: 'GET',
              host: `staging.${domain}`,
              host_ip: '93.184.216.35',
              path: '/',
              time: '128.40ms',
              a: ['93.184.216.35'],
              tech: ['Nginx', 'Node.js'],
              words: 24,
              lines: 7,
              status_code: 403,
              content_length: 555,
              failed: false,
              resolvers: ['8.8.8.8:53'],
            }),
          ),
          out(
            JSON.stringify({
              timestamp: ts,
              port: '8443',
              url: `https://api-dev.${domain}:8443`,
              input: `api-dev.${domain}`,
              title: '502 Bad Gateway',
              scheme: 'https',
              webserver: 'nginx',
              content_type: 'text/html',
              method: 'GET',
              host: `api-dev.${domain}`,
              host_ip: '93.184.216.35',
              path: '/',
              time: '1.12s',
              a: ['93.184.216.35'],
              tech: ['Nginx'],
              words: 18,
              lines: 6,
              status_code: 502,
              content_length: 492,
              failed: false,
              jarm: '29d3fd00029d29d00042d43d00041d598ac0c1012db967bb1ad0ff2491b3ae',
              resolvers: ['8.8.8.8:53'],
            }),
          ),
          out(
            JSON.stringify({
              timestamp: ts,
              port: '443',
              url: `https://docs.${domain}`,
              input: `docs.${domain}`,
              title: 'Developer Docs',
              scheme: 'https',
              webserver: 'fastly',
              content_type: 'text/html',
              method: 'GET',
              host: `docs.${domain}`,
              host_ip: '93.184.216.38',
              path: '/',
              final_url: 'https://docs-hosted.example.org/guide',
              chain_status_codes: [302, 200],
              time: '412.10ms',
              a: ['93.184.216.38'],
              tech: ['Docusaurus', 'Fastly'],
              words: 3180,
              lines: 140,
              status_code: 200,
              content_length: 78240,
              failed: false,
              cdn: true,
              cdn_name: 'fastly',
              cdn_type: 'cdn',
              resolvers: ['1.1.1.1:53'],
            }),
          ),
          out(
            JSON.stringify({
              timestamp: ts,
              port: '443',
              url: `https://git.${domain}`,
              input: `git.${domain}`,
              title: 'Source Mirror',
              scheme: 'https',
              webserver: 'nginx',
              content_type: 'text/html',
              method: 'GET',
              host: `git.${domain}`,
              host_ip: '93.184.216.41',
              path: '/',
              time: '195.22ms',
              a: ['93.184.216.41'],
              tech: ['Gitea', 'Nginx'],
              words: 1420,
              lines: 96,
              status_code: 200,
              content_length: 42110,
              failed: false,
              resolvers: ['8.8.8.8:53'],
            }),
          ),
        ];
      }

      case 'gau':
        return [
          err('[gau] provider 1/3 wayback'),
          out(`https://api.${domain}/v1/users?id=42&expand=roles`),
          out(`https://api.${domain}/v1/swagger.json`),
          out(`https://app.${domain}/assets/main.bundle.js`),
          err('[gau] provider 2/3 commoncrawl'),
          out(`https://app.${domain}/assets/logo.png`),
          out(`https://app.${domain}/styles/theme.css`),
          out(`https://staging.${domain}/.git/config`),
          err('[gau] provider 3/3 otx'),
          out(`https://staging.${domain}/api/internal/health?verbose=true`),
          out(`https://docs.${domain}/search?q=oauth&page=1`),
          out(`https://git.${domain}/assets/vendor.min.js`),
        ];

      case 'nuclei':
        return [
          err(JSON.stringify({ percent: '20', requests: 200, total: 1000, matched: 1 })),
          out(
            JSON.stringify({
              'template-id': 'git-config-exposure',
              info: { name: 'Exposed Git Configuration', severity: 'medium', tags: ['exposure', 'git', 'misconfig'] },
              'matched-at': `https://staging.${domain}/.git/config`,
              request: `GET /.git/config HTTP/1.1\nHost: staging.${domain}\nUser-Agent: Nuclei`,
              response: 'HTTP/1.1 200 OK\nContent-Type: text/plain\n\n[core]\n\trepositoryformatversion = 0\n\tfilemode = true',
            }),
          ),
          err(JSON.stringify({ percent: '45', requests: 450, total: 1000, matched: 2 })),
          out(
            JSON.stringify({
              'template-id': 'swagger-api-exposure',
              info: { name: 'OpenAPI / Swagger Specification Exposed', severity: 'low', tags: ['exposure', 'tech', 'api'] },
              'matched-at': `https://api.${domain}/v1/swagger.json`,
              request: `GET /v1/swagger.json HTTP/1.1\nHost: api.${domain}`,
              response: 'HTTP/1.1 200 OK\nContent-Type: application/json\n\n{"openapi":"3.0.3","info":{"title":"Core API","version":"2.4.1"}}',
            }),
          ),
          err(JSON.stringify({ percent: '72', requests: 720, total: 1000, matched: 3 })),
          out(
            JSON.stringify({
              'template-id': 'missing-security-headers',
              info: { name: 'Strict-Transport-Security Header Missing', severity: 'info', tags: ['misconfig', 'headers'] },
              'matched-at': `https://docs.${domain}`,
              request: `GET / HTTP/1.1\nHost: docs.${domain}`,
              response: 'HTTP/1.1 200 OK\nServer: Fastly\nContent-Type: text/html',
            }),
          ),
          err(JSON.stringify({ percent: '95', requests: 950, total: 1000, matched: 4 })),
          out(
            JSON.stringify({
              'template-id': 'gitea-public-version-disclosure',
              info: { name: 'Gitea Version Metadata Disclosure', severity: 'high', tags: ['exposure', 'tech', 'cve'] },
              'matched-at': `https://git.${domain}`,
              request: `GET /api/v1/version HTTP/1.1\nHost: git.${domain}`,
              response: 'HTTP/1.1 200 OK\nContent-Type: application/json\n\n{"version":"1.21.11"}',
            }),
          ),
          err(JSON.stringify({ percent: '100', requests: 1000, total: 1000, matched: 4 })),
        ];

      default:
        return [out(`[mock] executed ${binary}`)];
    }
  }
}

/**
 * Real BYOS SSH execution transport powered by `ssh2`.
 * Enforces TOFU host key fingerprint verification, detached `setsid` execution with PID/log/done files,
 * SSH drop recovery + re-attach by log line offset, POSIX-quoted SafeCommand execution,
 * output size caps, timeouts, and SIGTERM -> SIGKILL process group stop.
 */
export class SshTransport implements ExecutionTransport {
  readonly mode = 'ssh' as const;

  private async tcpProbeAndBanner(
    host: string,
    port: number,
    timeoutMs = 10000,
  ): Promise<{
    reachable: boolean;
    banner: string | null;
    connectMs: number;
    errorCode?: string;
    errorMessage?: string;
  }> {
    let pinnedIp: string;
    try {
      const resolved = await resolveAndPinSshTarget(host);
      pinnedIp = resolved.pinnedIp;
    } catch (err) {
      return {
        reachable: false,
        banner: null,
        connectMs: 0,
        errorCode: 'SSRF_BLOCKED',
        errorMessage: err instanceof Error ? err.message : 'SSH target blocked by security policy.',
      };
    }

    return new Promise((resolve) => {
      const started = Date.now();
      let settled = false;
      let connected = false;
      let bannerBuf = '';
      const socket = new net.Socket();

      const done = (result: {
        reachable: boolean;
        banner: string | null;
        connectMs: number;
        errorCode?: string;
        errorMessage?: string;
      }) => {
        if (settled) return;
        settled = true;
        socket.destroy();
        resolve(result);
      };

      socket.setTimeout(timeoutMs);
      socket.on('connect', () => {
        connected = true;
        // Wait briefly for the server's SSH-2.0 banner
        socket.setTimeout(4000);
      });
      socket.on('data', (chunk: Buffer) => {
        bannerBuf += chunk.toString('utf8');
        if (bannerBuf.includes('\n') || bannerBuf.length > 256) {
          const firstLine = bannerBuf.split(/\r?\n/)[0]?.trim() || null;
          done({ reachable: true, banner: firstLine, connectMs: Date.now() - started });
        }
      });
      socket.on('timeout', () => {
        if (connected) {
          done({
            reachable: true,
            banner: bannerBuf.trim() || null,
            connectMs: Date.now() - started,
            errorMessage: bannerBuf.trim() ? undefined : 'TCP port opened, but no SSH banner was received within 4 s.',
          });
        } else {
          done({
            reachable: false,
            banner: null,
            connectMs: Date.now() - started,
            errorCode: 'ETIMEDOUT',
            errorMessage: `TCP connection to ${host}:${port} timed out after ${Math.round(timeoutMs / 1000)} s.`,
          });
        }
      });
      socket.on('error', (err: NodeJS.ErrnoException) => {
        done({
          reachable: connected,
          banner: bannerBuf.trim() || null,
          connectMs: Date.now() - started,
          errorCode: err.code,
          errorMessage: err.message,
        });
      });
      socket.connect(port, pinnedIp);
    });
  }

  private async connect(
    server: ServerRecord,
    secrets: StoredServerSecrets,
    acceptNewHostKey = false,
  ): Promise<{ client: SshClient; hostKeyFingerprint: string; latencyMs: number; banner?: string }> {
    // Enforce PUBLIC_MODE block + SSRF guard and pin resolved IP to eliminate DNS rebinding
    const resolved = await resolveAndPinSshTarget(server.host);
    return new Promise((resolve, reject) => {
      const client = new SshClient();
      const started = Date.now();
      let capturedFingerprint = server.hostKeyFingerprint ?? '';
      let hostKeyError: (Error & { code?: string; fingerprint?: string }) | null = null;
      let banner: string | undefined;

      client.on('banner', (msg: string) => {
        if (msg?.trim()) banner = msg.trim();
      });

      client.on('ready', () => {
        resolve({ client, hostKeyFingerprint: capturedFingerprint, latencyMs: Date.now() - started, banner });
      });

      client.on('error', (err) => {
        reject(hostKeyError ?? err);
      });

      const config: Record<string, unknown> = {
        host: resolved.pinnedIp,
        port: server.port,
        username: server.username,
        readyTimeout: 15000,
        keepaliveInterval: 10000,
        hostHash: 'sha256',
        hostVerifier: (hashedKey: string) => {
          const fp = `SHA256:${hashedKey.slice(0, 32)}`;
          capturedFingerprint = fp;
          if (!server.hostKeyFingerprint || !server.hostKeyTrusted) {
            if (acceptNewHostKey) return true;
            const e = new Error(
              `Unverified SSH host key (${fp}) on ${server.name}. Confirm trust-on-first-use before continuing.`,
            ) as Error & { code?: string; fingerprint?: string };
            e.code = 'HOST_KEY_UNTRUSTED';
            e.fingerprint = fp;
            hostKeyError = e;
            return false;
          }
          if (server.hostKeyFingerprint !== fp) {
            const e = new Error(
              `SSH HOST KEY CHANGED on ${server.name}! Expected ${server.hostKeyFingerprint}, got ${fp}. Connection blocked to protect against MITM.`,
            ) as Error & { code?: string; fingerprint?: string };
            e.code = 'HOST_KEY_CHANGED';
            e.fingerprint = fp;
            hostKeyError = e;
            return false;
          }
          return true;
        },
      };

      if (server.authType === 'private_key') {
        config.privateKey = secrets.secret;
        if (secrets.passphrase) config.passphrase = secrets.passphrase;
      } else {
        config.password = secrets.secret;
      }

      try {
        client.connect(config);
      } catch (err) {
        reject(err);
      }
    });
  }

  private execSimple(
    client: SshClient,
    command: string,
    timeoutMs = 15000,
    stdinData?: string,
  ): Promise<{ stdout: string; stderr: string; code: number }> {
    return new Promise((resolve, reject) => {
      let stdout = '';
      let stderr = '';
      const timer = setTimeout(() => reject(new Error('SSH command timed out')), timeoutMs);
      client.exec(command, (err, stream) => {
        if (err) {
          clearTimeout(timer);
          reject(err);
          return;
        }
        if (stdinData !== undefined) {
          stream.write(stdinData);
        }
        stream.end();
        stream.on('data', (d: Buffer) => {
          stdout += d.toString('utf8');
        });
        stream.stderr.on('data', (d: Buffer) => {
          stderr += d.toString('utf8');
        });
        stream.on('close', (code: number) => {
          clearTimeout(timer);
          resolve({ stdout: stdout.trim(), stderr: stderr.trim(), code: code ?? 0 });
        });
      });
    });
  }

  async runConnectionCheck(
    server: ServerRecord,
    secrets: StoredServerSecrets,
    options?: ConnectionCheckOptions,
  ): Promise<ConnectionProbeReport> {
    const checks: ConnectionCheckItem[] = [
      { id: 'reachability', label: 'Reachability', description: `TCP connect to ${server.host}:${server.port} (10 s timeout)`, status: 'pending', summary: 'Waiting' },
      { id: 'ssh_handshake', label: 'SSH handshake', description: 'Read SSH protocol banner and negotiate algorithms', status: 'pending', summary: 'Waiting' },
      { id: 'host_key', label: 'Host key trust (TOFU)', description: 'Verify server host key fingerprint', status: 'pending', summary: 'Waiting' },
      { id: 'authentication', label: 'Authentication', description: `Log in as ${server.username} using ${server.authType.replace('_', ' ')}`, status: 'pending', summary: 'Waiting' },
      { id: 'shell_access', label: 'Authorization & shell access', description: 'Confirm working POSIX shell, UID, and groups', status: 'pending', summary: 'Waiting' },
      { id: 'privileges', label: 'Privileges', description: 'Detect root, passwordless sudo, password sudo, or no sudo', status: 'pending', summary: 'Waiting' },
      { id: 'latency', label: 'Latency (5 round trips)', description: 'Measure SSH round-trip min / avg / max', status: 'pending', summary: 'Waiting' },
      { id: 'system_info', label: 'System info & outbound HTTPS', description: 'Inspect OS, arch, package manager, disk, RAM, and egress', status: 'pending', summary: 'Waiting' },
    ];

    const report: ConnectionProbeReport = {
      serverId: server.id,
      ok: false,
      checkedAt: new Date().toISOString(),
      checks,
      expectedHostKeyFingerprint: server.hostKeyFingerprint,
      privilegeLevel: 'unknown',
    };

    const emit = () => options?.onProgress?.(structuredClone(report));
    const updateCheck = (idx: number, patch: Partial<ConnectionCheckItem>) => {
      report.checks[idx] = { ...report.checks[idx]!, ...patch };
      emit();
    };

    // 1. Reachability + 2. SSH handshake banner
    updateCheck(0, { status: 'running', summary: `Connecting to ${server.host}:${server.port}...` });
    const tcp = await this.tcpProbeAndBanner(server.host, server.port, 10000);
    if (!tcp.reachable) {
      const reason =
        tcp.errorCode === 'ECONNREFUSED'
          ? `Port ${server.port} refused the TCP connection on ${server.host}.`
          : tcp.errorCode === 'ENOTFOUND'
            ? `Hostname "${server.host}" could not be resolved via DNS.`
            : tcp.errorMessage ?? `Could not reach ${server.host}:${server.port}.`;
      const fixHint =
        tcp.errorCode === 'ECONNREFUSED'
          ? `Check that sshd is running on ${server.host} and listening on port ${server.port}.`
          : tcp.errorCode === 'ENOTFOUND'
            ? 'Verify the hostname spelling or use the server IP address directly.'
            : `Check your cloud security group / UFW firewall allows TCP port ${server.port} from this ReconFlow backend.`;
      updateCheck(0, { status: 'failed', summary: 'Unreachable', reason, fixHint, durationMs: tcp.connectMs });
      report.failedCheckId = 'reachability';
      report.failureReason = reason;
      report.failureFixHint = fixHint;
      return report;
    }
    updateCheck(0, { status: 'passed', summary: `TCP open (${tcp.connectMs} ms)`, durationMs: tcp.connectMs });

    updateCheck(1, { status: 'running', summary: 'Checking SSH banner...' });
    if (!tcp.banner || !tcp.banner.startsWith('SSH-')) {
      const reason = tcp.banner
        ? `Port ${server.port} replied with "${tcp.banner.slice(0, 60)}" instead of an SSH-2.0 banner.`
        : `Port ${server.port} accepted TCP but sent no SSH banner.`;
      const fixHint = 'Verify you entered the SSH port (usually 22) and not an HTTP/proxy port.';
      updateCheck(1, { status: 'failed', summary: 'No SSH-2.0 banner', reason, fixHint });
      report.failedCheckId = 'ssh_handshake';
      report.failureReason = reason;
      report.failureFixHint = fixHint;
      return report;
    }
    report.sshBanner = tcp.banner;
    updateCheck(1, { status: 'passed', summary: tcp.banner, durationMs: tcp.connectMs });

    // 3. Host key + 4. Authentication
    updateCheck(2, { status: 'running', summary: 'Verifying SSH host key fingerprint...' });
    updateCheck(3, { status: 'running', summary: `Authenticating as ${server.username}...` });

    let client: SshClient;
    let hostKeyFingerprint = '';
    const authT0 = Date.now();
    try {
      const conn = await this.connect(server, secrets, options?.acceptNewHostKey ?? false);
      client = conn.client;
      hostKeyFingerprint = conn.hostKeyFingerprint;
      report.hostKeyFingerprint = hostKeyFingerprint;
      updateCheck(2, {
        status: 'passed',
        summary: `Trusted (${hostKeyFingerprint})`,
        detail: hostKeyFingerprint,
      });
      updateCheck(3, {
        status: 'passed',
        summary: `Authenticated as ${server.username} (${server.authType.replace('_', ' ')})`,
        durationMs: Date.now() - authT0,
      });
    } catch (err) {
      const typedErr = err as Error & { code?: string; fingerprint?: string };
      if (typedErr.code === 'HOST_KEY_UNTRUSTED') {
        report.requiresHostKeyTrust = true;
        report.hostKeyFingerprint = typedErr.fingerprint;
        updateCheck(2, {
          status: 'waiting_confirm',
          summary: `New host key: ${typedErr.fingerprint}`,
          detail: typedErr.fingerprint,
          reason: 'First time connecting to this server. Confirm the fingerprint matches your server before logging in.',
          fixHint: 'Verify with `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub` on your server, then click "Trust host key & continue".',
        });
        updateCheck(3, { status: 'pending', summary: 'Waiting for host key confirmation' });
        return report;
      }
      if (typedErr.code === 'HOST_KEY_CHANGED') {
        report.hostKeyChanged = true;
        report.hostKeyFingerprint = typedErr.fingerprint;
        const reason = `Server host key changed! Previously trusted ${server.hostKeyFingerprint}, now receiving ${typedErr.fingerprint}.`;
        const fixHint =
          'This can indicate a server reinstall OR a man-in-the-middle attack. Verify the new fingerprint out-of-band before resetting trust.';
        updateCheck(2, { status: 'failed', summary: 'Host key mismatch — blocked', reason, fixHint });
        updateCheck(3, { status: 'pending', summary: 'Blocked by host key mismatch' });
        report.failedCheckId = 'host_key';
        report.failureReason = reason;
        report.failureFixHint = fixHint;
        return report;
      }

      // Host key passed, authentication failed
      if (report.checks[2]?.status === 'running') {
        updateCheck(2, {
          status: 'passed',
          summary: server.hostKeyFingerprint ? `Trusted (${server.hostKeyFingerprint})` : 'Host key accepted',
        });
      }
      const classified = classifySshAuthError(typedErr.message || String(err), server.authType, server.username);
      updateCheck(3, {
        status: 'failed',
        summary: classified.category.replace(/_/g, ' '),
        reason: classified.reason,
        fixHint: classified.fixHint,
        durationMs: Date.now() - authT0,
      });
      report.failedCheckId = 'authentication';
      report.failureReason = classified.reason;
      report.failureFixHint = classified.fixHint;
      return report;
    }

    try {
      // 5. Authorization / shell access
      updateCheck(4, { status: 'running', summary: 'Checking shell, UID, and groups...' });
      const shellT0 = Date.now();
      const shellProbe = await this.execSimple(
        client,
        'echo "__RF_SHELL_OK__"; id -un; id -u; id -Gn; echo "${SHELL:-/bin/sh}"',
        10000,
      );
      const shellLines = shellProbe.stdout.split(/\r?\n/).map((l) => l.trim());
      const resolvedUser = shellLines[1] || server.username;
      const resolvedUid = Number.parseInt(shellLines[2] || '1000', 10);
      const resolvedGroups = (shellLines[3] || '').split(/\s+/).filter(Boolean);
      const resolvedShell = shellLines[4] || '/bin/sh';
      const restriction = detectRestrictedShell(resolvedShell, shellProbe.stdout);

      report.username = resolvedUser;
      report.uid = Number.isFinite(resolvedUid) ? resolvedUid : 1000;
      report.groups = resolvedGroups;
      report.shell = resolvedShell;
      report.restrictedShell = restriction.restricted;

      if (shellProbe.code !== 0 || restriction.restricted) {
        const reason = restriction.reason ?? `Shell probe exited with code ${shellProbe.code}: ${shellProbe.stderr}`;
        const fixHint = 'Ensure this SSH user has a normal POSIX shell (e.g. /bin/bash) and no forced command in ~/.ssh/authorized_keys.';
        updateCheck(4, { status: 'failed', summary: 'Restricted or broken shell', reason, fixHint, durationMs: Date.now() - shellT0 });
        report.failedCheckId = 'shell_access';
        report.failureReason = reason;
        report.failureFixHint = fixHint;
        return report;
      }
      updateCheck(4, {
        status: 'passed',
        summary: `${resolvedUser} (uid=${report.uid}) · ${resolvedShell} · groups: ${resolvedGroups.slice(0, 4).join(', ')}`,
        durationMs: Date.now() - shellT0,
      });

      // 6. Privileges
      updateCheck(5, { status: 'running', summary: 'Checking root and sudo privileges...' });
      const privT0 = Date.now();
      const privProbe = await this.execSimple(
        client,
        'if command -v sudo >/dev/null 2>&1; then echo "SUDO_BIN=1"; sudo -n true 2>&1; echo "SUDO_RC=$?"; else echo "SUDO_BIN=0"; echo "SUDO_RC=127"; fi',
        10000,
      );
      const sudoBinPresent = privProbe.stdout.includes('SUDO_BIN=1');
      const rcMatch = /SUDO_RC=(\d+)/.exec(privProbe.stdout);
      const sudoRc = rcMatch ? Number.parseInt(rcMatch[1]!, 10) : 1;
      const sudoMsg = [privProbe.stdout, privProbe.stderr].join('\n');
      const privResult = detectPrivilegeLevel({
        uid: report.uid,
        sudoBinaryPresent: sudoBinPresent,
        sudoNonInteractiveExitCode: sudoRc,
        sudoNonInteractiveStderr: sudoMsg,
        groups: resolvedGroups,
      });
      report.privilegeLevel = privResult.level;
      updateCheck(5, {
        status: 'passed',
        summary: privResult.label,
        detail: privResult.needsSudoPassword
          ? 'Will prompt once for sudo password during Full setup (or choose User-only setup).'
          : privResult.canUseFullSetup
            ? 'No password prompt needed.'
            : 'Will automatically use User-only setup (no root required).',
        durationMs: Date.now() - privT0,
      });

      // 7. Latency (5 round trips)
      updateCheck(6, { status: 'running', summary: 'Running 5 SSH round trips...' });
      const samplesMs: number[] = [];
      for (let i = 0; i < 5; i++) {
        const t = Date.now();
        await this.execSimple(client, 'echo ping', 8000);
        samplesMs.push(Math.max(1, Date.now() - t));
      }
      const minMs = Math.min(...samplesMs);
      const maxMs = Math.max(...samplesMs);
      const avgMs = Math.round(samplesMs.reduce((a, b) => a + b, 0) / samplesMs.length);
      const latClass = classifyLatency(avgMs);
      report.latency = {
        minMs,
        avgMs,
        maxMs,
        samplesMs,
        rating: latClass.rating,
        label: latClass.label,
      };
      updateCheck(6, {
        status: 'passed',
        summary: `min ${minMs} ms · avg ${avgMs} ms · max ${maxMs} ms (${latClass.label})`,
        durationMs: samplesMs.reduce((a, b) => a + b, 0),
      });

      // 8. System info & outbound HTTPS checks
      updateCheck(7, { status: 'running', summary: 'Checking OS, disk, RAM, and outbound HTTPS...' });
      const sysT0 = Date.now();
      const outboundCmd = OUTBOUND_CHECK_HOSTS.map(
        (h) =>
          `(if command -v curl >/dev/null 2>&1; then curl -fsSI --max-time 6 https://${h} >/dev/null 2>&1 && echo "OUT:${h}=ok" || echo "OUT:${h}=fail"; elif command -v wget >/dev/null 2>&1; then wget -q --spider --timeout=6 https://${h} >/dev/null 2>&1 && echo "OUT:${h}=ok" || echo "OUT:${h}=fail"; else echo "OUT:${h}=no_client"; fi)`,
      ).join('; ');

      const sysProbe = await this.execSimple(
        client,
        [
          'echo "ARCH=$(uname -m)"',
          'OS=$(. /etc/os-release 2>/dev/null && echo "$PRETTY_NAME" || uname -sr); echo "OS=$OS"',
          'PM="unknown"; for p in apt-get dnf yum apk pacman; do if command -v "$p" >/dev/null 2>&1; then PM="$p"; break; fi; done; echo "PM=$PM"',
          'DISK=$(df -Pm "$HOME" 2>/dev/null | awk \'NR==2 {print $4}\'); echo "DISK_MB=${DISK:-0}"',
          'RAM=$(awk \'/MemTotal:/ {printf "%d", $2/1024}\' /proc/meminfo 2>/dev/null || echo 0); echo "RAM_MB=${RAM:-0}"',
          outboundCmd,
        ].join('; '),
        25000,
      );

      const kv = new Map<string, string>();
      const outbound: OutboundCheckResult[] = [];
      for (const line of sysProbe.stdout.split(/\r?\n/)) {
        if (line.startsWith('OUT:')) {
          const [hostPart, state] = line.slice(4).split('=');
          if (hostPart) {
            outbound.push({
              host: hostPart,
              ok: state === 'ok',
              detail: state === 'ok' ? 'HTTPS reachable' : state === 'no_client' ? 'curl/wget missing' : 'blocked or unreachable',
            });
          }
        } else {
          const eq = line.indexOf('=');
          if (eq > 0) kv.set(line.slice(0, eq), line.slice(eq + 1).trim());
        }
      }

      const arch = kv.get('ARCH') || 'x86_64';
      const osInfo = kv.get('OS') || 'Linux';
      const packageManager = kv.get('PM') || 'apt-get';
      const diskFreeMb = Number.parseInt(kv.get('DISK_MB') || '0', 10) || 0;
      const ramMb = Number.parseInt(kv.get('RAM_MB') || '0', 10) || 0;
      const goArch = mapArchitecture(arch).goArch;
      const failedOutbound = outbound.filter((o) => !o.ok);

      report.system = { osInfo, arch, goArch, packageManager, diskFreeMb, ramMb, outbound };
      const diskGb = (diskFreeMb / 1024).toFixed(1);
      const ramGb = (ramMb / 1024).toFixed(1);
      updateCheck(7, {
        status: 'passed',
        summary: `${osInfo} ${arch} · ${packageManager} · ${diskGb} GB free · ${ramGb} GB RAM · ${failedOutbound.length === 0 ? 'outbound HTTPS ok' : `${failedOutbound.length} host(s) unreachable`}`,
        detail: failedOutbound.length > 0 ? `Unreachable: ${failedOutbound.map((o) => o.host).join(', ')}` : undefined,
        durationMs: Date.now() - sysT0,
      });

      report.ok = true;
      report.successSummary = `Connected to ${resolvedUser}@${server.host}. Login works, host key trusted, latency ${formatLatencyShort(avgMs)} (${latClass.label}), ${osInfo} ${arch}, ${privResult.label}. Next: install the recon tools.`;
      emit();
      return report;
    } finally {
      client.end();
    }
  }

  async execScript(
    server: ServerRecord,
    secrets: StoredServerSecrets,
    script: string,
    options?: ScriptExecOptions,
  ): Promise<ScriptExecResult> {
    const started = Date.now();
    const secretsToScrub = options?.redactSecrets ?? [];
    const { client } = await this.connect(server, secrets, options?.acceptNewHostKey ?? false);
    const timeoutMs = options?.timeoutMs ?? 600_000;

    // Upload the script via base64 into a per-invocation temp file so stdin stays completely free
    // for piping the sudo password directly into `sudo -S -p ''` without touching CLI args or env.
    const scriptB64 = Buffer.from(`${buildPathPrefix()}\n${script}\n`, 'utf8').toString('base64');
    const slug = crypto.randomBytes(6).toString('hex');
    const remoteScript = `"\${TMPDIR:-/tmp}/rf-step-${slug}.sh"`;
    const remoteExec = [
      `RF_S=${remoteScript}`,
      `trap 'rm -f "$RF_S"' EXIT`,
      `printf '%s' ${posixQuote(scriptB64)} | base64 -d > "$RF_S"`,
      'chmod 700 "$RF_S"',
      'sh "$RF_S"',
    ].join(' && ');

    return new Promise<ScriptExecResult>((resolve, reject) => {
      let stdoutAll = '';
      let stderrAll = '';
      let stdoutBuf = '';
      let stderrBuf = '';
      let activeStream: ClientChannel | null = null;
      let finished = false;

      const finish = (exitCode: number) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        if (stdoutBuf.trim()) {
          const clean = scrubSensitiveStrings(stdoutBuf.trim(), secretsToScrub);
          options?.onStdout?.(clean);
        }
        if (stderrBuf.trim()) {
          const clean = scrubSensitiveStrings(stderrBuf.trim(), secretsToScrub);
          options?.onStderr?.(clean);
        }
        client.end();
        resolve({
          exitCode,
          stdout: scrubSensitiveStrings(stdoutAll.trim(), secretsToScrub),
          stderr: scrubSensitiveStrings(stderrAll.trim(), secretsToScrub),
          durationMs: Date.now() - started,
        });
      };

      const timer = setTimeout(() => {
        const msg = `Step timed out after ${Math.round(timeoutMs / 1000)} s.`;
        stderrAll += `\n${msg}`;
        options?.onStderr?.(msg);
        try {
          activeStream?.signal('TERM');
        } catch {
          // ignore
        }
        finish(124);
      }, timeoutMs);

      options?.signal?.addEventListener(
        'abort',
        () => {
          try {
            activeStream?.signal('TERM');
          } catch {
            // ignore
          }
          finish(143);
        },
        { once: true },
      );

      client.exec(remoteExec, (err, stream) => {
        if (err) {
          clearTimeout(timer);
          client.end();
          reject(err);
          return;
        }
        activeStream = stream;
        if (options?.stdinData !== undefined) {
          stream.write(options.stdinData);
        }
        stream.end();

        stream.on('data', (chunk: Buffer) => {
          const text = scrubSensitiveStrings(chunk.toString('utf8'), secretsToScrub);
          stdoutAll += text;
          stdoutBuf += text;
          const parts = stdoutBuf.split('\n');
          stdoutBuf = parts.pop() ?? '';
          for (const line of parts) {
            options?.onStdout?.(line);
          }
        });

        stream.stderr.on('data', (chunk: Buffer) => {
          const text = scrubSensitiveStrings(chunk.toString('utf8'), secretsToScrub);
          stderrAll += text;
          stderrBuf += text;
          const parts = stderrBuf.split('\n');
          stderrBuf = parts.pop() ?? '';
          for (const line of parts) {
            options?.onStderr?.(line);
          }
        });

        stream.on('close', (code: number) => {
          finish(code ?? 0);
        });
      });
    });
  }

  async testConnection(
    server: ServerRecord,
    secrets: StoredServerSecrets,
    options?: { acceptNewHostKey?: boolean },
  ): Promise<HostProbeResult> {
    const report = await this.runConnectionCheck(server, secrets, { acceptNewHostKey: options?.acceptNewHostKey });
    if (!report.ok) {
      throw new Error(report.failureReason ?? 'SSH connection check failed');
    }
    return {
      ok: true,
      latencyMs: report.latency?.avgMs ?? 0,
      hostKeyFingerprint: report.hostKeyFingerprint ?? server.hostKeyFingerprint ?? '',
      arch: report.system?.arch ?? 'x86_64',
      osInfo: report.system?.osInfo ?? 'Linux',
      packageManager: report.system?.packageManager ?? 'apt-get',
      hasSudo: report.privilegeLevel === 'root' || report.privilegeLevel === 'passwordless_sudo' || report.privilegeLevel === 'password_sudo',
    };
  }

  async checkTool(server: ServerRecord, secrets: StoredServerSecrets, tool: ToolSpec): Promise<ToolCheckResult> {
    const { client } = await this.connect(server, secrets, false);
    try {
      const envPrefix = buildPathPrefix();
      const binQuoted = posixQuote(tool.binary);
      const argsQuoted = tool.versionArgs.map(posixQuote).join(' ');
      // Standard system & user PATH directories come first via buildPathPrefix(); legacy ~/reconflow/bin is fallback only.
      const lookupCmd =
        tool.binary === 'httpx'
          ? `BIN=""; for C in /usr/local/bin/httpx "$HOME/go/bin/httpx" "$HOME/.local/bin/httpx" $(command -v httpx 2>/dev/null || true); do [ -x "$C" ] || continue; O=$(NO_COLOR=1 "$C" -version </dev/null 2>&1; NO_COLOR=1 "$C" -h </dev/null 2>&1 | head -n 12); if printf '%s' "$O" | grep -qiE 'projectdiscovery|-status-code'; then BIN="$C"; break; fi; done;`
          : `BIN=$(command -v ${binQuoted} 2>/dev/null || true);`;
      const res = await this.execSimple(
        client,
        `${envPrefix} ${lookupCmd} [ -n "$BIN" ] && echo "PATH:$BIN" && (NO_COLOR=1 "$BIN" -v </dev/null 2>&1 | head -n 6; NO_COLOR=1 "$BIN" ${argsQuoted} </dev/null 2>&1 | head -n 12)`,
        20000,
      );
      if (res.code !== 0 || !res.stdout.includes('PATH:')) {
        return { installed: false, version: null };
      }
      const lines = res.stdout.split('\n');
      const binPath = lines[0]?.replace('PATH:', '').trim();
      const rest = lines.slice(1).join(' ');
      if (tool.binary === 'httpx' && !isProjectDiscoveryHttpx(rest)) {
        return { installed: false, version: null, path: binPath };
      }
      if (tool.verifyContains && !rest.toLowerCase().includes(tool.verifyContains.toLowerCase())) {
        return { installed: false, version: null, path: binPath };
      }
      const match = new RegExp(tool.versionRegex, 'i').exec(rest);
      return {
        installed: true,
        version: match?.[1] ? `v${match[1]}` : 'installed',
        path: binPath,
        scope: classifyToolInstallScope(binPath),
      };
    } finally {
      client.end();
    }
  }

  async runCommand(
    server: ServerRecord,
    secrets: StoredServerSecrets,
    cmd: SafeCommand,
    handlers: CommandStreamHandlers,
  ): Promise<CommandExecResult> {
    const started = Date.now();
    const { client } = await this.connect(server, secrets, false);
    const runSlug = crypto.randomBytes(6).toString('hex');
    const remoteDir = `$HOME/reconflow/runs/rf-${runSlug}`;
    const safeLine = renderSafeShellLine(cmd);
    const extraEnv = cmd.env
      ? Object.entries(cmd.env)
          .filter(([k]) => /^[A-Z_][A-Z0-9_]*$/.test(k))
          .map(([k, v]) => `export ${k}=${posixQuote(v)};`)
          .join(' ')
      : '';
    const envPrefix = `${buildPathPrefix()} ${extraEnv}`.trim();
    const wrapped = `${envPrefix} mkdir -p ${remoteDir} && cd ${remoteDir} && trap 'rm -rf ${remoteDir}' EXIT; exec ${safeLine}`;

    return new Promise<CommandExecResult>((resolve, reject) => {
      let bytesRead = 0;
      let truncated = false;
      let stdoutBuf = '';
      let stderrBuf = '';
      let activeStream: ClientChannel | null = null;
      let finished = false;

      const finish = (exitCode: number) => {
        if (finished) return;
        finished = true;
        clearTimeout(hardTimer);
        if (stdoutBuf.trim()) handlers.onStdout(stdoutBuf.trim());
        if (stderrBuf.trim()) handlers.onStderr(stderrBuf.trim());
        client.end();
        resolve({ exitCode, durationMs: Date.now() - started, truncated });
      };

      const hardTimer = setTimeout(() => {
        handlers.onStderr(`Hard timeout (${cmd.timeoutSec}s) reached; terminating remote process.`);
        try {
          activeStream?.signal('TERM');
          setTimeout(() => {
            try {
              activeStream?.signal('KILL');
            } catch {
              // ignore
            }
            finish(124);
          }, 1500);
        } catch {
          finish(124);
        }
      }, cmd.timeoutSec * 1000);

      handlers.signal?.addEventListener(
        'abort',
        () => {
          handlers.onStderr('Stop requested: sending SIGTERM to remote process group...');
          try {
            activeStream?.signal('TERM');
            setTimeout(() => {
              if (!finished) {
                try {
                  activeStream?.signal('KILL');
                } catch {
                  // ignore
                }
                finish(143);
              }
            }, 1500);
          } catch {
            finish(143);
          }
        },
        { once: true },
      );

      client.exec(wrapped, (err, stream) => {
        if (err) {
          clearTimeout(hardTimer);
          client.end();
          reject(err);
          return;
        }
        activeStream = stream;

        if (cmd.stdinLines && cmd.stdinLines.length > 0) {
          stream.write(`${cmd.stdinLines.join('\n')}\n`);
          stream.end();
        } else {
          stream.end();
        }

        stream.on('data', (chunk: Buffer) => {
          bytesRead += chunk.length;
          if (bytesRead > cmd.maxOutputBytes) {
            if (!truncated) {
              truncated = true;
              handlers.onStderr(`Output cap (${Math.round(cmd.maxOutputBytes / 1024 / 1024)} MB) reached; stopping stream.`);
              try {
                stream.signal('TERM');
              } catch {
                // ignore
              }
            }
            return;
          }
          stdoutBuf += chunk.toString('utf8');
          const parts = stdoutBuf.split('\n');
          stdoutBuf = parts.pop() ?? '';
          for (const line of parts) {
            handlers.onStdout(line);
          }
        });

        stream.stderr.on('data', (chunk: Buffer) => {
          stderrBuf += chunk.toString('utf8');
          const parts = stderrBuf.split('\n');
          stderrBuf = parts.pop() ?? '';
          for (const line of parts) {
            handlers.onStderr(line);
          }
        });

        stream.on('close', (code: number) => {
          finish(code ?? 0);
        });
      });
    });
  }

  async runDetachedCommand(
    server: ServerRecord,
    secrets: StoredServerSecrets,
    cmd: SafeCommand,
    handlers: DetachedCommandHandlers,
  ): Promise<CommandExecResult> {
    const safeRun = handlers.runId.replace(/[^a-zA-Z0-9_-]/g, '');
    const safeNode = handlers.nodeId.replace(/[^a-zA-Z0-9_-]/g, '');
    const safeLine = renderSafeShellLine(cmd);
    const stdinB64 = Buffer.from((cmd.stdinLines ?? []).join('\n') + ((cmd.stdinLines?.length ?? 0) > 0 ? '\n' : ''), 'utf8').toString('base64');

    const { client } = await this.connect(server, secrets, false);
    let handle: DetachedLaunchInfo;
    try {
      const extraEnvLines = cmd.env
        ? Object.entries(cmd.env)
            .filter(([k]) => /^[A-Z_][A-Z0-9_]*$/.test(k))
            .map(([k, v]) => `export ${k}=${posixQuote(v)}`)
        : [];
      const runnerScript = buildDetachedRunnerScript({
        safeRun,
        safeNode,
        safeLine,
        extraEnvLines,
      });
      const runnerB64 = Buffer.from(runnerScript, 'utf8').toString('base64');

      const launchCmd = buildDetachedLaunchCommand({
        safeRun,
        safeNode,
        stdinB64,
        runnerB64,
      });

      const launchRes = await this.execSimple(client, launchCmd, 20000);
      const pidLine = launchRes.stdout.split('\n').find((l) => l.startsWith('PID:'));
      const logLine = launchRes.stdout.split('\n').find((l) => l.startsWith('LOG:'));
      const doneLine = launchRes.stdout.split('\n').find((l) => l.startsWith('DONE:'));
      const remotePid = Number(pidLine?.slice(4).trim());
      if (!Number.isInteger(remotePid) || remotePid <= 0 || !logLine || !doneLine) {
        throw new Error(`Failed to launch detached process on ${server.name}: ${launchRes.stderr || launchRes.stdout}`);
      }
      handle = {
        remotePid,
        remoteLogPath: logLine.slice(4).trim(),
        remoteDonePath: doneLine.slice(5).trim(),
      };
    } finally {
      client.end();
    }

    handlers.onLaunched?.(handle);
    return this.reattachDetachedCommand(server, secrets, handle, {
      fromLine: 0,
      onStdout: handlers.onStdout,
      onStderr: handlers.onStderr,
      signal: handlers.signal,
    });
  }

  async reattachDetachedCommand(
    server: ServerRecord,
    secrets: StoredServerSecrets,
    handle: DetachedLaunchInfo,
    handlers: ReattachHandlers,
  ): Promise<CommandExecResult> {
    const started = Date.now();
    const { client } = await this.connect(server, secrets, false);
    const startLine = Math.max(1, (handlers.fromLine ?? 0) + 1);
    let delivered = handlers.fromLine ?? 0;

    // Stream lines from log starting at startLine until exit.done exists or process disappears
    const pid = Math.floor(handle.remotePid);
    const tailScript = buildDetachedTailCommand({
      remoteLogPath: handle.remoteLogPath,
      remoteDonePath: handle.remoteDonePath,
      remotePid: pid,
      startLine,
    });

    return new Promise<CommandExecResult>((resolve, reject) => {
      let buf = '';
      let doneCode: number | null = null;
      let missingOrLost: string | null = null;
      const launchErrLines: string[] = [];
      let settled = false;

      const onAbort = () => {
        if (settled) return;
        settled = true;
        client.end();
        void this.stopRemoteProcessGroup(server, secrets, pid).catch(() => undefined);
        resolve({ exitCode: 143, durationMs: Date.now() - started, truncated: false, linesDelivered: delivered });
      };

      handlers.signal?.addEventListener('abort', onAbort, { once: true });

      client.on('error', (err) => {
        if (settled) return;
        settled = true;
        handlers.signal?.removeEventListener('abort', onAbort);
        reject(new SshDisconnectError(`SSH stream error: ${err.message}`, delivered));
      });

      client.on('close', () => {
        if (settled) return;
        settled = true;
        handlers.signal?.removeEventListener('abort', onAbort);
        if (doneCode !== null) {
          resolve({ exitCode: doneCode, durationMs: Date.now() - started, truncated: false, linesDelivered: delivered });
        } else if (missingOrLost) {
          handlers.onStderr(missingOrLost);
          resolve({ exitCode: 1, durationMs: Date.now() - started, truncated: false, linesDelivered: delivered });
        } else {
          reject(new SshDisconnectError('SSH connection closed before remote process finished', delivered));
        }
      });

      client.exec(tailScript, (err, stream) => {
        if (err) {
          if (!settled) {
            settled = true;
            handlers.signal?.removeEventListener('abort', onAbort);
            client.end();
            reject(new SshDisconnectError(`SSH exec failed: ${err.message}`, delivered));
          }
          return;
        }

        const handleLine = (line: string) => {
          const parsed = parseDetachedTailLine(line);
          if (parsed.prefixStdout) {
            delivered++;
            handlers.onStdout(parsed.prefixStdout);
          }
          if (parsed.kind === 'exit') {
            doneCode = parsed.exitCode ?? 1;
            return;
          }
          if (parsed.kind === 'err') {
            if (parsed.errMessage) launchErrLines.push(parsed.errMessage);
            return;
          }
          if (parsed.kind === 'missing') {
            missingOrLost = `Remote log ${handle.remoteLogPath} not found on ${server.name}`;
            return;
          }
          if (parsed.kind === 'lost') {
            const detail = launchErrLines.length > 0 ? ` (${launchErrLines.join(' | ')})` : '';
            missingOrLost = `Remote process ${pid} vanished without exit marker on ${server.name}${detail}`;
            return;
          }
          delivered++;
          handlers.onStdout(line);
        };

        stream.on('data', (chunk: Buffer) => {
          buf += chunk.toString('utf8');
          const parts = buf.split('\n');
          buf = parts.pop() ?? '';
          for (const line of parts) handleLine(line);
        });

        stream.on('close', () => {
          if (buf.trim()) handleLine(buf.trim());
          client.end();
        });
      });
    });
  }

  async stopRemoteProcessGroup(
    server: ServerRecord,
    secrets: StoredServerSecrets,
    remotePid: number,
    options?: { force?: boolean },
  ): Promise<void> {
    if (!Number.isInteger(remotePid) || remotePid <= 0) return;
    const { client } = await this.connect(server, secrets, false);
    try {
      const cmd = options?.force
        ? `kill -KILL -${remotePid} 2>/dev/null || kill -KILL ${remotePid} 2>/dev/null; true`
        : `kill -TERM -${remotePid} 2>/dev/null || kill -TERM ${remotePid} 2>/dev/null; sleep 1.5; kill -KILL -${remotePid} 2>/dev/null || kill -KILL ${remotePid} 2>/dev/null; true`;
      await this.execSimple(client, cmd, 10000);
    } finally {
      client.end();
    }
  }
}

export function createTransport(
  mode: 'mock' | 'ssh',
  opts?: { fast?: boolean; stepDelayMs?: number; simulateDisconnectOnce?: boolean },
): ExecutionTransport {
  const allowMock = process.env.RECONFLOW_ALLOW_MOCK === 'true' || process.env.NODE_ENV === 'test';
  if (mode === 'mock' && allowMock) {
    return new MockTransport(opts);
  }
  return new SshTransport();
}
