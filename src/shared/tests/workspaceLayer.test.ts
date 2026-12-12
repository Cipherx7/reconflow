import test from 'node:test';
import assert from 'node:assert/strict';
import { ScopeEngine, normalizeDomainToAscii } from '../scope';
import {
  computeMovingAverageEta,
  computeWeightedRunProgress,
  deriveWorkflowStatus,
  parseToolProgressSignal,
} from '../progress';
import {
  getEffectiveNextCronDate,
  getNextCronDate,
  matchesCronMinute,
  parseCron,
  validateScheduleExpression,
} from '../cron';
import { buildTemplates } from '../templates';
import { db, DEFAULT_USER_EMAIL, DEFAULT_USER_ID, DEFAULT_WORKSPACE_ID } from '../../server/db';
import {
  buildWorkspaceSnapshot,
  recoverRunningRuns,
  retryFromFailedNode,
  startWorkflowRun,
  stopRun,
} from '../../server/engine';
import { tickScheduler } from '../../server/scheduler';
import { clearMockDetachedJobs, MockTransport, registerMockDetachedJobForTest } from '../../server/transport';
import type { NodeRunResult, RunRecord, ScopeConfig, WorkflowGraph } from '../types';

test('ScopeEngine enforces out-of-scope exclusions (wildcards, IDN/punycode, ports, URLs, IP/CIDR) and allows non-excluded targets', () => {
  const scope: ScopeConfig = {
    inScope: [],
    outOfScope: ['admin.example.com', '*.internal.example.com', 'bücher.example', '93.184.216.99', '10.0.0.0/8'],
    notes: '',
    authorized: true,
    authorizedAt: '2026-11-29T00:00:00Z',
    authorizedBy: DEFAULT_USER_EMAIL,
  };
  const engine = new ScopeEngine(scope);

  // Non-excluded targets are allowed regardless of inScope
  const apex = engine.check('example.com');
  assert.equal(apex.allowed, true);

  const sub = engine.check('https://api.example.com:8443/v1/users?id=1');
  assert.equal(sub.allowed, true);

  const unrelated = engine.check('other-domain.org');
  assert.equal(unrelated.allowed, true);

  // Out-of-scope exact & wildcard exclusions block matching targets
  const outExact = engine.check('https://admin.example.com:443/login');
  assert.equal(outExact.allowed, false);
  assert.equal(outExact.matchedRule, 'admin.example.com');

  const outWild = engine.check('db.internal.example.com');
  assert.equal(outWild.allowed, false);
  assert.equal(outWild.matchedRule, '*.internal.example.com');

  // IDN / punycode equivalence for exclusions
  assert.equal(normalizeDomainToAscii('bücher.example'), 'xn--bcher-kva.example');
  assert.equal(engine.check('https://xn--bcher-kva.example/catalog').allowed, false);
  assert.equal(engine.check('bücher.example').allowed, false);

  // IPv4 + CIDR + specific IP exclusions
  assert.equal(engine.check('93.184.216.34').allowed, true);
  assert.equal(engine.check('http://93.184.216.34:8080/health').allowed, true);
  assert.equal(engine.check('93.184.216.99').allowed, false);
  assert.equal(engine.check('10.0.0.1').allowed, false);
});

