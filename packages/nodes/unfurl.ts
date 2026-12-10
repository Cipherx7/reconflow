import { validateNodeManifest, type NodeManifest } from './schema';
import { extractValidUrls, finalizeManifestCommand } from './commandBuilder';
import { extractApexDomain, nowIso } from './parserHelpers';
import { buildSafeCommand } from '../../src/shared/safeCommand';
import type { ParseOutputOptions, ReconItem } from '../../src/shared/types';

export const unfurlManifest: NodeManifest = validateNodeManifest({
  id: 'unfurl',
  label: 'unfurl',
  description: 'Extracts unique domains, paths, query parameter keys, or key-value pairs from URL streams offline.',
  category: 'Params',
  legacyCategory: 'Transform',
  riskClass: 'passive',
  binary: 'unfurl',
  executionKind: 'cli',
  manDocUrl: 'https://github.com/tomnomnom/unfurl',
  manIsExternal: true,
  installRecipeId: 'unfurl',
  minVersion: '0.4.0',
  inputTypes: ['url', 'endpoint', 'param'],
  outputItemType: 'param',
  extraOutputTypes: ['domain', 'endpoint'],
  outputSchema: {
    summary: 'Unique extracted URL components (keys, paths, domains, or keypairs).',
    fields: [
      { path: 'type', type: '"param" | "domain" | "endpoint"', description: 'Extracted token type' },
      { path: 'value', type: 'string', description: 'Unique extracted component' },
    ],
    sample: {
      type: 'param',
      value: 'redirect_uri',
      source: 'unfurl',
      firstSeen: '2026-12-09T12:00:00.000Z',
      meta: { mode: 'keys' },
    },
  },
  options: [
    {
      key: 'mode',
      label: 'Extract mode',
      group: 'Basic',
      type: 'enum',
      allowedValues: ['keys', 'paths', 'domains', 'apexes', 'keypairs', 'values'],
      default: 'keys',
      helpText: 'Component to pull out of each incoming URL.',
    },
    {
      key: 'unique',
      label: 'Unique only (-u)',
      group: 'Basic',
      type: 'bool',
      flag: '-u',
      flagMode: 'presence',
      default: true,
      helpText: 'Deduplicate extracted tokens.',
    },
  ],
  requiredApiKeys: [],
  defaultRate: null,
  notes: '100% offline/passive URL parsing utility.',
  provenance: {
    installRecipeId: 'unfurl',
    installMethod: 'go',
    installSource: 'https://github.com/tomnomnom/unfurl',
    verifiedOn: '2026-12-09',
    verifiedVersion: 'v0.4.x',
    minGoVersion: '1.21',
    requiresRoot: false,
  },
  tool: {
    binary: 'unfurl',
    versionArgs: ['-h'],
    versionRegex: 'unfurl|keys|domains',
    githubRepo: 'tomnomnom/unfurl',
    recipes: [
      {
        id: 'go-install',
        method: 'go',
        label: 'go install github.com/tomnomnom/unfurl@latest',
        command: buildSafeCommand({
          binary: 'go',
          args: ['install', 'github.com/tomnomnom/unfurl@latest'],
          timeoutSec: 240,
        }),
      },
    ],
  },
  summarizeConfig(cfg) {
    return `${String(cfg.mode ?? 'keys')}${cfg.unique !== false ? ' · unique' : ''} · offline`;
  },
  buildCommand(cfg, input, ctx) {
    const urls = extractValidUrls(input, 'unfurl', false);
    const mode = String(cfg.mode ?? 'keys');
    const args: string[] = [];
    if (cfg.unique !== false) args.push('-u');
    args.push(mode);
    return finalizeManifestCommand({
      manifest: unfurlManifest,
      binary: 'unfurl',
      args,
      stdinLines: urls,
      timeoutSec: 120,
      ctx,
    });
  },
  async *parseOutput(stdout: AsyncIterable<string>, sourceNode: string, options?: ParseOutputOptions): AsyncIterable<ReconItem> {
    const seen = new Set<string>();
    const ts = nowIso();
    for await (const rawLine of stdout) {
      const val = rawLine.trim();
      if (!val) continue;
      if (val.length > 512) {
        options?.onMalformedLine?.(val.slice(0, 120), 'Overlong unfurl token');
        continue;
      }
      if (seen.has(val)) continue;
      seen.add(val);
      const isPath = val.startsWith('/');
      const isHost = !isPath && val.includes('.') && !val.includes('=');
      const kind = isPath ? 'endpoint' : isHost ? 'domain' : 'param';
      yield {
        key: `${kind}:${val}`,
        kind,
        type: kind,
        value: val,
        rootDomain: isHost ? extractApexDomain(val) : undefined,
        source: sourceNode,
        sources: [sourceNode],
        firstSeen: ts,
        meta: { extractedBy: 'unfurl' },
      };
    }
  },
});
