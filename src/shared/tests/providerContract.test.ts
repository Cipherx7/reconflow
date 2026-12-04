import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { DataType, newDb } from 'pg-mem';
import type pg from 'pg';
import type { ReconFlowProviderBundle } from '../../../packages/core/providers';
import { createPostgresProvider, runPgMigrations } from '../../../packages/provider-postgres/index';
import { createSqliteDevProvider } from '../../../packages/provider-selfhost/index';
import type { RunRecord, ServerRecord, WorkflowGraph, WorkflowSettings } from '../types';

function makeDefaultSettings(): WorkflowSettings {
  return {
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
    authorizedAckAt: new Date().toISOString(),
    authorizedAckBy: 'contract-test',
    defaultServerId: null,
  };
}

async function createInMemoryPostgresBundle(): Promise<ReconFlowProviderBundle> {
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
  await runPgMigrations(pool, { inMemoryTestMode: true });
  return createPostgresProvider({ pool, inMemoryTestMode: true, ownsPool: true });
}

function runProviderContractSuite(
  name: string,
  factory: () => Promise<ReconFlowProviderBundle> | ReconFlowProviderBundle,
): void {
  test(`[Provider Contract: ${name}] Workspace, Workflow, Version, Run, Server, Health & Realtime CRUD`, async () => {
    const provider = await factory();
    const wsId = `ws-contract-${crypto.randomBytes(4).toString('hex')}`;

    try {
      const health = await provider.ping();
      assert.equal(health.ok, true);

      assert.equal(await provider.workspaces.workspaceExists(wsId), false);
      const ws = await provider.workspaces.createAnonymousWorkspace({
        workspaceId: wsId,
        name: `${name} Test Workspace`,
        recoveryKeyHash: crypto.createHash('sha256').update('test-key').digest('hex'),
        ip: '127.0.0.1',
      });
      assert.equal(ws.id, wsId);
      assert.equal(await provider.workspaces.workspaceExists(wsId), true);
      assert.ok((await provider.workspaces.countWorkspaceCreationsByIpLast24h('127.0.0.1')) >= 1);

      // Signing key storage
      await provider.workspaces.setWorkspaceSigningKey(wsId, {
        publicKeyPem: '-----BEGIN PUBLIC KEY-----\nTEST\n-----END PUBLIC KEY-----',
        fingerprint: 'a'.repeat(64),
        encryptedPrivateKey: '{"v":1,"ct":"cipher"}',
        updatedAt: new Date().toISOString(),
      });
      const sk = await provider.workspaces.getWorkspaceSigningKey(wsId);
      assert.equal(sk?.fingerprint, 'a'.repeat(64));

      // Draft workflow save (must NOT create immutable version rows)
      const now = new Date().toISOString();
      const wfId = `wf-${crypto.randomBytes(4).toString('hex')}`;
      const wf: WorkflowGraph = {
        id: wfId,
        workspaceId: wsId,
        name: 'Contract Recon Flow',
        description: 'Testing PostgreSQL provider contract',
        targetLabel: 'example.com',
        nodes: [
          {
            id: 'n-target',
            type: 'reconNode',
            position: { x: 0, y: 0 },
            data: { type: 'target', label: 'Target', serverId: null, config: { targets: 'example.com' } },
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
          authorizedBy: 'contract-test',
        },
        settings: makeDefaultSettings(),
        revision: 0,
        draftRevision: 0,
        createdAt: now,
        updatedAt: now,
      };

      const saved1 = await provider.workflows.saveDraft(wsId, wf);
      assert.equal(saved1.id, wfId);
      const saved2 = await provider.workflows.saveDraft(wsId, { ...saved1, description: 'Updated draft' });
      assert.equal(saved2.description, 'Updated draft');

      // Rule: Draft saves must NOT create WorkflowVersion records
      const versionsBefore = await provider.workflows.listVersions(wsId, wfId);
      assert.equal(versionsBefore.length, 0, 'Draft saves must not create workflow versions');

      // Explicit version snapshot
      const v1 = await provider.workflows.createVersionSnapshot({
        workspaceId: wsId,
        workflowId: wfId,
        snapshot: saved2,
        hash: 'hash-v1',
        createdBy: 'manual',
        label: 'Baseline',
      });
      assert.equal(v1.number, 1);
      const versionsAfter = await provider.workflows.listVersions(wsId, wfId);
      assert.equal(versionsAfter.length, 1);

      // Server save & ciphertext persistence
      const srvId = `srv-${crypto.randomBytes(4).toString('hex')}`;
      const srv: ServerRecord = {
        id: srvId,
        workspaceId: wsId,
        name: 'Contract VPS',
        connectionType: 'agent',
        host: 'vps-01.local',
        port: 443,
        username: 'agent',
        authType: 'private_key',
        credentialFingerprint: 'fp-test',
        hostKeyFingerprint: null,
        hostKeyTrusted: true,
        jumpHost: null,
        tags: ['recon'],
        status: 'online',
        osInfo: 'Ubuntu 24.04',
        arch: 'amd64',
        packageManager: 'apt',
        hasSudo: true,
        latencyMs: 12,
        onboarded: true,
        maxConcurrency: 3,
        tools: {},
        hasProviderConfig: false,
        lastSeenAt: now,
        createdAt: now,
      };
      await provider.servers.saveServer(wsId, srv, '{"ct":"opaque"}');
      const listedServers = await provider.servers.listServers(wsId);
      assert.ok(listedServers.some((s) => s.id === srvId));
      assert.equal(await provider.servers.getServerCiphertext(wsId, srvId), '{"ct":"opaque"}');

      // Run persistence & audit log
      const run: RunRecord = {
        id: `run-${crypto.randomBytes(4).toString('hex')}`,
        workspaceId: wsId,
        workflowId: wfId,
        workflowName: saved2.name,
        versionId: v1.id,
        versionNumber: v1.number,
        trigger: 'manual',
        status: 'done',
        transportMode: 'agent',
        startedAt: now,
        finishedAt: now,
        durationMs: 1200,
        graphSnapshot: saved2,
        nodeResults: {},
        mergedItems: [
          {
            key: 'subdomain:api.example.com',
            kind: 'subdomain',
            value: 'api.example.com',
            source: 'subfinder',
            sources: ['subfinder'],
            firstSeen: now,
          },
        ],
        diff: null,
        totalDroppedOutOfScope: 0,
        counts: { subdomains: 1, urls: 0, findings: 0, emails: 0 },
        progress: 100,
      };
      await provider.runs.saveRun(wsId, run);
      const loadedRun = await provider.runs.getRun(wsId, run.id);
      assert.equal(loadedRun?.id, run.id);
      assert.equal(loadedRun?.mergedItems.length, 1);

      // Realtime pub/sub
      let received = '';
      const unsub = provider.realtime.subscribe<{ msg: string }>('chan-1', (evt) => {
        received = evt.payload.msg;
      });
      provider.realtime.publish('chan-1', 'ping', { msg: 'hello-contract' });
      assert.equal(received, 'hello-contract');
      unsub();

      // Scheduler start/stop
      provider.scheduler.start(() => {}, 60_000);
      assert.equal(provider.scheduler.isRunning(), true);
      provider.scheduler.stop();
      assert.equal(provider.scheduler.isRunning(), false);
    } finally {
      await provider.close();
    }
  });
}

runProviderContractSuite('postgresql', createInMemoryPostgresBundle);
runProviderContractSuite('sqlite-dev', () => createSqliteDevProvider({ dbPath: ':memory:' }));
