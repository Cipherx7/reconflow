/**
 * SSRF Guard for Backend-Initiated SSH Connections (Track B, Section B10).
 *
 * Used strictly in private self-host mode when ALLOW_BACKEND_SSH=true and PUBLIC_MODE=false.
 * Resolves the target hostname via DNS, validates every resolved IP against blocked ranges
 * (loopback, link-local including cloud metadata 169.254.169.254 and fe80::/10, RFC 1918,
 * IPv6 ULA fc00::/7, multicast, unspecified, and the host's own network interfaces),
 * and returns a pinned resolved IP address to eliminate DNS rebinding.
 */

import dns from 'node:dns/promises';
import net from 'node:net';
import os from 'node:os';

export interface SsrfGuardOptions {
  allowPrivateRanges?: boolean;
  publicMode?: boolean;
  allowBackendSsh?: boolean;
  lookupFn?: (host: string) => Promise<Array<{ address: string; family: number }>>;
  localIps?: Set<string>;
}

export interface PinnedHostResolution {
  originalHost: string;
  pinnedIp: string;
  family: 4 | 6;
}

export class SsrfBlockedError extends Error {
  readonly code = 'SSRF_BLOCKED';
  readonly targetHost: string;
  readonly resolvedIp?: string;

  constructor(message: string, targetHost: string, resolvedIp?: string) {
    super(message);
    this.name = 'SsrfBlockedError';
    this.targetHost = targetHost;
    this.resolvedIp = resolvedIp;
  }
}

function getHostOwnIps(): Set<string> {
  const ips = new Set<string>();
  try {
    const ifaces = os.networkInterfaces();
    for (const entries of Object.values(ifaces)) {
      if (!entries) continue;
      for (const entry of entries) {
        if (entry.address) {
          ips.add(entry.address.toLowerCase().split('%')[0]!);
        }
      }
    }
  } catch {
    // ignore OS inspection failure
  }
  return ips;
}

function parseIpv4ToInt(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let num = 0;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const octet = Number(p);
    if (octet < 0 || octet > 255) return null;
    num = (num << 8) | octet;
  }
  return num >>> 0;
}

function ipv4InCidr(ipInt: number, baseIp: string, prefixLen: number): boolean {
  const baseInt = parseIpv4ToInt(baseIp);
  if (baseInt === null) return false;
  const mask = prefixLen === 0 ? 0 : (~0 << (32 - prefixLen)) >>> 0;
  return (ipInt & mask) === (baseInt & mask);
}

