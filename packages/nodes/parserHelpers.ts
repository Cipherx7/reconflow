import type { ParseOutputOptions, ReconItem } from '../../src/shared/types';
import { isValidDomain, isValidIpOrCidr } from '../../src/shared/safeCommand';

export function nowIso(): string {
  return new Date().toISOString();
}

export function extractApexDomain(host: string): string {
  const clean = host.trim().toLowerCase().replace(/^\*\./, '').replace(/\.$/, '');
  const parts = clean.split('.').filter(Boolean);
  if (parts.length <= 2) return clean;
  return parts.slice(-2).join('.');
}

export function normalizeHostname(raw: string): string {
  return raw.trim().toLowerCase().replace(/^\*\./, '').replace(/\.+$/, '');
}

export function normalizeCanonicalUrl(raw: string): string {
  try {
    const u = new URL(raw.trim());
    u.hostname = u.hostname.toLowerCase();
    if ((u.protocol === 'http:' && u.port === '80') || (u.protocol === 'https:' && u.port === '443')) {
      u.port = '';
    }
    const sorted = Array.from(u.searchParams.entries()).sort(([a], [b]) => a.localeCompare(b));
    u.search = '';
    for (const [k, v] of sorted) {
      u.searchParams.append(k, v);
    }
    u.hash = '';
    return u.toString();
  } catch {
    return raw.trim();
  }
}

export function parseUrlParts(rawUrl: string): {
  host: string;
  path: string;
  params: string[];
  ext: string;
  isJs: boolean;
} | null {
  try {
    const u = new URL(rawUrl);
    const params = Array.from(new Set(Array.from(u.searchParams.keys())));
    const lastSeg = u.pathname.split('/').pop() ?? '';
    const dotIdx = lastSeg.lastIndexOf('.');
    const ext = dotIdx > 0 ? lastSeg.slice(dotIdx + 1).toLowerCase().slice(0, 12) : '';
    const isJs = ext === 'js' || ext === 'mjs' || ext === 'jsx' || u.pathname.toLowerCase().endsWith('.js');
    return {
      host: u.hostname.toLowerCase(),
      path: u.pathname || '/',
      params,
      ext,
      isJs,
    };
  } catch {
    return null;
  }
}

/**
 * Helper to parse newline-delimited hostnames/domains with strict parse_errors tracking.
 */
export async function* parseHostLines(
  stdout: AsyncIterable<string>,
  sourceNode: string,
  toolName: string,
  options?: ParseOutputOptions,
): AsyncIterable<ReconItem> {
  const seen = new Set<string>();
  const ts = nowIso();
  for await (const rawLine of stdout) {
    const line = rawLine.trim();
    if (!line || line.startsWith('[') || line.startsWith('#')) continue;
    const host = normalizeHostname(line.split(/\s+/)[0] ?? '');
    if (!host || !isValidDomain(host)) {
      options?.onMalformedLine?.(line, `Malformed hostname in ${toolName} output`);
      continue;
    }
    if (seen.has(host)) continue;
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
      meta: { sources: [toolName] },
      metadata: { probeableHost: host, assetClass: 'target_asset' },
    };
  }
}

/**
 * Helper to parse newline-delimited URLs with strict parse_errors tracking.
 */
export async function* parseUrlLines(
  stdout: AsyncIterable<string>,
  sourceNode: string,
  toolName: string,
  options?: ParseOutputOptions,
  kind: 'url' | 'endpoint' | 'param' = 'url',
): AsyncIterable<ReconItem> {
  const seen = new Set<string>();
  const ts = nowIso();
  for await (const rawLine of stdout) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    if (!/^https?:\/\//i.test(line)) {
      options?.onMalformedLine?.(line, `Malformed URL in ${toolName} output`);
      continue;
    }
    const parts = parseUrlParts(line);
    if (!parts || (!isValidDomain(parts.host) && !isValidIpOrCidr(parts.host))) {
      options?.onMalformedLine?.(line, `Invalid URL host in ${toolName} output`);
      continue;
    }
    if (seen.has(line)) continue;
    seen.add(line);
    yield {
      key: `${kind}:${line}`,
      kind,
      type: kind,
      value: line,
      rootDomain: extractApexDomain(parts.host),
      source: sourceNode,
      sources: [sourceNode],
      firstSeen: ts,
      meta: {
        host: parts.host,
        path: parts.path,
        params: parts.params,
        ext: parts.ext,
        isJs: parts.isJs,
        tool: toolName,
      },
      metadata: {
        probeableHost: parts.host,
        params: parts.params,
        isJs: parts.isJs,
        assetClass: 'target_asset',
      },
    };
  }
}

/**
 * Generates the Part A1 / Part D "Attack Surface Map" Markdown report:
 * merged, deduplicated, ranked leads report (recon-only, never sends payloads).
 */
