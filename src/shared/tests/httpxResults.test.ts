import test from 'node:test';
import assert from 'node:assert/strict';
import { httpxNode } from '../nodes/transformNodes';
import {
  DEFAULT_HTTPX_VISIBLE_COLUMNS,
  computeHttpxSummary,
  exportHttpxRowsCsv,
  exportHttpxRowsJson,
  filterAndSortHttpxRows,
  getRowAttentionSignals,
  groupHttpxRows,
  isSafeHttpUrl,
  normalizeHttpxRow,
  parseHttpxDurationMs,
} from '../httpxResults';
import type { ReconItem } from '../types';

async function* linesOf(lines: string[]): AsyncIterable<string> {
  for (const l of lines) yield l;
}

async function collect<T>(it: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const x of it) out.push(x);
  return out;
}

const REAL_RAWSTRIX_JSON =
  '{"timestamp":"2026-12-09T09:53:56Z","port":"443","url":"https://www.rawstrix.com:443","input":"www.rawstrix.com","title":"Rawstrix: Website, App and Software Development Company, India","scheme":"https","webserver":"nginx","content_type":"text/html","method":"GET","host":"www.rawstrix.com","host_ip":"72.61.248.193","path":"/","final_url":"https://rawstrix.com/","time":"349.88ms","chain_status_codes":[301,200],"a":["72.61.248.193"],"tech":["HSTS","Nginx"],"words":14072,"lines":6,"status_code":200,"content_length":235180,"failed":false,"knowledgebase":{"pHash":0},"resolvers":["8.8.8.8:53","8.8.4.4:53"],"cpe":[{"product":"next.js","vendor":"vercel","cpe":"cpe:2.3:a:vercel:next.js:*:*:*:*:*:*:*:*"}]}';

test('httpxNode.parseOutput extracts all fields from real httpx JSON line and keeps legacy fields', async () => {
  const malformed: string[] = [];
  const parsed = await collect(
    httpxNode.parseOutput!(linesOf([REAL_RAWSTRIX_JSON]), 'Resolve alive', {
      onMalformedLine: (line) => malformed.push(line),
    }),
  );

  assert.equal(malformed.length, 0);
  assert.equal(parsed.length, 1);

  const item = parsed[0]!;
  // Legacy fields preserved (and ip fixed to host_ip rather than hostname)
  assert.equal(item.value, 'https://www.rawstrix.com:443');
  assert.equal(item.metadata?.statusCode, 200);
  assert.equal(item.metadata?.title, 'Rawstrix: Website, App and Software Development Company, India');
  assert.deepEqual(item.metadata?.tech, ['HSTS', 'Nginx']);
  assert.equal(item.metadata?.ip, '72.61.248.193');

  // Normalized row exposes every new field cleanly
  const row = normalizeHttpxRow(item);
  assert.equal(row.host, 'www.rawstrix.com');
  assert.equal(row.url, 'https://www.rawstrix.com:443');
  assert.equal(row.statusCode, 200);
  assert.equal(row.statusClass, '2xx');
  assert.equal(row.primaryIp, '72.61.248.193');
  assert.deepEqual(row.ips, ['72.61.248.193']);
  assert.equal(row.finalUrl, 'https://rawstrix.com/');
  assert.equal(row.hasDifferentFinalUrl, true);
  assert.deepEqual(row.chainStatusCodes, [301, 200]);
  assert.equal(row.webserver, 'nginx');
  assert.equal(row.contentType, 'text/html');
  assert.equal(row.method, 'GET');
  assert.equal(row.scheme, 'https');
  assert.equal(row.port, '443');
  assert.equal(row.path, '/');
  assert.equal(row.responseTime, '349.88ms');
  assert.equal(row.responseTimeMs, 349.88);
  assert.equal(row.words, 14072);
  assert.equal(row.lines, 6);
  assert.equal(row.contentLength, 235180);
  assert.equal(row.pHash, '0');
  assert.deepEqual(row.resolvers, ['8.8.8.8:53', '8.8.4.4:53']);
  assert.deepEqual(row.cpeLabels, ['vercel/next.js']);
  assert.equal(row.timestamp, '2026-12-09T09:53:56Z');
  assert.equal(row.sourceLabel, 'Resolve alive');
  // Same root domain redirect (www.rawstrix.com -> rawstrix.com) must NOT flag cross-domain
  assert.equal(row.attention.isCrossDomainRedirect, false);
  assert.equal(row.attention.hasAny, false);
});

