import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import {
  ItemEnvelopeSchema,
  TOOL_FIXED_JSON_DOCS,
  hashJsCode,
  parseAndPreviewWorkflowImport,
  toItemEnvelope,
  validateJsOutput,
} from '../envelope';
import { validateAndPlanDag } from '../dag';
import {
  subfinderNode,
  amassNode,
  dnsreconNode,
  theHarvesterNode,
  gauNode,
} from '../nodes/reconNodes';
import { nucleiNode } from '../nodes/scanNodes';
import { httpxNode } from '../nodes/transformNodes';
import {
  buildRecoveryLink,
  decryptSecretsFromCloud,
  deriveAuthVerifier,
  encryptSecretsForCloud,
  generateRecoveryKey,
  generateWorkspaceId,
  parseRecoveryHash,
} from '../../client/cryptoVault';
import { ReconDatabase, RevisionConflictError } from '../../server/db';
import { runJsInNodeSandbox } from '../../server/jsSandboxNode';
import type { ReconItem, WorkflowGraph } from '../types';

async function* linesOf(lines: string[]): AsyncIterable<string> {
  for (const line of lines) yield line;
}

async function collectWithMalformed(
  parser: NonNullable<typeof subfinderNode.parseOutput>,
  lines: string[],
  sourceNode: string,
): Promise<{ items: ReconItem[]; malformed: number }> {
  let malformed = 0;
  const items: ReconItem[] = [];
  for await (const item of parser(linesOf(lines), sourceNode, {
    onMalformedLine: () => {
      malformed += 1;
    },
  })) {
    items.push(item);
  }
  return { items, malformed };
}

test('All 7 tool parsers emit Zod-valid canonical JSON envelopes and count malformed lines without throwing', async () => {
  const cases: Array<{
    tool: string;
    parser: NonNullable<typeof subfinderNode.parseOutput>;
    lines: string[];
    minItems: number;
    minMalformed: number;
  }> = [
    {
      tool: 'subfinder',
      parser: subfinderNode.parseOutput!,
      lines: [
        JSON.stringify({ host: 'api.target.test', source: 'crtsh' }),
        'not-a-valid-host !!!',
        '{broken json',
      ],
      minItems: 1,
      minMalformed: 2,
    },
    {
      tool: 'amass',
      parser: amassNode.parseOutput!,
      lines: [
        'api.target.test (FQDN) --> a_record --> 93.184.216.34 (IPAddress)',
        '*** completely malformed noise line ***',
      ],
      minItems: 1,
      minMalformed: 1,
    },
    {
      tool: 'dnsrecon',
      parser: dnsreconNode.parseOutput!,
      lines: [
        JSON.stringify([
          { type: 'A', name: 'target.test', address: '93.184.216.34' },
          { type: 'MX', name: 'target.test', exchange: 'mail.target.test' },
          { broken: true },
        ]),
      ],
      minItems: 2,
      minMalformed: 1,
    },
    {
      tool: 'theharvester',
      parser: theHarvesterNode.parseOutput!,
      lines: [
        '[*] Emails found: 1',
        'sec@target.test',
        '[*] Hosts found: 1',
        'portal.target.test:93.184.216.35',
        'malformed_garbage_token!!!',
      ],
      minItems: 2,
      minMalformed: 1,
    },
    {
      tool: 'gau',
      parser: gauNode.parseOutput!,
      lines: [
        'https://api.target.test/v2/items?page=1&sort=asc',
        'not-a-url-at-all',
      ],
      minItems: 1,
      minMalformed: 1,
    },
    {
      tool: 'httpx',
      parser: httpxNode.parseOutput!,
      lines: [
        JSON.stringify({
          url: 'https://api.target.test',
          status_code: 200,
          title: 'Target API',
          tech: ['Nginx'],
        }),
        'not valid json line',
        JSON.stringify({ status_code: 200 }), // missing url
      ],
      minItems: 1,
      minMalformed: 2,
    },
    {
      tool: 'nuclei',
      parser: nucleiNode.parseOutput!,
      lines: [
        JSON.stringify({
          'template-id': 'exposed-metrics',
          info: { name: 'Exposed Metrics', severity: 'low', tags: ['exposure'] },
          'matched-at': 'https://api.target.test/metrics',
        }),
        'unparseable line',
        JSON.stringify({ info: { name: 'missing matched-at' } }),
      ],
      minItems: 1,
      minMalformed: 2,
    },
  ];

  for (const tc of cases) {
    assert.ok(TOOL_FIXED_JSON_DOCS[tc.tool], `Missing TOOL_FIXED_JSON_DOCS entry for ${tc.tool}`);
    const { items, malformed } = await collectWithMalformed(tc.parser, tc.lines, tc.tool);
    assert.ok(items.length >= tc.minItems, `${tc.tool}: expected >= ${tc.minItems} items, got ${items.length}`);
    assert.ok(
      malformed >= tc.minMalformed,
      `${tc.tool}: expected >= ${tc.minMalformed} malformed lines, got ${malformed}`,
    );

    for (const item of items) {
      const env = toItemEnvelope(item);
      const parsed = ItemEnvelopeSchema.safeParse(env);
      assert.equal(parsed.success, true, `${tc.tool} envelope failed schema: ${JSON.stringify(parsed)}`);
    }
  }
});

