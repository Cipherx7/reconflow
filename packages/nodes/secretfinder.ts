import { validateNodeManifest, type NodeManifest } from './schema';
import { extractValidUrls, finalizeManifestCommand } from './commandBuilder';
import { maskSecretValue } from './secretMask';
import { extractApexDomain, nowIso } from './parserHelpers';
import { buildSafeCommand } from '../../src/shared/safeCommand';
import type { ParseOutputOptions, ReconItem } from '../../src/shared/types';

export const secretfinderManifest: NodeManifest = validateNodeManifest({
  id: 'secretfinder',
  label: 'SecretFinder',
  description: 'Scans JavaScript files for exposed keys/tokens and ALWAYS masks findings (first 4 + last 2 + SHA-256 hash) before storage or logging.',
  category: 'JavaScript',
  legacyCategory: 'Scan',
  riskClass: 'active-light',
  binary: 'secretfinder',
  executionKind: 'cli',
  manDocUrl: 'https://github.com/m4ll0k/SecretFinder',
  manIsExternal: true,
  installRecipeId: 'secretfinder',
  minVersion: '1.0.0',
  inputTypes: ['url', 'endpoint'],
  outputItemType: 'secret',
  outputSchema: {
    summary: 'Masked secret leads with rule name, masked preview (first 4 + last 2 chars), SHA-256 hash, and source JS URL. Raw secrets are NEVER stored.',
    fields: [
      { path: 'type', type: '"secret"', description: 'Masked secret item type' },
      { path: 'value', type: 'string', description: 'Rule name and masked preview (never raw secret)' },
      { path: 'meta.rule', type: 'string', description: 'SecretFinder regex rule name' },
      { path: 'meta.masked', type: 'string', description: 'First 4 + "..." + last 2 chars' },
      { path: 'meta.hash', type: 'string', description: 'SHA-256 hash of raw match for deduplication' },
      { path: 'meta.fileUrl', type: 'string?', description: 'Source JavaScript URL' },
    ],
    sample: {
      type: 'secret',
      value: 'google_api: AIza...9Q',
      source: 'secretfinder',
      firstSeen: '2026-12-09T12:00:00.000Z',
      meta: {
        rule: 'google_api',
        masked: 'AIza...9Q',
        hash: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
        fileUrl: 'https://app.example.com/bundle.js',
        responsibleDisclosure: true,
      },
    },
  },
  options: [
    {
      key: 'extractFromHtml',
      label: 'Extract JS links from HTML (-e)',
      group: 'Basic',
      type: 'bool',
      flag: '-e',
      flagMode: 'presence',
      default: false,
      helpText: 'If input is an HTML page, automatically extract and inspect referenced JS files.',
    },
    {
      key: 'timeoutSec',
      label: 'Execution timeout (sec)',
      group: 'Performance',
      type: 'int',
      range: { min: 15, max: 300 },
      default: 180,
      helpText: 'Maximum run duration in seconds.',
    },
  ],
  requiredApiKeys: [],
  defaultRate: 10,
  notes: 'Responsible Disclosure Notice: Never abuse discovered credentials. ReconFlow masks all secret matches end-to-end and never persists raw secret strings.',
  provenance: {
    installRecipeId: 'secretfinder',
    installMethod: 'git-venv',
    installSource: 'https://github.com/m4ll0k/SecretFinder',
    verifiedOn: '2026-12-09',
    verifiedVersion: 'master',
    minPythonVersion: '3.10',
    requiresRoot: false,
    notes: 'Installed into /opt/secretfinder with an isolated virtualenv and wrapper at /usr/local/bin/secretfinder. Uses -o cli (not -o secrets.json).',
  },
  tool: {
    binary: 'secretfinder',
    versionArgs: ['--help'],
    versionRegex: 'SecretFinder|input',
    githubRepo: 'm4ll0k/SecretFinder',
    recipes: [
      {
        id: 'git-venv',
        method: 'uv',
        label: 'git clone m4ll0k/SecretFinder into /opt/secretfinder + venv',
        command: buildSafeCommand({
          binary: 'uv',
          args: ['tool', 'install', 'git+https://github.com/m4ll0k/SecretFinder.git'],
          timeoutSec: 300,
        }),
      },
    ],
  },
  summarizeConfig(cfg) {
    return `-o cli · end-to-end masked${cfg.extractFromHtml ? ' · html-extract' : ''}`;
  },
  buildCommand(cfg, input, ctx) {
    const urls = extractValidUrls(input, 'secretfinder', false);
    const args: string[] = ['-i', urls[0]!, '-o', 'cli'];
    if (cfg.extractFromHtml) args.push('-e');
    return finalizeManifestCommand({
      manifest: secretfinderManifest,
      binary: 'secretfinder',
      args,
      timeoutSec: Number(cfg.timeoutSec ?? 180),
      ctx,
    });
  },
  async *parseOutput(stdout: AsyncIterable<string>, sourceNode: string, options?: ParseOutputOptions): AsyncIterable<ReconItem> {
    const seen = new Set<string>();
    const ts = nowIso();
    let currentFileUrl: string | undefined;

    for await (const rawLine of stdout) {
      const line = rawLine.trim();
      if (!line) continue;

      const urlBanner = line.match(/^\[\s*\+\s*]\s*URL:\s*(https?:\/\/\S+)/i);
      if (urlBanner) {
        currentFileUrl = urlBanner[1];
        continue;
      }

      // Standard SecretFinder `-o cli` output: "google_api -> AIzaSy..." or "[+] rule_name -> raw_value"
      const match = line.match(/^(?:\[\+]\s*)?([a-zA-Z0-9_ .-]{2,64})\s*->\s*(.+)$/);
      if (!match) {
        if (!line.startsWith('[') && !line.startsWith('---')) {
          options?.onMalformedLine?.('[REDACTED_UNPARSED_SECRETFINDER_LINE]', 'Unparsed line from SecretFinder');
        }
        continue;
      }

      const rule = match[1]!.trim();
      const rawSecret = match[2]!.trim();
      if (!rawSecret) continue;

      const { masked, hash, length } = maskSecretValue(rawSecret);
      const dedupeKey = `${rule}:${hash}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);

      let rootDomain: string | undefined;
      if (currentFileUrl) {
        try {
          rootDomain = extractApexDomain(new URL(currentFileUrl).hostname);
        } catch {
          // ignore
        }
      }

      yield {
        key: `secret:${rule}:${hash.slice(0, 16)}`,
        kind: 'secret',
        type: 'secret',
        value: `${rule}: ${masked}`,
        rootDomain,
        source: sourceNode,
        sources: [sourceNode],
        firstSeen: ts,
        meta: {
          rule,
          masked,
          hash,
          secretLength: length,
          fileUrl: currentFileUrl,
          responsibleDisclosure: true,
        },
        metadata: {
          severity: 'medium',
          tags: ['secret', rule],
        },
      };
    }
  },
});
