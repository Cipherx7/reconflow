// SPDX-License-Identifier: AGPL-3.0-only
import { useCallback, useEffect, useState } from 'react';
import {
  Download,
  FileCode2,
  Folder,
  RefreshCw,
  Search,
  Server,
  Trash2,
  X,
} from 'lucide-react';
import { apiUrl } from '../client/apiBase';
import { useReconStore } from '../store/useReconStore';

interface ArtifactRow {
  id: string;
  workflowId: string;
  workflowName: string;
  runId: string;
  runDate: string;
  nodeId: string;
  nodeName: string;
  kind: string;
  name: string;
  virtualPath: string;
  contentType: string;
  sizeBytes: number;
  sha256: string;
  storageLocation: 'reconflow' | 'server';
  serverName: string | null;
  removedByRetention: boolean;
  createdAt: string;
}

interface ExplorerResponse {
  workflowId: string;
  workflowName: string;
  items: ArtifactRow[];
  total: number;
  queryTimeMs: number;
  onServerUnsearched: number;
  storageUsedBytes: number;
  storageLimitBytes: number;
  maxFilesPerWorkflow: number;
}

export function WorkflowExplorerModal({
  workflowId,
  workflowName,
  onClose,
}: {
  workflowId: string;
  workflowName: string;
  onClose: () => void;
}) {
  const workspaceId = useReconStore((s) => s.workspaceId);
  const authVerifier = useReconStore((s) => s.authVerifier);
  const setToast = useReconStore((s) => s.setToast);

  const [data, setData] = useState<ExplorerResponse | null>(null);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [preview, setPreview] = useState<{ artifact: ArtifactRow; previewState: string; content: string | null } | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const headers = useCallback(
    () => ({
      'Content-Type': 'application/json',
      'X-Requested-With': 'ReconFlow',
      ...(workspaceId ? { 'X-ReconFlow-Workspace': workspaceId } : {}),
      ...(authVerifier ? { Authorization: `Bearer ${authVerifier}` } : {}),
    }),
    [workspaceId, authVerifier],
  );

  const loadFiles = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({ pageSize: '100', ...(search.trim() ? { search: search.trim() } : {}) });
      const res = await fetch(apiUrl(`/api/workflows/${encodeURIComponent(workflowId)}/explorer?${qs}`), {
        headers: headers(),
      });
      if (res.ok) {
        setData((await res.json()) as ExplorerResponse);
      }
    } finally {
      setLoading(false);
    }
  }, [workflowId, search, headers]);

  useEffect(() => {
    void loadFiles();
  }, [loadFiles]);

  const handleSyncRuns = async () => {
    setLoading(true);
    try {
      const res = await fetch(apiUrl(`/api/workflows/${encodeURIComponent(workflowId)}/explorer/sync-runs`), {
        method: 'POST',
        headers: headers(),
      });
      const out = (await res.json()) as { created?: number; skippedForStorageCap?: number };
      if (res.ok) {
        setToast({
          kind: 'ok',
          message: `Indexed ${out.created ?? 0} file(s)${out.skippedForStorageCap ? ` (${out.skippedForStorageCap} skipped due to storage cap)` : ''}.`,
        });
        await loadFiles();
      }
    } finally {
      setLoading(false);
    }
  };

  const handlePreview = async (art: ArtifactRow) => {
    const res = await fetch(apiUrl(`/api/explorer/artifacts/${encodeURIComponent(art.id)}/preview`), {
      headers: headers(),
    });
    if (res.ok) {
      setPreview((await res.json()) as { artifact: ArtifactRow; previewState: string; content: string | null });
    }
  };

  const handleDownload = async (art: ArtifactRow) => {
    const res = await fetch(apiUrl(`/api/explorer/artifacts/${encodeURIComponent(art.id)}/download`), {
      headers: headers(),
    });
    if (!res.ok) {
      setToast({ kind: 'err', message: 'File is not stored locally in ReconFlow.' });
      return;
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = art.name;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleDownloadBundle = async () => {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    const res = await fetch(apiUrl('/api/explorer/artifacts/bundle'), {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({ ids }),
    });
    if (!res.ok) {
      const err = (await res.json()) as { error?: string };
      setToast({ kind: 'err', message: err.error || 'Bundle download failed.' });
      return;
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${workflowName.replace(/[^A-Za-z0-9_-]/g, '_')}-artifacts.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleDelete = async (id: string) => {
    const res = await fetch(apiUrl(`/api/explorer/artifacts/${encodeURIComponent(id)}`), {
      method: 'DELETE',
      headers: headers(),
    });
    if (!res.ok) {
      const err = (await res.json()) as { error?: string };
      setToast({ kind: 'err', message: err.error || 'Delete failed.' });
      return;
    }
    setConfirmDeleteId(null);
    if (preview?.artifact.id === id) setPreview(null);
    setToast({ kind: 'ok', message: 'Artifact removed (run record preserved).' });
    await loadFiles();
  };

  const fmtSize = (b: number) => (b < 1024 ? `${b} B` : b < 1024 * 1024 ? `${(b / 1024).toFixed(1)} KB` : `${(b / 1024 / 1024).toFixed(2)} MB`);

  return (
    <div
      className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-2 sm:p-6"
      role="dialog"
      aria-label="Workflow File Explorer"
      data-testid="workflow-explorer-modal"
    >
      <div className="w-full max-w-6xl h-[86vh] rounded-lg border border-[var(--rf-line)] bg-[var(--rf-panel)] shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-4 py-3 border-b border-[var(--rf-line)] flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <Folder className="w-4 h-4 text-[var(--rf-accent)] shrink-0" aria-hidden="true" />
            <h2 className="text-[14.5px] font-semibold text-[var(--rf-fg)] truncate">
              Explorer · /{workflowName}
            </h2>
            {data && (
              <span className="font-mono text-[10.5px] text-[var(--rf-mut)] hidden sm:inline">
                {data.total} files · {fmtSize(data.storageUsedBytes)} used · {data.queryTimeMs} ms
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void handleSyncRuns()}
              disabled={loading}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[11.5px] text-[var(--rf-fg)] hover:border-[var(--rf-accent)]"
            >
              <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} />
              Index run files
            </button>
            {selectedIds.size > 0 && (
              <button
                type="button"
                onClick={() => void handleDownloadBundle()}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[11.5px] font-medium"
              >
                <Download className="w-3 h-3" />
                Download {selectedIds.size}
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close Explorer"
              className="p-1 rounded text-[var(--rf-mut)] hover:text-[var(--rf-fg)]"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Search Bar */}
        <div className="px-4 py-2 border-b border-[var(--rf-line)] bg-[var(--rf-bg)] flex flex-wrap items-center gap-2">
          <div className="relative flex-1 min-w-[180px]">
            <Search className="w-3.5 h-3.5 text-[var(--rf-mut)] absolute left-2.5 top-2" aria-hidden="true" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search filenames, nodes, or stored text/JSON…"
              className="w-full pl-8 pr-3 py-1.5 rounded border border-[var(--rf-line)] bg-[var(--rf-panel)] text-[12px] text-[var(--rf-fg)]"
            />
          </div>
          {data && data.onServerUnsearched > 0 && (
            <span className="font-mono text-[10.5px] text-[var(--rf-warn)]">
              Not searched: {data.onServerUnsearched} on server
            </span>
          )}
        </div>

        {/* Body */}
        <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-[1fr_360px]">
          <div className="overflow-auto p-3">
            {!data || data.items.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center text-center gap-2 text-[var(--rf-mut)] p-6">
                <FileCode2 className="w-7 h-7 opacity-60" aria-hidden="true" />
                <div className="text-[13px] font-medium text-[var(--rf-fg)]">No files yet, run the workflow</div>
                <div className="text-[12px]">Click &ldquo;Index run files&rdquo; to load outputs from previous runs.</div>
              </div>
            ) : (
              <table className="w-full text-left text-[12px] border-collapse">
                <thead className="text-[10.5px] font-mono text-[var(--rf-mut)] border-b border-[var(--rf-line)]">
                  <tr>
                    <th className="py-2 pr-2 w-7"></th>
                    <th className="py-2 pr-3">Name</th>
                    <th className="py-2 pr-3 hidden sm:table-cell">Run / Node</th>
                    <th className="py-2 pr-3">Size</th>
                    <th className="py-2 pr-3">Stored in</th>
                    <th className="py-2 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {data.items.map((art) => (
                    <tr
                      key={art.id}
                      className="border-b border-[var(--rf-line)]/50 hover:bg-[var(--rf-bg)]/60"
                    >
                      <td className="py-2 pr-2">
                        <input
                          type="checkbox"
                          checked={selectedIds.has(art.id)}
                          aria-label={`Select ${art.name}`}
                          onChange={(e) => {
                            const next = new Set(selectedIds);
                            if (e.target.checked) next.add(art.id);
                            else next.delete(art.id);
                            setSelectedIds(next);
                          }}
                        />
                      </td>
                      <td className="py-2 pr-3">
                        <button
                          type="button"
                          onClick={() => void handlePreview(art)}
                          className="font-mono text-[var(--rf-fg)] hover:text-[var(--rf-accent)] text-left"
                        >
                          {art.name}
                        </button>
                      </td>
                      <td className="py-2 pr-3 hidden sm:table-cell font-mono text-[11px] text-[var(--rf-mut)]">
                        {art.runDate} · {art.nodeName}
                      </td>
                      <td className="py-2 pr-3 font-mono text-[11px] text-[var(--rf-mut)]">
                        {fmtSize(art.sizeBytes)}
                      </td>
                      <td className="py-2 pr-3">
                        <span className="inline-flex items-center gap-1 font-mono text-[10.5px] px-1.5 py-0.5 rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[var(--rf-mut)]">
                          {art.storageLocation === 'server' && <Server className="w-2.5 h-2.5" />}
                          {art.storageLocation === 'reconflow' ? 'ReconFlow' : `On server ${art.serverName ?? ''}`}
                        </span>
                      </td>
                      <td className="py-2 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => void handleDownload(art)}
                          title="Download"
                          aria-label={`Download ${art.name}`}
                          className="p-1 text-[var(--rf-mut)] hover:text-[var(--rf-fg)]"
                        >
                          <Download className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(art.id)}
                          title="Delete"
                          aria-label={`Delete ${art.name}`}
                          className="p-1 text-[var(--rf-mut)] hover:text-[var(--rf-bad)]"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          {/* Preview Drawer (safe plain-text / never executes HTML or SVG) */}
          <aside className="border-t lg:border-t-0 lg:border-l border-[var(--rf-line)] bg-[var(--rf-bg)] flex flex-col min-h-0">
            <div className="px-3 py-2 border-b border-[var(--rf-line)] text-[11.5px] font-mono text-[var(--rf-mut)] truncate">
              {preview ? preview.artifact.virtualPath : 'Select a file to preview'}
            </div>
            <div className="flex-1 overflow-auto p-3 text-[11.5px] font-mono text-[var(--rf-fg)]">
              {!preview ? (
                <div className="text-[var(--rf-mut)]">Safe preview (HTML &amp; SVG are shown as plain text with strict CSP).</div>
              ) : preview.previewState === 'server_offline' ? (
                <div className="text-[var(--rf-warn)]">Server offline — file metadata shown; retry when connected.</div>
              ) : preview.previewState === 'removed_by_retention' ? (
                <div className="text-[var(--rf-mut)]">These files were removed by your retention setting.</div>
              ) : preview.previewState === 'too_large' ? (
                <div className="text-[var(--rf-mut)]">Too large to preview — download instead.</div>
              ) : (
                <pre className="whitespace-pre-wrap break-words">{preview.content}</pre>
              )}
            </div>
            {confirmDeleteId && (
              <div className="p-3 border-t border-[var(--rf-bad)]/40 bg-[var(--rf-bad)]/10 text-[11.5px] flex items-center justify-between gap-2">
                <span>Delete 1 file? Run record stays intact.</span>
                <div className="flex items-center gap-1.5">
                  <button type="button" onClick={() => setConfirmDeleteId(null)} className="px-2 py-1 border border-[var(--rf-line)] rounded">Cancel</button>
                  <button type="button" onClick={() => void handleDelete(confirmDeleteId)} className="px-2 py-1 bg-[var(--rf-bad)] text-white rounded">Confirm</button>
                </div>
              </div>
            )}
          </aside>
        </div>
      </div>
    </div>
  );
}
