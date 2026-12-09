import { parseRawHttpxJsonObject } from './httpxResults';
import { extractRootDomain } from './scope';
import type { ReconItem } from './types';

export type AssetGraphNodeKind =
  | 'domain'
  | 'host'
  | 'subdomain'
  | 'ip'
  | 'asn'
  | 'finding'
  | 'email';

export interface AssetGraphNode {
  id: string;
  label: string;
  kind: AssetGraphNodeKind;
  x: number;
  y: number;
}

export interface AssetGraphEdge {
  from: string;
  to: string;
  label: string;
}

export interface AssetGraphData {
  nodes: AssetGraphNode[];
  edges: AssetGraphEdge[];
  totalNodes: number;
  totalEdges: number;
  truncated: boolean;
}

const IPV4_RE = /^(?:\d{1,3}\.){3}\d{1,3}(?:\/\d{1,2})?$/;
const IPV6_RE = /^[0-9a-fA-F:]+:[0-9a-fA-F:]+(?:\/\d{1,3})?$/;
const ASN_RE = /^AS\d+$/i;

const KIND_PRIORITY: Record<AssetGraphNodeKind, number> = {
  domain: 7,
  finding: 6,
  ip: 5,
  asn: 4,
  host: 3,
  subdomain: 2,
  email: 1,
};

export function isIpLiteral(raw: string): boolean {
  const s = raw.trim();
  return IPV4_RE.test(s) || IPV6_RE.test(s);
}

/**
 * Normalizes any URL, host:port, or FQDN into a canonical lowercase hostname (or IP literal).
 * Example: "https://support.rawstrix.com:443/login" -> "support.rawstrix.com"
 */
export function normalizeGraphHost(raw: string | null | undefined): string {
  if (!raw) return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';

  // Bare IPv4 / IPv6 literal
  if (isIpLiteral(trimmed)) {
    return trimmed.toLowerCase();
  }

  // Try full URL parsing first (handles :443, [::1]:8443, paths, query strings cleanly)
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const parsed = new URL(withScheme);
    const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
    if (hostname) return hostname;
  } catch {
    // Fallback string cleanup
  }

  return trimmed
    .replace(/^https?:\/\//i, '')
    .split('/')[0]!
    .split('?')[0]!
    .split('#')[0]!
    .replace(/:\d+$/, '')
    .toLowerCase()
    .replace(/\.+$/, '');
}

function collectStrings(value: unknown): string[] {
  if (typeof value === 'string') {
    const s = value.trim();
    return s ? [s] : [];
  }
  if (Array.isArray(value)) {
    const out: string[] = [];
    for (const entry of value) {
      if (typeof entry === 'string' && entry.trim()) {
        out.push(entry.trim());
      }
    }
    return out;
  }
  return [];
}

/**
 * Extracts all unique IP addresses attached to any ReconItem (httpx, subfinder, amass,
 * dnsrecon, theHarvester, nuclei, or raw JSON fallback).
 */