export function buildAttackSurfaceMapMarkdown(items: ReconItem[], workflowName: string): string {
  const byKind = new Map<string, ReconItem[]>();
  for (const item of items) {
    const list = byKind.get(item.kind) ?? [];
    list.push(item);
    byKind.set(item.kind, list);
  }

  const findings = (byKind.get('finding') ?? []).slice().sort((a, b) => {
    const rank: Record<string, number> = { critical: 5, high: 4, medium: 3, low: 2, info: 1 };
    return (rank[b.metadata?.severity ?? 'info'] ?? 0) - (rank[a.metadata?.severity ?? 'info'] ?? 0);
  });
  const secrets = byKind.get('secret') ?? [];
  const hosts = [...(byKind.get('host') ?? []), ...(byKind.get('subdomain') ?? []), ...(byKind.get('domain') ?? [])];
  const ports = byKind.get('port') ?? [];
  const urls = [...(byKind.get('url') ?? []), ...(byKind.get('endpoint') ?? [])];
  const params = byKind.get('param') ?? [];
  const techs = byKind.get('tech') ?? [];
  const asns = byKind.get('asn') ?? [];
  const screenshots = byKind.get('screenshot') ?? [];

  const lines: string[] = [
    `# Attack Surface Map — ${workflowName}`,
    '',
    `Generated: ${new Date().toISOString()}`,
    `Mode: Recon-only lead inventory (non-intrusive, no exploitation payloads sent)`,
    '',
    '## Executive Summary',
    '',
    '| Surface Category | Count |',
    '| --- | ---: |',
    `| Hosts & Subdomains | ${hosts.length} |`,
    `| Live URLs & Endpoints | ${urls.length} |`,
    `| Open Ports & Services | ${ports.length} |`,
    `| Parameters & Classified Leads | ${params.length} |`,
    `| Technologies / WAF Fingerprints | ${techs.length} |`,
    `| Findings (Nuclei / Takeover / Checks) | ${findings.length} |`,
    `| Masked Secret Leads | ${secrets.length} |`,
    `| ASN / Org Ranges | ${asns.length} |`,
    `| Screenshots Captured | ${screenshots.length} |`,
    '',
  ];

  if (findings.length > 0) {
    lines.push('## Ranked Findings & Potential Exposures', '');
    for (const f of findings.slice(0, 100)) {
      const sev = (f.metadata?.severity ?? 'info').toUpperCase();
      lines.push(`- **[${sev}]** \`${f.value}\` — source: ${f.sources.join(', ')}`);
    }
    lines.push('');
  }

  if (secrets.length > 0) {
    lines.push('## Masked Secret Leads (Responsible Disclosure Only)', '');
    lines.push('> Raw secret values are never stored or exported. Verify ownership and follow responsible disclosure.', '');
    for (const s of secrets.slice(0, 100)) {
      const rule = String(s.meta?.rule ?? 'secret');
      const masked = String(s.meta?.masked ?? s.value);
      const hash = String(s.meta?.hash ?? '').slice(0, 12);
      lines.push(`- **${rule}**: \`${masked}\` (sha256: \`${hash}\`) in \`${String(s.meta?.fileUrl ?? s.source)}\``);
    }
    lines.push('');
  }

  if (ports.length > 0) {
    lines.push('## Open Ports & Services', '');
    for (const p of ports.slice(0, 100)) {
      const svc = p.meta?.service ? ` (${String(p.meta.service)})` : '';
      lines.push(`- \`${p.value}\`${svc} — via ${p.sources.join(', ')}`);
    }
    lines.push('');
  }

  if (hosts.length > 0) {
    lines.push('## Discovered Hosts & Live Services (Top 100)', '');
    for (const h of hosts.slice(0, 100)) {
      const status = h.metadata?.statusCode ? ` [HTTP ${h.metadata.statusCode}]` : '';
      const title = h.metadata?.title ? ` — ${h.metadata.title}` : '';
      lines.push(`- \`${h.value}\`${status}${title} (${h.sources.join(', ')})`);
    }
    lines.push('');
  }

  if (params.length > 0) {
    lines.push('## Parameter Leads (Top 100)', '');
    for (const p of params.slice(0, 100)) {
      const cls = p.meta?.paramClass ? ` [${String(p.meta.paramClass)}]` : '';
      lines.push(`- \`${p.value}\`${cls}`);
    }
    lines.push('');
  }

  if (asns.length > 0) {
    lines.push('## Organization & ASN Intelligence', '');
    for (const a of asns.slice(0, 50)) {
      const org = a.meta?.org ? ` — ${String(a.meta.org)}` : '';
      lines.push(`- \`${a.value}\`${org}`);
    }
    lines.push('');
  }

  return lines.join('\n');
}
