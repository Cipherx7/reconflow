/**
 * PostgreSQL Real-Time Event Hub (SSE / WebSocket fan-out).
 *
 * - Single instance: immediate in-process delivery via EventEmitter.
 * - Multi-instance: publishes JSON notifications via `NOTIFY reconflow_events, $1`
 *   and listens via a dedicated PostgreSQL `LISTEN reconflow_events` client.
 * - Resilience: automatic reconnect with exponential backoff + optional polling
 *   fallback callback if the dedicated LISTEN connection drops.
 */

import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import pg from 'pg';
import type { Realtime, RealtimeEvent } from '../../../packages/core/providers';

const NOTIFY_CHANNEL = 'reconflow_events';
const MAX_NOTIFY_PAYLOAD_BYTES = 7500; // PostgreSQL NOTIFY limit is 8000 bytes

export interface NotifyTransport {
  notify(channel: string, payload: string): Promise<void>;
  subscribe(channel: string, onPayload: (payload: string) => void): Promise<() => Promise<void>>;
}

export interface PostgresRealtimeOptions {
  /** Dedicated connection string for LISTEN/NOTIFY (optional when using custom transport). */
  databaseUrl?: string;
  ssl?: false | { rejectUnauthorized: boolean };
  /** Pool used for issuing NOTIFY statements. */
  pool?: pg.Pool;
  /** Injectable transport for multi-instance unit testing without a live Postgres socket. */
  transport?: NotifyTransport;
  /** Optional polling fallback invoked while LISTEN client is reconnecting. */
  onFallbackPoll?: () => Promise<void> | void;
  fallbackPollIntervalMs?: number;
}

export class PostgresRealtimeHub implements Realtime {
  readonly engine = 'postgresql' as const;
  readonly instanceId = `rf-${crypto.randomBytes(6).toString('hex')}`;

  private readonly emitter = new EventEmitter();
  private readonly pool?: pg.Pool;
  private readonly databaseUrl?: string;
  private readonly ssl?: false | { rejectUnauthorized: boolean };
  private readonly transport?: NotifyTransport;
  private readonly onFallbackPoll?: () => Promise<void> | void;
  private readonly fallbackPollIntervalMs: number;

  private listenClient: pg.Client | null = null;
  private transportUnsub: (() => Promise<void>) | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private fallbackTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectAttempt = 0;
  private closed = false;
  private connected = false;

  constructor(options: PostgresRealtimeOptions = {}) {
    this.emitter.setMaxListeners(500);
    this.pool = options.pool;
    this.databaseUrl = options.databaseUrl;
    this.ssl = options.ssl;
    this.transport = options.transport;
    this.onFallbackPoll = options.onFallbackPoll;
    this.fallbackPollIntervalMs = options.fallbackPollIntervalMs ?? 3000;
  }

  async start(): Promise<void> {
    if (this.closed) return;
    if (this.transport) {
      this.transportUnsub = await this.transport.subscribe(NOTIFY_CHANNEL, (raw) => {
        this.handleRemotePayload(raw);
      });
      this.connected = true;
      return;
    }
    if (!this.databaseUrl) {
      // Single-instance in-memory mode (no external PG URL provided)
      return;
    }
    await this.connectListenClient();
  }

  isListening(): boolean {
    return this.connected;
  }

  private async connectListenClient(): Promise<void> {
    if (this.closed || !this.databaseUrl) return;

    const client = new pg.Client({
      connectionString: this.databaseUrl,
      ssl: this.ssl,
      application_name: `reconflow-listen-${this.instanceId}`,
    });

    client.on('notification', (msg) => {
      if (msg.channel === NOTIFY_CHANNEL && msg.payload) {
        this.handleRemotePayload(msg.payload);
      }
    });

    client.on('error', (err) => {
      console.warn('[ReconFlow] PostgreSQL LISTEN client error; activating polling fallback:', err.message);
      this.connected = false;
      this.startFallbackPolling();
      this.scheduleReconnect();
    });

    client.on('end', () => {
      if (!this.closed) {
        this.connected = false;
        this.startFallbackPolling();
        this.scheduleReconnect();
      }
    });

    try {
      await client.connect();
      await client.query(`LISTEN ${NOTIFY_CHANNEL}`);
      this.listenClient = client;
      this.connected = true;
      this.reconnectAttempt = 0;
      this.stopFallbackPolling();
    } catch (err) {
      try {
        await client.end();
      } catch {
        // ignore
      }
      console.warn(
        '[ReconFlow] Could not establish PostgreSQL LISTEN connection; using polling fallback:',
        err instanceof Error ? err.message : String(err),
      );
      this.connected = false;
      this.startFallbackPolling();
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect(): void {
    if (this.closed || this.reconnectTimer) return;
    const delayMs = Math.min(30_000, 1000 * Math.pow(2, this.reconnectAttempt));
    this.reconnectAttempt += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connectListenClient();
    }, delayMs);
    this.reconnectTimer.unref?.();
  }

