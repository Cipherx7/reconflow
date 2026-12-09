import { z } from 'zod';
import type { RunRecord, WorkflowRunStatus } from './types';

export const RUN_SORT_COLUMNS = [
  'status',
  'workflow',
  'start_date',
  'start_time',
  'end_time',
  'duration',
  'items',
] as const;

export type RunSortColumn = (typeof RUN_SORT_COLUMNS)[number];
export type RunSortOrder = 'asc' | 'desc';
export type NodeFilterStatus = 'any' | 'done' | 'failed';
export type DateRangePreset = 'all' | 'today' | 'yesterday' | 'last_7d' | 'last_30d' | 'custom';

export const RUN_STATUS_FILTER_VALUES = [
  'queued',
  'running',
  'done',
  'partial',
  'failed',
  'cancelled',
  'stopped',
  'paused',
] as const;

export type RunStatusFilterValue = (typeof RUN_STATUS_FILTER_VALUES)[number];

export const PAGE_SIZE_OPTIONS = [25, 50, 100] as const;

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const HH_MM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function isValidIanaTimeZone(tz: string): boolean {
  if (!tz || tz.length > 64 || !/^[A-Za-z0-9_/+.-]+$/.test(tz)) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function splitCsvParam(val: unknown): string[] {
  if (Array.isArray(val)) {
    return val
      .flatMap((v) => String(v).split(','))
      .map((s) => s.trim())
      .filter(Boolean);
  }
  if (typeof val === 'string') {
    return val
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [];
}

export const RunsQueryInputSchema = z.object({
  workflowId: z.string().trim().max(128).optional(),
  workflowIds: z.preprocess(splitCsvParam, z.array(z.string().max(128)).max(50)).default([]),
  runId: z.string().trim().max(64).optional().default(''),
  statuses: z.preprocess(splitCsvParam, z.array(z.enum(RUN_STATUS_FILTER_VALUES)).max(16)).default([]),
  nodeTypes: z.preprocess(splitCsvParam, z.array(z.string().max(64)).max(50)).default([]),
  nodeStatus: z.enum(['any', 'done', 'failed']).default('any'),
  startDateFrom: z
    .string()
    .trim()
    .refine((v) => v === '' || ISO_DATE_RE.test(v), 'Expected YYYY-MM-DD')
    .optional()
    .default(''),
  startDateTo: z
    .string()
    .trim()
    .refine((v) => v === '' || ISO_DATE_RE.test(v), 'Expected YYYY-MM-DD')
    .optional()
    .default(''),
  startTimeFrom: z
    .string()
    .trim()
    .refine((v) => v === '' || HH_MM_RE.test(v), 'Expected HH:MM')
    .optional()
    .default(''),
  startTimeTo: z
    .string()
    .trim()
    .refine((v) => v === '' || HH_MM_RE.test(v), 'Expected HH:MM')
    .optional()
    .default(''),
  endTimeFrom: z
    .string()
    .trim()
    .refine((v) => v === '' || HH_MM_RE.test(v), 'Expected HH:MM')
    .optional()
    .default(''),
  endTimeTo: z
    .string()
    .trim()
    .refine((v) => v === '' || HH_MM_RE.test(v), 'Expected HH:MM')
    .optional()
    .default(''),
  tz: z
    .string()
    .trim()
    .default('UTC')
    .transform((v) => (isValidIanaTimeZone(v) ? v : 'UTC')),
  sort: z.enum(RUN_SORT_COLUMNS).default('start_date'),
  order: z.enum(['asc', 'desc']).default('desc'),
  limit: z.coerce.number().int().min(1).max(200).default(25),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
});

export type ParsedRunsQuery = z.infer<typeof RunsQueryInputSchema>;

export interface RunsFilterState {
  workflowIds: string[];
  runId: string;
  statuses: RunStatusFilterValue[];
  nodeTypes: string[];
  nodeStatus: NodeFilterStatus;
  datePreset: DateRangePreset;
  startDateFrom: string;
  startDateTo: string;
  startTimeFrom: string;
  startTimeTo: string;
  endTimeFrom: string;
  endTimeTo: string;
  sort: RunSortColumn;
  order: RunSortOrder;
  limit: 25 | 50 | 100;
  offset: number;
}

export const DEFAULT_RUNS_FILTER_STATE: RunsFilterState = {
  workflowIds: [],
  runId: '',
  statuses: [],
  nodeTypes: [],
  nodeStatus: 'any',
  datePreset: 'all',
  startDateFrom: '',
  startDateTo: '',
  startTimeFrom: '',
  startTimeTo: '',
  endTimeFrom: '',
  endTimeTo: '',
  sort: 'start_date',
  order: 'desc',
  limit: 25,
  offset: 0,
};

export function getBrowserTimeZone(): string {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return tz && isValidIanaTimeZone(tz) ? tz : 'UTC';
  } catch {
    return 'UTC';
  }
}

export function getLocalDateParts(iso: string, tz: string): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  dateKey: string; // YYYY-MM-DD
  timeKey: string; // HH:MM:SS
  minutesOfDay: number;
} | null {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  const safeTz = isValidIanaTimeZone(tz) ? tz : 'UTC';
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: safeTz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(date);

  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? '00';
  const year = Number(get('year'));
  const month = Number(get('month'));
  const day = Number(get('day'));
  let hour = Number(get('hour'));
  if (hour === 24) hour = 0;
  const minute = Number(get('minute'));
  const second = Number(get('second'));
  const pad2 = (n: number) => String(n).padStart(2, '0');
  return {
    year,
    month,
    day,
    hour,
    minute,
    second,
    dateKey: `${String(year).padStart(4, '0')}-${pad2(month)}-${pad2(day)}`,
    timeKey: `${pad2(hour)}:${pad2(minute)}:${pad2(second)}`,
    minutesOfDay: hour * 60 + minute,
  };
}

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

