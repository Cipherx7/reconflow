import { extractHostFromValue, extractRootDomain } from './scope';
import type { ReconItem } from './types';

export type DnsAssetClass = 'target_asset' | 'dns_intel' | 'third_party_infra';

export interface DnsClassificationResult {
  assetClass: DnsAssetClass;
  assetReason: string;
  probeableHost?: string;
  resolvedIp?: string;
}

const IPV4_RE = /^(\d{1,3}\.){3}\d{1,3}$/;

function isIpAddress(val: string): boolean {
  const clean = val.trim();
  return IPV4_RE.test(clean) || (clean.includes(':') && /^[0-9a-fA-F:]+$/.test(clean));
}

function isUnderscorePolicyLabel(host: string): boolean {
  return host
    .toLowerCase()
    .split('.')
    .some((label) => label.startsWith('_'));
}

function belongsToDomain(host: string, queriedRoot: string): boolean {
  const h = host.toLowerCase().replace(/\.$/, '');
  const r = queriedRoot.toLowerCase().replace(/\.$/, '');
  if (!h) return false;
  if (!r) return true;
  return h === r || h.endsWith(`.${r}`);
}

/**
 * Classifies a DNS record discovered by dnsrecon from an offensive-security / bug-bounty perspective:
 *
 * - `target_asset`: Directly owned target attack surface (A/AAAA resolved hosts & IPs, CNAME aliases,
 *   SRV services, PTR target hosts, or self-hosted NS/MX on the target domain). Eligible for
 *   downstream active probing (httpx, nuclei, gau) and plotted as primary nodes in the Asset Graph.
 * - `dns_intel`: Security posture & SaaS intelligence (TXT SPF/DMARC/verification tokens, CAA,
 *   underscore policy labels like `_dmarc.*`). Valuable for recon/reporting, NOT HTTP web targets.
 * - `third_party_infra`: Shared external DNS/mail provider infrastructure (e.g. Cloudflare NS/SOA/MX,
 *   Google MX, AWS Route53 NS). Kept in Table/Tree/Export for visibility, NEVER sent to active probes.
 */
