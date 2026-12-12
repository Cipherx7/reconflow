import { z } from 'zod';
import { FORBIDDEN_NUCLEI_TAGS } from './safeCommand';

export const TargetConfigSchema = z.object({
  targetSource: z.enum(['fixed', 'trigger', 'both']).default('fixed'),
  targets: z.string().max(10000).default('example.com'),
  expandWildcards: z.boolean().default(true),
  deduplicate: z.boolean().default(true),
});

export const ScopeGuardConfigSchema = z.object({
  strict: z.boolean().default(true),
  extraOutOfScope: z.string().default(''),
  logDropped: z.boolean().default(true),
});

export const SubfinderConfigSchema = z.object({
  sources: z.string().default(''),
  recursive: z.boolean().default(false),
  allSources: z.boolean().default(false),
  rateLimit: z.coerce.number().int().min(1).max(500).default(50),
  timeoutSec: z.coerce.number().int().min(10).max(1800).default(120),
  providerConfigPath: z.string().default(''),
});

export const AmassConfigSchema = z.object({
  mode: z.enum(['passive', 'active']).default('passive'),
  brute: z.boolean().default(false),
  asn: z.string().default(''),
  cidr: z.string().default(''),
  emitGraph: z.boolean().default(true),
  timeoutMin: z.coerce.number().int().min(1).max(60).default(10),
});

export const DnsreconConfigSchema = z.object({
  scanType: z.enum(['std', 'brt', 'axfr', 'srv', 'zonewalk']).default('std'),
  threads: z.coerce.number().int().min(1).max(50).default(10),
  timeoutSec: z.coerce.number().int().min(10).max(900).default(120),
});

export const TheHarvesterConfigSchema = z.object({
  sources: z.string().min(1).default('crtsh,rapiddns,otx,hackertarget,urlscan'),
  limit: z.coerce.number().int().min(10).max(2000).default(200),
  dnsLookup: z.boolean().default(false),
  timeoutSec: z.coerce.number().int().min(15).max(900).default(180),
});

export const GauConfigSchema = z.object({
  providers: z.string().default('wayback,commoncrawl,otx,urlscan'),
  includeSubs: z.boolean().default(true),
  threads: z.coerce.number().int().min(1).max(20).default(5),
  blacklistExt: z.string().default('png,jpg,jpeg,gif,svg,css,woff,woff2,ico,ttf,eot'),
  fromDate: z.string().default(''),
  toDate: z.string().default(''),
  maxUrls: z.coerce.number().int().min(100).max(500000).default(50000),
  timeoutSec: z.coerce.number().int().min(15).max(1200).default(240),
});

export const NucleiConfigSchema = z.object({
  templates: z.string().default(''),
  tags: z
    .string()
    .default('exposure,misconfig,tech,cve')
    .refine(
      (val) => {
        const list = val.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
        return list.every((t) => !FORBIDDEN_NUCLEI_TAGS.has(t));
      },
      { message: 'Intrusive, exploit, DoS, fuzz, and brute-force tags are prohibited by ReconFlow policy' },
    ),
  excludeTags: z.string().default('dos,fuzz,intrusive,brute-force,exploit'),
  severity: z.string().default('low,medium,high,critical'),
  rateLimit: z.coerce.number().int().min(1).max(300).default(75),
  concurrency: z.coerce.number().int().min(1).max(100).default(20),
  timeoutSec: z.coerce.number().int().min(30).max(1800).default(300),
});

export const JavaScriptConfigSchema = z.object({
  code: z.string().min(1).max(50000),
  timeoutMs: z.coerce.number().int().min(100).max(5000).default(5000),
  validationState: z.enum(['valid', 'invalid', 'not_run']).optional().default('not_run'),
  validatedCodeHash: z.string().optional().default(''),
  lastValidationErrors: z.array(z.string()).max(30).optional().default([]),
  lastValidationSummary: z.string().max(400).optional().default(''),
  pinnedInput: z.array(z.record(z.string(), z.unknown())).optional(),
  pinnedOutput: z.array(z.record(z.string(), z.unknown())).optional(),
});

export const FilterRuleSchema = z.object({
  field: z.enum(['value', 'kind', 'source', 'severity', 'statusCode', 'title', 'rootDomain']),
  operator: z.enum(['contains', 'not_contains', 'regex', 'not_regex', 'equals', 'gte', 'lte']),
  value: z.string(),
});

export const FilterConfigSchema = z.object({
  combinator: z.enum(['AND', 'OR']).default('AND'),
  action: z.enum(['keep', 'drop']).default('keep'),
  field: z.enum(['value', 'kind', 'source', 'severity', 'statusCode', 'title', 'rootDomain']).default('value'),
  operator: z.enum(['contains', 'not_contains', 'regex', 'not_regex', 'equals', 'gte', 'lte']).default('not_regex'),
  pattern: z.string().default('\\.(png|jpg|jpeg|gif|css|svg|ico|woff2?)$'),
  secondField: z.enum(['none', 'value', 'kind', 'source', 'severity', 'statusCode']).default('none'),
  secondOperator: z.enum(['contains', 'not_contains', 'regex', 'equals', 'gte']).default('contains'),
  secondPattern: z.string().default(''),
});

