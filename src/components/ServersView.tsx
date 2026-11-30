import { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  Edit3,
  KeyRound,
  Lock,
  Plus,
  RefreshCw,
  RotateCcw,
  Shield,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import { CORE_TOOL_BINARIES } from '../shared/nodes';
import type { ServerRecord } from '../shared/types';
import { useReconStore } from '../store/useReconStore';
import { ServerOnboardingWizard } from './ServerOnboardingWizard';

function ServerCredsModal({
  editingServer,
  onClose,
}: {
  editingServer: ServerRecord | null;
  onClose: () => void;
}) {
  const addServer = useReconStore((s) => s.addServer);
  const updateServer = useReconStore((s) => s.updateServer);
  const openOnboardingWizard = useReconStore((s) => s.openOnboardingWizard);
  const setToast = useReconStore((s) => s.setToast);

  const [name, setName] = useState(editingServer?.name ?? '');
  const [host, setHost] = useState(editingServer?.host ?? '');
  const [port, setPort] = useState(String(editingServer?.port ?? 22));
  const [username, setUsername] = useState(editingServer?.username ?? 'reconflow');
  const [authType, setAuthType] = useState<'private_key' | 'password'>(editingServer?.authType ?? 'private_key');
  const [secret, setSecret] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const [jumpHost, setJumpHost] = useState(editingServer?.jumpHost ?? '');
  const [tags, setTags] = useState(editingServer ? editingServer.tags.join(', ') : '');
  const [providerConfigYaml, setProviderConfigYaml] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [submitting, onClose]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      const parsedTags = tags
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean);
      if (editingServer) {
        await updateServer(editingServer.id, {
          name: name.trim(),
          host: host.trim(),
          port: Number(port) || 22,
          username: username.trim(),
          authType,
          jumpHost: jumpHost.trim() || null,
          tags: parsedTags,
          ...(secret.trim() ? { secret, passphrase, providerConfigYaml } : {}),
        });
        onClose();
      } else {
        const created = await addServer({
          name: name.trim(),
          host: host.trim(),
          port: Number(port) || 22,
          username: username.trim(),
          authType,
          secret,
          passphrase,
          jumpHost: jumpHost.trim() || '',
          tags: parsedTags,
          maxConcurrency: 3,
          providerConfigYaml,
        });
        onClose();
        // Automatically launch Stage A connection check wizard after adding server creds
        openOnboardingWizard(created.id, { autoCheck: true });
      }
    } catch (err) {
      setToast({ kind: 'err', message: err instanceof Error ? err.message : 'Failed to save server credentials' });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[60] bg-black/65 flex items-center justify-center p-4"
      onClick={() => {
        if (!submitting) onClose();
      }}
      role="dialog"
      aria-modal="true"
      aria-label={editingServer ? `Edit creds — ${editingServer.name}` : 'Add server creds'}
      data-testid="server-creds-modal"
    >
      <div
        className="w-full max-w-lg max-h-[90vh] flex flex-col rounded-lg border border-[var(--rf-line)] bg-[var(--rf-panel)] shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-3.5 border-b border-[var(--rf-line)] flex items-center justify-between gap-2">
          <h2 className="text-[15px] font-semibold text-[var(--rf-fg)]">
            {editingServer ? `Edit creds — ${editingServer.name}` : 'Add server creds'}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="text-[var(--rf-mut)] hover:text-[var(--rf-fg)]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="p-5 overflow-y-auto space-y-3" autoComplete="off">
          <div className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] p-3 flex items-start gap-2.5 text-[11.5px] text-[var(--rf-mut)]">
            <Lock className="w-4 h-4 text-[var(--rf-accent)] shrink-0 mt-0.5" aria-hidden="true" />
            <div>
              SSH keys, passwords, and provider API keys are encrypted{' '}
              <strong className="text-[var(--rf-fg)]">in your browser</strong> (PBKDF2-SHA256 + AES-256-GCM) with your
              recovery key before upload. The server stores only ciphertext.{' '}
              <strong className="text-[var(--rf-fg)]">Losing your recovery key means losing stored server secrets.</strong>
            </div>
          </div>

          <label className="block text-[12px] text-[var(--rf-mut)]">
            Server name
            <input
              required
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="recon-vps-01"
              data-testid="server-form-name"
              className="mt-1 block w-full rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-2.5 py-1.5 font-mono text-[12.5px] text-[var(--rf-fg)]"
            />
          </label>

          <div className="grid grid-cols-[1fr_88px] gap-2.5">
            <label className="block text-[12px] text-[var(--rf-mut)]">
              Host or IP
              <input
                required
                value={host}
                onChange={(e) => setHost(e.target.value)}
                placeholder="198.51.100.24"
                data-testid="server-form-host"
                className="mt-1 block w-full rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-2.5 py-1.5 font-mono text-[12.5px] text-[var(--rf-fg)]"
              />
            </label>
            <label className="block text-[12px] text-[var(--rf-mut)]">
              Port
              <input
                type="number"
                min={1}
                max={65535}
                value={port}
                onChange={(e) => setPort(e.target.value)}
                className="mt-1 block w-full rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-2.5 py-1.5 font-mono text-[12.5px] text-[var(--rf-fg)]"
              />
            </label>
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <label className="block text-[12px] text-[var(--rf-mut)]">
              SSH username
              <input
                required
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="reconflow"
                data-testid="server-form-username"
                className="mt-1 block w-full rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-2.5 py-1.5 font-mono text-[12.5px] text-[var(--rf-fg)]"
              />
            </label>
            <label className="block text-[12px] text-[var(--rf-mut)]">
              Auth type
              <select
                value={authType}
                onChange={(e) => setAuthType(e.target.value as 'private_key' | 'password')}
                className="mt-1 block w-full rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-2 py-1.5 text-[12.5px] text-[var(--rf-fg)]"
              >
                <option value="private_key">Private key</option>
                <option value="password">Password</option>
              </select>
            </label>
          </div>

          <label className="block text-[12px] text-[var(--rf-mut)]">
            {authType === 'private_key' ? 'Private key (PEM / OpenSSH)' : 'SSH password'}
            {editingServer && ' (leave blank to keep current encrypted credential)'}
            <textarea
              required={!editingServer}
              rows={3}
              value={secret}
              onChange={(e) => setSecret(e.target.value)}
              data-testid="server-form-secret"
              placeholder={
                authType === 'private_key'
                  ? '-----BEGIN OPENSSH PRIVATE KEY-----'
                  : 'Enter SSH password (encrypted in browser)'
              }
              className="mt-1 block w-full rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-2.5 py-1.5 font-mono text-[11.5px] text-[var(--rf-fg)]"
            />
          </label>

          {authType === 'private_key' && (
            <label className="block text-[12px] text-[var(--rf-mut)]">
              Key passphrase (optional)
              <input
                type="password"
                value={passphrase}
                onChange={(e) => setPassphrase(e.target.value)}
                className="mt-1 block w-full rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-2.5 py-1.5 font-mono text-[12px] text-[var(--rf-fg)]"
              />
            </label>
          )}

          <div className="grid grid-cols-2 gap-2.5">
            <label className="block text-[12px] text-[var(--rf-mut)]">
              Jump host (optional)
              <input
                value={jumpHost}
                onChange={(e) => setJumpHost(e.target.value)}
                placeholder="bastion.internal:22"
                className="mt-1 block w-full rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-2.5 py-1.5 font-mono text-[12px] text-[var(--rf-fg)]"
              />
            </label>
            <label className="block text-[12px] text-[var(--rf-mut)]">
              Tags
              <input
                value={tags}
                onChange={(e) => setTags(e.target.value)}
                placeholder="eu-west, high-bw"
                className="mt-1 block w-full rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-2.5 py-1.5 font-mono text-[12px] text-[var(--rf-fg)]"
              />
            </label>
          </div>

          <label className="block text-[12px] text-[var(--rf-mut)]">
            Provider API keys YAML (subfinder/amass, encrypted in browser, optional)
            <textarea
              rows={2}
              value={providerConfigYaml}
              onChange={(e) => setProviderConfigYaml(e.target.value)}
              placeholder={'virustotal: [key]\nshodan: [key]'}
              className="mt-1 block w-full rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-2.5 py-1.5 font-mono text-[11.5px] text-[var(--rf-fg)]"
            />
          </label>

          <div className="flex items-center justify-end gap-2 pt-3 border-t border-[var(--rf-line)]">
            <button
              type="button"
              onClick={onClose}
              disabled={submitting}
              className="px-3.5 py-1.5 rounded-md border border-[var(--rf-line)] text-[12.5px] text-[var(--rf-mut)] hover:text-[var(--rf-fg)]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              data-testid="server-form-submit"
              className="px-4 py-1.5 rounded-md bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[12.5px] font-medium hover:brightness-105 disabled:opacity-50"
            >
              {submitting
                ? 'Encrypting in browser...'
                : editingServer
                  ? 'Update server creds'
                  : 'Encrypt & add server'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export function ServersView() {
  const servers = useReconStore((s) => s.servers);
  const serversHealth = useReconStore((s) => s.serversHealth);
  const workflows = useReconStore((s) => s.workflows);
  const onboardingSessions = useReconStore((s) => s.onboardingSessions);
  const connectionReports = useReconStore((s) => s.connectionReports);
  const onboardingWizardServerId = useReconStore((s) => s.onboardingWizardServerId);
  const openOnboardingWizard = useReconStore((s) => s.openOnboardingWizard);
  const closeOnboardingWizard = useReconStore((s) => s.closeOnboardingWizard);
  const selectedServerId = useReconStore((s) => s.selectedServerId);
  const setSelectedServerId = useReconStore((s) => s.setSelectedServerId);
  const deleteServer = useReconStore((s) => s.deleteServer);
  const checkServerTools = useReconStore((s) => s.checkServerTools);
  const updateServerTool = useReconStore((s) => s.updateServerTool);
  const openWorkflow = useReconStore((s) => s.openWorkflow);
  const setToast = useReconStore((s) => s.setToast);

  const [credsModalOpen, setCredsModalOpen] = useState(false);
  const [editingServer, setEditingServer] = useState<ServerRecord | null>(null);
  const [mobileDetailOpen, setMobileDetailOpen] = useState(false);
  const [busyTool, setBusyTool] = useState<string | null>(null);
  const [checkingTools, setCheckingTools] = useState(false);

  const selectedServer = useMemo(
    () => servers.find((s) => s.id === selectedServerId) ?? servers[0] ?? null,
    [servers, selectedServerId],
  );

  // Sync default selection when servers change
  useEffect(() => {
    if (!selectedServerId && servers[0]) {
      setSelectedServerId(servers[0].id);
    }
  }, [servers, selectedServerId, setSelectedServerId]);

  const selectedHealth = useMemo(
    () => (selectedServer ? serversHealth.find((h) => h.serverId === selectedServer.id) ?? null : null),
    [serversHealth, selectedServer],
  );

  const workflowsUsingSelected = useMemo(() => {
    if (!selectedServer) return [];
    return workflows.filter((wf) =>
      wf.nodes.some((n) => n.data.serverId === selectedServer.id),
    );
  }, [workflows, selectedServer]);

  const activeOnboarding = selectedServer ? onboardingSessions[selectedServer.id] ?? null : null;
  const activeConnectionReport = selectedServer ? connectionReports[selectedServer.id] ?? null : null;
  const wizardServer = useMemo(
    () => (onboardingWizardServerId ? servers.find((s) => s.id === onboardingWizardServerId) ?? null : null),
    [onboardingWizardServerId, servers],
  );

  const statusDotClass = (status: string) => {
    if (status === 'online') return 'bg-[var(--rf-ok)]';
    if (status === 'offline') return 'bg-[var(--rf-bad)]';
    return 'bg-[var(--rf-warn)]';
  };

  const statusLabel = (status: string) => {
    if (status === 'online') return { text: 'online', cls: 'text-[var(--rf-ok)] border-[var(--rf-ok)]/50 bg-[var(--rf-ok)]/10' };
    if (status === 'onboarding') return { text: 'onboarding', cls: 'text-[var(--rf-warn)] border-[var(--rf-warn)]/50 bg-[var(--rf-warn)]/10' };
    if (status === 'offline') return { text: 'offline', cls: 'text-[var(--rf-bad)] border-[var(--rf-bad)]/50 bg-[var(--rf-bad)]/10' };
    return { text: 'needs onboarding', cls: 'text-[var(--rf-warn)] border-[var(--rf-warn)]/50 bg-[var(--rf-warn)]/10' };
  };

  const handleListKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (servers.length === 0) return;
    const currentIdx = Math.max(0, servers.findIndex((s) => s.id === selectedServer?.id));
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      const next = servers[(currentIdx + 1) % servers.length];
      if (next) setSelectedServerId(next.id);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      const prev = servers[(currentIdx - 1 + servers.length) % servers.length];
      if (prev) setSelectedServerId(prev.id);
    } else if (e.key === 'Enter' && selectedServer) {
      e.preventDefault();
      setMobileDetailOpen(true);
    }
  };

  const detailContent = selectedServer ? (
    <div className="space-y-5" data-testid="server-detail-panel">
      {/* Detail Header */}
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[var(--rf-line)] pb-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2.5 flex-wrap">
            <h2 className="font-mono text-[16px] font-semibold text-[var(--rf-fg)]">{selectedServer.name}</h2>
            <span
              className={`px-2 py-0.5 rounded-full border font-mono text-[11px] ${statusLabel(selectedServer.status).cls}`}
            >
              {statusLabel(selectedServer.status).text}
            </span>
          </div>
          <div className="mt-1 font-mono text-[12px] text-[var(--rf-mut)]">
            {selectedServer.username}@{selectedServer.host}:{selectedServer.port}
            {selectedServer.jumpHost ? ` via ${selectedServer.jumpHost}` : ''}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => openOnboardingWizard(selectedServer.id, { autoCheck: !activeConnectionReport?.ok })}
            data-testid="open-setup-wizard-btn"
            className="px-3 py-1.5 rounded-md bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[12.5px] font-medium whitespace-nowrap hover:brightness-105"
          >
            {selectedServer.onboarded ? 'Setup wizard / re-check' : 'Check connection & setup'}
          </button>
          <button
            type="button"
            disabled={checkingTools}
            onClick={async () => {
              setCheckingTools(true);
              try {
                await checkServerTools(selectedServer.id);
              } catch (err) {
                setToast({ kind: 'err', message: err instanceof Error ? err.message : 'Tool check failed' });
              } finally {
                setCheckingTools(false);
              }
            }}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[12.5px] text-[var(--rf-fg)] hover:border-[var(--rf-accent)] whitespace-nowrap disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${checkingTools ? 'animate-spin' : ''}`} aria-hidden="true" />
            Check tools
          </button>
          <button
            type="button"
            onClick={() => {
              setEditingServer(selectedServer);
              setCredsModalOpen(true);
            }}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[12.5px] text-[var(--rf-fg)] hover:border-[var(--rf-accent)] whitespace-nowrap"
          >
            <Edit3 className="w-3.5 h-3.5" aria-hidden="true" />
            Edit creds
          </button>
          <button
            type="button"
            onClick={() => {
              void deleteServer(selectedServer.id);
              setMobileDetailOpen(false);
            }}
            aria-label={`Remove ${selectedServer.name}`}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-[var(--rf-line)] text-[12.5px] text-[var(--rf-mut)] hover:text-[var(--rf-bad)] hover:border-[var(--rf-bad)]/60"
          >
            <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
            Remove
          </button>
        </div>
      </div>

      {/* Telemetry & Host Metadata Grid */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 font-mono text-[11.5px]">
        <div className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] p-3">
          <div className="text-[10px] uppercase text-[var(--rf-mut)]">OS / Arch</div>
          <div className="mt-1 text-[var(--rf-fg)] truncate" title={selectedServer.osInfo ?? ''}>
            {selectedServer.osInfo ?? 'not detected'}
          </div>
          <div className="text-[var(--rf-mut)]">{selectedServer.arch ?? '—'}</div>
        </div>
        <div className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] p-3">
          <div className="text-[10px] uppercase text-[var(--rf-mut)]">Latency &amp; Last seen</div>
          <div className="mt-1 text-[var(--rf-fg)]">
            {selectedServer.latencyMs !== null ? `${selectedServer.latencyMs} ms` : 'unverified'}
          </div>
          <div className="text-[var(--rf-mut)]">
            {selectedServer.lastSeenAt ? new Date(selectedServer.lastSeenAt).toLocaleTimeString() : 'never'}
          </div>
        </div>
        <div className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] p-3">
          <div className="text-[10px] uppercase text-[var(--rf-mut)]">Load &amp; Jobs</div>
          <div className="mt-1 text-[var(--rf-fg)]">
            {selectedHealth ? `${selectedHealth.runningJobs} running` : '0 running'}
          </div>
          <div className="text-[var(--rf-mut)]">max {selectedServer.maxConcurrency} concurrent</div>
        </div>
        <div className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] p-3">
          <div className="text-[10px] uppercase text-[var(--rf-mut)]">Tags</div>
          <div className="mt-1 text-[var(--rf-fg)] truncate">
            {selectedServer.tags.length > 0 ? selectedServer.tags.join(', ') : 'none'}
          </div>
          <div className="text-[var(--rf-mut)]">PM: {selectedServer.packageManager ?? '—'}</div>
        </div>
      </div>

      {/* Cryptographic Trust & Credential Summary */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-[12px]">
        <div className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] p-3 space-y-1">
          <div className="font-mono text-[10.5px] uppercase text-[var(--rf-mut)] flex items-center gap-1.5">
            <KeyRound className="w-3.5 h-3.5" aria-hidden="true" />
            Browser-encrypted credential
          </div>
          <div className="font-mono text-[var(--rf-fg)]">{selectedServer.credentialFingerprint}</div>
          <div className="text-[var(--rf-mut)]">
            PBKDF2 + AES-256-GCM ciphertext · {selectedServer.authType.replace('_', ' ')}
            {selectedServer.hasProviderConfig ? ' · provider YAML stored' : ''}
          </div>
        </div>
        <div className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] p-3 space-y-1">
          <div className="font-mono text-[10.5px] uppercase text-[var(--rf-mut)] flex items-center gap-1.5">
            <Shield className="w-3.5 h-3.5" aria-hidden="true" />
            SSH Host Key (TOFU)
          </div>
          <div className="font-mono text-[var(--rf-fg)] truncate">
            {selectedServer.hostKeyFingerprint ?? 'Pending first SSH verification'}
          </div>
          <div className="text-[var(--rf-mut)]">
            {selectedServer.hostKeyTrusted
              ? 'Pinned fingerprint active — unexpected host key changes are refused.'
              : 'Will pin on first successful SSH handshake.'}
          </div>
        </div>
      </div>

      {/* Guided Setup Status Summary Card (opens full wizard instead of dumping raw logs) */}
      {(activeOnboarding || activeConnectionReport) && (
        <div className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] p-4 flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <div className="font-mono text-[11px] uppercase tracking-wider text-[var(--rf-mut)]">
              Guided setup status
            </div>
            <div className="text-[12.5px] text-[var(--rf-fg)]">
              {activeOnboarding
                ? activeOnboarding.status === 'done'
                  ? `Setup complete (${activeOnboarding.mode === 'user_only' ? 'User-only' : 'Full setup'}) — ${activeOnboarding.steps.filter((s) => s.status === 'done').length} steps verified.`
                  : activeOnboarding.status === 'waiting_sudo'
                    ? 'Waiting for administrator sudo password verification in Stage C.'
                    : activeOnboarding.status === 'failed'
                      ? `Setup paused on failed step: ${activeOnboarding.steps.find((s) => s.status === 'failed')?.title ?? 'unknown'}`
                      : `Setup running (Stage ${activeOnboarding.activeStage})...`
                : activeConnectionReport?.ok
                  ? activeConnectionReport.successSummary
                  : activeConnectionReport?.failureReason ?? 'Connection check requires attention.'}
            </div>
          </div>
          <button
            type="button"
            onClick={() => openOnboardingWizard(selectedServer.id, { autoCheck: false })}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[var(--rf-accent)] text-[12px] font-medium text-[var(--rf-accent)] hover:bg-[var(--rf-accent)]/10 shrink-0"
          >
            <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
            Open setup wizard
          </button>
        </div>
      )}

      {/* Workflows Using This Server */}
      <div className="space-y-2">
        <div className="font-mono text-[11px] uppercase tracking-wider text-[var(--rf-mut)]">
          Workflows using this server ({workflowsUsingSelected.length})
        </div>
        {workflowsUsingSelected.length === 0 ? (
          <div className="text-[12px] text-[var(--rf-mut)]">No workflow nodes bound to this server yet.</div>
        ) : (
          <div className="flex flex-wrap gap-2">
            {workflowsUsingSelected.map((wf) => (
              <button
                key={wf.id}
                type="button"
                onClick={() => void openWorkflow(wf.id, 'graph')}
                className="px-2.5 py-1 rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] font-mono text-[12px] text-[var(--rf-fg)] hover:border-[var(--rf-accent)]"
              >
                {wf.name}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Installed Tools Matrix */}
      <div>
        <div className="flex items-center justify-between mb-2.5">
          <span className="font-mono text-[11px] uppercase tracking-wider text-[var(--rf-mut)]">
            Installed tools &amp; cached versions
          </span>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
          {CORE_TOOL_BINARIES.map((bin) => {
            const info = selectedServer.tools[bin];
            const installed = Boolean(info?.installed);
            return (
              <div
                key={bin}
                className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-3 py-2 flex items-center justify-between gap-2"
              >
                <div className="min-w-0">
                  <div className="font-mono text-[12.5px] font-medium text-[var(--rf-fg)] flex items-center gap-1.5">
                    {installed ? (
                      <CheckCircle2 className="w-3.5 h-3.5 text-[var(--rf-ok)] shrink-0" aria-hidden="true" />
                    ) : (
                      <Wrench className="w-3.5 h-3.5 text-[var(--rf-mut)] shrink-0" aria-hidden="true" />
                    )}
                    <span>{bin}</span>
                  </div>
                  <div className={`font-mono text-[11px] mt-0.5 ${installed ? 'text-[var(--rf-ok)]' : 'text-[var(--rf-mut)]'}`}>
                    {installed ? info?.version ?? 'installed' : 'not installed'}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={busyTool === bin}
                  onClick={async () => {
                    setBusyTool(bin);
                    try {
                      await updateServerTool(selectedServer.id, bin);
                    } catch (err) {
                      setToast({ kind: 'err', message: err instanceof Error ? err.message : `Failed to install ${bin}` });
                    } finally {
                      setBusyTool(null);
                    }
                  }}
                  className="px-2 py-1 rounded border border-[var(--rf-line)] text-[11px] text-[var(--rf-mut)] hover:text-[var(--rf-fg)] hover:border-[var(--rf-accent)] shrink-0"
                >
                  {busyTool === bin ? '...' : installed ? 'Update' : 'Install'}
                </button>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  ) : null;

  return (
    <div className="flex-1 min-h-0 flex flex-col overflow-hidden bg-[var(--rf-bg)]" data-testid="servers-view">
      {/* Top Bar Header */}
      <div className="shrink-0 px-6 py-4 border-b border-[var(--rf-line)] bg-[var(--rf-panel)] flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-[18px] font-semibold text-[var(--rf-fg)]">Servers</h1>
          <p className="mt-0.5 text-[12.5px] text-[var(--rf-mut)]">
            Bring Your Own Server (BYOS). Every tool runs over SSH on servers you own.
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            setEditingServer(null);
            setCredsModalOpen(true);
          }}
          data-testid="add-server-creds-btn"
          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[13px] font-medium hover:brightness-105 whitespace-nowrap"
        >
          <Plus className="w-3.5 h-3.5" aria-hidden="true" />
          Add server creds
        </button>
      </div>

      {/* Empty State vs Master-Detail Split */}
      {servers.length === 0 ? (
        <div className="flex-1 flex items-center justify-center p-6" data-testid="servers-empty-state">
          <div className="max-w-md text-center rounded-lg border border-[var(--rf-line)] bg-[var(--rf-panel)] p-8 space-y-3">
            <h2 className="text-[15px] font-semibold text-[var(--rf-fg)]">
              No servers yet. Add server creds to run any node.
            </h2>
            <p className="text-[12.5px] text-[var(--rf-mut)]">
              Credentials are encrypted in your browser before cloud sync. ReconFlow never runs scanning tools on its own host.
            </p>
            <button
              type="button"
              onClick={() => {
                setEditingServer(null);
                setCredsModalOpen(true);
              }}
              className="mt-1 inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[13px] font-medium hover:brightness-105"
            >
              <Plus className="w-3.5 h-3.5" aria-hidden="true" />
              Add server creds
            </button>
          </div>
        </div>
      ) : (
        <div className="flex-1 min-h-0 flex overflow-hidden">
          {/* Left Master List Column — Cards show ONLY name (+ tiny status dot) and monospace user@host */}
          <aside
            tabIndex={0}
            onKeyDown={handleListKeyDown}
            aria-label="Servers list"
            data-testid="servers-master-list"
            className="w-full lg:w-[290px] shrink-0 border-r border-[var(--rf-line)] bg-[var(--rf-panel)]/50 overflow-y-auto p-3 space-y-1.5 focus:outline-none"
          >
            {servers.map((srv) => {
              const active = selectedServer?.id === srv.id;
              return (
                <button
                  key={srv.id}
                  type="button"
                  data-testid={`server-card-${srv.id}`}
                  aria-selected={active}
                  onClick={() => {
                    setSelectedServerId(srv.id);
                    setMobileDetailOpen(true);
                  }}
                  className={`w-full text-left rounded-md border px-3 py-2.5 transition-colors ${
                    active
                      ? 'border-[var(--rf-accent)] bg-[var(--rf-panel)]'
                      : 'border-[var(--rf-line)] bg-[var(--rf-bg)]/60 hover:border-[var(--rf-mut)]'
                  }`}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className={`w-1.5 h-1.5 rounded-full shrink-0 ${statusDotClass(srv.status)}`}
                      aria-hidden="true"
                    />
                    <span className="text-[13.5px] font-medium text-[var(--rf-fg)] truncate">
                      {srv.name}
                    </span>
                  </div>
                  <div className="mt-1 font-mono text-[11.5px] text-[var(--rf-mut)] truncate">
                    {srv.username}@{srv.host}
                  </div>
                </button>
              );
            })}
          </aside>

          {/* Right Detail Panel (Desktop) */}
          <main className="hidden lg:block flex-1 min-w-0 overflow-y-auto p-6">
            <div className="max-w-4xl rounded-lg border border-[var(--rf-line)] bg-[var(--rf-panel)] p-5">
              {detailContent}
            </div>
          </main>

          {/* Mobile Full-Screen Detail Sheet (< lg) */}
          {mobileDetailOpen && selectedServer && (
            <div
              className="lg:hidden fixed inset-0 z-40 bg-[var(--rf-bg)] flex flex-col overflow-hidden"
              data-testid="server-mobile-detail-sheet"
            >
              <div className="h-12 shrink-0 px-4 border-b border-[var(--rf-line)] bg-[var(--rf-panel)] flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setMobileDetailOpen(false)}
                  className="inline-flex items-center gap-1.5 text-[13px] font-medium text-[var(--rf-fg)]"
                >
                  <ArrowLeft className="w-4 h-4" aria-hidden="true" />
                  Back to servers
                </button>
              </div>
              <div className="flex-1 overflow-y-auto p-4">
                <div className="rounded-lg border border-[var(--rf-line)] bg-[var(--rf-panel)] p-4">
                  {detailContent}
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {wizardServer && (
        <ServerOnboardingWizard
          server={wizardServer}
          onClose={closeOnboardingWizard}
          onEditCreds={(srv) => {
            setEditingServer(srv);
            setCredsModalOpen(true);
          }}
        />
      )}

      {credsModalOpen && (
        <ServerCredsModal
          editingServer={editingServer}
          onClose={() => {
            setCredsModalOpen(false);
            setEditingServer(null);
          }}
        />
      )}
    </div>
  );
}
