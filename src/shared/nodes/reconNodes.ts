import {
  SubfinderConfigSchema,
  AmassConfigSchema,
  DnsreconConfigSchema,
  TheHarvesterConfigSchema,
  GauConfigSchema,
} from '../schemas';
import {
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
    const host = extractHostFromValue(item.value);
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
  requiresServer: true,
  tool: {
    binary: 'subfinder',
    versionArgs: ['-version'],
    versionRegex: 'v?([0-9]+\\.[0-9]+\\.[0-9]+)',
    recipes: [
      {
        id: 'go',
        method: 'go',
        label: 'go install',
        command: buildSafeCommand({
          binary: 'go',
          args: ['install', '-v', 'github.com/projectdiscovery/subfinder/v2/cmd/subfinder@latest'],
          timeoutSec: 300,
        }),
      },
      {
        id: 'binary',
        method: 'binary',
        label: 'GitHub release binary',
        command: buildSafeCommand({
          binary: 'reconflow-fetch-release',
          args: ['projectdiscovery/subfinder', 'subfinder'],
          timeoutSec: 180,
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
  async *parseOutput(stdout, sourceNode) {
    const seen = new Set<string>();
    for await (const rawLine of stdout) {
      const line = rawLine.trim();
      if (!line) continue;
      let host = '';
      let subSource = sourceNode;
      if (line.startsWith('{')) {
        try {
          const parsed = JSON.parse(line) as { host?: unknown; source?: unknown };
          if (typeof parsed.host === 'string') host = parsed.host.trim().toLowerCase();
          if (typeof parsed.source === 'string') subSource = `${sourceNode}:${parsed.source}`;
        } catch {
          continue;
        }
      } else {
        host = line.toLowerCase();
      }
      if (!host || !isValidDomain(host)) continue;
      const key = `subdomain:${host}`;
      if (seen.has(key)) continue;
      seen.add(key);
      yield {
        key,
        kind: 'subdomain',
        value: host,
        rootDomain: extractRootDomain(host),
        source: subSource,
        sources: [sourceNode],
        firstSeen: new Date().toISOString(),
      };
    }
  },
};

export const amassNode: ReconNodePlugin<AmassCfg> = {
  type: 'amass',
  category: 'Recon',
  label: 'amass',
  description: 'Subdomain discovery and asset relationship mapping (passive by default, brute off).',
  requiresServer: true,
  tool: {
    binary: 'amass',
    versionArgs: ['-version'],
    versionRegex: 'v?([0-9]+\\.[0-9]+\\.[0-9]+)',
    recipes: [
      {
        id: 'go',
        method: 'go',
        label: 'go install',
        command: buildSafeCommand({
          binary: 'go',
          args: ['install', '-v', 'github.com/owasp-amass/amass/v4/...@latest'],
          timeoutSec: 420,
        }),
      },
      {
        id: 'apt',
        method: 'apt',
        label: 'apt install amass',
        command: buildSafeCommand({
          binary: 'apt-get',
          args: ['install', '-y', 'amass'],
          timeoutSec: 240,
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
    { key: 'mode', label: 'Enumeration mode', type: 'select', options: ['passive', 'active'] },
    { key: 'brute', label: 'Enable brute-forcing (off by default)', type: 'boolean' },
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
    return `${cfg.mode}${cfg.brute ? ' · brute' : ''} · ${cfg.timeoutMin}m`;
  },
  buildCommand(cfg, input) {
    const domains = extractUniqueDomains(input);
    const args = ['enum'];
    if (cfg.mode === 'passive') {
      args.push('-passive');
    } else {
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
    args.push('-timeout', String(cfg.timeoutMin), '-nocolor');
    return buildSafeCommand({
      binary: 'amass',
      args,
      timeoutSec: cfg.timeoutMin * 60 + 30,
    });
  },
  async *parseOutput(stdout, sourceNode) {
    const seen = new Set<string>();
    const edgeRe = /^([^\s]+)\s+\(([^)]+)\)\s+-->\s+([a-z0-9_]+)\s+-->\s+([^\s]+)\s+\(([^)]+)\)$/i;
    for await (const rawLine of stdout) {
      const line = rawLine.trim();
      if (!line || line.startsWith('The enumeration')) continue;

      const edgeMatch = edgeRe.exec(line);
      if (edgeMatch) {
        const [, srcVal, , relation, dstVal, dstType] = edgeMatch;
        if (!srcVal || !dstVal || !relation) continue;
        const srcClean = srcVal.toLowerCase();
        const dstClean = dstVal.toLowerCase();
        const edgeKey = `graph:${srcClean}:${relation}:${dstClean}`;
        if (!seen.has(edgeKey)) {
          seen.add(edgeKey);
          yield {
            key: edgeKey,
            kind: 'graph_edge',
            value: srcClean,
            rootDomain: extractRootDomain(srcClean),
            source: sourceNode,
            sources: [sourceNode],
            firstSeen: new Date().toISOString(),
            metadata: { relation, targetNode: dstClean, recordType: dstType },
          };
        }
        if (isValidDomain(srcClean) && !seen.has(`subdomain:${srcClean}`)) {
          seen.add(`subdomain:${srcClean}`);
          yield {
            key: `subdomain:${srcClean}`,
            kind: 'subdomain',
            value: srcClean,
            rootDomain: extractRootDomain(srcClean),
            source: sourceNode,
            sources: [sourceNode],
            firstSeen: new Date().toISOString(),
          };
        }
        if (isValidIpOrCidr(dstClean) && !seen.has(`ip:${dstClean}`)) {
          seen.add(`ip:${dstClean}`);
          yield {
            key: `ip:${dstClean}`,
            kind: 'ip',
            value: dstClean,
            rootDomain: extractRootDomain(srcClean),
            source: sourceNode,
            sources: [sourceNode],
            firstSeen: new Date().toISOString(),
          };
        }
        continue;
      }

      const host = line.toLowerCase();
      if (isValidDomain(host) && !seen.has(`subdomain:${host}`)) {
        seen.add(`subdomain:${host}`);
        yield {
          key: `subdomain:${host}`,
          kind: 'subdomain',
          value: host,
          rootDomain: extractRootDomain(host),
          source: sourceNode,
          sources: [sourceNode],
          firstSeen: new Date().toISOString(),
        };
      }
    }
  },
};

export const dnsreconNode: ReconNodePlugin<DnsreconCfg> = {
  type: 'dnsrecon',
  category: 'Recon',
  label: 'dnsrecon',
  description: 'DNS enumeration (A, AAAA, MX, NS, TXT, SOA, SRV, CNAME) and zone-transfer checks.',
  requiresServer: true,
  tool: {
    binary: 'dnsrecon',
    versionArgs: ['--version'],
    versionRegex: '([0-9]+\\.[0-9]+\\.[0-9]+)',
    recipes: [
      {
        id: 'pipx',
        method: 'pipx',
        label: 'pipx install dnsrecon',
        command: buildSafeCommand({
          binary: 'pipx',
          args: ['install', 'dnsrecon'],
          timeoutSec: 240,
        }),
      },
      {
        id: 'apt',
        method: 'apt',
        label: 'apt install dnsrecon',
        command: buildSafeCommand({
          binary: 'apt-get',
          args: ['install', '-y', 'dnsrecon'],
          timeoutSec: 180,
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
    const target = domains[0] ?? 'example.com';
    return buildSafeCommand({
      binary: 'dnsrecon',
      args: ['-d', target, '-t', cfg.scanType, '--threads', String(cfg.threads), '-j', '-'],
      timeoutSec: cfg.timeoutSec,
    });
  },
  async *parseOutput(stdout, sourceNode) {
    const seen = new Set<string>();
    const recRe = /\[\*\]\s+(A|AAAA|MX|NS|TXT|SOA|SRV|CNAME)\s+([^\s]+)\s+(.+)$/i;
    const jsonBuffer: string[] = [];

    for await (const rawLine of stdout) {
      const line = rawLine.trim();
      if (!line) continue;
      if (line.startsWith('[') || line.startsWith('{') || jsonBuffer.length > 0) {
        jsonBuffer.push(line);
        continue;
      }
      const m = recRe.exec(line);
      if (m && m[1] && m[2] && m[3]) {
        const recordType = m[1].toUpperCase();
        const host = m[2].toLowerCase().replace(/\.$/, '');
        const val = m[3].trim();
        const key = `dns:${recordType}:${host}:${val}`;
        if (seen.has(key)) continue;
        seen.add(key);
        yield {
          key,
          kind: 'dns_record',
          value: host,
          rootDomain: extractRootDomain(host),
          source: sourceNode,
          sources: [sourceNode],
          firstSeen: new Date().toISOString(),
          metadata: { recordType, recordValue: val, ip: recordType === 'A' || recordType === 'AAAA' ? val : undefined },
        };
      }
    }

    if (jsonBuffer.length > 0) {
      try {
        const parsed = JSON.parse(jsonBuffer.join('\n')) as Array<Record<string, unknown>>;
        if (Array.isArray(parsed)) {
          for (const rec of parsed) {
            const recordType = String(rec.type ?? '').toUpperCase();
            if (!['A', 'AAAA', 'MX', 'NS', 'TXT', 'SOA', 'SRV', 'CNAME'].includes(recordType)) continue;
            const host = String(rec.name ?? rec.domain ?? '').toLowerCase().replace(/\.$/, '');
            const val = String(rec.address ?? rec.exchange ?? rec.target ?? rec.strings ?? rec.mname ?? '').trim();
            if (!host || !val) continue;
            const key = `dns:${recordType}:${host}:${val}`;
            if (seen.has(key)) continue;
            seen.add(key);
            yield {
              key,
              kind: 'dns_record',
              value: host,
              rootDomain: extractRootDomain(host),
              source: sourceNode,
              sources: [sourceNode],
              firstSeen: new Date().toISOString(),
              metadata: { recordType, recordValue: val, ip: recordType === 'A' || recordType === 'AAAA' ? val : undefined },
            };
          }
        }
      } catch {
        // Ignore malformed trailing JSON fragments
      }
    }
  },
};

export const theHarvesterNode: ReconNodePlugin<TheHarvesterCfg> = {
  type: 'theharvester',
  category: 'Recon',
  label: 'theHarvester',
  description: 'Gather emails, subdomains, and IPs from public OSINT engines.',
  requiresServer: true,
  tool: {
    binary: 'theHarvester',
    versionArgs: ['--version'],
    versionRegex: '([0-9]+\\.[0-9]+\\.[0-9]+)',
    recipes: [
      {
        id: 'pipx',
        method: 'pipx',
        label: 'pipx install theHarvester',
        command: buildSafeCommand({
          binary: 'pipx',
          args: ['install', 'git+https://github.com/laramies/theHarvester'],
          timeoutSec: 300,
        }),
      },
      {
        id: 'apt',
        method: 'apt',
        label: 'apt install theharvester',
        command: buildSafeCommand({
          binary: 'apt-get',
          args: ['install', '-y', 'theharvester'],
          timeoutSec: 180,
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
    const target = domains[0] ?? 'example.com';
    const sources = validateSafeTokenList(cfg.sources, 'sources');
    const args = ['-d', target, '-b', sources.join(','), '-l', String(cfg.limit)];
    if (cfg.dnsLookup) args.push('-n');
    return buildSafeCommand({
      binary: 'theHarvester',
      args,
      timeoutSec: cfg.timeoutSec,
    });
  },
  async *parseOutput(stdout, sourceNode) {
    const seen = new Set<string>();
    const emailRe = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;
    let section: 'none' | 'emails' | 'hosts' | 'ips' = 'none';

    for await (const rawLine of stdout) {
      const line = rawLine.trim();
      if (!line || line.startsWith('---') || line.startsWith('*')) continue;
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

      if (emailRe.test(line)) {
        const val = line.toLowerCase();
        const key = `email:${val}`;
        if (!seen.has(key)) {
          seen.add(key);
          yield {
            key,
            kind: 'email',
            value: val,
            rootDomain: extractRootDomain(val),
            source: sourceNode,
            sources: [sourceNode],
            firstSeen: new Date().toISOString(),
          };
        }
        continue;
      }

      if (section === 'ips' && isValidIpOrCidr(line)) {
        const key = `ip:${line}`;
        if (!seen.has(key)) {
          seen.add(key);
          yield {
            key,
            kind: 'ip',
            value: line,
            source: sourceNode,
            sources: [sourceNode],
            firstSeen: new Date().toISOString(),
          };
        }
        continue;
      }

      // theHarvester host lines can be `sub.example.com:93.184.216.34`
      const [hostPart, ipPart] = line.split(':');
      const host = (hostPart ?? '').trim().toLowerCase();
      if (section === 'hosts' && isValidDomain(host)) {
        const key = `subdomain:${host}`;
        if (!seen.has(key)) {
          seen.add(key);
          yield {
            key,
            kind: 'subdomain',
            value: host,
            rootDomain: extractRootDomain(host),
            source: sourceNode,
            sources: [sourceNode],
            firstSeen: new Date().toISOString(),
            metadata: ipPart && isValidIpOrCidr(ipPart) ? { ip: ipPart } : undefined,
          };
        }
      }
    }
  },
};

export const gauNode: ReconNodePlugin<GauCfg> = {
  type: 'gau',
  category: 'Recon',
  label: 'gau',
  description: 'Fetch historical URLs from Wayback Machine, Common Crawl, OTX, and URLScan.',
  requiresServer: true,
  tool: {
    binary: 'gau',
    versionArgs: ['--version'],
    versionRegex: 'v?([0-9]+\\.[0-9]+\\.[0-9]+)',
    recipes: [
      {
        id: 'go',
        method: 'go',
        label: 'go install',
        command: buildSafeCommand({
          binary: 'go',
          args: ['install', 'github.com/lc/gau/v2/cmd/gau@latest'],
          timeoutSec: 300,
        }),
      },
      {
        id: 'binary',
        method: 'binary',
        label: 'GitHub release binary',
        command: buildSafeCommand({
          binary: 'reconflow-fetch-release',
          args: ['lc/gau', 'gau'],
          timeoutSec: 180,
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
      stdinLines: domains.length > 0 ? domains : ['example.com'],
      timeoutSec: cfg.timeoutSec,
      maxOutputBytes: Math.min(cfg.maxUrls * 256, 80 * 1024 * 1024),
    });
  },
  async *parseOutput(stdout, sourceNode) {
    const seen = new Set<string>();
    for await (const rawLine of stdout) {
      const line = rawLine.trim();
      if (!line || (!line.startsWith('http://') && !line.startsWith('https://'))) continue;
      let parsed: URL;
      try {
        parsed = new URL(line);
      } catch {
        continue;
      }
      const normalized = parsed.toString();
      const key = `url:${normalized}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const params = Array.from(parsed.searchParams.keys());
      const isJs = /\.m?js(\?|$)/i.test(parsed.pathname);
      yield {
        key,
        kind: 'url',
        value: normalized,
        rootDomain: extractRootDomain(parsed.hostname),
        source: sourceNode,
        sources: [sourceNode],
        firstSeen: new Date().toISOString(),
        metadata: {
          params: params.length > 0 ? params : undefined,
          isJs: isJs || undefined,
        },
      };
    }
  },
};
