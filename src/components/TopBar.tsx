import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Cloud,
  CloudOff,
  Command,
  CreditCard,
  FileCode2,
  HardDrive,
  History,
  LayoutGrid,
  Loader2,
  Menu,
  Play,
  Server,
  Settings,
  Square,
  X,
} from 'lucide-react';
import { useReconStore, type AppView, type WorkflowEditorTab } from '../store/useReconStore';
import { ThemeToggleButton } from './ThemeToggleButton';

const NAV_ITEMS: Array<{ id: AppView; label: string; icon: typeof LayoutGrid }> = [
  { id: 'workspace', label: 'Workspace', icon: LayoutGrid },
  { id: 'servers', label: 'Servers', icon: Server },
  { id: 'runs', label: 'Runs', icon: History },
  { id: 'templates', label: 'Templates', icon: FileCode2 },
  { id: 'pricing', label: 'Pricing', icon: CreditCard },
  { id: 'settings', label: 'Settings', icon: Settings },
];

const WORKFLOW_TABS: Array<{ id: WorkflowEditorTab; label: string }> = [
  { id: 'graph', label: 'The Editor' },
  { id: 'settings', label: 'Settings' },
  { id: 'runs', label: 'Runs' },
  { id: 'versions', label: 'Versions' },
];

function formatRelativeSeconds(iso: string | null, nowMs: number): string {
  if (!iso) return 'just now';
  const diffSec = Math.max(0, Math.floor((nowMs - new Date(iso).getTime()) / 1000));
  if (diffSec < 3) return 'just now';
  if (diffSec < 60) return `${diffSec} s ago`;
  const min = Math.floor(diffSec / 60);
  if (min < 60) return `${min} m ago`;
  return `${Math.floor(min / 60)} h ago`;
}

