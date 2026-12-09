import test from 'node:test';
import assert from 'node:assert/strict';
import { buildAssetGraph, extractItemIps, normalizeGraphHost } from '../assetGraph';
import {
  amassNode,
  dnsreconNode,
  gauNode,
  subfinderNode,
  theHarvesterNode,
} from '../nodes/reconNodes';
import { nucleiNode } from '../nodes/scanNodes';
import { applyMergeAndDedupe, httpxNode } from '../nodes/transformNodes';
import type { ReconItem } from '../types';

async function* linesOf(lines: string[]): AsyncIterable<string> {
  for (const l of lines) yield l;
}

async function collect<T>(it: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const x of it) out.push(x);
  return out;
}

const SUPPORT_RAWSTRIX_JSON =
  '{"timestamp":"2026-12-09T09:53:53.607430294Z","port":"443","url":"https://support.rawstrix.com:443","input":"support.rawstrix.com","title":"Log in · Rawstrix","scheme":"https","webserver":"nginx","content_type":"text/html","method":"GET","host":"support.rawstrix.com","host_ip":"72.61.248.193","path":"/","final_url":"https://rawstrix.com/login","time":"760.448612ms","chain_status_codes":[301,307,200],"a":["72.61.248.193"],"tech":["HSTS","Nginx"],"words":658,"lines":1,"status_code":200,"content_length":18693,"failed":false,"knowledgebase":{"pHash":0},"resolvers":["8.8.8.8:53","1.0.0.1:53"],"cpe":[{"product":"next.js","vendor":"zeit","cpe":"cpe:2.3:a:zeit:next.js:*:*:*:*:*:*:*:*"},{"product":"next.js","vendor":"vercel","cpe":"cpe:2.3:a:vercel:next.js:*:*:*:*:*:*:*:*"}]}';

test('normalizeGraphHost strips scheme, ports, and paths while preserving IP literals', () => {
  assert.equal(normalizeGraphHost('https://support.rawstrix.com:443/login?a=1'), 'support.rawstrix.com');
  assert.equal(normalizeGraphHost('support.rawstrix.com:8443'), 'support.rawstrix.com');
  assert.equal(normalizeGraphHost('72.61.248.193'), '72.61.248.193');
  assert.equal(normalizeGraphHost('2606:2800:220:1:248:1893:25c8:1946'), '2606:2800:220:1:248:1893:25c8:1946');
});

test('support.rawstrix.com httpx JSON links to 72.61.248.193, redirects to rawstrix.com, and unifies with subfinder + nuclei', async () => {
  const subItems = await collect(
    subfinderNode.parseOutput!(linesOf(['support.rawstrix.com']), 'subfinder'),
  );
  const httpxItems = await collect(
    httpxNode.parseOutput!(linesOf([SUPPORT_RAWSTRIX_JSON]), 'Resolve alive'),
  );
  const nucleiItems = await collect(
    nucleiNode.parseOutput!(
      linesOf([
        JSON.stringify({
          'template-id': 'http-missing-security-headers',
          info: { name: 'Missing Security Headers', severity: 'info', tags: ['misconfig'] },
          'matched-at': 'https://support.rawstrix.com:443',
          ip: '72.61.248.193',
          cname: ['edge.rawstrix.com'],
        }),
      ]),
      'nuclei',
    ),
  );

  const graph = buildAssetGraph([...subItems, ...httpxItems, ...nucleiItems]);

  // Unified single host node without :443 duplicate
  const supportNode = graph.nodes.find((n) => n.id === 'support.rawstrix.com');
  assert.ok(supportNode, 'support.rawstrix.com node must exist');
  assert.equal(supportNode.kind, 'host', 'subdomain should upgrade to live host');
  assert.equal(
    graph.nodes.some((n) => n.id.includes(':443')),
    false,
    'must not create a duplicate support.rawstrix.com:443 node',
  );

  const ipNode = graph.nodes.find((n) => n.id === '72.61.248.193');
  assert.ok(ipNode, '72.61.248.193 IP node must exist');
  assert.equal(ipNode.kind, 'ip');

  const hasEdge = (from: string, label: string, to: string) =>
    graph.edges.some((e) => e.from === from && e.label === label && e.to === to);

  assert.ok(hasEdge('rawstrix.com', 'subdomain', 'support.rawstrix.com'));
  assert.ok(hasEdge('support.rawstrix.com', 'resolves', '72.61.248.193'));
  assert.ok(hasEdge('support.rawstrix.com', 'redirects', 'rawstrix.com'));
  assert.ok(hasEdge('support.rawstrix.com', 'CNAME', 'edge.rawstrix.com'));
  assert.ok(hasEdge('support.rawstrix.com', 'info', 'http-missing-security-headers'));
});

