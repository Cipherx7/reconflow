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
import { quickCheckServersOnline } from '../../server/serverStatusCheck';
import type { ExecutionTransport } from '../../server/transport';
import { SshTransport } from '../../server/transport';
import { computeCompactNodeTypography } from '../../utils/compactNodeSizing';
import { buildPerNodeIssuesMap, validateAndPlanDag } from '../dag';
import type { ServerRecord, WorkflowGraph } from '../types';

test('computeCompactNodeTypography scales world-space title cleanly for 25%-54% zoom', () => {
  const at35 = computeCompactNodeTypography(0.35);
  assert.equal(at35.fontSizePx, 28);
  assert.ok(at35.apparentScreenFontPx >= 9.5 && at35.apparentScreenFontPx <= 11.5, `Expected ~9.8px at 35% zoom, got ${at35.apparentScreenFontPx}`);
  assert.ok(at35.iconSizePx >= 18 && at35.iconSizePx <= 22);

  const at45 = computeCompactNodeTypography(0.45);
  assert.ok(at45.fontSizePx >= 21 && at45.fontSizePx <= 25);
  assert.ok(at45.apparentScreenFontPx >= 9.5 && at45.apparentScreenFontPx <= 11.5);

  const at54 = computeCompactNodeTypography(0.54);
  assert.ok(at54.fontSizePx >= 18 && at54.fontSizePx <= 21);
  assert.ok(at54.apparentScreenFontPx >= 9.5 && at54.apparentScreenFontPx <= 11.5);

  // Very low zoom clamps safely so text never blows up the card
  const at25 = computeCompactNodeTypography(0.25);
  assert.equal(at25.fontSizePx, 28);
  assert.equal(at25.iconSizePx, 22);
});

