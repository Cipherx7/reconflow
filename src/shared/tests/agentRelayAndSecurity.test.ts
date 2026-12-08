import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { WebSocket } from 'ws';
import {
  canonicalJson,
  RELAY_PROTOCOL_VERSION,
  validateAgentJobArgs,
  validateJobAgainstScheduleGrant,
  type AgentJobPayload,
  type ScheduleGrantPayload,
  type SignedAgentJob,
} from '../../../packages/core/agentProtocol';
import { buildRuntimePublicConfig, loadAndValidateConfig } from '../../server/config';
import { AdminPasswordGate } from '../../server/adminPasswordGate';
import { checkIpAgainstSsrfPolicy, resolveAndPinSshTarget, SsrfBlockedError } from '../../server/ssrfGuard';
import { AgentRelayHub, verifyEcdsaP256Signature } from '../../server/agentRelay';
import { db } from '../../server/db';

// ============================================================================
// 1. Startup Config Validation & PUBLIC_MODE / PostgreSQL Invariants
// ============================================================================

test('loadAndValidateConfig defaults to agent transport, validates DATABASE_URL, and enforces REQUIRE_POSTGRES', () => {
  const devCfg = loadAndValidateConfig({ NODE_ENV: 'development' });
  assert.equal(devCfg.publicMode, false);
  assert.equal(devCfg.authMode, 'none');
  assert.equal(devCfg.databaseEngine, 'sqlite');

  const prodFallbackCfg = loadAndValidateConfig({ NODE_ENV: 'production' });
  assert.equal(prodFallbackCfg.databaseEngine, 'sqlite');

  const pgCfg = loadAndValidateConfig({
    NODE_ENV: 'production',
    DATABASE_URL: 'postgres://reconflow:secret@db.example.com:5432/reconflow',
  });
  assert.equal(pgCfg.databaseEngine, 'postgresql');

  assert.throws(
    () => loadAndValidateConfig({ NODE_ENV: 'production', REQUIRE_POSTGRES: 'true' }),
    /DATABASE_URL is required/,
  );

  assert.throws(
    () => loadAndValidateConfig({ DATABASE_URL: 'mysql://user:pass@host/db' }),
    /Unsupported DATABASE_URL protocol/,
  );

  const pub = buildRuntimePublicConfig(pgCfg, 'http://127.0.0.1:8080');
  assert.equal(pub.defaultConnectionType, 'agent');
  assert.equal(pub.databaseEngine, 'postgresql');
  assert.equal(pub.relayUrl, 'ws://127.0.0.1:8080/agent/connect');
});

test('PUBLIC_MODE=true unconditionally disables ALLOW_BACKEND_SSH and enforces HTTPS in production', () => {
  const devPublic = loadAndValidateConfig({
    NODE_ENV: 'development',
    PUBLIC_MODE: 'true',
    ALLOW_BACKEND_SSH: 'true',
  });
  assert.equal(devPublic.publicMode, true);
  assert.equal(devPublic.allowBackendSsh, false, 'PUBLIC_MODE must override ALLOW_BACKEND_SSH=true');

  assert.throws(
    () =>
      loadAndValidateConfig({
        NODE_ENV: 'production',
        DATABASE_URL: 'postgres://reconflow:secret@db.example.com:5432/reconflow',
        PUBLIC_MODE: 'true',
        APP_URL: 'http://insecure.example.com',
      }),
    /PUBLIC_MODE=true in production requires HTTPS/,
  );

  const prodPublic = loadAndValidateConfig({
    NODE_ENV: 'production',
    DATABASE_URL: 'postgres://reconflow:secret@db.example.com:5432/reconflow',
    PUBLIC_MODE: 'true',
    APP_URL: 'https://reconflow.example.com',
  });
  assert.equal(prodPublic.relayPublicUrl, 'wss://reconflow.example.com/agent/connect');
  assert.equal(prodPublic.allowBackendSsh, false);
});

