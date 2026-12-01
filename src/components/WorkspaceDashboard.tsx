import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Archive,
  CalendarClock,
  ChevronDown,
  Clock,
  Copy,
  FastForward,
  FileCode2,
  History,
  MoreVertical,
  OctagonX,
  Pin,
  Play,
  Plus,
  Search,
  Square,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { formatDurationCompact, formatEtaCompact } from '../shared/progress';
import { describeSchedule } from '../shared/cron';
import type { WorkflowDisplayStatus, WorkflowSummary } from '../shared/types';
import { useReconStore } from '../store/useReconStore';
import { ImportWorkflowModal } from './ImportWorkflowModal';

type FilterChip = 'all' | 'running' | 'scheduled' | 'failed' | 'idle' | 'completed';
type SortMode = 'recent' | 'name' | 'progress';

function formatRelativeTime(iso: string | null | undefined, nowMs: number): string {
  if (!iso) return 'never';
  const diffSec = Math.max(0, Math.round((nowMs - new Date(iso).getTime()) / 1000));
  if (diffSec < 45) return 'just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return `${Math.floor(diffSec / 86400)}d ago`;
}

function formatFutureDelta(iso: string | null, nowMs: number): string {
  if (!iso) return '';
  const diffSec = Math.max(0, Math.round((new Date(iso).getTime() - nowMs) / 1000));
  if (diffSec < 60) return 'in <1m';
  if (diffSec < 3600) return `in ${Math.floor(diffSec / 60)}m`;
  if (diffSec < 86400) return `in ${Math.floor(diffSec / 3600)}h`;
  return `in ${Math.floor(diffSec / 86400)}d`;
}

