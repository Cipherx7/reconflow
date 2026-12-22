import test from 'node:test';
import assert from 'node:assert/strict';
import {
  NoActionableTargetsError,
  normalizeAndValidateDomain,
  posixQuote,
  redactSecrets,
  renderSafeShellLine,
} from '../safeCommand';
import { checkTargetInScope, extractRootDomain, filterItemsByScope } from '../scope';
import { groupTableItems } from '../tableGrouping';
import { subfinderNode, amassNode, dnsreconNode, theHarvesterNode, gauNode } from '../nodes/reconNodes';
import { nucleiNode } from '../nodes/scanNodes';
import { httpxNode, applyFilterConfig, applyMergeAndDedupe } from '../nodes/transformNodes';
import { encryptSecretEnvelope, decryptSecretEnvelope, validateSafeWebhookUrl } from '../../server/crypto';
import { amassManifest } from '../../../packages/nodes/amass';
import type { ReconItem, ScopeConfig } from '../types';

async function* linesOf(lines: string[]): AsyncIterable<string> {
  for (const line of lines) yield line;
}

async function collect<T>(iter: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const item of iter) out.push(item);
  return out;
}

const sampleDomainInput: ReconItem[] = [
  {
    key: 'domain:example.com',
    kind: 'domain',
    value: 'example.com',
    rootDomain: 'example.com',
    source: 'target',
    sources: ['target'],
    firstSeen: '2026-11-28T00:00:00Z',
  },
];

const testScope: ScopeConfig = {
  inScope: ['*.example.com', 'example.com', '93.184.216.0/24'],
  outOfScope: ['admin.example.com', '*.internal.example.com'],
  notes: '',
  authorized: true,
  authorizedAt: '2026-11-28T00:00:00Z',
  authorizedBy: 'test@example.com',
};

test('SafeCommand rejects shell injection in domain targets and quotes safely', () => {
  assert.equal(normalizeAndValidateDomain('https://API.Example.COM/path'), 'api.example.com');
  assert.throws(() => normalizeAndValidateDomain('example.com; rm -rf /'), /Invalid domain/);
  assert.throws(() => normalizeAndValidateDomain('$(whoami).example.com'), /Invalid domain/);
  assert.equal(posixQuote("foo'bar"), `'foo'\\''bar'`);
  assert.equal(posixQuote('api.example.com'), 'api.example.com');
});

test('Secret redactor strips private keys, tokens, and passwords', () => {
  const input = 'Authorization: Bearer secretToken123 password=hunter2 -----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----';
  const redacted = redactSecrets(input);
  assert.ok(!redacted.includes('secretToken123'));
  assert.ok(!redacted.includes('hunter2'));
  assert.ok(redacted.includes('[REDACTED_PRIVATE_KEY]'));
});

test('Out-of-scope enforcement blocks excluded domains, wildcards, CIDRs, and URLs while allowing all others', () => {
  const exclusionScope: ScopeConfig = {
    inScope: [],
    outOfScope: ['admin.example.com', '*.internal.example.com', '10.0.0.0/8'],
    notes: '',
    authorized: true,
    authorizedAt: '2026-11-28T00:00:00Z',
    authorizedBy: 'test@example.com',
  };
  assert.equal(checkTargetInScope('api.example.com', exclusionScope).allowed, true);
  assert.equal(checkTargetInScope('https://staging.example.com/v1?x=1', exclusionScope).allowed, true);
  assert.equal(checkTargetInScope('other-target.org', exclusionScope).allowed, true);
  assert.equal(checkTargetInScope('93.184.216.34', exclusionScope).allowed, true);
  assert.equal(checkTargetInScope('admin.example.com', exclusionScope).allowed, false);
  assert.equal(checkTargetInScope('db.internal.example.com', exclusionScope).allowed, false);
  assert.equal(checkTargetInScope('10.0.0.1', exclusionScope).allowed, false);

  const items: ReconItem[] = [
    { key: 'subdomain:api.example.com', kind: 'subdomain', value: 'api.example.com', source: 's', sources: ['s'], firstSeen: '' },
    { key: 'subdomain:admin.example.com', kind: 'subdomain', value: 'admin.example.com', source: 's', sources: ['s'], firstSeen: '' },
  ];
  const filtered = filterItemsByScope(items, exclusionScope);
  assert.equal(filtered.kept.length, 1);
  assert.equal(filtered.dropped.length, 1);
  assert.equal(filtered.dropped[0]?.item.value, 'admin.example.com');
});

