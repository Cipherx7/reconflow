import { z } from 'zod';
import { getNodeManifest, NODE_MANIFEST_REGISTRY } from '../../packages/nodes/registry';
import { deriveZodSchemaFromManifest } from '../../packages/nodes/commandBuilder';
import { StageGroupSchema } from './schemas';
import type { WorkflowGraph, WorkflowTemplate } from './types';

export const TEMPLATE_IMPORT_MAX_BYTES = 256 * 1024; // 256 KiB

export const TemplateParameterSchema = z.object({
  key: z.string().min(1).max(64),
  label: z.string().min(1).max(80),
  description: z.string().max(300).optional(),
  required: z.boolean().default(true),
  defaultValue: z.string().max(500).default(''),
});

export const TemplateNodeSchema = z.object({
  id: z.string().min(1).max(64),
  type: z.literal('reconNode').default('reconNode'),
  position: z.object({ x: z.number(), y: z.number() }),
  data: z.object({
    type: z.string().min(1).max(64),
    label: z.string().min(1).max(120),
    serverId: z.string().nullable().default(null),
    config: z.record(z.string(), z.unknown()).default({}),
  }),
});

export const TemplateEdgeSchema = z.object({
  id: z.string().min(1).max(80),
  source: z.string().min(1).max(64),
  sourceHandle: z.string().max(32).optional().default('out'),
  target: z.string().min(1).max(64),
  targetHandle: z.string().max(32).optional().default('in'),
});

export const WorkflowTemplateFileSchema = z.object({
  schemaVersion: z.literal(1),
  templateVersion: z.string().regex(/^\d+\.\d+\.\d+$/, 'templateVersion must be semver (e.g. 1.0.0)'),
  id: z.string().min(2).max(80).regex(/^[a-z0-9-]+$/, 'Template id must be lowercase alphanumeric + hyphens'),
  name: z.string().min(2).max(120),
  description: z.string().min(5).max(1000),
  category: z.string().min(2).max(60),
  difficulty: z.enum(['beginner', 'intermediate', 'advanced']),
  estimatedTime: z.string().min(2).max(40),
  riskSummary: z.enum(['passive', 'active-light', 'third-party']),
  stages: z.array(z.string().min(1).max(80)).min(1),
  requiredTools: z.array(z.string().min(1).max(64)).default([]),
  requiredApiKeys: z.array(z.string().min(1).max(64)).default([]),
  parameters: z.array(TemplateParameterSchema).default([]),
  stageGroups: z.array(StageGroupSchema).max(20).optional(),
  notes: z.string().max(2000).optional(),
  scope: z.object({
    inScope: z.array(z.string()).default(['*.example.com', 'example.com']),
    outOfScope: z.array(z.string()).default([]),
    notes: z.string().default('Authorized reconnaissance only.'),
    authorized: z.literal(false).default(false),
    authorizedAt: z.null().default(null),
    authorizedBy: z.null().default(null),
  }),
  nodes: z.array(TemplateNodeSchema).min(1).max(120),
  edges: z.array(TemplateEdgeSchema).max(300),
});

export type WorkflowTemplateFile = z.infer<typeof WorkflowTemplateFileSchema>;

export interface TemplateImportValidationResult {
  ok: boolean;
  template?: WorkflowTemplate;
  errors: string[];
  safetyWarnings: string[];
  jsNodesToReview: Array<{ id: string; label: string; code: string }>;
}

const JS_META_ALLOWED_KEYS = new Set([
  'code',
  'timeoutMs',
  'validationState',
  'validatedCodeHash',
  'lastValidationErrors',
  'lastValidationSummary',
  'pinnedInput',
  'pinnedOutput',
]);

/**
 * Strictly validates an imported or bundled template JSON string:
 * - Caps size at 256 KiB
 * - Rejects unknown node types & unknown config options
 * - Flags safety overrides (nuclei safeMode=false, third-party enabled, rate > max)
 * - Extracts JavaScript node code for mandatory human review
 */