test('subfinder, amass, dnsrecon, theHarvester, and gau all emit full IP & entity relationships into AssetGraph', async () => {
  const sfItems = await collect(
    subfinderNode.parseOutput!(
      linesOf([JSON.stringify({ host: 'cdn.rawstrix.com', source: 'crtsh', ip: '104.18.10.1', a: ['104.18.10.1', '104.18.10.2'] })]),
      'subfinder',
    ),
  );

  const amassItems = await collect(
    amassNode.parseOutput!(
      linesOf([
        JSON.stringify({
          name: 'api.rawstrix.com',
          sources: ['crtsh'],
          addresses: [
            { ip: '72.61.248.193', asn: 13335, desc: 'CLOUDFLARENET' },
            { ip: '72.61.248.199', asn: 13335, desc: 'CLOUDFLARENET' },
          ],
        }),
        'mail.rawstrix.com (FQDN) --> a_record --> 72.61.248.210 (IPAddress)',
        'mail.rawstrix.com (FQDN) --> cname_record --> mail-edge.rawstrix.com (FQDN)',
      ]),
      'amass',
    ),
  );

  const dnsItems = await collect(
    dnsreconNode.parseOutput!(
      linesOf([
        '2026-12-09T09:53:53+0000 INFO Starting enumeration for domain: rawstrix.com',
        '2026-12-09T09:53:53+0000 INFO NS ns1.cloudflare.com 173.245.58.101',
        '2026-12-09T09:53:53+0000 INFO CNAME blog.rawstrix.com blog-origin.rawstrix.com',
      ]),
      'dnsrecon',
    ),
  );

  const harvesterItems = await collect(
    theHarvesterNode.parseOutput!(
      linesOf([
        '[*] Emails found: 1',
        'security@rawstrix.com',
        '[*] Hosts found: 2',
        'portal.rawstrix.com:72.61.248.193,72.61.248.205',
        'ipv6.rawstrix.com:2606:2800:220:1:248:1893:25c8:1946',
      ]),
      'theHarvester',
    ),
  );

  const gauItems = await collect(
    gauNode.parseOutput!(linesOf(['https://legacy.rawstrix.com/old/app.js']), 'gau'),
  );

  const graph = buildAssetGraph([
    ...sfItems,
    ...amassItems,
    ...dnsItems,
    ...harvesterItems,
    ...gauItems,
  ]);

  const hasEdge = (from: string, label: string, to: string) =>
    graph.edges.some((e) => e.from === from && e.label === label && e.to === to);

  // subfinder multi-IP
  assert.ok(hasEdge('cdn.rawstrix.com', 'resolves', '104.18.10.1'));
  assert.ok(hasEdge('cdn.rawstrix.com', 'resolves', '104.18.10.2'));

  // amass multi-IP + ASN + secondary edge preservation
  assert.ok(hasEdge('api.rawstrix.com', 'resolves', '72.61.248.193'));
  assert.ok(hasEdge('api.rawstrix.com', 'resolves', '72.61.248.199'));
  assert.ok(hasEdge('72.61.248.193', 'ASN', 'AS13335'));
  assert.ok(hasEdge('mail.rawstrix.com', 'a_record', '72.61.248.210'));
  assert.ok(hasEdge('mail.rawstrix.com', 'cname_record', 'mail-edge.rawstrix.com'));

  // dnsrecon NS -> IP and CNAME
  assert.ok(hasEdge('rawstrix.com', 'NS', 'ns1.cloudflare.com'));
  assert.ok(hasEdge('ns1.cloudflare.com', 'resolves', '173.245.58.101'));
  assert.ok(hasEdge('blog.rawstrix.com', 'CNAME', 'blog-origin.rawstrix.com'));

  // theHarvester multi-IP, IPv6, email
  assert.ok(hasEdge('portal.rawstrix.com', 'resolves', '72.61.248.193'));
  assert.ok(hasEdge('portal.rawstrix.com', 'resolves', '72.61.248.205'));
  assert.ok(hasEdge('ipv6.rawstrix.com', 'resolves', '2606:2800:220:1:248:1893:25c8:1946'));
  assert.ok(hasEdge('rawstrix.com', 'email', 'security@rawstrix.com'));

  // gau archive-only subdomain
  assert.ok(hasEdge('rawstrix.com', 'subdomain', 'legacy.rawstrix.com'));
});

test('downstream httpx host-to-IP relation survives even after 200 upstream subdomains', async () => {
  const upstreamSubs: ReconItem[] = [];
  for (let i = 0; i < 200; i++) {
    upstreamSubs.push({
      key: `subdomain:sub-${i}.rawstrix.com`,
      kind: 'subdomain',
      value: `sub-${i}.rawstrix.com`,
      rootDomain: 'rawstrix.com',
      source: 'subfinder',
      sources: ['subfinder'],
      firstSeen: '2026-12-09T09:50:00Z',
    });
  }
  const httpxItems = await collect(
    httpxNode.parseOutput!(linesOf([SUPPORT_RAWSTRIX_JSON]), 'Resolve alive'),
  );

  const graph = buildAssetGraph([...upstreamSubs, ...httpxItems]);
  assert.ok(
    graph.edges.some(
      (e) => e.from === 'support.rawstrix.com' && e.label === 'resolves' && e.to === '72.61.248.193',
    ),
    'support.rawstrix.com -> 72.61.248.193 must never be dropped by early item slicing',
  );
});

test('applyMergeAndDedupe preserves defined IPs without overwriting with undefined', () => {
  const merged = applyMergeAndDedupe(
    [
      {
        key: 'subdomain:support.rawstrix.com',
        kind: 'subdomain',
        value: 'support.rawstrix.com',
        source: 'amass',
        sources: ['amass'],
        firstSeen: '2026-12-09T09:50:00Z',
        metadata: { ip: '72.61.248.193', ips: ['72.61.248.193'] },
      },
      {
        key: 'subdomain:support.rawstrix.com',
        kind: 'subdomain',
        value: 'support.rawstrix.com',
        source: 'subfinder',
        sources: ['subfinder'],
        firstSeen: '2026-12-09T09:51:00Z',
        metadata: { ip: undefined },
      },
    ],
    { dedupeBy: 'key', trackSources: true },
  );

  assert.equal(merged.length, 1);
  assert.deepEqual(extractItemIps(merged[0]!), ['72.61.248.193']);
});
