import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { canonicalJson, validateAgentJobArgs, type SignedAgentJob } from '../../../packages/core/agentProtocol';
import type { AgentJobExecutionCallbacks, AgentRelayHub } from '../../server/agentRelay';
import { db } from '../../server/db';
import {
  startWorkflowRun,
  submitSignedRunJob,
  subscribeWorkspace,
  type RunSignRequestEvent,
} from '../../server/engine';
import type { ExecutionTransport } from '../../server/transport';
import { cleanToolVersion, sanitizeToolsRecord } from '../toolVersion';
import type { WorkflowGraph } from '../types';

test('cleanToolVersion strips ANSI escape sequences and ProjectDiscovery log prefixes', () => {
  assert.equal(cleanToolVersion('[\x1b[34mINF\x1b[0m] Current Version: v2.17.0'), 'v2.17.0');
  assert.equal(cleanToolVersion('[[34mINF[0m] Current Version: v2.17.0'), 'v2.17.0');
  assert.equal(cleanToolVersion('\x1b[32mVersion: 1.4.2\x1b[0m\n'), '1.4.2');
  assert.equal(cleanToolVersion('v3.3.7'), 'v3.3.7');
  assert.equal(cleanToolVersion('   '), null);

  const sanitized = sanitizeToolsRecord({
    subfinder: {
      installed: true,
      version: '[\x1b[34mINF\x1b[0m] Current Version: v2.17.0',
      checkedAt: new Date().toISOString(),
    },
  });
  assert.equal(sanitized.subfinder.version, 'v2.17.0');
});

