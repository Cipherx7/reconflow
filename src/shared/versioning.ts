import type {
  WorkflowEdgeInstance,
  WorkflowGraph,
  WorkflowNodeInstance,
  WorkflowVersionRecord,
} from './types';

// ---- Pure synchronous SHA-256 (FIPS 180-4) — works identically in Browser & Node ----
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr(x: number, n: number): number {
  return (x >>> n) | (x << (32 - n));
}

export function sha256Hex(input: string): string {
  const bytes = new TextEncoder().encode(input);
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const buf = new Uint8Array(paddedLen);
  buf.set(bytes);
  buf[bytes.length] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15]!, 7) ^ rotr(w[i - 15]!, 18) ^ (w[i - 15]! >>> 3);
      const s1 = rotr(w[i - 2]!, 17) ^ rotr(w[i - 2]!, 19) ^ (w[i - 2]! >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i]! + w[i]!) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((n) => n.toString(16).padStart(8, '0'))
    .join('');
}

// ---- Deterministic canonical JSON serialization ----
function canonicalizeValue(value: unknown): unknown {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeValue(item));
  }
  const obj = value as Record<string, unknown>;
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(obj).sort()) {
    const v = obj[key];
    if (v !== undefined) {
      sorted[key] = canonicalizeValue(v);
    }
  }
  return sorted;
}

export function stableCanonicalJson(value: unknown): string {
  return JSON.stringify(canonicalizeValue(value));
}

function sanitizeNodeConfig(config: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!config) return {};
  const cleaned: Record<string, unknown> = {};
  for (const key of Object.keys(config).sort()) {
    // Strip transient validation UI caches and pinned preview datasets from canonical execution hash
    if (
      key === 'validationState' ||
      key === 'validatedCodeHash' ||
      key === 'lastValidationErrors' ||
      key === 'lastValidationSummary' ||
      key === 'pinnedInput' ||
      key === 'pinnedOutput'
    ) {
      continue;
    }
    const v = config[key];
    if (v !== undefined) {
      cleaned[key] = canonicalizeValue(v);
    }
  }
  return cleaned;
}

/**
 * Builds the canonical execution payload hashed for version deduplication.
 *
 * INCLUDED:
 *   - nodes (id, type, config, server binding)
 *   - edges (source, sourceHandle, target, targetHandle)
 *   - workflow settings (rates, concurrency, timeouts, schedule, notifications, retention)
 *   - scope lists (inScope, outOfScope)
 *
 * EXCLUDED (never create new versions):
 *   - node positions (x, y)
 *   - canvas zoom/pan, selection, collapsed panels
 *   - comments or notes (scope.notes)
 *   - workflow name, description, targetLabel
 *   - volatile revision/updatedAt/skipNextScheduledAt metadata
 */
export function buildCanonicalVersionPayload(wf: WorkflowGraph): Record<string, unknown> {
  const nodes = [...wf.nodes]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((n) => ({
      id: n.id,
      type: n.data.type,
      serverId: n.data.serverId ?? null,
      config: sanitizeNodeConfig(n.data.config),
    }));

  const edges = [...wf.edges]
    .map((e) => ({
      source: e.source,
      sourceHandle: e.sourceHandle ?? 'out',
      target: e.target,
      targetHandle: e.targetHandle ?? 'in',
    }))
    .sort((a, b) => {
      const ka = `${a.source}|${a.sourceHandle}|${a.target}|${a.targetHandle}`;
      const kb = `${b.source}|${b.sourceHandle}|${b.target}|${b.targetHandle}`;
      return ka.localeCompare(kb);
    });

  const inScope = Array.from(
    new Set((wf.settings?.scopeIn ?? wf.scope.inScope ?? []).map((s) => s.trim()).filter(Boolean)),
  ).sort();
  const outOfScope = Array.from(
    new Set((wf.settings?.scopeOut ?? wf.scope.outOfScope ?? []).map((s) => s.trim()).filter(Boolean)),
  ).sort();

  const s = wf.settings;
  const settings = {
    defaultRate: s?.defaultRate ?? 50,
    concurrencyPerServer: s?.concurrencyPerServer ?? 3,
    nodeTimeoutMin: s?.nodeTimeoutMin ?? 30,
    runTimeoutMin: s?.runTimeoutMin ?? 240,
    schedule: s?.schedule ?? 'manual',
    schedulePinnedVersionId: s?.schedulePinnedVersionId ?? null,
    runRetentionMaxCount: s?.runRetentionMaxCount ?? 200,
    runRetentionMaxDays: s?.runRetentionMaxDays ?? 90,
    notifyOnNew: s?.notifyOnNew ?? true,
    notifyChannels: (s?.notifyChannels ?? []).map((c) => ({
      type: c.type,
      enabled: c.enabled,
      endpointUrl: c.endpointUrl,
    })),
    defaultServerId: s?.defaultServerId ?? null,
  };

  return {
    nodes,
    edges,
    scope: { inScope, outOfScope },
    settings,
  };
}

