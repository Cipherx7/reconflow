import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import Database from 'better-sqlite3';
import { ReconDatabase } from '../../server/db';
import type { RunRecord, WorkflowGraph } from '../types';

function makeTempDbPath(tag: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `rf-mig-${tag}-`));
  return path.join(dir, 'reconflow.db');
}

test('E4 + F1 + F2 migrations: defaultServerId -> per-node, global exclusions -> workflows, per-workflow retention mode -> global, idempotent', () => {
  const dbPath = makeTempDbPath('all');
  const now = new Date().toISOString();

  // Bootstrap a legacy database before ReconDatabase runs migrations
  const first = new ReconDatabase(dbPath);
  const wsId = 'ws-legacy-mig';
  first.createAnonymousWorkspace({
    workspaceId: wsId,
    name: 'Migration Test',
    recoveryKeyHash: 'hash_mig',
    ip: '127.0.0.1',
  });
  first.close();

  // Inject legacy schema column (global_exclusions_json) and legacy workflow JSON fields directly
  const raw = new Database(dbPath);
  raw.exec(`ALTER TABLE workspace_settings ADD COLUMN global_exclusions_json TEXT`);
  raw
    .prepare(`UPDATE workspace_settings SET global_exclusions_json = ? WHERE workspace_id = ?`)
    .run(JSON.stringify(['global-blocked.example.com', '10.0.0.0/8']), wsId);

  const mkLegacyWf = (
    id: string,
    name: string,
    extraSettings: Record<string, unknown>,
    nodes: unknown[],
  ) => ({
    id,
    workspaceId: wsId,
    name,
    description: '',
    targetLabel: 'example.com',
    nodes,
    edges: [],
    scope: {
      inScope: ['example.com'],
      outOfScope: ['existing-excl.example.com'],
      notes: '',
      authorized: true,
      authorizedAt: now,
      authorizedBy: 'tester',
    },
    settings: {
      scopeIn: ['example.com'],
      scopeOut: ['existing-excl.example.com'],
      defaultRate: 50,
      concurrencyPerServer: 3,
      nodeTimeoutMin: 30,
      runTimeoutMin: 240,
      schedule: 'manual',
      notifyOnNew: false,
      notifyChannels: [],
      authorizedAckAt: now,
      authorizedAckBy: 'tester',
      ...extraSettings,
    },
    updatedAt: now,
  });

  const wf1 = mkLegacyWf(
    'wf-m1',
    'WF 1',
    { defaultServerId: 'srv-default', runRetentionMaxCount: 75, runRetentionMaxDays: 30 },
    [
      { id: 'n-trig', type: 'reconNode', position: { x: 0, y: 0 }, data: { type: 'trigger_manual', label: 'Manual', serverId: null, pinned: true, config: {} } },
      { id: 'n-target', type: 'reconNode', position: { x: 100, y: 0 }, data: { type: 'target', label: 'Target', serverId: null, config: { targets: 'example.com' } } },
      { id: 'n-sub', type: 'reconNode', position: { x: 200, y: 0 }, data: { type: 'subfinder', label: 'subfinder', serverId: null, pinned: true, config: {} } },
      { id: 'n-httpx', type: 'reconNode', position: { x: 300, y: 0 }, data: { type: 'httpx', label: 'httpx', serverId: 'srv-custom', config: {} } },
      { id: 'n-crt', type: 'reconNode', position: { x: 400, y: 0 }, data: { type: 'crtsh', label: 'crt.sh', serverId: null, config: {} } },
    ],
  );
  const wf2 = mkLegacyWf(
    'wf-m2',
    'WF 2',
    { defaultServerId: 'srv-default', runRetentionMaxCount: 75, runRetentionMaxDays: 30 },
    [
      { id: 'n-amass', type: 'reconNode', position: { x: 0, y: 0 }, data: { type: 'amass', label: 'amass', serverId: null, config: {} } },
    ],
  );
  const wf3 = mkLegacyWf(
    'wf-m3',
    'WF 3',
    { runRetentionMaxCount: 500, runRetentionMaxDays: 180 },
    [],
  );

  const ins = raw.prepare(
    `INSERT INTO workflows (id, workspace_id, name, revision, graph_json, updated_at) VALUES (?, ?, ?, 1, ?, ?)`,
  );
  for (const wf of [wf1, wf2, wf3]) {
    ins.run(wf.id, wsId, wf.name, JSON.stringify(wf), now);
  }
  raw.close();

  // Reopen with ReconDatabase -> triggers idempotent canvas-cleanup migrations
  const migrated = new ReconDatabase(dbPath);
  const report = migrated.getMigrationReport();

  // E4 checks: workflow defaultServerId is preserved in Workflow Settings; legacy node pinned flag is stripped
  assert.equal(report.migratedDefaultServerWorkflows, 0);
  assert.equal(report.migratedDefaultServerNodes, 0);

  const loadedWf1 = migrated.getWorkflow(wsId, 'wf-m1')!;
  const loadedWf2 = migrated.getWorkflow(wsId, 'wf-m2')!;
  const loadedWf3 = migrated.getWorkflow(wsId, 'wf-m3')!;

  assert.equal(loadedWf1.settings?.defaultServerId, 'srv-default', 'Workflow defaultServerId must be preserved');
  assert.equal(loadedWf2.settings?.defaultServerId, 'srv-default', 'Workflow defaultServerId must be preserved');
  assert.equal(loadedWf1.nodes.find((n) => n.id === 'n-sub')?.data.serverId, null, 'Node inherits workflow default dynamically');
  assert.equal(loadedWf1.nodes.find((n) => n.id === 'n-httpx')?.data.serverId, 'srv-custom', 'Existing per-node server must not be overwritten');
  assert.equal(loadedWf1.nodes.find((n) => n.id === 'n-target')?.data.serverId, null, 'Target must stay null');
  assert.equal(loadedWf1.nodes.find((n) => n.id === 'n-crt')?.data.serverId, null, 'Built-in HTTP crtsh must stay null');
  assert.equal(loadedWf1.nodes.find((n) => n.id === 'n-trig')?.data.serverId, null, 'Trigger must stay null');
  assert.equal('pinned' in (loadedWf1.nodes.find((n) => n.id === 'n-sub')?.data ?? {}), false, 'Legacy node pinned flag must be stripped');
  assert.equal(loadedWf2.nodes.find((n) => n.id === 'n-amass')?.data.serverId, null);

  // F1 checks: global exclusions merged into every workflow and cleared globally
  assert.equal(report.migratedGlobalExclusionsWorkflows, 3);
  for (const wf of [loadedWf1, loadedWf2, loadedWf3]) {
    assert.ok(wf.scope.outOfScope.includes('existing-excl.example.com'));
    assert.ok(wf.scope.outOfScope.includes('global-blocked.example.com'));
    assert.ok(wf.scope.outOfScope.includes('10.0.0.0/8'));
  }

  // F2 checks: mode across workflows (75 / 30 appeared twice vs 500 / 180 once) becomes global default
  assert.equal(report.migratedRetentionWorkflows, 3);
  assert.equal(report.retentionOldValues.length, 3);
  assert.deepEqual(report.chosenGlobalRetention, { maxRunsPerWorkflow: 75, maxRunAgeDays: 30 });
  const settings = migrated.getSettings(wsId);
  assert.deepEqual(settings.retention, { maxRunsPerWorkflow: 75, maxRunAgeDays: 30 });
  assert.equal('runRetentionMaxCount' in (loadedWf1.settings ?? {}), false);
  assert.equal('runRetentionMaxDays' in (loadedWf1.settings ?? {}), false);
  migrated.close();

  // Reopen again -> idempotent (0 new migrations)
  const secondOpen = new ReconDatabase(dbPath);
  const report2 = secondOpen.getMigrationReport();
  assert.equal(report2.migratedDefaultServerWorkflows, 0);
  assert.equal(report2.migratedDefaultServerNodes, 0);
  assert.equal(report2.migratedGlobalExclusionsWorkflows, 0);
  assert.equal(report2.migratedRetentionWorkflows, 0);
  secondOpen.close();

  fs.rmSync(path.dirname(dbPath), { recursive: true, force: true });
});

