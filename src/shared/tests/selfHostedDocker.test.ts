import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isSelfHostedMode, ReconDatabase, resolveStorageConfig } from '../../server/db';

const ROOT_DIR = process.cwd();

test('resolveStorageConfig resolves cloud mode by default and self-hosted mode with RECONFLOW_DATA_DIR', () => {
  const cloudCfg = resolveStorageConfig({});
  assert.equal(cloudCfg.selfHosted, false);
  assert.equal(cloudCfg.deploymentMode, 'cloud');
  assert.equal(isSelfHostedMode({}), false);

  const dockerCfg = resolveStorageConfig({
    RECONFLOW_SELF_HOSTED: 'true',
    RECONFLOW_DATA_DIR: '/data',
  });
  assert.equal(dockerCfg.selfHosted, true);
  assert.equal(dockerCfg.deploymentMode, 'self-hosted');
  assert.equal(dockerCfg.dataDir, path.resolve('/data'));
  assert.equal(dockerCfg.dbPath, path.join(path.resolve('/data'), 'reconflow.sqlite'));

  const customDbCfg = resolveStorageConfig({
    RECONFLOW_SELF_HOSTED: '1',
    RECONFLOW_DB_PATH: '/srv/reconflow/prod.sqlite',
  });
  assert.equal(customDbCfg.selfHosted, true);
  assert.equal(customDbCfg.dataDir, path.resolve('/srv/reconflow'));
  assert.equal(customDbCfg.dbPath, path.resolve('/srv/reconflow/prod.sqlite'));
});