export function computeCanonicalVersionHash(wf: WorkflowGraph): string {
  return sha256Hex(stableCanonicalJson(buildCanonicalVersionPayload(wf)));
}

// ---- Structured diff between two workflow snapshots ----
export interface NodeFieldDiff {
  key: string;
  from: unknown;
  to: unknown;
}

export interface ModifiedNodeDiff {
  nodeId: string;
  nodeType: string;
  label: string;
  serverChanged: { from: string | null; to: string | null } | null;
  changedFields: NodeFieldDiff[];
}

export interface SettingDiff {
  key: string;
  label: string;
  from: unknown;
  to: unknown;
}

export interface WorkflowVersionDiff {
  hasFunctionalChanges: boolean;
  addedNodes: WorkflowNodeInstance[];
  removedNodes: WorkflowNodeInstance[];
  modifiedNodes: ModifiedNodeDiff[];
  addedEdges: WorkflowEdgeInstance[];
  removedEdges: WorkflowEdgeInstance[];
  scopeAddedIn: string[];
  scopeRemovedIn: string[];
  scopeAddedOut: string[];
  scopeRemovedOut: string[];
  settingsChanges: SettingDiff[];
  changedNodesCount: number;
  changedSettingsCount: number;
  summary: string;
}

const SETTING_LABELS: Record<string, string> = {
  defaultRate: 'default rate limit',
  concurrencyPerServer: 'concurrency per server',
  nodeTimeoutMin: 'node timeout',
  runTimeoutMin: 'run timeout',
  schedule: 'schedule',
  schedulePinnedVersionId: 'schedule pin',
  runRetentionMaxCount: 'run retention count',
  runRetentionMaxDays: 'run retention days',
  notifyOnNew: 'new-finding alerts',
  notifyChannels: 'notification channels',
  defaultServerId: 'default server',
};

function edgeKey(e: WorkflowEdgeInstance): string {
  return `${e.source}|${e.sourceHandle ?? 'out'}->${e.target}|${e.targetHandle ?? 'in'}`;
}

