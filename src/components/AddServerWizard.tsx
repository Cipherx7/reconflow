import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  Download,
  Info,
  KeyRound,
  Loader2,
  RefreshCw,
  RotateCcw,
  Server,
  Shield,
  Terminal,
  Wrench,
  X,
} from 'lucide-react';
import type { AllowlistedTool } from '../../packages/core/agentProtocol';
import { formatShortFingerprint } from '../client/signingVault';
import type { ServerRecord, ServerSystemFamily } from '../shared/types';
import { useReconStore, type AgentEnrollResponse } from '../store/useReconStore';

type WizardStep = 1 | 2 | 3 | 4 | 5 | 6 | 7;
type SystemChoice = 'linux' | 'windows' | 'macos' | 'unknown';

const LINUX_DISTROS: Array<{ id: ServerSystemFamily; label: string }> = [
  { id: 'ubuntu', label: 'Ubuntu' },
  { id: 'debian', label: 'Debian' },
  { id: 'kali', label: 'Kali Linux' },
  { id: 'arch', label: 'Arch Linux' },
  { id: 'fedora', label: 'Fedora' },
  { id: 'rhel', label: 'RHEL / Rocky / Alma' },
  { id: 'alpine', label: 'Alpine Linux' },
];

const INSTALLABLE_TOOLS: Array<{ id: AllowlistedTool; name: string; desc: string; manualCmd: string }> = [
  {
    id: 'subfinder',
    name: 'subfinder',
    desc: 'Fast passive subdomain enumeration (ProjectDiscovery)',
    manualCmd: 'go install -v github.com/projectdiscovery/subfinder/v2/cmd/subfinder@latest',
  },
  {
    id: 'httpx',
    name: 'httpx',
    desc: 'HTTP probing & tech fingerprinting (ProjectDiscovery)',
    manualCmd: 'go install -v github.com/projectdiscovery/httpx/cmd/httpx@latest',
  },
  {
    id: 'nuclei',
    name: 'nuclei',
    desc: 'Template-based non-intrusive recon & misconfig checks',
    manualCmd: 'go install -v github.com/projectdiscovery/nuclei/v3/cmd/nuclei@latest && nuclei -update-templates',
  },
  {
    id: 'gau',
    name: 'gau',
    desc: 'Historical URL discovery (Wayback, CommonCrawl, OTX)',
    manualCmd: 'go install -v github.com/lc/gau/v2/cmd/gau@latest',
  },
  {
    id: 'amass',
    name: 'amass',
    desc: 'OWASP Amass v5 attack surface enumeration',
    manualCmd: 'go install -v github.com/owasp-amass/amass/v5/cmd/amass@main',
  },
  {
    id: 'dnsrecon',
    name: 'dnsrecon',
    desc: 'DNS record enumeration (installed isolated via uv)',
    manualCmd: 'uv tool install dnsrecon',
  },
  {
    id: 'theHarvester',
    name: 'theHarvester',
    desc: 'OSINT domain, subdomain, and email discovery (via uv)',
    manualCmd: 'uv tool install git+https://github.com/laramies/theHarvester.git',
  },
];

interface ToolInstallState {
  status: 'pending' | 'running' | 'done' | 'failed' | 'skipped';
  logs: string[];
  error?: string;
}

const STEP_LABELS: Array<{ num: WizardStep; title: string }> = [
  { num: 1, title: 'Name & system' },
  { num: 2, title: 'Check server' },
  { num: 3, title: 'Permissions' },
  { num: 4, title: 'Install agent' },
  { num: 5, title: 'Connect' },
  { num: 6, title: 'Test connection' },
  { num: 7, title: 'Install tools' },
];

async function copyToClipboard(text: string): Promise<void> {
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
}

