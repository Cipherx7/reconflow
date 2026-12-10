import { validateNodeManifest, type NodeManifest } from './schema';
import { extractValidUrls, finalizeManifestCommand } from './commandBuilder';
import { extractApexDomain, nowIso, parseUrlParts } from './parserHelpers';
import { buildSafeCommand } from '../../src/shared/safeCommand';
import type { ParseOutputOptions, ReconItem } from '../../src/shared/types';

export const arjunManifest: NodeManifest = validateNodeManifest({
  id: 'arjun',
  label: 'Arjun',
  description: 'Discovers hidden HTTP query/body parameters on in-scope endpoints with strict rate and wordlist caps.',
  category: 'Params',
  legacyCategory: 'Scan',
  riskClass: 'active-light',
  binary: 'arjun',
  executionKind: 'cli',
  manDocUrl: 'https://github.com/s0md3v/Arjun',
  manIsExternal: true,
  installRecipeId: 'arjun',
  minVersion: '2.2.0',
  inputTypes: ['url', 'endpoint'],
  outputItemType: 'param',
  outputSchema: {
    summary: 'Discovered hidden HTTP parameters per endpoint parsed from Arjun JSON output.',
    fields: [
      { path: 'type', type: '"param"', description: 'Parameter item type' },
      { path: 'value', type: 'string', description: 'Endpoint with discovered parameter' },
      { path: 'meta.params', type: 'string[]', description: 'Discovered parameter names' },
      { path: 'meta.method', type: 'string', description: 'HTTP method tested' },
    ],
    sample: {
      type: 'param',
      value: 'https://api.example.com/v1/report?debug=1',
      source: 'arjun',
      firstSeen: '2026-12-09T12:00:00.000Z',
      meta: { method: 'GET', params: ['debug', 'format'] },
    },
  },
  options: [
    {
      key: 'method',
      label: 'HTTP method (-m)',
      group: 'Basic',
      type: 'enum',
      flag: '-m',
      allowedValues: ['GET', 'POST', 'JSON'],
      default: 'GET',
      helpText: 'HTTP method used for parameter discovery.',
    },
    {
      key: 'wordlistSize',
      label: 'Built-in wordlist size',
      group: 'Basic',
      type: 'enum',
      allowedValues: ['small', 'medium'],
      default: 'small',
      helpText: 'Capped to small/medium built-in parameter lists to keep request volume bounded.',
    },
    {
      key: 'threads',
      label: 'Threads (-t)',
      group: 'Performance',
      type: 'int',
      flag: '-t',
      range: { min: 1, max: 10 },
      default: 4,
      helpText: 'Concurrent Arjun threads (capped at 10).',
    },
    {
      key: 'delaySec',
      label: 'Delay between requests (-d sec)',
      group: 'Performance',
      type: 'int',
      flag: '-d',
      range: { min: 0, max: 10 },
      default: 0,
      helpText: 'Optional polite delay between requests.',
    },
    {
      key: 'chunkSize',
      label: 'Params per probe (-c)',
      group: 'Advanced',
      type: 'int',
      flag: '-c',
      range: { min: 50, max: 500 },
      default: 250,
      helpText: 'Number of parameter names batched per HTTP probe.',
    },
    {
      key: 'timeoutSec',
      label: 'Request timeout (-T sec)',
      group: 'Performance',
      type: 'int',
      flag: '-T',
      range: { min: 5, max: 30 },
      default: 15,
      helpText: 'Per-request timeout in seconds.',
    },
  ],
  requiredApiKeys: [],
  defaultRate: 10,
  maxRate: 50,
  notes: 'Strictly scope-guarded and capped at 25 endpoints per run with bounded wordlist size.',
  provenance: {
    installRecipeId: 'arjun',
    installMethod: 'uv',
    installSource: 'https://github.com/s0md3v/Arjun',
    verifiedOn: '2026-12-09',
    verifiedVersion: '2.2.x',
    minPythonVersion: '3.10',
    requiresRoot: false,
  },
  tool: {
    binary: 'arjun',
    versionArgs: ['--help'],
    versionRegex: 'arjun|wordlist',
    githubRepo: 's0md3v/Arjun',
    recipes: [
      {
        id: 'uv-tool',
        method: 'uv',
        label: 'uv tool install arjun',
        command: buildSafeCommand({
          binary: 'uv',
          args: ['tool', 'install', 'arjun'],
          timeoutSec: 240,
        }),
      },
    ],
  },
  summarizeConfig(cfg) {
    return `${String(cfg.method ?? 'GET')} · ${String(cfg.wordlistSize ?? 'small')} list · ${Number(cfg.threads ?? 4)} threads`;
  },
  buildCommand(cfg, input, ctx) {
    const urls = extractValidUrls(input, 'arjun', false).slice(0, 25);
    const args: string[] = [
      '-u',
      urls[0]!,
      '-m',
      String(cfg.method ?? 'GET'),
      '-t',
      String(Number(cfg.threads ?? 4)),
      '-c',
      String(Number(cfg.chunkSize ?? 250)),
      '-T',
      String(Number(cfg.timeoutSec ?? 15)),
      '-oJ',
      '/dev/stdout',
      '-q',
    ];
    if (Number(cfg.delaySec ?? 0) > 0) {
      args.push('-d', String(Number(cfg.delaySec)));
    }
    return finalizeManifestCommand({
      manifest: arjunManifest,
      binary: 'arjun',
      args,
      timeoutSec: 300,
      ctx,
    });
  },
  async *parseOutput(stdout: AsyncIterable<string>, sourceNode: string, options?: ParseOutputOptions): AsyncIterable<ReconItem> {
    const chunks: string[] = [];
    for await (const line of stdout) chunks.push(line);
    const raw = chunks.join('\n').trim();
    if (!raw) return;
    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      options?.onMalformedLine?.(raw.slice(0, 200), 'Invalid JSON output from arjun');
      return;
    }
    const ts = nowIso();
    for (const [url, entry] of Object.entries(obj)) {
      const parts = parseUrlParts(url);
      const rec = (entry && typeof entry === 'object' ? entry : {}) as { params?: string[]; method?: string };
      const params = Array.isArray(rec.params) ? rec.params.map(String) : [];
      if (params.length === 0) continue;
      yield {
        key: `param:${url}:${params.join(',')}`,
        kind: 'param',
        type: 'param',
        value: `${url}?${params.map((p) => `${p}=FUZZ`).join('&')}`,
        rootDomain: parts ? extractApexDomain(parts.host) : undefined,
        source: sourceNode,
        sources: [sourceNode],
        firstSeen: ts,
        meta: {
          url,
          method: rec.method ?? 'GET',
          params,
        },
        metadata: {
          probeableHost: parts?.host,
          params,
          assetClass: 'target_asset',
        },
      };
    }
  },
});