test('subfinder buildCommand and JSONL output parser', async () => {
  const cmd = subfinderNode.buildCommand!(subfinderNode.defaultConfig, sampleDomainInput);
  const rendered = renderSafeShellLine(cmd);
  assert.ok(rendered.startsWith('subfinder '));
  assert.ok(rendered.includes('-d example.com'));
  assert.ok(rendered.includes('-rl 50'));

  const parsed = await collect(
    subfinderNode.parseOutput!(
      linesOf([
        JSON.stringify({ host: 'api.example.com', source: 'crtsh' }),
        JSON.stringify({ host: 'api.example.com', source: 'otx' }), // duplicate
        'staging.example.com',
        'not a valid host !!!',
      ]),
      'subfinder',
    ),
  );
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0]?.value, 'api.example.com');
  assert.equal(parsed[1]?.value, 'staging.example.com');
});

test('amass v5 buildCommand (passive by default, active opt-in) and relationship graph parser', async () => {
  const cmd = amassNode.buildCommand!(amassNode.defaultConfig, sampleDomainInput);
  assert.ok(!cmd.args.includes('-passive'), 'Amass v5 is passive by default and removed -passive');
  assert.ok(!cmd.args.includes('-active'));
  assert.ok(!cmd.args.includes('-brute'));

  const activeCmd = amassNode.buildCommand!({ ...amassNode.defaultConfig, mode: 'active' }, sampleDomainInput);
  assert.ok(activeCmd.args.includes('-active'));

  const manifestCmd = amassManifest.buildCommand!(
    { subcommand: 'enum', mode: 'passive', timeoutMin: 10, noAlts: true, noBrute: true },
    sampleDomainInput,
    {},
  );
  assert.ok(!manifestCmd.args.includes('-passive'), 'amassManifest must omit removed v5 flag -passive');
  assert.ok(!manifestCmd.args.includes('-noalts'), 'amassManifest must omit removed v5 flag -noalts');
  const manifestActiveCmd = amassManifest.buildCommand!(
    { subcommand: 'enum', mode: 'active', timeoutMin: 10, noAlts: true, maxDnsQps: 200 },
    sampleDomainInput,
    {},
  );
  assert.ok(manifestActiveCmd.args.includes('-active'));

  const parsed = await collect(
    amassNode.parseOutput!(
      linesOf([
        'api.example.com (FQDN) --> a_record --> 93.184.216.34 (IPAddress)',
        'docs.example.com (FQDN) --> cname_record --> cdn.example.com (FQDN)',
      ]),
      'amass',
    ),
  );
  const subdomains = parsed.filter((i) => i.kind === 'subdomain');
  assert.equal(subdomains.length, 2);
  assert.equal(subdomains[0]?.value, 'api.example.com');
  assert.equal(subdomains[0]?.meta?.ip, '93.184.216.34');
  assert.equal(subdomains[1]?.value, 'docs.example.com');
});

test('dnsrecon JSON output parser extracts A, AAAA, MX, TXT records', async () => {
  const sampleJson = JSON.stringify([
    { type: 'A', name: 'example.com', address: '93.184.216.34' },
    { type: 'AAAA', name: 'example.com', address: '2606:2800:220:1:248:1893:25c8:1946' },
    { type: 'MX', name: 'example.com', exchange: 'mail.example.com' },
    { type: 'TXT', name: 'example.com', strings: 'v=spf1 ~all' },
  ]);
  const parsed = await collect(dnsreconNode.parseOutput!(linesOf([sampleJson]), 'dnsrecon'));
  assert.equal(parsed.length, 4);
  assert.equal(parsed.find((r) => r.metadata?.recordType === 'AAAA')?.metadata?.recordValue, '2606:2800:220:1:248:1893:25c8:1946');
});

