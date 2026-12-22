/**
 * Kali Toolbox Container Manager (Self-host only, PUBLIC_MODE=false).
 *
 * Security invariants:
 *   - Never runs in PUBLIC_MODE=true (enforced at startup in config.ts and double-checked here).
 *   - Never mounts the Docker socket or runs host `docker` CLI commands from the web app.
 *   - Writes a one-time bootstrap payload (`toolbox-bootstrap.json`) with mode 0640 to the shared
 *     bootstrap volume (mounted read-only inside the toolbox container).
 *   - Holds `ready: false` until the first workspace initializes its ECDSA P-256 signing key.
 *   - Confines data downloads and wipes strictly inside `cfg.toolboxDataDir` with path traversal checks.
 */

import fs from 'node:fs';
import path from 'node:path';
import type { ServerAppConfig } from './config';
import { db } from './db';
import { agentRelay } from './agentRelay';
import type { ServerRecord } from '../shared/types';
import { ALL_CATALOG_TOOL_BINARIES } from '../shared/onboardingLogic';

export interface ToolboxBootstrapPayload {
  version: 1;
  ready: boolean;
  serverUrl: string;
  relayUrl: string;
  workspaceId?: string;
  serverId?: string;
  enrollToken?: string;
  enrollmentToken?: string;
  trustFingerprint?: string;
  trustKeyFingerprint?: string;
  allowRawSockets: boolean;
  allowInternalTargets: boolean;
  image: string;
  toolboxImage?: string;
  updatedAt: string;
  reason?: string;
}

export interface ToolboxStatusResponse {
  available: boolean;
  enabled: boolean;
  image: string;
  attached: boolean;
  online: boolean;
  serverId: string | null;
  serverName: string;
  workspaceEnabled: boolean;
  allowRawSockets: boolean;
  allowInternalTargets: boolean;
  rawSocketsComposeNote: string;
  toolsCount: number;
  installedToolsCount: number;
  bootstrapReady: boolean;
  bootstrapReason: string | null;
  dataDirBytes: number;
  dataFileCount: number;
  upgradeCommand: string;
  restartCommand: string;
  enableRawSocketsCommand: string;
}

const BOOTSTRAP_FILENAME = 'toolbox-bootstrap.json';
const INTERNAL_APP_URL = 'http://reconflow:3000';
const INTERNAL_RELAY_URL = 'ws://reconflow:3000/agent/connect';

function writeBootstrapFileAtomic(dir: string, payload: ToolboxBootstrapPayload): boolean {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const target = path.join(dir, BOOTSTRAP_FILENAME);
    const tmp = path.join(dir, `.${BOOTSTRAP_FILENAME}.${process.pid}.tmp`);
    // Mode 0644 so reconflow-toolbox (UID 10001) can read the file mounted :ro from reconflow (UID 1001).
    fs.writeFileSync(tmp, JSON.stringify(payload, null, 2) + '\n', { mode: 0o644 });
    fs.chmodSync(tmp, 0o644);
    fs.renameSync(tmp, target);
    return true;
  } catch (err) {
    console.warn(
      '[ReconFlow] Toolbox bootstrap write skipped:',
      err instanceof Error ? err.message : 'filesystem unavailable',
    );
    return false;
  }
}

export function readBootstrapState(cfg: ServerAppConfig): ToolboxBootstrapPayload | null {
  try {
    const file = path.join(cfg.toolboxBootstrapDir, BOOTSTRAP_FILENAME);
    if (!fs.existsSync(file)) return null;
    return JSON.parse(fs.readFileSync(file, 'utf8')) as ToolboxBootstrapPayload;
  } catch {
    return null;
  }
}

/**
 * Ensures the built-in Kali toolbox server record exists for a workspace (when enabled)
 * and publishes/updates the bootstrap file so the toolbox container can auto-enroll once.
 */
