import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Columns3,
  Copy,
  GitBranch,
  Play,
  RefreshCw,
  Rows3,
  Terminal,
} from 'lucide-react';
import {
  buildRunsApiQueryString,
  computeRunNodeSummary,
  DEFAULT_RUNS_FILTER_STATE,
  formatLocalTime,
  formatRunChanges,
  formatRunDuration,
  formatTimeTooltip,
  formatUnambiguousDate,
  getBrowserTimeZone,
  hasActiveRunsFilters,
  PAGE_SIZE_OPTIONS,
  parseRunsFilterFromSearchParams,
  resolveRunDisplayStatus,
  serializeRunsFilterToSearchParams,
  type RunsFilterState,
  type RunSortColumn,
} from '../shared/runsQuery';
import type { NodeRunResult, RunRecord, RunsListFacets } from '../shared/types';
import { useReconStore } from '../store/useReconStore';
import { RunActionsMenu } from './RunActionsMenu';
import { RunsFilterBar } from './RunsFilterBar';

type OptionalColumnKey =
  | 'run_id'
  | 'version'
  | 'trigger'
  | 'connection'
  | 'servers'
  | 'nodes'
  | 'start_date'
  | 'start_time'
  | 'end_time'
  | 'duration'
  | 'items'
  | 'changes';

const OPTIONAL_COLUMNS: Array<{ key: OptionalColumnKey; label: string }> = [
  { key: 'run_id', label: 'Run ID' },
  { key: 'version', label: 'Version' },
  { key: 'trigger', label: 'Trigger' },
  { key: 'connection', label: 'Connection' },
  { key: 'servers', label: 'Servers' },
  { key: 'nodes', label: 'Nodes' },
  { key: 'start_date', label: 'Start date' },
  { key: 'start_time', label: 'Start time' },
  { key: 'end_time', label: 'End time' },
  { key: 'duration', label: 'Duration' },
  { key: 'items', label: 'Items' },
  { key: 'changes', label: 'Changes' },
];

const COLUMNS_STORAGE_KEY = 'reconflow:runs-columns:v1';
const DENSITY_STORAGE_KEY = 'reconflow:runs-density:v1';

