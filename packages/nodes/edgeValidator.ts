import type { PortType } from '../../src/shared/types';
import type { CanonicalItemType } from './schema';

/**
 * Part B6 — Canonical Item Types & Strict Edge Validation.
 *
 * Maps legacy ReconFlow PortTypes to canonical item types while preserving
 * backward compatibility with existing graphs and tests.
 */
export const PORT_TYPE_TO_CANONICAL: Record<PortType, CanonicalItemType | 'any'> = {
  any: 'any',
  trigger: 'trigger',
  domains: 'domain',
  hosts: 'host',
  urls: 'url',
  ips: 'host',
  dns_records: 'host',
  emails: 'finding',
  findings: 'finding',
  graph: 'host',
  endpoints: 'endpoint',
  params: 'param',
  ports: 'port',
  tech: 'tech',
  secrets: 'secret',
  screenshots: 'screenshot',
  asns: 'asn',
};

export const CANONICAL_TO_PORT_TYPE: Record<CanonicalItemType, PortType> = {
  trigger: 'trigger',
  domain: 'domains',
  host: 'hosts',
  url: 'urls',
  endpoint: 'endpoints',
  param: 'params',
  port: 'ports',
  tech: 'tech',
  finding: 'findings',
  secret: 'secrets',
  screenshot: 'screenshots',
  asn: 'asns',
};

export interface EdgeCompatibilityResult {
  compatible: boolean;
  adapterUsed?: string;
  reason?: string;
  suggestion?: string;
}

/**
 * Explicit, documented type adapters allowed between canonical types (Part B6).
 * Connections not matching identical types or an explicit adapter are refused
 * with a clear explanation instead of silently coercing values.
 */
const EXPLICIT_ADAPTERS: Record<string, { label: string; allowedTargets?: Set<string> }> = {
  'domain->host': { label: 'domain -> host (hostname normalization)' },
  'host->domain': { label: 'host -> domain (extract apex/FQDN host)' },
  'url->host': { label: 'url -> host (extract hostname from URL)' },
  'url->domain': { label: 'url -> domain (extract hostname from URL)' },
  'url->endpoint': { label: 'url -> endpoint (URL path & method)' },
  'endpoint->url': { label: 'endpoint -> url (full endpoint URL)' },
  'param->url': { label: 'param -> url (parameterized URL)' },
  'url->param': { label: 'url -> param (extract query parameters)' },
  'port->host': { label: 'port -> host (host:port target)' },
  'port->url': { label: 'port -> url (HTTP/HTTPS probe on open port)' },
  'asn->domain': { label: 'asn -> domain (CIDR/org targets)' },
  'asn->host': { label: 'asn -> host (CIDR/IP targets)' },
};

/**
 * Special nodes that act as explicit type-bridging adapters (e.g. `httpx`
 * converts `domain`/`host`/`port` -> `url`, `unfurl` extracts `domain`/`host`/`param` from `url`).
 */
const ADAPTER_NODE_INPUTS: Record<string, Set<CanonicalItemType>> = {
  target: new Set(['trigger']),
  httpx: new Set(['domain', 'host', 'url', 'port']),
  dnsx: new Set(['domain', 'host']),
  naabu: new Set(['domain', 'host', 'asn']),
  nmap: new Set(['domain', 'host', 'port', 'asn']),
  katana: new Set(['host', 'url']),
  gau: new Set(['domain', 'host']),
  waybackurls: new Set(['domain', 'host']),
  waymore: new Set(['domain', 'host']),
  paramspider: new Set(['domain', 'host']),
  nuclei: new Set(['host', 'url', 'endpoint', 'port']),
  js_finder: new Set(['host', 'url']),
  subjs: new Set(['host', 'url']),
  getjs: new Set(['host', 'url']),
  linkfinder: new Set(['url', 'endpoint']),
  secretfinder: new Set(['url', 'endpoint']),
  webanalyze: new Set(['host', 'url']),
  wafw00f: new Set(['host', 'url']),
  gowitness: new Set(['host', 'url']),
  subzy: new Set(['domain', 'host']),
  socialhunter: new Set(['host', 'url']),
  nikto: new Set(['host', 'url', 'port']),
  arjun: new Set(['url', 'endpoint']),
  uro: new Set(['url', 'endpoint', 'param']),
  gf: new Set(['url', 'endpoint', 'param']),
  unfurl: new Set(['url', 'endpoint', 'param']),
  cloud_enum: new Set(['domain', 'host', 'asn']),
  s3scanner: new Set(['domain', 'host']),
};