test('theHarvester parser extracts emails and hosts', async () => {
  const parsed = await collect(
    theHarvesterNode.parseOutput!(
      linesOf([
        '[*] Emails found: 2',
        'security@example.com',
        'ops@example.com',
        '[*] Hosts found: 1',
        'beta.example.com:93.184.216.48',
      ]),
      'theHarvester',
    ),
  );
  assert.equal(parsed.filter((i) => i.kind === 'email').length, 2);
  assert.equal(parsed.filter((i) => i.kind === 'subdomain').length, 1);
  assert.equal(parsed.find((i) => i.kind === 'subdomain')?.metadata?.ip, '93.184.216.48');
});

test('gau parser extracts URLs, query params, and JS flags', async () => {
  const parsed = await collect(
    gauNode.parseOutput!(
      linesOf([
        'https://api.example.com/v1/users?id=12&role=viewer',
        'https://app.example.com/static/app.bundle.js',
        'invalid-line',
      ]),
      'gau',
    ),
  );
  assert.equal(parsed.length, 2);
  assert.deepEqual(parsed[0]?.metadata?.params, ['id', 'role']);
  assert.equal(parsed[1]?.metadata?.isJs, true);
});

test('httpx parser extracts status code, title, and tech stack', async () => {
  const parsed = await collect(
    httpxNode.parseOutput!(
      linesOf([
        JSON.stringify({ url: 'https://api.example.com', status_code: 200, title: 'API Gateway', tech: ['Envoy', 'Go'] }),
      ]),
      'httpx',
    ),
  );
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0]?.metadata?.statusCode, 200);
  assert.deepEqual(parsed[0]?.metadata?.tech, ['Envoy', 'Go']);
});

test('nuclei enforces non-intrusive tags and parses JSONL findings', async () => {
  // Forbidden tags rejected at schema & builder level
  const badSchema = nucleiNode.configSchema.safeParse({ ...nucleiNode.defaultConfig, tags: 'exposure,exploit' });
  assert.equal(badSchema.success, false);
  assert.throws(
    () => nucleiNode.buildCommand!({ ...nucleiNode.defaultConfig, tags: 'dos' }, sampleDomainInput),
    /blocked by ReconFlow/,
  );

  const safeCmd = nucleiNode.buildCommand!(nucleiNode.defaultConfig, sampleDomainInput);
  assert.ok(safeCmd.args.includes('-etags'));
  const etagsVal = safeCmd.args[safeCmd.args.indexOf('-etags') + 1] ?? '';
  assert.ok(etagsVal.includes('dos') && etagsVal.includes('intrusive') && etagsVal.includes('exploit'));

  const findings = await collect(
    nucleiNode.parseOutput!(
      linesOf([
        JSON.stringify({
          'template-id': 'git-config-exposure',
          info: { name: 'Exposed Git Config', severity: 'medium', tags: ['exposure'] },
          'matched-at': 'https://staging.example.com/.git/config',
          request: 'GET /.git/config HTTP/1.1',
          response: 'HTTP/1.1 200 OK',
        }),
      ]),
      'nuclei',
    ),
  );
  assert.equal(findings.length, 1);
  assert.equal(findings[0]?.metadata?.severity, 'medium');
  assert.equal(findings[0]?.metadata?.templateId, 'git-config-exposure');
});

test('Filter and Merge transforms deduplicate and preserve tool provenance', () => {
  const merged = applyMergeAndDedupe(
    [
      { key: 'subdomain:api.example.com', kind: 'subdomain', value: 'api.example.com', source: 'subfinder', sources: ['subfinder'], firstSeen: '' },
      { key: 'subdomain:api.example.com', kind: 'subdomain', value: 'api.example.com', source: 'amass', sources: ['amass'], firstSeen: '' },
    ],
    { dedupeBy: 'key', trackSources: true },
  );
  assert.equal(merged.length, 1);
  assert.deepEqual(merged[0]?.sources.sort(), ['amass', 'subfinder']);

  const filtered = applyFilterConfig(
    [
      { key: 'url:1', kind: 'url', value: 'https://example.com/logo.png', source: 'gau', sources: ['gau'], firstSeen: '' },
      { key: 'url:2', kind: 'url', value: 'https://example.com/api?id=1', source: 'gau', sources: ['gau'], firstSeen: '' },
    ],
    {
      combinator: 'AND',
      action: 'keep',
      field: 'value',
      operator: 'not_regex',
      pattern: '\\.(png|jpg|css)$',
      secondField: 'value',
      secondOperator: 'contains',
      secondPattern: '?',
    },
  );
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0]?.value, 'https://example.com/api?id=1');
});

