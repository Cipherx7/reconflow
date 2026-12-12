import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import test from 'node:test';
import { ALL_NODE_MANIFESTS } from '../../../packages/nodes/registry';
import { effectiveRisk, summarizeWorkflowRisk } from '../../../packages/nodes/risk';
import {
  computeWebhookHmac,
  formatSafeChatReply,
  isTelegramChatAllowed,
  parseTelegramCommand,
  parseWhatsAppCloudWebhook,
  verifyMetaHubSignature,
  verifyWebhookRequest,
} from '../../../packages/nodes/triggerSecurity';
import { ReconDatabase } from '../../server/db';
import { buildPerNodeIssuesMap, validateAndPlanDag } from '../dag';
import { checkEdgeCompatibility, getNodeManifest } from '../nodes';
import { RunsQueryInputSchema } from '../runsQuery';
import type { RunRecord, ServerSummary, WorkflowGraph, WorkflowNodeInstance } from '../types';

function makeNode(
  id: string,
  type: string,
  label: string,
  config: Record<string, unknown> = {},
  serverId: string | null = null,
): WorkflowNodeInstance {
  return {
    id,
    type: 'reconNode',
    position: { x: 0, y: 0 },
    data: { type, label, serverId, config },
  };
}

function makeBaseWorkflow(overrides?: Partial<WorkflowGraph>): WorkflowGraph {
  const now = new Date().toISOString();
  return {
    id: 'wf-test-1',
    name: 'Test Workflow',
    description: 'Unit test workflow',
    scope: {
      inScope: ['*.example.com', 'example.com'],
      outOfScope: [],
      notes: '',
      authorized: true,
      authorizedAt: now,
      authorizedBy: 'tester',
    },
    nodes: [],
    edges: [],
    settings: {
      scopeIn: ['*.example.com', 'example.com'],
      scopeOut: [],
      defaultRate: 25,
      concurrencyPerServer: 3,
      nodeTimeoutMin: 15,
      runTimeoutMin: 120,
      schedule: 'manual',
      notifyOnNew: false,
      notifyChannels: [],
      authorizedAckAt: now,
      authorizedAckBy: 'tester',
      passiveOnly: false,
    },
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

test('effectiveRisk returns none for all 12 local/utility/input/output nodes and all 5 triggers', () => {
  const expectedNone = [
    'target',
    'scope_guard',
    'filter',
    'merge',
    'sort_limit',
    'export',
    'save_workspace',
    'javascript',
    'webhook',
    'uro',
    'gf',
    'unfurl',
    'trigger_manual',
    'trigger_schedule',
    'trigger_webhook',
    'trigger_telegram',
    'trigger_whatsapp',
  ];

  assert.equal(ALL_NODE_MANIFESTS.length, 48, 'Expected 43 recon manifests + 5 trigger manifests = 48');

  for (const id of expectedNone) {
    const manifest = getNodeManifest(id);
    assert.ok(manifest, `Manifest ${id} must exist`);
    const eff = effectiveRisk(manifest, {});
    assert.equal(eff.level, 'none', `Manifest ${id} must have effective risk "none", got "${eff.level}"`);
    assert.equal(eff.dangerOverride, false);
  }
});

test('effectiveRisk updates dynamically when risk-raising options are toggled', () => {
  const subfinder = getNodeManifest('subfinder')!;
  assert.equal(effectiveRisk(subfinder, {}).level, 'passive');
  assert.equal(effectiveRisk(subfinder, { activeResolve: true }).level, 'active');

  const harvester = getNodeManifest('theharvester')!;
  assert.equal(effectiveRisk(harvester, {}).level, 'passive');
  assert.equal(effectiveRisk(harvester, { dnsBrute: true }).level, 'active');
  assert.equal(effectiveRisk(harvester, { dnsLookup: true }).level, 'active');

  const amass = getNodeManifest('amass')!;
  assert.equal(effectiveRisk(amass, { mode: 'passive' }).level, 'passive');
  assert.equal(effectiveRisk(amass, { mode: 'active' }).level, 'active');

  const bbot = getNodeManifest('bbot')!;
  assert.equal(effectiveRisk(bbot, { requirePassive: true }).level, 'passive');
  assert.equal(effectiveRisk(bbot, { requirePassive: false }).level, 'active');

  const nuclei = getNodeManifest('nuclei')!;
  const nucleiSafe = effectiveRisk(nuclei, { safeMode: true });
  assert.equal(nucleiSafe.level, 'active');
  assert.equal(nucleiSafe.dangerOverride, false);
  const nucleiUnsafe = effectiveRisk(nuclei, { safeMode: false });
  assert.equal(nucleiUnsafe.level, 'active');
  assert.equal(nucleiUnsafe.dangerOverride, true);

  assert.equal(effectiveRisk(getNodeManifest('cloud_enum')!, {}).level, 'third-party');
  assert.equal(effectiveRisk(getNodeManifest('s3scanner')!, {}).level, 'third-party');
});

test('summarizeWorkflowRisk reports passive-only vs active node count accurately', () => {
  const nodes: Array<{ id: string; data: { type: string; label: string; config: Record<string, unknown> } }> = [
    { id: 'n1', data: { type: 'trigger_manual', label: 'Manual', config: {} } },
    { id: 'n2', data: { type: 'target', label: 'Target', config: { targets: 'example.com' } } },
    { id: 'n3', data: { type: 'subfinder', label: 'subfinder', config: { activeResolve: false } } },
  ];
  const passiveSummary = summarizeWorkflowRisk(nodes, getNodeManifest);
  assert.equal(passiveSummary.isFullyPassive, true);
  assert.equal(passiveSummary.activeNodes.length, 0);

  nodes[2] = { id: 'n3', data: { type: 'subfinder', label: 'subfinder', config: { activeResolve: true } } };
  const activeSummary = summarizeWorkflowRisk(nodes, getNodeManifest);
  assert.equal(activeSummary.isFullyPassive, false);
  assert.equal(activeSummary.activeNodes.length, 1);
  assert.equal(activeSummary.activeNodes[0]?.id, 'n3');
});

test('webhook verification enforces HMAC-SHA256, replay nonces, timestamp window, body cap, and rate limit', () => {
  const secret = 'test_webhook_secret_1234567890abcdef';
  const rawBody = JSON.stringify({ targets: ['api.example.com', 'evil.com;rm -rf /'] });
  const nowMs = 1_700_000_000_000;
  const ts = String(Math.floor(nowMs / 1000));
  const sig = `sha256=${computeWebhookHmac(secret, ts, rawBody)}`;
  const seenNonces = new Map<string, number>();
  const rateBucket: number[] = [];

  const okRes = verifyWebhookRequest({
    rawBody,
    headers: {
      'x-reconflow-timestamp': ts,
      'x-reconflow-nonce': 'nonce-00000001',
      'x-reconflow-signature': sig,
    },
    secret,
    authMode: 'hmac_sha256',
    maxBodyBytes: 4096,
    replayWindowSec: 300,
    seenNonces,
    rateBucket,
    rateLimitPerMin: 2,
    nowMs,
  });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.statusCode, 200);
  assert.deepEqual(okRes.targets, ['api.example.com']);

  const replayRes = verifyWebhookRequest({
    rawBody,
    headers: {
      'x-reconflow-timestamp': ts,
      'x-reconflow-nonce': 'nonce-00000001',
      'x-reconflow-signature': sig,
    },
    secret,
    authMode: 'hmac_sha256',
    maxBodyBytes: 4096,
    replayWindowSec: 300,
    seenNonces,
    rateBucket,
    rateLimitPerMin: 2,
    nowMs,
  });
  assert.equal(replayRes.ok, false);
  assert.equal(replayRes.statusCode, 409);

  const badSigRes = verifyWebhookRequest({
    rawBody,
    headers: {
      'x-reconflow-timestamp': ts,
      'x-reconflow-nonce': 'nonce-00000002',
      'x-reconflow-signature': `sha256=${'0'.repeat(64)}`,
    },
    secret,
    authMode: 'hmac_sha256',
    maxBodyBytes: 4096,
    replayWindowSec: 300,
    seenNonces,
    rateBucket,
    rateLimitPerMin: 2,
    nowMs,
  });
  assert.equal(badSigRes.ok, false);
  assert.equal(badSigRes.statusCode, 401);

  const missingSigRes = verifyWebhookRequest({
    rawBody,
    headers: {
      'x-reconflow-timestamp': ts,
      'x-reconflow-nonce': 'nonce-00000003',
    },
    secret,
    authMode: 'hmac_sha256',
    maxBodyBytes: 4096,
    replayWindowSec: 300,
    seenNonces,
    rateBucket,
    rateLimitPerMin: 2,
    nowMs,
  });
  assert.equal(missingSigRes.ok, false);
  assert.equal(missingSigRes.statusCode, 401);

  const oldTs = String(Math.floor(nowMs / 1000) - 600);
  const oldRes = verifyWebhookRequest({
    rawBody,
    headers: {
      'x-reconflow-timestamp': oldTs,
      'x-reconflow-nonce': 'nonce-00000004',
      'x-reconflow-signature': `sha256=${computeWebhookHmac(secret, oldTs, rawBody)}`,
    },
    secret,
    authMode: 'hmac_sha256',
    maxBodyBytes: 4096,
    replayWindowSec: 300,
    seenNonces,
    rateBucket,
    rateLimitPerMin: 2,
    nowMs,
  });
  assert.equal(oldRes.ok, false);
  assert.equal(oldRes.statusCode, 401);

  const bigRes = verifyWebhookRequest({
    rawBody: JSON.stringify({ targets: ['a'.repeat(5000)] }),
    headers: {
      'x-reconflow-timestamp': ts,
      'x-reconflow-nonce': 'nonce-00000005',
      'x-reconflow-signature': sig,
    },
    secret,
    authMode: 'hmac_sha256',
    maxBodyBytes: 128,
    replayWindowSec: 300,
    seenNonces,
    rateBucket,
    rateLimitPerMin: 2,
    nowMs,
  });
  assert.equal(bigRes.ok, false);
  assert.equal(bigRes.statusCode, 413);

  const secretOk = verifyWebhookRequest({
    rawBody,
    headers: {
      'x-reconflow-timestamp': ts,
      'x-reconflow-nonce': 'nonce-00000006',
      'x-reconflow-secret': secret,
    },
    secret,
    authMode: 'secret_header',
    maxBodyBytes: 4096,
    replayWindowSec: 300,
    seenNonces,
    rateBucket,
    rateLimitPerMin: 2,
    nowMs,
  });
  assert.equal(secretOk.ok, true);

  const rateLimited = verifyWebhookRequest({
    rawBody,
    headers: {
      'x-reconflow-timestamp': ts,
      'x-reconflow-nonce': 'nonce-00000007',
      'x-reconflow-secret': secret,
    },
    secret,
    authMode: 'secret_header',
    maxBodyBytes: 4096,
    replayWindowSec: 300,
    seenNonces,
    rateBucket,
    rateLimitPerMin: 2,
    nowMs,
  });
  assert.equal(rateLimited.ok, false);
  assert.equal(rateLimited.statusCode, 429);
});

test('Telegram & WhatsApp parsers enforce allowlists, strict /recon syntax, and safe replies', () => {
  assert.equal(isTelegramChatAllowed('123456', ''), false, 'Empty allowlist must reject');
  assert.equal(isTelegramChatAllowed('999999', '123456, 789012'), false);
  assert.equal(isTelegramChatAllowed('789012', '123456, 789012'), true);

  const okCmd = parseTelegramCommand('/recon app.example.com api.example.com');
  assert.equal(okCmd.ok, true);
  assert.deepEqual(okCmd.targets, ['app.example.com', 'api.example.com']);

  const badInject = parseTelegramCommand('/recon example.com;id');
  assert.equal(badInject.ok, false);

  const badChat = parseTelegramCommand('please scan example.com');
  assert.equal(badChat.ok, false);

  const waBody = JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [
      {
        changes: [
          {
            value: {
              messages: [{ from: '14155550199', text: { body: '/recon sub.example.com' } }],
            },
          },
        ],
      },
    ],
  });
  const appSecret = 'meta_app_secret_xyz';
  const goodMetaSig = `sha256=${createHmac('sha256', appSecret).update(waBody).digest('hex')}`;
  assert.equal(verifyMetaHubSignature(waBody, goodMetaSig, appSecret), true);
  assert.equal(verifyMetaHubSignature(waBody, `sha256=${'f'.repeat(64)}`, appSecret), false);

  const waBlocked = parseWhatsAppCloudWebhook(JSON.parse(waBody), '+14155550000');
  assert.equal(waBlocked.ok, false);

  const waAllowed = parseWhatsAppCloudWebhook(JSON.parse(waBody), '+14155550199');
  assert.equal(waAllowed.ok, true);
  assert.deepEqual(waAllowed.targets, ['sub.example.com']);

  const reply = formatSafeChatReply({
    phase: 'done',
    workflowName: 'Nightly Recon',
    runId: 'run-1234',
    itemCount: 42,
    newCount: 3,
  });
  assert.match(reply, /Done: 42 items, 3 new/);
  assert.ok(!reply.includes('secret'), 'Safe reply must never contain secrets');
});

