import { z } from 'zod';
import type { ParseOutputOptions, ReconItem, SafeCommand, ToolSpec } from '../../src/shared/types';

/**
 * Risk classification for every ReconFlow node (Part A1).
 * - passive: reads public datasets / local transforms / zero packets to target
 * - active-light: sends bounded, non-intrusive recon traffic directly to in-scope targets
 * - third-party: queries external cloud storage / third-party infrastructure (requires opt-in confirmation)
 */
export const RiskClassSchema = z.enum(['passive', 'active-light', 'third-party']);
export type RiskClass = z.infer<typeof RiskClassSchema>;

/**
 * Part E Palette Categories.
 */
export const PaletteCategorySchema = z.enum([
  'Input',
  'Sources',
  'Resolve and probe',
  'Ports',
  'Crawl and URLs',
  'Params',
  'JavaScript',
  'Fingerprint',
  'Screenshots',
  'Takeover and hijack',
  'Cloud',
  'Checks',
  'Utilities',
]);
export type PaletteCategory = z.infer<typeof PaletteCategorySchema>;

export const PALETTE_CATEGORIES: PaletteCategory[] = [
  'Input',
  'Sources',
  'Resolve and probe',
  'Ports',
  'Crawl and URLs',
  'Params',
  'JavaScript',
  'Fingerprint',
  'Screenshots',
  'Takeover and hijack',
  'Cloud',
  'Checks',
  'Utilities',
];

/**
 * Part B6 Canonical Item Types.
 */
export const CanonicalItemTypeSchema = z.enum([
  'domain',
  'host',
  'url',
  'endpoint',
  'param',
  'port',
  'tech',
  'finding',
  'secret',
  'screenshot',
  'asn',
]);
export type CanonicalItemType = z.infer<typeof CanonicalItemTypeSchema>;

export const CANONICAL_ITEM_TYPES: CanonicalItemType[] = [
  'domain',
  'host',
  'url',
  'endpoint',
  'param',
  'port',
  'tech',
  'finding',
  'secret',
  'screenshot',
  'asn',
];

export const OptionGroupSchema = z.enum(['Basic', 'Performance', 'Advanced']);
export type OptionGroup = z.infer<typeof OptionGroupSchema>;

export const OptionTypeSchema = z.enum(['bool', 'enum', 'int', 'string', 'list', 'file-ref']);
export type OptionType = z.infer<typeof OptionTypeSchema>;

export const ManifestOptionSchema = z.object({
  key: z.string().regex(/^[a-zA-Z0-9_]+$/),
  label: z.string().min(1),
  group: OptionGroupSchema,
  type: OptionTypeSchema,
  /** Primary CLI flag (e.g. "-rl", "--subs"). Null/undefined for local/built-in options or positional args. */
  flag: z.string().optional(),
  /** Secondary/alternate flag alias used for help-text version probing */
  flagAliases: z.array(z.string()).optional(),
  /** How boolean flag is emitted: true => emit flag when true; false => emit flag when false; omit => handled in custom argv builder */
  flagMode: z.enum(['presence', 'value', 'csv', 'repeat', 'custom']).default('value'),
  allowedValues: z.array(z.string()).optional(),
  range: z
    .object({
      min: z.number(),
      max: z.number(),
    })
    .optional(),
  default: z.union([z.boolean(), z.number(), z.string(), z.array(z.string())]),
  riskClass: RiskClassSchema.optional(),
  helpText: z.string().min(1),
  placeholder: z.string().optional(),
  requiresOption: z.string().optional(),
  conflictsWith: z.array(z.string()).optional(),
  minVersion: z.string().optional(),
  /** Optional explicit safe-confirmation requirement (e.g. third-party probe opt-in) */
  requiresConfirmation: z.boolean().optional(),
  /** UI hint: multiline textarea or code editor */
  multiline: z.boolean().optional(),
  codeEditor: z.boolean().optional(),
});
export type ManifestOption = z.input<typeof ManifestOptionSchema>;

export const RequiredApiKeySpecSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  envVar: z.string().min(1),
  providerUrl: z.string().url().optional(),
  required: z.boolean().default(true),
  description: z.string().min(1),
  delivery: z.enum(['env', 'temp-file']).default('env'),
});
export type RequiredApiKeySpec = z.input<typeof RequiredApiKeySpecSchema>;

export const OutputSchemaFieldSchema = z.object({
  path: z.string().min(1),
  type: z.string().min(1),
  description: z.string().min(1),
});

