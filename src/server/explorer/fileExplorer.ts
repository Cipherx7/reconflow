// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Workflow File Explorer Backend Index & Security Layer (Section G).
 *
 * Security invariants:
 *   - Access strictly by artifact ID + workspace ownership + role (never client-supplied path).
 *   - Resolves paths with `path.resolve` + trailing `path.sep` check; refuses symlinks & `..`.
 *   - ZIP filenames sanitized (no leading slash, no `..`, capped file count & byte size).
 *   - Never executes or inline-renders HTML/SVG; previews return strict Content-Security-Policy.
 *   - Secret patterns are detected/masked before indexing ReconFlow-stored content.
 *   - Over storage limit: skips storing new ReconFlow copies WITHOUT deleting existing files.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type Database from 'better-sqlite3';

export type ArtifactStorageLocation = 'reconflow' | 'server';
export type ArtifactKind = 'raw' | 'parsed' | 'log' | 'command' | 'export' | 'report' | 'screenshot' | 'summary';

export interface ArtifactRow {
  id: string;
  workspaceId: string;
  workflowId: string;
  workflowName: string;
  runId: string;
  runDate: string;
  nodeId: string;
  nodeName: string;
  kind: ArtifactKind;
  name: string;
  virtualPath: string;
  contentType: string;
  sizeBytes: number;
  sha256: string;
  storageLocation: ArtifactStorageLocation;
  serverId: string | null;
  serverName: string | null;
  encrypted: boolean;
  removedByRetention: boolean;
  createdAt: string;
}

export const MAX_PREVIEW_BYTES = 512 * 1024; // 512 KB preview cap
export const MAX_ZIP_FILES = 500;
export const MAX_ZIP_BYTES = 250 * 1024 * 1024; // 250 MB cap

const SECRET_PATTERNS: RegExp[] = [
  /AKIA[0-9A-Z]{16}/g,
  /ghp_[A-Za-z0-9]{30,}/g,
  /sk-[A-Za-z0-9_-]{24,}/g,
  /-----BEGIN [A-Z ]+ PRIVATE KEY-----[\s\S]*?-----END [A-Z ]+ PRIVATE KEY-----/g,
  /rzp_(?:test|live)_[A-Za-z0-9]{14,}/g,
];

export function redactSecretsInArtifactText(text: string): { sanitized: string; redactedCount: number } {
  let sanitized = text;
  let redactedCount = 0;
  for (const re of SECRET_PATTERNS) {
    sanitized = sanitized.replace(re, () => {
      redactedCount += 1;
      return '[REDACTED_SECRET]';
    });
  }
  return { sanitized, redactedCount };
}

export function hasRawSecretPattern(text: string): boolean {
  return SECRET_PATTERNS.some((re) => {
    re.lastIndex = 0;
    return re.test(text);
  });
}

export function sanitizeZipEntryName(name: string): string {
  const cleaned = String(name ?? '')
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .split('/')
    .filter((seg) => seg && seg !== '.' && seg !== '..')
    .map((seg) => seg.replace(/[^A-Za-z0-9._ -]/g, '_'))
    .join('/');
  return cleaned || 'artifact.bin';
}

/**
 * Resolves a server artifact path strictly inside `baseDir`, rejecting `..`,
 * absolute escapes, and symlinks pointing outside `baseDir`.
 */
export function resolveConfinedArtifactPath(baseDir: string, relativePath: string): string {
  if (!relativePath || relativePath.includes('\0') || path.isAbsolute(relativePath)) {
    throw new Error('Rejected unsafe artifact path (absolute or null byte).');
  }
  const segments = relativePath.replace(/\\/g, '/').split('/');
  if (segments.includes('..')) {
    throw new Error('Rejected unsafe artifact path (parent directory traversal).');
  }
  const absBase = path.resolve(baseDir);
  const resolved = path.resolve(absBase, relativePath);
  if (!resolved.startsWith(absBase + path.sep)) {
    throw new Error('Rejected artifact path escaping run output directory.');
  }
  if (fs.existsSync(resolved)) {
    const stat = fs.lstatSync(resolved);
    if (stat.isSymbolicLink()) {
      const real = fs.realpathSync(resolved);
      const realBase = fs.realpathSync(absBase);
      if (!real.startsWith(realBase + path.sep)) {
        throw new Error('Rejected symlink pointing outside run output directory.');
      }
      throw new Error('Symlinks are refused when serving run artifacts.');
    }
  }
  return resolved;
}