function loadVisibleColumns(): Record<OptionalColumnKey, boolean> {
  const defaults: Record<OptionalColumnKey, boolean> = {
    run_id: true,
    version: true,
    trigger: true,
    connection: true,
    servers: true,
    nodes: true,
    start_date: true,
    start_time: true,
    end_time: true,
    duration: true,
    items: true,
    changes: true,
  };
  try {
    const raw = window.localStorage.getItem(COLUMNS_STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<Record<OptionalColumnKey, boolean>>;
    return { ...defaults, ...parsed };
  } catch {
    return defaults;
  }
}

function loadCompactDensity(): boolean {
  try {
    return window.localStorage.getItem(DENSITY_STORAGE_KEY) === 'compact';
  } catch {
    return false;
  }
}

function statusPillClasses(displayStatus: ReturnType<typeof resolveRunDisplayStatus>): string {
  switch (displayStatus) {
    case 'done':
      return 'border-[var(--rf-ok)]/40 bg-[var(--rf-ok)]/10 text-[var(--rf-ok)]';
    case 'running':
      return 'border-[var(--rf-accent)]/45 bg-[var(--rf-accent)]/12 text-[var(--rf-accent)]';
    case 'partial':
      return 'border-[var(--rf-warn)]/45 bg-[var(--rf-warn)]/12 text-[var(--rf-warn)]';
    case 'failed':
      return 'border-[var(--rf-err)]/45 bg-[var(--rf-err)]/10 text-[var(--rf-err)]';
    case 'queued':
    case 'cancelled':
    default:
      return 'border-[var(--rf-line)] bg-[var(--rf-bg)] text-[var(--rf-mut)]';
  }
}

function nodeStatusTextClass(status: NodeRunResult['status']): string {
  switch (status) {
    case 'done':
      return 'text-[var(--rf-ok)]';
    case 'failed':
      return 'text-[var(--rf-err)]';
    case 'running':
    case 'installing':
    case 'reconnecting':
      return 'text-[var(--rf-accent)]';
    case 'skipped':
    case 'stopped':
    default:
      return 'text-[var(--rf-mut)]';
  }
}

function triggerLabel(trigger: RunRecord['trigger'], sourceId?: string | null): string {
  let base = 'Manual';
  if (trigger === 'schedule') base = 'Schedule';
  else if (trigger === 'webhook') base = 'Webhook';
  else if (trigger === 'telegram') base = 'Telegram';
  else if (trigger === 'whatsapp') base = 'WhatsApp';
  else if (trigger === 'api') base = 'API';
  return sourceId ? `${base} (${sourceId})` : base;
}

function connectionLabel(mode: RunRecord['transportMode']): string {
  if (mode === 'agent') return 'AGENT';
  if (mode === 'ssh') return 'SSH';
  return mode.toUpperCase();
}

export function RunsView({
  workflowId,
  workflowIdFilter,
  lockedWorkflowName,
}: {
  workflowId?: string | null;
  workflowIdFilter?: string | null;
  lockedWorkflowName?: string | null;
}) {
  const lockedWorkflowId = workflowId ?? workflowIdFilter ?? null;
  const storeRuns = useReconStore((s) => s.runs);
  const activeRun = useReconStore((s) => s.activeRun);
  const workflows = useReconStore((s) => s.workflows);
  const backendAvailable = useReconStore((s) => s.backendAvailable);
  const selectRun = useReconStore((s) => s.selectRun);
  const runWorkflowById = useReconStore((s) => s.runWorkflowById);
  const rerunHistoricalRun = useReconStore((s) => s.rerunHistoricalRun);
  const fetchFilteredRuns = useReconStore((s) => s.fetchFilteredRuns);
  const openWorkflow = useReconStore((s) => s.openWorkflow);
  const setView = useReconStore((s) => s.setView);
  const setToast = useReconStore((s) => s.setToast);

  const tz = useMemo(() => getBrowserTimeZone(), []);

  // Initialize filters from URL search params; when locked to a workflow, ALWAYS override workflowIds
  const [filters, setFiltersRaw] = useState<RunsFilterState>(() => {
    const fromUrl = parseRunsFilterFromSearchParams(window.location.search, tz);
    if (lockedWorkflowId) {
      return { ...fromUrl, workflowIds: [lockedWorkflowId] };
    }
    return fromUrl;
  });

  const setFilters = useCallback(
    (updater: RunsFilterState | ((prev: RunsFilterState) => RunsFilterState)) => {
      setFiltersRaw((prev) => {
        const next = typeof updater === 'function' ? updater(prev) : updater;
        if (lockedWorkflowId) {
          return { ...next, workflowIds: [lockedWorkflowId] };
        }
        return next;
      });
    },
    [lockedWorkflowId],
  );

  // Keep lockedWorkflowId synchronized when switching between workflows in workflow-tab mode
  useEffect(() => {
    if (lockedWorkflowId) {
      setFiltersRaw((prev) => {
        if (prev.workflowIds.length === 1 && prev.workflowIds[0] === lockedWorkflowId) return prev;
        return { ...prev, workflowIds: [lockedWorkflowId], offset: 0 };
      });
    }
  }, [lockedWorkflowId]);

  const [visibleCols, setVisibleCols] = useState<Record<OptionalColumnKey, boolean>>(loadVisibleColumns);
  const [compact, setCompact] = useState<boolean>(loadCompactDensity);
  const [columnsPopoverOpen, setColumnsPopoverOpen] = useState(false);
  const columnsBtnRef = useRef<HTMLDivElement | null>(null);

  const [fetchedRuns, setFetchedRuns] = useState<RunRecord[]>(() =>
    lockedWorkflowId ? storeRuns.filter((r) => r.workflowId === lockedWorkflowId) : storeRuns,
  );
  const [total, setTotal] = useState<number>(fetchedRuns.length);
  const [facets, setFacets] = useState<RunsListFacets>(() => ({
    workflows: workflows.map((w) => ({ id: w.id, name: w.name })),
    nodeTypes: [],
  }));
  const [loading, setLoading] = useState<boolean>(backendAvailable);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());
  const [openStderrKeys, setOpenStderrKeys] = useState<Set<string>>(() => new Set());
  const [copiedRunId, setCopiedRunId] = useState<string | null>(null);
  const [rerunningId, setRerunningId] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  const targetWorkflow = lockedWorkflowId
    ? workflows.find((w) => w.id === lockedWorkflowId) ?? null
    : workflows[0] ?? null;
  const resolvedLockedWorkflowName = lockedWorkflowName ?? (lockedWorkflowId ? targetWorkflow?.name ?? lockedWorkflowId : null);

  // Persist column visibility & density
  useEffect(() => {
    try {
      window.localStorage.setItem(COLUMNS_STORAGE_KEY, JSON.stringify(visibleCols));
    } catch {
      // ignore storage quota errors
    }
  }, [visibleCols]);

  useEffect(() => {
    try {
      window.localStorage.setItem(DENSITY_STORAGE_KEY, compact ? 'compact' : 'default');
    } catch {
      // ignore
    }
  }, [compact]);

  // Close Columns popover on outside click / Escape
  useEffect(() => {
    if (!columnsPopoverOpen) return;
    const onDown = (e: MouseEvent) => {
      if (!columnsBtnRef.current?.contains(e.target as Node)) setColumnsPopoverOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setColumnsPopoverOpen(false);
    };
    document.addEventListener('mousedown', onDown, true);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown, true);
      window.removeEventListener('keydown', onKey);
    };
  }, [columnsPopoverOpen]);

  // Sync filters -> URL query string (only in global Runs page; workflow tab stays locked)
  useEffect(() => {
    if (lockedWorkflowId) return;
    const params = serializeRunsFilterToSearchParams(filters);
    const qs = params.toString();
    const nextUrl = `${window.location.pathname}${qs ? `?${qs}` : ''}${window.location.hash}`;
    const currentUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    if (nextUrl !== currentUrl) {
      window.history.replaceState(window.history.state, '', nextUrl);
    }
  }, [filters, lockedWorkflowId]);

  const effectiveFilters = useMemo<RunsFilterState>(
    () => (lockedWorkflowId ? { ...filters, workflowIds: [lockedWorkflowId] } : filters),
    [filters, lockedWorkflowId],
  );

  const queryKey = useMemo(() => buildRunsApiQueryString(effectiveFilters, tz), [effectiveFilters, tz]);

  const loadRuns = useCallback(
    async (silent = false) => {
      if (!backendAvailable) {
        const base = lockedWorkflowId ? storeRuns.filter((r) => r.workflowId === lockedWorkflowId) : storeRuns;
        setFetchedRuns(base);
        setTotal(base.length);
        setLoading(false);
        setErrorMsg(null);
        return;
      }
      if (!silent) setLoading(true);
      setErrorMsg(null);
      try {
        const res = await fetchFilteredRuns(queryKey);
        const safeRuns = lockedWorkflowId
          ? res.runs.filter((r) => r.workflowId === lockedWorkflowId)
          : res.runs;
        setFetchedRuns(safeRuns);
        setTotal(res.total);
        setFacets(res.facets);
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Failed to load runs');
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [backendAvailable, fetchFilteredRuns, queryKey, storeRuns, lockedWorkflowId],
  );

  useEffect(() => {
    void loadRuns(false);
  }, [loadRuns]);

  // Silently refresh when the store receives a new run or a run finishes
  const latestStoreRunSignature = useMemo(() => {
    const head = storeRuns[0];
    return `${storeRuns.length}:${head?.id ?? ''}:${head?.status ?? ''}:${activeRun?.id ?? ''}:${activeRun?.status ?? ''}`;
  }, [storeRuns, activeRun?.id, activeRun?.status]);

  const prevSigRef = useRef(latestStoreRunSignature);
  useEffect(() => {
    if (prevSigRef.current !== latestStoreRunSignature) {
      prevSigRef.current = latestStoreRunSignature;
      void loadRuns(true);
    }
  }, [latestStoreRunSignature, loadRuns]);

  // Merge live updates from Zustand store into displayed rows in place (never collapses expanded rows!)
  const displayedRuns = useMemo(() => {
    const liveMap = new Map<string, RunRecord>();
    for (const r of storeRuns) liveMap.set(r.id, r);
    if (activeRun) liveMap.set(activeRun.id, activeRun);
    return fetchedRuns.map((row) => {
      const live = liveMap.get(row.id);
      if (!live) return row;
      // Only overwrite if live copy is newer/active so we preserve full detail & live node progress
      if (row.status === 'running' || row.status === 'queued' || live.status !== row.status) {
        return live;
      }
      return row;
    });
  }, [fetchedRuns, storeRuns, activeRun]);

  // Tick live duration every second ONLY while at least one visible run is running/queued
  const hasRunningVisible = useMemo(
    () => displayedRuns.some((r) => r.status === 'running' || r.status === 'queued'),
    [displayedRuns],
  );
  useEffect(() => {
    if (!hasRunningVisible) return;
    setNowMs(Date.now());
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, [hasRunningVisible]);

  const toggleExpand = (runId: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(runId)) next.delete(runId);
      else next.add(runId);
      return next;
    });
  };

  const toggleStderr = (key: string) => {
    setOpenStderrKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const handleSort = (col: RunSortColumn) => {
    setFilters((prev) => {
      if (prev.sort === col) {
        return { ...prev, order: prev.order === 'desc' ? 'asc' : 'desc', offset: 0 };
      }
      return { ...prev, sort: col, order: col === 'workflow' || col === 'status' ? 'asc' : 'desc', offset: 0 };
    });
  };

  const handleClearAll = () => {
    setFilters({
      ...DEFAULT_RUNS_FILTER_STATE,
      workflowIds: lockedWorkflowId ? [lockedWorkflowId] : [],
    });
  };

  const handleCopyRunId = async (runId: string) => {
    try {
      await navigator.clipboard.writeText(runId);
      setCopiedRunId(runId);
      setTimeout(() => setCopiedRunId((curr) => (curr === runId ? null : curr)), 1500);
    } catch {
      setToast({ kind: 'info', message: `Run ID: ${runId}` });
    }
  };

  const handleInspect = (run: RunRecord) => {
    selectRun(run.id);
    void openWorkflow(run.workflowId, 'graph');
  };

  const handleRerun = async (run: RunRecord) => {
    setRerunningId(run.id);
    try {
      const created = await rerunHistoricalRun(run);
      if (created) {
        void loadRuns(true);
      }
    } finally {
      setRerunningId(null);
    }
  };

  const visibleColCount =
    (lockedWorkflowId ? 3 : 4) + // expander + status + (workflow if global) + actions
    OPTIONAL_COLUMNS.filter((c) => visibleCols[c.key]).length;

  const filtersActive = hasActiveRunsFilters(
    lockedWorkflowId ? { ...effectiveFilters, workflowIds: [] } : effectiveFilters,
  );

  const pageStart = total === 0 ? 0 : filters.offset + 1;
  const pageEnd = Math.min(total, filters.offset + displayedRuns.length);
  const hasPrev = filters.offset > 0;
  const hasNext = filters.offset + filters.limit < total;

  const rowPadY = compact ? 'py-1.5' : 'py-2.5';

  const renderSortIcon = (col: RunSortColumn) => {
    if (filters.sort !== col) {
      return <ArrowUpDown className="w-3 h-3 opacity-45 shrink-0" aria-hidden="true" />;
    }
    return filters.order === 'asc' ? (
      <ArrowUp className="w-3 h-3 text-[var(--rf-accent)] shrink-0" aria-hidden="true" />
    ) : (
      <ArrowDown className="w-3 h-3 text-[var(--rf-accent)] shrink-0" aria-hidden="true" />
    );
  };

  const ariaSort = (col: RunSortColumn): 'ascending' | 'descending' | 'none' => {
    if (filters.sort !== col) return 'none';
    return filters.order === 'asc' ? 'ascending' : 'descending';
  };

  return (
    <div
      data-testid="runs-view"
      className="flex-1 min-h-0 min-w-0 overflow-y-auto overflow-x-hidden bg-[var(--rf-bg)] p-4 sm:p-6"
    >
      <div className="max-w-[1600px] mx-auto space-y-3.5 min-w-0">
        {/* Header Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="text-[18px] font-semibold text-[var(--rf-fg)]">
                {resolvedLockedWorkflowName ? `Runs — ${resolvedLockedWorkflowName}` : 'Execution history'}
              </h1>
              {lockedWorkflowId && (
                <button
                  type="button"
                  data-testid="runs-view-all-link"
                  onClick={() => setView('runs')}
                  className="text-[12px] font-medium text-[var(--rf-accent)] hover:underline"
                >
                  View all runs &rarr;
                </button>
              )}
            </div>
            <p className="mt-0.5 text-[12.5px] text-[var(--rf-mut)]">
              {resolvedLockedWorkflowName
                ? 'Filtered to this workflow. Every run snapshots the workflow graph, scope rules, and per-node timings.'
                : 'Every workflow run with version provenance, per-node timings, failure reasons, and item diffs.'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {/* Compact density toggle */}
            <button
              type="button"
              onClick={() => setCompact((c) => !c)}
              aria-pressed={compact}
              title={compact ? 'Switch to default row density' : 'Switch to compact row density'}
              data-testid="runs-density-toggle"
              className={`h-8 px-2.5 rounded-md border text-[12px] inline-flex items-center gap-1.5 transition-colors ${
                compact
                  ? 'border-[var(--rf-accent)] bg-[var(--rf-accent)]/10 text-[var(--rf-fg)]'
                  : 'border-[var(--rf-line)] bg-[var(--rf-panel)] text-[var(--rf-mut)] hover:text-[var(--rf-fg)]'
              }`}
            >
              <Rows3 className="w-3.5 h-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">Compact</span>
            </button>

            {/* Columns visibility popover */}
            <div ref={columnsBtnRef} className="relative">
              <button
                type="button"
                aria-expanded={columnsPopoverOpen}
                data-testid="runs-columns-btn"
                onClick={() => setColumnsPopoverOpen((o) => !o)}
                className="h-8 px-2.5 rounded-md border border-[var(--rf-line)] bg-[var(--rf-panel)] text-[12px] text-[var(--rf-mut)] hover:text-[var(--rf-fg)] inline-flex items-center gap-1.5"
              >
                <Columns3 className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Columns</span>
              </button>

              {columnsPopoverOpen && (
                <div
                  data-testid="runs-columns-popover"
                  className="absolute right-0 mt-1.5 z-50 w-52 rounded-md border border-[var(--rf-line)] bg-[var(--rf-panel)] shadow-2xl p-2 space-y-1"
                >
                  <div className="px-2 py-1 text-[10.5px] font-mono uppercase tracking-wider text-[var(--rf-mut)]">
                    Toggle columns
                  </div>
                  {OPTIONAL_COLUMNS.map((col) => {
                    const checked = visibleCols[col.key];
                    return (
                      <button
                        key={col.key}
                        type="button"
                        data-testid={`runs-col-toggle-${col.key}`}
                        onClick={() =>
                          setVisibleCols((prev) => ({
                            ...prev,
                            [col.key]: !prev[col.key],
                          }))
                        }
                        className="w-full px-2 py-1 rounded text-left text-[12px] text-[var(--rf-fg)] hover:bg-[var(--rf-bg)] flex items-center justify-between gap-2"
                      >
                        <span>{col.label}</span>
                        {checked && <Check className="w-3.5 h-3.5 text-[var(--rf-accent)]" />}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {targetWorkflow && (
              <button
                type="button"
                data-testid="runs-header-run-btn"
                onClick={() => void runWorkflowById(targetWorkflow.id)}
                className="h-8 px-3 rounded-md bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[12.5px] font-medium hover:brightness-105 inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <Play className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Run {targetWorkflow.name}</span>
              </button>
            )}
          </div>
        </div>

        {/* Filter Bar */}
        <RunsFilterBar
          filters={effectiveFilters}
          facets={facets}
          tz={tz}
          total={total}
          loading={loading}
          lockedWorkflowName={resolvedLockedWorkflowName}
          onChange={setFilters}
          onClearAll={handleClearAll}
        />

        {/* Error State */}
        {errorMsg && (
          <div
            role="alert"
            data-testid="runs-error-state"
            className="rounded-lg border border-[var(--rf-err)]/45 bg-[var(--rf-err)]/10 px-4 py-3 flex items-center justify-between gap-3"
          >
            <div className="flex items-center gap-2 text-[12.5px] text-[var(--rf-fg)]">
              <AlertTriangle className="w-4 h-4 text-[var(--rf-err)] shrink-0" aria-hidden="true" />
              <span>Could not load execution history: {errorMsg}</span>
            </div>
            <button
              type="button"
              onClick={() => void loadRuns(false)}
              className="px-3 py-1 rounded border border-[var(--rf-line)] bg-[var(--rf-panel)] text-[12px] text-[var(--rf-fg)] hover:border-[var(--rf-accent)] inline-flex items-center gap-1.5 shrink-0"
            >
              <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
              Retry
            </button>
          </div>
        )}

        {/* Runs Table Card */}
        <div className="rounded-lg border border-[var(--rf-line)] bg-[var(--rf-panel)] overflow-hidden min-w-0">
          {loading && displayedRuns.length === 0 ? (
            <div data-testid="runs-loading-skeleton" className="p-4 space-y-2.5">
              {Array.from({ length: 6 }).map((_, idx) => (
                <div
                  key={idx}
                  className="h-10 rounded bg-[var(--rf-bg)] border border-[var(--rf-line)]/60 animate-pulse"
                />
              ))}
            </div>
          ) : !loading && displayedRuns.length === 0 ? (
            <div data-testid="runs-empty-state" className="p-10 text-center space-y-2.5">
              {filtersActive ? (
                <>
                  <div className="text-[14px] font-medium text-[var(--rf-fg)]">
                    No runs match these filters
                  </div>
                  <p className="text-[12.5px] text-[var(--rf-mut)]">
                    Try adjusting or clearing your workflow, status, node, date, or time filters.
                  </p>
                  <div className="pt-1">
                    <button
                      type="button"
                      data-testid="runs-empty-clear-filters"
                      onClick={handleClearAll}
                      className="px-3.5 py-1.5 rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[12.5px] text-[var(--rf-fg)] hover:border-[var(--rf-accent)]"
                    >
                      Clear filters
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <div className="text-[14px] font-medium text-[var(--rf-fg)]">
                    No workflow runs recorded yet
                  </div>
                  <p className="text-[12.5px] text-[var(--rf-mut)]">
                    Run a workflow to record per-node execution history, timings, and asset diffs.
                  </p>
                </>
              )}
            </div>
          ) : (
            <div
              data-testid="runs-table-scroll"
              className="w-full max-w-full overflow-x-auto overflow-y-auto max-h-[calc(100vh-290px)]"
            >
              <table
                data-testid="runs-table"
                className="w-full text-left border-collapse text-[12px] min-w-[980px]"
              >
                <thead className="sticky top-0 z-20 bg-[var(--rf-bg)] border-b border-[var(--rf-line)] text-[10.5px] font-mono uppercase tracking-wider text-[var(--rf-mut)]">
                  <tr>
                    {/* 1. Expander */}
                    <th scope="col" className="w-9 px-2 py-2.5 sticky left-0 z-30 bg-[var(--rf-bg)]">
                      <span className="sr-only">Expand</span>
                    </th>

                    {/* 2. Status (sortable) */}
                    <th scope="col" aria-sort={ariaSort('status')} className="px-2.5 py-2.5 whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => handleSort('status')}
                        data-testid="sort-status"
                        className="inline-flex items-center gap-1 hover:text-[var(--rf-fg)] uppercase"
                      >
                        <span>Status</span>
                        {renderSortIcon('status')}
                      </button>
                    </th>

                    {/* 3. Workflow (sortable — hidden when locked to a single workflow) */}
                    {!lockedWorkflowId && (
                      <th scope="col" aria-sort={ariaSort('workflow')} className="px-2.5 py-2.5 min-w-[180px]">
                        <button
                          type="button"
                          onClick={() => handleSort('workflow')}
                          data-testid="sort-workflow"
                          className="inline-flex items-center gap-1 hover:text-[var(--rf-fg)] uppercase"
                        >
                          <span>Workflow</span>
                          {renderSortIcon('workflow')}
                        </button>
                      </th>
                    )}

                    {/* 4. Run ID */}
                    {visibleCols.run_id && (
                      <th scope="col" className="px-2.5 py-2.5 whitespace-nowrap">
                        Run ID
                      </th>
                    )}

                    {/* 5. Version */}
                    {visibleCols.version && (
                      <th scope="col" className="px-2.5 py-2.5 whitespace-nowrap">
                        Version
                      </th>
                    )}

                    {/* 6. Trigger */}
                    {visibleCols.trigger && (
                      <th scope="col" className="px-2.5 py-2.5 whitespace-nowrap">
                        Trigger
                      </th>
                    )}

                    {/* 7. Connection */}
                    {visibleCols.connection && (
                      <th scope="col" className="px-2.5 py-2.5 whitespace-nowrap">
                        Connection
                      </th>
                    )}

                    {/* 8. Servers */}
                    {visibleCols.servers && (
                      <th scope="col" className="px-2.5 py-2.5 whitespace-nowrap">
                        Servers
                      </th>
                    )}

                    {/* 9. Nodes */}
                    {visibleCols.nodes && (
                      <th scope="col" className="px-2.5 py-2.5 whitespace-nowrap">
                        Nodes
                      </th>
                    )}

                    {/* 10. Start date (sortable) */}
                    {visibleCols.start_date && (
                      <th scope="col" aria-sort={ariaSort('start_date')} className="px-2.5 py-2.5 whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => handleSort('start_date')}
                          data-testid="sort-start-date"
                          className="inline-flex items-center gap-1 hover:text-[var(--rf-fg)] uppercase"
                        >
                          <span>Start date</span>
                          {renderSortIcon('start_date')}
                        </button>
                      </th>
                    )}

                    {/* 11. Start time (sortable) */}
                    {visibleCols.start_time && (
                      <th scope="col" aria-sort={ariaSort('start_time')} className="px-2.5 py-2.5 whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => handleSort('start_time')}
                          data-testid="sort-start-time"
                          className="inline-flex items-center gap-1 hover:text-[var(--rf-fg)] uppercase"
                        >
                          <span>Start time</span>
                          {renderSortIcon('start_time')}
                        </button>
                      </th>
                    )}

                    {/* 12. End time (sortable) */}
                    {visibleCols.end_time && (
                      <th scope="col" aria-sort={ariaSort('end_time')} className="px-2.5 py-2.5 whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => handleSort('end_time')}
                          data-testid="sort-end-time"
                          className="inline-flex items-center gap-1 hover:text-[var(--rf-fg)] uppercase"
                        >
                          <span>End time</span>
                          {renderSortIcon('end_time')}
                        </button>
                      </th>
                    )}

                    {/* 13. Duration (sortable) */}
                    {visibleCols.duration && (
                      <th
                        scope="col"
                        aria-sort={ariaSort('duration')}
                        className="px-2.5 py-2.5 whitespace-nowrap text-right"
                      >
                        <button
                          type="button"
                          onClick={() => handleSort('duration')}
                          data-testid="sort-duration"
                          className="inline-flex items-center gap-1 hover:text-[var(--rf-fg)] uppercase"
                        >
                          <span>Duration</span>
                          {renderSortIcon('duration')}
                        </button>
                      </th>
                    )}

                    {/* 14. Items (sortable) */}
                    {visibleCols.items && (
                      <th
                        scope="col"
                        aria-sort={ariaSort('items')}
                        className="px-2.5 py-2.5 whitespace-nowrap text-right"
                      >
                        <button
                          type="button"
                          onClick={() => handleSort('items')}
                          data-testid="sort-items"
                          className="inline-flex items-center gap-1 hover:text-[var(--rf-fg)] uppercase"
                        >
                          <span>Items</span>
                          {renderSortIcon('items')}
                        </button>
                      </th>
                    )}

                    {/* 15. Changes */}
                    {visibleCols.changes && (
                      <th scope="col" className="px-2.5 py-2.5 whitespace-nowrap">
                        Changes
                      </th>
                    )}

                    {/* 16. Actions */}
                    <th scope="col" className="w-11 px-2 py-2.5 text-right">
                      <span className="sr-only">Actions</span>
                    </th>
                  </tr>
                </thead>

                <tbody className="divide-y divide-[var(--rf-line)]/70">
                  {displayedRuns.map((run) => {
                    const expanded = expandedIds.has(run.id);
                    const displayStatus = resolveRunDisplayStatus(run);
                    const nodeSummary = computeRunNodeSummary(run);
                    const changes = formatRunChanges(run);
                    const isActive = run.status === 'running' || run.status === 'queued';
                    const liveDurationMs = isActive
                      ? Math.max(0, nowMs - Date.parse(run.startedAt))
                      : run.durationMs;
                    const runFailureReason = run.failureReason ?? run.failedReason ?? null;
                    const nodeResults = Object.values(run.nodeResults ?? {});
                    const okPct = nodeSummary.total > 0 ? Math.round((nodeSummary.done / nodeSummary.total) * 100) : 0;
                    const failPct =
                      nodeSummary.total > 0 ? Math.round((nodeSummary.failed / nodeSummary.total) * 100) : 0;

                    return (
                      <Fragment key={run.id}>
                        <tr
                          data-testid={`run-row-${run.id}`}
                          onClick={() => toggleExpand(run.id)}
                          className={`cursor-pointer transition-colors hover:bg-[var(--rf-bg)]/70 ${
                            expanded ? 'bg-[var(--rf-bg)]/55' : ''
                          }`}
                        >
                          {/* 1. Expander */}
                          <td className={`px-2 ${rowPadY} sticky left-0 z-10 bg-inherit align-middle`}>
                            <button
                              type="button"
                              aria-expanded={expanded}
                              aria-label={expanded ? `Collapse run ${run.id}` : `Expand run ${run.id}`}
                              data-testid={`run-expand-btn-${run.id}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                toggleExpand(run.id);
                              }}
                              className="w-6 h-6 inline-flex items-center justify-center rounded text-[var(--rf-mut)] hover:text-[var(--rf-fg)] focus-visible:outline-2 focus-visible:outline-[var(--rf-accent)]"
                            >
                              {expanded ? (
                                <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
                              ) : (
                                <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
                              )}
                            </button>
                          </td>

                          {/* 2. Status */}
                          <td className={`px-2.5 ${rowPadY} whitespace-nowrap align-middle`}>
                            <span
                              data-testid={`run-status-${run.id}`}
                              className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded border font-mono text-[10.5px] uppercase tracking-wider ${statusPillClasses(displayStatus)}`}
                            >
                              {displayStatus === 'running' && (
                                <span
                                  className="w-1.5 h-1.5 rounded-full bg-[var(--rf-accent)] animate-pulse"
                                  aria-hidden="true"
                                />
                              )}
                              <span>{displayStatus}</span>
                              {displayStatus === 'running' && typeof run.progress === 'number' && (
                                <span className="tabular-nums">{Math.round(run.progress)}%</span>
                              )}
                            </span>
                          </td>

                          {/* 3. Workflow (+ failure reason line underneath when failed — hidden when locked to single workflow) */}
                          {!lockedWorkflowId && (
                            <td className={`px-2.5 ${rowPadY} align-middle max-w-[280px]`}>
                              <div className="font-medium text-[var(--rf-fg)] truncate">{run.workflowName}</div>
                              {(displayStatus === 'failed' || displayStatus === 'partial') && runFailureReason && (
                                <div
                                  data-testid={`run-failure-reason-${run.id}`}
                                  title={runFailureReason}
                                  className="mt-0.5 text-[11px] text-[var(--rf-err)] truncate"
                                >
                                  {runFailureReason}
                                </div>
                              )}
                            </td>
                          )}

                          {/* 4. Run ID + copy */}
                          {visibleCols.run_id && (
                            <td className={`px-2.5 ${rowPadY} whitespace-nowrap align-middle`}>
                              <div className="inline-flex items-center gap-1 font-mono text-[11.5px] text-[var(--rf-fg)]">
                                <span>{run.id}</span>
                                <button
                                  type="button"
                                  aria-label={`Copy run ID ${run.id}`}
                                  title="Copy run ID"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    void handleCopyRunId(run.id);
                                  }}
                                  className="p-0.5 rounded text-[var(--rf-mut)] hover:text-[var(--rf-fg)]"
                                >
                                  {copiedRunId === run.id ? (
                                    <Check className="w-3 h-3 text-[var(--rf-ok)]" />
                                  ) : (
                                    <Copy className="w-3 h-3" />
                                  )}
                                </button>
                              </div>
                            </td>
                          )}

                          {/* 5. Version */}
                          {visibleCols.version && (
                            <td className={`px-2.5 ${rowPadY} whitespace-nowrap align-middle`}>
                              {typeof run.versionNumber === 'number' ? (
                                <button
                                  type="button"
                                  data-testid={`run-version-badge-${run.id}`}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    void openWorkflow(run.workflowId, 'versions');
                                  }}
                                  title={`Ran on version v${run.versionNumber} — open Versions`}
                                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] font-mono text-[10.5px] text-[var(--rf-mut)] hover:text-[var(--rf-fg)] hover:border-[var(--rf-accent)]"
                                >
                                  <GitBranch className="w-2.5 h-2.5 text-[var(--rf-accent)]" aria-hidden="true" />
                                  <span>Ran on v{run.versionNumber}</span>
                                </button>
                              ) : (
                                <span className="font-mono text-[11px] text-[var(--rf-mut)]">—</span>
                              )}
                            </td>
                          )}

                          {/* 6. Trigger */}
                          {visibleCols.trigger && (
                            <td className={`px-2.5 ${rowPadY} whitespace-nowrap align-middle text-[var(--rf-mut)]`}>
                              {triggerLabel(run.trigger, run.triggerSourceId)}
                            </td>
                          )}

                          {/* 7. Connection */}
                          {visibleCols.connection && (
                            <td className={`px-2.5 ${rowPadY} whitespace-nowrap align-middle`}>
                              <span className="font-mono text-[11px] uppercase text-[var(--rf-mut)]">
                                {connectionLabel(run.transportMode)}
                              </span>
                            </td>
                          )}

                          {/* 8. Servers */}
                          {visibleCols.servers && (
                            <td className={`px-2.5 ${rowPadY} whitespace-nowrap align-middle`}>
                              {nodeSummary.servers.length === 0 ? (
                                <span className="font-mono text-[11px] text-[var(--rf-mut)]">—</span>
                              ) : nodeSummary.servers.length === 1 ? (
                                <span className="font-mono text-[11.5px] text-[var(--rf-fg)]">
                                  {nodeSummary.servers[0]}
                                </span>
                              ) : (
                                <span
                                  title={nodeSummary.servers.join(', ')}
                                  className="font-mono text-[11.5px] text-[var(--rf-fg)] underline decoration-dotted decoration-[var(--rf-mut)]"
                                >
                                  {nodeSummary.servers[0]} +{nodeSummary.servers.length - 1}
                                </span>
                              )}
                            </td>
                          )}

                          {/* 9. Nodes */}
                          {visibleCols.nodes && (
                            <td className={`px-2.5 ${rowPadY} whitespace-nowrap align-middle`}>
                              <div className="space-y-1 min-w-[112px]">
                                <div className="font-mono text-[11px] text-[var(--rf-fg)] tabular-nums">
                                  <span>{nodeSummary.total} nodes</span>
                                  {nodeSummary.failed > 0 && (
                                    <span className="text-[var(--rf-err)]"> · {nodeSummary.failed} failed</span>
                                  )}
                                  {nodeSummary.failed === 0 && nodeSummary.skipped > 0 && (
                                    <span className="text-[var(--rf-mut)]"> · {nodeSummary.skipped} skipped</span>
                                  )}
                                </div>
                                <div
                                  className="h-1 w-24 rounded-full bg-[var(--rf-line)] overflow-hidden flex"
                                  aria-hidden="true"
                                >
                                  {okPct > 0 && (
                                    <div className="h-full bg-[var(--rf-ok)]" style={{ width: `${okPct}%` }} />
                                  )}
                                  {failPct > 0 && (
                                    <div className="h-full bg-[var(--rf-err)]" style={{ width: `${failPct}%` }} />
                                  )}
                                </div>
                              </div>
                            </td>
                          )}

                          {/* 10. Start date */}
                          {visibleCols.start_date && (
                            <td
                              data-testid={`run-start-date-${run.id}`}
                              title={formatTimeTooltip(run.startedAt, tz)}
                              className={`px-2.5 ${rowPadY} whitespace-nowrap align-middle font-mono text-[11.5px] text-[var(--rf-fg)] tabular-nums`}
                            >
                              {formatUnambiguousDate(run.startedAt, tz)}
                            </td>
                          )}

                          {/* 11. Start time */}
                          {visibleCols.start_time && (
                            <td
                              title={formatTimeTooltip(run.startedAt, tz)}
                              className={`px-2.5 ${rowPadY} whitespace-nowrap align-middle font-mono text-[11.5px] text-[var(--rf-mut)] tabular-nums`}
                            >
                              {formatLocalTime(run.startedAt, tz)}
                            </td>
                          )}

                          {/* 12. End time */}
                          {visibleCols.end_time && (
                            <td
                              title={formatTimeTooltip(run.finishedAt, tz)}
                              className={`px-2.5 ${rowPadY} whitespace-nowrap align-middle font-mono text-[11.5px] text-[var(--rf-mut)] tabular-nums`}
                            >
                              {isActive ? '—' : formatLocalTime(run.finishedAt, tz)}
                            </td>
                          )}

                          {/* 13. Duration */}
                          {visibleCols.duration && (
                            <td
                              className={`px-2.5 ${rowPadY} whitespace-nowrap align-middle text-right font-mono text-[11.5px] text-[var(--rf-fg)] tabular-nums`}
                            >
                              {formatRunDuration(liveDurationMs)}
                            </td>
                          )}

                          {/* 14. Items */}
                          {visibleCols.items && (
                            <td
                              className={`px-2.5 ${rowPadY} whitespace-nowrap align-middle text-right font-mono text-[11.5px] text-[var(--rf-fg)] tabular-nums`}
                            >
                              {(run.mergedItems?.length ?? 0).toLocaleString()}
                            </td>
                          )}

                          {/* 15. Changes */}
                          {visibleCols.changes && (
                            <td className={`px-2.5 ${rowPadY} whitespace-nowrap align-middle font-mono text-[11px]`}>
                              <span
                                className={
                                  changes.tone === 'added'
                                    ? 'text-[var(--rf-ok)]'
                                    : changes.tone === 'removed'
                                      ? 'text-[var(--rf-warn)]'
                                      : 'text-[var(--rf-mut)]'
                                }
                              >
                                {changes.label}
                              </span>
                            </td>
                          )}

                          {/* 16. Actions (three-dot menu ONLY) */}
                          <td className={`px-2 ${rowPadY} whitespace-nowrap align-middle text-right`}>
                            <RunActionsMenu
                              run={run}
                              onInspect={handleInspect}
                              onRerun={(r) => void handleRerun(r)}
                              rerunning={rerunningId === run.id}
                            />
                          </td>
                        </tr>

                        {/* Expanded In-Place Per-Node Breakdown */}
                        {expanded && (
                          <tr data-testid={`run-expanded-${run.id}`} className="bg-[var(--rf-bg)]/85">
                            <td colSpan={visibleColCount} className="p-0 border-t border-[var(--rf-line)]">
                              <div className="px-4 py-3 space-y-2.5">
                                {runFailureReason && (
                                  <div
                                    data-testid={`run-expanded-reason-${run.id}`}
                                    className="rounded-md border border-[var(--rf-err)]/40 bg-[var(--rf-err)]/10 px-3 py-2 flex items-start gap-2 text-[12px]"
                                  >
                                    <AlertTriangle
                                      className="w-4 h-4 text-[var(--rf-err)] shrink-0 mt-0.5"
                                      aria-hidden="true"
                                    />
                                    <div className="min-w-0">
                                      <span className="font-semibold text-[var(--rf-err)]">Run failed: </span>
                                      <span className="text-[var(--rf-fg)]">{runFailureReason}</span>
                                    </div>
                                  </div>
                                )}

                                <div className="overflow-x-auto rounded border border-[var(--rf-line)] bg-[var(--rf-panel)]">
                                  <table className="w-full text-left border-collapse font-mono text-[11.5px]">
                                    <thead className="bg-[var(--rf-bg)] text-[10px] uppercase tracking-wider text-[var(--rf-mut)] border-b border-[var(--rf-line)]">
                                      <tr>
                                        <th className="px-3 py-2">Node</th>
                                        <th className="px-3 py-2">Server</th>
                                        <th className="px-3 py-2">Status</th>
                                        <th className="px-3 py-2 text-right">Items</th>
                                        <th className="px-3 py-2 text-right">Duration</th>
                                        <th className="px-3 py-2">Command (redacted)</th>
                                      </tr>
                                    </thead>
                                    <tbody className="divide-y divide-[var(--rf-line)]/50">
                                      {nodeResults.map((nr) => {
                                        const stderrLines =
                                          nr.stderrTail && nr.stderrTail.length > 0
                                            ? nr.stderrTail
                                            : (nr.logs ?? [])
                                                .filter((l) => l.level === 'stderr' || l.level === 'err')
                                                .map((l) => l.message)
                                                .slice(-20);
                                        const stderrKey = `${run.id}:${nr.nodeId}`;
                                        const stderrOpen = openStderrKeys.has(stderrKey);

                                        return (
                                          <Fragment key={nr.nodeId}>
                                            <tr>
                                              <td className="px-3 py-1.5 text-[var(--rf-fg)] whitespace-nowrap">
                                                {nr.nodeLabel}
                                              </td>
                                              <td className="px-3 py-1.5 text-[var(--rf-mut)] whitespace-nowrap">
                                                {nr.serverName ?? 'local'}
                                              </td>
                                              <td
                                                className={`px-3 py-1.5 uppercase whitespace-nowrap ${nodeStatusTextClass(nr.status)}`}
                                              >
                                                {nr.status}
                                              </td>
                                              <td className="px-3 py-1.5 text-right text-[var(--rf-fg)] tabular-nums">
                                                {nr.itemCount}
                                              </td>
                                              <td className="px-3 py-1.5 text-right text-[var(--rf-mut)] tabular-nums whitespace-nowrap">
                                                {formatRunDuration(nr.durationMs)}
                                              </td>
                                              <td className="px-3 py-1.5 text-[var(--rf-mut)] truncate max-w-[440px]">
                                                {nr.commandPreview ?? '—'}
                                              </td>
                                            </tr>
                                            {(nr.status === 'failed' || (nr.status === 'skipped' && nr.error)) && (
                                              <tr className="bg-[var(--rf-err)]/[0.04]">
                                                <td colSpan={6} className="px-3 py-2 font-sans text-[11.5px]">
                                                  <div className="flex flex-wrap items-start justify-between gap-2">
                                                    <div className="space-y-0.5 min-w-0">
                                                      <div data-testid={`node-reason-${run.id}-${nr.nodeId}`}>
                                                        <span className="font-mono text-[10.5px] uppercase text-[var(--rf-err)] mr-1.5">
                                                          Reason:
                                                        </span>
                                                        <span className="text-[var(--rf-fg)]">
                                                          {nr.error || 'Node exited with an error.'}
                                                        </span>
                                                      </div>
                                                      {nr.fixHint && (
                                                        <div className="text-[11px] text-[var(--rf-mut)]">
                                                          Fix hint: {nr.fixHint}
                                                        </div>
                                                      )}
                                                    </div>
                                                    {stderrLines.length > 0 && (
                                                      <button
                                                        type="button"
                                                        data-testid={`node-stderr-toggle-${run.id}-${nr.nodeId}`}
                                                        onClick={() => toggleStderr(stderrKey)}
                                                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] font-mono text-[10.5px] text-[var(--rf-mut)] hover:text-[var(--rf-fg)] hover:border-[var(--rf-accent)] shrink-0"
                                                      >
                                                        <Terminal className="w-3 h-3" aria-hidden="true" />
                                                        <span>
                                                          {stderrOpen
                                                            ? 'Hide stderr'
                                                            : `View stderr (${stderrLines.length})`}
                                                        </span>
                                                      </button>
                                                    )}
                                                  </div>
                                                  {stderrOpen && stderrLines.length > 0 && (
                                                    <pre
                                                      data-testid={`node-stderr-content-${run.id}-${nr.nodeId}`}
                                                      className="mt-2 p-2.5 rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] font-mono text-[11px] text-[var(--rf-err)] overflow-x-auto max-h-48 whitespace-pre-wrap"
                                                    >
                                                      {stderrLines.join('\n')}
                                                    </pre>
                                                  )}
                                                </td>
                                              </tr>
                                            )}
                                          </Fragment>
                                        );
                                      })}
                                    </tbody>
                                  </table>
                                </div>
                              </div>
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {/* Server-Side Pagination Footer */}
          {total > 0 && (
            <div
              data-testid="runs-pagination"
              className="px-4 py-2.5 border-t border-[var(--rf-line)] bg-[var(--rf-bg)]/60 flex flex-wrap items-center justify-between gap-3 text-[12px]"
            >
              <div className="font-mono text-[11.5px] text-[var(--rf-mut)] tabular-nums">
                Showing {pageStart.toLocaleString()}–{pageEnd.toLocaleString()} of {total.toLocaleString()} runs
              </div>

              <div className="flex items-center gap-3">
                <label className="inline-flex items-center gap-1.5 text-[11.5px] text-[var(--rf-mut)]">
                  <span>Rows per page</span>
                  <select
                    aria-label="Rows per page"
                    data-testid="runs-page-size"
                    value={filters.limit}
                    onChange={(e) => {
                      const nextLim = Number(e.target.value);
                      setFilters((prev) => ({
                        ...prev,
                        limit: nextLim === 50 ? 50 : nextLim === 100 ? 100 : 25,
                        offset: 0,
                      }));
                    }}
                    className="h-7 px-1.5 rounded border border-[var(--rf-line)] bg-[var(--rf-panel)] font-mono text-[11.5px] text-[var(--rf-fg)]"
                  >
                    {PAGE_SIZE_OPTIONS.map((sz) => (
                      <option key={sz} value={sz}>
                        {sz}
                      </option>
                    ))}
                  </select>
                </label>

                <div className="inline-flex items-center gap-1">
                  <button
                    type="button"
                    disabled={!hasPrev}
                    data-testid="runs-page-prev"
                    onClick={() =>
                      setFilters((prev) => ({ ...prev, offset: Math.max(0, prev.offset - prev.limit) }))
                    }
                    className="h-7 px-2 rounded border border-[var(--rf-line)] bg-[var(--rf-panel)] text-[var(--rf-fg)] hover:border-[var(--rf-accent)] disabled:opacity-40 inline-flex items-center gap-1"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Prev</span>
                  </button>
                  <button
                    type="button"
                    disabled={!hasNext}
                    data-testid="runs-page-next"
                    onClick={() => setFilters((prev) => ({ ...prev, offset: prev.offset + prev.limit }))}
                    className="h-7 px-2 rounded border border-[var(--rf-line)] bg-[var(--rf-panel)] text-[var(--rf-fg)] hover:border-[var(--rf-accent)] disabled:opacity-40 inline-flex items-center gap-1"
                  >
                    <span>Next</span>
                    <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
