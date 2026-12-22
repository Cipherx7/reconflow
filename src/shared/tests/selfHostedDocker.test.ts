import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { isSelfHostedMode, ReconDatabase, resolveStorageConfig } from '../../server/db';
import { formatPgStartupErrorHint } from '../../server/pg/pool';
import {
  computeClientFingerprint,
  decryptSecretsFromCloud,
  deriveAuthVerifier,
  encryptSecretsForCloud,
  generateClientRandomId,
} from '../../client/cryptoVault';
import {
  generateWorkspaceSigningKeyPair,
  signCanonicalPayload,
  unlockWorkspaceSigningKey,
} from '../../client/signingVault';
import { canonicalJson } from '../../../packages/core/agentProtocol';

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
  assert.ok(fs.existsSync(path.join(ROOT_DIR, 'package-lock.json')), 'package-lock.json must exist for deterministic npm ci builds');
  assert.ok(dockerfile.includes('npm ci --no-audit --no-fund'), 'Dockerfile must use pinned npm ci');
  assert.ok(dockerfile.includes('npm prune --omit=dev'), 'Dockerfile must prune devDependencies before copying node_modules to runner');
  assert.ok(dockerfile.includes('COPY --from=prod-deps'), 'Dockerfile runner must copy pruned production node_modules');
  assert.ok(!dockerfile.includes('YOUR-ORG'), 'Dockerfile must not contain placeholder YOUR-ORG in OCI labels');
  assert.ok(dockerfile.includes('RECONFLOW_DATA_DIR=/data'), 'Dockerfile must set RECONFLOW_DATA_DIR=/data');
  assert.ok(dockerfile.includes('VOLUME ["/data"]'), 'Dockerfile must declare VOLUME ["/data"]');
  assert.ok(dockerfile.includes('HEALTHCHECK'), 'Dockerfile must include a HEALTHCHECK');
  assert.ok(dockerfile.includes('USER reconflow'), 'Dockerfile must run as non-root user');
  assert.ok(dockerfile.includes('tini'), 'Dockerfile must use tini for SIGTERM handling');
  assert.ok(
    dockerfile.includes('ENTRYPOINT ["/usr/bin/tini", "-s", "--"]'),
    'Dockerfile must pass -s to tini so subreaper mode avoids PID 1 warnings under docker-compose init: true',
  );
  assert.ok(dockerfile.includes('./node_modules/.bin/tsx'), 'Dockerfile must invoke local tsx binary directly');
  assert.ok(!dockerfile.includes('["npx", "tsx"'), 'Dockerfile must not rely on npx at runtime as non-root user');
  assert.ok(
    dockerfile.includes('COPY --from=builder --chown=reconflow:reconflow /app/templates ./templates'),
    'Dockerfile runner stage must copy /app/templates so server.ts can load bundled template JSON files at runtime',
  );
  assert.ok(
    dockerfile.includes('node scripts/check-no-google.mjs'),
    'Dockerfile must run clean bundle verification at build time',
  );

  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8')) as {
    dependencies: Record<string, string>;
    devDependencies: Record<string, string>;
  };
  assert.ok(pkg.dependencies.tsx, 'tsx must be in runtime dependencies so npm prune --omit=dev keeps it');
  assert.ok(!pkg.dependencies.vite, 'vite must be in devDependencies so Docker runner omits it');
  assert.ok(!pkg.dependencies.eslint, 'eslint must be in devDependencies so Docker runner omits it');
  assert.ok(!pkg.dependencies['pg-mem'], 'pg-mem must be in devDependencies so Docker runner omits it');

  // Lockfile parity check: prevents `npm ci` EUSAGE failures inside Docker builds
  const lockfile = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package-lock.json'), 'utf8')) as {
    packages: Record<string, { dependencies?: Record<string, string>; devDependencies?: Record<string, string>; version?: string }>;
  };
  const rootLock = lockfile.packages[''];
  assert.ok(rootLock, 'package-lock.json must contain a root "" package entry');
  assert.deepEqual(
    rootLock.dependencies ?? {},
    pkg.dependencies,
    'package-lock.json root dependencies must match package.json for `npm ci`',
  );
  assert.deepEqual(
    rootLock.devDependencies ?? {},
    pkg.devDependencies,
    'package-lock.json root devDependencies must match package.json for `npm ci`',
  );
  for (const depName of [...Object.keys(pkg.dependencies), ...Object.keys(pkg.devDependencies)]) {
    assert.ok(
      lockfile.packages[`node_modules/${depName}`]?.version,
      `package-lock.json must include resolved entry for node_modules/${depName}`,
    );
  }
  for (const nativeBinding of [
    'node_modules/@esbuild/linux-x64',
    'node_modules/@esbuild/linux-arm64',
    'node_modules/@tailwindcss/oxide-linux-x64-gnu',
    'node_modules/@tailwindcss/oxide-linux-arm64-gnu',
    'node_modules/@rolldown/binding-linux-x64-gnu',
    'node_modules/@rolldown/binding-linux-arm64-gnu',
  ]) {
    assert.ok(
      lockfile.packages[nativeBinding],
      `package-lock.json must include cross-platform Linux binding ${nativeBinding} for x64/arm64 Docker builds`,
    );
  }

  const compose = fs.readFileSync(path.join(ROOT_DIR, 'docker-compose.yml'), 'utf8');
  assert.ok(compose.includes('postgres:16.8-alpine'), 'docker-compose.yml must include PostgreSQL service by default');
  assert.ok(!compose.includes('profiles: ["postgres"]'), 'PostgreSQL must be a default service, not behind a profile');
  assert.ok(compose.includes('pg_isready'), 'PostgreSQL service must define a pg_isready healthcheck');
  assert.ok(compose.includes('condition: service_healthy'), 'App must wait for PostgreSQL to be healthy');
  assert.ok(compose.includes('reconflow-pgdata:/var/lib/postgresql/data'), 'PostgreSQL must mount named volume');
  assert.ok(compose.includes('DATABASE_URL='), 'App service must configure DATABASE_URL');
  assert.ok(
    compose.includes('${HOST_BIND:-127.0.0.1}:${HOST_PORT:-8080}:3000'),
    'docker-compose.yml must support HOST_BIND while defaulting safely to 127.0.0.1',
  );
  assert.ok(
    compose.includes('APP_URL=${APP_URL:-http://127.0.0.1:${HOST_PORT:-8080}}'),
    'docker-compose.yml must derive default APP_URL from HOST_PORT',
  );
  assert.ok(compose.includes('init: true'), 'docker-compose.yml must enable init: true for clean signal forwarding');
  assert.ok(compose.includes('healthcheck:'), 'docker-compose.yml must define a healthcheck');
  assert.ok(
    !compose.includes('RECONFLOW_DOMAIN:?'),
    'RECONFLOW_DOMAIN must not use :? so non-proxy profiles (local, 0.0.0.0, nginx-ui) interpolate cleanly with empty RECONFLOW_DOMAIN',
  );
  assert.ok(!compose.includes('uozi/nginx-ui:latest'), 'nginx-ui image must be pinned to a specific version tag');
  assert.ok(compose.includes('uozi/nginx-ui:v3.0.7'), 'nginx-ui image must use pinned v3.0.7 tag');
  const noNewPrivMatches = compose.match(/no-new-privileges:true/g) ?? [];
  assert.ok(
    noNewPrivMatches.length >= 4,
    `All 4 services (postgres, reconflow, proxy, nginx-ui) must set no-new-privileges:true (found ${noNewPrivMatches.length})`,
  );

  const nginxConf = fs.readFileSync(path.join(ROOT_DIR, 'deploy/docker/nginx-reconflow.conf.example'), 'utf8');
  assert.ok(!nginxConf.includes('ociwebhook.dpdns.org'), 'nginx example must not hardcode a personal domain');
  assert.ok(nginxConf.includes('reconflow.yourdomain.com'), 'nginx example must use a generic placeholder domain');
  const sseLocationMatch = nginxConf.match(/location ~ (\S+)/);
  assert.ok(sseLocationMatch, 'nginx example must define an SSE regex location');
  const sseRegex = new RegExp(sseLocationMatch[1]);
  for (const route of [
    '/api/workspace/stream',
    '/api/runs/run-123/stream',
    '/api/servers/srv-123/onboard/stream',
    '/api/servers/srv-123/agent-status/stream',
  ]) {
    assert.ok(sseRegex.test(route), `nginx SSE location regex must match ${route}`);
  }
});