test('db.updateWorkflowSettings propagates defaultServerId to all server-requiring nodes in the workflow', () => {
  const wsId = `ws-default-srv-${Date.now()}`;
  const s1 = db.createServer(wsId, {
    name: 'srv-alpha',
    host: '10.20.0.1',
    port: 22,
    username: 'recon',
    authType: 'password',
    secret: 'pass1',
    tags: [],
    maxConcurrency: 3,
  });
  const s2 = db.createServer(wsId, {
    name: 'srv-beta',
    host: '10.20.0.2',
    port: 22,
    username: 'recon',
    authType: 'password',
    secret: 'pass2',
    tags: [],
    maxConcurrency: 3,
  });

  const tpl = buildTemplates(s1.id, s1.id)[0]!;
  const wf = db.createWorkflow(wsId, {
    name: 'Default Server Sync Test',
    description: '',
    targetLabel: 'example.com',
    nodes: structuredClone(tpl.nodes),
    edges: structuredClone(tpl.edges),
    scope: structuredClone(tpl.scope),
  });

  // Saving unrelated settings leaves existing per-node server bindings intact
  const updatedUnrelated = db.updateWorkflowSettings(wsId, wf.id, {
    ...wf.settings!,
    passiveOnly: true,
    defaultRate: 25,
  });
  assert.ok(updatedUnrelated);
  assert.equal(updatedUnrelated.settings?.passiveOnly, true);
  assert.equal(updatedUnrelated.settings?.defaultRate, 25);
  assert.equal(updatedUnrelated.nodes.find((n) => n.data.type === 'target')?.data.serverId, null);
  assert.equal(updatedUnrelated.nodes.find((n) => n.data.type === 'subfinder')?.data.serverId, s1.id);

  // Changing defaultServerId propagates s2.id to all server-requiring CLI nodes; Target stays null
  const updatedServer = db.updateWorkflowSettings(wsId, wf.id, {
    ...updatedUnrelated.settings!,
    defaultServerId: s2.id,
  });
  assert.ok(updatedServer);
  assert.equal(updatedServer.settings?.defaultServerId, s2.id);
  assert.equal(updatedServer.nodes.find((n) => n.data.type === 'target')?.data.serverId, null);
  assert.equal(updatedServer.nodes.find((n) => n.data.type === 'subfinder')?.data.serverId, s2.id);
  assert.equal(updatedServer.nodes.find((n) => n.data.type === 'httpx')?.data.serverId, s2.id);
});

test('Weighted progress parser, indeterminate detection, and moving-average ETA', () => {
  // Nuclei -stats-json signal
  const nucSig = parseToolProgressSignal('nuclei', JSON.stringify({ percent: '45', requests: 450, total: 1000 }));
  assert.ok(nucSig);
  assert.equal(nucSig.ratio, 0.45);

  // Amass percentage signal
  const amassSig = parseToolProgressSignal('amass', '[amass] resolving dns records (72% completed)');
  assert.ok(amassSig);
  assert.equal(amassSig.ratio, 0.72);

  // Subfinder provider ratio
  const subSig = parseToolProgressSignal('subfinder', '[INF] Enumerating subdomains (2/4 providers queried)');
  assert.ok(subSig);
  assert.equal(subSig.ratio, 0.5);

  // Plain host line produces null (no fabricated progress)
  assert.equal(parseToolProgressSignal('subfinder', JSON.stringify({ host: 'api.example.com' })), null);

  // Weighted calculation distinguishes fast target (weight 1) vs heavy nuclei (weight 26)
  const makeNr = (id: string, type: string, status: NodeRunResult['status'], progress: number | null): NodeRunResult => ({
    nodeId: id,
    nodeType: type,
    nodeLabel: type,
    serverId: null,
    serverName: null,
    status,
    progress,
    commandPreview: null,
    startedAt: null,
    finishedAt: null,
    durationMs: null,
    itemCount: 0,
    droppedOutOfScope: 0,
    error: null,
    fixHint: null,
    items: [],
    logs: [],
  });

  const weighted = computeWeightedRunProgress({
    n1: makeNr('n1', 'target', 'done', 1),
    n2: makeNr('n2', 'nuclei', 'running', 0.5),
  });
  // (1*1 + 26*0.5) / (1 + 26) = 14 / 27 ~= 52%
  assert.equal(weighted.progress, 52);
  assert.equal(weighted.hasIndeterminateActiveNode, false);

  const indet = computeWeightedRunProgress({
    n1: makeNr('n1', 'target', 'done', 1),
    n2: makeNr('n2', 'dnsrecon', 'running', null),
  });
  assert.equal(indet.hasIndeterminateActiveNode, true);

  // ETA stays hidden until >= 3 samples and >= 1.5s span
  assert.equal(computeMovingAverageEta([{ tsMs: 0, progress: 10 }, { tsMs: 500, progress: 20 }], 20), null);

  // Once sufficient span and delta exist, computes sensible ETA
  const eta = computeMovingAverageEta(
    [
      { tsMs: 0, progress: 10 },
      { tsMs: 1000, progress: 20 },
      { tsMs: 2000, progress: 30 },
      { tsMs: 3000, progress: 40 },
    ],
    40,
  );
  // 10% per second -> 60% remaining = ~6s
  assert.equal(eta, 6);
});