export const MergeConfigSchema = z.object({
  dedupeBy: z.enum(['key', 'value', 'rootDomain']).default('key'),
  trackSources: z.boolean().default(true),
});

export const SortLimitConfigSchema = z.object({
  sortBy: z.enum(['value', 'kind', 'severity', 'firstSeen', 'sourcesCount']).default('value'),
  direction: z.enum(['asc', 'desc']).default('asc'),
  limit: z.coerce.number().int().min(0).max(100000).default(0),
  batchSize: z.coerce.number().int().min(0).max(10000).default(0),
});

export const HttpxConfigSchema = z.object({
  threads: z.coerce.number().int().min(1).max(100).default(30),
  rateLimit: z.coerce.number().int().min(1).max(300).default(100),
  techDetect: z.boolean().default(true),
  title: z.boolean().default(true),
  statusCode: z.boolean().default(true),
  followRedirects: z.boolean().default(true),
  tlsGrab: z.boolean().default(true),
  cname: z.boolean().default(true),
  cdn: z.boolean().default(true),
  asn: z.boolean().default(true),
  favicon: z.boolean().default(true),
  includeResponseHeader: z.boolean().default(false),
  jarm: z.boolean().default(false),
  ports: z.string().default('80,443,8080,8443'),
  timeoutSec: z.coerce.number().int().min(10).max(1200).default(180),
});

export const ExportConfigSchema = z.object({
  format: z.enum(['json', 'csv', 'txt', 'markdown']).default('markdown'),
  filename: z.string().min(1).max(120).default('recon-report'),
  includeMetadata: z.boolean().default(true),
});

export const WebhookConfigSchema = z.object({
  channel: z.enum(['webhook', 'discord', 'slack', 'telegram']).default('slack'),
  endpointUrl: z.string().default(''),
  onlyNewFindings: z.boolean().default(true),
  minSeverity: z.enum(['info', 'low', 'medium', 'high', 'critical']).default('medium'),
});

export const SaveWorkspaceConfigSchema = z.object({
  label: z.string().min(1).max(120).default('baseline'),
  computeDiff: z.boolean().default(true),
  notifyOnNewCount: z.coerce.number().int().min(0).max(10000).default(1),
});

export const ScopeConfigSchema = z.object({
  inScope: z.array(z.string().min(1).max(255)).max(500),
  outOfScope: z.array(z.string().min(1).max(255)).max(500),
  notes: z.string().max(4000).default(''),
  authorized: z.boolean(),
  authorizedAt: z.string().nullable(),
  authorizedBy: z.string().nullable(),
});

export const CreateServerSchema = z
  .object({
    name: z.string().min(2).max(64).regex(/^[a-zA-Z0-9._-]+$/, 'Name may only contain letters, numbers, ., _, -'),
    host: z.string().min(1).max(253).regex(/^[a-zA-Z0-9.:_-]+$/, 'Invalid host or IP'),
    port: z.coerce.number().int().min(1).max(65535).default(22),
    username: z.string().min(1).max(64).regex(/^[a-zA-Z0-9._-]+$/, 'Invalid SSH username'),
    authType: z.enum(['private_key', 'password']),
    // Preferred zero-knowledge browser-encrypted ciphertext payload
    clientEncryptedSecrets: z.string().min(16).max(131072).optional(),
    credentialFingerprint: z.string().max(128).optional(),
    hasProviderConfig: z.boolean().optional(),
    // Legacy plaintext fallback (rejected unless explicitly needed in automated server tests)
    secret: z.string().max(32768).optional(),
    passphrase: z.string().max(1024).optional().default(''),
    jumpHost: z.string().max(255).optional().nullable(),
    tags: z.array(z.string().min(1).max(32)).max(12).optional().default([]),
    maxConcurrency: z.coerce.number().int().min(1).max(16).optional().default(3),
    providerConfigYaml: z.string().max(32768).optional().default(''),
  })
  .refine(
    (v) => Boolean(v.clientEncryptedSecrets || (v.secret && v.secret.length > 0)),
    { message: 'Client-encrypted credential ciphertext is required' },
  );

export const UpdateServerSchema = z.object({
  name: z.string().min(2).max(64).regex(/^[a-zA-Z0-9._-]+$/, 'Name may only contain letters, numbers, ., _, -').optional(),
  host: z.string().min(1).max(253).regex(/^[a-zA-Z0-9.:_-]+$/, 'Invalid host or IP').optional(),
  port: z.coerce.number().int().min(1).max(65535).optional(),
  username: z.string().min(1).max(64).regex(/^[a-zA-Z0-9._-]+$/, 'Invalid SSH username').optional(),
  authType: z.enum(['private_key', 'password']).optional(),
  jumpHost: z.string().max(255).nullable().optional(),
  tags: z.array(z.string().min(1).max(32)).max(12).optional(),
  maxConcurrency: z.coerce.number().int().min(1).max(16).optional(),
  clientEncryptedSecrets: z.string().min(16).max(131072).optional(),
  credentialFingerprint: z.string().max(128).optional(),
  hasProviderConfig: z.boolean().optional(),
});

