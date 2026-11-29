import { useEffect, useMemo, useState, type ReactNode } from 'react';
import Editor from '@monaco-editor/react';
import { Play, FastForward, Trash2, Terminal, CheckCircle2, AlertTriangle, Code2 } from 'lucide-react';
import { getNodePlugin } from '../shared/nodes';
import { JS_SNIPPETS } from '../shared/nodes/transformNodes';
import { renderCommandPreview } from '../shared/safeCommand';
import { runJsInBrowserSandbox } from '../shared/jsSandbox';
import type { ReconItem } from '../shared/types';
import { useReconStore } from '../store/useReconStore';

const SAMPLE_JS_INPUT: ReconItem[] = [
  {
    key: 'url:https://api.example.com/v1/users?id=42&role=admin',
    kind: 'url',
    value: 'https://api.example.com/v1/users?id=42&role=admin',
    rootDomain: 'example.com',
    source: 'gau',
    sources: ['gau'],
    firstSeen: new Date().toISOString(),
  },
  {
    key: 'url:https://app.example.com/assets/main.bundle.js',
    kind: 'url',
    value: 'https://app.example.com/assets/main.bundle.js',
    rootDomain: 'example.com',
    source: 'gau',
    sources: ['gau'],
    firstSeen: new Date().toISOString(),
  },
  {
    key: 'url:https://staging.example.com/.git/config',
    kind: 'url',
    value: 'https://staging.example.com/.git/config',
    rootDomain: 'example.com',
    source: 'gau',
    sources: ['gau'],
    firstSeen: new Date().toISOString(),
  },
  {
    key: 'url:https://app.example.com/logo.png',
    kind: 'url',
    value: 'https://app.example.com/logo.png',
    rootDomain: 'example.com',
    source: 'gau',
    sources: ['gau'],
    firstSeen: new Date().toISOString(),
  },
];

