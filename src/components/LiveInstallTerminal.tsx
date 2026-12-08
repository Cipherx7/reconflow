import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, Check, Copy, Download, Loader2, Terminal, Trash2 } from 'lucide-react';

export interface LiveTerminalEntry {
  id: string;
  ts: string;
  tool: string;
  stream: 'stdout' | 'stderr' | 'system' | 'ok' | 'err';
  line: string;
}

function formatClock(iso: string): string {
  try {
    const d = new Date(iso);
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    const ss = String(d.getSeconds()).padStart(2, '0');
    return `${hh}:${mm}:${ss}`;
  } catch {
    return '--:--:--';
  }
}

function formatElapsed(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function LiveInstallTerminal({
  entries,
  activeTool,
  isRunning,
  startedAtMs,
  onClear,
  onDownload,
  testId = 'tool-install-terminal',
  emptyHint = 'Select tools above and click Install selected to stream live installer output here.',
}: {
  entries: LiveTerminalEntry[];
  activeTool: string | null;
  isRunning: boolean;
  startedAtMs: number | null;
  onClear?: () => void;
  onDownload?: () => void;
  testId?: string;
  emptyHint?: string;
}) {
  const [toolFilter, setToolFilter] = useState<string>('all');
  const [copied, setCopied] = useState(false);
  const [autoScroll, setAutoScroll] = useState(true);
  const [elapsedSec, setElapsedSec] = useState(0);
  const viewportRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!isRunning || !startedAtMs) {
      return;
    }
    const update = () => setElapsedSec(Math.max(0, Math.floor((Date.now() - startedAtMs) / 1000)));
    update();
    const id = window.setInterval(update, 1000);
    return () => window.clearInterval(id);
  }, [isRunning, startedAtMs]);

  const distinctTools = useMemo(() => {
    const seen = new Set<string>();
    for (const e of entries) {
      if (e.tool) seen.add(e.tool);
    }
    return Array.from(seen);
  }, [entries]);

  const effectiveFilter = toolFilter === 'all' || distinctTools.includes(toolFilter) ? toolFilter : 'all';

  const visibleEntries = useMemo(
    () => (effectiveFilter === 'all' ? entries : entries.filter((e) => e.tool === effectiveFilter)),
    [entries, effectiveFilter],
  );

  useEffect(() => {
    const el = viewportRef.current;
    if (!el || !autoScroll) return;
    el.scrollTop = el.scrollHeight;
  }, [visibleEntries, autoScroll]);

  const handleScroll = () => {
    const el = viewportRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    setAutoScroll(distanceFromBottom < 28);
  };

  const jumpToBottom = () => {
    const el = viewportRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    setAutoScroll(true);
  };

  const handleCopyAll = async () => {
    const text = visibleEntries
      .map((e) => `[${formatClock(e.ts)}] [${e.tool}] ${e.line}`)
      .join('\n');
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };

  return (
    <div
      data-testid={testId}
      className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-code)] overflow-hidden"
    >
      {/* Terminal Header Bar */}
      <div className="px-3 py-2 border-b border-white/10 bg-black/25 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0 font-mono text-[11.5px]">
          <Terminal className="w-3.5 h-3.5 text-[var(--rf-accent)] shrink-0" aria-hidden="true" />
          <span className="font-semibold text-[var(--rf-code-fg)]">Live install terminal</span>
          {isRunning ? (
            <span
              data-testid={`${testId}-status`}
              className="inline-flex items-center gap-1.5 text-[var(--rf-accent)] tabular-nums"
            >
              <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
              <span>{activeTool ? `installing ${activeTool}` : 'running'}</span>
              <span className="text-[var(--rf-mut)]">· {formatElapsed(elapsedSec)}</span>
            </span>
          ) : entries.length > 0 ? (
            <span data-testid={`${testId}-status`} className="text-[var(--rf-mut)] tabular-nums">
              · {entries.length} line{entries.length === 1 ? '' : 's'}
            </span>
          ) : (
            <span data-testid={`${testId}-status`} className="text-[var(--rf-mut)]">
              · ready
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          {distinctTools.length > 1 && (
            <div className="flex items-center gap-1 mr-1 font-mono text-[10.5px]">
              <button
                type="button"
                onClick={() => setToolFilter('all')}
                className={`px-1.5 py-0.5 rounded border transition-colors ${
                  effectiveFilter === 'all'
                    ? 'border-[var(--rf-accent)] bg-[var(--rf-accent)]/15 text-[var(--rf-code-fg)]'
                    : 'border-white/10 text-[var(--rf-mut)] hover:text-[var(--rf-code-fg)]'
                }`}
              >
                All
              </button>
              {distinctTools.map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setToolFilter(t)}
                  className={`px-1.5 py-0.5 rounded border transition-colors ${
                    effectiveFilter === t
                      ? 'border-[var(--rf-accent)] bg-[var(--rf-accent)]/15 text-[var(--rf-code-fg)]'
                      : 'border-white/10 text-[var(--rf-mut)] hover:text-[var(--rf-code-fg)]'
                  }`}
                >
                  {t}
                </button>
              ))}
            </div>
          )}

          {entries.length > 0 && (
            <>
              <button
                type="button"
                onClick={() => void handleCopyAll()}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-white/15 bg-white/5 text-[11px] font-mono text-[var(--rf-code-fg)] hover:border-[var(--rf-accent)]"
              >
                {copied ? <Check className="w-3 h-3 text-[var(--rf-ok)]" /> : <Copy className="w-3 h-3" />}
                {copied ? 'Copied' : 'Copy'}
              </button>
              {onDownload && (
                <button
                  type="button"
                  onClick={onDownload}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-white/15 bg-white/5 text-[11px] font-mono text-[var(--rf-code-fg)] hover:border-[var(--rf-accent)]"
                >
                  <Download className="w-3 h-3" />
                  Log
                </button>
              )}
              {onClear && !isRunning && (
                <button
                  type="button"
                  onClick={onClear}
                  title="Clear terminal output"
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-white/15 bg-white/5 text-[11px] font-mono text-[var(--rf-mut)] hover:text-[var(--rf-code-fg)]"
                >
                  <Trash2 className="w-3 h-3" />
                </button>
              )}
            </>
          )}
        </div>
      </div>

      {/* Scrollable Monospace Output Body */}
      <div className="relative">
        <div
          ref={viewportRef}
          onScroll={handleScroll}
          role="log"
          aria-live="polite"
          data-testid={`${testId}-output`}
          className="h-[220px] overflow-y-auto px-3 py-2.5 font-mono text-[11.5px] leading-[1.55] space-y-0.5"
        >
          {visibleEntries.length === 0 ? (
            <div className="h-full flex items-center justify-center text-center text-[var(--rf-mut)] px-4">
              {emptyHint}
            </div>
          ) : (
            visibleEntries.map((entry) => {
              const isCmd = entry.line.startsWith('$ ');
              const lineColor =
                entry.stream === 'err'
                  ? 'text-[var(--rf-bad)]'
                  : entry.stream === 'stderr'
                    ? 'text-[var(--rf-warn)]'
                    : entry.stream === 'ok'
                      ? 'text-[var(--rf-ok)]'
                      : entry.stream === 'system'
                        ? 'text-[var(--rf-mut)]'
                        : isCmd
                          ? 'text-[var(--rf-accent)] font-medium'
                          : 'text-[var(--rf-code-fg)]';
              return (
                <div key={entry.id} className="flex items-start gap-2 break-all whitespace-pre-wrap">
                  <span className="text-[10.5px] text-[var(--rf-mut)]/75 shrink-0 select-none tabular-nums">
                    {formatClock(entry.ts)}
                  </span>
                  <span className="text-[10.5px] text-[var(--rf-accent)]/85 shrink-0 select-none">
                    [{entry.tool}]
                  </span>
                  <span className={lineColor}>{entry.line}</span>
                </div>
              );
            })
          )}
        </div>

        {!autoScroll && visibleEntries.length > 0 && (
          <button
            type="button"
            onClick={jumpToBottom}
            className="absolute bottom-2.5 right-3 inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[var(--rf-accent)]/60 bg-[var(--rf-panel)] text-[11px] font-mono text-[var(--rf-fg)] shadow-lg hover:brightness-110"
          >
            <ArrowDown className="w-3 h-3" aria-hidden="true" />
            Jump to bottom
          </button>
        )}
      </div>
    </div>
  );
}
