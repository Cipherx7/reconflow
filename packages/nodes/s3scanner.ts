import { validateNodeManifest, type NodeManifest } from './schema';
import { extractValidDomains, finalizeManifestCommand } from './commandBuilder';
import { nowIso } from './parserHelpers';
import { buildSafeCommand } from '../../src/shared/safeCommand';
import type { ParseOutputOptions, ReconItem } from '../../src/shared/types';

export const s3scannerManifest: NodeManifest = validateNodeManifest({
  id: 's3scanner',
  label: 'S3Scanner (Read-only)',
  description: 'Read-only check for existence and ACL posture of S3-compatible bucket names (OFF by default; NEVER enumerates/dumps/writes objects).',
  category: 'Cloud',
  legacyCategory: 'Scan',
  riskClass: 'third-party',
  binary: 's3scanner',
  executionKind: 'cli',
  manDocUrl: 'https://github.com/sa7mon/S3Scanner',
  manIsExternal: true,
  installRecipeId: 's3scanner',
  minVersion: '3.0.0',
  inputTypes: ['domain', 'host'],
  outputItemType: 'finding',
  outputSchema: {
    summary: 'Read-only bucket existence & ACL status from S3Scanner JSON output (no object listing or downloads).',
    fields: [
      { path: 'type', type: '"finding"', description: 'Cloud bucket finding type' },
      { path: 'value', type: 'string', description: 'Bucket name and ACL status' },
      { path: 'meta.bucket', type: 'string', description: 'Bucket identifier' },
      { path: 'meta.exists', type: 'boolean', description: 'Whether bucket exists' },
    ],
    sample: {
      type: 'finding',
      value: '[medium] S3 bucket exists (public-read): example-static',
      source: 's3scanner',
      firstSeen: '2026-12-09T12:00:00.000Z',
      meta: { bucket: 'example-static', provider: 'aws', exists: true, acl: 'public-read' },
    },
  },
  options: [
    {
      key: 'confirmThirdPartyProbe',
      label: 'I understand this checks third-party S3 bucket ACLs (read-only)',
      group: 'Basic',
      type: 'bool',
      default: false,
      requiresConfirmation: true,
      riskClass: 'third-party',
      helpText: 'Must be explicitly enabled before S3Scanner will run. Disabled by default in all templates.',
    },
    {
      key: 'provider',
      label: 'Storage provider (-provider)',
      group: 'Basic',
      type: 'enum',
      flag: '-provider',
      allowedValues: ['aws', 'gcp', 'digitalocean', 'linode', 'scaleway'],
      default: 'aws',
      helpText: 'Target S3-compatible storage provider.',
    },
    {
      key: 'threads',
      label: 'Threads (-threads)',
      group: 'Performance',
      type: 'int',
      flag: '-threads',
      range: { min: 1, max: 10 },
      default: 4,
      helpText: 'Concurrent bucket existence check threads.',
    },
  ],
  requiredApiKeys: [],
  defaultRate: 4,
  offByDefault: true,
  notes: 'Strictly read-only existence/ACL check. Never passes -enumerate, never dumps files, never writes to buckets.',
  provenance: {
    installRecipeId: 's3scanner',
    installMethod: 'go',
    installSource: 'https://github.com/sa7mon/S3Scanner',
    verifiedOn: '2026-12-09',
    verifiedVersion: 'v3.x',
    minGoVersion: '1.22',
    requiresRoot: false,
  },
  tool: {
    binary: 's3scanner',
    versionArgs: ['-h'],
    versionRegex: 's3scanner|bucket-file',
    githubRepo: 'sa7mon/S3Scanner',
    recipes: [
      {
        id: 'go-install',
        method: 'go',
        label: 'go install github.com/sa7mon/s3scanner@latest',
        command: buildSafeCommand({
          binary: 'go',
          args: ['install', '-v', 'github.com/sa7mon/s3scanner@latest'],
          timeoutSec: 300,
        }),
      },
    ],
  },
  summarizeConfig(cfg) {
    if (!cfg.confirmThirdPartyProbe) return 'disabled (confirmation required)';
    return `${String(cfg.provider ?? 'aws')} · read-only · ${Number(cfg.threads ?? 4)} threads`;
  },
  buildCommand(cfg, input, ctx) {
    if (!cfg.confirmThirdPartyProbe) {
      throw new Error(
        'S3Scanner is a third-party cloud check and is OFF by default. Tick "I understand this checks third-party S3 bucket ACLs" in the inspector to enable it.',
      );
    }
    const domains = extractValidDomains(input, 's3scanner');
    const bucketNames = Array.from(
      new Set(
        domains.flatMap((d) => [d, d.replace(/\./g, '-'), d.split('.')[0] ?? d]).filter((b) => b.length >= 3),
      ),
    ).slice(0, 50);

    // Strictly NO -enumerate flag — check-only!
    const args: string[] = [
      '-bucket-file',
      '/dev/stdin',
      '-provider',
      String(cfg.provider ?? 'aws'),
      '-threads',
      String(Number(cfg.threads ?? 4)),
      '-json',
    ];
    return finalizeManifestCommand({
      manifest: s3scannerManifest,
      binary: 's3scanner',
      args,
      stdinLines: bucketNames,
      timeoutSec: 240,
      ctx,
    });
  },
  async *parseOutput(stdout: AsyncIterable<string>, sourceNode: string, options?: ParseOutputOptions): AsyncIterable<ReconItem> {
    const ts = nowIso();
    for await (const rawLine of stdout) {
      const line = rawLine.trim();
      if (!line) continue;
      if (!line.startsWith('{')) {
        options?.onMalformedLine?.(line, 'Non-JSON line from s3scanner');
        continue;
      }
      try {
        const obj = JSON.parse(line) as {
          bucket?: { name?: string; exists?: number | boolean; provider?: string; perm_all_users_read?: boolean; perm_all_users_write?: boolean };
        };
        const b = obj.bucket;
        if (!b?.name || !b.exists) continue;
        const pubRead = Boolean(b.perm_all_users_read);
        const pubWrite = Boolean(b.perm_all_users_write);
        const sev = pubWrite ? 'high' : pubRead ? 'medium' : 'info';
        const acl = pubWrite ? 'public-write' : pubRead ? 'public-read' : 'private';
        yield {
          key: `finding:s3:${b.name}`,
          kind: 'finding',
          type: 'finding',
          value: `[${sev}] S3 bucket exists (${acl}): ${b.name}`,
          source: sourceNode,
          sources: [sourceNode],
          firstSeen: ts,
          meta: {
            bucket: b.name,
            provider: b.provider ?? 'aws',
            exists: true,
            acl,
            templateId: `s3-${acl}`,
            severity: sev,
            matchedAt: b.name,
          },
          metadata: {
            severity: sev,
            templateId: `s3-${acl}`,
            matchedAt: b.name,
            tags: ['cloud', 's3', acl],
          },
        };
      } catch {
        options?.onMalformedLine?.(line, 'Malformed JSON line from s3scanner');
      }
    }
  },
});
