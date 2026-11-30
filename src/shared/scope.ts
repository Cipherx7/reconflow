import type { ReconItem, ScopeConfig, WorkflowSettings } from './types';

export interface ScopeCheckResult {
  allowed: boolean;
  host: string;
  reason: string;
  matchedRule?: string;
}

/**
 * Converts internationalized domain names (IDN / Unicode) to lowercase ASCII punycode
 * using the WHATWG URL parser (works identically in Node.js and modern browsers).
 */
export function normalizeDomainToAscii(host: string): string {
  const clean = host.trim().toLowerCase().replace(/\.$/, '');
  if (!clean) return '';
  // Skip IP addresses (IPv4 or IPv6)
  if (/^(\d{1,3}\.){3}\d{1,3}$/.test(clean) || clean.includes(':')) {
    return clean;
  }
  // Only run URL punycode conversion if non-ASCII or punycode characters exist
  if (/[^\x00-\x7f]/.test(clean)) {
    try {
      const parsed = new URL(`http://${clean}`);
      return parsed.hostname.toLowerCase().replace(/\.$/, '');
    } catch {
      return clean;
    }
  }
  return clean;
}

/**
 * Extracts a normalized ASCII/punycode hostname or IP from a domain, URL, email,
 * host:port, [ipv6]:port, or wildcard value.
 */
