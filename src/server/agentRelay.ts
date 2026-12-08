/**
 * ReconFlow Agent Relay (Track B, Sections B3, B4, B5, B10).
 *
 * Outbound-only WebSocket relay mounted at `wss://<host>/agent/connect`:
 * - Agents connect OUTWARD to the relay; the relay NEVER initiates outbound connections.
 * - Authenticates agents via Ed25519 challenge-response (`hello` -> `challenge` -> `auth` -> `auth_ok`).
 * - Immediately rejects & disconnects revoked agents.
 * - Routes browser-signed jobs to connected agents (or queues them until expiresAt when briefly offline).
 * - Enforces frame size limits, per-IP and per-agent rate limits, per-workspace connection caps,
 *   20s heartbeats, sequence-numbered acks (`seq`), and zero secret/argument logging.
 */

import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import type http from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';
import {
  MAX_RELAY_MESSAGE_BYTES,
  MIN_SUPPORTED_AGENT_VERSION,
  RELAY_PROTOCOL_VERSION,
  RelayEnvelopeSchema,
  validateAgentJobArgs,
  type RelayEnvelope,
  type SignedAgentJob,
} from '../../packages/core/agentProtocol';
import { db } from './db';

const HEARTBEAT_INTERVAL_MS = 20_000;
const CHALLENGE_TTL_MS = 30_000;
const MAX_AGENTS_PER_WORKSPACE = 25;
const MAX_MESSAGES_PER_MIN_PER_AGENT = 20_000;
const MAX_CONNECTIONS_PER_IP_PER_MIN = 60;
const MAX_QUEUED_JOBS_PER_SERVER = 50;

export interface AgentJobExecutionCallbacks {
  onAck?: (seq: number) => void;
  onLog?: (stream: 'stdout' | 'stderr', line: string, seq: number) => void;
  onProgress?: (percent: number | null, message: string, seq: number) => void;
  onResult?: (result: AgentJobResultPayload) => void;
  onError?: (message: string) => void;
  timeoutMs?: number;
}

export interface AgentJobResultPayload {
  jobId: string;
  exitCode: number;
  durationMs: number;
  truncated?: boolean;
  data?: Record<string, unknown>;
  stderrTail?: string[];
  error?: string;
}

interface PendingJobTracker {
  jobId: string;
  serverId: string;
  signedJob: SignedAgentJob;
  startedAtMs: number;
  expiresAtMs: number;
  maxHardDeadlineMs: number;
  idleTimeoutMs: number;
  acked: boolean;
  logCount: number;
  callbacks: AgentJobExecutionCallbacks;
  resolve: (result: AgentJobResultPayload) => void;
  reject: (err: Error) => void;
  lastAckSeq: number;
  timeoutTimer?: ReturnType<typeof setTimeout>;
}

interface ActiveAgentSocket {
  ws: WebSocket;
  serverId: string;
  workspaceId: string;
  agentVersion: string;
  connectedAt: number;
  lastPongAt: number;
  msgWindowStartMs: number;
  msgCountInWindow: number;
  rateLimitNotifiedInWindow: boolean;
  outSeq: number;
  lastReceivedSeq: number;
}

export interface AgentStatusEvent {
  serverId: string;
  workspaceId: string;
  state: 'waiting' | 'connected' | 'authenticated' | 'disconnected' | 'revoked';
  agentVersion?: string;
  latencyMs?: number;
  ts: string;
}

export function verifyEd25519Signature(
  publicKeyPemOrRawBase64: string,
  message: string,
  signatureBase64Url: string,
): boolean {
  try {
    let keyObj: crypto.KeyObject;
    if (publicKeyPemOrRawBase64.includes('BEGIN PUBLIC KEY')) {
      keyObj = crypto.createPublicKey(publicKeyPemOrRawBase64);
    } else {
      const raw = Buffer.from(publicKeyPemOrRawBase64, 'base64url');
      // Wrap 32-byte raw Ed25519 public key into SPKI DER (RFC 8410)
      const spkiPrefix = Buffer.from('302a300506032b6570032100', 'hex');
      const spki = raw.length === 32 ? Buffer.concat([spkiPrefix, raw]) : raw;
      keyObj = crypto.createPublicKey({ key: spki, format: 'der', type: 'spki' });
    }
    const sigBytes = Buffer.from(signatureBase64Url, 'base64url');
    return crypto.verify(null, Buffer.from(message, 'utf8'), keyObj, sigBytes);
  } catch {
    return false;
  }
}