test('AES-256-GCM envelope encryption round-trip and SSRF webhook protection', () => {
  const secret = '-----BEGIN OPENSSH PRIVATE KEY-----\ntest-secret-material\n-----END OPENSSH PRIVATE KEY-----';
  const encrypted = encryptSecretEnvelope(secret);
  assert.ok(!encrypted.includes('test-secret-material'));
  assert.equal(decryptSecretEnvelope(encrypted), secret);

  assert.throws(() => validateSafeWebhookUrl('http://hooks.slack.com/abc'), /HTTPS/);
  assert.throws(() => validateSafeWebhookUrl('https://127.0.0.1/hook'), /private, loopback/);
  assert.throws(() => validateSafeWebhookUrl('https://169.254.169.254/latest/meta-data'), /private, loopback/);
  assert.throws(() => validateSafeWebhookUrl('https://localhost:8080/x'), /localhost/);
  assert.equal(validateSafeWebhookUrl('https://hooks.slack.com/services/T00/B00/XXX').hostname, 'hooks.slack.com');
});

test('dnsrecon v1.6.x timestamped INFO logs parse with 0 skipped malformed lines and stay in scope for org.in', async () => {
  assert.equal(extractRootDomain('cyberx.org.in'), 'cyberx.org.in');
  assert.equal(extractRootDomain('_dmarc.cyberx.org.in'), 'cyberx.org.in');

  const sampleV16Lines = [
    '2026-11-30T18:43:27.829242+0000 INFO Starting enumeration for domain: cyberx.org.in',
    '2026-11-30T18:43:27.829566+0000 INFO std: Performing General Enumeration against: cyberx.org.in...',
    '2026-11-30T18:43:27.841716+0000 ERROR No answer for DNSSEC query for cyberx.org.in',
    '2026-11-30T18:43:27.843483+0000 INFO SOA amy.ns.cloudflare.com 172.64.32.101',
    '2026-11-30T18:43:27.843554+0000 INFO SOA amy.ns.cloudflare.com 108.162.192.101',
    '2026-11-30T18:43:27.843592+0000 INFO SOA amy.ns.cloudflare.com 173.245.58.101',
    '2026-11-30T18:43:27.843622+0000 INFO SOA amy.ns.cloudflare.com 2803:f800:50::6ca2:c065',
    '2026-11-30T18:43:27.846472+0000 INFO NS amy.ns.cloudflare.com 173.245.58.101',
    '2026-11-30T18:43:27.850693+0000 INFO Bind Version for 173.245.58.101 "2026.11.6"',
    '2026-11-30T18:43:27.850770+0000 INFO NS amy.ns.cloudflare.com 108.162.192.101',
    '2026-11-30T18:43:27.854340+0000 INFO NS amy.ns.cloudflare.com 172.64.32.101',
    '2026-11-30T18:43:27.874993+0000 INFO MX route3.mx.cloudflare.net 162.159.205.23',
    '2026-11-30T18:43:27.875071+0000 INFO MX route3.mx.cloudflare.net 162.159.205.24',
    '2026-11-30T18:43:27.875109+0000 INFO MX route3.mx.cloudflare.net 162.159.205.25',
    '2026-11-30T18:43:27.876690+0000 INFO A cyberx.org.in 216.198.79.1',
    '2026-11-30T18:43:27.878321+0000 INFO TXT cyberx.org.in brevo-code:88846b83f01188deedf4e1658eacaa9d',
    '2026-11-30T18:43:27.878390+0000 INFO TXT cyberx.org.in v=spf1 include:_spf.google.com ~all',
    '2026-11-30T18:43:27.878427+0000 INFO TXT _dmarc.cyberx.org.in v=DMARC1; p=none; rua=mailto:test@dmarc.cloudflare.net',
    '2026-11-30T18:43:27.879908+0000 INFO Enumerating SRV Records',
    '2026-11-30T18:43:27.918706+0000 ERROR No SRV Records Found for cyberx.org.in',
    '2026-11-30T18:43:27.918911+0000 INFO Completed enumeration for domain: cyberx.org.in',
    '2026-11-30T18:43:27.918958+0000 INFO Saving records to JSON file: -',
  ];

  const malformed: string[] = [];
  const parsed = await collect(
    dnsreconNode.parseOutput!(linesOf(sampleV16Lines), 'dnsrecon', {
      onMalformedLine: (line) => malformed.push(line),
    }),
  );

  assert.equal(malformed.length, 0, `Expected 0 malformed lines, got: ${malformed.join(', ')}`);
  assert.equal(parsed.length, 14);
  assert.ok(parsed.every((r) => r.rootDomain === 'cyberx.org.in'));

  const scope: ScopeConfig = {
    inScope: ['*.cyberx.org.in', 'cyberx.org.in'],
    outOfScope: [],
    notes: '',
    authorized: true,
    authorizedAt: new Date().toISOString(),
    authorizedBy: 'tester',
  };
  const { kept, dropped } = filterItemsByScope(parsed, scope);
  assert.equal(dropped.length, 0);
  assert.equal(kept.length, 14);

  // Table grouping: SOA (4 -> +3), NS (3 -> +2), MX (3 -> +2), TXT cyberx.org.in (2 -> ungrouped), A (1), TXT _dmarc (1)
  const grouped = groupTableItems(kept);
  const soaRow = grouped.find((g) => g.primary.metadata?.recordType === 'SOA');
  const nsRow = grouped.find((g) => g.primary.metadata?.recordType === 'NS');
  const mxRow = grouped.find((g) => g.primary.metadata?.recordType === 'MX');
  const txtApexRows = grouped.filter(
    (g) => g.primary.metadata?.recordType === 'TXT' && g.primary.value === 'cyberx.org.in',
  );

  assert.equal(soaRow?.extraCount, 3, '4 SOA records should display +3');
  assert.equal(soaRow?.totalCount, 4);
  assert.equal(nsRow?.extraCount, 2, '3 NS records should display +2');
  assert.equal(mxRow?.extraCount, 2, '3 MX records should display +2');
  assert.equal(txtApexRows.length, 2, '2 TXT records (not >2) should remain 2 separate rows');
  assert.equal(txtApexRows[0]?.extraCount, 0);

  // Offensive-security DNS asset classification checks
  const aRecord = kept.find((r) => r.metadata?.recordType === 'A');
  const nsRecord = kept.find((r) => r.metadata?.recordType === 'NS');
  const mxRecord = kept.find((r) => r.metadata?.recordType === 'MX');
  const dmarcRecord = kept.find((r) => r.value === '_dmarc.cyberx.org.in');

  assert.equal(aRecord?.metadata?.assetClass, 'target_asset');
  assert.equal(nsRecord?.metadata?.assetClass, 'third_party_infra');
  assert.equal(mxRecord?.metadata?.assetClass, 'third_party_infra');
  assert.equal(dmarcRecord?.metadata?.assetClass, 'dns_intel');
  assert.match(dmarcRecord?.metadata?.assetReason ?? '', /DMARC.*p=none/i);

  // Downstream active probes (httpx & nuclei) must probe target A record, NEVER Cloudflare NS/MX or _dmarc TXT!
  const httpxCmd = httpxNode.buildCommand!(httpxNode.defaultConfig, kept);
  assert.deepEqual(httpxCmd.stdinLines, ['cyberx.org.in']);

  const nucleiCmd = nucleiNode.buildCommand!(nucleiNode.defaultConfig, kept);
  assert.deepEqual(nucleiCmd.stdinLines, ['https://cyberx.org.in']);
});