export function classifyDnsRecord(input: {
  recordType: string;
  host: string;
  target: string;
  queriedDomain?: string;
}): DnsClassificationResult {
  const recordType = input.recordType.trim().toUpperCase();
  const host = input.host.trim().toLowerCase().replace(/\.$/, '');
  const target = input.target.trim();
  const queriedRoot = input.queriedDomain ? extractRootDomain(input.queriedDomain) : '';

  if (recordType === 'A' || recordType === 'AAAA') {
    if (isUnderscorePolicyLabel(host)) {
      return {
        assetClass: 'dns_intel',
        assetReason: `DNS policy label (${recordType})`,
        resolvedIp: isIpAddress(target) ? target : undefined,
      };
    }
    return {
      assetClass: 'target_asset',
      assetReason: recordType === 'A' ? 'Target IPv4 host (A)' : 'Target IPv6 host (AAAA)',
      probeableHost: host,
      resolvedIp: isIpAddress(target) ? target : undefined,
    };
  }

  if (recordType === 'CNAME') {
    if (isUnderscorePolicyLabel(host)) {
      return {
        assetClass: 'dns_intel',
        assetReason: 'DNS verification/policy CNAME',
      };
    }
    return {
      assetClass: 'target_asset',
      assetReason: 'Target CNAME alias (check subdomain takeover)',
      probeableHost: host,
    };
  }

  if (recordType === 'SRV') {
    const tokens = target.split(/\s+/).filter(Boolean);
    const candidateHost = tokens.find((t) => /[a-z]/i.test(t) && t.includes('.') && !isIpAddress(t))?.toLowerCase().replace(/\.$/, '');
    const probeable =
      candidateHost && !isUnderscorePolicyLabel(candidateHost) && belongsToDomain(candidateHost, queriedRoot)
        ? candidateHost
        : !isUnderscorePolicyLabel(host)
          ? host
          : undefined;
    return {
      assetClass: 'target_asset',
      assetReason: 'Target service discovery record (SRV)',
      probeableHost: probeable,
    };
  }

  if (recordType === 'PTR') {
    const cleanTarget = target.toLowerCase().replace(/\.$/, '');
    if (cleanTarget && !isIpAddress(cleanTarget) && belongsToDomain(cleanTarget, queriedRoot)) {
      return {
        assetClass: 'target_asset',
        assetReason: 'Reverse DNS target host (PTR)',
        probeableHost: cleanTarget,
      };
    }
    return {
      assetClass: 'dns_intel',
      assetReason: 'Reverse DNS pointer (PTR)',
    };
  }

  if (recordType === 'NS' || recordType === 'SOA' || recordType === 'MX') {
    // Only treat NS/SOA/MX as a target asset if it is self-hosted under the queried target domain
    if (queriedRoot && belongsToDomain(host, queriedRoot)) {
      return {
        assetClass: 'target_asset',
        assetReason: `Self-hosted ${recordType} server`,
        probeableHost: isUnderscorePolicyLabel(host) ? undefined : host,
        resolvedIp: isIpAddress(target) ? target : undefined,
      };
    }
    // If queriedRoot wasn't known (e.g. JSON mode without ScanInfo), treat MX/NS on a distinct root as 3rd-party infra
    if (!queriedRoot) {
      const targetHost = target.toLowerCase().replace(/\.$/, '');
      if (targetHost && !isIpAddress(targetHost) && extractRootDomain(targetHost) === extractRootDomain(host)) {
        return {
          assetClass: 'target_asset',
          assetReason: `Self-hosted ${recordType} record`,
          probeableHost: isUnderscorePolicyLabel(targetHost) ? undefined : targetHost,
        };
      }
    }
    return {
      assetClass: 'third_party_infra',
      assetReason:
        recordType === 'MX'
          ? 'Third-party mail relay (MX)'
          : `Third-party DNS provider (${recordType})`,
    };
  }

  if (recordType === 'TXT' || recordType === 'SPF') {
    if (/^v=dmarc1/i.test(target)) {
      const weak = /\bp\s*=\s*none\b/i.test(target);
      return {
        assetClass: 'dns_intel',
        assetReason: weak ? 'DMARC policy (p=none — monitoring only)' : 'DMARC email policy',
      };
    }
    if (/^v=spf1/i.test(target)) {
      const permissive = /[+?~]all\b/i.test(target);
      return {
        assetClass: 'dns_intel',
        assetReason: permissive ? 'SPF mail policy (softfail/permissive)' : 'SPF mail policy',
      };
    }
    if (
      /(?:verification|verify|brevo-code|google-site|atlassian|facebook-domain|stripe|ms=|docusign|hubspot|zoho|apple-domain|miro|notion|slack|adobe|sendinblue)/i.test(
        target,
      )
    ) {
      return {
        assetClass: 'dns_intel',
        assetReason: 'SaaS / third-party verification token',
      };
    }
    return {
      assetClass: 'dns_intel',
      assetReason: 'DNS TXT intelligence',
    };
  }

  if (recordType === 'CAA') {
    return {
      assetClass: 'dns_intel',
      assetReason: 'Certificate Authority policy (CAA)',
    };
  }

  return {
    assetClass: 'dns_intel',
    assetReason: `DNS record (${recordType})`,
  };
}

/**
 * Returns a probeable host/domain string for active downstream tools (httpx, nuclei, gau),
 * or `null` if the item is non-probeable DNS policy intel or third-party provider infrastructure.
 */
export function extractProbeableHost(item: ReconItem): string | null {
  if (item.kind === 'dns_record') {
    const assetClass = (item.metadata?.assetClass ?? item.meta?.assetClass) as DnsAssetClass | undefined;
    if (assetClass === 'third_party_infra' || assetClass === 'dns_intel') {
      return null;
    }
    const probeable = (item.metadata?.probeableHost ?? item.meta?.probeableHost) as string | undefined;
    if (probeable) return extractHostFromValue(probeable) || null;
    if (assetClass === 'target_asset') {
      const h = extractHostFromValue(item.value);
      return h && !isUnderscorePolicyLabel(h) ? h : null;
    }
    // Fallback for legacy/unclassified dns_record items: only A, AAAA, CNAME, SRV
    const rt = String(item.metadata?.recordType ?? item.meta?.recordType ?? '').toUpperCase();
    if (rt === 'A' || rt === 'AAAA' || rt === 'CNAME' || rt === 'SRV') {
      const h = extractHostFromValue(item.value);
      return h && !isUnderscorePolicyLabel(h) ? h : null;
    }
    return null;
  }

  if (item.kind === 'email') return null;

  const host = extractHostFromValue(item.value);
  if (!host || isUnderscorePolicyLabel(host)) return null;
  return host;
}