test('httpxNode.parseOutput preserves TLS, CNAME, CDN, ASN, favicon, JARM, headers, and unknown raw fields', async () => {
  const enrichedLine = JSON.stringify({
    url: 'https://login.example.com',
    input: 'login.example.com',
    host: 'login.example.com',
    host_ip: '104.18.10.2',
    a: ['104.18.10.2', '104.18.11.2'],
    cname: ['login.example.com.cdn.cloudflare.net'],
    cdn: true,
    cdn_name: 'cloudflare',
    cdn_type: 'cdn',
    asn: { as_number: 'AS13335', as_name: 'CLOUDFLARENET', as_country: 'US' },
    tls: {
      issuer_cn: 'WE1',
      issuer_org: ['Google Trust Services'],
      subject_cn: '*.example.com',
      subject_an: ['*.example.com', 'example.com'],
      not_after: '2027-01-15T23:59:59Z',
    },
    jarm: '29d3fd00029d29d00042d43d00041d598ac0c1012db967bb1ad0ff2491b3ae',
    favicon: '-1439222863',
    favicon_path: '/favicon.ico',
    header: { server: 'cloudflare', 'x-custom-trace': 'trace-9981' },
    status_code: 200,
    title: 'Sign In - Customer Admin',
    tech: ['Cloudflare', 'React'],
    custom_unknown_vendor_field: { nested: 'preserve-me' },
  });

  const [item] = await collect(httpxNode.parseOutput!(linesOf([enrichedLine]), 'Resolve alive'));
  assert.ok(item);
  const row = normalizeHttpxRow(item);

  assert.deepEqual(row.ips, ['104.18.10.2', '104.18.11.2']);
  assert.deepEqual(row.cname, ['login.example.com.cdn.cloudflare.net']);
  assert.equal(row.cdn, true);
  assert.equal(row.cdnName, 'cloudflare');
  assert.equal(row.asn?.as_number, 'AS13335');
  assert.equal(row.tls?.issuer_cn, 'WE1');
  assert.deepEqual(row.tls?.subject_an, ['*.example.com', 'example.com']);
  assert.equal(row.tls?.not_after, '2027-01-15T23:59:59Z');
  assert.equal(row.jarm, '29d3fd00029d29d00042d43d00041d598ac0c1012db967bb1ad0ff2491b3ae');
  assert.equal(row.favicon, '-1439222863');
  assert.equal(row.headers.length, 2);
  assert.deepEqual(row.raw.custom_unknown_vendor_field, { nested: 'preserve-me' });
  assert.equal(row.attention.isLoginPage, true);
  // Free-text search blob includes headers, ASN, CNAME, and JARM
  assert.ok(row.searchBlob.includes('trace-9981'));
  assert.ok(row.searchBlob.includes('as13335'));
  assert.ok(row.searchBlob.includes('29d3fd00029d29d000'));
});