function StatusPill({ status }: { status: WorkflowDisplayStatus }) {
  const styles: Record<WorkflowDisplayStatus, string> = {
    running: 'border-[var(--rf-accent)]/60 text-[var(--rf-accent)] bg-[var(--rf-accent)]/10',
    completed: 'border-[var(--rf-ok)]/50 text-[var(--rf-ok)] bg-[var(--rf-ok)]/10',
    failed: 'border-[var(--rf-bad)]/60 text-[var(--rf-bad)] bg-[var(--rf-bad)]/10',
    scheduled: 'border-[var(--rf-line)] text-[var(--rf-fg)] bg-[var(--rf-panel2)]',
    idle: 'border-[var(--rf-line)] text-[var(--rf-mut)] bg-transparent',
    'needs-attention': 'border-[var(--rf-warn)]/60 text-[var(--rf-warn)] bg-[var(--rf-warn)]/10',
  };
  return (
    <span
      className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full border font-mono text-[11px] whitespace-nowrap ${styles[status]}`}
    >
      {status === 'running' && (
        <span className="w-1.5 h-1.5 rounded-full bg-[var(--rf-accent)] animate-pulse" aria-hidden="true" />
      )}
      {status}
    </span>
  );
}

function NewWorkflowModal() {
  const open = useReconStore((s) => s.newWorkflowModalOpen);
  const setOpen = useReconStore((s) => s.setNewWorkflowModalOpen);
  const templates = useReconStore((s) => s.templates);
  const createWorkflow = useReconStore((s) => s.createWorkflow);
  const openWorkflow = useReconStore((s) => s.openWorkflow);

  const [name, setName] = useState('');
  const [targetLabel, setTargetLabel] = useState('');
  const [templateId, setTemplateId] = useState<string>('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError('Workflow name is required.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const wf = await createWorkflow({
        name: name.trim(),
        targetLabel: targetLabel.trim() || undefined,
        templateId: templateId || undefined,
      });
      setName('');
      setTargetLabel('');
      setTemplateId('');
      await openWorkflow(wf.id, 'graph');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create workflow');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/65 flex items-center justify-center p-4"
      onClick={() => setOpen(false)}
      role="dialog"
      aria-modal="true"
      aria-label="New workflow"
    >
      <div
        className="w-full max-w-lg rounded-lg border border-[var(--rf-line)] bg-[var(--rf-panel)] overflow-hidden shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-3.5 border-b border-[var(--rf-line)] flex items-center justify-between">
          <h2 className="text-[15px] font-semibold text-[var(--rf-fg)]">New workflow</h2>
          <button
            type="button"
            onClick={() => setOpen(false)}
            aria-label="Close modal"
            className="text-[var(--rf-mut)] hover:text-[var(--rf-fg)]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <form onSubmit={(e) => void handleCreate(e)} className="p-5 space-y-4">
          {error && (
            <div className="rounded border border-[var(--rf-bad)]/50 bg-[var(--rf-bad)]/10 px-3 py-2 text-[12px] text-[var(--rf-bad)]">
              {error}
            </div>
          )}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block text-[12px] text-[var(--rf-mut)]">
              Workflow name
              <input
                type="text"
                required
                autoFocus
                placeholder="e.g. Acme full recon"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="mt-1 block w-full rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-3 py-1.5 text-[13px] text-[var(--rf-fg)] focus:border-[var(--rf-accent)] focus:outline-none"
              />
            </label>
            <label className="block text-[12px] text-[var(--rf-mut)]">
              Primary target domain
              <input
                type="text"
                placeholder="e.g. acme.example"
                value={targetLabel}
                onChange={(e) => setTargetLabel(e.target.value)}
                className="mt-1 block w-full rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-3 py-1.5 font-mono text-[12.5px] text-[var(--rf-fg)] focus:border-[var(--rf-accent)] focus:outline-none"
              />
            </label>
          </div>

          <div className="space-y-2">
            <div className="text-[12px] text-[var(--rf-mut)]">Start from</div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-56 overflow-y-auto pr-0.5">
              <button
                type="button"
                onClick={() => setTemplateId('')}
                className={`text-left rounded-md border p-2.5 transition-colors ${
                  templateId === ''
                    ? 'border-[var(--rf-accent)] bg-[var(--rf-panel2)]'
                    : 'border-[var(--rf-line)] bg-[var(--rf-bg)] hover:border-[var(--rf-mut)]'
                }`}
              >
                <div className="text-[12.5px] font-medium text-[var(--rf-fg)]">Blank canvas</div>
                <div className="text-[11px] text-[var(--rf-mut)] mt-0.5">Empty graph — start by adding a Target node</div>
              </button>
              {templates.map((tpl) => (
                <button
                  key={tpl.id}
                  type="button"
                  onClick={() => setTemplateId(tpl.id)}
                  className={`text-left rounded-md border p-2.5 transition-colors ${
                    templateId === tpl.id
                      ? 'border-[var(--rf-accent)] bg-[var(--rf-panel2)]'
                      : 'border-[var(--rf-line)] bg-[var(--rf-bg)] hover:border-[var(--rf-mut)]'
                  }`}
                >
                  <div className="text-[12.5px] font-medium text-[var(--rf-fg)]">{tpl.name}</div>
                  <div className="text-[11px] text-[var(--rf-mut)] mt-0.5 line-clamp-1">
                    {tpl.nodes.length} nodes · {tpl.estimatedTime}
                  </div>
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--rf-line)]">
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="px-3.5 py-1.5 rounded-md border border-[var(--rf-line)] text-[12.5px] text-[var(--rf-mut)] hover:text-[var(--rf-fg)]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy}
              className="px-4 py-1.5 rounded-md bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[12.5px] font-medium hover:brightness-105 disabled:opacity-50"
            >
              {busy ? 'Creating...' : 'Create workflow'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

function WorkflowRowProgress({ wf, nowMs }: { wf: WorkflowSummary; nowMs: number }) {
  const lr = wf.latestRun;

  if (!wf.authorized && (!lr || wf.displayStatus === 'idle')) {
    return (
      <div className="space-y-1.5 min-w-[180px] max-w-[260px]">
        <div className="h-1.5 w-full rounded-full bg-[var(--rf-line)]/60 overflow-hidden" />
        <div className="font-mono text-[11px] text-[var(--rf-mut)] truncate">
          needs authorisation tick before first run
        </div>
      </div>
    );
  }

  if (lr && (lr.status === 'running' || lr.status === 'paused' || lr.status === 'queued')) {
    const elapsedMs = Math.max(0, nowMs - new Date(lr.startedAt).getTime());
    const eta = formatEtaCompact(lr.etaSec);
    const indeterminate = lr.hasIndeterminateActiveNode;
    return (
      <div className="space-y-1.5 min-w-[180px] max-w-[260px]">
        <div
          className="h-1.5 w-full rounded-full bg-[var(--rf-line)]/70 overflow-hidden"
          title={indeterminate ? 'no progress signal from active tool' : `${lr.progress}% weighted completion`}
        >
          <div
            className={`h-full rounded-full transition-all duration-300 ${
              indeterminate ? 'bg-[var(--rf-accent)]/75 animate-pulse' : 'bg-[var(--rf-accent)]'
            }`}
            style={{ width: `${Math.max(indeterminate ? 22 : 4, Math.min(100, lr.progress))}%` }}
          />
        </div>
        <div className="font-mono text-[11px] text-[var(--rf-mut)] tabular-nums truncate">
          {indeterminate ? (
            <span title="Active tool does not emit progress metrics">
              {lr.nodesDone}/{lr.nodesTotal} nodes
              {lr.currentNodeLabel ? ` · ${lr.currentNodeLabel}` : ''} · {formatDurationCompact(elapsedMs)} · no progress signal
            </span>
          ) : (
            <span>
              {lr.progress}% · {lr.nodesDone}/{lr.nodesTotal} nodes
              {lr.currentNodeLabel ? ` · ${lr.currentNodeLabel}` : ''} · {formatDurationCompact(elapsedMs)}
              {eta ? ` · ${eta}` : ''}
            </span>
          )}
        </div>
      </div>
    );
  }

  if (lr && lr.status === 'failed') {
    const failNode = lr.failedNodeLabel ?? 'node';
    return (
      <div className="space-y-1.5 min-w-[180px] max-w-[260px]">
        <div className="h-1.5 w-full rounded-full bg-[var(--rf-line)]/70 overflow-hidden">
          <div
            className="h-full rounded-full bg-[var(--rf-bad)]"
            style={{ width: `${Math.max(12, Math.min(100, lr.progress))}%` }}
          />
        </div>
        <div className="font-mono text-[11px] text-[var(--rf-bad)] line-clamp-2" title={lr.failedReason ?? ''}>
          failed at {failNode}: {lr.failedReason || 'execution error'}
        </div>
      </div>
    );
  }

  if (wf.displayStatus === 'scheduled') {
    const nextDelta = formatFutureDelta(wf.nextScheduledAt, nowMs);
    const schedLabel = describeSchedule(wf.schedule).toLowerCase();
    const lastText = lr?.finishedAt ? `last ${formatRelativeTime(lr.finishedAt, nowMs)}` : 'no prior runs';
    return (
      <div className="space-y-1.5 min-w-[180px] max-w-[260px]">
        <div className="h-1.5 w-full rounded-full bg-[var(--rf-line)]/60 overflow-hidden">
          {lr?.status === 'done' && <div className="h-full w-full rounded-full bg-[var(--rf-ok)]/50" />}
        </div>
        <div className="font-mono text-[11px] text-[var(--rf-mut)] truncate" title={`next run ${nextDelta} · ${schedLabel} · ${lastText}`}>
          next run {nextDelta} · {schedLabel} · {lastText}
        </div>
      </div>
    );
  }

  if (lr && lr.status === 'done') {
    const durMs = Math.max(0, lr.durationMs ?? 0);
    const dc = lr.diffCounts;
    const diffParts: string[] = [];
    if (dc && dc.subdomains > 0) diffParts.push(`+${dc.subdomains} subs`);
    if (dc && dc.findings > 0) diffParts.push(`+${dc.findings} findings`);
    return (
      <div className="space-y-1.5 min-w-[180px] max-w-[260px]">
        <div className="h-1.5 w-full rounded-full bg-[var(--rf-line)]/60 overflow-hidden">
          <div className="h-full w-full rounded-full bg-[var(--rf-ok)]" />
        </div>
        <div className="font-mono text-[11px] text-[var(--rf-mut)] tabular-nums truncate">
          finished in {formatDurationCompact(durMs)} · {formatRelativeTime(lr.finishedAt, nowMs)}
          {diffParts.length > 0 && (
            <span className="text-[var(--rf-ok)]"> · {diffParts.join(', ')}</span>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-1.5 min-w-[180px] max-w-[260px]">
      <div className="h-1.5 w-full rounded-full bg-[var(--rf-line)]/60 overflow-hidden" />
      <div className="font-mono text-[11px] text-[var(--rf-mut)]">ready · never run</div>
    </div>
  );
}

interface RowMenuState {
  workflowId: string;
  kind: 'action' | 'more';
  anchorRect: DOMRect;
}

function PortaledDropdown({
  anchorRect,
  minWidth = 216,
  ariaLabel,
  testId,
  onClose,
  children,
}: {
  anchorRect: DOMRect;
  minWidth?: number;
  ariaLabel: string;
  testId: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number; ready: boolean }>({
    top: anchorRect.bottom + 6,
    left: Math.max(8, anchorRect.right - minWidth),
    ready: false,
  });

  useLayoutEffect(() => {
    const el = menuRef.current;
    const menuW = el ? Math.max(el.offsetWidth, minWidth) : minWidth;
    const menuH = el ? el.offsetHeight : 220;
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    let left = anchorRect.right - menuW;
    if (left < 8) left = 8;
    if (left + menuW > vw - 8) left = Math.max(8, vw - menuW - 8);

    const spaceBelow = vh - anchorRect.bottom - 8;
    const spaceAbove = anchorRect.top - 8;
    let top = anchorRect.bottom + 6;
    if (spaceBelow < menuH && spaceAbove > spaceBelow) {
      top = Math.max(8, anchorRect.top - menuH - 6);
    }
    setPos({ top, left, ready: true });
  }, [anchorRect, minWidth]);

  useEffect(() => {
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (menuRef.current && menuRef.current.contains(target)) return;
      if (target?.closest('[data-row-menu-trigger="true"]')) return;
      onClose();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    const onViewportChange = () => onClose();

    window.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', onViewportChange);
    window.addEventListener('scroll', onViewportChange, true);
    return () => {
      window.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', onViewportChange);
      window.removeEventListener('scroll', onViewportChange, true);
    };
  }, [onClose]);

  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      aria-label={ariaLabel}
      data-testid={testId}
      style={{
        position: 'fixed',
        top: pos.top,
        left: pos.left,
        minWidth,
        visibility: pos.ready ? 'visible' : 'hidden',
      }}
      className="z-50 rounded-md border border-[var(--rf-line)] bg-[var(--rf-panel)] shadow-2xl py-1"
    >
      {children}
    </div>,
    document.body,
  );
}

export function WorkspaceDashboard() {
  const workspace = useReconStore((s) => s.workspace);
  const summary = useReconStore((s) => s.workspaceSummary);
  const workflows = useReconStore((s) => s.workflowSummaries);
  const serversHealth = useReconStore((s) => s.serversHealth);
  const activities = useReconStore((s) => s.activities);
  const setNewWorkflowModalOpen = useReconStore((s) => s.setNewWorkflowModalOpen);
  const setImportWorkflowModalOpen = useReconStore((s) => s.setImportWorkflowModalOpen);
  const openWorkflow = useReconStore((s) => s.openWorkflow);
  const openWorkflowVersion = useReconStore((s) => s.openWorkflowVersion);
  const runWorkflowById = useReconStore((s) => s.runWorkflowById);
  const stopRunById = useReconStore((s) => s.stopRunById);
  const duplicateWorkflow = useReconStore((s) => s.duplicateWorkflow);
  const archiveWorkflow = useReconStore((s) => s.archiveWorkflow);
  const deleteWorkflow = useReconStore((s) => s.deleteWorkflow);
  const setView = useReconStore((s) => s.setView);
  const setSelectedServerId = useReconStore((s) => s.setSelectedServerId);

  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<FilterChip>('all');
  const [sort, setSort] = useState<SortMode>('recent');
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [newMenuOpen, setNewMenuOpen] = useState(false);
  const [rowMenu, setRowMenu] = useState<RowMenuState | null>(null);
  const [pendingDeleteWf, setPendingDeleteWf] = useState<WorkflowSummary | null>(null);
  const [deleting, setDeleting] = useState(false);
  const newMenuRef = useRef<HTMLDivElement>(null);

  const openMenuWorkflow = useMemo(
    () => (rowMenu ? workflows.find((w) => w.id === rowMenu.workflowId) ?? null : null),
    [rowMenu, workflows],
  );

  const toggleRowMenu = (
    e: React.MouseEvent<HTMLButtonElement>,
    workflowId: string,
    kind: 'action' | 'more',
  ) => {
    e.stopPropagation();
    const rect = e.currentTarget.getBoundingClientRect();
    setRowMenu((prev) =>
      prev && prev.workflowId === workflowId && prev.kind === kind
        ? null
        : { workflowId, kind, anchorRect: rect },
    );
  };

  useEffect(() => {
    if (!newMenuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (newMenuRef.current && !newMenuRef.current.contains(e.target as Node)) {
        setNewMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setNewMenuOpen(false);
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [newMenuOpen]);

  // Tick elapsed timers once per second while any workflow is actively running
  const anyRunning = workflows.some(
    (w) => w.latestRun?.status === 'running' || w.latestRun?.status === 'queued',
  );
  useEffect(() => {
    const interval = setInterval(() => setNowMs(Date.now()), anyRunning ? 1000 : 15000);
    return () => clearInterval(interval);
  }, [anyRunning]);

  const countsByStatus = useMemo(() => {
    const c = { running: 0, scheduled: 0, failed: 0, idle: 0, completed: 0 };
    for (const w of workflows) {
      if (w.displayStatus === 'running') c.running++;
      else if (w.displayStatus === 'scheduled') c.scheduled++;
      else if (w.displayStatus === 'failed' || w.displayStatus === 'needs-attention') c.failed++;
      else if (w.displayStatus === 'completed') c.completed++;
      else c.idle++;
    }
    return c;
  }, [workflows]);

  const filteredWorkflows = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = workflows.filter((w) => {
      if (filter !== 'all') {
        if (filter === 'failed') {
          if (w.displayStatus !== 'failed' && w.displayStatus !== 'needs-attention') return false;
        } else if (w.displayStatus !== filter) {
          return false;
        }
      }
      if (!q) return true;
      return (
        w.name.toLowerCase().includes(q) ||
        w.targetLabel.toLowerCase().includes(q) ||
        w.boundServers.some((s) => s.name.toLowerCase().includes(q))
      );
    });

    return [...list].sort((a, b) => {
      if (sort === 'name') return a.name.localeCompare(b.name);
      if (sort === 'progress') {
        const pa = a.latestRun?.progress ?? -1;
        const pb = b.latestRun?.progress ?? -1;
        return pb - pa;
      }
      // Recently active: running first, then latest run / updatedAt descending
      const aRun = a.displayStatus === 'running' ? 1 : 0;
      const bRun = b.displayStatus === 'running' ? 1 : 0;
      if (aRun !== bRun) return bRun - aRun;
      const ta = a.latestRun?.startedAt ?? a.updatedAt;
      const tb = b.latestRun?.startedAt ?? b.updatedAt;
      return tb.localeCompare(ta);
    });
  }, [workflows, filter, search, sort]);

  const filterChips: Array<{ id: FilterChip; label: string; count?: number }> = [
    { id: 'all', label: 'All' },
    { id: 'running', label: 'Running', count: countsByStatus.running },
    { id: 'scheduled', label: 'Scheduled', count: countsByStatus.scheduled },
    { id: 'failed', label: 'Failed', count: countsByStatus.failed },
    { id: 'idle', label: 'Idle', count: countsByStatus.idle },
    { id: 'completed', label: 'Completed', count: countsByStatus.completed },
  ];

  return (
    <div className="flex-1 min-h-0 overflow-y-auto bg-[var(--rf-bg)]" data-testid="workspace-dashboard">
      <div className="max-w-[1380px] mx-auto px-5 py-6 space-y-5">
        {/* Workspace Header Row */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <h1 className="text-[19px] font-semibold tracking-tight text-[var(--rf-fg)] truncate">
              {workspace?.name ?? 'Recon workspace'}
            </h1>
            <span className="font-mono text-[11px] text-[var(--rf-mut)] border border-[var(--rf-line)] rounded px-2 py-0.5">
              {workflows.length} {workflows.length === 1 ? 'workflow' : 'workflows'}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 absolute left-3 top-2.5 text-[var(--rf-mut)]" aria-hidden="true" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search workflows"
                aria-label="Search workflows"
                className="w-48 sm:w-56 pl-8 pr-3 py-1.5 rounded-md border border-[var(--rf-line)] bg-[var(--rf-panel)] text-[13px] text-[var(--rf-fg)] placeholder:text-[var(--rf-mut)] focus:border-[var(--rf-accent)] focus:outline-none"
              />
            </div>
            <div className="relative inline-flex" ref={newMenuRef}>
              <div className="inline-flex items-stretch rounded-md bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] overflow-hidden shadow-sm">
                <button
                  type="button"
                  onClick={() => {
                    setNewMenuOpen(false);
                    setNewWorkflowModalOpen(true);
                  }}
                  data-testid="workspace-new-workflow-btn"
                  className="inline-flex items-center gap-1.5 pl-3.5 pr-2.5 py-1.5 text-[13px] font-medium hover:brightness-105 transition-all whitespace-nowrap shrink-0"
                >
                  <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                  New workflow
                </button>
                <span className="w-px my-1 bg-[var(--rf-accent-fg)]/25 shrink-0" aria-hidden="true" />
                <button
                  type="button"
                  onClick={() => setNewMenuOpen((o) => !o)}
                  aria-label="More workflow creation options"
                  aria-haspopup="menu"
                  aria-expanded={newMenuOpen}
                  data-testid="workspace-new-workflow-menu-btn"
                  className="inline-flex items-center justify-center px-2 py-1.5 hover:brightness-105 transition-all shrink-0"
                >
                  <ChevronDown
                    className={`w-3.5 h-3.5 transition-transform ${newMenuOpen ? 'rotate-180' : ''}`}
                    aria-hidden="true"
                  />
                </button>
              </div>

              {newMenuOpen && (
                <div
                  role="menu"
                  aria-label="Create workflow options"
                  data-testid="workspace-new-workflow-dropdown"
                  className="absolute right-0 top-[calc(100%+6px)] z-30 w-48 rounded-md border border-[var(--rf-line)] bg-[var(--rf-panel)] shadow-2xl py-1"
                >
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setNewMenuOpen(false);
                      setView('templates');
                    }}
                    data-testid="workspace-from-template-btn"
                    className="w-full px-3 py-2 flex items-center gap-2 text-left text-[12.5px] text-[var(--rf-fg)] hover:bg-[var(--rf-panel2)] transition-colors"
                  >
                    <FileCode2 className="w-3.5 h-3.5 text-[var(--rf-mut)] shrink-0" aria-hidden="true" />
                    <span>From template</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setNewMenuOpen(false);
                      setImportWorkflowModalOpen(true);
                    }}
                    data-testid="workspace-import-workflow-btn"
                    className="w-full px-3 py-2 flex items-center gap-2 text-left text-[12.5px] text-[var(--rf-fg)] hover:bg-[var(--rf-panel2)] transition-colors"
                  >
                    <Upload className="w-3.5 h-3.5 text-[var(--rf-mut)] shrink-0" aria-hidden="true" />
                    <span>Import workflow</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* 6-Card KPI Summary Strip */}
        <section
          aria-label="Workspace metrics"
          className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3"
        >
          <div className="rounded-lg border border-[var(--rf-line)] bg-[var(--rf-panel)] px-4 py-3.5">
            <div className="font-mono text-[22px] font-semibold text-[var(--rf-fg)] tabular-nums leading-tight">
              {summary?.runningNow ?? 0}
            </div>
            <div className="mt-1 font-mono text-[11px] text-[var(--rf-mut)]">running now</div>
          </div>
          <div className="rounded-lg border border-[var(--rf-line)] bg-[var(--rf-panel)] px-4 py-3.5">
            <div className="font-mono text-[22px] font-semibold text-[var(--rf-fg)] tabular-nums leading-tight">
              {summary?.queuedNow ?? 0}
            </div>
            <div className="mt-1 font-mono text-[11px] text-[var(--rf-mut)]">queued</div>
          </div>
          <div className="rounded-lg border border-[var(--rf-line)] bg-[var(--rf-panel)] px-4 py-3.5">
            <div className="font-mono text-[22px] font-semibold text-[var(--rf-fg)] tabular-nums leading-tight">
              {summary?.completed24h ?? 0}
            </div>
            <div className="mt-1 font-mono text-[11px] text-[var(--rf-mut)]">completed (24h)</div>
          </div>
          <div className="rounded-lg border border-[var(--rf-line)] bg-[var(--rf-panel)] px-4 py-3.5">
            <div className="font-mono text-[22px] font-semibold text-[var(--rf-fg)] tabular-nums leading-tight">
              {summary?.failed24h ?? 0}
            </div>
            <div className="mt-1 font-mono text-[11px] text-[var(--rf-mut)]">failed (24h)</div>
          </div>
          <div className="rounded-lg border border-[var(--rf-line)] bg-[var(--rf-panel)] px-4 py-3.5">
            <div className="font-mono text-[22px] font-semibold text-[var(--rf-fg)] tabular-nums leading-tight">
              {summary?.newFindings24h ?? 0}
            </div>
            <div className="mt-1 font-mono text-[11px] text-[var(--rf-mut)]">new findings (24h)</div>
          </div>
          <div className="rounded-lg border border-[var(--rf-line)] bg-[var(--rf-panel)] px-4 py-3.5">
            <div className="font-mono text-[22px] font-semibold text-[var(--rf-fg)] tabular-nums leading-tight">
              {summary?.serversOnline ?? 0}{' '}
              <span className="text-[var(--rf-mut)] font-normal">/ {summary?.serversTotal ?? 0}</span>
            </div>
            <div className="mt-1 font-mono text-[11px] text-[var(--rf-mut)]">servers online</div>
          </div>
        </section>

        {/* Filter Chips & Sort Controls */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="Filter workflows by status">
            {filterChips.map((chip) => {
              const active = filter === chip.id;
              return (
                <button
                  key={chip.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setFilter(chip.id)}
                  className={`px-3 py-1 rounded-full text-[12px] font-medium border transition-colors ${
                    active
                      ? 'bg-[var(--rf-fg)] text-[var(--rf-bg)] border-[var(--rf-fg)]'
                      : 'border-[var(--rf-line)] bg-[var(--rf-panel)] text-[var(--rf-mut)] hover:text-[var(--rf-fg)]'
                  }`}
                >
                  {chip.label}
                  {chip.count !== undefined && (
                    <span className={`ml-1.5 font-mono text-[11px] ${active ? 'opacity-75' : 'text-[var(--rf-mut)]'}`}>
                      {chip.count}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          <label className="inline-flex items-center gap-2 text-[12px] text-[var(--rf-mut)]">
            <span>Sort</span>
            <select
              value={sort}
              onChange={(e) => setSort(e.target.value as SortMode)}
              className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-panel)] px-2.5 py-1 text-[12px] text-[var(--rf-fg)] focus:border-[var(--rf-accent)] focus:outline-none"
            >
              <option value="recent">Recently active</option>
              <option value="name">Name</option>
              <option value="progress">Progress</option>
            </select>
          </label>
        </div>

        {/* Main Content Grid: Workflows Table + Right Panel (Servers & Activity) */}
        <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_280px] gap-4 items-start">
          {/* Workflow List */}
          <div className="rounded-lg border border-[var(--rf-line)] bg-[var(--rf-panel)] overflow-hidden">
            {filteredWorkflows.length === 0 ? (
              <div className="p-10 text-center space-y-2" data-testid="workspace-empty-state">
                <div className="text-[14px] font-medium text-[var(--rf-fg)]">
                  {workflows.length === 0
                    ? 'No workflows yet.'
                    : 'No workflows match your filter'}
                </div>
                <p className="text-[12.5px] text-[var(--rf-mut)]">
                  {workflows.length === 0
                    ? 'Use New workflow above to start a blank graph, pick a template, or import JSON.'
                    : 'Try clearing the search query or switching to the All filter.'}
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-[var(--rf-line)] font-mono text-[10.5px] uppercase tracking-wider text-[var(--rf-mut)] bg-[var(--rf-bg)]/40">
                      <th className="py-2.5 px-3.5 font-medium">Workflow</th>
                      <th className="py-2.5 px-2.5 font-medium">Status</th>
                      <th className="py-2.5 px-2.5 font-medium">Progress</th>
                      <th className="py-2.5 px-2.5 font-medium">Found</th>
                      <th className="py-2.5 px-3.5 font-medium text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--rf-line)]">
                    {filteredWorkflows.map((wf) => {
                      const lr = wf.latestRun;
                      const isActive = lr?.status === 'running' || lr?.status === 'queued';
                      const isPaused = lr?.status === 'paused';
                      const counts = lr?.counts ?? { subdomains: 0, urls: 0, findings: 0, emails: 0 };
                      const actionMenuOpen = rowMenu?.workflowId === wf.id && rowMenu.kind === 'action';
                      const moreMenuOpen = rowMenu?.workflowId === wf.id && rowMenu.kind === 'more';

                      return (
                        <tr
                          key={wf.id}
                          data-testid={`workflow-row-${wf.id}`}
                          className="hover:bg-[var(--rf-panel2)]/40 transition-colors"
                        >
                          {/* Workflow Name + Target + Bound Servers */}
                          <td className="py-3.5 px-3.5 align-middle max-w-[220px]">
                            <button
                              type="button"
                              onClick={() => void openWorkflow(wf.id, 'graph')}
                              className="text-left group block w-full"
                            >
                              <div className="text-[13.5px] font-semibold text-[var(--rf-fg)] group-hover:text-[var(--rf-accent)] transition-colors truncate">
                                {wf.name}
                              </div>
                              <div className="font-mono text-[11.5px] text-[var(--rf-mut)] truncate mt-0.5">
                                {wf.targetLabel}
                              </div>
                              {wf.boundServers.length > 0 && (
                                <div className="font-mono text-[10.5px] text-[var(--rf-mut)]/80 truncate mt-0.5">
                                  {wf.boundServers.map((s) => s.name).join(', ')}
                                </div>
                              )}
                            </button>
                            {(lr?.versionNumber != null ||
                              (wf.schedule !== 'manual' && wf.schedulePinnedVersionNumber != null)) && (
                              <div className="mt-1 flex items-center gap-2 flex-wrap font-mono text-[10.5px]">
                                {lr?.versionNumber != null && (
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      void openWorkflowVersion(wf.id, lr.versionId ?? null);
                                    }}
                                    data-testid={`workflow-ran-on-version-${wf.id}`}
                                    className="text-[var(--rf-accent)] hover:underline"
                                    title={`View immutable version v${lr.versionNumber}`}
                                  >
                                    Ran on v{lr.versionNumber}
                                  </button>
                                )}
                                {wf.schedule !== 'manual' && wf.schedulePinnedVersionNumber != null && (
                                  <span
                                    className="inline-flex items-center gap-0.5 text-[var(--rf-mut)]"
                                    title={`Scheduled runs pinned to v${wf.schedulePinnedVersionNumber}`}
                                    data-testid={`workflow-schedule-pin-${wf.id}`}
                                  >
                                    <Pin className="w-3 h-3 text-[var(--rf-accent)]" aria-hidden="true" />
                                    v{wf.schedulePinnedVersionNumber}
                                  </span>
                                )}
                              </div>
                            )}
                          </td>

                          {/* Status Pill */}
                          <td className="py-3.5 px-2.5 align-middle">
                            <StatusPill status={wf.displayStatus} />
                          </td>

                          {/* Progress Bar + Live Detail */}
                          <td className="py-3.5 px-2.5 align-middle">
                            <WorkflowRowProgress wf={wf} nowMs={nowMs} />
                          </td>

                          {/* Live Counters */}
                          <td className="py-3.5 px-2.5 align-middle font-mono text-[11.5px] text-[var(--rf-mut)] tabular-nums whitespace-nowrap">
                            <div>
                              <span className="text-[var(--rf-fg)]">{counts.subdomains.toLocaleString()}</span> subs
                            </div>
                            <div>
                              <span className="text-[var(--rf-fg)]">{counts.urls.toLocaleString()}</span> URLs
                            </div>
                            <div>
                              <span
                                className={
                                  counts.findings > 0 ? 'text-[var(--rf-warn)] font-medium' : 'text-[var(--rf-fg)]'
                                }
                              >
                                {counts.findings.toLocaleString()}
                              </span>{' '}
                              findings
                            </div>
                          </td>

                          {/* Actions: Single Action dropdown + 3-dots menu */}
                          <td className="py-3.5 px-3.5 align-middle text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                data-row-menu-trigger="true"
                                onClick={(e) => toggleRowMenu(e, wf.id, 'action')}
                                aria-haspopup="menu"
                                aria-expanded={actionMenuOpen}
                                aria-label={`Actions for ${wf.name}`}
                                data-testid={`workflow-action-btn-${wf.id}`}
                                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded border text-[12px] font-medium transition-colors ${
                                  actionMenuOpen || isActive
                                    ? 'border-[var(--rf-accent)]/70 bg-[var(--rf-panel2)] text-[var(--rf-fg)]'
                                    : 'border-[var(--rf-line)] bg-[var(--rf-bg)] text-[var(--rf-fg)] hover:border-[var(--rf-accent)]'
                                }`}
                              >
                                {(isActive || isPaused) && (
                                  <span
                                    className={`w-1.5 h-1.5 rounded-full ${
                                      isActive ? 'bg-[var(--rf-accent)] animate-pulse' : 'bg-[var(--rf-warn)]'
                                    }`}
                                    aria-hidden="true"
                                  />
                                )}
                                <span>Action</span>
                                <ChevronDown
                                  className={`w-3.5 h-3.5 text-[var(--rf-mut)] transition-transform ${
                                    actionMenuOpen ? 'rotate-180' : ''
                                  }`}
                                  aria-hidden="true"
                                />
                              </button>

                              <button
                                type="button"
                                data-row-menu-trigger="true"
                                onClick={(e) => toggleRowMenu(e, wf.id, 'more')}
                                aria-haspopup="menu"
                                aria-expanded={moreMenuOpen}
                                aria-label={`More options for ${wf.name}`}
                                title="More options"
                                data-testid={`workflow-more-btn-${wf.id}`}
                                className={`p-1.5 rounded border transition-colors ${
                                  moreMenuOpen
                                    ? 'border-[var(--rf-accent)]/70 bg-[var(--rf-panel2)] text-[var(--rf-fg)]'
                                    : 'border-transparent text-[var(--rf-mut)] hover:text-[var(--rf-fg)] hover:bg-[var(--rf-bg)] hover:border-[var(--rf-line)]'
                                }`}
                              >
                                <MoreVertical className="w-4 h-4" aria-hidden="true" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Right Panel: Servers Health + Live Activity Feed */}
          <aside className="space-y-4">
            {/* Servers Health */}
            <div className="rounded-lg border border-[var(--rf-line)] bg-[var(--rf-panel)] p-4">
              <div className="flex items-center justify-between mb-3">
                <h2 className="font-mono text-[11px] uppercase tracking-wider text-[var(--rf-mut)]">Servers</h2>
                <button
                  type="button"
                  onClick={() => setView('servers')}
                  className="font-mono text-[11px] text-[var(--rf-accent)] hover:underline"
                >
                  Manage
                </button>
              </div>
              {serversHealth.length === 0 ? (
                <div className="text-[12px] text-[var(--rf-mut)]">No servers yet.</div>
              ) : (
                <div className="space-y-2.5">
                  {serversHealth.map((srv) => {
                    const statusColor =
                      srv.status === 'online'
                        ? 'text-[var(--rf-ok)]'
                        : srv.status === 'offline'
                          ? 'text-[var(--rf-bad)]'
                          : 'text-[var(--rf-warn)]';
                    return (
                      <button
                        key={srv.serverId}
                        type="button"
                        onClick={() => {
                          setSelectedServerId(srv.serverId);
                          setView('servers');
                        }}
                        className="w-full flex items-center justify-between gap-2 text-left py-1 rounded hover:bg-[var(--rf-panel2)]/50 px-1.5 -mx-1.5 transition-colors"
                      >
                        <span className="font-mono text-[12.5px] text-[var(--rf-fg)] truncate">{srv.name}</span>
                        <span className={`font-mono text-[11.5px] whitespace-nowrap tabular-nums ${statusColor}`}>
                          {srv.status} · {srv.loadLabel}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Live Activity Feed */}
            <div className="rounded-lg border border-[var(--rf-line)] bg-[var(--rf-panel)] p-4">
              <div className="flex items-center justify-between mb-3">
                <h2 className="font-mono text-[11px] uppercase tracking-wider text-[var(--rf-mut)]">Activity</h2>
                <span className="font-mono text-[10.5px] text-[var(--rf-mut)]">live</span>
              </div>
              {activities.length === 0 ? (
                <div className="text-[12px] text-[var(--rf-mut)]">No activity yet.</div>
              ) : (
                <div className="space-y-3 max-h-[420px] overflow-y-auto pr-1">
                  {activities.slice(0, 15).map((act) => (
                    <button
                      key={act.id}
                      type="button"
                      onClick={() => {
                        if (act.workflowId) void openWorkflow(act.workflowId, 'graph');
                      }}
                      className="w-full text-left block pb-2.5 border-b border-[var(--rf-line)]/60 last:border-b-0 last:pb-0 hover:opacity-90 transition-opacity"
                    >
                      <div
                        className={`text-[12.5px] leading-snug ${
                          act.type === 'run_failed' || act.type === 'server_dropped'
                            ? 'text-[var(--rf-bad)]'
                            : act.type === 'finding_discovered'
                              ? 'text-[var(--rf-fg)] font-medium'
                              : 'text-[var(--rf-fg)]'
                        }`}
                      >
                        {act.message}
                      </div>
                      <div className="mt-0.5 font-mono text-[11px] text-[var(--rf-mut)]">
                        {act.workflowName ?? 'Workspace'} · {formatRelativeTime(act.createdAt, nowMs)}
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </aside>
        </div>
      </div>

      <NewWorkflowModal />
      <ImportWorkflowModal />

      {/* Portaled Row Action Menu */}
      {rowMenu && rowMenu.kind === 'action' && openMenuWorkflow && (() => {
        const lr = openMenuWorkflow.latestRun;
        const canStop = Boolean(
          lr && (lr.status === 'running' || lr.status === 'queued' || lr.status === 'paused'),
        );
        return (
          <PortaledDropdown
            anchorRect={rowMenu.anchorRect}
            minWidth={244}
            ariaLabel={`Run actions for ${openMenuWorkflow.name}`}
            testId="workflow-action-dropdown"
            onClose={() => setRowMenu(null)}
          >
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setRowMenu(null);
                void runWorkflowById(openMenuWorkflow.id);
              }}
              className="w-full px-3 py-2 flex items-center gap-2.5 text-left text-[12.5px] text-[var(--rf-fg)] hover:bg-[var(--rf-panel2)] transition-colors"
            >
              <Play className="w-3.5 h-3.5 text-[var(--rf-accent)] shrink-0" aria-hidden="true" />
              <span>Run</span>
            </button>
            <button
              type="button"
              role="menuitem"
              disabled={!canStop}
              onClick={() => {
                if (!lr) return;
                setRowMenu(null);
                void stopRunById(lr.id, { force: false });
              }}
              className="w-full px-3 py-2 flex items-center gap-2.5 text-left text-[12.5px] text-[var(--rf-fg)] hover:bg-[var(--rf-panel2)] disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
            >
              <Square className="w-3.5 h-3.5 text-[var(--rf-warn)] shrink-0" aria-hidden="true" />
              <span>Stop</span>
            </button>
            <button
              type="button"
              role="menuitem"
              disabled={!canStop}
              onClick={() => {
                if (!lr) return;
                setRowMenu(null);
                void stopRunById(lr.id, { force: true });
              }}
              className="w-full px-3 py-2 flex items-center gap-2.5 text-left text-[12.5px] text-[var(--rf-bad)] hover:bg-[var(--rf-bad)]/10 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
            >
              <OctagonX className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>Force stop</span>
            </button>
            <div className="my-1 border-t border-[var(--rf-line)]" role="separator" />
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setRowMenu(null);
                void runWorkflowById(openMenuWorkflow.id, { skipNextScheduledRun: true });
              }}
              className="w-full px-3 py-2 flex items-center gap-2.5 text-left text-[12.5px] text-[var(--rf-fg)] hover:bg-[var(--rf-panel2)] transition-colors"
            >
              <FastForward className="w-3.5 h-3.5 text-[var(--rf-mut)] shrink-0" aria-hidden="true" />
              <span>Run (skip next scheduled run)</span>
            </button>
          </PortaledDropdown>
        );
      })()}

      {/* Portaled Row 3-Dots More Menu */}
      {rowMenu && rowMenu.kind === 'more' && openMenuWorkflow && (
        <PortaledDropdown
          anchorRect={rowMenu.anchorRect}
          minWidth={210}
          ariaLabel={`More options for ${openMenuWorkflow.name}`}
          testId="workflow-more-dropdown"
          onClose={() => setRowMenu(null)}
        >
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setRowMenu(null);
              void runWorkflowById(openMenuWorkflow.id);
            }}
            className="w-full px-3 py-2 flex items-center gap-2.5 text-left text-[12.5px] text-[var(--rf-fg)] hover:bg-[var(--rf-panel2)] transition-colors"
          >
            <Play className="w-3.5 h-3.5 text-[var(--rf-accent)] shrink-0" aria-hidden="true" />
            <span>Run now</span>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setRowMenu(null);
              void openWorkflow(openMenuWorkflow.id, 'settings');
            }}
            className="w-full px-3 py-2 flex items-center gap-2.5 text-left text-[12.5px] text-[var(--rf-fg)] hover:bg-[var(--rf-panel2)] transition-colors"
          >
            <CalendarClock className="w-3.5 h-3.5 text-[var(--rf-mut)] shrink-0" aria-hidden="true" />
            <span>Schedule</span>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setRowMenu(null);
              void duplicateWorkflow(openMenuWorkflow.id);
            }}
            className="w-full px-3 py-2 flex items-center gap-2.5 text-left text-[12.5px] text-[var(--rf-fg)] hover:bg-[var(--rf-panel2)] transition-colors"
          >
            <Copy className="w-3.5 h-3.5 text-[var(--rf-mut)] shrink-0" aria-hidden="true" />
            <span>Duplicate</span>
          </button>
          <div className="my-1 border-t border-[var(--rf-line)]" role="separator" />
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setRowMenu(null);
              void openWorkflow(openMenuWorkflow.id, 'runs');
            }}
            className="w-full px-3 py-2 flex items-center gap-2.5 text-left text-[12.5px] text-[var(--rf-fg)] hover:bg-[var(--rf-panel2)] transition-colors"
          >
            <Clock className="w-3.5 h-3.5 text-[var(--rf-mut)] shrink-0" aria-hidden="true" />
            <span>View run history</span>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setRowMenu(null);
              void openWorkflow(openMenuWorkflow.id, 'versions');
            }}
            className="w-full px-3 py-2 flex items-center gap-2.5 text-left text-[12.5px] text-[var(--rf-fg)] hover:bg-[var(--rf-panel2)] transition-colors"
          >
            <History className="w-3.5 h-3.5 text-[var(--rf-mut)] shrink-0" aria-hidden="true" />
            <span>View version history</span>
          </button>
          <div className="my-1 border-t border-[var(--rf-line)]" role="separator" />
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setRowMenu(null);
              void archiveWorkflow(openMenuWorkflow.id);
            }}
            className="w-full px-3 py-2 flex items-center gap-2.5 text-left text-[12.5px] text-[var(--rf-fg)] hover:bg-[var(--rf-panel2)] transition-colors"
          >
            <Archive className="w-3.5 h-3.5 text-[var(--rf-mut)] shrink-0" aria-hidden="true" />
            <span>Archive</span>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setRowMenu(null);
              setPendingDeleteWf(openMenuWorkflow);
            }}
            className="w-full px-3 py-2 flex items-center gap-2.5 text-left text-[12.5px] text-[var(--rf-bad)] hover:bg-[var(--rf-bad)]/10 transition-colors"
          >
            <Trash2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>Delete</span>
          </button>
        </PortaledDropdown>
      )}

      {/* Permanent Delete Confirmation Modal */}
      {pendingDeleteWf && (
        <div
          className="fixed inset-0 z-50 bg-black/65 flex items-center justify-center p-4"
          onClick={() => {
            if (!deleting) setPendingDeleteWf(null);
          }}
          role="dialog"
          aria-modal="true"
          aria-label="Delete workflow"
          data-testid="delete-workflow-modal"
        >
          <div
            className="w-full max-w-md rounded-lg border border-[var(--rf-line)] bg-[var(--rf-panel)] overflow-hidden shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-3.5 border-b border-[var(--rf-line)] flex items-center justify-between">
              <h2 className="text-[14.5px] font-semibold text-[var(--rf-fg)]">Delete workflow</h2>
              <button
                type="button"
                disabled={deleting}
                onClick={() => setPendingDeleteWf(null)}
                aria-label="Close delete confirmation"
                className="text-[var(--rf-mut)] hover:text-[var(--rf-fg)]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-3">
              <p className="text-[13px] text-[var(--rf-fg)] leading-relaxed">
                Permanently delete <strong className="font-semibold">{pendingDeleteWf.name}</strong>? This removes its
                graph, run history, and saved versions and cannot be undone.
              </p>
              <p className="text-[12px] text-[var(--rf-mut)]">
                If you only want to hide it from the active list, choose <strong>Archive</strong> instead.
              </p>
            </div>
            <div className="px-5 py-3 border-t border-[var(--rf-line)] bg-[var(--rf-bg)]/40 flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={deleting}
                onClick={() => setPendingDeleteWf(null)}
                className="px-3 py-1.5 rounded-md border border-[var(--rf-line)] bg-[var(--rf-panel)] text-[12.5px] text-[var(--rf-fg)] hover:border-[var(--rf-accent)]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deleting}
                data-testid="confirm-delete-workflow-btn"
                onClick={async () => {
                  setDeleting(true);
                  try {
                    await deleteWorkflow(pendingDeleteWf.id);
                    setPendingDeleteWf(null);
                  } finally {
                    setDeleting(false);
                  }
                }}
                className="px-3 py-1.5 rounded-md border border-[var(--rf-bad)] bg-[var(--rf-bad)]/15 text-[12.5px] font-medium text-[var(--rf-bad)] hover:bg-[var(--rf-bad)]/25 disabled:opacity-50"
              >
                {deleting ? 'Deleting...' : 'Delete permanently'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