test('AUTH_MODE=none on non-loopback production flags unauthenticatedExposureWarning; AUTH_MODE=password enforces Argon2id gate', () => {
  const exposed = loadAndValidateConfig({
    NODE_ENV: 'production',
    DATABASE_URL: 'postgres://reconflow:secret@db.example.com:5432/reconflow',
    AUTH_MODE: 'none',
    BIND_HOST: '0.0.0.0',
  });
  assert.equal(exposed.unauthenticatedExposureWarning, true);

  const loopback = loadAndValidateConfig({
    NODE_ENV: 'production',
    DATABASE_URL: 'postgres://reconflow:secret@db.example.com:5432/reconflow',
    AUTH_MODE: 'none',
    BIND_HOST: '127.0.0.1',
  });
  assert.equal(loopback.unauthenticatedExposureWarning, false);

  assert.throws(
    () => loadAndValidateConfig({ AUTH_MODE: 'password' }),
    /AUTH_MODE=password requires ADMIN_PASSWORD/,
  );

  const pwCfg = loadAndValidateConfig({
    AUTH_MODE: 'password',
    ADMIN_PASSWORD: 'correct-horse-battery-staple',
  });
  const gate = new AdminPasswordGate(pwCfg);
  assert.equal(gate.isEnabled(), true);
  assert.equal(gate.getHashAlgorithm(), 'argon2id');
  assert.equal(gate.verify('wrong-password'), false);
  assert.equal(gate.verify('correct-horse-battery-staple'), true);
});

// ============================================================================
// 2. SSRF Guard & DNS-Pinning Tests (Private Self-Host SSH)
// ============================================================================

test('SSRF guard blocks loopback, cloud metadata, RFC 1918, IPv6 ULA/link-local, and IPv4-mapped IPv6', async () => {
  const blockedIps = [
    '127.0.0.1',
    '169.254.169.254',
    '10.0.0.5',
    '172.16.0.10',
    '192.168.1.50',
    '0.0.0.0',
    '::1',
    'fe80::1',
    'fc00::1',
    'fd12:3456:789a::1',
    '::ffff:169.254.169.254',
    '::ffff:127.0.0.1',
  ];
  for (const ip of blockedIps) {
    const verdict = checkIpAgainstSsrfPolicy(ip, { allowPrivateRanges: false, localIps: new Set() });
    assert.equal(verdict.allowed, false, `Expected ${ip} to be blocked`);
  }

  const publicIp = checkIpAgainstSsrfPolicy('203.0.113.10', { allowPrivateRanges: false, localIps: new Set() });
  assert.equal(publicIp.allowed, true);

  // Public mode blocks even valid public IPs
  await assert.rejects(
    () => resolveAndPinSshTarget('203.0.113.10', { publicMode: true, allowBackendSsh: true }),
    SsrfBlockedError,
  );

  // Dual-stack DNS smuggling: one public + one private record must reject
  await assert.rejects(
    () =>
      resolveAndPinSshTarget('rebind.example.com', {
        publicMode: false,
        allowBackendSsh: true,
        allowPrivateRanges: false,
        localIps: new Set(),
        lookupFn: async () => [
          { address: '203.0.113.10', family: 4 },
          { address: '169.254.169.254', family: 4 },
        ],
      }),
    SsrfBlockedError,
  );

  // Valid public DNS returns pinned IP
  const pinned = await resolveAndPinSshTarget('recon-box.example.com', {
    publicMode: false,
    allowBackendSsh: true,
    allowPrivateRanges: false,
    localIps: new Set(),
    lookupFn: async () => [{ address: '203.0.113.42', family: 4 }],
  });
  assert.equal(pinned.pinnedIp, '203.0.113.42');
  assert.equal(pinned.family, 4);
});

// ============================================================================
// 3. Protocol Allowlist, Canonical ECDSA P-256 Signatures & Schedule Grants
// ============================================================================

test('validateAgentJobArgs allows safe recon args and rejects shell metacharacters, unknown tools, and intrusive nuclei tags', () => {
  const baseJob: AgentJobPayload = {
    jobId: 'job-001001',
    serverId: 'srv-1001',
    workspaceKeyId: 'a'.repeat(64),
    type: 'tool_run',
    tool: 'subfinder',
    args: {
      targets: ['example.com'],
      args: ['-d', 'example.com', '-silent', '-json'],
      timeoutSec: 120,
      maxOutputBytes: 10 * 1024 * 1024,
    },
    issuedAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    nonce: 'nonce-1234567890abcdef',
  };
  assert.equal(validateAgentJobArgs(baseJob).ok, true);

  // Shell injection attempt
  assert.equal(
    validateAgentJobArgs({
      ...baseJob,
      args: { targets: ['example.com'], args: ['-d', 'example.com; cat /etc/passwd'] },
    }).ok,
    false,
  );

  // Unknown binary
  assert.equal(
    validateAgentJobArgs({ ...baseJob, tool: 'bash' as unknown as AgentJobPayload['tool'] }).ok,
    false,
  );

  // Intrusive nuclei tag rejected
  assert.equal(
    validateAgentJobArgs({
      ...baseJob,
      tool: 'nuclei',
      args: { targets: ['example.com'], args: ['-tags', 'dos,cves', '-jsonl'] },
    }).ok,
    false,
  );

  // Safe non-intrusive nuclei tag allowed
  assert.equal(
    validateAgentJobArgs({
      ...baseJob,
      tool: 'nuclei',
      args: { targets: ['example.com'], args: ['-tags', 'misconfig,exposures', '-jsonl', '-rl', '50'] },
    }).ok,
    true,
  );
});

