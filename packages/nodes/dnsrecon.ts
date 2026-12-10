import { validateNodeManifest, type NodeManifest } from './schema';
import { assertNoShellMetacharacters, extractValidDomains, finalizeManifestCommand } from './commandBuilder';
import { dnsreconNode } from '../../src/shared/nodes/reconNodes';

export const dnsreconManifest: NodeManifest = validateNodeManifest({
  id: 'dnsrecon',
  label: 'dnsrecon',
  description: 'DNS enumeration supporting standard records (std), zone transfers (axfr), wordlist brute (brt), and in-scope reverse lookup (rvl).',
  category: 'Resolve and probe',
  legacyCategory: 'Recon',
  riskClass: 'active-light',
  binary: 'dnsrecon',
  executionKind: 'cli',
  manDocUrl: 'https://github.com/darkoperator/dnsrecon',
  manIsExternal: true,
  installRecipeId: 'dnsrecon',
  minVersion: '1.1.0',
  inputTypes: ['domain', 'host', 'asn'],
  outputItemType: 'host',
  outputSchema: {
    summary: 'Structured DNS records (A, AAAA, CNAME, MX, NS, TXT, SRV, SOA) parsed from JSON output.',
    fields: [
      { path: 'type', type: '"dns_record"', description: 'Record envelope type' },
      { path: 'value', type: 'string', description: 'Record name -> target summary' },
      { path: 'meta.recordType', type: 'string', description: 'DNS record type' },
      { path: 'meta.target', type: 'string', description: 'Resolved IP or hostname' },
    ],
    sample: {
      type: 'dns_record',
      value: 'api.example.com -> 93.184.216.34',
      source: 'dnsrecon',
      firstSeen: '2026-12-09T12:00:00.000Z',
      meta: { recordType: 'A', target: '93.184.216.34' },
    },
  },
  options: [
    {
      key: 'recordType',
      label: 'Scan type (-t)',
      group: 'Basic',
      type: 'enum',
      flag: '-t',
      allowedValues: ['std', 'axfr', 'brt', 'rvl', 'srv', 'crt'],
      default: 'std',
      helpText: 'std: SOA/NS/A/AAAA/MX/TXT/SRV; axfr: zone transfer test; brt: wordlist brute-force; rvl: reverse range lookup.',
    },
    {
      key: 'dictionaryPath',
      label: 'Brute wordlist (-D)',
      group: 'Basic',
      type: 'file-ref',
      flag: '-D',
      default: '',
      placeholder: '/usr/share/wordlists/dns/namelist.txt',
      helpText: 'Wordlist file on the recon server (used when Scan type is "brt").',
    },
    {
      key: 'reverseRange',
      label: 'In-scope reverse range (-r)',
      group: 'Basic',
      type: 'string',
      flag: '-r',
      default: '',
      placeholder: '93.184.216.0/24',
      helpText: 'IP range or CIDR for reverse PTR lookup (used when Scan type is "rvl"; must be in scope).',
    },
    {
      key: 'threads',
      label: 'Threads (--threads)',
      group: 'Performance',
      type: 'int',
      flag: '--threads',
      range: { min: 1, max: 32 },
      default: 8,
      helpText: 'Number of concurrent DNS resolver threads.',
    },
    {
      key: 'lifetime',
      label: 'Query lifetime (sec)',
      group: 'Performance',
      type: 'int',
      flag: '--lifetime',
      range: { min: 1, max: 30 },
      default: 5,
      helpText: 'Seconds to wait for each DNS response.',
    },
    {
      key: 'filterRecordTypes',
      label: 'Record types filter',
      group: 'Advanced',
      type: 'list',
      default: 'A,AAAA,CNAME,MX,NS,TXT,SRV',
      placeholder: 'A,AAAA,CNAME,MX,TXT',
      helpText: 'Comma-separated DNS record types to retain in parsed output.',
    },
  ],
  requiredApiKeys: [],
  defaultRate: 8,
  notes: 'Reverse lookup (rvl) is strictly scope-checked before execution.',
  provenance: {
    installRecipeId: 'dnsrecon',
    installMethod: 'uv',
    installSource: 'https://github.com/darkoperator/dnsrecon',
    verifiedOn: '2026-12-09',
    verifiedVersion: '1.2.x',
    minPythonVersion: '3.10',
    requiresRoot: false,
  },
  tool: dnsreconNode.tool,
  summarizeConfig(cfg) {
    return `type=${String(cfg.recordType ?? 'std')} · ${Number(cfg.threads ?? 8)} threads · ${Number(cfg.lifetime ?? 5)}s`;
  },
  buildCommand(cfg, input, ctx) {
    const domains = extractValidDomains(input, 'dnsrecon');
    const scanType = String(cfg.recordType ?? 'std');
    const args: string[] = ['-d', domains[0]!, '-t', scanType, '--threads', String(Number(cfg.threads ?? 8)), '--lifetime', String(Number(cfg.lifetime ?? 5)), '-j', '/dev/stdout'];
    if (scanType === 'brt' && cfg.dictionaryPath) {
      const p = String(cfg.dictionaryPath).trim();
      assertNoShellMetacharacters(p, 'dictionaryPath');
      args.push('-D', p);
    }
    if (scanType === 'rvl' && cfg.reverseRange) {
      const r = String(cfg.reverseRange).trim();
      assertNoShellMetacharacters(r, 'reverseRange');
      args.push('-r', r);
    }
    return finalizeManifestCommand({
      manifest: dnsreconManifest,
      binary: 'dnsrecon',
      args,
      timeoutSec: 300,
      ctx,
    });
  },
  parseOutput: dnsreconNode.parseOutput,
});