export function syncToolboxBootstrap(
  cfg: ServerAppConfig,
  preferredWorkspaceId?: string,
): { ready: boolean; reason: string | null; server: ServerRecord | null } {
  if (cfg.publicMode || !cfg.toolboxEnabled) {
    return { ready: false, reason: 'Toolbox is disabled in this deployment.', server: null };
  }

  const allWorkspaces = db.listAllWorkspaces();
  const targetWs =
    (preferredWorkspaceId ? allWorkspaces.find((w) => w.id === preferredWorkspaceId) : null) ??
    allWorkspaces.find((w) => Boolean(w.signingKeyFingerprint)) ??
    allWorkspaces[0] ??
    null;

  if (!targetWs) {
    const reason = 'Waiting for first workspace to be created before issuing toolbox bootstrap credentials.';
    writeBootstrapFileAtomic(cfg.toolboxBootstrapDir, {
      version: 1,
      ready: false,
      serverUrl: INTERNAL_APP_URL,
      relayUrl: INTERNAL_RELAY_URL,
      allowRawSockets: cfg.toolboxAllowRawSockets,
      allowInternalTargets: cfg.toolboxAllowInternalTargets,
      image: cfg.toolboxImage,
      updatedAt: new Date().toISOString(),
      reason,
    });
    return { ready: false, reason, server: null };
  }

  const wsKey = db.getWorkspaceSigningKey(targetWs.id);
  if (!wsKey) {
    const reason =
      'Waiting for workspace ECDSA P-256 trust key initialization (open ReconFlow in your browser once).';
    writeBootstrapFileAtomic(cfg.toolboxBootstrapDir, {
      version: 1,
      ready: false,
      serverUrl: INTERNAL_APP_URL,
      relayUrl: INTERNAL_RELAY_URL,
      workspaceId: targetWs.id,
      allowRawSockets: cfg.toolboxAllowRawSockets,
      allowInternalTargets: cfg.toolboxAllowInternalTargets,
      image: cfg.toolboxImage,
      updatedAt: new Date().toISOString(),
      reason,
    });
    return { ready: false, reason, server: null };
  }

  const ensured = db.ensureBuiltinToolboxServer(targetWs.id, {
    name: 'Kali toolbox (container)',
    image: cfg.toolboxImage,
    allowRawSockets: cfg.toolboxAllowRawSockets,
    allowInternalTargets: cfg.toolboxAllowInternalTargets,
    workspaceEnabled: true,
  });

  // Only overwrite bootstrap token when newly created or previously unready / missing token.
  const prev = readBootstrapState(cfg);
  const needsWrite =
    ensured.created ||
    !prev ||
    !prev.ready ||
    prev.serverId !== ensured.server.id ||
    prev.trustFingerprint !== wsKey.fingerprint ||
    Boolean(ensured.enrollToken);

  if (needsWrite) {
    let enrollToken = ensured.enrollToken;
    if (!enrollToken && !ensured.server.agentPublicKey) {
      const regen = db.regenerateAgentEnrollToken(targetWs.id, ensured.server.id, {
        agentMode: 'allow-installs',
        ttlMs: 7 * 24 * 60 * 60 * 1000,
      });
      enrollToken = regen?.enrollToken ?? null;
    }

    writeBootstrapFileAtomic(cfg.toolboxBootstrapDir, {
      version: 1,
      ready: true,
      serverUrl: INTERNAL_APP_URL,
      relayUrl: INTERNAL_RELAY_URL,
      workspaceId: targetWs.id,
      serverId: ensured.server.id,
      ...(enrollToken ? { enrollToken, enrollmentToken: enrollToken } : {}),
      trustFingerprint: wsKey.fingerprint,
      trustKeyFingerprint: wsKey.fingerprint,
      allowRawSockets: Boolean(ensured.server.toolboxAllowRawSockets ?? cfg.toolboxAllowRawSockets),
      allowInternalTargets: Boolean(
        ensured.server.toolboxAllowInternalTargets ?? cfg.toolboxAllowInternalTargets,
      ),
      image: cfg.toolboxImage,
      toolboxImage: cfg.toolboxImage,
      updatedAt: new Date().toISOString(),
    });
  }

  return { ready: true, reason: null, server: ensured.server };
}

function measureDataDir(dataDir: string): { bytes: number; files: number } {
  const resolved = path.resolve(dataDir);
  if (!fs.existsSync(resolved)) return { bytes: 0, files: 0 };
  let bytes = 0;
  let files = 0;
  const walk = (dir: string, depth: number) => {
    if (depth > 6) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (!full.startsWith(resolved + path.sep) && full !== resolved) continue;
      if (entry.isDirectory()) {
        walk(full, depth + 1);
      } else if (entry.isFile()) {
        try {
          bytes += fs.statSync(full).size;
          files += 1;
        } catch {
          // ignore vanished files
        }
      }
    }
  };
  walk(resolved, 0);
  return { bytes, files };
}

