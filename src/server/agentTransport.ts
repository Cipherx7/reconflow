/**
 * AgentTransport (default relay-based transport) & DirectTransport (experimental, feature-flagged off).
 *
 * Implements `ExecutionTransport` so every workflow run, tool check, and onboarding step
 * routes cleanly through either:
 *   1. AgentTransport (default — works behind NAT/firewalls via outbound WSS relay, zero SSH keys on server)
 *   2. SshTransport (private self-host only, requires ALLOW_BACKEND_SSH=true & PUBLIC_MODE=false)
 *   3. DirectTransport (experimental, feature-flagged off — browser-to-agent direct HTTPS/WSS with auto-detect)
 */

import type {
  AllowlistedTool,
  SignedAgentJob,
} from '../../packages/core/agentProtocol';
import type {
  ConnectionProbeReport,
  SafeCommand,
  ServerRecord,
  ToolSpec,
} from '../shared/types';
import { agentRelay, type AgentRelayHub } from './agentRelay';
import type { StoredServerSecrets } from './db';
import type {
  CommandExecResult,
  CommandStreamHandlers,
  ConnectionCheckOptions,
  DetachedCommandHandlers,
  DetachedLaunchInfo,
  ExecutionTransport,
  HostProbeResult,
  ReattachHandlers,
  ScriptExecOptions,
  ScriptExecResult,
  ToolCheckResult,
} from './transport';

export interface SignedJobProvider {
  getSignedJob(jobKey: string): SignedAgentJob | null;
}

/**
 * Default relay-backed ExecutionTransport.
 * Dispatches browser-signed jobs (or schedule-grant-authorized jobs) over `AgentRelayHub`.
 * Never initiates outbound connections from the backend to any user-supplied host.
 */
export class AgentTransport implements ExecutionTransport {
  readonly mode = 'agent' as const;
  private readonly relay: AgentRelayHub;
  private readonly signedJobs: Map<string, SignedAgentJob>;

  constructor(opts?: { relay?: AgentRelayHub; signedJobs?: Record<string, SignedAgentJob> }) {
    this.relay = opts?.relay ?? agentRelay;
    this.signedJobs = new Map(Object.entries(opts?.signedJobs ?? {}));
  }

  registerSignedJob(key: string, signedJob: SignedAgentJob): void {
    this.signedJobs.set(key, signedJob);
  }

  private requireSignedJob(key: string, description: string): SignedAgentJob {
    const job = this.signedJobs.get(key);
    if (!job) {
      throw new Error(
        `Missing browser-signed agent job for ${description}. The platform relay cannot forge commands — trigger this action from the browser or attach an active Schedule Grant.`,
      );
    }
    return job;
  }

  async testConnection(server: ServerRecord): Promise<HostProbeResult> {
    const connected = this.relay.isAgentConnected(server.id);
    if (!connected) {
      throw new Error(`Agent "${server.name}" is not currently connected to the relay.`);
    }
    const job = this.signedJobs.get(`health:${server.id}`);
    const started = Date.now();
    if (job) {
      const res = await this.relay.submitSignedJob(job);
      return {
        ok: res.exitCode === 0,
        latencyMs: Date.now() - started,
        hostKeyFingerprint: server.agentKeyFingerprint ?? 'agent-ed25519',
        osInfo: String(res.data?.osInfo ?? server.osInfo ?? 'Linux'),
        arch: String(res.data?.arch ?? server.arch ?? 'amd64'),
        packageManager: String(res.data?.packageManager ?? server.packageManager ?? 'apt-get'),
        hasSudo: server.agentMode === 'allow-installs',
      };
    }
    return {
      ok: true,
      latencyMs: server.latencyMs ?? 20,
      hostKeyFingerprint: server.agentKeyFingerprint ?? 'agent-ed25519',
      osInfo: server.osInfo ?? 'Linux',
      arch: server.arch ?? 'amd64',
      packageManager: server.packageManager ?? 'apt-get',
      hasSudo: server.agentMode === 'allow-installs',
    };
  }

  async runConnectionCheck(
    server: ServerRecord,
    _secrets: StoredServerSecrets,
    _options?: ConnectionCheckOptions,
  ): Promise<ConnectionProbeReport> {
    const connected = this.relay.isAgentConnected(server.id);
    const now = new Date().toISOString();
    return {
      serverId: server.id,
      ok: connected && !server.agentRevokedAt,
      checkedAt: now,
      privilegeLevel: server.agentMode === 'allow-installs' ? 'passwordless_sudo' : 'no_sudo',
      hostKeyFingerprint: server.agentKeyFingerprint ?? undefined,
      checks: [
        {
          id: 'reachability',
          label: 'Agent relay tunnel',
          description: 'Outbound WSS tunnel from agent to ReconFlow relay',
          status: connected ? 'passed' : 'failed',
          summary: connected ? 'Connected via outbound WSS' : 'Waiting for agent connection',
        },
        {
          id: 'authentication',
          label: 'Ed25519 identity',
          description: 'Challenge-response verified against enrolled agent public key',
          status: connected && !server.agentRevokedAt ? 'passed' : 'failed',
          summary: server.agentKeyFingerprint ?? 'Not enrolled',
        },
      ],
      successSummary: connected
        ? `Agent connected (${server.agentHostname ?? server.name}, ${server.osInfo ?? 'Linux'} ${server.arch ?? ''}).`
        : undefined,
      failureReason: connected ? undefined : 'Agent is currently offline.',
    };
  }

  async execScript(
    _server: ServerRecord,
    _secrets: StoredServerSecrets,
    _script: string,
    _options?: ScriptExecOptions,
  ): Promise<ScriptExecResult> {
    // By security design (B1 & B6), agents NEVER execute arbitrary shell scripts!
    throw new Error(
      'Arbitrary shell script execution is forbidden in agent mode. Use signed structured tool_install / tool_run jobs instead.',
    );
  }

