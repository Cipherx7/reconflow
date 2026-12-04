/* Deterministic local demo data for ReconFlow landing page.
 * All domains are strictly RFC 2606 / RFC 6761 reserved or fictional (.example, .test, example.com).
 * Zero network requests are ever made with this data.
 */

export type DemoTargetDomain = 'acme-store.example' | 'northwind.test' | 'example.com';

export interface SubdomainPoint {
  readonly id: string;
  readonly host: string;
  readonly source: 'subfinder' | 'amass';
  readonly x: number; // SVG coordinate (0..560)
  readonly y: number; // SVG coordinate (0..380)
  readonly role: string;
}

export interface TableAssetRow {
  readonly id: string;
  readonly type: 'subdomain' | 'http' | 'finding' | 'dns';
  readonly value: string;
  readonly foundBy: readonly string[];
  readonly firstSeen: string;
  readonly status: string;
  readonly isFinding?: boolean;
  readonly isDuplicateInStage0?: boolean;
  readonly outOfScopeReason?: string;
  readonly meta: Readonly<Record<string, string | number | boolean>>;
}

export interface MiniRunStepEvent {
  readonly atMs: number; // timeline at 1x speed (0..12000)
  readonly nodeId: 'target' | 'subfinder' | 'httpx' | 'nuclei';
  readonly nodeStatus: 'running' | 'done';
  readonly logLine: string;
  readonly logLevel?: 'info' | 'install' | 'ok' | 'finding';
  readonly revealRowIds?: readonly string[];
}

export interface MiniRunDataset {
  readonly domain: DemoTargetDomain;
  readonly label: string;
  readonly scopeSummary: string;
  readonly rows: readonly TableAssetRow[];
  readonly events: readonly MiniRunStepEvent[];
}

/** Chapter 2 (Listening) — 14 subdomains of example.com plotted on the night map */
export const LISTENING_SUBDOMAINS: readonly SubdomainPoint[] = [
  { id: 's01', host: 'api.example.com', source: 'subfinder', x: 372, y: 74, role: 'REST gateway' },
  { id: 's02', host: 'dev.example.com', source: 'subfinder', x: 458, y: 98, role: 'Dev preview' },
  { id: 's03', host: 'staging.example.com', source: 'amass', x: 396, y: 142, role: 'Pre-release' },
  { id: 's04', host: 'vpn.example.com', source: 'amass', x: 504, y: 150, role: 'Remote access' },
  { id: 's05', host: 'auth.example.com', source: 'subfinder', x: 344, y: 196, role: 'SSO login' },
  { id: 's06', host: 'mail.example.com', source: 'amass', x: 446, y: 204, role: 'MX relay' },
  { id: 's07', host: 'status.example.com', source: 'subfinder', x: 526, y: 222, role: 'Status page' },
  { id: 's08', host: 'docs.example.com', source: 'subfinder', x: 378, y: 256, role: 'Public docs' },
  { id: 's09', host: 'cdn.example.com', source: 'amass', x: 472, y: 266, role: 'Static edge' },
  { id: 's10', host: 'billing.example.com', source: 'subfinder', x: 340, y: 312, role: 'Portal' },
  { id: 's11', host: 'ci.example.com', source: 'amass', x: 422, y: 318, role: 'Build runner' },
  { id: 's12', host: 'beta.example.com', source: 'subfinder', x: 508, y: 310, role: 'Beta web' },
  { id: 's13', host: 'git.example.com', source: 'amass', x: 466, y: 60, role: 'Mirror host' },
  { id: 's14', host: 'staging-api.example.com', source: 'subfinder', x: 518, y: 108, role: 'Staging API' },
];

/** Chapter 3 (Noise) — raw stdout fragments vs combed output */
export const RAW_NOISE_LINES: readonly { readonly text: string; readonly keep: boolean; readonly reason?: string }[] = [
  { text: '[subfinder] api.example.com', keep: true },
  { text: '[amass]     api.example.com  (duplicate)', keep: false, reason: 'duplicate' },
  { text: '[gau]       https://cdn.example.com/assets/logo.png', keep: false, reason: 'static asset' },
  { text: '[gau]       https://cdn.example.com/assets/sprite.svg', keep: false, reason: 'static asset' },
  { text: '[subfinder] staging-api.example.com', keep: true },
  { text: '[amass]     partner-cdn.other.test', keep: false, reason: 'out of scope' },
  { text: '[dnsrecon]  *.wildcard-catchall.example.com -> 192.0.2.99', keep: false, reason: 'wildcard noise' },
  { text: '[subfinder] dev.example.com', keep: true },
  { text: '[gau]       https://docs.example.com/static/font.woff2', keep: false, reason: 'static asset' },
  { text: '[amass]     dev.example.com  (duplicate)', keep: false, reason: 'duplicate' },
  { text: '[subfinder] vpn.example.com', keep: true },
  { text: '[gau]       https://api.example.com/v1/openapi.json', keep: true },
  { text: '[amass]     auth.example.com', keep: true },
  { text: '[dnsrecon]  _dmarc.example.com TXT (info)', keep: false, reason: 'non-host record' },
  { text: '[subfinder] ci.example.com', keep: true },
  { text: '[gau]       https://staging-api.example.com/debug/vars', keep: true },
];

