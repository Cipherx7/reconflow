import type {
  DiffCounts,
  DiffSummary,
  NodeRunResult,
  ReconItem,
  RunCounts,
  RunRecord,
  WorkflowDisplayStatus,
  WorkflowGraph,
} from './types';

/**
 * Configurable per-node-type effort weights for weighted run progress.
 * Tune these as real fleet timing data accumulates.
 */
export const NODE_PROGRESS_WEIGHTS: Record<string, number> = {
  target: 1,
  scope_guard: 1,
  subfinder: 14,
  amass: 22,
  dnsrecon: 10,
  theharvester: 12,
  gau: 18,
  httpx: 14,
  nuclei: 26,
  javascript: 4,
  filter: 2,
  merge: 2,
  sort_limit: 2,
  export: 2,
  webhook: 2,
  save_workspace: 2,
};

export function getNodeWeight(nodeType: string): number {
  return NODE_PROGRESS_WEIGHTS[nodeType] ?? 5;
}

export interface IntraNodeProgressSignal {
  ratio: number; // 0..1
  note: string;
}

/**
 * Parses real intra-node progress signals emitted by recon tools.
 * Returns null if the line contains no genuine progress signal (never fakes numbers).
 */
export function parseToolProgressSignal(nodeType: string, line: string): IntraNodeProgressSignal | null {
  const trimmed = line.trim();
  if (!trimmed) return null;

  // 1. nuclei -stats-json (e.g. {"requests":140,"total":500,"percent":28,"rps":45})
  if (nodeType === 'nuclei' && trimmed.startsWith('{')) {
    try {
      const obj = JSON.parse(trimmed) as {
        requests?: number | string;
        total?: number | string;
        percent?: number | string;
        rps?: number | string;
      };
      const req = Number(obj.requests);
      const tot = Number(obj.total);
      if (Number.isFinite(req) && Number.isFinite(tot) && tot > 0) {
        const ratio = Math.max(0, Math.min(1, req / tot));
        const rpsStr = Number.isFinite(Number(obj.rps)) ? ` · ${Number(obj.rps)} req/s` : '';
        return { ratio, note: `${req}/${tot} requests${rpsStr}` };
      }
      const pct = Number(obj.percent);
      if (Number.isFinite(pct) && pct >= 0 && pct <= 100) {
        return { ratio: pct / 100, note: `${Math.round(pct)}% templates` };
      }
    } catch {
      return null;
    }
  }

  // 2. amass stats / progress output (e.g. "[amass] stage 2/4" or "Average DNS queries... 45%")
  if (nodeType === 'amass') {
    const fracMatch = trimmed.match(/(\d+)\s*\/\s*(\d+)\s*(?:sources|stages|queries|names)/i);
    if (fracMatch) {
      const done = Number(fracMatch[1]);
      const total = Number(fracMatch[2]);
      if (total > 0) {
        return { ratio: Math.max(0, Math.min(1, done / total)), note: `${done}/${total}` };
      }
    }
    const pctMatch = trimmed.match(/(\d{1,3})%/);
    if (pctMatch) {
      const pct = Math.min(100, Number(pctMatch[1]));
      return { ratio: pct / 100, note: `${pct}%` };
    }
  }

  // 3. subfinder / gau provider/source completion (e.g. "[provider 2/4]" or "(2/4 providers queried)")
  if (nodeType === 'subfinder' || nodeType === 'gau') {
    const provMatch = trimmed.match(
      /(?:(?:provider|source)s?\s+(\d+)\s*\/\s*(\d+)|(\d+)\s*\/\s*(\d+)\s*(?:provider|source)s?)/i,
    );
    if (provMatch) {
      const done = Number(provMatch[1] ?? provMatch[3]);
      const total = Number(provMatch[2] ?? provMatch[4]);
      if (total > 0) {
        return { ratio: Math.max(0, Math.min(1, done / total)), note: `${done}/${total} providers` };
      }
    }
  }

  return null;
}

export interface WeightedProgressResult {
  progress: number; // 0..100 integer
  nodesDone: number;
  nodesTotal: number;
  currentNodeLabel: string | null;
  hasIndeterminateActiveNode: boolean;
}