export const ManifestOutputSchemaDoc = z.object({
  summary: z.string().min(1),
  fields: z.array(OutputSchemaFieldSchema).min(1),
  sample: z.record(z.string(), z.unknown()),
});
export type ManifestOutputSchema = z.infer<typeof ManifestOutputSchemaDoc>;

export const InstallProvenanceSchema = z.object({
  installRecipeId: z.string().nullable(),
  installMethod: z.enum(['go', 'uv', 'git-venv', 'apt', 'built-in', 'none']),
  installSource: z.string(),
  verifiedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  verifiedVersion: z.string(),
  minGoVersion: z.string().optional(),
  minPythonVersion: z.string().optional(),
  requiresRoot: z.boolean().default(false),
  systemPackages: z.array(z.string()).optional(),
  notes: z.string().optional(),
});
export type InstallProvenance = z.input<typeof InstallProvenanceSchema>;

export const NodeManifestMetadataSchema = z.object({
  id: z.string().regex(/^[a-z0-9_]+$/),
  label: z.string().min(1),
  description: z.string().min(1),
  category: PaletteCategorySchema,
  legacyCategory: z.enum(['Input', 'Recon', 'Scan', 'Transform', 'Output']),
  riskClass: RiskClassSchema,
  /** CLI binary name, or null for local/built-in HTTP nodes */
  binary: z.string().nullable(),
  /** Execution mode: remote CLI binary, server-side built-in HTTPS, or local transform */
  executionKind: z.enum(['cli', 'builtin-http', 'local']),
  manDocUrl: z.string().min(1),
  manIsExternal: z.boolean().default(true),
  installRecipeId: z.string().nullable(),
  minVersion: z.string().nullable(),
  inputTypes: z.array(CanonicalItemTypeSchema),
  outputItemType: CanonicalItemTypeSchema.nullable(),
  /** Additional canonical output item types if a node emits multiple (e.g. theHarvester, amass intel) */
  extraOutputTypes: z.array(CanonicalItemTypeSchema).optional(),
  outputSchema: ManifestOutputSchemaDoc,
  options: z.array(ManifestOptionSchema),
  requiredApiKeys: z.array(RequiredApiKeySpecSchema).default([]),
  defaultRate: z.number().int().positive().nullable(),
  maxRate: z.number().int().positive().nullable().optional(),
  notes: z.string().default(''),
  /** True for third-party probes like cloud_enum/s3scanner that are off by default */
  offByDefault: z.boolean().default(false),
  /** True if node requires sudo/root privileges on the target recon server (e.g. nmap) */
  requiresSudo: z.boolean().default(false),
  provenance: InstallProvenanceSchema,
});

export type NodeManifestMetadata = z.input<typeof NodeManifestMetadataSchema>;

export interface ManifestBuildContext {
  runDir?: string;
  providerConfigPath?: string;
  supportedFlags?: Set<string>;
  detectedVersion?: string | null;
  apiKeys?: Record<string, string>;
}

export interface NodeManifest extends NodeManifestMetadata {
  tool?: ToolSpec;
  summarizeConfig?: (cfg: Record<string, unknown>) => string;
  buildCommand?: (
    cfg: Record<string, unknown>,
    input: ReconItem[],
    ctx?: ManifestBuildContext,
  ) => SafeCommand;
  parseOutput?: (
    stdout: AsyncIterable<string>,
    sourceNode: string,
    options?: ParseOutputOptions,
  ) => AsyncIterable<ReconItem>;
}

/**
 * Tool capability probe persisted per server after install or "Check tools" (Part B3).
 */
export interface ToolCapabilityProbe {
  binary: string;
  version: string | null;
  supportedFlags: string[];
  probedAt: string;
}

/**
 * Validates static metadata of a NodeManifest via Zod at startup/test time.
 */
export function validateNodeManifest(manifest: NodeManifest): NodeManifest {
  NodeManifestMetadataSchema.parse(manifest);
  // Enforce Part A1 blocklist at schema level — none of these exploitation/evasion tools can ever register
  const BLOCKED_IDS = new Set([
    'dalfox',
    'qsreplace',
    'byp4xx',
    'masscan',
    'cdk',
    'cdk_go',
    'recon_correlator',
    'dnsobserver',
    'reconx',
    'shosubgo',
  ]);
  if (BLOCKED_IDS.has(manifest.id.toLowerCase())) {
    throw new Error(`Manifest "${manifest.id}" is excluded by ReconFlow Part A1 recon-only safety policy.`);
  }
  return manifest;
}
