import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Columns3,
  Copy,
  Download,
  ExternalLink,
  Layers,
  RotateCcw,
  Search,
  X,
} from 'lucide-react';
import {
  DEFAULT_HTTPX_VISIBLE_COLUMNS,
  HTTPX_COLUMNS,
  computeHttpxSummary,
  exportHttpxRowsCsv,
  exportHttpxRowsJson,
  filterAndSortHttpxRows,
  formatBytesCompact,
  formatCpeLabel,
  groupHttpxRows,
  isSafeHttpUrl,
  normalizeHttpxRow,
  type HttpxColumnId,
  type HttpxFilterState,
  type HttpxGroupBy,
  type HttpxSortState,
  type HttpxStatusClass,
  type NormalizedHttpxRow,
} from '../shared/httpxResults';
import type { ReconItem } from '../shared/types';

interface HttpxResultsTableProps {
  items: ReconItem[];
  workflowName?: string;
  onNotify?: (toast: { kind: 'ok' | 'err'; message: string }) => void;
}

const DEFAULT_FILTER: HttpxFilterState = {
  query: '',
  statusClass: 'all',
  tech: '',
  ip: '',
  attentionOnly: false,
};

const PAGE_SIZE_OPTIONS = [50, 100, 250] as const;

function statusBadgeClass(cls: HttpxStatusClass): string {
  switch (cls) {
    case '2xx':
      return 'border-[var(--rf-ok)]/45 bg-[var(--rf-ok)]/15 text-[var(--rf-ok)]';
    case '3xx':
      return 'border-[var(--rf-accent)]/45 bg-[var(--rf-accent)]/15 text-[var(--rf-accent)]';
    case '4xx':
      return 'border-[var(--rf-warn)]/45 bg-[var(--rf-warn)]/15 text-[var(--rf-warn)]';
    case '5xx':
      return 'border-[var(--rf-bad)]/45 bg-[var(--rf-bad)]/15 text-[var(--rf-bad)]';
    default:
      return 'border-[var(--rf-line)] bg-[var(--rf-panel2)] text-[var(--rf-mut)]';
  }
}

function formatNum(n: number | null): string {
  return n === null ? '-' : n.toLocaleString();
}

