import { useEffect, useMemo, useRef, useState } from 'react';
import { Search } from 'lucide-react';
import { ALL_NODE_PLUGINS } from '../shared/nodes';
import { useReconStore } from '../store/useReconStore';

interface PaletteAction {
  id: string;
  group: string;
  label: string;
  detail: string;
  run: () => void;
}

export function CommandPalette() {
  const open = useReconStore((s) => s.commandPaletteOpen);
  const view = useReconStore((s) => s.view);
  const workflow = useReconStore((s) => s.workflow);
  const servers = useReconStore((s) => s.servers);
  const templates = useReconStore((s) => s.templates);
  const workflowSummaries = useReconStore((s) => s.workflowSummaries);
  const setOpen = useReconStore((s) => s.setCommandPaletteOpen);
  const setNewWorkflowModalOpen = useReconStore((s) => s.setNewWorkflowModalOpen);
  const openWorkflow = useReconStore((s) => s.openWorkflow);
  const createWorkflow = useReconStore((s) => s.createWorkflow);
  const addNode = useReconStore((s) => s.addNode);
  const setView = useReconStore((s) => s.setView);
  const setSelectedServerId = useReconStore((s) => s.setSelectedServerId);
  const runWorkflow = useReconStore((s) => s.runWorkflow);
  const autoLayout = useReconStore((s) => s.autoLayout);

  const [query, setQuery] = useState('');
  const [idx, setIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setQuery('');
      setIdx(0);
      setTimeout(() => inputRef.current?.focus(), 10);
    }
  }, [open]);

  const actions = useMemo<PaletteAction[]>(() => {
    const list: PaletteAction[] = [
      {
        id: 'nav-workspace',
        group: 'Workspace',
        label: 'Jump to Workspace Dashboard',
        detail: 'View all workflows, live progress, and server load',
        run: () => setView('workspace'),
      },
    ];

    // Requirement 5: "New workflow" is only offered on the Workspace page.
    if (view === 'workspace') {
      list.push({
        id: 'act-new-wf',
        group: 'Workspace',
        label: 'New workflow',
        detail: 'Create a blank or template-based recon workflow',
        run: () => setNewWorkflowModalOpen(true),
      });
    }

    for (const wf of workflowSummaries) {
      list.push({
        id: `wf-${wf.id}`,
        group: 'Workflows',
        label: `Open workflow: ${wf.name}`,
        detail: `${wf.targetLabel || 'no target'} · ${wf.displayStatus}`,
        run: () => void openWorkflow(wf.id, 'graph'),
      });
    }

    if (workflow) {
      list.push(
        {
          id: 'act-run',
          group: 'Editor',
          label: 'Run active workflow',
          detail: 'Validate DAG and execute all nodes',
          run: () => void runWorkflow({ mode: 'all' }),
        },
        {
          id: 'act-layout',
          group: 'Editor',
          label: 'Auto-layout canvas',
          detail: 'Arrange nodes left-to-right by DAG layer',
          run: () => autoLayout(),
        },
      );
    }

    list.push(
      {
        id: 'nav-servers',
        group: 'Navigate',
        label: 'Jump to Servers',
        detail: 'Manage BYOS SSH credentials and onboarding',
        run: () => setView('servers'),
      },
      {
        id: 'nav-runs',
        group: 'Navigate',
        label: 'Jump to Runs',
        detail: 'Inspect run history and diffs',
        run: () => setView('runs'),
      },
      {
        id: 'nav-templates',
        group: 'Navigate',
        label: 'Jump to Templates',
        detail: 'Browse reconnaissance pipeline blueprints',
        run: () => setView('templates'),
      },
      {
        id: 'nav-settings',
        group: 'Navigate',
        label: 'Jump to Workspace Settings',
        detail: 'Recovery key, rate limits, connector lines, and audit log',
        run: () => setView('settings'),
      },
    );

    if (workflow) {
      for (const p of ALL_NODE_PLUGINS) {
        list.push({
          id: `add-${p.type}`,
          group: `Add ${p.category} node`,
          label: `Add ${p.label}`,
          detail: p.description,
          run: () => {
            setView('workflow');
            addNode(p.type);
          },
        });
      }
    }

    for (const s of servers) {
      list.push({
        id: `srv-${s.id}`,
        group: 'Servers',
        label: s.name,
        detail: `${s.username}@${s.host}:${s.port} (${s.status})`,
        run: () => {
          setSelectedServerId(s.id);
          setView('servers');
        },
      });
    }

    for (const t of templates) {
      list.push({
        id: `tpl-${t.id}`,
        group: 'Templates',
        label: `Create from template: ${t.name}`,
        detail: t.description,
        run: () => {
          void createWorkflow({
            name: t.name,
            description: t.description,
            templateId: t.id,
          }).then((wf) => openWorkflow(wf.id, 'graph'));
        },
      });
    }

    return list;
  }, [
    view,
    workflow,
    workflowSummaries,
    servers,
    templates,
    openWorkflow,
    createWorkflow,
    setNewWorkflowModalOpen,
    runWorkflow,
    autoLayout,
    setView,
    addNode,
    setSelectedServerId,
  ]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return actions.slice(0, 14);
    return actions
      .filter(
        (a) =>
          a.label.toLowerCase().includes(q) ||
          a.detail.toLowerCase().includes(q) ||
          a.group.toLowerCase().includes(q),
      )
      .slice(0, 14);
  }, [actions, query]);

  if (!open) return null;

  const execute = (a: PaletteAction | undefined) => {
    if (!a) return;
    setOpen(false);
    a.run();
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/60 flex items-start justify-center pt-[12vh] p-4"
      onClick={() => setOpen(false)}
      role="dialog"
      aria-modal="true"
      aria-label="Command palette"
    >
      <div
        className="w-full max-w-xl rounded-lg border border-[var(--rf-line)] bg-[var(--rf-panel)] overflow-hidden shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-3.5 py-2.5 border-b border-[var(--rf-line)] flex items-center gap-2.5">
          <Search className="w-4 h-4 text-[var(--rf-mut)] shrink-0" aria-hidden="true" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setIdx(0);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setOpen(false);
              else if (e.key === 'ArrowDown') {
                e.preventDefault();
                setIdx((i) => Math.min(filtered.length - 1, i + 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setIdx((i) => Math.max(0, i - 1));
              } else if (e.key === 'Enter') {
                e.preventDefault();
                execute(filtered[idx]);
              }
            }}
            placeholder="Jump to a workflow, add a node, switch server, or run..."
            aria-label="Command search"
            className="flex-1 bg-transparent text-[13.5px] text-[var(--rf-fg)] focus:outline-none"
          />
          <kbd className="font-mono text-[11px] text-[var(--rf-mut)]">ESC</kbd>
        </div>

        <div className="max-h-80 overflow-y-auto divide-y divide-[var(--rf-line)]">
          {filtered.length === 0 ? (
            <div className="p-5 text-center text-[12.5px] text-[var(--rf-mut)]">No matching commands.</div>
          ) : (
            filtered.map((item, i) => (
              <button
                key={item.id}
                type="button"
                onClick={() => execute(item)}
                onMouseEnter={() => setIdx(i)}
                className={`w-full text-left px-3.5 py-2 flex items-center justify-between gap-3 transition-colors ${
                  i === idx ? 'bg-[var(--rf-panel2)]' : ''
                }`}
              >
                <div className="min-w-0">
                  <div className="text-[13px] font-medium text-[var(--rf-fg)] truncate">{item.label}</div>
                  <div className="text-[11.5px] text-[var(--rf-mut)] truncate">{item.detail}</div>
                </div>
                <span className="font-mono text-[10.5px] text-[var(--rf-mut)] shrink-0">{item.group}</span>
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