export interface VirtualTreeNode {
  name: string;
  path: string;
  type: 'folder' | 'file';
  fileCount: number;
  totalBytes: number;
  children?: VirtualTreeNode[];
  artifactId?: string;
}

export function buildVirtualTree(artifacts: ArtifactRow[], workflowName: string): VirtualTreeNode {
  const rootName = workflowName.replace(/[\\/]/g, '_') || 'workflow';
  const root: VirtualTreeNode = {
    name: rootName,
    path: `/${rootName}`,
    type: 'folder',
    fileCount: 0,
    totalBytes: 0,
    children: [],
  };
  const folderMap = new Map<string, VirtualTreeNode>([[root.path, root]]);

  for (const a of artifacts) {
    const parts = a.virtualPath.split('/').filter(Boolean);
    let currentPath = '';
    let parent = root;
    for (let i = 0; i < parts.length - 1; i++) {
      const seg = parts[i]!;
      currentPath += `/${seg}`;
      let folder = folderMap.get(currentPath);
      if (!folder) {
        folder = { name: seg, path: currentPath, type: 'folder', fileCount: 0, totalBytes: 0, children: [] };
        folderMap.set(currentPath, folder);
        parent.children = parent.children ?? [];
        parent.children.push(folder);
      }
      if (folder !== root) {
        folder.fileCount += 1;
        folder.totalBytes += a.sizeBytes;
      }
      parent = folder;
    }
    root.fileCount += 1;
    root.totalBytes += a.sizeBytes;
  }

  return root;
}

export class FileExplorerStore {
  private readonly db: Database.Database;

