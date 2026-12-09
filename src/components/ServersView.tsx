import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  ChevronDown,
  Edit3,
  KeyRound,
  Lock,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Shield,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import {
  loadCachedEnrollResponse,
  loadServerSetupDrafts,
  removeServerSetupDraft,
} from '../client/serverSetupDraft';
import {
  getResumableServerSetup,
  TOTAL_WIZARD_STEPS,
  type ResumableServerSetup,
  type ServerSetupDraft,
  type WizardStep,
} from '../shared/addServerWizardLogic';
import type { AllowlistedTool } from '../../packages/core/agentProtocol';
import { CORE_TOOL_BINARIES } from '../shared/nodes';
import {
  evaluateToolDependencies,
  type AgentDependencySnapshot,
} from '../shared/toolDependencies';
import { cleanToolVersion } from '../shared/toolVersion';
import type { ServerRecord } from '../shared/types';
import { useReconStore } from '../store/useReconStore';
import { AddServerWizard } from './AddServerWizard';
import { LiveInstallTerminal, type LiveTerminalEntry } from './LiveInstallTerminal';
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
  const workspaceId = useReconStore((s) => s.workspaceId);
  const serversHealth = useReconStore((s) => s.serversHealth);
  const workflows = useReconStore((s) => s.workflows);
  const runtimeConfig = useReconStore((s) => s.runtimeConfig);
  const workspaceSigningKey = useReconStore((s) => s.workspaceSigningKey);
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
  const runSignedAgentJob = useReconStore((s) => s.runSignedAgentJob);
  const saveServerInstallLogs = useReconStore((s) => s.saveServerInstallLogs);
  const clearServerInstallLogs = useReconStore((s) => s.clearServerInstallLogs);
  const revokeAgentServer = useReconStore((s) => s.revokeAgentServer);
  const rotateAgentKey = useReconStore((s) => s.rotateAgentKey);
  const openWorkflow = useReconStore((s) => s.openWorkflow);
  const setToast = useReconStore((s) => s.setToast);

  const [addServerWizardOpen, setAddServerWizardOpen] = useState(false);
  const [wizardInitialServer, setWizardInitialServer] = useState<ServerRecord | null>(null);
  const [wizardInitialEnroll, setWizardInitialEnroll] = useState<import('../store/useReconStore').AgentEnrollResponse | null>(null);
  const [wizardInitialStep, setWizardInitialStep] = useState<WizardStep | undefined>(undefined);
  const [wizardInitialDraft, setWizardInitialDraft] = useState<ServerSetupDraft | null>(null);
  const [draftRevision, setDraftRevision] = useState(0);
  const [credsModalOpen, setCredsModalOpen] = useState(false);
  const [editingServer, setEditingServer] = useState<ServerRecord | null>(null);
  const [mobileDetailOpen, setMobileDetailOpen] = useState(false);
  const [busyTool, setBusyTool] = useState<string | null>(null);
  const [toolStartedAtMs, setToolStartedAtMs] = useState<number | null>(null);
  const [toolTerminalByServer, setToolTerminalByServer] = useState<Record<string, LiveTerminalEntry[]>>({});
  const [checkingTools, setCheckingTools] = useState(false);
  const [updatingAgent, setUpdatingAgent] = useState(false);
  const [uninstallModalCmd, setUninstallModalCmd] = useState<string | null>(null);
  const [workflowsDropdownOpen, setWorkflowsDropdownOpen] = useState(false);
  const [toolsDropdownOpen, setToolsDropdownOpen] = useState(false);

  const sshAllowed = Boolean(runtimeConfig?.allowBackendSsh && !runtimeConfig?.publicMode);
  const latestAgentVer = runtimeConfig?.latestAgentVersion ?? '0.1.0';

  const setupDrafts = useMemo(
    () => loadServerSetupDrafts(workspaceId),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [workspaceId, draftRevision, servers],
  );

  const resumableByServerId = useMemo(() => {
    const map: Record<string, ResumableServerSetup> = {};
    for (const srv of servers) {
      const res = getResumableServerSetup(srv, setupDrafts[srv.id] ?? null);
      if (res) map[srv.id] = res;
    }
    return map;
  }, [servers, setupDrafts]);

  const firstResumable = useMemo(() => {
    const list = Object.values(resumableByServerId);
    if (list.length === 0) return null;
    // Prefer a server with an explicit paused draft
    return list.find((r) => r.fromDraft) ?? list[0] ?? null;
  }, [resumableByServerId]);

  const persistTimersRef = useRef<Record<string, ReturnType<typeof setTimeout>>>({});

  useEffect(() => {
    return () => {
      for (const timer of Object.values(persistTimersRef.current)) {
        clearTimeout(timer);
      }
    };
  }, []);

  const openResumeSetup = (srv: ServerRecord, stepOverride?: WizardStep) => {
    const draft = setupDrafts[srv.id] ?? null;
    const resumable = resumableByServerId[srv.id] ?? null;
    const targetStep = stepOverride ?? resumable?.step ?? (srv.agentOnline ? 6 : 4);
    setSelectedServerId(srv.id);
    setWizardInitialServer(srv);
    setWizardInitialEnroll(loadCachedEnrollResponse(srv.id));
    setWizardInitialDraft(draft);
    setWizardInitialStep(targetStep);
    setAddServerWizardOpen(true);
  };

  const appendServerTerminal = (
    srvId: string,
    tool: string,
    stream: LiveTerminalEntry['stream'],
    line: string,
    ts = new Date().toISOString(),
    flushNow = false,
  ) => {
    const entry: LiveTerminalEntry = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      ts,
      tool,
      stream,
      line,
    };
    const srvSaved = servers.find((s) => s.id === srvId)?.installLogs ?? [];
    setToolTerminalByServer((prev) => {
      const existing = prev[srvId] ?? srvSaved;
      const next = [...existing, entry];
      const capped = next.length > 600 ? next.slice(next.length - 600) : next;
      if (persistTimersRef.current[srvId]) {
        clearTimeout(persistTimersRef.current[srvId]);
        delete persistTimersRef.current[srvId];
      }
      if (flushNow) {
        void saveServerInstallLogs(srvId, capped);
      } else {
        persistTimersRef.current[srvId] = setTimeout(() => {
          delete persistTimersRef.current[srvId];
          void saveServerInstallLogs(srvId, capped);
        }, 650);
      }
      return {
        ...prev,
        [srvId]: capped,
      };
    });
  };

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

  const statusDotClass = (srv: ServerRecord) => {
    if (srv.agentRevokedAt) return 'bg-[var(--rf-bad)]';
    if (srv.status === 'online') return 'bg-[var(--rf-ok)]';
    if (srv.status === 'offline') return 'bg-[var(--rf-bad)]';
    return 'bg-[var(--rf-warn)]';
  };

  const statusLabel = (srv: ServerRecord) => {
    if (srv.agentRevokedAt) return { text: 'revoked', cls: 'text-[var(--rf-bad)] border-[var(--rf-bad)]/50 bg-[var(--rf-bad)]/10' };
    if (srv.status === 'online') return { text: 'online', cls: 'text-[var(--rf-ok)] border-[var(--rf-ok)]/50 bg-[var(--rf-ok)]/10' };
    if (srv.status === 'onboarding') {
      return {
        text: srv.connectionType === 'agent' ? 'waiting for agent' : 'onboarding',
        cls: 'text-[var(--rf-warn)] border-[var(--rf-warn)]/50 bg-[var(--rf-warn)]/10',
      };
    }
    if (srv.status === 'offline') return { text: 'offline', cls: 'text-[var(--rf-bad)] border-[var(--rf-bad)]/50 bg-[var(--rf-bad)]/10' };
    return { text: 'needs setup', cls: 'text-[var(--rf-warn)] border-[var(--rf-warn)]/50 bg-[var(--rf-warn)]/10' };
  };

  const formatServerSubtitle = (srv: ServerRecord) => {
    if (srv.connectionType === 'agent') {
      return `agent@${srv.agentHostname || (srv.host !== 'pending-enrollment' ? srv.host : 'pending')}`;
    }
    return `${srv.username}@${srv.host}`;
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

  const isAgent = selectedServer?.connectionType === 'agent';
  const selectedResumable = selectedServer ? resumableByServerId[selectedServer.id] ?? null : null;
  const selectedTerminalEntries = selectedServer
    ? toolTerminalByServer[selectedServer.id] ?? selectedServer.installLogs ?? []
    : [];
  const installedToolCount = selectedServer
    ? CORE_TOOL_BINARIES.filter((bin) => Boolean(selectedServer.tools[bin]?.installed)).length
    : 0;
  const totalToolCount = CORE_TOOL_BINARIES.length;
  const agentUpdateAvailable = Boolean(
    isAgent && selectedServer?.agentVersion && selectedServer.agentVersion !== latestAgentVer,
  );

  const detailContent = selectedServer ? (
    <div className="space-y-5" data-testid="server-detail-panel">
      {/* Detail Header */}
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[var(--rf-line)] pb-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2.5 flex-wrap">
            <h2 className="font-mono text-[16px] font-semibold text-[var(--rf-fg)]">{selectedServer.name}</h2>
            <span
              className={`px-2 py-0.5 rounded-full border font-mono text-[11px] ${statusLabel(selectedServer).cls}`}
            >
              {statusLabel(selectedServer).text}
            </span>
            <span className="px-2 py-0.5 rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] font-mono text-[10.5px] text-[var(--rf-mut)]">
              {isAgent ? `agent · ${selectedServer.agentMode ?? 'recon-only'}` : 'ssh (self-host)'}
            </span>
            {agentUpdateAvailable && (
              <span className="px-2 py-0.5 rounded border border-[var(--rf-warn)]/50 bg-[var(--rf-warn)]/10 font-mono text-[10.5px] text-[var(--rf-warn)]">
                Update available (v{latestAgentVer})
              </span>
            )}
          </div>
          <div className="mt-1 font-mono text-[12px] text-[var(--rf-mut)]">
            {isAgent
              ? `${formatServerSubtitle(selectedServer)}${selectedServer.agentVersion ? ` · v${selectedServer.agentVersion}` : ''}`
              : `${selectedServer.username}@${selectedServer.host}:${selectedServer.port}${selectedServer.jumpHost ? ` via ${selectedServer.jumpHost}` : ''}`}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {isAgent ? (
            <>
              {selectedResumable ? (
                <button
                  type="button"
                  data-testid="continue-server-setup-btn"
                  onClick={() => openResumeSetup(selectedServer)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[12.5px] font-medium hover:brightness-105 whitespace-nowrap"
                >
                  <Play className="w-3.5 h-3.5" aria-hidden="true" />
                  Continue setup (Step {selectedResumable.step}/{TOTAL_WIZARD_STEPS})
                </button>
              ) : (
                selectedServer.agentMode === 'allow-installs' &&
                !selectedServer.agentRevokedAt && (
                  <button
                    type="button"
                    data-testid="open-tool-installer-btn"
                    onClick={() => openResumeSetup(selectedServer, 6)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[12.5px] text-[var(--rf-fg)] hover:border-[var(--rf-accent)] whitespace-nowrap"
                  >
                    <Wrench className="w-3.5 h-3.5" aria-hidden="true" />
                    Install tools
                  </button>
                )
              )}
              <button
                type="button"
                disabled={checkingTools}
                onClick={async () => {
                  setCheckingTools(true);
                  try {
                    const res = await runSignedAgentJob(selectedServer.id, { type: 'system_info', timeoutSec: 30 });
                    if (res.ok) {
                      setToast({ kind: 'ok', message: `Agent verified (${res.latencyMs ?? 0}ms) & tool cache refreshed.` });
                    } else {
                      setToast({ kind: 'err', message: res.error || 'Agent probe failed' });
                    }
                  } catch (err) {
                    setToast({ kind: 'err', message: err instanceof Error ? err.message : 'Agent check failed' });
                  } finally {
                    setCheckingTools(false);
                  }
                }}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-[12.5px] font-medium whitespace-nowrap disabled:opacity-50 ${
                  selectedResumable
                    ? 'border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[var(--rf-fg)] hover:border-[var(--rf-accent)]'
                    : 'bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] hover:brightness-105'
                }`}
              >
                <RefreshCw className={`w-3.5 h-3.5 ${checkingTools ? 'animate-spin' : ''}`} aria-hidden="true" />
                Re-run checks
              </button>
              <button
                type="button"
                disabled={updatingAgent}
                onClick={async () => {
                  setUpdatingAgent(true);
                  try {
                    const res = await runSignedAgentJob(selectedServer.id, {
                      type: 'agent_update',
                      targetVersion: `v${latestAgentVer}`,
                      timeoutSec: 120,
                    });
                    if (res.ok) {
                      setToast({ kind: 'ok', message: `Requested agent update to v${latestAgentVer}.` });
                    } else {
                      setToast({ kind: 'err', message: res.error || 'Agent update failed' });
                    }
                  } catch (err) {
                    setToast({ kind: 'err', message: err instanceof Error ? err.message : 'Agent update failed' });
                  } finally {
                    setUpdatingAgent(false);
                  }
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[12.5px] text-[var(--rf-fg)] hover:border-[var(--rf-accent)] whitespace-nowrap disabled:opacity-50"
              >
                Update agent
              </button>
              <button
                type="button"
                onClick={async () => {
                  try {
                    const rotated = await rotateAgentKey(selectedServer.id);
                    setWizardInitialServer(rotated.server);
                    setWizardInitialEnroll(rotated);
                    setAddServerWizardOpen(true);
                  } catch (err) {
                    setToast({ kind: 'err', message: err instanceof Error ? err.message : 'Key rotation failed' });
                  }
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[12.5px] text-[var(--rf-fg)] hover:border-[var(--rf-accent)] whitespace-nowrap"
              >
                <KeyRound className="w-3.5 h-3.5" aria-hidden="true" />
                Rotate key
              </button>
              {!selectedServer.agentRevokedAt && (
                <button
                  type="button"
                  onClick={() => void revokeAgentServer(selectedServer.id)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[var(--rf-warn)]/60 text-[12.5px] text-[var(--rf-warn)] hover:bg-[var(--rf-warn)]/10 whitespace-nowrap"
                >
                  Revoke
                </button>
              )}
            </>
          ) : (
            <>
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
            </>
          )}
          <button
            type="button"
            onClick={async () => {
              const wasAgent = selectedServer.connectionType === 'agent';
              const removedId = selectedServer.id;
              await deleteServer(removedId);
              removeServerSetupDraft(workspaceId, removedId);
              setDraftRevision((r) => r + 1);
              setMobileDetailOpen(false);
              if (wasAgent) {
                setUninstallModalCmd('sudo reconflow-agent uninstall || reconflow-agent uninstall');
              }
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
          <div className="text-[10px] uppercase text-[var(--rf-mut)]">
            {isAgent ? 'Agent Mode / User' : 'Tags'}
          </div>
          <div className="mt-1 text-[var(--rf-fg)] truncate">
            {isAgent
              ? selectedServer.agentMode ?? 'recon-only'
              : selectedServer.tags.length > 0
                ? selectedServer.tags.join(', ')
                : 'none'}
          </div>
          <div className="text-[var(--rf-mut)]">
            {isAgent ? `user: ${selectedServer.agentRunAsUser ?? 'reconflow-agent'}` : `PM: ${selectedServer.packageManager ?? '—'}`}
          </div>
        </div>
      </div>

      {/* Cryptographic Trust & Credential Summary */}
      {isAgent ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-[12px]">
          <div className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] p-3 space-y-1">
            <div className="font-mono text-[10.5px] uppercase text-[var(--rf-mut)] flex items-center gap-1.5">
              <KeyRound className="w-3.5 h-3.5" aria-hidden="true" />
              Agent Ed25519 Identity
            </div>
            <div className="font-mono text-[var(--rf-fg)] truncate">
              {selectedServer.agentKeyFingerprint ?? 'Pending one-time enrollment'}
            </div>
            <div className="text-[var(--rf-mut)]">
              Outbound WSS challenge-response · zero SSH keys stored.
            </div>
          </div>
          <div className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] p-3 space-y-1">
            <div className="font-mono text-[10.5px] uppercase text-[var(--rf-mut)] flex items-center gap-1.5">
              <Shield className="w-3.5 h-3.5" aria-hidden="true" />
              Workspace Signing Trust (ECDSA P-256)
            </div>
            <div className="font-mono text-[var(--rf-fg)] truncate">
              {workspaceSigningKey?.fingerprint ?? 'Browser signing key active'}
            </div>
            <div className="text-[var(--rf-mut)]">
              Every job is signed in your browser and verified by the agent before execution.
            </div>
          </div>
        </div>
      ) : (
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
      )}

      {/* Guided Setup Status Summary Card (SSH mode) */}
      {!isAgent && (activeOnboarding || activeConnectionReport) && (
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

      {/* Workflows Using This Server (Collapsible Dropdown) */}
      <div className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] overflow-hidden">
        <button
          type="button"
          aria-expanded={workflowsDropdownOpen}
          data-testid="server-workflows-dropdown-btn"
          onClick={() => setWorkflowsDropdownOpen((open) => !open)}
          className="w-full px-3.5 py-2.5 flex items-center justify-between gap-3 text-left hover:bg-[var(--rf-panel)]/60 transition-colors focus-visible:outline-2 focus-visible:outline-[var(--rf-accent)]"
        >
          <span className="font-mono text-[11px] uppercase tracking-wider text-[var(--rf-mut)]">
            Workflows using this server{' '}
            <span className={workflowsUsingSelected.length > 0 ? 'text-[var(--rf-fg)]' : 'text-[var(--rf-mut)]'}>
              ({workflowsUsingSelected.length})
            </span>
          </span>
          <ChevronDown
            className={`w-4 h-4 text-[var(--rf-mut)] shrink-0 transition-transform duration-150 ${
              workflowsDropdownOpen ? 'rotate-0' : '-rotate-90'
            }`}
            aria-hidden="true"
          />
        </button>
        {workflowsDropdownOpen && (
          <div
            data-testid="server-workflows-dropdown-body"
            className="px-3.5 pb-3.5 pt-2.5 border-t border-[var(--rf-line)]/70"
          >
            {workflowsUsingSelected.length === 0 ? (
              <div className="text-[12px] text-[var(--rf-mut)]">No workflow nodes bound to this server yet.</div>
            ) : (
              <div className="flex flex-wrap gap-2">
                {workflowsUsingSelected.map((wf) => (
                  <button
                    key={wf.id}
                    type="button"
                    onClick={() => void openWorkflow(wf.id, 'graph')}
                    className="px-2.5 py-1 rounded-md border border-[var(--rf-line)] bg-[var(--rf-panel)] font-mono text-[12px] text-[var(--rf-fg)] hover:border-[var(--rf-accent)]"
                  >
                    {wf.name}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Installed Tools & Cached Versions (Collapsible Dropdown) */}
      <div className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] overflow-hidden">
        <button
          type="button"
          aria-expanded={toolsDropdownOpen}
          data-testid="server-tools-dropdown-btn"
          onClick={() => setToolsDropdownOpen((open) => !open)}
          className="w-full px-3.5 py-2.5 flex items-center justify-between gap-3 text-left hover:bg-[var(--rf-panel)]/60 transition-colors focus-visible:outline-2 focus-visible:outline-[var(--rf-accent)]"
        >
          <span className="font-mono text-[11px] uppercase tracking-wider text-[var(--rf-mut)] flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <span>Installed tools &amp; cached versions</span>
            <span
              className={`normal-case tracking-normal tabular-nums ${
                installedToolCount > 0 ? 'text-[var(--rf-ok)]' : 'text-[var(--rf-mut)]'
              }`}
            >
              ({installedToolCount}/{totalToolCount}) tools installed
            </span>
          </span>
          <div className="flex items-center gap-2 shrink-0">
            {busyTool && (
              <span className="font-mono text-[10.5px] text-[var(--rf-accent)]">
                installing {busyTool}...
              </span>
            )}
            <ChevronDown
              className={`w-4 h-4 text-[var(--rf-mut)] transition-transform duration-150 ${
                toolsDropdownOpen ? 'rotate-0' : '-rotate-90'
              }`}
              aria-hidden="true"
            />
          </div>
        </button>

        {toolsDropdownOpen && (
          <div
            data-testid="server-tools-dropdown-body"
            className="px-3.5 pb-3.5 pt-3 border-t border-[var(--rf-line)]/70"
          >
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
              {CORE_TOOL_BINARIES.map((bin) => {
                const info = selectedServer.tools[bin];
                const installed = Boolean(info?.installed);
                const canAgentInstall = !isAgent || selectedServer.agentMode === 'allow-installs';
                return (
                  <div
                    key={bin}
                    className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-panel)] px-3 py-2 flex items-center justify-between gap-2"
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
                        {installed ? cleanToolVersion(info?.version) ?? 'installed' : 'not installed'}
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={busyTool === bin || !canAgentInstall}
                      title={!canAgentInstall ? 'Agent is in recon-only mode' : undefined}
                      onClick={async () => {
                        const srvId = selectedServer.id;
                        setBusyTool(bin);
                        setToolStartedAtMs(Date.now());
                        try {
                          if (isAgent) {
                            const allowTool = bin as AllowlistedTool;
                            appendServerTerminal(srvId, bin, 'system', `Running pre-install dependency check for ${bin}...`);
                            try {
                              const probeRes = await runSignedAgentJob(srvId, {
                                type: 'system_info',
                                timeoutSec: 30,
                              });
                              const deps = (probeRes.result?.data?.dependencies ?? null) as AgentDependencySnapshot | null;
                              const depReport = evaluateToolDependencies(allowTool, deps);
                              for (const line of depReport.summaryLines) {
                                const streamKind: LiveTerminalEntry['stream'] = line.includes('[FAIL]')
                                  ? 'err'
                                  : line.includes('[WARN]')
                                    ? 'stderr'
                                    : line.includes('passed')
                                      ? 'ok'
                                      : 'system';
                                appendServerTerminal(srvId, bin, streamKind, line);
                              }
                              if (!depReport.ready) {
                                const errText = depReport.blockers.join(' ');
                                appendServerTerminal(srvId, bin, 'err', `ERROR: ${errText}`);
                                setToast({ kind: 'err', message: errText });
                                return;
                              }
                            } catch (probeErr) {
                              appendServerTerminal(
                                srvId,
                                bin,
                                'stderr',
                                `Dependency pre-check warning: ${probeErr instanceof Error ? probeErr.message : 'probe failed'} — continuing to agent-side check...`,
                              );
                            }

                            appendServerTerminal(srvId, bin, 'system', `Signing & dispatching ${installed ? 'tool_update' : 'tool_install'} for ${bin}...`);
                            const res = await runSignedAgentJob(srvId, {
                              type: installed ? 'tool_update' : 'tool_install',
                              tool: allowTool,
                              timeoutSec: 540,
                              onStart: (evt) => {
                                appendServerTerminal(
                                  srvId,
                                  bin,
                                  evt.agentOnline ? 'system' : 'stderr',
                                  evt.agentOnline
                                    ? `Job ${evt.jobId} dispatched to agent...`
                                    : `Job ${evt.jobId} queued — agent appears offline, waiting for reconnect...`,
                                  evt.ts,
                                );
                              },
                              onAck: (evt) => {
                                appendServerTerminal(srvId, bin, 'system', `Agent acknowledged job ${evt.jobId} — streaming output...`, evt.ts);
                              },
                              onLog: (evt) => {
                                appendServerTerminal(srvId, bin, evt.stream, evt.line, evt.ts);
                              },
                            });
                            if (res.ok) {
                              const secs = res.latencyMs ? `${(res.latencyMs / 1000).toFixed(1)}s` : 'done';
                              appendServerTerminal(srvId, bin, 'ok', `Installed / updated ${bin} cleanly (${secs}).`, new Date().toISOString(), true);
                              setToast({ kind: 'ok', message: `Installed / updated ${bin} via signed agent job.` });
                            } else {
                              const errText = res.error || `Failed to install ${bin}`;
                              appendServerTerminal(srvId, bin, 'err', `ERROR: ${errText}`, new Date().toISOString(), true);
                              setToast({ kind: 'err', message: errText });
                            }
                          } else {
                            await updateServerTool(srvId, bin);
                          }
                        } catch (err) {
                          const errText = err instanceof Error ? err.message : `Failed to install ${bin}`;
                          if (isAgent) appendServerTerminal(srvId, bin, 'err', `ERROR: ${errText}`, new Date().toISOString(), true);
                          setToast({ kind: 'err', message: errText });
                        } finally {
                          setBusyTool(null);
                          setToolStartedAtMs(null);
                        }
                      }}
                      className="px-2 py-1 rounded border border-[var(--rf-line)] text-[11px] text-[var(--rf-mut)] hover:text-[var(--rf-fg)] hover:border-[var(--rf-accent)] shrink-0 disabled:opacity-40"
                    >
                      {busyTool === bin ? '...' : installed ? 'Update' : 'Install'}
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Saved / Live Tool Install Terminal — always at the bottom of the server card */}
      {isAgent && (selectedTerminalEntries.length > 0 || Boolean(busyTool)) && (
        <div className="pt-1">
          <LiveInstallTerminal
            entries={selectedTerminalEntries}
            activeTool={busyTool}
            isRunning={Boolean(busyTool)}
            startedAtMs={toolStartedAtMs}
            onClear={() => {
              setToolTerminalByServer((prev) => ({
                ...prev,
                [selectedServer.id]: [],
              }));
              void clearServerInstallLogs(selectedServer.id);
            }}
            testId="server-tool-live-terminal"
          />
        </div>
      )}
    </div>
  ) : null;

  return (
    <div className="flex-1 min-h-0 flex flex-col overflow-hidden bg-[var(--rf-bg)]" data-testid="servers-view">
      {/* Top Bar Header */}
      <div className="shrink-0 px-6 py-4 border-b border-[var(--rf-line)] bg-[var(--rf-panel)] flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-[18px] font-semibold text-[var(--rf-fg)]">Servers</h1>
          <p className="mt-0.5 text-[12.5px] text-[var(--rf-mut)]">
            Bring Your Own Server (BYOS). Connect servers you own via the outbound ReconFlow agent — zero inbound ports or stored SSH keys.
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          {sshAllowed && (
            <button
              type="button"
              onClick={() => {
                setEditingServer(null);
                setCredsModalOpen(true);
              }}
              data-testid="connect-via-ssh-btn"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[12.5px] text-[var(--rf-mut)] hover:text-[var(--rf-fg)] hover:border-[var(--rf-accent)] whitespace-nowrap"
            >
              Connect via SSH (self-host)
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setWizardInitialServer(null);
              setWizardInitialEnroll(null);
              setWizardInitialStep(undefined);
              setWizardInitialDraft(null);
              setAddServerWizardOpen(true);
            }}
            data-testid="add-server-btn"
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[13px] font-medium hover:brightness-105 whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" aria-hidden="true" />
            Add server
          </button>
        </div>
      </div>

      {/* Paused / Unfinished Setup Resume Bar */}
      {firstResumable && !addServerWizardOpen && (
        <div
          data-testid="continue-setup-banner"
          className="shrink-0 px-6 py-2.5 border-b border-[var(--rf-warn)]/35 bg-[var(--rf-warn)]/[0.08] flex flex-wrap items-center justify-between gap-3"
        >
          <div className="flex items-center gap-2.5 min-w-0 text-[12.5px]">
            <span className="w-2 h-2 rounded-full bg-[var(--rf-warn)] shrink-0" aria-hidden="true" />
            <span className="font-medium text-[var(--rf-fg)] truncate">
              Setup incomplete for <code className="font-mono">{firstResumable.serverName}</code>
            </span>
            <span className="font-mono text-[11.5px] text-[var(--rf-mut)] truncate hidden sm:inline">
              · Step {firstResumable.step}/{TOTAL_WIZARD_STEPS} ({firstResumable.stepTitle}) — {firstResumable.reason}
            </span>
          </div>
          <button
            type="button"
            data-testid="continue-setup-banner-btn"
            onClick={() => {
              const targetSrv = servers.find((s) => s.id === firstResumable.serverId);
              if (targetSrv) openResumeSetup(targetSrv);
            }}
            className="inline-flex items-center gap-1.5 px-3 py-1 rounded-md bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[12px] font-medium hover:brightness-105 whitespace-nowrap shrink-0"
          >
            <Play className="w-3 h-3" aria-hidden="true" />
            Continue setup
          </button>
        </div>
      )}

      {/* Empty State vs Master-Detail Split */}
      {servers.length === 0 ? (
        <div className="flex-1 flex items-center justify-center p-6" data-testid="servers-empty-state">
          <div className="max-w-md text-center rounded-lg border border-[var(--rf-line)] bg-[var(--rf-panel)] p-8 space-y-3">
            <h2 className="text-[15px] font-semibold text-[var(--rf-fg)]">
              No servers yet. Add a server to run any node.
            </h2>
            <p className="text-[12.5px] text-[var(--rf-mut)]">
              Install the lightweight outbound agent on your Linux host (or Windows WSL2). ReconFlow never runs scanning tools on its own host and never needs your SSH keys.
            </p>
            <div className="pt-1 flex items-center justify-center gap-2 flex-wrap">
              <button
                type="button"
                onClick={() => {
                  setWizardInitialServer(null);
                  setWizardInitialEnroll(null);
                  setAddServerWizardOpen(true);
                }}
                data-testid="empty-add-server-btn"
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[13px] font-medium hover:brightness-105"
              >
                <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                Add server
              </button>
              {sshAllowed && (
                <button
                  type="button"
                  onClick={() => {
                    setEditingServer(null);
                    setCredsModalOpen(true);
                  }}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md border border-[var(--rf-line)] text-[12.5px] text-[var(--rf-mut)] hover:text-[var(--rf-fg)]"
                >
                  Connect via SSH (self-host)
                </button>
              )}
            </div>
          </div>
        </div>
      ) : (
        <div className="flex-1 min-h-0 flex overflow-hidden">
          {/* Left Master List Column — Cards show ONLY name (+ tiny status dot) and monospace agent@hostname or user@host */}
          <aside
            tabIndex={0}
            onKeyDown={handleListKeyDown}
            aria-label="Servers list"
            data-testid="servers-master-list"
            className="w-full lg:w-[290px] shrink-0 border-r border-[var(--rf-line)] bg-[var(--rf-panel)]/50 overflow-y-auto p-3 space-y-1.5 focus:outline-none"
          >
            {servers.map((srv) => {
              const active = selectedServer?.id === srv.id;
              const resumable = resumableByServerId[srv.id] ?? null;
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
                      className={`w-1.5 h-1.5 rounded-full shrink-0 ${statusDotClass(srv)}`}
                      aria-hidden="true"
                    />
                    <span className="text-[13.5px] font-medium text-[var(--rf-fg)] truncate">
                      {srv.name}
                    </span>
                  </div>
                  <div className="mt-1 font-mono text-[11.5px] text-[var(--rf-mut)] truncate">
                    {formatServerSubtitle(srv)}
                  </div>
                  {resumable && (
                    <div className="mt-1 font-mono text-[10.5px] text-[var(--rf-warn)] truncate">
                      Setup paused · Step {resumable.step}/{TOTAL_WIZARD_STEPS}
                    </div>
                  )}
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

      {addServerWizardOpen && (
        <AddServerWizard
          initialServer={wizardInitialServer}
          initialEnroll={wizardInitialEnroll}
          initialStep={wizardInitialStep}
          initialDraft={wizardInitialDraft}
          onClose={() => {
            setAddServerWizardOpen(false);
            setWizardInitialServer(null);
            setWizardInitialEnroll(null);
            setWizardInitialStep(undefined);
            setWizardInitialDraft(null);
            setDraftRevision((r) => r + 1);
          }}
        />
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

      {uninstallModalCmd && (
        <div
          className="fixed inset-0 z-[65] bg-black/65 flex items-center justify-center p-4"
          onClick={() => setUninstallModalCmd(null)}
          role="dialog"
          aria-modal="true"
          aria-label="Uninstall agent from server"
        >
          <div
            className="w-full max-w-lg rounded-lg border border-[var(--rf-line)] bg-[var(--rf-panel)] p-5 space-y-3 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-[14px] font-semibold text-[var(--rf-fg)]">Server removed from ReconFlow</h3>
            <p className="text-[12px] text-[var(--rf-mut)]">
              The agent&apos;s tunnel was dropped and its key revoked. To also remove the agent service and config from the server itself, run:
            </p>
            <pre className="rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] p-2.5 font-mono text-[11.5px] text-[var(--rf-fg)] select-all">
              {uninstallModalCmd}
            </pre>
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setUninstallModalCmd(null)}
                className="px-3.5 py-1.5 rounded-md bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[12.5px] font-medium"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