function parseEnvFile(content: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of content.split(/\r?\n/)) {
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    out[line.slice(0, eq)] = line.slice(eq + 1);
  }
  return out;
}

test('interactive scripts/setup.sh generates .env (mode 0600), sets COMPOSE_PROFILES, renders Nginx vhost, and preserves secrets on re-run', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rf-setup-wizard-'));
  try {
    // 1. Caddy HTTPS production flow (auto-generated password, bundled PG, normalized URL domain)
    const caddyEnvPath = path.join(tmpDir, 'caddy.env');
    const caddyAnswers = [
      '1',                        // Caddy automatic HTTPS
      'https://Recon.Example.Org/', // tests automatic normalization
      '1',                        // Private self-hosted
      'y',                        // Enable password gate
      '',                         // Auto-generate strong password
      '1',                        // Bundled PostgreSQL
      'UTC',                      // Timezone
      'ReconFlow Prod',           // Display name
    ].join('\n') + '\n';

    const caddyRun = execFileSync(
      'sh',
      ['scripts/setup.sh', '--no-start', '--skip-dns', '--output', caddyEnvPath],
      {
        cwd: ROOT_DIR,
        input: caddyAnswers,
        encoding: 'utf8',
        stdio: ['pipe', 'pipe', 'pipe'],
      },
    );

    const caddyStat = fs.statSync(caddyEnvPath);
    assert.equal(caddyStat.mode & 0o777, 0o600, '.env must be written with mode 0600');
    const caddyEnv = parseEnvFile(fs.readFileSync(caddyEnvPath, 'utf8'));
    assert.equal(caddyEnv.COMPOSE_PROFILES, 'proxy');
    assert.equal(caddyEnv.RECONFLOW_DOMAIN, 'recon.example.org');
    assert.equal(caddyEnv.APP_URL, 'https://recon.example.org');
    assert.equal(caddyEnv.ALLOWED_ORIGINS, 'https://recon.example.org');
    assert.equal(caddyEnv.AUTH_MODE, 'password');
    assert.ok(caddyEnv.ADMIN_PASSWORD.length >= 24, 'auto-generated admin password must be strong');
    assert.match(caddyEnv.POSTGRES_PASSWORD, /^[0-9a-f]{48}$/);
    assert.match(caddyEnv.RECONFLOW_MASTER_KEY, /^[0-9a-f]{64}$/);
    assert.equal(caddyEnv.APP_NAME, 'ReconFlow Prod');
    assert.ok(caddyRun.includes('Home Page / Workspace UI:  https://recon.example.org/'));
    assert.ok(caddyRun.includes('Health Check (App + DB):   https://recon.example.org/healthz'));
    assert.ok(caddyRun.includes('BYOS Agent WebSocket:      wss://recon.example.org/agent/connect'));
    assert.ok(caddyRun.includes('Agent Installer Script:    https://recon.example.org/install.sh'));
    assert.ok(caddyRun.includes('WHAT YOU NEED TO DO NEXT'));
    assert.ok(caddyRun.includes('Automatic HTTPS (Caddy)'));

    // 2. Re-run on existing .env preserves POSTGRES_PASSWORD & RECONFLOW_MASTER_KEY and creates backup
    const rerunAnswers = [
      'y',                        // Confirm reconfigure
      'y',                        // Preserve existing PG password + master key
      '2',                        // Switch to Nginx UI
      'ops.example.org',          // Domain
      '8080',                     // Nginx UI HTTP port (collides with default 8080 -> HOST_PORT auto-bumps to 8082)
      '8443',                     // Nginx UI HTTPS port
      '2',                        // Public multi-user
      'y',                        // Enable password
      'CustomSuperStrongPass123!', // Custom password
      '1',                        // Bundled PostgreSQL
      'Asia/Kolkata',             // Timezone
      '',                         // Default display name
    ].join('\n') + '\n';

    const nginxRun = execFileSync(
      'sh',
      ['scripts/setup.sh', '--no-start', '--skip-dns', '--output', caddyEnvPath],
      {
        cwd: ROOT_DIR,
        input: rerunAnswers,
        encoding: 'utf8',
      },
    );

    const backups = fs.readdirSync(tmpDir).filter((f) => f.startsWith('caddy.env.bak.'));
    assert.equal(backups.length, 1, 're-running setup must save a timestamped backup');

    const nginxEnv = parseEnvFile(fs.readFileSync(caddyEnvPath, 'utf8'));
    assert.equal(nginxEnv.POSTGRES_PASSWORD, caddyEnv.POSTGRES_PASSWORD, 'must preserve existing POSTGRES_PASSWORD');
    assert.equal(nginxEnv.RECONFLOW_MASTER_KEY, caddyEnv.RECONFLOW_MASTER_KEY, 'must preserve existing RECONFLOW_MASTER_KEY');
    assert.equal(nginxEnv.COMPOSE_PROFILES, 'nginx-ui');
    assert.equal(nginxEnv.NGINX_UI_HTTP_PORT, '8080');
    assert.equal(nginxEnv.NGINX_UI_HTTPS_PORT, '8443');
    assert.equal(nginxEnv.HOST_PORT, '8082', 'must auto-bump HOST_PORT to avoid colliding with NGINX_UI_HTTP_PORT=8080');
    assert.equal(nginxEnv.PUBLIC_MODE, 'true');
    assert.equal(nginxEnv.ADMIN_PASSWORD, 'CustomSuperStrongPass123!');
    assert.equal(nginxEnv.TZ, 'Asia/Kolkata');
    assert.ok(nginxRun.includes('Nginx UI Admin Dashboard:  http://<your-server-ip>:8080/'));
    assert.ok(nginxRun.includes('Configure your site in Nginx UI'));

    const generatedVhost = fs.readFileSync(path.join(tmpDir, 'nginx-reconflow.conf'), 'utf8');
    assert.ok(generatedVhost.includes('server_name ops.example.org;'), 'must render Nginx site config with chosen domain');
    assert.ok(generatedVhost.includes('proxy_pass http://reconflow:3000;'), 'Nginx UI vhost must proxy to container reconflow:3000');
    assert.ok(!generatedVhost.includes('reconflow.yourdomain.com'), 'rendered Nginx config must replace placeholder domain');

    // 3. Existing host reverse proxy mode rewrites generated Nginx upstream to http://127.0.0.1:<HOST_PORT>
    const hostProxyDir = path.join(tmpDir, 'hostproxy');
    fs.mkdirSync(hostProxyDir, { recursive: true });
    const hostProxyEnvPath = path.join(hostProxyDir, 'host.env');
    const hostProxyAnswers = [
      '4',                  // Behind existing reverse proxy
      'edge.example.org',   // Domain
      '9091',               // Local loopback port
      '1',                  // Private
      'n',                  // No password gate
      '1',                  // Bundled PG
      'UTC',                // Timezone
      '',                   // Default name
    ].join('\n') + '\n';

    execFileSync(
      'sh',
      ['scripts/setup.sh', '--no-start', '--skip-dns', '--output', hostProxyEnvPath],
      { cwd: ROOT_DIR, input: hostProxyAnswers, encoding: 'utf8' },
    );
    const hostVhost = fs.readFileSync(path.join(hostProxyDir, 'nginx-reconflow.conf'), 'utf8');
    assert.ok(hostVhost.includes('server_name edge.example.org;'));
    assert.ok(hostVhost.includes('proxy_pass http://127.0.0.1:9091;'), 'host proxy vhost must proxy to 127.0.0.1:<HOST_PORT>');

    const scriptSource = fs.readFileSync(path.join(ROOT_DIR, 'scripts/setup.sh'), 'utf8');
    assert.ok(scriptSource.includes('|  _ \\ ___  ___ ___'), 'setup.sh must include the ReconFlow ASCII art banner');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('scripts/docker-env.sh --force preserves secrets by default and warns on --rotate-secrets', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rf-docker-env-'));
  const envPath = path.join(tmpDir, '.env');
  try {
    execFileSync('sh', ['scripts/docker-env.sh', '--output', envPath, '--port', '8080'], {
      cwd: ROOT_DIR,
      encoding: 'utf8',
    });
    const initial = parseEnvFile(fs.readFileSync(envPath, 'utf8'));
    assert.match(initial.POSTGRES_PASSWORD, /^[0-9a-f]{48}$/);
    assert.match(initial.RECONFLOW_MASTER_KEY, /^[0-9a-f]{64}$/);

    // Regenerate with --force (without --rotate-secrets): secrets MUST stay identical
    const preserveOut = execFileSync(
      'sh',
      ['scripts/docker-env.sh', '--output', envPath, '--force', '--port', '9090'],
      { cwd: ROOT_DIR, encoding: 'utf8' },
    );
    const preserved = parseEnvFile(fs.readFileSync(envPath, 'utf8'));
    assert.equal(preserved.POSTGRES_PASSWORD, initial.POSTGRES_PASSWORD);
    assert.equal(preserved.RECONFLOW_MASTER_KEY, initial.RECONFLOW_MASTER_KEY);
    assert.equal(preserved.HOST_PORT, '9090');
    assert.equal(preserved.APP_URL, 'http://127.0.0.1:9090');
    assert.ok(preserveOut.includes('preserved'), 'stdout should confirm secrets were preserved');

    // Regenerate with --force --rotate-secrets: secrets MUST rotate and print ALTER USER + down -v guidance
    const rotateOut = execFileSync(
      'sh',
      ['scripts/docker-env.sh', '--output', envPath, '--force', '--rotate-secrets', '--port', '9090'],
      { cwd: ROOT_DIR, encoding: 'utf8' },
    );
    const rotated = parseEnvFile(fs.readFileSync(envPath, 'utf8'));
    assert.notEqual(rotated.POSTGRES_PASSWORD, initial.POSTGRES_PASSWORD);
    assert.notEqual(rotated.RECONFLOW_MASTER_KEY, initial.RECONFLOW_MASTER_KEY);
    assert.ok(rotateOut.includes('ALTER USER'), 'rotation warning must include ALTER USER command');
    assert.ok(rotateOut.includes('-f -'), 'rotation warning must feed SQL via stdin (-f -)');
    assert.ok(!/psql[^\n]*\s-c\s/.test(rotateOut), 'rotation warning must not use psql -c');
    assert.ok(rotateOut.includes('docker compose down -v'), 'rotation warning must include docker compose down -v option');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('formatPgStartupErrorHint returns actionable Docker recovery guidance for SQLSTATE 28P01 only', () => {
  const hintDirect = formatPgStartupErrorHint({
    code: '28P01',
    message: 'password authentication failed for user "reconflow"',
  });
  assert.ok(hintDirect, 'must return hint for 28P01');
  assert.ok(hintDirect.includes('reconflow-pgdata'));
  assert.ok(hintDirect.includes('ALTER USER :\\"pguser\\" WITH PASSWORD :\'pw\';'));
  assert.ok(hintDirect.includes('-f -'), 'Fix option 1 must feed SQL to psql via stdin (-f -), not -c');
  assert.ok(!/psql[^\n]*\s-c\s/.test(hintDirect), 'Fix option 1 must NEVER pass SQL containing :\'pw\' via psql -c');
  assert.ok(hintDirect.includes('docker compose down -v'));

  const hintNested = formatPgStartupErrorHint({
    message: 'wrapped error',
    cause: { code: '28P01', message: 'password authentication failed' },
  });
  assert.ok(hintNested, 'must return hint when 28P01 is on error.cause');

  assert.equal(formatPgStartupErrorHint({ code: 'ECONNREFUSED', message: 'connect ECONNREFUSED' }), null);
  assert.equal(formatPgStartupErrorHint(null), null);

  const setupScript = fs.readFileSync(path.join(ROOT_DIR, 'scripts/setup.sh'), 'utf8');
  assert.ok(
    setupScript.includes('SYNC_PG_PASS=') &&
      setupScript.includes('ALTER USER :"pguser" WITH PASSWORD :\'pw\';') &&
      setupScript.includes('-f -'),
    'scripts/setup.sh must sync PostgreSQL role password via psql stdin (-f -) with :"pguser" and :\'pw\'',
  );
  assert.ok(
    !/psql[^\n]*\s-c\s/.test(setupScript),
    'scripts/setup.sh must NEVER pass :\'pw\' via psql -c',
  );
});

test('scripts/setup.sh PostgreSQL password sync handles stdin/special chars, restarts existing app, and fails honestly', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rf-pg-sync-'));
  const binDir = path.join(tmpDir, 'bin');
  fs.mkdirSync(binDir, { recursive: true });

  // Build mock docker, curl, and sleep binaries in a private PATH prefix
  const dockerMockPath = path.join(binDir, 'docker');
  const curlMockPath = path.join(binDir, 'curl');
  const sleepMockPath = path.join(binDir, 'sleep');
  const psqlMockPath = path.join(binDir, 'psql');
  const pgIsReadyMockPath = path.join(binDir, 'pg_isready');

  fs.writeFileSync(
    sleepMockPath,
    '#!/bin/sh\nexit 0\n',
    { mode: 0o755 },
  );

  fs.writeFileSync(
    pgIsReadyMockPath,
    '#!/bin/sh\nexit 0\n',
    { mode: 0o755 },
  );

  // Mock psql: rejects -c if ever passed, records argv + stdin + env into MOCK_PSQL_LOG
  fs.writeFileSync(
    psqlMockPath,
    `#!/bin/sh
if [ "\${MOCK_PSQL_FAIL:-0}" = "1" ]; then
  echo "psql: error: FATAL: simulated role sync error" >&2
  exit 2
fi
for arg in "$@"; do
  if [ "$arg" = "-c" ]; then
    echo "ERROR: syntax error at or near \\":\\" (psql -c does not interpolate :'pw')" >&2
    exit 1
  fi
done
{
  printf 'ARGS:'
  for arg in "$@"; do
    printf ' [%s]' "$arg"
  done
  printf '\\nSTDIN:'
  cat
  printf '\\n'
} > "\${MOCK_PSQL_LOG}"
echo "ALTER ROLE"
`,
    { mode: 0o755 },
  );

  // Mock docker: records compose commands and executes postgres `exec -T ... sh -c ...` with our mock psql in PATH
  fs.writeFileSync(
    dockerMockPath,
    `#!/bin/sh
if [ "$1" = "--version" ]; then
  echo "Docker version 27.0.0"
  exit 0
fi
if [ "$1" = "info" ]; then
  exit 0
fi
if [ "$1" = "compose" ]; then
  shift
  if [ "$1" = "version" ]; then
    echo "2.27.0"
    exit 0
  fi
  # Strip --env-file <file>
  if [ "$1" = "--env-file" ]; then
    shift 2
  fi
  echo "$*" >> "\${MOCK_DOCKER_LOG}"
  case "$1" in
    config)
      exit 0
      ;;
    ps)
      if [ "\${MOCK_PREEXIST:-0}" = "1" ]; then
        echo "existing_reconflow_cid"
      fi
      exit 0
      ;;
    logs)
      echo "reconflow | simulated container startup log"
      exit 0
      ;;
    up|restart)
      exit 0
      ;;
    exec)
      shift
      # Parse -T and -e KEY=VAL flags until service name ("postgres")
      while [ "$#" -gt 0 ]; do
        case "$1" in
          -T) shift ;;
          -e)
            export "$2"
            shift 2
            ;;
          postgres)
            shift
            break
            ;;
          *)
            shift
            ;;
        esac
      done
      export POSTGRES_USER="\${MOCK_PG_USER:-reconflow}"
      export POSTGRES_DB="\${MOCK_PG_DB:-reconflow}"
      exec "$@"
      ;;
  esac
fi
exit 0
`,
    { mode: 0o755 },
  );

  fs.writeFileSync(
    curlMockPath,
    `#!/bin/sh
if [ "\${MOCK_HEALTHZ_OK:-1}" = "1" ]; then
  echo '{"ok":true}'
  exit 0
fi
exit 7
`,
    { mode: 0o755 },
  );

  const runSetupWithMock = (opts: {
    envPath: string;
    initialEnv?: string;
    keepExistingSecrets?: boolean;
    pgUser?: string;
    preexist?: boolean;
    psqlFail?: boolean;
    healthzOk?: boolean;
  }) => {
    const dockerLog = path.join(tmpDir, `docker-${Math.random().toString(16).slice(2)}.log`);
    const psqlLog = path.join(tmpDir, `psql-${Math.random().toString(16).slice(2)}.log`);
    if (opts.initialEnv) {
      fs.writeFileSync(opts.envPath, opts.initialEnv, { mode: 0o600 });
    }
    const answersList: string[] = [];
    if (opts.initialEnv) {
      answersList.push('y'); // Reconfigure existing .env
      answersList.push(opts.keepExistingSecrets ? 'y' : 'n');
    }
    answersList.push(
      '3',        // Local only (127.0.0.1)
      '5091',     // Host port
      'y',        // Enable admin password gate
      '',         // Auto-generate strong password
      '1',        // Bundled PostgreSQL
      'UTC',      // Timezone
      '',         // Default app name
      'y',        // Build and start with Docker Compose now
    );
    const res = spawnSync(
      'sh',
      ['scripts/setup.sh', '--skip-dns', '--output', opts.envPath],
      {
        cwd: ROOT_DIR,
        input: `${answersList.join('\n')}\n`,
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: `${binDir}:${process.env.PATH || '/usr/bin:/bin'}`,
          MOCK_DOCKER_LOG: dockerLog,
          MOCK_PSQL_LOG: psqlLog,
          MOCK_PG_USER: opts.pgUser || 'reconflow',
          MOCK_PG_DB: 'reconflow',
          MOCK_PREEXIST: opts.preexist ? '1' : '0',
          MOCK_PSQL_FAIL: opts.psqlFail ? '1' : '0',
          MOCK_HEALTHZ_OK: opts.healthzOk === false ? '0' : '1',
        },
      },
    );
    return {
      res,
      dockerCmds: fs.existsSync(dockerLog) ? fs.readFileSync(dockerLog, 'utf8').trim().split('\n') : [],
      psqlRecord: fs.existsSync(psqlLog) ? fs.readFileSync(psqlLog, 'utf8') : '',
    };
  };

  try {
    // 1. Fresh install with special-char preserved password & custom POSTGRES_USER:
    //    sync runs via stdin (-f -) BEFORE reconflow starts, preserves special chars verbatim, and succeeds.
    const specialPass = `p'a"s$w o;rd\\123`;
    const freshEnv = path.join(tmpDir, 'fresh.env');
    const dummyMasterKey = 'a'.repeat(64);
    const fresh = runSetupWithMock({
      envPath: freshEnv,
      initialEnv: `POSTGRES_PASSWORD=${specialPass}\nRECONFLOW_MASTER_KEY=${dummyMasterKey}\n`,
      keepExistingSecrets: true,
      pgUser: 'custom_rf_user',
      preexist: false,
      healthzOk: true,
    });
    assert.equal(fresh.res.status, 0, `fresh launch should exit 0; stderr:\n${fresh.res.stderr}`);
    assert.ok(fresh.psqlRecord.includes('[-v] [pguser=custom_rf_user]'), `psql must follow POSTGRES_USER:\n${fresh.psqlRecord}`);
    assert.ok(fresh.psqlRecord.includes(`[-v] [pw=${specialPass}]`), `psql must receive special-char password verbatim:\n${fresh.psqlRecord}`);
    assert.ok(fresh.psqlRecord.includes('[-f] [-]'), 'psql must read SQL from stdin (-f -)');
    assert.ok(
      fresh.psqlRecord.includes('STDIN:ALTER USER :"pguser" WITH PASSWORD :\'pw\';'),
      `psql stdin SQL mismatch:\n${fresh.psqlRecord}`,
    );
    const upPostgresIdx = fresh.dockerCmds.findIndex((l) => l === 'up -d postgres');
    const upBuildIdx = fresh.dockerCmds.findIndex((l) => l === 'up -d --build');
    assert.ok(upPostgresIdx >= 0 && upBuildIdx > upPostgresIdx, 'postgres must start and sync before up -d --build');
    assert.ok(!fresh.dockerCmds.includes('restart reconflow'), 'fresh install should not need an extra restart');
    assert.ok(fresh.res.stdout.includes('ReconFlow Ready — Quick Reference'));

    // 2. Existing container (old volume password): restarts reconflow after sync succeeds
    const existingEnv = path.join(tmpDir, 'existing.env');
    const existing = runSetupWithMock({
      envPath: existingEnv,
      preexist: true,
      healthzOk: true,
    });
    assert.equal(existing.res.status, 0, `existing launch should exit 0; stderr:\n${existing.res.stderr}`);
    assert.ok(existing.dockerCmds.includes('restart reconflow'), 'existing reconflow container must be restarted after password sync');

    // 3. Sync failure: exits non-zero, prints real psql error, never starts reconflow, never prints Ready banner
    const syncFailEnv = path.join(tmpDir, 'syncfail.env');
    const syncFail = runSetupWithMock({
      envPath: syncFailEnv,
      psqlFail: true,
      healthzOk: true,
    });
    assert.notEqual(syncFail.res.status, 0, 'sync failure must exit non-zero');
    assert.ok(syncFail.res.stderr.includes('simulated role sync error'), 'must display the real psql failure reason');
    assert.ok(syncFail.res.stderr.includes('ReconFlow Startup Failed'), 'must display failure summary');
    assert.ok(!syncFail.dockerCmds.includes('up -d --build'), 'must not start reconflow after password sync failure');
    assert.ok(!syncFail.res.stdout.includes('ReconFlow Ready — Quick Reference'), 'must not print ReconFlow Ready banner on sync failure');

    // 4. /healthz failure: exits non-zero, prints failure summary, omits ReconFlow Ready banner
    const healthFailEnv = path.join(tmpDir, 'healthfail.env');
    const healthFail = runSetupWithMock({
      envPath: healthFailEnv,
      healthzOk: false,
    });
    assert.notEqual(healthFail.res.status, 0, '/healthz failure must exit non-zero');
    assert.ok(healthFail.res.stderr.includes('ReconFlow Startup Failed'), 'must display failure summary on /healthz timeout');
    assert.ok(!healthFail.res.stdout.includes('ReconFlow Ready — Quick Reference'), 'must NOT print ReconFlow Ready banner when /healthz fails');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('scripts/setup.sh option 5 (0.0.0.0) rejects an occupied TCP port and only continues on an available port', async () => {
  // Bind a real TCP socket on 0.0.0.0 to occupy a live port
  const blocker = net.createServer();
  await new Promise<void>((resolve, reject) => {
    blocker.once('error', reject);
    blocker.listen(0, '0.0.0.0', () => resolve());
  });
  const occupiedPort = (blocker.address() as net.AddressInfo).port;

  // Obtain a free port by briefly binding and closing a second socket
  const probe = net.createServer();
  await new Promise<void>((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(0, '0.0.0.0', () => resolve());
  });
  const freePort = (probe.address() as net.AddressInfo).port;
  await new Promise<void>((resolve) => probe.close(() => resolve()));

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rf-setup-0000-'));
  const envPath = path.join(tmpDir, 'direct.env');

  try {
    // 1. Supplying occupiedPort first, then freePort: must reject occupiedPort and succeed on freePort
    const answers = [
      '5',                    // Direct on 0.0.0.0
      String(occupiedPort),   // Occupied port -> MUST be rejected!
      String(freePort),       // Available port -> MUST be accepted!
      '192.168.10.25',        // Server IP for browser APP_URL
      'y',                    // Enable admin password gate
      '',                     // Auto-generate strong password
      '1',                    // Bundled PostgreSQL
      'UTC',                  // Timezone
      '',                     // Default app name
    ].join('\n') + '\n';

    const res = spawnSync(
      'sh',
      ['scripts/setup.sh', '--no-start', '--skip-dns', '--output', envPath],
      { cwd: ROOT_DIR, input: answers, encoding: 'utf8' },
    );

    assert.equal(res.status, 0, `setup.sh should succeed after providing free port; stderr:\n${res.stderr}`);
    assert.ok(
      res.stderr.includes(`Port ${occupiedPort} is ALREADY IN USE`),
      `stderr must report occupied port ${occupiedPort}`,
    );
    assert.ok(
      res.stderr.includes(`Port ${freePort} is available on 0.0.0.0`),
      `stderr must confirm free port ${freePort} is available`,
    );

    const parsed = parseEnvFile(fs.readFileSync(envPath, 'utf8'));
    assert.equal(parsed.HOST_BIND, '0.0.0.0');
    assert.equal(parsed.HOST_PORT, String(freePort));
    assert.equal(parsed.APP_URL, `http://192.168.10.25:${freePort}`);
    assert.equal(parsed.AUTH_MODE, 'password');
    assert.equal(parsed.COMPOSE_PROFILES, '');
    assert.ok(res.stdout.includes(`Container Host Binding:    0.0.0.0:${freePort} -> container:3000`));
    assert.ok(res.stdout.includes(`sudo ufw allow ${freePort}/tcp`));
    const footerIdx = res.stdout.lastIndexOf('ReconFlow Ready — Quick Reference');
    assert.ok(footerIdx > 0, 'setup.sh must print final quick-reference footer at the end when password is auto-generated');
    assert.ok(
      res.stdout.slice(footerIdx).includes(`ADMIN_PASSWORD:  ${parsed.ADMIN_PASSWORD}`),
      'final footer at the very end must display the auto-generated ADMIN_PASSWORD',
    );

    // 2. Supplying ONLY occupiedPort without an available fallback MUST NOT continue (exits non-zero, no file written)
    const blockedEnvPath = path.join(tmpDir, 'blocked.env');
    const blockedRes = spawnSync(
      'sh',
      ['scripts/setup.sh', '--no-start', '--skip-dns', '--output', blockedEnvPath],
      { cwd: ROOT_DIR, input: `5\n${occupiedPort}\n`, encoding: 'utf8' },
    );
    assert.notEqual(blockedRes.status, 0, 'setup.sh must refuse to continue when only an occupied port is given');
    assert.equal(fs.existsSync(blockedEnvPath), false, 'must not write .env when port check blocks setup');
  } finally {
    await new Promise<void>((resolve) => blocker.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('client cryptoVault works identically on plain HTTP IP origins where crypto.subtle is undefined', async () => {
  const sampleKey = 'rf_test_recovery_key_for_http_lan_0123456789';
  const expectedVerifier = await deriveAuthVerifier(sampleKey);
  const expectedFingerprint = await computeClientFingerprint('ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAITest');

  const originalCrypto = globalThis.crypto;
  Object.defineProperty(globalThis, 'crypto', {
    configurable: true,
    value: {
      getRandomValues: originalCrypto.getRandomValues.bind(originalCrypto),
      subtle: undefined,
    },
  });

  try {
    const fallbackVerifier = await deriveAuthVerifier(sampleKey);
    const fallbackFingerprint = await computeClientFingerprint('ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAITest');
    const id = generateClientRandomId('tab', 6);

    assert.equal(fallbackVerifier, expectedVerifier, 'SHA-256 auth verifier must match WebCrypto bit-for-bit');
    assert.equal(fallbackFingerprint, expectedFingerprint, 'SHA-256 fingerprint must match WebCrypto bit-for-bit');
    assert.match(id, /^tab-[0-9a-f]{12}$/);
  } finally {
    Object.defineProperty(globalThis, 'crypto', {
      configurable: true,
      value: originalCrypto,
    });
  }
});

test('plain-HTTP @noble vault and ECDSA P-256 signing are bidirectionally compatible with native WebCrypto', async () => {
  const recoveryKey = 'rf_interop_test_recovery_key_0123456789abcdef';
  const wrongKey = 'rf_wrong_recovery_key_0123456789abcdef_xxxx';
  const secretPayload = {
    secret: '-----BEGIN OPENSSH PRIVATE KEY-----\ntest\n-----END OPENSSH PRIVATE KEY-----',
    passphrase: 'correct-horse-battery-staple',
    providerConfigYaml: 'shodan: [test]',
  };
  const jobPayload = { jobId: 'job-1', serverId: 'srv-1', tool: 'subfinder', nonce: 'n1' };

  const b64ToBytes = (b64: string) => new Uint8Array(Buffer.from(b64, 'base64'));
  const b64uToBytes = (b64u: string) => new Uint8Array(Buffer.from(b64u, 'base64url'));
  const unwrapPublicSpki = (pem: string) =>
    b64ToBytes(pem.replace(/-----BEGIN [^-]+-----/g, '').replace(/-----END [^-]+-----/g, '').replace(/\s+/g, ''));

  const originalCrypto = globalThis.crypto;
  const subtle = originalCrypto.subtle;

  // 1. Encrypt & generate signing key with native WebCrypto
  const webCipher = await encryptSecretsForCloud(recoveryKey, secretPayload);
  const webKeyBundle = await generateWorkspaceSigningKeyPair(recoveryKey);

  // 2. Switch to plain-HTTP environment (subtle undefined)
  Object.defineProperty(globalThis, 'crypto', {
    configurable: true,
    value: {
      getRandomValues: originalCrypto.getRandomValues.bind(originalCrypto),
      subtle: undefined,
    },
  });

  let httpCipher = '';
  let httpKeyBundle: Awaited<ReturnType<typeof generateWorkspaceSigningKeyPair>>;
  let httpSigForWebKey = '';
  let httpSigForHttpKey = '';
  try {
    // Decrypt WebCrypto ciphertext on plain HTTP
    const decryptedFromWeb = await decryptSecretsFromCloud(recoveryKey, webCipher);
    assert.deepEqual(decryptedFromWeb, secretPayload);
    await assert.rejects(() => decryptSecretsFromCloud(wrongKey, webCipher));

    // Encrypt on plain HTTP
    httpCipher = await encryptSecretsForCloud(recoveryKey, secretPayload);
    assert.deepEqual(await decryptSecretsFromCloud(recoveryKey, httpCipher), secretPayload);

    // Reject tampered ciphertext in plain-HTTP GCM mode
    const parsedEnv = JSON.parse(httpCipher) as { ct: string };
    const tampered = Buffer.from(parsedEnv.ct, 'base64url');
    tampered[0] = (tampered[0] ?? 0) ^ 0xff;
    await assert.rejects(() =>
      decryptSecretsFromCloud(recoveryKey, JSON.stringify({ ...parsedEnv, ct: tampered.toString('base64url') })),
    );

    // Unlock WebCrypto-generated signing key on plain HTTP and sign
    const unlockedWebOnHttp = await unlockWorkspaceSigningKey(recoveryKey, webKeyBundle);
    httpSigForWebKey = await signCanonicalPayload(unlockedWebOnHttp.privateKeyCrypto, jobPayload);

    // Generate brand-new signing key on plain HTTP and sign
    httpKeyBundle = await generateWorkspaceSigningKeyPair(recoveryKey);
    assert.match(httpKeyBundle.fingerprint, /^sha256:[a-f0-9]{64}$/);
    const unlockedHttpOnHttp = await unlockWorkspaceSigningKey(recoveryKey, httpKeyBundle);
    httpSigForHttpKey = await signCanonicalPayload(unlockedHttpOnHttp.privateKeyCrypto, jobPayload);
  } finally {
    Object.defineProperty(globalThis, 'crypto', {
      configurable: true,
      value: originalCrypto,
    });
  }

  // 3. Back on HTTPS/WebCrypto: decrypt plain-HTTP ciphertext, unlock plain-HTTP key, verify both signatures
  assert.deepEqual(await decryptSecretsFromCloud(recoveryKey, httpCipher), secretPayload);

  const webPubCrypto = await subtle.importKey(
    'spki',
    unwrapPublicSpki(webKeyBundle.publicKeyPem),
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['verify'],
  );
  const canonicalBytes = new TextEncoder().encode(canonicalJson(jobPayload));
  assert.equal(
    await subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, webPubCrypto, b64uToBytes(httpSigForWebKey), canonicalBytes),
    true,
    'Plain-HTTP signature using WebCrypto-generated key must verify in WebCrypto',
  );

  const httpPubCrypto = await subtle.importKey(
    'spki',
    unwrapPublicSpki(httpKeyBundle.publicKeyPem),
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['verify'],
  );
  assert.equal(
    await subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, httpPubCrypto, b64uToBytes(httpSigForHttpKey), canonicalBytes),
    true,
    'Plain-HTTP signature using plain-HTTP-generated key must verify in WebCrypto',
  );

  const unlockedHttpOnWeb = await unlockWorkspaceSigningKey(recoveryKey, httpKeyBundle);
  const webSigForHttpKey = await signCanonicalPayload(unlockedHttpOnWeb.privateKeyCrypto, jobPayload);
  assert.equal(
    await subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, httpPubCrypto, b64uToBytes(webSigForHttpKey), canonicalBytes),
    true,
    'WebCrypto signature using unlocked plain-HTTP-generated key must verify in WebCrypto',
  );
});
