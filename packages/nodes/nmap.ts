import { validateNodeManifest, type NodeManifest } from './schema';
import { extractValidHostsOrIps, finalizeManifestCommand, validatePortSpec } from './commandBuilder';
import { extractApexDomain, nowIso } from './parserHelpers';
import { buildSafeCommand } from '../../src/shared/safeCommand';
import type { ParseOutputOptions, ReconItem } from '../../src/shared/types';

export const nmapManifest: NodeManifest = validateNodeManifest({
  id: 'nmap',
  label: 'Nmap (Safe Recon)',
  description: 'Service version and safe-script banner fingerprinting via Nmap XML parser (safe profiles only; zero vuln/exploit/brute/dos scripts).',
  category: 'Ports',
  legacyCategory: 'Scan',
  riskClass: 'active-light',
  binary: 'nmap',
  executionKind: 'cli',
  manDocUrl: 'https://nmap.org/book/man.html',
  manIsExternal: true,
  installRecipeId: 'nmap',
  minVersion: '7.80',
  inputTypes: ['domain', 'host', 'port', 'asn'],
  outputItemType: 'port',
  outputSchema: {
    summary: 'Open ports, service banners, and product versions parsed from Nmap XML (-oX -) output.',
    fields: [
      { path: 'type', type: '"port"', description: 'Port/service item type' },
      { path: 'value', type: 'string', description: 'host:port summary' },
      { path: 'meta.service', type: 'string', description: 'Detected service name' },
      { path: 'meta.version', type: 'string?', description: 'Detected software product and version' },
    ],
    sample: {
      type: 'port',
      value: '93.184.216.34:443',
      source: 'nmap',
      firstSeen: '2026-12-09T12:00:00.000Z',
      meta: { host: '93.184.216.34', port: 443, protocol: 'tcp', service: 'https', product: 'nginx', version: '1.24.0' },
    },
  },
  options: [
    {
      key: 'profile',
      label: 'Safe scan profile',
      group: 'Basic',
      type: 'enum',
      allowedValues: ['top100_connect', 'service_version', 'service_and_safe_scripts'],
      default: 'service_version',
      helpText: 'Only safe recon profiles are allowed: TCP connect top-100, -sV version detection, or -sV with --script "default and safe".',
    },
    {
      key: 'ports',
      label: 'Target ports (-p)',
      group: 'Basic',
      type: 'string',
      flag: '-p',
      default: '',
      placeholder: '80,443,8080,8443',
      helpText: 'Leave blank to use --top-ports 100 (or specify explicit ports from upstream naabu).',
    },
    {
      key: 'timing',
      label: 'Timing template (-T)',
      group: 'Performance',
      type: 'enum',
      allowedValues: ['T2', 'T3', 'T4'],
      default: 'T3',
      helpText: 'Nmap timing template (T5 insane is disabled for safety).',
    },
    {
      key: 'hostTimeoutSec',
      label: 'Host timeout (sec)',
      group: 'Performance',
      type: 'int',
      range: { min: 15, max: 300 },
      default: 90,
      helpText: 'Maximum scan time per target host.',
    },
  ],
  requiredApiKeys: [],
  defaultRate: 100,
  requiresSudo: true,
  notes: 'Requires nmap system package (apt install nmap, root/sudo). Never runs vuln, exploit, brute, dos, or intrusive NSE scripts.',
  provenance: {
    installRecipeId: 'nmap',
    installMethod: 'apt',
    installSource: 'https://nmap.org/ (system apt/dnf package)',
    verifiedOn: '2026-12-09',
    verifiedVersion: '7.94',
    requiresRoot: true,
    systemPackages: ['nmap'],
    notes: 'Installed via system package manager (requires sudo/root on recon server).',
  },
  tool: {
    binary: 'nmap',
    versionArgs: ['--version'],
    versionRegex: 'Nmap version ([0-9]+\\.[0-9]+)',
    recipes: [
      {
        id: 'apt',
        method: 'binary',
        label: 'System package: nmap (requires sudo)',
        command: buildSafeCommand({
          binary: 'nmap',
          args: ['--version'],
          timeoutSec: 30,
        }),
      },
    ],
  },
  summarizeConfig(cfg) {
    return `${String(cfg.profile ?? 'service_version')} · -${String(cfg.timing ?? 'T3')} · safe-only`;
  },
  buildCommand(cfg, input, ctx) {
    const hosts = extractValidHostsOrIps(input, 'nmap').slice(0, 32);
    const profile = String(cfg.profile ?? 'service_version');
    const timing = String(cfg.timing ?? 'T3');
    const args: string[] = ['-sT', '-Pn', `-${timing}`, '--open', '--host-timeout', `${Number(cfg.hostTimeoutSec ?? 90)}s`, '-oX', '-'];

    if (profile === 'service_version') {
      args.push('-sV', '--version-intensity', '3');
    } else if (profile === 'service_and_safe_scripts') {
      args.push('-sV', '--version-intensity', '3', '--script', 'default and safe');
    }

    const customPorts = validatePortSpec(String(cfg.ports ?? ''));
    if (customPorts) {
      args.push('-p', customPorts);
    } else {
      args.push('--top-ports', '100');
    }

    args.push(...hosts);
    return finalizeManifestCommand({
      manifest: nmapManifest,
      binary: 'nmap',
      args,
      timeoutSec: 420,
      ctx,
    });
  },
  async *parseOutput(stdout: AsyncIterable<string>, sourceNode: string, options?: ParseOutputOptions): AsyncIterable<ReconItem> {
    const chunks: string[] = [];
    for await (const line of stdout) chunks.push(line);
    const xml = chunks.join('\n').trim();
    if (!xml) return;
    if (!xml.includes('<nmaprun')) {
      options?.onMalformedLine?.(xml.slice(0, 160), 'Expected Nmap XML (-oX -) output');
      return;
    }

    const ts = nowIso();
    const hostBlocks = xml.match(/<host\b[\s\S]*?<\/host>/g) ?? [];
    for (const block of hostBlocks) {
      const addrMatch = block.match(/<address\s+addr="([^"]+)"\s+addrtype="ipv[46]"/);
      const nameMatch = block.match(/<hostname\s+name="([^"]+)"/);
      const host = (nameMatch?.[1] || addrMatch?.[1] || '').trim().toLowerCase();
      const ip = addrMatch?.[1] ?? '';
      if (!host) continue;

      const portMatches = block.matchAll(
        /<port\s+protocol="([^"]+)"\s+portid="(\d+)">[\s\S]*?<state\s+state="open"[^>]*\/>(?:[\s\S]*?<service\s+([^>]*)\/>)?[\s\S]*?<\/port>/g,
      );
      for (const m of portMatches) {
        const protocol = m[1] ?? 'tcp';
        const port = Number(m[2]);
        const svcAttrs = m[3] ?? '';
        const svcName = svcAttrs.match(/name="([^"]+)"/)?.[1] ?? 'unknown';
        const product = svcAttrs.match(/product="([^"]+)"/)?.[1] ?? '';
        const version = svcAttrs.match(/version="([^"]+)"/)?.[1] ?? '';
        const val = `${host}:${port}`;
        yield {
          key: `port:${val}`,
          kind: 'port',
          type: 'port',
          value: val,
          rootDomain: extractApexDomain(host),
          source: sourceNode,
          sources: [sourceNode],
          firstSeen: ts,
          meta: {
            host,
            ip,
            port,
            protocol,
            service: svcName,
            product,
            version,
          },
          metadata: {
            probeableHost: host,
            ip,
            tech: product ? [`${product}${version ? ` ${version}` : ''}`] : [],
            assetClass: 'target_asset',
          },
        };
      }
    }
  },
});