  private startFallbackPolling(): void {
    if (this.closed || !this.onFallbackPoll || this.fallbackTimer) return;
    this.fallbackTimer = setInterval(() => {
      void Promise.resolve(this.onFallbackPoll?.()).catch(() => {
        // polling errors ignored; next tick retries
      });
    }, this.fallbackPollIntervalMs);
    this.fallbackTimer.unref?.();
  }

  private stopFallbackPolling(): void {
    if (!this.fallbackTimer) return;
    clearInterval(this.fallbackTimer);
    this.fallbackTimer = null;
  }

  private handleRemotePayload(raw: string): void {
    try {
      const evt = JSON.parse(raw) as RealtimeEvent;
      if (!evt || typeof evt.channel !== 'string') return;
      // Ignore our own echo since local subscribers were notified synchronously
      if (evt.instanceId === this.instanceId) return;
      this.emitter.emit(evt.channel, evt);
    } catch {
      // Ignore malformed notification frames
    }
  }

  publish<T = unknown>(channel: string, type: string, payload: T): void {
    const evt: RealtimeEvent<T> = {
      channel,
      type,
      ts: new Date().toISOString(),
      payload,
      instanceId: this.instanceId,
    };

    // Immediate local delivery
    this.emitter.emit(channel, evt);

    // Cross-instance PostgreSQL NOTIFY fan-out
    const serialized = JSON.stringify(evt);
    const wirePayload =
      Buffer.byteLength(serialized, 'utf8') <= MAX_NOTIFY_PAYLOAD_BYTES
        ? serialized
        : JSON.stringify({
            channel,
            type,
            ts: evt.ts,
            instanceId: this.instanceId,
            payload: { truncated: true, refetch: true },
          });

    if (this.transport) {
      void this.transport.notify(NOTIFY_CHANNEL, wirePayload).catch(() => {
        // Ignore transport notify errors in tests
      });
      return;
    }

    if (this.pool) {
      void this.pool.query('SELECT pg_notify($1, $2)', [NOTIFY_CHANNEL, wirePayload]).catch((err) => {
        console.warn('[ReconFlow] pg_notify warning:', err instanceof Error ? err.message : String(err));
      });
    }
  }

  subscribe<T = unknown>(channel: string, listener: (event: RealtimeEvent<T>) => void): () => void {
    this.emitter.on(channel, listener);
    return () => {
      this.emitter.off(channel, listener);
    };
  }

  async close(): Promise<void> {
    this.closed = true;
    this.connected = false;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.stopFallbackPolling();
    if (this.transportUnsub) {
      await this.transportUnsub();
      this.transportUnsub = null;
    }
    if (this.listenClient) {
      const client = this.listenClient;
      this.listenClient = null;
      try {
        await client.query(`UNLISTEN ${NOTIFY_CHANNEL}`);
      } catch {
        // ignore
      }
      try {
        await client.end();
      } catch {
        // ignore
      }
    }
    this.emitter.removeAllListeners();
  }
}

/**
 * In-memory pub/sub NotifyTransport implementing PostgreSQL LISTEN/NOTIFY semantics
 * for deterministic multi-instance unit tests without requiring a live Postgres socket.
 */
export class InMemoryNotifyBus implements NotifyTransport {
  private readonly listeners = new Map<string, Set<(payload: string) => void>>();

  async notify(channel: string, payload: string): Promise<void> {
    const subs = this.listeners.get(channel);
    if (!subs) return;
    for (const cb of subs) {
      cb(payload);
    }
  }

  async subscribe(channel: string, onPayload: (payload: string) => void): Promise<() => Promise<void>> {
    let subs = this.listeners.get(channel);
    if (!subs) {
      subs = new Set();
      this.listeners.set(channel, subs);
    }
    subs.add(onPayload);
    return async () => {
      subs?.delete(onPayload);
    };
  }
}
