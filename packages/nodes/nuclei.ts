import { validateNodeManifest, type NodeManifest } from './schema';
import {
  assertNoShellMetacharacters,
  extractValidUrls,
  finalizeManifestCommand,
} from './commandBuilder';
import { validateNucleiTags, validateSafePath, validateSafeTokenList } from '../../src/shared/safeCommand';
import { nucleiNode } from '../../src/shared/nodes/scanNodes';

export const NUCLEI_SAFE_EXCLUDE_TAGS = ['dos', 'intrusive', 'fuzz', 'bruteforce', 'rce', 'exploit'] as const;

export const nucleiManifest: NodeManifest = validateNodeManifest({
  id: 'nuclei',
  label: 'nuclei',
  description: 'Template-based security exposure and misconfiguration checks with mandatory Safe Mode guardrails.',
  category: 'Checks',
  legacyCategory: 'Scan',
  riskClass: 'active-light',
  riskRules: [
    {
      optionKey: 'safeMode',
      when: 'falsy',
      raisesTo: 'active',
      dangerOverride: true,
      reason: 'Safe mode is off — requires explicit confirmation',
    },
  ],
  binary: 'nuclei',
  executionKind: 'cli',
  manDocUrl: 'https://docs.projectdiscovery.io/tools/nuclei/overview',
  manIsExternal: true,
  installRecipeId: 'nuclei',
  minVersion: '3.2.0',
  inputTypes: ['host', 'url', 'endpoint', 'port'],
  outputItemType: 'finding',
  outputSchema: {
    summary: 'Structured findings from Nuclei JSONL output with template ID, severity, matched URL, and tags.',
    fields: [
      { path: 'type', type: '"finding"', description: 'Finding envelope type' },
      { path: 'value', type: 'string', description: 'Template ID and matched target summary' },
      { path: 'meta.templateId', type: 'string', description: 'Nuclei template identifier' },
      { path: 'meta.severity', type: '"info"|"low"|"medium"|"high"|"critical"', description: 'Severity level' },
      { path: 'meta.matchedAt', type: 'string', description: 'Matched URL or host:port' },
    ],
    sample: {
      type: 'finding',
      value: '[medium] exposed-panel @ https://admin.example.com/login',
      source: 'nuclei',
      firstSeen: '2026-12-09T12:00:00.000Z',
      meta: { templateId: 'exposed-panel', severity: 'medium', matchedAt: 'https://admin.example.com/login', tags: ['panel', 'exposure'] },
    },
  },
  options: [
    {
      key: 'safeMode',
      label: 'Safe mode (exclude intrusive tags)',
      group: 'Basic',
      type: 'bool',
      default: true,
      requiresConfirmation: true,
      helpText: 'ON by default. Always adds -etags dos, intrusive, fuzz, bruteforce, rce, exploit and blocks intrusive tags. Turning off requires typed confirmation and is forbidden in templates.',
    },
    {
      key: 'severities',
      label: 'Include severities (-severity)',
      group: 'Basic',
      type: 'list',
      flag: '-severity',
      default: 'low,medium,high,critical',
      placeholder: 'info,low,medium,high,critical',
      helpText: 'Template severities to run.',
    },
    {
      key: 'tags',
      label: 'Include tags (-tags)',
      group: 'Basic',
      type: 'list',
      flag: '-tags',
      default: 'misconfig,exposure,tech,panel,ssl,takeover',
      placeholder: 'misconfig,exposure,tech,panel,cve',
      helpText: 'Templates WITH these tags will be included. Clearly separate from Exclude tags (-etags).',
    },
    {
      key: 'excludeTags',
      label: 'Exclude tags (-etags)',
      group: 'Basic',
      type: 'list',
      flag: '-etags',
      default: 'dos,intrusive,fuzz,bruteforce,rce,exploit',
      placeholder: 'dos,intrusive,fuzz,bruteforce,rce,exploit',
      helpText: 'Templates WITH these tags will be skipped.',
    },
    {
      key: 'templatePath',
      label: 'Template path (-t)',
      group: 'Basic',
      type: 'file-ref',
      flag: '-t',
      default: '',
      placeholder: 'http/exposures/',
      helpText: 'Optional relative template folder inside nuclei-templates.',
    },
    {
      key: 'rateLimit',
      label: 'Rate limit (-rl req/s)',
      group: 'Performance',
      type: 'int',
      flag: '-rl',
      range: { min: 1, max: 300 },
      default: 50,
      helpText: 'Maximum HTTP requests per second (strictly bounded).',
    },
    {
      key: 'concurrency',
      label: 'Concurrency (-c)',
      group: 'Performance',
      type: 'int',
      flag: '-c',
      range: { min: 1, max: 100 },
      default: 15,
      helpText: 'Maximum number of templates executed in parallel.',
    },
    {
      key: 'timeoutSec',
      label: 'Timeout (-timeout sec)',
      group: 'Performance',
      type: 'int',
      flag: '-timeout',
      range: { min: 2, max: 60 },
      default: 10,
      helpText: 'Per-request timeout in seconds.',
    },
    {
      key: 'excludeSeverity',
      label: 'Exclude severities (-es)',
      group: 'Advanced',
      type: 'list',
      flag: '-es',
      default: '',
      placeholder: 'info',
      helpText: 'Skip templates of these severities.',
    },
    {
      key: 'stats',
      label: 'Emit stats (-stats)',
      group: 'Advanced',
      type: 'bool',
      flag: '-stats',
      flagMode: 'presence',
      default: false,
      helpText: 'Log periodic scan progress statistics to stderr.',
    },
    {
      key: 'safeModeOverridePhrase',
      label: 'Safe mode confirmation phrase',
      group: 'Advanced',
      type: 'string',
      default: '',
      placeholder: 'I CONFIRM AUTHORIZED TESTING',
      helpText: 'Only required if Safe mode is turned off manually.',
    },
  ],
  requiredApiKeys: [],
  defaultRate: 50,
  maxRate: 300,
  notes: 'ReconFlow enforces non-intrusive recon checks by default. Safe mode cannot be disabled inside templates.',
  provenance: {
    installRecipeId: 'nuclei',
    installMethod: 'go',
    installSource: 'https://github.com/projectdiscovery/nuclei',
    verifiedOn: '2026-12-09',
    verifiedVersion: 'v3.3.x',
    minGoVersion: '1.22',
    requiresRoot: false,
  },
  tool: nucleiNode.tool,
  summarizeConfig(cfg) {
    const safe = cfg.safeMode !== false ? 'safe-mode' : 'override';
    return `${safe} · sev:${String(cfg.severities || 'low,medium,high,critical')} · ${Number(cfg.rateLimit ?? 50)} req/s`;
  },
  buildCommand(cfg, input, ctx) {
    const urls = extractValidUrls(input, 'nuclei', true);
    const safeMode = cfg.safeMode !== false;

    const includeTags = validateSafeTokenList(String(cfg.tags ?? ''), 'nuclei tags');
    if (safeMode) {
      validateNucleiTags(includeTags);
    } else if (String(cfg.safeModeOverridePhrase ?? '').trim() !== 'I CONFIRM AUTHORIZED TESTING') {
      throw new Error(
        'Disabling nuclei Safe Mode requires typing "I CONFIRM AUTHORIZED TESTING" in the inspector confirmation field.',
      );
    }

    const userExcludes = validateSafeTokenList(String(cfg.excludeTags ?? ''), 'nuclei exclude tags');
    const finalExcludes = safeMode
      ? Array.from(new Set([...NUCLEI_SAFE_EXCLUDE_TAGS, ...userExcludes]))
      : userExcludes;

    const args: string[] = ['-silent', '-jsonl', '-nc'];
    const sev = validateSafeTokenList(String(cfg.severities ?? 'low,medium,high,critical'), 'nuclei severities');
    if (sev.length > 0) args.push('-severity', sev.join(','));
    const esev = validateSafeTokenList(String(cfg.excludeSeverity ?? ''), 'nuclei exclude severities');
    if (esev.length > 0) args.push('-es', esev.join(','));
    if (includeTags.length > 0) args.push('-tags', includeTags.join(','));
    if (finalExcludes.length > 0) args.push('-etags', finalExcludes.join(','));

    const tplPath = validateSafePath(String(cfg.templatePath ?? ''));
    if (tplPath) {
      assertNoShellMetacharacters(tplPath, 'templatePath');
      args.push('-t', tplPath);
    }

    args.push('-rl', String(Number(cfg.rateLimit ?? 50)));
    args.push('-c', String(Number(cfg.concurrency ?? 15)));
    args.push('-timeout', String(Number(cfg.timeoutSec ?? 10)));
    if (cfg.stats) args.push('-stats');

    return finalizeManifestCommand({
      manifest: nucleiManifest,
      binary: 'nuclei',
      args,
      stdinLines: urls,
      timeoutSec: 600,
      ctx,
    });
  },
  parseOutput: nucleiNode.parseOutput,
});