export function NodeInspector({ headerAction }: { headerAction?: ReactNode }) {
  const workflow = useReconStore((s) => s.workflow);
  const selectedNodeId = useReconStore((s) => s.selectedNodeId);
  const servers = useReconStore((s) => s.servers);
  const activeRun = useReconStore((s) => s.activeRun);
  const theme = useReconStore((s) => s.theme);
  const updateNodeConfig = useReconStore((s) => s.updateNodeConfig);
  const updateNodeServer = useReconStore((s) => s.updateNodeServer);
  const updateNodeLabel = useReconStore((s) => s.updateNodeLabel);
  const deleteNode = useReconStore((s) => s.deleteNode);
  const setView = useReconStore((s) => s.setView);
  const runWorkflow = useReconStore((s) => s.runWorkflow);

  const [jsTestOutput, setJsTestOutput] = useState<{ ok: boolean; text: string; ms?: number } | null>(null);
  const [jsTesting, setJsTesting] = useState(false);

  const node = useMemo(
    () => workflow?.nodes.find((n) => n.id === selectedNodeId) ?? null,
    [workflow, selectedNodeId],
  );
  const plugin = node ? getNodePlugin(node.data.type) : undefined;

  useEffect(() => {
    setJsTestOutput(null);
  }, [selectedNodeId]);

  const commandPreview = useMemo(() => {
    if (!node || !plugin) return '';
    if (!plugin.buildCommand) {
      return `# ${plugin.category.toLowerCase()} node (${plugin.type}) — runs locally in workflow engine`;
    }
    try {
      const parsed = plugin.configSchema.safeParse(node.data.config);
      if (!parsed.success) {
        return `# Config invalid: ${parsed.error.issues[0]?.message ?? 'check fields'}`;
      }
      const targetNode = workflow?.nodes.find((n) => n.data.type === 'target');
      const firstDomain =
        String(targetNode?.data.config.targets ?? 'example.com')
          .split(/[\n,;]+/)[0]
          ?.trim()
          .replace(/^\*\./, '') || 'example.com';

      const sampleInput: ReconItem[] = [
        {
          key: `domain:${firstDomain}`,
          kind: 'domain',
          value: firstDomain,
          rootDomain: firstDomain,
          source: 'target',
          sources: ['target'],
          firstSeen: new Date().toISOString(),
        },
      ];
      const cmd = plugin.buildCommand(parsed.data, sampleInput);
      return renderCommandPreview(cmd);
    } catch (err) {
      return `# ${err instanceof Error ? err.message : 'Unable to build command preview'}`;
    }
  }, [node, plugin, workflow]);

  if (!node || !plugin) {
    return (
      <aside className="w-full h-full border-l border-[var(--rf-line)] bg-[var(--rf-panel)] p-3.5 overflow-y-auto" aria-label="Node inspector">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-[14px] font-semibold text-[var(--rf-fg)]">Inspector</h2>
          {headerAction}
        </div>
        <p className="mt-1.5 text-[12.5px] text-[var(--rf-mut)] leading-relaxed">
          Select a node on the canvas to configure its parameters, bind a server credential, preview its SafeCommand, or run it in isolation.
        </p>
        <div className="mt-5 pt-4 border-t border-[var(--rf-line)] space-y-2 text-[12px] text-[var(--rf-mut)]">
          <div className="font-mono text-[11px] uppercase tracking-wider">Shortcuts</div>
          <div className="flex justify-between"><span>Save workflow</span><kbd className="font-mono text-[11px] px-1.5 py-0.5 rounded bg-[var(--rf-panel2)] text-[var(--rf-fg)]">Ctrl+S</kbd></div>
          <div className="flex justify-between"><span>Run workflow</span><kbd className="font-mono text-[11px] px-1.5 py-0.5 rounded bg-[var(--rf-panel2)] text-[var(--rf-fg)]">Ctrl+Enter</kbd></div>
          <div className="flex justify-between"><span>Command palette</span><kbd className="font-mono text-[11px] px-1.5 py-0.5 rounded bg-[var(--rf-panel2)] text-[var(--rf-fg)]">Ctrl+K</kbd></div>
          <div className="flex justify-between"><span>Undo / Redo</span><kbd className="font-mono text-[11px] px-1.5 py-0.5 rounded bg-[var(--rf-panel2)] text-[var(--rf-fg)]">Ctrl+Z</kbd></div>
          <div className="flex justify-between"><span>Copy / Paste node</span><kbd className="font-mono text-[11px] px-1.5 py-0.5 rounded bg-[var(--rf-panel2)] text-[var(--rf-fg)]">Ctrl+C/V</kbd></div>
          <div className="flex justify-between"><span>Delete selected</span><kbd className="font-mono text-[11px] px-1.5 py-0.5 rounded bg-[var(--rf-panel2)] text-[var(--rf-fg)]">Del</kbd></div>
        </div>
      </aside>
    );
  }

  const boundServer = node.data.serverId ? servers.find((s) => s.id === node.data.serverId) : null;
  const toolBinary = plugin.tool?.binary;
  const toolInfo = boundServer && toolBinary ? boundServer.tools[toolBinary] : undefined;
  const configValidation = plugin.configSchema.safeParse(node.data.config);

  const handleJsTestRun = async () => {
    setJsTesting(true);
    setJsTestOutput(null);
    try {
      // Pull last real upstream items if available, otherwise deterministic sample URLs
      const upstreamEdges = workflow?.edges.filter((e) => e.target === node.id) ?? [];
      let realInput: ReconItem[] = [];
      if (activeRun) {
        for (const e of upstreamEdges) {
          const upstreamItems = activeRun.nodeResults[e.source]?.items;
          if (upstreamItems) realInput = realInput.concat(upstreamItems);
        }
      }
      const inputToUse = realInput.length > 0 ? realInput : SAMPLE_JS_INPUT;
      const res = await runJsInBrowserSandbox(String(node.data.config.code ?? ''), {
        items: inputToUse,
        timeoutMs: Number(node.data.config.timeoutMs ?? 5000),
      });
      setJsTestOutput({
        ok: true,
        ms: res.durationMs,
        text: `${res.items.length} item(s) returned from ${inputToUse.length} input(s):\n${res.items
          .slice(0, 6)
          .map((i) => `- ${i.value}${i.metadata?.params ? ` [params: ${i.metadata.params.join(', ')}]` : ''}`)
          .join('\n')}`,
      });
    } catch (err) {
      setJsTestOutput({
        ok: false,
        text: err instanceof Error ? err.message : 'Sandbox execution failed',
      });
    } finally {
      setJsTesting(false);
    }
  };

  return (
    <aside className="w-full h-full border-l border-[var(--rf-line)] bg-[var(--rf-panel)] p-3.5 overflow-y-auto flex flex-col gap-3.5" aria-label="Node inspector">
      {/* Header */}
      <div>
        <div className="flex items-center justify-between gap-1.5">
          <span className="font-mono text-[10.5px] uppercase tracking-wider text-[var(--rf-mut)] truncate">
            {plugin.category} · {plugin.type}
          </span>
          <div className="flex items-center gap-0.5 shrink-0">
            <button
              type="button"
              onClick={() => deleteNode(node.id)}
              title={`Delete ${node.data.label}`}
              aria-label={`Delete ${node.data.label}`}
              className="p-1 rounded text-[var(--rf-mut)] hover:text-[var(--rf-bad)] hover:bg-[var(--rf-panel2)] transition-colors"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
            {headerAction}
          </div>
        </div>
        <input
          type="text"
          aria-label="Node label"
          value={node.data.label}
          onChange={(e) => updateNodeLabel(node.id, e.target.value)}
          className="mt-1 w-full bg-transparent font-mono text-[15px] font-semibold text-[var(--rf-fg)] border-b border-transparent hover:border-[var(--rf-line)] focus:border-[var(--rf-accent)] focus:outline-none pb-0.5"
        />
        <p className="mt-1 text-[12px] text-[var(--rf-mut)] leading-snug">{plugin.description}</p>
      </div>

      {/* Bound Server Selector */}
      {plugin.requiresServer && (
        <div className="pt-2 border-t border-[var(--rf-line)]">
          <label className="block text-[11.5px] font-medium text-[var(--rf-mut)] mb-1">
            Execution server (BYOS)
            <select
              aria-label="Run on server"
              value={node.data.serverId ?? ''}
              onChange={(e) => {
                if (e.target.value === '__add__') {
                  setView('servers');
                  return;
                }
                updateNodeServer(node.id, e.target.value || null);
              }}
              className="mt-1 block w-full rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-2.5 py-1.5 text-[12.5px] font-mono text-[var(--rf-fg)] focus:border-[var(--rf-accent)] focus:outline-none"
            >
              <option value="">Choose a server...</option>
              {servers.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} ({s.host})
                </option>
              ))}
              <option value="__add__">+ Add new server...</option>
            </select>
          </label>
          {boundServer && toolBinary && (
            <div className="mt-1.5 flex items-start gap-1.5 text-[11.5px]">
              {toolInfo?.installed ? (
                <>
                  <CheckCircle2 className="w-3.5 h-3.5 text-[var(--rf-ok)] shrink-0 mt-0.5" aria-hidden="true" />
                  <span className="text-[var(--rf-mut)]">
                    <span className="font-mono text-[var(--rf-fg)]">{toolBinary} {toolInfo.version}</span> installed on {boundServer.name}.
                  </span>
                </>
              ) : (
                <>
                  <AlertTriangle className="w-3.5 h-3.5 text-[var(--rf-warn)] shrink-0 mt-0.5" aria-hidden="true" />
                  <span className="text-[var(--rf-mut)]">
                    <span className="font-mono text-[var(--rf-fg)]">{toolBinary}</span> not cached on {boundServer.name}. Auto-install will run before execution.
                  </span>
                </>
              )}
            </div>
          )}
        </div>
      )}

      {/* Validation error banner */}
      {!configValidation.success && (
        <div className="rounded-md border border-[var(--rf-bad)]/50 bg-[var(--rf-bad)]/10 px-2.5 py-2 text-[12px] text-[var(--rf-bad)]">
          {configValidation.error.issues[0]?.message}
        </div>
      )}

      {/* Auto-driven Config Form */}
      <div className="pt-2 border-t border-[var(--rf-line)] space-y-2.5">
        {plugin.fields.map((field) => {
          const val = node.data.config[field.key];
          if (field.type === 'code') {
            return (
              <div key={field.key} className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[11.5px] font-medium text-[var(--rf-mut)] flex items-center gap-1">
                    <Code2 className="w-3.5 h-3.5" aria-hidden="true" />
                    {field.label}
                  </span>
                  <select
                    aria-label="Load JavaScript snippet"
                    defaultValue=""
                    onChange={(e) => {
                      const snip = JS_SNIPPETS.find((s) => s.id === e.target.value);
                      if (snip) updateNodeConfig(node.id, { [field.key]: snip.code });
                      e.target.value = '';
                    }}
                    className="rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] px-1.5 py-0.5 text-[11px] text-[var(--rf-fg)]"
                  >
                    <option value="">Insert snippet...</option>
                    {JS_SNIPPETS.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="h-[210px] rounded-md overflow-hidden border border-[var(--rf-line)]">
                  <Editor
                    height="210px"
                    defaultLanguage="javascript"
                    theme={theme === 'dark' ? 'vs-dark' : 'light'}
                    value={String(val ?? '')}
                    onChange={(next) => updateNodeConfig(node.id, { [field.key]: next ?? '' })}
                    options={{
                      minimap: { enabled: false },
                      fontSize: 12,
                      fontFamily: "'IBM Plex Mono', monospace",
                      lineNumbers: 'on',
                      scrollBeyondLastLine: false,
                      tabSize: 2,
                      wordWrap: 'on',
                    }}
                  />
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] text-[var(--rf-mut)] font-mono">
                    items, $input, $node, $env, helpers
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleJsTestRun()}
                    disabled={jsTesting}
                    className="px-2.5 py-1 rounded border border-[var(--rf-line)] bg-[var(--rf-panel2)] text-[11.5px] font-medium text-[var(--rf-fg)] hover:border-[var(--rf-accent)] transition-colors"
                  >
                    {jsTesting ? 'Running...' : 'Test run'}
                  </button>
                </div>
                {jsTestOutput && (
                  <pre
                    className={`rounded-md p-2 text-[11px] font-mono whitespace-pre-wrap overflow-x-auto border ${
                      jsTestOutput.ok
                        ? 'bg-[var(--rf-code)] text-[var(--rf-code-fg)] border-[var(--rf-ok)]/40'
                        : 'bg-[var(--rf-bad)]/10 text-[var(--rf-bad)] border-[var(--rf-bad)]/40'
                    }`}
                  >
                    {jsTestOutput.ms !== undefined ? `[sandbox ${jsTestOutput.ms}ms]\n` : ''}
                    {jsTestOutput.text}
                  </pre>
                )}
              </div>
            );
          }

          if (field.type === 'boolean') {
            return (
              <label key={field.key} className="flex items-center gap-2 text-[12.5px] text-[var(--rf-fg)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(val)}
                  onChange={(e) => updateNodeConfig(node.id, { [field.key]: e.target.checked })}
                  className="rounded border-[var(--rf-line)] accent-[var(--rf-accent)]"
                />
                <span>{field.label}</span>
              </label>
            );
          }

          if (field.type === 'select') {
            return (
              <label key={field.key} className="block text-[11.5px] font-medium text-[var(--rf-mut)]">
                {field.label}
                <select
                  value={String(val ?? '')}
                  onChange={(e) => updateNodeConfig(node.id, { [field.key]: e.target.value })}
                  className="mt-1 block w-full rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-2.5 py-1.5 text-[12.5px] text-[var(--rf-fg)] focus:border-[var(--rf-accent)] focus:outline-none"
                >
                  {(field.options ?? []).map((opt) => (
                    <option key={opt} value={opt}>
                      {opt}
                    </option>
                  ))}
                </select>
              </label>
            );
          }

          if (field.type === 'textarea') {
            return (
              <label key={field.key} className="block text-[11.5px] font-medium text-[var(--rf-mut)]">
                {field.label}
                <textarea
                  rows={3}
                  value={String(val ?? '')}
                  placeholder={field.placeholder}
                  onChange={(e) => updateNodeConfig(node.id, { [field.key]: e.target.value })}
                  className="mt-1 block w-full rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-2.5 py-1.5 font-mono text-[12px] text-[var(--rf-fg)] focus:border-[var(--rf-accent)] focus:outline-none resize-y"
                />
                {field.help && <span className="mt-0.5 block text-[11px] text-[var(--rf-mut)] font-normal">{field.help}</span>}
              </label>
            );
          }

          return (
            <label key={field.key} className="block text-[11.5px] font-medium text-[var(--rf-mut)]">
              {field.label}
              <input
                type={field.type === 'number' ? 'number' : 'text'}
                min={field.min}
                max={field.max}
                value={val === undefined || val === null ? '' : String(val)}
                placeholder={field.placeholder}
                onChange={(e) =>
                  updateNodeConfig(node.id, {
                    [field.key]: field.type === 'number' ? Number(e.target.value) : e.target.value,
                  })
                }
                className="mt-1 block w-full rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-2.5 py-1.5 font-mono text-[12px] text-[var(--rf-fg)] focus:border-[var(--rf-accent)] focus:outline-none"
              />
            </label>
          );
        })}
      </div>

      {/* SafeCommand Preview */}
      <div className="pt-2 border-t border-[var(--rf-line)]">
        <div className="flex items-center gap-1.5 text-[11px] font-mono uppercase tracking-wider text-[var(--rf-mut)] mb-1.5">
          <Terminal className="w-3 h-3" aria-hidden="true" />
          SafeCommand preview
        </div>
        <pre className="rounded-md bg-[var(--rf-code)] text-[var(--rf-code-fg)] p-2.5 font-mono text-[11.5px] leading-relaxed overflow-x-auto whitespace-pre-wrap break-all">
          {commandPreview}
        </pre>
      </div>

      {/* Per-Node Execution Controls */}
      <div className="pt-2 border-t border-[var(--rf-line)] flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => void runWorkflow({ mode: 'single_node', targetNodeId: node.id })}
          className="flex-1 inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[12px] font-medium text-[var(--rf-fg)] hover:border-[var(--rf-accent)] transition-colors whitespace-nowrap"
        >
          <Play className="w-3 h-3" aria-hidden="true" />
          Run node
        </button>
        <button
          type="button"
          onClick={() => void runWorkflow({ mode: 'from_node', targetNodeId: node.id })}
          className="flex-1 inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[12px] font-medium text-[var(--rf-fg)] hover:border-[var(--rf-accent)] transition-colors whitespace-nowrap"
        >
          <FastForward className="w-3 h-3" aria-hidden="true" />
          Run from here
        </button>
      </div>
    </aside>
  );
}