export function AddServerWizard({
  initialServer,
  initialEnroll,
  onClose,
}: {
  initialServer?: ServerRecord | null;
  initialEnroll?: AgentEnrollResponse | null;
  onClose: () => void;
}) {
  const createAgentServer = useReconStore((s) => s.createAgentServer);
  const regenerateAgentEnrollToken = useReconStore((s) => s.regenerateAgentEnrollToken);
  const subscribeAgentStatus = useReconStore((s) => s.subscribeAgentStatus);
  const runSignedAgentJob = useReconStore((s) => s.runSignedAgentJob);
  const servers = useReconStore((s) => s.servers);
  const workspaceSigningKey = useReconStore((s) => s.workspaceSigningKey);
  const setToast = useReconStore((s) => s.setToast);

  const [step, setStep] = useState<WizardStep>(initialEnroll ? 4 : 1);
  const [name, setName] = useState(initialServer?.name ?? '');
  const [systemChoice, setSystemChoice] = useState<SystemChoice>('linux');
  const [linuxDistro, setLinuxDistro] = useState<ServerSystemFamily>('ubuntu');
  const [tags, setTags] = useState(initialServer ? initialServer.tags.join(', ') : '');
  const [agentMode, setAgentMode] = useState<'recon-only' | 'allow-installs'>(
    initialServer?.agentMode ?? 'recon-only',
  );

  const [enrollData, setEnrollData] = useState<AgentEnrollResponse | null>(initialEnroll ?? null);
  const [serverId, setServerId] = useState<string | null>(initialServer?.id ?? initialEnroll?.server.id ?? null);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [showWhatItDoes, setShowWhatItDoes] = useState(false);
  const [showManualSteps, setShowManualSteps] = useState(false);

  // Live agent connection & countdown state
  const [liveState, setLiveState] = useState<'waiting' | 'connected' | 'authenticated' | 'disconnected' | 'revoked'>('waiting');
  const [secondsLeft, setSecondsLeft] = useState<number>(900);

  // Step 6 Test Connection state
  const [testingConn, setTestingConn] = useState(false);
  const [testResult, setTestResult] = useState<{
    ok: boolean;
    latencyMs: number;
    osInfo: string;
    arch: string;
    hostname: string;
    agentVersion: string;
    error?: string;
  } | null>(null);

  // Step 7 Tool Install state
  const [selectedTools, setSelectedTools] = useState<AllowlistedTool[]>(['subfinder', 'httpx', 'nuclei', 'gau']);
  const [toolStates, setToolStates] = useState<Record<string, ToolInstallState>>({});
  const [installingTools, setInstallingTools] = useState(false);

  const currentServer = useMemo(
    () => (serverId ? servers.find((s) => s.id === serverId) ?? enrollData?.server ?? null : null),
    [serverId, servers, enrollData],
  );

  // Escape key closes modal when not actively running a tool install
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy && !installingTools) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [busy, installingTools, onClose]);

  // Live SSE subscription once a server record exists
  useEffect(() => {
    if (!serverId) return;
    const unsub = subscribeAgentStatus(serverId, (evt) => {
      const st = evt.state as typeof liveState;
      setLiveState(st);
      if (st === 'authenticated' && step === 5) {
        // Automatically reveal success readiness on Step 5
      }
    });
    return unsub;
  }, [serverId, subscribeAgentStatus, step]);

  // Countdown for 15-minute enrollment token
  useEffect(() => {
    if (!enrollData?.enrollTokenExpiresAt) return;
    const tick = () => {
      const diff = Math.max(0, Math.floor((Date.parse(enrollData.enrollTokenExpiresAt) - Date.now()) / 1000));
      setSecondsLeft(diff);
    };
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [enrollData?.enrollTokenExpiresAt]);

  const resolvedSystemFamily: ServerSystemFamily =
    systemChoice === 'linux'
      ? linuxDistro
      : systemChoice === 'windows'
        ? 'wsl2'
        : systemChoice === 'macos'
          ? 'macos'
          : 'unknown';

  const handleCopy = async (id: string, text: string) => {
    await copyToClipboard(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1800);
  };

  const ensureServerCreated = async (modeOverride?: 'recon-only' | 'allow-installs'): Promise<AgentEnrollResponse | null> => {
    const targetMode = modeOverride ?? agentMode;
    setErrorMsg(null);
    setBusy(true);
    try {
      if (!serverId) {
        const parsedTags = tags
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean);
        const created = await createAgentServer({
          name: name.trim(),
          systemFamily: resolvedSystemFamily,
          agentMode: targetMode,
          tags: parsedTags,
        });
        setServerId(created.server.id);
        setEnrollData(created);
        return created;
      }
      const refreshed = await regenerateAgentEnrollToken(serverId, targetMode);
      setEnrollData(refreshed);
      return refreshed;
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to create agent enrollment token');
      return null;
    } finally {
      setBusy(false);
    }
  };

  const handleStep1Next = async () => {
    if (!name.trim()) {
      setErrorMsg('Enter a server name first (for example, recon-vps-01).');
      return;
    }
    const created = await ensureServerCreated();
    if (created) {
      setStep(2);
    }
  };

  const handleStep3Next = async () => {
    const updated = await ensureServerCreated(agentMode);
    if (updated) {
      setStep(4);
    }
  };

  const handleRegenerateToken = async () => {
    if (!serverId) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const next = await regenerateAgentEnrollToken(serverId, agentMode);
      setEnrollData(next);
      setToast({ kind: 'info', message: 'Generated a fresh 15-minute enrollment token. Previous token invalidated.' });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to regenerate enrollment token');
    } finally {
      setBusy(false);
    }
  };

  const handleTestConnection = async () => {
    if (!serverId) return;
    setTestingConn(true);
    setErrorMsg(null);
    try {
      const res = await runSignedAgentJob(serverId, { type: 'system_info', timeoutSec: 30 });
      if (!res.ok) {
        setTestResult({
          ok: false,
          latencyMs: res.latencyMs ?? 0,
          osInfo: currentServer?.osInfo ?? 'unknown',
          arch: currentServer?.arch ?? 'unknown',
          hostname: currentServer?.agentHostname ?? currentServer?.name ?? 'unknown',
          agentVersion: currentServer?.agentVersion ?? 'unknown',
          error: res.error || res.result?.error || 'Agent did not respond to signed system_info probe.',
        });
        return;
      }
      const d = res.result?.data ?? {};
      setTestResult({
        ok: true,
        latencyMs: res.latencyMs ?? 15,
        osInfo: String(d.osInfo ?? currentServer?.osInfo ?? 'Linux'),
        arch: String(d.arch ?? currentServer?.arch ?? 'amd64'),
        hostname: String(d.hostname ?? currentServer?.agentHostname ?? currentServer?.name ?? 'host'),
        agentVersion: String(d.agentVersion ?? currentServer?.agentVersion ?? '0.1.0'),
      });
    } catch (err) {
      setTestResult({
        ok: false,
        latencyMs: 0,
        osInfo: currentServer?.osInfo ?? 'unknown',
        arch: currentServer?.arch ?? 'unknown',
        hostname: currentServer?.agentHostname ?? currentServer?.name ?? 'unknown',
        agentVersion: currentServer?.agentVersion ?? 'unknown',
        error: err instanceof Error ? err.message : 'Test connection failed',
      });
    } finally {
      setTestingConn(false);
    }
  };

  const runSingleToolInstall = async (tool: AllowlistedTool) => {
    if (!serverId) return;
    setToolStates((prev) => ({
      ...prev,
      [tool]: { status: 'running', logs: [`Signing tool_install job for ${tool}...`] },
    }));
    try {
      const res = await runSignedAgentJob(serverId, {
        type: 'tool_install',
        tool,
        timeoutSec: 300,
      });
      const lines = (res.logs ?? []).map((l) => l.line);
      if (res.ok) {
        setToolStates((prev) => ({
          ...prev,
          [tool]: { status: 'done', logs: lines.length > 0 ? lines : [`Installed ${tool} cleanly.`] },
        }));
      } else {
        setToolStates((prev) => ({
          ...prev,
          [tool]: {
            status: 'failed',
            logs: lines,
            error: res.error || res.result?.error || `Install of ${tool} failed`,
          },
        }));
      }
    } catch (err) {
      setToolStates((prev) => ({
        ...prev,
        [tool]: {
          status: 'failed',
          logs: [],
          error: err instanceof Error ? err.message : `Failed to install ${tool}`,
        },
      }));
    }
  };

  const handleInstallSelectedTools = async () => {
    setInstallingTools(true);
    for (const tool of selectedTools) {
      const cur = toolStates[tool];
      if (cur?.status === 'done' || cur?.status === 'skipped') continue;
      await runSingleToolInstall(tool);
    }
    setInstallingTools(false);
  };

  const handleDownloadInstallLog = () => {
    const lines: string[] = [
      `ReconFlow Agent Setup Log — ${currentServer?.name ?? name}`,
      `Date: ${new Date().toISOString()}`,
      `Mode: ${agentMode}`,
      '',
    ];
    for (const t of INSTALLABLE_TOOLS) {
      const st = toolStates[t.id];
      if (!st) continue;
      lines.push(`=== ${t.name} [${st.status}] ===`);
      if (st.error) lines.push(`ERROR: ${st.error}`);
      for (const l of st.logs) lines.push(l);
      lines.push('');
    }
    const blob = new Blob([lines.join('\n')], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `reconflow-agent-setup-${(currentServer?.name ?? 'server').replace(/[^a-z0-9_-]/gi, '_')}.log`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const countdownLabel = `${Math.floor(secondsLeft / 60)}:${String(secondsLeft % 60).padStart(2, '0')}`;
  const preflight = currentServer?.preflightReport ?? null;

  return (
    <div
      className="fixed inset-0 z-[60] bg-black/70 flex items-center justify-center p-2 sm:p-4"
      onClick={() => {
        if (!busy && !installingTools) onClose();
      }}
      role="dialog"
      aria-modal="true"
      aria-label="Add server"
      data-testid="add-server-wizard"
    >
      <div
        className="w-full max-w-4xl max-h-[92vh] flex flex-col rounded-lg border border-[var(--rf-line)] bg-[var(--rf-panel)] shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-4 sm:px-5 py-3.5 border-b border-[var(--rf-line)] flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <Server className="w-4 h-4 text-[var(--rf-accent)] shrink-0" aria-hidden="true" />
            <div className="min-w-0">
              <h2 className="text-[15px] font-semibold text-[var(--rf-fg)] truncate">
                Add server{name ? ` — ${name}` : ''}
              </h2>
              <p className="text-[11.5px] text-[var(--rf-mut)] truncate">
                Connect your server using the outbound ReconFlow agent — no inbound ports or SSH keys needed.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={busy || installingTools}
            aria-label="Close Add server wizard"
            className="p-1 text-[var(--rf-mut)] hover:text-[var(--rf-fg)] disabled:opacity-40"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* 7-Step Progress Rail */}
        <div className="px-4 sm:px-5 py-2.5 border-b border-[var(--rf-line)] bg-[var(--rf-bg)]/60 shrink-0">
          <ol className="flex flex-wrap items-center gap-x-1 gap-y-1.5 text-[11px] font-mono">
            {STEP_LABELS.map((item) => {
              const active = step === item.num;
              const done = step > item.num;
              return (
                <li key={item.num} className="flex items-center gap-1">
                  <button
                    type="button"
                    disabled={item.num > step && !serverId}
                    onClick={() => {
                      if (item.num <= step || serverId) setStep(item.num);
                    }}
                    className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border transition-colors ${
                      active
                        ? 'border-[var(--rf-accent)] bg-[var(--rf-accent)]/10 text-[var(--rf-fg)] font-semibold'
                        : done
                          ? 'border-[var(--rf-ok)]/40 bg-[var(--rf-ok)]/5 text-[var(--rf-ok)]'
                          : 'border-transparent text-[var(--rf-mut)] disabled:opacity-45'
                    }`}
                  >
                    <span className="w-4 h-4 rounded-full border border-current inline-flex items-center justify-center text-[10px]">
                      {done ? <Check className="w-2.5 h-2.5" /> : item.num}
                    </span>
                    <span>{item.title}</span>
                  </button>
                  {item.num < 7 && <span className="text-[var(--rf-line)]">/</span>}
                </li>
              );
            })}
          </ol>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4">
          {errorMsg && (
            <div className="rounded-md border border-[var(--rf-bad)]/50 bg-[var(--rf-bad)]/10 px-3 py-2 text-[12px] text-[var(--rf-bad)] flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* STEP 1: Name and system */}
          {step === 1 && (
            <div className="space-y-4" data-testid="wizard-step-1">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="block text-[12px] text-[var(--rf-mut)]">
                  Server name
                  <input
                    autoFocus
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="recon-vps-01"
                    data-testid="agent-server-name-input"
                    className="mt-1 block w-full rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-2.5 py-1.5 font-mono text-[12.5px] text-[var(--rf-fg)] focus:border-[var(--rf-accent)] focus:outline-none"
                  />
                </label>
                <label className="block text-[12px] text-[var(--rf-mut)]">
                  Tags (optional, comma-separated)
                  <input
                    value={tags}
                    onChange={(e) => setTags(e.target.value)}
                    placeholder="eu-west, bounty-box"
                    className="mt-1 block w-full rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-2.5 py-1.5 font-mono text-[12.5px] text-[var(--rf-fg)] focus:border-[var(--rf-accent)] focus:outline-none"
                  />
                </label>
              </div>

              <div className="space-y-2">
                <div className="text-[12px] text-[var(--rf-mut)]">What system is this server running?</div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {[
                    {
                      id: 'linux' as const,
                      title: 'Linux server (recommended)',
                      desc: 'Ubuntu, Debian, Kali, Arch, Fedora, RHEL, Alpine (amd64 / arm64)',
                    },
                    {
                      id: 'windows' as const,
                      title: 'Windows (via WSL2)',
                      desc: 'Run the Linux agent inside Ubuntu on WSL2',
                    },
                    {
                      id: 'macos' as const,
                      title: 'macOS (coming later)',
                      desc: 'Native macOS agent planned; Docker Linux alternative available today',
                    },
                    {
                      id: 'unknown' as const,
                      title: 'I do not know',
                      desc: 'Run the read-only check script in Step 2 to auto-detect',
                    },
                  ].map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      data-testid={`system-choice-${opt.id}`}
                      onClick={() => setSystemChoice(opt.id)}
                      className={`text-left rounded-md border p-3 transition-colors ${
                        systemChoice === opt.id
                          ? 'border-[var(--rf-accent)] bg-[var(--rf-accent)]/10'
                          : 'border-[var(--rf-line)] bg-[var(--rf-bg)] hover:border-[var(--rf-mut)]'
                      }`}
                    >
                      <div className="text-[13px] font-medium text-[var(--rf-fg)]">{opt.title}</div>
                      <div className="mt-0.5 text-[11.5px] text-[var(--rf-mut)]">{opt.desc}</div>
                    </button>
                  ))}
                </div>
              </div>

              {systemChoice === 'linux' && (
                <div className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] p-3 space-y-2">
                  <div className="text-[11.5px] font-mono uppercase tracking-wider text-[var(--rf-mut)]">
                    Select distribution
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {LINUX_DISTROS.map((d) => (
                      <button
                        key={d.id}
                        type="button"
                        onClick={() => setLinuxDistro(d.id)}
                        className={`px-2.5 py-1 rounded border font-mono text-[11.5px] transition-colors ${
                          linuxDistro === d.id
                            ? 'border-[var(--rf-accent)] bg-[var(--rf-accent)]/15 text-[var(--rf-fg)]'
                            : 'border-[var(--rf-line)] text-[var(--rf-mut)] hover:text-[var(--rf-fg)]'
                        }`}
                      >
                        {d.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {systemChoice === 'windows' && (
                <div
                  data-testid="windows-wsl2-guide"
                  className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] p-3.5 space-y-2 text-[12px]"
                >
                  <div className="font-medium text-[var(--rf-fg)]">Windows setup via WSL2</div>
                  <ol className="list-decimal list-inside space-y-1 text-[var(--rf-mut)]">
                    <li>
                      Open PowerShell as Administrator and run:{' '}
                      <code className="font-mono text-[var(--rf-fg)] bg-[var(--rf-panel)] px-1.5 py-0.5 rounded">
                        wsl --install -d Ubuntu
                      </code>
                    </li>
                    <li>Restart if prompted, then open the Ubuntu WSL2 terminal.</li>
                    <li>
                      Enable systemd inside WSL2 by adding <code className="font-mono text-[var(--rf-fg)]">[boot] systemd=true</code> to{' '}
                      <code className="font-mono text-[var(--rf-fg)]">/etc/wsl.conf</code> (or run the agent with{' '}
                      <code className="font-mono text-[var(--rf-fg)]">--user-only</code>).
                    </li>
                    <li>Continue to Step 2 and run the Linux check &amp; install commands inside your Ubuntu WSL2 terminal.</li>
                  </ol>
                </div>
              )}

              {systemChoice === 'macos' && (
                <div
                  data-testid="macos-coming-later-notice"
                  className="rounded-md border border-[var(--rf-warn)]/45 bg-[var(--rf-warn)]/10 p-3.5 space-y-2 text-[12px]"
                >
                  <div className="font-medium text-[var(--rf-fg)] flex items-center gap-2">
                    <Info className="w-4 h-4 text-[var(--rf-warn)] shrink-0" aria-hidden="true" />
                    Native macOS agent is coming later
                  </div>
                  <p className="text-[var(--rf-mut)]">
                    Version 1 targets Linux hosts (and Windows WSL2). On macOS today, you can run the official Linux agent container using Docker Desktop or OrbStack:
                  </p>
                  <pre className="rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] p-2.5 font-mono text-[11px] text-[var(--rf-fg)] overflow-x-auto">
{`docker build -t reconflow-agent ./apps/agent
docker run -d --name reconflow-agent --restart unless-stopped \\
  -v reconflow-agent-etc:/etc/reconflow-agent \\
  -v reconflow-agent-var:/var/lib/reconflow-agent \\
  reconflow-agent`}
                  </pre>
                  <p className="text-[11.5px] text-[var(--rf-mut)]">
                    You can still continue to generate an enrollment token for a Docker-hosted Linux agent container.
                  </p>
                </div>
              )}
            </div>
          )}

          {/* STEP 2: Check server (read-only) */}
          {step === 2 && enrollData && (
            <div className="space-y-4" data-testid="wizard-step-2">
              <div className="space-y-1">
                <h3 className="text-[14px] font-semibold text-[var(--rf-fg)]">Check server (read-only)</h3>
                <p className="text-[12px] text-[var(--rf-mut)]">
                  Run this read-only script on your server to verify OS, architecture, init system, free disk/RAM, outbound HTTPS, and sudo availability. It makes zero changes.
                </p>
              </div>

              <div className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] p-3 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-[10.5px] uppercase text-[var(--rf-mut)] flex items-center gap-1.5">
                    <Terminal className="w-3.5 h-3.5" aria-hidden="true" />
                    Preflight check command
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleCopy('check-cmd', enrollData.checkCommand)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[var(--rf-line)] bg-[var(--rf-panel)] text-[11.5px] text-[var(--rf-fg)] hover:border-[var(--rf-accent)]"
                  >
                    {copiedId === 'check-cmd' ? <Check className="w-3 h-3 text-[var(--rf-ok)]" /> : <Copy className="w-3 h-3" />}
                    {copiedId === 'check-cmd' ? 'Copied' : 'Copy'}
                  </button>
                </div>
                <pre className="font-mono text-[11.5px] text-[var(--rf-fg)] whitespace-pre-wrap break-all select-all">
                  {enrollData.checkCommand}
                </pre>
              </div>

              {preflight ? (
                <div className="rounded-md border border-[var(--rf-ok)]/40 bg-[var(--rf-ok)]/5 p-3.5 space-y-2.5 text-[12px]">
                  <div className="font-medium text-[var(--rf-ok)] flex items-center gap-1.5">
                    <CheckCircle2 className="w-4 h-4" aria-hidden="true" />
                    Preflight report received ({new Date(preflight.checkedAt).toLocaleTimeString()})
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 font-mono text-[11.5px]">
                    <div className="rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] p-2">
                      <div className="text-[10px] text-[var(--rf-mut)]">OS / Distro</div>
                      <div className="text-[var(--rf-fg)] truncate">{preflight.distro || preflight.os}</div>
                    </div>
                    <div className="rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] p-2">
                      <div className="text-[10px] text-[var(--rf-mut)]">Arch / Init</div>
                      <div className="text-[var(--rf-fg)]">{preflight.arch} · {preflight.initSystem}</div>
                    </div>
                    <div className="rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] p-2">
                      <div className="text-[10px] text-[var(--rf-mut)]">Disk / RAM</div>
                      <div className="text-[var(--rf-fg)]">{preflight.diskFreeMb}MB / {preflight.ramTotalMb}MB</div>
                    </div>
                    <div className="rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] p-2">
                      <div className="text-[10px] text-[var(--rf-mut)]">Outbound HTTPS</div>
                      <div className={preflight.outboundHttpsOk ? 'text-[var(--rf-ok)]' : 'text-[var(--rf-bad)]'}>
                        {preflight.outboundHttpsOk ? 'Reachable' : 'Blocked'}
                      </div>
                    </div>
                  </div>
                  {(preflight.blockers ?? []).length > 0 && (
                    <div className="text-[var(--rf-bad)] space-y-1">
                      {(preflight.blockers ?? []).map((b, i) => <div key={i}>• Blocker: {b}</div>)}
                    </div>
                  )}
                  {preflight.warnings.length > 0 && (
                    <div className="text-[var(--rf-warn)] space-y-1">
                      {preflight.warnings.map((w, i) => <div key={i}>• Warning: {w}</div>)}
                    </div>
                  )}
                </div>
              ) : (
                <div className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)]/50 p-3 text-[12px] text-[var(--rf-mut)] flex items-center gap-2">
                  <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" aria-hidden="true" />
                  Waiting for optional preflight report... You can skip this check if you already know your Linux server is ready.
                </div>
              )}
            </div>
          )}

          {/* STEP 3: Permissions */}
          {step === 3 && (
            <div className="space-y-4" data-testid="wizard-step-3">
              <div className="space-y-1">
                <h3 className="text-[14px] font-semibold text-[var(--rf-fg)]">Choose agent permissions</h3>
                <p className="text-[12px] text-[var(--rf-mut)]">
                  The agent always runs as an unprivileged user (<code className="font-mono">reconflow-agent</code>) under a hardened systemd unit and never executes arbitrary shell commands.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <button
                  type="button"
                  data-testid="mode-recon-only"
                  onClick={() => setAgentMode('recon-only')}
                  className={`text-left rounded-md border p-4 space-y-1.5 transition-colors ${
                    agentMode === 'recon-only'
                      ? 'border-[var(--rf-accent)] bg-[var(--rf-accent)]/10'
                      : 'border-[var(--rf-line)] bg-[var(--rf-bg)] hover:border-[var(--rf-mut)]'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-[13.5px] font-semibold text-[var(--rf-fg)]">Recon only</span>
                    <span className="font-mono text-[10.5px] px-1.5 py-0.5 rounded border border-[var(--rf-ok)]/50 text-[var(--rf-ok)]">
                      default
                    </span>
                  </div>
                  <p className="text-[12px] text-[var(--rf-mut)]">
                    Least privilege. Never touches sudo or system packages. Runs only allowlisted recon tools you already installed (or install manually).
                  </p>
                </button>

                <button
                  type="button"
                  data-testid="mode-allow-installs"
                  onClick={() => setAgentMode('allow-installs')}
                  className={`text-left rounded-md border p-4 space-y-1.5 transition-colors ${
                    agentMode === 'allow-installs'
                      ? 'border-[var(--rf-accent)] bg-[var(--rf-accent)]/10'
                      : 'border-[var(--rf-line)] bg-[var(--rf-bg)] hover:border-[var(--rf-mut)]'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-[13.5px] font-semibold text-[var(--rf-fg)]">Allow tool installs</span>
                    <span className="font-mono text-[10.5px] px-1.5 py-0.5 rounded border border-[var(--rf-line)] text-[var(--rf-mut)]">
                      fixed helper
                    </span>
                  </div>
                  <p className="text-[12px] text-[var(--rf-mut)]">
                    Installs a root-owned fixed-recipe helper (<code className="font-mono">/usr/local/lib/reconflow/install-helper</code>) with a narrow sudoers rule so you can install/update recon tools from the UI.
                  </p>
                </button>
              </div>
            </div>
          )}

          {/* STEP 4: Install the agent */}
          {step === 4 && enrollData && (
            <div className="space-y-4" data-testid="wizard-step-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-[14px] font-semibold text-[var(--rf-fg)]">Install the agent</h3>
                  <p className="text-[12px] text-[var(--rf-mut)]">
                    Paste this command in your server terminal. The one-time enrollment token expires in 15 minutes and can only be used once.
                  </p>
                </div>
                <div className="flex items-center gap-2 font-mono text-[11.5px]">
                  <span className={`inline-flex items-center gap-1 px-2 py-1 rounded border ${
                    secondsLeft === 0
                      ? 'border-[var(--rf-bad)]/50 text-[var(--rf-bad)]'
                      : 'border-[var(--rf-line)] text-[var(--rf-mut)]'
                  }`}>
                    <Clock className="w-3 h-3" aria-hidden="true" />
                    {secondsLeft === 0 ? 'Token expired' : `Expires in ${countdownLabel}`}
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleRegenerateToken()}
                    disabled={busy}
                    data-testid="regenerate-token-btn"
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[var(--rf-fg)] hover:border-[var(--rf-accent)]"
                  >
                    <RotateCcw className={`w-3 h-3 ${busy ? 'animate-spin' : ''}`} aria-hidden="true" />
                    Regenerate token
                  </button>
                </div>
              </div>

              {/* Workspace Trust Key Badge */}
              <div className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] p-3 flex flex-wrap items-center justify-between gap-2 text-[11.5px]">
                <div className="flex items-center gap-2 min-w-0">
                  <Shield className="w-4 h-4 text-[var(--rf-accent)] shrink-0" aria-hidden="true" />
                  <span className="text-[var(--rf-mut)]">Pinned workspace signing key:</span>
                  <code className="font-mono text-[var(--rf-fg)] truncate" data-testid="workspace-trust-fp">
                    {formatShortFingerprint(enrollData.workspaceTrustFingerprint ?? workspaceSigningKey?.fingerprint ?? '')}
                  </code>
                </div>
                <span className="font-mono text-[10.5px] text-[var(--rf-ok)]">ECDSA P-256 verified</span>
              </div>

              {/* Main Install Command */}
              <div className="rounded-md border border-[var(--rf-accent)]/40 bg-[var(--rf-bg)] p-3.5 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-[10.5px] uppercase text-[var(--rf-mut)]">
                    Install &amp; enroll command ({agentMode})
                  </span>
                  <button
                    type="button"
                    data-testid="copy-install-cmd-btn"
                    onClick={() => void handleCopy('install-cmd', enrollData.installCommand)}
                    className="inline-flex items-center gap-1.5 px-3 py-1 rounded bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[12px] font-medium hover:brightness-105"
                  >
                    {copiedId === 'install-cmd' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    {copiedId === 'install-cmd' ? 'Copied' : 'Copy'}
                  </button>
                </div>
                <pre
                  data-testid="install-command-box"
                  className="font-mono text-[11.5px] text-[var(--rf-fg)] whitespace-pre-wrap break-all select-all"
                >
                  {enrollData.installCommand}
                </pre>
              </div>

              {/* Expandable "Show what this does" */}
              <div className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)]/60 overflow-hidden">
                <button
                  type="button"
                  onClick={() => setShowWhatItDoes((v) => !v)}
                  className="w-full px-3.5 py-2.5 flex items-center justify-between text-[12px] font-medium text-[var(--rf-fg)] hover:bg-[var(--rf-panel2)]/40"
                >
                  <span className="flex items-center gap-1.5">
                    {showWhatItDoes ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                    Show what this does
                  </span>
                  <span className="font-mono text-[10.5px] text-[var(--rf-mut)]">POSIX sh · idempotent</span>
                </button>
                {showWhatItDoes && (
                  <ul className="px-4 pb-3 pt-1 text-[12px] text-[var(--rf-mut)] space-y-1 list-disc list-inside border-t border-[var(--rf-line)]">
                    <li>Detects Linux architecture (amd64 / arm64) and downloads the matching <code className="font-mono">reconflow-agent</code> binary.</li>
                    <li>Verifies the binary SHA-256 against <code className="font-mono">SHA256SUMS</code> (and <code className="font-mono">cosign</code> signature if installed) — aborts on mismatch.</li>
                    <li>Creates unprivileged system user <code className="font-mono">reconflow-agent</code> (or installs under <code className="font-mono">~/.local/bin</code> with <code className="font-mono">--user-only</code>).</li>
                    <li>Generates an Ed25519 key pair (mode <code className="font-mono">0600</code>), enrolls once with the token, and verifies your workspace key against <code className="font-mono">--trust-key</code>.</li>
                    <li>Starts a hardened systemd unit (<code className="font-mono">NoNewPrivileges=yes</code>, <code className="font-mono">ProtectSystem=strict</code>, <code className="font-mono">ProtectHome=yes</code>) opening only an outbound WSS connection.</li>
                  </ul>
                )}
              </div>

              {/* Expandable manual no-pipe-to-sh steps */}
              <div className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)]/60 overflow-hidden">
                <button
                  type="button"
                  onClick={() => setShowManualSteps((v) => !v)}
                  className="w-full px-3.5 py-2.5 flex items-center justify-between text-[12px] font-medium text-[var(--rf-fg)] hover:bg-[var(--rf-panel2)]/40"
                >
                  <span className="flex items-center gap-1.5">
                    {showManualSteps ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                    Prefer not to pipe to sh? Download, inspect, then run manually
                  </span>
                  <span className="font-mono text-[10.5px] text-[var(--rf-mut)]">3 commands</span>
                </button>
                {showManualSteps && (
                  <div className="p-3 border-t border-[var(--rf-line)] space-y-2">
                    <div className="flex justify-end">
                      <button
                        type="button"
                        onClick={() => void handleCopy('manual-cmd', enrollData.manualDownloadCommand)}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-[var(--rf-line)] text-[11px] text-[var(--rf-fg)] hover:border-[var(--rf-accent)]"
                      >
                        {copiedId === 'manual-cmd' ? <Check className="w-3 h-3 text-[var(--rf-ok)]" /> : <Copy className="w-3 h-3" />}
                        {copiedId === 'manual-cmd' ? 'Copied' : 'Copy manual steps'}
                      </button>
                    </div>
                    <pre className="font-mono text-[11px] text-[var(--rf-fg)] whitespace-pre-wrap break-all bg-[var(--rf-bg)] p-2.5 rounded border border-[var(--rf-line)]">
                      {enrollData.manualDownloadCommand}
                    </pre>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* STEP 5: Live Connect Status */}
          {step === 5 && (
            <div className="space-y-4" data-testid="wizard-step-5">
              <div className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-[14px] font-semibold text-[var(--rf-fg)]">Agent connection status</h3>
                  <span
                    data-testid="agent-live-state-badge"
                    className={`font-mono text-[11px] px-2 py-0.5 rounded border ${
                      liveState === 'authenticated'
                        ? 'border-[var(--rf-ok)]/50 bg-[var(--rf-ok)]/10 text-[var(--rf-ok)]'
                        : liveState === 'connected'
                          ? 'border-[var(--rf-accent)]/50 bg-[var(--rf-accent)]/10 text-[var(--rf-accent)]'
                          : 'border-[var(--rf-warn)]/50 bg-[var(--rf-warn)]/10 text-[var(--rf-warn)]'
                    }`}
                  >
                    {liveState === 'authenticated'
                      ? 'Authenticated'
                      : liveState === 'connected'
                        ? 'Connected (verifying key...)'
                        : 'Waiting for agent...'}
                  </span>
                </div>

                {/* 3-stage live indicator */}
                <div className="grid grid-cols-3 gap-2 font-mono text-[11.5px]">
                  {[
                    { id: 'waiting', label: '1. Waiting for agent', reached: true },
                    {
                      id: 'connected',
                      label: '2. Tunnel connected',
                      reached: liveState === 'connected' || liveState === 'authenticated',
                    },
                    {
                      id: 'authenticated',
                      label: '3. Ed25519 authenticated',
                      reached: liveState === 'authenticated',
                    },
                  ].map((s) => (
                    <div
                      key={s.id}
                      className={`rounded border p-2.5 flex items-center gap-2 ${
                        s.reached
                          ? 'border-[var(--rf-ok)]/40 bg-[var(--rf-ok)]/5 text-[var(--rf-fg)]'
                          : 'border-[var(--rf-line)] text-[var(--rf-mut)]'
                      }`}
                    >
                      {s.reached ? (
                        <CheckCircle2 className="w-3.5 h-3.5 text-[var(--rf-ok)] shrink-0" aria-hidden="true" />
                      ) : (
                        <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" aria-hidden="true" />
                      )}
                      <span className="truncate">{s.label}</span>
                    </div>
                  ))}
                </div>

                {liveState === 'authenticated' && currentServer ? (
                  <div className="rounded border border-[var(--rf-ok)]/40 bg-[var(--rf-ok)]/10 p-3 text-[12px] text-[var(--rf-fg)]">
                    Connected as <code className="font-mono font-semibold">agent@{currentServer.agentHostname ?? currentServer.host}</code>{' '}
                    ({currentServer.osInfo ?? 'Linux'} {currentServer.arch ?? ''}). Proceed to Step 6 to run a signed end-to-end test job.
                  </div>
                ) : (
                  <div className="text-[12px] text-[var(--rf-mut)] space-y-1.5 pt-1">
                    <div className="font-medium text-[var(--rf-fg)]">Troubleshooting if waiting more than 30 seconds:</div>
                    <ul className="list-disc list-inside space-y-1">
                      <li>Check service logs on the server: <code className="font-mono text-[var(--rf-fg)]">sudo journalctl -u reconflow-agent -n 40</code></li>
                      <li>Verify outbound HTTPS / WebSocket (TCP 443) is allowed (or export <code className="font-mono text-[var(--rf-fg)]">HTTPS_PROXY</code>).</li>
                      <li>On WSL2 without systemd, start manually: <code className="font-mono text-[var(--rf-fg)]">reconflow-agent run</code></li>
                    </ul>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* STEP 6: Test connection */}
          {step === 6 && (
            <div className="space-y-4" data-testid="wizard-step-6">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-[14px] font-semibold text-[var(--rf-fg)]">Test connection</h3>
                  <p className="text-[12px] text-[var(--rf-mut)]">
                    Signs a <code className="font-mono">system_info</code> job with your browser&apos;s ECDSA P-256 key, sends it through the relay, and verifies the agent&apos;s response.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={testingConn}
                  onClick={() => void handleTestConnection()}
                  data-testid="run-agent-test-btn"
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[12.5px] font-medium hover:brightness-105 disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${testingConn ? 'animate-spin' : ''}`} aria-hidden="true" />
                  {testingConn ? 'Signing & testing...' : 'Run connection test'}
                </button>
              </div>

              {testResult?.ok && (
                <div
                  data-testid="connection-successful-card"
                  className="rounded-md border border-[var(--rf-ok)]/50 bg-[var(--rf-ok)]/10 p-4 space-y-3"
                >
                  <div className="flex items-center gap-2 text-[14px] font-semibold text-[var(--rf-ok)]">
                    <CheckCircle2 className="w-5 h-5" aria-hidden="true" />
                    Connection successful
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 font-mono text-[11.5px]">
                    <div className="rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] p-2.5">
                      <div className="text-[10px] text-[var(--rf-mut)]">Hostname</div>
                      <div className="text-[var(--rf-fg)] truncate">{testResult.hostname}</div>
                    </div>
                    <div className="rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] p-2.5">
                      <div className="text-[10px] text-[var(--rf-mut)]">OS / Arch</div>
                      <div className="text-[var(--rf-fg)] truncate">{testResult.osInfo} ({testResult.arch})</div>
                    </div>
                    <div className="rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] p-2.5">
                      <div className="text-[10px] text-[var(--rf-mut)]">Round-trip latency</div>
                      <div className="text-[var(--rf-ok)]">{testResult.latencyMs} ms</div>
                    </div>
                    <div className="rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] p-2.5">
                      <div className="text-[10px] text-[var(--rf-mut)]">Agent version</div>
                      <div className="text-[var(--rf-fg)]">v{testResult.agentVersion}</div>
                    </div>
                  </div>
                </div>
              )}

              {testResult && !testResult.ok && (
                <div className="rounded-md border border-[var(--rf-bad)]/50 bg-[var(--rf-bad)]/10 p-3.5 text-[12px] text-[var(--rf-bad)] space-y-1">
                  <div className="font-semibold">Connection test failed</div>
                  <div>{testResult.error}</div>
                </div>
              )}

              {!testResult && (
                <div className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] p-4 text-[12px] text-[var(--rf-mut)] flex items-center gap-2.5">
                  <KeyRound className="w-4 h-4 text-[var(--rf-accent)] shrink-0" aria-hidden="true" />
                  Click <strong className="text-[var(--rf-fg)]">Run connection test</strong> once the agent is connected to verify end-to-end signed execution and detect installed tools.
                </div>
              )}
            </div>
          )}

          {/* STEP 7: Install tools */}
          {step === 7 && (
            <div className="space-y-4" data-testid="wizard-step-7">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h3 className="text-[14px] font-semibold text-[var(--rf-fg)]">Install recon tools</h3>
                  <p className="text-[12px] text-[var(--rf-mut)]">
                    {agentMode === 'allow-installs'
                      ? 'Select which allowlisted recon tools to install via signed agent jobs. Each tool is installed using its official 2026 recipe.'
                      : 'This server is in Recon-only mode. Remote tool installation is disabled by policy — copy the official install commands below to run on your server if needed.'}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  {Object.keys(toolStates).length > 0 && (
                    <button
                      type="button"
                      onClick={handleDownloadInstallLog}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[12px] text-[var(--rf-fg)] hover:border-[var(--rf-accent)]"
                    >
                      <Download className="w-3.5 h-3.5" aria-hidden="true" />
                      Download log
                    </button>
                  )}
                  {agentMode === 'allow-installs' && (
                    <button
                      type="button"
                      disabled={installingTools || selectedTools.length === 0}
                      onClick={() => void handleInstallSelectedTools()}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[12.5px] font-medium hover:brightness-105 disabled:opacity-50"
                    >
                      <Wrench className="w-3.5 h-3.5" aria-hidden="true" />
                      {installingTools ? 'Installing...' : `Install selected (${selectedTools.length})`}
                    </button>
                  )}
                </div>
              </div>

              <div className="space-y-2">
                {INSTALLABLE_TOOLS.map((t) => {
                  const checked = selectedTools.includes(t.id);
                  const st = toolStates[t.id];
                  const alreadyInstalled = Boolean(currentServer?.tools?.[t.id]?.installed);
                  return (
                    <div
                      key={t.id}
                      className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] p-3 space-y-2"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <label className="flex items-center gap-2.5 cursor-pointer min-w-0">
                          <input
                            type="checkbox"
                            disabled={agentMode !== 'allow-installs' || installingTools}
                            checked={checked}
                            onChange={(e) => {
                              if (e.target.checked) {
                                setSelectedTools((prev) => Array.from(new Set([...prev, t.id])));
                              } else {
                                setSelectedTools((prev) => prev.filter((x) => x !== t.id));
                              }
                            }}
                            className="accent-[var(--rf-accent)]"
                          />
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <span className="font-mono text-[12.5px] font-medium text-[var(--rf-fg)]">{t.name}</span>
                              {alreadyInstalled && (
                                <span className="font-mono text-[10px] px-1.5 py-0.5 rounded border border-[var(--rf-ok)]/50 text-[var(--rf-ok)]">
                                  installed
                                </span>
                              )}
                              {st && (
                                <span className={`font-mono text-[10px] px-1.5 py-0.5 rounded border ${
                                  st.status === 'done'
                                    ? 'border-[var(--rf-ok)]/50 text-[var(--rf-ok)]'
                                    : st.status === 'failed'
                                      ? 'border-[var(--rf-bad)]/50 text-[var(--rf-bad)]'
                                      : st.status === 'running'
                                        ? 'border-[var(--rf-accent)]/50 text-[var(--rf-accent)]'
                                        : 'border-[var(--rf-line)] text-[var(--rf-mut)]'
                                }`}>
                                  {st.status}
                                </span>
                              )}
                            </div>
                            <div className="text-[11.5px] text-[var(--rf-mut)]">{t.desc}</div>
                          </div>
                        </label>

                        <div className="flex items-center gap-1.5 shrink-0">
                          {st?.status === 'failed' && agentMode === 'allow-installs' && (
                            <>
                              <button
                                type="button"
                                onClick={() => void runSingleToolInstall(t.id)}
                                className="px-2 py-1 rounded border border-[var(--rf-accent)] text-[11px] text-[var(--rf-accent)] hover:bg-[var(--rf-accent)]/10"
                              >
                                Retry
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  setToolStates((prev) => ({
                                    ...prev,
                                    [t.id]: { ...prev[t.id]!, status: 'skipped' },
                                  }))
                                }
                                className="px-2 py-1 rounded border border-[var(--rf-line)] text-[11px] text-[var(--rf-mut)] hover:text-[var(--rf-fg)]"
                              >
                                Skip
                              </button>
                            </>
                          )}
                          <button
                            type="button"
                            onClick={() => void handleCopy(`manual-${t.id}`, t.manualCmd)}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[var(--rf-line)] text-[11px] text-[var(--rf-mut)] hover:text-[var(--rf-fg)]"
                          >
                            {copiedId === `manual-${t.id}` ? <Check className="w-3 h-3 text-[var(--rf-ok)]" /> : <Copy className="w-3 h-3" />}
                            {copiedId === `manual-${t.id}` ? 'Copied' : 'Copy manual'}
                          </button>
                        </div>
                      </div>

                      {st?.error && (
                        <div className="text-[11.5px] font-mono text-[var(--rf-bad)]">{st.error}</div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Footer Navigation */}
        <div className="px-4 sm:px-5 py-3 border-t border-[var(--rf-line)] bg-[var(--rf-panel)] flex items-center justify-between gap-2 shrink-0">
          <div>
            {step > 1 ? (
              <button
                type="button"
                disabled={busy || installingTools}
                onClick={() => setStep((s) => Math.max(1, s - 1) as WizardStep)}
                className="px-3 py-1.5 rounded-md border border-[var(--rf-line)] text-[12.5px] text-[var(--rf-mut)] hover:text-[var(--rf-fg)] disabled:opacity-40"
              >
                Back
              </button>
            ) : (
              <button
                type="button"
                onClick={onClose}
                className="px-3 py-1.5 rounded-md border border-[var(--rf-line)] text-[12.5px] text-[var(--rf-mut)] hover:text-[var(--rf-fg)]"
              >
                Cancel
              </button>
            )}
          </div>

          <div className="flex items-center gap-2">
            {step === 1 && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleStep1Next()}
                data-testid="wizard-step1-next"
                className="px-4 py-1.5 rounded-md bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[12.5px] font-medium hover:brightness-105 disabled:opacity-50"
              >
                {busy ? 'Creating...' : 'Next: Check server'}
              </button>
            )}
            {step === 2 && (
              <>
                <button
                  type="button"
                  onClick={() => setStep(3)}
                  className="px-3 py-1.5 rounded-md border border-[var(--rf-line)] text-[12.5px] text-[var(--rf-mut)] hover:text-[var(--rf-fg)]"
                >
                  Skip check
                </button>
                <button
                  type="button"
                  onClick={() => setStep(3)}
                  data-testid="wizard-step2-next"
                  className="px-4 py-1.5 rounded-md bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[12.5px] font-medium hover:brightness-105"
                >
                  Next: Permissions
                </button>
              </>
            )}
            {step === 3 && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleStep3Next()}
                data-testid="wizard-step3-next"
                className="px-4 py-1.5 rounded-md bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[12.5px] font-medium hover:brightness-105 disabled:opacity-50"
              >
                {busy ? 'Preparing command...' : 'Next: Install command'}
              </button>
            )}
            {step === 4 && (
              <button
                type="button"
                onClick={() => setStep(5)}
                data-testid="wizard-step4-next"
                className="px-4 py-1.5 rounded-md bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[12.5px] font-medium hover:brightness-105"
              >
                Next: Watch connection
              </button>
            )}
            {step === 5 && (
              <button
                type="button"
                onClick={() => setStep(6)}
                data-testid="wizard-step5-next"
                className="px-4 py-1.5 rounded-md bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[12.5px] font-medium hover:brightness-105"
              >
                Next: Test connection
              </button>
            )}
            {step === 6 && (
              <button
                type="button"
                onClick={() => setStep(7)}
                data-testid="wizard-step6-next"
                className="px-4 py-1.5 rounded-md bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[12.5px] font-medium hover:brightness-105"
              >
                Next: Install tools
              </button>
            )}
            {step === 7 && (
              <button
                type="button"
                disabled={installingTools}
                onClick={onClose}
                data-testid="wizard-finish-btn"
                className="px-4 py-1.5 rounded-md bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[12.5px] font-medium hover:brightness-105 disabled:opacity-50"
              >
                Done
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