/**
 * Verifies an ECDSA P-256 signature (IEEE P1363 raw 64-byte r||s, base64url encoded)
 * against a workspace SPKI PEM public key.
 */
export function verifyEcdsaP256Signature(
  publicKeyPem: string,
  canonicalPayload: string,
  signatureBase64Url: string,
): boolean {
  try {
    const keyObj = crypto.createPublicKey(publicKeyPem);
    const sigBytes = Buffer.from(signatureBase64Url, 'base64url');
    return crypto.verify(
      'sha256',
      Buffer.from(canonicalPayload, 'utf8'),
      { key: keyObj, dsaEncoding: 'ieee-p1363' },
      sigBytes,
    );
  } catch {
    return false;
  }
}

export class AgentRelayHub {
  private wss: WebSocketServer | null = null;
  private readonly connections = new Map<string, ActiveAgentSocket>();
  private readonly workspaceCounts = new Map<string, Set<string>>();
  private readonly pendingJobs = new Map<string, PendingJobTracker>();
  private readonly offlineQueue = new Map<string, PendingJobTracker[]>();
  private readonly ipConnectBuckets = new Map<string, number[]>();
  private readonly statusBus = new EventEmitter();
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;

  constructor() {
    this.statusBus.setMaxListeners(200);
  }

  attach(httpServer: http.Server): void {
    if (this.wss) return;
    this.wss = new WebSocketServer({
      noServer: true,
      maxPayload: MAX_RELAY_MESSAGE_BYTES,
    });

    httpServer.on('upgrade', (req, socket, head) => {
      const urlPath = (req.url || '').split('?')[0];
      if (urlPath !== '/agent/connect') {
        return; // Allow Vite or other upgrade handlers to process non-relay upgrades
      }

      const ip = req.socket.remoteAddress || 'unknown';
      if (!this.allowIpConnect(ip)) {
        socket.write('HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }

      this.wss!.handleUpgrade(req, socket, head, (ws) => {
        this.handleSocket(ws, ip);
      });
    });

    this.heartbeatTimer = setInterval(() => this.runHeartbeatSweep(), HEARTBEAT_INTERVAL_MS);
    this.heartbeatTimer.unref?.();
  }

  close(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    for (const active of this.connections.values()) {
      try {
        active.ws.close(1001, 'Relay shutting down');
      } catch {
        // ignore
      }
    }
    this.connections.clear();
    this.workspaceCounts.clear();
    if (this.wss) {
      this.wss.close();
      this.wss = null;
    }
  }

  subscribeServerStatus(serverId: string, listener: (evt: AgentStatusEvent) => void): () => void {
    const channel = `agent:${serverId}`;
    this.statusBus.on(channel, listener);
    return () => this.statusBus.off(channel, listener);
  }

  isAgentConnected(serverId: string): boolean {
    const active = this.connections.get(serverId);
    return Boolean(active && active.ws.readyState === WebSocket.OPEN);
  }

  getConnectedAgentInfo(serverId: string): { connected: boolean; agentVersion?: string; connectedAt?: number } {
    const active = this.connections.get(serverId);
    if (!active || active.ws.readyState !== WebSocket.OPEN) {
      return { connected: false };
    }
    return {
      connected: true,
      agentVersion: active.agentVersion,
      connectedAt: active.connectedAt,
    };
  }

  /**
   * Immediately drops an agent's connection when revoked or rotated.
   */
  disconnectAndRevoke(serverId: string, reason = 'Agent revoked by workspace operator'): void {
    const active = this.connections.get(serverId);
    if (active) {
      this.sendEnvelope(active.ws, {
        v: RELAY_PROTOCOL_VERSION,
        type: 'error',
        id: `err-${crypto.randomBytes(6).toString('hex')}`,
        serverId,
        seq: ++active.outSeq,
        ts: new Date().toISOString(),
        payload: { code: 'REVOKED', message: reason },
      });
      try {
        active.ws.close(4003, reason);
      } catch {
        // ignore
      }
      this.cleanupConnection(active);
      this.emitStatus({
        serverId,
        workspaceId: active.workspaceId,
        state: 'revoked',
        ts: new Date().toISOString(),
      });
    }

    // Fail any queued or in-flight jobs for this server
    const queued = this.offlineQueue.get(serverId) ?? [];
    this.offlineQueue.delete(serverId);
    for (const tracker of queued) {
      this.failPendingTracker(tracker, reason);
    }
    for (const tracker of this.pendingJobs.values()) {
      if (tracker.serverId === serverId) {
        this.failPendingTracker(tracker, reason);
      }
    }
  }

  /**
   * Submits a browser-signed job to an agent (or queues it until expiresAt if briefly offline).
   * Idempotent by jobId.
   */
  submitSignedJob(
    signedJob: SignedAgentJob,
    callbacks: AgentJobExecutionCallbacks = {},
  ): Promise<AgentJobResultPayload> {
    const payload = signedJob.payload;
    const verdict = validateAgentJobArgs(payload);
    if (!verdict.ok) {
      return Promise.reject(new Error(`Job rejected by relay allowlist: ${verdict.reason}`));
    }

    const server = db.getServerByIdAnyWorkspace(payload.serverId);
    if (!server || server.connectionType !== 'agent') {
      return Promise.reject(new Error(`Agent server "${payload.serverId}" not found.`));
    }
    if (server.agentRevokedAt) {
      return Promise.reject(new Error(`Server "${server.name}" has been revoked. Rotate key or re-enroll to use it.`));
    }

    // Idempotent check by jobId
    const existing = this.pendingJobs.get(payload.jobId);
    if (existing) {
      return new Promise((resolve, reject) => {
        const origResolve = existing.resolve;
        const origReject = existing.reject;
        existing.resolve = (res) => {
          origResolve(res);
          resolve(res);
        };
        existing.reject = (err) => {
          origReject(err);
          reject(err);
        };
      });
    }

    const expiresAtMs = Date.parse(payload.expiresAt);
    const now = Date.now();
    if (!Number.isFinite(expiresAtMs) || expiresAtMs <= now) {
      return Promise.reject(new Error('Signed job has already expired.'));
    }

    return new Promise<AgentJobResultPayload>((resolve, reject) => {
      const isLongInstall =
        payload.type === 'tool_install' ||
        payload.type === 'tool_update' ||
        payload.type === 'nuclei_templates_update';
      const baseWaitMs = Math.max(5_000, Math.min(3_600_000, expiresAtMs - now + 60_000));
      const toolRunTimeoutSec =
        payload.type === 'tool_run' && typeof payload.args?.timeoutSec === 'number'
          ? Math.max(30, Math.min(3600, payload.args.timeoutSec))
          : 0;
      const requestedCeilingMs = Math.max(
        callbacks.timeoutMs ?? 0,
        toolRunTimeoutSec > 0 ? (toolRunTimeoutSec + 60) * 1000 : 0,
      );
      const hardCeilingMs = Math.max(
        isLongInstall ? Math.max(baseWaitMs, 25 * 60 * 1000) : baseWaitMs,
        Math.min(3_660_000, requestedCeilingMs),
      );
      const idleTimeoutMs = isLongInstall ? 8 * 60 * 1000 : hardCeilingMs;

      const tracker: PendingJobTracker = {
        jobId: payload.jobId,
        serverId: payload.serverId,
        signedJob,
        startedAtMs: now,
        expiresAtMs,
        maxHardDeadlineMs: now + hardCeilingMs,
        idleTimeoutMs,
        acked: false,
        logCount: 0,
        callbacks,
        resolve,
        reject,
        lastAckSeq: 0,
      };

      this.armJobWatchdog(tracker);
      this.pendingJobs.set(payload.jobId, tracker);

      const active = this.connections.get(payload.serverId);
      if (active && active.ws.readyState === WebSocket.OPEN) {
        this.dispatchTrackerToAgent(active, tracker);
      } else {
        const q = this.offlineQueue.get(payload.serverId) ?? [];
        if (q.length >= MAX_QUEUED_JOBS_PER_SERVER) {
          this.failPendingTracker(tracker, 'Server offline job queue is full (max 50 pending jobs)');
          return;
        }
        tracker.callbacks.onLog?.(
          'stderr',
          `Agent "${server.name}" is currently offline — queued job ${payload.jobId} and waiting for reconnect...`,
          0,
        );
        q.push(tracker);
        this.offlineQueue.set(payload.serverId, q);
      }
    });
  }

  private armJobWatchdog(tracker: PendingJobTracker): void {
    if (tracker.timeoutTimer) clearTimeout(tracker.timeoutTimer);
    const remainingHardMs = tracker.maxHardDeadlineMs - Date.now();
    if (remainingHardMs <= 0) {
      this.failPendingTracker(tracker, this.formatTimeoutMessage(tracker));
      return;
    }
    const waitMs = Math.max(1_000, Math.min(tracker.idleTimeoutMs, remainingHardMs));
    tracker.timeoutTimer = setTimeout(() => {
      if (this.pendingJobs.has(tracker.jobId)) {
        this.failPendingTracker(tracker, this.formatTimeoutMessage(tracker));
      }
    }, waitMs);
    tracker.timeoutTimer.unref?.();
  }

  private formatTimeoutMessage(tracker: PendingJobTracker): string {
    const connected = this.isAgentConnected(tracker.serverId);
    if (!connected) {
      return `Job ${tracker.jobId} timed out waiting for agent response (agent is offline — verify "sudo systemctl status reconflow-agent" on the server).`;
    }
    if (!tracker.acked) {
      return `Job ${tracker.jobId} timed out waiting for agent acknowledgment (verify agent version matches relay protocol; inspect "sudo journalctl -u reconflow-agent -n 40").`;
    }
    return `Job ${tracker.jobId} timed out waiting for agent completion after ${tracker.logCount} log line(s).`;
  }

  private dispatchTrackerToAgent(active: ActiveAgentSocket, tracker: PendingJobTracker): void {
    if (Date.now() > tracker.expiresAtMs) {
      this.failPendingTracker(tracker, 'Queued job expired before agent reconnected');
      return;
    }
    this.sendEnvelope(active.ws, {
      v: RELAY_PROTOCOL_VERSION,
      type: 'job',
      id: tracker.jobId,
      serverId: active.serverId,
      seq: ++active.outSeq,
      ts: new Date().toISOString(),
      payload: tracker.signedJob,
    });
  }

  private failPendingTracker(tracker: PendingJobTracker, reason: string): void {
    if (tracker.timeoutTimer) clearTimeout(tracker.timeoutTimer);
    this.pendingJobs.delete(tracker.jobId);
    tracker.callbacks.onError?.(reason);
    tracker.reject(new Error(reason));
  }

  private allowIpConnect(ip: string): boolean {
    const now = Date.now();
    const cutoff = now - 60_000;
    const recent = (this.ipConnectBuckets.get(ip) ?? []).filter((t) => t > cutoff);
    if (recent.length >= MAX_CONNECTIONS_PER_IP_PER_MIN) return false;
    recent.push(now);
    this.ipConnectBuckets.set(ip, recent);
    return true;
  }

  private emitStatus(evt: AgentStatusEvent): void {
    this.statusBus.emit(`agent:${evt.serverId}`, evt);
  }

  private sendEnvelope(ws: WebSocket, env: RelayEnvelope): void {
    if (ws.readyState !== WebSocket.OPEN) return;
    try {
      ws.send(JSON.stringify(env));
    } catch {
      // socket closing
    }
  }

  private handleSocket(ws: WebSocket, _ip: string): void {
    let authedSocket: ActiveAgentSocket | null = null;
    let pendingChallenge: { serverId: string; nonce: string; agentVersion: string; expiresAt: number } | null = null;

    const authDeadline = setTimeout(() => {
      if (!authedSocket) {
        try {
          ws.close(4001, 'Authentication timeout');
        } catch {
          // ignore
        }
      }
    }, CHALLENGE_TTL_MS);
    authDeadline.unref?.();

    ws.on('message', (rawData) => {
      const text = typeof rawData === 'string' ? rawData : rawData.toString('utf8');
      if (Buffer.byteLength(text, 'utf8') > MAX_RELAY_MESSAGE_BYTES) {
        ws.close(1009, 'Message exceeds max frame size');
        return;
      }

      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(text);
      } catch {
        ws.close(1003, 'Invalid JSON envelope');
        return;
      }

      const envRes = RelayEnvelopeSchema.safeParse(parsedJson);
      if (!envRes.success) {
        this.sendEnvelope(ws, {
          v: RELAY_PROTOCOL_VERSION,
          type: 'error',
          id: `err-${crypto.randomBytes(4).toString('hex')}`,
          serverId: authedSocket?.serverId ?? '',
          seq: 0,
          ts: new Date().toISOString(),
          payload: { code: 'INVALID_ENVELOPE', message: 'Malformed relay envelope' },
        });
        return;
      }
      const env = envRes.data;

      // Rate-limit high-volume streaming frames (log/progress) per agent using an O(1) 60s window.
      // Control and completion frames (result, job_ack, ping, pong, error) are NEVER dropped by log bursts.
      if (authedSocket && (env.type === 'log' || env.type === 'progress')) {
        const now = Date.now();
        if (now - authedSocket.msgWindowStartMs >= 60_000) {
          authedSocket.msgWindowStartMs = now;
          authedSocket.msgCountInWindow = 0;
          authedSocket.rateLimitNotifiedInWindow = false;
        }
        if (authedSocket.msgCountInWindow >= MAX_MESSAGES_PER_MIN_PER_AGENT) {
          if (!authedSocket.rateLimitNotifiedInWindow) {
            authedSocket.rateLimitNotifiedInWindow = true;
            this.sendEnvelope(ws, {
              v: RELAY_PROTOCOL_VERSION,
              type: 'error',
              id: env.id,
              serverId: authedSocket.serverId,
              seq: ++authedSocket.outSeq,
              ts: new Date().toISOString(),
              payload: { code: 'RATE_LIMITED', message: 'Per-agent streaming log rate limit exceeded' },
            });
          }
          return;
        }
        authedSocket.msgCountInWindow += 1;
      }

      // ---- Unauthenticated Handshake: hello -> challenge -> auth -> auth_ok ----
      if (!authedSocket) {
        if (env.type === 'hello') {
          const hello = (env.payload ?? {}) as { serverId?: string; agentVersion?: string };
          const serverId = String(hello.serverId || env.serverId || '').trim();
          const agentVersion = String(hello.agentVersion || '0.1.0').trim();
          const server = db.getServerByIdAnyWorkspace(serverId);
          if (!server || server.connectionType !== 'agent' || !server.agentPublicKey) {
            ws.close(4004, 'Unknown or unenrolled agent server');
            return;
          }
          if (server.agentRevokedAt) {
            ws.close(4003, 'Agent key has been revoked');
            return;
          }

          this.emitStatus({
            serverId,
            workspaceId: server.workspaceId,
            state: 'connected',
            agentVersion,
            ts: new Date().toISOString(),
          });

          const nonce = crypto.randomBytes(32).toString('base64url');
          pendingChallenge = {
            serverId,
            nonce,
            agentVersion,
            expiresAt: Date.now() + CHALLENGE_TTL_MS,
          };

          this.sendEnvelope(ws, {
            v: RELAY_PROTOCOL_VERSION,
            type: 'challenge',
            id: env.id,
            serverId,
            seq: 1,
            ts: new Date().toISOString(),
            payload: {
              nonce,
              minAgentVersion: MIN_SUPPORTED_AGENT_VERSION,
            },
          });
          return;
        }

        if (env.type === 'auth') {
          if (!pendingChallenge || Date.now() > pendingChallenge.expiresAt) {
            ws.close(4001, 'Challenge expired or missing');
            return;
          }
          const authPayload = (env.payload ?? {}) as { signature?: string };
          const server = db.getServerByIdAnyWorkspace(pendingChallenge.serverId);
          if (!server || !server.agentPublicKey || server.agentRevokedAt) {
            ws.close(4003, 'Agent revoked or missing key');
            return;
          }

          const messageToVerify = `reconflow-auth-v1:${pendingChallenge.serverId}:${pendingChallenge.nonce}`;
          const valid = verifyEd25519Signature(
            server.agentPublicKey,
            messageToVerify,
            String(authPayload.signature || ''),
          );
          if (!valid) {
            ws.close(4003, 'Invalid Ed25519 challenge signature');
            return;
          }

          // Enforce per-workspace connection cap
          const wsSet = this.workspaceCounts.get(server.workspaceId) ?? new Set<string>();
          if (!wsSet.has(server.id) && wsSet.size >= MAX_AGENTS_PER_WORKSPACE) {
            ws.close(4008, `Workspace agent connection cap (${MAX_AGENTS_PER_WORKSPACE}) reached`);
            return;
          }

          // Replace any stale socket for the same serverId cleanly
          const prev = this.connections.get(server.id);
          if (prev && prev.ws !== ws) {
            try {
              prev.ws.close(4000, 'Replaced by newer agent connection');
            } catch {
              // ignore
            }
          }

          clearTimeout(authDeadline);
          authedSocket = {
            ws,
            serverId: server.id,
            workspaceId: server.workspaceId,
            agentVersion: pendingChallenge.agentVersion,
            connectedAt: Date.now(),
            lastPongAt: Date.now(),
            msgWindowStartMs: Date.now(),
            msgCountInWindow: 0,
            rateLimitNotifiedInWindow: false,
            outSeq: 1,
            lastReceivedSeq: 0,
          };
          this.connections.set(server.id, authedSocket);
          wsSet.add(server.id);
          this.workspaceCounts.set(server.workspaceId, wsSet);

          db.setAgentConnectionState(server.id, true, { agentVersion: pendingChallenge.agentVersion });
          this.sendEnvelope(ws, {
            v: RELAY_PROTOCOL_VERSION,
            type: 'auth_ok',
            id: env.id,
            serverId: server.id,
            seq: ++authedSocket.outSeq,
            ts: new Date().toISOString(),
            payload: {
              serverId: server.id,
              heartbeatSec: Math.floor(HEARTBEAT_INTERVAL_MS / 1000),
              minAgentVersion: MIN_SUPPORTED_AGENT_VERSION,
            },
          });

          this.emitStatus({
            serverId: server.id,
            workspaceId: server.workspaceId,
            state: 'authenticated',
            agentVersion: pendingChallenge.agentVersion,
            ts: new Date().toISOString(),
          });

          // Drain any queued jobs waiting for this agent to reconnect
          const queued = this.offlineQueue.get(server.id) ?? [];
          if (queued.length > 0) {
            this.offlineQueue.delete(server.id);
            for (const tracker of queued) {
              this.dispatchTrackerToAgent(authedSocket, tracker);
            }
          }
          return;
        }

        ws.close(4001, 'Expected hello/auth handshake first');
        return;
      }

      // ---- Authenticated Message Routing ----
      this.handleAuthenticatedMessage(authedSocket, env);
    });

    ws.on('close', () => {
      clearTimeout(authDeadline);
      if (authedSocket) {
        this.cleanupConnection(authedSocket);
      }
    });

    ws.on('error', () => {
      clearTimeout(authDeadline);
      if (authedSocket) {
        this.cleanupConnection(authedSocket);
      }
    });
  }

  private handleAuthenticatedMessage(active: ActiveAgentSocket, env: RelayEnvelope): void {
    active.lastPongAt = Date.now();

    if (env.type === 'pong') {
      const p = (env.payload ?? {}) as { sentAtMs?: number };
      if (typeof p.sentAtMs === 'number') {
        const latencyMs = Math.max(1, Math.round(Date.now() - p.sentAtMs));
        db.setAgentConnectionState(active.serverId, true, { latencyMs });
      }
      return;
    }

    if (env.type === 'ping') {
      this.sendEnvelope(active.ws, {
        v: RELAY_PROTOCOL_VERSION,
        type: 'pong',
        id: env.id,
        serverId: active.serverId,
        seq: ++active.outSeq,
        ts: new Date().toISOString(),
        payload: env.payload ?? {},
      });
      return;
    }

    // Sequence deduplication & relay ack
    if (env.seq > 0) {
      if (env.seq <= active.lastReceivedSeq && (env.type === 'log' || env.type === 'progress')) {
        // Already received before reconnect — still send ack so agent trims its disk buffer
        this.sendEnvelope(active.ws, {
          v: RELAY_PROTOCOL_VERSION,
          type: 'job_ack',
          id: env.id,
          serverId: active.serverId,
          seq: env.seq,
          ts: new Date().toISOString(),
          payload: { ackSeq: env.seq, duplicate: true },
        });
        return;
      }
      active.lastReceivedSeq = Math.max(active.lastReceivedSeq, env.seq);
    }

    const payload = (env.payload ?? {}) as Record<string, unknown>;
    const jobId = String(payload.jobId || env.id || '');
    const tracker = this.pendingJobs.get(jobId);

    // Send seq ack back to agent for reliable log/result delivery
    if (env.type === 'log' || env.type === 'progress' || env.type === 'result') {
      this.sendEnvelope(active.ws, {
        v: RELAY_PROTOCOL_VERSION,
        type: 'job_ack',
        id: env.id,
        serverId: active.serverId,
        seq: env.seq,
        ts: new Date().toISOString(),
        payload: { ackSeq: env.seq, jobId },
      });
    }

    if (!tracker) return;

    if (env.type === 'job_ack') {
      tracker.acked = true;
      tracker.lastAckSeq = env.seq;
      this.armJobWatchdog(tracker);
      tracker.callbacks.onAck?.(env.seq);
      return;
    }

    if (env.type === 'log') {
      const stream = payload.stream === 'stderr' ? 'stderr' : 'stdout';
      const line = typeof payload.line === 'string' ? payload.line : '';
      tracker.acked = true;
      tracker.logCount += 1;
      this.armJobWatchdog(tracker);
      tracker.callbacks.onLog?.(stream, line, env.seq);
      return;
    }

    if (env.type === 'progress') {
      const pct = typeof payload.percent === 'number' ? payload.percent : null;
      const msg = typeof payload.message === 'string' ? payload.message : '';
      tracker.acked = true;
      this.armJobWatchdog(tracker);
      tracker.callbacks.onProgress?.(pct, msg, env.seq);
      return;
    }

    if (env.type === 'result') {
      if (tracker.timeoutTimer) clearTimeout(tracker.timeoutTimer);
      this.pendingJobs.delete(jobId);
      const result: AgentJobResultPayload = {
        jobId,
        exitCode: typeof payload.exitCode === 'number' ? payload.exitCode : 0,
        durationMs: typeof payload.durationMs === 'number' ? payload.durationMs : 0,
        truncated: Boolean(payload.truncated),
        data: (payload.data as Record<string, unknown>) ?? undefined,
        stderrTail: Array.isArray(payload.stderrTail) ? (payload.stderrTail as string[]) : undefined,
        error: typeof payload.error === 'string' ? payload.error : undefined,
      };
      tracker.callbacks.onResult?.(result);
      tracker.resolve(result);
      return;
    }

    if (env.type === 'error') {
      const msg = typeof payload.message === 'string' ? payload.message : 'Agent rejected job';
      this.failPendingTracker(tracker, msg);
    }
  }

  private cleanupConnection(active: ActiveAgentSocket): void {
    const current = this.connections.get(active.serverId);
    if (current === active) {
      this.connections.delete(active.serverId);
      const wsSet = this.workspaceCounts.get(active.workspaceId);
      wsSet?.delete(active.serverId);
      db.setAgentConnectionState(active.serverId, false);
      this.emitStatus({
        serverId: active.serverId,
        workspaceId: active.workspaceId,
        state: 'disconnected',
        ts: new Date().toISOString(),
      });
    }
  }

  private runHeartbeatSweep(): void {
    const now = Date.now();
    for (const active of this.connections.values()) {
      if (now - active.lastPongAt > HEARTBEAT_INTERVAL_MS * 3) {
        try {
          active.ws.terminate();
        } catch {
          // ignore
        }
        this.cleanupConnection(active);
        continue;
      }
      this.sendEnvelope(active.ws, {
        v: RELAY_PROTOCOL_VERSION,
        type: 'ping',
        id: `ping-${crypto.randomBytes(4).toString('hex')}`,
        serverId: active.serverId,
        seq: ++active.outSeq,
        ts: new Date().toISOString(),
        payload: { sentAtMs: now },
      });
    }
  }
}

export const agentRelay = new AgentRelayHub();