function safeDownload(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function DetailRow({ label, value }: { label: string; value: string | null | undefined }) {
  const display = value && value.trim().length > 0 ? value : '-';
  return (
    <div className="grid grid-cols-[118px_minmax(0,1fr)] gap-2 py-0.5 text-[11.5px]">
      <span className="text-[var(--rf-mut)]">{label}</span>
      <span className="font-mono text-[var(--rf-fg)] break-words [overflow-wrap:anywhere]">{display}</span>
    </div>
  );
}

function ExpandedRowDetail({
  row,
  colSpan,
  onCopyRaw,
}: {
  row: NormalizedHttpxRow;
  colSpan: number;
  onCopyRaw: (text: string) => void;
}) {
  const [tab, setTab] = useState<'overview' | 'raw'>('overview');
  const detailRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    detailRef.current?.scrollIntoView({ block: 'nearest', behavior: 'auto' });
  }, []);

  const rawJsonString = useMemo(() => JSON.stringify(row.raw, null, 2), [row.raw]);

  const tlsIssuer = useMemo(() => {
    if (!row.tls) return null;
    const parts: string[] = [];
    if (row.tls.issuer_cn) parts.push(row.tls.issuer_cn);
    if (Array.isArray(row.tls.issuer_org) && row.tls.issuer_org.length > 0) {
      parts.push(`(${row.tls.issuer_org.join(', ')})`);
    }
    return parts.length > 0 ? parts.join(' ') : null;
  }, [row.tls]);

  const tlsSans = useMemo(() => {
    if (!row.tls || !Array.isArray(row.tls.subject_an) || row.tls.subject_an.length === 0) return null;
    return row.tls.subject_an.join(', ');
  }, [row.tls]);

  const asnSummary = useMemo(() => {
    if (!row.asn) return null;
    const parts = [row.asn.as_number, row.asn.as_name, row.asn.as_country].filter(Boolean);
    return parts.length > 0 ? parts.join(' · ') : null;
  }, [row.asn]);

  const cdnSummary = useMemo(() => {
    if (row.cdnName) {
      return row.cdnType ? `${row.cdnName} (${row.cdnType})` : row.cdnName;
    }
    if (row.cdn === true) return 'Detected';
    if (row.cdn === false) return 'No';
    return null;
  }, [row.cdn, row.cdnName, row.cdnType]);

  return (
    <tr className="bg-[var(--rf-panel)]/75">
      <td colSpan={colSpan} className="p-0 border-b border-[var(--rf-line)]">
        <div
          ref={detailRef}
          className="px-4 py-3 space-y-3"
          data-testid={`httpx-detail-${row.host}`}
          onClick={(e) => e.stopPropagation()}
        >
          {/* Detail header & tab switch */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--rf-line)] pb-2">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setTab('overview')}
                className={`px-2.5 py-1 rounded text-[11.5px] font-medium transition-colors ${
                  tab === 'overview'
                    ? 'bg-[var(--rf-accent)]/15 text-[var(--rf-accent)] border border-[var(--rf-accent)]/40'
                    : 'text-[var(--rf-mut)] hover:text-[var(--rf-fg)] border border-transparent'
                }`}
              >
                Overview
              </button>
              <button
                type="button"
                onClick={() => setTab('raw')}
                className={`px-2.5 py-1 rounded text-[11.5px] font-medium transition-colors ${
                  tab === 'raw'
                    ? 'bg-[var(--rf-accent)]/15 text-[var(--rf-accent)] border border-[var(--rf-accent)]/40'
                    : 'text-[var(--rf-mut)] hover:text-[var(--rf-fg)] border border-transparent'
                }`}
              >
                Raw JSON
              </button>
              {row.attention.hasAny && (
                <span className="ml-2 inline-flex items-center gap-1 text-[11px] text-[var(--rf-warn)]">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  {row.attention.reasons.join(' · ')}
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={() => onCopyRaw(rawJsonString)}
              className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[11px] text-[var(--rf-fg)] hover:bg-[var(--rf-panel2)]"
            >
              <Copy className="w-3 h-3" aria-hidden="true" />
              Copy JSON
            </button>
          </div>

          {tab === 'overview' ? (
            <div className="grid grid-cols-1 lg:grid-cols-2 xl:grid-cols-4 gap-3">
              {/* Network */}
              <div className="rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] p-2.5 space-y-1">
                <div className="text-[10.5px] font-mono uppercase tracking-wider text-[var(--rf-mut)] border-b border-[var(--rf-line)] pb-1 mb-1">
                  Network
                </div>
                <DetailRow label="Primary IP" value={row.primaryIp} />
                <DetailRow label="A records" value={row.ips.length > 0 ? row.ips.join(', ') : null} />
                <DetailRow label="Port" value={row.port} />
                <DetailRow
                  label="Resolvers"
                  value={row.resolvers.length > 0 ? row.resolvers.join(', ') : null}
                />
                {row.cname.length > 0 && <DetailRow label="CNAME" value={row.cname.join(', ')} />}
                {cdnSummary && <DetailRow label="CDN" value={cdnSummary} />}
                {asnSummary && <DetailRow label="ASN" value={asnSummary} />}
                {row.asn?.as_range && row.asn.as_range.length > 0 && (
                  <DetailRow label="ASN range" value={row.asn.as_range.join(', ')} />
                )}
              </div>

              {/* HTTP */}
              <div className="rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] p-2.5 space-y-1">
                <div className="text-[10.5px] font-mono uppercase tracking-wider text-[var(--rf-mut)] border-b border-[var(--rf-line)] pb-1 mb-1">
                  HTTP
                </div>
                <DetailRow
                  label="Status"
                  value={row.statusCode !== null ? String(row.statusCode) : null}
                />
                <DetailRow
                  label="Redirect chain"
                  value={row.chainStatusCodes.length > 0 ? row.chainStatusCodes.join(' -> ') : null}
                />
                <DetailRow label="Final URL" value={row.finalUrl} />
                <DetailRow label="Method / Scheme" value={[row.method, row.scheme].filter(Boolean).join(' · ') || null} />
                <DetailRow label="Path" value={row.path} />
                <DetailRow label="Content-Type" value={row.contentType} />
                <DetailRow
                  label="Length / W / L"
                  value={
                    row.contentLength !== null || row.words !== null || row.lines !== null
                      ? `${row.contentLength !== null ? `${row.contentLength.toLocaleString()} B` : '-'} · ${formatNum(row.words)}w · ${formatNum(row.lines)}L`
                      : null
                  }
                />
              </div>

              {/* Fingerprint */}
              <div className="rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] p-2.5 space-y-1">
                <div className="text-[10.5px] font-mono uppercase tracking-wider text-[var(--rf-mut)] border-b border-[var(--rf-line)] pb-1 mb-1">
                  Fingerprint
                </div>
                <DetailRow label="Webserver" value={row.webserver} />
                <DetailRow label="Tech" value={row.tech.length > 0 ? row.tech.join(', ') : null} />
                <DetailRow
                  label="CPE"
                  value={
                    row.cpeEntries.length > 0
                      ? row.cpeEntries.map((c) => c.cpe ?? formatCpeLabel(c)).join(', ')
                      : null
                  }
                />
                <DetailRow label="pHash" value={row.pHash} />
                <DetailRow
                  label="Favicon"
                  value={
                    row.favicon
                      ? row.faviconPath
                        ? `${row.favicon} (${row.faviconPath})`
                        : row.favicon
                      : null
                  }
                />
                {row.jarm && <DetailRow label="JARM" value={row.jarm} />}
                {row.tls && (
                  <>
                    <DetailRow label="TLS issuer" value={tlsIssuer} />
                    <DetailRow label="TLS subject" value={row.tls.subject_cn ?? null} />
                    <DetailRow label="TLS SANs" value={tlsSans} />
                    <DetailRow label="TLS expiry" value={row.tls.not_after ?? null} />
                    {row.tls.tls_version && (
                      <DetailRow
                        label="TLS version"
                        value={[row.tls.tls_version, row.tls.cipher].filter(Boolean).join(' · ')}
                      />
                    )}
                  </>
                )}
              </div>

              {/* Timing & Provenance */}
              <div className="rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] p-2.5 space-y-1">
                <div className="text-[10.5px] font-mono uppercase tracking-wider text-[var(--rf-mut)] border-b border-[var(--rf-line)] pb-1 mb-1">
                  Timing
                </div>
                <DetailRow label="Response time" value={row.responseTime} />
                <DetailRow label="Timestamp" value={row.timestamp} />
                <DetailRow
                  label="Failed"
                  value={row.failed === null ? null : row.failed ? 'true' : 'false'}
                />
                <DetailRow label="Source node" value={row.sourceLabel} />
              </div>

              {/* Response headers (rendered full-width when captured) */}
              {row.headers.length > 0 && (
                <div className="lg:col-span-2 xl:col-span-4 rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] p-2.5">
                  <div className="text-[10.5px] font-mono uppercase tracking-wider text-[var(--rf-mut)] border-b border-[var(--rf-line)] pb-1 mb-1.5">
                    Response Headers ({row.headers.length})
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-x-4 gap-y-0.5 font-mono text-[11px]">
                    {row.headers.map(([k, v]) => (
                      <div key={k} className="flex gap-2 break-all">
                        <span className="text-[var(--rf-accent)] shrink-0">{k}:</span>
                        <span className="text-[var(--rf-fg)]">{v}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ) : (
            <pre className="rounded border border-[var(--rf-line)] bg-[var(--rf-code)] text-[var(--rf-code-fg)] p-3 font-mono text-[11px] leading-[1.5] overflow-x-auto max-h-72">
              {rawJsonString}
            </pre>
          )}
        </div>
      </td>
    </tr>
  );
}

export function HttpxResultsTable({ items, workflowName, onNotify }: HttpxResultsTableProps) {
  const [filter, setFilter] = useState<HttpxFilterState>(DEFAULT_FILTER);
  const [sort, setSort] = useState<HttpxSortState>({ column: 'host', asc: true });
  const [groupBy, setGroupBy] = useState<HttpxGroupBy>('none');
  const [visibleColumns, setVisibleColumns] = useState<Record<HttpxColumnId, boolean>>(
    () => ({ ...DEFAULT_HTTPX_VISIBLE_COLUMNS }),
  );
  const [columnsMenuOpen, setColumnsMenuOpen] = useState(false);
  const [expandedKeys, setExpandedKeys] = useState<Record<string, boolean>>({});
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(100);

  const columnsMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!columnsMenuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (columnsMenuRef.current && !columnsMenuRef.current.contains(e.target as Node)) {
        setColumnsMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setColumnsMenuOpen(false);
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [columnsMenuOpen]);

  const normalizedRows = useMemo(() => items.map(normalizeHttpxRow), [items]);
  const summary = useMemo(() => computeHttpxSummary(normalizedRows), [normalizedRows]);

  const { allTechs, allIps } = useMemo(() => {
    const techSet = new Set<string>();
    const ipSet = new Set<string>();
    for (const r of normalizedRows) {
      for (const t of r.tech) techSet.add(t);
      for (const ip of r.ips) ipSet.add(ip);
    }
    return {
      allTechs: Array.from(techSet).sort((a, b) => a.localeCompare(b)),
      allIps: Array.from(ipSet).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })),
    };
  }, [normalizedRows]);

  const filteredRows = useMemo(
    () => filterAndSortHttpxRows(normalizedRows, filter, sort),
    [normalizedRows, filter, sort],
  );

  // Reset pagination whenever filter/sort/grouping/pageSize changes
  useEffect(() => {
    setPage(1);
  }, [filter, sort, groupBy, pageSize]);

  const totalPages = Math.max(1, Math.ceil(filteredRows.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const pageStart = (safePage - 1) * pageSize;
  const pageEnd = Math.min(filteredRows.length, pageStart + pageSize);

  const groups = useMemo(() => {
    if (groupBy === 'none') {
      return [{ groupKey: '__all__', label: 'All hosts', rows: filteredRows.slice(pageStart, pageEnd) }];
    }
    // Group all filtered rows, then paginate across groups so huge datasets stay snappy
    const allGroups = groupHttpxRows(filteredRows, groupBy);
    let remainingSkip = pageStart;
    let remainingTake = pageSize;
    const sliced: Array<{ groupKey: string; label: string; totalInGroup: number; rows: NormalizedHttpxRow[] }> = [];
    for (const g of allGroups) {
      if (remainingTake <= 0) break;
      if (remainingSkip >= g.rows.length) {
        remainingSkip -= g.rows.length;
        continue;
      }
      const chunk = g.rows.slice(remainingSkip, remainingSkip + remainingTake);
      remainingSkip = 0;
      remainingTake -= chunk.length;
      sliced.push({ groupKey: g.groupKey, label: g.label, totalInGroup: g.rows.length, rows: chunk });
    }
    return sliced;
  }, [filteredRows, groupBy, pageStart, pageEnd, pageSize]);

  const activeColumns = useMemo(
    () => HTTPX_COLUMNS.filter((c) => visibleColumns[c.id]),
    [visibleColumns],
  );

  const hasActiveFilters =
    filter.query.trim().length > 0 ||
    filter.statusClass !== 'all' ||
    filter.tech !== '' ||
    filter.ip !== '' ||
    filter.attentionOnly;

  const handleSort = (col: HttpxColumnId) => {
    setSort((prev) =>
      prev.column === col ? { column: col, asc: !prev.asc } : { column: col, asc: col !== 'size' && col !== 'responseTime' },
    );
  };

  const toggleRow = (key: string) => {
    setExpandedKeys((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const toggleGroupCollapse = (groupKey: string) => {
    setCollapsedGroups((prev) => ({ ...prev, [groupKey]: !prev[groupKey] }));
  };

  const toggleColumn = (id: HttpxColumnId) => {
    setVisibleColumns((prev) => {
      const next = { ...prev, [id]: !prev[id] };
      // Prevent hiding every single column
      if (!Object.values(next).some(Boolean)) return prev;
      return next;
    });
  };

  const handleExportCsv = () => {
    const csv = exportHttpxRowsCsv(filteredRows, visibleColumns);
    const slug = (workflowName ?? 'reconflow').toLowerCase().replace(/[^a-z0-9]+/g, '-');
    safeDownload(`${slug}-httpx-results.csv`, csv, 'text/csv;charset=utf-8');
    onNotify?.({ kind: 'ok', message: `Exported ${filteredRows.length} hosts as CSV` });
  };

  const handleExportJson = () => {
    const json = exportHttpxRowsJson(filteredRows);
    const slug = (workflowName ?? 'reconflow').toLowerCase().replace(/[^a-z0-9]+/g, '-');
    safeDownload(`${slug}-httpx-results.json`, json, 'application/json;charset=utf-8');
    onNotify?.({ kind: 'ok', message: `Exported ${filteredRows.length} hosts as JSON` });
  };

  const handleCopyUrls = async () => {
    try {
      await navigator.clipboard.writeText(filteredRows.map((r) => r.url).join('\n'));
      onNotify?.({ kind: 'ok', message: `Copied ${filteredRows.length} URLs to clipboard` });
    } catch {
      onNotify?.({ kind: 'err', message: 'Clipboard access denied' });
    }
  };

  const handleCopyRaw = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      onNotify?.({ kind: 'ok', message: 'Copied raw httpx JSON to clipboard' });
    } catch {
      onNotify?.({ kind: 'err', message: 'Clipboard access denied' });
    }
  };

  const renderCell = (row: NormalizedHttpxRow, colId: HttpxColumnId) => {
    switch (colId) {
      case 'host': {
        const safeUrl = isSafeHttpUrl(row.url);
        return (
          <div className="min-w-[190px] max-w-[280px]">
            <div className="font-mono text-[12px] font-medium text-[var(--rf-fg)] truncate" title={row.host || undefined}>
              {row.host || '-'}
            </div>
            <div className="font-mono text-[11px] text-[var(--rf-mut)] flex items-center gap-1 min-w-0">
              {safeUrl ? (
                <a
                  href={row.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={(e) => e.stopPropagation()}
                  title={row.url}
                  className="hover:text-[var(--rf-accent)] hover:underline inline-flex items-center gap-1 min-w-0 max-w-full"
                >
                  <span className="truncate">{row.url}</span>
                  <ExternalLink className="w-2.5 h-2.5 shrink-0 opacity-70" aria-hidden="true" />
                </a>
              ) : (
                <span className="truncate" title={row.url || undefined}>
                  {row.url || '-'}
                </span>
              )}
            </div>
            {row.attention.hasAny && (
              <div className="mt-1 flex flex-wrap gap-1" title={row.attention.reasons.join(' · ')}>
                {row.attention.is5xx && (
                  <span className="px-1 py-0.5 rounded text-[9.5px] font-mono leading-none border border-[var(--rf-bad)]/45 bg-[var(--rf-bad)]/15 text-[var(--rf-bad)]">
                    5xx
                  </span>
                )}
                {row.attention.isCrossDomainRedirect && (
                  <span className="px-1 py-0.5 rounded text-[9.5px] font-mono leading-none border border-[var(--rf-warn)]/45 bg-[var(--rf-warn)]/15 text-[var(--rf-warn)]">
                    ext redirect
                  </span>
                )}
                {row.attention.isLoginPage && (
                  <span className="px-1 py-0.5 rounded text-[9.5px] font-mono leading-none border border-[var(--rf-accent)]/45 bg-[var(--rf-accent)]/15 text-[var(--rf-accent)]">
                    login
                  </span>
                )}
                {row.attention.isNonProdHost && (
                  <span className="px-1 py-0.5 rounded text-[9.5px] font-mono leading-none border border-[var(--rf-warn)]/45 bg-[var(--rf-warn)]/15 text-[var(--rf-warn)]">
                    non-prod
                  </span>
                )}
              </div>
            )}
          </div>
        );
      }

      case 'status':
        return row.statusCode !== null ? (
          <span
            className={`inline-flex items-center px-1.5 py-0.5 rounded border font-mono text-[11px] font-semibold tabular-nums ${statusBadgeClass(row.statusClass)}`}
          >
            {row.statusCode}
          </span>
        ) : (
          <span className="text-[var(--rf-mut)]">-</span>
        );

      case 'title':
        return (
          <div className="max-w-[240px] truncate text-[12px] text-[var(--rf-fg)] font-sans" title={row.title ?? undefined}>
            {row.title || <span className="text-[var(--rf-mut)]">-</span>}
          </div>
        );

      case 'ip':
        return row.ips.length > 0 ? (
          <div className="font-mono text-[11.5px] text-[var(--rf-fg)] whitespace-nowrap">
            <div>{row.primaryIp ?? row.ips[0]}</div>
            {row.ips.length > 1 && (
              <div
                className="text-[10.5px] text-[var(--rf-mut)]"
                title={`All A records: ${row.ips.join(', ')}`}
              >
                {row.ips.slice(1).join(', ')}
              </div>
            )}
          </div>
        ) : (
          <span className="text-[var(--rf-mut)]">-</span>
        );

      case 'finalUrl':
        if (!row.hasDifferentFinalUrl) {
          return <span className="text-[var(--rf-mut)]">-</span>;
        }
        return (
          <div className="max-w-[240px] space-y-0.5 font-mono text-[11px]">
            {row.chainStatusCodes.length > 0 && (
              <div className="text-[10.5px] text-[var(--rf-accent)] tabular-nums">
                {row.chainStatusCodes.join(' -> ')}
              </div>
            )}
            {row.finalUrl ? (
              isSafeHttpUrl(row.finalUrl) ? (
                <a
                  href={row.finalUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={(e) => e.stopPropagation()}
                  className="block truncate text-[var(--rf-fg)] hover:text-[var(--rf-accent)] hover:underline"
                  title={row.finalUrl}
                >
                  {row.finalUrl}
                </a>
              ) : (
                <span className="block truncate text-[var(--rf-fg)]" title={row.finalUrl}>
                  {row.finalUrl}
                </span>
              )
            ) : (
              <span className="text-[var(--rf-mut)]">-</span>
            )}
          </div>
        );

      case 'tech':
        if (row.tech.length === 0 && !row.webserver) {
          return <span className="text-[var(--rf-mut)]">-</span>;
        }
        return (
          <div className="max-w-[230px] space-y-1">
            {row.tech.length > 0 && (
              <div className="flex flex-wrap gap-1">
                {row.tech.slice(0, 4).map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setFilter((prev) => ({ ...prev, tech: prev.tech === t ? '' : t }));
                    }}
                    title={`Filter by ${t}`}
                    className="px-1.5 py-0.5 rounded border border-[var(--rf-line)] bg-[var(--rf-panel2)] hover:border-[var(--rf-accent)]/60 text-[10.5px] font-mono text-[var(--rf-fg)] leading-none transition-colors"
                  >
                    {t}
                  </button>
                ))}
                {row.tech.length > 4 && (
                  <span
                    className="px-1 py-0.5 text-[10px] font-mono text-[var(--rf-mut)]"
                    title={row.tech.slice(4).join(', ')}
                  >
                    +{row.tech.length - 4}
                  </span>
                )}
              </div>
            )}
            {row.webserver && (
              <div className="text-[10.5px] font-mono text-[var(--rf-mut)] truncate" title={`Webserver: ${row.webserver}`}>
                {row.webserver}
              </div>
            )}
          </div>
        );

      case 'size':
        if (row.contentLength === null && row.words === null && row.lines === null) {
          return <span className="text-[var(--rf-mut)]">-</span>;
        }
        return (
          <div
            className="font-mono text-[11px] whitespace-nowrap tabular-nums"
            title={`Length: ${formatNum(row.contentLength)} B · Words: ${formatNum(row.words)} · Lines: ${formatNum(row.lines)}`}
          >
            <div className="text-[var(--rf-fg)]">{formatBytesCompact(row.contentLength)}</div>
            <div className="text-[10.5px] text-[var(--rf-mut)]">
              {row.words !== null ? `${row.words.toLocaleString()}w` : '-'} ·{' '}
              {row.lines !== null ? `${row.lines.toLocaleString()}L` : '-'}
            </div>
          </div>
        );

      case 'source':
        return (
          <span className="font-mono text-[11px] text-[var(--rf-accent)] whitespace-nowrap">
            {row.sourceLabel || '-'}
          </span>
        );

      case 'contentType':
        return (
          <span className="font-mono text-[11px] text-[var(--rf-mut)] whitespace-nowrap">
            {row.contentType ?? '-'}
          </span>
        );

      case 'method':
        return (
          <span className="font-mono text-[11px] text-[var(--rf-fg)] whitespace-nowrap">
            {row.method ?? '-'}
          </span>
        );

      case 'scheme':
        return (
          <span className="font-mono text-[11px] text-[var(--rf-mut)] whitespace-nowrap">
            {row.scheme ?? '-'}
          </span>
        );

      case 'port':
        return (
          <span className="font-mono text-[11px] text-[var(--rf-fg)] tabular-nums whitespace-nowrap">
            {row.port ?? '-'}
          </span>
        );

      case 'responseTime':
        return (
          <span className="font-mono text-[11px] text-[var(--rf-fg)] tabular-nums whitespace-nowrap">
            {row.responseTime ?? '-'}
          </span>
        );

      case 'cpe':
        return row.cpeLabels.length > 0 ? (
          <div
            className="font-mono text-[11px] text-[var(--rf-fg)] max-w-[200px] truncate"
            title={row.cpeEntries.map((c) => c.cpe ?? formatCpeLabel(c)).join('\n')}
          >
            {row.cpeLabels.join(', ')}
          </div>
        ) : (
          <span className="text-[var(--rf-mut)]">-</span>
        );

      case 'hashes':
        if (!row.pHash && !row.favicon) return <span className="text-[var(--rf-mut)]">-</span>;
        return (
          <div className="font-mono text-[10.5px] whitespace-nowrap">
            {row.pHash !== null && <div className="text-[var(--rf-fg)]">pHash: {row.pHash}</div>}
            {row.favicon && <div className="text-[var(--rf-mut)]">fav: {row.favicon}</div>}
          </div>
        );

      case 'resolvers':
        return row.resolvers.length > 0 ? (
          <span
            className="font-mono text-[11px] text-[var(--rf-mut)] whitespace-nowrap"
            title={row.resolvers.join(', ')}
          >
            {row.resolvers.join(', ')}
          </span>
        ) : (
          <span className="text-[var(--rf-mut)]">-</span>
        );

      case 'timestamp':
        return (
          <span className="font-mono text-[10.5px] text-[var(--rf-mut)] whitespace-nowrap">
            {row.timestamp ?? '-'}
          </span>
        );
    }
  };

  const totalColSpan = activeColumns.length + 1; // +1 for expand chevron column

  return (
    <div className="flex-1 min-h-0 flex flex-col bg-[var(--rf-bg)]" data-testid="httpx-results-view">
      {/* Summary bar */}
      <div
        className="px-3 py-1.5 border-b border-[var(--rf-line)] bg-[var(--rf-panel)]/90 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[11.5px]"
        data-testid="httpx-summary-bar"
      >
        <div className="font-mono font-semibold text-[var(--rf-fg)] tabular-nums">
          {summary.totalHosts} {summary.totalHosts === 1 ? 'host' : 'hosts'}
        </div>

        <span className="text-[var(--rf-line)]">|</span>

        {/* Status class counts (clickable filters) */}
        <div className="flex items-center gap-1 flex-wrap">
          {(['2xx', '3xx', '4xx', '5xx'] as const).map((cls) => {
            const count = summary.statusCounts[cls];
            const active = filter.statusClass === cls;
            return (
              <button
                key={cls}
                type="button"
                onClick={() =>
                  setFilter((prev) => ({
                    ...prev,
                    statusClass: prev.statusClass === cls ? 'all' : cls,
                  }))
                }
                className={`px-1.5 py-0.5 rounded border font-mono text-[10.5px] tabular-nums transition-opacity ${statusBadgeClass(cls)} ${
                  active ? 'ring-1 ring-[var(--rf-accent)] font-semibold' : count === 0 ? 'opacity-45' : 'hover:opacity-90'
                }`}
                title={`Filter by ${cls} responses`}
              >
                {cls}: {count}
              </button>
            );
          })}
        </div>

        <span className="text-[var(--rf-line)]">|</span>

        <div className="font-mono text-[var(--rf-mut)] tabular-nums">
          {summary.uniqueIps} unique {summary.uniqueIps === 1 ? 'IP' : 'IPs'}
        </div>

        {summary.attentionCount > 0 && (
          <>
            <span className="text-[var(--rf-line)]">|</span>
            <button
              type="button"
              onClick={() => setFilter((prev) => ({ ...prev, attentionOnly: !prev.attentionOnly }))}
              className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border font-mono text-[10.5px] tabular-nums transition-colors ${
                filter.attentionOnly
                  ? 'border-[var(--rf-warn)] bg-[var(--rf-warn)]/25 text-[var(--rf-warn)] font-semibold'
                  : 'border-[var(--rf-warn)]/45 bg-[var(--rf-warn)]/12 text-[var(--rf-warn)] hover:bg-[var(--rf-warn)]/20'
              }`}
              title="Show only rows needing attention (5xx, cross-domain redirect, login page, non-prod host)"
            >
              <AlertTriangle className="w-3 h-3" aria-hidden="true" />
              {summary.attentionCount} attention
            </button>
          </>
        )}

        {summary.topTechs.length > 0 && (
          <>
            <span className="text-[var(--rf-line)] hidden sm:inline">|</span>
            <div className="flex items-center gap-1 flex-wrap">
              <span className="text-[10.5px] text-[var(--rf-mut)]">Top tech:</span>
              {summary.topTechs.map((t) => {
                const active = filter.tech.toLowerCase() === t.name.toLowerCase();
                return (
                  <button
                    key={t.name}
                    type="button"
                    onClick={() =>
                      setFilter((prev) => ({
                        ...prev,
                        tech: prev.tech.toLowerCase() === t.name.toLowerCase() ? '' : t.name,
                      }))
                    }
                    className={`px-1.5 py-0.5 rounded border font-mono text-[10.5px] tabular-nums transition-colors ${
                      active
                        ? 'border-[var(--rf-accent)] bg-[var(--rf-accent)]/15 text-[var(--rf-accent)] font-semibold'
                        : 'border-[var(--rf-line)] bg-[var(--rf-bg)] text-[var(--rf-fg)] hover:border-[var(--rf-accent)]/50'
                    }`}
                  >
                    {t.name} ({t.count})
                  </button>
                );
              })}
            </div>
          </>
        )}
      </div>

      {/* Filter, group, columns & export toolbar */}
      <div className="px-3 py-1.5 border-b border-[var(--rf-line)] bg-[var(--rf-panel)] flex flex-wrap items-center gap-2">
        {/* Free-text search */}
        <div className="relative flex-1 min-w-[180px] max-w-xs">
          <Search className="w-3.5 h-3.5 absolute left-2.5 top-2 text-[var(--rf-mut)]" aria-hidden="true" />
          <input
            type="text"
            value={filter.query}
            onChange={(e) => setFilter((prev) => ({ ...prev, query: e.target.value }))}
            placeholder="Search host, IP, title, tech, CPE, headers..."
            aria-label="Search httpx hosts"
            className="w-full pl-8 pr-7 py-1 rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[12px] text-[var(--rf-fg)] focus:border-[var(--rf-accent)] focus:outline-none"
          />
          {filter.query && (
            <button
              type="button"
              onClick={() => setFilter((prev) => ({ ...prev, query: '' }))}
              aria-label="Clear search"
              className="absolute right-1.5 top-1.5 p-0.5 text-[var(--rf-mut)] hover:text-[var(--rf-fg)]"
            >
              <X className="w-3 h-3" />
            </button>
          )}
        </div>

        {/* Status quick filter */}
        <select
          aria-label="Filter by HTTP status class"
          value={filter.statusClass}
          onChange={(e) =>
            setFilter((prev) => ({ ...prev, statusClass: e.target.value as HttpxFilterState['statusClass'] }))
          }
          className="rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] px-2 py-1 text-[11.5px] text-[var(--rf-fg)]"
        >
          <option value="all">All status</option>
          <option value="2xx">2xx OK</option>
          <option value="3xx">3xx Redirect</option>
          <option value="4xx">4xx Client Err</option>
          <option value="5xx">5xx Server Err</option>
          <option value="other">Other</option>
        </select>

        {/* Tech quick filter */}
        <select
          aria-label="Filter by technology"
          value={filter.tech}
          onChange={(e) => setFilter((prev) => ({ ...prev, tech: e.target.value }))}
          className="rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] px-2 py-1 text-[11.5px] text-[var(--rf-fg)] max-w-[145px]"
        >
          <option value="">All tech</option>
          {allTechs.map((t) => (
            <option key={t} value={t}>
              {t}
            </option>
          ))}
        </select>

        {/* IP quick filter */}
        <select
          aria-label="Filter by IP address"
          value={filter.ip}
          onChange={(e) => setFilter((prev) => ({ ...prev, ip: e.target.value }))}
          className="rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] px-2 py-1 text-[11.5px] font-mono text-[var(--rf-fg)] max-w-[145px]"
        >
          <option value="">All IPs</option>
          {allIps.map((ip) => (
            <option key={ip} value={ip}>
              {ip}
            </option>
          ))}
        </select>

        {/* Group-by selector */}
        <div className="inline-flex items-center gap-1">
          <Layers className="w-3.5 h-3.5 text-[var(--rf-mut)]" aria-hidden="true" />
          <select
            aria-label="Group hosts by"
            value={groupBy}
            onChange={(e) => setGroupBy(e.target.value as HttpxGroupBy)}
            className="rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] px-2 py-1 text-[11.5px] text-[var(--rf-fg)]"
          >
            <option value="none">No grouping</option>
            <option value="ip">Group by IP</option>
            <option value="tech">Group by tech</option>
            <option value="status">Group by status</option>
            <option value="title">Group by title</option>
          </select>
        </div>

        {hasActiveFilters && (
          <button
            type="button"
            onClick={() => setFilter(DEFAULT_FILTER)}
            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[var(--rf-line)] text-[11px] text-[var(--rf-mut)] hover:text-[var(--rf-fg)] hover:bg-[var(--rf-panel2)]"
          >
            <RotateCcw className="w-3 h-3" aria-hidden="true" />
            Reset
          </button>
        )}

        <div className="ml-auto flex items-center gap-1.5">
          {/* Column visibility toggle popover */}
          <div className="relative" ref={columnsMenuRef}>
            <button
              type="button"
              onClick={() => setColumnsMenuOpen((o) => !o)}
              aria-expanded={columnsMenuOpen}
              aria-haspopup="menu"
              data-testid="httpx-columns-toggle"
              className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[11.5px] text-[var(--rf-fg)] hover:bg-[var(--rf-panel2)]"
            >
              <Columns3 className="w-3.5 h-3.5" aria-hidden="true" />
              Columns ({activeColumns.length})
            </button>

            {columnsMenuOpen && (
              <div
                role="menu"
                className="absolute right-0 mt-1 z-30 w-60 max-h-72 overflow-y-auto rounded-md border border-[var(--rf-line)] bg-[var(--rf-panel)] shadow-lg p-2 space-y-2"
              >
                <div className="flex items-center justify-between border-b border-[var(--rf-line)] pb-1">
                  <span className="text-[11px] font-semibold text-[var(--rf-fg)]">Visible columns</span>
                  <button
                    type="button"
                    onClick={() => setVisibleColumns({ ...DEFAULT_HTTPX_VISIBLE_COLUMNS })}
                    className="text-[10.5px] text-[var(--rf-accent)] hover:underline"
                  >
                    Defaults
                  </button>
                </div>
                <div className="space-y-1">
                  <div className="text-[10px] font-mono uppercase text-[var(--rf-mut)]">Default</div>
                  {HTTPX_COLUMNS.filter((c) => c.defaultVisible).map((col) => (
                    <label
                      key={col.id}
                      className="flex items-center gap-2 text-[11.5px] text-[var(--rf-fg)] cursor-pointer hover:bg-[var(--rf-panel2)] px-1 py-0.5 rounded"
                    >
                      <input
                        type="checkbox"
                        checked={Boolean(visibleColumns[col.id])}
                        onChange={() => toggleColumn(col.id)}
                      />
                      <span>{col.label}</span>
                    </label>
                  ))}
                  <div className="text-[10px] font-mono uppercase text-[var(--rf-mut)] pt-1.5 border-t border-[var(--rf-line)]">
                    Optional
                  </div>
                  {HTTPX_COLUMNS.filter((c) => !c.defaultVisible).map((col) => (
                    <label
                      key={col.id}
                      className="flex items-center gap-2 text-[11.5px] text-[var(--rf-fg)] cursor-pointer hover:bg-[var(--rf-panel2)] px-1 py-0.5 rounded"
                    >
                      <input
                        type="checkbox"
                        checked={Boolean(visibleColumns[col.id])}
                        onChange={() => toggleColumn(col.id)}
                      />
                      <span>{col.label}</span>
                    </label>
                  ))}
                </div>
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={() => void handleCopyUrls()}
            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[var(--rf-line)] text-[11.5px] text-[var(--rf-fg)] hover:bg-[var(--rf-panel2)]"
            title="Copy visible URLs"
          >
            <Copy className="w-3 h-3" aria-hidden="true" />
            URLs
          </button>
          <button
            type="button"
            onClick={handleExportCsv}
            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[var(--rf-line)] text-[11.5px] font-mono text-[var(--rf-fg)] hover:bg-[var(--rf-panel2)]"
            title="Export visible rows as CSV"
          >
            <Download className="w-3 h-3" aria-hidden="true" />
            csv
          </button>
          <button
            type="button"
            onClick={handleExportJson}
            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[var(--rf-line)] text-[11.5px] font-mono text-[var(--rf-fg)] hover:bg-[var(--rf-panel2)]"
            title="Export visible rows as JSON"
          >
            <Download className="w-3 h-3" aria-hidden="true" />
            json
          </button>
        </div>
      </div>

      {/* Table container */}
      <div className="flex-1 overflow-auto">
        {filteredRows.length === 0 ? (
          <div className="p-6 text-center text-[13px] text-[var(--rf-mut)]">
            No live hosts match the current filter.
          </div>
        ) : (
          <table className="w-full text-left border-collapse text-[12px]">
            <thead className="sticky top-0 z-10 bg-[var(--rf-panel)] border-b border-[var(--rf-line)] text-[11px] font-mono text-[var(--rf-mut)]">
              <tr>
                <th className="w-7 py-1.5 px-2" aria-label="Expand details" />
                {activeColumns.map((col) => {
                  const isSorted = sort.column === col.id;
                  return (
                    <th key={col.id} className="py-1.5 px-2.5 whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => handleSort(col.id)}
                        className="inline-flex items-center gap-1 hover:text-[var(--rf-fg)] transition-colors"
                      >
                        <span>{col.label}</span>
                        {isSorted &&
                          (sort.asc ? (
                            <ArrowUp className="w-3 h-3 text-[var(--rf-accent)]" aria-hidden="true" />
                          ) : (
                            <ArrowDown className="w-3 h-3 text-[var(--rf-accent)]" aria-hidden="true" />
                          ))}
                      </button>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--rf-line)]">
              {groups.map((grp) => {
                const isGroupCollapsed = Boolean(collapsedGroups[grp.groupKey]);
                const totalCount = 'totalInGroup' in grp ? grp.totalInGroup : grp.rows.length;
                return (
                  <Fragment key={grp.groupKey}>
                    {groupBy !== 'none' && (
                      <tr
                        className="bg-[var(--rf-panel2)]/85 hover:bg-[var(--rf-panel2)] cursor-pointer"
                        onClick={() => toggleGroupCollapse(grp.groupKey)}
                      >
                        <td colSpan={totalColSpan} className="py-1.5 px-3 font-mono text-[11.5px] font-semibold text-[var(--rf-fg)]">
                          <span className="inline-flex items-center gap-2">
                            {isGroupCollapsed ? (
                              <ChevronRight className="w-3.5 h-3.5 text-[var(--rf-mut)]" aria-hidden="true" />
                            ) : (
                              <ChevronDown className="w-3.5 h-3.5 text-[var(--rf-mut)]" aria-hidden="true" />
                            )}
                            <span>{grp.label}</span>
                            <span className="px-1.5 py-0.5 rounded bg-[var(--rf-bg)] border border-[var(--rf-line)] text-[10.5px] text-[var(--rf-mut)] tabular-nums">
                              {totalCount}
                            </span>
                          </span>
                        </td>
                      </tr>
                    )}

                    {!isGroupCollapsed &&
                      grp.rows.map((row) => {
                        const rowInstanceKey = `${grp.groupKey}::${row.key}`;
                        const isExpanded = Boolean(expandedKeys[rowInstanceKey]);
                        const attentionRowStyle = row.attention.is5xx
                          ? 'bg-[var(--rf-bad)]/[0.07] hover:bg-[var(--rf-bad)]/[0.12] border-l-2 border-l-[var(--rf-bad)]'
                          : row.attention.hasAny
                            ? 'bg-[var(--rf-warn)]/[0.05] hover:bg-[var(--rf-warn)]/[0.10] border-l-2 border-l-[var(--rf-warn)]'
                            : 'hover:bg-[var(--rf-panel)]/70';

                        return (
                          <Fragment key={rowInstanceKey}>
                            <tr
                              className={`cursor-pointer transition-colors ${attentionRowStyle}`}
                              onClick={() => toggleRow(rowInstanceKey)}
                              data-testid={`httpx-row-${row.host}`}
                            >
                              <td className="py-1.5 px-2 text-[var(--rf-mut)] align-top">
                                <button
                                  type="button"
                                  aria-expanded={isExpanded}
                                  aria-label={isExpanded ? `Collapse ${row.host}` : `Expand ${row.host}`}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    toggleRow(rowInstanceKey);
                                  }}
                                  className="p-0.5 rounded hover:bg-[var(--rf-panel2)] text-[var(--rf-mut)] hover:text-[var(--rf-fg)]"
                                >
                                  {isExpanded ? (
                                    <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
                                  ) : (
                                    <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
                                  )}
                                </button>
                              </td>
                              {activeColumns.map((col) => (
                                <td key={col.id} className="py-1.5 px-2.5 align-top">
                                  {renderCell(row, col.id)}
                                </td>
                              ))}
                            </tr>
                            {isExpanded && (
                              <ExpandedRowDetail
                                row={row}
                                colSpan={totalColSpan}
                                onCopyRaw={(text) => void handleCopyRaw(text)}
                              />
                            )}
                          </Fragment>
                        );
                      })}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {/* Pagination footer */}
      <div className="px-3 py-1 border-t border-[var(--rf-line)] bg-[var(--rf-panel)] flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-[var(--rf-mut)] shrink-0">
        <div className="tabular-nums">
          Showing {filteredRows.length === 0 ? 0 : pageStart + 1}–{pageEnd} of {filteredRows.length} matching
          {filteredRows.length !== normalizedRows.length ? ` (${normalizedRows.length} total)` : ''}
        </div>
        <div className="flex items-center gap-2">
          <label className="inline-flex items-center gap-1">
            <span>Rows:</span>
            <select
              aria-label="Rows per page"
              value={pageSize}
              onChange={(e) => setPageSize(Number(e.target.value))}
              className="rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] px-1.5 py-0.5 text-[11px] text-[var(--rf-fg)]"
            >
              {PAGE_SIZE_OPTIONS.map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </label>
          <span className="tabular-nums">
            Page {safePage} / {totalPages}
          </span>
          <button
            type="button"
            disabled={safePage <= 1}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
            aria-label="Previous page"
            className="p-0.5 rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[var(--rf-fg)] disabled:opacity-40 hover:bg-[var(--rf-panel2)]"
          >
            <ChevronLeft className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            disabled={safePage >= totalPages}
            onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
            aria-label="Next page"
            className="p-0.5 rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[var(--rf-fg)] disabled:opacity-40 hover:bg-[var(--rf-panel2)]"
          >
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
}