test('trigger edges connect only to Target nodes', () => {
  const ok = checkEdgeCompatibility('trigger', 'trigger', {
    sourceNodeType: 'trigger_manual',
    targetNodeType: 'target',
  });
  assert.equal(ok.compatible, true);

  const bad = checkEdgeCompatibility('trigger', 'domains', {
    sourceNodeType: 'trigger_manual',
    targetNodeType: 'subfinder',
  });
  assert.equal(bad.compatible, false);
});

test('validateAndPlanDag groups 7 missing-server tools into 1 group, skips local/built-in HTTP nodes, and clears once per-node serverId is assigned', () => {
  const wf = makeBaseWorkflow({
    nodes: [
      makeNode('trig', 'trigger_manual', 'Manual'),
      makeNode('t1', 'target', 'Target', { targets: 'example.com', targetSource: 'fixed' }),
      makeNode('s1', 'subfinder', 'subfinder'),
      makeNode('s2', 'amass', 'amass'),
      makeNode('s3', 'assetfinder', 'assetfinder'),
      makeNode('s4', 'dnsx', 'dnsx'),
      makeNode('s5', 'httpx', 'httpx'),
      makeNode('s6', 'gau', 'gau'),
      makeNode('s7', 'katana', 'katana'),
      makeNode('c1', 'crtsh', 'crt.sh'),
      makeNode('m1', 'merge', 'Merge'),
      makeNode('f1', 'filter', 'Filter'),
      makeNode('e1', 'export', 'Export'),
    ],
    edges: [
      { id: 'e0', source: 'trig', target: 't1' },
      { id: 'e1', source: 't1', target: 's1' },
      { id: 'e2', source: 't1', target: 's2' },
      { id: 'e3', source: 't1', target: 's3' },
      { id: 'e4', source: 't1', target: 's4' },
      { id: 'e5', source: 't1', target: 's5' },
      { id: 'e6', source: 't1', target: 's6' },
      { id: 'e7', source: 't1', target: 's7' },
      { id: 'e8', source: 't1', target: 'c1' },
      { id: 'e9', source: 's1', target: 'm1' },
      { id: 'e10', source: 's2', target: 'm1' },
      { id: 'e11', source: 's3', target: 'm1' },
      { id: 'e12', source: 's4', target: 'm1' },
      { id: 'e13', source: 's5', target: 'm1' },
      { id: 'e14', source: 's6', target: 'm1' },
      { id: 'e15', source: 's7', target: 'm1' },
      { id: 'e16', source: 'c1', target: 'm1' },
      { id: 'e17', source: 'm1', target: 'f1' },
      { id: 'e18', source: 'f1', target: 'e1' },
    ],
  });

  const now = new Date().toISOString();
  const srv: ServerSummary = {
    id: 'srv-1',
    name: 'recon-vps-1',
    status: 'online',
    tools: {
      subfinder: { installed: true, version: '2.6.0', checkedAt: now },
      amass: { installed: true, version: '4.2.0', checkedAt: now },
      assetfinder: { installed: true, version: '0.1.1', checkedAt: now },
      dnsx: { installed: true, version: '1.2.1', checkedAt: now },
      httpx: { installed: true, version: '1.6.0', checkedAt: now },
      gau: { installed: true, version: '2.2.3', checkedAt: now },
      katana: { installed: true, version: '1.1.0', checkedAt: now },
    },
  };

  const withoutSrv = validateAndPlanDag(wf, { servers: [srv] });
  const noSrvGroups = withoutSrv.issueGroups.filter((g) => g.cause === 'no_server');
  assert.equal(noSrvGroups.length, 1);
  assert.equal(noSrvGroups[0]?.nodeIds.length, 7);
  assert.equal(noSrvGroups[0]?.fixAction?.type, 'assign_server_bulk');
  assert.match(noSrvGroups[0]!.title, /7 nodes have no server assigned/);
  assert.ok(!noSrvGroups[0]!.nodeIds.includes('c1'));
  assert.ok(!noSrvGroups[0]!.nodeIds.includes('trig'));
  assert.ok(!noSrvGroups[0]!.nodeIds.includes('t1'));
  assert.ok(!noSrvGroups[0]!.nodeIds.includes('m1'));

  const assignedWf: WorkflowGraph = {
    ...wf,
    nodes: wf.nodes.map((n) =>
      noSrvGroups[0]!.nodeIds.includes(n.id) ? { ...n, data: { ...n.data, serverId: srv.id } } : n,
    ),
  };
  const withAssignedSrv = validateAndPlanDag(assignedWf, { servers: [srv] });
  assert.equal(withAssignedSrv.issueGroups.filter((g) => g.cause === 'no_server').length, 0);
  assert.equal(withAssignedSrv.valid, true);

  // Also verify workflow-level defaultServerId in Workflow Settings resolves unassigned CLI nodes
  const withDefaultSrvWf: WorkflowGraph = {
    ...wf,
    settings: { ...wf.settings!, defaultServerId: srv.id },
  };
  const withDefaultSrv = validateAndPlanDag(withDefaultSrvWf, { servers: [srv] });
  assert.equal(withDefaultSrv.issueGroups.filter((g) => g.cause === 'no_server').length, 0);
  assert.equal(withDefaultSrv.valid, true);

  // Verify buildPerNodeIssuesMap attaches ONLY each individual node's own error (never workflow-wide "7 nodes..." count)
  const perNodeMap = buildPerNodeIssuesMap(withoutSrv);
  const subIssue = perNodeMap.get('s1');
  assert.ok(subIssue, 'Unassigned CLI node should have a per-node issue');
  assert.equal(subIssue.severity, 'blocking');
  assert.equal(subIssue.errors.length, 1);
  assert.match(subIssue.errors[0]!, /subfinder/i);
  assert.doesNotMatch(subIssue.tooltip, /7 nodes/i, 'Node tooltip must NOT include workflow-wide grouped node count');
  assert.equal(perNodeMap.has('t1'), false, 'Healthy Target node must not have an error indicator');
  assert.equal(perNodeMap.has('c1'), false, 'Built-in HTTP crt.sh node must not have an error indicator');
  assert.equal(perNodeMap.has('trig'), false, 'Manual trigger node must not have an error indicator');
});