export function computeWeightedRunProgress(nodeResults: Record<string, NodeRunResult>): WeightedProgressResult {
  const entries = Object.values(nodeResults).filter((nr) => nr.status !== 'skipped');
  if (entries.length === 0) {
    return { progress: 0, nodesDone: 0, nodesTotal: 0, currentNodeLabel: null, hasIndeterminateActiveNode: false };
  }

  let totalWeight = 0;
  let completedWeight = 0;
  let nodesDone = 0;
  let currentNodeLabel: string | null = null;
  let hasIndeterminateActiveNode = false;

  for (const nr of entries) {
    const w = getNodeWeight(nr.nodeType);
    totalWeight += w;

    if (nr.status === 'done') {
      completedWeight += w;
      nodesDone += 1;
    } else if (nr.status === 'running' || nr.status === 'installing' || nr.status === 'reconnecting') {
      if (!currentNodeLabel) currentNodeLabel = nr.nodeLabel;
      if (typeof nr.progress === 'number' && Number.isFinite(nr.progress)) {
        completedWeight += w * Math.max(0, Math.min(0.99, nr.progress));
      } else {
        hasIndeterminateActiveNode = true;
      }
    }
  }

  const progress = totalWeight > 0 ? Math.min(100, Math.round((completedWeight / totalWeight) * 100)) : 0;
  return {
    progress,
    nodesDone,
    nodesTotal: entries.length,
    currentNodeLabel,
    hasIndeterminateActiveNode,
  };
}

export interface ProgressSample {
  tsMs: number;
  progress: number; // 0..100
}

/**
 * Computes ETA in seconds using a moving average of recent progress throughput.
 * Returns null (hidden in UI) until there is enough genuine progress data.
 */
export function computeMovingAverageEta(samples: ProgressSample[], currentProgress: number): number | null {
  if (currentProgress >= 100) return 0;
  if (samples.length < 3 || currentProgress < 5) return null;

  const recent = samples.slice(-6);
  const first = recent[0]!;
  const last = recent[recent.length - 1]!;
  const dtSec = (last.tsMs - first.tsMs) / 1000;
  const dProg = last.progress - first.progress;

  // Require meaningful elapsed span and forward progress so we never fabricate an ETA
  if (dtSec < 1.5 || dProg <= 1) return null;

  const ratePerSec = dProg / dtSec;
  if (ratePerSec <= 0) return null;

  const remaining = Math.max(0, 100 - currentProgress);
  return Math.max(1, Math.round(remaining / ratePerSec));
}

export function computeItemCounts(items: ReconItem[]): RunCounts {
  let subdomains = 0;
  let urls = 0;
  let findings = 0;
  let emails = 0;
  for (const item of items) {
    if (item.kind === 'subdomain' || item.kind === 'host' || item.kind === 'domain') subdomains++;
    else if (item.kind === 'url') urls++;
    else if (item.kind === 'finding') findings++;
    else if (item.kind === 'email') emails++;
  }
  return { subdomains, urls, findings, emails };
}

export function computeDiffCounts(diff: DiffSummary | null | undefined): DiffCounts | null {
  if (!diff) return null;
  const addedCounts = computeItemCounts(diff.added);
  return {
    ...addedCounts,
    totalAdded: diff.added.length,
    totalRemoved: diff.removed.length,
  };
}

/**
 * Derives the Workspace Dashboard display status for a workflow from its latest run,
 * schedule, and authorization state.
 */
export function deriveWorkflowStatus(
  workflow: Pick<WorkflowGraph, 'scope' | 'settings' | 'scheduleCron'>,
  latestRun: Pick<RunRecord, 'status'> | null,
): WorkflowDisplayStatus {
  const schedule = workflow.settings?.schedule ?? workflow.scheduleCron ?? 'manual';
  const hasSchedule = Boolean(schedule && schedule !== 'manual');
  const authorized = Boolean(workflow.settings?.authorizedAckAt || workflow.scope.authorized);

  if (latestRun) {
    if (latestRun.status === 'running' || latestRun.status === 'queued' || latestRun.status === 'paused') {
      return 'running';
    }
    if (latestRun.status === 'failed') {
      return 'failed';
    }
    if (latestRun.status === 'done') {
      return hasSchedule ? 'scheduled' : 'completed';
    }
  }

  if (hasSchedule && !authorized) {
    return 'needs-attention';
  }
  if (hasSchedule) {
    return 'scheduled';
  }
  return 'idle';
}

export function formatDurationCompact(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || ms < 0) return '—';
  const totalSec = Math.floor(ms / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${String(s).padStart(2, '0')}s`;
  return `${s}s`;
}

export function formatEtaCompact(etaSec: number | null | undefined): string | null {
  if (etaSec === null || etaSec === undefined || !Number.isFinite(etaSec) || etaSec <= 0) return null;
  const h = Math.floor(etaSec / 3600);
  const m = Math.floor((etaSec % 3600) / 60);
  const s = etaSec % 60;
  if (h > 0) return `~${h}h ${m}m left`;
  if (m > 0) return `~${m}m ${s}s left`;
  return `~${s}s left`;
}
