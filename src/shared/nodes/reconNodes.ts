import {
  SubfinderConfigSchema,
  AmassConfigSchema,
  DnsreconConfigSchema,
  TheHarvesterConfigSchema,
  GauConfigSchema,
} from '../schemas';
import {
  AmassEnvelopeSchema,
  DnsreconEnvelopeSchema,
  GauEnvelopeSchema,
  SubfinderEnvelopeSchema,
  TheHarvesterEnvelopeSchema,
} from '../envelope';
import {
  NoActionableTargetsError,
  buildSafeCommand,
  isValidAsn,
  isValidDomain,
  isValidIpOrCidr,
  normalizeAndValidateDomain,
  validateGauDate,
  validateSafeExtensions,
  validateSafePath,
  validateSafeTokenList,
} from '../safeCommand';
import { classifyDnsRecord, extractProbeableHost } from '../dnsClassification';
import { extractHostFromValue, extractRootDomain } from '../scope';
import type { ReconItem, ReconNodePlugin } from '../types';
import type { z } from 'zod';

type SubfinderCfg = z.infer<typeof SubfinderConfigSchema>;
type AmassCfg = z.infer<typeof AmassConfigSchema>;
type DnsreconCfg = z.infer<typeof DnsreconConfigSchema>;
type TheHarvesterCfg = z.infer<typeof TheHarvesterConfigSchema>;
type GauCfg = z.infer<typeof GauConfigSchema>;

function extractUniqueDomains(input: ReconItem[]): string[] {
  const set = new Set<string>();
  for (const item of input) {
    const host = extractProbeableHost(item);
    if (host && isValidDomain(host)) {
      set.add(normalizeAndValidateDomain(host));
    }
  }
  return Array.from(set);
}

export const subfinderNode: ReconNodePlugin<SubfinderCfg> = {
  type: 'subfinder',
  category: 'Recon',
  label: 'subfinder',
  description: 'Passive subdomain discovery across public certificate and OSINT sources.',
  docs: {
    man: 'https://docs.projectdiscovery.io/opensource/subfinder/overview',
    isExternal: true,
  },
  requiresServer: true,
  tool: {
    binary: 'subfinder',
    versionArgs: ['-version'],
    versionRegex: 'v?([0-9]+\\.[0-9]+\\.[0-9]+)',
    githubRepo: 'projectdiscovery/subfinder',
    preferredAbsPath: '$HOME/go/bin/subfinder',
    recipes: [
      {
        id: 'go',
        method: 'go',
        label: 'go install',
        command: buildSafeCommand({
          binary: 'go',
          args: ['install', '-v', 'github.com/projectdiscovery/subfinder/v2/cmd/subfinder@latest'],
          timeoutSec: 360,
        }),
      },
    ],
  },
  configSchema: SubfinderConfigSchema,
  defaultConfig: {
    sources: '',
    recursive: false,
    allSources: false,
    rateLimit: 50,
    timeoutSec: 120,
    providerConfigPath: '',
  },
  fields: [
    { key: 'sources', label: 'Sources (optional, comma-separated)', type: 'text', placeholder: 'crtsh,virustotal,shodan' },
    { key: 'rateLimit', label: 'Rate limit (req/s)', type: 'number', min: 1, max: 500 },
    { key: 'timeoutSec', label: 'Timeout (seconds)', type: 'number', min: 10, max: 1800 },
    { key: 'recursive', label: 'Recursive enumeration', type: 'boolean' },
    { key: 'allSources', label: 'Use all configured sources', type: 'boolean' },
    { key: 'providerConfigPath', label: 'Provider config path (optional)', type: 'text', placeholder: '~/reconflow/configs/subfinder-providers.yaml' },
  ],
  inputs: [{ id: 'in', label: 'domains', type: 'domains', multiple: true }],
  outputs: [{ id: 'out', label: 'hosts', type: 'hosts' }],
  summarizeConfig(cfg) {
    return `rl ${cfg.rateLimit}/s${cfg.recursive ? ' · recursive' : ''}${cfg.sources ? ` · ${cfg.sources}` : ''}`;
  },
  buildCommand(cfg, input, ctx) {
    const domains = extractUniqueDomains(input);
    if (domains.length === 0) {
      throw new NoActionableTargetsError('subfinder', 'No valid in-scope domains received for subfinder.');
    }
    const args = ['-silent', '-json', '-rl', String(cfg.rateLimit), '-timeout', String(Math.min(cfg.timeoutSec, 120))];
    if (domains.length === 1 && domains[0]) {
      args.push('-d', domains[0]);
    }
    const sources = validateSafeTokenList(cfg.sources, 'sources');
    if (sources.length > 0) {
      args.push('-sources', sources.join(','));
    }
    if (cfg.recursive) args.push('-recursive');
    if (cfg.allSources) args.push('-all');
    const providerPath = validateSafePath(cfg.providerConfigPath || ctx?.providerConfigPath || '');
    if (providerPath) {
      args.push('-pc', providerPath);
    }
    return buildSafeCommand({
      binary: 'subfinder',
      args,
      stdinLines: domains.length > 1 ? domains : undefined,
      timeoutSec: cfg.timeoutSec,
    });
  },
  async *parseOutput(stdout, sourceNode, options) {
    const seen = new Set<string>();
    for await (const rawLine of stdout) {
      const line = rawLine.trim();
      if (!line) continue;
      let host = '';
      let providerSources: string[] = [];
      let ips: string[] = [];

      if (line.startsWith('{')) {
        try {
          const parsed = JSON.parse(line) as {
            host?: unknown;
            source?: unknown;
            sources?: unknown;
            ip?: unknown;
            host_ip?: unknown;
            ips?: unknown;
            a?: unknown;
          };
          if (typeof parsed.host === 'string') host = parsed.host.trim().toLowerCase();
          if (Array.isArray(parsed.sources)) {
            providerSources = parsed.sources.map(String).filter(Boolean);
          } else if (typeof parsed.source === 'string' && parsed.source.trim()) {
            providerSources = [parsed.source.trim()];
          }
          const rawIps: string[] = [];
          if (typeof parsed.ip === 'string' && parsed.ip.trim()) rawIps.push(parsed.ip.trim());
          if (typeof parsed.host_ip === 'string' && parsed.host_ip.trim()) rawIps.push(parsed.host_ip.trim());
          if (Array.isArray(parsed.ips)) {
            for (const x of parsed.ips) if (typeof x === 'string' && x.trim()) rawIps.push(x.trim());
          }
          if (Array.isArray(parsed.a)) {
            for (const x of parsed.a) if (typeof x === 'string' && x.trim()) rawIps.push(x.trim());
          }
          ips = Array.from(new Set(rawIps.filter((x) => isValidIpOrCidr(x))));
        } catch {
          options?.onMalformedLine?.(line, 'Invalid JSON line from subfinder');
          continue;
        }
      } else if (isValidDomain(line.toLowerCase())) {
        host = line.toLowerCase();
      } else {
        options?.onMalformedLine?.(line, 'Unrecognized non-JSON line from subfinder');
        continue;
      }

      if (!host || !isValidDomain(host)) {
        options?.onMalformedLine?.(line, 'Invalid hostname in subfinder output');
        continue;
      }

      const key = `subdomain:${host}`;
      if (seen.has(key)) continue;
      seen.add(key);

      const ip = ips[0];
      const firstSeen = new Date().toISOString();
      const meta = {
        sources: providerSources.length > 0 ? providerSources : [sourceNode],
        ...(ip ? { ip } : {}),
        ...(ips.length > 0 ? { ips } : {}),
      };
      const envelope = SubfinderEnvelopeSchema.safeParse({
        type: 'subdomain',
        value: host,
        source: sourceNode,
        firstSeen,
        meta,
      });
      if (!envelope.success) {
        options?.onMalformedLine?.(line, envelope.error.issues[0]?.message);
        continue;
      }

      yield {
        key,
        kind: 'subdomain',
        type: 'subdomain',
        value: envelope.data.value,
        rootDomain: extractRootDomain(envelope.data.value),
        source: envelope.data.source,
        sources: [sourceNode, ...providerSources.map((p) => `${sourceNode}:${p}`)],
        firstSeen: envelope.data.firstSeen,
        meta: envelope.data.meta,
        metadata: ip ? { ip, ips } : undefined,
      };
    }
  },
};

