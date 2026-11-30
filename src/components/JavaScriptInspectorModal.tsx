import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import Editor, { type Monaco } from '@monaco-editor/react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ClipboardPaste,
  Copy,
  Download,
  GripHorizontal,
  Maximize2,
  Minimize2,
  Pin,
  PinOff,
  Play,
  RefreshCw,
  Search,
  Terminal,
  X,
} from 'lucide-react';
import { hashJsCode, toItemEnvelope, type ItemEnvelope } from '../shared/envelope';
import { runJsInBrowserSandbox } from '../shared/jsSandbox';
import { JS_SNIPPETS } from '../shared/nodes/transformNodes';
import { getNodePlugin } from '../shared/nodes';
import type { ReconItem, WorkflowNodeInstance } from '../shared/types';
import { useReconStore } from '../store/useReconStore';

const DISPLAY_ITEM_CAP = 500;

const RECONFLOW_EDITOR_TYPINGS = `
interface ReconItemMeta {
  [key: string]: unknown;
}
interface ReconItemEnvelope {
  type: 'domain' | 'subdomain' | 'host' | 'ip' | 'url' | 'dns_record' | 'email' | 'finding' | 'graph_edge';
  value: string;
  source: string;
  firstSeen: string;
  meta: ReconItemMeta;
}
interface ReconHelpers {
  dedupeBy<T>(arr: T[], fn: (item: T) => unknown): T[];
  uniqueStrings(arr: unknown[]): string[];
  extractHost(urlOrHost: string): string;
  getRootDomain(hostOrUrl: string): string;
  groupBy<T>(arr: T[], fn: (item: T) => string): Record<string, T[]>;
}
interface ReconNodeBucket {
  items: ReconItemEnvelope[];
}
declare const items: ReconItemEnvelope[];
declare const $input: { items: ReconItemEnvelope[] };
declare const $node: Record<string, ReconNodeBucket>;
declare const $env: Record<string, string>;
declare const helpers: ReconHelpers;
`;

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function JsonTreeNode({
  label,
  value,
  depth = 0,
  search,
}: {
  label?: string;
  value: unknown;
  depth?: number;
  search: string;
}) {
  const [open, setOpen] = useState(depth < 2);

  if (value === null || typeof value !== 'object') {
    const str = typeof value === 'string' ? `"${value}"` : String(value);
    const valCls =
      typeof value === 'string'
        ? 'text-[var(--rf-ok)]'
        : typeof value === 'number'
          ? 'text-[var(--rf-accent)]'
          : typeof value === 'boolean'
            ? 'text-[var(--rf-warn)]'
            : 'text-[var(--rf-mut)]';
    return (
      <div className="font-mono text-[11.5px] leading-5 pl-3 truncate">
        {label !== undefined && <span className="text-[var(--rf-mut)]">{label}: </span>}
        <span className={valCls}>{str}</span>
      </div>
    );
  }

  const isArr = Array.isArray(value);
  const entries = isArr
    ? value.map((v, i) => [String(i), v] as const)
    : Object.entries(value as Record<string, unknown>);
  const summary = isArr ? `[${entries.length}]` : `{${entries.length}}`;

  return (
    <div className="font-mono text-[11.5px] leading-5">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex items-center gap-1 text-left hover:bg-[var(--rf-panel2)]/50 rounded px-1 w-full"
      >
        {open ? (
          <ChevronDown className="w-3 h-3 text-[var(--rf-mut)] shrink-0" />
        ) : (
          <ChevronRight className="w-3 h-3 text-[var(--rf-mut)] shrink-0" />
        )}
        {label !== undefined && <span className="text-[var(--rf-fg)]">{label}:</span>}
        <span className="text-[var(--rf-mut)]">{summary}</span>
      </button>
      {open && (
        <div className="pl-3.5 border-l border-[var(--rf-line)]/60 ml-1.5">
          {entries.map(([k, v]) => (
            <JsonTreeNode key={k} label={k} value={v} depth={depth + 1} search={search} />
          ))}
        </div>
      )}
    </div>
  );
}