test('httpxNode.buildCommand emits default extended flags and respects toggles', () => {
  const input: ReconItem[] = [
    {
      key: 'subdomain:www.rawstrix.com',
      kind: 'subdomain',
      value: 'www.rawstrix.com',
      source: 'subfinder',
      sources: ['subfinder'],
      firstSeen: new Date().toISOString(),
    },
  ];

  const defaultCmd = httpxNode.buildCommand!(httpxNode.defaultConfig, input);
  for (const flag of ['-follow-redirects', '-tls-grab', '-cname', '-cdn', '-asn', '-favicon']) {
    assert.ok(defaultCmd.args.includes(flag), `Expected default httpx args to include ${flag}`);
  }
  assert.ok(!defaultCmd.args.includes('-include-response-header'));
  assert.ok(!defaultCmd.args.includes('-jarm'));

  const customCmd = httpxNode.buildCommand!(
    {
      ...httpxNode.defaultConfig,
      tlsGrab: false,
      cdn: false,
      includeResponseHeader: true,
      jarm: true,
    },
    input,
  );
  assert.ok(!customCmd.args.includes('-tls-grab'));
  assert.ok(!customCmd.args.includes('-cdn'));
  assert.ok(customCmd.args.includes('-include-response-header'));
  assert.ok(customCmd.args.includes('-jarm'));
});

test('attention detection, summary, filtering, sorting, grouping, and duration parsing work accurately', async () => {
  assert.equal(parseHttpxDurationMs('349.88ms'), 349.88);
  assert.equal(parseHttpxDurationMs('1.25s'), 1250);
  assert.equal(parseHttpxDurationMs('500us'), 0.5);

  const lines = [
    REAL_RAWSTRIX_JSON,
    JSON.stringify({
      url: 'https://staging.rawstrix.com',
      input: 'staging.rawstrix.com',
      host_ip: '72.61.248.194',
      status_code: 403,
      title: 'Staging Portal',
      tech: ['Nginx', 'Node.js'],
      content_length: 512,
      time: '90ms',
    }),
    JSON.stringify({
      url: 'https://api-dev.rawstrix.com:8443',
      input: 'api-dev.rawstrix.com',
      host_ip: '72.61.248.193',
      status_code: 502,
      title: '502 Bad Gateway',
      tech: ['Nginx'],
      content_length: 400,
      time: '1.5s',
    }),
    JSON.stringify({
      url: 'https://docs.rawstrix.com',
      input: 'docs.rawstrix.com',
      host_ip: '72.61.248.195',
      status_code: 200,
      title: 'Developer Sign In',
      final_url: 'https://external-docs.example.org/login',
      chain_status_codes: [302, 200],
      tech: ['Fastly', 'Nginx'],
      content_length: 9800,
      time: '210ms',
    }),
  ];

  const items = await collect(httpxNode.parseOutput!(linesOf(lines), 'Resolve alive'));
  const rows = items.map(normalizeHttpxRow);

  // Attention signals
  const stagingSignals = getRowAttentionSignals(rows[1]!);
  assert.equal(stagingSignals.isNonProdHost, true);
  assert.equal(stagingSignals.is5xx, false);

  const dev502Signals = getRowAttentionSignals(rows[2]!);
  assert.equal(dev502Signals.is5xx, true);
  assert.equal(dev502Signals.isNonProdHost, true);

  const docsSignals = getRowAttentionSignals(rows[3]!);
  assert.equal(docsSignals.isCrossDomainRedirect, true);
  assert.equal(docsSignals.isLoginPage, true);

  // Summary stats
  const summary = computeHttpxSummary(rows);
  assert.equal(summary.totalHosts, 4);
  assert.equal(summary.statusCounts['2xx'], 2);
  assert.equal(summary.statusCounts['4xx'], 1);
  assert.equal(summary.statusCounts['5xx'], 1);
  assert.equal(summary.uniqueIps, 3);
  assert.equal(summary.attentionCount, 3);
  assert.equal(summary.topTechs[0]?.name, 'Nginx');
  assert.equal(summary.topTechs[0]?.count, 4);

  // Filter + Sort
  const only5xx = filterAndSortHttpxRows(
    rows,
    { query: '', statusClass: '5xx', tech: '', ip: '', attentionOnly: false },
    { column: 'host', asc: true },
  );
  assert.equal(only5xx.length, 1);
  assert.equal(only5xx[0]?.host, 'api-dev.rawstrix.com');

  const sortedBySizeDesc = filterAndSortHttpxRows(
    rows,
    { query: '', statusClass: 'all', tech: '', ip: '', attentionOnly: false },
    { column: 'size', asc: false },
  );
  assert.equal(sortedBySizeDesc[0]?.host, 'www.rawstrix.com');

  // Grouping by IP puts both 72.61.248.193 hosts into the top group
  const byIp = groupHttpxRows(rows, 'ip');
  assert.equal(byIp[0]?.label, '72.61.248.193');
  assert.equal(byIp[0]?.rows.length, 2);

  const byTech = groupHttpxRows(rows, 'tech');
  assert.equal(byTech[0]?.label, 'Nginx');
  assert.equal(byTech[0]?.rows.length, 4);
});

