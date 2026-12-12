import { validateNodeManifest, type NodeManifest } from './schema';
import { extractValidDomains, finalizeManifestCommand } from './commandBuilder';
import { extractApexDomain, normalizeHostname, nowIso } from './parserHelpers';
import { buildSafeCommand, isValidDomain } from '../../src/shared/safeCommand';
import type { ParseOutputOptions, ReconItem } from '../../src/shared/types';

export const bbotManifest: NodeManifest = validateNodeManifest({
  id: 'bbot',
  label: 'BBOT',
  description: 'Black Lantern Security modular OSINT & subdomain discovery engine supporting strictly passive (-rf passive) or active-light presets.',
  category: 'Sources',
  legacyCategory: 'Recon',
  riskClass: 'passive',
  riskRules: [
    {
      optionKey: 'requirePassive',
      when: 'falsy',
      raisesTo: 'active',
      reason: 'Passive-only flag (-rf passive) is off',
    },
  ],
  binary: 'bbot',
  executionKind: 'cli',
  manDocUrl: 'https://www.blacklanternsecurity.com/bbot/',
  manIsExternal: true,
  installRecipeId: 'bbot',
  minVersion: '2.0.0',
  inputTypes: ['domain', 'host'],
  outputItemType: 'host',
  outputSchema: {
    summary: 'Subdomains and DNS intel events parsed from BBOT JSON output.',
    fields: [
      { path: 'type', type: '"subdomain"', description: 'Discovered subdomain item type' },
      { path: 'value', type: 'string', description: 'Discovered hostname' },
      { path: 'meta.bbotType', type: 'string', description: 'Original BBOT event type (e.g. DNS_NAME)' },
    ],
    sample: {
      type: 'subdomain',
      value: 'dev.example.com',
      source: 'bbot',
      firstSeen: '2026-12-09T12:00:00.000Z',
      meta: { sources: ['bbot'], bbotType: 'DNS_NAME' },
    },
  },
  options: [
    {
      key: 'preset',
      label: 'Preset (-p)',
      group: 'Basic',
      type: 'enum',
      flag: '-p',
      allowedValues: ['subdomain-enum', 'cloud-enum', 'email-enum'],
      default: 'subdomain-enum',
      helpText: 'Recon-only BBOT scan preset.',
    },
    {
      key: 'requirePassive',
      label: 'Require passive modules only (-rf passive)',
      group: 'Basic',
      type: 'bool',
      flag: '-rf',
      flagMode: 'custom',
      default: true,
      helpText: 'Passes -rf passive (--require-flags passive) so only passive OSINT modules execute.',
    },
    {
      key: 'timeoutSec',
      label: 'Execution timeout (sec)',
      group: 'Performance',
      type: 'int',
      range: { min: 60, max: 1800 },
      default: 420,
      helpText: 'Maximum BBOT scan time in seconds.',
    },
  ],
  requiredApiKeys: [],
  defaultRate: null,
  notes: 'Note: In BBOT v2, -rf is --require-flags (keeps only passive modules) while -ef is --exclude-flags.',
  provenance: {
    installRecipeId: 'bbot',
    installMethod: 'uv',
    installSource: 'https://github.com/blacklanternsecurity/bbot',
    verifiedOn: '2026-12-09',
    verifiedVersion: '2.x',
    minPythonVersion: '3.10',
    requiresRoot: false,
  },
  tool: {
    binary: 'bbot',
    versionArgs: ['--version'],
    versionRegex: '([0-9]+\\.[0-9]+\\.[0-9]+)',
    githubRepo: 'blacklanternsecurity/bbot',
    recipes: [
      {
        id: 'uv-tool',
        method: 'uv',
        label: 'uv tool install bbot',
        command: buildSafeCommand({
          binary: 'uv',
          args: ['tool', 'install', 'bbot'],
          timeoutSec: 420,
        }),
      },
    ],
  },
  summarizeConfig(cfg) {
    return `${String(cfg.preset ?? 'subdomain-enum')} · ${cfg.requirePassive !== false ? 'passive (-rf passive)' : 'active-light'}`;
  },
  buildCommand(cfg, input, ctx) {
    const domains = extractValidDomains(input, 'bbot');
    const args: string[] = [
      '-t',
      ...domains.slice(0, 20),
      '-p',
      String(cfg.preset ?? 'subdomain-enum'),
      '-om',
      'json',
      '-y',
      '--silent',
    ];
    if (cfg.requirePassive !== false) {
      args.push('-rf', 'passive');
    } else {
      args.push('-ef', 'aggressive,deadly');
    }
    return finalizeManifestCommand({
      manifest: bbotManifest,
      binary: 'bbot',
      args,
      timeoutSec: Number(cfg.timeoutSec ?? 420),
      ctx,
    });
  },
  async *parseOutput(stdout: AsyncIterable<string>, sourceNode: string, options?: ParseOutputOptions): AsyncIterable<ReconItem> {
    const seen = new Set<string>();
    const ts = nowIso();
    for await (const rawLine of stdout) {
      const line = rawLine.trim();
      if (!line) continue;
      if (!line.startsWith('{')) {
        options?.onMalformedLine?.(line, 'Non-JSON line from bbot');
        continue;
      }
      try {
        const ev = JSON.parse(line) as { type?: string; data?: string; module?: string };
        const evType = String(ev.type ?? '').toUpperCase();
        const data = typeof ev.data === 'string' ? ev.data.trim() : '';
        if (!data) continue;
        if (evType === 'DNS_NAME' || evType === 'DNS_NAME_UNRESOLVED') {
          const host = normalizeHostname(data);
          if (!isValidDomain(host) || seen.has(host)) continue;
          seen.add(host);
          yield {
            key: `subdomain:${host}`,
            kind: 'subdomain',
            type: 'subdomain',
            value: host,
            rootDomain: extractApexDomain(host),
            source: sourceNode,
            sources: [sourceNode],
            firstSeen: ts,
            meta: { sources: ['bbot', ev.module ?? 'bbot'], bbotType: evType },
            metadata: { probeableHost: host, assetClass: 'target_asset' },
          };
        } else if (evType === 'EMAIL_ADDRESS' && data.includes('@')) {
          const email = data.toLowerCase();
          if (seen.has(email)) continue;
          seen.add(email);
          yield {
            key: `email:${email}`,
            kind: 'email',
            type: 'email',
            value: email,
            source: sourceNode,
            sources: [sourceNode],
            firstSeen: ts,
            meta: { sourceEngine: ev.module ?? 'bbot' },
          };
        }
      } catch {
        options?.onMalformedLine?.(line, 'Malformed JSON line from bbot');
      }
    }
  },
});
