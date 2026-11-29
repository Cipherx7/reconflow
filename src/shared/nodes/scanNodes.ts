import { NucleiConfigSchema } from '../schemas';
import { NucleiEnvelopeSchema } from '../envelope';
import {
  SAFE_DEFAULT_NUCLEI_EXCLUDE_TAGS,
  buildSafeCommand,
  validateNucleiTags,
  validateSafePath,
  validateSafeTokenList,
} from '../safeCommand';
import { extractRootDomain } from '../scope';
import type { FindingSeverity, ReconItem, ReconNodePlugin } from '../types';
import type { z } from 'zod';

type NucleiCfg = z.infer<typeof NucleiConfigSchema>;

const VALID_SEVERITIES = new Set<FindingSeverity>(['info', 'low', 'medium', 'high', 'critical']);

function extractTargetsForNuclei(input: ReconItem[]): string[] {
  const targets = new Set<string>();
  for (const item of input) {
    if (item.kind === 'url') {
      targets.add(item.value);
    } else if (item.kind === 'host' || item.kind === 'subdomain' || item.kind === 'domain') {
      targets.add(item.value.startsWith('http') ? item.value : `https://${item.value}`);
    }
  }
  return Array.from(targets);
}

export const nucleiNode: ReconNodePlugin<NucleiCfg> = {
  type: 'nuclei',
  category: 'Scan',
  label: 'nuclei',
  description: 'Template-based security checks. Enforces non-intrusive recon tags by default.',
  docs: {
    man: 'https://docs.projectdiscovery.io/opensource/nuclei/overview',
    isExternal: true,
  },
  requiresServer: true,
  tool: {
    binary: 'nuclei',
    versionArgs: ['-version'],
    versionRegex: 'v?([0-9]+\\.[0-9]+\\.[0-9]+)',
    recipes: [
      {
        id: 'go',
        method: 'go',
        label: 'go install',
        command: buildSafeCommand({
          binary: 'go',
          args: ['install', '-v', 'github.com/projectdiscovery/nuclei/v3/cmd/nuclei@latest'],
          timeoutSec: 360,
        }),
      },
      {
        id: 'binary',
        method: 'binary',
        label: 'GitHub release binary',
        command: buildSafeCommand({
          binary: 'reconflow-fetch-release',
          args: ['projectdiscovery/nuclei', 'nuclei'],
          timeoutSec: 180,
        }),
      },
    ],
    postInstall: buildSafeCommand({
      binary: 'nuclei',
      args: ['-update-templates', '-silent'],
      timeoutSec: 240,
    }),
  },
  configSchema: NucleiConfigSchema,
  defaultConfig: {
    templates: '',
    tags: 'exposure,misconfig,tech,cve',
    excludeTags: 'dos,fuzz,intrusive,brute-force,exploit',
    severity: 'low,medium,high,critical',
    rateLimit: 75,
    concurrency: 20,
    timeoutSec: 300,
  },
  fields: [
    { key: 'tags', label: 'Template tags (safe recon tags only)', type: 'text', placeholder: 'exposure,misconfig,tech,cve' },
    { key: 'excludeTags', label: 'Excluded tags (intrusive tags always blocked)', type: 'text', placeholder: 'dos,fuzz,intrusive,brute-force,exploit' },
    { key: 'severity', label: 'Severity filter', type: 'text', placeholder: 'low,medium,high,critical' },
    { key: 'templates', label: 'Custom template path (optional)', type: 'text', placeholder: 'http/exposures/' },
    { key: 'rateLimit', label: 'Rate limit (req/s)', type: 'number', min: 1, max: 300 },
    { key: 'concurrency', label: 'Concurrency (-c)', type: 'number', min: 1, max: 100 },
    { key: 'timeoutSec', label: 'Timeout (seconds)', type: 'number', min: 30, max: 1800 },
  ],
  inputs: [{ id: 'in', label: 'hosts / urls', type: 'any', multiple: true }],
  outputs: [{ id: 'out', label: 'findings', type: 'findings' }],
  summarizeConfig(cfg) {
    return `${cfg.tags} · rl ${cfg.rateLimit}/s`;
  },
  buildCommand(cfg, input) {
    const targets = extractTargetsForNuclei(input);
    const includeTags = validateNucleiTags(validateSafeTokenList(cfg.tags, 'tags'));
    const userExcludes = validateSafeTokenList(cfg.excludeTags, 'excludeTags');
    // Always enforce non-intrusive exclusions as a hard invariant
    const mergedExcludes = Array.from(new Set([...SAFE_DEFAULT_NUCLEI_EXCLUDE_TAGS, ...userExcludes]));
    const severities = validateSafeTokenList(cfg.severity, 'severity').filter((s) =>
      VALID_SEVERITIES.has(s as FindingSeverity),
    );

    const args = ['-jsonl', '-silent', '-no-interactsh', '-stats', '-stats-json'];
    if (cfg.templates.trim()) {
      args.push('-t', validateSafePath(cfg.templates));
    }
    if (includeTags.length > 0) {
      args.push('-tags', includeTags.join(','));
    }
    args.push('-etags', mergedExcludes.join(','));
    if (severities.length > 0) {
      args.push('-severity', severities.join(','));
    }
    args.push('-rl', String(cfg.rateLimit), '-c', String(cfg.concurrency));

    return buildSafeCommand({
      binary: 'nuclei',
      args,
      stdinLines: targets.length > 0 ? targets : ['https://example.com'],
      timeoutSec: cfg.timeoutSec,
    });
  },
  async *parseOutput(stdout, sourceNode, options) {
    const seen = new Set<string>();
    for await (const rawLine of stdout) {
      const line = rawLine.trim();
      if (!line) continue;
      if (!line.startsWith('{')) {
        options?.onMalformedLine?.(line, 'Non-JSON line from nuclei');
        continue;
      }
      let obj: Record<string, unknown>;
      try {
        obj = JSON.parse(line) as Record<string, unknown>;
      } catch {
        options?.onMalformedLine?.(line, 'Malformed JSON line from nuclei');
        continue;
      }
      // Ignore nuclei -stats-json progress objects cleanly
      if ('percent' in obj || 'requests' in obj || 'rps' in obj) {
        if (!obj['template-id'] && !obj.templateID) continue;
      }
      if (!obj['template-id'] && !obj.templateID) {
        options?.onMalformedLine?.(line, 'Missing template-id in nuclei JSONL');
        continue;
      }
      const templateId = String(obj['template-id'] ?? obj.templateID ?? 'unknown-template');
      const info = (obj.info && typeof obj.info === 'object' ? obj.info : {}) as Record<string, unknown>;
      const rawSeverity = String(info.severity ?? 'info').toLowerCase();
      const severity: FindingSeverity = VALID_SEVERITIES.has(rawSeverity as FindingSeverity)
        ? (rawSeverity as FindingSeverity)
        : 'info';
      const templateName = String(info.name ?? templateId);
      const matchedAt = String(obj['matched-at'] ?? obj.matched ?? obj.host ?? '');
      if (!matchedAt) {
        options?.onMalformedLine?.(line, 'Missing matched-at in nuclei finding');
        continue;
      }

      const key = `finding:${templateId}:${matchedAt}`;
      if (seen.has(key)) continue;
      seen.add(key);

      const tags = Array.isArray(info.tags)
        ? info.tags.map(String)
        : typeof info.tags === 'string'
          ? info.tags.split(',').map((t) => t.trim()).filter(Boolean)
          : [];
      const evidence =
        Array.isArray(obj['extracted-results']) && obj['extracted-results'].length > 0
          ? obj['extracted-results'].map(String).join(', ')
          : typeof obj['matcher-name'] === 'string'
            ? obj['matcher-name']
            : typeof obj.response === 'string'
              ? obj.response.slice(0, 300)
              : undefined;

      const env = NucleiEnvelopeSchema.safeParse({
        type: 'finding',
        value: `[${severity}] ${templateId} — ${matchedAt}`,
        source: sourceNode,
        firstSeen: new Date().toISOString(),
        meta: {
          templateId,
          severity,
          matchedAt,
          tags,
          ...(evidence ? { evidence } : {}),
        },
      });
      if (!env.success) {
        options?.onMalformedLine?.(line, env.error.issues[0]?.message);
        continue;
      }

      yield {
        key,
        kind: 'finding',
        type: 'finding',
        value: env.data.value,
        rootDomain: extractRootDomain(matchedAt),
        source: env.data.source,
        sources: [sourceNode],
        firstSeen: env.data.firstSeen,
        meta: env.data.meta,
        metadata: {
          severity,
          templateId,
          templateName,
          matchedAt,
          tags,
          requestSnippet: typeof obj.request === 'string' ? obj.request.slice(0, 1500) : undefined,
          responseSnippet: typeof obj.response === 'string' ? obj.response.slice(0, 1500) : undefined,
        },
      };
    }
  },
};
