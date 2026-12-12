import { useEffect, useMemo, useRef, useState } from 'react';
import { Calendar, Check, ChevronDown, Clock, Filter, Search, X } from 'lucide-react';
import {
  computeDatePresetRange,
  DEFAULT_RUNS_FILTER_STATE,
  hasActiveRunsFilters,
  type DateRangePreset,
  type NodeFilterStatus,
  type RunsFilterState,
  type RunStatusFilterValue,
} from '../shared/runsQuery';
import type { RunsListFacets } from '../shared/types';

interface RunsFilterBarProps {
  filters: RunsFilterState;
  facets: RunsListFacets;
  tz: string;
  total: number;
  loading: boolean;
  lockedWorkflowName?: string | null;
  onChange: (next: RunsFilterState) => void;
  onClearAll: () => void;
}

const STATUS_OPTIONS: Array<{ value: RunStatusFilterValue; label: string; dotClass: string }> = [
  { value: 'running', label: 'Running', dotClass: 'bg-[var(--rf-accent)]' },
  { value: 'queued', label: 'Queued', dotClass: 'bg-[var(--rf-mut)]' },
  { value: 'done', label: 'Done', dotClass: 'bg-[var(--rf-ok)]' },
  { value: 'partial', label: 'Partial', dotClass: 'bg-[var(--rf-warn)]' },
  { value: 'failed', label: 'Failed', dotClass: 'bg-[var(--rf-err)]' },
  { value: 'cancelled', label: 'Cancelled', dotClass: 'bg-[var(--rf-mut)]' },
];

const DATE_PRESETS: Array<{ value: DateRangePreset; label: string }> = [
  { value: 'all', label: 'Any date' },
  { value: 'today', label: 'Today' },
  { value: 'yesterday', label: 'Yesterday' },
  { value: 'last_7d', label: 'Last 7 days' },
  { value: 'last_30d', label: 'Last 30 days' },
  { value: 'custom', label: 'Custom range' },
];

type PopoverId = 'workflow' | 'status' | 'node' | 'date' | 'start_time' | 'end_time' | null;