test('Cron parser validates expressions, matches minutes, and computes next scheduled run', () => {
  assert.equal(validateScheduleExpression('manual').valid, true);
  assert.equal(validateScheduleExpression('0 2 * * *').valid, true);
  assert.equal(validateScheduleExpression('*/15 * * * *').valid, true);
  assert.equal(validateScheduleExpression('not a cron').valid, false);

  const parsed = parseCron('30 4 * * 1-5');
  assert.ok(parsed);
  // 2026-12-01 is a Tuesday (day 2)
  assert.equal(matchesCronMinute('30 4 * * 1-5', new Date(2026, 11, 1, 4, 30)), true);
  assert.equal(matchesCronMinute('30 4 * * 1-5', new Date(2026, 11, 1, 4, 31)), false);

  const next = getNextCronDate('0 2 * * *', new Date(2026, 11, 1, 1, 15));
  assert.ok(next);
  assert.equal(next.getHours(), 2);
  assert.equal(next.getMinutes(), 0);
});

test('Workflow display status derivation covers running, failed, scheduled, completed, and idle', () => {
  const baseWf: WorkflowGraph = {
    id: 'wf-status-test',
    name: 'Status test',
    description: '',
    nodes: [],
    edges: [],
    scope: { inScope: ['example.com'], outOfScope: [], notes: '', authorized: true, authorizedAt: '2026-11-29T00:00:00Z', authorizedBy: DEFAULT_USER_EMAIL },
    settings: {
      scopeIn: ['example.com'],
      scopeOut: [],
      defaultRate: 50,
      concurrencyPerServer: 3,
      nodeTimeoutMin: 30,
      runTimeoutMin: 240,
      schedule: 'manual',
      notifyOnNew: true,
      notifyChannels: [],
      authorizedAckAt: '2026-11-29T00:00:00Z',
      authorizedAckBy: DEFAULT_USER_EMAIL,
    },
    updatedAt: '2026-11-29T00:00:00Z',
  };

  assert.equal(deriveWorkflowStatus(baseWf, null), 'idle');
  assert.equal(
    deriveWorkflowStatus({ ...baseWf, settings: { ...baseWf.settings!, schedule: '0 2 * * *' } }, null),
    'scheduled',
  );
  const runStub = { status: 'running' } as RunRecord;
  assert.equal(deriveWorkflowStatus(baseWf, runStub), 'running');
  assert.equal(deriveWorkflowStatus(baseWf, { status: 'failed' } as RunRecord), 'failed');
  assert.equal(deriveWorkflowStatus(baseWf, { status: 'done' } as RunRecord), 'completed');
});

function createTestWorkspaceWithServer(suffix: string): { workspaceId: string; serverId: string } {
  const workspaceId = `ws-layer-${suffix}-${Date.now()}`;
  const srv = db.createServer(workspaceId, {
    name: `worker-${suffix}`,
    host: '10.20.0.10',
    port: 22,
    username: 'reconflow',
    authType: 'private_key',
    secret: `test-key-${suffix}`,
    tags: [],
    maxConcurrency: 3,
  });
  db.updateServerRuntime(workspaceId, srv.id, { status: 'online', onboarded: true });
  return { workspaceId, serverId: srv.id };
}

function bindToolNodes(wf: WorkflowGraph, serverId: string): WorkflowGraph {
  return {
    ...wf,
    nodes: wf.nodes.map((n) =>
      ['subfinder', 'amass', 'dnsrecon', 'theharvester', 'gau', 'httpx', 'nuclei'].includes(n.data.type)
        ? { ...n, data: { ...n.data, serverId } }
        : n,
    ),
  };
}

