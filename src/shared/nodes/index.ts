import type { NodeCategory, PortType, ReconNodePlugin, ToolSpec } from '../types';
import { targetNode, scopeGuardNode } from './inputNodes';
import { subfinderNode, amassNode, dnsreconNode, theHarvesterNode, gauNode } from './reconNodes';
import { nucleiNode } from './scanNodes';
import { javascriptNode, filterNode, mergeNode, sortLimitNode, httpxNode } from './transformNodes';
import { exportNode, webhookNode, saveWorkspaceNode } from './outputNodes';

export const NODE_CATEGORIES: NodeCategory[] = ['Input', 'Recon', 'Scan', 'Transform', 'Output'];

// Type-erased registry storing all plugins cleanly without `any`
export const NODE_REGISTRY: Record<string, ReconNodePlugin<Record<string, unknown>>> = {
  target: targetNode as unknown as ReconNodePlugin<Record<string, unknown>>,
  scope_guard: scopeGuardNode as unknown as ReconNodePlugin<Record<string, unknown>>,
  subfinder: subfinderNode as unknown as ReconNodePlugin<Record<string, unknown>>,
  amass: amassNode as unknown as ReconNodePlugin<Record<string, unknown>>,
  dnsrecon: dnsreconNode as unknown as ReconNodePlugin<Record<string, unknown>>,
  theharvester: theHarvesterNode as unknown as ReconNodePlugin<Record<string, unknown>>,
  gau: gauNode as unknown as ReconNodePlugin<Record<string, unknown>>,
  nuclei: nucleiNode as unknown as ReconNodePlugin<Record<string, unknown>>,
  javascript: javascriptNode as unknown as ReconNodePlugin<Record<string, unknown>>,
  filter: filterNode as unknown as ReconNodePlugin<Record<string, unknown>>,
  merge: mergeNode as unknown as ReconNodePlugin<Record<string, unknown>>,
  sort_limit: sortLimitNode as unknown as ReconNodePlugin<Record<string, unknown>>,
  httpx: httpxNode as unknown as ReconNodePlugin<Record<string, unknown>>,
  export: exportNode as unknown as ReconNodePlugin<Record<string, unknown>>,
  webhook: webhookNode as unknown as ReconNodePlugin<Record<string, unknown>>,
  save_workspace: saveWorkspaceNode as unknown as ReconNodePlugin<Record<string, unknown>>,
};

export const ALL_NODE_PLUGINS: ReconNodePlugin<Record<string, unknown>>[] = Object.values(NODE_REGISTRY);

export const TOOL_SPECS: Record<string, ToolSpec> = Object.fromEntries(
  ALL_NODE_PLUGINS.filter((n) => n.tool).map((n) => [n.tool!.binary, n.tool!]),
);

export const CORE_TOOL_BINARIES = [
  'subfinder',
  'amass',
  'gau',
  'nuclei',
  'httpx',
  'dnsrecon',
  'theHarvester',
] as const;

export function getNodePlugin(type: string): ReconNodePlugin<Record<string, unknown>> | undefined {
  return NODE_REGISTRY[type];
}

/**
 * Port type compatibility matrix.
 * `any` connects to everything; `domains` feeds `hosts`, `hosts` feeds `urls`/`domains` where compatible.
 */
const COMPAT_MATRIX: Record<PortType, Set<PortType>> = {
  any: new Set(['any', 'domains', 'hosts', 'urls', 'ips', 'dns_records', 'emails', 'findings', 'graph']),
  domains: new Set(['any', 'domains', 'hosts']),
  hosts: new Set(['any', 'hosts', 'domains', 'urls']),
  urls: new Set(['any', 'urls']),
  ips: new Set(['any', 'ips', 'hosts']),
  dns_records: new Set(['any', 'dns_records', 'hosts', 'ips']),
  emails: new Set(['any', 'emails']),
  findings: new Set(['any', 'findings']),
  graph: new Set(['any', 'graph']),
};

export function arePortTypesCompatible(sourceType: PortType, targetType: PortType): boolean {
  if (sourceType === 'any' || targetType === 'any') return true;
  return COMPAT_MATRIX[sourceType]?.has(targetType) ?? false;
}