function expandIpv6(ip: string): number[] | null {
  const cleaned = ip.toLowerCase().split('%')[0]!;
  // Handle IPv4-mapped IPv6 addresses like ::ffff:169.254.169.254
  const lastColon = cleaned.lastIndexOf(':');
  let working = cleaned;
  if (lastColon !== -1 && cleaned.slice(lastColon + 1).includes('.')) {
    const v4Int = parseIpv4ToInt(cleaned.slice(lastColon + 1));
    if (v4Int === null) return null;
    const hi = ((v4Int >>> 16) & 0xffff).toString(16);
    const lo = (v4Int & 0xffff).toString(16);
    working = `${cleaned.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const halves = working.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':').filter(Boolean) : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':').filter(Boolean) : [];
  const missing = 8 - (left.length + right.length);
  if (halves.length === 1 && missing !== 0) return null;
  if (halves.length === 2 && missing < 0) return null;

  const groups = [
    ...left,
    ...Array.from({ length: Math.max(0, missing) }, () => '0'),
    ...right,
  ];
  if (groups.length !== 8) return null;

  const out: number[] = [];
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    out.push(Number.parseInt(g, 16));
  }
  return out;
}

/**
 * Classifies whether a single IP address is blocked under SSRF rules.
 */
export function checkIpAgainstSsrfPolicy(
  rawIp: string,
  opts: { allowPrivateRanges?: boolean; localIps?: Set<string> } = {},
): { allowed: true } | { allowed: false; reason: string } {
  const ip = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, '').split('%')[0]!;
  const allowPrivate = Boolean(opts.allowPrivateRanges);
  const localIps = opts.localIps ?? getHostOwnIps();

  const family = net.isIP(ip);
  if (family === 0) {
    return { allowed: false, reason: `Invalid IP address "${rawIp}"` };
  }

  // Always block host's own interface addresses unless private ranges explicitly allowed
  if (!allowPrivate && localIps.has(ip)) {
    return { allowed: false, reason: `Address ${ip} belongs to the ReconFlow server itself` };
  }

  if (family === 4) {
    const ipInt = parseIpv4ToInt(ip);
    if (ipInt === null) return { allowed: false, reason: `Invalid IPv4 address "${ip}"` };

    // Always blocked (even if private ranges are enabled: unspecified, link-local metadata, multicast)
    if (ipv4InCidr(ipInt, '0.0.0.0', 8)) {
      return { allowed: false, reason: `Unspecified IPv4 range blocked (${ip})` };
    }
    if (ipv4InCidr(ipInt, '169.254.0.0', 16)) {
      return { allowed: false, reason: `Link-local / cloud metadata range blocked (${ip})` };
    }
    if (ipv4InCidr(ipInt, '224.0.0.0', 4) || ipv4InCidr(ipInt, '240.0.0.0', 4)) {
      return { allowed: false, reason: `Multicast/reserved IPv4 range blocked (${ip})` };
    }

    if (!allowPrivate) {
      if (ipv4InCidr(ipInt, '127.0.0.0', 8)) {
        return { allowed: false, reason: `Loopback address blocked (${ip})` };
      }
      if (ipv4InCidr(ipInt, '10.0.0.0', 8)) {
        return { allowed: false, reason: `Private RFC 1918 range 10.0.0.0/8 blocked (${ip})` };
      }
      if (ipv4InCidr(ipInt, '172.16.0.0', 12)) {
        return { allowed: false, reason: `Private RFC 1918 range 172.16.0.0/12 blocked (${ip})` };
      }
      if (ipv4InCidr(ipInt, '192.168.0.0', 16)) {
        return { allowed: false, reason: `Private RFC 1918 range 192.168.0.0/16 blocked (${ip})` };
      }
      if (ipv4InCidr(ipInt, '100.64.0.0', 10)) {
        return { allowed: false, reason: `Carrier-grade NAT range 100.64.0.0/10 blocked (${ip})` };
      }
    }
    return { allowed: true };
  }

  // IPv6 checks
  const groups = expandIpv6(ip);
  if (!groups) return { allowed: false, reason: `Malformed IPv6 address "${ip}"` };

  // Check IPv4-mapped IPv6 (::ffff:a.b.c.d) by delegating to IPv4 rules!
  const isV4Mapped =
    groups[0] === 0 &&
    groups[1] === 0 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0xffff;
  if (isV4Mapped) {
    const mappedV4 = `${(groups[6]! >> 8) & 0xff}.${groups[6]! & 0xff}.${(groups[7]! >> 8) & 0xff}.${groups[7]! & 0xff}`;
    return checkIpAgainstSsrfPolicy(mappedV4, opts);
  }

  const allZero = groups.every((g) => g === 0);
  if (allZero) return { allowed: false, reason: `Unspecified IPv6 address blocked (${ip})` };

  const isLoopback = groups.slice(0, 7).every((g) => g === 0) && groups[7] === 1;
  if (!allowPrivate && isLoopback) {
    return { allowed: false, reason: `IPv6 loopback ::1 blocked (${ip})` };
  }

  // Link-local fe80::/10 (always blocked — includes cloud IPv6 metadata endpoints)
  if ((groups[0]! & 0xffc0) === 0xfe80) {
    return { allowed: false, reason: `IPv6 link-local range fe80::/10 blocked (${ip})` };
  }

  // Multicast ff00::/8 (always blocked)
  if ((groups[0]! & 0xff00) === 0xff00) {
    return { allowed: false, reason: `IPv6 multicast range ff00::/8 blocked (${ip})` };
  }

  // Unique Local Addresses fc00::/7 (RFC 4193)
  if (!allowPrivate && (groups[0]! & 0xfe00) === 0xfc00) {
    return { allowed: false, reason: `IPv6 unique local private range fc00::/7 blocked (${ip})` };
  }

  return { allowed: true };
}

/**
 * Resolves and validates a target host for backend SSH, returning a pinned IP
 * so the subsequent TCP/SSH socket connects directly to the validated IP (anti-DNS-rebinding).
 */
export async function resolveAndPinSshTarget(
  rawHost: string,
  options: SsrfGuardOptions = {},
): Promise<PinnedHostResolution> {
  const publicMode =
    options.publicMode ?? ['1', 'true', 'yes'].includes((process.env.PUBLIC_MODE || '').toLowerCase());
  const allowBackendSsh =
    options.allowBackendSsh ??
    (publicMode
      ? false
      : process.env.ALLOW_BACKEND_SSH !== undefined
        ? ['1', 'true', 'yes'].includes(process.env.ALLOW_BACKEND_SSH.toLowerCase())
        : true);

  if (publicMode || !allowBackendSsh) {
    throw new SsrfBlockedError(
      'Direct backend SSH is disabled in public mode. Install the ReconFlow agent on your server so it connects outward to the relay.',
      rawHost,
    );
  }

  const host = rawHost.trim().replace(/^\[|\]$/g, '');
  if (!host) {
    throw new SsrfBlockedError('Target server host is empty.', rawHost);
  }

  const allowPrivateRanges =
    options.allowPrivateRanges ??
    ['1', 'true', 'yes'].includes((process.env.SSH_ALLOW_PRIVATE_RANGES || '').toLowerCase());

  if (!allowPrivateRanges) {
    const lower = host.toLowerCase();
    if (lower === 'localhost' || lower.endsWith('.localhost') || lower === 'metadata.google.internal') {
      throw new SsrfBlockedError(`Hostname "${host}" is blocked by SSRF policy.`, host);
    }
  }

  const ipFamily = net.isIP(host);
  if (ipFamily === 4 || ipFamily === 6) {
    const verdict = checkIpAgainstSsrfPolicy(host, {
      allowPrivateRanges,
      localIps: options.localIps,
    });
    if (!verdict.allowed) {
      throw new SsrfBlockedError(
        `SSH target blocked by SSRF policy: ${verdict.reason}. (Set SSH_ALLOW_PRIVATE_RANGES=true for private self-host LAN targets.)`,
        host,
        host,
      );
    }
    return { originalHost: host, pinnedIp: host, family: ipFamily };
  }

  const lookup = options.lookupFn ?? ((h: string) => dns.lookup(h, { all: true, verbatim: true }));
  let records: Array<{ address: string; family: number }>;
  try {
    records = await lookup(host);
  } catch (err) {
    throw new SsrfBlockedError(
      `DNS lookup failed for "${host}": ${err instanceof Error ? err.message : String(err)}`,
      host,
    );
  }

  if (!records || records.length === 0) {
    throw new SsrfBlockedError(`No DNS records resolved for "${host}".`, host);
  }

  // Every resolved A/AAAA record must pass policy so dual-stack/round-robin DNS cannot smuggle private IPs
  for (const rec of records) {
    const verdict = checkIpAgainstSsrfPolicy(rec.address, {
      allowPrivateRanges,
      localIps: options.localIps,
    });
    if (!verdict.allowed) {
      throw new SsrfBlockedError(
        `SSH target "${host}" resolved to blocked IP ${rec.address}: ${verdict.reason}.`,
        host,
        rec.address,
      );
    }
  }

  const primary = records[0]!;
  return {
    originalHost: host,
    pinnedIp: primary.address,
    family: primary.family === 6 ? 6 : 4,
  };
}
