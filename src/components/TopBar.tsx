import { useEffect, useRef, useState } from 'react';
import {
  Command,
  FileCode2,
  History,
  LayoutGrid,
  Menu,
  Play,
  Plus,
  Server,
  Settings,
  Square,
  X,
} from 'lucide-react';
import { useReconStore, type AppView, type WorkflowEditorTab } from '../store/useReconStore';

const NAV_ITEMS: Array<{ id: AppView; label: string; icon: typeof LayoutGrid }> = [
  { id: 'workspace', label: 'Workspace', icon: LayoutGrid },
  { id: 'servers', label: 'Servers', icon: Server },
  { id: 'runs', label: 'Runs', icon: History },
  { id: 'templates', label: 'Templates', icon: FileCode2 },
  { id: 'settings', label: 'Settings', icon: Settings },
];

const WORKFLOW_TABS: Array<{ id: WorkflowEditorTab; label: string }> = [
  { id: 'graph', label: 'The Editor' },
  { id: 'settings', label: 'Settings' },
  { id: 'runs', label: 'Runs' },
];

export function TopBar() {
  const view = useReconStore((s) => s.view);
  const setView = useReconStore((s) => s.setView);
  const requestWorkflowExit = useReconStore((s) => s.requestWorkflowExit);
  const workflow = useReconStore((s) => s.workflow);
  const workflowTab = useReconStore((s) => s.workflowTab);
  const setWorkflowTab = useReconStore((s) => s.setWorkflowTab);
  const activeRun = useReconStore((s) => s.activeRun);
  const runWorkflow = useReconStore((s) => s.runWorkflow);
  const stopActiveRun = useReconStore((s) => s.stopActiveRun);
  const setNewWorkflowModalOpen = useReconStore((s) => s.setNewWorkflowModalOpen);
  const setCommandPaletteOpen = useReconStore((s) => s.setCommandPaletteOpen);

  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  const inWorkflow = view === 'workflow' && Boolean(workflow);
  const isWorkflowRunActive =
    inWorkflow &&
    activeRun?.workflowId === workflow?.id &&
    (activeRun?.status === 'running' || activeRun?.status === 'paused');

  // Close hamburger menu on route change, Escape, or outside click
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
      className="h-12 shrink-0 flex items-center justify-between gap-6 px-4 border-b border-[var(--rf-line)] bg-[var(--rf-panel)] relative z-40"
      role="banner"
    >
      {/* Zone 1: Hamburger (when workflow is open) + Brand Wordmark */}
      <div className="flex items-center gap-2 shrink-0 relative" ref={menuRef}>
        {inWorkflow && (
          <button
            type="button"
            onClick={() => setMenuOpen((o) => !o)}
            aria-label="Open navigation menu"
            aria-expanded={menuOpen}
            aria-haspopup="menu"
            data-testid="topbar-hamburger"
            title="Workspace & global navigation"
            className={`p-1.5 -ml-1 rounded-md border transition-colors ${
              menuOpen
                ? 'border-[var(--rf-accent)]/60 bg-[var(--rf-panel2)] text-[var(--rf-fg)]'
                : 'border-transparent text-[var(--rf-mut)] hover:text-[var(--rf-fg)] hover:bg-[var(--rf-panel2)]'
            }`}
          >
            {menuOpen ? <X className="w-4 h-4" aria-hidden="true" /> : <Menu className="w-4 h-4" aria-hidden="true" />}
          </button>
        )}

        <button
          type="button"
          onClick={() => (inWorkflow ? requestWorkflowExit('workspace') : setView('workspace'))}
          className="text-[15px] font-semibold tracking-tight text-[var(--rf-fg)] whitespace-nowrap shrink-0 hover:text-[var(--rf-accent)] transition-colors focus-visible:outline-2 focus-visible:outline-[var(--rf-accent)] rounded"
        >
          ReconFlow
        </button>

        {/* Global Navigation Popover Menu (shown from hamburger inside workflow) */}
        {inWorkflow && menuOpen && (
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
                    requestWorkflowExit(item.id, { alwaysPrompt: true });
                  }}
                  className="w-full px-3 py-2 flex items-center gap-2.5 text-left text-[13px] text-[var(--rf-fg)] hover:bg-[var(--rf-panel2)] transition-colors"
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
        <nav className="flex items-center gap-1 overflow-x-auto" role="tablist" aria-label="Workflow views">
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
        <nav className="flex items-center gap-1 overflow-x-auto" role="tablist" aria-label="Primary navigation">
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

      {/* Zone 3: Single Contextual Action */}
      <div className="flex items-center shrink-0">
        {inWorkflow ? (
          isWorkflowRunActive ? (
            <button
              type="button"
              onClick={() => void stopActiveRun()}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-[13px] font-medium rounded-md bg-[var(--rf-bad)] text-white hover:brightness-110 transition-all whitespace-nowrap shrink-0"
            >
              <Square className="w-3.5 h-3.5 fill-current" aria-hidden="true" />
              Stop run
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void runWorkflow({ mode: 'all' })}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-[13px] font-medium rounded-md bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] hover:brightness-105 transition-all whitespace-nowrap shrink-0"
            >
              <Play className="w-3.5 h-3.5 fill-current" aria-hidden="true" />
              Run workflow
            </button>
          )
        ) : view === 'workspace' ? (
          <button
            type="button"
            onClick={() => setCommandPaletteOpen(true)}
            title="Jump to workflow or action (Ctrl+K)"
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[12px] font-mono rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[var(--rf-mut)] hover:text-[var(--rf-fg)] hover:border-[var(--rf-accent)]/60 transition-colors whitespace-nowrap shrink-0"
          >
            <Command className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Ctrl+K</span>
          </button>
        ) : (
          <button
            type="button"
            onClick={() => {
              setView('workspace');
              setNewWorkflowModalOpen(true);
            }}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-[13px] font-medium rounded-md bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] hover:brightness-105 transition-all whitespace-nowrap shrink-0"
          >
            <Plus className="w-3.5 h-3.5" aria-hidden="true" />
            New workflow
          </button>
        )}
      </div>
    </header>
  );
}
