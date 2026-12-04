/**
 * PostgreSQL Workspace Isolation, ACID Versioning/Restore, Multi-Instance
 * LISTEN/NOTIFY Real-Time, Argon2id Auth, and Zero-Google-Origin Verification Tests.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DataType, newDb } from 'pg-mem';
import type pg from 'pg';
import type { Request, Response } from 'express';
import {
  createPostgresProvider,
  InMemoryNotifyBus,
  PostgresRealtimeHub,
  resolvePgSslConfig,
  runPgMigrations,
  validateDatabaseUrl,
} from '../../../packages/provider-postgres/index';
import { RevisionConflictError } from '../../server/db';
import { createRateLimiter, hashPasswordArgon2id, verifyPassword } from '../../server/auth';
import { AdminPasswordGate } from '../../server/adminPasswordGate';
import { loadAndValidateConfig } from '../../server/config';
import { computeCanonicalVersionHash } from '../versioning';
import type { RunRecord, ServerRecord, WorkflowGraph, WorkflowSettings } from '../types';

async function setupPgProvider() {
  const mem = newDb({ noAstCoverageCheck: true });
  mem.public.registerFunction({
    name: 'trim',
    args: [DataType.text],
    returns: DataType.text,
    implementation: (v: string) => v.trim(),
  });
  mem.public.registerFunction({
    name: 'length',
    args: [DataType.text],
    returns: DataType.integer,
    implementation: (v: string) => v.length,
  });
  mem.public.registerFunction({
    name: 'pg_notify',
    args: [DataType.text, DataType.text],
    returns: DataType.text,
    implementation: () => '',
  });
  const { Pool } = mem.adapters.createPg();
  const pool = new Pool() as unknown as pg.Pool;
  const mig1 = await runPgMigrations(pool, { inMemoryTestMode: true });
  assert.ok(mig1.applied.includes('0001_initial_schema.sql'));
  // Second migration run must be idempotent
  const mig2 = await runPgMigrations(pool, { inMemoryTestMode: true });
  assert.equal(mig2.applied.length, 0);
  const provider = createPostgresProvider({ pool, inMemoryTestMode: true, ownsPool: true });
  return { pool, provider };
}

function makeWorkflow(workspaceId: string, id: string, name: string, target = 'example.com'): WorkflowGraph {
  const now = new Date().toISOString();
  const settings: WorkflowSettings = {
    scopeIn: [],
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
    authorizedAckAt: now,
    authorizedAckBy: 'isolation-test',
    defaultServerId: null,
  };
  return {
    id,
    workspaceId,
    name,
    description: 'Isolation test workflow',
    targetLabel: target,
    nodes: [
      {
        id: 'n-target',
        type: 'reconNode',
        position: { x: 0, y: 0 },
        data: { type: 'target', label: 'Target', serverId: null, config: { targets: target } },
      },
      {
        id: 'n-subfinder',
        type: 'reconNode',
        position: { x: 240, y: 0 },
        data: { type: 'subfinder', label: 'subfinder', serverId: null, config: { threads: 10 } },
      },
    ],
    edges: [{ id: 'e1', source: 'n-target', target: 'n-subfinder' }],
    scope: {
      inScope: [],
      outOfScope: ['admin.example.com'],
      notes: '',
      authorized: true,
      authorizedAt: now,
      authorizedBy: 'isolation-test',
    },
    settings,
    revision: 0,
    draftRevision: 0,
    createdAt: now,
    updatedAt: now,
  };
}

function makeServer(workspaceId: string, id: string, name: string): ServerRecord {
  const now = new Date().toISOString();
  return {
    id,
    workspaceId,
    name,
    connectionType: 'agent',
    host: 'vps.example.test',
    port: 443,
    username: 'reconflow',
    authType: 'private_key',
    credentialFingerprint: 'fp-1',
    hostKeyFingerprint: null,
    hostKeyTrusted: true,
    jumpHost: null,
    tags: [],
    status: 'online',
    osInfo: 'Ubuntu 24.04',
    arch: 'amd64',
    packageManager: 'apt',
    hasSudo: true,
    latencyMs: 10,
    onboarded: true,
    maxConcurrency: 3,
    tools: {},
    hasProviderConfig: false,
    lastSeenAt: now,
    createdAt: now,
  };
}

test('PostgreSQL Workspace Isolation: Workspace A cannot read, mutate, or delete Workspace B data', async () => {
  const { provider } = await setupPgProvider();
  try {
    const wsA = 'ws-iso-alpha-01';
    const wsB = 'ws-iso-bravo-02';

    await provider.workspaces.createAnonymousWorkspace({
      workspaceId: wsA,
      name: 'Alpha',
      recoveryKeyHash: hashPasswordArgon2id('verifier-alpha'),
      ip: '127.0.0.1',
    });
    await provider.workspaces.createAnonymousWorkspace({
      workspaceId: wsB,
      name: 'Bravo',
      recoveryKeyHash: hashPasswordArgon2id('verifier-bravo'),
      ip: '127.0.0.1',
    });

    const wfA = await provider.workflows.saveDraft(wsA, makeWorkflow(wsA, 'wf-alpha-1', 'Alpha Flow'));
    const wfB = await provider.workflows.saveDraft(wsB, makeWorkflow(wsB, 'wf-bravo-1', 'Bravo Flow'));

    const verB = await provider.workflows.createVersionSnapshot({
      workspaceId: wsB,
      workflowId: wfB.id,
      snapshot: wfB,
      hash: computeCanonicalVersionHash(wfB),
      createdBy: 'manual',
      label: 'Bravo Secret Version',
    });

    await provider.servers.saveServer(wsB, makeServer(wsB, 'srv-bravo-1', 'Bravo Box'), '{"ct":"bravo-secret"}');

    const now = new Date().toISOString();
    const runB: RunRecord = {
      id: 'run-bravo-1',
      workspaceId: wsB,
      workflowId: wfB.id,
      workflowName: wfB.name,
      versionId: verB.id,
      versionNumber: verB.number,
      trigger: 'manual',
      status: 'done',
      transportMode: 'agent',
      startedAt: now,
      finishedAt: now,
      durationMs: 500,
      graphSnapshot: wfB,
      nodeResults: {},
      mergedItems: [],
      diff: null,
      totalDroppedOutOfScope: 0,
      counts: { subdomains: 0, urls: 0, findings: 0, emails: 0 },
      progress: 100,
    };
    await provider.runs.saveRun(wsB, runB);
    await provider.runs.appendActivity(wsB, {
      id: 'act-bravo-1',
      workspaceId: wsB,
      workflowId: wfB.id,
      workflowName: wfB.name,
      runId: runB.id,
      type: 'run_completed',
      message: 'Bravo sensitive message',
      createdAt: now,
    });
    await provider.runs.appendAuditLog({
      workspaceId: wsB,
      userId: 'u-b',
      userEmail: 'b@local',
      runId: runB.id,
      nodeId: null,
      serverId: 'srv-bravo-1',
      serverName: 'Bravo Box',
      action: 'run.start',
      commandRedacted: 'subfinder -d bravo.test',
    });

    // Workspace A reads against Workspace B IDs must ALL return null / empty / false
    assert.equal(await provider.workflows.getWorkflow(wsA, wfB.id), null);
    assert.deepEqual(
      (await provider.workflows.listWorkflows(wsA)).map((w) => w.id),
      [wfA.id],
    );
    assert.equal(await provider.workflows.getVersion(wsA, wfB.id, verB.id), null);
    assert.deepEqual(await provider.workflows.listVersions(wsA, wfB.id), []);
    assert.equal(await provider.workflows.deleteWorkflow(wsA, wfB.id), false);
    assert.equal(await provider.workflows.restoreVersion(wsA, wfB.id, verB.id), null);

    assert.equal(await provider.servers.getServer(wsA, 'srv-bravo-1'), null);
    assert.equal(await provider.servers.getServerCiphertext(wsA, 'srv-bravo-1'), null);
    assert.deepEqual(await provider.servers.listServers(wsA), []);
    assert.equal(await provider.servers.deleteServer(wsA, 'srv-bravo-1'), false);

    assert.equal(await provider.runs.getRun(wsA, 'run-bravo-1'), null);
    assert.deepEqual(await provider.runs.listRuns(wsA), []);
    assert.deepEqual(await provider.runs.listActivities(wsA), []);
    assert.deepEqual(await provider.runs.listAuditLogs(wsA), []);

    // Workspace B data remains completely intact
    assert.equal((await provider.workflows.getWorkflow(wsB, wfB.id))?.name, 'Bravo Flow');
    assert.equal(await provider.servers.getServerCiphertext(wsB, 'srv-bravo-1'), '{"ct":"bravo-secret"}');
  } finally {
    await provider.close();
  }
});

test('PostgreSQL ACID Transactions: autosave draft_revision conflict, run version reuse, and atomic restore', async () => {
  const { provider } = await setupPgProvider();
  try {
    const wsId = 'ws-acid-01';
    await provider.workspaces.createAnonymousWorkspace({
      workspaceId: wsId,
      name: 'ACID WS',
      recoveryKeyHash: hashPasswordArgon2id('acid-verifier'),
      ip: '127.0.0.1',
    });

    const wf0 = makeWorkflow(wsId, 'wf-acid-1', 'Draft Flow', 'example.com');
    const d1 = await provider.workflows.saveDraft(wsId, wf0);
    assert.equal(d1.draftRevision, 1);

    const d2 = await provider.workflows.saveDraft(wsId, { ...d1, description: 'Edit 2' }, { expectedRevision: 1 });
    assert.equal(d2.draftRevision, 2);

    // Stale expectedRevision must throw RevisionConflictError
    await assert.rejects(
      () => provider.workflows.saveDraft(wsId, { ...d1, description: 'Stale write' }, { expectedRevision: 1 }),
      RevisionConflictError,
    );

    // Zero versions created by autosaves
    assert.equal((await provider.workflows.listVersions(wsId, d2.id)).length, 0);

    // First run atomically creates v1 and links run
    const hash1 = computeCanonicalVersionHash(d2);
    const now = new Date().toISOString();
    const baseRun = (id: string, snapshot: WorkflowGraph): RunRecord => ({
      id,
      workspaceId: wsId,
      workflowId: d2.id,
      workflowName: snapshot.name,
      trigger: 'manual',
      status: 'running',
      transportMode: 'agent',
      startedAt: now,
      finishedAt: null,
      durationMs: null,
      graphSnapshot: snapshot,
      nodeResults: {},
      mergedItems: [],
      diff: null,
      totalDroppedOutOfScope: 0,
      counts: { subdomains: 0, urls: 0, findings: 0, emails: 0 },
      progress: 0,
    });

    const r1 = await provider.runs.createRunWithVersion({
      workspaceId: wsId,
      workflowId: d2.id,
      snapshot: d2,
      hash: hash1,
      createdBy: 'run',
      run: baseRun('run-1', d2),
    });
    assert.equal(r1.version.number, 1);
    assert.equal(r1.run.versionId, r1.version.id);

    // Second run with unchanged semantic hash REUSES v1 (no duplicate version)
    const r2 = await provider.runs.createRunWithVersion({
      workspaceId: wsId,
      workflowId: d2.id,
      snapshot: d2,
      hash: hash1,
      createdBy: 'run',
      run: baseRun('run-2', d2),
    });
    assert.equal(r2.version.id, r1.version.id);
    assert.equal((await provider.workflows.listVersions(wsId, d2.id)).length, 1);

    // Modify target node and start a third run -> creates v2
    const modifiedDraft = await provider.workflows.saveDraft(
      wsId,
      {
        ...d2,
        nodes: d2.nodes.map((n) =>
          n.id === 'n-target' ? { ...n, data: { ...n.data, config: { targets: 'changed.example' } } } : n,
        ),
      },
      { expectedRevision: 2 },
    );
    const hash2 = computeCanonicalVersionHash(modifiedDraft);
    assert.notEqual(hash2, hash1);

    const r3 = await provider.runs.createRunWithVersion({
      workspaceId: wsId,
      workflowId: d2.id,
      snapshot: modifiedDraft,
      hash: hash2,
      createdBy: 'run',
      run: baseRun('run-3', modifiedDraft),
    });
    assert.equal(r3.version.number, 2);
    assert.equal((await provider.workflows.listVersions(wsId, d2.id)).length, 2);

    // Make an unsaved draft edit, then restore v1 -> creates safety checkpoint v3 and restores v1
    await provider.workflows.saveDraft(
      wsId,
      {
        ...modifiedDraft,
        nodes: modifiedDraft.nodes.map((n) =>
          n.id === 'n-target' ? { ...n, data: { ...n.data, config: { targets: 'unsaved.example' } } } : n,
        ),
      },
      { expectedRevision: 3 },
    );
    const restored = await provider.workflows.restoreVersion(wsId, d2.id, r1.version.id);
    assert.ok(restored);
    assert.ok(restored.safetyCheckpoint);
    assert.equal(restored.safetyCheckpoint.createdBy, 'restore');
    assert.equal(restored.workflow.nodes.find((n) => n.id === 'n-target')?.data.config.targets, 'example.com');
  } finally {
    await provider.close();
  }
});

test('PostgreSQL LISTEN/NOTIFY Multi-Instance Real-Time delivers live events across two instances without echo duplication', async () => {
  const sharedBus = new InMemoryNotifyBus();
  const hubA = new PostgresRealtimeHub({ transport: sharedBus });
  const hubB = new PostgresRealtimeHub({ transport: sharedBus });

  await hubA.start();
  await hubB.start();

  try {
    const receivedA: string[] = [];
    const receivedB: string[] = [];

    const unsubA = hubA.subscribe<{ step: string }>('run:run-42', (evt) => receivedA.push(evt.payload.step));
    const unsubB = hubB.subscribe<{ step: string }>('run:run-42', (evt) => receivedB.push(evt.payload.step));

    hubA.publish('run:run-42', 'node_update', { step: 'subfinder:done' });
    hubB.publish('run:run-42', 'run_status', { step: 'run:completed' });

    // Allow microtasks from async notify transport to flush
    await new Promise((r) => setTimeout(r, 15));

    assert.deepEqual(receivedA, ['subfinder:done', 'run:completed']);
    assert.deepEqual(receivedB, ['subfinder:done', 'run:completed']);

    unsubA();
    unsubB();
  } finally {
    await hubA.close();
    await hubB.close();
  }
});

test('Authentication: Argon2id hashing, secure cookies on AUTH_MODE=password, and login rate limiting', () => {
  const h = hashPasswordArgon2id('recon-secret-passphrase');
  assert.ok(h.startsWith('argon2id$m=32768,t=2,p=1$'));
  assert.equal(verifyPassword('recon-secret-passphrase', h), true);
  assert.equal(verifyPassword('wrong-passphrase', h), false);

  const cfg = loadAndValidateConfig({
    NODE_ENV: 'production',
    DATABASE_URL: 'postgres://reconflow:secret@db.example.com:5432/reconflow',
    APP_URL: 'https://reconflow.example.com',
    AUTH_MODE: 'password',
    ADMIN_PASSWORD: 'super-secure-admin-password',
  });
  const gate = new AdminPasswordGate(cfg);
  const headers: Record<string, string> = {};
  const mockRes = {
    setHeader(name: string, val: string) {
      headers[name] = val;
    },
  } as unknown as Response;

  gate.issueSession(mockRes);
  assert.ok(headers['Set-Cookie']?.includes('HttpOnly'));
  assert.ok(headers['Set-Cookie']?.includes('SameSite=Lax'));
  assert.ok(headers['Set-Cookie']?.includes('Secure'));

  // Rate limiter blocks after maxRequests
  const limiter = createRateLimiter(2, 60_000);
  const req = { ip: '203.0.113.5', socket: { remoteAddress: '203.0.113.5' } } as unknown as Request;
  let nextCount = 0;
  let status429 = false;
  const res = {
    status(code: number) {
      if (code === 429) status429 = true;
      return { json: () => {} };
    },
  } as unknown as Response;

  limiter(req, res, () => nextCount++);
  limiter(req, res, () => nextCount++);
  limiter(req, res, () => nextCount++);
  assert.equal(nextCount, 2);
  assert.equal(status429, true);
});

test('PostgreSQL SSL config validation and zero external Google origins in index.html & CSP', () => {
  assert.deepEqual(
    resolvePgSslConfig('postgres://u:p@db.managed.example:5432/reconflow', 'require'),
    { rejectUnauthorized: true },
  );
  assert.deepEqual(
    resolvePgSslConfig('postgres://u:p@db.managed.example:5432/reconflow', 'no-verify'),
    { rejectUnauthorized: false },
  );
  assert.equal(resolvePgSslConfig('postgres://u:p@postgres:5432/reconflow', 'prefer'), false);
  assert.throws(() => validateDatabaseUrl(''), /DATABASE_URL is required/);

  const rootDir = process.cwd();
  const indexHtml = fs.readFileSync(path.join(rootDir, 'index.html'), 'utf8');
  const serverTs = fs.readFileSync(path.join(rootDir, 'server.ts'), 'utf8');
  const banned = ['fonts.google' + 'apis.com', 'fonts.g' + 'static.com', 'fire' + 'baseio.com', 'fire' + 'baseapp.com'];
  for (const host of banned) {
    assert.equal(indexHtml.includes(host), false, `index.html must not reference ${host}`);
    assert.equal(serverTs.includes(host), false, `server.ts must not reference ${host}`);
  }

  // Verify SQL migration includes Row Level Security and immutability trigger
  const rlsSql = fs.readFileSync(
    path.join(rootDir, 'src/server/pg/migrations/0002_row_level_security.sql'),
    'utf8',
  );
  assert.ok(rlsSql.includes('ENABLE ROW LEVEL SECURITY'));
  assert.ok(rlsSql.includes('trg_workflow_versions_immutable'));
});