test('self-hosted SQLite database persists workflows, versions, and settings across WAL checkpoint restarts', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rf-selfhost-persist-'));
  const dbPath = path.join(tmpDir, 'reconflow.sqlite');

  try {
    const db1 = new ReconDatabase(dbPath, { selfHosted: true });
    const diag1 = db1.getStorageDiagnostics();
    assert.equal(diag1.deploymentMode, 'self-hosted');
    assert.equal(diag1.persistent, true);
    assert.equal(diag1.walMode, true);
    assert.equal(diag1.dbPath, dbPath);

    const wsId = 'ws-selfhost-test-01';
    db1.createAnonymousWorkspace({
      workspaceId: wsId,
      name: 'Docker Self-Hosted Workspace',
      recoveryKeyHash: 'test-hash-value',
      ip: '127.0.0.1',
    });

    const created = db1.createWorkflow(wsId, {
      name: 'Docker Scope Pipeline',
      description: 'Persisted inside container volume',
      targetLabel: 'example.com',
    });
    const updatedDraft = db1.saveWorkflow(wsId, {
      ...created,
      description: 'Updated draft before container restart',
    });
    const version = db1.createManualCheckpoint(wsId, created.id, 'v1 before restart');
    assert.ok(version);
    db1.updateSettings(wsId, {
      rateLimits: {
        subfinderRate: 42,
        nucleiRate: 60,
        nucleiConcurrency: 15,
        gauThreads: 4,
        httpxThreads: 25,
        defaultTimeoutSec: 240,
        maxOutputMb: 20,
        perServerConcurrency: 3,
      },
    });

    // Simulate clean SIGTERM shutdown
    db1.checkpointAndClose();

    // Simulate container restart mounting the same volume
    const db2 = new ReconDatabase(dbPath, { selfHosted: true });
    try {
      const ws = db2.getWorkspace(wsId);
      assert.equal(ws?.name, 'Docker Self-Hosted Workspace');

      const reloadedWf = db2.getWorkflow(wsId, created.id);
      assert.ok(reloadedWf);
      assert.equal(reloadedWf.description, 'Updated draft before container restart');
      assert.equal(reloadedWf.draftRevision, updatedDraft.draftRevision);

      const versions = db2.listWorkflowVersions(wsId, created.id);
      assert.equal(versions.length, 1);
      assert.equal(versions[0].id, version.id);
      assert.equal(versions[0].label, 'v1 before restart');

      const settings = db2.getSettings(wsId);
      assert.equal(settings.rateLimits.subfinderRate, 42);
      assert.equal(settings.rateLimits.perServerConcurrency, 3);
    } finally {
      db2.checkpointAndClose();
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('self-hosted mode fails loudly on unwritable storage path instead of silently falling back to :memory:', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rf-selfhost-unwritable-'));
  const blockingFile = path.join(tmpDir, 'not-a-directory');
  fs.writeFileSync(blockingFile, 'blocker');
  const impossibleDbPath = path.join(blockingFile, 'reconflow.sqlite');

  try {
    assert.throws(
      () => new ReconDatabase(impossibleDbPath, { selfHosted: true }),
      /Self-hosted storage initialization failed/,
    );

    // Non-self-hosted (cloud/preview) mode retains graceful fallback behavior
    const fallbackDb = new ReconDatabase(impossibleDbPath, { selfHosted: false });
    try {
      const diag = fallbackDb.getStorageDiagnostics();
      assert.equal(diag.deploymentMode, 'cloud');
    } finally {
      fallbackDb.checkpointAndClose();
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Docker configuration files enforce PostgreSQL default service, secret hygiene, non-root runtime, and healthchecks', () => {
  const dockerignore = fs.readFileSync(path.join(ROOT_DIR, '.dockerignore'), 'utf8');
  for (const required of ['.master.key', '.env', 'data/', '*.sqlite', 'node_modules/', 'dist/']) {
    assert.ok(dockerignore.includes(required), `.dockerignore must exclude ${required}`);
  }

  const dockerfile = fs.readFileSync(path.join(ROOT_DIR, 'Dockerfile'), 'utf8');
  assert.ok(dockerfile.includes('RECONFLOW_DATA_DIR=/data'), 'Dockerfile must set RECONFLOW_DATA_DIR=/data');
  assert.ok(dockerfile.includes('VOLUME ["/data"]'), 'Dockerfile must declare VOLUME ["/data"]');
  assert.ok(dockerfile.includes('HEALTHCHECK'), 'Dockerfile must include a HEALTHCHECK');
  assert.ok(dockerfile.includes('USER reconflow'), 'Dockerfile must run as non-root user');
  assert.ok(dockerfile.includes('tini'), 'Dockerfile must use tini for SIGTERM handling');
  assert.ok(dockerfile.includes('./node_modules/.bin/tsx'), 'Dockerfile must invoke local tsx binary directly');
  assert.ok(!dockerfile.includes('["npx", "tsx"'), 'Dockerfile must not rely on npx at runtime as non-root user');
  assert.ok(
    dockerfile.includes('node scripts/check-no-google.mjs'),
    'Dockerfile must run clean bundle verification at build time',
  );

  const compose = fs.readFileSync(path.join(ROOT_DIR, 'docker-compose.yml'), 'utf8');
  assert.ok(compose.includes('postgres:16.8-alpine'), 'docker-compose.yml must include PostgreSQL service by default');
  assert.ok(!compose.includes('profiles: ["postgres"]'), 'PostgreSQL must be a default service, not behind a profile');
  assert.ok(compose.includes('pg_isready'), 'PostgreSQL service must define a pg_isready healthcheck');
  assert.ok(compose.includes('condition: service_healthy'), 'App must wait for PostgreSQL to be healthy');
  assert.ok(compose.includes('reconflow-pgdata:/var/lib/postgresql/data'), 'PostgreSQL must mount named volume');
  assert.ok(compose.includes('DATABASE_URL='), 'App service must configure DATABASE_URL');
  assert.ok(compose.includes('init: true'), 'docker-compose.yml must enable init: true for clean signal forwarding');
  assert.ok(compose.includes('healthcheck:'), 'docker-compose.yml must define a healthcheck');
});