test('F2 global retention dry-run accurately counts runs & versions to delete, and GC reads only global retention', () => {
  const db = new ReconDatabase(':memory:');
  const wsId = 'ws-ret-gc';
  db.createAnonymousWorkspace({
    workspaceId: wsId,
    name: 'Retention GC Test',
    recoveryKeyHash: 'hash_ret',
    ip: '127.0.0.1',
  });

  const wf: WorkflowGraph = db.createWorkflow(wsId, {
    name: 'Retention WF',
    targetLabel: 'example.com',
  });

  // Create 15 runs across 3 distinct auto-created versions at spaced timestamps (1..15 days old)
  const baseNowMs = Date.parse('2026-12-10T12:00:00.000Z');
  for (let i = 0; i < 15; i++) {
    const updatedWf: WorkflowGraph = {
      ...wf,
      nodes: [
        {
          id: 'n-t',
          type: 'reconNode',
          position: { x: 0, y: 0 },
          data: { type: 'target', label: 'Target', serverId: null, config: { targets: `v${Math.floor(i / 5)}.example.com` } },
        },
      ],
    };
    const ver = db.ensureVersionForRun(wsId, updatedWf);
    const startedAt = new Date(baseNowMs - (15 - i) * 24 * 60 * 60 * 1000).toISOString();
    const run: RunRecord = {
      id: `run-${String(i).padStart(2, '0')}`,
      workspaceId: wsId,
      workflowId: wf.id,
      workflowName: wf.name,
      versionId: ver.id,
      versionNumber: ver.number,
      startedAt,
      finishedAt: startedAt,
      durationMs: 100,
      graphSnapshot: updatedWf,
      status: 'done',
      transportMode: 'mock',
      trigger: 'manual',
      nodeResults: {},
      mergedItems: [],
      diff: null,
      totalDroppedOutOfScope: 0,
      progress: 100,
    };
    db.saveRun(run);
  }

  // Dry-run shortening retention to max 10 runs & max 8 days (oldest 5 runs are >10 count AND oldest 7 runs are >8 days)
  const baseNowDate = new Date(baseNowMs);
  const dryRun = db.previewRetentionDryRun(
    wsId,
    { maxRunsPerWorkflow: 10, maxRunAgeDays: 8 },
    baseNowDate,
  );
  assert.equal(dryRun.runsToDelete, 7, 'Should identify 7 runs older than 8 days');
  assert.equal(dryRun.versionsToDelete, 1, 'Should identify the 1 orphaned unlabelled version whose 5 runs are all deleted');

  // Dry-run must NOT mutate data
  assert.equal(db.listRuns(wsId, 50, wf.id).length, 15);
  assert.equal(db.listWorkflowVersions(wsId, wf.id).length, 3);

  // Save global retention and run GC -> actual deletions must match dry-run prediction exactly
  db.updateSettings(wsId, { retention: { maxRunsPerWorkflow: 10, maxRunAgeDays: 8 } });
  const gc = db.runRetentionGarbageCollection(baseNowDate);
  assert.equal(gc.deletedRuns, dryRun.runsToDelete);
  assert.equal(gc.deletedVersions, dryRun.versionsToDelete);
  assert.equal(db.listRuns(wsId, 50, wf.id).length, 8);
  assert.equal(db.listWorkflowVersions(wsId, wf.id).length, 2);

  db.close();
});