test('Detached SSH disconnect reconnects with backoff and finishes cleanly without losing items', async () => {
  const { workspaceId, serverId } = createTestWorkspaceWithServer('reconnect');
  const tpl = buildTemplates(serverId, serverId)[2]!; // Quick passive sweep
  const wf = db.createWorkflow(workspaceId, {
    name: 'Reconnect resilience test',
    targetLabel: 'resilient.example',
    templateId: tpl.id,
  });
  const boundWf = db.saveWorkflow(workspaceId, bindToolNodes(wf, serverId), {});
  const authorizedWf = db.updateWorkflowSettings(workspaceId, boundWf.id, {
    ...boundWf.settings!,
    scopeIn: ['*.resilient.example', 'resilient.example', '93.184.216.0/24'],
    scopeOut: ['admin.resilient.example'],
    authorizedAckAt: new Date().toISOString(),
    authorizedAckBy: DEFAULT_USER_EMAIL,
  })!;

  const run = await startWorkflowRun({
    workspaceId,
    userId: DEFAULT_USER_ID,
    userEmail: DEFAULT_USER_EMAIL,
    graph: authorizedWf,
    transport: new MockTransport({ fast: true, simulateDisconnectOnce: true }),
    fastReconnectBackoff: true,
    waitForCompletion: true,
  });

  assert.equal(run.status, 'done');
  assert.ok(run.mergedItems.length >= 5);
  // Confirm reconnect log was recorded
  const allLogs = Object.values(run.nodeResults).flatMap((n) => n.logs.map((l) => l.message));
  assert.ok(allLogs.some((m) => m.includes('Reattached to PID')));
  // Cleanup
  db.archiveWorkflow(workspaceId, wf.id, true);
});

function buildTargetSubfinderGraph(domain: string, serverId: string) {
  return {
    nodes: [
      {
        id: 'n1',
        type: 'reconNode' as const,
        position: { x: 80, y: 180 },
        data: {
          type: 'target',
          label: 'Target',
          serverId: null,
          config: { targets: domain, expandWildcards: true, deduplicate: true },
        },
      },
      {
        id: 'n2',
        type: 'reconNode' as const,
        position: { x: 400, y: 180 },
        data: {
          type: 'subfinder',
          label: 'subfinder',
          serverId,
          config: { sources: '', recursive: false, allSources: false, rateLimit: 50, timeoutSec: 120, providerConfigPath: '' },
        },
      },
    ],
    edges: [{ id: 'e1-2', source: 'n1', sourceHandle: 'out', target: 'n2', targetHandle: 'in' }],
  };
}

