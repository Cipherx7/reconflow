import { validateNodeManifest, type NodeManifest } from './schema';
import { assertNoShellMetacharacters, extractValidUrls, finalizeManifestCommand } from './commandBuilder';
import { extractApexDomain, nowIso } from './parserHelpers';
import { buildSafeCommand } from '../../src/shared/safeCommand';
import type { ParseOutputOptions, ReconItem } from '../../src/shared/types';

export const linkfinderManifest: NodeManifest = validateNodeManifest({
  id: 'linkfinder',
  label: 'LinkFinder',
  description: 'Extracts hidden API routes, relative endpoints, and internal paths from JavaScript files.',
  category: 'JavaScript',
  legacyCategory: 'Recon',
  riskClass: 'active-light',
  binary: 'linkfinder',
  executionKind: 'cli',
  manDocUrl: 'https://github.com/GerbenJavado/LinkFinder',
  manIsExternal: true,
  installRecipeId: 'linkfinder',
  minVersion: '1.0.0',
  inputTypes: ['url', 'endpoint'],
  outputItemType: 'endpoint',
  outputSchema: {
    summary: 'API routes and relative paths extracted from JavaScript bundles.',
    fields: [
      { path: 'type', type: '"endpoint"', description: 'Endpoint item type' },
      { path: 'value', type: 'string', description: 'Discovered endpoint path or URL' },
      { path: 'meta.sourceJs', type: 'string?', description: 'Source JavaScript URL' },
    ],
    sample: {
      type: 'endpoint',
      value: '/api/v2/internal/export',
      source: 'linkfinder',
      firstSeen: '2026-12-09T12:00:00.000Z',
      meta: { sourceJs: 'https://app.example.com/static/main.js' },
    },
  },
  options: [
    {
      key: 'domainMode',
      label: 'Analyze entire domain JS (-d)',
      group: 'Basic',
      type: 'bool',
      flag: '-d',
      flagMode: 'presence',
      default: false,
      helpText: 'Crawl all JS files referenced from an input page URL.',
    },
    {
      key: 'regexFilter',
      label: 'Optional regex filter (-r)',
      group: 'Advanced',
      type: 'string',
      flag: '-r',
      default: '',
      placeholder: '^/api/',
      helpText: 'Only retain extracted endpoints matching this regular expression.',
    },
    {
      key: 'timeoutSec',
      label: 'Timeout (-t sec)',
      group: 'Performance',
      type: 'int',
      flag: '-t',
      range: { min: 5, max: 60 },
      default: 15,
      helpText: 'HTTP fetch timeout per JavaScript file.',
    },
  ],
  requiredApiKeys: [],
  defaultRate: 10,
  notes: 'Always runs with -o cli so output streams cleanly to stdout.',
  provenance: {
    installRecipeId: 'linkfinder',
    installMethod: 'git-venv',
    installSource: 'https://github.com/GerbenJavado/LinkFinder',
    verifiedOn: '2026-12-09',
    verifiedVersion: 'master',
    minPythonVersion: '3.10',
    requiresRoot: false,
    notes: 'Installed into /opt/linkfinder with an isolated virtualenv and wrapper at /usr/local/bin/linkfinder.',
  },
  tool: {
    binary: 'linkfinder',
    versionArgs: ['--help'],
    versionRegex: 'linkfinder|input',
    githubRepo: 'GerbenJavado/LinkFinder',
    recipes: [
      {
        id: 'uv-venv',
        method: 'uv',
        label: 'git clone GerbenJavado/LinkFinder into /opt/linkfinder + venv',
        command: buildSafeCommand({
          binary: 'uv',
          args: ['tool', 'install', 'git+https://github.com/GerbenJavado/LinkFinder.git'],
          timeoutSec: 300,
        }),
      },
    ],
  },
  summarizeConfig(cfg) {
    return `-o cli${cfg.domainMode ? ' · domain crawl' : ''}${cfg.regexFilter ? ` · /${String(cfg.regexFilter)}/` : ''}`;
  },
  buildCommand(cfg, input, ctx) {
    const urls = extractValidUrls(input, 'linkfinder', false);
    const args: string[] = ['-i', urls[0]!, '-o', 'cli', '-t', String(Number(cfg.timeoutSec ?? 15))];
    if (cfg.domainMode) args.push('-d');
    if (cfg.regexFilter && String(cfg.regexFilter).trim()) {
      const r = assertNoShellMetacharacters(String(cfg.regexFilter).trim(), 'regexFilter');
      args.push('-r', r);
    }
    return finalizeManifestCommand({
      manifest: linkfinderManifest,
      binary: 'linkfinder',
      args,
      timeoutSec: 240,
      ctx,
    });
  },
  async *parseOutput(stdout: AsyncIterable<string>, sourceNode: string, options?: ParseOutputOptions): AsyncIterable<ReconItem> {
    const seen = new Set<string>();
    const ts = nowIso();
    for await (const rawLine of stdout) {
      const line = rawLine.trim();
      if (!line || line.startsWith('Running ') || line.startsWith('Invalid ') || line.startsWith('[')) continue;
      if (line.length > 512 || /\s/.test(line)) {
        options?.onMalformedLine?.(line.slice(0, 120), 'Malformed endpoint line from LinkFinder');
        continue;
      }
      if (seen.has(line)) continue;
      seen.add(line);
      let rootDomain: string | undefined;
      if (/^https?:\/\//i.test(line)) {
        try {
          rootDomain = extractApexDomain(new URL(line).hostname);
        } catch {
          // ignore
        }
      }
      yield {
        key: `endpoint:${line}`,
        kind: 'endpoint',
        type: 'endpoint',
        value: line,
        rootDomain,
        source: sourceNode,
        sources: [sourceNode],
        firstSeen: ts,
        meta: { tool: 'linkfinder' },
      };
    }
  },
});
