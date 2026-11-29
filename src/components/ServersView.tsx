import { useState } from 'react';
import { RefreshCw, Shield, Trash2, KeyRound, CheckCircle2, Wrench } from 'lucide-react';
import { CORE_TOOL_BINARIES } from '../shared/nodes';
import { useReconStore } from '../store/useReconStore';

export function ServersView() {
  const servers = useReconStore((s) => s.servers);
  const selectedServerId = useReconStore((s) => s.selectedServerId);
  const transportMode = useReconStore((s) => s.transportMode);
  const setSelectedServerId = useReconStore((s) => s.setSelectedServerId);
  const addServer = useReconStore((s) => s.addServer);
  const replaceServerSecret = useReconStore((s) => s.replaceServerSecret);
  const deleteServer = useReconStore((s) => s.deleteServer);
  const startOnboarding = useReconStore((s) => s.startOnboarding);
  const checkServerTools = useReconStore((s) => s.checkServerTools);
  const updateServerTool = useReconStore((s) => s.updateServerTool);
  const setToast = useReconStore((s) => s.setToast);

  // Add server form state
  const [name, setName] = useState('');
  const [host, setHost] = useState('');
  const [port, setPort] = useState('22');
  const [username, setUsername] = useState('reconflow');
  const [authType, setAuthType] = useState<'private_key' | 'password'>('private_key');
  const [secret, setSecret] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const [jumpHost, setJumpHost] = useState('');
  const [tags, setTags] = useState('');
  const [providerConfigYaml, setProviderConfigYaml] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Replace secret inline form
  const [rotatingId, setRotatingId] = useState<string | null>(null);
  const [newSecret, setNewSecret] = useState('');
  const [newPassphrase, setNewPassphrase] = useState('');
  const [busyTool, setBusyTool] = useState<string | null>(null);

  const selectedServer = servers.find((s) => s.id === selectedServerId) ?? servers[0] ?? null;

  const handleAddServer = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      const created = await addServer({
        name: name.trim(),
        host: host.trim(),
        port: Number(port) || 22,
        username: username.trim(),
        authType,
        secret,
        passphrase,
        jumpHost: jumpHost.trim() || null,
        tags: tags.split(',').map((t) => t.trim()).filter(Boolean),
        maxConcurrency: 3,
        providerConfigYaml,
      });
      setName('');
      setHost('');
      setPort('22');
      setSecret('');
      setPassphrase('');
      setJumpHost('');
      setTags('');
      setProviderConfigYaml('');
      await startOnboarding(created.id, 0);
    } catch (err) {
      setToast({ kind: 'err', message: err instanceof Error ? err.message : 'Failed to add server' });
    } finally {
      setSubmitting(false);
    }
  };

  const handleRotateSecret = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedServer || !newSecret.trim()) return;
    try {
      await replaceServerSecret(selectedServer.id, {
        authType: selectedServer.authType,
        secret: newSecret,
        passphrase: newPassphrase,
      });
      setNewSecret('');
      setNewPassphrase('');
      setRotatingId(null);
    } catch (err) {
      setToast({ kind: 'err', message: err instanceof Error ? err.message : 'Failed to rotate secret' });
    }
  };

  const statusMeta = (status: string) => {
    switch (status) {
      case 'online':
        return { label: 'online', cls: 'text-[var(--rf-ok)]' };
      case 'onboarding':
        return { label: 'onboarding', cls: 'text-[var(--rf-warn)]' };
      case 'offline':
        return { label: 'offline', cls: 'text-[var(--rf-bad)]' };
      default:
        return { label: 'needs onboarding', cls: 'text-[var(--rf-warn)]' };
    }
  };

  return (
    <div className="flex-1 min-h-0 overflow-y-auto p-6">
      <div className="max-w-6xl mx-auto space-y-6">
        <div className="flex flex-wrap items-baseline justify-between gap-4 border-b border-[var(--rf-line)] pb-4">
          <div>
            <h1 className="text-[18px] font-semibold text-[var(--rf-fg)]">Execution servers (BYOS)</h1>
            <p className="mt-1 text-[13px] text-[var(--rf-mut)]">
              ReconFlow never runs scanners on this host. Every tool executes over SSH on your servers; secrets are encrypted at rest with AES-256-GCM and write-only after save.
            </p>
          </div>
          <span className="font-mono text-[12px] text-[var(--rf-mut)]">
            Active transport: <strong className="text-[var(--rf-fg)]">{transportMode.toUpperCase()}</strong>
          </span>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-[360px_minmax(0,1fr)] gap-6 items-start">
          {/* Left column: Server list + Add form */}
          <div className="space-y-6">
            <div className="space-y-2">
              <div className="font-mono text-[11px] uppercase tracking-wider text-[var(--rf-mut)]">
                Connected servers ({servers.length})
              </div>
              {servers.length === 0 ? (
                <div className="rounded-lg border border-[var(--rf-line)] bg-[var(--rf-panel)] p-4 text-[13px] text-[var(--rf-mut)]">
                  No servers configured yet. Add your first Linux VPS below to run recon nodes.
                </div>
              ) : (
                servers.map((srv) => {
                  const st = statusMeta(srv.status);
                  const active = selectedServer?.id === srv.id;
                  const installedCount = Object.values(srv.tools).filter((t) => t.installed).length;
                  return (
                    <button
                      key={srv.id}
                      type="button"
                      onClick={() => setSelectedServerId(srv.id)}
                      className={`w-full text-left rounded-lg border p-3 transition-colors ${
                        active
                          ? 'border-[var(--rf-accent)] bg-[var(--rf-panel)]'
                          : 'border-[var(--rf-line)] bg-[var(--rf-panel)]/70 hover:border-[var(--rf-mut)]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-[13.5px] font-semibold text-[var(--rf-fg)] truncate">
                          {srv.name}
                        </span>
                        <span className={`font-mono text-[11.5px] shrink-0 ${st.cls}`}>{st.label}</span>
                      </div>
                      <div className="mt-1 font-mono text-[11.5px] text-[var(--rf-mut)]">
                        {srv.username}@{srv.host}:{srv.port}
                      </div>
                      <div className="mt-1.5 flex items-center gap-2 text-[11.5px] text-[var(--rf-mut)] font-mono">
                        <span>{installedCount}/{CORE_TOOL_BINARIES.length} tools</span>
                        <span aria-hidden="true">·</span>
                        <span>{srv.latencyMs ? `${srv.latencyMs}ms` : 'unverified'}</span>
                        {srv.tags.length > 0 && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="truncate">{srv.tags.join(', ')}</span>
                          </>
                        )}
                      </div>
                    </button>
                  );
                })
              )}
            </div>

            {/* Add Server Form */}
            <form
              onSubmit={(e) => void handleAddServer(e)}
              className="rounded-lg border border-[var(--rf-line)] bg-[var(--rf-panel)] p-4 space-y-3"
              autoComplete="off"
            >
              <h2 className="text-[14px] font-semibold text-[var(--rf-fg)]">Add server credential</h2>
              <label className="block text-[12px] text-[var(--rf-mut)]">
                Server name
                <input
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="recon-vps-03"
                  className="mt-1 block w-full rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-2.5 py-1.5 font-mono text-[12.5px] text-[var(--rf-fg)]"
                />
              </label>
              <div className="grid grid-cols-[1fr_84px] gap-2.5">
                <label className="block text-[12px] text-[var(--rf-mut)]">
                  Host or IP
                  <input
                    required
                    value={host}
                    onChange={(e) => setHost(e.target.value)}
                    placeholder="198.51.100.24"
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
                <textarea
                  required
                  rows={3}
                  value={secret}
                  onChange={(e) => setSecret(e.target.value)}
                  placeholder={authType === 'private_key' ? '-----BEGIN OPENSSH PRIVATE KEY-----' : 'Enter password (write-only)'}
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
                Provider API keys YAML (subfinder/amass, encrypted at rest, optional)
                <textarea
                  rows={2}
                  value={providerConfigYaml}
                  onChange={(e) => setProviderConfigYaml(e.target.value)}
                  placeholder={'virustotal: [key]\nshodan: [key]'}
                  className="mt-1 block w-full rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-2.5 py-1.5 font-mono text-[11.5px] text-[var(--rf-fg)]"
                />
              </label>
              <button
                type="submit"
                disabled={submitting}
                className="w-full py-2 px-3 rounded-md bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[13px] font-medium hover:brightness-105 disabled:opacity-50"
              >
                {submitting ? 'Encrypting & adding...' : 'Add server & start onboarding'}
              </button>
            </form>
          </div>

          {/* Right column: Selected Server Detail */}
          <div className="rounded-lg border border-[var(--rf-line)] bg-[var(--rf-panel)] p-5 space-y-5">
            {!selectedServer ? (
              <div className="py-12 text-center text-[13px] text-[var(--rf-mut)]">
                Select a server from the list to inspect its health, tool versions, and credentials.
              </div>
            ) : (
              <>
                <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[var(--rf-line)] pb-4">
                  <div>
                    <div className="flex items-center gap-2.5">
                      <h2 className="font-mono text-[16px] font-semibold text-[var(--rf-fg)]">
                        {selectedServer.name}
                      </h2>
                      <span className={`font-mono text-[12px] ${statusMeta(selectedServer.status).cls}`}>
                        {statusMeta(selectedServer.status).label}
                      </span>
                    </div>
                    <div className="mt-1 font-mono text-[12px] text-[var(--rf-mut)]">
                      {selectedServer.username}@{selectedServer.host}:{selectedServer.port}
                      {selectedServer.jumpHost ? ` via ${selectedServer.jumpHost}` : ''}
                    </div>
                    <div className="mt-1.5 text-[12px] text-[var(--rf-mut)] font-mono flex flex-wrap gap-x-3 gap-y-1">
                      <span>OS: {selectedServer.osInfo ?? 'not detected'}</span>
                      <span>·</span>
                      <span>Arch: {selectedServer.arch ?? '—'}</span>
                      <span>·</span>
                      <span>PM: {selectedServer.packageManager ?? '—'}</span>
                      <span>·</span>
                      <span>Last seen: {selectedServer.lastSeenAt ? new Date(selectedServer.lastSeenAt).toLocaleTimeString() : 'never'}</span>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void startOnboarding(selectedServer.id, 0)}
                      className="px-3 py-1.5 rounded-md bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[12.5px] font-medium whitespace-nowrap"
                    >
                      {selectedServer.onboarded ? 'Re-run onboarding' : 'Run onboarding'}
                    </button>
                    <button
                      type="button"
                      onClick={() => void checkServerTools(selectedServer.id)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[12.5px] text-[var(--rf-fg)] hover:border-[var(--rf-accent)] whitespace-nowrap"
                    >
                      <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                      Check tools
                    </button>
                    <button
                      type="button"
                      onClick={() => void deleteServer(selectedServer.id)}
                      aria-label={`Remove ${selectedServer.name}`}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-[var(--rf-line)] text-[12.5px] text-[var(--rf-mut)] hover:text-[var(--rf-bad)] hover:border-[var(--rf-bad)]/60"
                    >
                      <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                      Remove
                    </button>
                  </div>
                </div>

                {/* Cryptographic Trust & Credential Summary */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-[12px]">
                  <div className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] p-3 space-y-1">
                    <div className="flex items-center justify-between">
                      <span className="font-mono text-[11px] uppercase text-[var(--rf-mut)] flex items-center gap-1.5">
                        <KeyRound className="w-3.5 h-3.5" aria-hidden="true" />
                        Credential (write-only)
                      </span>
                      <button
                        type="button"
                        onClick={() => setRotatingId(rotatingId === selectedServer.id ? null : selectedServer.id)}
                        className="text-[11.5px] text-[var(--rf-accent)] hover:underline"
                      >
                        Replace key
                      </button>
                    </div>
                    <div className="font-mono text-[var(--rf-fg)]">{selectedServer.credentialFingerprint}</div>
                    <div className="text-[var(--rf-mut)]">
                      AES-256-GCM envelope encrypted · {selectedServer.authType.replace('_', ' ')}
                      {selectedServer.hasProviderConfig ? ' · provider YAML stored' : ''}
                    </div>
                  </div>
                  <div className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] p-3 space-y-1">
                    <div className="font-mono text-[11px] uppercase text-[var(--rf-mut)] flex items-center gap-1.5">
                      <Shield className="w-3.5 h-3.5" aria-hidden="true" />
                      SSH Host Key (TOFU)
                    </div>
                    <div className="font-mono text-[var(--rf-fg)]">
                      {selectedServer.hostKeyFingerprint ?? 'Not yet verified (verified on first connect)'}
                    </div>
                    <div className="text-[var(--rf-mut)]">
                      {selectedServer.hostKeyTrusted
                        ? 'Pinned fingerprint active — unexpected host key changes are refused.'
                        : 'Pending initial trust-on-first-use confirmation.'}
                    </div>
                  </div>
                </div>

                {/* Inline Key Rotation Form */}
                {rotatingId === selectedServer.id && (
                  <form
                    onSubmit={(e) => void handleRotateSecret(e)}
                    className="rounded-md border border-[var(--rf-accent)]/50 bg-[var(--rf-bg)] p-3 space-y-2.5"
                  >
                    <div className="text-[12.5px] font-medium text-[var(--rf-fg)]">
                      Replace {selectedServer.authType === 'private_key' ? 'private key' : 'password'} for {selectedServer.name}
                    </div>
                    <textarea
                      required
                      rows={3}
                      value={newSecret}
                      onChange={(e) => setNewSecret(e.target.value)}
                      placeholder="Paste new secret (encrypted immediately, never returned)"
                      className="block w-full rounded border border-[var(--rf-line)] bg-[var(--rf-panel)] px-2.5 py-1.5 font-mono text-[11.5px] text-[var(--rf-fg)]"
                    />
                    {selectedServer.authType === 'private_key' && (
                      <input
                        type="password"
                        value={newPassphrase}
                        onChange={(e) => setNewPassphrase(e.target.value)}
                        placeholder="Optional passphrase"
                        className="block w-full rounded border border-[var(--rf-line)] bg-[var(--rf-panel)] px-2.5 py-1.5 font-mono text-[12px] text-[var(--rf-fg)]"
                      />
                    )}
                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setRotatingId(null)}
                        className="px-2.5 py-1 rounded border border-[var(--rf-line)] text-[12px] text-[var(--rf-mut)]"
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        className="px-3 py-1 rounded bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[12px] font-medium"
                      >
                        Save new credential
                      </button>
                    </div>
                  </form>
                )}

                {/* Installed Tools Matrix */}
                <div>
                  <div className="flex items-center justify-between mb-2.5">
                    <span className="font-mono text-[11px] uppercase tracking-wider text-[var(--rf-mut)]">
                      Recon toolchain &amp; cached versions
                    </span>
                    <button
                      type="button"
                      disabled={busyTool === 'nuclei'}
                      onClick={async () => {
                        setBusyTool('nuclei');
                        try {
                          await updateServerTool(selectedServer.id, 'nuclei');
                        } finally {
                          setBusyTool(null);
                        }
                      }}
                      className="text-[12px] text-[var(--rf-accent)] hover:underline disabled:opacity-50"
                    >
                      {busyTool === 'nuclei' ? 'Updating nuclei...' : 'Update nuclei & templates'}
                    </button>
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
                              {installed ? info?.version ?? 'installed' : 'auto-installs on run'}
                            </div>
                          </div>
                          <button
                            type="button"
                            disabled={busyTool === bin}
                            onClick={async () => {
                              setBusyTool(bin);
                              try {
                                await updateServerTool(selectedServer.id, bin);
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
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