  async checkTool(
    server: ServerRecord,
    _secrets: StoredServerSecrets,
    tool: ToolSpec,
  ): Promise<ToolCheckResult> {
    const cached = server.tools[tool.binary];
    if (cached?.installed && cached.version) {
      return { installed: true, version: cached.version, path: cached.path };
    }
    const sysJob = this.signedJobs.get(`system_info:${server.id}`);
    if (sysJob) {
      const res = await this.relay.submitSignedJob(sysJob);
      const toolsMap = (res.data?.tools ?? {}) as Record<string, { installed?: boolean; version?: string; path?: string }>;
      const entry = toolsMap[tool.binary];
      if (entry?.installed) {
        return { installed: true, version: entry.version ?? 'installed', path: entry.path };
      }
    }
    return { installed: false, version: null };
  }

  async runCommand(
    server: ServerRecord,
    _secrets: StoredServerSecrets,
    cmd: SafeCommand,
    handlers: CommandStreamHandlers,
  ): Promise<CommandExecResult> {
    const job = this.requireSignedJob(`tool_run:${server.id}:${cmd.binary}`, `${cmd.binary} on ${server.name}`);
    let lines = 0;
    const res = await this.relay.submitSignedJob(job, {
      onLog: (stream, line) => {
        lines++;
        if (stream === 'stderr') handlers.onStderr(line);
        else handlers.onStdout(line);
      },
    });
    return {
      exitCode: res.exitCode,
      durationMs: res.durationMs,
      truncated: Boolean(res.truncated),
      linesDelivered: lines,
    };
  }

  async runDetachedCommand(
    server: ServerRecord,
    _secrets: StoredServerSecrets,
    cmd: SafeCommand,
    handlers: DetachedCommandHandlers,
  ): Promise<CommandExecResult> {
    const key = `node:${handlers.nodeId}`;
    const job =
      this.signedJobs.get(key) ??
      this.requireSignedJob(`tool_run:${server.id}:${cmd.binary}`, `node ${handlers.nodeId} (${cmd.binary})`);

    let lines = 0;
    const res = await this.relay.submitSignedJob(job, {
      onAck: () => {
        handlers.onLaunched?.({
          remotePid: 0,
          remoteLogPath: `agent://${server.id}/jobs/${job.payload.jobId}`,
          remoteDonePath: `agent://${server.id}/jobs/${job.payload.jobId}.done`,
        });
      },
      onLog: (stream, line) => {
        lines++;
        if (stream === 'stderr') handlers.onStderr(line);
        else handlers.onStdout(line);
      },
    });
    return {
      exitCode: res.exitCode,
      durationMs: res.durationMs,
      truncated: Boolean(res.truncated),
      linesDelivered: lines,
    };
  }

  async reattachDetachedCommand(
    server: ServerRecord,
    _secrets: StoredServerSecrets,
    handle: DetachedLaunchInfo,
    handlers: ReattachHandlers,
  ): Promise<CommandExecResult> {
    const job = this.requireSignedJob(`fetch_result:${server.id}:${handle.remoteLogPath}`, 'reattach agent job');
    let lines = 0;
    const res = await this.relay.submitSignedJob(job, {
      onLog: (stream, line) => {
        lines++;
        if (stream === 'stderr') handlers.onStderr(line);
        else handlers.onStdout(line);
      },
    });
    return {
      exitCode: res.exitCode,
      durationMs: res.durationMs,
      truncated: Boolean(res.truncated),
      linesDelivered: lines,
    };
  }

  async stopRemoteProcessGroup(
    server: ServerRecord,
    _secrets: StoredServerSecrets,
    _remotePid: number,
  ): Promise<void> {
    const cancelJob = this.signedJobs.get(`cancel:${server.id}`);
    if (cancelJob) {
      await this.relay.submitSignedJob(cancelJob);
    }
  }
}

/**
 * Experimental DirectTransport (feature-flagged off by default: ENABLE_DIRECT_TRANSPORT=false).
 * Browsers cannot speak SSH; DirectTransport means browser-to-agent over HTTPS/WSS when the
 * agent exposes a TLS listener on a user-owned domain with a valid certificate.
 */
export interface DirectTransportProbe {
  enabled: boolean;
  reachable: boolean;
  endpointUrl: string | null;
  fallbackReason: string;
}

export async function probeDirectAgentEndpoint(
  endpointUrl: string | null,
  featureEnabled: boolean,
): Promise<DirectTransportProbe> {
  if (!featureEnabled) {
    return {
      enabled: false,
      reachable: false,
      endpointUrl: null,
      fallbackReason: 'DirectTransport is experimental and disabled by default (using Relay).',
    };
  }
  if (!endpointUrl || !endpointUrl.startsWith('https://')) {
    return {
      enabled: true,
      reachable: false,
      endpointUrl,
      fallbackReason: 'DirectTransport requires a valid https:// agent domain with a trusted TLS certificate.',
    };
  }
  return {
    enabled: true,
    reachable: false,
    endpointUrl,
    fallbackReason: 'Browser auto-detection probes the direct HTTPS endpoint client-side and falls back to Relay if unreachable.',
  };
}

export function mapToolBinaryToAllowlisted(binary: string): AllowlistedTool | null {
  const allowed: Record<string, AllowlistedTool> = {
    subfinder: 'subfinder',
    amass: 'amass',
    gau: 'gau',
    nuclei: 'nuclei',
    dnsrecon: 'dnsrecon',
    httpx: 'httpx',
    theHarvester: 'theHarvester',
  };
  return allowed[binary] ?? null;
}