test('5-step JavaScript output validation catches non-JSON, non-array, invalid items, 20-error cap, and size limits', async () => {
  // Step 1: syntax/runtime error via Node sandbox
  await assert.rejects(() => runJsInNodeSandbox('return items.nonExistent();', { items: [], timeoutMs: 500 }));

  // Step 2: non-JSON values (undefined, NaN, BigInt, circular)
  const undefRes = validateJsOutput(undefined);
  assert.equal(undefRes.valid, false);
  assert.equal(undefRes.stepFailed, 2);

  const nanRes = validateJsOutput([{ type: 'url', value: 'https://a.test', score: Number.NaN }]);
  assert.equal(nanRes.valid, false);
  assert.equal(nanRes.stepFailed, 2);

  const bigintRes = validateJsOutput([{ type: 'url', value: 'https://a.test', n: 10n }]);
  assert.equal(bigintRes.valid, false);
  assert.equal(bigintRes.stepFailed, 2);

  const circular: Record<string, unknown> = { type: 'url', value: 'https://a.test' };
  circular.self = circular;
  const circRes = validateJsOutput([circular]);
  assert.equal(circRes.valid, false);
  assert.equal(circRes.stepFailed, 2);

  // Step 3: not an array
  const strRes = validateJsOutput('not-an-array');
  assert.equal(strRes.valid, false);
  assert.equal(strRes.stepFailed, 3);

  const objRes = validateJsOutput({ type: 'subdomain', value: 'a.test' });
  assert.equal(objRes.valid, false);
  assert.equal(objRes.stepFailed, 3);

  // Step 4: invalid item shape + 20-error cap with overflowCount
  const manyBad = Array.from({ length: 25 }, (_, i) => ({
    type: 'subdomain',
    value: i, // number instead of string!
  }));
  const badItemsRes = validateJsOutput(manyBad);
  assert.equal(badItemsRes.valid, false);
  assert.equal(badItemsRes.stepFailed, 4);
  assert.equal(badItemsRes.errors.length, 20);
  assert.equal(badItemsRes.overflowCount, 5);
  assert.ok(badItemsRes.errors[0]?.path.includes('items[0].value'));

  // Step 5: size cap (> 50,000 items)
  const huge = Array.from({ length: 50_001 }, (_, i) => ({
    type: 'subdomain',
    value: `h${i}.target.test`,
  }));
  const hugeRes = validateJsOutput(huge);
  assert.equal(hugeRes.valid, false);
  assert.equal(hugeRes.stepFailed, 5);

  // Valid output passes all 5 steps
  const okRes = validateJsOutput([
    { type: 'subdomain', value: 'api.target.test', source: 'javascript', meta: { tag: 'api' } },
  ]);
  assert.equal(okRes.valid, true);
  assert.equal(okRes.itemCount, 1);
  assert.equal(okRes.errors.length, 0);
});

test('DAG validator blocks unvalidated or invalid JS nodes and allows validated JS nodes', () => {
  const code = 'return items;';
  const baseGraph = (jsConfig: Record<string, unknown>): WorkflowGraph => ({
    id: 'wf-js-gate',
    name: 'JS gate test',
    description: '',
    nodes: [
      {
        id: 'n1',
        type: 'reconNode',
        position: { x: 0, y: 0 },
        data: { type: 'target', label: 'Target', serverId: null, config: { targets: 'target.test' } },
      },
      {
        id: 'n2',
        type: 'reconNode',
        position: { x: 240, y: 0 },
        data: { type: 'javascript', label: 'JS Transform', serverId: null, config: jsConfig },
      },
    ],
    edges: [{ id: 'e1', source: 'n1', sourceHandle: 'out', target: 'n2', targetHandle: 'in' }],
    scope: { inScope: ['target.test'], outOfScope: [], notes: '', authorized: true, authorizedAt: new Date().toISOString(), authorizedBy: 'test' },
    updatedAt: new Date().toISOString(),
  });

  // Untested JS node -> blocked
  const untested = validateAndPlanDag(baseGraph({ code, validationState: 'not_run', validatedCodeHash: '' }), { serverIds: new Set() });
  assert.equal(untested.valid, false);
  assert.ok(untested.errors.some((e) => e.code === 'INVALID_JS_NODE'));

  // Edited code (stale hash) -> blocked
  const stale = validateAndPlanDag(
    baseGraph({ code: 'return items.slice(0, 1);', validationState: 'valid', validatedCodeHash: hashJsCode(code) }),
    { serverIds: new Set() },
  );
  assert.equal(stale.valid, false);
  assert.ok(stale.errors.some((e) => e.code === 'INVALID_JS_NODE'));

  // Matching hash + valid status -> allowed
  const valid = validateAndPlanDag(
    baseGraph({ code, validationState: 'valid', validatedCodeHash: hashJsCode(code) }),
    { serverIds: new Set() },
  );
  assert.equal(valid.valid, true);
});