test('Tool nodes never fall back to example.com and nuclei parser ignores CLI/stats lines while keeping multi-matcher findings', async () => {
  // Every tool must refuse to scan a hardcoded placeholder when zero valid inputs arrive
  assert.throws(
    () => nucleiNode.buildCommand!(nucleiNode.defaultConfig, []),
    NoActionableTargetsError,
  );
  assert.throws(
    () => httpxNode.buildCommand!(httpxNode.defaultConfig, []),
    NoActionableTargetsError,
  );
  assert.throws(
    () => gauNode.buildCommand!(gauNode.defaultConfig, []),
    NoActionableTargetsError,
  );
  assert.throws(
    () => dnsreconNode.buildCommand!(dnsreconNode.defaultConfig, []),
    NoActionableTargetsError,
  );
  assert.throws(
    () => subfinderNode.buildCommand!(subfinderNode.defaultConfig, []),
    NoActionableTargetsError,
  );

  // Nuclei parser must silently skip -stats-json and [INF]/[WRN] lines, and preserve distinct matchers
  const malformed: string[] = [];
  const findings = await collect(
    nucleiNode.parseOutput!(
      linesOf([
        '[INF] Current nuclei version: v3.3.0 (latest)',
        '[WRN] Found 1 template(s) with warnings',
        '{"duration":"0:02:23","errors":"44","hosts":"1","matched":"2","percent":"99","requests":"13138","rps":"91","startedAt":"2026-11-30T19:01:05.346482117Z","templates":"5548","total":"13164"}',
        JSON.stringify({
          'template-id': 'weak-cipher-suites',
          'matcher-name': 'tls-1.0',
          info: { name: 'Weak Cipher Suites', severity: 'low', tags: ['ssl', 'tls'] },
          host: 'cyberx.org.in:443',
          'matched-at': 'cyberx.org.in:443',
        }),
        JSON.stringify({
          'template-id': 'weak-cipher-suites',
          'matcher-name': 'tls-1.1',
          info: { name: 'Weak Cipher Suites', severity: 'low', tags: ['ssl', 'tls'] },
          host: 'cyberx.org.in:443',
          'matched-at': 'cyberx.org.in:443',
        }),
      ]),
      'nuclei',
      { onMalformedLine: (line) => malformed.push(line) },
    ),
  );
  assert.equal(malformed.length, 0, `Expected 0 malformed lines, got: ${malformed.join(', ')}`);
  assert.equal(findings.length, 2, 'Both distinct matchers on the same host should be preserved');
});

