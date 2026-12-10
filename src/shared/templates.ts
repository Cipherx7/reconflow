import quickReconJson from '../../templates/quick-recon.json';
import passiveSubdomainFusionJson from '../../templates/passive-subdomain-fusion.json';
import classicMethodologyJson from '../../templates/classic-methodology.json';
import fullMethodologyFlowJson from '../../templates/full-methodology-flow.json';
import jsArcheologyJson from '../../templates/js-archeology.json';
import endpointParameterMiningJson from '../../templates/endpoint-parameter-mining.json';
import takeoverHijackCheckJson from '../../templates/takeover-hijack-check.json';
import cloudEdgeReconJson from '../../templates/cloud-edge-recon.json';
import orgAsnIntelJson from '../../templates/org-asn-intel.json';
import visualTriageJson from '../../templates/visual-triage.json';
import { getNodePlugin } from './nodes';
import { WorkflowTemplateFileSchema, type WorkflowTemplateFile } from './templateSchema';
import type { ScopeConfig, WorkflowTemplate } from './types';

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

const RAW_BUILTIN_TEMPLATES: unknown[] = [
  classicMethodologyJson,
  passiveSubdomainFusionJson,
  quickReconJson,
  fullMethodologyFlowJson,
  jsArcheologyJson,
  endpointParameterMiningJson,
  takeoverHijackCheckJson,
  cloudEdgeReconJson,
  orgAsnIntelJson,
  visualTriageJson,
];

export const BUILTIN_TEMPLATE_FILES: WorkflowTemplateFile[] = RAW_BUILTIN_TEMPLATES.map((raw, idx) => {
  const parsed = WorkflowTemplateFileSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(
      `Invalid built-in template at index ${idx}: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`,
    );
  }
  return parsed.data;
});

/** Legacy template ID aliases preserved for backwards compatibility */
export const LEGACY_TEMPLATE_ID_MAP: Record<string, string> = {
  'tpl-full-recon': 'classic-methodology',
  'tpl-passive-sweep': 'passive-subdomain-fusion',
  'tpl-url-param-hunt': 'endpoint-parameter-mining',
  'tpl-continuous-monitor': 'quick-recon',
};

function hydrateTemplate(
  file: WorkflowTemplateFile,
  primaryServerId: string | null,
): WorkflowTemplate {
  return {
    id: file.id,
    templateVersion: file.templateVersion,
    name: file.name,
    category: file.category,
    difficulty: file.difficulty,
    description: file.description,
    estimatedTime: file.estimatedTime,
    riskSummary: file.riskSummary,
    stages: file.stages,
    requiredTools: file.requiredTools,
    requiredApiKeys: file.requiredApiKeys,
    parameters: file.parameters,
    stageGroups: file.stageGroups,
    notes: file.notes,
    scope: {
      inScope: [...file.scope.inScope],
      outOfScope: [...file.scope.outOfScope],
      notes: file.scope.notes,
      authorized: false,
      authorizedAt: null,
      authorizedBy: null,
    },
    nodes: file.nodes.map((n) => {
      const plugin = getNodePlugin(n.data.type);
      return {
        id: n.id,
        type: 'reconNode',
        position: { ...n.position },
        data: {
          type: n.data.type,
          label: n.data.label,
          serverId: plugin?.requiresServer ? primaryServerId : null,
          config: { ...(plugin?.defaultConfig ?? {}), ...(n.data.config ?? {}) },
        },
      };
    }),
    edges: file.edges.map((e) => ({ ...e })),
  };
}

export function buildTemplates(
  primaryServerId: string | null = null,
  _secondaryServerId: string | null = null,
): WorkflowTemplate[] {
  return BUILTIN_TEMPLATE_FILES.map((file) => hydrateTemplate(file, primaryServerId));
}

export function findTemplateById(
  id: string,
  primaryServerId: string | null = null,
): WorkflowTemplate | undefined {
  const canonicalId = LEGACY_TEMPLATE_ID_MAP[id] ?? id;
  const found = BUILTIN_TEMPLATE_FILES.find((f) => f.id === canonicalId);
  return found ? hydrateTemplate(found, primaryServerId) : undefined;
}