test('Startup recoverRunningRuns re-attaches to surviving detached PID and completes persisted run', async () => {
  clearMockDetachedJobs();
  const { workspaceId, serverId } = createTestWorkspaceWithServer('recover');
  // Blank new workflow must start empty (0 nodes, 0 edges)
  const blankCheck = db.createWorkflow(workspaceId, { name: 'Blank check', targetLabel: 'blank.example' });
  assert.equal(blankCheck.nodes.length, 0);
  assert.equal(blankCheck.edges.length, 0);
  db.archiveWorkflow(workspaceId, blankCheck.id, true);

  const starter = buildTargetSubfinderGraph('recover.example', serverId);
  const wf = db.createWorkflow(workspaceId, {
    name: 'Restart recovery test',
    targetLabel: 'recover.example',
    nodes: starter.nodes,
    edges: starter.edges,
  });
  const boundWf = db.saveWorkflow(workspaceId, bindToolNodes(wf, serverId), {});
  const authorizedWf = db.updateWorkflowSettings(workspaceId, boundWf.id, {
    ...boundWf.settings!,
    scopeIn: ['*.recover.example', 'recover.example'],
    scopeOut: ['admin.recover.example'],
    authorizedAckAt: new Date().toISOString(),
    authorizedAckBy: DEFAULT_USER_EMAIL,
  })!;

  const detachedPid = 55901;
  const runId = `run-recover-${Date.now()}`;
  const logPath = `/home/reconflow/runs/${runId}/n2.log`;
  const donePath = `/home/reconflow/runs/${runId}/n2.done`;
  registerMockDetachedJobForTest({
    pid: detachedPid,
    logPath,
    donePath,
    lines: [
      JSON.stringify({ host: 'api.recover.example', source: 'crtsh' }),
      JSON.stringify({ host: 'admin.recover.example', source: 'crtsh' }), // must be dropped by scope!
      JSON.stringify({ host: 'app.recover.example', source: 'otx' }),
    ],
  });

  const interruptedRun: RunRecord = {
    id: runId,
    workspaceId,
    workflowId: authorizedWf.id,
    workflowName: authorizedWf.name,
    status: 'running',
    trigger: 'manual',
    transportMode: 'mock',
    startedAt: new Date().toISOString(),
    finishedAt: null,
    durationMs: null,
    graphSnapshot: authorizedWf,
    settingsSnapshot: authorizedWf.settings,
    progress: 30,
    nodeResults: {
      n1: {
        nodeId: 'n1',
        nodeType: 'target',
        nodeLabel: 'Target',
        serverId: null,
        serverName: null,
        status: 'done',
        progress: 1,
        commandPreview: null,
        startedAt: new Date().toISOString(),
        finishedAt: new Date().toISOString(),
        durationMs: 10,
        itemCount: 1,
        droppedOutOfScope: 0,
        error: null,
        fixHint: null,
        items: [{ key: 'domain:recover.example', kind: 'domain', value: 'recover.example', source: 'Target', sources: ['Target'], firstSeen: '' }],
        logs: [],
      },
      n2: {
        nodeId: 'n2',
        nodeType: 'subfinder',
        nodeLabel: 'subfinder',
        serverId,
        serverName: 'worker-recover',
        status: 'running',
        progress: 0.4,
        remotePid: detachedPid,
        remoteLogPath: logPath,
        commandPreview: 'subfinder -d recover.example',
        startedAt: new Date().toISOString(),
        finishedAt: null,
        durationMs: null,
        itemCount: 0,
        droppedOutOfScope: 0,
        error: null,
        fixHint: null,
        items: [],
        logs: [],
      },
    },
    mergedItems: [],
    diff: null,
    totalDroppedOutOfScope: 0,
  };
  db.saveRun(interruptedRun);

  const recoveredCount = await recoverRunningRuns(new MockTransport({ fast: true }));
  assert.ok(recoveredCount >= 1);

  const after = db.getRun(workspaceId, runId)!;
  assert.equal(after.status, 'done');
  assert.equal(after.nodeResults.n2?.status, 'done');
  assert.ok(after.mergedItems.some((i) => i.value === 'api.recover.example'));
  assert.ok(!after.mergedItems.some((i) => i.value === 'admin.recover.example'));
  assert.equal(after.totalDroppedOutOfScope, 1);

  db.archiveWorkflow(workspaceId, wf.id, true);
});