test('recon-only agent with cached installed=false does NOT abort entire workflow to all-skipped during preflight', async () => {
  const wsId = `ws-recononly-${crypto.randomUUID().slice(0, 8)}`;
  db.createAnonymousWorkspace({
    workspaceId: wsId,
    name: 'Recon-Only Preflight Test',
    recoveryKeyHash: 'test-hash',
    ip: '127.0.0.1',
  });

  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const fp = `sha256:${crypto.createHash('sha256').update(publicKeyPem).digest('hex')}`;
  db.setWorkspaceSigningKey(wsId, {
    publicKeyPem,
    fingerprint: fp,
    encryptedPrivateKey: 'client-encrypted-placeholder',
  });

  const { server: srv } = db.createAgentServer(wsId, {
    name: 'WSL',
    agentMode: 'recon-only',
  });
  db.updateServerRuntime(wsId, srv.id, {
    status: 'online',
    onboarded: true,
    tools: {
      // Cached stale installed: false (e.g., before user manually installed or updated PATH)
      subfinder: {
        installed: false,
        version: null,
        checkedAt: new Date().toISOString(),
      },
    },
  });

  const forbiddenSshTransport = {
    mode: 'ssh' as const,
    runDetachedCommand: async () => {
      throw new Error('SSH transport must not be called for connected agent');
    },
  } as unknown as ExecutionTransport;

  const fakeRelay = {
    isAgentConnected: (serverId: string) => serverId === srv.id,
    submitSignedJob: async (signedJob: SignedAgentJob, callbacks: AgentJobExecutionCallbacks = {}) => {
      assert.deepEqual(validateAgentJobArgs(signedJob.payload), { ok: true });
      callbacks.onAck?.(1);
      callbacks.onLog?.('stdout', JSON.stringify({ host: 'www.cyberx.org.in', source: 'subfinder' }), 2);
      return {
        jobId: signedJob.payload.jobId,
        exitCode: 0,
        durationMs: 180,
        truncated: false,
      };
    },
  } as unknown as AgentRelayHub;

  const unsub = subscribeWorkspace(wsId, (evt) => {
    if (evt.type !== 'sign_request') return;
    const req = evt.payload as RunSignRequestEvent;
    const sig = crypto.sign('sha256', Buffer.from(canonicalJson(req.payload), 'utf8'), {
      key: privateKey,
      dsaEncoding: 'ieee-p1363',
    });
    submitSignedRunJob(wsId, req.runId, req.requestId, {
      payload: req.payload,
      signature: sig.toString('base64url'),
      alg: 'ES256',
    });
  });

  const now = new Date().toISOString();
  const graph: WorkflowGraph = {
    id: `wf-recononly-${crypto.randomUUID().slice(0, 6)}`,
    workspaceId: wsId,
    name: 'Passive Subdomain Fusion',
    description: 'Recon-only agent execution test',
    createdAt: now,
    updatedAt: now,
    scope: {
      inScope: ['cyberx.org.in', '*.cyberx.org.in'],
      outOfScope: [],
      notes: '',
      authorized: true,
      authorizedAt: now,
      authorizedBy: 'tester@example.com',
    },
    nodes: [
      { id: 'n-trigger', type: 'reconNode', position: { x: 0, y: 0 }, data: { type: 'trigger_manual', label: 'Manual trigger', serverId: null, config: {} } },
      { id: 'n-target', type: 'reconNode', position: { x: 200, y: 0 }, data: { type: 'target', label: 'Target', serverId: null, config: { targets: 'cyberx.org.in' } } },
      { id: 'n-sub', type: 'reconNode', position: { x: 400, y: 0 }, data: { type: 'subfinder', label: 'Subfinder', serverId: srv.id, config: {} } },
      { id: 'n-export', type: 'reconNode', position: { x: 600, y: 0 }, data: { type: 'export', label: 'Export', serverId: null, config: { format: 'json', filename: 'out' } } },
    ],
    edges: [
      { id: 'e1', source: 'n-trigger', target: 'n-target' },
      { id: 'e2', source: 'n-target', target: 'n-sub' },
      { id: 'e3', source: 'n-sub', target: 'n-export' },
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

    assert.equal(run.status, 'done', `Expected run to succeed instead of preflight abort: ${run.failureReason}`);
    assert.equal(run.nodeResults['n-trigger']?.status, 'done');
    assert.equal(run.nodeResults['n-target']?.status, 'done');
    assert.equal(run.nodeResults['n-sub']?.status, 'done');
    assert.equal(run.nodeResults['n-export']?.status, 'done');
    assert.equal(run.nodeResults['n-sub']?.itemCount, 1);
  } finally {
    unsub();
  }
});

test('Offline server preflight records skippedReason and error log lines so console is never silent', async () => {
  const wsId = `ws-offline-log-${crypto.randomUUID().slice(0, 8)}`;
  const { server: offlineSrv } = db.createAgentServer(wsId, {
    name: 'WSL',
    agentMode: 'recon-only',
  });

  const now = new Date().toISOString();
  const workflow: WorkflowGraph = {
    id: `wf-offline-log-${crypto.randomUUID().slice(0, 6)}`,
    workspaceId: wsId,
    name: 'Offline Log Visibility Test',
    description: '',
    scope: {
      inScope: ['example.com'],
      outOfScope: [],
      notes: '',
      authorized: true,
      authorizedAt: now,
      authorizedBy: 'tester@example.com',
    },
    nodes: [
      { id: 'n-target', type: 'reconNode', position: { x: 0, y: 0 }, data: { type: 'target', label: 'Target', serverId: null, config: { targets: 'example.com' } } },
      { id: 'n-sub', type: 'reconNode', position: { x: 220, y: 0 }, data: { type: 'subfinder', label: 'Subfinder', serverId: offlineSrv.id, config: {} } },
    ],
    edges: [{ id: 'e1', source: 'n-target', target: 'n-sub' }],
    createdAt: now,
    updatedAt: now,
  };
  db.saveWorkflow(wsId, workflow);

  const run = await startWorkflowRun({
    workspaceId: wsId,
    userId: 'u-test',
    userEmail: 'tester@example.com',
    graph: workflow,
    trigger: 'manual',
    transport: new SshTransport(),
  });

  const finalRun = db.getRun(wsId, run.id)!;
  assert.equal(finalRun.status, 'failed');
  assert.match(finalRun.failureReason || '', /WSL/);
  assert.equal(finalRun.nodeResults['n-target']?.status, 'skipped');
  assert.ok(finalRun.nodeResults['n-target']?.skippedReason, 'Target node should carry skippedReason');
  assert.equal(finalRun.nodeResults['n-sub']?.status, 'skipped');
  assert.ok(finalRun.nodeResults['n-sub']?.error, 'Bound node should carry preflight error message');
  assert.ok(
    finalRun.nodeResults['n-sub']?.logs.some((l) => l.level === 'err' && /Preflight check failed/i.test(l.message)),
    'Bound node should emit an error log line explaining the preflight failure',
  );
});

test('quickCheckServersOnline fast-checks agent WebSocket and SSH TCP reachability before running a workflow', async () => {
  const wsId = `ws-quickcheck-${crypto.randomUUID().slice(0, 8)}`;
  const { server: onlineAgent } = db.createAgentServer(wsId, { name: 'WSL-Online', agentMode: 'recon-only' });
  const { server: offlineAgent } = db.createAgentServer(wsId, { name: 'WSL-Offline', agentMode: 'recon-only' });
  const sshServer: ServerRecord = {
    ...offlineAgent,
    id: 'srv-ssh-test',
    name: 'VPS-SSH',
    connectionType: 'ssh',
    host: '198.51.100.10',
    port: 22,
    status: 'online',
  };

  const statusUpdates: Array<{ id: string; status: string }> = [];
  const check = await quickCheckServersOnline({
    serverIds: [onlineAgent.id, offlineAgent.id, sshServer.id],
    getServer: (id) => {
      if (id === onlineAgent.id) return onlineAgent;
      if (id === offlineAgent.id) return offlineAgent;
      if (id === sshServer.id) return sshServer;
      return null;
    },
    isAgentConnected: (id) => id === onlineAgent.id,
    updateServerStatus: (id, status) => statusUpdates.push({ id, status }),
    tcpProbe: async (host) =>
      host === '198.51.100.10'
        ? { reachable: false, latencyMs: null, error: 'Timed out after 2000ms' }
        : { reachable: true, latencyMs: 8 },
  });

  assert.equal(check.allOnline, false);
  assert.equal(check.results.length, 3);
  assert.equal(check.results.find((r) => r.serverId === onlineAgent.id)?.online, true);
  assert.equal(check.offlineServers.length, 2);
  assert.ok(check.offlineServers.some((s) => s.serverName === 'WSL-Offline' && /offline/i.test(s.reason ?? '')));
  assert.ok(check.offlineServers.some((s) => s.serverName === 'VPS-SSH' && /unreachable|offline/i.test(s.reason ?? '')));
  assert.ok(statusUpdates.some((u) => u.id === sshServer.id && u.status === 'offline'));

  // All-online case passes immediately
  const allOk = await quickCheckServersOnline({
    serverIds: [onlineAgent.id],
    getServer: (id) => (id === onlineAgent.id ? onlineAgent : null),
    isAgentConnected: (id) => id === onlineAgent.id,
  });
  assert.equal(allOk.allOnline, true);
  assert.equal(allOk.offlineServers.length, 0);
});

test('validateAndPlanDag reports offline server in Workflow issues panel without attaching error indicators to nodes', () => {
  const now = new Date().toISOString();
  const wf: WorkflowGraph = {
    id: 'wf-offline-ui',
    name: 'Offline Server Issue Routing',
    description: '',
    createdAt: now,
    updatedAt: now,
    scope: { inScope: ['example.com'], outOfScope: [], notes: '', authorized: true, authorizedAt: now, authorizedBy: 'test' },
    nodes: [
      { id: 'n-trig', type: 'reconNode', position: { x: 0, y: 0 }, data: { type: 'trigger_manual', label: 'Manual trigger', serverId: null, config: {} } },
      { id: 'n-target', type: 'reconNode', position: { x: 200, y: 0 }, data: { type: 'target', label: 'Target', serverId: null, config: { targets: 'example.com' } } },
      { id: 'n-sub', type: 'reconNode', position: { x: 400, y: 0 }, data: { type: 'subfinder', label: 'Subfinder', serverId: 'srv-wsl', config: {} } },
      { id: 'n-amass', type: 'reconNode', position: { x: 400, y: 120 }, data: { type: 'amass', label: 'Amass', serverId: 'srv-wsl', config: {} } },
    ],
    edges: [
      { id: 'e1', source: 'n-trig', target: 'n-target' },
      { id: 'e2', source: 'n-target', target: 'n-sub' },
      { id: 'e3', source: 'n-target', target: 'n-amass' },
    ],
  };

  const plan = validateAndPlanDag(wf, {
    servers: [
      {
        id: 'srv-wsl',
        name: 'WSL',
        connectionType: 'agent',
        agentOnline: false,
        status: 'offline',
      },
    ],
  });

  assert.equal(plan.valid, false);
  const offlineGroup = plan.issueGroups.find((g) => g.cause === 'server_offline');
  assert.ok(offlineGroup, 'Workflow issues panel should include a grouped server_offline issue');
  assert.equal(offlineGroup?.severity, 'blocking');
  assert.match(offlineGroup?.title ?? '', /WSL.*offline/i);
  assert.deepEqual(offlineGroup?.nodeIds.sort(), ['n-amass', 'n-sub']);
  assert.equal(offlineGroup?.fixAction?.type, 'open_servers');

  // Critical: per-node issue map must NOT attach error indicators to individual nodes for offline servers
  const perNodeMap = buildPerNodeIssuesMap(plan);
  assert.equal(perNodeMap.has('n-sub'), false, 'Subfinder node must not show a node error indicator for an offline server');
  assert.equal(perNodeMap.has('n-amass'), false, 'Amass node must not show a node error indicator for an offline server');
});

