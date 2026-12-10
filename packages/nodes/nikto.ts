import { validateNodeManifest, type NodeManifest } from './schema';
import { extractValidUrls, finalizeManifestCommand } from './commandBuilder';
import { extractApexDomain, nowIso } from './parserHelpers';
import { buildSafeCommand } from '../../src/shared/safeCommand';
import type { ParseOutputOptions, ReconItem } from '../../src/shared/types';

export const NIKTO_ALLOWED_TUNING = new Set(['1', '2', '3', 'b']);

export function validateNiktoTuning(raw: string): string {
  const tokens = raw
    .toLowerCase()
    .replace(/[\s,]+/g, '')
    .split('')
    .filter(Boolean);
  if (tokens.length === 0) return '123b';
  for (const ch of tokens) {
    if (!NIKTO_ALLOWED_TUNING.has(ch)) {
      throw new Error(
        `Nikto tuning code "${ch}" is blocked by ReconFlow recon-only policy. Only safe discovery codes 1 (interesting file), 2 (misconfig), 3 (info disclosure), and b (software identification) are permitted.`,
      );
    }
  }
  return Array.from(new Set(tokens)).join('');
}

export const niktoManifest: NodeManifest = validateNodeManifest({
  id: 'nikto',
  label: 'Nikto (Safe Tuning)',
  description: 'Web server misconfiguration & info-disclosure checker strictly restricted to safe tuning codes (1, 2, 3, b). Off in default templates.',
  category: 'Checks',
  legacyCategory: 'Scan',
  riskClass: 'active-light',
  binary: 'nikto',
  executionKind: 'cli',
  manDocUrl: 'https://github.com/sullo/nikto/wiki',
  manIsExternal: true,
  installRecipeId: 'nikto',
  minVersion: '2.5.0',
  inputTypes: ['host', 'url', 'port'],
  outputItemType: 'finding',
  outputSchema: {
    summary: 'Safe-tuning web server misconfiguration and information-disclosure findings from Nikto JSON output.',
    fields: [
      { path: 'type', type: '"finding"', description: 'Finding item type' },
      { path: 'value', type: 'string', description: 'Nikto check summary' },
      { path: 'meta.templateId', type: 'string?', description: 'Nikto check ID' },
      { path: 'meta.matchedAt', type: 'string', description: 'Matched URL' },
    ],
    sample: {
      type: 'finding',
      value: '[low] Missing X-Frame-Options header @ https://app.example.com/',
      source: 'nikto',
      firstSeen: '2026-12-09T12:00:00.000Z',
      meta: { templateId: 'nikto-001', severity: 'low', matchedAt: 'https://app.example.com/' },
    },
  },
  options: [
    {
      key: 'tuning',
      label: 'Allowed tuning codes (-Tuning)',
      group: 'Basic',
      type: 'string',
      flag: '-Tuning',
      default: '123b',
      placeholder: '123b',
      helpText: 'Strictly restricted to 1 (interesting files), 2 (misconfig), 3 (info disclosure), b (software ID). Codes 4,5,6,7,8,9,0,a,c,x are blocked.',
    },
    {
      key: 'maxTimeSec',
      label: 'Max scan duration (-maxtime sec)',
      group: 'Performance',
      type: 'int',
      flag: '-maxtime',
      range: { min: 30, max: 300 },
      default: 120,
      helpText: 'Hard cap on Nikto scan runtime in seconds.',
    },
    {
      key: 'pauseSec',
      label: 'Pause between tests (-Pause sec)',
      group: 'Performance',
      type: 'int',
      flag: '-Pause',
      range: { min: 0, max: 5 },
      default: 0,
      helpText: 'Optional polite delay between HTTP checks.',
    },
  ],
  requiredApiKeys: [],
  defaultRate: 10,
  notes: 'Off in default templates. Blocks injection/DoS/auth/evasion tuning codes (4,5,6,7,8,9,0,a,c,x) and -evasion.',
  provenance: {
    installRecipeId: 'nikto',
    installMethod: 'git-venv',
    installSource: 'https://github.com/sullo/nikto',
    verifiedOn: '2026-12-09',
    verifiedVersion: '2.5.x',
    requiresRoot: false,
    systemPackages: ['perl', 'libnet-ssleay-perl'],
    notes: 'Cloned to /opt/nikto with wrapper /usr/local/bin/nikto invoking /opt/nikto/program/nikto.pl.',
  },
  tool: {
    binary: 'nikto',
    versionArgs: ['-Version'],
    versionRegex: 'Nikto ([0-9]+\\.[0-9]+\\.[0-9]+)',
    githubRepo: 'sullo/nikto',
    recipes: [
      {
        id: 'git-opt',
        method: 'binary',
        label: 'git clone sullo/nikto into /opt/nikto',
        command: buildSafeCommand({
          binary: 'nikto',
          args: ['-Version'],
          timeoutSec: 30,
        }),
      },
    ],
  },
  summarizeConfig(cfg) {
    return `tuning=${String(cfg.tuning || '123b')} · max ${Number(cfg.maxTimeSec ?? 120)}s`;
  },
  buildCommand(cfg, input, ctx) {
    const urls = extractValidUrls(input, 'nikto', true);
    const tuning = validateNiktoTuning(String(cfg.tuning ?? '123b'));
    const args: string[] = [
      '-h',
      urls[0]!,
      '-Tuning',
      tuning,
      '-maxtime',
      `${Number(cfg.maxTimeSec ?? 120)}s`,
      '-Format',
      'json',
      '-o',
      '/dev/stdout',
      '-nointeractive',
    ];
    if (Number(cfg.pauseSec ?? 0) > 0) {
      args.push('-Pause', String(Number(cfg.pauseSec)));
    }
    return finalizeManifestCommand({
      manifest: niktoManifest,
      binary: 'nikto',
      args,
      timeoutSec: Number(cfg.maxTimeSec ?? 120) + 30,
      ctx,
    });
  },
  async *parseOutput(stdout: AsyncIterable<string>, sourceNode: string, options?: ParseOutputOptions): AsyncIterable<ReconItem> {
    const chunks: string[] = [];
    for await (const line of stdout) chunks.push(line);
    const raw = chunks.join('\n').trim();
    if (!raw) return;
    const jsonIdx = raw.indexOf('{');
    if (jsonIdx < 0) {
      options?.onMalformedLine?.(raw.slice(0, 160), 'Expected JSON output from nikto');
      return;
    }
    try {
      const obj = JSON.parse(raw.slice(jsonIdx)) as {
        host?: string;
        vulnerabilities?: Array<{ id?: string; msg?: string; url?: string; method?: string }>;
      };
      const host = String(obj.host ?? '').trim().toLowerCase();
      const ts = nowIso();
      for (const v of obj.vulnerabilities ?? []) {
        const msg = String(v.msg ?? '').trim();
        if (!msg) continue;
        const url = v.url ? `${host}${v.url}` : host;
        yield {
          key: `finding:nikto:${v.id ?? msg.slice(0, 32)}:${url}`,
          kind: 'finding',
          type: 'finding',
          value: `[low] ${msg} @ ${url}`,
          rootDomain: extractApexDomain(host),
          source: sourceNode,
          sources: [sourceNode],
          firstSeen: ts,
          meta: {
            templateId: `nikto-${v.id ?? 'check'}`,
            severity: 'low',
            matchedAt: url,
            method: v.method ?? 'GET',
          },
          metadata: {
            severity: 'low',
            templateId: `nikto-${v.id ?? 'check'}`,
            matchedAt: url,
            tags: ['nikto', 'misconfig'],
          },
        };
      }
    } catch {
      options?.onMalformedLine?.(raw.slice(0, 160), 'Malformed JSON from nikto');
    }
  },
});