test('3 concurrent workflows enforce distinct scopes, authorization guard blocks unauth, retry-from-failed recovers, and scheduler fires scheduled workflow', async () => {
  const { workspaceId, serverId } = createTestWorkspaceWithServer('concurrent');
  const domains = ['alpha.test', 'beta.test', 'gamma.test'];
  const createdIds: string[] = [];

  // 1. Unauthorized workflow must be blocked
  const unauthStarter = buildTargetSubfinderGraph('blocked.test', serverId);
  const unauthRaw = db.createWorkflow(workspaceId, {
    name: 'Unauth blocked test',
    targetLabel: 'blocked.test',
    nodes: unauthStarter.nodes,
    edges: unauthStarter.edges,
  });
  const unauth = db.saveWorkflow(workspaceId, bindToolNodes(unauthRaw, serverId), {});
  createdIds.push(unauth.id);
  await assert.rejects(
    () =>
      startWorkflowRun({
        workspaceId,
        userId: DEFAULT_USER_ID,
        userEmail: DEFAULT_USER_EMAIL,
        graph: unauth,
        transport: new MockTransport({ fast: true }),
        waitForCompletion: true,
      }),
    /Authorization acknowledgement is required/,
  );

  // 2. Run 3 workflows concurrently with distinct scopes
  const workflows: WorkflowGraph[] = domains.map((dom) => {
    const starter = buildTargetSubfinderGraph(dom, serverId);
    const wfRaw = db.createWorkflow(workspaceId, {
      name: `Concurrent ${dom}`,
      targetLabel: dom,
      nodes: starter.nodes,
      edges: starter.edges,
    });
    const wf = db.saveWorkflow(workspaceId, bindToolNodes(wfRaw, serverId), {});
    createdIds.push(wf.id);
    return db.updateWorkflowSettings(workspaceId, wf.id, {
      ...wf.settings!,
      scopeIn: [`*.${dom}`, dom],
      scopeOut: [`admin.${dom}`],
      authorizedAckAt: new Date().toISOString(),
      authorizedAckBy: DEFAULT_USER_EMAIL,
    })!;
  });

  const runs = await Promise.all(
    workflows.map((wf) =>
      startWorkflowRun({
        workspaceId,
        userId: DEFAULT_USER_ID,
        userEmail: DEFAULT_USER_EMAIL,
        graph: wf,
        transport: new MockTransport({ fast: true }),
        waitForCompletion: true,
      }),
    ),
  );

  for (let i = 0; i < runs.length; i++) {
    const r = runs[i]!;
    const dom = domains[i]!;
    assert.equal(r.status, 'done');
    assert.ok(r.mergedItems.some((item) => item.value.endsWith(dom)));
    assert.ok(!r.mergedItems.some((item) => item.value.includes(`admin.${dom}`)));
    assert.ok(r.totalDroppedOutOfScope >= 1);
  }

  // 3. Failed run + retry from failed node
  const failWf = workflows[0]!;
  const failedRun = await startWorkflowRun({
    workspaceId,
    userId: DEFAULT_USER_ID,
    userEmail: DEFAULT_USER_EMAIL,
    graph: failWf,
    transport: new MockTransport({ fast: true, failBinary: 'subfinder' }),
    waitForCompletion: true,
  });
  assert.equal(failedRun.status, 'failed');
  assert.equal(failedRun.failedNodeLabel, 'subfinder');

  const retried = await retryFromFailedNode({
    workspaceId,
    runId: failedRun.id,
    userId: DEFAULT_USER_ID,
    userEmail: DEFAULT_USER_EMAIL,
    transport: new MockTransport({ fast: true }),
    waitForCompletion: true,
  });
  assert.equal(retried.status, 'done');

  // 4. Persistent cron scheduler fires due workflow with trigger='schedule' and does not double-fire same minute
  const schedWf = db.updateWorkflowSettings(workspaceId, workflows[1]!.id, {
    ...workflows[1]!.settings!,
    schedule: '15 3 * * *',
  })!;
  const dueTime = new Date(2026, 11, 2, 3, 15, 5);
  const firstFire = await tickScheduler(dueTime, {
    transport: new MockTransport({ fast: true }),
    waitForCompletion: true,
  });
  assert.ok(firstFire.length >= 1);
  const triggeredRun = db.getRun(workspaceId, firstFire[0]!);
  assert.equal(triggeredRun?.trigger, 'schedule');
  assert.equal(triggeredRun?.workflowId, schedWf.id);

  // Same minute should not double-trigger
  const secondFire = await tickScheduler(dueTime, {
    transport: new MockTransport({ fast: true }),
    waitForCompletion: true,
  });
  assert.equal(secondFire.length, 0);

  // Workspace snapshot aggregates cleanly
  const snap = buildWorkspaceSnapshot(workspaceId);
  assert.ok(snap.summary.completed24h >= 4);
  assert.ok(snap.workflows.length >= 3);

  // Archive test workflows so test DB stays clean
  for (const id of createdIds) {
    db.archiveWorkflow(workspaceId, id, true);
  }
});