export function validateTypedEdge(params: {
  sourcePortType: PortType;
  targetPortType: PortType;
  sourceNodeType?: string;
  targetNodeType?: string;
  sourceLabel?: string;
  targetLabel?: string;
}): EdgeCompatibilityResult {
  const { sourcePortType, targetPortType, targetNodeType, sourceLabel, targetLabel } = params;

  // Trigger ports strictly feed Target nodes (or trigger-accepting ports) so targets always pass scope validation
  if (sourcePortType === 'trigger') {
    if (targetPortType === 'trigger' || targetNodeType === 'target') {
      return { compatible: true };
    }
    return {
      compatible: false,
      reason: `Trigger "${sourceLabel ?? 'Trigger'}" cannot connect directly to "${targetLabel ?? targetPortType}".`,
      suggestion: 'Connect triggers into a Target node first so targets are validated against workflow Scope.',
    };
  }
  if (targetPortType === 'trigger') {
    return {
      compatible: false,
      reason: `Cannot connect: "${targetLabel ?? 'Target'}" input port expects a Trigger event, not "${sourcePortType}".`,
      suggestion: 'Connect a Trigger node (Manual, Schedule, Webhook, or Telegram) to this input.',
    };
  }

  // Utility / generic nodes (`any`) accept or forward any canonical item type
  if (sourcePortType === 'any' || targetPortType === 'any') {
    return { compatible: true };
  }

  // Exact PortType match
  if (sourcePortType === targetPortType) {
    return { compatible: true };
  }

  const srcCanonical = PORT_TYPE_TO_CANONICAL[sourcePortType];
  const dstCanonical = PORT_TYPE_TO_CANONICAL[targetPortType];

  if (srcCanonical === 'any' || dstCanonical === 'any') {
    return { compatible: true };
  }

  if (srcCanonical === dstCanonical) {
    return { compatible: true };
  }

  // Check if target node explicitly declares acceptance for srcCanonical (e.g. httpx accepting domain -> url)
  if (targetNodeType && ADAPTER_NODE_INPUTS[targetNodeType]?.has(srcCanonical)) {
    return {
      compatible: true,
      adapterUsed: `${srcCanonical} -> ${targetNodeType}`,
    };
  }

  // Special refusal rule from B6: domain cannot directly connect to URL-only tools without httpx
  const adapterKey = `${srcCanonical}->${dstCanonical}`;
  if (adapterKey === 'domain->url') {
    return {
      compatible: false,
      reason: `Cannot connect "${sourceLabel ?? srcCanonical}" (${srcCanonical}) directly to "${targetLabel ?? dstCanonical}" (${dstCanonical}): ${dstCanonical} tools require live HTTP/HTTPS URLs.`,
      suggestion: 'Insert an httpx node in between to probe domains into live URLs (domain -> url).',
    };
  }

  const adapter = EXPLICIT_ADAPTERS[adapterKey];
  if (adapter) {
    return {
      compatible: true,
      adapterUsed: adapter.label,
    };
  }

  return {
    compatible: false,
    reason: `Incompatible edge: "${sourceLabel ?? sourcePortType}" outputs "${srcCanonical}", which cannot feed "${targetLabel ?? targetPortType}" (expects "${dstCanonical}").`,
    suggestion:
      srcCanonical === 'domain' && (dstCanonical === 'endpoint' || dstCanonical === 'param')
        ? 'Connect through httpx or a URL harvester (gau / waybackurls / katana) first.'
        : 'Insert a Filter, JavaScript, or explicit adapter node (such as httpx or unfurl) between these nodes.',
  };
}