export function extractHostFromValue(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';

  // Email address (without scheme)
  if (trimmed.includes('@') && !trimmed.includes('://')) {
    const domainPart = trimmed.split('@').pop() ?? '';
    return normalizeDomainToAscii(domainPart.split('/')[0] ?? '');
  }

  // Full URL (handles http, https, ws, ftp, userinfo, ports, IPv6 brackets, IDN)
  if (trimmed.includes('://')) {
    try {
      const parsed = new URL(trimmed);
      const h = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
      return normalizeDomainToAscii(h);
    } catch {
      const stripped = trimmed.replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//, '').split('/')[0] ?? '';
      return extractHostFromValue(stripped);
    }
  }

  // Strip wildcard prefix if testing a wildcard rule directly
  const noWildcard = trimmed.startsWith('*.') ? trimmed.slice(2) : trimmed;

  // Bracketed IPv6 with optional port: [2001:db8::1]:8443
  if (noWildcard.startsWith('[')) {
    const end = noWildcard.indexOf(']');
    if (end > 1) return noWildcard.slice(1, end).toLowerCase();
  }

  // Strip path/query/fragment before checking port
  const authority = (noWildcard.split(/[/?#]/)[0] ?? '').trim();

  // Single colon -> host:port or ipv4:port (multiple colons -> bare IPv6)
  const colonCount = (authority.match(/:/g) ?? []).length;
  if (colonCount === 1) {
    const [hostPart] = authority.split(':');
    return normalizeDomainToAscii(hostPart ?? '');
  }

  return normalizeDomainToAscii(authority);
}

export function extractRootDomain(host: string): string {
  const clean = extractHostFromValue(host);
  if (!clean) return '';
  if (/^(\d{1,3}\.){3}\d{1,3}$/.test(clean) || clean.includes(':')) {
    return clean;
  }
  const parts = clean.split('.').filter(Boolean);
  if (parts.length <= 2) return clean;
  const lastTwo = parts.slice(-2).join('.');
  const multiTlds = new Set([
    'co.uk', 'org.uk', 'gov.uk', 'ac.uk', 'net.uk', 'me.uk',
    'com.au', 'net.au', 'org.au',
    'co.jp', 'ne.jp', 'or.jp',
    'com.br', 'org.br', 'net.br',
    'co.in', 'org.in', 'net.in', 'gov.in', 'ac.in', 'edu.in', 'gen.in', 'ind.in',
    'com.sg', 'co.nz', 'co.za', 'com.mx', 'com.tr', 'com.cn', 'co.kr', 'com.tw', 'com.hk',
  ]);
  if (multiTlds.has(lastTwo) && parts.length >= 3) {
    return parts.slice(-3).join('.');
  }
  return lastTwo;
}

function ipToUint32(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let num = 0;
  for (const p of parts) {
    if (!/^\d+$/.test(p)) return null;
    const n = Number(p);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    num = (num << 8) | n;
  }
  return num >>> 0;
}

function matchesCidr(ip: string, cidr: string): boolean {
  const [net, prefixStr] = cidr.split('/');
  if (!net || !prefixStr) return false;
  const prefix = Number(prefixStr);
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > 32) return false;
  const ipNum = ipToUint32(ip);
  const netNum = ipToUint32(net);
  if (ipNum === null || netNum === null) return false;
  const mask = prefix === 0 ? 0 : (~0 << (32 - prefix)) >>> 0;
  return (ipNum & mask) === (netNum & mask);
}

export function matchesScopeRule(hostRaw: string, ruleRaw: string): boolean {
  const host = normalizeDomainToAscii(hostRaw);
  const ruleTrimmed = ruleRaw.trim();
  if (!ruleTrimmed || !host) return false;

  // CIDR rule (e.g. 93.184.216.0/24)
  if (ruleTrimmed.includes('/')) {
    return matchesCidr(host, ruleTrimmed);
  }

  // Wildcard rule: *.example.com matches subdomains (api.example.com) and apex (example.com)
  if (ruleTrimmed.startsWith('*.')) {
    const base = normalizeDomainToAscii(ruleTrimmed.slice(2));
    if (!base) return false;
    return host === base || host.endsWith('.' + base);
  }

  const rule = normalizeDomainToAscii(ruleTrimmed);
  return host === rule;
}

/**
 * Shared ScopeEngine enforced before and after every recon/scan node.
 * Out-of-scope rules ALWAYS take precedence over in-scope wildcards.
 */
export class ScopeEngine {
  private readonly scope: ScopeConfig;

  constructor(scope: ScopeConfig | Pick<WorkflowSettings, 'scopeIn' | 'scopeOut'>) {
    if ('scopeIn' in scope) {
      this.scope = {
        inScope: scope.scopeIn,
        outOfScope: scope.scopeOut,
        notes: '',
        authorized: true,
        authorizedAt: null,
        authorizedBy: null,
      };
    } else {
      this.scope = scope;
    }
  }

  check(target: string): ScopeCheckResult {
    return checkTargetInScope(target, this.scope);
  }

  filterItems(items: ReconItem[]): {
    kept: ReconItem[];
    dropped: Array<{ item: ReconItem; reason: string; matchedRule?: string }>;
  } {
    return filterItemsByScope(items, this.scope);
  }
}

/**
 * Evaluates a single target string against a mandatory ScopeConfig.
 * Out-of-scope rules ALWAYS take precedence over in-scope rules.
 */
export function checkTargetInScope(target: string, scope: ScopeConfig): ScopeCheckResult {
  const host = extractHostFromValue(target);
  if (!host) {
    return { allowed: false, host: '', reason: 'Target could not be normalized to a valid host' };
  }

  if (scope.inScope.length === 0) {
    return { allowed: false, host, reason: 'No in-scope rules defined; all targets are denied by default' };
  }

  for (const outRule of scope.outOfScope) {
    if (matchesScopeRule(host, outRule)) {
      return {
        allowed: false,
        host,
        reason: `Explicitly excluded by out-of-scope rule "${outRule}"`,
        matchedRule: outRule,
      };
    }
  }

  const exactInRules = scope.inScope.filter((r) => !r.trim().startsWith('*.') && !r.includes('/'));
  const wildcardOrCidrInRules = scope.inScope.filter((r) => r.trim().startsWith('*.') || r.includes('/'));

  for (const inRule of [...exactInRules, ...wildcardOrCidrInRules]) {
    if (matchesScopeRule(host, inRule)) {
      return {
        allowed: true,
        host,
        reason: `Matched in-scope rule "${inRule}"`,
        matchedRule: inRule,
      };
    }
  }

  return {
    allowed: false,
    host,
    reason: `Host "${host}" does not match any in-scope rule`,
  };
}

/**
 * Filters ReconItems against the workflow ScopeConfig.
 */
export function filterItemsByScope(
  items: ReconItem[],
  scope: ScopeConfig,
): { kept: ReconItem[]; dropped: Array<{ item: ReconItem; reason: string; matchedRule?: string }> } {
  const kept: ReconItem[] = [];
  const dropped: Array<{ item: ReconItem; reason: string; matchedRule?: string }> = [];

  for (const item of items) {
    const candidate = item.metadata?.matchedAt || item.value;
    const check = checkTargetInScope(candidate, scope);
    if (check.allowed) {
      kept.push(item);
    } else if ((item.kind === 'ip' || item.kind === 'dns_record') && item.rootDomain) {
      const parentCheck = checkTargetInScope(item.rootDomain, scope);
      const matchedOut = scope.outOfScope.find((r) => matchesScopeRule(item.value, r));
      if (parentCheck.allowed && !matchedOut) {
        kept.push(item);
      } else {
        dropped.push({
          item,
          reason: matchedOut ? `${item.kind === 'ip' ? 'IP' : 'DNS target'} ${item.value} excluded by "${matchedOut}"` : check.reason,
          matchedRule: matchedOut ?? check.matchedRule,
        });
      }
    } else {
      dropped.push({ item, reason: check.reason, matchedRule: check.matchedRule });
    }
  }

  return { kept, dropped };
}
