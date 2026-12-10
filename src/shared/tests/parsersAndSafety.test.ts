import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { getNodeManifest } from '../../../packages/nodes/registry';
import { maskSecretValue, maskSecretsInLogLine } from '../../../packages/nodes/secretMask';
import { startWorkflowRun } from '../../server/engine';
import { MockTransport } from '../../server/transport';
import { DEFAULT_USER_EMAIL, DEFAULT_USER_ID } from '../../server/db';
import { formatItemsExport } from '../nodes/outputNodes';
import { applyFilterConfig, applyMergeAndDedupe, filterNode, mergeNode } from '../nodes/transformNodes';
import type { ItemKind, ReconItem, WorkflowGraph } from '../types';

function mkItem(kind: ItemKind, value: string, source = 'n1', metadata: Record<string, unknown> = {}): ReconItem {
  return {
    key: `${kind}:${value.toLowerCase()}`,
    kind,
    value,
    source,
    sources: [source],
    firstSeen: new Date().toISOString(),
    metadata: metadata as ReconItem['metadata'],
  };
}

async function* lines(arr: string[]): AsyncIterable<string> {
  for (const l of arr) yield l;
}

async function collect(iter: AsyncIterable<ReconItem>): Promise<ReconItem[]> {
  const out: ReconItem[] = [];
  for await (const item of iter) out.push(item);
  return out;
}