test('ECDSA P-256 canonical JSON signature verification & ScheduleGrant enforcement', () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const keyId = crypto
    .createHash('sha256')
    .update(publicKey.export({ type: 'spki', format: 'der' }))
    .digest('hex');

  const jobPayload: AgentJobPayload = {
    jobId: 'job-sig-001',
    serverId: 'srv-sig-1',
    workspaceKeyId: keyId,
    type: 'health',
    args: {},
    issuedAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 120_000).toISOString(),
    nonce: 'n-9876543210abcdef',
  };

  const canonical = canonicalJson(jobPayload);
  const sig = crypto
    .sign('sha256', Buffer.from(canonical, 'utf8'), { key: privateKey, dsaEncoding: 'ieee-p1363' })
    .toString('base64url');

  assert.equal(verifyEcdsaP256Signature(publicKeyPem, canonical, sig), true);
  // Tampering any field must invalidate signature
  const tampered = canonicalJson({ ...jobPayload, nonce: 'n-tampered-1234567' });
  assert.equal(verifyEcdsaP256Signature(publicKeyPem, tampered, sig), false);

  // Schedule Grant validation
  const grant: ScheduleGrantPayload = {
    grantId: 'grant-0001',
    workspaceId: 'ws-sig',
    workspaceKeyId: keyId,
    workflowId: 'wf-1',
    workflowVersionHash: 'b'.repeat(64),
    serverId: 'srv-sig-1',
    allowedJobTypes: ['health', 'tool_run'],
    allowedTools: ['subfinder', 'httpx'],
    cron: '0 2 * * *',
    maxRuns: 100,
    issuedAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
  };

  const allowedJob: AgentJobPayload = {
    ...jobPayload,
    type: 'tool_run',
    tool: 'subfinder',
    args: { targets: ['example.com'], args: ['-d', 'example.com'] },
  };
  assert.equal(validateJobAgainstScheduleGrant(allowedJob, grant).ok, true);

  // Disallowed tool outside grant
  const disallowedToolJob: AgentJobPayload = {
    ...allowedJob,
    tool: 'nuclei',
    args: { targets: ['example.com'], args: ['-jsonl'] },
  };
  assert.equal(validateJobAgainstScheduleGrant(disallowedToolJob, grant).ok, false);

  // Expired grant rejected
  const expiredGrant: ScheduleGrantPayload = {
    ...grant,
    expiresAt: new Date(Date.now() - 1_000).toISOString(),
  };
  assert.equal(validateJobAgainstScheduleGrant(allowedJob, expiredGrant).ok, false);
});

// ============================================================================
// 4. End-to-End Relay WebSocket Handshake, One-Time Enroll Token, Job & Revoke
// ============================================================================