export function diffWorkflowSnapshots(
  base: WorkflowGraph | null | undefined,
  target: WorkflowGraph,
): WorkflowVersionDiff {
  if (!base) {
    return {
      hasFunctionalChanges: true,
      addedNodes: [...target.nodes],
      removedNodes: [],
      modifiedNodes: [],
      addedEdges: [...target.edges],
      removedEdges: [],
      scopeAddedIn: [...(target.settings?.scopeIn ?? target.scope.inScope ?? [])],
      scopeRemovedIn: [],
      scopeAddedOut: [...(target.settings?.scopeOut ?? target.scope.outOfScope ?? [])],
      scopeRemovedOut: [],
      settingsChanges: [],
      changedNodesCount: target.nodes.length,
      changedSettingsCount: 0,
      summary: `Initial snapshot (${target.nodes.length} ${target.nodes.length === 1 ? 'node' : 'nodes'})`,
    };
  }

  const baseNodeMap = new Map(base.nodes.map((n) => [n.id, n]));
  const targetNodeMap = new Map(target.nodes.map((n) => [n.id, n]));

  const addedNodes: WorkflowNodeInstance[] = [];
  const removedNodes: WorkflowNodeInstance[] = [];
  const modifiedNodes: ModifiedNodeDiff[] = [];

  for (const n of target.nodes) {
    const prev = baseNodeMap.get(n.id);
    if (!prev) {
      addedNodes.push(n);
      continue;
    }
    const serverChanged =
      (prev.data.serverId ?? null) !== (n.data.serverId ?? null)
        ? { from: prev.data.serverId ?? null, to: n.data.serverId ?? null }
        : null;

    const prevCfg = sanitizeNodeConfig(prev.data.config);
    const nextCfg = sanitizeNodeConfig(n.data.config);
    const allKeys = Array.from(new Set([...Object.keys(prevCfg), ...Object.keys(nextCfg)])).sort();
    const changedFields: NodeFieldDiff[] = [];

    for (const key of allKeys) {
      if (stableCanonicalJson(prevCfg[key]) !== stableCanonicalJson(nextCfg[key])) {
        changedFields.push({ key, from: prevCfg[key], to: nextCfg[key] });
      }
    }

    if (prev.data.type !== n.data.type) {
      changedFields.unshift({ key: 'type', from: prev.data.type, to: n.data.type });
    }

    if (serverChanged || changedFields.length > 0) {
      modifiedNodes.push({
        nodeId: n.id,
        nodeType: n.data.type,
        label: n.data.label,
        serverChanged,
        changedFields,
      });
    }
  }

  for (const n of base.nodes) {
    if (!targetNodeMap.has(n.id)) {
      removedNodes.push(n);
    }
  }

  const baseEdgeMap = new Map(base.edges.map((e) => [edgeKey(e), e]));
  const targetEdgeMap = new Map(target.edges.map((e) => [edgeKey(e), e]));
  const addedEdges = target.edges.filter((e) => !baseEdgeMap.has(edgeKey(e)));
  const removedEdges = base.edges.filter((e) => !targetEdgeMap.has(edgeKey(e)));

  const baseIn = new Set((base.settings?.scopeIn ?? base.scope.inScope ?? []).map((s) => s.trim()).filter(Boolean));
  const targetIn = new Set((target.settings?.scopeIn ?? target.scope.inScope ?? []).map((s) => s.trim()).filter(Boolean));
  const scopeAddedIn = Array.from(targetIn).filter((s) => !baseIn.has(s)).sort();
  const scopeRemovedIn = Array.from(baseIn).filter((s) => !targetIn.has(s)).sort();

  const baseOut = new Set((base.settings?.scopeOut ?? base.scope.outOfScope ?? []).map((s) => s.trim()).filter(Boolean));
  const targetOut = new Set((target.settings?.scopeOut ?? target.scope.outOfScope ?? []).map((s) => s.trim()).filter(Boolean));
  const scopeAddedOut = Array.from(targetOut).filter((s) => !baseOut.has(s)).sort();
  const scopeRemovedOut = Array.from(baseOut).filter((s) => !targetOut.has(s)).sort();

  const baseSettingsPayload = buildCanonicalVersionPayload(base).settings as Record<string, unknown>;
  const targetSettingsPayload = buildCanonicalVersionPayload(target).settings as Record<string, unknown>;
  const settingsChanges: SettingDiff[] = [];
  for (const key of Object.keys(SETTING_LABELS)) {
    if (stableCanonicalJson(baseSettingsPayload[key]) !== stableCanonicalJson(targetSettingsPayload[key])) {
      settingsChanges.push({
        key,
        label: SETTING_LABELS[key] ?? key,
        from: baseSettingsPayload[key],
        to: targetSettingsPayload[key],
      });
    }
  }

  const changedNodesCount = addedNodes.length + removedNodes.length + modifiedNodes.length;
  const scopeChangesCount =
    scopeAddedIn.length + scopeRemovedIn.length + scopeAddedOut.length + scopeRemovedOut.length;
  const changedSettingsCount = settingsChanges.length + (scopeChangesCount > 0 ? 1 : 0);

  const summaryParts: string[] = [];
  if (addedNodes.length > 0) {
    summaryParts.push(`+${addedNodes.length} ${addedNodes.length === 1 ? 'node' : 'nodes'}`);
  }
  if (removedNodes.length > 0) {
    summaryParts.push(`-${removedNodes.length} ${removedNodes.length === 1 ? 'node' : 'nodes'}`);
  }
  for (const mod of modifiedNodes.slice(0, 2)) {
    if (mod.changedFields.length > 0) {
      const fieldNames = mod.changedFields.slice(0, 2).map((f) => f.key).join(', ');
      summaryParts.push(`${mod.nodeType} ${fieldNames} changed`);
    } else if (mod.serverChanged) {
      summaryParts.push(`${mod.nodeType} server changed`);
    }
  }
  if (modifiedNodes.length > 2) {
    summaryParts.push(`+${modifiedNodes.length - 2} more nodes`);
  }
  if (addedEdges.length > 0 || removedEdges.length > 0) {
    const net = addedEdges.length - removedEdges.length;
    if (net > 0) summaryParts.push(`+${net} ${net === 1 ? 'edge' : 'edges'}`);
    else if (net < 0) summaryParts.push(`${net} ${Math.abs(net) === 1 ? 'edge' : 'edges'}`);
    else summaryParts.push('connections updated');
  }
  if (scopeAddedIn.length + scopeAddedOut.length > 0) {
    summaryParts.push(`scope +${scopeAddedIn.length + scopeAddedOut.length}`);
  }
  if (scopeRemovedIn.length + scopeRemovedOut.length > 0) {
    summaryParts.push(`scope -${scopeRemovedIn.length + scopeRemovedOut.length}`);
  }
  if (settingsChanges.length > 0) {
    summaryParts.push(
      settingsChanges.length === 1
        ? `${settingsChanges[0]!.label} changed`
        : `${settingsChanges.length} settings changed`,
    );
  }

  const hasFunctionalChanges =
    computeCanonicalVersionHash(base) !== computeCanonicalVersionHash(target);

  return {
    hasFunctionalChanges,
    addedNodes,
    removedNodes,
    modifiedNodes,
    addedEdges,
    removedEdges,
    scopeAddedIn,
    scopeRemovedIn,
    scopeAddedOut,
    scopeRemovedOut,
    settingsChanges,
    changedNodesCount,
    changedSettingsCount,
    summary:
      summaryParts.length > 0
        ? summaryParts.join(', ')
        : hasFunctionalChanges
          ? 'Workflow updated'
          : 'No functional changes',
  };
}