describe('Tool Output Parsers, Secret Masking, Scope Guard & Passive-Only Mode', () => {
  it('parses dnsx, naabu, nmap XML, gowitness JSONL, subzy, wafw00f, and counts malformed lines', async () => {
    // dnsx + malformed line counting
    let dnsxMalformed = 0;
    const dnsxItems = await collect(
      getNodeManifest('dnsx')!.parseOutput!(
        lines([
          JSON.stringify({ host: 'api.example.com', a: ['93.184.216.34'], cname: ['cdn.example.net'], status_code: 'NOERROR' }),
          '{bad json line',
        ]),
        'n_dnsx',
        { onMalformedLine: () => dnsxMalformed++ },
      ),
    );
    assert.equal(dnsxItems.length, 1);
    assert.equal(dnsxItems[0]!.kind, 'host');
    assert.equal(dnsxItems[0]!.value, 'api.example.com');
    assert.equal(dnsxMalformed, 1);

    // naabu
    const naabuItems = await collect(
      getNodeManifest('naabu')!.parseOutput!(
        lines([JSON.stringify({ host: 'api.example.com', ip: '93.184.216.34', port: 8443, protocol: 'tcp' })]),
        'n_naabu',
      ),
    );
    assert.equal(naabuItems.length, 1);
    assert.equal(naabuItems[0]!.kind, 'port');
    assert.equal(naabuItems[0]!.value, 'api.example.com:8443');

    // nmap XML
    const nmapXml = [
      '<?xml version="1.0"?>',
      '<nmaprun><host><address addr="93.184.216.34" addrtype="ipv4"/>',
      '<hostnames><hostname name="api.example.com"/></hostnames>',
      '<ports><port protocol="tcp" portid="443"><state state="open"/><service name="https" product="nginx" version="1.25"/></port></ports>',
      '</host></nmaprun>',
    ];
    const nmapItems = await collect(getNodeManifest('nmap')!.parseOutput!(lines(nmapXml), 'n_nmap'));
    assert.equal(nmapItems.length, 1);
    assert.equal(nmapItems[0]!.kind, 'port');
    assert.equal(nmapItems[0]!.meta?.service, 'https');

    // gowitness JSONL (metadata only, no inline image bytes)
    const gwItems = await collect(
      getNodeManifest('gowitness')!.parseOutput!(
        lines([JSON.stringify({ url: 'https://api.example.com', response_code: 200, title: 'API Portal', filename: 'api_443.png' })]),
        'n_gw',
      ),
    );
    assert.equal(gwItems.length, 1);
    assert.equal(gwItems[0]!.kind, 'screenshot');
    assert.equal(gwItems[0]!.metadata?.title, 'API Portal');

    // subzy
    const subzyItems = await collect(
      getNodeManifest('subzy')!.parseOutput!(
        lines(['[VULNERABLE] legacy.example.com -> GitHub Pages']),
        'n_subzy',
      ),
    );
    assert.equal(subzyItems.length, 1);
    assert.equal(subzyItems[0]!.kind, 'finding');
    assert.equal(subzyItems[0]!.metadata?.severity, 'high');

    // wafw00f
    const wafItems = await collect(
      getNodeManifest('wafw00f')!.parseOutput!(
        lines([JSON.stringify([{ url: 'https://example.com', detected: true, firewall: 'Cloudflare', manufacturer: 'Cloudflare Inc.' }])]),
        'n_waf',
      ),
    );
    assert.equal(wafItems.length, 1);
    assert.equal(wafItems[0]!.kind, 'tech');
    assert.match(wafItems[0]!.value, /Cloudflare/);
  });

  it('masks SecretFinder raw secrets end-to-end across parser, log scrubber, and exports', async () => {
    const rawSecret = 'AKIAIOSFODNN7EXAMPLE';
    const { masked, hash } = maskSecretValue(rawSecret);
    assert.equal(masked, 'AKIA...LE');
    assert.equal(hash.length, 64);
    assert.ok(!masked.includes(rawSecret));

    // Log scrubber never leaks raw secret
    const scrubbedLog = maskSecretsInLogLine(`[+] AWS Access Key -> ${rawSecret}`);
    assert.ok(!scrubbedLog.includes(rawSecret));
    assert.ok(scrubbedLog.includes('AKIA...LE'));

    // SecretFinder parser emits masked value + hash only
    const sfItems = await collect(
      getNodeManifest('secretfinder')!.parseOutput!(
        lines([
          '[ + ] URL: https://app.example.com/static/main.js',
          `AWS_Access_Key -> ${rawSecret}`,
        ]),
        'n_sf',
      ),
    );
    assert.equal(sfItems.length, 1);
    assert.equal(sfItems[0]!.kind, 'secret');
    const serializedJson = formatItemsExport(sfItems, 'json', 'Secret Test');
    const serializedCsv = formatItemsExport(sfItems, 'csv', 'Secret Test');
    const serializedMd = formatItemsExport(sfItems, 'attack_surface_map', 'Secret Test');
    for (const out of [serializedJson, serializedCsv, serializedMd]) {
      assert.ok(!out.includes(rawSecret), 'Raw secret must NEVER appear in any export!');
      assert.ok(out.includes('AKIA...LE'));
    }
  });

  it('supports upgraded Filter, Merge sourceCounts, and Markdown Attack Surface Map export', () => {
    const items: ReconItem[] = [
      mkItem('subdomain', 'API.EXAMPLE.COM', 'subfinder'),
      mkItem('subdomain', 'api.example.com', 'crtsh'),
      mkItem('url', 'https://api.example.com/v1/users?id=1', 'httpx', { statusCode: 200 }),
      mkItem('finding', 'Exposed Metrics', 'nuclei', { severity: 'medium', host: 'api.example.com' }),
    ];

    const merged = applyMergeAndDedupe(items, {
      ...mergeNode.defaultConfig,
      dedupeBy: 'key',
      normalizeLowercase: true,
      trackSources: true,
    });
    assert.equal(merged.length, 3);
    const mergedSub = merged.find((i) => i.kind === 'subdomain')!;
    assert.equal(mergedSub.sources.length, 2);

    const filtered = applyFilterConfig(merged, {
      ...filterNode.defaultConfig,
      statusCodes: '200',
    });
    assert.equal(filtered.length, 1);

    const md = formatItemsExport(merged, 'attack_surface_map', 'Surface Map Test');
    assert.match(md, /Attack Surface Map/i);
    assert.match(md, /api\.example\.com/);
    assert.match(md, /exposed metrics/i);
  });

  it('enforces Passive-Only run mode by skipping active-light and third-party nodes while running passive nodes', async () => {
    const { db } = await import('../../server/db');
    const testWsId = `ws-passive-test-${Date.now()}`;
    const s1 = db.createServer(testWsId, {
      name: 'passive-srv-01',
      host: '10.10.0.21',
      port: 22,
      username: 'reconflow',
      authType: 'private_key',
      secret: 'test-key-passive',
      tags: [],
      maxConcurrency: 3,
    });
    db.updateServerRuntime(testWsId, s1.id, { status: 'online', onboarded: true });

    const graph: WorkflowGraph = {
      id: `wf-passive-test-${Date.now()}`,
      name: 'Passive Gate Test',
      description: 'Verifies passive-only run mode',
      updatedAt: new Date().toISOString(),
      settings: {
        scopeIn: ['*.example.com', 'example.com'],
        scopeOut: [],
        defaultRate: 50,
        concurrencyPerServer: 2,
        nodeTimeoutMin: 15,
        runTimeoutMin: 60,
        schedule: 'manual',
        notifyOnNew: false,
        notifyChannels: [],
        passiveOnly: true,
        authorizedAckAt: new Date().toISOString(),
        authorizedAckBy: DEFAULT_USER_EMAIL,
        defaultServerId: s1.id,
      },
      scope: {
        inScope: ['*.example.com', 'example.com'],
        outOfScope: [],
        notes: 'Authorized test',
        authorized: true,
        authorizedAt: new Date().toISOString(),
        authorizedBy: DEFAULT_USER_EMAIL,
      },
      nodes: [
        { id: 'n1', type: 'reconNode', position: { x: 0, y: 0 }, data: { type: 'target', label: 'Target', serverId: null, config: { targets: 'example.com' } } },
        { id: 'n2', type: 'reconNode', position: { x: 200, y: 0 }, data: { type: 'subfinder', label: 'Subfinder', serverId: s1.id, config: {} } },
        { id: 'n3', type: 'reconNode', position: { x: 400, y: 0 }, data: { type: 'httpx', label: 'HTTPX', serverId: s1.id, config: {} } },
        { id: 'n4', type: 'reconNode', position: { x: 400, y: 120 }, data: { type: 'cloud_enum', label: 'Cloud Enum', serverId: s1.id, config: { confirmThirdPartyProbe: true } } },
      ],
      edges: [
        { id: 'e1', source: 'n1', sourceHandle: 'out', target: 'n2', targetHandle: 'in' },
        { id: 'e2', source: 'n2', sourceHandle: 'out', target: 'n3', targetHandle: 'in' },
        { id: 'e3', source: 'n1', sourceHandle: 'out', target: 'n4', targetHandle: 'in' },
      ],
    };

    const run = await startWorkflowRun({
      workspaceId: testWsId,
      userId: DEFAULT_USER_ID,
      userEmail: DEFAULT_USER_EMAIL,
      graph,
      transport: new MockTransport({ fast: true }),
      waitForCompletion: true,
      passiveOnly: true,
    });

    assert.equal(run.status, 'done');
    assert.equal(run.nodeResults['n1']!.status, 'done');
    assert.equal(run.nodeResults['n2']!.status, 'done');
    assert.equal(run.nodeResults['n3']!.status, 'skipped');
    assert.match(run.nodeResults['n3']!.skippedReason ?? '', /Passive-only/i);
    assert.equal(run.nodeResults['n4']!.status, 'skipped');
    assert.match(run.nodeResults['n4']!.skippedReason ?? '', /Passive-only/i);
  });
});