test('gauNode.parseOutput ignores lc/gau logrus stderr warnings and normalizes archive URLs without false malformed counts', async () => {
  const malformed: Array<{ line: string; reason?: string }> = [];
  const items = await collect(
    gauNode.parseOutput!(
      linesOf([
        'time="2026-11-30T19:05:12Z" level=warning msg="error reading config: open /home/ubuntu/.gau.toml: no such file or directory"',
        'WARN[0000] error reading config: open /home/ubuntu/.gau.toml: no such file or directory',
        '\u001b[33mWARN\u001b[0m[0001] error fetching otx: context deadline exceeded',
        '{"level":"warning","msg":"error reading config"}',
        'https://www.cyberx.org.in/sponsor',
        'HTTPS://www.cyberx.org.in/about',
        '//www.cyberx.org.in/assets/app.js',
        'https://www.cyberx.org.in/search?q=bug bounty',
        'mailto:security@cyberx.org.in',
      ]),
      'gau',
      { onMalformedLine: (line, reason) => malformed.push({ line, reason }) },
    ),
  );

  assert.equal(
    malformed.length,
    0,
    `Expected 0 malformed lines from gau, got: ${JSON.stringify(malformed)}`,
  );
  assert.deepEqual(
    items.map((i) => i.value),
    [
      'https://www.cyberx.org.in/sponsor',
      'https://www.cyberx.org.in/about',
      'https://www.cyberx.org.in/assets/app.js',
      'https://www.cyberx.org.in/search?q=bug%20bounty',
    ],
  );
  assert.equal(items[0]?.rootDomain, 'cyberx.org.in');
  assert.equal(items[2]?.metadata?.isJs, true);
});

