import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeAndValidateDomain,
  posixQuote,
  redactSecrets,
  renderSafeShellLine,
} from '../safeCommand';
import { checkTargetInScope, filterItemsByScope } from '../scope';
import { subfinderNode, amassNode, dnsreconNode, theHarvesterNode, gauNode } from '../nodes/reconNodes';
import { nucleiNode } from '../nodes/scanNodes';
import { httpxNode, applyFilterConfig, applyMergeAndDedupe } from '../nodes/transformNodes';
import { encryptSecretEnvelope, decryptSecretEnvelope, validateSafeWebhookUrl } from '../../server/crypto';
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

test('Scope enforcement handles wildcards, out-of-scope precedence, CIDR, and URLs', () => {
  assert.equal(checkTargetInScope('api.example.com', testScope).allowed, true);
  assert.equal(checkTargetInScope('https://staging.example.com/v1?x=1', testScope).allowed, true);
  assert.equal(checkTargetInScope('admin.example.com', testScope).allowed, false);
  assert.equal(checkTargetInScope('db.internal.example.com', testScope).allowed, false);
  assert.equal(checkTargetInScope('evil.org', testScope).allowed, false);
  assert.equal(checkTargetInScope('93.184.216.34', testScope).allowed, true);
  assert.equal(checkTargetInScope('10.0.0.1', testScope).allowed, false);

  const items: ReconItem[] = [
    { key: 'subdomain:api.example.com', kind: 'subdomain', value: 'api.example.com', source: 's', sources: ['s'], firstSeen: '' },
    { key: 'subdomain:admin.example.com', kind: 'subdomain', value: 'admin.example.com', source: 's', sources: ['s'], firstSeen: '' },
  ];
  const filtered = filterItemsByScope(items, testScope);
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

test('amass passive buildCommand and relationship graph parser', async () => {
  const cmd = amassNode.buildCommand!(amassNode.defaultConfig, sampleDomainInput);
  assert.ok(cmd.args.includes('-passive'));
  assert.ok(!cmd.args.includes('-brute'));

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