test('workflow bound to BYOS agent server executes via browser-signed ECDSA P-256 job with zero SSH secrets', async () => {
  const wsId = `ws-agent-run-${crypto.randomUUID().slice(0, 8)}`;
  db.createAnonymousWorkspace({
    workspaceId: wsId,
    name: 'Agent Run Test WS',
    recoveryKeyHash: 'test-hash',
    ip: '127.0.0.1',
  });

  // Generate real ECDSA P-256 workspace signing keypair (exact curve used in browser cryptoVault)
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const fp = `sha256:${crypto.createHash('sha256').update(publicKeyPem).digest('hex')}`;
  db.setWorkspaceSigningKey(wsId, {
    publicKeyPem,
    fingerprint: fp,
    encryptedPrivateKey: 'client-encrypted-placeholder',
  });

  // Create an enrolled online BYOS agent server with NO SSH credentials
  const { server: srv } = db.createAgentServer(wsId, {
    name: 'test-agent-box',
    agentMode: 'allow-installs',
    tags: ['bounty'],
  });
  db.updateServerRuntime(wsId, srv.id, {
    status: 'online',
    onboarded: true,
    tools: {
      subfinder: {
        installed: true,
        version: 'v2.17.0',
        path: '/var/lib/reconflow-agent/bin/subfinder',
        checkedAt: new Date().toISOString(),
      },
    },
  });

  // Mock SSH transport that would throw if engine accidentally used SSH path
  const forbiddenSshTransport = {
    mode: 'ssh' as const,
    runDetachedCommand: async () => {
      throw new Error('SSH transport must NOT be called for agent-connected servers');
    },
  } as unknown as ExecutionTransport;

  // Mock AgentRelayHub receiving the verified SignedAgentJob
  const dispatchedJobs: SignedAgentJob[] = [];
  const fakeRelay = {
    isAgentConnected: (serverId: string) => serverId === srv.id,
    submitSignedJob: async (signedJob: SignedAgentJob, callbacks: AgentJobExecutionCallbacks = {}) => {
      assert.deepEqual(validateAgentJobArgs(signedJob.payload), { ok: true });
      dispatchedJobs.push(signedJob);
      callbacks.onAck?.(1);
      callbacks.onLog?.('stdout', JSON.stringify({ host: 'api.cyberx.org.in', source: 'crtsh' }), 2);
      callbacks.onLog?.('stdout', JSON.stringify({ host: 'app.cyberx.org.in', source: 'crtsh' }), 3);
      callbacks.onLog?.('stdout', JSON.stringify({ host: 'outofscope.example.net', source: 'crtsh' }), 4);
      return {
        jobId: signedJob.payload.jobId,
        exitCode: 0,
        durationMs: 420,
        truncated: false,
      };
    },
  } as unknown as AgentRelayHub;

  // Subscribe to workspace SSE stream to sign requests just like browser useReconStore
  let sawTamperRejected = false;
  const unsub = subscribeWorkspace(wsId, (evt) => {
    if (evt.type !== 'sign_request') return;
    const req = evt.payload as RunSignRequestEvent;

    // First verify tampered signature is rejected cleanly
    const badVerdict = submitSignedRunJob(wsId, req.runId, req.requestId, {
      payload: req.payload,
      signature: Buffer.from('tampered-signature-of-sufficient-length-32b').toString('base64url'),
      alg: 'ES256',
    });
    if (!badVerdict.ok && badVerdict.status === 400) {
      sawTamperRejected = true;
    }

    // Now sign legitimately with ECDSA P-256 (IEEE P1363 raw R||S, base64url encoded)
    const sig = crypto.sign('sha256', Buffer.from(canonicalJson(req.payload), 'utf8'), {
      key: privateKey,
      dsaEncoding: 'ieee-p1363',
    });
    const okVerdict = submitSignedRunJob(wsId, req.runId, req.requestId, {
      payload: req.payload,
      signature: sig.toString('base64url'),
      alg: 'ES256',
    });
    assert.equal(okVerdict.ok, true);
  });

  const now = new Date().toISOString();
  const graph: WorkflowGraph = {
    id: `wf-agent-${crypto.randomUUID().slice(0, 6)}`,
    workspaceId: wsId,
    name: 'Agent Subfinder Test',
    description: 'Test agent execution',
    createdAt: now,
    updatedAt: now,
    scope: {
      inScope: ['cyberx.org.in', '*.cyberx.org.in'],
      outOfScope: ['outofscope.example.net'],
      notes: '',
      authorized: true,
      authorizedAt: now,
      authorizedBy: 'tester@example.com',
    },
    settings: {
      scopeIn: ['cyberx.org.in', '*.cyberx.org.in'],
      scopeOut: ['outofscope.example.net'],
      defaultRate: 50,
      concurrencyPerServer: 2,
      nodeTimeoutMin: 10,
      runTimeoutMin: 60,
      schedule: 'manual',
      notifyOnNew: false,
      notifyChannels: [],
      authorizedAckAt: now,
      authorizedAckBy: 'tester@example.com',
      defaultServerId: srv.id,
    },
    nodes: [
      {
        id: 'n-target',
        type: 'reconNode',
        position: { x: 0, y: 0 },
        data: {
          type: 'target',
          label: 'Target',
          serverId: null,
          config: { targets: 'cyberx.org.in' },
        },
      },
      {
        id: 'n-subfinder',
        type: 'reconNode',
        position: { x: 250, y: 0 },
        data: {
          type: 'subfinder',
          label: 'subfinder',
          serverId: srv.id,
          config: {
            sources: 'crtsh',
            recursive: true,
            allSources: false,
            rateLimit: 50,
            timeoutSec: 120,
            providerConfigPath: '',
          },
        },
      },
      {
        id: 'n-export',
        type: 'reconNode',
        position: { x: 500, y: 0 },
        data: {
          type: 'export',
          label: 'Export',
          serverId: null,
          config: { format: 'markdown', filename: 'recon-report' },
        },
      },
    ],
    edges: [
      { id: 'e1', source: 'n-target', target: 'n-subfinder' },
      { id: 'e2', source: 'n-subfinder', target: 'n-export' },
    ],
  };

  try {
    const run = await startWorkflowRun({
      workspaceId: wsId,
      userId: 'u-test',
      userEmail: 'tester@example.com',
      graph,
      transport: forbiddenSshTransport,
      agentRelayHub: fakeRelay,
      waitForCompletion: true,
      signRequestTimeoutMs: 5000,
    });

    assert.equal(sawTamperRejected, true, 'Invalid signature must be rejected before dispatching');
    assert.equal(run.transportMode, 'agent');
    assert.equal(run.status, 'done', `Run failed: ${run.failedReason}`);
    assert.equal(dispatchedJobs.length, 1);
    assert.equal(dispatchedJobs[0]?.payload.type, 'tool_run');
    assert.equal(dispatchedJobs[0]?.payload.tool, 'subfinder');
    assert.equal(run.nodeResults['n-subfinder']?.status, 'done');
    assert.equal(run.nodeResults['n-subfinder']?.itemCount, 2);
    assert.equal(run.nodeResults['n-subfinder']?.droppedOutOfScope, 1);
    assert.equal(run.nodeResults['n-export']?.status, 'done');
    assert.equal(run.nodeResults['n-export']?.itemCount, 2);
  } finally {
    unsub();
  }
});
