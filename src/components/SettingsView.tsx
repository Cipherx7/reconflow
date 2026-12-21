import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Box,
  Copy,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  HardDrive,
  KeyRound,
  Link2,
  Lock,
  Moon,
  RefreshCw,
  Sun,
  Trash2,
} from 'lucide-react';
import { WORKSPACE_API_KEY_CATALOG } from '../../packages/nodes/registry';
import { apiUrl } from '../client/apiBase';
import { OPEN_SOURCE_CREDITS } from '../shared/canvasConfig';
import type { GlobalRetentionSettings, RateLimitDefaults, RetentionDryRunResult } from '../shared/types';
import { useReconStore } from '../store/useReconStore';
import { PlanBillingSettingsPanel } from './PlanBillingSettingsPanel';
import { extractOriginFromEvent } from '../utils/themeTransition';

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

export function SettingsView() {
  const theme = useReconStore((s) => s.theme);
  const edgeStyle = useReconStore((s) => s.edgeStyle);
  const dotIntensity = useReconStore((s) => s.dotIntensity);
  const rateLimits = useReconStore((s) => s.rateLimits);
  const retentionSettings = useReconStore((s) => s.retentionSettings);
  const auditLogs = useReconStore((s) => s.auditLogs);
  const workspaceId = useReconStore((s) => s.workspaceId);
  const authVerifier = useReconStore((s) => s.authVerifier);
  const recoveryKey = useReconStore((s) => s.recoveryKey);
  const deploymentMode = useReconStore((s) => s.deploymentMode);
  const storageInfo = useReconStore((s) => s.storageInfo);
  const runtimeConfig = useReconStore((s) => s.runtimeConfig);

  const setTheme = useReconStore((s) => s.setTheme);
  const setEdgeStyle = useReconStore((s) => s.setEdgeStyle);
  const setDotIntensity = useReconStore((s) => s.setDotIntensity);
  const updateWorkspaceSettings = useReconStore((s) => s.updateWorkspaceSettings);
  const previewRetentionDryRun = useReconStore((s) => s.previewRetentionDryRun);
  const getRecoveryLink = useReconStore((s) => s.getRecoveryLink);
  const rotateRecoveryKey = useReconStore((s) => s.rotateRecoveryKey);
  const downloadWorkspaceBackup = useReconStore((s) => s.downloadWorkspaceBackup);
  const workspaceApiKeyMeta = useReconStore((s) => s.workspaceApiKeyMeta);
  const setWorkspaceApiKey = useReconStore((s) => s.setWorkspaceApiKey);
  const removeWorkspaceApiKey = useReconStore((s) => s.removeWorkspaceApiKey);
  const setToast = useReconStore((s) => s.setToast);

  const [localRates, setLocalRates] = useState<RateLimitDefaults>(rateLimits);
  const [retentionDraft, setRetentionDraft] = useState<GlobalRetentionSettings>(retentionSettings);
  const [retentionDryRun, setRetentionDryRun] = useState<RetentionDryRunResult | null>(null);
  const [retentionSaving, setRetentionSaving] = useState(false);
  const [showKey, setShowKey] = useState(false);
  const [confirmRotate, setConfirmRotate] = useState(false);
  const [rotating, setRotating] = useState(false);
  const [exportingBackup, setExportingBackup] = useState(false);
  const [apiKeyDrafts, setApiKeyDrafts] = useState<Record<string, string>>({});
  const [savingApiKeyId, setSavingApiKeyId] = useState<string | null>(null);
  const [toolboxStatus, setToolboxStatus] = useState<ToolboxSettingsStatus | null>(null);
  const [toolboxBusy, setToolboxBusy] = useState(false);
  const [toolboxNotice, setToolboxNotice] = useState<string | null>(null);
  const [confirmWipeToolbox, setConfirmWipeToolbox] = useState(false);

  const rateSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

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

  useEffect(() => {
    setLocalRates(rateLimits);
  }, [rateLimits]);

  useEffect(() => {
    setRetentionDraft(retentionSettings);
    setRetentionDryRun(null);
  }, [retentionSettings]);

  useEffect(() => {
    return () => {
      if (rateSaveTimerRef.current) clearTimeout(rateSaveTimerRef.current);
    };
  }, []);

  const handleRateChange = (key: keyof RateLimitDefaults, value: number) => {
    const safeVal = Number.isFinite(value) && value > 0 ? Math.floor(value) : 1;
    const next: RateLimitDefaults = { ...localRates, [key]: safeVal };
    setLocalRates(next);
    if (rateSaveTimerRef.current) clearTimeout(rateSaveTimerRef.current);
    rateSaveTimerRef.current = setTimeout(() => {
      void updateWorkspaceSettings({ rateLimits: next });
    }, 800);
  };

  const retentionChanged =
    retentionDraft.maxRunsPerWorkflow !== retentionSettings.maxRunsPerWorkflow ||
    retentionDraft.maxRunAgeDays !== retentionSettings.maxRunAgeDays;

  const retentionShortened =
    retentionDraft.maxRunsPerWorkflow < retentionSettings.maxRunsPerWorkflow ||
    retentionDraft.maxRunAgeDays < retentionSettings.maxRunAgeDays;

  const handleSaveRetention = async (confirmed = false) => {
    const clamped: GlobalRetentionSettings = {
      maxRunsPerWorkflow: Math.max(10, Math.min(5000, Math.floor(retentionDraft.maxRunsPerWorkflow) || 200)),
      maxRunAgeDays: Math.max(1, Math.min(3650, Math.floor(retentionDraft.maxRunAgeDays) || 90)),
    };
    setRetentionDraft(clamped);

    if (retentionShortened && !confirmed) {
      setRetentionSaving(true);
      try {
        const preview = await previewRetentionDryRun(clamped);
        setRetentionDryRun(preview);
      } catch (err) {
        setToast({
          kind: 'err',
          message: err instanceof Error ? err.message : 'Failed to calculate retention impact',
        });
      } finally {
        setRetentionSaving(false);
      }
      return;
    }

    setRetentionSaving(true);
    try {
      await updateWorkspaceSettings({ retention: clamped });
      setRetentionDryRun(null);
      setToast({ kind: 'ok', message: 'Global run & version retention updated.' });
    } catch (err) {
      setToast({
        kind: 'err',
        message: err instanceof Error ? err.message : 'Failed to save retention settings',
      });
    } finally {
      setRetentionSaving(false);
    }
  };

  const handleCopyKey = async () => {
    if (!recoveryKey) return;
    try {
      await navigator.clipboard.writeText(recoveryKey);
      setToast({ kind: 'ok', message: 'Recovery key copied to clipboard.' });
    } catch {
      setToast({ kind: 'err', message: 'Clipboard copy failed. Reveal and copy the key manually.' });
    }
  };

  const handleCopyLink = async () => {
    const link = getRecoveryLink();
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
      setToast({ kind: 'ok', message: 'Recovery link copied to clipboard.' });
    } catch {
      setToast({ kind: 'err', message: 'Clipboard copy failed.' });
    }
  };

  const handleRotateKey = async () => {
    setRotating(true);
    try {
      await rotateRecoveryKey();
      setConfirmRotate(false);
      setShowKey(true);
    } catch (err) {
      setToast({
        kind: 'err',
        message: err instanceof Error ? err.message : 'Failed to rotate recovery key.',
      });
    } finally {
      setRotating(false);
    }
  };

  const maskedKey = recoveryKey
    ? `${recoveryKey.slice(0, 8)}••••••••••••••••••••••••••••${recoveryKey.slice(-6)}`
    : 'Not initialized';

  return (
    <div className="flex-1 min-h-0 overflow-y-auto p-6">
      <div className="max-w-5xl mx-auto space-y-6">
        <div className="border-b border-[var(--rf-line)] pb-4 flex flex-wrap items-baseline justify-between gap-4">
          <div>
            <h1 className="text-[18px] font-semibold text-[var(--rf-fg)]">Workspace settings, retention &amp; recovery</h1>
            <p className="mt-1 text-[13px] text-[var(--rf-mut)]">
              {deploymentMode === 'self-hosted'
                ? 'Workspace-wide preferences, retention policy, API keys, and append-only audit log persisted on your self-hosted volume. Exclusions live inside each workflow’s Settings tab.'
                : 'Workspace-wide preferences, retention policy, API keys, and append-only audit log. Exclusions live inside each workflow’s Settings tab.'}
            </p>
          </div>
          <div className="flex items-center gap-1 p-1 rounded-md border border-[var(--rf-line)] bg-[var(--rf-panel)]">
            <button
              type="button"
              data-testid="settings-theme-dark"
              aria-pressed={theme === 'dark'}
              onClick={(e) => setTheme('dark', extractOriginFromEvent(e))}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-[12px] font-medium transition-colors ${
                theme === 'dark' ? 'bg-[var(--rf-panel2)] text-[var(--rf-fg)]' : 'text-[var(--rf-mut)] hover:text-[var(--rf-fg)]'
              }`}
            >
              <Moon className="w-3.5 h-3.5" aria-hidden="true" />
              Dark
            </button>
            <button
              type="button"
              data-testid="settings-theme-light"
              aria-pressed={theme === 'light'}
              onClick={(e) => setTheme('light', extractOriginFromEvent(e))}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-[12px] font-medium transition-colors ${
                theme === 'light' ? 'bg-[var(--rf-panel2)] text-[var(--rf-fg)]' : 'text-[var(--rf-mut)] hover:text-[var(--rf-fg)]'
              }`}
            >
              <Sun className="w-3.5 h-3.5" aria-hidden="true" />
              Light
            </button>
          </div>
        </div>

        {deploymentMode === 'self-hosted' && storageInfo && (
          <section
            data-testid="self-hosted-storage-card"
            className="rounded-lg border border-[var(--rf-line)] bg-[var(--rf-panel)] p-5 space-y-4"
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="text-[15px] font-semibold text-[var(--rf-fg)] flex items-center gap-2">
                  <HardDrive className="w-4 h-4 text-[var(--rf-accent)]" aria-hidden="true" />
                  Self-hosted server storage
                </h2>
                <p className="text-[12.5px] text-[var(--rf-mut)] mt-1 max-w-2xl">
                  All workflows, working drafts, immutable run versions, execution logs, audit logs, and encrypted server envelopes are persisted directly on this server or Docker volume rather than external cloud storage.
                </p>
              </div>
              <span
                className={`font-mono text-[11px] rounded px-2 py-1 border ${
                  storageInfo.persistent
                    ? 'border-[var(--rf-ok)]/40 bg-[var(--rf-ok)]/10 text-[var(--rf-ok)]'
                    : 'border-[var(--rf-warn)]/40 bg-[var(--rf-warn)]/10 text-[var(--rf-warn)]'
                }`}
              >
                {storageInfo.persistent
                  ? `Persistent SQLite${storageInfo.walMode ? ' · WAL' : ''}`
                  : 'In-memory SQLite'}
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-[12px]">
              <div className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-3 py-2.5">
                <div className="text-[11px] text-[var(--rf-mut)]">Database path</div>
                <div className="mt-0.5 font-mono text-[var(--rf-fg)] truncate" title={storageInfo.dbPath}>
                  {storageInfo.dbPath}
                </div>
              </div>
              <div className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-3 py-2.5">
                <div className="text-[11px] text-[var(--rf-mut)]">Volume directory</div>
                <div className="mt-0.5 font-mono text-[var(--rf-fg)] truncate" title={storageInfo.dataDir}>
                  {storageInfo.dataDir}
                </div>
              </div>
              <div className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-3 py-2.5">
                <div className="text-[11px] text-[var(--rf-mut)]">Master key source</div>
                <div className="mt-0.5 font-mono text-[var(--rf-fg)]">
                  {storageInfo.masterKeySource === 'env'
                    ? 'RECONFLOW_MASTER_KEY env'
                    : storageInfo.masterKeySource === 'file'
                      ? 'Volume .master.key (0600)'
                      : 'Ephemeral session key'}
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <p className="text-[12px] text-[var(--rf-mut)]">
                Export your current workspace (workflows, versions, settings, and encrypted server definitions) as a portable JSON backup.
              </p>
              <button
                type="button"
                disabled={exportingBackup}
                onClick={async () => {
                  setExportingBackup(true);
                  try {
                    await downloadWorkspaceBackup();
                  } finally {
                    setExportingBackup(false);
                  }
                }}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[12.5px] font-medium text-[var(--rf-fg)] hover:border-[var(--rf-accent)] disabled:opacity-40"
              >
                <Download className="w-3.5 h-3.5" aria-hidden="true" />
                {exportingBackup ? 'Exporting…' : 'Download workspace backup'}
              </button>
            </div>
          </section>
        )}

        {/* Optional Self-Host Kali Toolbox Section (strictly hidden in PUBLIC_MODE=true) */}
        {!runtimeConfig?.publicMode && toolboxStatus?.available && (
          <section
            id="toolbox"
            data-testid="settings-toolbox-section"
            className="rounded-lg border border-[var(--rf-line)] bg-[var(--rf-panel)] p-5 space-y-4"
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="text-[15px] font-semibold text-[var(--rf-fg)] flex items-center gap-2">
                  <Box className="w-4 h-4 text-[var(--rf-accent)]" aria-hidden="true" />
                  Kali toolbox (container)
                </h2>
                <p className="text-[12.5px] text-[var(--rf-mut)] mt-1 max-w-2xl">
                  Optional self-host-only Docker Compose service with all {toolboxStatus.toolsCount} ReconFlow CLI tools pre-installed. Runs isolated as UID 10001 with read-only rootfs and zero Docker socket access.
                </p>
              </div>
              <span
                className={`font-mono text-[11px] rounded px-2 py-1 border ${
                  toolboxStatus.online
                    ? 'border-[var(--rf-ok)]/40 bg-[var(--rf-ok)]/10 text-[var(--rf-ok)]'
                    : toolboxStatus.enabled
                      ? 'border-[var(--rf-warn)]/40 bg-[var(--rf-warn)]/10 text-[var(--rf-warn)]'
                      : 'border-[var(--rf-line)] bg-[var(--rf-bg)] text-[var(--rf-mut)]'
                }`}
              >
                {toolboxStatus.online
                  ? 'Container online'
                  : toolboxStatus.enabled
                    ? 'Enabled · awaiting container'
                    : 'Not enabled'}
              </span>
            </div>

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
          </section>
        )}

        {/* Section 0b: Open-Core Edition, License, Billing, Usage, Team & Telemetry */}
        <PlanBillingSettingsPanel />

        {/* Section 1: Recovery Key & Zero-Knowledge Vault */}
        <section className="rounded-lg border border-[var(--rf-line)] bg-[var(--rf-panel)] p-5 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="text-[15px] font-semibold text-[var(--rf-fg)] flex items-center gap-2">
                <KeyRound className="w-4 h-4 text-[var(--rf-accent)]" aria-hidden="true" />
                Workspace recovery key
              </h2>
              <p className="text-[12.5px] text-[var(--rf-mut)] mt-1 max-w-2xl">
                No sign-in or account is required. This recovery key is the only credential for your workspace and derives the browser-side encryption key (PBKDF2-SHA256 + AES-256-GCM) for all stored SSH keys, passwords, and API keys.
              </p>
            </div>
            {workspaceId && (
              <span className="font-mono text-[11px] text-[var(--rf-mut)] bg-[var(--rf-bg)] border border-[var(--rf-line)] rounded px-2 py-1">
                workspace: {workspaceId}
              </span>
            )}
          </div>

          <div className="rounded-md border border-[var(--rf-warn)]/40 bg-[var(--rf-warn)]/10 px-3.5 py-2.5 text-[12px] text-[var(--rf-fg)]">
            <strong className="text-[var(--rf-warn)] font-semibold">Zero-knowledge warning:</strong>{' '}
            The server stores only a salted hash of this key and ciphertext of your server secrets. Anyone with this key can open your workspace, and losing this key means losing access to this workspace and any saved server secrets permanently.
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex-1 min-w-[260px] flex items-center justify-between gap-2 rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-3 py-2 font-mono text-[12px] text-[var(--rf-fg)]">
              <span className="truncate select-all" data-testid="settings-recovery-key">
                {showKey ? (recoveryKey ?? 'Not initialized') : maskedKey}
              </span>
              <button
                type="button"
                onClick={() => setShowKey((v) => !v)}
                aria-label={showKey ? 'Hide recovery key' : 'Reveal recovery key'}
                className="p-1 text-[var(--rf-mut)] hover:text-[var(--rf-fg)] shrink-0"
              >
                {showKey ? <EyeOff className="w-3.5 h-3.5" aria-hidden="true" /> : <Eye className="w-3.5 h-3.5" aria-hidden="true" />}
              </button>
            </div>

            <button
              type="button"
              onClick={() => void handleCopyKey()}
              disabled={!recoveryKey}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[12.5px] font-medium text-[var(--rf-fg)] hover:border-[var(--rf-accent)] disabled:opacity-40"
            >
              <Copy className="w-3.5 h-3.5" aria-hidden="true" />
              Copy recovery key
            </button>

            <button
              type="button"
              onClick={() => void handleCopyLink()}
              disabled={!recoveryKey}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[12.5px] font-medium text-[var(--rf-fg)] hover:border-[var(--rf-accent)] disabled:opacity-40"
            >
              <Link2 className="w-3.5 h-3.5" aria-hidden="true" />
              Copy recovery link
            </button>

            <button
              type="button"
              onClick={() => setConfirmRotate((v) => !v)}
              disabled={!recoveryKey || rotating}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[12.5px] font-medium text-[var(--rf-warn)] hover:border-[var(--rf-warn)] disabled:opacity-40"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${rotating ? 'animate-spin' : ''}`} aria-hidden="true" />
              Rotate recovery key
            </button>
          </div>

          {confirmRotate && (
            <div className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] p-3.5 flex flex-wrap items-center justify-between gap-3">
              <div className="text-[12px] text-[var(--rf-mut)] max-w-xl">
                Rotating generates a new 256-bit recovery key, re-encrypts every stored server secret in your browser, and invalidates all previous recovery links immediately.
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setConfirmRotate(false)}
                  className="px-2.5 py-1.5 rounded border border-[var(--rf-line)] text-[12px] text-[var(--rf-mut)] hover:text-[var(--rf-fg)]"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => void handleRotateKey()}
                  disabled={rotating}
                  className="px-3 py-1.5 rounded bg-[var(--rf-warn)] text-[#0a0f14] text-[12px] font-semibold disabled:opacity-50"
                >
                  {rotating ? 'Rotating…' : 'Confirm rotate key'}
                </button>
              </div>
            </div>
          )}
        </section>

        {/* Section 1b: Encrypted Workspace Provider API Keys */}
        <section
          id="provider-api-keys"
          data-testid="settings-provider-api-keys"
          className="rounded-lg border border-[var(--rf-line)] bg-[var(--rf-panel)] p-5 space-y-4"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="text-[15px] font-semibold text-[var(--rf-fg)] flex items-center gap-2">
                <Lock className="w-4 h-4 text-[var(--rf-accent)]" aria-hidden="true" />
                Provider API keys (browser-encrypted)
              </h2>
              <p className="text-[12.5px] text-[var(--rf-mut)] mt-1 max-w-2xl">
                Encrypted with your workspace recovery key (AES-256-GCM) in your browser. Keys are injected only via environment variables or 0600 temp files during execution and never appear in command arguments, logs, run history, or workflow exports.
              </p>
            </div>
            <span className="font-mono text-[11px] text-[var(--rf-mut)] bg-[var(--rf-bg)] border border-[var(--rf-line)] rounded px-2 py-1">
              {workspaceApiKeyMeta.length} / {WORKSPACE_API_KEY_CATALOG.length} configured
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {WORKSPACE_API_KEY_CATALOG.map((spec) => {
              const saved = workspaceApiKeyMeta.find((m) => m.id === spec.id);
              const draft = apiKeyDrafts[spec.id] ?? '';
              return (
                <div
                  key={spec.id}
                  data-testid={`api-key-card-${spec.id}`}
                  className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] p-3 space-y-2"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-[12.5px] font-semibold text-[var(--rf-fg)]">{spec.label}</div>
                      <div className="font-mono text-[10.5px] text-[var(--rf-mut)] truncate" title={spec.description}>
                        env: {spec.envVar} · {spec.description}
                      </div>
                    </div>
                    {saved ? (
                      <span className="shrink-0 font-mono text-[10.5px] px-1.5 py-0.5 rounded border border-[var(--rf-ok)]/40 bg-[var(--rf-ok)]/10 text-[var(--rf-ok)]">
                        {saved.masked}
                      </span>
                    ) : (
                      <span className="shrink-0 font-mono text-[10.5px] px-1.5 py-0.5 rounded border border-[var(--rf-line)] text-[var(--rf-mut)]">
                        Not set
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <input
                      type="password"
                      autoComplete="off"
                      value={draft}
                      onChange={(e) => setApiKeyDrafts((prev) => ({ ...prev, [spec.id]: e.target.value }))}
                      placeholder={saved ? 'Enter new key to replace...' : `Paste ${spec.label}...`}
                      aria-label={spec.label}
                      className="flex-1 min-w-0 rounded border border-[var(--rf-line)] bg-[var(--rf-panel)] px-2 py-1 font-mono text-[11.5px] text-[var(--rf-fg)] focus:border-[var(--rf-accent)] focus:outline-none"
                    />
                    <button
                      type="button"
                      disabled={!draft.trim() || savingApiKeyId === spec.id}
                      onClick={async () => {
                        setSavingApiKeyId(spec.id);
                        try {
                          await setWorkspaceApiKey(spec.id, draft);
                          setApiKeyDrafts((prev) => ({ ...prev, [spec.id]: '' }));
                        } finally {
                          setSavingApiKeyId(null);
                        }
                      }}
                      className="px-2.5 py-1 rounded bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[11.5px] font-medium disabled:opacity-40"
                    >
                      Save
                    </button>
                    {saved && (
                      <button
                        type="button"
                        onClick={() => void removeWorkspaceApiKey(spec.id)}
                        aria-label={`Remove ${spec.label}`}
                        title={`Remove ${spec.label}`}
                        className="p-1.5 rounded border border-[var(--rf-line)] text-[var(--rf-mut)] hover:text-[var(--rf-bad)] hover:border-[var(--rf-bad)]/50"
                      >
                        <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        {/* Section 2: Canvas Appearance (Connector Style & Dot Intensity) */}
        <section
          data-testid="settings-canvas-appearance"
          className="rounded-lg border border-[var(--rf-line)] bg-[var(--rf-panel)] p-5 space-y-5"
        >
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="text-[15px] font-semibold text-[var(--rf-fg)]">Connector style</h2>
              <p className="text-[12.5px] text-[var(--rf-mut)] mt-0.5">
                Choose how edges connect nodes on the workflow canvas.
              </p>
            </div>
            <div
              className="flex items-center gap-1 p-1 rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)]"
              role="group"
              aria-label="Connector style"
            >
              <button
                type="button"
                onClick={() => setEdgeStyle('curved')}
                aria-pressed={edgeStyle === 'curved'}
                data-testid="edge-style-curved"
                className={`inline-flex items-center gap-2 px-3 py-1.5 rounded text-[12px] font-medium transition-colors ${
                  edgeStyle === 'curved'
                    ? 'bg-[var(--rf-panel2)] text-[var(--rf-fg)] shadow-xs'
                    : 'text-[var(--rf-mut)] hover:text-[var(--rf-fg)]'
                }`}
              >
                <svg width="20" height="12" viewBox="0 0 20 12" fill="none" aria-hidden="true">
                  <path
                    d="M1 10 C8 10, 12 2, 19 2"
                    stroke="currentColor"
                    strokeWidth="1.6"
                    strokeLinecap="round"
                  />
                </svg>
                Curved
              </button>
              <button
                type="button"
                onClick={() => setEdgeStyle('straight')}
                aria-pressed={edgeStyle === 'straight'}
                data-testid="edge-style-straight"
                className={`inline-flex items-center gap-2 px-3 py-1.5 rounded text-[12px] font-medium transition-colors ${
                  edgeStyle === 'straight'
                    ? 'bg-[var(--rf-panel2)] text-[var(--rf-fg)] shadow-xs'
                    : 'text-[var(--rf-mut)] hover:text-[var(--rf-fg)]'
                }`}
              >
                <svg width="20" height="12" viewBox="0 0 20 12" fill="none" aria-hidden="true">
                  <path
                    d="M1 10 H8 Q10 10 10 8 V4 Q10 2 12 2 H19"
                    stroke="currentColor"
                    strokeWidth="1.6"
                    strokeLinecap="round"
                  />
                </svg>
                Straight
              </button>
            </div>
          </div>

          <div className="border-t border-[var(--rf-line)] pt-4 flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="text-[15px] font-semibold text-[var(--rf-fg)]">Canvas dot intensity</h2>
              <p className="text-[12.5px] text-[var(--rf-mut)] mt-0.5">
                Adjust background grid dot visibility on the workflow canvas, or set to 0% for a solid backdrop.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <div className="flex items-center gap-1" role="group" aria-label="Dot intensity presets">
                {(
                  [
                    ['Off', 0],
                    ['Subtle', 25],
                    ['Medium', 50],
                    ['Strong', 85],
                  ] as const
                ).map(([label, val]) => (
                  <button
                    key={label}
                    type="button"
                    onClick={() => setDotIntensity(val)}
                    className={`px-2.5 py-1 rounded border text-[12px] font-medium transition-colors ${
                      dotIntensity === val
                        ? 'border-[var(--rf-accent)] bg-[var(--rf-panel2)] text-[var(--rf-fg)]'
                        : 'border-[var(--rf-line)] bg-[var(--rf-bg)] text-[var(--rf-mut)] hover:text-[var(--rf-fg)]'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-2.5 min-w-[160px]">
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={5}
                  value={dotIntensity}
                  onChange={(e) => setDotIntensity(Number(e.target.value))}
                  aria-label="Canvas dot intensity"
                  data-testid="dot-intensity-slider"
                  className="w-28 accent-[var(--rf-accent)] cursor-pointer"
                />
                <span
                  data-testid="dot-intensity-value"
                  className="font-mono text-[12px] text-[var(--rf-fg)] w-9 text-right tabular-nums"
                >
                  {dotIntensity}%
                </span>
              </div>
            </div>
          </div>
        </section>

        {/* Section 3: Global Run & Version Retention (Section F2) */}
        <section
          data-testid="global-retention-section"
          className="rounded-lg border border-[var(--rf-line)] bg-[var(--rf-panel)] p-5 space-y-4"
        >
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <div>
              <h2 className="text-[15px] font-semibold text-[var(--rf-fg)]">Run &amp; version retention</h2>
              <p className="text-[12.5px] text-[var(--rf-mut)] mt-0.5">
                Global policy applied across every workflow in this workspace during cleanup. Versions linked to retained
                runs, labelled checkpoints, or pinned schedules are never deleted.
              </p>
            </div>
            <span className="font-mono text-[11px] text-[var(--rf-mut)]">Global · Daily cleanup</span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <label className="block text-[12px] text-[var(--rf-mut)]">
              Max runs retained per workflow
              <input
                type="number"
                min={10}
                max={5000}
                value={retentionDraft.maxRunsPerWorkflow}
                onChange={(e) => {
                  setRetentionDryRun(null);
                  setRetentionDraft((prev) => ({
                    ...prev,
                    maxRunsPerWorkflow: Number(e.target.value) || 10,
                  }));
                }}
                data-testid="global-retention-max-runs-input"
                className="mt-1 block w-full rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-3 py-1.5 font-mono text-[12.5px] text-[var(--rf-fg)] tabular-nums"
              />
            </label>
            <label className="block text-[12px] text-[var(--rf-mut)]">
              Max run age (days)
              <input
                type="number"
                min={1}
                max={3650}
                value={retentionDraft.maxRunAgeDays}
                onChange={(e) => {
                  setRetentionDryRun(null);
                  setRetentionDraft((prev) => ({
                    ...prev,
                    maxRunAgeDays: Number(e.target.value) || 1,
                  }));
                }}
                data-testid="global-retention-max-days-input"
                className="mt-1 block w-full rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-3 py-1.5 font-mono text-[12.5px] text-[var(--rf-fg)] tabular-nums"
              />
            </label>
          </div>

          {retentionDryRun && (
            <div
              data-testid="retention-dry-run-confirm"
              className="rounded-md border border-[var(--rf-warn)]/60 bg-[var(--rf-warn)]/10 p-3.5 flex flex-wrap items-center justify-between gap-3"
            >
              <div className="flex items-start gap-2 text-[12.5px] text-[var(--rf-fg)]">
                <AlertTriangle className="w-4 h-4 text-[var(--rf-warn)] shrink-0 mt-0.5" aria-hidden="true" />
                <div>
                  <div className="font-medium">
                    This will delete {retentionDryRun.runsToDelete}{' '}
                    {retentionDryRun.runsToDelete === 1 ? 'run' : 'runs'} and {retentionDryRun.versionsToDelete}{' '}
                    {retentionDryRun.versionsToDelete === 1 ? 'version' : 'versions'}
                  </div>
                  <div className="text-[11.5px] text-[var(--rf-mut)] mt-0.5">
                    Confirm to save the shorter global retention window and allow cleanup to prune older history.
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    setRetentionDryRun(null);
                    setRetentionDraft(retentionSettings);
                  }}
                  className="px-2.5 py-1.5 rounded border border-[var(--rf-line)] text-[12px] text-[var(--rf-mut)] hover:text-[var(--rf-fg)]"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={retentionSaving}
                  onClick={() => void handleSaveRetention(true)}
                  data-testid="retention-dry-run-confirm-btn"
                  className="px-3 py-1.5 rounded bg-[var(--rf-warn)] text-[#0a0f14] text-[12px] font-semibold disabled:opacity-50"
                >
                  {retentionSaving ? 'Saving…' : 'Confirm & save'}
                </button>
              </div>
            </div>
          )}

          {!retentionDryRun && (
            <div className="flex items-center justify-between gap-3 pt-1">
              <span className="text-[11.5px] text-[var(--rf-mut)]">
                Active policy: {retentionSettings.maxRunsPerWorkflow} runs / {retentionSettings.maxRunAgeDays} days.
              </span>
              <button
                type="button"
                disabled={!retentionChanged || retentionSaving}
                onClick={() => void handleSaveRetention(false)}
                data-testid="global-retention-save-btn"
                className="px-3 py-1.5 rounded-md bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[12px] font-medium hover:brightness-105 disabled:opacity-40"
              >
                {retentionSaving ? 'Checking…' : retentionShortened ? 'Review & save' : 'Save retention'}
              </button>
            </div>
          )}
        </section>

        {/* Section 4: Default Rate Limits (Autosaved) */}
        <section className="rounded-lg border border-[var(--rf-line)] bg-[var(--rf-panel)] p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-[15px] font-semibold text-[var(--rf-fg)]">BYOS execution &amp; rate-limit defaults</h2>
              <p className="text-[12.5px] text-[var(--rf-mut)] mt-0.5">
                Every tool command executes over SSH on servers you own (SshTransport). Edits below autosave to your workspace.
              </p>
            </div>
            <span className="font-mono text-[11px] text-[var(--rf-mut)]">Autosaves on change</span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-1">
            {(
              [
                ['subfinderRate', 'subfinder req/s'],
                ['nucleiRate', 'nuclei req/s'],
                ['nucleiConcurrency', 'nuclei concurrency'],
                ['gauThreads', 'gau threads'],
                ['httpxThreads', 'httpx threads'],
                ['perServerConcurrency', 'Per-server jobs'],
                ['defaultTimeoutSec', 'Node timeout (s)'],
                ['maxOutputMb', 'Output cap (MB)'],
              ] as const
            ).map(([k, label]) => (
              <label key={k} className="block text-[11.5px] text-[var(--rf-mut)]">
                {label}
                <input
                  type="number"
                  min={1}
                  value={localRates[k]}
                  onChange={(e) => handleRateChange(k, Number(e.target.value))}
                  className="mt-1 block w-full rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] px-2.5 py-1.5 font-mono text-[12.5px] text-[var(--rf-fg)] tabular-nums"
                />
              </label>
            ))}
          </div>
        </section>

        {/* Section 5: Append-Only Audit Log */}
        <section className="rounded-lg border border-[var(--rf-line)] bg-[var(--rf-panel)] p-5 space-y-3">
          <div className="flex items-baseline justify-between gap-2">
            <h2 className="text-[15px] font-semibold text-[var(--rf-fg)]">Append-only audit log</h2>
            <span className="font-mono text-[11.5px] text-[var(--rf-mut)]">{auditLogs.length} entries</span>
          </div>
          {auditLogs.length === 0 ? (
            <div className="text-[12.5px] text-[var(--rf-mut)] py-4">
              No commands executed yet. Every remote command, onboarding run, and recovery-key rotation is logged here with secrets redacted.
            </div>
          ) : (
            <div className="overflow-x-auto max-h-72 overflow-y-auto border border-[var(--rf-line)] rounded-md">
              <table className="w-full text-left font-mono text-[11.5px] border-collapse">
                <thead className="sticky top-0 bg-[var(--rf-bg)] border-b border-[var(--rf-line)] text-[var(--rf-mut)]">
                  <tr>
                    <th className="py-1.5 px-3">Timestamp</th>
                    <th className="py-1.5 px-3">Actor</th>
                    <th className="py-1.5 px-3">Action</th>
                    <th className="py-1.5 px-3">Server</th>
                    <th className="py-1.5 px-3">Command (redacted)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--rf-line)]">
                  {auditLogs.map((a) => (
                    <tr key={a.id}>
                      <td className="py-1.5 px-3 text-[var(--rf-mut)] whitespace-nowrap">
                        {new Date(a.createdAt).toLocaleTimeString([], { hour12: false })}
                      </td>
                      <td className="py-1.5 px-3 text-[var(--rf-fg)] whitespace-nowrap">{a.userEmail}</td>
                      <td className="py-1.5 px-3 text-[var(--rf-accent)] whitespace-nowrap">{a.action}</td>
                      <td className="py-1.5 px-3 text-[var(--rf-mut)] whitespace-nowrap">{a.serverName ?? '—'}</td>
                      <td className="py-1.5 px-3 text-[var(--rf-fg)] truncate max-w-md" title={a.commandRedacted}>
                        {a.commandRedacted}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* Section 6: About & Open-source Credits */}
        <section
          id="open-source-credits"
          data-testid="open-source-credits-section"
          className="rounded-lg border border-[var(--rf-line)] bg-[var(--rf-panel)] p-5 space-y-3"
        >
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <div>
              <h2 className="text-[15px] font-semibold text-[var(--rf-fg)]">About &amp; open-source credits</h2>
              <p className="mt-0.5 text-[12px] text-[var(--rf-mut)]">
                ReconFlow builds on open-source libraries. Attribution and license notices are listed below.
              </p>
            </div>
            <span className="font-mono text-[11px] text-[var(--rf-mut)]">{OPEN_SOURCE_CREDITS.length} libraries</span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
            {OPEN_SOURCE_CREDITS.map((credit) => (
              <div
                key={credit.pkg}
                className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] p-3 space-y-1"
              >
                <div className="flex items-center justify-between gap-2">
                  <a
                    href={credit.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-[13px] font-semibold text-[var(--rf-fg)] hover:text-[var(--rf-accent)]"
                  >
                    <span>{credit.name}</span>
                    <ExternalLink className="w-3 h-3 opacity-70" aria-hidden="true" />
                  </a>
                  <span className="font-mono text-[10px] px-1.5 py-0.5 rounded border border-[var(--rf-line)] text-[var(--rf-mut)]">
                    {credit.license}
                  </span>
                </div>
                <div className="font-mono text-[11px] text-[var(--rf-mut)]">{credit.pkg}</div>
                <p className="text-[11.5px] text-[var(--rf-mut)] leading-snug">{credit.role}</p>
                {credit.note && (
                  <p className="text-[11px] text-[var(--rf-fg)]/85 pt-1 border-t border-[var(--rf-line)]/60 leading-snug">
                    {credit.note}
                  </p>
                )}
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
