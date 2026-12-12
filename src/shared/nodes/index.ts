import type { NodeCategory, PaletteCategory, PortType, ReconNodePlugin, ToolSpec } from '../types';
import {
  ALL_NODE_MANIFESTS,
  NODE_MANIFEST_REGISTRY,
  getNodeManifest,
  manifestToReconPlugin,
} from '../../../packages/nodes/registry';
import { PALETTE_CATEGORIES } from '../../../packages/nodes/schema';
import { validateTypedEdge, type EdgeCompatibilityResult } from '../../../packages/nodes/edgeValidator';
import { targetNode, scopeGuardNode } from './inputNodes';
import { javascriptNode, filterNode, mergeNode, sortLimitNode } from './transformNodes';
import { exportNode, webhookNode, saveWorkspaceNode } from './outputNodes';

export const NODE_CATEGORIES: NodeCategory[] = ['Trigger', 'Input', 'Recon', 'Scan', 'Transform', 'Output'];
export const NODE_PALETTE_CATEGORIES: PaletteCategory[] = [...PALETTE_CATEGORIES];

// Preserve exact legacy plugin runtime objects for local nodes while enriching them with
// manifest riskClass + paletteCategory, and build ALL tool nodes directly from manifests.
const LEGACY_LOCAL_PLUGINS: Record<string, ReconNodePlugin<Record<string, unknown>>> = {
  target: targetNode as unknown as ReconNodePlugin<Record<string, unknown>>,
  scope_guard: scopeGuardNode as unknown as ReconNodePlugin<Record<string, unknown>>,
  javascript: javascriptNode as unknown as ReconNodePlugin<Record<string, unknown>>,
  filter: filterNode as unknown as ReconNodePlugin<Record<string, unknown>>,
  merge: mergeNode as unknown as ReconNodePlugin<Record<string, unknown>>,
  sort_limit: sortLimitNode as unknown as ReconNodePlugin<Record<string, unknown>>,
  export: exportNode as unknown as ReconNodePlugin<Record<string, unknown>>,
  webhook: webhookNode as unknown as ReconNodePlugin<Record<string, unknown>>,
  save_workspace: saveWorkspaceNode as unknown as ReconNodePlugin<Record<string, unknown>>,
};

export const NODE_REGISTRY: Record<string, ReconNodePlugin<Record<string, unknown>>> = Object.fromEntries(
  ALL_NODE_MANIFESTS.map((manifest) => {
    const generated = manifestToReconPlugin(manifest);
    const localOverride = LEGACY_LOCAL_PLUGINS[manifest.id];
    if (localOverride) {
      return [
        manifest.id,
        {
          ...localOverride,
          paletteCategory: manifest.category,
          riskClass: manifest.riskClass,
          executionKind: manifest.executionKind,
          isTrigger: manifest.isTrigger,
          comingSoon: manifest.comingSoon,
          configSchema: generated.configSchema,
          defaultConfig: { ...localOverride.defaultConfig, ...generated.defaultConfig },
          fields: generated.fields,
          inputs: manifest.id === 'target' ? generated.inputs : localOverride.inputs,
          summarizeConfig: manifest.summarizeConfig ?? localOverride.summarizeConfig,
        },
      ];
    }
    return [manifest.id, generated];
  }),
);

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

export const ALL_TOOL_BINARIES: string[] = Array.from(
  new Set(ALL_NODE_MANIFESTS.filter((m) => m.binary).map((m) => m.binary!)),
);

export function getNodePlugin(type: string): ReconNodePlugin<Record<string, unknown>> | undefined {
  return NODE_REGISTRY[type];
}

export { getNodeManifest, ALL_NODE_MANIFESTS, NODE_MANIFEST_REGISTRY };

/**
 * Port type compatibility check backed by strict canonical item types & explicit adapters (Part B6).
 */
export function arePortTypesCompatible(
  sourceType: PortType,
  targetType: PortType,
  context?: { sourceNodeType?: string; targetNodeType?: string; sourceLabel?: string; targetLabel?: string },
): boolean {
  return validateTypedEdge({
    sourcePortType: sourceType,
    targetPortType: targetType,
    sourceNodeType: context?.sourceNodeType,
    targetNodeType: context?.targetNodeType,
    sourceLabel: context?.sourceLabel,
    targetLabel: context?.targetLabel,
  }).compatible;
}

export function checkEdgeCompatibility(
  sourceType: PortType,
  targetType: PortType,
  context?: { sourceNodeType?: string; targetNodeType?: string; sourceLabel?: string; targetLabel?: string },
): EdgeCompatibilityResult {
  return validateTypedEdge({
    sourcePortType: sourceType,
    targetPortType: targetType,
    sourceNodeType: context?.sourceNodeType,
    targetNodeType: context?.targetNodeType,
    sourceLabel: context?.sourceLabel,
    targetLabel: context?.targetLabel,
  });
}