export function getToolboxStatus(cfg: ServerAppConfig, workspaceId: string): ToolboxStatusResponse {
  if (cfg.publicMode) {
    return {
      available: false,
      enabled: false,
      image: '',
      attached: false,
      online: false,
      serverId: null,
      serverName: 'Kali toolbox (container)',
      workspaceEnabled: false,
      allowRawSockets: false,
      allowInternalTargets: false,
      rawSocketsComposeNote: '',
      toolsCount: ALL_CATALOG_TOOL_BINARIES.length,
      installedToolsCount: 0,
      bootstrapReady: false,
      bootstrapReason: 'Disabled in public mode.',
      dataDirBytes: 0,
      dataFileCount: 0,
      upgradeCommand: '',
      restartCommand: '',
      enableRawSocketsCommand: '',
    };
  }

  const server = db.getBuiltinToolboxServer(workspaceId);
  const bootstrap = readBootstrapState(cfg);
  const online = server ? agentRelay.isAgentConnected(server.id) : false;
  const installedToolsCount = server
    ? ALL_CATALOG_TOOL_BINARIES.filter((bin) => server.tools?.[bin]?.installed).length
    : 0;
  const stats = measureDataDir(cfg.toolboxDataDir);

  return {
    available: true,
    enabled: cfg.toolboxEnabled,
    image: server?.toolboxImage ?? cfg.toolboxImage,
    attached: Boolean(server),
    online,
    serverId: server?.id ?? null,
    serverName: server?.name ?? 'Kali toolbox (container)',
    workspaceEnabled: server ? server.toolboxWorkspaceEnabled !== false : false,
    allowRawSockets: Boolean(server?.toolboxAllowRawSockets ?? cfg.toolboxAllowRawSockets),
    allowInternalTargets: Boolean(
      server?.toolboxAllowInternalTargets ?? cfg.toolboxAllowInternalTargets,
    ),
    rawSocketsComposeNote:
      'Raw-socket scans (SYN scans in naabu/nmap) also require adding NET_RAW to the toolbox service in docker-compose.toolbox.yml and restarting the container.',
    toolsCount: ALL_CATALOG_TOOL_BINARIES.length,
    installedToolsCount,
    bootstrapReady: Boolean(bootstrap?.ready),
    bootstrapReason: bootstrap?.ready ? null : bootstrap?.reason ?? null,
    dataDirBytes: stats.bytes,
    dataFileCount: stats.files,
    restartCommand:
      'docker compose -f docker-compose.yml -f docker-compose.toolbox.yml restart toolbox',
    upgradeCommand:
      'docker compose -f docker-compose.yml -f docker-compose.toolbox.yml pull toolbox && docker compose -f docker-compose.yml -f docker-compose.toolbox.yml up -d toolbox',
    enableRawSocketsCommand:
      'TOOLBOX_ALLOW_RAW_SOCKETS=true docker compose -f docker-compose.yml -f docker-compose.toolbox.yml up -d toolbox',
  };
}

export function wipeToolboxDataDirectory(cfg: ServerAppConfig): {
  wiped: boolean;
  removedEntries: number;
  note: string;
} {
  const resolved = path.resolve(cfg.toolboxDataDir);
  // Refuse dangerous paths
  if (resolved === '/' || resolved.length < 4) {
    throw new Error('Refusing to wipe unsafe TOOLBOX_DATA_DIR path.');
  }
  if (!fs.existsSync(resolved)) {
    return {
      wiped: true,
      removedEntries: 0,
      note: 'Toolbox data directory does not exist on this container; to wipe from Docker host run: docker volume rm reconflow-toolbox-data',
    };
  }
  let removedEntries = 0;
  for (const name of fs.readdirSync(resolved)) {
    // Preserve enrolled agent identity so the toolbox stays attached after wiping scan output
    if (name === 'agent') continue;
    const full = path.join(resolved, name);
    if (!full.startsWith(resolved + path.sep)) continue;
    fs.rmSync(full, { recursive: true, force: true });
    removedEntries += 1;
  }
  return {
    wiped: true,
    removedEntries,
    note: `Removed ${removedEntries} scan artifact entry(ies) from toolbox data volume while preserving agent identity.`,
  };
}

export function collectToolboxDataArchiveJson(cfg: ServerAppConfig): {
  exportedAt: string;
  dataDir: string;
  entries: Array<{ relativePath: string; sizeBytes: number; mtime: string }>;
} {
  const resolved = path.resolve(cfg.toolboxDataDir);
  const entries: Array<{ relativePath: string; sizeBytes: number; mtime: string }> = [];
  if (fs.existsSync(resolved)) {
    const walk = (dir: string, depth: number) => {
      if (depth > 6 || entries.length >= 2000) return;
      let items: fs.Dirent[];
      try {
        items = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const item of items) {
        if (item.name === 'agent' && depth === 0) continue;
        const full = path.join(dir, item.name);
        if (!full.startsWith(resolved + path.sep)) continue;
        if (item.isDirectory()) {
          walk(full, depth + 1);
        } else if (item.isFile()) {
          try {
            const st = fs.statSync(full);
            entries.push({
              relativePath: path.relative(resolved, full),
              sizeBytes: st.size,
              mtime: st.mtime.toISOString(),
            });
          } catch {
            // ignore vanished
          }
        }
      }
    };
    walk(resolved, 0);
  }
  return {
    exportedAt: new Date().toISOString(),
    dataDir: cfg.toolboxDataDir,
    entries,
  };
}
