import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  Edit3,
  HelpCircle,
  KeyRound,
  Loader2,
  Lock,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  SkipForward,
  Terminal,
  Wrench,
  X,
  XCircle,
} from 'lucide-react';
import {
  DEFAULT_SELECTED_TOOL_IDS,
  SELECTABLE_TOOLS,
  scrubSensitiveStrings,
  type SelectableToolInfo,
} from '../shared/onboardingLogic';
import type {
  ConnectionCheckItem,
  OnboardingMode,
  OnboardingStageId,
  OnboardingStepState,
  ServerRecord,
} from '../shared/types';
import { useReconStore } from '../store/useReconStore';

interface StageMeta {
  id: OnboardingStageId;
  shortTitle: string;
  title: string;
  why: string;
}

const WIZARD_STAGES: StageMeta[] = [
  {
    id: 'A',
    shortTitle: 'Check connection',
    title: 'Stage A — Check the connection',
    why: 'Verifies network reachability, SSH host key trust, authentication, shell access, privileges, latency, and system resources.',
  },
  {
    id: 'B',
    shortTitle: 'Choose tools',
    title: 'Stage B — Choose what to install',
    why: 'Select which reconnaissance tools to install and whether to use Full setup (with sudo) or User-only setup (no root).',
  },
  {
    id: 'C',
    shortTitle: 'Root privileges',
    title: 'Stage C — Administrator privileges',
    why: 'Installing system packages and Go into /usr/local needs administrator rights. This is a one-time setup step.',
  },
  {
    id: 'D',
    shortTitle: 'Preflight check',
    title: 'Stage D — Preflight inspection',
    why: 'Inspects what is already installed on the server and checks disk space before making any changes.',
  },
  {
    id: 'E',
    shortTitle: 'Prerequisites',
    title: 'Stage E — Base packages',
    why: 'Installs required system utilities (curl, git, unzip, jq, build-essential, ca-certificates) via the OS package manager.',
  },
  {
    id: 'F',
    shortTitle: 'Install Go',
    title: 'Stage F — Official Go toolchain',
    why: 'Downloads the latest stable Go tarball from go.dev, verifies its SHA-256 checksum, and configures PATH.',
  },
  {
    id: 'G',
    shortTitle: 'Recon tools',
    title: 'Stage G — Install recon tools',
    why: 'Installs each selected tool as your normal user using official Go or uv recipes and verifies every binary.',
  },
  {
    id: 'H',
    shortTitle: 'Verify & finish',
    title: 'Stage H — Verify & finish',
    why: 'Runs fresh version checks in a clean non-interactive SSH session and writes ~/reconflow/manifest.json.',
  },
];

const TROUBLESHOOTING_ITEMS: { id: string; title: string; detail: string }[] = [
  {
    id: 'permission_denied',
    title: 'Permission denied / SSH auth rejected',
    detail:
      'Confirm the SSH username (e.g. ubuntu, debian, root), verify the public key is in ~/.ssh/authorized_keys with chmod 600, or provide the key passphrase in Edit creds.',
  },
  {
    id: 'port_closed',
    title: 'Port closed / connection timed out',
    detail:
      'Check your cloud security group / firewall (UFW, iptables, AWS SG) allows inbound TCP on the SSH port (default 22) and sshd is running.',
  },
  {
    id: 'host_key_changed',
    title: 'Host key changed (blocked)',
    detail:
      'ReconFlow blocks connections when a previously trusted server presents a different SSH host key to protect against man-in-the-middle attacks. If you rebuilt the VPS, remove and re-add the server after verifying its new fingerprint out-of-band.',
  },
  {
    id: 'no_sudo',
    title: 'No sudo / user not in sudoers',
    detail:
      'Switch to User-only setup (no root). ReconFlow installs Go into ~/.local/go, Go tools into ~/go/bin, and Python tools into ~/.local/share/<tool> with launchers in ~/.local/bin, and updates ~/.profile and ~/.bashrc. Open a new login shell to run tools manually; ReconFlow sets PATH automatically.',
  },
  {
    id: 'no_internet',
    title: 'No outbound HTTPS / firewall blocking downloads',
    detail:
      'Tool installation needs outbound HTTPS (443) to github.com, go.dev, proxy.golang.org, and raw.githubusercontent.com. Check egress firewall rules or proxy settings on the VPS.',
  },
  {
    id: 'dpkg_lock',
    title: 'dpkg / apt lock held by another process',
    detail:
      'Ubuntu unattended-upgrades often holds the apt lock right after boot. ReconFlow automatically waits up to 120 seconds with DPkg::Lock::Timeout=120 before failing.',
  },
];

function formatElapsed(startedAt?: string | null, durationMs?: number | null): string {
  if (typeof durationMs === 'number' && durationMs >= 0) {
    if (durationMs < 1000) return `${durationMs} ms`;
    return `${(durationMs / 1000).toFixed(1)} s`;
  }
  if (!startedAt) return '';
  const diff = Math.max(0, Date.now() - Date.parse(startedAt));
  return `${Math.floor(diff / 1000)} s`;
}

function phaseLabel(phase?: OnboardingStepState['phase']): string | null {
  switch (phase) {
    case 'downloading':
      return 'Downloading';
    case 'compiling':
      return 'Compiling';
    case 'installing':
      return 'Installing';
    case 'verifying':
      return 'Verifying';
    default:
      return null;
  }
}