/** Chapter 4 (The table) — deterministic rows across all 4 stages */
export const STORY_TABLE_RAW_DUPLICATES: readonly TableAssetRow[] = [
  {
    id: 'raw-1',
    type: 'subdomain',
    value: 'api.example.com',
    foundBy: ['subfinder'],
    firstSeen: '02:14:03',
    status: '200 OK',
    meta: { ip: '192.0.2.14', tls: 'TLS 1.3', server: 'nginx' },
  },
  {
    id: 'raw-1-dup',
    type: 'subdomain',
    value: 'api.example.com',
    foundBy: ['amass'],
    firstSeen: '02:14:05',
    status: 'duplicate',
    isDuplicateInStage0: true,
    meta: { ip: '192.0.2.14', tls: 'TLS 1.3', duplicateOf: 'raw-1' },
  },
  {
    id: 'raw-2',
    type: 'http',
    value: 'staging-api.example.com',
    foundBy: ['subfinder'],
    firstSeen: '02:14:06',
    status: '200 OK',
    isFinding: true,
    meta: { statusCode: 200, template: 'openapi-exposure', severity: 'medium', path: '/v1/openapi.json' },
  },
  {
    id: 'raw-oos-1',
    type: 'subdomain',
    value: 'partner-cdn.other.test',
    foundBy: ['amass'],
    firstSeen: '02:14:07',
    status: 'out of scope',
    outOfScopeReason: 'dropped by scope guard',
    meta: { rule: 'not in *.example.com', action: 'dropped' },
  },
  {
    id: 'raw-3',
    type: 'subdomain',
    value: 'auth.example.com',
    foundBy: ['subfinder'],
    firstSeen: '02:14:08',
    status: '302 Found',
    meta: { ip: '192.0.2.22', redirect: '/login', hsts: true },
  },
  {
    id: 'raw-3-dup',
    type: 'subdomain',
    value: 'auth.example.com',
    foundBy: ['dnsrecon'],
    firstSeen: '02:14:09',
    status: 'duplicate',
    isDuplicateInStage0: true,
    meta: { ip: '192.0.2.22', duplicateOf: 'raw-3' },
  },
  {
    id: 'raw-oos-2',
    type: 'subdomain',
    value: 'billing-vendor.thirdparty.example',
    foundBy: ['gau'],
    firstSeen: '02:14:10',
    status: 'out of scope',
    outOfScopeReason: 'dropped by scope guard',
    meta: { rule: 'excluded *.thirdparty.example', action: 'dropped' },
  },
  {
    id: 'raw-4',
    type: 'subdomain',
    value: 'dev.example.com',
    foundBy: ['subfinder'],
    firstSeen: '02:14:11',
    status: '403 Forbidden',
    meta: { ip: '192.0.2.31', title: 'Access restricted', waf: false },
  },
];