function JsonItemsViewer({
  items,
  viewMode,
  search,
  emptyMessage,
}: {
  items: unknown[];
  viewMode: 'tree' | 'raw';
  search: string;
  emptyMessage: string;
}) {
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return items;
    return items.filter((item) => {
      try {
        return JSON.stringify(item).toLowerCase().includes(q);
      } catch {
        return false;
      }
    });
  }, [items, search]);

  const capped = filtered.slice(0, DISPLAY_ITEM_CAP);
  const truncated = filtered.length > DISPLAY_ITEM_CAP;

  if (items.length === 0) {
    return <div className="p-4 text-[12px] text-[var(--rf-mut)]">{emptyMessage}</div>;
  }

  return (
    <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
      {truncated && (
        <div className="px-3 py-1 border-b border-[var(--rf-line)] bg-[var(--rf-warn)]/10 font-mono text-[11px] text-[var(--rf-warn)]">
          showing {DISPLAY_ITEM_CAP} of {filtered.length.toLocaleString()} items
        </div>
      )}
      <div className="flex-1 min-h-0 overflow-auto p-2.5">
        {viewMode === 'raw' ? (
          <pre className="font-mono text-[11.5px] leading-relaxed text-[var(--rf-fg)] whitespace-pre-wrap break-all">
            {JSON.stringify(capped, null, 2)}
          </pre>
        ) : (
          <div className="space-y-1">
            {capped.map((item, idx) => (
              <JsonTreeNode key={idx} label={`[${idx}]`} value={item} depth={0} search={search} />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

interface UpstreamBucket {
  nodeId: string;
  label: string;
  envelopes: ItemEnvelope[];
  byteSize: number;
}

export function JavaScriptInspectorModal({
  node,
  onClose,
  onOpenDocs,
}: {
  node: WorkflowNodeInstance;
  onClose: () => void;
  onOpenDocs: () => void;
}) {
  const workflow = useReconStore((s) => s.workflow);
  const activeRun = useReconStore((s) => s.activeRun);
  const theme = useReconStore((s) => s.theme);
  const updateNodeConfig = useReconStore((s) => s.updateNodeConfig);
  const setToast = useReconStore((s) => s.setToast);

  const plugin = getNodePlugin('javascript');

  const code = String(node.data.config.code ?? '');
  const timeoutMs = Number(node.data.config.timeoutMs ?? 5000);
  const pinnedInput = Array.isArray(node.data.config.pinnedInput)
    ? (node.data.config.pinnedInput as ItemEnvelope[])
    : null;
  const pinnedOutput = Array.isArray(node.data.config.pinnedOutput)
    ? (node.data.config.pinnedOutput as ItemEnvelope[])
    : null;

  // Floating window geometry (draggable + maximize/restore over the workflow canvas)
  const [maximized, setMaximized] = useState(false);
  const [winOffset, setWinOffset] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [draggingWindow, setDraggingWindow] = useState(false);

  // Resizable 3-pane widths (percentage for left & right panes; center takes remaining)
  const [leftPct, setLeftPct] = useState(27);
  const [rightPct, setRightPct] = useState(31);
  const containerRef = useRef<HTMLDivElement>(null);

  // Pane A state
  const [selectedUpstreamId, setSelectedUpstreamId] = useState<string>('__all__');
  const [inputView, setInputView] = useState<'tree' | 'raw'>('tree');
  const [inputSearch, setInputSearch] = useState('');
  const [pasteMode, setPasteMode] = useState(false);
  const [pasteText, setPasteText] = useState('');
  const [pasteErr, setPasteErr] = useState<string | null>(null);
  const [refreshTick, setRefreshTick] = useState(0);

  // Pane B state
  const [running, setRunning] = useState(false);
  const [logsOpen, setLogsOpen] = useState(false);
  const [structuredLogs, setStructuredLogs] = useState<
    Array<{ timestamp: string; level: 'log' | 'warn' | 'error'; message: string }>
  >([]);

  // Pane C state
  const [outputView, setOutputView] = useState<'tree' | 'raw'>('tree');
  const [outputSearch, setOutputSearch] = useState('');
  const [outputItems, setOutputItems] = useState<unknown[]>(() => pinnedOutput ?? []);
  const [outputSizeBytes, setOutputSizeBytes] = useState<number>(() =>
    pinnedOutput ? new TextEncoder().encode(JSON.stringify(pinnedOutput)).byteLength : 0,
  );
  const [lastDurationMs, setLastDurationMs] = useState<number | null>(null);
  const [copiedOut, setCopiedOut] = useState(false);

  // Close on Escape (capture phase so Monaco editor does not swallow Escape, and stop propagation to canvas)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onClose]);

  // Compute connected upstream buckets from the latest real run
  const upstreamBuckets = useMemo<UpstreamBucket[]>(() => {
    void refreshTick;
    if (!workflow) return [];
    const edges = workflow.edges.filter((e) => e.target === node.id);
    const buckets: UpstreamBucket[] = [];
    for (const edge of edges) {
      const upNode = workflow.nodes.find((n) => n.id === edge.source);
      if (!upNode) continue;
      const runItems: ReconItem[] = activeRun?.nodeResults[upNode.id]?.items ?? [];
      const envelopes = runItems.map((it) => toItemEnvelope(it));
      const bytes = envelopes.length > 0 ? new TextEncoder().encode(JSON.stringify(envelopes)).byteLength : 0;
      buckets.push({
        nodeId: upNode.id,
        label: upNode.data.label,
        envelopes,
        byteSize: bytes,
      });
    }
    return buckets;
  }, [workflow, node.id, activeRun, refreshTick]);

  // Effective active input array for Pane A and sandbox execution
  const activeInputEnvelopes = useMemo<ItemEnvelope[]>(() => {
    if (pinnedInput && pinnedInput.length > 0) return pinnedInput;
    if (selectedUpstreamId !== '__all__') {
      const found = upstreamBuckets.find((b) => b.nodeId === selectedUpstreamId);
      return found ? found.envelopes : [];
    }
    return upstreamBuckets.flatMap((b) => b.envelopes);
  }, [pinnedInput, selectedUpstreamId, upstreamBuckets]);

  const activeInputBytes = useMemo(
    () =>
      activeInputEnvelopes.length > 0
        ? new TextEncoder().encode(JSON.stringify(activeInputEnvelopes)).byteLength
        : 0,
    [activeInputEnvelopes],
  );

  // Compute current validation status (also detects stale edits after last test)
  const storedState = (node.data.config.validationState as 'valid' | 'invalid' | 'not_run' | undefined) ?? 'not_run';
  const storedHash = typeof node.data.config.validatedCodeHash === 'string' ? node.data.config.validatedCodeHash : '';
  const currentHash = hashJsCode(code);
  const isStale = storedState === 'valid' && storedHash !== currentHash;
  const effectiveState: 'valid' | 'invalid' | 'not_run' = isStale ? 'not_run' : storedState;
  const storedErrors = Array.isArray(node.data.config.lastValidationErrors)
    ? (node.data.config.lastValidationErrors as string[])
    : [];
  const storedSummary =
    typeof node.data.config.lastValidationSummary === 'string'
      ? node.data.config.lastValidationSummary
      : '';

  const runTestRef = useRef<() => Promise<void>>(async () => {});

  const handleRunTest = useCallback(async () => {
    setRunning(true);
    try {
      const nodeMap: Record<string, ReconItem[]> = {};
      const reconItems: ReconItem[] = activeInputEnvelopes.map((env) => ({
        key: `${env.type}:${env.value}`,
        kind: env.type,
        type: env.type,
        value: env.value,
        source: env.source,
        sources: [env.source],
        firstSeen: env.firstSeen,
        meta: env.meta,
        metadata: env.meta,
      }));
      for (const bucket of upstreamBuckets) {
        nodeMap[bucket.label] = bucket.envelopes.map((env) => ({
          key: `${env.type}:${env.value}`,
          kind: env.type,
          type: env.type,
          value: env.value,
          source: env.source,
          sources: [env.source],
          firstSeen: env.firstSeen,
          meta: env.meta,
          metadata: env.meta,
        }));
      }

      const res = await runJsInBrowserSandbox(code, {
        items: reconItems,
        nodeOutputs: nodeMap,
        env: {
          WORKFLOW_NAME: workflow?.name ?? '',
          NODE_LABEL: node.data.label,
        },
        timeoutMs,
      });

      setStructuredLogs(
        res.structuredLogs.map((l) => ({
          timestamp: l.ts,
          level: l.level,
          message: l.text,
        })),
      );
      if (res.structuredLogs.length > 0) setLogsOpen(true);
      setLastDurationMs(res.durationMs);

      const v = res.validation;
      setOutputSizeBytes(v.sizeBytes);
      if (v.valid) {
        setOutputItems(v.envelopes);
        updateNodeConfig(node.id, {
          validationState: 'valid',
          validatedCodeHash: hashJsCode(code),
          lastValidationErrors: [],
          lastValidationSummary: `${v.itemCount} valid item(s) · ${formatBytes(v.sizeBytes)} · ${res.durationMs}ms`,
        });
      } else {
        setOutputItems(Array.isArray(res.rawOutput) ? res.rawOutput : res.rawOutput !== undefined ? [res.rawOutput] : []);
        const errorLines = v.errors.map((e) =>
          e.path ? `${e.path}: ${e.message}` : e.line ? `Line ${e.line}${e.column ? `:${e.column}` : ''}: ${e.message}` : e.message,
        );
        if (v.overflowCount > 0) {
          errorLines.push(`and ${v.overflowCount} more`);
        }
        updateNodeConfig(node.id, {
          validationState: 'invalid',
          validatedCodeHash: hashJsCode(code),
          lastValidationErrors: errorLines,
          lastValidationSummary: v.summary,
        });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Sandbox execution failed';
      setOutputItems([]);
      updateNodeConfig(node.id, {
        validationState: 'invalid',
        validatedCodeHash: hashJsCode(code),
        lastValidationErrors: [msg],
        lastValidationSummary: msg,
      });
    } finally {
      setRunning(false);
    }
  }, [activeInputEnvelopes, upstreamBuckets, code, timeoutMs, workflow?.name, node.id, node.data.label, updateNodeConfig]);

  useEffect(() => {
    runTestRef.current = handleRunTest;
  }, [handleRunTest]);

  const handleEditorMount = (editor: Parameters<NonNullable<Parameters<typeof Editor>[0]['onMount']>>[0], monaco: Monaco) => {
    monaco.languages.typescript.javascriptDefaults.setCompilerOptions({
      target: monaco.languages.typescript.ScriptTarget.ES2020,
      allowNonTsExtensions: true,
      allowJs: true,
      checkJs: false,
    });
    monaco.languages.typescript.javascriptDefaults.setDiagnosticsOptions({
      noSemanticValidation: true,
      noSyntaxValidation: false,
    });
    monaco.languages.typescript.javascriptDefaults.addExtraLib(
      RECONFLOW_EDITOR_TYPINGS,
      'ts:reconflow-sandbox.d.ts',
    );
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => {
      void runTestRef.current();
    });
  };

  const startPaneDrag = (which: 'left' | 'right', e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';

    const onMove = (ev: PointerEvent) => {
      const relPct = ((ev.clientX - rect.left) / rect.width) * 100;
      if (which === 'left') {
        setLeftPct(Math.max(18, Math.min(42, relPct)));
      } else {
        setRightPct(Math.max(20, Math.min(45, 100 - relPct)));
      }
    };
    const onUp = () => {
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const handlePinInput = () => {
    if (activeInputEnvelopes.length === 0) return;
    updateNodeConfig(node.id, { pinnedInput: activeInputEnvelopes });
    setToast({ kind: 'ok', message: `Pinned ${activeInputEnvelopes.length} input item(s) to this JavaScript node` });
  };

  const handleUnpinInput = () => {
    updateNodeConfig(node.id, { pinnedInput: null });
    setToast({ kind: 'info', message: 'Unpinned input — reading from last upstream run' });
  };

  const handleApplyPastedSample = () => {
    setPasteErr(null);
    try {
      const parsed = JSON.parse(pasteText) as unknown;
      const arr = Array.isArray(parsed) ? parsed : [parsed];
      const normalized: ItemEnvelope[] = arr.map((entry, idx) => {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
          throw new Error(`Item [${idx}] must be a JSON object.`);
        }
        const obj = entry as Record<string, unknown>;
        const value = typeof obj.value === 'string' ? obj.value : typeof obj.host === 'string' ? obj.host : typeof obj.url === 'string' ? obj.url : '';
        if (!value.trim()) {
          throw new Error(`Item [${idx}] must include a non-empty string "value" field.`);
        }
        const rawType = typeof obj.type === 'string' ? obj.type : typeof obj.kind === 'string' ? obj.kind : 'subdomain';
        return {
          type: (['domain', 'subdomain', 'host', 'ip', 'url', 'dns_record', 'email', 'finding', 'graph_edge'].includes(rawType)
            ? rawType
            : 'subdomain') as ItemEnvelope['type'],
          value: value.trim(),
          source: typeof obj.source === 'string' && obj.source.trim() ? obj.source.trim() : 'sample',
          firstSeen: typeof obj.firstSeen === 'string' && obj.firstSeen.trim() ? obj.firstSeen : new Date().toISOString(),
          meta:
            obj.meta && typeof obj.meta === 'object' && !Array.isArray(obj.meta)
              ? (obj.meta as Record<string, unknown>)
              : {},
        };
      });
      updateNodeConfig(node.id, { pinnedInput: normalized });
      setPasteMode(false);
      setPasteText('');
      setToast({ kind: 'ok', message: `Pinned ${normalized.length} pasted sample item(s)` });
    } catch (err) {
      setPasteErr(err instanceof Error ? err.message : 'Invalid JSON');
    }
  };

  const handleCopyOutput = async () => {
    const text = JSON.stringify(outputItems, null, 2);
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // ignore
    }
    setCopiedOut(true);
    setTimeout(() => setCopiedOut(false), 1800);
  };

  const handleDownloadOutput = () => {
    const blob = new Blob([JSON.stringify(outputItems, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${node.data.label.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'js-output'}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const startWindowDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    if (maximized) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('button, a, input, select, textarea')) return;
    e.preventDefault();
    const startX = e.clientX;
    const startY = e.clientY;
    const originX = winOffset.x;
    const originY = winOffset.y;
    setDraggingWindow(true);
    document.body.style.userSelect = 'none';

    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      const maxX = Math.max(80, Math.floor(window.innerWidth * 0.35));
      const maxY = Math.max(60, Math.floor(window.innerHeight * 0.3));
      setWinOffset({
        x: Math.max(-maxX, Math.min(maxX, originX + dx)),
        y: Math.max(-maxY, Math.min(maxY, originY + dy)),
      });
    };
    const onUp = () => {
      setDraggingWindow(false);
      document.body.style.userSelect = '';
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const modalContent = (
    <div
      className={`fixed inset-0 z-[70] bg-black/45 backdrop-blur-[2px] flex items-center justify-center ${
        maximized ? 'p-2' : 'p-4 sm:p-6'
      }`}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      role="dialog"
      aria-modal="true"
      aria-label={`JavaScript editor — ${node.data.label}`}
      data-testid="js-inspector-modal"
    >
      <div
        data-testid="js-floating-window"
        style={
          maximized
            ? undefined
            : {
                transform: `translate3d(${winOffset.x}px, ${winOffset.y}px, 0)`,
              }
        }
        className={`${
          maximized
            ? 'w-full h-full max-w-none rounded-lg'
            : 'w-[92vw] max-w-[1360px] h-[82vh] min-h-[520px] rounded-xl'
        } border border-[var(--rf-line)] bg-[var(--rf-panel)] shadow-[0_24px_80px_rgba(0,0,0,0.55)] ring-1 ring-white/5 flex flex-col overflow-hidden ${
          draggingWindow ? 'select-none' : ''
        }`}
      >
        {/* Draggable Floating Window Titlebar */}
        <div
          onPointerDown={startWindowDrag}
          onDoubleClick={() => {
            setMaximized((m) => !m);
            setWinOffset({ x: 0, y: 0 });
          }}
          data-testid="js-window-titlebar"
          className={`h-12 shrink-0 px-4 border-b border-[var(--rf-line)] flex items-center justify-between gap-3 bg-[var(--rf-panel2)]/70 ${
            maximized ? '' : 'cursor-grab active:cursor-grabbing'
          }`}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <GripHorizontal className="w-4 h-4 text-[var(--rf-mut)] shrink-0" aria-hidden="true" />
            <span className="font-mono text-[14px] font-semibold text-[var(--rf-fg)] truncate">
              {node.data.label}
            </span>
            {plugin && (
              <button
                type="button"
                onClick={onOpenDocs}
                className="font-mono text-[11px] text-[var(--rf-accent)] hover:underline px-1.5 py-0.5 rounded border border-[var(--rf-line)] bg-[var(--rf-bg)]"
              >
                man
              </button>
            )}
            <span
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border font-mono text-[11px] ${
                effectiveState === 'valid'
                  ? 'border-[var(--rf-ok)]/50 text-[var(--rf-ok)] bg-[var(--rf-ok)]/10'
                  : effectiveState === 'invalid'
                    ? 'border-[var(--rf-bad)]/60 text-[var(--rf-bad)] bg-[var(--rf-bad)]/10'
                    : 'border-[var(--rf-warn)]/50 text-[var(--rf-warn)] bg-[var(--rf-warn)]/10'
              }`}
            >
              {effectiveState === 'valid'
                ? 'Valid JSON output'
                : effectiveState === 'invalid'
                  ? 'Invalid'
                  : 'Not run yet'}
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void handleRunTest()}
              disabled={running}
              data-testid="js-run-test-btn"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[12.5px] font-medium hover:brightness-105 disabled:opacity-50"
            >
              <Play className="w-3.5 h-3.5 fill-current" aria-hidden="true" />
              {running ? 'Running...' : 'Run test'}
              <kbd className="hidden sm:inline font-mono text-[10px] opacity-80 ml-1">Ctrl+Enter</kbd>
            </button>
            <button
              type="button"
              onClick={() => {
                setMaximized((m) => !m);
                setWinOffset({ x: 0, y: 0 });
              }}
              aria-label={maximized ? 'Restore floating window' : 'Maximize window'}
              title={maximized ? 'Restore floating window' : 'Maximize window'}
              data-testid="js-toggle-maximize-btn"
              className="p-1.5 rounded-md border border-[var(--rf-line)] text-[var(--rf-mut)] hover:text-[var(--rf-fg)] hover:bg-[var(--rf-panel2)]"
            >
              {maximized ? (
                <Minimize2 className="w-3.5 h-3.5" aria-hidden="true" />
              ) : (
                <Maximize2 className="w-3.5 h-3.5" aria-hidden="true" />
              )}
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close JavaScript editor"
              data-testid="js-close-modal-btn"
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-[var(--rf-line)] text-[12px] text-[var(--rf-mut)] hover:text-[var(--rf-fg)] hover:bg-[var(--rf-panel2)]"
            >
              <X className="w-3.5 h-3.5" aria-hidden="true" />
              <span className="font-mono text-[11px]">Esc</span>
            </button>
          </div>
        </div>

        {/* 3-Pane Resizable Body */}
        <div ref={containerRef} className="flex-1 min-h-0 flex overflow-hidden">
          {/* PANE A — INPUT */}
          <section
            style={{ width: `${leftPct}%` }}
            aria-label="Input pane"
            data-testid="js-pane-input"
            className="min-w-[220px] h-full flex flex-col border-r border-[var(--rf-line)] bg-[var(--rf-bg)] overflow-hidden"
          >
            <div className="px-3 py-2 border-b border-[var(--rf-line)] bg-[var(--rf-panel)] space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-[11px] uppercase tracking-wider text-[var(--rf-mut)] font-semibold">
                  Input
                </span>
                <span className="font-mono text-[11px] text-[var(--rf-mut)] tabular-nums">
                  {activeInputEnvelopes.length} items · {formatBytes(activeInputBytes)}
                </span>
              </div>

              {/* Upstream node tabs */}
              {upstreamBuckets.length > 0 && !pinnedInput && (
                <div className="flex flex-wrap gap-1">
                  <button
                    type="button"
                    onClick={() => setSelectedUpstreamId('__all__')}
                    className={`px-2 py-0.5 rounded text-[11px] font-mono border ${
                      selectedUpstreamId === '__all__'
                        ? 'border-[var(--rf-accent)] bg-[var(--rf-panel2)] text-[var(--rf-fg)]'
                        : 'border-[var(--rf-line)] text-[var(--rf-mut)]'
                    }`}
                  >
                    All ({upstreamBuckets.reduce((s, b) => s + b.envelopes.length, 0)})
                  </button>
                  {upstreamBuckets.map((b) => (
                    <button
                      key={b.nodeId}
                      type="button"
                      onClick={() => setSelectedUpstreamId(b.nodeId)}
                      className={`px-2 py-0.5 rounded text-[11px] font-mono border truncate max-w-[140px] ${
                        selectedUpstreamId === b.nodeId
                          ? 'border-[var(--rf-accent)] bg-[var(--rf-panel2)] text-[var(--rf-fg)]'
                          : 'border-[var(--rf-line)] text-[var(--rf-mut)]'
                      }`}
                      title={`${b.label}: ${b.envelopes.length} items (${formatBytes(b.byteSize)})`}
                    >
                      {b.label} ({b.envelopes.length})
                    </button>
                  ))}
                </div>
              )}

              {/* Input action buttons */}
              <div className="flex flex-wrap items-center gap-1.5">
                {pinnedInput ? (
                  <button
                    type="button"
                    onClick={handleUnpinInput}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[var(--rf-warn)]/60 bg-[var(--rf-warn)]/10 text-[11px] text-[var(--rf-warn)]"
                  >
                    <PinOff className="w-3 h-3" />
                    Unpin
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={activeInputEnvelopes.length === 0}
                    onClick={handlePinInput}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[11px] text-[var(--rf-fg)] hover:border-[var(--rf-accent)] disabled:opacity-40"
                  >
                    <Pin className="w-3 h-3" />
                    Pin this input
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setRefreshTick((t) => t + 1)}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[11px] text-[var(--rf-mut)] hover:text-[var(--rf-fg)]"
                  title="Refresh from last run"
                >
                  <RefreshCw className="w-3 h-3" />
                  Refresh
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setPasteMode((p) => !p);
                    setPasteErr(null);
                  }}
                  data-testid="js-paste-sample-btn"
                  className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[11px] text-[var(--rf-fg)] hover:border-[var(--rf-accent)]"
                >
                  <ClipboardPaste className="w-3 h-3" />
                  Paste sample JSON
                </button>
              </div>

              {/* Search + Tree/Raw toggle */}
              <div className="flex items-center gap-1.5">
                <div className="relative flex-1 min-w-0">
                  <Search className="w-3 h-3 absolute left-2 top-2 text-[var(--rf-mut)]" />
                  <input
                    type="text"
                    value={inputSearch}
                    onChange={(e) => setInputSearch(e.target.value)}
                    placeholder="Filter input..."
                    className="w-full pl-6 pr-2 py-1 rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] font-mono text-[11px] text-[var(--rf-fg)] focus:border-[var(--rf-accent)] focus:outline-none"
                  />
                </div>
                <div className="inline-flex rounded border border-[var(--rf-line)] overflow-hidden text-[11px] font-mono">
                  <button
                    type="button"
                    onClick={() => setInputView('tree')}
                    className={`px-2 py-1 ${inputView === 'tree' ? 'bg-[var(--rf-panel2)] text-[var(--rf-fg)]' : 'text-[var(--rf-mut)]'}`}
                  >
                    Tree
                  </button>
                  <button
                    type="button"
                    onClick={() => setInputView('raw')}
                    className={`px-2 py-1 ${inputView === 'raw' ? 'bg-[var(--rf-panel2)] text-[var(--rf-fg)]' : 'text-[var(--rf-mut)]'}`}
                  >
                    Raw
                  </button>
                </div>
              </div>
            </div>

            {pasteMode ? (
              <div className="p-3 space-y-2 flex-1 flex flex-col">
                <div className="text-[11.5px] text-[var(--rf-mut)]">
                  Paste a JSON array of item envelopes (e.g.{' '}
                  <code className="font-mono">{'[{"type":"subdomain","value":"api.example.com","source":"subfinder","firstSeen":"2026-01-01T00:00:00Z","meta":{}}]'}</code>
                  ):
                </div>
                <textarea
                  value={pasteText}
                  onChange={(e) => setPasteText(e.target.value)}
                  data-testid="js-paste-sample-textarea"
                  placeholder='[{"type": "subdomain", "value": "api.example.com", "source": "subfinder", "firstSeen": "2026-01-01T00:00:00Z", "meta": {}}]'
                  className="flex-1 rounded border border-[var(--rf-line)] bg-[var(--rf-panel)] p-2 font-mono text-[11.5px] text-[var(--rf-fg)]"
                />
                {pasteErr && <div className="text-[11.5px] text-[var(--rf-bad)] font-mono">{pasteErr}</div>}
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setPasteMode(false)}
                    className="px-2.5 py-1 rounded border border-[var(--rf-line)] text-[11.5px] text-[var(--rf-mut)]"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={handleApplyPastedSample}
                    data-testid="js-apply-sample-btn"
                    className="px-3 py-1 rounded bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[11.5px] font-medium"
                  >
                    Pin sample input
                  </button>
                </div>
              </div>
            ) : activeInputEnvelopes.length === 0 ? (
              <div className="p-4 space-y-2 text-[12px] text-[var(--rf-mut)]">
                <div className="font-medium text-[var(--rf-fg)]">No input data yet</div>
                <ol className="list-decimal pl-4 space-y-1">
                  <li>Connect an upstream node and run the workflow to populate real output here, or</li>
                  <li>
                    Click <strong className="text-[var(--rf-fg)]">Paste sample JSON</strong> above to test your script
                    immediately against pinned envelopes.
                  </li>
                </ol>
              </div>
            ) : (
              <JsonItemsViewer
                items={activeInputEnvelopes}
                viewMode={inputView}
                search={inputSearch}
                emptyMessage="No input items match filter."
              />
            )}
          </section>

          {/* Resize Handle Left */}
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize input pane"
            onPointerDown={(e) => startPaneDrag('left', e)}
            className="w-1.5 shrink-0 cursor-col-resize bg-transparent hover:bg-[var(--rf-accent)]/40 transition-colors"
          />

          {/* PANE B — MONACO EDITOR + LOGS */}
          <section
            aria-label="JavaScript code editor pane"
            data-testid="js-pane-editor"
            className="flex-1 min-w-[280px] h-full flex flex-col overflow-hidden bg-[var(--rf-panel)]"
          >
            <div className="px-3 py-2 border-b border-[var(--rf-line)] flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="font-mono text-[11px] uppercase tracking-wider text-[var(--rf-mut)] font-semibold">
                  Script
                </span>
                <select
                  aria-label="Insert JavaScript snippet"
                  defaultValue=""
                  onChange={(e) => {
                    const snip = JS_SNIPPETS.find((s) => s.id === e.target.value);
                    if (snip) updateNodeConfig(node.id, { code: snip.code });
                    e.target.value = '';
                  }}
                  className="rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] px-2 py-0.5 text-[11.5px] text-[var(--rf-fg)]"
                >
                  <option value="">Insert snippet...</option>
                  {JS_SNIPPETS.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex items-center gap-2 font-mono text-[11px] text-[var(--rf-mut)]">
                <label className="inline-flex items-center gap-1">
                  <span>Timeout:</span>
                  <input
                    type="number"
                    min={100}
                    max={5000}
                    step={100}
                    value={timeoutMs}
                    onChange={(e) =>
                      updateNodeConfig(node.id, {
                        timeoutMs: Math.max(100, Math.min(5000, Number(e.target.value) || 5000)),
                      })
                    }
                    className="w-16 rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] px-1.5 py-0.5 text-[11px] text-[var(--rf-fg)]"
                  />
                  <span>ms</span>
                </label>
                <button
                  type="button"
                  onClick={() => setLogsOpen((o) => !o)}
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border ${
                    logsOpen
                      ? 'border-[var(--rf-accent)] text-[var(--rf-fg)] bg-[var(--rf-panel2)]'
                      : 'border-[var(--rf-line)] text-[var(--rf-mut)]'
                  }`}
                >
                  <Terminal className="w-3 h-3" />
                  Logs ({structuredLogs.length})
                </button>
              </div>
            </div>

            <div className="flex-1 min-h-0">
              <Editor
                height="100%"
                defaultLanguage="javascript"
                theme={theme === 'dark' ? 'vs-dark' : 'light'}
                value={code}
                onMount={handleEditorMount}
                onChange={(next) => {
                  // Script always autosaves even if invalid or not yet tested
                  updateNodeConfig(node.id, { code: next ?? '' });
                }}
                options={{
                  minimap: { enabled: false },
                  fontSize: 13,
                  fontFamily: "'IBM Plex Mono', monospace",
                  lineNumbers: 'on',
                  scrollBeyondLastLine: false,
                  tabSize: 2,
                  wordWrap: 'on',
                  automaticLayout: true,
                }}
              />
            </div>

            {logsOpen && (
              <div className="h-36 shrink-0 border-t border-[var(--rf-line)] bg-[var(--rf-code)] text-[var(--rf-code-fg)] flex flex-col">
                <div className="px-3 py-1 border-b border-[var(--rf-line)] flex items-center justify-between font-mono text-[10.5px] text-[var(--rf-mut)]">
                  <span>Sandbox console output (locked-down Web Worker · no network / no FS)</span>
                  <button
                    type="button"
                    onClick={() => setStructuredLogs([])}
                    className="hover:text-[var(--rf-fg)]"
                  >
                    Clear
                  </button>
                </div>
                <div className="flex-1 overflow-y-auto p-2 font-mono text-[11.5px] space-y-1">
                  {structuredLogs.length === 0 ? (
                    <div className="text-[var(--rf-mut)]">No console output captured from last test run.</div>
                  ) : (
                    structuredLogs.map((l, i) => (
                      <div
                        key={i}
                        className={
                          l.level === 'error'
                            ? 'text-[var(--rf-bad)]'
                            : l.level === 'warn'
                              ? 'text-[var(--rf-warn)]'
                              : 'text-[var(--rf-code-fg)]'
                        }
                      >
                        <span className="opacity-60 mr-2">
                          {new Date(l.timestamp).toLocaleTimeString([], { hour12: false })}
                        </span>
                        <span className="uppercase mr-1.5 opacity-75">[{l.level}]</span>
                        <span>{l.message}</span>
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}
          </section>

          {/* Resize Handle Right */}
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize output pane"
            onPointerDown={(e) => startPaneDrag('right', e)}
            className="w-1.5 shrink-0 cursor-col-resize bg-transparent hover:bg-[var(--rf-accent)]/40 transition-colors"
          />

          {/* PANE C — OUTPUT & VALIDATION */}
          <section
            style={{ width: `${rightPct}%` }}
            aria-label="Output and validation pane"
            data-testid="js-pane-output"
            className="min-w-[240px] h-full flex flex-col border-l border-[var(--rf-line)] bg-[var(--rf-bg)] overflow-hidden"
          >
            {/* Always-Visible 3-State Validation Banner */}
            <div
              data-testid="js-validation-banner"
              className={`px-3 py-2.5 border-b ${
                effectiveState === 'valid'
                  ? 'border-[var(--rf-ok)]/40 bg-[var(--rf-ok)]/10 text-[var(--rf-ok)]'
                  : effectiveState === 'invalid'
                    ? 'border-[var(--rf-bad)]/50 bg-[var(--rf-bad)]/10 text-[var(--rf-bad)]'
                    : 'border-[var(--rf-warn)]/40 bg-[var(--rf-warn)]/10 text-[var(--rf-warn)]'
              }`}
            >
              <div className="flex items-center gap-2 text-[12.5px] font-semibold">
                {effectiveState === 'valid' ? (
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                ) : (
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                )}
                <span>
                  {effectiveState === 'valid'
                    ? 'Valid JSON output'
                    : effectiveState === 'invalid'
                      ? 'Invalid output — workflow run blocked'
                      : isStale
                        ? 'Not run yet (edited since last test)'
                        : 'Not run yet — run test to validate'}
                </span>
              </div>
              {storedSummary && (
                <div className="mt-1 font-mono text-[11px] opacity-90">{storedSummary}</div>
              )}
              {effectiveState === 'invalid' && storedErrors.length > 0 && (
                <ul
                  data-testid="js-validation-errors"
                  className="mt-2 max-h-36 overflow-y-auto space-y-0.5 font-mono text-[11px] list-disc pl-4"
                >
                  {storedErrors.map((err, idx) => (
                    <li key={idx} className="break-words">
                      {err}
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {/* Output Toolbar */}
            <div className="px-3 py-2 border-b border-[var(--rf-line)] bg-[var(--rf-panel)] space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-[11px] uppercase tracking-wider text-[var(--rf-mut)] font-semibold">
                  Output
                </span>
                <span className="font-mono text-[11px] text-[var(--rf-mut)] tabular-nums">
                  {outputItems.length} items · {formatBytes(outputSizeBytes)}
                  {lastDurationMs !== null ? ` · ${lastDurationMs}ms` : ''}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  disabled={effectiveState !== 'valid' || outputItems.length === 0}
                  onClick={() => {
                    updateNodeConfig(node.id, { pinnedOutput: outputItems });
                    setToast({ kind: 'ok', message: `Pinned ${outputItems.length} output item(s)` });
                  }}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[11px] text-[var(--rf-fg)] hover:border-[var(--rf-accent)] disabled:opacity-40"
                >
                  <Pin className="w-3 h-3" />
                  Pin output
                </button>
                <button
                  type="button"
                  disabled={outputItems.length === 0}
                  onClick={() => void handleCopyOutput()}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[11px] text-[var(--rf-fg)] hover:border-[var(--rf-accent)] disabled:opacity-40"
                >
                  {copiedOut ? <Check className="w-3 h-3 text-[var(--rf-ok)]" /> : <Copy className="w-3 h-3" />}
                  {copiedOut ? 'Copied' : 'Copy JSON'}
                </button>
                <button
                  type="button"
                  disabled={outputItems.length === 0}
                  onClick={handleDownloadOutput}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[11px] text-[var(--rf-fg)] hover:border-[var(--rf-accent)] disabled:opacity-40"
                >
                  <Download className="w-3 h-3" />
                  Download
                </button>
              </div>

              <div className="flex items-center gap-1.5">
                <div className="relative flex-1 min-w-0">
                  <Search className="w-3 h-3 absolute left-2 top-2 text-[var(--rf-mut)]" />
                  <input
                    type="text"
                    value={outputSearch}
                    onChange={(e) => setOutputSearch(e.target.value)}
                    placeholder="Filter output..."
                    className="w-full pl-6 pr-2 py-1 rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] font-mono text-[11px] text-[var(--rf-fg)] focus:border-[var(--rf-accent)] focus:outline-none"
                  />
                </div>
                <div className="inline-flex rounded border border-[var(--rf-line)] overflow-hidden text-[11px] font-mono">
                  <button
                    type="button"
                    onClick={() => setOutputView('tree')}
                    className={`px-2 py-1 ${outputView === 'tree' ? 'bg-[var(--rf-panel2)] text-[var(--rf-fg)]' : 'text-[var(--rf-mut)]'}`}
                  >
                    Tree
                  </button>
                  <button
                    type="button"
                    onClick={() => setOutputView('raw')}
                    className={`px-2 py-1 ${outputView === 'raw' ? 'bg-[var(--rf-panel2)] text-[var(--rf-fg)]' : 'text-[var(--rf-mut)]'}`}
                  >
                    Raw
                  </button>
                </div>
              </div>
            </div>

            <JsonItemsViewer
              items={outputItems}
              viewMode={outputView}
              search={outputSearch}
              emptyMessage="Run test (Ctrl+Enter) to preview and validate the JSON envelope output."
            />
          </section>
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(modalContent, document.body) : modalContent;
}