/**
 * Formats an ISO timestamp as an unambiguous date such as `08 Dec 2026`.
 * Never uses locale slash formats like `8/12/2026`.
 */
export function formatUnambiguousDate(iso: string | null | undefined, tz = 'UTC'): string {
  if (!iso) return '—';
  const parts = getLocalDateParts(iso, tz);
  if (!parts) return '—';
  const monthName = SHORT_MONTHS[parts.month - 1] ?? 'Jan';
  return `${String(parts.day).padStart(2, '0')} ${monthName} ${parts.year}`;
}

/**
 * Formats an ISO timestamp as `HH:MM:SS` in the user's local timezone.
 */
export function formatLocalTime(iso: string | null | undefined, tz = 'UTC'): string {
  if (!iso) return '—';
  const parts = getLocalDateParts(iso, tz);
  if (!parts) return '—';
  return parts.timeKey;
}

/**
 * Formats tooltip text showing both local timezone and exact UTC timestamp.
 */
export function formatTimeTooltip(iso: string | null | undefined, tz = 'UTC'): string {
  if (!iso) return 'Not finished yet';
  const local = `${formatUnambiguousDate(iso, tz)} ${formatLocalTime(iso, tz)} (${tz})`;
  const utc = `${formatUnambiguousDate(iso, 'UTC')} ${formatLocalTime(iso, 'UTC')} UTC`;
  return tz === 'UTC' ? utc : `${local} · ${utc}`;
}

/**
 * Formats milliseconds cleanly: `0.04 s`, `3 m 12 s`, `2 h 14 m`.
 */
export function formatRunDuration(durationMs: number | null | undefined): string {
  if (durationMs === null || durationMs === undefined || !Number.isFinite(durationMs) || durationMs < 0) {
    return '—';
  }
  if (durationMs < 60_000) {
    return `${(durationMs / 1000).toFixed(2)} s`;
  }
  const totalSec = Math.floor(durationMs / 1000);
  if (totalSec < 3600) {
    const mins = Math.floor(totalSec / 60);
    const secs = totalSec % 60;
    return `${mins} m ${secs} s`;
  }
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  return `${hours} h ${mins} m`;
}