export function validateImportedTemplate(
  rawJson: string,
  opts?: { allowUnsafeOverrides?: boolean },
): TemplateImportValidationResult {
  const byteLen = new TextEncoder().encode(rawJson).length;
  if (byteLen > TEMPLATE_IMPORT_MAX_BYTES) {
    return {
      ok: false,
      errors: [`Template exceeds maximum allowed size (${TEMPLATE_IMPORT_MAX_BYTES / 1024} KiB).`],
      safetyWarnings: [],
      jsNodesToReview: [],
    };
  }

  let parsedRaw: unknown;
  try {
    parsedRaw = JSON.parse(rawJson);
  } catch (err) {
    return {
      ok: false,
      errors: [`Invalid JSON: ${err instanceof Error ? err.message : 'parse error'}`],
      safetyWarnings: [],
      jsNodesToReview: [],
    };
  }

  const struct = WorkflowTemplateFileSchema.safeParse(parsedRaw);
  if (!struct.success) {
    return {
      ok: false,
      errors: struct.error.issues.map((i) => `${i.path.join('.') || 'root'}: ${i.message}`),
      safetyWarnings: [],
      jsNodesToReview: [],
    };
  }

  const data = struct.data;
  const errors: string[] = [];
  const safetyWarnings: string[] = [];
  const jsNodesToReview: Array<{ id: string; label: string; code: string }> = [];

  for (const node of data.nodes) {
    const manifest = getNodeManifest(node.data.type);
    if (!manifest) {
      errors.push(`Unknown or excluded node type "${node.data.type}" in node "${node.id}".`);
      continue;
    }

    const allowedKeys = new Set(manifest.options.map((o) => o.key));
    if (node.data.type === 'javascript') {
      for (const k of JS_META_ALLOWED_KEYS) allowedKeys.add(k);
    }

    for (const cfgKey of Object.keys(node.data.config)) {
      if (!allowedKeys.has(cfgKey)) {
        errors.push(`Unknown option "${cfgKey}" on node "${node.id}" (${node.data.type}).`);
      }
    }

    // Check rate/safety limits explicitly before Zod validation
    for (const opt of manifest.options) {
      if (opt.type === 'int' && opt.range?.max !== undefined && cfgKeyDefined(node.data.config, opt.key)) {
        const num = Number(node.data.config[opt.key]);
        if (Number.isFinite(num) && num > opt.range.max) {
          safetyWarnings.push(
            `Node "${node.data.label}" (${node.data.type}) sets ${opt.key}=${num}, exceeding max cap ${opt.range.max}.`,
          );
          errors.push(`Option "${opt.key}" on node "${node.id}" exceeds maximum allowed value (${opt.range.max}).`);
        }
      }
    }

    if (node.data.type === 'nuclei' && node.data.config.safeMode === false) {
      safetyWarnings.push(
        `Node "${node.data.label}" has Nuclei Safe Mode disabled. Templates must ship with Safe Mode enabled.`,
      );
      if (!opts?.allowUnsafeOverrides) {
        errors.push(`Nuclei Safe Mode cannot be disabled inside a template ("${node.id}").`);
      }
    }

    if (
      manifest.riskClass === 'third-party' &&
      (node.data.config.confirmThirdPartyProbe === true || node.data.config.thirdPartyConfirmed === true)
    ) {
      safetyWarnings.push(
        `Node "${node.data.label}" (${node.data.type}) pre-enables third-party cloud enumeration without user confirmation.`,
      );
      if (!opts?.allowUnsafeOverrides) {
        errors.push(
          `Third-party node "${node.data.type}" must be OFF by default (confirmThirdPartyProbe: false) in templates.`,
        );
      }
    }

    const schema = deriveZodSchemaFromManifest(manifest);
    const cfgCheck = schema.safeParse(node.data.config);
    if (!cfgCheck.success) {
      errors.push(
        `Invalid config on node "${node.id}" (${node.data.type}): ${cfgCheck.error.issues[0]?.message ?? 'schema mismatch'}`,
      );
    }

    if (node.data.type === 'javascript') {
      const code = String(node.data.config.code ?? '');
      jsNodesToReview.push({ id: node.id, label: node.data.label, code });
    }
  }

  // Validate edges reference existing nodes
  const nodeIds = new Set(data.nodes.map((n) => n.id));
  for (const edge of data.edges) {
    if (!nodeIds.has(edge.source) || !nodeIds.has(edge.target)) {
      errors.push(`Edge "${edge.id}" references a missing node (${edge.source} -> ${edge.target}).`);
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors, safetyWarnings, jsNodesToReview };
  }

  const sanitizedTemplate: WorkflowTemplate = {
    id: data.id,
    templateVersion: data.templateVersion,
    name: data.name,
    category: data.category,
    difficulty: data.difficulty,
    description: data.description,
    estimatedTime: data.estimatedTime,
    riskSummary: data.riskSummary,
    stages: data.stages,
    requiredTools: data.requiredTools,
    requiredApiKeys: data.requiredApiKeys,
    parameters: data.parameters,
    stageGroups: data.stageGroups,
    notes: data.notes,
    scope: {
      inScope: data.scope.inScope,
      outOfScope: data.scope.outOfScope,
      notes: data.scope.notes,
      authorized: false,
      authorizedAt: null,
      authorizedBy: null,
    },
    nodes: data.nodes.map((n) => ({
      ...n,
      data: {
        ...n.data,
        serverId: null,
      },
    })),
    edges: data.edges,
  };

  return {
    ok: true,
    template: sanitizedTemplate,
    errors: [],
    safetyWarnings,
    jsNodesToReview,
  };
}

