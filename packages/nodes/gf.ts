import { validateNodeManifest, type NodeManifest } from './schema';
import { extractValidUrls, finalizeManifestCommand } from './commandBuilder';
import { extractApexDomain, nowIso, parseUrlParts } from './parserHelpers';
import { buildSafeCommand } from '../../src/shared/safeCommand';
import type { ParseOutputOptions, ReconItem } from '../../src/shared/types';

export const GF_ALLOWED_PATTERNS = [
  'redirect',
  'ssrf',
  'idor',
  'lfi',
  'sqli',
  'xss',
  'rce',
  'debug_logic',
  'interestingparams',
  'interestingEXT',
  'interestingsubs',
  's3-buckets',
  'aws-keys',
  'base64',
] as const;

export const gfManifest: NodeManifest = validateNodeManifest({
  id: 'gf',
  label: 'gf (Classify Params)',
  description: 'Offline regex classifier grouping parameterized URLs by vulnerability class (ssrf, redirect, idor, lfi, etc.) — classification only, never sends payloads.',
  category: 'Params',
  legacyCategory: 'Transform',
  riskClass: 'passive',
  binary: 'gf',
  executionKind: 'cli',
  manDocUrl: 'https://github.com/tomnomnom/gf',
  manIsExternal: true,
  installRecipeId: 'gf',
  minVersion: '0.1.0',
  inputTypes: ['url', 'endpoint', 'param'],
  outputItemType: 'param',
  outputSchema: {
    summary: 'Classified parameter leads tagged with the matched gf pattern class.',
    fields: [
      { path: 'type', type: '"param"', description: 'Classified parameter item type' },
      { path: 'value', type: 'string', description: 'Matched URL' },
      { path: 'meta.paramClass', type: 'string', description: 'Matched gf pattern name (e.g. ssrf, redirect, idor)' },
    ],
    sample: {
      type: 'param',
      value: 'https://app.example.com/proxy?url=https://example.com',
      source: 'gf',
      firstSeen: '2026-12-09T12:00:00.000Z',
      meta: { paramClass: 'ssrf', params: ['url'] },
    },
  },
  options: [
    {
      key: 'pattern',
      label: 'Classification pattern',
      group: 'Basic',
      type: 'enum',
      allowedValues: [...GF_ALLOWED_PATTERNS],
      default: 'interestingparams',
      helpText: 'Pattern from pinned gf-patterns set used to classify interesting parameters offline.',
    },
  ],
  requiredApiKeys: [],
  defaultRate: null,
  notes: 'Classification only (passive/offline). Uses pinned gf-patterns commit installed by agent recipe.',
  provenance: {
    installRecipeId: 'gf',
    installMethod: 'go',
    installSource: 'https://github.com/tomnomnom/gf + pinned 1ndianl33t/Gf-Patterns',
    verifiedOn: '2026-12-09',
    verifiedVersion: 'latest',
    minGoVersion: '1.21',
    requiresRoot: false,
  },
  tool: {
    binary: 'gf',
    versionArgs: ['-list'],
    versionRegex: '[a-zA-Z0-9_-]+',
    githubRepo: 'tomnomnom/gf',
    recipes: [
      {
        id: 'go-install',
        method: 'go',
        label: 'go install github.com/tomnomnom/gf@latest',
        command: buildSafeCommand({
          binary: 'go',
          args: ['install', 'github.com/tomnomnom/gf@latest'],
          timeoutSec: 240,
        }),
      },
    ],
  },
  summarizeConfig(cfg) {
    return `class=${String(cfg.pattern ?? 'interestingparams')} · offline`;
  },
  buildCommand(cfg, input, ctx) {
    const urls = extractValidUrls(input, 'gf', false);
    const pattern = String(cfg.pattern ?? 'interestingparams');
    if (!(GF_ALLOWED_PATTERNS as readonly string[]).includes(pattern)) {
      throw new Error(`Unsupported gf pattern "${pattern}"`);
    }
    return finalizeManifestCommand({
      manifest: gfManifest,
      binary: 'gf',
      args: [pattern],
      stdinLines: urls,
      timeoutSec: 120,
      ctx,
    });
  },
  async *parseOutput(stdout: AsyncIterable<string>, sourceNode: string, options?: ParseOutputOptions): AsyncIterable<ReconItem> {
    const seen = new Set<string>();
    const ts = nowIso();
    for await (const rawLine of stdout) {
      const line = rawLine.trim();
      if (!line) continue;
      if (!/^https?:\/\//i.test(line)) {
        options?.onMalformedLine?.(line, 'Non-URL line from gf');
        continue;
      }
      const parts = parseUrlParts(line);
      if (!parts || seen.has(line)) continue;
      seen.add(line);
      yield {
        key: `param:${line}`,
        kind: 'param',
        type: 'param',
        value: line,
        rootDomain: extractApexDomain(parts.host),
        source: sourceNode,
        sources: [sourceNode],
        firstSeen: ts,
        meta: {
          host: parts.host,
          path: parts.path,
          params: parts.params,
          paramClass: sourceNode.toLowerCase().includes('gf') ? 'classified' : sourceNode,
        },
        metadata: {
          probeableHost: parts.host,
          params: parts.params,
          assetClass: 'target_asset',
        },
      };
    }
  },
});
