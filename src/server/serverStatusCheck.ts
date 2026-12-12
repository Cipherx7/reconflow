import net from 'node:net';
import type { ServerRecord, ServerStatus } from '../shared/types';

export interface QuickServerCheckResult {
  serverId: string;
  serverName: string;
  connectionType: 'agent' | 'ssh';
  online: boolean;
  reason: string | null;
  latencyMs: number | null;
}

export interface QuickServerCheckSummary {
  allOnline: boolean;
  results: QuickServerCheckResult[];
  offlineServers: QuickServerCheckResult[];
}

export function isServerSummaryOffline(server: {
  connectionType?: 'ssh' | 'agent';
  agentOnline?: boolean;
  agentRevokedAt?: string | null;
  status?: ServerStatus;
}): boolean {
  if (server.connectionType === 'agent') {
    if (server.agentRevokedAt) return true;
    if (server.agentOnline === false) return true;
    if (server.agentOnline === undefined && (server.status === 'offline' || server.status === 'needs_attention')) {
      return true;
    }
    return false;
  }
  return server.status === 'offline' || server.status === 'needs_attention';
}

export async function probeTcpPortReachable(
  host: string,
  port: number,
  timeoutMs = 2000,
): Promise<{ reachable: boolean; latencyMs: number | null; error?: string }> {
  const started = Date.now();
  return new Promise((resolve) => {
    let settled = false;
    const finish = (reachable: boolean, error?: string) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve({
        reachable,
        latencyMs: reachable ? Math.max(1, Date.now() - started) : null,
        error,
      });
    };

    const socket = net.createConnection({ host, port });
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false, `Timed out after ${timeoutMs}ms`));
    socket.once('error', (err) => finish(false, err.message || 'Connection refused'));
  });
}

export async function quickCheckServersOnline(params: {
  serverIds: string[];
  getServer: (serverId: string) => ServerRecord | null;
  isAgentConnected: (serverId: string) => boolean;
  updateServerStatus?: (serverId: string, status: ServerStatus, latencyMs?: number | null) => void;
  tcpProbe?: (host: string, port: number, timeoutMs?: number) => Promise<{ reachable: boolean; latencyMs: number | null; error?: string }>;
  simulated?: boolean;
  sshTimeoutMs?: number;
}): Promise<QuickServerCheckSummary> {
  const uniqueIds = Array.from(new Set(params.serverIds.filter((id) => typeof id === 'string' && id.trim().length > 0)));
  const probe = params.tcpProbe ?? probeTcpPortReachable;
  const sshTimeoutMs = params.sshTimeoutMs ?? 2000;

  const results = await Promise.all(
    uniqueIds.map(async (serverId): Promise<QuickServerCheckResult> => {
      const srv = params.getServer(serverId);
      if (!srv) {
        return {
          serverId,
          serverName: serverId,
          connectionType: 'ssh',
          online: false,
          reason: 'Assigned execution server no longer exists. Re-assign a live server before running.',
          latencyMs: null,
        };
      }

      if (srv.connectionType === 'agent') {
        if (srv.agentRevokedAt) {
          return {
            serverId: srv.id,
            serverName: srv.name,
            connectionType: 'agent',
            online: false,
            reason: `Server "${srv.name}" has been revoked. Re-enroll the agent or pick another server.`,
            latencyMs: null,
          };
        }
        const connected = params.isAgentConnected(srv.id);
        params.updateServerStatus?.(srv.id, connected ? 'online' : 'offline', srv.latencyMs ?? null);
        return {
          serverId: srv.id,
          serverName: srv.name,
          connectionType: 'agent',
          online: connected,
          reason: connected
            ? null
            : `Server "${srv.name}" is offline. Start the ReconFlow agent on that machine or switch servers.`,
          latencyMs: connected ? (srv.latencyMs ?? 1) : null,
        };
      }

      // SSH server fast reachability check
      if (params.simulated) {
        const simOnline = srv.status !== 'offline' && srv.status !== 'needs_attention';
        return {
          serverId: srv.id,
          serverName: srv.name,
          connectionType: 'ssh',
          online: simOnline,
          reason: simOnline ? null : `Server "${srv.name}" (${srv.host}:${srv.port}) is offline.`,
          latencyMs: simOnline ? (srv.latencyMs ?? 12) : null,
        };
      }

      const tcp = await probe(srv.host, srv.port, sshTimeoutMs);
      params.updateServerStatus?.(srv.id, tcp.reachable ? 'online' : 'offline', tcp.latencyMs);
      return {
        serverId: srv.id,
        serverName: srv.name,
        connectionType: 'ssh',
        online: tcp.reachable,
        reason: tcp.reachable
          ? null
          : `Server "${srv.name}" (${srv.host}:${srv.port}) is offline or unreachable${tcp.error ? ` (${tcp.error})` : ''}.`,
        latencyMs: tcp.latencyMs,
      };
    }),
  );

  const offlineServers = results.filter((r) => !r.online);
  return {
    allOnline: offlineServers.length === 0,
    results,
    offlineServers,
  };
}