function cfgKeyDefined(cfg: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(cfg, key) && cfg[key] !== undefined;
}

/**
 * Strips all targets, server bindings, authorization flags, and secrets from a live workflow
 * to produce a clean, safe, shareable `WorkflowTemplateFile` JSON document.
 */
export function sanitizeWorkflowForTemplateExport(
  workflow: WorkflowGraph,
  meta: {
    id?: string;
    name: string;
    description: string;
    category: string;
    difficulty: 'beginner' | 'intermediate' | 'advanced';
    estimatedTime: string;
    stages?: string[];
    notes?: string;
  },
): WorkflowTemplateFile {
  const slugId = (meta.id ?? meta.name)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 64) || 'custom-template';

  const requiredToolsSet = new Set<string>();
  const requiredApiKeysSet = new Set<string>();
  let riskSummary: 'passive' | 'active-light' | 'third-party' = 'passive';

  const sanitizedNodes = workflow.nodes.map((n) => {
    const manifest = NODE_MANIFEST_REGISTRY[n.data.type];
    const nextConfig: Record<string, unknown> = { ...(n.data.config ?? {}) };
    if (n.data.type === 'target') {
      nextConfig.targets = 'example.com';
    }
    if (n.data.type === 'nuclei') {
      nextConfig.safeMode = true;
      nextConfig.safeModeOverridePhrase = '';
    }
    if (manifest?.riskClass === 'third-party') {
      nextConfig.confirmThirdPartyProbe = false;
      delete nextConfig.thirdPartyConfirmed;
      riskSummary = 'third-party';
    } else if (manifest?.riskClass === 'active-light' && riskSummary === 'passive') {
      riskSummary = 'active-light';
    }
    // Never export webhook endpoints or custom provider config paths
    if (n.data.type === 'webhook') {
      delete nextConfig.url;
      nextConfig.endpointUrl = '';
    }
    if (n.data.type === 'subfinder') {
      nextConfig.providerConfigPath = '';
    }
    if (manifest?.binary) {
      requiredToolsSet.add(manifest.binary);
    }
    for (const k of manifest?.requiredApiKeys ?? []) {
      if (k.required) requiredApiKeysSet.add(k.id);
    }
    return {
      id: n.id,
      type: 'reconNode' as const,
      position: { x: Math.round(n.position.x), y: Math.round(n.position.y) },
      data: {
        type: n.data.type,
        label: n.data.label,
        serverId: null,
        config: nextConfig,
      },
    };
  });

  return {
    schemaVersion: 1,
    templateVersion: '1.0.0',
    id: slugId,
    name: meta.name.trim(),
    description: meta.description.trim() || 'Custom reconnaissance workflow template.',
    category: meta.category.trim() || 'Custom',
    difficulty: meta.difficulty,
    estimatedTime: meta.estimatedTime.trim() || '3–8 min',
    riskSummary,
    stages: meta.stages && meta.stages.length > 0 ? meta.stages : ['Asset Discovery', 'Probing'],
    requiredTools: Array.from(requiredToolsSet),
    requiredApiKeys: Array.from(requiredApiKeysSet),
    parameters: [
      {
        key: 'targets',
        label: 'Target domain(s)',
        description: 'Root domain(s) or wildcards to scope this workflow.',
        required: true,
        defaultValue: 'example.com',
      },
    ],
    stageGroups: workflow.stageGroups?.map((sg, idx) => ({
      ...sg,
      stageNumber: sg.stageNumber ?? idx + 1,
    })),
    notes: meta.notes,
    scope: {
      inScope: ['*.example.com', 'example.com'],
      outOfScope: [],
      notes: 'Replace example.com with your authorized target scope before running.',
      authorized: false,
      authorizedAt: null,
      authorizedBy: null,
    },
    nodes: sanitizedNodes,
    edges: workflow.edges.map((e) => ({
      id: e.id,
      source: e.source,
      sourceHandle: e.sourceHandle ?? 'out',
      target: e.target,
      targetHandle: e.targetHandle ?? 'in',
    })),
  };
}
