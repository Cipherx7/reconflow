import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import Database from 'better-sqlite3';
import { encryptSecretEnvelope, decryptSecretEnvelope, computeCredentialFingerprint } from './crypto';
import { buildTemplates } from '../shared/templates';
import { computeItemCounts, computeWeightedRunProgress } from '../shared/progress';
import type {
  ActivityEntry,
  ActivityType,
  AuditEntry,
  NodeRunResult,
  RateLimitDefaults,
  RunCounts,
  RunRecord,
  ServerRecord,
  ServerStatus,
  ToolVersionInfo,
  WorkflowGraph,
  WorkflowSettings,
  WorkspaceRecord,
} from '../shared/types';

export interface StoredServerSecrets {
  secret: string;
  passphrase: string;
  providerConfigYaml: string;
}

export interface DbUser {
  id: string;
  email: string;
  passwordHash: string;
  workspaceId: string;
  role: 'owner' | 'member';
  createdAt: string;
}

export interface RunNodeRow {
  id: string;
  runId: string;
  nodeId: string;
  status: string;
  serverId: string | null;
  progress: number | null;
  startedAt: string | null;
  finishedAt: string | null;
  exitCode: number | null;
  remotePid: number | null;
  remoteLogPath: string | null;
  itemsOut: number;
  errorMessage: string | null;
}

export const DEFAULT_RATE_LIMITS: RateLimitDefaults = {
  subfinderRate: 50,
  nucleiRate: 75,
  nucleiConcurrency: 20,
  gauThreads: 5,
  httpxThreads: 30,
  defaultTimeoutSec: 300,
  maxOutputMb: 25,
  perServerConcurrency: 3,
};

export const DEFAULT_WORKSPACE_ID = 'ws-default';
export const DEFAULT_WORKSPACE_NAME = 'Bounty workspace';
export const DEFAULT_USER_ID = 'usr-preview';
export const DEFAULT_USER_EMAIL = 'researcher@reconflow.local';

export function buildDefaultWorkflowSettings(
  wf?: Partial<WorkflowGraph>,
  defaultServerId: string | null = null,
): WorkflowSettings {
  const existing = wf?.settings;
  const scopeIn = existing?.scopeIn ?? wf?.scope?.inScope ?? [];
  const scopeOut = existing?.scopeOut ?? wf?.scope?.outOfScope ?? [];
  const authorizedAckAt = existing?.authorizedAckAt ?? wf?.scope?.authorizedAt ?? null;
  const authorizedAckBy = existing?.authorizedAckBy ?? wf?.scope?.authorizedBy ?? null;
  return {
    scopeIn: [...scopeIn],
    scopeOut: [...scopeOut],
    defaultRate: existing?.defaultRate ?? 50,
    concurrencyPerServer: existing?.concurrencyPerServer ?? 3,
    nodeTimeoutMin: existing?.nodeTimeoutMin ?? 30,
    runTimeoutMin: existing?.runTimeoutMin ?? 240,
    schedule: existing?.schedule ?? wf?.scheduleCron ?? 'manual',
    notifyOnNew: existing?.notifyOnNew ?? true,
    notifyChannels: existing?.notifyChannels ?? [],
    authorizedAckAt: wf?.scope?.authorized === false ? null : authorizedAckAt,
    authorizedAckBy: wf?.scope?.authorized === false ? null : authorizedAckBy,
    defaultServerId: existing?.defaultServerId ?? defaultServerId,
  };
}

export function deriveTargetLabel(wf: Pick<WorkflowGraph, 'targetLabel' | 'scope' | 'settings' | 'nodes'>): string {
  if (wf.targetLabel && wf.targetLabel.trim()) return wf.targetLabel.trim();
  const inScope = wf.settings?.scopeIn ?? wf.scope?.inScope ?? [];
  if (inScope.length > 0) {
    const cleaned = inScope[0]!.replace(/^\*\./, '');
    return inScope.length > 1 ? `${cleaned} +${inScope.length - 1}` : cleaned;
  }
  const targetNode = wf.nodes.find((n) => n.data.type === 'target');
  const rawTargets = String(targetNode?.data.config.targets ?? '').trim();
  if (rawTargets) {
    const first = rawTargets.split(/[\n,]/).map((s) => s.trim()).filter(Boolean)[0];
    if (first) return first.replace(/^\*\./, '');
  }
  return 'unassigned target';
}

export function normalizeWorkflowGraph(
  workflow: WorkflowGraph,
  workspaceId: string,
  defaultServerId: string | null = null,
): WorkflowGraph {
  const settings = buildDefaultWorkflowSettings(workflow, defaultServerId);
  const authorized = Boolean(workflow.scope.authorized || settings.authorizedAckAt);
  const authorizedAt = authorized ? (settings.authorizedAckAt ?? workflow.scope.authorizedAt ?? new Date().toISOString()) : null;
  const authorizedBy = authorized ? (settings.authorizedAckBy ?? workflow.scope.authorizedBy ?? DEFAULT_USER_EMAIL) : null;

  const syncedSettings: WorkflowSettings = {
    ...settings,
    scopeIn: settings.scopeIn.length > 0 ? settings.scopeIn : workflow.scope.inScope,
    scopeOut: settings.scopeOut.length > 0 ? settings.scopeOut : workflow.scope.outOfScope,
    authorizedAckAt: authorizedAt,
    authorizedAckBy: authorizedBy,
  };

  const syncedScope = {
    ...workflow.scope,
    inScope: [...syncedSettings.scopeIn],
    outOfScope: [...syncedSettings.scopeOut],
    authorized,
    authorizedAt,
    authorizedBy,
  };

  const now = new Date().toISOString();
  return {
    ...workflow,
    workspaceId: workflow.workspaceId ?? workspaceId,
    targetLabel: deriveTargetLabel({ ...workflow, scope: syncedScope, settings: syncedSettings }),
    scope: syncedScope,
    settings: syncedSettings,
    scheduleCron: syncedSettings.schedule === 'manual' ? null : syncedSettings.schedule,
    createdAt: workflow.createdAt ?? workflow.updatedAt ?? now,
    updatedAt: workflow.updatedAt ?? now,
    archivedAt: workflow.archivedAt ?? null,
  };
}

export class ReconDatabase {
  private db: Database.Database;

  constructor(dbPath?: string) {
    const resolvedPath = dbPath ?? process.env.RECONFLOW_DB_PATH ?? './data/reconflow.sqlite';
    if (resolvedPath !== ':memory:') {
      const dir = path.dirname(path.resolve(resolvedPath));
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
    }
    this.db = new Database(resolvedPath);
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('foreign_keys = ON');
    this.migrate();
    this.seedDefaults();
  }

  private hasColumn(table: string, column: string): boolean {
    const cols = this.db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    return cols.some((c) => c.name === column);
  }