  constructor(rawDb: Database.Database) {
    this.db = rawDb;
    this.migrate();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS workflow_artifacts (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        workflow_id TEXT NOT NULL,
        workflow_name TEXT NOT NULL,
        run_id TEXT NOT NULL,
        run_date TEXT NOT NULL,
        node_id TEXT NOT NULL,
        node_name TEXT NOT NULL,
        kind TEXT NOT NULL,
        name TEXT NOT NULL,
        virtual_path TEXT NOT NULL,
        content_type TEXT NOT NULL,
        size_bytes INTEGER NOT NULL DEFAULT 0,
        sha256 TEXT NOT NULL,
        storage_location TEXT NOT NULL DEFAULT 'reconflow',
        server_id TEXT,
        server_name TEXT,
        encrypted INTEGER NOT NULL DEFAULT 0,
        content_text TEXT,
        removed_by_retention INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_artifacts_ws_wf_created ON workflow_artifacts (workspace_id, workflow_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_artifacts_ws_wf_run ON workflow_artifacts (workspace_id, workflow_id, run_id);
      CREATE INDEX IF NOT EXISTS idx_artifacts_ws_wf_name ON workflow_artifacts (workspace_id, workflow_id, name);
    `);
  }

  indexArtifact(input: {
    workspaceId: string;
    workflowId: string;
    workflowName: string;
    runId: string;
    runDate: string;
    nodeId: string;
    nodeName: string;
    kind: ArtifactKind;
    name: string;
    contentType: string;
    storageLocation: ArtifactStorageLocation;
    serverId?: string | null;
    serverName?: string | null;
    contentText?: string;
    sizeBytes?: number;
    storageLimitBytes?: number;
    encrypted?: boolean;
  }): { artifact: ArtifactRow; skippedForStorageCap: boolean } {
    const safeWf = input.workflowName.replace(/[\\/]/g, '_') || 'workflow';
    const safeNode = input.nodeName.replace(/[\\/]/g, '_') || 'node';
    const safeName = sanitizeZipEntryName(input.name);

    const subdir =
      input.kind === 'export'
        ? 'exports'
        : input.kind === 'report'
          ? 'reports'
          : input.kind === 'screenshot'
            ? 'screenshots'
            : safeNode;
    const virtualPath =
      input.kind === 'summary'
        ? `/${safeWf}/runs/${input.runDate} ${input.runId}/${safeName}`
        : `/${safeWf}/runs/${input.runDate} ${input.runId}/${subdir}/${safeName}`;

    let rawText = input.contentText ?? '';
    if (rawText) {
      rawText = redactSecretsInArtifactText(rawText).sanitized;
    }

    const sizeBytes = input.sizeBytes ?? Buffer.byteLength(rawText, 'utf8');
    const sha256 = crypto.createHash('sha256').update(rawText).digest('hex');

    let storageLocation: ArtifactStorageLocation = input.storageLocation;
    let contentToStore: string | null = storageLocation === 'reconflow' ? rawText : null;
    let skippedForStorageCap = false;

    if (storageLocation === 'reconflow' && typeof input.storageLimitBytes === 'number' && input.storageLimitBytes > 0) {
      const used = this.getWorkspaceStorageBytes(input.workspaceId);
      if (used + sizeBytes > input.storageLimitBytes) {
        // Never delete files on limit excess — skip storing ReconFlow copy and retain metadata.
        storageLocation = 'server';
        contentToStore = null;
        skippedForStorageCap = true;
      }
    }

    const id = `art_${crypto.randomUUID().slice(0, 12)}`;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO workflow_artifacts (
          id, workspace_id, workflow_id, workflow_name, run_id, run_date, node_id, node_name,
          kind, name, virtual_path, content_type, size_bytes, sha256, storage_location,
          server_id, server_name, encrypted, content_text, removed_by_retention, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
      )
      .run(
        id,
        input.workspaceId,
        input.workflowId,
        safeWf,
        input.runId,
        input.runDate,
        input.nodeId,
        safeNode,
        input.kind,
        safeName,
        virtualPath,
        input.contentType,
        sizeBytes,
        sha256,
        storageLocation,
        input.serverId ?? null,
        input.serverName ?? null,
        input.encrypted ? 1 : 0,
        contentToStore,
        now,
      );

    return {
      artifact: this.getById(input.workspaceId, id)!,
      skippedForStorageCap,
    };
  }

  private mapRow(r: Record<string, unknown>): ArtifactRow {
    return {
      id: String(r.id),
      workspaceId: String(r.workspace_id),
      workflowId: String(r.workflow_id),
      workflowName: String(r.workflow_name),
      runId: String(r.run_id),
      runDate: String(r.run_date),
      nodeId: String(r.node_id),
      nodeName: String(r.node_name),
      kind: String(r.kind) as ArtifactKind,
      name: String(r.name),
      virtualPath: String(r.virtual_path),
      contentType: String(r.content_type),
      sizeBytes: Number(r.size_bytes || 0),
      sha256: String(r.sha256),
      storageLocation: r.storage_location === 'server' ? 'server' : 'reconflow',
      serverId: r.server_id ? String(r.server_id) : null,
      serverName: r.server_name ? String(r.server_name) : null,
      encrypted: Boolean(r.encrypted),
      removedByRetention: Boolean(r.removed_by_retention),
      createdAt: String(r.created_at),
    };
  }

  getById(workspaceId: string, artifactId: string): ArtifactRow | null {
    const row = this.db
      .prepare('SELECT * FROM workflow_artifacts WHERE id = ? AND workspace_id = ?')
      .get(artifactId, workspaceId) as Record<string, unknown> | undefined;
    return row ? this.mapRow(row) : null;
  }

  getArtifactContent(workspaceId: string, artifactId: string): { artifact: ArtifactRow; content: string | null } | null {
    const row = this.db
      .prepare('SELECT * FROM workflow_artifacts WHERE id = ? AND workspace_id = ?')
      .get(artifactId, workspaceId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      artifact: this.mapRow(row),
      content: typeof row.content_text === 'string' ? row.content_text : null,
    };
  }

  getWorkspaceStorageBytes(workspaceId: string): number {
    const row = this.db
      .prepare("SELECT COALESCE(SUM(size_bytes), 0) AS total FROM workflow_artifacts WHERE workspace_id = ? AND storage_location = 'reconflow' AND removed_by_retention = 0")
      .get(workspaceId) as { total: number };
    return Number(row?.total ?? 0);
  }

  queryArtifacts(params: {
    workspaceId: string;
    workflowId: string;
    search?: string;
    contentType?: string;
    runId?: string;
    nodeId?: string;
    page?: number;
    pageSize?: number;
    sortBy?: 'name' | 'size_bytes' | 'created_at' | 'kind';
    sortDir?: 'asc' | 'desc';
  }): { items: ArtifactRow[]; total: number; queryTimeMs: number; onServerUnsearched: number; storageUsedBytes: number } {
    const t0 = performance.now();
    const where: string[] = ['workspace_id = ?', 'workflow_id = ?', 'removed_by_retention = 0'];
    const args: unknown[] = [params.workspaceId, params.workflowId];

    if (params.runId) {
      where.push('run_id = ?');
      args.push(params.runId);
    }
    if (params.nodeId) {
      where.push('node_id = ?');
      args.push(params.nodeId);
    }
    if (params.contentType) {
      where.push('content_type LIKE ?');
      args.push(`%${params.contentType}%`);
    }
    if (params.search && params.search.trim()) {
      const q = `%${params.search.trim()}%`;
      where.push('(name LIKE ? OR node_name LIKE ? OR content_text LIKE ?)');
      args.push(q, q, q);
    }

    const sortCol =
      params.sortBy === 'name' || params.sortBy === 'size_bytes' || params.sortBy === 'kind'
        ? params.sortBy
        : 'created_at';
    const sortDir = params.sortDir === 'asc' ? 'ASC' : 'DESC';
    const pageSize = Math.max(1, Math.min(200, params.pageSize ?? 50));
    const page = Math.max(1, params.page ?? 1);
    const offset = (page - 1) * pageSize;

    const whereSql = where.join(' AND ');
    const countRow = this.db
      .prepare(`SELECT COUNT(*) AS c FROM workflow_artifacts WHERE ${whereSql}`)
      .get(...args) as { c: number };
    const rows = this.db
      .prepare(`SELECT * FROM workflow_artifacts WHERE ${whereSql} ORDER BY ${sortCol} ${sortDir} LIMIT ? OFFSET ?`)
      .all(...args, pageSize, offset) as Array<Record<string, unknown>>;

    const onServerRow = params.search?.trim()
      ? (this.db
          .prepare(
            `SELECT COUNT(*) AS c FROM workflow_artifacts
             WHERE workspace_id = ? AND workflow_id = ? AND storage_location = 'server' AND removed_by_retention = 0`,
          )
          .get(params.workspaceId, params.workflowId) as { c: number })
      : { c: 0 };

    return {
      items: rows.map((r) => this.mapRow(r)),
      total: Number(countRow?.c ?? 0),
      queryTimeMs: Number((performance.now() - t0).toFixed(2)),
      onServerUnsearched: Number(onServerRow?.c ?? 0),
      storageUsedBytes: this.getWorkspaceStorageBytes(params.workspaceId),
    };
  }

  deleteByIds(workspaceId: string, ids: string[]): { deletedCount: number; freedBytes: number } {
    if (ids.length === 0) return { deletedCount: 0, freedBytes: 0 };
    const placeholders = ids.map(() => '?').join(',');
    const sumRow = this.db
      .prepare(
        `SELECT COUNT(*) AS c, COALESCE(SUM(size_bytes), 0) AS b
         FROM workflow_artifacts WHERE workspace_id = ? AND id IN (${placeholders})`,
      )
      .get(workspaceId, ...ids) as { c: number; b: number };
    this.db
      .prepare(
        `DELETE FROM workflow_artifacts WHERE workspace_id = ? AND id IN (${placeholders})`,
      )
      .run(workspaceId, ...ids);
    return { deletedCount: Number(sumRow?.c ?? 0), freedBytes: Number(sumRow?.b ?? 0) };
  }

  buildFolderBundleManifest(workspaceId: string, ids: string[]): {
    files: Array<{ name: string; virtualPath: string; sizeBytes: number; sha256: string; content: string | null }>;
    manifestJson: string;
    totalBytes: number;
  } {
    if (ids.length > MAX_ZIP_FILES) {
      throw new Error(`Archive exceeds maximum file count (${MAX_ZIP_FILES}). Select a smaller folder or run.`);
    }
    const placeholders = ids.map(() => '?').join(',');
    const rows = this.db
      .prepare(`SELECT * FROM workflow_artifacts WHERE workspace_id = ? AND id IN (${placeholders}) AND removed_by_retention = 0`)
      .all(workspaceId, ...ids) as Array<Record<string, unknown>>;

    let totalBytes = 0;
    const files: Array<{ name: string; virtualPath: string; sizeBytes: number; sha256: string; content: string | null }> = [];
    for (const r of rows) {
      const sz = Number(r.size_bytes || 0);
      totalBytes += sz;
      if (totalBytes > MAX_ZIP_BYTES) {
        throw new Error(`Archive exceeds maximum size limit (${Math.round(MAX_ZIP_BYTES / 1024 / 1024)} MB).`);
      }
      files.push({
        name: sanitizeZipEntryName(String(r.name)),
        virtualPath: sanitizeZipEntryName(String(r.virtual_path)),
        sizeBytes: sz,
        sha256: String(r.sha256),
        content: typeof r.content_text === 'string' ? r.content_text : null,
      });
    }

    const manifestJson = JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        fileCount: files.length,
        totalBytes,
        entries: files.map((f) => ({ path: f.virtualPath, sizeBytes: f.sizeBytes, sha256: f.sha256 })),
      },
      null,
      2,
    );
    return { files, manifestJson, totalBytes };
  }
}