test('AgentRelayHub authenticates Ed25519 agent over WebSocket, streams job result, enforces one-time enroll token, and drops socket on revoke', async () => {
  const wsId = `ws-relay-${crypto.randomBytes(4).toString('hex')}`;
  db.createAnonymousWorkspace({
    workspaceId: wsId,
    name: 'Relay Test WS',
    recoveryKeyHash: 'hash',
    ip: '127.0.0.1',
  });

  const { server, enrollToken } = db.createAgentServer(wsId, {
    name: 'Test Linux Box',
    systemFamily: 'ubuntu',
    agentMode: 'recon-only',
  });

  // Verify token lookup works once
  const found1 = db.findServerByEnrollToken(enrollToken);
  assert.ok(found1 && !found1.expired && !found1.alreadyUsed);

  // Generate agent Ed25519 keypair and complete enrollment
  const agentKeys = crypto.generateKeyPairSync('ed25519');
  const agentPubPem = agentKeys.publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const enrolled = db.completeAgentEnrollment(server.id, {
    agentPublicKey: agentPubPem,
    agentKeyFingerprint: crypto.createHash('sha256').update(agentPubPem).digest('hex'),
    osInfo: 'Ubuntu 24.04',
    arch: 'amd64',
    hostname: 'recon-test-box',
    initSystem: 'systemd',
    agentVersion: '0.1.0',
    runAsUser: 'reconflow',
    mode: 'recon-only',
  });
  assert.ok(enrolled);

  // Token must NOT be reusable after enrollment
  const foundAfter = db.findServerByEnrollToken(enrollToken);
  assert.equal(foundAfter, null, 'Enroll token hash must be cleared on use so token cannot be reused');

  // Spin up ephemeral HTTP + AgentRelayHub
  const relay = new AgentRelayHub();
  const httpServer = http.createServer((_req, res) => res.end('ok'));
  relay.attach(httpServer);

  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
  const addr = httpServer.address();
  assert.ok(addr && typeof addr !== 'string');
  const wsUrl = `ws://127.0.0.1:${addr.port}/agent/connect`;

  const client = new WebSocket(wsUrl);
  let closedCode = 0;

  try {
    await new Promise<void>((resolve, reject) => {
      client.once('open', () => {
        client.send(
          JSON.stringify({
            v: RELAY_PROTOCOL_VERSION,
            type: 'hello',
            id: 'h-1',
            serverId: server.id,
            seq: 1,
            ts: new Date().toISOString(),
            payload: { serverId: server.id, agentVersion: '0.1.0' },
          }),
        );
      });

      client.on('message', (raw) => {
        const msg = JSON.parse(raw.toString('utf8')) as {
          type: string;
          id: string;
          payload: Record<string, unknown>;
        };
        if (msg.type === 'challenge') {
          const nonce = String(msg.payload.nonce);
          const challengeMsg = `reconflow-auth-v1:${server.id}:${nonce}`;
          const sig = crypto.sign(null, Buffer.from(challengeMsg, 'utf8'), agentKeys.privateKey).toString('base64url');
          client.send(
            JSON.stringify({
              v: RELAY_PROTOCOL_VERSION,
              type: 'auth',
              id: msg.id,
              serverId: server.id,
              seq: 2,
              ts: new Date().toISOString(),
              payload: { signature: sig },
            }),
          );
        } else if (msg.type === 'auth_ok') {
          resolve();
        } else if (msg.type === 'job') {
          const signedJob = msg.payload as unknown as SignedAgentJob;
          // Emit log + result back to relay
          client.send(
            JSON.stringify({
              v: RELAY_PROTOCOL_VERSION,
              type: 'log',
              id: signedJob.payload.jobId,
              serverId: server.id,
              seq: 3,
              ts: new Date().toISOString(),
              payload: { jobId: signedJob.payload.jobId, stream: 'stdout', line: 'pong-ok' },
            }),
          );
          client.send(
            JSON.stringify({
              v: RELAY_PROTOCOL_VERSION,
              type: 'result',
              id: signedJob.payload.jobId,
              serverId: server.id,
              seq: 4,
              ts: new Date().toISOString(),
              payload: { jobId: signedJob.payload.jobId, exitCode: 0, durationMs: 12, data: { pong: true } },
            }),
          );
        }
      });

      client.once('error', reject);
    });

    assert.equal(relay.isAgentConnected(server.id), true);

    // Submit a signed health job through the relay
    const { privateKey: wsPriv, publicKey: wsPub } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const fp = crypto
      .createHash('sha256')
      .update(wsPub.export({ type: 'spki', format: 'der' }))
      .digest('hex');
    const jobPayload: AgentJobPayload = {
      jobId: 'job-e2e-health',
      serverId: server.id,
      workspaceKeyId: fp,
      type: 'health',
      args: {},
      issuedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      nonce: 'nonce-e2e-12345678',
    };
    const jobSig = crypto
      .sign('sha256', Buffer.from(canonicalJson(jobPayload), 'utf8'), {
        key: wsPriv,
        dsaEncoding: 'ieee-p1363',
      })
      .toString('base64url');

    const logs: string[] = [];
    const res = await relay.submitSignedJob(
      { payload: jobPayload, signature: jobSig, alg: 'ES256' },
      { onLog: (_s, line) => logs.push(line) },
    );
    assert.equal(res.exitCode, 0);
    assert.deepEqual(logs, ['pong-ok']);

    // Revoke must immediately drop active WebSocket with close code 4003
    const closePromise = new Promise<number>((resolve) => {
      client.once('close', (code) => {
        closedCode = code;
        resolve(code);
      });
    });
    db.revokeAgentServer(wsId, server.id);
    relay.disconnectAndRevoke(server.id);
    await closePromise;
    assert.equal(closedCode, 4003);
    assert.equal(relay.isAgentConnected(server.id), false);
  } finally {
    try {
      client.terminate();
    } catch {
      // ignore
    }
    relay.close();
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
  }
});