  private ensureColumn(table: string, column: string, definition: string): void {
    if (!this.hasColumn(table, column)) {
      this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    }
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        email TEXT UNIQUE NOT NULL,
        password_hash TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'owner',
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS sessions (
        token TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS workspaces (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        owner_id TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS servers (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        name TEXT NOT NULL,
        host TEXT NOT NULL,
        port INTEGER NOT NULL DEFAULT 22,
        username TEXT NOT NULL,
        auth_type TEXT NOT NULL,
        encrypted_secrets TEXT NOT NULL,
        credential_fingerprint TEXT NOT NULL,
        host_key_fingerprint TEXT,
        host_key_trusted INTEGER NOT NULL DEFAULT 0,
        jump_host TEXT,
        tags_json TEXT NOT NULL DEFAULT '[]',
        status TEXT NOT NULL DEFAULT 'needs_attention',
        os_info TEXT,
        arch TEXT,
        package_manager TEXT,
        has_sudo INTEGER,
        latency_ms INTEGER,
        onboarded INTEGER NOT NULL DEFAULT 0,
        max_concurrency INTEGER NOT NULL DEFAULT 3,
        tools_json TEXT NOT NULL DEFAULT '{}',
        has_provider_config INTEGER NOT NULL DEFAULT 0,
        last_seen_at TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS workflows (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        graph_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS runs (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        workflow_id TEXT NOT NULL,
        workflow_name TEXT NOT NULL,
        status TEXT NOT NULL,
        transport_mode TEXT NOT NULL,
        started_at TEXT NOT NULL,
        finished_at TEXT,
        duration_ms INTEGER,
        run_json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS run_nodes (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        node_id TEXT NOT NULL,
        status TEXT NOT NULL,
        server_id TEXT,
        progress REAL,
        started_at TEXT,
        finished_at TEXT,
        exit_code INTEGER,
        remote_pid INTEGER,
        remote_log_path TEXT,
        items_out INTEGER NOT NULL DEFAULT 0,
        error_message TEXT
      );

      CREATE TABLE IF NOT EXISTS activities (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        workflow_id TEXT,
        workflow_name TEXT,
        run_id TEXT,
        type TEXT NOT NULL,
        message TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS audit_logs (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        user_email TEXT NOT NULL,
        run_id TEXT,
        node_id TEXT,
        server_id TEXT,
        server_name TEXT,
        action TEXT NOT NULL,
        command_redacted TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS workspace_settings (
        workspace_id TEXT PRIMARY KEY,
        transport_mode TEXT NOT NULL DEFAULT 'mock',
        rate_limits_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS scheduler_state (
        workflow_id TEXT PRIMARY KEY,
        last_triggered_minute TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);

    // Additive Phase 2 columns on existing tables (preserving all existing rows)
    this.ensureColumn('workflows', 'target_label', "TEXT NOT NULL DEFAULT ''");
    this.ensureColumn('workflows', 'settings_json', 'TEXT');
    this.ensureColumn('workflows', 'created_at', 'TEXT');
    this.ensureColumn('workflows', 'archived_at', 'TEXT');

    this.ensureColumn('runs', 'trigger', "TEXT NOT NULL DEFAULT 'manual'");
    this.ensureColumn('runs', 'progress', 'REAL NOT NULL DEFAULT 0');
    this.ensureColumn('runs', 'counts_json', 'TEXT');

    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_runs_workspace_wf ON runs (workspace_id, workflow_id, started_at DESC);
      CREATE INDEX IF NOT EXISTS idx_run_nodes_run ON run_nodes (run_id);
      CREATE INDEX IF NOT EXISTS idx_activities_ws ON activities (workspace_id, created_at DESC);
    `);
  }

  private seedDefaults(): void {
    const now = new Date().toISOString();

    const existingWs = this.db
      .prepare('SELECT id FROM workspaces WHERE id = ?')
      .get(DEFAULT_WORKSPACE_ID);
    const isFreshWorkspaceMigration = !existingWs;

    if (!existingWs) {
      this.db
        .prepare('INSERT INTO workspaces (id, name, owner_id, created_at) VALUES (?, ?, ?, ?)')
        .run(DEFAULT_WORKSPACE_ID, DEFAULT_WORKSPACE_NAME, DEFAULT_USER_ID, now);
    }

    const existingSettings = this.db
      .prepare('SELECT workspace_id FROM workspace_settings WHERE workspace_id = ?')
      .get(DEFAULT_WORKSPACE_ID);

    if (!existingSettings) {
      this.db
        .prepare(
          'INSERT INTO workspace_settings (workspace_id, transport_mode, rate_limits_json, updated_at) VALUES (?, ?, ?, ?)',
        )
        .run(
          DEFAULT_WORKSPACE_ID,
          process.env.RECONFLOW_TRANSPORT === 'ssh' ? 'ssh' : 'mock',
          JSON.stringify(DEFAULT_RATE_LIMITS),
          now,
        );
    }

    const serverCount = this.db
      .prepare('SELECT COUNT(*) as c FROM servers WHERE workspace_id = ?')
      .get(DEFAULT_WORKSPACE_ID) as { c: number };

    if (serverCount.c === 0) {
      const s1Tools: Record<string, ToolVersionInfo> = {
        subfinder: { installed: true, version: 'v2.6.7', checkedAt: now, path: '/home/reconflow/go/bin/subfinder' },
        gau: { installed: true, version: 'v2.2.3', checkedAt: now, path: '/home/reconflow/go/bin/gau' },
        httpx: { installed: true, version: 'v1.6.9', checkedAt: now, path: '/home/reconflow/go/bin/httpx' },
        nuclei: { installed: true, version: 'v3.3.7', checkedAt: now, path: '/home/reconflow/go/bin/nuclei' },
      };
      const s2Tools: Record<string, ToolVersionInfo> = {
        amass: { installed: true, version: 'v4.2.0', checkedAt: now, path: '/home/reconflow/go/bin/amass' },
        dnsrecon: { installed: true, version: 'v1.2.0', checkedAt: now, path: '/home/reconflow/.local/bin/dnsrecon' },
      };
      const s1Secrets = encryptSecretEnvelope(
        JSON.stringify({ secret: 'preview-demo-key-placeholder-1', passphrase: '', providerConfigYaml: '' }),
      );
      const s2Secrets = encryptSecretEnvelope(
        JSON.stringify({ secret: 'preview-demo-key-placeholder-2', passphrase: '', providerConfigYaml: '' }),
      );

      this.db
        .prepare(
          `INSERT INTO servers (
            id, workspace_id, name, host, port, username, auth_type, encrypted_secrets,
            credential_fingerprint, host_key_fingerprint, host_key_trusted, jump_host,
            tags_json, status, os_info, arch, package_manager, has_sudo, latency_ms,
            onboarded, max_concurrency, tools_json, has_provider_config, last_seen_at, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          'srv-recon-01',
          DEFAULT_WORKSPACE_ID,
          'recon-vps-01',
          '203.0.113.10',
          22,
          'reconflow',
          'private_key',
          s1Secrets,
          computeCredentialFingerprint('preview-demo-key-placeholder-1'),
          'SHA256:9f2c88a1e7d4b41e',
          1,
          null,
          JSON.stringify(['eu-west', 'primary']),
          'online',
          'Ubuntu 24.04 LTS',
          'x86_64',
          'apt',
          1,
          38,
          1,
          3,
          JSON.stringify(s1Tools),
          0,
          now,
          now,
        );

      this.db
        .prepare(
          `INSERT INTO servers (
            id, workspace_id, name, host, port, username, auth_type, encrypted_secrets,
            credential_fingerprint, host_key_fingerprint, host_key_trusted, jump_host,
            tags_json, status, os_info, arch, package_manager, has_sudo, latency_ms,
            onboarded, max_concurrency, tools_json, has_provider_config, last_seen_at, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          'srv-lab-02',
          DEFAULT_WORKSPACE_ID,
          'dns-worker-02',
          '198.51.100.45',
          22,
          'reconflow',
          'private_key',
          s2Secrets,
          computeCredentialFingerprint('preview-demo-key-placeholder-2'),
          'SHA256:4a11e9d0cc7309b2',
          1,
          null,
          JSON.stringify(['dns', 'staging']),
          'online',
          'Debian 12',
          'x86_64',
          'apt',
          1,
          54,
          1,
          2,
          JSON.stringify(s2Tools),
          0,
          now,
          now,
        );
    } else {
      // Self-heal built-in RFC 5737 preview demo servers if an older DB was created before .master.key persisted.
      // Never touches user-added servers.
      const demoSeeds: Array<{ id: string; host: string; secret: string }> = [
        { id: 'srv-recon-01', host: '203.0.113.10', secret: 'preview-demo-key-placeholder-1' },
        { id: 'srv-lab-02', host: '198.51.100.45', secret: 'preview-demo-key-placeholder-2' },
      ];
      for (const demo of demoSeeds) {
        const existing = this.db
          .prepare('SELECT id, host FROM servers WHERE workspace_id = ? AND id = ? AND host = ?')
          .get(DEFAULT_WORKSPACE_ID, demo.id, demo.host) as { id: string; host: string } | undefined;
        if (existing && this.getServerDecryptedSecrets(DEFAULT_WORKSPACE_ID, demo.id) === null) {
          const reEncrypted = encryptSecretEnvelope(
            JSON.stringify({ secret: demo.secret, passphrase: '', providerConfigYaml: '' }),
          );
          this.db
            .prepare('UPDATE servers SET encrypted_secrets = ?, credential_fingerprint = ? WHERE workspace_id = ? AND id = ?')
            .run(reEncrypted, computeCredentialFingerprint(demo.secret), DEFAULT_WORKSPACE_ID, demo.id);
        }
      }
    }

    // Backfill newly added columns on any pre-existing workflows without overwriting user graphs
    const existingWorkflows = this.db
      .prepare('SELECT id, graph_json, settings_json, target_label, created_at FROM workflows WHERE workspace_id = ?')
      .all(DEFAULT_WORKSPACE_ID) as Array<{
      id: string;
      graph_json: string;
      settings_json: string | null;
      target_label: string;
      created_at: string | null;
    }>;

    for (const row of existingWorkflows) {
      if (!row.settings_json || !row.target_label || !row.created_at) {
        const parsed = JSON.parse(row.graph_json) as WorkflowGraph;
        const normalized = normalizeWorkflowGraph(parsed, DEFAULT_WORKSPACE_ID, 'srv-recon-01');
        this.db
          .prepare(
            'UPDATE workflows SET graph_json = ?, target_label = ?, settings_json = ?, created_at = ? WHERE id = ?',
          )
          .run(
            JSON.stringify(normalized),
            normalized.targetLabel ?? '',
            JSON.stringify(normalized.settings),
            normalized.createdAt ?? now,
            row.id,
          );
      }
    }

    // Seed multi-workflow workspace starter data once on fresh DB or first Phase 2 workspace migration
    if (isFreshWorkspaceMigration) {
      this.seedWorkspaceStarterWorkflows(existingWorkflows.length === 0);
    }
  }

  private seedWorkspaceStarterWorkflows(includePrimaryAcme: boolean): void {
    const templates = buildTemplates('srv-recon-01', 'srv-lab-02');
    const fullTpl = templates[0]!;
    const urlTpl = templates[1] ?? fullTpl;
    const passiveTpl = templates[2] ?? fullTpl;
    const nowMs = Date.now();
    const isoAgo = (minutesAgo: number) => new Date(nowMs - minutesAgo * 60_000).toISOString();

    const makeGraph = (
      id: string,
      name: string,
      domain: string,
      tpl: typeof fullTpl,
      opts: {
        authorized: boolean;
        schedule?: string;
        updatedMinutesAgo: number;
      },
    ): WorkflowGraph => {
      const nodes = structuredClone(tpl.nodes).map((n) => {
        if (n.data.type === 'target') {
          return { ...n, data: { ...n.data, config: { ...n.data.config, targets: domain } } };
        }
        return n;
      });
      const updatedAt = isoAgo(opts.updatedMinutesAgo);
      const authAt = opts.authorized ? isoAgo(opts.updatedMinutesAgo + 60) : null;
      return normalizeWorkflowGraph(
        {
          id,
          workspaceId: DEFAULT_WORKSPACE_ID,
          name,
          description: tpl.description,
          targetLabel: domain,
          nodes,
          edges: structuredClone(tpl.edges),
          scope: {
            inScope: [`*.${domain}`, domain, '93.184.216.0/24'],
            outOfScope: [`admin.${domain}`],
            notes: `${name} engagement scope`,
            authorized: opts.authorized,
            authorizedAt: authAt,
            authorizedBy: opts.authorized ? DEFAULT_USER_EMAIL : null,
          },
          settings: {
            scopeIn: [`*.${domain}`, domain, '93.184.216.0/24'],
            scopeOut: [`admin.${domain}`],
            defaultRate: 50,
            concurrencyPerServer: 3,
            nodeTimeoutMin: 30,
            runTimeoutMin: 240,
            schedule: opts.schedule ?? 'manual',
            notifyOnNew: true,
            notifyChannels: [],
            authorizedAckAt: authAt,
            authorizedAckBy: opts.authorized ? DEFAULT_USER_EMAIL : null,
            defaultServerId: 'srv-recon-01',
          },
          createdAt: isoAgo(opts.updatedMinutesAgo + 180),
          updatedAt,
          archivedAt: null,
        },
        DEFAULT_WORKSPACE_ID,
        'srv-recon-01',
      );
    };

    const seedSpecs: Array<{
      graph: WorkflowGraph;
      sampleRun?: {
        id: string;
        status: 'done' | 'failed';
        trigger: 'manual' | 'schedule';
        startedMinutesAgo: number;
        durationSec: number;
        subdomains: number;
        urls: number;
        findings: number;
        failedNodeType?: string;
        failedReason?: string;
        diffAddedSubs?: number;
        diffAddedFindings?: number;
      };
    }> = [];

    if (includePrimaryAcme) {
      seedSpecs.push({
        graph: makeGraph('wf-acme', 'Acme full recon', 'acme.example', fullTpl, {
          authorized: true,
          updatedMinutesAgo: 12,
        }),
        sampleRun: {
          id: 'run-seed-acme',
          status: 'done',
          trigger: 'manual',
          startedMinutesAgo: 15,
          durationSec: 184,
          subdomains: 8,
          urls: 14,
          findings: 2,
          diffAddedSubs: 3,
          diffAddedFindings: 1,
        },
      });
    }

    seedSpecs.push(
      {
        graph: makeGraph('wf-initech', 'Initech URL hunt', 'initech.example', urlTpl, {
          authorized: true,
          updatedMinutesAgo: 45,
        }),
        sampleRun: {
          id: 'run-seed-initech',
          status: 'done',
          trigger: 'manual',
          startedMinutesAgo: 48,
          durationSec: 412,
          subdomains: 24,
          urls: 186,
          findings: 1,
          diffAddedSubs: 6,
          diffAddedFindings: 1,
        },
      },
      {
        graph: makeGraph('wf-globex', 'Globex passive sweep', 'globex.example', passiveTpl, {
          authorized: true,
          updatedMinutesAgo: 185,
        }),
        sampleRun: {
          id: 'run-seed-globex',
          status: 'done',
          trigger: 'manual',
          startedMinutesAgo: 210,
          durationSec: 690,
          subdomains: 42,
          urls: 0,
          findings: 0,
          diffAddedSubs: 9,
        },
      },
      {
        graph: makeGraph('wf-hooli', 'Hooli subdomains', 'hooli.example', fullTpl, {
          authorized: true,
          updatedMinutesAgo: 35,
        }),
        sampleRun: {
          id: 'run-seed-hooli',
          status: 'failed',
          trigger: 'manual',
          startedMinutesAgo: 42,
          durationSec: 340,
          subdomains: 18,
          urls: 0,
          findings: 0,
          failedNodeType: 'amass',
          failedReason: 'SSH connection to dns-worker-02 dropped, remote process not found',
        },
      },
      {
        graph: makeGraph('wf-umbrella', 'Umbrella monitor', 'umbrella.example', fullTpl, {
          authorized: true,
          schedule: '0 2 * * *',
          updatedMinutesAgo: 720,
        }),
        sampleRun: {
          id: 'run-seed-umbrella',
          status: 'done',
          trigger: 'schedule',
          startedMinutesAgo: 725,
          durationSec: 520,
          subdomains: 31,
          urls: 88,
          findings: 1,
          diffAddedSubs: 2,
        },
      },
      {
        graph: makeGraph('wf-stark', 'Stark draft', 'stark.example', passiveTpl, {
          authorized: false,
          updatedMinutesAgo: 5,
        }),
      },
    );

    for (const spec of seedSpecs) {
      const existing = this.db.prepare('SELECT id FROM workflows WHERE id = ?').get(spec.graph.id);
      if (existing) continue;
      this.saveWorkflow(DEFAULT_WORKSPACE_ID, spec.graph);

      if (spec.sampleRun) {
        const sr = spec.sampleRun;
        const domain = spec.graph.targetLabel ?? 'example.com';
        const startedAt = isoAgo(sr.startedMinutesAgo);
        const finishedAt = new Date(new Date(startedAt).getTime() + sr.durationSec * 1000).toISOString();
        const nodeResults: Record<string, NodeRunResult> = {};
        let failedNodeId: string | null = null;
        let failedNodeLabel: string | null = null;
        let hitFailed = false;

        for (const node of spec.graph.nodes) {
          const isFailed = Boolean(sr.failedNodeType && node.data.type === sr.failedNodeType);
          if (isFailed) {
            hitFailed = true;
            failedNodeId = node.id;
            failedNodeLabel = node.data.label;
          }
          const status = isFailed ? 'failed' : hitFailed ? 'queued' : 'done';
          nodeResults[node.id] = {
            nodeId: node.id,
            nodeType: node.data.type,
            nodeLabel: node.data.label,
            serverId: node.data.serverId,
            serverName: node.data.serverId === 'srv-lab-02' ? 'dns-worker-02' : node.data.serverId ? 'recon-vps-01' : null,
            status,
            progress: status === 'done' ? 1 : status === 'failed' ? 0.35 : 0,
            exitCode: status === 'done' ? 0 : status === 'failed' ? 255 : null,
            commandPreview: null,
            startedAt: status === 'queued' ? null : startedAt,
            finishedAt: status === 'queued' ? null : finishedAt,
            durationMs: status === 'queued' ? null : Math.round((sr.durationSec * 1000) / spec.graph.nodes.length),
            itemCount: status === 'done' ? 4 : 0,
            droppedOutOfScope: node.data.type === 'subfinder' ? 1 : 0,
            error: isFailed ? (sr.failedReason ?? 'Execution failed') : null,
            fixHint: isFailed ? 'Verify SSH reachability on dns-worker-02 and retry from amass.' : null,
            items: [],
            logs: [],
          };
        }

        const mergedItems = [];
        for (let i = 0; i < sr.subdomains; i++) {
          mergedItems.push({
            key: `subdomain:s${i + 1}.${domain}`,
            kind: 'subdomain' as const,
            value: `s${i + 1}.${domain}`,
            rootDomain: domain,
            source: 'subfinder',
            sources: ['subfinder'],
            firstSeen: startedAt,
          });
        }
        for (let i = 0; i < sr.urls; i++) {
          mergedItems.push({
            key: `url:https://api.${domain}/v1/ep${i + 1}`,
            kind: 'url' as const,
            value: `https://api.${domain}/v1/ep${i + 1}`,
            rootDomain: domain,
            source: 'gau',
            sources: ['gau'],
            firstSeen: startedAt,
          });
        }
        for (let i = 0; i < sr.findings; i++) {
          mergedItems.push({
            key: `finding:exposure-${i + 1}:https://api.${domain}/v1/swagger.json`,
            kind: 'finding' as const,
            value: `[medium] exposure-${i + 1} — https://api.${domain}/v1/swagger.json`,
            rootDomain: domain,
            source: 'nuclei',
            sources: ['nuclei'],
            firstSeen: startedAt,
            metadata: {
              severity: (i === 0 ? 'medium' : 'low') as 'medium' | 'low',
              templateId: `exposure-${i + 1}`,
              matchedAt: `https://api.${domain}/v1/swagger.json`,
            },
          });
        }

        const counts = computeItemCounts(mergedItems);
        const prog = computeWeightedRunProgress(nodeResults);
        const run: RunRecord = {
          id: sr.id,
          workspaceId: DEFAULT_WORKSPACE_ID,
          workflowId: spec.graph.id,
          workflowName: spec.graph.name,
          status: sr.status,
          trigger: sr.trigger,
          transportMode: 'mock',
          startedAt,
          finishedAt,
          durationMs: sr.durationSec * 1000,
          graphSnapshot: spec.graph,
          settingsSnapshot: spec.graph.settings,
          progress: sr.status === 'done' ? 100 : prog.progress,
          hasIndeterminateActiveNode: false,
          etaSec: null,
          nodesDone: prog.nodesDone,
          nodesTotal: prog.nodesTotal,
          currentNodeLabel: null,
          failedNodeId,
          failedNodeLabel,
          failedReason: sr.failedReason ?? null,
          counts,
          diffCounts:
            sr.diffAddedSubs || sr.diffAddedFindings
              ? {
                  subdomains: sr.diffAddedSubs ?? 0,
                  urls: 0,
                  findings: sr.diffAddedFindings ?? 0,
                  emails: 0,
                  totalAdded: (sr.diffAddedSubs ?? 0) + (sr.diffAddedFindings ?? 0),
                  totalRemoved: 0,
                }
              : null,
          nodeResults,
          mergedItems,
          diff: null,
          totalDroppedOutOfScope: 1,
        };
        this.saveRun(run);
      }
    }

    // Seed workspace activity entries
    const actCount = this.db
      .prepare('SELECT COUNT(*) as c FROM activities WHERE workspace_id = ?')
      .get(DEFAULT_WORKSPACE_ID) as { c: number };
    if (actCount.c === 0) {
      const seedActivities: Array<{
        workflowId: string | null;
        workflowName: string | null;
        runId: string | null;
        type: ActivityType;
        message: string;
        minutesAgo: number;
      }> = [
        {
          workflowId: includePrimaryAcme ? 'wf-acme' : 'wf-initech',
          workflowName: includePrimaryAcme ? 'Acme full recon' : 'Initech URL hunt',
          runId: includePrimaryAcme ? 'run-seed-acme' : 'run-seed-initech',
          type: 'finding_discovered',
          message: includePrimaryAcme
            ? 'nuclei found a medium finding on acme.example'
            : 'nuclei found a medium finding on initech.example',
          minutesAgo: 12,
        },
        {
          workflowId: 'wf-hooli',
          workflowName: 'Hooli subdomains',
          runId: 'run-seed-hooli',
          type: 'run_failed',
          message: 'amass failed: SSH dropped on dns-worker-02',
          minutesAgo: 35,
        },
        {
          workflowId: 'wf-initech',
          workflowName: 'Initech URL hunt',
          runId: 'run-seed-initech',
          type: 'run_completed',
          message: 'Run finished, +6 subdomains and +1 finding since last run',
          minutesAgo: 42,
        },
        {
          workflowId: 'wf-globex',
          workflowName: 'Globex passive sweep',
          runId: 'run-seed-globex',
          type: 'tool_installed',
          message: 'subfinder verified v2.6.7 on recon-vps-01',
          minutesAgo: 190,
        },
        {
          workflowId: 'wf-umbrella',
          workflowName: 'Umbrella monitor',
          runId: 'run-seed-umbrella',
          type: 'schedule_triggered',
          message: 'Scheduled daily run finished (+2 subdomains)',
          minutesAgo: 716,
        },
      ];
      for (const act of seedActivities) {
        this.db
          .prepare(
            `INSERT INTO activities (id, workspace_id, workflow_id, workflow_name, run_id, type, message, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            `act-${crypto.randomUUID().slice(0, 10)}`,
            DEFAULT_WORKSPACE_ID,
            act.workflowId,
            act.workflowName,
            act.runId,
            act.type,
            act.message,
            isoAgo(act.minutesAgo),
          );
      }
    }
  }

  // ---- Workspaces ----
  getWorkspace(workspaceId: string): WorkspaceRecord {
    const row = this.db
      .prepare('SELECT id, name, owner_id, created_at FROM workspaces WHERE id = ?')
      .get(workspaceId) as { id: string; name: string; owner_id: string; created_at: string } | undefined;
    if (!row) {
      const now = new Date().toISOString();
      this.db
        .prepare('INSERT OR IGNORE INTO workspaces (id, name, owner_id, created_at) VALUES (?, ?, ?, ?)')
        .run(workspaceId, DEFAULT_WORKSPACE_NAME, DEFAULT_USER_ID, now);
      return { id: workspaceId, name: DEFAULT_WORKSPACE_NAME, ownerId: DEFAULT_USER_ID, createdAt: now };
    }
    return {
      id: row.id,
      name: row.name,
      ownerId: row.owner_id,
      createdAt: row.created_at,
    };
  }

  updateWorkspaceName(workspaceId: string, name: string): WorkspaceRecord {
    this.db.prepare('UPDATE workspaces SET name = ? WHERE id = ?').run(name.trim(), workspaceId);
    return this.getWorkspace(workspaceId);
  }

  // ---- Users & Sessions ----
  getUserByEmail(email: string): DbUser | null {
    const row = this.db
      .prepare('SELECT id, email, password_hash, workspace_id, role, created_at FROM users WHERE email = ?')
      .get(email.toLowerCase()) as
      | { id: string; email: string; password_hash: string; workspace_id: string; role: 'owner' | 'member'; created_at: string }
      | undefined;
    if (!row) return null;
    return {
      id: row.id,
      email: row.email,
      passwordHash: row.password_hash,
      workspaceId: row.workspace_id,
      role: row.role,
      createdAt: row.created_at,
    };
  }

  getUserById(id: string): DbUser | null {
    const row = this.db
      .prepare('SELECT id, email, password_hash, workspace_id, role, created_at FROM users WHERE id = ?')
      .get(id) as
      | { id: string; email: string; password_hash: string; workspace_id: string; role: 'owner' | 'member'; created_at: string }
      | undefined;
    if (!row) return null;
    return {
      id: row.id,
      email: row.email,
      passwordHash: row.password_hash,
      workspaceId: row.workspace_id,
      role: row.role,
      createdAt: row.created_at,
    };
  }

  countUsers(): number {
    const row = this.db.prepare('SELECT COUNT(*) as c FROM users').get() as { c: number };
    return row.c;
  }

  createUser(email: string, passwordHash: string, workspaceId?: string): DbUser {
    const id = `usr-${crypto.randomUUID().slice(0, 8)}`;
    const wsId = workspaceId ?? (this.countUsers() === 0 ? DEFAULT_WORKSPACE_ID : `ws-${crypto.randomUUID().slice(0, 8)}`);
    const now = new Date().toISOString();
    this.db
      .prepare('INSERT INTO users (id, email, password_hash, workspace_id, role, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, email.toLowerCase(), passwordHash, wsId, 'owner', now);

    if (wsId !== DEFAULT_WORKSPACE_ID) {
      this.db
        .prepare('INSERT OR IGNORE INTO workspaces (id, name, owner_id, created_at) VALUES (?, ?, ?, ?)')
        .run(wsId, DEFAULT_WORKSPACE_NAME, id, now);
      this.db
        .prepare(
          'INSERT OR IGNORE INTO workspace_settings (workspace_id, transport_mode, rate_limits_json, updated_at) VALUES (?, ?, ?, ?)',
        )
        .run(wsId, 'mock', JSON.stringify(DEFAULT_RATE_LIMITS), now);
    }

    return { id, email: email.toLowerCase(), passwordHash, workspaceId: wsId, role: 'owner', createdAt: now };
  }

  createSession(userId: string): { token: string; expiresAt: string } {
    const token = crypto.randomBytes(32).toString('base64url');
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000).toISOString();
    this.db
      .prepare('INSERT INTO sessions (token, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
      .run(token, userId, expiresAt, now.toISOString());
    return { token, expiresAt };
  }

  getUserBySessionToken(token: string): DbUser | null {
    const row = this.db
      .prepare(
        `SELECT u.id, u.email, u.password_hash, u.workspace_id, u.role, u.created_at, s.expires_at
         FROM sessions s JOIN users u ON u.id = s.user_id
         WHERE s.token = ?`,
      )
      .get(token) as
      | {
          id: string;
          email: string;
          password_hash: string;
          workspace_id: string;
          role: 'owner' | 'member';
          created_at: string;
          expires_at: string;
        }
      | undefined;
    if (!row) return null;
    if (new Date(row.expires_at).getTime() < Date.now()) {
      this.db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
      return null;
    }
    return {
      id: row.id,
      email: row.email,
      passwordHash: row.password_hash,
      workspaceId: row.workspace_id,
      role: row.role,
      createdAt: row.created_at,
    };
  }

  deleteSession(token: string): void {
    this.db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
  }

  // ---- Servers ----
  private mapServerRow(row: Record<string, unknown>): ServerRecord {
    return {
      id: String(row.id),
      workspaceId: String(row.workspace_id),
      name: String(row.name),
      host: String(row.host),
      port: Number(row.port),
      username: String(row.username),
      authType: row.auth_type === 'password' ? 'password' : 'private_key',
      credentialFingerprint: String(row.credential_fingerprint),
      hostKeyFingerprint: row.host_key_fingerprint ? String(row.host_key_fingerprint) : null,
      hostKeyTrusted: Boolean(row.host_key_trusted),
      jumpHost: row.jump_host ? String(row.jump_host) : null,
      tags: JSON.parse(String(row.tags_json || '[]')) as string[],
      status: String(row.status) as ServerStatus,
      osInfo: row.os_info ? String(row.os_info) : null,
      arch: row.arch ? String(row.arch) : null,
      packageManager: row.package_manager ? String(row.package_manager) : null,
      hasSudo: row.has_sudo === null ? null : Boolean(row.has_sudo),
      latencyMs: row.latency_ms === null ? null : Number(row.latency_ms),
      onboarded: Boolean(row.onboarded),
      maxConcurrency: Number(row.max_concurrency || 3),
      tools: JSON.parse(String(row.tools_json || '{}')) as Record<string, ToolVersionInfo>,
      hasProviderConfig: Boolean(row.has_provider_config),
      lastSeenAt: row.last_seen_at ? String(row.last_seen_at) : null,
      createdAt: String(row.created_at),
    };
  }

  listServers(workspaceId: string): ServerRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM servers WHERE workspace_id = ? ORDER BY created_at ASC')
      .all(workspaceId) as Record<string, unknown>[];
    return rows.map((r) => this.mapServerRow(r));
  }

  getServer(workspaceId: string, serverId: string): ServerRecord | null {
    const row = this.db
      .prepare('SELECT * FROM servers WHERE workspace_id = ? AND id = ?')
      .get(workspaceId, serverId) as Record<string, unknown> | undefined;
    return row ? this.mapServerRow(row) : null;
  }

  getServerDecryptedSecrets(workspaceId: string, serverId: string): StoredServerSecrets | null {
    const row = this.db
      .prepare('SELECT encrypted_secrets FROM servers WHERE workspace_id = ? AND id = ?')
      .get(workspaceId, serverId) as { encrypted_secrets: string } | undefined;
    if (!row) return null;
    try {
      return JSON.parse(decryptSecretEnvelope(row.encrypted_secrets)) as StoredServerSecrets;
    } catch {
      return null;
    }
  }

  createServer(
    workspaceId: string,
    input: {
      name: string;
      host: string;
      port: number;
      username: string;
      authType: 'private_key' | 'password';
      secret: string;
      passphrase: string;
      jumpHost?: string | null;
      tags: string[];
      maxConcurrency: number;
      providerConfigYaml: string;
    },
  ): ServerRecord {
    const id = `srv-${crypto.randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();
    const fingerprint = computeCredentialFingerprint(input.secret);
    const encrypted = encryptSecretEnvelope(
      JSON.stringify({
        secret: input.secret,
        passphrase: input.passphrase,
        providerConfigYaml: input.providerConfigYaml,
      }),
    );

    this.db
      .prepare(
        `INSERT INTO servers (
          id, workspace_id, name, host, port, username, auth_type, encrypted_secrets,
          credential_fingerprint, host_key_fingerprint, host_key_trusted, jump_host,
          tags_json, status, onboarded, max_concurrency, tools_json, has_provider_config, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        workspaceId,
        input.name,
        input.host,
        input.port,
        input.username,
        input.authType,
        encrypted,
        fingerprint,
        null,
        0,
        input.jumpHost ?? null,
        JSON.stringify(input.tags),
        'needs_attention',
        0,
        input.maxConcurrency,
        JSON.stringify({}),
        input.providerConfigYaml.trim().length > 0 ? 1 : 0,
        now,
      );

    return this.getServer(workspaceId, id)!;
  }

  replaceServerSecret(
    workspaceId: string,
    serverId: string,
    authType: 'private_key' | 'password',
    secret: string,
    passphrase: string,
  ): ServerRecord | null {
    const existing = this.getServerDecryptedSecrets(workspaceId, serverId);
    const providerConfigYaml = existing?.providerConfigYaml ?? '';
    const fingerprint = computeCredentialFingerprint(secret);
    const encrypted = encryptSecretEnvelope(JSON.stringify({ secret, passphrase, providerConfigYaml }));
    this.db
      .prepare(
        'UPDATE servers SET auth_type = ?, encrypted_secrets = ?, credential_fingerprint = ? WHERE workspace_id = ? AND id = ?',
      )
      .run(authType, encrypted, fingerprint, workspaceId, serverId);
    return this.getServer(workspaceId, serverId);
  }

  updateServerRuntime(
    workspaceId: string,
    serverId: string,
    patch: Partial<{
      status: ServerStatus;
      osInfo: string | null;
      arch: string | null;
      packageManager: string | null;
      hasSudo: boolean | null;
      latencyMs: number | null;
      onboarded: boolean;
      tools: Record<string, ToolVersionInfo>;
      hostKeyFingerprint: string | null;
      hostKeyTrusted: boolean;
      lastSeenAt: string | null;
    }>,
  ): ServerRecord | null {
    const current = this.getServer(workspaceId, serverId);
    if (!current) return null;
    this.db
      .prepare(
        `UPDATE servers SET
          status = ?, os_info = ?, arch = ?, package_manager = ?, has_sudo = ?,
          latency_ms = ?, onboarded = ?, tools_json = ?, host_key_fingerprint = ?,
          host_key_trusted = ?, last_seen_at = ?
         WHERE workspace_id = ? AND id = ?`,
      )
      .run(
        patch.status ?? current.status,
        patch.osInfo !== undefined ? patch.osInfo : current.osInfo,
        patch.arch !== undefined ? patch.arch : current.arch,
        patch.packageManager !== undefined ? patch.packageManager : current.packageManager,
        patch.hasSudo !== undefined ? (patch.hasSudo === null ? null : patch.hasSudo ? 1 : 0) : current.hasSudo === null ? null : current.hasSudo ? 1 : 0,
        patch.latencyMs !== undefined ? patch.latencyMs : current.latencyMs,
        patch.onboarded !== undefined ? (patch.onboarded ? 1 : 0) : current.onboarded ? 1 : 0,
        JSON.stringify(patch.tools ?? current.tools),
        patch.hostKeyFingerprint !== undefined ? patch.hostKeyFingerprint : current.hostKeyFingerprint,
        patch.hostKeyTrusted !== undefined ? (patch.hostKeyTrusted ? 1 : 0) : current.hostKeyTrusted ? 1 : 0,
        patch.lastSeenAt !== undefined ? patch.lastSeenAt : current.lastSeenAt,
        workspaceId,
        serverId,
      );
    return this.getServer(workspaceId, serverId);
  }

  deleteServer(workspaceId: string, serverId: string): boolean {
    const res = this.db
      .prepare('DELETE FROM servers WHERE workspace_id = ? AND id = ?')
      .run(workspaceId, serverId);
    return res.changes > 0;
  }

  // ---- Workflows ----
  listWorkflows(workspaceId: string, options?: { includeArchived?: boolean }): WorkflowGraph[] {
    const sql = options?.includeArchived
      ? 'SELECT graph_json, settings_json, target_label, created_at, archived_at FROM workflows WHERE workspace_id = ? ORDER BY updated_at DESC'
      : 'SELECT graph_json, settings_json, target_label, created_at, archived_at FROM workflows WHERE workspace_id = ? AND archived_at IS NULL ORDER BY updated_at DESC';
    const rows = this.db.prepare(sql).all(workspaceId) as Array<{
      graph_json: string;
      settings_json: string | null;
      target_label: string;
      created_at: string | null;
      archived_at: string | null;
    }>;
    return rows.map((r) => {
      const parsed = JSON.parse(r.graph_json) as WorkflowGraph;
      const settings = r.settings_json ? (JSON.parse(r.settings_json) as WorkflowSettings) : parsed.settings;
      return normalizeWorkflowGraph(
        {
          ...parsed,
          settings,
          targetLabel: r.target_label || parsed.targetLabel,
          createdAt: r.created_at ?? parsed.createdAt,
          archivedAt: r.archived_at ?? parsed.archivedAt ?? null,
        },
        workspaceId,
      );
    });
  }

  listAllScheduledWorkflows(): WorkflowGraph[] {
    const rows = this.db
      .prepare('SELECT workspace_id, graph_json, settings_json, target_label, created_at, archived_at FROM workflows WHERE archived_at IS NULL')
      .all() as Array<{
      workspace_id: string;
      graph_json: string;
      settings_json: string | null;
      target_label: string;
      created_at: string | null;
      archived_at: string | null;
    }>;
    const out: WorkflowGraph[] = [];
    for (const r of rows) {
      const parsed = JSON.parse(r.graph_json) as WorkflowGraph;
      const settings = r.settings_json ? (JSON.parse(r.settings_json) as WorkflowSettings) : parsed.settings;
      const normalized = normalizeWorkflowGraph(
        {
          ...parsed,
          settings,
          targetLabel: r.target_label || parsed.targetLabel,
          createdAt: r.created_at ?? parsed.createdAt,
          archivedAt: r.archived_at ?? null,
        },
        r.workspace_id,
      );
      if (normalized.settings?.schedule && normalized.settings.schedule !== 'manual') {
        out.push(normalized);
      }
    }
    return out;
  }

  getWorkflow(workspaceId: string, workflowId: string): WorkflowGraph | null {
    const row = this.db
      .prepare(
        'SELECT graph_json, settings_json, target_label, created_at, archived_at FROM workflows WHERE workspace_id = ? AND id = ?',
      )
      .get(workspaceId, workflowId) as
      | {
          graph_json: string;
          settings_json: string | null;
          target_label: string;
          created_at: string | null;
          archived_at: string | null;
        }
      | undefined;
    if (!row) return null;
    const parsed = JSON.parse(row.graph_json) as WorkflowGraph;
    const settings = row.settings_json ? (JSON.parse(row.settings_json) as WorkflowSettings) : parsed.settings;
    return normalizeWorkflowGraph(
      {
        ...parsed,
        settings,
        targetLabel: row.target_label || parsed.targetLabel,
        createdAt: row.created_at ?? parsed.createdAt,
        archivedAt: row.archived_at ?? parsed.archivedAt ?? null,
      },
      workspaceId,
    );
  }

  saveWorkflow(workspaceId: string, workflow: WorkflowGraph): WorkflowGraph {
    const existing = this.getWorkflow(workspaceId, workflow.id);
    const now = new Date().toISOString();
    const servers = this.listServers(workspaceId);
    const defaultSrv = servers[0]?.id ?? null;
    const normalized = normalizeWorkflowGraph(
      {
        ...workflow,
        createdAt: existing?.createdAt ?? workflow.createdAt ?? now,
        updatedAt: now,
        archivedAt: workflow.archivedAt !== undefined ? workflow.archivedAt : existing?.archivedAt ?? null,
      },
      workspaceId,
      defaultSrv,
    );

    this.db
      .prepare(
        `INSERT INTO workflows (id, workspace_id, name, description, target_label, settings_json, graph_json, created_at, updated_at, archived_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           description = excluded.description,
           target_label = excluded.target_label,
           settings_json = excluded.settings_json,
           graph_json = excluded.graph_json,
           updated_at = excluded.updated_at,
           archived_at = excluded.archived_at`,
      )
      .run(
        normalized.id,
        workspaceId,
        normalized.name,
        normalized.description,
        normalized.targetLabel ?? '',
        JSON.stringify(normalized.settings),
        JSON.stringify(normalized),
        normalized.createdAt ?? now,
        normalized.updatedAt,
        normalized.archivedAt ?? null,
      );
    return normalized;
  }

  createWorkflow(
    workspaceId: string,
    input: {
      name: string;
      description?: string;
      targetLabel?: string;
      templateId?: string;
    },
  ): WorkflowGraph {
    const servers = this.listServers(workspaceId);
    const primarySrv = servers[0]?.id ?? null;
    const secondarySrv = servers[1]?.id ?? primarySrv;
    const templates = buildTemplates(primarySrv ?? 'srv-recon-01', secondarySrv ?? 'srv-recon-01');
    const tpl = input.templateId ? templates.find((t) => t.id === input.templateId) : undefined;
    const id = `wf-${crypto.randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();
    const domain = (input.targetLabel ?? '').trim();

    let nodes = tpl ? structuredClone(tpl.nodes) : [];
    let edges = tpl ? structuredClone(tpl.edges) : [];

    if (!tpl) {
      // Clean minimal starter graph with Target + subfinder
      nodes = [
        {
          id: 'n1',
          type: 'reconNode',
          position: { x: 80, y: 180 },
          data: {
            type: 'target',
            label: 'Target',
            serverId: null,
            config: { targets: domain || 'example.com', deduplicate: true },
          },
        },
        {
          id: 'n2',
          type: 'reconNode',
          position: { x: 400, y: 180 },
          data: {
            type: 'subfinder',
            label: 'subfinder',
            serverId: primarySrv,
            config: { sources: 'all', recursive: false, rateLimit: 50, timeoutSec: 180, providerConfigPath: '' },
          },
        },
      ];
      edges = [{ id: 'e1-2', source: 'n1', sourceHandle: 'out', target: 'n2', targetHandle: 'in' }];
    } else if (domain) {
      nodes = nodes.map((n) =>
        n.data.type === 'target' ? { ...n, data: { ...n.data, config: { ...n.data.config, targets: domain } } } : n,
      );
    }

    const inScope = domain ? [`*.${domain.replace(/^\*\./, '')}`, domain.replace(/^\*\./, '')] : tpl?.scope.inScope ?? ['example.com'];
    const outOfScope = domain ? [`admin.${domain.replace(/^\*\./, '')}`] : tpl?.scope.outOfScope ?? [];

    const graph: WorkflowGraph = {
      id,
      workspaceId,
      name: input.name.trim(),
      description: input.description ?? tpl?.description ?? '',
      targetLabel: domain || inScope[0]?.replace(/^\*\./, '') || 'target.example',
      nodes,
      edges,
      scope: {
        inScope,
        outOfScope,
        notes: '',
        authorized: false,
        authorizedAt: null,
        authorizedBy: null,
      },
      settings: {
        scopeIn: inScope,
        scopeOut: outOfScope,
        defaultRate: 50,
        concurrencyPerServer: 3,
        nodeTimeoutMin: 30,
        runTimeoutMin: 240,
        schedule: 'manual',
        notifyOnNew: true,
        notifyChannels: [],
        authorizedAckAt: null,
        authorizedAckBy: null,
        defaultServerId: primarySrv,
      },
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
    };

    return this.saveWorkflow(workspaceId, graph);
  }

  updateWorkflowSettings(
    workspaceId: string,
    workflowId: string,
    settings: WorkflowSettings,
    extra?: { name?: string; description?: string; targetLabel?: string },
  ): WorkflowGraph | null {
    const existing = this.getWorkflow(workspaceId, workflowId);
    if (!existing) return null;
    const authorized = Boolean(settings.authorizedAckAt);
    const updated: WorkflowGraph = {
      ...existing,
      name: extra?.name?.trim() || existing.name,
      description: extra?.description !== undefined ? extra.description : existing.description,
      targetLabel: extra?.targetLabel !== undefined ? extra.targetLabel.trim() : existing.targetLabel,
      settings,
      scope: {
        ...existing.scope,
        inScope: [...settings.scopeIn],
        outOfScope: [...settings.scopeOut],
        authorized,
        authorizedAt: settings.authorizedAckAt,
        authorizedBy: settings.authorizedAckBy,
      },
      scheduleCron: settings.schedule === 'manual' ? null : settings.schedule,
    };
    return this.saveWorkflow(workspaceId, updated);
  }

  duplicateWorkflow(workspaceId: string, workflowId: string): WorkflowGraph | null {
    const existing = this.getWorkflow(workspaceId, workflowId);
    if (!existing) return null;
    const now = new Date().toISOString();
    const copy: WorkflowGraph = {
      ...structuredClone(existing),
      id: `wf-${crypto.randomUUID().slice(0, 8)}`,
      name: `${existing.name} (copy)`,
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
      scope: {
        ...existing.scope,
        authorized: false,
        authorizedAt: null,
        authorizedBy: null,
      },
      settings: existing.settings
        ? {
            ...structuredClone(existing.settings),
            authorizedAckAt: null,
            authorizedAckBy: null,
          }
        : undefined,
    };
    return this.saveWorkflow(workspaceId, copy);
  }

  archiveWorkflow(workspaceId: string, workflowId: string, archived = true): WorkflowGraph | null {
    const existing = this.getWorkflow(workspaceId, workflowId);
    if (!existing) return null;
    return this.saveWorkflow(workspaceId, {
      ...existing,
      archivedAt: archived ? new Date().toISOString() : null,
    });
  }

  // ---- Runs & RunNodes ----
  saveRun(run: RunRecord): void {
    const counts: RunCounts = run.counts ?? computeItemCounts(run.mergedItems);
    const progress = run.progress ?? (run.status === 'done' ? 100 : computeWeightedRunProgress(run.nodeResults).progress);
    const enriched: RunRecord = {
      ...run,
      trigger: run.trigger ?? 'manual',
      progress,
      counts,
    };
    this.db
      .prepare(
        `INSERT INTO runs (id, workspace_id, workflow_id, workflow_name, status, trigger, transport_mode, progress, counts_json, started_at, finished_at, duration_ms, run_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           status = excluded.status,
           trigger = excluded.trigger,
           progress = excluded.progress,
           counts_json = excluded.counts_json,
           finished_at = excluded.finished_at,
           duration_ms = excluded.duration_ms,
           run_json = excluded.run_json`,
      )
      .run(
        enriched.id,
        enriched.workspaceId,
        enriched.workflowId,
        enriched.workflowName,
        enriched.status,
        enriched.trigger,
        enriched.transportMode,
        enriched.progress,
        JSON.stringify(counts),
        enriched.startedAt,
        enriched.finishedAt,
        enriched.durationMs,
        JSON.stringify(enriched),
      );

    // Sync normalized run_nodes rows for recovery & fast inspection
    const upsertNode = this.db.prepare(
      `INSERT INTO run_nodes (
        id, run_id, node_id, status, server_id, progress, started_at, finished_at,
        exit_code, remote_pid, remote_log_path, items_out, error_message
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        status = excluded.status,
        server_id = excluded.server_id,
        progress = excluded.progress,
        started_at = excluded.started_at,
        finished_at = excluded.finished_at,
        exit_code = excluded.exit_code,
        remote_pid = excluded.remote_pid,
        remote_log_path = excluded.remote_log_path,
        items_out = excluded.items_out,
        error_message = excluded.error_message`,
    );
    const tx = this.db.transaction((nodes: NodeRunResult[]) => {
      for (const nr of nodes) {
        upsertNode.run(
          `${enriched.id}:${nr.nodeId}`,
          enriched.id,
          nr.nodeId,
          nr.status,
          nr.serverId,
          nr.progress ?? null,
          nr.startedAt,
          nr.finishedAt,
          nr.exitCode ?? null,
          nr.remotePid ?? null,
          nr.remoteLogPath ?? null,
          nr.itemCount,
          nr.error,
        );
      }
    });
    tx(Object.values(enriched.nodeResults));
  }

  listRuns(workspaceId: string, limit = 50, workflowId?: string): RunRecord[] {
    const rows = workflowId
      ? (this.db
          .prepare('SELECT run_json FROM runs WHERE workspace_id = ? AND workflow_id = ? ORDER BY started_at DESC LIMIT ?')
          .all(workspaceId, workflowId, limit) as Array<{ run_json: string }>)
      : (this.db
          .prepare('SELECT run_json FROM runs WHERE workspace_id = ? ORDER BY started_at DESC LIMIT ?')
          .all(workspaceId, limit) as Array<{ run_json: string }>);
    return rows.map((r) => JSON.parse(r.run_json) as RunRecord);
  }

  listIncompleteRuns(): RunRecord[] {
    const rows = this.db
      .prepare("SELECT run_json FROM runs WHERE status IN ('running', 'queued', 'paused') ORDER BY started_at ASC")
      .all() as Array<{ run_json: string }>;
    return rows.map((r) => JSON.parse(r.run_json) as RunRecord);
  }

  listRunNodes(runId: string): RunNodeRow[] {
    const rows = this.db
      .prepare('SELECT * FROM run_nodes WHERE run_id = ?')
      .all(runId) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      runId: String(r.run_id),
      nodeId: String(r.node_id),
      status: String(r.status),
      serverId: r.server_id ? String(r.server_id) : null,
      progress: r.progress === null || r.progress === undefined ? null : Number(r.progress),
      startedAt: r.started_at ? String(r.started_at) : null,
      finishedAt: r.finished_at ? String(r.finished_at) : null,
      exitCode: r.exit_code === null || r.exit_code === undefined ? null : Number(r.exit_code),
      remotePid: r.remote_pid === null || r.remote_pid === undefined ? null : Number(r.remote_pid),
      remoteLogPath: r.remote_log_path ? String(r.remote_log_path) : null,
      itemsOut: Number(r.items_out || 0),
      errorMessage: r.error_message ? String(r.error_message) : null,
    }));
  }

  getRun(workspaceId: string, runId: string): RunRecord | null {
    const row = this.db
      .prepare('SELECT run_json FROM runs WHERE workspace_id = ? AND id = ?')
      .get(workspaceId, runId) as { run_json: string } | undefined;
    return row ? (JSON.parse(row.run_json) as RunRecord) : null;
  }

  getLatestRunForWorkflow(workspaceId: string, workflowId: string): RunRecord | null {
    const row = this.db
      .prepare('SELECT run_json FROM runs WHERE workspace_id = ? AND workflow_id = ? ORDER BY started_at DESC LIMIT 1')
      .get(workspaceId, workflowId) as { run_json: string } | undefined;
    return row ? (JSON.parse(row.run_json) as RunRecord) : null;
  }

  getLatestCompletedRunForWorkflow(workspaceId: string, workflowId: string, excludeRunId?: string): RunRecord | null {
    const rows = this.db
      .prepare(
        `SELECT run_json FROM runs
         WHERE workspace_id = ? AND workflow_id = ? AND status = 'done'
         ORDER BY started_at DESC LIMIT 5`,
      )
      .all(workspaceId, workflowId) as Array<{ run_json: string }>;
    for (const r of rows) {
      const parsed = JSON.parse(r.run_json) as RunRecord;
      if (parsed.id !== excludeRunId) return parsed;
    }
    return null;
  }

  // ---- Scheduler State ----
  getLastScheduledMinute(workflowId: string): string | null {
    const row = this.db
      .prepare('SELECT last_triggered_minute FROM scheduler_state WHERE workflow_id = ?')
      .get(workflowId) as { last_triggered_minute: string } | undefined;
    return row?.last_triggered_minute ?? null;
  }

  markScheduledMinute(workflowId: string, minuteKey: string): void {
    this.db
      .prepare(
        `INSERT INTO scheduler_state (workflow_id, last_triggered_minute, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(workflow_id) DO UPDATE SET
           last_triggered_minute = excluded.last_triggered_minute,
           updated_at = excluded.updated_at`,
      )
      .run(workflowId, minuteKey, new Date().toISOString());
  }

  // ---- Activities ----
  appendActivity(entry: Omit<ActivityEntry, 'id' | 'createdAt'>): ActivityEntry {
    const full: ActivityEntry = {
      ...entry,
      id: `act-${crypto.randomUUID().slice(0, 10)}`,
      createdAt: new Date().toISOString(),
    };
    this.db
      .prepare(
        `INSERT INTO activities (id, workspace_id, workflow_id, workflow_name, run_id, type, message, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        full.id,
        full.workspaceId,
        full.workflowId,
        full.workflowName ?? null,
        full.runId,
        full.type,
        full.message,
        full.createdAt,
      );
    return full;
  }

  listActivities(workspaceId: string, limit = 40): ActivityEntry[] {
    const rows = this.db
      .prepare('SELECT * FROM activities WHERE workspace_id = ? ORDER BY created_at DESC LIMIT ?')
      .all(workspaceId, limit) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      workspaceId: String(r.workspace_id),
      workflowId: r.workflow_id ? String(r.workflow_id) : null,
      workflowName: r.workflow_name ? String(r.workflow_name) : null,
      runId: r.run_id ? String(r.run_id) : null,
      type: String(r.type) as ActivityType,
      message: String(r.message),
      createdAt: String(r.created_at),
    }));
  }

  // ---- Append-only Audit Log ----
  appendAuditLog(entry: Omit<AuditEntry, 'id' | 'createdAt'>): AuditEntry {
    const full: AuditEntry = {
      ...entry,
      id: `aud-${crypto.randomUUID().slice(0, 10)}`,
      createdAt: new Date().toISOString(),
    };
    this.db
      .prepare(
        `INSERT INTO audit_logs (
          id, workspace_id, user_id, user_email, run_id, node_id, server_id, server_name, action, command_redacted, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        full.id,
        full.workspaceId,
        full.userId,
        full.userEmail,
        full.runId,
        full.nodeId,
        full.serverId,
        full.serverName,
        full.action,
        full.commandRedacted,
        full.createdAt,
      );
    return full;
  }

  listAuditLogs(workspaceId: string, limit = 100): AuditEntry[] {
    const rows = this.db
      .prepare('SELECT * FROM audit_logs WHERE workspace_id = ? ORDER BY created_at DESC LIMIT ?')
      .all(workspaceId, limit) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      workspaceId: String(r.workspace_id),
      userId: String(r.user_id),
      userEmail: String(r.user_email),
      runId: r.run_id ? String(r.run_id) : null,
      nodeId: r.node_id ? String(r.node_id) : null,
      serverId: r.server_id ? String(r.server_id) : null,
      serverName: r.server_name ? String(r.server_name) : null,
      action: String(r.action),
      commandRedacted: String(r.command_redacted),
      createdAt: String(r.created_at),
    }));
  }

  // ---- Settings ----
  getSettings(workspaceId: string): { transportMode: 'mock' | 'ssh'; rateLimits: RateLimitDefaults } {
    const row = this.db
      .prepare('SELECT transport_mode, rate_limits_json FROM workspace_settings WHERE workspace_id = ?')
      .get(workspaceId) as { transport_mode: string; rate_limits_json: string } | undefined;
    if (!row) {
      return { transportMode: 'mock', rateLimits: DEFAULT_RATE_LIMITS };
    }
    return {
      transportMode: row.transport_mode === 'ssh' ? 'ssh' : 'mock',
      rateLimits: { ...DEFAULT_RATE_LIMITS, ...(JSON.parse(row.rate_limits_json) as Partial<RateLimitDefaults>) },
    };
  }

  updateSettings(
    workspaceId: string,
    patch: Partial<{ transportMode: 'mock' | 'ssh'; rateLimits: RateLimitDefaults }>,
  ): { transportMode: 'mock' | 'ssh'; rateLimits: RateLimitDefaults } {
    const cur = this.getSettings(workspaceId);
    const nextTransport = patch.transportMode ?? cur.transportMode;
    const nextRates = patch.rateLimits ?? cur.rateLimits;
    this.db
      .prepare(
        `INSERT INTO workspace_settings (workspace_id, transport_mode, rate_limits_json, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(workspace_id) DO UPDATE SET
           transport_mode = excluded.transport_mode,
           rate_limits_json = excluded.rate_limits_json,
           updated_at = excluded.updated_at`,
      )
      .run(workspaceId, nextTransport, JSON.stringify(nextRates), new Date().toISOString());
    return { transportMode: nextTransport, rateLimits: nextRates };
  }
}

export const db = new ReconDatabase();
