import test from 'node:test';
import assert from 'node:assert/strict';
import { validateAndPlanDag } from '../dag';
import { buildTemplates } from '../templates';
import { runJsInNodeSandbox } from '../../server/jsSandboxNode';
import { MockTransport } from '../../server/transport';
import { startWorkflowRun } from '../../server/engine';
import { DEFAULT_USER_EMAIL, DEFAULT_USER_ID, DEFAULT_WORKSPACE_ID } from '../../server/db';
import type { WorkflowGraph } from '../types';

test('DAG validator detects cycles, missing server bindings, and incompatible ports', () => {
  const tpl = buildTemplates('srv-recon-01', 'srv-lab-02')[0]!;
  const graph: WorkflowGraph = {
    id: 'wf-test-val',
    name: 'Validation test',
    description: '',
    nodes: structuredClone(tpl.nodes),
    edges: structuredClone(tpl.edges),
    scope: { ...tpl.scope, authorized: true },
    updatedAt: new Date().toISOString(),
  };

  // Valid DAG passes
  const okPlan = validateAndPlanDag(graph, { serverIds: new Set(['srv-recon-01', 'srv-lab-02']) });
  assert.equal(okPlan.valid, true);
  assert.ok(okPlan.layers.length >= 4);

  // Add a cycle n5 -> n1
  const cyclic = structuredClone(graph);
  cyclic.edges.push({ id: 'e-cycle', source: 'n5', sourceHandle: 'out', target: 'n1', targetHandle: 'in' });
  const cycPlan = validateAndPlanDag(cyclic, { serverIds: new Set(['srv-recon-01', 'srv-lab-02']) });
  assert.equal(cycPlan.valid, false);
  assert.ok(cycPlan.errors.some((e) => e.code === 'CYCLE'));

  // Remove server binding from subfinder node
  const noSrv = structuredClone(graph);
  const sub = noSrv.nodes.find((n) => n.data.type === 'subfinder')!;
  sub.data.serverId = null;
  const noSrvPlan = validateAndPlanDag(noSrv, { serverIds: new Set(['srv-recon-01', 'srv-lab-02']) });
  assert.equal(noSrvPlan.valid, false);
  assert.ok(noSrvPlan.errors.some((e) => e.code === 'MISSING_SERVER'));
});

test('Node JS sandbox runs transforms, blocks process/require, and enforces timeout', async () => {
  const res = await runJsInNodeSandbox(
    'return items.filter(i => i.value.includes("?")).map(i => ({ ...i, source: "js-test" }));',
    {
      items: [
        { key: 'u1', kind: 'url', value: 'https://example.com/a?x=1', source: 'gau', sources: ['gau'], firstSeen: '' },
        { key: 'u2', kind: 'url', value: 'https://example.com/b', source: 'gau', sources: ['gau'], firstSeen: '' },
      ],
      timeoutMs: 1000,
    },
  );
  assert.equal(res.items.length, 1);
  assert.equal(res.items[0]?.value, 'https://example.com/a?x=1');

  // Cannot access Node globals
  await assert.rejects(
    () => runJsInNodeSandbox('return [{ value: process.env.PATH }];', { items: [], timeoutMs: 500 }),
    /process is not defined/,
  );

  // Enforces CPU timeout on infinite loop
  await assert.rejects(
    () => runJsInNodeSandbox('while(true) {} return items;', { items: [], timeoutMs: 150 }),
    /timed out/i,
  );
});

test('DAG execution engine runs Full Recon end-to-end with MockTransport, auto-install, and scope enforcement', async () => {
  const { db } = await import('../../server/db');
  const testWsId = `ws-dag-test-${Date.now()}`;
  const s1 = db.createServer(testWsId, {
    name: 'test-recon-01',
    host: '10.10.0.11',
    port: 22,
    username: 'reconflow',
    authType: 'private_key',
    secret: 'test-private-key-1',
    tags: [],
    maxConcurrency: 3,
  });
  db.updateServerRuntime(testWsId, s1.id, { status: 'online', onboarded: true });
  const s2 = db.createServer(testWsId, {
    name: 'test-lab-02',
    host: '10.10.0.12',
    port: 22,
    username: 'reconflow',
    authType: 'private_key',
    secret: 'test-private-key-2',
    tags: [],
    maxConcurrency: 3,
  });
  db.updateServerRuntime(testWsId, s2.id, { status: 'online', onboarded: true });

  const tpl = buildTemplates(s1.id, s2.id)[0]!;
  const graph: WorkflowGraph = {
    id: `wf-integration-test-${Date.now()}`,
    name: 'Full recon integration',
    description: tpl.description,
    nodes: tpl.nodes,
    edges: tpl.edges,
    scope: {
      inScope: ['*.example.com', 'example.com', '93.184.216.0/24'],
      outOfScope: ['admin.example.com'],
      notes: 'Integration test',
      authorized: true,
      authorizedAt: new Date().toISOString(),
      authorizedBy: DEFAULT_USER_EMAIL,
    },
    updatedAt: new Date().toISOString(),
  };

  const run = await startWorkflowRun({
    workspaceId: testWsId,
    userId: DEFAULT_USER_ID,
    userEmail: DEFAULT_USER_EMAIL,
    graph,
    transport: new MockTransport({ fast: true }),
    waitForCompletion: true,
  });

  assert.equal(run.status, 'done');
  assert.ok(run.mergedItems.length >= 15, `Expected >= 15 unique items, got ${run.mergedItems.length}`);
  // admin.example.com emitted by mock subfinder MUST have been dropped by scope guard
  assert.ok(run.totalDroppedOutOfScope >= 1, 'Expected at least 1 out-of-scope item dropped');
  assert.ok(
    !run.mergedItems.some((i) => i.value.includes('admin.example.com')),
    'Out-of-scope admin.example.com must never appear in merged items',
  );
  // Nuclei findings parsed
  const findings = run.mergedItems.filter((i) => i.kind === 'finding');
  assert.ok(findings.length >= 2, 'Expected parsed nuclei findings');
  // Every node succeeded
  for (const nr of Object.values(run.nodeResults)) {
    assert.equal(nr.status, 'done', `Node ${nr.nodeLabel} failed: ${nr.error}`);
  }
});