export function ServerOnboardingWizard({
  server,
  onClose,
  onEditCreds,
}: {
  server: ServerRecord;
  onClose: () => void;
  onEditCreds: (srv: ServerRecord) => void;
}) {
  const backendAvailable = useReconStore((s) => s.backendAvailable);
  const connectionReport = useReconStore((s) => s.connectionReports[server.id] ?? null);
  const preflightReport = useReconStore((s) => s.preflightReports[server.id] ?? null);
  const session = useReconStore((s) => s.onboardingSessions[server.id] ?? null);
  const isCheckingConnection = useReconStore((s) => s.connectionCheckingId === server.id);
  const isCheckingPreflight = useReconStore((s) => s.preflightCheckingId === server.id);

  const runConnectionCheck = useReconStore((s) => s.runConnectionCheck);
  const runPreflightCheck = useReconStore((s) => s.runPreflightCheck);
  const startGuidedOnboarding = useReconStore((s) => s.startGuidedOnboarding);
  const submitOnboardingSudo = useReconStore((s) => s.submitOnboardingSudo);
  const skipOnboardingStep = useReconStore((s) => s.skipOnboardingStep);
  const fetchManualSetupScript = useReconStore((s) => s.fetchManualSetupScript);
  const setToast = useReconStore((s) => s.setToast);
  const setView = useReconStore((s) => s.setView);
  const workflow = useReconStore((s) => s.workflow);

  const [uiStage, setUiStage] = useState<OnboardingStageId>('A');
  const [selectedTools, setSelectedTools] = useState<SelectableToolInfo['id'][]>([
    ...DEFAULT_SELECTED_TOOL_IDS,
  ]);
  const [mode, setMode] = useState<OnboardingMode>('full');
  const [modeManuallyPicked, setModeManuallyPicked] = useState(false);
  const [upgradeTools, setUpgradeTools] = useState<string[]>([]);
  const [sudoPasswordInput, setSudoPasswordInput] = useState('');
  const [useSshPasswordForSudo, setUseSshPasswordForSudo] = useState(false);
  const [sudoSubmitting, setSudoSubmitting] = useState(false);
  const [sudoInlineError, setSudoInlineError] = useState<string | null>(null);
  const [sudoNotInSudoers, setSudoNotInSudoers] = useState(false);
  const [expandedLogs, setExpandedLogs] = useState<Record<string, boolean>>({});
  const [helpOpen, setHelpOpen] = useState(false);
  const [manualScriptPreview, setManualScriptPreview] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [, setTick] = useState(0);

  // Live 1-second timer while an onboarding step is running
  useEffect(() => {
    if (session?.status !== 'running') return;
    const timer = window.setInterval(() => setTick((t) => t + 1), 1000);
    return () => window.clearInterval(timer);
  }, [session?.status]);

  // Escape to close when not actively running a sudo submission
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !sudoSubmitting) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [sudoSubmitting, onClose]);

  const effectivePrivilege =
    connectionReport?.privilegeLevel ?? session?.privilegeLevel ?? server.privilegeLevel ?? 'unknown';

  // Auto-select User-only mode when server has no sudo
  useEffect(() => {
    if (!modeManuallyPicked && effectivePrivilege === 'no_sudo') {
      setMode('user_only');
    }
  }, [effectivePrivilege, modeManuallyPicked]);

  // Sync wizard view with active backend session transitions
  useEffect(() => {
    if (!session) return;
    if (session.status === 'waiting_sudo') {
      setUiStage('C');
    } else if (session.status === 'running') {
      if (session.activeStage === 'E' || session.activeStage === 'F' || session.activeStage === 'G') {
        setUiStage(session.activeStage);
      } else if (session.activeStage === 'H') {
        setUiStage('H');
      }
    } else if (session.status === 'done') {
      setUiStage('H');
    }
  }, [session?.status, session?.activeStage]);

  const needsSudoPrompt = mode === 'full' && effectivePrivilege === 'password_sudo';

  const copyText = async (id: string, text: string, label: string) => {
    let copied = false;
    try {
      await navigator.clipboard.writeText(text);
      copied = true;
    } catch {
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        copied = document.execCommand('copy');
        document.body.removeChild(ta);
      } catch {
        copied = false;
      }
    }
    if (copied) {
      setCopiedId(id);
      setToast({ kind: 'ok', message: `Copied ${label}` });
      window.setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 2000);
    } else {
      setToast({ kind: 'info', message: `Preview ready — select and copy ${label} below` });
    }
  };

  const toggleTool = (toolId: SelectableToolInfo['id']) => {
    setSelectedTools((prev) => {
      const exists = prev.includes(toolId);
      const next = exists ? prev.filter((id) => id !== toolId) : [...prev, toolId];
      // Ensure Go toolchain stays selected if any Go tool is selected
      const anyGoTool = next.some((id) => {
        const meta = SELECTABLE_TOOLS.find((t) => t.id === id);
        return meta?.category === 'go_tool';
      });
      if (anyGoTool && !next.includes('go')) {
        return ['go', ...next];
      }
      return next;
    });
  };

  const toggleUpgradeTool = (toolId: string) => {
    setUpgradeTools((prev) => (prev.includes(toolId) ? prev.filter((id) => id !== toolId) : [...prev, toolId]));
  };

  const handleProceedToPreflight = async () => {
    setUiStage('D');
    await runPreflightCheck(server.id, {
      mode,
      selectedTools,
      upgradeTools,
    });
  };

  const handleLaunchInstallation = async (opts?: {
    overrideMode?: OnboardingMode;
    sudoPassword?: string;
    useSshPassword?: boolean;
    fromStepIndex?: number;
  }) => {
    const activeMode = opts?.overrideMode ?? mode;
    setSudoInlineError(null);
    setSudoNotInSudoers(false);

    if (
      activeMode === 'full' &&
      effectivePrivilege === 'password_sudo' &&
      !opts?.sudoPassword &&
      !opts?.useSshPassword &&
      opts?.fromStepIndex === undefined
    ) {
      setUiStage('C');
      return;
    }

    await startGuidedOnboarding(server.id, {
      mode: activeMode,
      selectedTools,
      upgradeTools,
      sudoPassword: opts?.sudoPassword,
      useSshPasswordForSudo: opts?.useSshPassword,
      fromStepIndex: opts?.fromStepIndex ?? 0,
      acceptNewHostKey: true,
    });
    setSudoPasswordInput('');
    setUiStage('E');
  };

  const handleSubmitSudo = async (e: React.FormEvent) => {
    e.preventDefault();
    setSudoSubmitting(true);
    setSudoInlineError(null);
    const enteredPassword = sudoPasswordInput;
    const reuseSsh = useSshPasswordForSudo;
    // Clear UI state immediately so plaintext password never lingers in React state
    setSudoPasswordInput('');

    try {
      if (session?.status === 'waiting_sudo') {
        const res = await submitOnboardingSudo(server.id, {
          sudoPassword: reuseSsh ? undefined : enteredPassword,
          useSshPassword: reuseSsh,
        });
        if (!res.ok) {
          setSudoInlineError(res.message);
          setSudoNotInSudoers(res.status === 'not_in_sudoers');
        } else {
          setUiStage('E');
        }
      } else {
        await handleLaunchInstallation({
          sudoPassword: reuseSsh ? undefined : enteredPassword,
          useSshPassword: reuseSsh,
        });
      }
    } catch (err) {
      setSudoInlineError(err instanceof Error ? err.message : 'Sudo verification failed');
    } finally {
      setSudoSubmitting(false);
    }
  };

  const handleDownloadFullLog = () => {
    const lines: string[] = [
      `ReconFlow Server Setup Log — ${server.name} (${server.username}@${server.host}:${server.port})`,
      `Generated: ${new Date().toISOString()}`,
      `Mode: ${session?.mode ?? mode}`,
      `Privilege level: ${effectivePrivilege}`,
      '',
    ];
    if (connectionReport) {
      lines.push('=== Stage A: Connection Check ===');
      for (const c of connectionReport.checks) {
        lines.push(`[${c.status.toUpperCase()}] ${c.label}: ${c.summary}`);
        if (c.reason) lines.push(`  Reason: ${c.reason}`);
      }
      lines.push('');
    }
    if (session) {
      lines.push('=== Installation Steps ===');
      for (const st of session.steps) {
        lines.push(`\n--- Stage ${st.stage}: ${st.title} [${st.status}] (exit=${st.exitCode ?? 'n/a'}) ---`);
        lines.push(`Summary: ${st.summary}`);
        if (st.reason) lines.push(`Reason: ${st.reason}`);
        if (st.fixHint) lines.push(`Fix hint: ${st.fixHint}`);
        if (st.logs.length > 0) {
          lines.push(...st.logs);
        }
      }
    }
    const content = scrubSensitiveStrings(lines.join('\n'), []);
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `reconflow-setup-${server.name.replace(/[^a-z0-9._-]+/gi, '_')}.log`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleCopyManualScript = async () => {
    try {
      const script = await fetchManualSetupScript(server.id, mode);
      setManualScriptPreview(script);
      await copyText('manual-script', script, 'manual setup script');
    } catch (err) {
      setToast({ kind: 'err', message: err instanceof Error ? err.message : 'Could not build manual script' });
    }
  };

  const handleCopyDiagnostics = async () => {
    const failedStep = session?.steps.find((s) => s.status === 'failed');
    const diagLines = [
      '=== ReconFlow Diagnostics (Redacted) ===',
      `Timestamp: ${new Date().toISOString()}`,
      `Server: ${server.name} (${server.username}@${server.host}:${server.port})`,
      `OS: ${connectionReport?.system?.osInfo ?? server.osInfo ?? 'unknown'}`,
      `Arch: ${connectionReport?.system?.arch ?? server.arch ?? 'unknown'}`,
      `Package manager: ${connectionReport?.system?.packageManager ?? server.packageManager ?? 'unknown'}`,
      `Privilege level: ${effectivePrivilege}`,
      `Setup mode: ${session?.mode ?? mode}`,
      `Latency: ${connectionReport?.latency ? `${connectionReport.latency.avgMs} ms (${connectionReport.latency.label})` : 'unknown'}`,
      `Stage A ok: ${connectionReport ? String(connectionReport.ok) : 'not run'}`,
      connectionReport?.failedCheckId ? `Stage A failed check: ${connectionReport.failedCheckId} — ${connectionReport.failureReason ?? ''}` : '',
      failedStep
        ? `Failed install step: [${failedStep.stage}] ${failedStep.title} (exit=${failedStep.exitCode ?? 'n/a'})\nReason: ${failedStep.reason ?? failedStep.summary}\nStderr tail:\n${(failedStep.stderrTail ?? failedStep.logs.slice(-20)).join('\n')}`
        : `Session status: ${session?.status ?? 'idle'}`,
    ].filter(Boolean);
    await copyText('diagnostics', scrubSensitiveStrings(diagLines.join('\n'), []), 'redacted diagnostics');
  };

  const stageStatus = useMemo((): Record<OnboardingStageId, 'pending' | 'running' | 'done' | 'failed' | 'waiting_sudo' | 'skipped'> => {
    const map: Record<OnboardingStageId, 'pending' | 'running' | 'done' | 'failed' | 'waiting_sudo' | 'skipped'> = {
      A: 'pending',
      B: 'pending',
      C: 'pending',
      D: 'pending',
      E: 'pending',
      F: 'pending',
      G: 'pending',
      H: 'pending',
    };

    if (isCheckingConnection) {
      map.A = 'running';
    } else if (connectionReport) {
      map.A = connectionReport.ok ? 'done' : 'failed';
    }

    if (uiStage !== 'A' && connectionReport?.ok) {
      map.B = 'done';
    } else if (uiStage === 'B') {
      map.B = 'running';
    }

    if (mode === 'user_only' || effectivePrivilege === 'root' || effectivePrivilege === 'passwordless_sudo') {
      map.C = 'skipped';
    } else if (session?.status === 'waiting_sudo') {
      map.C = 'waiting_sudo';
    } else if (session?.sudoPrompt?.status === 'verified') {
      map.C = 'done';
    } else if (session?.sudoPrompt?.status === 'rejected' || session?.sudoPrompt?.status === 'not_in_sudoers') {
      map.C = 'failed';
    } else if (uiStage === 'C') {
      map.C = 'running';
    }

    if (isCheckingPreflight) {
      map.D = 'running';
    } else if (preflightReport) {
      map.D = 'done';
    }

    if (session) {
      for (const stId of ['E', 'F', 'G', 'H'] as const) {
        const steps = session.steps.filter((s) => s.stage === stId);
        if (steps.length === 0) {
          map[stId] = 'skipped';
        } else if (steps.some((s) => s.status === 'running')) {
          map[stId] = 'running';
        } else if (steps.some((s) => s.status === 'waiting_sudo')) {
          map[stId] = 'waiting_sudo';
        } else if (steps.some((s) => s.status === 'failed')) {
          map[stId] = 'failed';
        } else if (steps.every((s) => s.status === 'done' || s.status === 'skipped')) {
          map[stId] = 'done';
        }
      }
    }

    return map;
  }, [isCheckingConnection, connectionReport, uiStage, mode, effectivePrivilege, session, isCheckingPreflight, preflightReport]);

  const currentStageMeta = WIZARD_STAGES.find((s) => s.id === uiStage) ?? WIZARD_STAGES[0]!;
  const installSteps = useMemo(() => session?.steps.filter((s) => ['E', 'F', 'G'].includes(s.stage)) ?? [], [session]);
  const verifyStep = useMemo(() => session?.steps.find((s) => s.stage === 'H') ?? null, [session]);

  const renderCheckIcon = (status: ConnectionCheckItem['status']) => {
    switch (status) {
      case 'passed':
        return <CheckCircle2 className="w-4 h-4 text-[var(--rf-ok)] shrink-0" aria-hidden="true" />;
      case 'failed':
        return <XCircle className="w-4 h-4 text-[var(--rf-bad)] shrink-0" aria-hidden="true" />;
      case 'waiting_confirm':
        return <ShieldAlert className="w-4 h-4 text-[var(--rf-warn)] shrink-0" aria-hidden="true" />;
      case 'running':
        return <Loader2 className="w-4 h-4 text-[var(--rf-accent)] animate-spin shrink-0" aria-hidden="true" />;
      default:
        return <span className="w-4 h-4 rounded-full border border-[var(--rf-line)] shrink-0 inline-block" aria-hidden="true" />;
    }
  };

  const renderStepCard = (step: OnboardingStepState) => {
    const isExpanded = Boolean(expandedLogs[step.id]);
    const phase = phaseLabel(step.phase);
    const isGoCompile = step.stage === 'G' && ['amass', 'nuclei', 'subfinder', 'httpx', 'gau'].includes(step.toolId ?? '');

    return (
      <div
        key={step.id}
        data-testid={`onboarding-step-${step.id}`}
        className={`rounded-md border p-3.5 transition-colors ${
          step.status === 'failed'
            ? 'border-[var(--rf-bad)]/60 bg-[var(--rf-bad)]/5'
            : step.status === 'running'
              ? 'border-[var(--rf-accent)]/70 bg-[var(--rf-panel)]'
              : step.status === 'blocked'
                ? 'border-[var(--rf-warn)]/40 bg-[var(--rf-bg)]/50 opacity-85'
                : 'border-[var(--rf-line)] bg-[var(--rf-bg)]'
        }`}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 flex-wrap">
              {step.status === 'done' && <CheckCircle2 className="w-4 h-4 text-[var(--rf-ok)] shrink-0" aria-hidden="true" />}
              {step.status === 'failed' && <XCircle className="w-4 h-4 text-[var(--rf-bad)] shrink-0" aria-hidden="true" />}
              {step.status === 'running' && <Loader2 className="w-4 h-4 text-[var(--rf-accent)] animate-spin shrink-0" aria-hidden="true" />}
              {step.status === 'waiting_sudo' && <Lock className="w-4 h-4 text-[var(--rf-warn)] shrink-0" aria-hidden="true" />}
              {step.status === 'blocked' && <AlertTriangle className="w-4 h-4 text-[var(--rf-warn)] shrink-0" aria-hidden="true" />}
              {step.status === 'skipped' && <SkipForward className="w-4 h-4 text-[var(--rf-mut)] shrink-0" aria-hidden="true" />}
              {step.status === 'pending' && <span className="w-3.5 h-3.5 rounded-full border border-[var(--rf-line)] shrink-0" aria-hidden="true" />}
              <span className="text-[13px] font-medium text-[var(--rf-fg)]">{step.title}</span>
              <span className="font-mono text-[10.5px] uppercase text-[var(--rf-mut)]">Stage {step.stage}</span>
            </div>
            <p className="mt-1 text-[12px] text-[var(--rf-mut)]">{step.why}</p>
          </div>

          <div className="shrink-0 text-right font-mono text-[11px] tabular-nums">
            <div
              className={
                step.status === 'done'
                  ? 'text-[var(--rf-ok)]'
                  : step.status === 'failed'
                    ? 'text-[var(--rf-bad)]'
                    : step.status === 'running'
                      ? 'text-[var(--rf-accent)]'
                      : step.status === 'blocked' || step.status === 'waiting_sudo'
                        ? 'text-[var(--rf-warn)]'
                        : 'text-[var(--rf-mut)]'
              }
            >
              {step.status === 'running' && phase ? phase : step.status.replace('_', ' ')}
            </div>
            {(step.durationMs !== null || step.startedAt) && (
              <div className="text-[10.5px] text-[var(--rf-mut)] mt-0.5">
                {formatElapsed(step.startedAt, step.durationMs)}
              </div>
            )}
          </div>
        </div>

        <div className="mt-2 flex items-center justify-between gap-2 text-[12px]">
          <span className="text-[var(--rf-fg)]">{step.summary}</span>
          {step.logs.length > 0 && (
            <button
              type="button"
              onClick={() => setExpandedLogs((prev) => ({ ...prev, [step.id]: !prev[step.id] }))}
              className="inline-flex items-center gap-1 font-mono text-[11px] text-[var(--rf-mut)] hover:text-[var(--rf-fg)] shrink-0"
            >
              {isExpanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
              {isExpanded ? 'Hide log' : `View log (${step.logs.length})`}
            </button>
          )}
        </div>

        {step.status === 'running' && isGoCompile && (
          <div className="mt-2 text-[11.5px] text-[var(--rf-mut)]">
            Compiling Go tools like amass or nuclei can take 2–5 minutes on small VPS instances. Live output is available in View log.
          </div>
        )}

        {step.status === 'failed' && (
          <div className="mt-3 space-y-2.5 border-t border-[var(--rf-bad)]/30 pt-2.5">
            {step.reason && (
              <div className="text-[12px] text-[var(--rf-bad)] font-medium">{step.reason}</div>
            )}
            {step.fixHint && (
              <div className="text-[12px] text-[var(--rf-fg)]">
                <span className="font-mono text-[11px] uppercase text-[var(--rf-mut)] mr-1.5">Fix:</span>
                {step.fixHint}
              </div>
            )}
            {step.stderrTail && step.stderrTail.length > 0 && (
              <div>
                <div className="font-mono text-[10.5px] uppercase text-[var(--rf-mut)] mb-1">
                  Last {step.stderrTail.length} lines of error output (exit {step.exitCode ?? '?'})
                </div>
                <pre className="max-h-40 overflow-y-auto rounded border border-[var(--rf-line)] bg-[var(--rf-code)] text-[var(--rf-code-fg)] p-2.5 font-mono text-[11px] whitespace-pre-wrap">
                  {step.stderrTail.join('\n')}
                </pre>
              </div>
            )}
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="button"
                onClick={() => void handleLaunchInstallation({ fromStepIndex: step.index })}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[12px] font-medium hover:brightness-105"
              >
                <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                Retry from this step
              </button>
              {step.canSkip && (
                <button
                  type="button"
                  onClick={() => void skipOnboardingStep(server.id, step.id)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[var(--rf-line)] bg-[var(--rf-panel)] text-[12px] text-[var(--rf-fg)] hover:border-[var(--rf-accent)]"
                >
                  <SkipForward className="w-3.5 h-3.5" aria-hidden="true" />
                  Skip this tool
                </button>
              )}
              {step.manualCommand && (
                <button
                  type="button"
                  onClick={() => void copyText(`cmd-${step.id}`, step.manualCommand!, 'manual commands')}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[var(--rf-line)] bg-[var(--rf-panel)] text-[12px] text-[var(--rf-fg)] hover:border-[var(--rf-accent)]"
                >
                  {copiedId === `cmd-${step.id}` ? (
                    <Check className="w-3.5 h-3.5 text-[var(--rf-ok)]" aria-hidden="true" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                  )}
                  Copy manual commands
                </button>
              )}
              <button
                type="button"
                onClick={handleDownloadFullLog}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[var(--rf-line)] bg-[var(--rf-panel)] text-[12px] text-[var(--rf-mut)] hover:text-[var(--rf-fg)]"
              >
                <Download className="w-3.5 h-3.5" aria-hidden="true" />
                Download full log
              </button>
            </div>
          </div>
        )}

        {isExpanded && step.logs.length > 0 && (
          <pre className="mt-2.5 max-h-48 overflow-y-auto rounded border border-[var(--rf-line)] bg-[var(--rf-code)] text-[var(--rf-code-fg)] p-2.5 font-mono text-[11px] whitespace-pre-wrap">
            {step.logs.join('\n')}
          </pre>
        )}
      </div>
    );
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-3 sm:p-5"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      role="dialog"
      aria-modal="true"
      aria-label={`Server setup wizard — ${server.name}`}
      data-testid="server-onboarding-wizard"
    >
      <div
        className="w-full max-w-5xl h-[88vh] max-h-[820px] flex flex-col rounded-lg border border-[var(--rf-line)] bg-[var(--rf-panel)] shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top Wizard Bar */}
        <div className="shrink-0 px-5 py-3.5 border-b border-[var(--rf-line)] flex items-center justify-between gap-3 bg-[var(--rf-bg)]">
          <div className="min-w-0">
            <div className="flex items-center gap-2.5 flex-wrap">
              <h2 className="text-[15px] font-semibold text-[var(--rf-fg)]">Server Setup Wizard</h2>
              <span className="font-mono text-[12px] text-[var(--rf-mut)] truncate">
                {server.name} · {server.username}@{server.host}:{server.port}
              </span>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setHelpOpen((v) => !v)}
              data-testid="wizard-help-toggle"
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border text-[12px] font-medium transition-colors ${
                helpOpen
                  ? 'border-[var(--rf-accent)] bg-[var(--rf-accent)]/10 text-[var(--rf-accent)]'
                  : 'border-[var(--rf-line)] bg-[var(--rf-panel)] text-[var(--rf-fg)] hover:border-[var(--rf-accent)]'
              }`}
            >
              <HelpCircle className="w-3.5 h-3.5" aria-hidden="true" />
              Need help?
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close setup wizard"
              className="p-1.5 rounded-md text-[var(--rf-mut)] hover:text-[var(--rf-fg)] hover:bg-[var(--rf-panel)]"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Main Split Body */}
        <div className="flex-1 min-h-0 flex overflow-hidden">
          {/* Left Stage Rail */}
          <nav
            aria-label="Onboarding stages"
            className="hidden md:flex w-[225px] shrink-0 flex-col border-r border-[var(--rf-line)] bg-[var(--rf-bg)]/60 p-3 overflow-y-auto"
          >
            <div className="font-mono text-[10.5px] uppercase tracking-wider text-[var(--rf-mut)] px-2 pb-2">
              Setup Stages
            </div>
            <div className="space-y-1">
              {WIZARD_STAGES.map((st) => {
                const status = stageStatus[st.id];
                const active = uiStage === st.id;
                const clickable =
                  st.id === 'A' ||
                  (st.id === 'B' && Boolean(connectionReport?.ok)) ||
                  (st.id === 'C' && Boolean(connectionReport?.ok) && needsSudoPrompt) ||
                  (st.id === 'D' && Boolean(connectionReport?.ok)) ||
                  ((st.id === 'E' || st.id === 'F' || st.id === 'G' || st.id === 'H') && Boolean(session));

                return (
                  <button
                    key={st.id}
                    type="button"
                    disabled={!clickable}
                    onClick={() => clickable && setUiStage(st.id)}
                    data-testid={`wizard-nav-${st.id}`}
                    className={`w-full text-left px-2.5 py-2 rounded-md border flex items-center justify-between gap-2 text-[12.5px] transition-colors ${
                      active
                        ? 'border-[var(--rf-accent)] bg-[var(--rf-panel)] text-[var(--rf-fg)] font-medium'
                        : clickable
                          ? 'border-transparent text-[var(--rf-fg)]/85 hover:bg-[var(--rf-panel)]/70'
                          : 'border-transparent text-[var(--rf-mut)]/60 cursor-not-allowed'
                    }`}
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <span className="font-mono text-[11px] w-4 text-[var(--rf-mut)] shrink-0">{st.id}</span>
                      <span className="truncate">{st.shortTitle}</span>
                    </span>
                    <span className="shrink-0">
                      {status === 'done' && <CheckCircle2 className="w-3.5 h-3.5 text-[var(--rf-ok)]" aria-hidden="true" />}
                      {status === 'failed' && <XCircle className="w-3.5 h-3.5 text-[var(--rf-bad)]" aria-hidden="true" />}
                      {status === 'running' && <Loader2 className="w-3.5 h-3.5 text-[var(--rf-accent)] animate-spin" aria-hidden="true" />}
                      {status === 'waiting_sudo' && <Lock className="w-3.5 h-3.5 text-[var(--rf-warn)]" aria-hidden="true" />}
                      {status === 'skipped' && <span className="font-mono text-[10px] text-[var(--rf-mut)]">skip</span>}
                    </span>
                  </button>
                );
              })}
            </div>

            <div className="mt-auto pt-4 border-t border-[var(--rf-line)] space-y-1.5">
              <button
                type="button"
                onClick={() => void handleCopyManualScript()}
                className="w-full inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-md border border-[var(--rf-line)] bg-[var(--rf-panel)] text-[11.5px] text-[var(--rf-fg)] hover:border-[var(--rf-accent)]"
              >
                <Terminal className="w-3.5 h-3.5" aria-hidden="true" />
                Copy manual script
              </button>
              <button
                type="button"
                onClick={() => void handleCopyDiagnostics()}
                className="w-full inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-md border border-[var(--rf-line)] bg-[var(--rf-panel)] text-[11.5px] text-[var(--rf-mut)] hover:text-[var(--rf-fg)]"
              >
                <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                Copy diagnostics
              </button>
            </div>
          </nav>

          {/* Center Main Panel */}
          <div className="flex-1 min-w-0 overflow-y-auto p-5 space-y-5">
            {/* Stage Header */}
            <div className="border-b border-[var(--rf-line)] pb-3.5">
              <h3 className="text-[16px] font-semibold text-[var(--rf-fg)]">{currentStageMeta.title}</h3>
              <p className="mt-1 text-[12.5px] text-[var(--rf-mut)]">{currentStageMeta.why}</p>
            </div>

            {/* Standalone / No-backend info banner */}
            {!backendAvailable && (
              <div className="rounded-md border border-[var(--rf-warn)]/50 bg-[var(--rf-warn)]/10 p-3.5 text-[12.5px] space-y-2">
                <div className="font-medium text-[var(--rf-fg)] flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 text-[var(--rf-warn)] shrink-0" aria-hidden="true" />
                  Live SSH checks require a ReconFlow Node backend
                </div>
                <p className="text-[var(--rf-mut)]">
                  Browsers cannot open raw TCP/SSH sockets directly. Connect your deployed ReconFlow Node server via{' '}
                  <code className="font-mono text-[11.5px] text-[var(--rf-fg)]">VITE_API_BASE_URL</code>, or copy the
                  idempotent manual setup script and run it on your VPS over SSH.
                </p>
                <div className="flex flex-wrap gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => void handleCopyManualScript()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[12px] font-medium"
                  >
                    <Terminal className="w-3.5 h-3.5" aria-hidden="true" />
                    Copy manual setup script
                  </button>
                  <button
                    type="button"
                    onClick={() => setHelpOpen(true)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[var(--rf-line)] bg-[var(--rf-panel)] text-[12px] text-[var(--rf-fg)]"
                  >
                    Open Need help?
                  </button>
                </div>
              </div>
            )}

            {/* ===================== STAGE A ===================== */}
            {uiStage === 'A' && (
              <div className="space-y-4" data-testid="wizard-stage-A">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="font-mono text-[11px] uppercase tracking-wider text-[var(--rf-mut)]">
                    8-point SSH connection verification
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={isCheckingConnection || !backendAvailable}
                      onClick={() => void runConnectionCheck(server.id, false)}
                      data-testid="wizard-run-check-btn"
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[12px] text-[var(--rf-fg)] hover:border-[var(--rf-accent)] disabled:opacity-50"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${isCheckingConnection ? 'animate-spin' : ''}`} aria-hidden="true" />
                      {isCheckingConnection ? 'Checking...' : connectionReport ? 'Re-run check' : 'Run connection check'}
                    </button>
                    <button
                      type="button"
                      onClick={() => onEditCreds(server)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[12px] text-[var(--rf-mut)] hover:text-[var(--rf-fg)]"
                    >
                      <Edit3 className="w-3.5 h-3.5" aria-hidden="true" />
                      Edit creds
                    </button>
                  </div>
                </div>

                {/* Success Card */}
                {connectionReport?.ok && (
                  <div
                    data-testid="wizard-connection-success-card"
                    className="rounded-md border border-[var(--rf-ok)]/50 bg-[var(--rf-ok)]/10 p-4 space-y-3"
                  >
                    <div className="flex items-start gap-2.5">
                      <ShieldCheck className="w-5 h-5 text-[var(--rf-ok)] shrink-0 mt-0.5" aria-hidden="true" />
                      <div className="min-w-0">
                        <div className="text-[13.5px] font-semibold text-[var(--rf-fg)]">Connection verified</div>
                        <p className="mt-1 text-[12.5px] text-[var(--rf-fg)]/90 leading-relaxed">
                          {connectionReport.successSummary}
                        </p>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2.5 pt-1">
                      <button
                        type="button"
                        onClick={() => setUiStage('B')}
                        data-testid="wizard-install-tools-btn"
                        className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-md bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[12.5px] font-medium hover:brightness-105"
                      >
                        Install tools
                        <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        onClick={onClose}
                        className="px-3.5 py-1.5 rounded-md border border-[var(--rf-line)] bg-[var(--rf-panel)] text-[12.5px] text-[var(--rf-mut)] hover:text-[var(--rf-fg)]"
                      >
                        Do this later
                      </button>
                    </div>
                  </div>
                )}

                {/* Host Key TOFU Confirmation Card */}
                {connectionReport?.requiresHostKeyTrust && !connectionReport.hostKeyChanged && (
                  <div
                    data-testid="wizard-tofu-card"
                    className="rounded-md border border-[var(--rf-warn)]/60 bg-[var(--rf-warn)]/10 p-4 space-y-3"
                  >
                    <div className="flex items-start gap-2.5">
                      <KeyRound className="w-5 h-5 text-[var(--rf-warn)] shrink-0 mt-0.5" aria-hidden="true" />
                      <div className="min-w-0">
                        <div className="text-[13.5px] font-semibold text-[var(--rf-fg)]">
                          Confirm SSH host key (trust on first use)
                        </div>
                        <p className="mt-1 text-[12.5px] text-[var(--rf-mut)]">
                          First time connecting to <code className="font-mono text-[var(--rf-fg)]">{server.host}</code>.
                          Confirm this SHA-256 fingerprint matches your VPS provider console before trusting it:
                        </p>
                        <div className="mt-2 rounded bg-[var(--rf-code)] text-[var(--rf-code-fg)] px-3 py-2 font-mono text-[12px] break-all">
                          {connectionReport.hostKeyFingerprint}
                        </div>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={isCheckingConnection}
                        onClick={() => void runConnectionCheck(server.id, true)}
                        data-testid="wizard-trust-hostkey-btn"
                        className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-md bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[12.5px] font-medium hover:brightness-105 disabled:opacity-50"
                      >
                        <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
                        Trust host key &amp; continue
                      </button>
                      <button
                        type="button"
                        onClick={onClose}
                        className="px-3 py-1.5 rounded-md border border-[var(--rf-line)] text-[12px] text-[var(--rf-mut)] hover:text-[var(--rf-fg)]"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}

                {/* Host Key Changed MITM Block Card */}
                {connectionReport?.hostKeyChanged && (
                  <div
                    data-testid="wizard-hostkey-changed-card"
                    className="rounded-md border border-[var(--rf-bad)]/70 bg-[var(--rf-bad)]/10 p-4 space-y-2.5"
                  >
                    <div className="flex items-start gap-2.5">
                      <ShieldAlert className="w-5 h-5 text-[var(--rf-bad)] shrink-0 mt-0.5" aria-hidden="true" />
                      <div className="min-w-0">
                        <div className="text-[13.5px] font-semibold text-[var(--rf-bad)]">
                          Connection blocked: SSH host key changed
                        </div>
                        <p className="mt-1 text-[12.5px] text-[var(--rf-fg)]">
                          The server presented a different host key than the one previously pinned. This can indicate a
                          man-in-the-middle attack or a rebuilt VPS. ReconFlow refused the connection for your safety.
                        </p>
                        <div className="mt-2 font-mono text-[11.5px] space-y-1 text-[var(--rf-mut)]">
                          <div>Expected: <span className="text-[var(--rf-fg)]">{connectionReport.expectedHostKeyFingerprint}</span></div>
                          <div>Received: <span className="text-[var(--rf-bad)]">{connectionReport.hostKeyFingerprint}</span></div>
                        </div>
                      </div>
                    </div>
                  </div>
                )}

                {/* Generic Failure Card */}
                {connectionReport &&
                  !connectionReport.ok &&
                  !connectionReport.requiresHostKeyTrust &&
                  !connectionReport.hostKeyChanged && (
                    <div
                      data-testid="wizard-connection-error-card"
                      className="rounded-md border border-[var(--rf-bad)]/60 bg-[var(--rf-bad)]/10 p-4 space-y-2.5"
                    >
                      <div className="text-[13px] font-semibold text-[var(--rf-bad)]">
                        {connectionReport.failureReason ?? 'Connection check failed'}
                      </div>
                      {connectionReport.failureFixHint && (
                        <p className="text-[12.5px] text-[var(--rf-fg)]">{connectionReport.failureFixHint}</p>
                      )}
                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => void runConnectionCheck(server.id, false)}
                          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[12px] font-medium"
                        >
                          <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                          Retry check
                        </button>
                        <button
                          type="button"
                          onClick={() => onEditCreds(server)}
                          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md border border-[var(--rf-line)] bg-[var(--rf-panel)] text-[12px] text-[var(--rf-fg)]"
                        >
                          <Edit3 className="w-3.5 h-3.5" aria-hidden="true" />
                          Edit credentials
                        </button>
                      </div>
                    </div>
                  )}

                {/* 8 Check Rows */}
                <div className="space-y-2">
                  {(connectionReport?.checks ?? [
                    { id: 'reachability', label: '1. Reachability', description: 'TCP connect (timeout 10 s)', status: isCheckingConnection ? 'running' : 'pending', summary: isCheckingConnection ? 'Testing TCP connection...' : 'Waiting to run' },
                    { id: 'ssh_handshake', label: '2. SSH handshake', description: 'Read banner and algorithms', status: 'pending', summary: 'Waiting' },
                    { id: 'host_key', label: '3. Host key', description: 'Verify or trust server fingerprint', status: 'pending', summary: 'Waiting' },
                    { id: 'authentication', label: '4. Authentication', description: 'Log in with key or password', status: 'pending', summary: 'Waiting' },
                    { id: 'shell_access', label: '5. Shell access', description: 'Confirm working shell, UID, and groups', status: 'pending', summary: 'Waiting' },
                    { id: 'privileges', label: '6. Privileges', description: 'Detect root, passwordless sudo, password sudo, or no sudo', status: 'pending', summary: 'Waiting' },
                    { id: 'latency', label: '7. Latency', description: '5 SSH round trips (min / avg / max)', status: 'pending', summary: 'Waiting' },
                    { id: 'system_info', label: '8. System info & outbound HTTPS', description: 'OS, arch, disk, RAM, and GitHub/Go reachability', status: 'pending', summary: 'Waiting' },
                  ] as ConnectionCheckItem[]).map((chk) => (
                    <div
                      key={chk.id}
                      data-testid={`connection-check-${chk.id}`}
                      className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-3.5 py-2.5 flex items-start justify-between gap-3"
                    >
                      <div className="flex items-start gap-2.5 min-w-0">
                        <div className="mt-0.5">{renderCheckIcon(chk.status)}</div>
                        <div className="min-w-0">
                          <div className="text-[12.5px] font-medium text-[var(--rf-fg)]">{chk.label}</div>
                          <div className="text-[12px] text-[var(--rf-mut)] mt-0.5">{chk.summary}</div>
                          {chk.reason && <div className="text-[11.5px] text-[var(--rf-bad)] mt-1">{chk.reason}</div>}
                          {chk.fixHint && <div className="text-[11.5px] text-[var(--rf-fg)]/85 mt-0.5">{chk.fixHint}</div>}
                        </div>
                      </div>
                      {typeof chk.durationMs === 'number' && (
                        <span className="font-mono text-[11px] text-[var(--rf-mut)] tabular-nums shrink-0">
                          {chk.durationMs} ms
                        </span>
                      )}
                    </div>
                  ))}
                </div>

                {/* Outbound HTTPS Matrix */}
                {connectionReport?.system?.outbound && connectionReport.system.outbound.length > 0 && (
                  <div className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] p-3">
                    <div className="font-mono text-[10.5px] uppercase text-[var(--rf-mut)] mb-2">
                      Outbound HTTPS reachability
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 font-mono text-[11.5px]">
                      {connectionReport.system.outbound.map((o) => (
                        <div
                          key={o.host}
                          className="flex items-center gap-1.5 rounded border border-[var(--rf-line)] bg-[var(--rf-panel)] px-2.5 py-1.5"
                        >
                          {o.ok ? (
                            <CheckCircle2 className="w-3.5 h-3.5 text-[var(--rf-ok)] shrink-0" aria-hidden="true" />
                          ) : (
                            <XCircle className="w-3.5 h-3.5 text-[var(--rf-bad)] shrink-0" aria-hidden="true" />
                          )}
                          <span className="truncate text-[var(--rf-fg)]">{o.host}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* ===================== STAGE B ===================== */}
            {uiStage === 'B' && (
              <div className="space-y-5" data-testid="wizard-stage-B">
                {/* Setup Mode Selector */}
                <div className="space-y-2">
                  <div className="font-mono text-[11px] uppercase tracking-wider text-[var(--rf-mut)]">
                    Setup mode
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <button
                      type="button"
                      onClick={() => {
                        setMode('full');
                        setModeManuallyPicked(true);
                      }}
                      disabled={effectivePrivilege === 'no_sudo'}
                      data-testid="wizard-mode-full"
                      className={`text-left rounded-md border p-3.5 transition-colors ${
                        mode === 'full'
                          ? 'border-[var(--rf-accent)] bg-[var(--rf-bg)]'
                          : 'border-[var(--rf-line)] bg-[var(--rf-bg)]/50 hover:border-[var(--rf-mut)]'
                      } disabled:opacity-50 disabled:cursor-not-allowed`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[13px] font-semibold text-[var(--rf-fg)]">Full setup (recommended)</span>
                        {mode === 'full' && <CheckCircle2 className="w-4 h-4 text-[var(--rf-accent)]" />}
                      </div>
                      <p className="mt-1 text-[12px] text-[var(--rf-mut)]">
                        Installs base packages via package manager and Go into <code className="font-mono">/usr/local/go</code>.
                        {effectivePrivilege === 'password_sudo' && ' Will ask once for your sudo password.'}
                        {effectivePrivilege === 'no_sudo' && ' Unavailable: user has no sudo.'}
                      </p>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setMode('user_only');
                        setModeManuallyPicked(true);
                      }}
                      data-testid="wizard-mode-user-only"
                      className={`text-left rounded-md border p-3.5 transition-colors ${
                        mode === 'user_only'
                          ? 'border-[var(--rf-accent)] bg-[var(--rf-bg)]'
                          : 'border-[var(--rf-line)] bg-[var(--rf-bg)]/50 hover:border-[var(--rf-mut)]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[13px] font-semibold text-[var(--rf-fg)]">User-only setup (no root)</span>
                        {mode === 'user_only' && <CheckCircle2 className="w-4 h-4 text-[var(--rf-accent)]" />}
                      </div>
                      <p className="mt-1 text-[12px] text-[var(--rf-mut)]">
                        Installs Go into <code className="font-mono">~/.local/go</code>, Go tools into{' '}
                        <code className="font-mono">~/go/bin</code>, and Python tools via <code className="font-mono">uv</code>{' '}
                        with zero root privileges.
                      </p>
                    </button>
                  </div>
                </div>

                {/* Tool Checklist */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-[11px] uppercase tracking-wider text-[var(--rf-mut)]">
                      Components to install ({selectedTools.length}/{SELECTABLE_TOOLS.length})
                    </span>
                    <button
                      type="button"
                      onClick={() => setSelectedTools([...DEFAULT_SELECTED_TOOL_IDS])}
                      className="text-[11.5px] text-[var(--rf-accent)] hover:underline"
                    >
                      Select all
                    </button>
                  </div>
                  <div className="divide-y divide-[var(--rf-line)] rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)]">
                    {SELECTABLE_TOOLS.map((tool) => {
                      const checked = selectedTools.includes(tool.id);
                      return (
                        <label
                          key={tool.id}
                          className="flex items-start gap-3 px-3.5 py-2.5 cursor-pointer hover:bg-[var(--rf-panel)]/50"
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleTool(tool.id)}
                            className="mt-1 accent-[var(--rf-accent)]"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center justify-between gap-2 flex-wrap">
                              <span className="font-mono text-[12.5px] font-medium text-[var(--rf-fg)]">
                                {tool.label}
                              </span>
                              <span className="font-mono text-[11px] text-[var(--rf-mut)] tabular-nums">
                                {tool.sizeEstimate} · {tool.timeEstimate}
                              </span>
                            </div>
                            <div className="text-[12px] text-[var(--rf-mut)] mt-0.5">{tool.purpose}</div>
                          </div>
                        </label>
                      );
                    })}
                  </div>
                </div>

                <div className="flex items-center justify-between pt-2 border-t border-[var(--rf-line)]">
                  <button
                    type="button"
                    onClick={() => setUiStage('A')}
                    className="px-3.5 py-1.5 rounded-md border border-[var(--rf-line)] text-[12.5px] text-[var(--rf-mut)] hover:text-[var(--rf-fg)]"
                  >
                    Back
                  </button>
                  <button
                    type="button"
                    disabled={selectedTools.length === 0 || isCheckingPreflight}
                    onClick={() => void handleProceedToPreflight()}
                    data-testid="wizard-run-preflight-btn"
                    className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-md bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[12.5px] font-medium hover:brightness-105 disabled:opacity-50"
                  >
                    Run preflight check
                    <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                </div>
              </div>
            )}

            {/* ===================== STAGE C (SUDO MODAL / PANEL) ===================== */}
            {uiStage === 'C' && (
              <div className="space-y-4" data-testid="wizard-stage-C">
                <div className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] p-4 space-y-2.5 text-[12.5px]">
                  <div className="flex items-start gap-2.5">
                    <Lock className="w-4 h-4 text-[var(--rf-accent)] shrink-0 mt-0.5" aria-hidden="true" />
                    <div className="space-y-1.5">
                      <p className="text-[var(--rf-fg)] font-medium">
                        Installing system packages and Go into /usr/local needs administrator rights. This is a one-time setup step.
                      </p>
                      <p className="text-[var(--rf-mut)]">
                        Your sudo password is held only in server RAM during this setup run, sent over SSH stdin via{' '}
                        <code className="font-mono text-[11.5px] text-[var(--rf-fg)]">sudo -S -p &apos;&apos;</code>, scrubbed
                        from all logs, never saved to the database, and zeroed immediately when setup finishes. ReconFlow never
                        modifies <code className="font-mono text-[11.5px]">/etc/sudoers</code> and runs all recon tool installs
                        as your normal user.
                      </p>
                    </div>
                  </div>
                </div>

                {(sudoInlineError || session?.sudoPrompt?.message) && (
                  <div
                    data-testid="wizard-sudo-error"
                    className="rounded-md border border-[var(--rf-bad)]/60 bg-[var(--rf-bad)]/10 p-3 text-[12.5px] text-[var(--rf-bad)] space-y-2"
                  >
                    <div>{sudoInlineError ?? session?.sudoPrompt?.message}</div>
                    {(sudoNotInSudoers || session?.sudoPrompt?.status === 'not_in_sudoers') && (
                      <button
                        type="button"
                        onClick={() => {
                          setMode('user_only');
                          setModeManuallyPicked(true);
                          void handleLaunchInstallation({ overrideMode: 'user_only' });
                        }}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[12px] font-medium"
                      >
                        Switch to User-only setup (no root)
                      </button>
                    )}
                  </div>
                )}

                <form onSubmit={(e) => void handleSubmitSudo(e)} className="space-y-3.5" autoComplete="off">
                  {server.authType === 'password' && (
                    <label className="flex items-center gap-2 text-[12.5px] text-[var(--rf-fg)] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={useSshPasswordForSudo}
                        onChange={(e) => setUseSshPasswordForSudo(e.target.checked)}
                        data-testid="wizard-use-ssh-pass-checkbox"
                        className="accent-[var(--rf-accent)]"
                      />
                      Use my SSH password for sudo too
                    </label>
                  )}

                  {!useSshPasswordForSudo && (
                    <label className="block text-[12px] text-[var(--rf-mut)]">
                      Sudo password for <span className="font-mono text-[var(--rf-fg)]">{server.username}@{server.host}</span>
                      <input
                        type="password"
                        required
                        autoFocus
                        autoComplete="new-password"
                        value={sudoPasswordInput}
                        onChange={(e) => setSudoPasswordInput(e.target.value)}
                        placeholder="Enter sudo password"
                        data-testid="wizard-sudo-password-input"
                        className="mt-1.5 block w-full max-w-md rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-3 py-2 font-mono text-[12.5px] text-[var(--rf-fg)]"
                      />
                    </label>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[var(--rf-line)]">
                    <button
                      type="button"
                      onClick={() => {
                        setMode('user_only');
                        setModeManuallyPicked(true);
                        void handleLaunchInstallation({ overrideMode: 'user_only' });
                      }}
                      className="px-3.5 py-1.5 rounded-md border border-[var(--rf-line)] text-[12px] text-[var(--rf-mut)] hover:text-[var(--rf-fg)]"
                    >
                      Switch to User-only setup (no root)
                    </button>

                    <button
                      type="submit"
                      disabled={sudoSubmitting || (!useSshPasswordForSudo && !sudoPasswordInput)}
                      data-testid="wizard-sudo-submit-btn"
                      className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-md bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[12.5px] font-medium hover:brightness-105 disabled:opacity-50"
                    >
                      {sudoSubmitting ? (
                        <>
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          Verifying sudo...
                        </>
                      ) : (
                        <>
                          Verify &amp; start installation
                          <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
                        </>
                      )}
                    </button>
                  </div>
                </form>
              </div>
            )}

            {/* ===================== STAGE D (PREFLIGHT) ===================== */}
            {uiStage === 'D' && (
              <div className="space-y-4" data-testid="wizard-stage-D">
                {isCheckingPreflight ? (
                  <div className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] p-6 flex items-center gap-3 text-[13px] text-[var(--rf-mut)]">
                    <Loader2 className="w-4 h-4 text-[var(--rf-accent)] animate-spin" />
                    Inspecting installed prerequisites, Go toolchain, disk space, and recon tools...
                  </div>
                ) : preflightReport ? (
                  <>
                    <div className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] overflow-hidden">
                      <table className="w-full text-left border-collapse text-[12px]">
                        <thead>
                          <tr className="border-b border-[var(--rf-line)] font-mono text-[10.5px] uppercase text-[var(--rf-mut)]">
                            <th className="py-2 px-3">Component</th>
                            <th className="py-2 px-3">Detected</th>
                            <th className="py-2 px-3">Plan</th>
                            <th className="py-2 px-3 text-right">Upgrade</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[var(--rf-line)]">
                          {preflightReport.items.map((item) => {
                            const canUpgrade =
                              item.installed && (item.category === 'tool' || item.category === 'toolchain');
                            const toolKey = item.id.replace(/^tool_/, '');
                            return (
                              <tr key={item.id}>
                                <td className="py-2 px-3">
                                  <div className="font-mono text-[var(--rf-fg)]">{item.label}</div>
                                  {item.detail && <div className="text-[11px] text-[var(--rf-mut)]">{item.detail}</div>}
                                </td>
                                <td className="py-2 px-3 font-mono text-[11.5px] text-[var(--rf-mut)]">
                                  {item.currentVersion ?? 'not installed'}
                                </td>
                                <td className="py-2 px-3 font-mono text-[11px]">
                                  {item.action === 'already_installed' && (
                                    <span className="text-[var(--rf-ok)]">Already installed</span>
                                  )}
                                  {item.action === 'will_install' && (
                                    <span className="text-[var(--rf-accent)]">Will install</span>
                                  )}
                                  {item.action === 'will_skip' && (
                                    <span className="text-[var(--rf-mut)]">Will skip</span>
                                  )}
                                  {item.action === 'warning' && (
                                    <span className="text-[var(--rf-warn)]">Warning</span>
                                  )}
                                </td>
                                <td className="py-2 px-3 text-right">
                                  {canUpgrade ? (
                                    <label className="inline-flex items-center gap-1.5 text-[11px] text-[var(--rf-mut)] cursor-pointer">
                                      <input
                                        type="checkbox"
                                        checked={upgradeTools.includes(toolKey)}
                                        onChange={() => toggleUpgradeTool(toolKey)}
                                        className="accent-[var(--rf-accent)]"
                                      />
                                      Upgrade
                                    </label>
                                  ) : (
                                    <span className="text-[var(--rf-mut)]">—</span>
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>

                    <div className="flex items-center justify-between pt-2 border-t border-[var(--rf-line)]">
                      <button
                        type="button"
                        onClick={() => setUiStage('B')}
                        className="px-3.5 py-1.5 rounded-md border border-[var(--rf-line)] text-[12.5px] text-[var(--rf-mut)] hover:text-[var(--rf-fg)]"
                      >
                        Back
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleLaunchInstallation()}
                        data-testid="wizard-start-install-btn"
                        className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-md bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[12.5px] font-medium hover:brightness-105"
                      >
                        {needsSudoPrompt ? 'Continue to sudo verification' : 'Start installation'}
                        <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  </>
                ) : (
                  <div className="text-[12.5px] text-[var(--rf-mut)]">
                    Preflight has not run yet.{' '}
                    <button
                      type="button"
                      onClick={() => void handleProceedToPreflight()}
                      className="text-[var(--rf-accent)] underline"
                    >
                      Run now
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* ===================== STAGES E, F, G (INSTALL EXECUTION) ===================== */}
            {(uiStage === 'E' || uiStage === 'F' || uiStage === 'G') && (
              <div className="space-y-3" data-testid="wizard-stage-install">
                <div className="flex items-center justify-between gap-2">
                  <div className="font-mono text-[11px] uppercase tracking-wider text-[var(--rf-mut)]">
                    Installation progress ({session?.status ?? 'idle'})
                  </div>
                  <button
                    type="button"
                    onClick={handleDownloadFullLog}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded border border-[var(--rf-line)] text-[11.5px] text-[var(--rf-mut)] hover:text-[var(--rf-fg)]"
                  >
                    <Download className="w-3.5 h-3.5" aria-hidden="true" />
                    Download full log
                  </button>
                </div>

                {installSteps.length === 0 ? (
                  <div className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] p-5 text-[12.5px] text-[var(--rf-mut)] flex items-center gap-2">
                    <Loader2 className="w-4 h-4 animate-spin text-[var(--rf-accent)]" />
                    Preparing installation steps...
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {installSteps.map((step) => renderStepCard(step))}
                    {verifyStep && renderStepCard(verifyStep)}
                  </div>
                )}
              </div>
            )}

            {/* ===================== STAGE H (VERIFY & FINISH) ===================== */}
            {uiStage === 'H' && (
              <div className="space-y-4" data-testid="wizard-stage-H">
                {session?.status === 'done' ? (
                  <div className="rounded-md border border-[var(--rf-ok)]/50 bg-[var(--rf-ok)]/10 p-4 space-y-3">
                    <div className="flex items-start gap-2.5">
                      <CheckCircle2 className="w-5 h-5 text-[var(--rf-ok)] shrink-0 mt-0.5" aria-hidden="true" />
                      <div>
                        <div className="text-[14px] font-semibold text-[var(--rf-fg)]">
                          Setup complete. You can now add nodes that use this server.
                        </div>
                        <p className="mt-1 text-[12.5px] text-[var(--rf-mut)]">
                          Manifest saved to <code className="font-mono text-[var(--rf-fg)]">~/reconflow/manifest.json</code> on{' '}
                          <span className="font-mono text-[var(--rf-fg)]">{server.username}@{server.host}</span>.
                        </p>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2.5">
                      <button
                        type="button"
                        onClick={() => {
                          onClose();
                          setView(workflow ? 'workflow' : 'workspace');
                        }}
                        data-testid="wizard-open-workflow-btn"
                        className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-md bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[12.5px] font-medium hover:brightness-105"
                      >
                        Open a workflow
                        <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        onClick={handleDownloadFullLog}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[var(--rf-line)] bg-[var(--rf-panel)] text-[12px] text-[var(--rf-fg)]"
                      >
                        <Download className="w-3.5 h-3.5" aria-hidden="true" />
                        Download log
                      </button>
                      <button
                        type="button"
                        onClick={onClose}
                        className="px-3 py-1.5 rounded-md border border-[var(--rf-line)] text-[12px] text-[var(--rf-mut)] hover:text-[var(--rf-fg)]"
                      >
                        Close
                      </button>
                    </div>
                  </div>
                ) : (
                  verifyStep && renderStepCard(verifyStep)
                )}

                {/* Health Report Table */}
                {session?.manifest && (
                  <div className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] overflow-hidden">
                    <div className="px-3.5 py-2.5 border-b border-[var(--rf-line)] flex items-center justify-between gap-2 font-mono text-[11px] text-[var(--rf-mut)]">
                      <span>HEALTH REPORT · ~/reconflow/manifest.json</span>
                      <span>
                        {session.manifest.os} ({session.manifest.arch}) · Go {session.manifest.goVersion ?? 'n/a'}
                      </span>
                    </div>
                    <div className="divide-y divide-[var(--rf-line)]">
                      {Object.entries(session.manifest.tools).map(([toolName, info]) => (
                        <div key={toolName} className="px-3.5 py-2 flex items-center justify-between gap-3 text-[12px]">
                          <div className="flex items-center gap-2 min-w-0">
                            {info.installed ? (
                              <CheckCircle2 className="w-4 h-4 text-[var(--rf-ok)] shrink-0" aria-hidden="true" />
                            ) : (
                              <Wrench className="w-4 h-4 text-[var(--rf-warn)] shrink-0" aria-hidden="true" />
                            )}
                            <span className="font-mono font-medium text-[var(--rf-fg)]">{toolName}</span>
                            <span className="font-mono text-[11px] text-[var(--rf-mut)] truncate">
                              {info.path ?? 'skipped / not installed'}
                            </span>
                          </div>
                          <span className={`font-mono text-[11.5px] shrink-0 ${info.installed ? 'text-[var(--rf-ok)]' : 'text-[var(--rf-warn)]'}`}>
                            {info.installed ? info.version ?? 'verified' : 'skipped'}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Skipped steps fix tips */}
                {session && session.steps.some((s) => s.status === 'skipped') && (
                  <div className="rounded-md border border-[var(--rf-warn)]/40 bg-[var(--rf-warn)]/5 p-3.5 space-y-1.5 text-[12px]">
                    <div className="font-medium text-[var(--rf-fg)]">Skipped tools</div>
                    {session.steps
                      .filter((s) => s.status === 'skipped')
                      .map((s) => (
                        <div key={s.id} className="text-[var(--rf-mut)]">
                          <span className="font-mono text-[var(--rf-fg)]">{s.title}</span> — You can install it later from
                          the Servers page or run its manual command over SSH.
                        </div>
                      ))}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Collapsible "Need help?" Panel */}
          {helpOpen && (
            <aside
              data-testid="wizard-help-panel"
              className="w-full sm:w-[320px] shrink-0 border-l border-[var(--rf-line)] bg-[var(--rf-bg)] p-4 overflow-y-auto space-y-4"
            >
              <div className="flex items-center justify-between">
                <h4 className="text-[13px] font-semibold text-[var(--rf-fg)]">Need help?</h4>
                <button
                  type="button"
                  onClick={() => setHelpOpen(false)}
                  aria-label="Close help panel"
                  className="text-[var(--rf-mut)] hover:text-[var(--rf-fg)]"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-panel)] p-3 space-y-1.5 text-[12px]">
                <div className="font-medium text-[var(--rf-fg)]">Why are permissions needed?</div>
                <p className="text-[var(--rf-mut)] leading-relaxed">
                  <strong>Full setup</strong> uses <code className="font-mono">sudo -S</code> only to install base OS
                  packages (curl, git, unzip, jq, build-essential) and extract Go into <code className="font-mono">/usr/local/go</code>.
                  All recon tools compile and run strictly as your normal user. If you have no sudo access,{' '}
                  <strong>User-only setup</strong> installs everything inside your home directory.
                </p>
              </div>

              <div className="space-y-2">
                <div className="font-mono text-[10.5px] uppercase tracking-wider text-[var(--rf-mut)]">
                  Common issues &amp; fixes
                </div>
                <div className="space-y-1.5">
                  {TROUBLESHOOTING_ITEMS.map((item) => (
                    <details
                      key={item.id}
                      className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-panel)] px-3 py-2 text-[12px]"
                    >
                      <summary className="cursor-pointer font-medium text-[var(--rf-fg)]">{item.title}</summary>
                      <p className="mt-1.5 text-[var(--rf-mut)] leading-relaxed">{item.detail}</p>
                    </details>
                  ))}
                </div>
              </div>

              <div className="space-y-2 pt-2 border-t border-[var(--rf-line)]">
                <button
                  type="button"
                  onClick={() => void handleCopyManualScript()}
                  data-testid="help-copy-manual-script-btn"
                  className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-md bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[12px] font-medium hover:brightness-105"
                >
                  <Terminal className="w-3.5 h-3.5" aria-hidden="true" />
                  Copy manual setup script
                </button>
                <button
                  type="button"
                  onClick={() => void handleCopyDiagnostics()}
                  data-testid="help-copy-diagnostics-btn"
                  className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-md border border-[var(--rf-line)] bg-[var(--rf-panel)] text-[12px] text-[var(--rf-fg)] hover:border-[var(--rf-accent)]"
                >
                  <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                  Copy diagnostics (redacted)
                </button>
              </div>

              {manualScriptPreview && (
                <div className="space-y-1">
                  <div className="font-mono text-[10.5px] uppercase text-[var(--rf-mut)]">
                    Manual script preview
                  </div>
                  <pre className="max-h-48 overflow-y-auto rounded border border-[var(--rf-line)] bg-[var(--rf-code)] text-[var(--rf-code-fg)] p-2 font-mono text-[10.5px] whitespace-pre-wrap">
                    {manualScriptPreview}
                  </pre>
                </div>
              )}
            </aside>
          )}
        </div>
      </div>
    </div>
  );
}
