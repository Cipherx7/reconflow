import { validateNodeManifest, type NodeManifest } from './schema';
import { extractValidHostsOrIps, finalizeManifestCommand, validatePortSpec } from './commandBuilder';
import { extractApexDomain, nowIso } from './parserHelpers';
import { buildSafeCommand } from '../../src/shared/safeCommand';
import type { ParseOutputOptions, ReconItem } from '../../src/shared/types';

export const naabuManifest: NodeManifest = validateNodeManifest({
  id: 'naabu',
  label: 'naabu',
  description: 'Fast, rate-capped TCP port scanner on in-scope hosts/IPs (default 1000 pps, hard cap 5000 pps, top-ports or custom list).',
  category: 'Ports',
  legacyCategory: 'Scan',
  riskClass: 'active-light',
  binary: 'naabu',
  executionKind: 'cli',
  manDocUrl: 'https://docs.projectdiscovery.io/tools/naabu/overview',
  manIsExternal: true,
  installRecipeId: 'naabu',
  minVersion: '2.3.0',
  inputTypes: ['domain', 'host', 'asn'],
  outputItemType: 'port',
  outputSchema: {
    summary: 'Open TCP ports discovered on in-scope hosts/IPs parsed from naabu JSON lines.',
    fields: [
      { path: 'type', type: '"port"', description: 'Open port item type' },
      { path: 'value', type: 'string', description: 'host:port string' },
      { path: 'meta.host', type: 'string', description: 'Target hostname' },
      { path: 'meta.ip', type: 'string', description: 'Resolved IP address' },
      { path: 'meta.port', type: 'number', description: 'Open TCP port number' },
    ],
    sample: {
      type: 'port',
      value: 'api.example.com:8443',
      source: 'naabu',
      firstSeen: '2026-12-09T12:00:00.000Z',
      meta: { host: 'api.example.com', ip: '93.184.216.34', port: 8443, protocol: 'tcp' },
    },
  },
  options: [
    {
      key: 'portPreset',
      label: 'Port preset (-top-ports)',
      group: 'Basic',
      type: 'enum',
      flag: '-top-ports',
      allowedValues: ['100', '1000', 'custom'],
      default: '100',
      helpText: 'Verified naabu flag: -top-ports 100 or -top-ports 1000, or choose custom to supply -p.',
    },
    {
      key: 'customPorts',
      label: 'Custom ports (-p)',
      group: 'Basic',
      type: 'string',
      flag: '-p',
      default: '80,443,8080,8443',
      placeholder: '80,443,8000-8100',
      helpText: 'Used when Port preset is set to "custom".',
    },
    {
      key: 'excludeCdn',
      label: 'Skip full scan on CDN IPs (-ec)',
      group: 'Basic',
      type: 'bool',
      flag: '-ec',
      flagMode: 'presence',
      default: true,
      helpText: 'Only scan ports 80/443 on CDN/WAF edges to avoid noisy false positives.',
    },
    {
      key: 'rate',
      label: 'Packet rate (-rate pps)',
      group: 'Performance',
      type: 'int',
      flag: '-rate',
      range: { min: 50, max: 5000 },
      default: 1000,
      helpText: 'Packets per second (default 1000, hard maximum 5000 pps).',
    },
    {
      key: 'concurrency',
      label: 'Concurrency (-c)',
      group: 'Performance',
      type: 'int',
      flag: '-c',
      range: { min: 1, max: 50 },
      default: 25,
      helpText: 'Concurrent internal workers.',
    },
    {
      key: 'retries',
      label: 'Retries (-retries)',
      group: 'Performance',
      type: 'int',
      flag: '-retries',
      range: { min: 1, max: 3 },
      default: 2,
      helpText: 'Number of retries per port probe.',
    },
    {
      key: 'scanType',
      label: 'Scan type (-s)',
      group: 'Advanced',
      type: 'enum',
      flag: '-s',
      allowedValues: ['c', 's'],
      default: 'c',
      helpText: 'c = TCP connect (works unprivileged), s = SYN scan (requires root/libpcap).',
    },
  ],
  requiredApiKeys: [],
  defaultRate: 1000,
  maxRate: 5000,
  notes: 'In-scope IPs/hosts only. Rate is hard-capped at 5000 pps (no whole-ASN masscan behavior).',
  provenance: {
    installRecipeId: 'naabu',
    installMethod: 'go',
    installSource: 'https://github.com/projectdiscovery/naabu',
    verifiedOn: '2026-12-09',
    verifiedVersion: 'v2.3.x',
    minGoVersion: '1.22',
    requiresRoot: false,
    systemPackages: ['libpcap-dev'],
    notes: 'Requires libpcap-dev when compiling via go install; falls back to official release binary if libpcap headers are absent.',
  },
  tool: {
    binary: 'naabu',
    versionArgs: ['-version'],
    versionRegex: 'v?([0-9]+\\.[0-9]+\\.[0-9]+)',
    githubRepo: 'projectdiscovery/naabu',
    recipes: [
      {
        id: 'go-install',
        method: 'go',
        label: 'go install github.com/projectdiscovery/naabu/v2/cmd/naabu@latest',
        command: buildSafeCommand({
          binary: 'go',
          args: ['install', '-v', 'github.com/projectdiscovery/naabu/v2/cmd/naabu@latest'],
          timeoutSec: 420,
        }),
      },
    ],
  },
  summarizeConfig(cfg) {
    const portDesc = cfg.portPreset === 'custom' ? `ports ${String(cfg.customPorts || '80,443')}` : `top-${String(cfg.portPreset ?? '100')}`;
    return `${portDesc} · ${Number(cfg.rate ?? 1000)} pps${cfg.excludeCdn !== false ? ' · skip-cdn' : ''}`;
  },
  buildCommand(cfg, input, ctx) {
    const targets = extractValidHostsOrIps(input, 'naabu');
    const rate = Math.min(5000, Math.max(50, Number(cfg.rate ?? 1000)));
    const args: string[] = [
      '-silent',
      '-json',
      '-rate',
      String(rate),
      '-c',
      String(Number(cfg.concurrency ?? 25)),
      '-retries',
      String(Number(cfg.retries ?? 2)),
      '-s',
      String(cfg.scanType ?? 'c'),
    ];
    if (cfg.portPreset === 'custom') {
      const p = validatePortSpec(String(cfg.customPorts ?? '80,443'));
      if (p) args.push('-p', p);
    } else {
      args.push('-top-ports', String(cfg.portPreset ?? '100'));
    }
    if (cfg.excludeCdn !== false) args.push('-ec');

    return finalizeManifestCommand({
      manifest: naabuManifest,
      binary: 'naabu',
      args,
      stdinLines: targets,
      timeoutSec: 420,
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
        options?.onMalformedLine?.(line, 'Malformed non-JSON line from naabu');
        continue;
      }
      try {
        const obj = JSON.parse(line) as { host?: string; ip?: string; port?: number };
        const host = String(obj.host || obj.ip || '').trim().toLowerCase();
        const port = Number(obj.port);
        if (!host || !Number.isInteger(port) || port < 1 || port > 65535) {
          options?.onMalformedLine?.(line, 'Missing host or port in naabu JSON');
          continue;
        }
        const val = `${host}:${port}`;
        if (seen.has(val)) continue;
        seen.add(val);
        yield {
          key: `port:${val}`,
          kind: 'port',
          type: 'port',
          value: val,
          rootDomain: extractApexDomain(host),
          source: sourceNode,
          sources: [sourceNode],
          firstSeen: ts,
          meta: { host, ip: obj.ip ?? '', port, protocol: 'tcp' },
          metadata: { probeableHost: host, ip: obj.ip, assetClass: 'target_asset' },
        };
      } catch {
        options?.onMalformedLine?.(line, 'Invalid JSON line from naabu');
      }
    }
  },
});