export const amassNode: ReconNodePlugin<AmassCfg> = {
  type: 'amass',
  category: 'Recon',
  label: 'amass',
  description: 'Subdomain discovery and asset relationship mapping (passive by default, brute off).',
  docs: {
    man: 'https://owasp-amass.github.io/docs',
    isExternal: true,
  },
  requiresServer: true,
  tool: {
    binary: 'amass',
    versionArgs: ['-version'],
    versionRegex: 'v?([0-9]+\\.[0-9]+\\.[0-9]+)',
    githubRepo: 'owasp-amass/amass',
    preferredAbsPath: '$HOME/go/bin/amass',
    recipes: [
      {
        id: 'go',
        method: 'go',
        label: 'go install (Amass v5)',
        command: buildSafeCommand({
          binary: 'go',
          args: ['install', '-v', 'github.com/owasp-amass/amass/v5/cmd/amass@main'],
          env: { CGO_ENABLED: '0' },
          timeoutSec: 600,
        }),
      },
    ],
  },
  configSchema: AmassConfigSchema,
  defaultConfig: {
    mode: 'passive',
    brute: false,
    asn: '',
    cidr: '',
    emitGraph: true,
    timeoutMin: 10,
  },
  fields: [
    { key: 'mode', label: 'Enumeration mode (v5 passive default)', type: 'select', options: ['passive', 'active'] },
    { key: 'brute', label: 'Enable brute-forcing (active mode only)', type: 'boolean' },
    { key: 'asn', label: 'ASN filter (optional)', type: 'text', placeholder: 'AS15133' },
    { key: 'cidr', label: 'CIDR range (optional)', type: 'text', placeholder: '93.184.216.0/24' },
    { key: 'emitGraph', label: 'Emit asset relationship edges for Graph view', type: 'boolean' },
    { key: 'timeoutMin', label: 'Timeout (minutes)', type: 'number', min: 1, max: 60 },
  ],
  inputs: [{ id: 'in', label: 'domains', type: 'domains', multiple: true }],
  outputs: [
    { id: 'out', label: 'hosts', type: 'hosts' },
    { id: 'graph', label: 'graph', type: 'graph' },
  ],
  summarizeConfig(cfg) {
    return `v5 ${cfg.mode}${cfg.mode === 'active' && cfg.brute ? ' · brute' : ''} · ${cfg.timeoutMin}m`;
  },
  buildCommand(cfg, input, ctx) {
    const domains = extractUniqueDomains(input);
    if (domains.length === 0 && !cfg.asn.trim() && !cfg.cidr.trim()) {
      throw new NoActionableTargetsError('amass', 'No valid in-scope domains, ASN, or CIDR received for amass.');
    }
    // Amass v5 runs passively by default; legacy -passive flag was removed in v5.
    const args = ['enum'];
    if (cfg.mode === 'active') {
      args.push('-active');
      if (cfg.brute) args.push('-brute');
    }
    if (domains.length > 0) {
      args.push('-d', domains.join(','));
    }
    if (cfg.asn.trim()) {
      if (!isValidAsn(cfg.asn)) throw new Error(`Invalid ASN "${cfg.asn}"`);
      args.push('-asn', cfg.asn.trim().toUpperCase().replace(/^AS/, ''));
    }
    if (cfg.cidr.trim()) {
      if (!isValidIpOrCidr(cfg.cidr)) throw new Error(`Invalid CIDR "${cfg.cidr}"`);
      args.push('-cidr', cfg.cidr.trim());
    }
    if (ctx?.runDir) {
      args.push('-dir', validateSafePath(ctx.runDir));
    }
    args.push('-timeout', String(cfg.timeoutMin), '-nocolor');
    return buildSafeCommand({
      binary: 'amass',
      args,
      timeoutSec: cfg.timeoutMin * 60 + 30,
    });
  },
  async *parseOutput(stdout, sourceNode, options) {
    const seen = new Set<string>();
    const edgeRe = /^([^\s]+)\s+\(([^)]+)\)\s+-->\s+([a-z0-9_]+)\s+-->\s+([^\s]+)\s+\(([^)]+)\)$/i;
    const subsLineRe = /^(?:\[([^\]]+)\]\s+)?([a-z0-9.-]+\.[a-z]{2,})(?:\s+([0-9a-fA-F:.,]+))?$/i;

    for await (const rawLine of stdout) {
      const line = rawLine.trim();
      if (!line || line.startsWith('The enumeration') || line.startsWith('OWASP Amass') || line.startsWith('Querying')) continue;

      if (line.startsWith('{')) {
        try {
          const parsed = JSON.parse(line) as {
            name?: unknown;
            asset?: { name?: unknown };
            sources?: unknown;
            addresses?: Array<{ ip?: unknown; asn?: unknown; desc?: unknown }>;
          };
          const rawName =
            typeof parsed.name === 'string'
              ? parsed.name
              : typeof parsed.asset?.name === 'string'
                ? parsed.asset.name
                : '';
          const host = rawName.trim().toLowerCase();
          if (!host || !isValidDomain(host)) {
            options?.onMalformedLine?.(line, 'Missing valid hostname in amass JSON');
            continue;
          }
          const key = `subdomain:${host}`;
          if (seen.has(key)) continue;
          seen.add(key);
          const sources = Array.isArray(parsed.sources) ? parsed.sources.map(String).filter(Boolean) : [sourceNode];
          const ips = Array.isArray(parsed.addresses)
            ? Array.from(
                new Set(
                  parsed.addresses
                    .map((a) => (typeof a?.ip === 'string' ? a.ip.trim() : ''))
                    .filter((x) => Boolean(x) && isValidIpOrCidr(x)),
                ),
              )
            : [];
          const ip = ips[0];
          const firstAsn = Array.isArray(parsed.addresses)
            ? parsed.addresses.find((a) => a?.asn !== undefined && a?.asn !== null)
            : undefined;
          const asnNum =
            firstAsn && (typeof firstAsn.asn === 'number' || typeof firstAsn.asn === 'string')
              ? String(firstAsn.asn).trim()
              : undefined;
          const asnObj = asnNum
            ? {
                as_number: asnNum.toUpperCase().startsWith('AS') ? asnNum.toUpperCase() : `AS${asnNum}`,
                ...(typeof firstAsn?.desc === 'string' && firstAsn.desc ? { as_name: firstAsn.desc } : {}),
              }
            : undefined;
          const env = AmassEnvelopeSchema.safeParse({
            type: 'subdomain',
            value: host,
            source: sourceNode,
            firstSeen: new Date().toISOString(),
            meta: {
              sources,
              ...(ip ? { ip } : {}),
              ...(ips.length > 0 ? { ips } : {}),
              ...(asnObj ? { asn: asnObj } : {}),
            },
          });
          if (!env.success) {
            options?.onMalformedLine?.(line, env.error.issues[0]?.message);
            continue;
          }
          yield {
            key,
            kind: 'subdomain',
            type: 'subdomain',
            value: env.data.value,
            rootDomain: extractRootDomain(env.data.value),
            source: env.data.source,
            sources: [sourceNode, ...sources],
            firstSeen: env.data.firstSeen,
            meta: env.data.meta,
            metadata: ip ? { ip, ips } : undefined,
          };
        } catch {
          options?.onMalformedLine?.(line, 'Invalid JSON line from amass');
        }
        continue;
      }

      const edgeMatch = edgeRe.exec(line);
      if (edgeMatch) {
        const [, srcVal, , relation, dstVal, dstType] = edgeMatch;
        if (!srcVal || !dstVal || !relation) continue;
        const srcClean = srcVal.toLowerCase();
        const dstClean = dstVal.toLowerCase();
        const ip = isValidIpOrCidr(dstClean) ? dstClean : undefined;

        if (isValidDomain(srcClean) && !seen.has(`subdomain:${srcClean}`)) {
          seen.add(`subdomain:${srcClean}`);
          const env = AmassEnvelopeSchema.safeParse({
            type: 'subdomain',
            value: srcClean,
            source: sourceNode,
            firstSeen: new Date().toISOString(),
            meta: {
              sources: [sourceNode],
              ...(ip ? { ip, ips: [ip] } : {}),
              relation,
              targetNode: dstClean,
              recordType: dstType,
            },
          });
          if (env.success) {
            yield {
              key: `subdomain:${srcClean}`,
              kind: 'subdomain',
              type: 'subdomain',
              value: env.data.value,
              rootDomain: extractRootDomain(srcClean),
              source: env.data.source,
              sources: [sourceNode],
              firstSeen: env.data.firstSeen,
              meta: env.data.meta,
              metadata: {
                relation,
                targetNode: dstClean,
                recordType: dstType,
                ...(ip ? { ip, ips: [ip] } : {}),
              },
            };
          }
        } else {
          // Preserve secondary relations (e.g. additional A/AAAA/CNAME/ASN edges for the same host)
          const edgeKey = `edge:${srcClean}:${relation}:${dstClean}`;
          if (!seen.has(edgeKey)) {
            seen.add(edgeKey);
            yield {
              key: edgeKey,
              kind: 'graph_edge',
              type: 'subdomain',
              value: srcClean,
              rootDomain: isValidDomain(srcClean) ? extractRootDomain(srcClean) : undefined,
              source: sourceNode,
              sources: [sourceNode],
              firstSeen: new Date().toISOString(),
              meta: {
                sources: [sourceNode],
                relation,
                targetNode: dstClean,
                recordType: dstType,
                ...(ip ? { ip, ips: [ip] } : {}),
              },
              metadata: {
                relation,
                targetNode: dstClean,
                recordType: dstType,
                ...(ip ? { ip, ips: [ip] } : {}),
              },
            };
          }
        }
        continue;
      }

      const subsMatch = subsLineRe.exec(line);
      const hostCandidate = (subsMatch?.[2] ?? line).toLowerCase();
      if (isValidDomain(hostCandidate)) {
        if (seen.has(`subdomain:${hostCandidate}`)) continue;
        seen.add(`subdomain:${hostCandidate}`);
        const srcTag = subsMatch?.[1]?.trim();
        const ips = subsMatch?.[3]
          ? Array.from(
              new Set(
                subsMatch[3]
                  .split(',')
                  .map((s) => s.trim())
                  .filter((s) => Boolean(s) && isValidIpOrCidr(s)),
              ),
            )
          : [];
        const ip = ips[0];
        const sources = srcTag ? [srcTag] : [sourceNode];
        const env = AmassEnvelopeSchema.safeParse({
          type: 'subdomain',
          value: hostCandidate,
          source: sourceNode,
          firstSeen: new Date().toISOString(),
          meta: { sources, ...(ip ? { ip } : {}), ...(ips.length > 0 ? { ips } : {}) },
        });
        if (env.success) {
          yield {
            key: `subdomain:${hostCandidate}`,
            kind: 'subdomain',
            type: 'subdomain',
            value: env.data.value,
            rootDomain: extractRootDomain(hostCandidate),
            source: env.data.source,
            sources: srcTag ? [sourceNode, `${sourceNode}:${srcTag}`] : [sourceNode],
            firstSeen: env.data.firstSeen,
            meta: env.data.meta,
            metadata: ip ? { ip, ips } : undefined,
          };
        }
      } else {
        options?.onMalformedLine?.(line, 'Unrecognized line from amass');
      }
    }
  },
};

