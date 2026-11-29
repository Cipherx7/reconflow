import crypto from 'node:crypto';
import { Client as SshClient, type ClientChannel } from 'ssh2';
import { posixQuote, renderSafeShellLine } from '../shared/safeCommand';
import type { SafeCommand, ServerRecord, ToolSpec } from '../shared/types';
import type { StoredServerSecrets } from './db';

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
}

export interface ExecutionTransport {
  readonly mode: 'mock' | 'ssh';
  testConnection(
    server: ServerRecord,
    secrets: StoredServerSecrets,
    options?: { acceptNewHostKey?: boolean },
  ): Promise<HostProbeResult>;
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
      packageManager: server.packageManager ?? 'apt',
      hasSudo: server.hasSudo ?? server.username === 'root',
    };
  }

  async checkTool(server: ServerRecord, _secrets: StoredServerSecrets, tool: ToolSpec): Promise<ToolCheckResult> {
    await sleep(this.stepDelayMs);
    const info = server.tools[tool.binary];
    if (info?.installed && info.version) {
      return { installed: true, version: info.version, path: info.path ?? `/home/reconflow/go/bin/${tool.binary}` };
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

    if (cmd.binary === 'go' || cmd.binary === 'pipx' || cmd.binary === 'apt-get' || cmd.binary === 'reconflow-fetch-release') {
      handlers.onStdout(`[mock-ssh:${server.name}] resolving package metadata...`);
      await sleep(this.stepDelayMs * 2, signal);
      handlers.onStdout(`[mock-ssh:${server.name}] downloading & verifying checksums...`);
      await sleep(this.stepDelayMs * 3, signal);
      handlers.onStdout(`[mock-ssh:${server.name}] binary installed to ~/reconflow/bin`);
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
  ): Promise<void> {
    const job = mockDetachedJobs.get(remotePid);
    if (job) {
      job.aborted = true;
      job.finished = true;
      job.exitCode = 143;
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

      case 'httpx':
        return [
          out(JSON.stringify({ url: `https://api.${domain}`, status_code: 200, title: 'API Gateway v2', tech: ['Envoy', 'Go'], host: '93.184.216.34' })),
          out(JSON.stringify({ url: `https://app.${domain}`, status_code: 200, title: 'Customer Portal', tech: ['React', 'Cloudflare'], host: '93.184.216.34' })),
          out(JSON.stringify({ url: `https://staging.${domain}`, status_code: 403, title: 'Staging Environment', tech: ['Nginx', 'Node.js'], host: '93.184.216.35' })),
          out(JSON.stringify({ url: `https://docs.${domain}`, status_code: 200, title: 'Developer Docs', tech: ['Docusaurus', 'Fastly'], host: '93.184.216.38' })),
          out(JSON.stringify({ url: `https://git.${domain}`, status_code: 200, title: 'Source Mirror', tech: ['Gitea', 'Nginx'], host: '93.184.216.41' })),
        ];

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

  private connect(
    server: ServerRecord,
    secrets: StoredServerSecrets,
    acceptNewHostKey = false,
  ): Promise<{ client: SshClient; hostKeyFingerprint: string; latencyMs: number }> {
    return new Promise((resolve, reject) => {
      const client = new SshClient();
      const started = Date.now();
      let capturedFingerprint = server.hostKeyFingerprint ?? '';
      let hostKeyError: Error | null = null;

      client.on('ready', () => {
        resolve({ client, hostKeyFingerprint: capturedFingerprint, latencyMs: Date.now() - started });
      });

      client.on('error', (err) => {
        reject(hostKeyError ?? err);
      });

      const config: Record<string, unknown> = {
        host: server.host,
        port: server.port,
        username: server.username,
        readyTimeout: 15000,
        keepaliveInterval: 10000,
        hostHash: 'sha256',
        hostVerifier: (hashedKey: string) => {
          const fp = `SHA256:${hashedKey.slice(0, 22)}`;
          capturedFingerprint = fp;
          if (!server.hostKeyFingerprint) {
            if (acceptNewHostKey) return true;
            hostKeyError = new Error(
              `Unverified SSH host key (${fp}) on ${server.name}. Confirm trust-on-first-use in Servers before executing.`,
            );
            return false;
          }
          if (server.hostKeyFingerprint !== fp) {
            hostKeyError = new Error(
              `SSH HOST KEY CHANGED on ${server.name}! Expected ${server.hostKeyFingerprint}, got ${fp}. Connection aborted to prevent MITM.`,
            );
            return false;
          }
          return true;
        },
      };

      if (server.authType === 'private_key') {
        if (secrets.secret.startsWith('preview-demo-key-placeholder-')) {
          reject(
            new Error(
              `Server "${server.name}" (${server.host}) is a built-in preview demo server with a placeholder key. Add your own server with a real SSH key in Servers, or switch Transport Mode to Mock in Settings.`,
            ),
          );
          return;
        }
        config.privateKey = secrets.secret;
        if (secrets.passphrase) config.passphrase = secrets.passphrase;
      } else {
        config.password = secrets.secret;
      }

      client.connect(config);
    });
  }

  private execSimple(client: SshClient, command: string, timeoutMs = 15000): Promise<{ stdout: string; stderr: string; code: number }> {
    return new Promise((resolve, reject) => {
      let stdout = '';
      let stderr = '';
      const timer = setTimeout(() => reject(new Error('SSH probe timed out')), timeoutMs);
      client.exec(command, (err, stream) => {
        if (err) {
          clearTimeout(timer);
          reject(err);
          return;
        }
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

  async testConnection(
    server: ServerRecord,
    secrets: StoredServerSecrets,
    options?: { acceptNewHostKey?: boolean },
  ): Promise<HostProbeResult> {
    const { client, hostKeyFingerprint, latencyMs } = await this.connect(
      server,
      secrets,
      options?.acceptNewHostKey ?? false,
    );
    try {
      const probe = await this.execSimple(
        client,
        'echo ok && uname -m && (. /etc/os-release 2>/dev/null && echo "$PRETTY_NAME" || uname -s) && (for pm in apt-get dnf yum apk pacman; do command -v $pm >/dev/null && echo $pm && break; done) && (sudo -n true 2>/dev/null && echo sudo-yes || echo sudo-no)',
      );
      const lines = probe.stdout.split('\n').map((l) => l.trim());
      return {
        ok: lines[0] === 'ok',
        latencyMs,
        hostKeyFingerprint,
        arch: lines[1] || 'x86_64',
        osInfo: lines[2] || 'Linux',
        packageManager: lines[3] || 'apt-get',
        hasSudo: lines[4] === 'sudo-yes' || server.username === 'root',
      };
    } finally {
      client.end();
    }
  }

  async checkTool(server: ServerRecord, secrets: StoredServerSecrets, tool: ToolSpec): Promise<ToolCheckResult> {
    const { client } = await this.connect(server, secrets, false);
    try {
      const envPrefix = 'export PATH="$HOME/reconflow/bin:$HOME/go/bin:$HOME/.local/bin:/usr/local/go/bin:$PATH";';
      const binQuoted = posixQuote(tool.binary);
      const verCmd = renderSafeShellLine({
        binary: tool.binary,
        args: tool.versionArgs,
        timeoutSec: 15,
        maxOutputBytes: 65536,
      });
      const res = await this.execSimple(
        client,
        `${envPrefix} BIN=$(command -v ${binQuoted} 2>/dev/null) && echo "PATH:$BIN" && (${verCmd} 2>&1 | head -n 5)`,
      );
      if (res.code !== 0 || !res.stdout.includes('PATH:')) {
        return { installed: false, version: null };
      }
      const lines = res.stdout.split('\n');
      const binPath = lines[0]?.replace('PATH:', '').trim();
      const rest = lines.slice(1).join(' ');
      const match = new RegExp(tool.versionRegex, 'i').exec(rest);
      return {
        installed: true,
        version: match?.[1] ? `v${match[1]}` : 'installed',
        path: binPath,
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
    const envPrefix = 'export PATH="$HOME/reconflow/bin:$HOME/go/bin:$HOME/.local/bin:/usr/local/go/bin:$PATH";';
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
      const envPrefix = 'export PATH="$HOME/reconflow/bin:$HOME/go/bin:$HOME/.local/bin:/usr/local/go/bin:$PATH";';
      const dirExpr = `"$HOME/reconflow/runs/${safeRun}/${safeNode}"`;
      const logExpr = `"$DIR/output.log"`;
      const doneExpr = `"$DIR/exit.done"`;
      const stdinExpr = `"$DIR/stdin.txt"`;
      const runnerExpr = `"$DIR/run.sh"`;

      const runnerScript = [
        '#!/usr/bin/env sh',
        'export PATH="$HOME/reconflow/bin:$HOME/go/bin:$HOME/.local/bin:/usr/local/go/bin:$PATH"',
        `cd ${dirExpr}`,
        `${safeLine} < ${stdinExpr} > ${logExpr} 2>&1`,
        'RC=$?',
        `echo "$RC" > ${doneExpr}`,
        'exit $RC',
      ].join('\n');
      const runnerB64 = Buffer.from(runnerScript, 'utf8').toString('base64');

      const launchCmd = [
        envPrefix,
        `DIR=${dirExpr};`,
        'mkdir -p "$DIR";',
        `printf '%s' ${posixQuote(stdinB64)} | base64 -d > ${stdinExpr};`,
        `printf '%s' ${posixQuote(runnerB64)} | base64 -d > ${runnerExpr};`,
        `chmod 700 ${runnerExpr};`,
        `: > ${logExpr};`,
        `rm -f ${doneExpr};`,
        `if command -v setsid >/dev/null 2>&1; then setsid sh ${runnerExpr} </dev/null >/dev/null 2>&1 & else nohup sh ${runnerExpr} </dev/null >/dev/null 2>&1 & fi;`,
        'PID=$!;',
        'echo "PID:$PID";',
        `echo "LOG:$DIR/output.log";`,
        `echo "DONE:$DIR/exit.done"`,
      ].join(' ');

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
    const logQ = posixQuote(handle.remoteLogPath);
    const doneQ = posixQuote(handle.remoteDonePath);
    const pid = Math.floor(handle.remotePid);
    const tailScript = [
      `if [ ! -f ${logQ} ] && [ ! -f ${doneQ} ]; then echo "__RF_MISSING__"; exit 2; fi;`,
      `tail -n +${startLine} -f ${logQ} 2>/dev/null &`,
      'TAIL_PID=$!;',
      `while [ ! -f ${doneQ} ]; do`,
      `  if ! kill -0 ${pid} 2>/dev/null; then`,
      '    sleep 0.3;',
      `    if [ ! -f ${doneQ} ]; then kill $TAIL_PID 2>/dev/null; echo "__RF_LOST__"; exit 3; fi;`,
      '    break;',
      '  fi;',
      '  sleep 0.5;',
      'done;',
      'sleep 0.2;',
      'kill $TAIL_PID 2>/dev/null;',
      `RC=$(cat ${doneQ} 2>/dev/null || echo 1);`,
      'echo "__RF_EXIT__:$RC"',
    ].join(' ');

    return new Promise<CommandExecResult>((resolve, reject) => {
      let buf = '';
      let doneCode: number | null = null;
      let missingOrLost: string | null = null;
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
          if (line.startsWith('__RF_EXIT__:')) {
            doneCode = Number(line.slice('__RF_EXIT__:'.length).trim());
            return;
          }
          if (line === '__RF_MISSING__') {
            missingOrLost = `Remote log ${handle.remoteLogPath} not found on ${server.name}`;
            return;
          }
          if (line === '__RF_LOST__') {
            missingOrLost = `Remote process ${pid} vanished without exit marker on ${server.name}`;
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
  ): Promise<void> {
    if (!Number.isInteger(remotePid) || remotePid <= 0) return;
    const { client } = await this.connect(server, secrets, false);
    try {
      await this.execSimple(
        client,
        `kill -TERM -${remotePid} 2>/dev/null || kill -TERM ${remotePid} 2>/dev/null; sleep 1.5; kill -KILL -${remotePid} 2>/dev/null || kill -KILL ${remotePid} 2>/dev/null; true`,
        10000,
      );
    } finally {
      client.end();
    }
  }
}

export function createTransport(mode: 'mock' | 'ssh', opts?: { fast?: boolean; stepDelayMs?: number; simulateDisconnectOnce?: boolean }): ExecutionTransport {
  return mode === 'ssh' ? new SshTransport() : new MockTransport(opts);
}