export const STORY_TABLE_MERGED: readonly TableAssetRow[] = [
  {
    id: 'm-1',
    type: 'subdomain',
    value: 'api.example.com',
    foundBy: ['subfinder', 'amass', 'httpx'],
    firstSeen: '02:14:03',
    status: '200 OK',
    meta: { ip: '192.0.2.14', tls: 'TLS 1.3', contentType: 'application/json', mergedSources: 3 },
  },
  {
    id: 'm-2',
    type: 'finding',
    value: 'staging-api.example.com/v1/openapi.json',
    foundBy: ['subfinder', 'httpx', 'nuclei'],
    firstSeen: '02:14:06',
    status: 'Finding · medium',
    isFinding: true,
    meta: {
      template: 'exposed-openapi-spec',
      severity: 'medium',
      statusCode: 200,
      host: 'staging-api.example.com',
      note: 'Non-intrusive passive template match',
    },
  },
  {
    id: 'm-oos-1',
    type: 'subdomain',
    value: 'partner-cdn.other.test',
    foundBy: ['amass'],
    firstSeen: '02:14:07',
    status: 'dropped by scope guard',
    outOfScopeReason: 'dropped by scope guard',
    meta: { rule: 'out-of-scope: *.other.test', dropped: true },
  },
  {
    id: 'm-3',
    type: 'subdomain',
    value: 'auth.example.com',
    foundBy: ['subfinder', 'dnsrecon', 'httpx'],
    firstSeen: '02:14:08',
    status: '302 Found',
    meta: { ip: '192.0.2.22', hsts: true, redirect: '/login', mergedSources: 3 },
  },
  {
    id: 'm-oos-2',
    type: 'subdomain',
    value: 'billing-vendor.thirdparty.example',
    foundBy: ['gau'],
    firstSeen: '02:14:10',
    status: 'dropped by scope guard',
    outOfScopeReason: 'dropped by scope guard',
    meta: { rule: 'out-of-scope: *.thirdparty.example', dropped: true },
  },
  {
    id: 'm-4',
    type: 'subdomain',
    value: 'dev.example.com',
    foundBy: ['subfinder', 'httpx'],
    firstSeen: '02:14:11',
    status: '403 Forbidden',
    meta: { ip: '192.0.2.31', title: 'Restricted', mergedSources: 2 },
  },
  {
    id: 'm-5',
    type: 'dns',
    value: 'vpn.example.com',
    foundBy: ['amass', 'dnsrecon'],
    firstSeen: '02:14:12',
    status: 'A · 192.0.2.40',
    meta: { recordType: 'A', ttl: 300, asn: 'AS64512 (TEST-NET)' },
  },
];

function buildMiniRunRows(domain: DemoTargetDomain): readonly TableAssetRow[] {
  const host = (sub: string) => `${sub}.${domain}`;
  return [
    {
      id: `${domain}-01`,
      type: 'subdomain',
      value: host('www'),
      foundBy: ['subfinder', 'httpx'],
      firstSeen: '00:02s',
      status: '200 OK',
      meta: { ip: '192.0.2.10', tls: 'TLS 1.3', title: 'Storefront' },
    },
    {
      id: `${domain}-02`,
      type: 'subdomain',
      value: host('api'),
      foundBy: ['subfinder', 'httpx'],
      firstSeen: '00:02s',
      status: '200 OK',
      meta: { ip: '192.0.2.11', contentType: 'application/json' },
    },
    {
      id: `${domain}-03`,
      type: 'subdomain',
      value: host('auth'),
      foundBy: ['subfinder', 'httpx'],
      firstSeen: '00:03s',
      status: '302 Found',
      meta: { ip: '192.0.2.12', redirect: '/oauth/login' },
    },
    {
      id: `${domain}-04`,
      type: 'subdomain',
      value: host('cdn'),
      foundBy: ['subfinder', 'httpx'],
      firstSeen: '00:03s',
      status: '200 OK',
      meta: { ip: '192.0.2.13', cacheControl: 'public, max-age=86400' },
    },
    {
      id: `${domain}-05`,
      type: 'subdomain',
      value: host('docs'),
      foundBy: ['subfinder', 'httpx'],
      firstSeen: '00:04s',
      status: '200 OK',
      meta: { ip: '192.0.2.14', title: 'API Reference' },
    },
    {
      id: `${domain}-06`,
      type: 'subdomain',
      value: host('mail'),
      foundBy: ['subfinder'],
      firstSeen: '00:04s',
      status: 'DNS only',
      meta: { recordType: 'MX', priority: 10 },
    },
    {
      id: `${domain}-07`,
      type: 'subdomain',
      value: host('status'),
      foundBy: ['subfinder', 'httpx'],
      firstSeen: '00:05s',
      status: '200 OK',
      meta: { ip: '192.0.2.16', title: 'Service Status' },
    },
    {
      id: `${domain}-08`,
      type: 'http',
      value: host('dev'),
      foundBy: ['subfinder', 'httpx'],
      firstSeen: '00:06s',
      status: '403 Forbidden',
      meta: { ip: '192.0.2.17', server: 'nginx' },
    },
    {
      id: `${domain}-09`,
      type: 'http',
      value: host('beta'),
      foundBy: ['subfinder', 'httpx'],
      firstSeen: '00:07s',
      status: '200 OK',
      meta: { ip: '192.0.2.18', title: 'Beta Preview' },
    },
    {
      id: `${domain}-10`,
      type: 'http',
      value: host('billing'),
      foundBy: ['subfinder', 'httpx'],
      firstSeen: '00:08s',
      status: '301 Moved',
      meta: { ip: '192.0.2.19', hsts: true },
    },
    {
      id: `${domain}-11`,
      type: 'http',
      value: host('staging'),
      foundBy: ['subfinder', 'httpx'],
      firstSeen: '00:08s',
      status: '401 Unauthorized',
      meta: { ip: '192.0.2.20', wwwAuthenticate: 'Basic' },
    },
    {
      id: `${domain}-12`,
      type: 'finding',
      value: `${host('staging-api')}/v1/openapi.json`,
      foundBy: ['subfinder', 'httpx', 'nuclei'],
      firstSeen: '00:11s',
      status: 'Finding · medium',
      isFinding: true,
      meta: {
        template: 'openapi-spec-exposed',
        severity: 'medium',
        statusCode: 200,
        tags: 'exposure,misconfig',
        server: 'your-vps',
      },
    },
  ];
}

