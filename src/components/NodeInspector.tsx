import { useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Code2,
  ExternalLink,
  FastForward,
  FileJson,
  HelpCircle,
  Play,
  Terminal,
  Trash2,
} from 'lucide-react';
import { hashJsCode, TOOL_FIXED_JSON_DOCS } from '../shared/envelope';
import { getNodePlugin } from '../shared/nodes';
import { renderCommandPreview } from '../shared/safeCommand';
import type { ReconItem, ReconNodePlugin } from '../shared/types';
import { useReconStore } from '../store/useReconStore';
import { NodeDocsModal } from './NodeDocsModal';

export function NodeInspector({ headerAction }: { headerAction?: ReactNode }) {
  const workflow = useReconStore((s) => s.workflow);
  const selectedNodeId = useReconStore((s) => s.selectedNodeId);
  const servers = useReconStore((s) => s.servers);
  const updateNodeConfig = useReconStore((s) => s.updateNodeConfig);
  const updateNodeServer = useReconStore((s) => s.updateNodeServer);
  const updateNodeLabel = useReconStore((s) => s.updateNodeLabel);
  const deleteNode = useReconStore((s) => s.deleteNode);
  const setView = useReconStore((s) => s.setView);
  const runWorkflow = useReconStore((s) => s.runWorkflow);
  const fetchToolHelp = useReconStore((s) => s.fetchToolHelp);
  const setJsEditorNodeId = useReconStore((s) => s.setJsEditorNodeId);

  const [docsModalPlugin, setDocsModalPlugin] = useState<ReconNodePlugin | null>(null);
  const [jsonSchemaExpanded, setJsonSchemaExpanded] = useState(false);
  const [toolHelpOutput, setToolHelpOutput] = useState<string | null>(null);
  const [toolHelpLoading, setToolHelpLoading] = useState(false);
  const [toolHelpError, setToolHelpError] = useState<string | null>(null);

  const node = useMemo(
    () => workflow?.nodes.find((n) => n.id === selectedNodeId) ?? null,
    [workflow, selectedNodeId],
  );
  const plugin = node ? getNodePlugin(node.data.type) : undefined;

  useEffect(() => {
    setToolHelpOutput(null);
    setToolHelpError(null);
    setJsonSchemaExpanded(false);
    setDocsModalPlugin(null);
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
          Select a node on the canvas to configure its parameters, open its manual, bind a server credential, or preview its SafeCommand.
        </p>
        <div className="mt-5 pt-4 border-t border-[var(--rf-line)] space-y-2 text-[12px] text-[var(--rf-mut)]">
          <div className="font-mono text-[11px] uppercase tracking-wider">Shortcuts</div>
          <div className="flex justify-between"><span>Run workflow</span><kbd className="font-mono text-[11px] px-1.5 py-0.5 rounded bg-[var(--rf-panel2)] text-[var(--rf-fg)]">Ctrl+Enter</kbd></div>
          <div className="flex justify-between"><span>Command palette</span><kbd className="font-mono text-[11px] px-1.5 py-0.5 rounded bg-[var(--rf-panel2)] text-[var(--rf-fg)]">Ctrl+K</kbd></div>
          <div className="flex justify-between"><span>Undo / Redo</span><kbd className="font-mono text-[11px] px-1.5 py-0.5 rounded bg-[var(--rf-panel2)] text-[var(--rf-fg)]">Ctrl+Z</kbd></div>
          <div className="flex justify-between"><span>Copy / Paste node</span><kbd className="font-mono text-[11px] px-1.5 py-0.5 rounded bg-[var(--rf-panel2)] text-[var(--rf-fg)]">Ctrl+C/V</kbd></div>
          <div className="flex justify-between"><span>Delete selected</span><kbd className="font-mono text-[11px] px-1.5 py-0.5 rounded bg-[var(--rf-panel2)] text-[var(--rf-fg)]">Del</kbd></div>
        </div>
      </aside>
    );
  }

  const renderManLink = (p: ReconNodePlugin) =>
    p.docs.isExternal ? (
      <a
        href={p.docs.man}
        target="_blank"
        rel="noopener noreferrer"
        data-testid="node-man-link"
        title={`Open official ${p.label} documentation`}
        className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] font-mono text-[10.5px] text-[var(--rf-accent)] hover:border-[var(--rf-accent)] shrink-0"
      >
        <span>man</span>
        <ExternalLink className="w-2.5 h-2.5" aria-hidden="true" />
      </a>
    ) : (
      <button
        type="button"
        onClick={() => setDocsModalPlugin(p)}
        data-testid="node-man-link"
        title={`Open ${p.label} documentation`}
        className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] font-mono text-[10.5px] text-[var(--rf-accent)] hover:border-[var(--rf-accent)] shrink-0"
      >
        <span>man</span>
      </button>
    );

  // ---- Compact Inspector for JavaScript Node ----
  if (plugin.type === 'javascript') {
    const code = String(node.data.config.code ?? '');
    const storedState = (node.data.config.validationState as 'valid' | 'invalid' | 'not_run' | undefined) ?? 'not_run';
    const storedHash = typeof node.data.config.validatedCodeHash === 'string' ? node.data.config.validatedCodeHash : '';
    const isStale = storedState === 'valid' && storedHash !== hashJsCode(code);
    const effectiveState: 'valid' | 'invalid' | 'not_run' = isStale ? 'not_run' : storedState;
    const summaryText = plugin.summarizeConfig(node.data.config);

    return (
      <>
        <aside
          className="w-full h-full border-l border-[var(--rf-line)] bg-[var(--rf-panel)] p-3.5 overflow-y-auto flex flex-col gap-3.5"
          aria-label="Node inspector"
          data-testid="js-compact-inspector"
        >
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

            <div className="mt-1.5 flex items-center gap-2">
              <input
                type="text"
                aria-label="Node label"
                value={node.data.label}
                onChange={(e) => updateNodeLabel(node.id, e.target.value)}
                className="flex-1 min-w-0 bg-transparent font-mono text-[15px] font-semibold text-[var(--rf-fg)] border-b border-transparent hover:border-[var(--rf-line)] focus:border-[var(--rf-accent)] focus:outline-none pb-0.5"
              />
              {renderManLink(plugin)}
            </div>

            <p className="mt-1.5 text-[12px] text-[var(--rf-mut)] truncate" title={summaryText}>
              {summaryText}
            </p>
          </div>

          {/* Validation Status Badge */}
          <div
            data-testid="js-compact-status-badge"
            className={`rounded-md border px-3 py-2 flex items-center gap-2 text-[12px] font-medium ${
              effectiveState === 'valid'
                ? 'border-[var(--rf-ok)]/50 bg-[var(--rf-ok)]/10 text-[var(--rf-ok)]'
                : effectiveState === 'invalid'
                  ? 'border-[var(--rf-bad)]/60 bg-[var(--rf-bad)]/10 text-[var(--rf-bad)]'
                  : 'border-[var(--rf-warn)]/50 bg-[var(--rf-warn)]/10 text-[var(--rf-warn)]'
            }`}
          >
            {effectiveState === 'valid' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
            ) : (
              <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
            )}
            <span>
              {effectiveState === 'valid'
                ? 'Valid JSON output'
                : effectiveState === 'invalid'
                  ? 'Invalid'
                  : 'Not run yet'}
            </span>
          </div>

          <button
            type="button"
            onClick={() => setJsEditorNodeId(node.id)}
            data-testid="open-js-editor-btn"
            className="w-full inline-flex items-center justify-center gap-2 px-3.5 py-2 rounded-md bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[13px] font-medium hover:brightness-105 transition-all"
          >
            <Code2 className="w-4 h-4" aria-hidden="true" />
            Open editor
          </button>
          <p className="text-[11px] text-[var(--rf-mut)] text-center">
            Opens in a floating window over the canvas (or double-click the node).
          </p>
        </aside>

        <NodeDocsModal plugin={docsModalPlugin} onClose={() => setDocsModalPlugin(null)} />
      </>
    );
  }

  // ---- Standard Node Inspector (Input / Recon / Scan / Transform / Output) ----
  const boundServer = node.data.serverId ? servers.find((s) => s.id === node.data.serverId) : null;
  const toolBinary = plugin.tool?.binary;
  const toolInfo = boundServer && toolBinary ? boundServer.tools[toolBinary] : undefined;
  const configValidation = plugin.configSchema.safeParse(node.data.config);
  const fixedJsonDoc = toolBinary ? TOOL_FIXED_JSON_DOCS[plugin.type] : undefined;

  const handleShowToolHelp = async () => {
    if (!toolBinary) return;
    if (!boundServer) {
      setToolHelpError('Choose an execution server above to inspect --help from the remote binary.');
      return;
    }
    setToolHelpLoading(true);
    setToolHelpError(null);
    try {
      const res = await fetchToolHelp(boundServer.id, toolBinary);
      setToolHelpOutput(res.output);
    } catch (err) {
      setToolHelpError(err instanceof Error ? err.message : 'Unable to fetch --help output over SSH');
    } finally {
      setToolHelpLoading(false);
    }
  };

  return (
    <>
      <aside className="w-full h-full border-l border-[var(--rf-line)] bg-[var(--rf-panel)] p-3.5 overflow-y-auto space-y-3.5" aria-label="Node inspector">
        {/* Header with man link */}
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

          <div className="mt-1 flex items-center gap-2">
            <input
              type="text"
              aria-label="Node label"
              value={node.data.label}
              onChange={(e) => updateNodeLabel(node.id, e.target.value)}
              className="flex-1 min-w-0 bg-transparent font-mono text-[15px] font-semibold text-[var(--rf-fg)] border-b border-transparent hover:border-[var(--rf-line)] focus:border-[var(--rf-accent)] focus:outline-none pb-0.5"
            />
            {renderManLink(plugin)}
          </div>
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
                <option value="__add__">+ Add server creds...</option>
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

        {/* Fixed JSON Output Block (all tool nodes output fixed JSON envelopes, never editable) */}
        {fixedJsonDoc && (
          <div
            data-testid="fixed-json-output-block"
            className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] overflow-hidden"
          >
            <button
              type="button"
              onClick={() => setJsonSchemaExpanded((o) => !o)}
              className="w-full px-2.5 py-2 flex items-center justify-between gap-2 text-left hover:bg-[var(--rf-panel2)]/40 transition-colors"
            >
              <span className="inline-flex items-center gap-1.5 font-mono text-[11.5px] font-medium text-[var(--rf-fg)]">
                <FileJson className="w-3.5 h-3.5 text-[var(--rf-accent)] shrink-0" aria-hidden="true" />
                Output: JSON (fixed)
              </span>
              {jsonSchemaExpanded ? (
                <ChevronDown className="w-3.5 h-3.5 text-[var(--rf-mut)]" />
              ) : (
                <ChevronRight className="w-3.5 h-3.5 text-[var(--rf-mut)]" />
              )}
            </button>
            {jsonSchemaExpanded && (
              <div className="px-2.5 pb-2.5 pt-1 border-t border-[var(--rf-line)] space-y-2 text-[11.5px]">
                <div className="text-[var(--rf-mut)]">{fixedJsonDoc.schemaSummary}</div>
                <div>
                  <div className="font-mono text-[10px] uppercase text-[var(--rf-mut)] mb-1">
                    Canonical envelope fields
                  </div>
                  <div className="space-y-0.5 font-mono text-[10.5px]">
                    {fixedJsonDoc.fields.map((f) => (
                      <div key={f.path} className="flex items-baseline justify-between gap-2">
                        <span className="text-[var(--rf-fg)]">{f.path}</span>
                        <span className="text-[var(--rf-mut)] truncate">{f.type}</span>
                      </div>
                    ))}
                  </div>
                </div>
                <div>
                  <div className="font-mono text-[10px] uppercase text-[var(--rf-mut)] mb-0.5">
                    Example item
                  </div>
                  <pre className="rounded bg-[var(--rf-code)] text-[var(--rf-code-fg)] p-2 font-mono text-[10.5px] overflow-x-auto leading-relaxed">
                    {JSON.stringify(fixedJsonDoc.example, null, 2)}
                  </pre>
                </div>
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

        {/* SafeCommand Preview + Optional --help */}
        <div className="pt-2 border-t border-[var(--rf-line)] space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-[11px] font-mono uppercase tracking-wider text-[var(--rf-mut)]">
              <Terminal className="w-3 h-3" aria-hidden="true" />
              SafeCommand preview
            </div>
            {toolBinary && (
              <button
                type="button"
                disabled={toolHelpLoading}
                onClick={() => void handleShowToolHelp()}
                data-testid="show-tool-help-btn"
                className="inline-flex items-center gap-1 text-[11px] font-mono text-[var(--rf-accent)] hover:underline disabled:opacity-50"
              >
                <HelpCircle className="w-3 h-3" aria-hidden="true" />
                {toolHelpLoading ? 'Running --help...' : 'Show --help'}
              </button>
            )}
          </div>
          <pre className="rounded-md bg-[var(--rf-code)] text-[var(--rf-code-fg)] p-2.5 font-mono text-[11.5px] leading-relaxed overflow-x-auto whitespace-pre-wrap break-all">
            {commandPreview}
          </pre>
          {toolHelpError && (
            <div className="rounded border border-[var(--rf-warn)]/50 bg-[var(--rf-warn)]/10 px-2.5 py-1.5 text-[11.5px] text-[var(--rf-warn)]">
              {toolHelpError}
            </div>
          )}
          {toolHelpOutput && (
            <pre className="max-h-44 overflow-auto rounded-md border border-[var(--rf-line)] bg-[var(--rf-code)] text-[var(--rf-code-fg)] p-2.5 font-mono text-[11px] whitespace-pre-wrap">
              {toolHelpOutput}
            </pre>
          )}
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

      <NodeDocsModal plugin={docsModalPlugin} onClose={() => setDocsModalPlugin(null)} />
    </>
  );
}