export function RunsFilterBar({
  filters,
  facets,
  tz,
  total,
  loading,
  lockedWorkflowName,
  onChange,
  onClearAll,
}: RunsFilterBarProps) {
  const [openPopover, setOpenPopover] = useState<PopoverId>(null);
  const [runIdDraft, setRunIdDraft] = useState(filters.runId);
  const [workflowSearch, setWorkflowSearch] = useState('');
  const [nodeSearch, setNodeSearch] = useState('');
  const barRef = useRef<HTMLDivElement | null>(null);

  // Sync external URL / Clear-all changes into local debounced input
  useEffect(() => {
    setRunIdDraft(filters.runId);
  }, [filters.runId]);

  // Debounced Run ID search
  useEffect(() => {
    if (runIdDraft.trim() === filters.runId) return;
    const t = setTimeout(() => {
      onChange({ ...filters, runId: runIdDraft.trim(), offset: 0 });
    }, 220);
    return () => clearTimeout(t);
  }, [runIdDraft, filters, onChange]);

  // Close popover on outside click or Escape
  useEffect(() => {
    if (!openPopover) return;
    const onPointerDown = (e: MouseEvent) => {
      if (!barRef.current?.contains(e.target as Node)) {
        setOpenPopover(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenPopover(null);
    };
    document.addEventListener('mousedown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [openPopover]);

  const filteredWorkflows = useMemo(() => {
    const q = workflowSearch.trim().toLowerCase();
    if (!q) return facets.workflows;
    return facets.workflows.filter((w) => w.name.toLowerCase().includes(q));
  }, [facets.workflows, workflowSearch]);

  const filteredNodes = useMemo(() => {
    const q = nodeSearch.trim().toLowerCase();
    if (!q) return facets.nodeTypes;
    return facets.nodeTypes.filter(
      (n) => n.type.toLowerCase().includes(q) || n.label.toLowerCase().includes(q),
    );
  }, [facets.nodeTypes, nodeSearch]);

  const active = hasActiveRunsFilters(filters);

  const toggleWorkflow = (id: string) => {
    const exists = filters.workflowIds.includes(id);
    const nextIds = exists ? filters.workflowIds.filter((x) => x !== id) : [...filters.workflowIds, id];
    onChange({ ...filters, workflowIds: nextIds, offset: 0 });
  };

  const toggleStatus = (st: RunStatusFilterValue) => {
    const exists = filters.statuses.includes(st);
    const next = exists ? filters.statuses.filter((x) => x !== st) : [...filters.statuses, st];
    onChange({ ...filters, statuses: next, offset: 0 });
  };

  const toggleNode = (nodeType: string) => {
    const exists = filters.nodeTypes.includes(nodeType);
    const next = exists ? filters.nodeTypes.filter((x) => x !== nodeType) : [...filters.nodeTypes, nodeType];
    onChange({
      ...filters,
      nodeTypes: next,
      nodeStatus: next.length === 0 ? 'any' : filters.nodeStatus,
      offset: 0,
    });
  };

  const applyDatePreset = (preset: DateRangePreset) => {
    if (preset === 'all') {
      onChange({ ...filters, datePreset: 'all', startDateFrom: '', startDateTo: '', offset: 0 });
      setOpenPopover(null);
      return;
    }
    if (preset === 'custom') {
      onChange({ ...filters, datePreset: 'custom', offset: 0 });
      return;
    }
    const range = computeDatePresetRange(preset, tz);
    onChange({
      ...filters,
      datePreset: preset,
      startDateFrom: range.startDateFrom,
      startDateTo: range.startDateTo,
      offset: 0,
    });
    setOpenPopover(null);
  };

  const wfNameById = useMemo(
    () => new Map(facets.workflows.map((w) => [w.id, w.name])),
    [facets.workflows],
  );

  const chips: Array<{ key: string; label: string; onRemove: () => void }> = [];
  if (!lockedWorkflowName) {
    for (const wfId of filters.workflowIds) {
      chips.push({
        key: `wf:${wfId}`,
        label: `Workflow: ${wfNameById.get(wfId) ?? wfId}`,
        onRemove: () => toggleWorkflow(wfId),
      });
    }
  }
  if (filters.runId) {
    chips.push({
      key: 'runId',
      label: `Run ID: ${filters.runId}`,
      onRemove: () => {
        setRunIdDraft('');
        onChange({ ...filters, runId: '', offset: 0 });
      },
    });
  }
  for (const st of filters.statuses) {
    chips.push({
      key: `st:${st}`,
      label: `Status: ${st}`,
      onRemove: () => toggleStatus(st),
    });
  }
  if (filters.nodeTypes.length > 0) {
    const suffix = filters.nodeStatus === 'any' ? '' : ` (${filters.nodeStatus})`;
    chips.push({
      key: 'nodes',
      label: `Node: ${filters.nodeTypes.join(', ')}${suffix}`,
      onRemove: () => onChange({ ...filters, nodeTypes: [], nodeStatus: 'any', offset: 0 }),
    });
  }
  if (filters.startDateFrom || filters.startDateTo) {
    const label =
      filters.startDateFrom && filters.startDateTo && filters.startDateFrom === filters.startDateTo
        ? `Date: ${filters.startDateFrom}`
        : `Date: ${filters.startDateFrom || '…'} → ${filters.startDateTo || '…'}`;
    chips.push({
      key: 'date',
      label,
      onRemove: () => onChange({ ...filters, datePreset: 'all', startDateFrom: '', startDateTo: '', offset: 0 }),
    });
  }
  if (filters.startTimeFrom || filters.startTimeTo) {
    chips.push({
      key: 'start_time',
      label: `Start time: ${filters.startTimeFrom || '00:00'}–${filters.startTimeTo || '23:59'}`,
      onRemove: () => onChange({ ...filters, startTimeFrom: '', startTimeTo: '', offset: 0 }),
    });
  }
  if (filters.endTimeFrom || filters.endTimeTo) {
    chips.push({
      key: 'end_time',
      label: `End time: ${filters.endTimeFrom || '00:00'}–${filters.endTimeTo || '23:59'}`,
      onRemove: () => onChange({ ...filters, endTimeFrom: '', endTimeTo: '', offset: 0 }),
    });
  }

  return (
    <div
      ref={barRef}
      data-testid="runs-filter-bar"
      className="rounded-lg border border-[var(--rf-line)] bg-[var(--rf-panel)] p-3 space-y-2.5"
    >
      <div className="flex flex-wrap items-center gap-2">
        {/* 1. Run ID search */}
        <div className="relative min-w-[165px] flex-1 sm:flex-none sm:w-[190px]">
          <Search
            className="w-3.5 h-3.5 text-[var(--rf-mut)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
            aria-hidden="true"
          />
          <input
            type="text"
            value={runIdDraft}
            onChange={(e) => setRunIdDraft(e.target.value)}
            placeholder="Search run ID..."
            aria-label="Filter by run ID"
            data-testid="filter-run-id"
            className="w-full h-8 pl-8 pr-7 rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] font-mono text-[12px] text-[var(--rf-fg)] placeholder:text-[var(--rf-mut)] focus:outline-none focus:border-[var(--rf-accent)]"
          />
          {runIdDraft && (
            <button
              type="button"
              aria-label="Clear run ID filter"
              onClick={() => {
                setRunIdDraft('');
                onChange({ ...filters, runId: '', offset: 0 });
              }}
              className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--rf-mut)] hover:text-[var(--rf-fg)]"
            >
              <X className="w-3 h-3" />
            </button>
          )}
        </div>

        {/* 2. Workflow multi-select (or read-only locked chip when inside a workflow's Runs tab) */}
        {lockedWorkflowName ? (
          <div
            data-testid="runs-locked-workflow-chip"
            className="h-8 px-2.5 rounded-md border border-[var(--rf-accent)]/40 bg-[var(--rf-accent)]/10 text-[12px] text-[var(--rf-fg)] inline-flex items-center gap-1.5"
            title={`Locked to workflow "${lockedWorkflowName}"`}
          >
            <span className="text-[var(--rf-mut)]">Workflow:</span>
            <span className="font-medium truncate max-w-[180px]">{lockedWorkflowName}</span>
          </div>
        ) : (
        <div className="relative">
          <button
            type="button"
            aria-expanded={openPopover === 'workflow'}
            data-testid="filter-workflow-btn"
            onClick={() => setOpenPopover((p) => (p === 'workflow' ? null : 'workflow'))}
            className={`h-8 px-2.5 rounded-md border text-[12px] inline-flex items-center gap-1.5 transition-colors ${
              filters.workflowIds.length > 0
                ? 'border-[var(--rf-accent)] bg-[var(--rf-accent)]/10 text-[var(--rf-fg)]'
                : 'border-[var(--rf-line)] bg-[var(--rf-bg)] text-[var(--rf-mut)] hover:text-[var(--rf-fg)]'
            }`}
          >
            <span>Workflow</span>
            {filters.workflowIds.length > 0 && (
              <span className="font-mono text-[11px] text-[var(--rf-accent)]">({filters.workflowIds.length})</span>
            )}
            <ChevronDown className="w-3.5 h-3.5 opacity-70" aria-hidden="true" />
          </button>

          {openPopover === 'workflow' && (
            <div
              data-testid="filter-workflow-popover"
              className="absolute left-0 mt-1.5 z-50 w-64 rounded-md border border-[var(--rf-line)] bg-[var(--rf-panel)] shadow-2xl p-2 space-y-2"
            >
              <input
                type="text"
                value={workflowSearch}
                onChange={(e) => setWorkflowSearch(e.target.value)}
                placeholder="Search workflows..."
                aria-label="Search workflows"
                className="w-full h-7 px-2 rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[12px] text-[var(--rf-fg)]"
              />
              <div className="max-h-52 overflow-y-auto space-y-0.5">
                {filteredWorkflows.length === 0 ? (
                  <div className="px-2 py-2 text-[11.5px] text-[var(--rf-mut)]">No workflows found</div>
                ) : (
                  filteredWorkflows.map((wf) => {
                    const checked = filters.workflowIds.includes(wf.id);
                    return (
                      <button
                        key={wf.id}
                        type="button"
                        onClick={() => toggleWorkflow(wf.id)}
                        className="w-full px-2 py-1.5 rounded text-left text-[12px] text-[var(--rf-fg)] hover:bg-[var(--rf-bg)] flex items-center justify-between gap-2"
                      >
                        <span className="truncate">{wf.name}</span>
                        {checked && <Check className="w-3.5 h-3.5 text-[var(--rf-accent)] shrink-0" />}
                      </button>
                    );
                  })
                )}
              </div>
            </div>
          )}
        </div>
        )}

        {/* 3. Status multi-select */}
        <div className="relative">
          <button
            type="button"
            aria-expanded={openPopover === 'status'}
            data-testid="filter-status-btn"
            onClick={() => setOpenPopover((p) => (p === 'status' ? null : 'status'))}
            className={`h-8 px-2.5 rounded-md border text-[12px] inline-flex items-center gap-1.5 transition-colors ${
              filters.statuses.length > 0
                ? 'border-[var(--rf-accent)] bg-[var(--rf-accent)]/10 text-[var(--rf-fg)]'
                : 'border-[var(--rf-line)] bg-[var(--rf-bg)] text-[var(--rf-mut)] hover:text-[var(--rf-fg)]'
            }`}
          >
            <span>Status</span>
            {filters.statuses.length > 0 && (
              <span className="font-mono text-[11px] text-[var(--rf-accent)]">({filters.statuses.length})</span>
            )}
            <ChevronDown className="w-3.5 h-3.5 opacity-70" aria-hidden="true" />
          </button>

          {openPopover === 'status' && (
            <div
              data-testid="filter-status-popover"
              className="absolute left-0 mt-1.5 z-50 w-48 rounded-md border border-[var(--rf-line)] bg-[var(--rf-panel)] shadow-2xl p-1.5 space-y-0.5"
            >
              {STATUS_OPTIONS.map((opt) => {
                const checked = filters.statuses.includes(opt.value);
                return (
                  <button
                    key={opt.value}
                    type="button"
                    data-testid={`filter-status-opt-${opt.value}`}
                    onClick={() => toggleStatus(opt.value)}
                    className="w-full px-2 py-1.5 rounded text-left text-[12px] text-[var(--rf-fg)] hover:bg-[var(--rf-bg)] flex items-center justify-between gap-2"
                  >
                    <span className="flex items-center gap-2">
                      <span className={`w-2 h-2 rounded-full ${opt.dotClass}`} aria-hidden="true" />
                      <span>{opt.label}</span>
                    </span>
                    {checked && <Check className="w-3.5 h-3.5 text-[var(--rf-accent)] shrink-0" />}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* 4. Included node + secondary node status selector */}
        <div className="relative">
          <button
            type="button"
            aria-expanded={openPopover === 'node'}
            data-testid="filter-node-btn"
            onClick={() => setOpenPopover((p) => (p === 'node' ? null : 'node'))}
            className={`h-8 px-2.5 rounded-md border text-[12px] inline-flex items-center gap-1.5 transition-colors ${
              filters.nodeTypes.length > 0
                ? 'border-[var(--rf-accent)] bg-[var(--rf-accent)]/10 text-[var(--rf-fg)]'
                : 'border-[var(--rf-line)] bg-[var(--rf-bg)] text-[var(--rf-mut)] hover:text-[var(--rf-fg)]'
            }`}
          >
            <Filter className="w-3 h-3 opacity-75" aria-hidden="true" />
            <span>Included node</span>
            {filters.nodeTypes.length > 0 && (
              <span className="font-mono text-[11px] text-[var(--rf-accent)]">
                ({filters.nodeTypes.length}
                {filters.nodeStatus !== 'any' ? `·${filters.nodeStatus}` : ''})
              </span>
            )}
            <ChevronDown className="w-3.5 h-3.5 opacity-70" aria-hidden="true" />
          </button>

          {openPopover === 'node' && (
            <div
              data-testid="filter-node-popover"
              className="absolute left-0 mt-1.5 z-50 w-72 rounded-md border border-[var(--rf-line)] bg-[var(--rf-panel)] shadow-2xl p-2.5 space-y-2.5"
            >
              <input
                type="text"
                value={nodeSearch}
                onChange={(e) => setNodeSearch(e.target.value)}
                placeholder="Search nodes (subfinder, nuclei...)"
                aria-label="Search included nodes"
                className="w-full h-7 px-2 rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] font-mono text-[11.5px] text-[var(--rf-fg)]"
              />
              <div className="max-h-44 overflow-y-auto space-y-0.5">
                {filteredNodes.length === 0 ? (
                  <div className="px-2 py-2 text-[11.5px] text-[var(--rf-mut)]">No recorded node types yet</div>
                ) : (
                  filteredNodes.map((n) => {
                    const checked = filters.nodeTypes.includes(n.type);
                    return (
                      <button
                        key={n.type}
                        type="button"
                        data-testid={`filter-node-opt-${n.type}`}
                        onClick={() => toggleNode(n.type)}
                        className="w-full px-2 py-1.5 rounded text-left text-[12px] text-[var(--rf-fg)] hover:bg-[var(--rf-bg)] flex items-center justify-between gap-2"
                      >
                        <span className="font-mono truncate">{n.label}</span>
                        {checked && <Check className="w-3.5 h-3.5 text-[var(--rf-accent)] shrink-0" />}
                      </button>
                    );
                  })
                )}
              </div>
              <div className="pt-2 border-t border-[var(--rf-line)] space-y-1.5">
                <div className="text-[11px] text-[var(--rf-mut)]">and that node&apos;s status is</div>
                <div className="grid grid-cols-3 gap-1">
                  {(['any', 'done', 'failed'] as NodeFilterStatus[]).map((st) => (
                    <button
                      key={st}
                      type="button"
                      data-testid={`filter-node-status-${st}`}
                      disabled={filters.nodeTypes.length === 0}
                      onClick={() => onChange({ ...filters, nodeStatus: st, offset: 0 })}
                      className={`px-2 py-1 rounded border font-mono text-[11px] capitalize disabled:opacity-40 ${
                        filters.nodeStatus === st
                          ? 'border-[var(--rf-accent)] bg-[var(--rf-accent)]/15 text-[var(--rf-fg)]'
                          : 'border-[var(--rf-line)] bg-[var(--rf-bg)] text-[var(--rf-mut)] hover:text-[var(--rf-fg)]'
                      }`}
                    >
                      {st}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* 5. Start date presets + custom range */}
        <div className="relative">
          <button
            type="button"
            aria-expanded={openPopover === 'date'}
            data-testid="filter-date-btn"
            onClick={() => setOpenPopover((p) => (p === 'date' ? null : 'date'))}
            className={`h-8 px-2.5 rounded-md border text-[12px] inline-flex items-center gap-1.5 transition-colors ${
              filters.startDateFrom || filters.startDateTo
                ? 'border-[var(--rf-accent)] bg-[var(--rf-accent)]/10 text-[var(--rf-fg)]'
                : 'border-[var(--rf-line)] bg-[var(--rf-bg)] text-[var(--rf-mut)] hover:text-[var(--rf-fg)]'
            }`}
          >
            <Calendar className="w-3.5 h-3.5 opacity-75" aria-hidden="true" />
            <span>Start date</span>
            <ChevronDown className="w-3.5 h-3.5 opacity-70" aria-hidden="true" />
          </button>

          {openPopover === 'date' && (
            <div
              data-testid="filter-date-popover"
              className="absolute left-0 mt-1.5 z-50 w-64 rounded-md border border-[var(--rf-line)] bg-[var(--rf-panel)] shadow-2xl p-2.5 space-y-2"
            >
              <div className="grid grid-cols-2 gap-1">
                {DATE_PRESETS.map((preset) => (
                  <button
                    key={preset.value}
                    type="button"
                    data-testid={`filter-date-preset-${preset.value}`}
                    onClick={() => applyDatePreset(preset.value)}
                    className={`px-2 py-1 rounded border text-[11.5px] text-left ${
                      filters.datePreset === preset.value
                        ? 'border-[var(--rf-accent)] bg-[var(--rf-accent)]/15 text-[var(--rf-fg)]'
                        : 'border-[var(--rf-line)] bg-[var(--rf-bg)] text-[var(--rf-mut)] hover:text-[var(--rf-fg)]'
                    }`}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
              <div className="pt-2 border-t border-[var(--rf-line)] grid grid-cols-2 gap-2">
                <label className="text-[10.5px] text-[var(--rf-mut)]">
                  From
                  <input
                    type="date"
                    value={filters.startDateFrom}
                    onChange={(e) =>
                      onChange({
                        ...filters,
                        datePreset: 'custom',
                        startDateFrom: e.target.value,
                        offset: 0,
                      })
                    }
                    className="mt-1 w-full h-7 px-1.5 rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] font-mono text-[11px] text-[var(--rf-fg)]"
                  />
                </label>
                <label className="text-[10.5px] text-[var(--rf-mut)]">
                  To
                  <input
                    type="date"
                    value={filters.startDateTo}
                    onChange={(e) =>
                      onChange({
                        ...filters,
                        datePreset: 'custom',
                        startDateTo: e.target.value,
                        offset: 0,
                      })
                    }
                    className="mt-1 w-full h-7 px-1.5 rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] font-mono text-[11px] text-[var(--rf-fg)]"
                  />
                </label>
              </div>
              <div className="text-[10.5px] text-[var(--rf-mut)] font-mono">Timezone: {tz}</div>
            </div>
          )}
        </div>

        {/* 6. Start time window */}
        <div className="relative">
          <button
            type="button"
            aria-expanded={openPopover === 'start_time'}
            data-testid="filter-start-time-btn"
            onClick={() => setOpenPopover((p) => (p === 'start_time' ? null : 'start_time'))}
            className={`h-8 px-2.5 rounded-md border text-[12px] inline-flex items-center gap-1.5 transition-colors ${
              filters.startTimeFrom || filters.startTimeTo
                ? 'border-[var(--rf-accent)] bg-[var(--rf-accent)]/10 text-[var(--rf-fg)]'
                : 'border-[var(--rf-line)] bg-[var(--rf-bg)] text-[var(--rf-mut)] hover:text-[var(--rf-fg)]'
            }`}
          >
            <Clock className="w-3.5 h-3.5 opacity-75" aria-hidden="true" />
            <span>Start time</span>
            <ChevronDown className="w-3.5 h-3.5 opacity-70" aria-hidden="true" />
          </button>

          {openPopover === 'start_time' && (
            <div className="absolute left-0 mt-1.5 z-50 w-56 rounded-md border border-[var(--rf-line)] bg-[var(--rf-panel)] shadow-2xl p-2.5 space-y-2">
              <div className="text-[11px] text-[var(--rf-mut)]">Start time of day ({tz})</div>
              <div className="grid grid-cols-2 gap-2">
                <label className="text-[10.5px] text-[var(--rf-mut)]">
                  From
                  <input
                    type="time"
                    value={filters.startTimeFrom}
                    onChange={(e) => onChange({ ...filters, startTimeFrom: e.target.value, offset: 0 })}
                    className="mt-1 w-full h-7 px-1.5 rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] font-mono text-[11px] text-[var(--rf-fg)]"
                  />
                </label>
                <label className="text-[10.5px] text-[var(--rf-mut)]">
                  To
                  <input
                    type="time"
                    value={filters.startTimeTo}
                    onChange={(e) => onChange({ ...filters, startTimeTo: e.target.value, offset: 0 })}
                    className="mt-1 w-full h-7 px-1.5 rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] font-mono text-[11px] text-[var(--rf-fg)]"
                  />
                </label>
              </div>
              {(filters.startTimeFrom || filters.startTimeTo) && (
                <button
                  type="button"
                  onClick={() => onChange({ ...filters, startTimeFrom: '', startTimeTo: '', offset: 0 })}
                  className="text-[11px] text-[var(--rf-accent)] hover:underline"
                >
                  Clear start time
                </button>
              )}
            </div>
          )}
        </div>

        {/* 7. End time window */}
        <div className="relative">
          <button
            type="button"
            aria-expanded={openPopover === 'end_time'}
            data-testid="filter-end-time-btn"
            onClick={() => setOpenPopover((p) => (p === 'end_time' ? null : 'end_time'))}
            className={`h-8 px-2.5 rounded-md border text-[12px] inline-flex items-center gap-1.5 transition-colors ${
              filters.endTimeFrom || filters.endTimeTo
                ? 'border-[var(--rf-accent)] bg-[var(--rf-accent)]/10 text-[var(--rf-fg)]'
                : 'border-[var(--rf-line)] bg-[var(--rf-bg)] text-[var(--rf-mut)] hover:text-[var(--rf-fg)]'
            }`}
          >
            <Clock className="w-3.5 h-3.5 opacity-75" aria-hidden="true" />
            <span>End time</span>
            <ChevronDown className="w-3.5 h-3.5 opacity-70" aria-hidden="true" />
          </button>

          {openPopover === 'end_time' && (
            <div className="absolute left-0 mt-1.5 z-50 w-56 rounded-md border border-[var(--rf-line)] bg-[var(--rf-panel)] shadow-2xl p-2.5 space-y-2">
              <div className="text-[11px] text-[var(--rf-mut)]">End time of day ({tz})</div>
              <div className="grid grid-cols-2 gap-2">
                <label className="text-[10.5px] text-[var(--rf-mut)]">
                  From
                  <input
                    type="time"
                    value={filters.endTimeFrom}
                    onChange={(e) => onChange({ ...filters, endTimeFrom: e.target.value, offset: 0 })}
                    className="mt-1 w-full h-7 px-1.5 rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] font-mono text-[11px] text-[var(--rf-fg)]"
                  />
                </label>
                <label className="text-[10.5px] text-[var(--rf-mut)]">
                  To
                  <input
                    type="time"
                    value={filters.endTimeTo}
                    onChange={(e) => onChange({ ...filters, endTimeTo: e.target.value, offset: 0 })}
                    className="mt-1 w-full h-7 px-1.5 rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] font-mono text-[11px] text-[var(--rf-fg)]"
                  />
                </label>
              </div>
              {(filters.endTimeFrom || filters.endTimeTo) && (
                <button
                  type="button"
                  onClick={() => onChange({ ...filters, endTimeFrom: '', endTimeTo: '', offset: 0 })}
                  className="text-[11px] text-[var(--rf-accent)] hover:underline"
                >
                  Clear end time
                </button>
              )}
            </div>
          )}
        </div>

        {/* Result count */}
        <div
          data-testid="runs-result-count"
          className="ml-auto font-mono text-[11.5px] text-[var(--rf-mut)] tabular-nums"
        >
          {loading ? 'Loading…' : `${total.toLocaleString()} ${total === 1 ? 'run' : 'runs'}`}
        </div>
      </div>

      {/* Removable active filter chips + Clear all */}
      {active && chips.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-[var(--rf-line)]/70">
          {chips.map((chip) => (
            <span
              key={chip.key}
              data-testid={`filter-chip-${chip.key}`}
              className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded border border-[var(--rf-accent)]/40 bg-[var(--rf-accent)]/10 font-mono text-[11px] text-[var(--rf-fg)]"
            >
              <span>{chip.label}</span>
              <button
                type="button"
                aria-label={`Remove filter ${chip.label}`}
                onClick={chip.onRemove}
                className="text-[var(--rf-mut)] hover:text-[var(--rf-fg)]"
              >
                <X className="w-3 h-3" />
              </button>
            </span>
          ))}
          <button
            type="button"
            data-testid="filter-clear-all"
            onClick={() => {
              setRunIdDraft(DEFAULT_RUNS_FILTER_STATE.runId);
              onClearAll();
            }}
            className="ml-1 px-2 py-0.5 rounded text-[11.5px] text-[var(--rf-accent)] hover:underline"
          >
            Clear all
          </button>
        </div>
      )}
    </div>
  );
}