test('Zero-knowledge WebCrypto vault encrypts/decrypts with recovery key and rejects wrong keys', async () => {
  const wsId = generateWorkspaceId();
  const key1 = generateRecoveryKey();
  const key2 = generateRecoveryKey();

  const verifier1 = await deriveAuthVerifier(key1);
  const verifier2 = await deriveAuthVerifier(key2);
  assert.notEqual(verifier1, verifier2);
  assert.ok(verifier1.length >= 32);

  const link = buildRecoveryLink(wsId, key1, 'https://reconflow.test');
  const parsed = parseRecoveryHash(new URL(link).hash);
  assert.deepEqual(parsed, { workspaceId: wsId, recoveryKey: key1 });

  const plaintext = {
    secret: '-----BEGIN OPENSSH PRIVATE KEY-----\nsuper-secret-key-material\n-----END OPENSSH PRIVATE KEY-----',
    passphrase: 'vault-passphrase-123',
    providerConfigYaml: 'shodan: [secret-api-key]',
  };
  const ciphertext = await encryptSecretsForCloud(key1, plaintext);
  assert.ok(!ciphertext.includes('super-secret-key-material'));
  assert.ok(!ciphertext.includes('vault-passphrase-123'));
  assert.ok(!ciphertext.includes('secret-api-key'));

  const decrypted = await decryptSecretsFromCloud(key1, ciphertext);
  assert.deepEqual(decrypted, plaintext);

  await assert.rejects(() => decryptSecretsFromCloud(key2, ciphertext));
});

test('Anonymous workspace starts empty, enforces 409 revision conflicts, retains last 20 versions, and resets imported servers', () => {
  const tmpFile = path.join(os.tmpdir(), `reconflow-test-${Date.now()}-${Math.random().toString(16).slice(2)}.db`);
  const testDb = new ReconDatabase(tmpFile);
  try {
    const wsId = 'ws-anon-test-1';
    testDb.createAnonymousWorkspace({
      workspaceId: wsId,
      recoveryKeyHash: 'verifier-secret-123456',
      ip: '127.0.0.1',
    });

    // Starts genuinely empty
    assert.equal(testDb.listWorkflows(wsId).length, 0);
    assert.equal(testDb.listServers(wsId).length, 0);
    assert.equal(testDb.listRuns(wsId).length, 0);
    assert.equal(testDb.listActivities(wsId).length, 0);

    // Create a workflow and push 23 draft saves -> 0 versions created automatically;
    // creating 23 manual checkpoints retains at most 20 unreferenced checkpoints
    const wf = testDb.createWorkflow(wsId, { name: 'Alpha Recon', targetLabel: 'alpha.test' });
    let current = wf;
    for (let i = 1; i <= 23; i++) {
      current = testDb.saveWorkflow(
        wsId,
        { ...current, name: `Alpha Recon v${i}` },
        { expectedRevision: current.revision ?? 1 },
      );
    }
    assert.equal(testDb.listWorkflowVersions(wsId, wf.id).length, 0, 'Autosave must not create version rows');

    for (let i = 1; i <= 23; i++) {
      testDb.createManualCheckpoint(wsId, wf.id, `Checkpoint ${i}`);
    }
    const versions = testDb.listWorkflowVersions(wsId, wf.id);
    assert.equal(versions.length, 20, `Expected max 20 retained unreferenced checkpoints, got ${versions.length}`);

    // Outdated revision throws RevisionConflictError (409) without creating any version row
    assert.throws(
      () =>
        testDb.saveWorkflow(
          wsId,
          { ...current, name: 'Stale write' },
          { expectedRevision: 1 },
        ),
      RevisionConflictError,
    );

    // Import workflow preview detects unknown node types & resets all serverIds to null
    const importPayload = JSON.stringify({
      name: 'Imported Pipeline',
      description: 'From teammate',
      scope: { inScope: ['*.imported.test'], outOfScope: ['admin.imported.test'] },
      nodes: [
        {
          id: 'n1',
          type: 'reconNode',
          position: { x: 0, y: 0 },
          data: { type: 'subfinder', label: 'subfinder', serverId: 'old-server-id', serverName: 'old-vps', config: {} },
        },
        {
          id: 'n2',
          type: 'reconNode',
          position: { x: 250, y: 0 },
          data: { type: 'mystery_custom_node', label: 'Mystery', serverId: 'old-server-id', config: {} },
        },
      ],
      edges: [],
    });

    const result = parseAndPreviewWorkflowImport(importPayload);
    assert.equal(result.valid, true);
    assert.ok(result.preview);
    assert.ok(result.sanitized);
    assert.equal(result.preview.name, 'Imported Pipeline');
    assert.equal(result.preview.nodeCount, 2);
    assert.deepEqual(result.preview.toolsUsed, ['subfinder']);
    assert.deepEqual(result.preview.unknownNodeTypes, ['mystery_custom_node']);
    assert.ok(result.sanitized.nodes.every((n) => n.data.serverId === null));
  } finally {
    try {
      fs.unlinkSync(tmpFile);
    } catch {
      // ignore
    }
  }
});