export const ReplaceServerSecretSchema = z
  .object({
    authType: z.enum(['private_key', 'password']),
    clientEncryptedSecrets: z.string().min(16).max(131072).optional(),
    credentialFingerprint: z.string().max(128).optional(),
    hasProviderConfig: z.boolean().optional(),
    secret: z.string().max(32768).optional(),
    passphrase: z.string().max(1024).optional().default(''),
  })
  .refine(
    (v) => Boolean(v.clientEncryptedSecrets || (v.secret && v.secret.length > 0)),
    { message: 'Encrypted credential payload is required' },
  );

export const AuthRegisterSchema = z.object({
  email: z.string().email().max(255),
  password: z.string().min(8, 'Password must be at least 8 characters').max(128),
});

export const AuthLoginSchema = z.object({
  email: z.string().email().max(255),
  password: z.string().min(1).max(128),
});

export const NotifyChannelSchema = z.object({
  type: z.enum(['discord', 'slack', 'telegram', 'webhook']),
  enabled: z.boolean(),
  endpointUrl: z.string().max(500).default(''),
});

export const GlobalRetentionSchema = z.object({
  maxRunsPerWorkflow: z.coerce.number().int().min(10).max(5000).default(200),
  maxRunAgeDays: z.coerce.number().int().min(1).max(3650).default(90),
});

export const WorkflowSettingsSchema = z.object({
  scopeIn: z.array(z.string().min(1).max(255)).max(500),
  scopeOut: z.array(z.string().min(1).max(255)).max(500),
  defaultRate: z.coerce.number().int().min(1).max(500).default(50),
  concurrencyPerServer: z.coerce.number().int().min(1).max(16).default(3),
  nodeTimeoutMin: z.coerce.number().int().min(1).max(720).default(15),
  runTimeoutMin: z.coerce.number().int().min(5).max(2880).default(180),
  schedule: z.string().min(1).max(64).default('manual'),
  defaultServerId: z.string().max(128).nullable().optional().default(null),
  schedulePinnedVersionId: z.string().max(128).nullable().optional().default(null),
  skipNextScheduledAt: z.string().nullable().optional().default(null),
  notifyOnNew: z.boolean().default(true),
  notifyChannels: z.array(NotifyChannelSchema).max(8).default([]),
  authorizedAckAt: z.string().nullable().default(null),
  authorizedAckBy: z.string().nullable().default(null),
  passiveOnly: z.boolean().optional().default(false),
});

export const StageGroupSchema = z.object({
  id: z.string().min(1).max(64),
  label: z.string().min(1).max(120),
  stageNumber: z.number().int().min(1).max(20),
  color: z.string().min(1).max(32),
  x: z.number(),
  y: z.number(),
  width: z.number().min(80),
  height: z.number().min(80),
  nodeIds: z.array(z.string().min(1).max(64)).optional(),
});

export const EphemeralApiKeysSchema = z.record(z.string().min(1).max(64), z.string().max(4096));

export const CreateWorkflowSchema = z.object({
  name: z.string().min(1, 'Workflow name is required').max(120),
  description: z.string().max(1000).optional().default(''),
  targetLabel: z.string().max(120).optional().default(''),
  templateId: z.string().max(64).optional().nullable(),
  scopeIn: z.array(z.string().min(1).max(255)).max(500).optional(),
  scopeOut: z.array(z.string().min(1).max(255)).max(500).optional(),
});

export const WorkflowGraphSchema = z.object({
  id: z.string().min(1).max(128),
  workspaceId: z.string().max(128).optional(),
  name: z.string().min(1).max(120),
  description: z.string().max(1000).default(''),
  targetLabel: z.string().max(120).optional(),
  revision: z.number().int().min(1).optional(),
  draftRevision: z.number().int().min(1).optional(),
  draftUpdatedAt: z.string().optional(),
  nodes: z.array(
    z.object({
      id: z.string().min(1),
      type: z.string().min(1),
      position: z.object({ x: z.number(), y: z.number() }),
      data: z.object({
        type: z.string().min(1),
        label: z.string().min(1),
        serverId: z.string().nullable(),
        config: z.record(z.string(), z.unknown()),
      }),
    }),
  ),
  edges: z.array(
    z.object({
      id: z.string().min(1),
      source: z.string().min(1),
      sourceHandle: z.string().optional(),
      target: z.string().min(1),
      targetHandle: z.string().optional(),
    }),
  ),
  scope: ScopeConfigSchema,
  settings: WorkflowSettingsSchema.optional(),
  scheduleCron: z.string().nullable().optional(),
  stageGroups: z.array(StageGroupSchema).max(20).optional(),
  sourceTemplateId: z.string().max(120).nullable().optional(),
  sourceTemplateVersion: z.string().max(32).nullable().optional(),
  createdAt: z.string().optional(),
  updatedAt: z.string(),
  archivedAt: z.string().nullable().optional(),
});