export const dnsreconNode: ReconNodePlugin<DnsreconCfg> = {
  type: 'dnsrecon',
  category: 'Recon',
  label: 'dnsrecon',
  description: 'DNS enumeration (A, AAAA, MX, NS, TXT, SOA, SRV, CNAME) and zone-transfer checks.',
  docs: {
    man: 'https://github.com/darkoperator/dnsrecon',
    isExternal: true,
  },
  requiresServer: true,
  tool: {
    binary: 'dnsrecon',
    versionArgs: ['--version'],
    versionRegex: '([0-9]+\\.[0-9]+\\.[0-9]+)',
    preferredAbsPath: '/usr/local/bin/dnsrecon',
    recipes: [
      {
        id: 'uv',
        method: 'uv',
        label: 'uv sync (official darkoperator/dnsrecon -> /opt/dnsrecon)',
        command: buildSafeCommand({
          binary: 'uv',
          args: ['run', '--project', '/opt/dnsrecon', 'dnsrecon', '--version'],
          timeoutSec: 300,
        }),
      },
    ],
  },
  configSchema: DnsreconConfigSchema,
  defaultConfig: {
    scanType: 'std',
    threads: 10,
    timeoutSec: 120,
  },
  fields: [
    { key: 'scanType', label: 'Scan type', type: 'select', options: ['std', 'axfr', 'srv', 'zonewalk', 'brt'] },
    { key: 'threads', label: 'Threads', type: 'number', min: 1, max: 50 },
    { key: 'timeoutSec', label: 'Timeout (seconds)', type: 'number', min: 10, max: 900 },
  ],
  inputs: [{ id: 'in', label: 'domains', type: 'domains', multiple: true }],
  outputs: [{ id: 'out', label: 'dns_records', type: 'dns_records' }],
  summarizeConfig(cfg) {
    return `-t ${cfg.scanType} · ${cfg.threads} threads`;
  },
  buildCommand(cfg, input) {
    const domains = extractUniqueDomains(input);
    const target = domains[0];
    if (!target) {
      throw new NoActionableTargetsError('dnsrecon', 'No valid in-scope domain received for dnsrecon.');
    }
    return buildSafeCommand({
      binary: 'dnsrecon',
      args: ['-d', target, '-t', cfg.scanType, '--threads', String(cfg.threads), '-j', '-'],
      timeoutSec: cfg.timeoutSec,
    });
  },
  async *parseOutput(stdout, sourceNode, options) {
    const seen = new Set<string>();
    const logLineRe =
      /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?\s+(INFO|WARNING|WARN|ERROR|DEBUG|CRITICAL)\s+(.+)$/i;
    const plainRecRe =
      /^(?:\[\*\]\s+|\[\+\]\s+)?(A|AAAA|MX|NS|TXT|SOA|SRV|CNAME|PTR|CAA|SPF)\s+([^\s]+)\s+(.+)$/i;
    const queriedDomainRe =
      /(?:Starting enumeration for domain:|Performing General Enumeration (?:against|of Domain):)\s*([a-z0-9._-]+\.[a-z]{2,})/i;
    const jsonBuffer: string[] = [];
    const allowedRecordTypes = new Set(['A', 'AAAA', 'MX', 'NS', 'TXT', 'SOA', 'SRV', 'CNAME', 'PTR', 'CAA', 'SPF']);
    let queriedDomain = '';

    const emitRecord = (
      recordType: string,
      host: string,
      target: string,
      ttl?: number,
    ): ReconItem | null => {
      const key = `dns:${recordType}:${host}:${target}`;
      if (seen.has(key)) return null;
      seen.add(key);
      const classification = classifyDnsRecord({
        recordType,
        host,
        target,
        queriedDomain: queriedDomain || undefined,
      });
      const env = DnsreconEnvelopeSchema.safeParse({
        type: 'dns_record',
        value: host,
        source: sourceNode,
        firstSeen: new Date().toISOString(),
        meta: {
          recordType,
          target,
          assetClass: classification.assetClass,
          assetReason: classification.assetReason,
          ...(classification.probeableHost ? { probeableHost: classification.probeableHost } : {}),
          ...(queriedDomain ? { queriedDomain } : {}),
          ...(typeof ttl === 'number' && Number.isFinite(ttl) ? { ttl } : {}),
        },
      });
      if (!env.success) {
        options?.onMalformedLine?.(`${recordType} ${host} ${target}`, env.error.issues[0]?.message);
        return null;
      }
      const rootDomain = queriedDomain ? extractRootDomain(queriedDomain) : extractRootDomain(host);
      return {
        key,
        kind: 'dns_record',
        type: 'dns_record',
        value: env.data.value,
        rootDomain,
        source: env.data.source,
        sources: [sourceNode],
        firstSeen: env.data.firstSeen,
        meta: env.data.meta,
        metadata: {
          recordType,
          recordValue: target,
          assetClass: classification.assetClass,
          assetReason: classification.assetReason,
          probeableHost: classification.probeableHost,
          ip: classification.resolvedIp ?? (recordType === 'A' || recordType === 'AAAA' ? target : undefined),
        },
      };
    };

    for await (const rawLine of stdout) {
      const line = rawLine.replace(/\u001b\[[0-9;]*m/g, '').trim();
      if (!line) continue;

      // Capture queried domain from dnsrecon banner/status lines
      const qm = queriedDomainRe.exec(line);
      if (qm && qm[1]) {
        queriedDomain = qm[1].toLowerCase().replace(/\.+$/, '');
      }

      // Handle dnsrecon v1.6.x structured timestamped log lines:
      // e.g. "2026-11-30T18:43:27.876690+0000 INFO A cyberx.org.in 216.198.79.1"
      const logMatch = logLineRe.exec(line);
      if (logMatch) {
        const level = (logMatch[1] ?? '').toUpperCase();
        const body = (logMatch[2] ?? '').trim();
        if (level === 'INFO' || level === 'DEBUG') {
          const recMatch = plainRecRe.exec(body);
          if (recMatch && recMatch[1] && recMatch[2] && recMatch[3]) {
            const recordType = recMatch[1].toUpperCase();
            const host = recMatch[2].toLowerCase().replace(/\.$/, '');
            const val = recMatch[3].trim();
            const item = emitRecord(recordType, host, val);
            if (item) yield item;
          }
        }
        // Status/progress/Bind Version/No SRV/DNSSEC log lines are expected and not malformed
        continue;
      }

      if (line.startsWith('[') && !line.startsWith('[*]') && !line.startsWith('[-]') && !line.startsWith('[+]')) {
        jsonBuffer.push(line);
        continue;
      }
      if (jsonBuffer.length > 0) {
        jsonBuffer.push(line);
        continue;
      }
      if (line.startsWith('{')) {
        try {
          const rec = JSON.parse(line) as Record<string, unknown>;
          const recordType = String(rec.type ?? '').toUpperCase();
          if (recordType === 'SCANINFO') continue;
          if (!allowedRecordTypes.has(recordType)) {
            options?.onMalformedLine?.(line, 'Unsupported DNS record type');
            continue;
          }
          const host = String(rec.name ?? rec.domain ?? '').toLowerCase().replace(/\.$/, '');
          const val = String(rec.address ?? rec.exchange ?? rec.target ?? rec.strings ?? rec.mname ?? '').trim();
          const ttl = typeof rec.ttl === 'number' ? rec.ttl : undefined;
          if (!host || !val) {
            options?.onMalformedLine?.(line, 'Missing name or target in dnsrecon JSON');
            continue;
          }
          const item = emitRecord(recordType, host, val, ttl);
          if (item) yield item;
        } catch {
          options?.onMalformedLine?.(line, 'Invalid JSON line from dnsrecon');
        }
        continue;
      }
      const m = plainRecRe.exec(line);
      if (m && m[1] && m[2] && m[3]) {
        const recordType = m[1].toUpperCase();
        const host = m[2].toLowerCase().replace(/\.$/, '');
        const val = m[3].trim();
        const item = emitRecord(recordType, host, val);
        if (item) yield item;
      } else if (!line.startsWith('[*]') && !line.startsWith('[-]') && !line.startsWith('[+]')) {
        options?.onMalformedLine?.(line, 'Unrecognized line from dnsrecon');
      }
    }

    if (jsonBuffer.length > 0) {
      try {
        const parsed = JSON.parse(jsonBuffer.join('\n')) as Array<Record<string, unknown>>;
        if (!Array.isArray(parsed)) {
          options?.onMalformedLine?.(jsonBuffer[0] ?? '', 'Expected JSON array from dnsrecon');
        } else {
          for (const rec of parsed) {
            const recordType = String(rec.type ?? '').toUpperCase();
            if (recordType === 'SCANINFO') continue;
            if (!allowedRecordTypes.has(recordType)) {
              options?.onMalformedLine?.(JSON.stringify(rec), 'Unsupported or missing DNS record type');
              continue;
            }
            const host = String(rec.name ?? rec.domain ?? '').toLowerCase().replace(/\.$/, '');
            const val = String(rec.address ?? rec.exchange ?? rec.target ?? rec.strings ?? rec.mname ?? '').trim();
            const ttl = typeof rec.ttl === 'number' ? rec.ttl : undefined;
            if (!host || !val) {
              options?.onMalformedLine?.(JSON.stringify(rec), 'Missing name or target in dnsrecon JSON');
              continue;
            }
            const item = emitRecord(recordType, host, val, ttl);
            if (item) yield item;
          }
        }
      } catch {
        options?.onMalformedLine?.(jsonBuffer[0] ?? '', 'Malformed JSON array from dnsrecon');
      }
    }
  },
};

export const theHarvesterNode: ReconNodePlugin<TheHarvesterCfg> = {
  type: 'theharvester',
  category: 'Recon',
  label: 'theHarvester',
  description: 'Gather emails, subdomains, and IPs from public OSINT engines.',
  docs: {
    man: 'https://github.com/laramies/theHarvester',
    isExternal: true,
  },
  requiresServer: true,
  tool: {
    binary: 'theHarvester',
    versionArgs: ['-h'],
    versionRegex: '([0-9]+\\.[0-9]+\\.[0-9]+)',
    preferredAbsPath: '/usr/local/bin/theHarvester',
    recipes: [
      {
        id: 'uv',
        method: 'uv',
        label: 'uv sync (official laramies/theHarvester -> /opt/theHarvester)',
        command: buildSafeCommand({
          binary: 'uv',
          args: ['run', '--project', '/opt/theHarvester', 'theHarvester', '-h'],
          timeoutSec: 360,
        }),
      },
    ],
  },
  configSchema: TheHarvesterConfigSchema,
  defaultConfig: {
    sources: 'crtsh,rapiddns,otx,hackertarget,urlscan',
    limit: 200,
    dnsLookup: false,
    timeoutSec: 180,
  },
  fields: [
    { key: 'sources', label: 'OSINT sources (comma separated)', type: 'text', placeholder: 'crtsh,rapiddns,otx,urlscan' },
    { key: 'limit', label: 'Result limit', type: 'number', min: 10, max: 2000 },
    { key: 'dnsLookup', label: 'Perform DNS lookup on hosts', type: 'boolean' },
    { key: 'timeoutSec', label: 'Timeout (seconds)', type: 'number', min: 15, max: 900 },
  ],
  inputs: [{ id: 'in', label: 'domains', type: 'domains', multiple: true }],
  outputs: [{ id: 'out', label: 'hosts & emails', type: 'any' }],
  summarizeConfig(cfg) {
    return `${cfg.sources.split(',').slice(0, 3).join(',')} · limit ${cfg.limit}`;
  },
  buildCommand(cfg, input) {
    const domains = extractUniqueDomains(input);
    const target = domains[0];
    if (!target) {
      throw new NoActionableTargetsError('theHarvester', 'No valid in-scope domain received for theHarvester.');
    }
    const sources = validateSafeTokenList(cfg.sources, 'sources');
    const args = ['-d', target, '-b', sources.join(','), '-l', String(cfg.limit)];
    if (cfg.dnsLookup) args.push('-n');
    return buildSafeCommand({
      binary: 'theHarvester',
      args,
      timeoutSec: cfg.timeoutSec,
    });
  },
  async *parseOutput(stdout, sourceNode, options) {
    const seen = new Set<string>();
    const emailRe = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;
    let section: 'none' | 'emails' | 'hosts' | 'ips' = 'none';
    let currentEngine = 'osint';

    for await (const rawLine of stdout) {
      const line = rawLine.trim();
      if (!line || line.startsWith('---') || line.startsWith('*')) continue;

      const engineMatch = /\[\*\]\s+Searching\s+([a-zA-Z0-9._-]+)/i.exec(line);
      if (engineMatch?.[1]) {
        currentEngine = engineMatch[1].toLowerCase();
        continue;
      }

      if (line.includes('Emails found:')) {
        section = 'emails';
        continue;
      }
      if (line.includes('Hosts found:')) {
        section = 'hosts';
        continue;
      }
      if (line.includes('IPs found:')) {
        section = 'ips';
        continue;
      }
      if (line.startsWith('[*]') || line.startsWith('[')) continue;

      if (line.startsWith('{')) {
        try {
          const obj = JSON.parse(line) as {
            emails?: unknown[];
            hosts?: unknown[];
            ips?: unknown[];
            source?: unknown;
          };
          const engine = typeof obj.source === 'string' && obj.source ? obj.source : currentEngine;
          for (const e of Array.isArray(obj.emails) ? obj.emails : []) {
            const val = String(e).trim().toLowerCase();
            if (!emailRe.test(val) || seen.has(`email:${val}`)) continue;
            seen.add(`email:${val}`);
            const env = TheHarvesterEnvelopeSchema.safeParse({
              type: 'email',
              value: val,
              source: sourceNode,
              firstSeen: new Date().toISOString(),
              meta: { sourceEngine: engine },
            });
            if (env.success) {
              yield {
                key: `email:${val}`,
                kind: 'email',
                type: 'email',
                value: env.data.value,
                rootDomain: extractRootDomain(val),
                source: env.data.source,
                sources: [sourceNode],
                firstSeen: env.data.firstSeen,
                meta: env.data.meta,
              };
            }
          }
          for (const h of Array.isArray(obj.hosts) ? obj.hosts : []) {
            const rawHostEntry = String(h).trim();
            const colonIdx = rawHostEntry.indexOf(':');
            const hostPart = colonIdx >= 0 ? rawHostEntry.slice(0, colonIdx) : rawHostEntry;
            const ipTail = colonIdx >= 0 ? rawHostEntry.slice(colonIdx + 1) : '';
            const host = hostPart.trim().toLowerCase();
            if (!isValidDomain(host) || seen.has(`subdomain:${host}`)) continue;
            seen.add(`subdomain:${host}`);
            const ips = ipTail
              ? Array.from(
                  new Set(
                    ipTail
                      .split(',')
                      .map((s) => s.trim())
                      .filter((s) => Boolean(s) && isValidIpOrCidr(s)),
                  ),
                )
              : [];
            const ip = ips[0];
            const env = TheHarvesterEnvelopeSchema.safeParse({
              type: 'subdomain',
              value: host,
              source: sourceNode,
              firstSeen: new Date().toISOString(),
              meta: { sourceEngine: engine, ...(ip ? { ip } : {}), ...(ips.length > 0 ? { ips } : {}) },
            });
            if (env.success) {
              yield {
                key: `subdomain:${host}`,
                kind: 'subdomain',
                type: 'subdomain',
                value: env.data.value,
                rootDomain: extractRootDomain(host),
                source: env.data.source,
                sources: [sourceNode],
                firstSeen: env.data.firstSeen,
                meta: env.data.meta,
                metadata: ip ? { ip, ips } : undefined,
              };
            }
          }
        } catch {
          options?.onMalformedLine?.(line, 'Invalid JSON line from theHarvester');
        }
        continue;
      }

      if (emailRe.test(line)) {
        const val = line.toLowerCase();
        const key = `email:${val}`;
        if (!seen.has(key)) {
          seen.add(key);
          const env = TheHarvesterEnvelopeSchema.safeParse({
            type: 'email',
            value: val,
            source: sourceNode,
            firstSeen: new Date().toISOString(),
            meta: { sourceEngine: currentEngine },
          });
          if (env.success) {
            yield {
              key,
              kind: 'email',
              type: 'email',
              value: env.data.value,
              rootDomain: extractRootDomain(val),
              source: env.data.source,
              sources: [sourceNode],
              firstSeen: env.data.firstSeen,
              meta: env.data.meta,
            };
          }
        }
        continue;
      }

      if (section === 'ips' && isValidIpOrCidr(line)) {
        const key = `host:${line}`;
        if (!seen.has(key)) {
          seen.add(key);
          const env = TheHarvesterEnvelopeSchema.safeParse({
            type: 'host',
            value: line,
            source: sourceNode,
            firstSeen: new Date().toISOString(),
            meta: { sourceEngine: currentEngine, ip: line },
          });
          if (env.success) {
            yield {
              key: `ip:${line}`,
              kind: 'ip',
              type: 'host',
              value: env.data.value,
              source: env.data.source,
              sources: [sourceNode],
              firstSeen: env.data.firstSeen,
              meta: env.data.meta,
              metadata: { ip: line },
            };
          }
        }
        continue;
      }

      const colonIdx = line.indexOf(':');
      const hostPart = colonIdx >= 0 ? line.slice(0, colonIdx) : line;
      const ipTail = colonIdx >= 0 ? line.slice(colonIdx + 1) : '';
      const host = hostPart.trim().toLowerCase();
      if (section === 'hosts' && isValidDomain(host)) {
        const key = `subdomain:${host}`;
        if (!seen.has(key)) {
          seen.add(key);
          const ips = ipTail
            ? Array.from(
                new Set(
                  ipTail
                    .split(',')
                    .map((s) => s.trim())
                    .filter((s) => Boolean(s) && isValidIpOrCidr(s)),
                ),
              )
            : [];
          const ip = ips[0];
          const env = TheHarvesterEnvelopeSchema.safeParse({
            type: 'subdomain',
            value: host,
            source: sourceNode,
            firstSeen: new Date().toISOString(),
            meta: {
              sourceEngine: currentEngine,
              ...(ip ? { ip } : {}),
              ...(ips.length > 0 ? { ips } : {}),
            },
          });
          if (env.success) {
            yield {
              key,
              kind: 'subdomain',
              type: 'subdomain',
              value: env.data.value,
              rootDomain: extractRootDomain(host),
              source: env.data.source,
              sources: [sourceNode],
              firstSeen: env.data.firstSeen,
              meta: env.data.meta,
              metadata: ip ? { ip, ips } : undefined,
            };
          }
        }
      } else if (section !== 'none') {
        options?.onMalformedLine?.(line, `Unrecognized line in theHarvester ${section} section`);
      }
    }
  },
};

export const gauNode: ReconNodePlugin<GauCfg> = {
  type: 'gau',
  category: 'Recon',
  label: 'gau',
  description: 'Fetch historical URLs from Wayback Machine, Common Crawl, OTX, and URLScan.',
  docs: {
    man: 'https://github.com/lc/gau',
    isExternal: true,
  },
  requiresServer: true,
  tool: {
    binary: 'gau',
    versionArgs: ['--version'],
    versionRegex: 'v?([0-9]+\\.[0-9]+\\.[0-9]+)',
    githubRepo: 'lc/gau',
    preferredAbsPath: '$HOME/go/bin/gau',
    recipes: [
      {
        id: 'go',
        method: 'go',
        label: 'go install',
        command: buildSafeCommand({
          binary: 'go',
          args: ['install', 'github.com/lc/gau/v2/cmd/gau@latest'],
          timeoutSec: 360,
        }),
      },
    ],
  },
  configSchema: GauConfigSchema,
  defaultConfig: {
    providers: 'wayback,commoncrawl,otx,urlscan',
    includeSubs: true,
    threads: 5,
    blacklistExt: 'png,jpg,jpeg,gif,svg,css,woff,woff2,ico,ttf,eot',
    fromDate: '',
    toDate: '',
    maxUrls: 50000,
    timeoutSec: 240,
  },
  fields: [
    { key: 'providers', label: 'Archive providers', type: 'text', placeholder: 'wayback,commoncrawl,otx,urlscan' },
    { key: 'threads', label: 'Threads', type: 'number', min: 1, max: 20 },
    { key: 'includeSubs', label: 'Include subdomains (--subs)', type: 'boolean' },
    { key: 'blacklistExt', label: 'Blacklist extensions', type: 'text', placeholder: 'png,jpg,css,svg,woff2' },
    { key: 'fromDate', label: 'From date (YYYYMM, optional)', type: 'text', placeholder: '202401' },
    { key: 'toDate', label: 'To date (YYYYMM, optional)', type: 'text', placeholder: '202612' },
    { key: 'maxUrls', label: 'Max URL cap (guards against huge archives)', type: 'number', min: 100, max: 500000 },
  ],
  inputs: [{ id: 'in', label: 'hosts', type: 'hosts', multiple: true }],
  outputs: [{ id: 'out', label: 'urls', type: 'urls' }],
  summarizeConfig(cfg) {
    return `${cfg.threads} threads${cfg.includeSubs ? ' · --subs' : ''} · cap ${cfg.maxUrls.toLocaleString()}`;
  },
  buildCommand(cfg, input) {
    const domains = extractUniqueDomains(input);
    if (domains.length === 0) {
      throw new NoActionableTargetsError('gau', 'No valid in-scope domains received for gau.');
    }
    const providers = validateSafeTokenList(cfg.providers, 'providers');
    const blacklist = validateSafeExtensions(cfg.blacklistExt);
    const args = ['--threads', String(cfg.threads)];
    if (providers.length > 0) args.push('--providers', providers.join(','));
    if (cfg.includeSubs) args.push('--subs');
    if (blacklist.length > 0) args.push('--blacklist', blacklist.join(','));
    if (cfg.fromDate.trim()) args.push('--from', validateGauDate(cfg.fromDate));
    if (cfg.toDate.trim()) args.push('--to', validateGauDate(cfg.toDate));
    return buildSafeCommand({
      binary: 'gau',
      args,
      stdinLines: domains,
      timeoutSec: cfg.timeoutSec,
      maxOutputBytes: Math.min(cfg.maxUrls * 256, 80 * 1024 * 1024),
    });
  },
  async *parseOutput(stdout, sourceNode, options) {
    const seen = new Set<string>();
    // eslint-disable-next-line no-control-regex
    const ANSI_RE = /\u001b\[[0-9;]*[a-zA-Z]/g;
    // lc/gau uses logrus for stderr diagnostics (e.g. missing ~/.gau.toml warning or provider errors)
    // which are merged into output.log via 2>&1 in detached SSH runs.
    const GAU_DIAGNOSTIC_LINE_RE =
      /^(?:time="[^"]+"\s+level=(?:debug|info|warn|warning|error|fatal|panic)\b|(?:DEBU|INFO|WARN|ERRO|FATA|PANI)\[\d{4,}\]|\[(?:INF|WRN|ERR|FTL|DBG|VER|WARN|ERROR|INFO)\]|(?:error|warning|fatal|failed|skipping|unable to)\b[:\s])/i;
    const NON_HTTP_ARCHIVE_SCHEME_RE = /^(?:mailto|javascript|data|tel|ftp|ftps|ws|wss|blob|about|file):/i;

    for await (const rawLine of stdout) {
      const line = rawLine.replace(ANSI_RE, '').replace(/\r/g, '').trim();
      if (!line) continue;

      if (GAU_DIAGNOSTIC_LINE_RE.test(line) || /\.gau\.toml\b/i.test(line)) {
        continue;
      }

      let candidateUrl = line;
      let provider: string | undefined;
      if (line.startsWith('{')) {
        try {
          const obj = JSON.parse(line) as { url?: unknown; provider?: unknown; level?: unknown; msg?: unknown };
          // Logrus JSON-formatted stderr line ({"level":"warning","msg":"error reading config..."})
          if (typeof obj.url !== 'string' && typeof obj.level === 'string' && typeof obj.msg === 'string') {
            continue;
          }
          candidateUrl = typeof obj.url === 'string' ? obj.url.trim() : '';
          if (typeof obj.provider === 'string' && obj.provider.trim()) {
            provider = obj.provider.trim();
          }
        } catch {
          options?.onMalformedLine?.(line, 'Invalid JSON line from gau');
          continue;
        }
      }

      if (!candidateUrl || NON_HTTP_ARCHIVE_SCHEME_RE.test(candidateUrl)) {
        continue;
      }

      if (candidateUrl.startsWith('//') && candidateUrl.length > 2) {
        candidateUrl = `https:${candidateUrl}`;
      }

      if (!/^https?:\/\//i.test(candidateUrl)) {
        options?.onMalformedLine?.(line, 'Non-URL line from gau');
        continue;
      }

      // Archive providers (Wayback / CommonCrawl) occasionally emit unencoded spaces in paths/queries
      const sanitizedUrl = candidateUrl.includes(' ') ? candidateUrl.replace(/ /g, '%20') : candidateUrl;

      let parsed: URL;
      try {
        parsed = new URL(sanitizedUrl);
      } catch {
        options?.onMalformedLine?.(line, 'Malformed URL from gau');
        continue;
      }

      const normalized = parsed.toString();
      const key = `url:${normalized}`;
      if (seen.has(key)) continue;
      seen.add(key);

      const params = Array.from(parsed.searchParams.keys());
      const extMatch = /\.([a-z0-9]{1,10})$/i.exec(parsed.pathname);
      const ext = extMatch?.[1]?.toLowerCase() ?? '';
      const isJs = ext === 'js' || ext === 'mjs';

      const env = GauEnvelopeSchema.safeParse({
        type: 'url',
        value: normalized,
        source: sourceNode,
        firstSeen: new Date().toISOString(),
        meta: {
          host: parsed.hostname.toLowerCase(),
          path: parsed.pathname || '/',
          params,
          ext,
          ...(provider ? { provider } : {}),
        },
      });
      if (!env.success) {
        options?.onMalformedLine?.(line, env.error.issues[0]?.message);
        continue;
      }

      yield {
        key,
        kind: 'url',
        type: 'url',
        value: env.data.value,
        rootDomain: extractRootDomain(parsed.hostname),
        source: env.data.source,
        sources: [sourceNode],
        firstSeen: env.data.firstSeen,
        meta: env.data.meta,
        metadata: {
          params: params.length > 0 ? params : undefined,
          isJs: isJs || undefined,
        },
      };
    }
  },
};
