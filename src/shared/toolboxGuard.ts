/**
 * Private-range, loopback, link-local, cloud-metadata, and internal Compose service target guard.
 * Mirrors `apps/agent/internal/allowlist/toolbox_guard.go` so the Kali toolbox blocks internal LAN
 * and metadata scanning by default unless the workspace explicitly enables "Allow internal targets".
 */

const INTERNAL_HOSTNAMES = new Set([
  'localhost',
  'metadata.google.internal',
  'metadata.goog',
  'metadata.internal',
  'postgres',
  'reconflow-postgres',
  'reconflow',
  'relay',
  'toolbox',
  'reconflow-toolbox',
]);

export function extractCandidateHost(raw: string): string {
  let s = raw.trim();
  if (!s) return '';
  if (s.includes('://')) {
    try {
      const u = new URL(s);
      if (u.hostname) {
        return u.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
      }
    } catch {
      // fall through
    }
  }
  if (s.startsWith('*.')) s = s.slice(2);
  if (s.startsWith('[')) {
    const end = s.indexOf(']');
    if (end > 0) return s.slice(1, end).toLowerCase();
  }
  // strip port if host:port (single colon)
  const colonIdx = s.indexOf(':');
  if (colonIdx > 0 && s.indexOf(':', colonIdx + 1) === -1) {
    s = s.slice(0, colonIdx);
  }
  return s.replace(/\.$/, '').toLowerCase();
}

function parseIPv4(ip: string): number[] | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  const nums: number[] = [];
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const n = Number(p);
    if (n < 0 || n > 255) return null;
    nums.push(n);
  }
  return nums;
}

export function isInternalOrMetadataTarget(raw: string): { blocked: boolean; reason?: string } {
  const host = extractCandidateHost(raw);
  if (!host) return { blocked: false };

  if (INTERNAL_HOSTNAMES.has(host) || host.endsWith('.localhost')) {
    return {
      blocked: true,
      reason: `host "${host}" is an internal/metadata/Compose service hostname`,
    };
  }

  const ipCandidate = host.includes('/') ? host.split('/')[0]! : host;

  // IPv6 loopback / unspecified / ULA (fc00::/7) / link-local (fe80::/10)
  if (ipCandidate.includes(':')) {
    const lower = ipCandidate.toLowerCase();
    if (
      lower === '::1' ||
      lower === '::' ||
      lower.startsWith('fc') ||
      lower.startsWith('fd') ||
      lower.startsWith('fe8') ||
      lower.startsWith('fe9') ||
      lower.startsWith('fea') ||
      lower.startsWith('feb')
    ) {
      return {
        blocked: true,
        reason: `IPv6 address "${ipCandidate}" is loopback, unique-local, or link-local`,
      };
    }
    return { blocked: false };
  }

  const octets = parseIPv4(ipCandidate);
  if (!octets) return { blocked: false };
  const [a, b] = octets;

  if (a === 127) return { blocked: true, reason: `IP "${ipCandidate}" is loopback (127.0.0.0/8)` };
  if (a === 10) return { blocked: true, reason: `IP "${ipCandidate}" is RFC 1918 private (10.0.0.0/8)` };
  if (a === 172 && b! >= 16 && b! <= 31) {
    return { blocked: true, reason: `IP "${ipCandidate}" is RFC 1918 private (172.16.0.0/12)` };
  }
  if (a === 192 && b === 168) {
    return { blocked: true, reason: `IP "${ipCandidate}" is RFC 1918 private (192.168.0.0/16)` };
  }
  if (a === 169 && b === 254) {
    return { blocked: true, reason: `IP "${ipCandidate}" is link-local / cloud metadata (169.254.0.0/16)` };
  }
  if (a === 100 && b! >= 64 && b! <= 127) {
    return { blocked: true, reason: `IP "${ipCandidate}" is CGNAT private range (100.64.0.0/10)` };
  }
  if (a === 0) return { blocked: true, reason: `IP "${ipCandidate}" is unspecified (0.0.0.0/8)` };

  return { blocked: false };
}

export function validateToolboxTargets(
  targets: string[],
  allowInternalTargets: boolean,
): { ok: true } | { ok: false; target: string; reason: string } {
  if (allowInternalTargets) return { ok: true };
  for (const target of targets) {
    const check = isInternalOrMetadataTarget(target);
    if (check.blocked) {
      return {
        ok: false,
        target,
        reason: `Kali toolbox private-range guard blocked "${target}": ${check.reason}. Enable "Allow internal targets" in Servers > Kali toolbox to override.`,
      };
    }
  }
  return { ok: true };
}
