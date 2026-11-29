import { hashJsCode } from './envelope';
import { getNodePlugin } from './nodes';
import { JS_SNIPPETS } from './nodes/transformNodes';
import type { ScopeConfig, WorkflowEdgeInstance, WorkflowNodeInstance, WorkflowTemplate } from './types';

function mkNode(
  id: string,
  type: string,
  x: number,
  y: number,
  serverId: string | null,
  configOverrides?: Record<string, unknown>,
  labelOverride?: string,
): WorkflowNodeInstance {
  const plugin = getNodePlugin(type);
  return {
    id,
    type: 'reconNode',
    position: { x, y },
    data: {
      type,
      label: labelOverride ?? plugin?.label ?? type,
      serverId,
      config: { ...(plugin?.defaultConfig ?? {}), ...(configOverrides ?? {}) },
    },
  };
}

function mkEdge(source: string, target: string, sourceHandle = 'out', targetHandle = 'in'): WorkflowEdgeInstance {
  return {
    id: `e-${source}-${target}`,
    source,
    sourceHandle,
    target,
    targetHandle,
  };
}

export function createDefaultScope(): ScopeConfig {
  return {
    inScope: ['*.example.com', 'example.com'],
    outOfScope: ['admin.example.com', 'billing.example.com'],
    notes: 'Authorized reconnaissance scope for example.com assets. Non-intrusive enumeration only.',
    authorized: false,
    authorizedAt: null,
    authorizedBy: null,
  };
}