test('skipNextScheduledAt skips one scheduled run and advances nextScheduledAt, and deleteWorkflow permanently removes workflow data', async () => {
  const { workspaceId, serverId } = createTestWorkspaceWithServer('skip-del');
  const dom = `skip-del-${Date.now()}.example`;
  const starter = buildTargetSubfinderGraph(dom, serverId);

  const created = db.createWorkflow(workspaceId, {
    name: 'Skip & Delete Test',
    targetLabel: dom,
    nodes: starter.nodes,
    edges: starter.edges,
  });
  const bound = db.saveWorkflow(workspaceId, bindToolNodes(created, serverId), {});

  const due1 = new Date(Date.UTC(2026, 11, 5, 4, 0, 0));
  const due2 = new Date(Date.UTC(2026, 11, 5, 5, 0, 0));
  const beforeDue1 = new Date(Date.UTC(2026, 11, 5, 3, 30, 0));

  // Verify getEffectiveNextCronDate advances past the skipped slot
  const effectiveNext = getEffectiveNextCronDate('0 * * * *', beforeDue1, due1.toISOString());
  assert.equal(effectiveNext?.toISOString(), due2.toISOString());

  // Configure hourly schedule with skipNextScheduledAt pointing to due1
  db.updateWorkflowSettings(workspaceId, bound.id, {
    ...bound.settings!,
    schedule: '0 * * * *',
    skipNextScheduledAt: due1.toISOString(),
    scopeIn: [`*.${dom}`, dom],
    scopeOut: [],
    authorizedAckAt: new Date().toISOString(),
    authorizedAckBy: DEFAULT_USER_EMAIL,
  });

  // Tick at due1 -> must skip firing and clear skipNextScheduledAt
  const firedAtDue1 = await tickScheduler(due1, {
    transport: new MockTransport({ fast: true }),
    waitForCompletion: true,
  });
  assert.equal(firedAtDue1.length, 0);
  const afterSkip = db.getWorkflow(workspaceId, bound.id)!;
  assert.equal(afterSkip.settings?.skipNextScheduledAt, null);

  // Tick at due2 -> must fire normally now
  const firedAtDue2 = await tickScheduler(due2, {
    transport: new MockTransport({ fast: true }),
    waitForCompletion: true,
  });
  assert.equal(firedAtDue2.length, 1);

  // Force stop on a persisted running run marks it stopped cleanly
  const orphanRunId = `run-orphan-${Date.now()}`;
  const orphanRun: RunRecord = {
    id: orphanRunId,
    workspaceId,
    workflowId: bound.id,
    workflowName: bound.name,
    status: 'running',
    trigger: 'manual',
    transportMode: 'mock',
    startedAt: new Date().toISOString(),
    finishedAt: null,
    durationMs: null,
    graphSnapshot: afterSkip,
    nodeResults: {
      n2: {
        nodeId: 'n2',
        nodeType: 'subfinder',
        nodeLabel: 'subfinder',
        serverId,
        serverName: 'Test Mock Runner',
        status: 'running',
        commandPreview: 'subfinder -d ' + dom,
        startedAt: new Date().toISOString(),
        finishedAt: null,
        durationMs: null,
        itemCount: 0,
        droppedOutOfScope: 0,
        error: null,
        fixHint: null,
        items: [],
        logs: [],
      },
    },
    mergedItems: [],
    diff: null,
    totalDroppedOutOfScope: 0,
  };
  db.saveRun(orphanRun);
  const stoppedOk = stopRun(orphanRunId, { force: true, workspaceId });
  assert.equal(stoppedOk, true);
  assert.equal(db.getRun(workspaceId, orphanRunId)?.status, 'stopped');

  // Permanent delete removes workflow and its runs completely
  const deleted = db.deleteWorkflow(workspaceId, bound.id);
  assert.equal(deleted, true);
  assert.equal(db.getWorkflow(workspaceId, bound.id), null);
  assert.equal(db.getRun(workspaceId, orphanRunId), null);
});

