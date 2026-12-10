import { validateNodeManifest, type NodeManifest } from './schema';
import { assertNoShellMetacharacters, extractValidDomains, finalizeManifestCommand } from './commandBuilder';
import { nowIso } from './parserHelpers';
import { buildSafeCommand } from '../../src/shared/safeCommand';
import type { ParseOutputOptions, ReconItem } from '../../src/shared/types';

export const cloudEnumManifest: NodeManifest = validateNodeManifest({
  id: 'cloud_enum',
  label: 'cloud_enum',
  description: 'Third-party cloud storage and app endpoint name enumeration across AWS, Azure, and GCP (OFF by default; requires explicit confirmation).',
  category: 'Cloud',
  legacyCategory: 'Recon',
  riskClass: 'third-party',
  binary: 'cloud_enum',
  executionKind: 'cli',
  manDocUrl: 'https://github.com/initstring/cloud_enum',
  manIsExternal: true,
  installRecipeId: 'cloud_enum',
  minVersion: '0.7.0',
  inputTypes: ['domain', 'host', 'asn'],
  outputItemType: 'finding',
  outputSchema: {
    summary: 'Public cloud storage / service name leads across AWS, Azure, and GCP.',
    fields: [
      { path: 'type', type: '"finding"', description: 'Cloud exposure lead item type' },
      { path: 'value', type: 'string', description: 'Discovered cloud resource URL' },
      { path: 'meta.provider', type: 'string', description: 'aws | azure | gcp' },
      { path: 'meta.access', type: 'string', description: 'open | protected' },
    ],
    sample: {
      type: 'finding',
      value: '[info] Open AWS S3 Bucket: https://example-assets.s3.amazonaws.com/',
      source: 'cloud_enum',
      firstSeen: '2026-12-09T12:00:00.000Z',
      meta: { provider: 'aws', access: 'open', url: 'https://example-assets.s3.amazonaws.com/' },
    },
  },
  options: [
    {
      key: 'confirmThirdPartyProbe',
      label: 'I understand this probes third-party cloud endpoints (AWS/Azure/GCP)',
      group: 'Basic',
      type: 'bool',
      default: false,
      requiresConfirmation: true,
      riskClass: 'third-party',
      helpText: 'Must be explicitly enabled before cloud_enum will run. Disabled by default in all templates.',
    },
    {
      key: 'keywords',
      label: 'Extra org keywords (-k)',
      group: 'Basic',
      type: 'list',
      default: '',
      placeholder: 'acme,acmecorp',
      helpText: 'Optional comma-separated brand keywords (if blank, derives from input domain stem).',
    },
    {
      key: 'checkAws',
      label: 'Check AWS',
      group: 'Basic',
      type: 'bool',
      default: true,
      helpText: 'Probe AWS S3 and CloudFront names.',
    },
    {
      key: 'checkAzure',
      label: 'Check Azure',
      group: 'Basic',
      type: 'bool',
      default: true,
      helpText: 'Probe Azure Blob Storage and App Service names.',
    },
    {
      key: 'checkGcp',
      label: 'Check GCP',
      group: 'Basic',
      type: 'bool',
      default: true,
      helpText: 'Probe Google Cloud Storage bucket names.',
    },
    {
      key: 'quickScan',
      label: 'Quick scan (-qs)',
      group: 'Performance',
      type: 'bool',
      flag: '-qs',
      flagMode: 'presence',
      default: true,
      helpText: 'Disable deep mutations for a fast, low-volume cloud check.',
    },
    {
      key: 'threads',
      label: 'Threads (-t)',
      group: 'Performance',
      type: 'int',
      flag: '-t',
      range: { min: 1, max: 10 },
      default: 5,
      helpText: 'Concurrent HTTP check threads.',
    },
  ],
  requiredApiKeys: [],
  defaultRate: 5,
  offByDefault: true,
  notes: 'Third-party cloud probe: queries AWS/Azure/GCP public endpoints. Off by default and gated behind explicit confirmation.',
  provenance: {
    installRecipeId: 'cloud_enum',
    installMethod: 'git-venv',
    installSource: 'https://github.com/initstring/cloud_enum',
    verifiedOn: '2026-12-09',
    verifiedVersion: '0.7.x',
    minPythonVersion: '3.10',
    requiresRoot: false,
    notes: 'Installed into /opt/cloud_enum with isolated virtualenv and wrapper /usr/local/bin/cloud_enum.',
  },
  tool: {
    binary: 'cloud_enum',
    versionArgs: ['--help'],
    versionRegex: 'cloud_enum|keyword',
    githubRepo: 'initstring/cloud_enum',
    recipes: [
      {
        id: 'git-venv',
        method: 'uv',
        label: 'git clone initstring/cloud_enum into /opt/cloud_enum + venv',
        command: buildSafeCommand({
          binary: 'uv',
          args: ['tool', 'install', 'git+https://github.com/initstring/cloud_enum.git'],
          timeoutSec: 300,
        }),
      },
    ],
  },
  summarizeConfig(cfg) {
    if (!cfg.confirmThirdPartyProbe) return 'disabled (confirmation required)';
    const providers = [cfg.checkAws !== false ? 'AWS' : '', cfg.checkAzure !== false ? 'Azure' : '', cfg.checkGcp !== false ? 'GCP' : '']
      .filter(Boolean)
      .join('/');
    return `${providers || 'AWS'} · ${cfg.quickScan !== false ? 'quick' : 'full'} · third-party`;
  },
  buildCommand(cfg, input, ctx) {
    if (!cfg.confirmThirdPartyProbe) {
      throw new Error(
        'cloud_enum is a third-party cloud probe and is OFF by default. Tick "I understand this probes third-party cloud endpoints" in the inspector to enable it.',
      );
    }
    const domains = extractValidDomains(input, 'cloud_enum');
    const extraKw = String(cfg.keywords ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const derivedKw = domains
      .map((d) => d.split('.')[0] ?? '')
      .filter((s) => s.length >= 3);
    const allKw = Array.from(new Set([...extraKw, ...derivedKw])).slice(0, 5);

    const args: string[] = ['-t', String(Number(cfg.threads ?? 5))];
    for (const kw of allKw) {
      assertNoShellMetacharacters(kw, 'keyword');
      args.push('-k', kw);
    }
    if (cfg.quickScan !== false) args.push('-qs');
    if (cfg.checkAws === false) args.push('--disable-aws');
    if (cfg.checkAzure === false) args.push('--disable-azure');
    if (cfg.checkGcp === false) args.push('--disable-gcp');

    return finalizeManifestCommand({
      manifest: cloudEnumManifest,
      binary: 'cloud_enum',
      args,
      timeoutSec: 300,
      ctx,
    });
  },
  async *parseOutput(stdout: AsyncIterable<string>, sourceNode: string, options?: ParseOutputOptions): AsyncIterable<ReconItem> {
    const ts = nowIso();
    for await (const rawLine of stdout) {
      const line = rawLine.replace(/\x1b\[[0-9;]*m/g, '').trim();
      if (!line) continue;
      const m = line.match(/(OPEN|PROTECTED)\s+(S3 BUCKET|AZURE|GCP|GOOGLE)[^:]*:\s*(https?:\/\/\S+)/i);
      if (m) {
        const access = m[1]!.toLowerCase();
        const providerRaw = m[2]!.toLowerCase();
        const provider = providerRaw.includes('s3') ? 'aws' : providerRaw.includes('azure') ? 'azure' : 'gcp';
        const url = m[3]!;
        const sev = access === 'open' ? 'medium' : 'info';
        yield {
          key: `finding:cloud_enum:${url}`,
          kind: 'finding',
          type: 'finding',
          value: `[${sev}] ${access.toUpperCase()} ${provider.toUpperCase()} resource: ${url}`,
          source: sourceNode,
          sources: [sourceNode],
          firstSeen: ts,
          meta: { provider, access, url, templateId: `cloud-enum-${provider}-${access}`, severity: sev, matchedAt: url },
          metadata: { severity: sev, templateId: `cloud-enum-${provider}-${access}`, matchedAt: url, tags: ['cloud', provider] },
        };
      } else if (/traceback|error:/i.test(line)) {
        options?.onMalformedLine?.(line, 'Error line from cloud_enum');
      }
    }
  },
});
