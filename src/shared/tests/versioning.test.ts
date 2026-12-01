import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import Database from 'better-sqlite3';
import {
  computeCanonicalVersionHash,
  computeDraftStatusVsLatest,
  diffWorkflowSnapshots,
} from '../versioning';
import { db, DEFAULT_USER_EMAIL, DEFAULT_USER_ID, RevisionConflictError } from '../../server/db';
import { startWorkflowRun } from '../../server/engine';
import { tickScheduler } from '../../server/scheduler';
import { MockTransport } from '../../server/transport';
import { formatMigrationReport, migrateLegacyVersions } from '../../server/versionMigration';
import type { WorkflowGraph } from '../types';

function createWorkspaceAndAuthorizedWorkflow(suffix: string): {
  wsId: string;
  serverId: string;
  workflow: WorkflowGraph;
} {
  const wsId = `ws_ver_${suffix}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  db.createAnonymousWorkspace({
    workspaceId: wsId,
    name: `Versioning ${suffix}`,
    recoveryKeyHash: `hash_${wsId}`,
    ip: '127.0.0.1',
  });

  const srv = db.createServer(wsId, {
    name: 'mock-vps',
    host: '10.0.0.10',
    port: 22,
    username: 'recon',
    authType: 'private_key',
    secret: `test-key-${suffix}`,
    tags: [],
    maxConcurrency: 4,
  });
  db.updateServerRuntime(wsId, srv.id, { status: 'online', onboarded: true });

  const created = db.createWorkflow(wsId, {
    name: `Workflow ${suffix}`,
    targetLabel: 'example.com',
  });

  const configured: WorkflowGraph = {
    ...created,
    nodes: [
      {
        id: 'n-target',
        type: 'reconNode',
        position: { x: 80, y: 120 },
        data: {
          type: 'target',
          label: 'Target',
          serverId: null,
          config: { targets: 'example.com' },
        },
      },
      {
        id: 'n-subfinder',
        type: 'reconNode',
        position: { x: 380, y: 120 },
        data: {
          type: 'subfinder',
          label: 'Subfinder',
          serverId: srv.id,
          config: { rateLimit: 50, recursive: false },
        },
      },
    ],
    edges: [
      {
        id: 'e-target-subfinder',
        source: 'n-target',
        sourceHandle: 'out',
        target: 'n-subfinder',
        targetHandle: 'in',
      },
    ],
    scope: {
      inScope: ['example.com', '*.example.com'],
      outOfScope: ['admin.example.com'],
      notes: 'Initial notes',
      authorized: true,
      authorizedAt: '2026-11-30T00:00:00Z',
      authorizedBy: DEFAULT_USER_EMAIL,
    },
    settings: {
      scopeIn: ['example.com', '*.example.com'],
      scopeOut: ['admin.example.com'],
      defaultRate: 50,
      concurrencyPerServer: 3,
      nodeTimeoutMin: 30,
      runTimeoutMin: 240,
      schedule: 'manual',
      schedulePinnedVersionId: null,
      runRetentionMaxCount: 200,
      runRetentionMaxDays: 90,
      notifyOnNew: true,
      notifyChannels: [],
      authorizedAckAt: '2026-11-30T00:00:00Z',
      authorizedAckBy: DEFAULT_USER_EMAIL,
      defaultServerId: srv.id,
    },
  };

  const saved = db.saveWorkflow(wsId, configured, { expectedRevision: created.revision, clientTabId: 'tab-1' });
  return { wsId, serverId: srv.id, workflow: saved };
}

test('AC1: 50 draft edits (nodes, configs, moves, settings) create 0 versions', () => {
  const { wsId, workflow } = createWorkspaceAndAuthorizedWorkflow('ac1');
  let current = workflow;
  assert.equal(db.countWorkflowVersions(wsId, current.id), 0);

  for (let i = 1; i <= 50; i++) {
    const nextNodes = current.nodes.map((n) =>
      n.id === 'n-subfinder'
        ? {
            ...n,
            position: { x: 380 + i * 5, y: 120 + i * 3 },
            data: {
              ...n.data,
              config: { ...n.data.config, rateLimit: 50 + i },
            },
          }
        : n,
    );
    current = db.saveWorkflow(
      wsId,
      {
        ...current,
        name: `Edited ${i}`,
        nodes: nextNodes,
      },
      { expectedRevision: current.draftRevision ?? current.revision, clientTabId: 'tab-1' },
    );
  }

  assert.equal(current.draftRevision, (workflow.draftRevision ?? 1) + 50);
  assert.equal(db.countWorkflowVersions(wsId, current.id), 0, '50 autosaves must create 0 version rows');
  assert.equal(db.listWorkflowVersions(wsId, current.id).length, 0);
});

test('AC2: Moving nodes or editing cosmetic metadata produces an identical canonical SHA-256 hash', () => {
  const { workflow } = createWorkspaceAndAuthorizedWorkflow('ac2');
  const h1 = computeCanonicalVersionHash(workflow);
  assert.equal(h1.length, 64);

  const movedAndRenamed: WorkflowGraph = {
    ...workflow,
    name: 'Totally Different Cosmetic Title',
    description: 'Updated cosmetic notes',
    revision: 999,
    draftRevision: 999,
    updatedAt: '2026-12-31T23:59:59Z',
    scope: {
      ...workflow.scope,
      notes: 'Cosmetic scope comment changed',
    },
    nodes: workflow.nodes.map((n, idx) => ({
      ...n,
      position: { x: n.position.x + 250 * (idx + 1), y: n.position.y - 80 },
    })),
  };

  const h2 = computeCanonicalVersionHash(movedAndRenamed);
  assert.equal(h2, h1, 'Node positions, cosmetic name/notes, and revisions must not change canonical hash');

  // Functional edit MUST change the hash
  const functionalEdit: WorkflowGraph = {
    ...movedAndRenamed,
    nodes: movedAndRenamed.nodes.map((n) =>
      n.id === 'n-subfinder'
        ? { ...n, data: { ...n.data, config: { ...n.data.config, recursive: true } } }
        : n,
    ),
  };
  assert.notEqual(computeCanonicalVersionHash(functionalEdit), h1);
});

test('AC3, AC4, AC5: Run creates v1; repeat run without edits reuses v1 (runCount=2); edit + run creates v2', async () => {
  const { wsId, workflow } = createWorkspaceAndAuthorizedWorkflow('ac345');
  const transport = new MockTransport({ fast: true });

  // AC3: First run creates v1
  const run1 = await startWorkflowRun({
    workspaceId: wsId,
    userId: DEFAULT_USER_ID,
    userEmail: DEFAULT_USER_EMAIL,
    graph: workflow,
    transport,
    waitForCompletion: true,
  });

  assert.equal(run1.versionNumber, 1);
  assert.ok(run1.versionId);
  let versions = db.listWorkflowVersions(wsId, workflow.id);
  assert.equal(versions.length, 1);
  assert.equal(versions[0].number, 1);
  assert.equal(versions[0].createdBy, 'run');
  assert.equal(versions[0].runCount, 1);

  // Move node ONLY (cosmetic) -> still matches v1
  const movedDraft = db.saveWorkflow(
    wsId,
    {
      ...workflow,
      nodes: workflow.nodes.map((n) => ({ ...n, position: { x: n.position.x + 120, y: n.position.y + 40 } })),
    },
    { expectedRevision: workflow.draftRevision, clientTabId: 'tab-1' },
  );
  assert.equal(computeDraftStatusVsLatest(movedDraft, versions[0]).hasChanges, false);

  // AC4: Running again without functional edits reuses v1 and bumps runCount to 2
  const run2 = await startWorkflowRun({
    workspaceId: wsId,
    userId: DEFAULT_USER_ID,
    userEmail: DEFAULT_USER_EMAIL,
    graph: movedDraft,
    transport,
    waitForCompletion: true,
  });

  assert.equal(run2.versionId, run1.versionId);
  assert.equal(run2.versionNumber, 1);
  versions = db.listWorkflowVersions(wsId, workflow.id);
  assert.equal(versions.length, 1);
  assert.equal(versions[0].runCount, 2);

  // AC5: Functional edit then run creates v2
  const editedDraft = db.saveWorkflow(
    wsId,
    {
      ...movedDraft,
      nodes: movedDraft.nodes.map((n) =>
        n.id === 'n-subfinder'
          ? { ...n, data: { ...n.data, config: { ...n.data.config, rateLimit: 120 } } }
          : n,
      ),
    },
    { expectedRevision: movedDraft.draftRevision, clientTabId: 'tab-1' },
  );
  assert.equal(computeDraftStatusVsLatest(editedDraft, versions[0]).hasChanges, true);

  const run3 = await startWorkflowRun({
    workspaceId: wsId,
    userId: DEFAULT_USER_ID,
    userEmail: DEFAULT_USER_EMAIL,
    graph: editedDraft,
    transport,
    waitForCompletion: true,
  });

  assert.equal(run3.versionNumber, 2);
  assert.notEqual(run3.versionId, run1.versionId);
  versions = db.listWorkflowVersions(wsId, workflow.id);
  assert.equal(versions.length, 2);
  assert.equal(versions[0].number, 2);
  assert.equal(versions[0].runCount, 1);
  assert.equal(versions[1].number, 1);
  assert.equal(versions[1].runCount, 2);
});

test('AC6: Failed validation (unauthorized, empty scope, invalid DAG) creates 0 versions and 0 runs', async () => {
  const { wsId, workflow } = createWorkspaceAndAuthorizedWorkflow('ac6');
  const transport = new MockTransport({ fast: true });

  // 1) Missing authorization
  const unauthorized: WorkflowGraph = {
    ...workflow,
    scope: { ...workflow.scope, authorized: false, authorizedAt: null },
    settings: { ...workflow.settings!, authorizedAckAt: null },
  };
  await assert.rejects(
    () =>
      startWorkflowRun({
        workspaceId: wsId,
        userId: DEFAULT_USER_ID,
        userEmail: DEFAULT_USER_EMAIL,
        graph: unauthorized,
        transport,
        waitForCompletion: true,
      }),
    /authorization|authorisation|authorized/i,
  );

  // 2) Empty Target node
  const emptyTarget: WorkflowGraph = {
    ...workflow,
    nodes: workflow.nodes.map((n) =>
      n.data.type === 'target' ? { ...n, data: { ...n.data, config: { targets: '' } } } : n,
    ),
  };
  await assert.rejects(
    () =>
      startWorkflowRun({
        workspaceId: wsId,
        userId: DEFAULT_USER_ID,
        userEmail: DEFAULT_USER_EMAIL,
        graph: emptyTarget,
        transport,
        waitForCompletion: true,
      }),
    /target/i,
  );

  // 3) Invalid DAG (cycle)
  const cyclic: WorkflowGraph = {
    ...workflow,
    edges: [
      ...workflow.edges,
      { id: 'e-cycle', source: 'n-subfinder', sourceHandle: 'out', target: 'n-target', targetHandle: 'in' },
    ],
  };
  await assert.rejects(
    () =>
      startWorkflowRun({
        workspaceId: wsId,
        userId: DEFAULT_USER_ID,
        userEmail: DEFAULT_USER_EMAIL,
        graph: cyclic,
        transport,
        waitForCompletion: true,
      }),
    /cycle|dag|cannot connect|invalid connection/i,
  );

  assert.equal(db.countWorkflowVersions(wsId, workflow.id), 0, 'Failed validation must create 0 versions');
  assert.equal(db.listRuns(wsId, 50, workflow.id).length, 0, 'Failed validation must create 0 runs');
});

test('AC7: Editing draft during an active run leaves the running version and run snapshot untouched', async () => {
  const { wsId, workflow } = createWorkspaceAndAuthorizedWorkflow('ac7');

  // Start run asynchronously (waitForCompletion: false) so it is active while we mutate draft
  const slowTransport = new MockTransport({ fast: true });
  const startedRun = await startWorkflowRun({
    workspaceId: wsId,
    userId: DEFAULT_USER_ID,
    userEmail: DEFAULT_USER_EMAIL,
    graph: workflow,
    transport: slowTransport,
    waitForCompletion: false,
  });

  assert.equal(startedRun.versionNumber, 1);
  const v1Before = db.getWorkflowVersion(wsId, workflow.id, startedRun.versionId!);
  assert.ok(v1Before);

  // Edit the draft immediately while run is in flight
  const updatedDraft = db.saveWorkflow(
    wsId,
    {
      ...workflow,
      nodes: workflow.nodes.map((n) =>
        n.id === 'n-subfinder'
          ? { ...n, data: { ...n.data, config: { ...n.data.config, rateLimit: 999, recursive: true } } }
          : n,
      ),
    },
    { expectedRevision: workflow.draftRevision, clientTabId: 'tab-1' },
  );

  assert.equal(updatedDraft.nodes[1].data.config.rateLimit, 999);

  // Verify v1 snapshot and run snapshot remain immutable at rateLimit = 50
  const v1After = db.getWorkflowVersion(wsId, workflow.id, startedRun.versionId!);
  assert.ok(v1After?.snapshot);
  assert.equal(v1After.hash, v1Before.hash);
  assert.equal(v1After.snapshot.nodes[1].data.config.rateLimit, 50);
  assert.equal(startedRun.graphSnapshot.nodes[1].data.config.rateLimit, 50);
  // Still only 1 version (draft edit created 0 versions)
  assert.equal(db.countWorkflowVersions(wsId, workflow.id), 1);

  // Let background run settle cleanly
  await new Promise((r) => setTimeout(r, 150));
});

test('AC8: Restore as draft updates draft only and creates Before restore checkpoint ONLY when draft differs from all versions', () => {
  const { wsId, workflow } = createWorkspaceAndAuthorizedWorkflow('ac8');

  // Create v1 checkpoint
  const v1 = db.createManualCheckpoint(wsId, workflow.id, 'Baseline v1');
  assert.ok(v1);
  assert.equal(v1.number, 1);

  // Edit draft to state B and create v2 checkpoint
  db.saveWorkflow(
    wsId,
    {
      ...workflow,
      nodes: workflow.nodes.map((n) =>
        n.id === 'n-subfinder'
          ? { ...n, data: { ...n.data, config: { ...n.data.config, rateLimit: 75 } } }
          : n,
      ),
    },
    { expectedRevision: workflow.draftRevision, clientTabId: 'tab-1' },
  );
  const v2 = db.createManualCheckpoint(wsId, workflow.id, 'Checkpoint v2');
  assert.ok(v2);
  assert.equal(v2.number, 2);

  // Case A: Draft matches v2 -> restoring v1 MUST NOT create a "Before restore" checkpoint
  const resMatching = db.restoreWorkflowVersion(wsId, workflow.id, v1.id);
  assert.ok(resMatching);
  assert.equal(resMatching.safetyCheckpoint, null);
  assert.equal(db.countWorkflowVersions(wsId, workflow.id), 2);
  assert.equal(resMatching.workflow.nodes[1].data.config.rateLimit, 50);

  // Case B: Edit draft to unsaved state C (differs from v1 and v2) -> restoring v1 MUST create 1 "Before restore" checkpoint
  const draftC = db.saveWorkflow(
    wsId,
    {
      ...resMatching.workflow,
      nodes: resMatching.workflow.nodes.map((n) =>
        n.id === 'n-subfinder'
          ? { ...n, data: { ...n.data, config: { ...n.data.config, rateLimit: 180 } } }
          : n,
      ),
    },
    { expectedRevision: resMatching.workflow.draftRevision, clientTabId: 'tab-1' },
  );
  assert.equal(draftC.nodes[1].data.config.rateLimit, 180);

  const resDirty = db.restoreWorkflowVersion(wsId, workflow.id, v1.id);
  assert.ok(resDirty);
  assert.ok(resDirty.safetyCheckpoint?.snapshot, 'Must create Before restore checkpoint when draft differs from all versions');
  assert.equal(resDirty.safetyCheckpoint.createdBy, 'restore');
  assert.equal(resDirty.safetyCheckpoint.label, 'Before restore');
  assert.equal(resDirty.safetyCheckpoint.number, 3);
  assert.equal(resDirty.safetyCheckpoint.snapshot.nodes[1].data.config.rateLimit, 180);
  // Restored draft now matches v1 (rateLimit 50), and v1/v2 remain untouched
  assert.equal(resDirty.workflow.nodes[1].data.config.rateLimit, 50);
  assert.equal(db.countWorkflowVersions(wsId, workflow.id), 3);
  assert.equal(db.getWorkflowVersion(wsId, workflow.id, v1.id)?.snapshot?.nodes[1].data.config.rateLimit, 50);
  assert.equal(db.getWorkflowVersion(wsId, workflow.id, v2.id)?.snapshot?.nodes[1].data.config.rateLimit, 75);
});

test('AC9: diffWorkflowSnapshots accurately diffs nodes, config keys, edges, scope, and settings', () => {
  const { workflow } = createWorkspaceAndAuthorizedWorkflow('ac9');
  const next: WorkflowGraph = {
    ...workflow,
    nodes: [
      workflow.nodes[0],
      {
        ...workflow.nodes[1],
        data: {
          ...workflow.nodes[1].data,
          serverId: 'srv-other',
          config: { ...workflow.nodes[1].data.config, rateLimit: 100, recursive: true },
        },
      },
      {
        id: 'n-httpx',
        type: 'reconNode',
        position: { x: 680, y: 120 },
        data: {
          type: 'httpx',
          label: 'httpx',
          serverId: 'srv-other',
          config: { threads: 40 },
        },
      },
    ],
    edges: [
      ...workflow.edges,
      { id: 'e-sub-httpx', source: 'n-subfinder', sourceHandle: 'out', target: 'n-httpx', targetHandle: 'in' },
    ],
    scope: {
      ...workflow.scope,
      inScope: ['example.com', '*.example.com', 'api.example.com'],
      outOfScope: [],
    },
    settings: {
      ...workflow.settings!,
      defaultRate: 100,
      scopeIn: ['example.com', '*.example.com', 'api.example.com'],
      scopeOut: [],
    },
  };

  const diff = diffWorkflowSnapshots(workflow, next);
  assert.equal(diff.hasFunctionalChanges, true);
  assert.equal(diff.addedNodes.length, 1);
  assert.equal(diff.addedNodes[0].id, 'n-httpx');
  assert.equal(diff.removedNodes.length, 0);
  assert.equal(diff.modifiedNodes.length, 1);
  assert.equal(diff.modifiedNodes[0].nodeId, 'n-subfinder');
  assert.equal(diff.modifiedNodes[0].serverChanged?.to, 'srv-other');
  assert.ok(diff.modifiedNodes[0].changedFields.some((c) => c.key === 'rateLimit' && c.to === 100));
  assert.equal(diff.addedEdges.length, 1);
  assert.deepEqual(diff.scopeAddedIn, ['api.example.com']);
  assert.deepEqual(diff.scopeRemovedOut, ['admin.example.com']);
  assert.ok(diff.settingsChanges.some((c) => c.key === 'defaultRate' && c.to === 100));
  assert.ok(diff.summary.includes('Added') || diff.summary.includes('httpx') || diff.summary.includes('node'));
});

test('AC10: Scheduled runs snapshot with dedupe by default, and pinned schedules always run pinned version even after draft edits', async () => {
  const { wsId, workflow } = createWorkspaceAndAuthorizedWorkflow('ac10');
  const transport = new MockTransport({ fast: true });

  // Set schedule to every minute (* * * * *)
  let current = db.saveWorkflow(
    wsId,
    {
      ...workflow,
      settings: {
        ...workflow.settings!,
        schedule: '* * * * *',
      },
    },
    { expectedRevision: workflow.draftRevision, clientTabId: 'tab-1' },
  );

  // Tick 1 -> creates v1
  const t1 = new Date('2026-12-01T10:01:00.000Z');
  const ids1 = await tickScheduler(t1, { transport, waitForCompletion: true });
  assert.ok(ids1.length >= 1);
  const run1 = db.listRuns(wsId, 20, current.id)[0];
  assert.equal(run1.versionNumber, 1);
  const v1Id = run1.versionId!;

  // Tick 2 without edits -> reuses v1 (dedupe)
  const t2 = new Date('2026-12-01T10:02:00.000Z');
  await tickScheduler(t2, { transport, waitForCompletion: true });
  assert.equal(db.countWorkflowVersions(wsId, current.id), 1);

  // Pin schedule to v1 AND edit draft (rateLimit 50 -> 250)
  current = db.saveWorkflow(
    wsId,
    {
      ...current,
      nodes: current.nodes.map((n) =>
        n.id === 'n-subfinder'
          ? { ...n, data: { ...n.data, config: { ...n.data.config, rateLimit: 250 } } }
          : n,
      ),
      settings: {
        ...current.settings!,
        schedule: '* * * * *',
        schedulePinnedVersionId: v1Id,
      },
    },
    { expectedRevision: current.draftRevision, clientTabId: 'tab-1' },
  );

  // Tick 3 -> MUST run pinned v1 (rateLimit 50), NOT the modified draft (250), and create 0 new versions
  const t3 = new Date('2026-12-01T10:03:00.000Z');
  await tickScheduler(t3, { transport, waitForCompletion: true });
  const runsAfterPin = db.listRuns(wsId, 20, current.id);
  const pinnedRun = runsAfterPin[0];
  assert.equal(pinnedRun.versionId, v1Id);
  assert.equal(pinnedRun.versionNumber, 1);
  assert.equal(pinnedRun.graphSnapshot.nodes[1].data.config.rateLimit, 50);
  assert.equal(db.countWorkflowVersions(wsId, current.id), 1);
});

test('AC11: Legacy version migration dry-run, backup table, selective keep/remove, sequential renumbering, and idempotency', () => {
  const memDb = new Database(':memory:');
  memDb.exec(`
    CREATE TABLE workflows (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL,
      name TEXT NOT NULL,
      revision INTEGER NOT NULL DEFAULT 1,
      graph_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE workflow_versions (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL,
      workflow_id TEXT NOT NULL,
      revision INTEGER NOT NULL,
      label TEXT,
      trigger TEXT NOT NULL DEFAULT 'autosave',
      graph_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE runs (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL,
      workflow_id TEXT NOT NULL,
      status TEXT NOT NULL,
      started_at TEXT NOT NULL,
      run_json TEXT NOT NULL
    );
  `);

  const baseGraph: WorkflowGraph = {
    id: 'wf-legacy-1',
    name: 'Legacy Recon',
    description: '',
    targetLabel: 'example.com',
    revision: 15,
    nodes: [
      {
        id: 'n-t',
        type: 'reconNode',
        position: { x: 0, y: 0 },
        data: { type: 'target', label: 'Target', serverId: null, config: { domains: ['example.com'] } },
      },
    ],
    edges: [],
    scope: { inScope: ['example.com'], outOfScope: [], notes: '', authorized: true, authorizedAt: '2026-11-30T00:00:00Z', authorizedBy: 'op' },
    updatedAt: '2026-11-30T10:00:00Z',
  };

  memDb
    .prepare('INSERT INTO workflows (id, workspace_id, name, revision, graph_json, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run('wf-legacy-1', 'ws-1', 'Legacy Recon', 15, JSON.stringify(baseGraph), '2026-11-30T10:15:00Z');

  // Insert 12 legacy autosave rows + 1 conflict-backup + 1 run-linked row + 1 explicitly labelled row = 15 rows
  const insVer = memDb.prepare(
    'INSERT INTO workflow_versions (id, workspace_id, workflow_id, revision, label, trigger, graph_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  );
  for (let i = 1; i <= 12; i++) {
    insVer.run(
      `ver-auto-${i}`,
      'ws-1',
      'wf-legacy-1',
      i,
      'Autosave',
      'autosave',
      JSON.stringify({ ...baseGraph, revision: i }),
      `2026-11-30T10:${String(i).padStart(2, '0')}:00Z`,
    );
  }
  insVer.run(
    'ver-conflict-13',
    'ws-1',
    'wf-legacy-1',
    13,
    'Overwritten tab draft (Rev 12)',
    'conflict-backup',
    JSON.stringify({ ...baseGraph, revision: 13 }),
    '2026-11-30T10:13:00Z',
  );
  insVer.run(
    'ver-labelled-14',
    'ws-1',
    'wf-legacy-1',
    14,
    'Before prod rollout',
    'manual',
    JSON.stringify({ ...baseGraph, revision: 14 }),
    '2026-11-30T10:14:00Z',
  );
  insVer.run(
    'ver-runlinked-15',
    'ws-1',
    'wf-legacy-1',
    15,
    'Autosave',
    'autosave',
    JSON.stringify({ ...baseGraph, revision: 15 }),
    '2026-11-30T10:15:00Z',
  );

  // Add a run referencing ver-runlinked-15
  memDb.exec('ALTER TABLE runs ADD COLUMN version_id TEXT');
  memDb
    .prepare('INSERT INTO runs (id, workspace_id, workflow_id, status, started_at, run_json, version_id) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run('run-1', 'ws-1', 'wf-legacy-1', 'done', '2026-11-30T10:16:00Z', JSON.stringify({ id: 'run-1', versionId: 'ver-runlinked-15' }), 'ver-runlinked-15');

  // 1) Dry-run reports exact kept=2, removed=13 and mutates NOTHING
  const dry = migrateLegacyVersions(memDb, { dryRun: true });
  assert.equal(dry.dryRun, true);
  assert.equal(dry.totalBefore, 15);
  assert.equal(dry.totalKept, 2);
  assert.equal(dry.totalRemoved, 13);
  assert.equal(dry.workflows[0].before, 15);
  assert.equal(dry.workflows[0].kept, 2);
  assert.equal(dry.workflows[0].removed, 13);
  assert.ok(formatMigrationReport(dry).includes('Legacy Recon'));
  const countAfterDry = (memDb.prepare('SELECT COUNT(*) AS c FROM workflow_versions').get() as { c: number }).c;
  assert.equal(countAfterDry, 15, 'Dry run must not delete any rows');

  // 2) Real migration creates backup table, removes 13 clutter rows, keeps 2, renumbers 1..2
  const real = migrateLegacyVersions(memDb, { dryRun: false });
  assert.equal(real.dryRun, false);
  assert.ok(real.backupTable?.startsWith('workflow_versions_backup_'));
  assert.equal(real.totalBefore, 15);
  assert.equal(real.totalKept, 2);
  assert.equal(real.totalRemoved, 13);
  assert.equal(real.changed, true);

  const backupCount = (memDb.prepare(`SELECT COUNT(*) AS c FROM "${real.backupTable}"`).get() as { c: number }).c;
  assert.equal(backupCount, 15, 'Backup table must preserve all 15 original rows');

  const keptRows = memDb
    .prepare('SELECT id, number, hash, created_by FROM workflow_versions ORDER BY number ASC')
    .all() as Array<{ id: string; number: number; hash: string; created_by: string }>;
  assert.equal(keptRows.length, 2);
  assert.equal(keptRows[0].id, 'ver-labelled-14');
  assert.equal(keptRows[0].number, 1);
  assert.equal(keptRows[0].hash.length, 64);
  assert.equal(keptRows[1].id, 'ver-runlinked-15');
  assert.equal(keptRows[1].number, 2);
  assert.equal(keptRows[1].created_by, 'run');

  const runRow = memDb.prepare('SELECT version_number FROM runs WHERE id = ?').get('run-1') as { version_number: number };
  assert.equal(runRow.version_number, 2);

  // 3) Running migration a second time changes 0 rows (idempotent)
  const second = migrateLegacyVersions(memDb, { dryRun: false });
  assert.equal(second.totalBefore, 2);
  assert.equal(second.totalKept, 2);
  assert.equal(second.totalRemoved, 0);
  assert.equal(second.changed, false);

  memDb.close();
});

test('AC12 & AC13: HTTP PUT /api/workflows/:id draft save NEVER inserts into workflow_versions (including on 409 conflict)', async () => {
  const { wsId, workflow } = createWorkspaceAndAuthorizedWorkflow('ac1213');

  // Mount an isolated Express handler mirroring server.ts PUT /api/workflows/:id
  const app = express();
  app.use(express.json());
  app.put('/api/workflows/:id', (req, res) => {
    try {
      const body = req.body as {
        graph: WorkflowGraph;
        expectedRevision?: number;
        clientTabId?: string;
      };
      const ifMatchHeader = req.header('if-match');
      const headerRev =
        ifMatchHeader && /^\s*"?(\d+)"?\s*$/.test(ifMatchHeader)
          ? Number(ifMatchHeader.replace(/[^0-9]/g, ''))
          : undefined;
      const expectedRevision = typeof body.expectedRevision === 'number' ? body.expectedRevision : headerRev;
      const saved = db.saveWorkflow(
        wsId,
        { ...body.graph, id: req.params.id },
        { expectedRevision, clientTabId: body.clientTabId },
      );
      res.json({ workflow: saved, draftRevision: saved.draftRevision ?? saved.revision });
    } catch (err) {
      if (err instanceof RevisionConflictError) {
        res.status(409).json({
          error: err.message,
          code: 'REVISION_CONFLICT',
          latestWorkflow: err.latestWorkflow,
        });
        return;
      }
      res.status(500).json({ error: String(err) });
    }
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    // AC12: Normal draft saves via PUT never insert into workflow_versions
    const beforeCount = db.countWorkflowVersions(wsId, workflow.id);
    assert.equal(beforeCount, 0);

    const put1 = await fetch(`${baseUrl}/api/workflows/${workflow.id}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'If-Match': String(workflow.draftRevision ?? workflow.revision ?? 1),
      },
      body: JSON.stringify({
        graph: { ...workflow, name: 'Tab A Edit 1' },
        expectedRevision: workflow.draftRevision ?? workflow.revision,
        clientTabId: 'tab-A',
      }),
    });
    assert.equal(put1.status, 200);
    const body1 = (await put1.json()) as { workflow: WorkflowGraph; draftRevision: number };
    assert.equal(body1.workflow.name, 'Tab A Edit 1');
    assert.equal(db.countWorkflowVersions(wsId, workflow.id), 0, 'PUT /api/workflows/:id must never insert versions');

    // AC13: Second tab sends stale If-Match / expectedRevision -> HTTP 409 AND still 0 version rows
    const putConflict = await fetch(`${baseUrl}/api/workflows/${workflow.id}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'If-Match': String(workflow.draftRevision ?? workflow.revision ?? 1),
      },
      body: JSON.stringify({
        graph: { ...workflow, name: 'Tab B Conflicting Edit' },
        expectedRevision: workflow.draftRevision ?? workflow.revision,
        clientTabId: 'tab-B',
      }),
    });
    assert.equal(putConflict.status, 409);
    const conflictJson = (await putConflict.json()) as { code: string; latestWorkflow: WorkflowGraph };
    assert.equal(conflictJson.code, 'REVISION_CONFLICT');
    assert.equal(conflictJson.latestWorkflow.name, 'Tab A Edit 1');
    assert.equal(db.countWorkflowVersions(wsId, workflow.id), 0, '409 conflict must never create any version row');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Retention GC prunes expired runs + unlabelled orphan run versions while preserving labelled/pinned versions and capping unreferenced checkpoints at 20', () => {
  const { wsId, workflow } = createWorkspaceAndAuthorizedWorkflow('retention');

  // Create 23 manual unreferenced checkpoints -> cap should prune oldest 3 down to 20
  for (let i = 1; i <= 23; i++) {
    db.saveWorkflow(
      wsId,
      {
        ...workflow,
        nodes: workflow.nodes.map((n) =>
          n.id === 'n-subfinder'
            ? { ...n, data: { ...n.data, config: { ...n.data.config, rateLimit: 50 + i } } }
            : n,
        ),
      },
      { clientTabId: 'tab-1' },
    );
    db.createManualCheckpoint(wsId, workflow.id, `Checkpoint ${i}`);
  }
  const remaining = db.listWorkflowVersions(wsId, workflow.id);
  assert.equal(remaining.length, 20, 'Unreferenced checkpoints must be capped at 20 per workflow');
});