export interface DraftStatusSummary {
  hasChanges: boolean;
  headline: string;
  detail: string;
  changedNodesCount: number;
  changedSettingsCount: number;
  diff: WorkflowVersionDiff | null;
}

export function computeDraftStatusVsLatest(
  draft: WorkflowGraph,
  latestVersion: WorkflowVersionRecord | null,
): DraftStatusSummary {
  if (!latestVersion) {
    return {
      hasChanges: true,
      headline: 'Unpublished draft',
      detail: `${draft.nodes.length} ${draft.nodes.length === 1 ? 'node' : 'nodes'} · will snapshot as v1 on first run`,
      changedNodesCount: draft.nodes.length,
      changedSettingsCount: 0,
      diff: null,
    };
  }

  const draftHash = computeCanonicalVersionHash(draft);
  const latestSnapshot = latestVersion.snapshot ?? latestVersion.graph ?? null;
  const sameHash = latestVersion.hash ? draftHash === latestVersion.hash : false;

  if (sameHash) {
    return {
      hasChanges: false,
      headline: `No changes since v${latestVersion.number}`,
      detail: 'Next run will reuse this version',
      changedNodesCount: 0,
      changedSettingsCount: 0,
      diff: latestSnapshot ? diffWorkflowSnapshots(latestSnapshot, draft) : null,
    };
  }

  const diff = latestSnapshot ? diffWorkflowSnapshots(latestSnapshot, draft) : null;
  const parts: string[] = [];
  if (diff && diff.changedNodesCount > 0) {
    parts.push(`${diff.changedNodesCount} ${diff.changedNodesCount === 1 ? 'node' : 'nodes'} changed`);
  }
  if (diff && diff.changedSettingsCount > 0) {
    parts.push(`${diff.changedSettingsCount} ${diff.changedSettingsCount === 1 ? 'setting' : 'settings'} changed`);
  }
  if (diff && parts.length === 0 && (diff.addedEdges.length > 0 || diff.removedEdges.length > 0)) {
    parts.push('connections changed');
  }

  return {
    hasChanges: true,
    headline: `Changes since v${latestVersion.number}`,
    detail: parts.length > 0 ? parts.join(' · ') : diff?.summary || 'Draft modified',
    changedNodesCount: diff?.changedNodesCount ?? 0,
    changedSettingsCount: diff?.changedSettingsCount ?? 0,
    diff,
  };
}