export function TopBar() {
  const view = useReconStore((s) => s.view);
  const setView = useReconStore((s) => s.setView);
  const requestWorkflowExit = useReconStore((s) => s.requestWorkflowExit);
  const workflow = useReconStore((s) => s.workflow);
  const workflowTab = useReconStore((s) => s.workflowTab);
  const setWorkflowTab = useReconStore((s) => s.setWorkflowTab);
  const activeRun = useReconStore((s) => s.activeRun);
  const startingRun = useReconStore((s) => s.startingRun);
  const runWorkflow = useReconStore((s) => s.runWorkflow);
  const stopActiveRun = useReconStore((s) => s.stopActiveRun);
  const setCommandPaletteOpen = useReconStore((s) => s.setCommandPaletteOpen);
  const theme = useReconStore((s) => s.theme);
  const toggleTheme = useReconStore((s) => s.toggleTheme);

  const backendAvailable = useReconStore((s) => s.backendAvailable);
  const deploymentMode = useReconStore((s) => s.deploymentMode);
  const syncStatus = useReconStore((s) => s.syncStatus);
  const lastSavedAt = useReconStore((s) => s.lastSavedAt);
  const pendingOfflineCount = useReconStore((s) => s.pendingOfflineCount);
  const flushOfflineQueue = useReconStore((s) => s.flushOfflineQueue);
  const isSelfHosted = backendAvailable && deploymentMode === 'self-hosted';

  const [menuOpen, setMenuOpen] = useState(false);
  const [runClickPulse, setRunClickPulse] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const menuRef = useRef<HTMLDivElement>(null);
  const runPulseTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (runPulseTimerRef.current !== null) {
        window.clearTimeout(runPulseTimerRef.current);
      }
    };
  }, []);

  const inWorkflow = view === 'workflow' && Boolean(workflow);
  const isWorkflowRunActive =
    inWorkflow &&
    activeRun?.workflowId === workflow?.id &&
    (activeRun?.status === 'running' || activeRun?.status === 'paused');

  // Tick relative "Saved to cloud · Xs ago" label softly every 5s
  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 5000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    setMenuOpen(false);
  }, [view]);

  useEffect(() => {
    if (!menuOpen) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    window.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [menuOpen]);

  return (
    <header
      className="h-12 shrink-0 flex items-center justify-between gap-2 md:grid md:grid-cols-[1fr_auto_1fr] md:gap-3 px-3 sm:px-4 border-b border-[var(--rf-line)] bg-[var(--rf-panel)] relative z-40"
      role="banner"
    >
      {/* Zone 1: Hamburger (when workflow is open) + Brand Wordmark */}
      <div className="flex items-center gap-2 shrink-0 relative justify-self-start min-w-0" ref={menuRef}>
        <button
          type="button"
          onClick={() => setMenuOpen((o) => !o)}
          aria-label="Open navigation menu"
          aria-expanded={menuOpen}
          aria-haspopup="menu"
          data-testid="topbar-hamburger"
          title="Workspace & global navigation"
          className={`p-1.5 -ml-1 rounded-md border transition-colors ${inWorkflow ? '' : 'md:hidden'} ${
            menuOpen
              ? 'border-[var(--rf-accent)]/60 bg-[var(--rf-panel2)] text-[var(--rf-fg)]'
              : 'border-transparent text-[var(--rf-mut)] hover:text-[var(--rf-fg)] hover:bg-[var(--rf-panel2)]'
          }`}
        >
          {menuOpen ? <X className="w-4 h-4" aria-hidden="true" /> : <Menu className="w-4 h-4" aria-hidden="true" />}
        </button>

        <button
          type="button"
          onClick={() => (inWorkflow ? requestWorkflowExit('workspace') : setView('workspace'))}
          className="text-[15px] font-semibold tracking-tight text-[var(--rf-fg)] whitespace-nowrap shrink-0 hover:text-[var(--rf-accent)] transition-colors focus-visible:outline-2 focus-visible:outline-[var(--rf-accent)] rounded"
        >
          ReconFlow
        </button>
        <button
          type="button"
          onClick={() => setView('pricing')}
          title="View edition and plans"
          data-testid="topbar-edition-badge"
          className="hidden sm:inline-flex items-center px-1.5 py-0.5 rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] font-mono text-[9.5px] uppercase tracking-wider text-[var(--rf-mut)] hover:text-[var(--rf-fg)] hover:border-[var(--rf-accent)]/60 transition-colors"
        >
          Community
        </button>

        {menuOpen && (
          <div
            role="menu"
            aria-label="Global navigation"
            data-testid="hamburger-menu"
            className="absolute left-0 top-[calc(100%+8px)] w-52 rounded-lg border border-[var(--rf-line)] bg-[var(--rf-panel)] shadow-2xl py-1.5 z-50"
          >
            <div className="px-3 py-1 font-mono text-[10px] uppercase tracking-wider text-[var(--rf-mut)]">
              Navigation
            </div>
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMenuOpen(false);
                    if (inWorkflow) requestWorkflowExit(item.id);
                    else setView(item.id);
                  }}
                  className={`w-full px-3 py-2 flex items-center gap-2.5 text-left text-[13px] transition-colors ${
                    view === item.id && !inWorkflow
                      ? 'bg-[var(--rf-panel2)] text-[var(--rf-fg)] font-medium'
                      : 'text-[var(--rf-fg)] hover:bg-[var(--rf-panel2)]'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5 text-[var(--rf-mut)] shrink-0" aria-hidden="true" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Zone 2: Workflow Tabs (when workflow is open) OR Primary Global Navigation */}
      {inWorkflow ? (
        <nav
          data-testid="workflow-center-nav"
          className="flex items-center gap-1 overflow-x-auto justify-self-center"
          role="tablist"
          aria-label="Workflow views"
        >
          {WORKFLOW_TABS.map((t) => {
            const active = workflowTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setWorkflowTab(t.id)}
                className={`px-3.5 py-1.5 text-[13px] font-medium rounded-md whitespace-nowrap shrink-0 transition-colors ${
                  active
                    ? 'bg-[var(--rf-panel2)] text-[var(--rf-fg)]'
                    : 'text-[var(--rf-mut)] hover:text-[var(--rf-fg)] hover:bg-[var(--rf-panel2)]/50'
                }`}
              >
                {t.label}
              </button>
            );
          })}
        </nav>
      ) : (
        <nav
          data-testid="primary-center-nav"
          className="hidden md:flex items-center gap-1 overflow-x-auto justify-self-center"
          role="tablist"
          aria-label="Primary navigation"
        >
          {NAV_ITEMS.map((item) => {
            const active = view === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setView(item.id)}
                className={`px-3 py-1.5 text-[13px] font-medium rounded-md whitespace-nowrap shrink-0 transition-colors ${
                  active
                    ? 'bg-[var(--rf-panel2)] text-[var(--rf-fg)]'
                    : 'text-[var(--rf-mut)] hover:text-[var(--rf-fg)] hover:bg-[var(--rf-panel2)]/50'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </nav>
      )}

      {/* Zone 3: Cloud Autosave Indicator + Contextual Action (NO "New workflow" in TopBar) */}
      <div className="flex items-center gap-2.5 shrink-0 justify-self-end min-w-0">
        {/* Cloud autosave status indicator */}
        <div
          data-testid="cloud-sync-status"
          aria-live="polite"
          className="hidden sm:inline-flex items-center gap-1.5 px-2 py-1 rounded text-[11.5px] font-mono text-[var(--rf-mut)] whitespace-nowrap"
        >
          {syncStatus === 'saving' && (
            <>
              <Loader2 className="w-3 h-3 animate-spin text-[var(--rf-accent)]" aria-hidden="true" />
              <span>Saving…</span>
            </>
          )}
          {syncStatus === 'saved' && (
            <>
              {isSelfHosted ? (
                <HardDrive className="w-3.5 h-3.5 text-[var(--rf-ok)]" aria-hidden="true" />
              ) : (
                <Cloud className="w-3.5 h-3.5 text-[var(--rf-ok)]" aria-hidden="true" />
              )}
              <span
                title={
                  isSelfHosted
                    ? 'Draft automatically saved to your self-hosted server volume (versions are created on run or checkpoint)'
                    : backendAvailable
                      ? 'Draft automatically synced to ReconFlow cloud (versions are created on run or checkpoint)'
                      : 'Draft saved locally in your browser (versions are created on run or checkpoint)'
                }
              >
                {isSelfHosted
                  ? 'Draft saved to server'
                  : backendAvailable
                    ? 'Draft saved to cloud'
                    : 'Draft saved locally'}
                {lastSavedAt ? ` · ${formatRelativeSeconds(lastSavedAt, nowMs)}` : ''}
              </span>
            </>
          )}
          {syncStatus === 'offline' && (
            <button
              type="button"
              onClick={() => void flushOfflineQueue()}
              className="inline-flex items-center gap-1.5 text-[var(--rf-warn)] hover:underline"
              title="Click to retry syncing queued offline changes"
            >
              <CloudOff className="w-3.5 h-3.5" aria-hidden="true" />
              <span>
                Offline, will retry{pendingOfflineCount > 0 ? ` (${pendingOfflineCount})` : ''}
              </span>
            </button>
          )}
          {syncStatus === 'conflict' && (
            <>
              <AlertTriangle className="w-3.5 h-3.5 text-[var(--rf-warn)]" aria-hidden="true" />
              <span className="text-[var(--rf-warn)]">Updated in another tab</span>
            </>
          )}
          {syncStatus === 'idle' && (
            <>
              <Check className="w-3 h-3 text-[var(--rf-ok)]" aria-hidden="true" />
              <span>
                {isSelfHosted
                  ? 'Draft saved to server'
                  : backendAvailable
                    ? 'Draft saved to cloud'
                    : 'Draft saved locally'}
              </span>
            </>
          )}
        </div>

        {inWorkflow ? (
          isWorkflowRunActive ? (
            <button
              type="button"
              data-testid="stop-workflow-btn"
              onClick={() => void stopActiveRun()}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-[13px] font-medium rounded-md bg-[var(--rf-bad)] text-white hover:brightness-110 active:scale-[0.96] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--rf-bad)]/60 cursor-pointer transition-all duration-150 whitespace-nowrap shrink-0"
            >
              <Square className="w-3.5 h-3.5 fill-current" aria-hidden="true" />
              Stop run
            </button>
          ) : (
            <button
              type="button"
              data-testid="run-workflow-btn"
              data-state={startingRun ? 'starting' : runClickPulse ? 'clicked' : 'idle'}
              aria-busy={startingRun}
              disabled={startingRun}
              onClick={() => {
                setRunClickPulse(true);
                if (runPulseTimerRef.current !== null) {
                  window.clearTimeout(runPulseTimerRef.current);
                }
                runPulseTimerRef.current = window.setTimeout(() => {
                  setRunClickPulse(false);
                  runPulseTimerRef.current = null;
                }, 260);
                void runWorkflow({ mode: 'all' });
              }}
              className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 text-[13px] font-medium rounded-md bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--rf-accent)]/60 focus-visible:ring-offset-1 focus-visible:ring-offset-[var(--rf-panel)] transition-all duration-150 whitespace-nowrap shrink-0 ${
                startingRun
                  ? 'opacity-90 cursor-wait ring-2 ring-[var(--rf-accent)]/45'
                  : runClickPulse
                    ? 'scale-[0.96] brightness-110 ring-2 ring-[var(--rf-accent)]/50 cursor-pointer'
                    : 'hover:brightness-105 active:scale-[0.96] cursor-pointer'
              }`}
            >
              {startingRun ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                  Starting…
                </>
              ) : (
                <>
                  <Play className="w-3.5 h-3.5 fill-current" aria-hidden="true" />
                  Run workflow
                </>
              )}
            </button>
          )
        ) : (
          <div className="flex items-center gap-1.5 shrink-0">
            <ThemeToggleButton
              theme={theme}
              onToggle={toggleTheme}
              className="p-1.5 rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[var(--rf-mut)] hover:text-[var(--rf-fg)] hover:border-[var(--rf-accent)]/60 transition-colors"
            />
            <button
              type="button"
              onClick={() => setCommandPaletteOpen(true)}
              title="Jump to workflow or action (Ctrl+K)"
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[12px] font-mono rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[var(--rf-mut)] hover:text-[var(--rf-fg)] hover:border-[var(--rf-accent)]/60 transition-colors whitespace-nowrap shrink-0"
            >
              <Command className="w-3.5 h-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">Ctrl+K</span>
            </button>
          </div>
        )}
      </div>
    </header>
  );
}