export function buildTemplates(
  primaryServerId: string | null = null,
  secondaryServerId: string | null = null,
): WorkflowTemplate[] {
  return [
    {
      id: 'tpl-full-recon',
      name: 'Full recon',
      category: 'Comprehensive',
      description:
        'Multi-source subdomain sweep, DNS records, historical URLs, noise filtering, non-intrusive nuclei checks, and Markdown report.',
      estimatedTime: '4–10 min',
      scope: createDefaultScope(),
      nodes: [
        mkNode('n1', 'target', 40, 220, null, { targets: 'example.com' }),
        mkNode('n2', 'subfinder', 300, 60, primaryServerId, { rateLimit: 50, recursive: false }),
        mkNode('n3', 'amass', 300, 200, primaryServerId, { mode: 'passive', emitGraph: true }),
        mkNode('n4', 'dnsrecon', 300, 340, secondaryServerId, { scanType: 'std', threads: 10 }),
        mkNode('n5', 'merge', 560, 200, null, { dedupeBy: 'key', trackSources: true }),
        mkNode('n6', 'httpx', 820, 200, primaryServerId, { threads: 30, techDetect: true, title: true }),
        mkNode('n7', 'gau', 1080, 100, primaryServerId, { threads: 5, includeSubs: true }),
        mkNode('n8', 'filter', 1340, 100, null, {
          action: 'keep',
          field: 'value',
          operator: 'not_regex',
          pattern: '\\.(png|jpg|jpeg|gif|css|svg|ico|woff2?)$',
        }),
        mkNode('n9', 'nuclei', 1080, 300, primaryServerId, {
          tags: 'exposure,misconfig,tech,cve',
          excludeTags: 'dos,fuzz,intrusive,brute-force,exploit',
          severity: 'low,medium,high,critical',
          rateLimit: 75,
        }),
        mkNode('n10', 'export', 1600, 200, null, { format: 'markdown', filename: 'full-recon-report' }),
      ],
      edges: [
        mkEdge('n1', 'n2'),
        mkEdge('n1', 'n3'),
        mkEdge('n1', 'n4'),
        mkEdge('n2', 'n5'),
        mkEdge('n3', 'n5'),
        mkEdge('n4', 'n5'),
        mkEdge('n5', 'n6'),
        mkEdge('n6', 'n7'),
        mkEdge('n7', 'n8'),
        mkEdge('n6', 'n9'),
        mkEdge('n8', 'n10'),
        mkEdge('n9', 'n10'),
      ],
    },
    {
      id: 'tpl-passive-sweep',
      name: 'Passive subdomain sweep',
      category: 'Discovery',
      description:
        'Zero-touch passive discovery combining subfinder, amass passive, and theHarvester, merged and resolved with httpx.',
      estimatedTime: '2–4 min',
      scope: createDefaultScope(),
      nodes: [
        mkNode('p1', 'target', 40, 200, null, { targets: 'example.com' }),
        mkNode('p2', 'subfinder', 300, 60, primaryServerId, { rateLimit: 50 }),
        mkNode('p3', 'amass', 300, 200, primaryServerId, { mode: 'passive', emitGraph: true }),
        mkNode('p4', 'theharvester', 300, 340, primaryServerId, { sources: 'crtsh,rapiddns,otx', limit: 200 }),
        mkNode('p5', 'merge', 570, 200, null, { dedupeBy: 'key', trackSources: true }),
        mkNode('p6', 'httpx', 840, 200, primaryServerId, { threads: 30, statusCode: true, title: true, techDetect: true }),
        mkNode('p7', 'export', 1110, 200, null, { format: 'csv', filename: 'passive-subdomains' }),
      ],
      edges: [
        mkEdge('p1', 'p2'),
        mkEdge('p1', 'p3'),
        mkEdge('p1', 'p4'),
        mkEdge('p2', 'p5'),
        mkEdge('p3', 'p5'),
        mkEdge('p4', 'p5'),
        mkEdge('p5', 'p6'),
        mkEdge('p6', 'p7'),
      ],
    },
    {
      id: 'tpl-url-param-hunt',
      name: 'URL and parameter hunt',
      category: 'Web Surface',
      description:
        'Enumerate subdomains, verify live web hosts, pull archived URLs with gau, and run sandboxed JavaScript to extract query parameters and JS bundles.',
      estimatedTime: '3–6 min',
      scope: createDefaultScope(),
      nodes: [
        mkNode('u1', 'target', 40, 180, null, { targets: 'example.com' }),
        mkNode('u2', 'subfinder', 300, 180, primaryServerId, { rateLimit: 50 }),
        mkNode('u3', 'httpx', 560, 180, primaryServerId, { threads: 30, statusCode: true, techDetect: true }),
        mkNode('u4', 'gau', 820, 180, primaryServerId, { threads: 5, includeSubs: true }),
        mkNode(
          'u5',
          'javascript',
          1080,
          100,
          null,
          {
            code: JS_SNIPPETS[0]!.code,
            timeoutMs: 5000,
            validationState: 'valid',
            validatedCodeHash: hashJsCode(JS_SNIPPETS[0]!.code),
          },
          'Extract params',
        ),
        mkNode(
          'u6',
          'javascript',
          1080,
          270,
          null,
          {
            code: JS_SNIPPETS[3]!.code,
            timeoutMs: 5000,
            validationState: 'valid',
            validatedCodeHash: hashJsCode(JS_SNIPPETS[3]!.code),
          },
          'Extract JS files',
        ),
        mkNode('u7', 'export', 1350, 180, null, { format: 'json', filename: 'url-param-inventory' }),
      ],
      edges: [
        mkEdge('u1', 'u2'),
        mkEdge('u2', 'u3'),
        mkEdge('u3', 'u4'),
        mkEdge('u4', 'u5'),
        mkEdge('u4', 'u6'),
        mkEdge('u5', 'u7'),
        mkEdge('u6', 'u7'),
      ],
    },
    {
      id: 'tpl-continuous-monitor',
      name: 'Continuous monitor',
      category: 'Monitoring',
      description:
        'Scheduled passive sweep with scope guard, workspace baseline diffing, and notifications fired only on newly discovered assets or findings.',
      estimatedTime: 'Scheduled (daily)',
      scope: createDefaultScope(),
      nodes: [
        mkNode('m1', 'target', 40, 180, null, { targets: 'example.com' }),
        mkNode('m2', 'scope_guard', 290, 180, null, { strict: true, extraOutOfScope: 'admin.example.com' }),
        mkNode('m3', 'subfinder', 540, 180, primaryServerId, { rateLimit: 30 }),
        mkNode('m4', 'httpx', 790, 180, primaryServerId, { threads: 20, statusCode: true, title: true }),
        mkNode('m5', 'save_workspace', 1040, 180, null, { label: 'daily-baseline', computeDiff: true }),
        mkNode('m6', 'webhook', 1300, 180, null, { channel: 'slack', onlyNewFindings: true, minSeverity: 'low' }),
      ],
      edges: [
        mkEdge('m1', 'm2'),
        mkEdge('m2', 'm3'),
        mkEdge('m3', 'm4'),
        mkEdge('m4', 'm5'),
        mkEdge('m5', 'm6'),
      ],
    },
  ];
}