test('validateAndPlanDag blocks empty scope with trigger targets and unconfirmed unsafe Nuclei', () => {
  const wf = makeBaseWorkflow({
    scope: {
      inScope: [],
      outOfScope: [],
      notes: '',
      authorized: true,
      authorizedAt: new Date().toISOString(),
      authorizedBy: 'tester',
    },
    nodes: [
      makeNode('trig', 'trigger_webhook', 'Webhook'),
      makeNode('t1', 'target', 'Target', { targets: '', targetSource: 'trigger' }),
      makeNode('nuc', 'nuclei', 'nuclei', { safeMode: false, confirmUnsafeNuclei: false }, 'srv-1'),
    ],
    edges: [
      { id: 'e1', source: 'trig', target: 't1' },
      { id: 'e2', source: 't1', target: 'nuc' },
    ],
  });

  const res = validateAndPlanDag(wf, { serverIds: new Set(['srv-1']) });
  assert.equal(res.valid, false);
  assert.ok(res.issueGroups.some((g) => g.cause === 'empty_scope_trigger' && g.severity === 'blocking'));
  assert.ok(res.issueGroups.some((g) => g.cause === 'risky_option_confirm' && g.severity === 'blocking'));
});

test('ReconDatabase.queryRuns strictly enforces workflowId lock and workspace isolation', () => {
  const db = new ReconDatabase(':memory:');
  const now = new Date().toISOString();

  const mkRun = (id: string, workspaceId: string, wfId: string, wfName: string): RunRecord => ({
    id,
    workspaceId,
    workflowId: wfId,
    workflowName: wfName,
    startedAt: now,
    finishedAt: now,
    durationMs: 100,
    graphSnapshot: makeBaseWorkflow({ id: wfId, name: wfName }),
    status: 'done',
    transportMode: 'mock',
    trigger: 'webhook',
    triggerSourceId: 'wh••••01',
    nodeResults: {},
    mergedItems: [],
    diff: null,
    totalDroppedOutOfScope: 0,
    progress: 100,
  });

  db.saveRun(mkRun('run-a1', 'ws-a', 'wf-a1', 'Workflow A1'));
  db.saveRun(mkRun('run-a2', 'ws-a', 'wf-a2', 'Workflow A2'));
  db.saveRun(mkRun('run-b1', 'ws-b', 'wf-a1', 'Workflow B-SameId'));

  const q = RunsQueryInputSchema.parse({ workflowId: 'wf-a1' });
  const locked = db.queryRuns('ws-a', q);
  assert.equal(locked.total, 1);
  assert.equal(locked.runs[0]?.id, 'run-a1');
  assert.equal(locked.runs[0]?.trigger, 'webhook');
  assert.equal(locked.runs[0]?.triggerSourceId, 'wh••••01');

  const otherWs = db.queryRuns('ws-b', q);
  assert.equal(otherWs.total, 1);
  assert.equal(otherWs.runs[0]?.id, 'run-b1');
});