function buildMiniRunEvents(domain: DemoTargetDomain): readonly MiniRunStepEvent[] {
  const id = (n: string) => `${domain}-${n}`;
  return [
    {
      atMs: 200,
      nodeId: 'target',
      nodeStatus: 'running',
      logLine: `[scope] validating target ${domain} against exclude rules (0 excluded)`,
      logLevel: 'info',
    },
    {
      atMs: 900,
      nodeId: 'target',
      nodeStatus: 'done',
      logLine: `[agent:your-vps] verified Ed25519 job signature for workflow run #demo`,
      logLevel: 'ok',
    },
    {
      atMs: 1400,
      nodeId: 'subfinder',
      nodeStatus: 'running',
      logLine: `[subfinder@your-vps] passive enumeration started for ${domain} (-silent -all)`,
      logLevel: 'info',
    },
    {
      atMs: 2400,
      nodeId: 'subfinder',
      nodeStatus: 'running',
      logLine: `[subfinder@your-vps] found www.${domain}, api.${domain}, auth.${domain}, cdn.${domain}`,
      revealRowIds: [id('01'), id('02'), id('03'), id('04')],
    },
    {
      atMs: 3600,
      nodeId: 'subfinder',
      nodeStatus: 'done',
      logLine: `[subfinder@your-vps] finished: 12 subdomains (1 out-of-scope host dropped)`,
      logLevel: 'ok',
      revealRowIds: [id('05'), id('06'), id('07')],
    },
    {
      atMs: 4500,
      nodeId: 'httpx',
      nodeStatus: 'running',
      logLine: `[agent:your-vps] httpx binary missing — installing httpx on your-vps (v1.6.10)...`,
      logLevel: 'install',
    },
    {
      atMs: 5800,
      nodeId: 'httpx',
      nodeStatus: 'running',
      logLine: `[agent:your-vps] verified httpx checksum and cached binary; probing 12 hosts (rate 50/s)`,
      logLevel: 'ok',
      revealRowIds: [id('08'), id('09')],
    },
    {
      atMs: 7300,
      nodeId: 'httpx',
      nodeStatus: 'done',
      logLine: `[httpx@your-vps] 11 live HTTP services identified (TLS & status codes recorded)`,
      logLevel: 'ok',
      revealRowIds: [id('10'), id('11')],
    },
    {
      atMs: 8200,
      nodeId: 'nuclei',
      nodeStatus: 'running',
      logLine: `[nuclei@your-vps] running non-intrusive tags (exposure,misconfig,tech) at 25 req/s`,
      logLevel: 'info',
    },
    {
      atMs: 10300,
      nodeId: 'nuclei',
      nodeStatus: 'running',
      logLine: `[nuclei@your-vps] [medium] openapi-spec-exposed -> https://staging-api.${domain}/v1/openapi.json`,
      logLevel: 'finding',
      revealRowIds: [id('12')],
    },
    {
      atMs: 11800,
      nodeId: 'nuclei',
      nodeStatus: 'done',
      logLine: `[run] complete in 12.0s · 12 assets recorded · 1 finding flagged for review`,
      logLevel: 'ok',
    },
  ];
}

export const MINI_RUN_DATASETS: Readonly<Record<DemoTargetDomain, MiniRunDataset>> = {
  'acme-store.example': {
    domain: 'acme-store.example',
    label: 'acme-store.example',
    scopeSummary: 'Fictional retail target · RFC 2606 .example',
    rows: buildMiniRunRows('acme-store.example'),
    events: buildMiniRunEvents('acme-store.example'),
  },
  'northwind.test': {
    domain: 'northwind.test',
    label: 'northwind.test',
    scopeSummary: 'Fictional SaaS target · RFC 6761 .test',
    rows: buildMiniRunRows('northwind.test'),
    events: buildMiniRunEvents('northwind.test'),
  },
  'example.com': {
    domain: 'example.com',
    label: 'example.com',
    scopeSummary: 'IANA reserved documentation domain',
    rows: buildMiniRunRows('example.com'),
    events: buildMiniRunEvents('example.com'),
  },
};

export const MINI_RUN_DURATION_MS = 12000;
