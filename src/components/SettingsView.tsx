import { useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  Copy,
  Download,
  Eye,
  EyeOff,
  HardDrive,
  KeyRound,
  Link2,
  Lock,
  Moon,
  RefreshCw,
  ShieldCheck,
  Sun,
  Trash2,
} from 'lucide-react';
import { WORKSPACE_API_KEY_CATALOG } from '../../packages/nodes/registry';
import { checkTargetInScope } from '../shared/scope';
import type { RateLimitDefaults } from '../shared/types';
import { useReconStore } from '../store/useReconStore';

export function SettingsView() {
  const workflow = useReconStore((s) => s.workflow);
  const theme = useReconStore((s) => s.theme);
  const edgeStyle = useReconStore((s) => s.edgeStyle);
  const dotIntensity = useReconStore((s) => s.dotIntensity);
  const rateLimits = useReconStore((s) => s.rateLimits);
  const auditLogs = useReconStore((s) => s.auditLogs);
  const workspaceId = useReconStore((s) => s.workspaceId);
  const recoveryKey = useReconStore((s) => s.recoveryKey);
  const deploymentMode = useReconStore((s) => s.deploymentMode);
  const storageInfo = useReconStore((s) => s.storageInfo);

  const setTheme = useReconStore((s) => s.setTheme);
  const setEdgeStyle = useReconStore((s) => s.setEdgeStyle);
  const setDotIntensity = useReconStore((s) => s.setDotIntensity);
  const updateScope = useReconStore((s) => s.updateScope);
  const acknowledgeAuthorization = useReconStore((s) => s.acknowledgeAuthorization);
  const updateWorkspaceSettings = useReconStore((s) => s.updateWorkspaceSettings);
  const getRecoveryLink = useReconStore((s) => s.getRecoveryLink);
  const rotateRecoveryKey = useReconStore((s) => s.rotateRecoveryKey);
  const downloadWorkspaceBackup = useReconStore((s) => s.downloadWorkspaceBackup);
  const workspaceApiKeyMeta = useReconStore((s) => s.workspaceApiKeyMeta);
  const setWorkspaceApiKey = useReconStore((s) => s.setWorkspaceApiKey);
  const removeWorkspaceApiKey = useReconStore((s) => s.removeWorkspaceApiKey);
  const setToast = useReconStore((s) => s.setToast);

  const [testTarget, setTestTarget] = useState('');
  const [localRates, setLocalRates] = useState<RateLimitDefaults>(rateLimits);
  const [showKey, setShowKey] = useState(false);
  const [confirmRotate, setConfirmRotate] = useState(false);
  const [rotating, setRotating] = useState(false);
  const [exportingBackup, setExportingBackup] = useState(false);
  const [apiKeyDrafts, setApiKeyDrafts] = useState<Record<string, string>>({});
  const [savingApiKeyId, setSavingApiKeyId] = useState<string | null>(null);

  const rateSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    setLocalRates(rateLimits);
  }, [rateLimits]);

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

  const scopeVerdict = useMemo(() => {
    if (!workflow || !testTarget.trim()) return null;
    return checkTargetInScope(testTarget, workflow.scope);
  }, [workflow, testTarget]);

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
            <h1 className="text-[18px] font-semibold text-[var(--rf-fg)]">Workspace settings, scope &amp; recovery</h1>
            <p className="mt-1 text-[13px] text-[var(--rf-mut)]">
              {deploymentMode === 'self-hosted'
                ? 'Changes save automatically to your self-hosted server volume. Every target passes strict scope enforcement and executions are recorded in an append-only audit log.'
                : 'Changes save automatically to the cloud. Every target passes strict scope enforcement and executions are recorded in an append-only audit log.'}
            </p>
          </div>
          <div className="flex items-center gap-1 p-1 rounded-md border border-[var(--rf-line)] bg-[var(--rf-panel)]">
            <button
              type="button"
              onClick={() => setTheme('dark')}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-[12px] font-medium ${
                theme === 'dark' ? 'bg-[var(--rf-panel2)] text-[var(--rf-fg)]' : 'text-[var(--rf-mut)]'
              }`}
            >
              <Moon className="w-3.5 h-3.5" aria-hidden="true" />
              Dark
            </button>
            <button
              type="button"
              onClick={() => setTheme('light')}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-[12px] font-medium ${
                theme === 'light' ? 'bg-[var(--rf-panel2)] text-[var(--rf-fg)]' : 'text-[var(--rf-mut)]'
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

        {/* Section 2: Canvas Appearance (Connector Lines + Dot Intensity) */}
        <section className="rounded-lg border border-[var(--rf-line)] bg-[var(--rf-panel)] p-5 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="text-[15px] font-semibold text-[var(--rf-fg)]">Canvas connector lines</h2>
              <p className="text-[12.5px] text-[var(--rf-mut)] mt-0.5">
                Choose between straight right-angle connectors or smooth curved Bezier lines between workflow nodes.
              </p>
            </div>
            <div className="flex items-center gap-2" role="radiogroup" aria-label="Connector line style">
              <button
                type="button"
                role="radio"
                aria-checked={edgeStyle === 'straight'}
                onClick={() => setEdgeStyle('straight')}
                className={`inline-flex items-center gap-2.5 px-3 py-2 rounded-md border text-[12.5px] font-medium transition-colors ${
                  edgeStyle === 'straight'
                    ? 'border-[var(--rf-accent)] bg-[var(--rf-panel2)] text-[var(--rf-fg)]'
                    : 'border-[var(--rf-line)] bg-[var(--rf-bg)] text-[var(--rf-mut)] hover:text-[var(--rf-fg)]'
                }`}
              >
                <svg width="26" height="14" viewBox="0 0 26 14" fill="none" aria-hidden="true">
                  <path
                    d="M2 11 H13 V3 H24"
                    stroke="currentColor"
                    strokeWidth="1.6"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
                <span>Straight lines</span>
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={edgeStyle === 'curved'}
                onClick={() => setEdgeStyle('curved')}
                className={`inline-flex items-center gap-2.5 px-3 py-2 rounded-md border text-[12.5px] font-medium transition-colors ${
                  edgeStyle === 'curved'
                    ? 'border-[var(--rf-accent)] bg-[var(--rf-panel2)] text-[var(--rf-fg)]'
                    : 'border-[var(--rf-line)] bg-[var(--rf-bg)] text-[var(--rf-mut)] hover:text-[var(--rf-fg)]'
                }`}
              >
                <svg width="26" height="14" viewBox="0 0 26 14" fill="none" aria-hidden="true">
                  <path
                    d="M2 11 C11 11, 15 3, 24 3"
                    stroke="currentColor"
                    strokeWidth="1.6"
                    strokeLinecap="round"
                  />
                </svg>
                <span>Curved lines</span>
              </button>
            </div>
          </div>

          <div className="pt-4 border-t border-[var(--rf-line)] flex flex-wrap items-center justify-between gap-4">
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

        {/* Section 3: Active Workflow Out-of-Scope Enforcement */}
        {workflow && (
          <section className="rounded-lg border border-[var(--rf-line)] bg-[var(--rf-panel)] p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-[15px] font-semibold text-[var(--rf-fg)]">
                  Active workflow exclusions — <span className="font-mono">{workflow.name}</span>
                </h2>
                <p className="text-[12.5px] text-[var(--rf-mut)] mt-0.5">
                  Out-of-scope enforcement blocks any matching domains, wildcards, or CIDRs while allowing all other targets.
                </p>
              </div>
              {workflow.scope.authorized ? (
                <div className="inline-flex items-center gap-1.5 font-mono text-[12px] text-[var(--rf-ok)]">
                  <CheckCircle2 className="w-4 h-4" aria-hidden="true" />
                  <span>
                    Authorized {workflow.scope.authorizedAt ? new Date(workflow.scope.authorizedAt).toLocaleString() : ''}
                  </span>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => void acknowledgeAuthorization()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[12.5px] font-medium"
                >
                  <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
                  Acknowledge authorization
                </button>
              )}
            </div>

            <label className="block text-[12px] font-medium text-[var(--rf-mut)]">
              Out-of-scope exclusions (one per line)
              <textarea
                rows={4}
                value={workflow.scope.outOfScope.join('\n')}
                onChange={(e) =>
                  updateScope({
                    outOfScope: e.target.value
                      .split('\n')
                      .map((s) => s.trim())
                      .filter(Boolean),
                  })
                }
                data-testid="settings-scope-out-textarea"
                placeholder={'admin.target.tld\nbilling.target.tld\n10.0.0.0/8'}
                className="mt-1 block w-full rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-2.5 py-2 font-mono text-[12px] text-[var(--rf-fg)]"
              />
            </label>

            {/* Live Scope Tester */}
            <div className="pt-3 border-t border-[var(--rf-line)] flex flex-wrap items-center gap-3">
              <label className="text-[12px] text-[var(--rf-mut)] flex items-center gap-2 flex-1 min-w-[240px]">
                <span className="whitespace-nowrap">Test target:</span>
                <input
                  type="text"
                  value={testTarget}
                  onChange={(e) => setTestTarget(e.target.value)}
                  placeholder="https://sub.target.tld/path"
                  className="flex-1 rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] px-2.5 py-1 font-mono text-[12px] text-[var(--rf-fg)]"
                />
              </label>
              {scopeVerdict && (
                <div
                  className={`font-mono text-[12px] ${
                    scopeVerdict.allowed ? 'text-[var(--rf-ok)]' : 'text-[var(--rf-bad)]'
                  }`}
                >
                  {scopeVerdict.allowed ? 'ALLOWED' : 'BLOCKED'} — {scopeVerdict.reason}
                </div>
              )}
            </div>
          </section>
        )}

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
      </div>
    </div>
  );
}