test('AgentRelayHub streams 1,500+ log lines in a burst (e.g. go install -v nuclei) and never drops the result frame', async () => {
  const wsId = `ws-burst-${crypto.randomBytes(4).toString('hex')}`;
  db.createAnonymousWorkspace({
    workspaceId: wsId,
    name: 'Burst Relay Test WS',
    recoveryKeyHash: 'hash',
    ip: '127.0.0.1',
  });

  const { server } = db.createAgentServer(wsId, {
    name: 'Nuclei Build Box',
    systemFamily: 'ubuntu',
    agentMode: 'allow-installs',
  });

  const agentKeys = crypto.generateKeyPairSync('ed25519');
  const agentPubPem = agentKeys.publicKey.export({ type: 'spki', format: 'pem' }).toString();
  db.completeAgentEnrollment(server.id, {
    agentPublicKey: agentPubPem,
    agentKeyFingerprint: crypto.createHash('sha256').update(agentPubPem).digest('hex'),
    osInfo: 'Ubuntu 24.04',
    arch: 'amd64',
    hostname: 'nuclei-box',
    initSystem: 'systemd',
    agentVersion: '0.1.0',
    runAsUser: 'reconflow-agent',
    mode: 'allow-installs',
  });

  const relay = new AgentRelayHub();
  const httpServer = http.createServer();
  relay.attach(httpServer);
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const addr = httpServer.address();
  assert.ok(addr && typeof addr === 'object');

  const client = new WebSocket(`ws://127.0.0.1:${addr.port}/agent/connect`);
  try {
    await new Promise<void>((resolve, reject) => {
      client.on('open', () => {
        client.send(
          JSON.stringify({
            v: 1,
            type: 'hello',
            id: 'hello-burst',
            serverId: server.id,
            seq: 1,
            ts: new Date().toISOString(),
            payload: { serverId: server.id, agentVersion: '0.1.0' },
          }),
        );
      });

      client.on('message', (raw) => {
        const msg = JSON.parse(raw.toString('utf8'));
        if (msg.type === 'challenge') {
          const sig = crypto
            .sign(null, Buffer.from(`reconflow-auth-v1:${server.id}:${msg.payload.nonce}`, 'utf8'), agentKeys.privateKey)
            .toString('base64url');
          client.send(
            JSON.stringify({
              v: 1,
              type: 'auth',
              id: 'auth-burst',
              serverId: server.id,
              seq: 2,
              ts: new Date().toISOString(),
              payload: { signature: sig },
            }),
          );
        } else if (msg.type === 'auth_ok') {
          resolve();
        } else if (msg.type === 'job') {
          const signedJob = msg.payload;
          const jid = signedJob.payload.jobId;
          client.send(
            JSON.stringify({
              v: 1,
              type: 'job_ack',
              id: jid,
              serverId: server.id,
              seq: 0,
              ts: new Date().toISOString(),
              payload: { jobId: jid },
            }),
          );
          // Blast 1,500 log frames in <50ms (previously exceeded 1,200/min limit and dropped result)
          for (let i = 1; i <= 1500; i += 1) {
            client.send(
              JSON.stringify({
                v: 1,
                type: 'log',
                id: jid,
                serverId: server.id,
                seq: i + 2,
                ts: new Date().toISOString(),
                payload: { jobId: jid, stream: 'stdout', line: `pkg/module-${i}` },
              }),
            );
          }
          client.send(
            JSON.stringify({
              v: 1,
              type: 'result',
              id: jid,
              serverId: server.id,
              seq: 1503,
              ts: new Date().toISOString(),
              payload: { jobId: jid, exitCode: 0, durationMs: 9500 },
            }),
          );
        }
      });

      client.once('error', reject);
    });

    const { privateKey: wsPriv, publicKey: wsPub } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const fp = crypto
      .createHash('sha256')
      .update(wsPub.export({ type: 'spki', format: 'der' }))
      .digest('hex');
    const jobPayload: AgentJobPayload = {
      jobId: 'job-burst-nuclei',
      serverId: server.id,
      workspaceKeyId: fp,
      type: 'tool_install',
      tool: 'nuclei',
      args: { target: 'nuclei', upgrade: false, allowSystemHelper: true },
      issuedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      nonce: 'nonce-burst-12345678',
    };
    const jobSig = crypto
      .sign('sha256', Buffer.from(canonicalJson(jobPayload), 'utf8'), {
        key: wsPriv,
        dsaEncoding: 'ieee-p1363',
      })
      .toString('base64url');

    let logCount = 0;
    const res = await relay.submitSignedJob(
      { payload: jobPayload, signature: jobSig, alg: 'ES256' },
      { onLog: () => { logCount += 1; } },
    );
    assert.equal(res.exitCode, 0);
    assert.equal(logCount, 1500);
  } finally {
    try {
      client.terminate();
    } catch {
      // ignore
    }
    relay.close();
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
  }
});