export function extractItemIps(item: ReconItem): string[] {
  const meta = (item.meta ?? {}) as Record<string, unknown>;
  const md = item.metadata ?? {};
  const httpx = md.httpx;
  const rawObj =
    httpx?.raw ??
    (meta.raw && typeof meta.raw === 'object' && !Array.isArray(meta.raw)
      ? (meta.raw as Record<string, unknown>)
      : undefined);

  const candidates: string[] = [
    ...collectStrings(md.ip),
    ...collectStrings(md.ips),
    ...collectStrings(httpx?.hostIp),
    ...collectStrings(httpx?.a),
    ...collectStrings(meta.hostIp),
    ...collectStrings(meta.host_ip),
    ...collectStrings(meta.ip),
    ...collectStrings(meta.ips),
    ...collectStrings(meta.a),
  ];

  if (rawObj) {
    candidates.push(
      ...collectStrings(rawObj.host_ip),
      ...collectStrings(rawObj.ip),
      ...collectStrings(rawObj.a),
    );
  }

  if (item.kind === 'ip') {
    candidates.push(item.value.trim());
  }

  if (item.kind === 'dns_record') {
    const rt = String(md.recordType ?? meta.recordType ?? '').toUpperCase();
    const rv = String(md.recordValue ?? meta.target ?? '').trim();
    if ((rt === 'A' || rt === 'AAAA') && rv) {
      candidates.push(rv);
    } else if (rv && isIpLiteral(rv)) {
      candidates.push(rv);
    }
  }

  const out: string[] = [];
  const seen = new Set<string>();
  for (const c of candidates) {
    const clean = c.trim().toLowerCase();
    if (!clean || !isIpLiteral(clean) || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

function extractItemCnames(item: ReconItem): string[] {
  const meta = (item.meta ?? {}) as Record<string, unknown>;
  const md = item.metadata ?? {};
  const httpx = md.httpx;
  const rawObj =
    httpx?.raw ??
    (meta.raw && typeof meta.raw === 'object' && !Array.isArray(meta.raw)
      ? (meta.raw as Record<string, unknown>)
      : undefined);

  const rawCandidates = [
    ...collectStrings(md.cname),
    ...collectStrings(httpx?.cname),
    ...collectStrings(meta.cname),
    ...(rawObj ? collectStrings(rawObj.cname) : []),
  ];

  const out: string[] = [];
  const seen = new Set<string>();
  for (const c of rawCandidates) {
    const host = normalizeGraphHost(c);
    if (!host || seen.has(host)) continue;
    seen.add(host);
    out.push(host);
  }
  return out;
}

function extractItemAsn(item: ReconItem): string | null {
  const meta = (item.meta ?? {}) as Record<string, unknown>;
  const md = item.metadata ?? {};
  const httpx = md.httpx;
  const rawObj =
    httpx?.raw ??
    (meta.raw && typeof meta.raw === 'object' && !Array.isArray(meta.raw)
      ? (meta.raw as Record<string, unknown>)
      : undefined);

  const asnObj =
    (httpx?.asn as Record<string, unknown> | undefined) ??
    (meta.asn && typeof meta.asn === 'object' ? (meta.asn as Record<string, unknown>) : undefined) ??
    (rawObj?.asn && typeof rawObj.asn === 'object' ? (rawObj.asn as Record<string, unknown>) : undefined);

  const num =
    (typeof asnObj?.as_number === 'string' ? asnObj.as_number : undefined) ??
    (typeof meta.asn === 'string' ? meta.asn : undefined);

  if (!num) return null;
  const normalized = num.trim().toUpperCase();
  if (!normalized) return null;
  return normalized.startsWith('AS') ? normalized : /^\d+$/.test(normalized) ? `AS${normalized}` : normalized;
}

function classifyEntityId(id: string, fallback: AssetGraphNodeKind): AssetGraphNodeKind {
  if (isIpLiteral(id)) return 'ip';
  if (ASN_RE.test(id)) return 'asn';
  return fallback;
}

const MAX_GRAPH_NODES = 72;

/**
 * Builds a deterministic, relation-complete asset graph from all ReconItems across
 * Target, subfinder, amass, dnsrecon, theHarvester, gau, httpx, and nuclei.
 */
export function buildAssetGraph(items: ReconItem[], maxNodes = MAX_GRAPH_NODES): AssetGraphData {
  const nodeMap = new Map<string, { id: string; label: string; kind: AssetGraphNodeKind; priority: number }>();
  const edgeList: AssetGraphEdge[] = [];
  const edgeKeys = new Set<string>();

  const addNode = (rawId: string, kind: AssetGraphNodeKind, priorityBoost = 0) => {
    const id = rawId.trim();
    if (!id) return;
    const existing = nodeMap.get(id);
    if (!existing) {
      nodeMap.set(id, {
        id,
        label: id.length > 34 ? `${id.slice(0, 31)}…` : id,
        kind,
        priority: KIND_PRIORITY[kind] + priorityBoost,
      });
    } else {
      // Upgrade node kind if a richer classification arrives (e.g. subdomain -> live host, or root domain)
      if (KIND_PRIORITY[kind] > KIND_PRIORITY[existing.kind]) {
        existing.kind = kind;
      }
      existing.priority = Math.max(existing.priority, KIND_PRIORITY[kind] + priorityBoost);
    }
  };

  const addEdge = (fromRaw: string, toRaw: string, label: string) => {
    const from = fromRaw.trim();
    const to = toRaw.trim();
    if (!from || !to || from === to) return;
    const k = `${from}|${label}|${to}`;
    if (edgeKeys.has(k)) return;
    edgeKeys.add(k);
    edgeList.push({ from, to, label });
  };

  const linkRootDomain = (host: string, explicitRoot?: string) => {
    if (!host || isIpLiteral(host)) return;
    const root = normalizeGraphHost(explicitRoot || extractRootDomain(host));
    if (root && root !== host) {
      addNode(root, 'domain', 10);
      addEdge(root, host, 'subdomain');
    } else if (root && root === host) {
      addNode(root, 'domain', 10);
    }
  };

  // Process ALL items (never slice early) so downstream httpx / nuclei / dnsrecon relations are never dropped
  for (const item of items) {
    if (item.kind === 'domain') {
      const dom = normalizeGraphHost(item.value);
      if (dom) addNode(dom, 'domain', 10);
      continue;
    }

    if (item.kind === 'graph_edge' && item.metadata?.targetNode) {
      const src = normalizeGraphHost(item.value);
      const rawDst = String(item.metadata.targetNode).trim();
      const dst = isIpLiteral(rawDst)
        ? rawDst.toLowerCase()
        : ASN_RE.test(rawDst)
          ? rawDst.toUpperCase()
          : normalizeGraphHost(rawDst);
      const dstType = String(item.metadata.recordType ?? '').toLowerCase();
      const dstKind: AssetGraphNodeKind =
        dstType.includes('ip') || isIpLiteral(dst)
          ? 'ip'
          : dstType.includes('asn') || ASN_RE.test(dst)
            ? 'asn'
            : 'subdomain';
      if (src && dst) {
        addNode(src, classifyEntityId(src, 'subdomain'), 3);
        addNode(dst, dstKind, dstKind === 'ip' || dstKind === 'asn' ? 5 : 2);
        addEdge(src, dst, item.metadata.relation ?? 'rel');
        linkRootDomain(src, item.rootDomain);
      }
      continue;
    }

    if (item.kind === 'host' || item.kind === 'subdomain') {
      const meta = (item.meta ?? {}) as Record<string, unknown>;
      const httpx = item.metadata?.httpx;
      const rawObj =
        httpx?.raw ??
        (meta.raw && typeof meta.raw === 'object' && !Array.isArray(meta.raw)
          ? (meta.raw as Record<string, unknown>)
          : undefined);
      const parsedRaw = rawObj ? parseRawHttpxJsonObject(rawObj) : undefined;

      // Canonical host (strips scheme, :443/:8443, and path so httpx + subfinder + amass unify on one node!)
      const host = normalizeGraphHost(
        httpx?.input ?? parsedRaw?.input ?? httpx?.host ?? parsedRaw?.host ?? item.value,
      );
      if (!host) continue;

      const nodeKind: AssetGraphNodeKind = isIpLiteral(host)
        ? 'ip'
        : item.kind === 'host'
          ? 'host'
          : 'subdomain';
      addNode(host, nodeKind, item.kind === 'host' ? 6 : 2);
      linkRootDomain(host, item.rootDomain);

      // 1. All resolved IPs (host_ip, a[], ip, ips[])
      const ips = extractItemIps(item);
      for (const ip of ips) {
        addNode(ip, 'ip', 7);
        addEdge(host, ip, 'resolves');
      }

      // 2. CNAME aliases
      const cnames = extractItemCnames(item);
      for (const cname of cnames) {
        addNode(cname, 'host', 3);
        addEdge(host, cname, 'CNAME');
      }

      // 3. HTTP redirect target host (e.g. support.rawstrix.com -> rawstrix.com/login)
      const finalUrl =
        httpx?.finalUrl ??
        parsedRaw?.finalUrl ??
        (typeof meta.finalUrl === 'string' ? meta.finalUrl : undefined) ??
        (typeof meta.final_url === 'string' ? meta.final_url : undefined);
      if (finalUrl) {
        const finalHost = normalizeGraphHost(finalUrl);
        if (finalHost && finalHost !== host) {
          const finalRoot = normalizeGraphHost(extractRootDomain(finalHost));
          addNode(finalHost, finalHost === finalRoot ? 'domain' : 'host', 4);
          addEdge(host, finalHost, 'redirects');
        }
      }

      // 4. ASN ownership
      const asn = extractItemAsn(item);
      if (asn) {
        addNode(asn, 'asn', 4);
        if (ips.length > 0) {
          for (const ip of ips) addEdge(ip, asn, 'ASN');
        } else {
          addEdge(host, asn, 'ASN');
        }
      }

      // 5. Inline amass edge metadata (when emitted on a subdomain item)
      if (item.metadata?.targetNode && item.metadata?.relation) {
        const rawTarget = String(item.metadata.targetNode).trim();
        const target = isIpLiteral(rawTarget)
          ? rawTarget.toLowerCase()
          : ASN_RE.test(rawTarget)
            ? rawTarget.toUpperCase()
            : normalizeGraphHost(rawTarget);
        if (target && target !== host) {
          const tKind = classifyEntityId(target, 'subdomain');
          addNode(target, tKind, tKind === 'ip' ? 6 : 2);
          addEdge(host, target, item.metadata.relation);
        }
      }
      continue;
    }

    if (item.kind === 'finding' && item.metadata?.matchedAt) {
      const host = normalizeGraphHost(item.metadata.matchedAt);
      const fid = item.metadata.templateId ?? item.key;
      if (host) {
        addNode(host, isIpLiteral(host) ? 'ip' : 'host', 6);
        linkRootDomain(host, item.rootDomain);
        addNode(fid, 'finding', 8);
        addEdge(host, fid, item.metadata.severity ?? 'finding');

        for (const ip of extractItemIps(item)) {
          addNode(ip, 'ip', 7);
          addEdge(host, ip, 'resolves');
        }
        for (const cname of extractItemCnames(item)) {
          addNode(cname, 'host', 3);
          addEdge(host, cname, 'CNAME');
        }
      }
      continue;
    }

    if (item.kind === 'dns_record') {
      const rt = String(item.metadata?.recordType ?? item.meta?.recordType ?? '').toUpperCase();
      const rv = String(item.metadata?.recordValue ?? item.meta?.target ?? '').trim();
      const host = normalizeGraphHost(item.value);
      if (!host) continue;

      if (rt === 'A' || rt === 'AAAA') {
        const root = normalizeGraphHost(item.rootDomain || extractRootDomain(host));
        const isRoot = Boolean(root && root === host);
        addNode(host, isRoot ? 'domain' : 'subdomain', 4);
        linkRootDomain(host, item.rootDomain);
        if (rv) {
          const ipVal = rv.toLowerCase();
          addNode(ipVal, 'ip', 6);
          addEdge(host, ipVal, rt);
        }
      } else if (rt === 'CNAME') {
        addNode(host, 'subdomain', 4);
        linkRootDomain(host, item.rootDomain);
        if (rv) {
          const alias = normalizeGraphHost(rv);
          if (alias) {
            addNode(alias, 'host', 3);
            addEdge(host, alias, 'CNAME');
          }
        }
      } else if (rt === 'NS' || rt === 'MX' || rt === 'SRV' || rt === 'SOA') {
        const root = normalizeGraphHost(item.rootDomain);
        if (root) {
          addNode(root, 'domain', 10);
          addNode(host, 'host', 2);
          addEdge(root, host, rt);
        }
        if (rv && isIpLiteral(rv)) {
          const ipVal = rv.toLowerCase();
          addNode(ipVal, 'ip', 4);
          addEdge(host, ipVal, 'resolves');
        }
      }
      continue;
    }

    if (item.kind === 'ip') {
      const ip = item.value.trim().toLowerCase();
      if (isIpLiteral(ip)) {
        addNode(ip, 'ip', 5);
        const root = normalizeGraphHost(item.rootDomain);
        if (root) {
          addNode(root, 'domain', 10);
          addEdge(root, ip, 'ip');
        }
      }
      continue;
    }

    if (item.kind === 'email') {
      const email = item.value.trim().toLowerCase();
      if (email) {
        addNode(email, 'email', 1);
        const root = normalizeGraphHost(item.rootDomain || email.split('@')[1]);
        if (root) {
          addNode(root, 'domain', 10);
          addEdge(root, email, 'email');
        }
      }
      continue;
    }

    if (item.kind === 'url') {
      const metaHost = typeof item.meta?.host === 'string' ? item.meta.host : undefined;
      const host = normalizeGraphHost(metaHost ?? item.value);
      if (host && !isIpLiteral(host)) {
        addNode(host, 'subdomain', 1);
        linkRootDomain(host, item.rootDomain);
      }
    }
  }

  // Degree-aware ranking so connected nodes (hosts with IPs, redirects, CNAMEs, findings)
  // are ALWAYS kept ahead of isolated leaf nodes when truncating very large graphs.
  const degree = new Map<string, number>();
  for (const e of edgeList) {
    degree.set(e.from, (degree.get(e.from) ?? 0) + 1);
    degree.set(e.to, (degree.get(e.to) ?? 0) + 1);
  }

  const allRawNodes = Array.from(nodeMap.values());
  const rankedNodes = [...allRawNodes].sort((a, b) => {
    const scoreA = a.priority * 10 + Math.min(20, (degree.get(a.id) ?? 0) * 3);
    const scoreB = b.priority * 10 + Math.min(20, (degree.get(b.id) ?? 0) * 3);
    if (scoreB !== scoreA) return scoreB - scoreA;
    return a.id.localeCompare(b.id);
  });

  const selectedRaw = rankedNodes.slice(0, maxNodes);
  const allowedIds = new Set(selectedRaw.map((n) => n.id));
  const filteredEdges = edgeList.filter((e) => allowedIds.has(e.from) && allowedIds.has(e.to));

  // Deterministic radial ring initialization + lightweight Fruchterman-Reingold force layout
  const W = 1100;
  const H = 420;
  const cx = W / 2 - 40;
  const cy = H / 2;

  const ringForKind = (kind: AssetGraphNodeKind): number => {
    switch (kind) {
      case 'domain':
        return 0;
      case 'host':
      case 'subdomain':
        return 125;
      case 'ip':
      case 'finding':
        return 215;
      default:
        return 260;
    }
  };

  const positioned: AssetGraphNode[] = selectedRaw.map((n, i) => {
    const ring = ringForKind(n.kind);
    const angle = (2 * Math.PI * i) / Math.max(1, selectedRaw.length) - Math.PI / 6;
    return {
      id: n.id,
      label: n.label,
      kind: n.kind,
      x: cx + Math.cos(angle) * ring * 1.45,
      y: cy + Math.sin(angle) * ring * 0.72,
    };
  });

  const byId = new Map(positioned.map((n) => [n.id, n]));
  const area = W * H;
  const k = Math.sqrt(area / Math.max(1, positioned.length)) * 0.62;

  for (let iter = 0; iter < 40; iter++) {
    const disp = new Map<string, { dx: number; dy: number }>();
    for (const n of positioned) disp.set(n.id, { dx: 0, dy: 0 });

    // Repulsion
    for (let i = 0; i < positioned.length; i++) {
      for (let j = i + 1; j < positioned.length; j++) {
        const u = positioned[i]!;
        const v = positioned[j]!;
        const dx = u.x - v.x || 0.01;
        const dy = u.y - v.y || 0.01;
        const dist = Math.max(24, Math.hypot(dx, dy));
        const force = (k * k) / dist;
        const fx = (dx / dist) * force * 0.12;
        const fy = (dy / dist) * force * 0.14;
        disp.get(u.id)!.dx += fx;
        disp.get(u.id)!.dy += fy;
        disp.get(v.id)!.dx -= fx;
        disp.get(v.id)!.dy -= fy;
      }
    }

    // Attraction along edges
    for (const e of filteredEdges) {
      const u = byId.get(e.from);
      const v = byId.get(e.to);
      if (!u || !v) continue;
      const dx = u.x - v.x;
      const dy = u.y - v.y;
      const dist = Math.max(24, Math.hypot(dx, dy));
      const force = (dist * dist) / k;
      const fx = (dx / dist) * force * 0.035;
      const fy = (dy / dist) * force * 0.035;
      disp.get(u.id)!.dx -= fx;
      disp.get(u.id)!.dy -= fy;
      disp.get(v.id)!.dx += fx;
      disp.get(v.id)!.dy += fy;
    }

    // Gravity toward center + clamp inside viewport (leaving room on right for text labels)
    for (const n of positioned) {
      const d = disp.get(n.id)!;
      d.dx += (cx - n.x) * 0.02;
      d.dy += (cy - n.y) * 0.02;
      n.x = Math.max(48, Math.min(W - 190, n.x + Math.max(-20, Math.min(20, d.dx))));
      n.y = Math.max(32, Math.min(H - 32, n.y + Math.max(-20, Math.min(20, d.dy))));
    }
  }

  // Label bounding-box de-overlap pass so monospace labels never collide
  for (let pass = 0; pass < 18; pass++) {
    for (let i = 0; i < positioned.length; i++) {
      for (let j = i + 1; j < positioned.length; j++) {
        const u = positioned[i]!;
        const v = positioned[j]!;
        const minDx = Math.max(130, Math.max(u.label.length, v.label.length) * 6.4 + 22);
        const minDy = 24;
        const dx = u.x - v.x;
        const dy = u.y - v.y;
        if (Math.abs(dx) < minDx && Math.abs(dy) < minDy) {
          const pushY = (minDy - Math.abs(dy)) * 0.55;
          const signY = dy >= 0 ? 1 : -1;
          u.y = Math.max(28, Math.min(H - 28, u.y + signY * pushY));
          v.y = Math.max(28, Math.min(H - 28, v.y - signY * pushY));
          const pushX = (minDx - Math.abs(dx)) * 0.18;
          const signX = dx >= 0 ? 1 : -1;
          u.x = Math.max(48, Math.min(W - 190, u.x + signX * pushX));
          v.x = Math.max(48, Math.min(W - 190, v.x - signX * pushX));
        }
      }
    }
  }

  return {
    nodes: positioned,
    edges: filteredEdges,
    totalNodes: allRawNodes.length,
    totalEdges: edgeList.length,
    truncated: allRawNodes.length > selectedRaw.length,
  };
}
