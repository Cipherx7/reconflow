import { useEffect, useState } from 'react';
import { Download, RefreshCw, Trash2 } from 'lucide-react';
import { apiUrl } from '../client/apiBase';
import { useReconStore } from '../store/useReconStore';

interface ToolboxSettingsStatus {
  available: boolean;
  enabled: boolean;
  image: string;
  attached: boolean;
  online: boolean;
  serverId: string | null;
  serverName: string;
  workspaceEnabled: boolean;
  allowRawSockets: boolean;
  allowInternalTargets: boolean;
  rawSocketsComposeNote: string;
  toolsCount: number;
  installedToolsCount: number;
  bootstrapReady: boolean;
  bootstrapReason: string | null;
  dataDirBytes: number;
  dataFileCount: number;
  upgradeCommand: string;
  restartCommand: string;
  enableRawSocketsCommand: string;
}

export function ServerToolbox() {
  const workspaceId = useReconStore((s) => s.workspaceId);
  const authVerifier = useReconStore((s) => s.authVerifier);
  const runtimeConfig = useReconStore((s) => s.runtimeConfig);
  const setToast = useReconStore((s) => s.setToast);
  const [toolboxStatus, setToolboxStatus] = useState<ToolboxSettingsStatus | null>(null);
  const [toolboxBusy, setToolboxBusy] = useState(false);
  const [toolboxNotice, setToolboxNotice] = useState<string | null>(null);
  const [confirmWipeToolbox, setConfirmWipeToolbox] = useState(false);

  const toolboxHeaders = () => ({
    'Content-Type': 'application/json',
    'X-Requested-With': 'XMLHttpRequest',
    ...(workspaceId ? { 'X-ReconFlow-Workspace': workspaceId } : {}),
    ...(authVerifier ? { Authorization: `Bearer ${authVerifier}` } : {}),
  });

  useEffect(() => {
    if (runtimeConfig?.publicMode || !workspaceId || !authVerifier) {
      setToolboxStatus(null);
      return;
    }
    let cancelled = false;
    void fetch(apiUrl('/api/toolbox/status'), {
      credentials: 'same-origin',
      headers: toolboxHeaders(),
    })
      .then((res) => (res.ok ? (res.json() as Promise<ToolboxSettingsStatus>) : null))
      .then((data) => {
        if (!cancelled && data?.available) setToolboxStatus(data);
      })
      .catch(() => {
        // ignore if toolbox endpoint unavailable
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runtimeConfig?.publicMode, workspaceId, authVerifier]);

  const updateToolboxFlag = async (
    endpoint: '/api/toolbox/workspace-access' | '/api/toolbox/settings',
    payload: Record<string, boolean>,
  ) => {
    setToolboxBusy(true);
    setToolboxNotice(null);
    try {
      const res = await fetch(apiUrl(endpoint), {
        method: 'PUT',
        credentials: 'same-origin',
        headers: toolboxHeaders(),
        body: JSON.stringify(payload),
      });
      const data = (await res.json()) as { status?: ToolboxSettingsStatus; error?: string };
      if (!res.ok) {
        setToast({ kind: 'err', message: data.error || 'Failed to update toolbox settings.' });
        return;
      }
      if (data.status) setToolboxStatus(data.status);
      setToast({ kind: 'ok', message: 'Kali toolbox setting saved.' });
    } catch (err) {
      setToast({ kind: 'err', message: err instanceof Error ? err.message : 'Toolbox update failed.' });
    } finally {
      setToolboxBusy(false);
    }
  };

  const runToolboxAction = async (endpoint: '/api/toolbox/restart' | '/api/toolbox/upgrade' | '/api/toolbox/wipe-data') => {
    setToolboxBusy(true);
    setToolboxNotice(null);
    try {
      const res = await fetch(apiUrl(endpoint), {
        method: 'POST',
        credentials: 'same-origin',
        headers: toolboxHeaders(),
      });
      const data = (await res.json()) as {
        message?: string;
        note?: string;
        command?: string;
        error?: string;
        status?: ToolboxSettingsStatus;
      };
      if (!res.ok) {
        setToast({ kind: 'err', message: data.error || 'Toolbox action failed.' });
        return;
      }
      if (data.status) setToolboxStatus(data.status);
      if (data.command) {
        setToolboxNotice(`${data.message ?? 'Run on Docker host:'}\n${data.command}`);
        try {
          await navigator.clipboard.writeText(data.command);
          setToast({ kind: 'info', message: 'Command copied — run it on your Docker host.' });
        } catch {
          setToast({ kind: 'info', message: 'Run the displayed command on your Docker host.' });
        }
      } else {
        setToast({ kind: 'ok', message: data.note || 'Toolbox data wiped.' });
        setConfirmWipeToolbox(false);
      }
    } catch (err) {
      setToast({ kind: 'err', message: err instanceof Error ? err.message : 'Toolbox action failed.' });
    } finally {
      setToolboxBusy(false);
    }
  };

  if (runtimeConfig?.publicMode || !toolboxStatus?.available) return null;
  return (
    <details id="toolbox" className="shrink-0 max-h-[50%] overflow-y-auto border-b border-[var(--rf-line)] bg-[var(--rf-panel)] px-6 py-3">
      <summary className="cursor-pointer text-sm font-medium">Kali toolbox (container) · {toolboxStatus.online ? 'Online' : toolboxStatus.enabled ? 'Offline' : 'Disabled'}</summary>
      <div className="mt-3 space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-[12px]">
          <div className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-3 py-2.5">
            <div className="text-[11px] text-[var(--rf-mut)]">Image</div>
            <div className="mt-0.5 font-mono text-[var(--rf-fg)] truncate" title={toolboxStatus.image}>
              {toolboxStatus.image}
            </div>
          </div>
          <div className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-3 py-2.5">
            <div className="text-[11px] text-[var(--rf-mut)]">Catalog tools</div>
            <div className="mt-0.5 font-mono text-[var(--rf-fg)]">
              {toolboxStatus.attached
                ? `${toolboxStatus.installedToolsCount || toolboxStatus.toolsCount} / ${toolboxStatus.toolsCount} bundled`
                : `${toolboxStatus.toolsCount} in image`}
            </div>
          </div>
          <div className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-3 py-2.5">
            <div className="text-[11px] text-[var(--rf-mut)]">Data volume</div>
            <div className="mt-0.5 font-mono text-[var(--rf-fg)]">
              {toolboxStatus.dataFileCount} files ({(toolboxStatus.dataDirBytes / 1024).toFixed(1)} KB)
            </div>
          </div>
        </div>

        {!toolboxStatus.enabled && (
          <div className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] p-3 text-[12px] text-[var(--rf-mut)] space-y-1.5">
            <div>Enable the optional Kali toolbox on your self-hosted Docker host:</div>
            <pre className="font-mono text-[11px] text-[var(--rf-fg)] overflow-x-auto">
              TOOLBOX_ENABLED=true docker compose -f docker-compose.yml -f docker-compose.toolbox.yml up -d
            </pre>
          </div>
        )}

        <div className="space-y-2.5 pt-1">
          <label className="flex items-start justify-between gap-3 rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-3.5 py-2.5 cursor-pointer">
            <div>
              <div className="text-[12.5px] font-medium text-[var(--rf-fg)]">Enable for this workspace</div>
              <div className="text-[11.5px] text-[var(--rf-mut)]">
                Expose the built-in Kali toolbox container in server selectors and preselect it on templates.
              </div>
            </div>
            <input
              type="checkbox"
              checked={toolboxStatus.workspaceEnabled}
              disabled={!toolboxStatus.attached || toolboxBusy}
              onChange={(e) =>
                void updateToolboxFlag('/api/toolbox/workspace-access', { enabled: e.target.checked })
              }
              data-testid="toolbox-workspace-enabled-toggle"
              className="mt-1 rounded border-[var(--rf-line)] accent-[var(--rf-accent)]"
            />
          </label>

          <label className="flex items-start justify-between gap-3 rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-3.5 py-2.5 cursor-pointer">
            <div>
              <div className="text-[12.5px] font-medium text-[var(--rf-fg)]">Allow raw-socket scans (adds NET_RAW)</div>
              <div className="text-[11.5px] text-[var(--rf-mut)]">
                Off by default (forces TCP connect scans in nmap/naabu). Enabling also requires adding <code className="font-mono">NET_RAW</code> in <code className="font-mono">docker-compose.toolbox.yml</code>.
              </div>
            </div>
            <input
              type="checkbox"
              checked={toolboxStatus.allowRawSockets}
              disabled={!toolboxStatus.attached || toolboxBusy}
              onChange={(e) =>
                void updateToolboxFlag('/api/toolbox/settings', { allowRawSockets: e.target.checked })
              }
              data-testid="toolbox-raw-sockets-toggle"
              className="mt-1 rounded border-[var(--rf-line)] accent-[var(--rf-accent)]"
            />
          </label>

          <label className="flex items-start justify-between gap-3 rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-3.5 py-2.5 cursor-pointer">
            <div>
              <div className="text-[12.5px] font-medium text-[var(--rf-fg)]">Allow internal targets</div>
              <div className="text-[11.5px] text-[var(--rf-mut)]">
                Off by default. Blocks RFC1918, loopback, link-local, metadata (<code className="font-mono">169.254.169.254</code>), and Compose service names.
              </div>
            </div>
            <input
              type="checkbox"
              checked={toolboxStatus.allowInternalTargets}
              disabled={!toolboxStatus.attached || toolboxBusy}
              onChange={(e) =>
                void updateToolboxFlag('/api/toolbox/settings', { allowInternalTargets: e.target.checked })
              }
              data-testid="toolbox-internal-targets-toggle"
              className="mt-1 rounded border-[var(--rf-line)] accent-[var(--rf-accent)]"
            />
          </label>
        </div>

        {toolboxStatus.bootstrapReason && (
          <div className="text-[11.5px] text-[var(--rf-warn)]">
            Bootstrap: {toolboxStatus.bootstrapReason}
          </div>
        )}

        {toolboxNotice && (
          <pre className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] p-3 font-mono text-[11px] text-[var(--rf-fg)] overflow-x-auto whitespace-pre-wrap">
            {toolboxNotice}
          </pre>
        )}

        <div className="flex flex-wrap items-center gap-2 pt-1">
          <button
            type="button"
            disabled={toolboxBusy}
            onClick={() => void runToolboxAction('/api/toolbox/restart')}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[12px] font-medium text-[var(--rf-fg)] hover:border-[var(--rf-accent)] disabled:opacity-40"
          >
            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            Restart
          </button>
          <button
            type="button"
            disabled={toolboxBusy}
            onClick={() => void runToolboxAction('/api/toolbox/upgrade')}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[12px] font-medium text-[var(--rf-fg)] hover:border-[var(--rf-accent)] disabled:opacity-40"
          >
            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            Upgrade image
          </button>
          <button
            type="button"
            disabled={toolboxBusy}
            onClick={async () => {
              setToolboxBusy(true);
              try {
                const res = await fetch(apiUrl('/api/toolbox/download-data'), {
                  credentials: 'same-origin',
                  headers: toolboxHeaders(),
                });
                if (!res.ok) {
                  setToast({ kind: 'err', message: 'Failed to download toolbox data index.' });
                  return;
                }
                const blob = await res.blob();
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = `reconflow-toolbox-data-index-${new Date().toISOString().slice(0, 10)}.json`;
                a.click();
                URL.revokeObjectURL(url);
              } finally {
                setToolboxBusy(false);
              }
            }}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[12px] font-medium text-[var(--rf-fg)] hover:border-[var(--rf-accent)] disabled:opacity-40"
          >
            <Download className="w-3.5 h-3.5" aria-hidden="true" />
            Download data index
          </button>
          <button
            type="button"
            disabled={toolboxBusy}
            onClick={() => setConfirmWipeToolbox((v) => !v)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[var(--rf-bad)]/40 bg-[var(--rf-bg)] text-[12px] font-medium text-[var(--rf-bad)] hover:border-[var(--rf-bad)] disabled:opacity-40 ml-auto"
          >
            <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
            Wipe toolbox data
          </button>
        </div>

        {confirmWipeToolbox && (
          <div className="rounded-md border border-[var(--rf-bad)]/40 bg-[var(--rf-bad)]/10 p-3 flex flex-wrap items-center justify-between gap-2 text-[12px]">
            <span className="text-[var(--rf-fg)]">
              Delete all scan output files in the toolbox data volume (preserves enrolled agent identity)?
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setConfirmWipeToolbox(false)}
                className="px-2.5 py-1 rounded border border-[var(--rf-line)] text-[11.5px] text-[var(--rf-mut)]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={toolboxBusy}
                onClick={() => void runToolboxAction('/api/toolbox/wipe-data')}
                className="px-3 py-1 rounded bg-[var(--rf-bad)] text-white text-[11.5px] font-semibold disabled:opacity-50"
              >
                Confirm wipe
              </button>
            </div>
          </div>
        )}
        <a className="text-sm underline" href="https://github.com/Cipherx7/reconflow/blob/main/docs/self-host-kali-toolbox.md" target="_blank" rel="noreferrer">Toolbox documentation</a>
      </div>
    </details>
  );
}