test('URL safety, CSV formula sanitization, and JSON export handle hostile inputs safely', async () => {
  assert.equal(isSafeHttpUrl('https://www.rawstrix.com:443'), true);
  assert.equal(isSafeHttpUrl('http://example.com/a'), true);
  assert.equal(isSafeHttpUrl('javascript:alert(1)'), false);
  assert.equal(isSafeHttpUrl('data:text/html,<script>alert(1)</script>'), false);

  const hostileLine = JSON.stringify({
    url: 'https://evil.example.com',
    input: 'evil.example.com',
    title: '=HYPERLINK("http://evil.test","<script>alert(1)</script>")',
    status_code: 200,
    host_ip: '1.2.3.4',
    tech: ['+CMD()'],
  });
  const [item] = await collect(httpxNode.parseOutput!(linesOf([hostileLine]), 'Resolve alive'));
  const row = normalizeHttpxRow(item!);

  const csv = exportHttpxRowsCsv([row], DEFAULT_HTTPX_VISIBLE_COLUMNS);
  assert.ok(csv.includes('"\'=HYPERLINK(""http://evil.test"",""<script>alert(1)</script>"")"'));
  assert.ok(csv.includes('"\'+CMD()"'));

  const jsonExport = JSON.parse(exportHttpxRowsJson([row])) as Array<Record<string, unknown>>;
  assert.equal(jsonExport.length, 1);
  assert.equal(jsonExport[0]?.url, 'https://evil.example.com');
});

test('scales smoothly to 3,000 httpx rows (< 500ms for normalize + summary + filter + sort + group)', () => {
  const items: ReconItem[] = [];
  for (let i = 0; i < 3000; i++) {
    const ip = `10.0.${Math.floor(i / 250)}.${(i % 250) + 1}`;
    const statusCode = i % 20 === 0 ? 502 : i % 7 === 0 ? 403 : 200;
    items.push({
      key: `host:https://host-${i}.example.com`,
      kind: 'host',
      value: `https://host-${i}.example.com`,
      source: 'Resolve alive',
      sources: ['Resolve alive'],
      firstSeen: '2026-12-09T09:53:56Z',
      meta: {
        url: `https://host-${i}.example.com`,
        input: `host-${i}.example.com`,
        host_ip: ip,
        status_code: statusCode,
        title: i % 15 === 0 ? 'Sign In Portal' : `Service ${i}`,
        tech: i % 2 === 0 ? ['Nginx', 'HSTS'] : ['Cloudflare', 'React'],
        content_length: 1024 + i,
        time: `${(i % 400) + 10}ms`,
      },
    });
  }

  const start = performance.now();
  const rows = items.map(normalizeHttpxRow);
  const summary = computeHttpxSummary(rows);
  const sorted = filterAndSortHttpxRows(
    rows,
    { query: '', statusClass: 'all', tech: '', ip: '', attentionOnly: false },
    { column: 'size', asc: false },
  );
  const grouped = groupHttpxRows(sorted, 'ip');
  const elapsedMs = performance.now() - start;

  assert.equal(summary.totalHosts, 3000);
  assert.equal(sorted.length, 3000);
  assert.ok(grouped.length > 0);
  assert.ok(elapsedMs < 500, `Expected < 500ms for 3,000 rows, took ${elapsedMs.toFixed(1)}ms`);
});