export function parseHhMmToMinutes(hhmm: string): number | null {
  const m = HH_MM_RE.exec(hhmm.trim());
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

/**
 * Checks if an ISO timestamp's local time-of-day (in `tz`) falls within [fromHHMM, toHHMM].
 * Supports overnight windows (e.g. 22:00 to 02:00) as well as standard same-day windows.
 */
export function matchesTimeOfDayWindow(
  iso: string | null | undefined,
  fromHHMM: string,
  toHHMM: string,
  tz: string,
): boolean {
  if (!fromHHMM && !toHHMM) return true;
  if (!iso) return false;
  const parts = getLocalDateParts(iso, tz);
  if (!parts) return false;
  const fromMin = fromHHMM ? parseHhMmToMinutes(fromHHMM) : null;
  const toMin = toHHMM ? parseHhMmToMinutes(toHHMM) : null;
  if (fromMin !== null && toMin !== null) {
    if (fromMin <= toMin) {
      return parts.minutesOfDay >= fromMin && parts.minutesOfDay <= toMin;
    }
    // Overnight range e.g. 22:00 -> 04:00
    return parts.minutesOfDay >= fromMin || parts.minutesOfDay <= toMin;
  }
  if (fromMin !== null) return parts.minutesOfDay >= fromMin;
  if (toMin !== null) return parts.minutesOfDay <= toMin;
  return true;
}

/**
 * Checks if an ISO timestamp's local YYYY-MM-DD (in `tz`) falls within [fromDate, toDate] inclusive.
 */
export function matchesLocalDateRange(
  iso: string | null | undefined,
  fromDate: string,
  toDate: string,
  tz: string,
): boolean {
  if (!fromDate && !toDate) return true;
  if (!iso) return false;
  const parts = getLocalDateParts(iso, tz);
  if (!parts) return false;
  if (fromDate && parts.dateKey < fromDate) return false;
  if (toDate && parts.dateKey > toDate) return false;
  return true;
}

/**
 * Computes conservative UTC ISO bounds for a local YYYY-MM-DD range (+- 14 hours padding)
 * so SQLite/PostgreSQL can use the `(workspace_id, started_at DESC)` index first,
 * followed by exact timezone-local filtering.
 */
export function getConservativeUtcDateBounds(
  fromDate: string,
  toDate: string,
): { utcFrom: string | null; utcTo: string | null } {
  let utcFrom: string | null = null;
  let utcTo: string | null = null;
  if (fromDate && ISO_DATE_RE.test(fromDate)) {
    const startMs = Date.parse(`${fromDate}T00:00:00.000Z`) - 14 * 60 * 60 * 1000;
    if (Number.isFinite(startMs)) utcFrom = new Date(startMs).toISOString();
  }
  if (toDate && ISO_DATE_RE.test(toDate)) {
    const endMs = Date.parse(`${toDate}T23:59:59.999Z`) + 14 * 60 * 60 * 1000;
    if (Number.isFinite(endMs)) utcTo = new Date(endMs).toISOString();
  }
  return { utcFrom, utcTo };
}

export function computeDatePresetRange(
  preset: DateRangePreset,
  tz: string,
  now = new Date(),
): { startDateFrom: string; startDateTo: string } {
  const todayParts = getLocalDateParts(now.toISOString(), tz);
  if (!todayParts || preset === 'all' || preset === 'custom') {
    return { startDateFrom: '', startDateTo: '' };
  }
  const shiftDate = (daysAgo: number): string => {
    const d = new Date(Date.UTC(todayParts.year, todayParts.month - 1, todayParts.day - daysAgo));
    const y = d.getUTCFullYear();
    const m = String(d.getUTCMonth() + 1).padStart(2, '0');
    const day = String(d.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  };
  if (preset === 'today') {
    const t = shiftDate(0);
    return { startDateFrom: t, startDateTo: t };
  }
  if (preset === 'yesterday') {
    const y = shiftDate(1);
    return { startDateFrom: y, startDateTo: y };
  }
  if (preset === 'last_7d') {
    return { startDateFrom: shiftDate(6), startDateTo: shiftDate(0) };
  }
  return { startDateFrom: shiftDate(29), startDateTo: shiftDate(0) };
}

/**
 * Maps internal RunRecord status to the display status pill (including `partial` and `cancelled`).
 */
export function resolveRunDisplayStatus(run: Pick<RunRecord, 'status' | 'nodeResults'>):
  | 'queued'
  | 'running'
  | 'done'
  | 'partial'
  | 'failed'
  | 'cancelled' {
  if (run.status === 'queued') return 'queued';
  if (run.status === 'running' || run.status === 'paused') return 'running';
  if (run.status === 'stopped') return 'cancelled';
  if (run.status === 'failed') {
    const nodes = Object.values(run.nodeResults ?? {});
    const doneNodes = nodes.filter((n) => n.status === 'done' && n.nodeType !== 'target').length;
    const failedNodes = nodes.filter((n) => n.status === 'failed').length;
    if (doneNodes > 0 && failedNodes > 0) return 'partial';
    return 'failed';
  }
  return 'done';
}

export function normalizeStatusFilterToDbStatuses(statuses: RunStatusFilterValue[]): WorkflowRunStatus[] {
  const mapped = new Set<WorkflowRunStatus>();
  for (const s of statuses) {
    if (s === 'cancelled' || s === 'stopped') mapped.add('stopped');
    else if (s === 'partial') mapped.add('failed');
    else if (s === 'queued' || s === 'running' || s === 'paused' || s === 'done' || s === 'failed') {
      mapped.add(s);
    }
  }
  return Array.from(mapped);
}

export function computeRunNodeSummary(run: RunRecord): {
  total: number;
  done: number;
  failed: number;
  skipped: number;
  running: number;
  servers: string[];
} {
  const nodes = Object.values(run.nodeResults ?? {});
  let done = 0;
  let failed = 0;
  let skipped = 0;
  let running = 0;
  const serverSet = new Set<string>();

  for (const n of nodes) {
    if (n.serverName) serverSet.add(n.serverName);
    if (n.status === 'done') done++;
    else if (n.status === 'failed') failed++;
    else if (n.status === 'skipped' || n.status === 'stopped') skipped++;
    else if (n.status === 'running' || n.status === 'installing' || n.status === 'reconnecting') running++;
  }

  return {
    total: nodes.length,
    done,
    failed,
    skipped,
    running,
    servers: Array.from(serverSet),
  };
}

export function formatRunChanges(run: Pick<RunRecord, 'diff' | 'diffCounts'>): {
  added: number;
  removed: number;
  label: string;
  tone: 'added' | 'removed' | 'neutral';
} {
  const added = run.diffCounts?.totalAdded ?? run.diff?.added?.length ?? 0;
  const removed = run.diffCounts?.totalRemoved ?? run.diff?.removed?.length ?? 0;
  if (added > 0 && removed > 0) {
    return { added, removed, label: `+${added} new · −${removed} gone`, tone: 'added' };
  }
  if (added > 0) {
    return { added, removed, label: `+${added} new`, tone: 'added' };
  }
  if (removed > 0) {
    return { added, removed, label: `−${removed} gone`, tone: 'removed' };
  }
  return { added: 0, removed: 0, label: 'no change', tone: 'neutral' };
}

export function serializeRunsFilterToSearchParams(state: RunsFilterState): URLSearchParams {
  const p = new URLSearchParams();
  if (state.workflowIds.length > 0) p.set('workflows', state.workflowIds.join(','));
  if (state.runId.trim()) p.set('runId', state.runId.trim());
  if (state.statuses.length > 0) p.set('status', state.statuses.join(','));
  if (state.nodeTypes.length > 0) p.set('nodes', state.nodeTypes.join(','));
  if (state.nodeTypes.length > 0 && state.nodeStatus !== 'any') p.set('nodeStatus', state.nodeStatus);
  if (state.datePreset !== 'all') p.set('datePreset', state.datePreset);
  if (state.startDateFrom) p.set('startDateFrom', state.startDateFrom);
  if (state.startDateTo) p.set('startDateTo', state.startDateTo);
  if (state.startTimeFrom) p.set('startTimeFrom', state.startTimeFrom);
  if (state.startTimeTo) p.set('startTimeTo', state.startTimeTo);
  if (state.endTimeFrom) p.set('endTimeFrom', state.endTimeFrom);
  if (state.endTimeTo) p.set('endTimeTo', state.endTimeTo);
  if (state.sort !== 'start_date') p.set('sort', state.sort);
  if (state.order !== 'desc') p.set('order', state.order);
  if (state.limit !== 25) p.set('limit', String(state.limit));
  if (state.offset > 0) p.set('offset', String(state.offset));
  return p;
}

export function parseRunsFilterFromSearchParams(search: string | URLSearchParams, tz = 'UTC'): RunsFilterState {
  const p = typeof search === 'string' ? new URLSearchParams(search) : search;
  const rawWorkflows = splitCsvParam(p.get('workflows') ?? p.get('workflowIds') ?? '');
  const rawStatuses = splitCsvParam(p.get('status') ?? p.get('statuses') ?? '').filter((s): s is RunStatusFilterValue =>
    (RUN_STATUS_FILTER_VALUES as readonly string[]).includes(s),
  );
  const rawNodes = splitCsvParam(p.get('nodes') ?? p.get('nodeTypes') ?? '');
  const rawNodeStatus = p.get('nodeStatus');
  const nodeStatus: NodeFilterStatus =
    rawNodeStatus === 'done' || rawNodeStatus === 'failed' ? rawNodeStatus : 'any';

  const rawPreset = p.get('datePreset');
  const datePreset: DateRangePreset =
    rawPreset === 'today' ||
    rawPreset === 'yesterday' ||
    rawPreset === 'last_7d' ||
    rawPreset === 'last_30d' ||
    rawPreset === 'custom'
      ? rawPreset
      : 'all';

  let startDateFrom = p.get('startDateFrom') ?? '';
  let startDateTo = p.get('startDateTo') ?? '';
  if (!ISO_DATE_RE.test(startDateFrom)) startDateFrom = '';
  if (!ISO_DATE_RE.test(startDateTo)) startDateTo = '';
  if (datePreset !== 'all' && datePreset !== 'custom' && !startDateFrom && !startDateTo) {
    const computed = computeDatePresetRange(datePreset, tz);
    startDateFrom = computed.startDateFrom;
    startDateTo = computed.startDateTo;
  }

  const startTimeFrom = HH_MM_RE.test(p.get('startTimeFrom') ?? '') ? (p.get('startTimeFrom') ?? '') : '';
  const startTimeTo = HH_MM_RE.test(p.get('startTimeTo') ?? '') ? (p.get('startTimeTo') ?? '') : '';
  const endTimeFrom = HH_MM_RE.test(p.get('endTimeFrom') ?? '') ? (p.get('endTimeFrom') ?? '') : '';
  const endTimeTo = HH_MM_RE.test(p.get('endTimeTo') ?? '') ? (p.get('endTimeTo') ?? '') : '';

  const rawSort = p.get('sort') ?? 'start_date';
  const sort: RunSortColumn = (RUN_SORT_COLUMNS as readonly string[]).includes(rawSort)
    ? (rawSort as RunSortColumn)
    : 'start_date';
  const order: RunSortOrder = p.get('order') === 'asc' ? 'asc' : 'desc';
  const rawLimit = Number(p.get('limit') ?? 25);
  const limit: 25 | 50 | 100 = rawLimit === 50 ? 50 : rawLimit === 100 ? 100 : 25;
  const rawOffset = Number(p.get('offset') ?? 0);
  const offset = Number.isFinite(rawOffset) && rawOffset >= 0 ? Math.floor(rawOffset) : 0;

  return {
    workflowIds: rawWorkflows,
    runId: (p.get('runId') ?? '').trim(),
    statuses: rawStatuses,
    nodeTypes: rawNodes,
    nodeStatus,
    datePreset,
    startDateFrom,
    startDateTo,
    startTimeFrom,
    startTimeTo,
    endTimeFrom,
    endTimeTo,
    sort,
    order,
    limit,
    offset,
  };
}

export function buildRunsApiQueryString(state: RunsFilterState, tz: string): string {
  const p = new URLSearchParams();
  if (state.workflowIds.length > 0) p.set('workflowIds', state.workflowIds.join(','));
  if (state.runId.trim()) p.set('runId', state.runId.trim());
  if (state.statuses.length > 0) p.set('statuses', state.statuses.join(','));
  if (state.nodeTypes.length > 0) {
    p.set('nodeTypes', state.nodeTypes.join(','));
    p.set('nodeStatus', state.nodeStatus);
  }
  if (state.startDateFrom) p.set('startDateFrom', state.startDateFrom);
  if (state.startDateTo) p.set('startDateTo', state.startDateTo);
  if (state.startTimeFrom) p.set('startTimeFrom', state.startTimeFrom);
  if (state.startTimeTo) p.set('startTimeTo', state.startTimeTo);
  if (state.endTimeFrom) p.set('endTimeFrom', state.endTimeFrom);
  if (state.endTimeTo) p.set('endTimeTo', state.endTimeTo);
  p.set('tz', isValidIanaTimeZone(tz) ? tz : 'UTC');
  p.set('sort', state.sort);
  p.set('order', state.order);
  p.set('limit', String(state.limit));
  p.set('offset', String(state.offset));
  return p.toString();
}

export function hasActiveRunsFilters(state: RunsFilterState): boolean {
  return (
    state.workflowIds.length > 0 ||
    state.runId.trim().length > 0 ||
    state.statuses.length > 0 ||
    state.nodeTypes.length > 0 ||
    state.startDateFrom.length > 0 ||
    state.startDateTo.length > 0 ||
    state.startTimeFrom.length > 0 ||
    state.startTimeTo.length > 0 ||
    state.endTimeFrom.length > 0 ||
    state.endTimeTo.length > 0
  );
}
