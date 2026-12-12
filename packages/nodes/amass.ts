import { validateNodeManifest, type NodeManifest } from './schema';
import { assertNoShellMetacharacters, extractValidDomains, finalizeManifestCommand } from './commandBuilder';
import { amassNode } from '../../src/shared/nodes/reconNodes';
import { nowIso } from './parserHelpers';
import type { ParseOutputOptions, ReconItem } from '../../src/shared/types';

export const amassManifest: NodeManifest = validateNodeManifest({
  id: 'amass',
  label: 'amass',
  description: 'OWASP Amass asset enumeration (Enum mode) and organisation/ASN/CIDR discovery (Intel mode).',
  category: 'Sources',
  legacyCategory: 'Recon',
  riskClass: 'passive',
  riskRules: [
    {
      optionKey: 'mode',
      when: 'equals',
      value: 'active',
      raisesTo: 'active',
      reason: 'Active mode is on',
    },
    {
      optionKey: 'noBrute',
      when: 'falsy',
      raisesTo: 'active',
      reason: 'Brute force is on',
    },
    {
      optionKey: 'noAlts',
      when: 'falsy',
      raisesTo: 'active',
      reason: 'Alterations are on',
    },
  ],
  binary: 'amass',
  executionKind: 'cli',
  manDocUrl: 'https://github.com/owasp-amass/amass/blob/master/doc/user_guide.md',
  manIsExternal: true,
  installRecipeId: 'amass',
  minVersion: '4.2.0',
  inputTypes: ['domain', 'host', 'asn'],
  outputItemType: 'host',
  extraOutputTypes: ['asn'],
  outputSchema: {
    summary: 'In Enum mode emits subdomains; in Intel mode emits ASN/CIDR/organisation leads.',
    fields: [
      { path: 'type', type: '"subdomain" | "asn"', description: 'Entity type depending on Enum vs Intel mode' },
      { path: 'value', type: 'string', description: 'Discovered hostname or ASN/CIDR identifier' },
      { path: 'meta.org', type: 'string?', description: 'Organization name (Intel mode)' },
      { path: 'meta.cidrs', type: 'string[]?', description: 'Associated CIDR blocks (Intel mode)' },
    ],
    sample: {
      type: 'asn',
      value: 'AS15169',
      source: 'amass',
      firstSeen: '2026-12-09T12:00:00.000Z',
      meta: { asn: 'AS15169', org: 'EXAMPLE-CORP', cidrs: ['93.184.216.0/24'] },
    },
  },
  options: [
    {
      key: 'subcommand',
      label: 'Mode (Enum vs Intel)',
      group: 'Basic',
      type: 'enum',
      allowedValues: ['enum', 'intel'],
      default: 'enum',
      helpText: 'Enum discovers subdomains; Intel discovers root domains, ASNs, and CIDR ranges via org/whois.',
    },
    {
      key: 'mode',
      label: 'Enum mode (passive / active)',
      group: 'Basic',
      type: 'enum',
      allowedValues: ['passive', 'active'],
      default: 'passive',
      helpText: 'Passive uses OSINT APIs only; active also queries DNS records and TLS certificates.',
    },
    {
      key: 'intelOrg',
      label: 'Intel organisation name (-org)',
      group: 'Basic',
      type: 'string',
      flag: '-org',
      default: '',
      placeholder: 'Acme Corporation',
      helpText: 'Used in Intel mode to look up ASNs belonging to an organisation name.',
    },
    {
      key: 'intelWhois',
      label: 'Intel reverse WHOIS (-whois)',
      group: 'Basic',
      type: 'bool',
      flag: '-whois',
      flagMode: 'presence',
      default: true,
      helpText: 'In Intel mode, discover related root domains via reverse WHOIS.',
    },
    {
      key: 'timeoutMin',
      label: 'Timeout (minutes)',
      group: 'Performance',
      type: 'int',
      flag: '-timeout',
      range: { min: 1, max: 60 },
      default: 10,
      helpText: 'Stop enumeration after this many minutes.',
    },
    {
      key: 'maxDnsQps',
      label: 'DNS rate limit (qps)',
      group: 'Performance',
      type: 'int',
      flag: '-max-dns-queries',
      range: { min: 10, max: 5000 },
      default: 200,
      helpText: 'Maximum DNS queries per second in active mode.',
    },
    {
      key: 'noBrute',
      label: 'Disable brute force',
      group: 'Advanced',
      type: 'bool',
      default: true,
      helpText: 'Keep DNS brute-forcing disabled for fast, low-noise recon.',
    },
    {
      key: 'noAlts',
      label: 'Disable alterations (-noalts)',
      group: 'Advanced',
      type: 'bool',
      flag: '-noalts',
      flagMode: 'presence',
      default: true,
      helpText: 'Skip permutation/alteration generation to stay bounded.',
    },
    {
      key: 'intelAsn',
      label: 'Intel ASN (-asn)',
      group: 'Advanced',
      type: 'string',
      flag: '-asn',
      default: '',
      placeholder: '15169',
      helpText: 'Optional numeric ASN to query in Intel mode.',
    },
    {
      key: 'intelCidr',
      label: 'Intel CIDR (-cidr)',
      group: 'Advanced',
      type: 'string',
      flag: '-cidr',
      default: '',
      placeholder: '93.184.216.0/24',
      helpText: 'Optional CIDR range to inspect in Intel mode.',
    },
  ],
  requiredApiKeys: [],
  defaultRate: 200,
  maxRate: 5000,
  notes: 'Enum passive mode sends zero packets to target infrastructure. Active mode requires authorized scope.',
  provenance: {
    installRecipeId: 'amass',
    installMethod: 'go',
    installSource: 'https://github.com/owasp-amass/amass',
    verifiedOn: '2026-12-09',
    verifiedVersion: 'v4.2.x',
    minGoVersion: '1.22',
    requiresRoot: false,
  },
  tool: amassNode.tool,
  summarizeConfig(cfg) {
    const sub = String(cfg.subcommand ?? 'enum');
    if (sub === 'intel') {
      const target = cfg.intelOrg ? `org:${String(cfg.intelOrg)}` : cfg.intelAsn ? `ASN:${String(cfg.intelAsn)}` : 'whois';
      return `intel · ${target} · ${Number(cfg.timeoutMin ?? 10)}m`;
    }
    return `enum ${String(cfg.mode ?? 'passive')} · ${Number(cfg.timeoutMin ?? 10)}m${cfg.noAlts ? ' · no-alts' : ''}`;
  },
  buildCommand(cfg, input, ctx) {
    const sub = String(cfg.subcommand ?? 'enum');
    if (sub === 'intel') {
      const args: string[] = ['intel', '-timeout', String(Number(cfg.timeoutMin ?? 10))];
      const org = String(cfg.intelOrg ?? '').trim();
      const asn = String(cfg.intelAsn ?? '').trim();
      const cidr = String(cfg.intelCidr ?? '').trim();
      if (org) {
        assertNoShellMetacharacters(org, 'intelOrg');
        args.push('-org', org);
      }
      if (asn) {
        if (!/^(?:AS)?\d{1,10}$/i.test(asn)) throw new Error(`Invalid ASN "${asn}"`);
        args.push('-asn', asn.replace(/^AS/i, ''));
      }
      if (cidr) {
        assertNoShellMetacharacters(cidr, 'intelCidr');
        args.push('-cidr', cidr);
      }
      if (!org && !asn && !cidr) {
        const domains = extractValidDomains(input, 'amass');
        if (cfg.intelWhois !== false) args.push('-whois');
        args.push('-d', domains.join(','));
      }
      return finalizeManifestCommand({
        manifest: amassManifest,
        binary: 'amass',
        args,
        timeoutSec: Number(cfg.timeoutMin ?? 10) * 60 + 60,
        ctx,
      });
    }

    const domains = extractValidDomains(input, 'amass');
    const args: string[] = ['enum', '-d', domains.join(','), '-timeout', String(Number(cfg.timeoutMin ?? 10)), '-nocolor'];
    if (cfg.mode === 'passive') {
      args.push('-passive');
    } else {
      args.push('-active');
      if (cfg.maxDnsQps) args.push('-max-dns-queries', String(Number(cfg.maxDnsQps)));
    }
    if (cfg.noAlts !== false) args.push('-noalts');

    return finalizeManifestCommand({
      manifest: amassManifest,
      binary: 'amass',
      args,
      timeoutSec: Number(cfg.timeoutMin ?? 10) * 60 + 60,
      ctx,
    });
  },
  async *parseOutput(stdout: AsyncIterable<string>, sourceNode: string, options?: ParseOutputOptions): AsyncIterable<ReconItem> {
    // Support both Enum output (delegated to existing parser) and Intel ASN/org/CIDR lines
    const buffered: string[] = [];
    const ts = nowIso();
    for await (const rawLine of stdout) {
      const line = rawLine.trim();
      if (!line) continue;
      // Intel output example: "ASN: 15169 - GOOGLE - 8.8.8.0/24, 8.8.4.0/24"
      const asnMatch = line.match(/^ASN:\s*(\d+)\s*-\s*([^-]+?)(?:\s*-\s*(.+))?$/i);
      if (asnMatch) {
        const asn = `AS${asnMatch[1]}`;
        const org = asnMatch[2]!.trim();
        const cidrs = asnMatch[3]
          ? asnMatch[3]
              .split(/[,\s]+/)
              .map((c) => c.trim())
              .filter((c) => c.includes('/'))
          : [];
        yield {
          key: `asn:${asn}`,
          kind: 'asn',
          type: 'asn',
          value: asn,
          source: sourceNode,
          sources: [sourceNode],
          firstSeen: ts,
          meta: { asn, org, cidrs },
          metadata: { assetClass: 'dns_intel' },
        };
        continue;
      }
      buffered.push(rawLine);
    }
    if (buffered.length > 0 && amassNode.parseOutput) {
      async function* replay() {
        for (const l of buffered) yield l;
      }
      for await (const item of amassNode.parseOutput(replay(), sourceNode, options)) {
        yield item;
      }
    }
  },
});
