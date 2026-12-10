import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, ChevronUp, Copy, Download, Search, ShieldAlert } from 'lucide-react';
import { formatItemsExport } from '../shared/nodes/outputNodes';
import { extractItemIps, normalizeGraphHost } from '../shared/assetGraph';
import { groupTableItems } from '../shared/tableGrouping';
import type { FindingSeverity, LogEntry, ReconItem } from '../shared/types';
import { useReconStore } from '../store/useReconStore';
import { AssetGraph } from './AssetGraph';
import { HttpxResultsTable } from './HttpxResultsTable';

const SEVERITY_ORDER: FindingSeverity[] = ['critical', 'high', 'medium', 'low', 'info'];

export function RunConsole() {
  const activeRun = useReconStore((s) => s.activeRun);
  const workflow = useReconStore((s) => s.workflow);
  const consoleOpen = useReconStore((s) => s.consoleOpen);
  const consoleHeight = useReconStore((s) => s.consoleHeight);
  const consoleTab = useReconStore((s) => s.consoleTab);
  const selectedLogNodeId = useReconStore((s) => s.selectedLogNodeId);
  const setConsoleOpen = useReconStore((s) => s.setConsoleOpen);
  const setConsoleHeight = useReconStore((s) => s.setConsoleHeight);
  const setConsoleTab = useReconStore((s) => s.setConsoleTab);
  const setSelectedLogNodeId = useReconStore((s) => s.setSelectedLogNodeId);
  const setToast = useReconStore((s) => s.setToast);

  const [tableQuery, setTableQuery] = useState('');
  const [tableKind, setTableKind] = useState<string>('all');
  const [tableViewMode, setTableViewMode] = useState<'auto' | 'httpx' | 'all'>('auto');
  const [sortKey, setSortKey] = useState<'value' | 'kind' | 'sources'>('value');
  const [sortAsc, setSortAsc] = useState(true);
  const [selectedFindingKey, setSelectedFindingKey] = useState<string | null>(null);
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({});

  const toggleGroup = (groupKey: string) => {
    setExpandedGroups((prev) => ({ ...prev, [groupKey]: !prev[groupKey] }));
  };

  const logEndRef = useRef<HTMLDivElement>(null);

  const allLogs = useMemo(() => {
    if (!activeRun) return [] as Array<LogEntry & { nodeLabel: string }>;
    const list: Array<LogEntry & { nodeLabel: string }> = [];
    for (const nr of Object.values(activeRun.nodeResults)) {
      if (selectedLogNodeId !== 'all' && nr.nodeId !== selectedLogNodeId) continue;
      for (const l of nr.logs) {
        list.push({ ...l, nodeLabel: nr.nodeLabel });
      }
    }
    list.sort((a, b) => a.ts.localeCompare(b.ts));
    return list;
  }, [activeRun, selectedLogNodeId]);

  useEffect(() => {
    if (consoleTab === 'logs' && consoleOpen) {
      logEndRef.current?.scrollIntoView({ behavior: 'auto' });
    }
  }, [allLogs.length, consoleTab, consoleOpen]);

  const mergedItems = useMemo(() => {
    if (!activeRun) return [] as ReconItem[];
    if (activeRun.mergedItems.length > 0) return activeRun.mergedItems;
    const collected: ReconItem[] = [];
    for (const nr of Object.values(activeRun.nodeResults)) {
      collected.push(...nr.items);
    }
    return collected;
  }, [activeRun]);

  const hostItems = useMemo(
    () => mergedItems.filter((i) => i.kind === 'host'),
    [mergedItems],
  );

  const showHttpxTable =
    hostItems.length > 0 && (tableViewMode === 'httpx' || tableViewMode === 'auto');

  const filteredTableItems = useMemo(() => {
    const q = tableQuery.trim().toLowerCase();
    const list = mergedItems.filter((item) => {
      if (tableKind !== 'all' && item.kind !== tableKind) return false;
      if (!q) return true;
      return (
        item.value.toLowerCase().includes(q) ||
        item.kind.toLowerCase().includes(q) ||
        item.sources.some((s) => s.toLowerCase().includes(q)) ||
        (item.metadata?.title ?? '').toLowerCase().includes(q) ||
        (item.metadata?.recordType ?? '').toLowerCase().includes(q) ||
        (item.metadata?.recordValue ?? '').toLowerCase().includes(q) ||
        extractItemIps(item).some((ip) => ip.toLowerCase().includes(q))
      );
    });
    list.sort((a, b) => {
      const dir = sortAsc ? 1 : -1;
      if (sortKey === 'kind') return a.kind.localeCompare(b.kind) * dir;
      if (sortKey === 'sources') return (a.sources.length - b.sources.length) * dir;
      return a.value.localeCompare(b.value) * dir;
    });
    return list;
  }, [mergedItems, tableQuery, tableKind, sortKey, sortAsc]);

  const groupedTableRows = useMemo(() => groupTableItems(filteredTableItems), [filteredTableItems]);

  const findings = useMemo(
    () => mergedItems.filter((i) => i.kind === 'finding'),
    [mergedItems],
  );

  const selectedFinding = useMemo(
    () => findings.find((f) => f.key === selectedFindingKey) ?? findings[0] ?? null,
    [findings, selectedFindingKey],
  );

  const treeByRoot = useMemo(() => {
    const groups = new Map<string, { subdomains: ReconItem[]; ips: ReconItem[]; urls: ReconItem[]; findings: ReconItem[] }>();
    const seenIpPerRoot = new Map<string, Set<string>>();

    const addResolvedIps = (root: string, g: { ips: ReconItem[] }, item: ReconItem) => {
      const ips = extractItemIps(item);
      if (ips.length === 0) return;
      let seen = seenIpPerRoot.get(root);
      if (!seen) {
        seen = new Set<string>();
        seenIpPerRoot.set(root, seen);
      }
      const rawHost =
        item.kind === 'finding' && item.metadata?.matchedAt
          ? item.metadata.matchedAt
          : item.metadata?.httpx?.input ?? item.value;
      const host = normalizeGraphHost(rawHost);
      for (const ip of ips) {
        const dedupeKey = `${host}->${ip}`;
        if (seen.has(dedupeKey)) continue;
        seen.add(dedupeKey);
        g.ips.push({
          key: `resolved-ip:${root}:${dedupeKey}`,
          kind: 'ip',
          value: host && host !== ip ? `${host} → ${ip}` : ip,
          rootDomain: root,
          source: item.source,
          sources: item.sources,
          firstSeen: item.firstSeen,
          metadata: { ip },
        });
      }
    };

    for (const item of mergedItems) {
      const root = item.rootDomain || 'other';
      const g = groups.get(root) ?? { subdomains: [], ips: [], urls: [], findings: [] };
      if (item.kind === 'subdomain' || item.kind === 'host' || item.kind === 'domain') {
        g.subdomains.push(item);
        addResolvedIps(root, g, item);
      } else if (item.kind === 'dns_record') {
        g.ips.push(item);
        const assetClass = item.metadata?.assetClass ?? item.meta?.assetClass;
        if (assetClass === 'target_asset' && !g.subdomains.some((s) => s.value === item.value)) {
          g.subdomains.push(item);
        }
      } else if (item.kind === 'ip') {
        g.ips.push(item);
      } else if (item.kind === 'url') {
        g.urls.push(item);
      } else if (item.kind === 'finding') {
        g.findings.push(item);
        addResolvedIps(root, g, item);
      }
      groups.set(root, g);
    }
    return Array.from(groups.entries());
  }, [mergedItems]);

  const handleExport = (fmt: 'json' | 'csv' | 'txt' | 'markdown' | 'attack_surface_map') => {
    const content = formatItemsExport(filteredTableItems, fmt, workflow?.name ?? 'ReconFlow');
    const ext = fmt === 'markdown' || fmt === 'attack_surface_map' ? 'md' : fmt;
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fmt === 'attack_surface_map' ? 'attack-surface-map.md' : `reconflow-results.${ext}`;
    a.click();
    URL.revokeObjectURL(url);
    setToast({ kind: 'ok', message: `Exported ${filteredTableItems.length} items as .${ext}` });
  };

  const handleCopyAll = async () => {
    try {
      await navigator.clipboard.writeText(filteredTableItems.map((i) => i.value).join('\n'));
      setToast({ kind: 'ok', message: `Copied ${filteredTableItems.length} values to clipboard` });
    } catch {
      setToast({ kind: 'err', message: 'Clipboard access denied' });
    }
  };

  const startResize = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startY = e.clientY;
    const startH = consoleHeight;
    const onMove = (ev: PointerEvent) => {
      const maxH = Math.max(180, Math.min(540, window.innerHeight - 240));
      const next = Math.max(140, Math.min(maxH, startH + (startY - ev.clientY)));
      setConsoleHeight(next);
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const levelColor = (level: LogEntry['level']) => {
    switch (level) {
      case 'cmd':
        return 'text-[#7cc0f2]';
      case 'install':
        return 'text-[#e6b457]';
      case 'ok':
        return 'text-[#5fd08f]';
      case 'err':
      case 'stderr':
        return 'text-[#f08a7d]';
      case 'scope':
        return 'text-[#e0a53a]';
      case 'sys':
        return 'text-[#7f95a6]';
      default:
        return 'text-[#bcd3e3]';
    }
  };

  const severityColor = (sev?: FindingSeverity) => {
    switch (sev) {
      case 'critical':
      case 'high':
        return 'text-[var(--rf-bad)]';
      case 'medium':
        return 'text-[var(--rf-warn)]';
      case 'low':
        return 'text-[var(--rf-accent)]';
      default:
        return 'text-[var(--rf-mut)]';
    }
  };

  return (
    <section
      aria-label="Run console and results"
      className="relative z-20 shrink-0 overflow-hidden border-t border-[var(--rf-line)] bg-[var(--rf-panel)] flex flex-col"
      style={{
        height: consoleOpen ? `${consoleHeight}px` : '38px',
        maxHeight: consoleOpen ? 'calc(100vh - 230px)' : undefined,
      }}
    >
      {/* Resize handle */}
      {consoleOpen && (
        <div
          onPointerDown={startResize}
          className="h-1 cursor-ns-resize hover:bg-[var(--rf-accent)]/60 transition-colors"
          title="Drag to resize console"
        />
      )}

      {/* Console Header & Result Tabs */}
      <div className="h-9 shrink-0 px-3 border-b border-[var(--rf-line)] flex items-center justify-between gap-3 bg-[var(--rf-panel)]">
        <div className="flex items-center gap-1 overflow-x-auto" role="tablist" aria-label="Console views">
          {(
            [
              { id: 'logs', label: 'Console' },
              { id: 'table', label: `Table (${mergedItems.length})` },
              { id: 'tree', label: 'Tree' },
              { id: 'graph', label: 'Graph' },
              { id: 'findings', label: `Findings (${findings.length})` },
              { id: 'diff', label: `Diff${activeRun?.diff ? ` (+${activeRun.diff.added.length})` : ''}` },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={consoleTab === t.id}
              onClick={() => {
                setConsoleTab(t.id);
                if (!consoleOpen) setConsoleOpen(true);
              }}
              className={`px-2.5 py-1 text-[12px] font-medium rounded whitespace-nowrap shrink-0 transition-colors ${
                consoleTab === t.id
                  ? 'bg-[var(--rf-panel2)] text-[var(--rf-fg)]'
                  : 'text-[var(--rf-mut)] hover:text-[var(--rf-fg)]'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-3 text-[11.5px] font-mono text-[var(--rf-mut)] shrink-0">
          {activeRun && (
            <>
              <span
                className={
                  activeRun.status === 'done'
                    ? 'text-[var(--rf-ok)]'
                    : activeRun.status === 'failed'
                      ? 'text-[var(--rf-bad)]'
                      : activeRun.status === 'running'
                        ? 'text-[var(--rf-warn)]'
                        : 'text-[var(--rf-mut)]'
                }
              >
                {activeRun.status}
              </span>
              {activeRun.totalDroppedOutOfScope > 0 && (
                <span className="text-[var(--rf-warn)] hidden sm:inline">
                  {activeRun.totalDroppedOutOfScope} out-of-scope dropped
                </span>
              )}
              <span className="hidden md:inline">{activeRun.transportMode.toUpperCase()}</span>
            </>
          )}
          <button
            type="button"
            onClick={() => setConsoleOpen(!consoleOpen)}
            aria-label={consoleOpen ? 'Collapse console' : 'Expand console'}
            className="p-1 rounded hover:bg-[var(--rf-panel2)] text-[var(--rf-mut)] hover:text-[var(--rf-fg)]"
          >
            {consoleOpen ? <ChevronDown className="w-4 h-4" /> : <ChevronUp className="w-4 h-4" />}
          </button>
        </div>
      </div>

      {/* Drawer Content */}
      {consoleOpen && (
        <div className="flex-1 min-h-0 flex flex-col">
          {/* TAB 1: LIVE STREAMING LOGS */}
          {consoleTab === 'logs' && (
            <div className="flex-1 min-h-0 flex flex-col bg-[var(--rf-code)] text-[var(--rf-code-fg)]">
              {/* Per-node log tabs */}
              <div className="px-3 py-1 border-b border-white/10 flex items-center gap-1 overflow-x-auto shrink-0">
                <button
                  type="button"
                  onClick={() => setSelectedLogNodeId('all')}
                  className={`px-2 py-0.5 rounded font-mono text-[11px] whitespace-nowrap ${
                    selectedLogNodeId === 'all' ? 'bg-white/15 text-white' : 'text-[#8ea3b3] hover:text-white'
                  }`}
                >
                  All nodes
                </button>
                {activeRun &&
                  Object.values(activeRun.nodeResults).map((nr) => {
                    const itemCount = nr.itemCount ?? nr.items.length;
                    return (
                      <button
                        key={nr.nodeId}
                        type="button"
                        onClick={() => setSelectedLogNodeId(nr.nodeId)}
                        title={`${nr.nodeLabel}: ${itemCount} item(s) · ${nr.logs.length} log line(s)`}
                        data-testid={`console-node-tab-${nr.nodeId}`}
                        className={`px-2 py-0.5 rounded font-mono text-[11px] whitespace-nowrap flex items-center gap-1.5 ${
                          selectedLogNodeId === nr.nodeId ? 'bg-white/15 text-white' : 'text-[#8ea3b3] hover:text-white'
                        }`}
                      >
                        <span>{nr.nodeLabel}</span>
                        <span className="opacity-65 tabular-nums">({itemCount})</span>
                      </button>
                    );
                  })}
              </div>
              {activeRun && selectedLogNodeId !== 'all' && activeRun.nodeResults[selectedLogNodeId] && (() => {
                const nr = activeRun.nodeResults[selectedLogNodeId]!;
                return (
                  <div
                    data-testid="console-node-summary-bar"
                    className="px-3 py-1.5 border-b border-white/10 bg-black/25 flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-[11px] text-[#9fb3c3]"
                  >
                    <span>
                      in <strong className="text-white">{nr.inputCount ?? 0}</strong> → out{' '}
                      <strong className="text-[#5fd08f]">{nr.itemCount ?? nr.items.length}</strong>
                    </span>
                    <span>
                      dropped <strong className="text-[#e6b457]">{nr.droppedOutOfScope ?? 0}</strong>
                    </span>
                    <span>
                      parse_errors <strong className={nr.malformedLines ? 'text-[#f08a7d]' : 'text-white'}>{nr.malformedLines ?? 0}</strong>
                    </span>
                    {nr.durationMs != null && (
                      <span>
                        duration <strong className="text-white">{(nr.durationMs / 1000).toFixed(1)}s</strong>
                      </span>
                    )}
                    {nr.toolVersion && (
                      <span>
                        ver <strong className="text-white">{nr.toolVersion}</strong>
                      </span>
                    )}
                    {nr.skippedReason && (
                      <span className="text-[#e6b457]">skipped: {nr.skippedReason}</span>
                    )}
                  </div>
                );
              })()}
              <div className="flex-1 overflow-y-auto px-3 py-2 font-mono text-[12px] leading-[1.55]">
                {allLogs.length === 0 ? (
                  <div className="text-[#7f95a6]">
                    Ready. Click &quot;Run workflow&quot; to stream command execution, tool auto-installs, and scope checks line by line.
                  </div>
                ) : (
                  allLogs.map((l) => (
                    <div key={l.id} className="flex gap-2 break-all">
                      <span className="text-[#5e7384] shrink-0 select-none">
                        {new Date(l.ts).toLocaleTimeString([], { hour12: false })}
                      </span>
                      <span className="text-[#8ea3b3] shrink-0">[{l.nodeLabel}]</span>
                      <span className={levelColor(l.level)}>{l.message}</span>
                    </div>
                  ))
                )}
                <div ref={logEndRef} />
              </div>
            </div>
          )}

          {/* TAB 2: RESULTS TABLE */}
          {consoleTab === 'table' && (
            <div className="flex-1 min-h-0 flex flex-col bg-[var(--rf-bg)]">
              {hostItems.length > 0 && (
                <div className="px-3 py-1 border-b border-[var(--rf-line)] bg-[var(--rf-panel2)]/60 flex items-center justify-between gap-2 shrink-0">
                  <div className="flex items-center gap-1" role="tablist" aria-label="Results table view">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={showHttpxTable}
                      onClick={() => setTableViewMode('httpx')}
                      className={`px-2 py-0.5 rounded text-[11.5px] font-medium transition-colors ${
                        showHttpxTable
                          ? 'bg-[var(--rf-bg)] text-[var(--rf-fg)] border border-[var(--rf-line)]'
                          : 'text-[var(--rf-mut)] hover:text-[var(--rf-fg)]'
                      }`}
                    >
                      Live hosts · httpx ({hostItems.length})
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={!showHttpxTable}
                      onClick={() => setTableViewMode('all')}
                      className={`px-2 py-0.5 rounded text-[11.5px] font-medium transition-colors ${
                        !showHttpxTable
                          ? 'bg-[var(--rf-bg)] text-[var(--rf-fg)] border border-[var(--rf-line)]'
                          : 'text-[var(--rf-mut)] hover:text-[var(--rf-fg)]'
                      }`}
                    >
                      All items ({mergedItems.length})
                    </button>
                  </div>
                  <span className="text-[10.5px] font-mono text-[var(--rf-mut)] hidden sm:inline">
                    {showHttpxTable
                      ? 'Click any host row to inspect Network, HTTP, Fingerprint, Timing & Raw JSON'
                      : 'Combined view across all item types'}
                  </span>
                </div>
              )}

              {showHttpxTable ? (
                <HttpxResultsTable
                  items={hostItems}
                  workflowName={workflow?.name}
                  onNotify={setToast}
                />
              ) : (
                <>
                  <div className="px-3 py-1.5 border-b border-[var(--rf-line)] bg-[var(--rf-panel)] flex flex-wrap items-center gap-2">
                    <div className="relative flex-1 min-w-[180px] max-w-xs">
                      <Search className="w-3.5 h-3.5 absolute left-2.5 top-2 text-[var(--rf-mut)]" aria-hidden="true" />
                      <input
                        type="text"
                        value={tableQuery}
                        onChange={(e) => setTableQuery(e.target.value)}
                        placeholder="Filter assets, titles, tools..."
                        aria-label="Filter results"
                        className="w-full pl-8 pr-2.5 py-1 rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[12px] text-[var(--rf-fg)] focus:border-[var(--rf-accent)] focus:outline-none"
                      />
                    </div>
                    <select
                      aria-label="Filter by item type"
                      value={tableKind}
                      onChange={(e) => {
                        const next = e.target.value;
                        setTableKind(next);
                        if (next === 'host' && hostItems.length > 0) {
                          setTableViewMode('httpx');
                        }
                      }}
                      className="rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] px-2 py-1 text-[12px] text-[var(--rf-fg)]"
                    >
                      <option value="all">All types</option>
                      <option value="domain">Domains</option>
                      <option value="subdomain">Subdomains</option>
                      <option value="host">Live hosts</option>
                      <option value="ip">IPs</option>
                      <option value="port">Ports</option>
                      <option value="url">URLs</option>
                      <option value="endpoint">Endpoints</option>
                      <option value="js_file">JS files</option>
                      <option value="param">Parameters</option>
                      <option value="secret">Secrets (masked)</option>
                      <option value="tech">Technologies</option>
                      <option value="dns_record">DNS records</option>
                      <option value="email">Emails</option>
                      <option value="screenshot">Screenshots</option>
                      <option value="cloud_asset">Cloud assets</option>
                      <option value="finding">Findings</option>
                    </select>
                <div className="ml-auto flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void handleCopyAll()}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[var(--rf-line)] text-[11.5px] text-[var(--rf-fg)] hover:bg-[var(--rf-panel2)]"
                  >
                    <Copy className="w-3 h-3" aria-hidden="true" />
                    Copy
                  </button>
                  {(['json', 'csv', 'txt', 'markdown', 'attack_surface_map'] as const).map((fmt) => (
                    <button
                      key={fmt}
                      type="button"
                      onClick={() => handleExport(fmt)}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[var(--rf-line)] text-[11.5px] font-mono text-[var(--rf-fg)] hover:bg-[var(--rf-panel2)]"
                    >
                      <Download className="w-3 h-3" aria-hidden="true" />
                      {fmt === 'markdown' ? 'md' : fmt === 'attack_surface_map' ? 'map.md' : fmt}
                    </button>
                  ))}
                </div>
              </div>
              <div className="flex-1 overflow-auto">
                {filteredTableItems.length === 0 ? (
                  <div className="p-6 text-center text-[13px] text-[var(--rf-mut)]">
                    No items match the current filter. Run a workflow to collect reconnaissance results.
                  </div>
                ) : (
                  <table className="w-full text-left border-collapse text-[12px]">
                    <thead className="sticky top-0 bg-[var(--rf-panel)] border-b border-[var(--rf-line)] text-[11px] font-mono text-[var(--rf-mut)]">
                      <tr>
                        <th className="py-1.5 px-3">
                          <button type="button" onClick={() => { setSortKey('kind'); setSortAsc(sortKey === 'kind' ? !sortAsc : true); }}>
                            Type
                          </button>
                        </th>
                        <th className="py-1.5 px-3">
                          <button type="button" onClick={() => { setSortKey('value'); setSortAsc(sortKey === 'value' ? !sortAsc : true); }}>
                            Asset / Value
                          </button>
                        </th>
                        <th className="py-1.5 px-3">Details</th>
                        <th className="py-1.5 px-3">
                          <button type="button" onClick={() => { setSortKey('sources'); setSortAsc(sortKey === 'sources' ? !sortAsc : false); }}>
                            Found by
                          </button>
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--rf-line)] font-mono">
                      {groupedTableRows.slice(0, 250).map((row) => {
                        const item = row.primary;
                        const isGrouped = row.extraCount > 0;
                        const isExpanded = Boolean(expandedGroups[row.groupKey]);
                        const renderDetails = (targetItem: ReconItem) => {
                          const resolvedIps =
                            targetItem.kind !== 'dns_record' && targetItem.kind !== 'ip'
                              ? extractItemIps(targetItem)
                              : [];
                          return (
                            <>
                              {targetItem.metadata?.statusCode && <span>HTTP {targetItem.metadata.statusCode}</span>}
                              {resolvedIps.length > 0 && (
                                <span>
                                  {targetItem.metadata?.statusCode ? ' · ' : ''}
                                  IP {resolvedIps.join(', ')}
                                </span>
                              )}
                              {targetItem.metadata?.title && <span> · {targetItem.metadata.title}</span>}
                              {targetItem.metadata?.tech && targetItem.metadata.tech.length > 0 && (
                                <span> · {targetItem.metadata.tech.join(', ')}</span>
                              )}
                            {targetItem.metadata?.recordType && (
                              <span className="inline-flex items-center gap-1.5 flex-wrap">
                                <span>
                                  {targetItem.metadata.recordType} → {targetItem.metadata.recordValue}
                                </span>
                                {targetItem.metadata.assetClass && (
                                  <span
                                    title={targetItem.metadata.assetReason ?? targetItem.metadata.assetClass}
                                    className={`px-1 py-0.5 rounded text-[10px] leading-none border ${
                                      targetItem.metadata.assetClass === 'target_asset'
                                        ? 'border-[var(--rf-ok)]/40 bg-[var(--rf-ok)]/10 text-[var(--rf-ok)]'
                                        : targetItem.metadata.assetClass === 'dns_intel'
                                          ? 'border-[var(--rf-warn)]/40 bg-[var(--rf-warn)]/10 text-[var(--rf-warn)]'
                                          : 'border-[var(--rf-line)] bg-[var(--rf-panel2)] text-[var(--rf-mut)]'
                                    }`}
                                  >
                                    {targetItem.metadata.assetClass === 'target_asset'
                                      ? 'asset'
                                      : targetItem.metadata.assetClass === 'dns_intel'
                                        ? 'intel'
                                        : '3rd-party'}
                                  </span>
                                )}
                              </span>
                            )}
                            {targetItem.metadata?.severity && (
                              <span className={severityColor(targetItem.metadata.severity)}>
                                {resolvedIps.length > 0 ? ' · ' : ''}
                                {targetItem.metadata.severity.toUpperCase()}
                              </span>
                            )}
                          </>
                          );
                        };
                        const renderSources = (srcs: string[]) => {
                          if (srcs.length > 2) {
                            return (
                              <span className="inline-flex items-center gap-1.5" title={srcs.join(' · ')}>
                                <span>{srcs[0]}</span>
                                <span className="px-1.5 py-0.2 rounded border border-[var(--rf-accent)]/40 bg-[var(--rf-accent)]/12 text-[var(--rf-accent)] text-[10.5px] font-semibold tabular-nums">
                                  +{srcs.length - 1}
                                </span>
                              </span>
                            );
                          }
                          return <span>{srcs.join(' · ')}</span>;
                        };
                        return (
                          <Fragment key={row.groupKey}>
                            <tr
                              className={`hover:bg-[var(--rf-panel)]/70 ${isGrouped ? 'cursor-pointer' : ''}`}
                              onClick={isGrouped ? () => toggleGroup(row.groupKey) : undefined}
                            >
                              <td className="py-1.5 px-3 text-[var(--rf-mut)] whitespace-nowrap">{item.kind}</td>
                              <td className="py-1.5 px-3 text-[var(--rf-fg)] break-all max-w-md">
                                <span className="inline-flex items-center gap-1.5 flex-wrap">
                                  {isGrouped && (
                                    <span className="text-[var(--rf-mut)] inline-flex items-center">
                                      {isExpanded ? (
                                        <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
                                      ) : (
                                        <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
                                      )}
                                    </span>
                                  )}
                                  <span>{item.value}</span>
                                  {isGrouped && (
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        toggleGroup(row.groupKey);
                                      }}
                                      aria-expanded={isExpanded}
                                      title={`Found ${row.totalCount} times — click to ${isExpanded ? 'collapse' : 'expand'} all ${row.totalCount} entries`}
                                      className="px-1.5 py-0.5 rounded border border-[var(--rf-accent)]/45 bg-[var(--rf-accent)]/12 hover:bg-[var(--rf-accent)]/20 text-[var(--rf-accent)] text-[10.5px] font-semibold leading-none tabular-nums transition-colors"
                                    >
                                      +{row.extraCount}
                                    </button>
                                  )}
                                </span>
                              </td>
                              <td className="py-1.5 px-3 text-[var(--rf-mut)] text-[11.5px]">
                                {renderDetails(item)}
                                {isGrouped && !isExpanded && (
                                  <span className="ml-2 text-[10.5px] text-[var(--rf-mut)]/80">
                                    ({row.totalCount} records)
                                  </span>
                                )}
                              </td>
                              <td className="py-1.5 px-3 text-[var(--rf-accent)] text-[11.5px] whitespace-nowrap">
                                {renderSources(row.allSources)}
                              </td>
                            </tr>
                            {isGrouped &&
                              isExpanded &&
                              row.items.slice(1).map((subItem) => (
                                <tr
                                  key={`${row.groupKey}::sub::${subItem.key}`}
                                  className="bg-[var(--rf-panel)]/40 hover:bg-[var(--rf-panel)]/70"
                                >
                                  <td className="py-1 px-3 pl-7 text-[var(--rf-mut)]/75 text-[11px] whitespace-nowrap">
                                    ↳ {subItem.kind}
                                  </td>
                                  <td className="py-1 px-3 text-[var(--rf-fg)]/80 text-[11.5px] break-all max-w-md">
                                    {subItem.value}
                                  </td>
                                  <td className="py-1 px-3 text-[var(--rf-mut)] text-[11.5px]">
                                    {renderDetails(subItem)}
                                  </td>
                                  <td className="py-1 px-3 text-[var(--rf-accent)]/85 text-[11px] whitespace-nowrap">
                                    {renderSources(subItem.sources)}
                                  </td>
                                </tr>
                              ))}
                          </Fragment>
                        );
                      })}
                    </tbody>
                  </table>
                )}
              </div>
                </>
              )}
            </div>
          )}

          {/* TAB 3: ASSET TREE */}
          {consoleTab === 'tree' && (
            <div className="flex-1 overflow-y-auto p-3 bg-[var(--rf-bg)] font-mono text-[12px] space-y-3">
              {treeByRoot.length === 0 ? (
                <div className="p-4 text-center text-[var(--rf-mut)] font-sans text-[13px]">
                  No hierarchical assets discovered yet.
                </div>
              ) : (
                treeByRoot.map(([root, group]) => (
                  <div key={root} className="border border-[var(--rf-line)] rounded-md bg-[var(--rf-panel)] p-3">
                    <div className="font-semibold text-[var(--rf-accent)]">{root}</div>
                    <div className="mt-2 grid grid-cols-1 md:grid-cols-3 gap-3 text-[11.5px]">
                      <div>
                        <div className="text-[var(--rf-mut)] mb-1">Subdomains &amp; Hosts ({group.subdomains.length})</div>
                        <ul className="space-y-0.5 text-[var(--rf-fg)]">
                          {group.subdomains.slice(0, 20).map((s) => (
                            <li key={s.key} className="truncate">
                              {s.value}
                              {s.metadata?.statusCode ? ` [${s.metadata.statusCode}]` : ''}
                            </li>
                          ))}
                        </ul>
                      </div>
                      <div>
                        <div className="text-[var(--rf-mut)] mb-1">IPs &amp; DNS ({group.ips.length})</div>
                        <ul className="space-y-0.5 text-[var(--rf-fg)]">
                          {group.ips.slice(0, 20).map((ip) => (
                            <li key={ip.key} className="truncate">
                              {ip.metadata?.recordType ? `${ip.metadata.recordType} ${ip.metadata.recordValue}` : ip.value}
                            </li>
                          ))}
                        </ul>
                      </div>
                      <div>
                        <div className="text-[var(--rf-mut)] mb-1">URLs ({group.urls.length})</div>
                        <ul className="space-y-0.5 text-[var(--rf-fg)]">
                          {group.urls.slice(0, 20).map((u) => (
                            <li key={u.key} className="truncate" title={u.value}>
                              {u.value}
                            </li>
                          ))}
                        </ul>
                      </div>
                    </div>
                  </div>
                ))
              )}
            </div>
          )}

          {/* TAB 4: FORCE-DIRECTED GRAPH */}
          {consoleTab === 'graph' && (
            <div className="flex-1 min-h-0">
              <AssetGraph items={mergedItems} />
            </div>
          )}

          {/* TAB 5: FINDINGS WITH REQUEST/RESPONSE VIEWER */}
          {consoleTab === 'findings' && (
            <div className="flex-1 min-h-0 grid grid-cols-1 md:grid-cols-2 bg-[var(--rf-bg)]">
              <div className="overflow-y-auto border-r border-[var(--rf-line)] divide-y divide-[var(--rf-line)]">
                {findings.length === 0 ? (
                  <div className="p-6 text-center text-[13px] text-[var(--rf-mut)]">
                    No nuclei findings recorded in this run.
                  </div>
                ) : (
                  SEVERITY_ORDER.flatMap((sev) =>
                    findings
                      .filter((f) => (f.metadata?.severity ?? 'info') === sev)
                      .map((f) => (
                        <button
                          key={f.key}
                          type="button"
                          onClick={() => setSelectedFindingKey(f.key)}
                          className={`w-full text-left px-3 py-2 flex items-start justify-between gap-2 transition-colors ${
                            selectedFinding?.key === f.key ? 'bg-[var(--rf-panel2)]' : 'hover:bg-[var(--rf-panel)]'
                          }`}
                        >
                          <div className="min-w-0">
                            <div className="font-mono text-[12px] font-medium text-[var(--rf-fg)] truncate">
                              {f.metadata?.templateId ?? f.value}
                            </div>
                            <div className="font-mono text-[11px] text-[var(--rf-mut)] truncate">
                              {f.metadata?.matchedAt ?? f.value}
                            </div>
                          </div>
                          <span className={`font-mono text-[11px] uppercase shrink-0 ${severityColor(f.metadata?.severity)}`}>
                            {f.metadata?.severity ?? 'info'}
                          </span>
                        </button>
                      )),
                  )
                )}
              </div>
              <div className="overflow-y-auto p-3 space-y-2.5 bg-[var(--rf-panel)]">
                {selectedFinding ? (
                  <>
                    <div className="flex items-center justify-between gap-2">
                      <div className="font-mono text-[13px] font-semibold text-[var(--rf-fg)]">
                        {selectedFinding.metadata?.templateName ?? selectedFinding.metadata?.templateId}
                      </div>
                      <span className={`font-mono text-[11px] uppercase ${severityColor(selectedFinding.metadata?.severity)}`}>
                        {selectedFinding.metadata?.severity}
                      </span>
                    </div>
                    <div className="font-mono text-[11.5px] text-[var(--rf-accent)] break-all">
                      {selectedFinding.metadata?.matchedAt}
                    </div>
                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-2">
                      <div>
                        <div className="font-mono text-[10.5px] uppercase text-[var(--rf-mut)] mb-1">Request snippet</div>
                        <pre className="rounded bg-[var(--rf-code)] text-[var(--rf-code-fg)] p-2 font-mono text-[11px] overflow-x-auto whitespace-pre-wrap">
                          {selectedFinding.metadata?.requestSnippet || 'No HTTP request snippet captured.'}
                        </pre>
                      </div>
                      <div>
                        <div className="font-mono text-[10.5px] uppercase text-[var(--rf-mut)] mb-1">Response snippet</div>
                        <pre className="rounded bg-[var(--rf-code)] text-[var(--rf-code-fg)] p-2 font-mono text-[11px] overflow-x-auto whitespace-pre-wrap">
                          {selectedFinding.metadata?.responseSnippet || 'No HTTP response snippet captured.'}
                        </pre>
                      </div>
                    </div>
                  </>
                ) : (
                  <div className="text-[12.5px] text-[var(--rf-mut)] flex items-center gap-2">
                    <ShieldAlert className="w-4 h-4" aria-hidden="true" />
                    Select a finding to inspect its matched template, request, and response snippets.
                  </div>
                )}
              </div>
            </div>
          )}

          {/* TAB 6: DIFF AGAINST PREVIOUS RUN */}
          {consoleTab === 'diff' && (
            <div className="flex-1 overflow-y-auto p-3 bg-[var(--rf-bg)] font-mono text-[12px]">
              {!activeRun?.diff ? (
                <div className="text-center p-5 text-[var(--rf-mut)] font-sans text-[13px]">
                  Run the workflow to establish a baseline and compute asset diffs against prior runs.
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center gap-4 text-[12px]">
                    <span className="text-[var(--rf-ok)]">+{activeRun.diff.added.length} new</span>
                    <span className="text-[var(--rf-bad)]">-{activeRun.diff.removed.length} removed</span>
                    <span className="text-[var(--rf-mut)]">{activeRun.diff.unchangedCount} unchanged</span>
                    <span className="text-[var(--rf-mut)]">
                      Baseline: {activeRun.diff.previousRunId ?? 'initial run'}
                    </span>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <div className="border border-[var(--rf-line)] rounded-md bg-[var(--rf-panel)] p-2.5">
                      <div className="text-[11px] uppercase text-[var(--rf-ok)] mb-1.5">Added since previous run</div>
                      {activeRun.diff.added.length === 0 ? (
                        <div className="text-[var(--rf-mut)] text-[11.5px]">No newly discovered assets.</div>
                      ) : (
                        <ul className="space-y-0.5 text-[11.5px]">
                          {activeRun.diff.added.slice(0, 60).map((i) => (
                            <li key={i.key} className="truncate text-[var(--rf-fg)]">
                              + [{i.kind}] {i.value}
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                    <div className="border border-[var(--rf-line)] rounded-md bg-[var(--rf-panel)] p-2.5">
                      <div className="text-[11px] uppercase text-[var(--rf-bad)] mb-1.5">Removed since previous run</div>
                      {activeRun.diff.removed.length === 0 ? (
                        <div className="text-[var(--rf-mut)] text-[11.5px]">No assets disappeared.</div>
                      ) : (
                        <ul className="space-y-0.5 text-[11.5px]">
                          {activeRun.diff.removed.slice(0, 60).map((i) => (
                            <li key={i.key} className="truncate text-[var(--rf-fg)]">
                              - [{i.kind}] {i.value}
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
