import { useEffect, useMemo, useRef, useState } from 'react';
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
  Lock,
  Minus,
  RefreshCw,
  RotateCcw,
  Server,
  Shield,
  Terminal,
  Wrench,
  X,
} from 'lucide-react';
import type { AllowlistedTool } from '../../packages/core/agentProtocol';
import { isSubtleCryptoAvailable } from '../client/cryptoVault';
import {
  loadCachedEnrollResponse,
  markServerSetupCompleted,
  saveCachedEnrollResponse,
  saveServerSetupDraft,
} from '../client/serverSetupDraft';
import { formatShortFingerprint } from '../client/signingVault';
import {
  canNavigateToStep,
  getLockedStepReason,
  getWizardStepStatus,
  TOTAL_WIZARD_STEPS,
  WIZARD_STEPS,
  type ServerSetupDraft,
  type WizardProgressSnapshot,
  type WizardStep,
  type WizardStepStatus,
} from '../shared/addServerWizardLogic';
import {
  buildAgentInstallCommands,
  classifyServerReachability,
} from '../shared/serverReachability';
import {
  evaluateToolDependencies,
  type AgentDependencySnapshot,
} from '../shared/toolDependencies';
import { cleanToolVersion } from '../shared/toolVersion';
import type { ServerRecord, ServerSystemFamily } from '../shared/types';
import { useReconStore, type AgentEnrollResponse } from '../store/useReconStore';
import { AgentConnectionFlow } from './AgentConnectionFlow';
import { LiveInstallTerminal, type LiveTerminalEntry } from './LiveInstallTerminal';
import { ServerReachabilityPanel } from './ServerReachabilityPanel';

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

function stepStatusCaption(status: WizardStepStatus): string {
  switch (status) {
    case 'completed':
      return 'Completed';
    case 'skipped':
      return 'Skipped';
    case 'current':
      return 'In progress';
    case 'awaiting':
      return 'Awaiting agent';
    case 'pending':
      return 'Ready';
    case 'locked':
      return 'Locked';
  }
}

export function AddServerWizard({
  initialServer,
  initialEnroll,
  initialStep,
  initialDraft,
  onClose,
  onSwitchToSsh,
}: {
  initialServer?: ServerRecord | null;
  initialEnroll?: AgentEnrollResponse | null;
  initialStep?: WizardStep;
  initialDraft?: ServerSetupDraft | null;
  onClose: () => void;
  onSwitchToSsh?: () => void;
}) {
  const createAgentServer = useReconStore((s) => s.createAgentServer);
  const regenerateAgentEnrollToken = useReconStore((s) => s.regenerateAgentEnrollToken);
  const subscribeAgentStatus = useReconStore((s) => s.subscribeAgentStatus);
  const runSignedAgentJob = useReconStore((s) => s.runSignedAgentJob);
  const initializeWorkspaceSigningKey = useReconStore((s) => s.initializeWorkspaceSigningKey);
  const saveServerInstallLogs = useReconStore((s) => s.saveServerInstallLogs);
  const clearServerInstallLogs = useReconStore((s) => s.clearServerInstallLogs);
  const workspaceId = useReconStore((s) => s.workspaceId);
  const servers = useReconStore((s) => s.servers);
  const workspaceSigningKey = useReconStore((s) => s.workspaceSigningKey);
  const runtimeConfig = useReconStore((s) => s.runtimeConfig);
  const setToast = useReconStore((s) => s.setToast);
  const [initializingKey, setInitializingKey] = useState(false);

  const resolvedInitialServerId = initialServer?.id ?? initialEnroll?.server.id ?? initialDraft?.serverId ?? null;
  const cachedEnroll = useMemo(
    () => (initialEnroll ?? (resolvedInitialServerId ? loadCachedEnrollResponse(resolvedInitialServerId) : null)),
    [initialEnroll, resolvedInitialServerId],
  );

  const defaultStep: WizardStep = initialStep ?? initialDraft?.step ?? (initialEnroll ? 4 : 1);
  const [step, setStep] = useState<WizardStep>(defaultStep);
  const [name, setName] = useState(initialServer?.name ?? initialDraft?.serverName ?? '');
  const [systemChoice, setSystemChoice] = useState<SystemChoice>(initialDraft?.systemChoice ?? 'linux');
  const [linuxDistro, setLinuxDistro] = useState<ServerSystemFamily>(
    (initialDraft?.linuxDistro as ServerSystemFamily | undefined) ?? 'ubuntu',
  );
  const [tags, setTags] = useState(initialServer ? initialServer.tags.join(', ') : '');
  const [agentMode, setAgentMode] = useState<'recon-only' | 'allow-installs'>(
    initialServer?.agentMode ?? initialDraft?.agentMode ?? 'recon-only',
  );

  // Explicit, truthful progress tracking (never inferred from step number!)
  const [preflightSkipped, setPreflightSkipped] = useState<boolean>(
    initialDraft?.preflightSkipped ?? Boolean(initialStep && initialStep >= 3 && !initialServer?.preflightReport),
  );
  const [permissionsConfirmed, setPermissionsConfirmed] = useState<boolean>(
    initialDraft?.permissionsConfirmed ?? Boolean(initialEnroll || (initialStep && initialStep >= 4)),
  );
  const [installCommandCopied, setInstallCommandCopied] = useState<boolean>(
    initialDraft?.installCommandCopied ?? Boolean(initialServer?.agentPublicKey || initialServer?.agentOnline),
  );
  const [connectionTestSkipped, setConnectionTestSkipped] = useState<boolean>(
    initialDraft?.connectionTestSkipped ?? Boolean(initialStep === 6 && !initialServer?.onboarded),
  );

  // Custom reachable server URL override for self-hosted private / loopback setups
  const [customServerUrl, setCustomServerUrl] = useState<string | null>(initialDraft?.customServerUrl ?? null);

  const [enrollData, setEnrollData] = useState<AgentEnrollResponse | null>(cachedEnroll);
  const [serverId, setServerId] = useState<string | null>(resolvedInitialServerId);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [showWhatItDoes, setShowWhatItDoes] = useState(false);
  const [showManualSteps, setShowManualSteps] = useState(false);

  // Live agent connection & countdown state
  const [liveState, setLiveState] = useState<'waiting' | 'connected' | 'authenticated' | 'disconnected' | 'revoked'>(
    initialServer?.agentOnline || initialServer?.status === 'online' ? 'authenticated' : 'waiting',
  );
  const [secondsLeft, setSecondsLeft] = useState<number>(900);

  // Step 5 Test Connection state
  const [testingConn, setTestingConn] = useState(false);
  const [testResult, setTestResult] = useState<{
    ok: boolean;
    latencyMs: number;
    osInfo: string;
    arch: string;
    hostname: string;
    agentVersion: string;
    error?: string;
  } | null>(() => {
    if (initialDraft?.connectionTestPassed || initialServer?.onboarded) {
      return {
        ok: true,
        latencyMs: initialServer?.latencyMs ?? 15,
        osInfo: initialServer?.osInfo ?? 'Linux',
        arch: initialServer?.arch ?? 'amd64',
        hostname: initialServer?.agentHostname ?? initialServer?.name ?? 'host',
        agentVersion: initialServer?.agentVersion ?? '0.1.0',
      };
    }
    return null;
  });

  // Step 6 Tool Install state & server-persisted live terminal stream
  const [selectedTools, setSelectedTools] = useState<AllowlistedTool[]>(() => {
    const saved = initialDraft?.selectedTools;
    if (saved && saved.length > 0) {
      return saved.filter((t): t is AllowlistedTool => INSTALLABLE_TOOLS.some((item) => item.id === t));
    }
    return ['subfinder', 'httpx', 'nuclei', 'gau'];
  });
  const [toolStates, setToolStates] = useState<Record<string, ToolInstallState>>({});
  const [installingTools, setInstallingTools] = useState(false);
  const [checkingInstalledTools, setCheckingInstalledTools] = useState(false);
  const [activeInstallTool, setActiveInstallTool] = useState<string | null>(null);
  const [installStartedAtMs, setInstallStartedAtMs] = useState<number | null>(null);
  const [terminalEntries, setTerminalEntries] = useState<LiveTerminalEntry[]>(
    () => (initialServer?.installLogs ?? []) as LiveTerminalEntry[],
  );

  const terminalEntriesRef = useRef<LiveTerminalEntry[]>(terminalEntries);
  terminalEntriesRef.current = terminalEntries;
  const persistLogsTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const userClearedLogsRef = useRef(false);
  const autoCheckedServerRef = useRef<string | null>(null);

  const currentServer = useMemo(
    () => (serverId ? servers.find((s) => s.id === serverId) ?? enrollData?.server ?? null : null),
    [serverId, servers, enrollData],
  );

  // Hydrate terminal logs from server record when available and not locally cleared
  useEffect(() => {
    if (userClearedLogsRef.current) return;
    const savedLogs = currentServer?.installLogs;
    if (savedLogs && savedLogs.length > 0 && terminalEntriesRef.current.length === 0) {
      setTerminalEntries(savedLogs);
    }
  }, [currentServer?.installLogs]);

  // Clear pending debounced log save timer on unmount
  useEffect(() => {
    return () => {
      if (persistLogsTimerRef.current) {
        clearTimeout(persistLogsTimerRef.current);
      }
    };
  }, []);

  const schedulePersistTerminalLogs = (nextEntries: LiveTerminalEntry[], immediate = false) => {
    if (!serverId) return;
    if (persistLogsTimerRef.current) {
      clearTimeout(persistLogsTimerRef.current);
      persistLogsTimerRef.current = null;
    }
    const capped = nextEntries.slice(-600);
    if (immediate) {
      void saveServerInstallLogs(serverId, capped);
      return;
    }
    persistLogsTimerRef.current = setTimeout(() => {
      persistLogsTimerRef.current = null;
      void saveServerInstallLogs(serverId, terminalEntriesRef.current.slice(-600));
    }, 650);
  };

  const appendTerminalEntry = (
    tool: string,
    stream: LiveTerminalEntry['stream'],
    line: string,
    ts = new Date().toISOString(),
    flushNow = false,
  ) => {
    userClearedLogsRef.current = false;
    const entry: LiveTerminalEntry = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      ts,
      tool,
      stream,
      line,
    };
    const next = [...terminalEntriesRef.current, entry];
    const capped = next.length > 600 ? next.slice(next.length - 600) : next;
    terminalEntriesRef.current = capped;
    setTerminalEntries(capped);
    schedulePersistTerminalLogs(capped, flushNow);
  };

  // Detected origin & active origin (with user override support)
  const detectedOrigin = useMemo(() => {
    if (enrollData?.serverUrl) return enrollData.serverUrl;
    if (typeof window !== 'undefined' && window.location?.origin) return window.location.origin;
    return 'http://127.0.0.1:8080';
  }, [enrollData?.serverUrl]);

  const activeOrigin = customServerUrl || detectedOrigin;
  const reachability = useMemo(() => classifyServerReachability(activeOrigin), [activeOrigin]);

  // Dynamically recompute commands whenever activeOrigin or enrollData changes
  const effectiveCommands = useMemo(() => {
    if (!enrollData) return null;
    const isCustomMirror = enrollData.releaseSource === 'custom-mirror' && enrollData.releaseBaseUrl;
    return buildAgentInstallCommands({
      serverUrl: activeOrigin,
      enrollToken: enrollData.enrollToken,
      trustFingerprint: enrollData.workspaceTrustFingerprint ?? workspaceSigningKey?.fingerprint ?? null,
      mode: agentMode,
      releaseBaseUrl: isCustomMirror ? enrollData.releaseBaseUrl : 'self-hosted',
      agentVersion: runtimeConfig?.latestAgentVersion ?? '0.1.0',
    });
  }, [enrollData, activeOrigin, workspaceSigningKey?.fingerprint, agentMode, runtimeConfig?.latestAgentVersion]);

  const activeTrustFingerprint = enrollData?.workspaceTrustFingerprint ?? workspaceSigningKey?.fingerprint ?? null;
  const subtleCryptoReady = isSubtleCryptoAvailable();

  const sshTunnelHelper = useMemo(() => {
    try {
      const parsed = new URL(detectedOrigin);
      const port = parsed.port || (parsed.protocol === 'https:' ? '443' : '80');
      return {
        port,
        sshCmd: `ssh -L ${port}:127.0.0.1:${port} root@${parsed.hostname}`,
        localUrl: `http://127.0.0.1:${port}`,
      };
    } catch {
      return {
        port: '8080',
        sshCmd: 'ssh -L 8080:127.0.0.1:8080 root@<reconflow-host>',
        localUrl: 'http://127.0.0.1:8080',
      };
    }
  }, [detectedOrigin]);

  const handleInitializeTrustKey = async () => {
    setInitializingKey(true);
    setErrorMsg(null);
    try {
      const bundle = await initializeWorkspaceSigningKey();
      setEnrollData((prev) =>
        prev
          ? {
              ...prev,
              workspaceTrustFingerprint: bundle.fingerprint,
            }
          : prev,
      );
      setToast({ kind: 'ok', message: 'Workspace trust key initialized.' });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to initialize workspace trust key.');
    } finally {
      setInitializingKey(false);
    }
  };

  const binariesBundled = enrollData?.agentBinariesBundled ?? runtimeConfig?.agentBinariesBundled ?? false;

  // Truthful wizard progress snapshot
  const preflight = currentServer?.preflightReport ?? null;
  const agentEnrolledOrConnected =
    liveState === 'connected' ||
    liveState === 'authenticated' ||
    Boolean(currentServer?.agentOnline) ||
    Boolean(currentServer?.agentPublicKey);
  const agentAuthenticated = liveState === 'authenticated' || Boolean(currentServer?.agentOnline);
  const anyToolInstalled = useMemo(() => {
    const fromRun = Object.values(toolStates).some((s) => s.status === 'done');
    const fromServer = Object.values(currentServer?.tools ?? {}).some((t) => t?.installed);
    return fromRun || fromServer;
  }, [toolStates, currentServer?.tools]);

  const progressSnapshot: WizardProgressSnapshot = useMemo(
    () => ({
      currentStep: step,
      serverCreated: Boolean(serverId),
      preflightReceived: Boolean(preflight),
      preflightSkipped,
      permissionsConfirmed,
      installCommandCopied,
      agentEnrolledOrConnected,
      agentAuthenticated,
      connectionTestPassed: Boolean(testResult?.ok),
      connectionTestSkipped,
      anyToolInstalled,
    }),
    [
      step,
      serverId,
      preflight,
      preflightSkipped,
      permissionsConfirmed,
      installCommandCopied,
      agentEnrolledOrConnected,
      agentAuthenticated,
      testResult?.ok,
      connectionTestSkipped,
      anyToolInstalled,
    ],
  );

  // Persist resumable setup draft automatically once a server record exists
  useEffect(() => {
    if (!serverId) return;
    saveServerSetupDraft(workspaceId, {
      serverId,
      serverName: currentServer?.name ?? name.trim() ?? 'server',
      step,
      completed: false,
      systemChoice,
      linuxDistro,
      agentMode,
      preflightSkipped,
      permissionsConfirmed,
      installCommandCopied,
      connectionTestPassed: Boolean(testResult?.ok),
      connectionTestSkipped,
      customServerUrl,
      selectedTools,
      updatedAt: new Date().toISOString(),
    });
  }, [
    workspaceId,
    serverId,
    currentServer?.name,
    name,
    step,
    systemChoice,
    linuxDistro,
    agentMode,
    preflightSkipped,
    permissionsConfirmed,
    installCommandCopied,
    testResult?.ok,
    connectionTestSkipped,
    customServerUrl,
    selectedTools,
  ]);

  // Cache live enrollData in sessionStorage so closing & resuming Steps 4–5 preserves the token
  useEffect(() => {
    if (serverId && enrollData) {
      saveCachedEnrollResponse(serverId, enrollData);
    }
  }, [serverId, enrollData]);

  const autoRegeneratingServerRef = useRef<string | null>(null);

  // When resuming on Step 2 or Step 4 without an active enroll token, generate one automatically
  // Note: do NOT put `busy` in the dependency array — doing so triggers cleanup on setBusy(true)
  // and leaves `busy` stuck true forever!
  useEffect(() => {
    if (!serverId || enrollData || agentAuthenticated) return;
    if (step !== 2 && step !== 4) return;
    if (autoRegeneratingServerRef.current === serverId) return;
    autoRegeneratingServerRef.current = serverId;
    let cancelled = false;
    setBusy(true);
    void regenerateAgentEnrollToken(serverId, agentMode)
      .then((fresh) => {
        if (!cancelled) setEnrollData(fresh);
      })
      .catch((err) => {
        if (!cancelled) {
          setErrorMsg(err instanceof Error ? err.message : 'Failed to load enrollment command');
        }
      })
      .finally(() => {
        autoRegeneratingServerRef.current = null;
        if (!cancelled) setBusy(false);
      });
    return () => {
      cancelled = true;
      autoRegeneratingServerRef.current = null;
      setBusy(false);
    };
  }, [serverId, enrollData, agentAuthenticated, step, agentMode, regenerateAgentEnrollToken]);

  const handleClosePaused = () => {
    if (serverId && step < TOTAL_WIZARD_STEPS) {
      setToast({
        kind: 'info',
        message: `Setup paused at Step ${step} of ${TOTAL_WIZARD_STEPS} — click "Continue setup" on the Servers page anytime to resume.`,
      });
    } else if (serverId && installingTools) {
      setToast({
        kind: 'info',
        message: 'Setup minimized — click "Continue setup" on the Servers page to resume tool setup.',
      });
    }
    onClose();
  };

  const handleFinishSetup = () => {
    if (serverId) {
      markServerSetupCompleted(workspaceId, serverId);
    }
    onClose();
  };

  const handleClosePausedRef = useRef(handleClosePaused);
  handleClosePausedRef.current = handleClosePaused;

  // Escape key always closes modal cleanly and keeps draft resumable
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        handleClosePausedRef.current();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Live SSE subscription once a server record exists
  useEffect(() => {
    if (!serverId) return;
    const unsub = subscribeAgentStatus(serverId, (evt) => {
      const st = evt.state as typeof liveState;
      setLiveState(st);
    });
    return unsub;
  }, [serverId, subscribeAgentStatus]);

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
    if (id === 'install-cmd' || id === 'manual-cmd') {
      setInstallCommandCopied(true);
    }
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

  const handleStep2Skip = () => {
    setErrorMsg(null);
    setPreflightSkipped(true);
    setStep(3);
  };

  const handleStep2Next = () => {
    setErrorMsg(null);
    if (!preflight) {
      setPreflightSkipped(true);
    }
    setStep(3);
  };

  const handleStep3Next = async () => {
    const updated = await ensureServerCreated(agentMode);
    if (updated) {
      setPermissionsConfirmed(true);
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

  const runToolVersionCheck = async (opts?: { autoSelectMissing?: boolean }) => {
    if (!serverId || !agentAuthenticated) return;
    setCheckingInstalledTools(true);
    setActiveInstallTool('version-check');
    setInstallStartedAtMs(Date.now());
    appendTerminalEntry('check', 'system', 'Checking installed recon tools on server using version commands (-v)...');
    try {
      const res = await runSignedAgentJob(serverId, {
        type: 'system_info',
        timeoutSec: 30,
      });
      if (!res.ok) {
        appendTerminalEntry(
          'check',
          'err',
          `Version check failed: ${res.error || res.result?.error || 'agent did not respond'}`,
          new Date().toISOString(),
          true,
        );
        return;
      }
      const detectedTools = (res.result?.data?.tools ?? res.server?.tools ?? currentServer?.tools ?? {}) as Record<
        string,
        { installed?: boolean; version?: string | null; path?: string }
      >;
      let installedCount = 0;
      const missingIds: AllowlistedTool[] = [];
      for (const tool of INSTALLABLE_TOOLS) {
        const info = detectedTools[tool.id];
        if (info?.installed) {
          installedCount += 1;
          const ver = cleanToolVersion(info.version) || 'installed';
          appendTerminalEntry('check', 'ok', `[INSTALLED] ${tool.name} (${ver})${info.path ? ` — ${info.path}` : ''}`);
        } else {
          missingIds.push(tool.id);
          appendTerminalEntry('check', 'system', `[MISSING]   ${tool.name} — not installed`);
        }
      }
      appendTerminalEntry(
        'check',
        installedCount > 0 ? 'ok' : 'system',
        `Tool check complete: ${installedCount}/${INSTALLABLE_TOOLS.length} installed (${missingIds.length} missing).`,
        new Date().toISOString(),
        true,
      );
      if (opts?.autoSelectMissing) {
        setSelectedTools((prev) => {
          const remaining = prev.filter((id) => !detectedTools[id]?.installed);
          if (remaining.length > 0) return remaining;
          return missingIds;
        });
      }
    } catch (err) {
      appendTerminalEntry(
        'check',
        'err',
        `Version check error: ${err instanceof Error ? err.message : 'failed to query agent'}`,
        new Date().toISOString(),
        true,
      );
    } finally {
      setCheckingInstalledTools(false);
      setActiveInstallTool(null);
      setInstallStartedAtMs(null);
    }
  };

  // Automatically check installed tools via version command when entering Step 6 (Install tools)
  useEffect(() => {
    if (step !== 6 || !serverId || !agentAuthenticated) return;
    if (autoCheckedServerRef.current === serverId) return;
    autoCheckedServerRef.current = serverId;
    void runToolVersionCheck({ autoSelectMissing: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, serverId, agentAuthenticated]);

  const runSingleToolInstall = async (tool: AllowlistedTool) => {
    if (!serverId) return;
    setActiveInstallTool(tool);
    setInstallStartedAtMs(Date.now());
    const depCheckStart = `Running pre-install dependency check for ${tool}...`;
    appendTerminalEntry(tool, 'system', depCheckStart);
    setToolStates((prev) => ({
      ...prev,
      [tool]: { status: 'running', logs: [depCheckStart] },
    }));

    const streamedLines: string[] = [depCheckStart];
    try {
      // Pre-install dependency probe on the agent host
      try {
        const probeRes = await runSignedAgentJob(serverId, {
          type: 'system_info',
          timeoutSec: 30,
        });
        const deps = (probeRes.result?.data?.dependencies ?? null) as AgentDependencySnapshot | null;
        const depReport = evaluateToolDependencies(tool, deps);
        for (const line of depReport.summaryLines) {
          streamedLines.push(line);
          const streamKind: LiveTerminalEntry['stream'] = line.includes('[FAIL]')
            ? 'err'
            : line.includes('[WARN]')
              ? 'stderr'
              : line.includes('passed')
                ? 'ok'
                : 'system';
          appendTerminalEntry(tool, streamKind, line);
        }
        setToolStates((prev) => ({
          ...prev,
          [tool]: { status: 'running', logs: [...streamedLines] },
        }));
        if (!depReport.ready) {
          const errText = depReport.blockers.join(' ');
          appendTerminalEntry(tool, 'err', `ERROR: ${errText}`);
          setToolStates((prev) => ({
            ...prev,
            [tool]: { status: 'failed', logs: [...streamedLines, `ERROR: ${errText}`], error: errText },
          }));
          return;
        }
      } catch (probeErr) {
        const warnLine = `Dependency pre-check warning: ${probeErr instanceof Error ? probeErr.message : 'probe failed'} — continuing to agent-side check...`;
        streamedLines.push(warnLine);
        appendTerminalEntry(tool, 'stderr', warnLine);
      }

      const startLine = `Signing & dispatching tool_install job for ${tool}...`;
      streamedLines.push(startLine);
      appendTerminalEntry(tool, 'system', startLine);

      const res = await runSignedAgentJob(serverId, {
        type: 'tool_install',
        tool,
        timeoutSec: 540,
        onStart: (evt) => {
          const msg = evt.agentOnline
            ? `Job ${evt.jobId} dispatched to agent (waiting for acknowledgment)...`
            : `Job ${evt.jobId} queued — agent appears offline, waiting for reconnect...`;
          streamedLines.push(msg);
          appendTerminalEntry(tool, evt.agentOnline ? 'system' : 'stderr', msg, evt.ts);
        },
        onAck: (evt) => {
          const msg = `Agent acknowledged job ${evt.jobId} — streaming output...`;
          streamedLines.push(msg);
          appendTerminalEntry(tool, 'system', msg, evt.ts);
        },
        onLog: (evt) => {
          streamedLines.push(evt.line);
          appendTerminalEntry(tool, evt.stream, evt.line, evt.ts);
          setToolStates((prev) => ({
            ...prev,
            [tool]: {
              ...(prev[tool] ?? { status: 'running', logs: [] }),
              status: 'running',
              logs: [...streamedLines],
            },
          }));
        },
        onProgress: (evt) => {
          if (evt.message) {
            streamedLines.push(evt.message);
            appendTerminalEntry(tool, 'system', evt.message, evt.ts);
          }
        },
      });
      const finalLines =
        streamedLines.length > 1
          ? streamedLines
          : (res.logs ?? []).map((l) => l.line);
      if (res.ok) {
        const secs = res.latencyMs ? `${(res.latencyMs / 1000).toFixed(1)}s` : 'done';
        appendTerminalEntry(tool, 'ok', `Installed ${tool} cleanly (${secs}).`, new Date().toISOString(), true);
        setToolStates((prev) => ({
          ...prev,
          [tool]: { status: 'done', logs: finalLines.length > 0 ? finalLines : [`Installed ${tool} cleanly.`] },
        }));
      } else {
        const errText = res.error || res.result?.error || `Install of ${tool} failed`;
        appendTerminalEntry(tool, 'err', `ERROR: ${errText}`, new Date().toISOString(), true);
        setToolStates((prev) => ({
          ...prev,
          [tool]: {
            status: 'failed',
            logs: finalLines,
            error: errText,
          },
        }));
      }
    } catch (err) {
      const errText = err instanceof Error ? err.message : `Failed to install ${tool}`;
      appendTerminalEntry(tool, 'err', `ERROR: ${errText}`, new Date().toISOString(), true);
      setToolStates((prev) => ({
        ...prev,
        [tool]: {
          status: 'failed',
          logs: streamedLines,
          error: errText,
        },
      }));
    } finally {
      setActiveInstallTool(null);
      setInstallStartedAtMs(null);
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
  const currentStepMeta = WIZARD_STEPS.find((s) => s.num === step)!;

  return (
    <div
      className="fixed inset-0 z-[60] bg-black/75 flex items-center justify-center p-2 sm:p-5"
      onClick={(e) => {
        if (e.target === e.currentTarget) handleClosePaused();
      }}
      role="dialog"
      aria-modal="true"
      aria-label="Add server"
      data-testid="add-server-wizard"
    >
      <div
        data-testid="add-server-wizard-dialog"
        className="w-full max-w-5xl h-[min(740px,90vh)] flex flex-col rounded-lg border border-[var(--rf-line)] bg-[var(--rf-panel)] shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top Modal Header */}
        <div className="px-5 py-3.5 border-b border-[var(--rf-line)] flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-8 h-8 rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] flex items-center justify-center shrink-0">
              <Server className="w-4 h-4 text-[var(--rf-accent)]" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 min-w-0">
                <h2 className="text-[15px] font-semibold text-[var(--rf-fg)] truncate">
                  {name.trim() ? `Add server — ${name.trim()}` : 'Add recon server'}
                </h2>
                <span className="hidden sm:inline text-[12px] text-[var(--rf-mut)] font-mono tabular-nums whitespace-nowrap shrink-0">
                  · Step {step} of {TOTAL_WIZARD_STEPS}
                </span>
              </div>
              <p className="text-[12px] text-[var(--rf-mut)] truncate">
                Outbound BYOS agent setup — zero inbound ports and zero stored SSH keys.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleClosePaused}
            data-testid="close-add-server-wizard-btn"
            title={serverId ? 'Close and continue setup later' : 'Close'}
            aria-label="Close Add server wizard"
            className="p-2 rounded-md text-[var(--rf-mut)] hover:text-[var(--rf-fg)] hover:bg-[var(--rf-bg)] cursor-pointer transition-colors focus-visible:outline-2 focus-visible:outline-[var(--rf-accent)]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Compact Mobile Step Indicator (below md) */}
        <div className="md:hidden px-4 py-2.5 border-b border-[var(--rf-line)] bg-[var(--rf-bg)] flex items-center justify-between gap-2 text-[12px] shrink-0">
          <span className="font-medium text-[var(--rf-fg)]">
            {step}. {currentStepMeta.title}
          </span>
          <span className="font-mono text-[11px] text-[var(--rf-mut)] tabular-nums">
            {step} / {TOTAL_WIZARD_STEPS}
          </span>
        </div>

        {/* Main 2-Column Workspace (Left Stepper Sidebar + Right Active Content) */}
        <div className="flex-1 min-h-0 flex overflow-hidden">
          {/* Left Vertical Stepper Sidebar (md+) */}
          <aside
            aria-label="Server setup steps"
            className="hidden md:flex w-60 shrink-0 flex-col justify-between border-r border-[var(--rf-line)] bg-[var(--rf-bg)]/65 p-3.5 overflow-y-auto"
          >
            <ol className="space-y-1">
              {WIZARD_STEPS.map((item) => {
                const status = getWizardStepStatus(item.num, progressSnapshot);
                const isActive = item.num === step;
                const allowed = canNavigateToStep(item.num, progressSnapshot);
                const lockedReason = getLockedStepReason(item.num, progressSnapshot);

                return (
                  <li key={item.num}>
                    <button
                      type="button"
                      disabled={!allowed || busy || installingTools}
                      title={lockedReason ?? item.title}
                      aria-current={isActive ? 'step' : undefined}
                      data-testid={`wizard-rail-step-${item.num}`}
                      data-step-status={status}
                      data-step-active={isActive ? 'true' : 'false'}
                      onClick={() => {
                        if (allowed) {
                          setErrorMsg(null);
                          setStep(item.num);
                        }
                      }}
                      className={`w-full text-left px-2.5 py-2 rounded-md border flex items-center gap-2.5 transition-colors focus-visible:outline-2 focus-visible:outline-[var(--rf-accent)] ${
                        isActive
                          ? 'border-[var(--rf-accent)]/70 bg-[var(--rf-panel)] text-[var(--rf-fg)]'
                          : status === 'completed'
                            ? 'border-transparent hover:bg-[var(--rf-panel)]/70 text-[var(--rf-fg)]'
                            : status === 'locked'
                              ? 'border-transparent text-[var(--rf-mut)]/55 cursor-not-allowed'
                              : 'border-transparent hover:bg-[var(--rf-panel)]/50 text-[var(--rf-mut)]'
                      }`}
                    >
                      <StepStatusIcon num={item.num} status={status} />
                      <div className="min-w-0 flex-1">
                        <div className="text-[12.5px] font-medium truncate leading-tight">
                          {item.title}
                        </div>
                        <div
                          className={`text-[10.5px] font-mono leading-tight mt-0.5 ${
                            status === 'completed'
                              ? 'text-[var(--rf-ok)]'
                              : status === 'awaiting'
                                ? 'text-[var(--rf-warn)]'
                                : status === 'current'
                                  ? 'text-[var(--rf-accent)]'
                                  : 'text-[var(--rf-mut)]'
                          }`}
                        >
                          {stepStatusCaption(status)}
                        </div>
                      </div>
                    </button>
                  </li>
                );
              })}
            </ol>

            {/* Quiet Session Summary at bottom of sidebar */}
            <div className="mt-4 pt-3.5 border-t border-[var(--rf-line)] space-y-2 text-[11.5px]">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[var(--rf-mut)]">Target</span>
                <span className="font-mono text-[var(--rf-fg)] truncate max-w-[130px]">
                  {name.trim() || 'Not set'}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-[var(--rf-mut)]">Mode</span>
                <span className="font-mono text-[var(--rf-fg)] whitespace-nowrap">
                  {agentMode}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-[var(--rf-mut)]">Binary source</span>
                <span className="font-mono text-[var(--rf-fg)] whitespace-nowrap">
                  {effectiveCommands?.releaseSource === 'custom-mirror' ? 'Custom mirror' : 'Self-hosted'}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-[var(--rf-mut)]">Agent</span>
                <span
                  className={`font-mono whitespace-nowrap ${
                    agentAuthenticated
                      ? 'text-[var(--rf-ok)]'
                      : liveState === 'connected'
                        ? 'text-[var(--rf-accent)]'
                        : 'text-[var(--rf-mut)]'
                  }`}
                >
                  {agentAuthenticated
                    ? 'Authenticated'
                    : liveState === 'connected'
                      ? 'Verifying key'
                      : 'Not connected'}
                </span>
              </div>
            </div>
          </aside>

          {/* Right Active Step Content */}
          <div className="flex-1 min-w-0 overflow-y-auto p-5 sm:p-6 space-y-5">
            {errorMsg && (
              <div
                role="alert"
                className="rounded-md border border-[var(--rf-bad)]/50 bg-[var(--rf-bad)]/10 px-3.5 py-2.5 text-[12.5px] text-[var(--rf-bad)] flex items-start gap-2.5"
              >
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                <span>{errorMsg}</span>
              </div>
            )}

            {/* STEP 1: Name and system */}
            {step === 1 && (
              <div className="space-y-5" data-testid="wizard-step-1">
                {!runtimeConfig?.publicMode && !initialServer && !serverId && (
                  <div className="space-y-2" data-testid="wizard-execution-choices">
                    <div className="text-[12px] font-medium text-[var(--rf-fg)]">
                      Where should recon tools run?
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                      <button
                        type="button"
                        onClick={() => {
                          const existingTb = servers.find((s) => s.isBuiltinToolbox);
                          if (existingTb) {
                            setToast({ kind: 'ok', message: 'Kali toolbox (container) is already attached.' });
                            onClose();
                          } else {
                            setToast({
                              kind: 'info',
                              message:
                                'Enable the Kali toolbox container with: TOOLBOX_ENABLED=true docker compose -f docker-compose.yml -f docker-compose.toolbox.yml up -d',
                            });
                          }
                        }}
                        data-testid="wizard-choice-toolbox"
                        className="text-left rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-3 py-2.5 hover:border-[var(--rf-accent)] transition-colors"
                      >
                        <div className="text-[12.5px] font-semibold text-[var(--rf-fg)] flex items-center justify-between gap-1.5">
                          <span>Kali toolbox</span>
                          <span className="font-mono text-[10px] font-normal text-[var(--rf-accent)]">recommended</span>
                        </div>
                        <div className="mt-0.5 text-[11px] text-[var(--rf-mut)]">
                          Pre-installed Docker container, isolated UID 10001. Zero SSH keys.
                        </div>
                      </button>

                      <div
                        data-testid="wizard-choice-agent"
                        className="text-left rounded-md border border-[var(--rf-accent)] bg-[var(--rf-accent)]/10 px-3 py-2.5"
                      >
                        <div className="text-[12.5px] font-semibold text-[var(--rf-fg)]">
                          My own server (agent)
                        </div>
                        <div className="mt-0.5 text-[11px] text-[var(--rf-mut)]">
                          Outbound-only Go agent on your VPS or WSL2. No inbound ports.
                        </div>
                      </div>

                      <button
                        type="button"
                        disabled={!runtimeConfig?.allowBackendSsh || !onSwitchToSsh}
                        onClick={() => {
                          onClose();
                          onSwitchToSsh?.();
                        }}
                        data-testid="wizard-choice-ssh"
                        className="text-left rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-3 py-2.5 hover:border-[var(--rf-accent)] disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                      >
                        <div className="text-[12.5px] font-semibold text-[var(--rf-fg)]">
                          My own server (SSH)
                        </div>
                        <div className="mt-0.5 text-[11px] text-[var(--rf-mut)]">
                          {runtimeConfig?.allowBackendSsh
                            ? 'Direct SSH credentials (self-host only).'
                            : 'Requires ALLOW_BACKEND_SSH=true.'}
                        </div>
                      </button>
                    </div>
                  </div>
                )}

                <div className="space-y-1">
                  <h3 className="text-[15px] font-semibold text-[var(--rf-fg)]">
                    Name your server &amp; choose its platform
                  </h3>
                  <p className="text-[12.5px] text-[var(--rf-mut)]">
                    Give this recon worker a clear label you will recognize in workflow node inspectors.
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <label className="block text-[12px] font-medium text-[var(--rf-fg)]">
                    Server name
                    <input
                      autoFocus
                      required
                      value={name}
                      onChange={(e) => {
                        setName(e.target.value);
                        if (errorMsg) setErrorMsg(null);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !busy) {
                          e.preventDefault();
                          void handleStep1Next();
                        }
                      }}
                      placeholder="recon-vps-01"
                      data-testid="agent-server-name-input"
                      className="mt-1.5 block w-full rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-3 py-2 font-mono text-[13px] text-[var(--rf-fg)] focus:border-[var(--rf-accent)] focus:outline-none"
                    />
                  </label>
                  <label className="block text-[12px] font-medium text-[var(--rf-fg)]">
                    Tags <span className="font-normal text-[var(--rf-mut)]">(optional, comma-separated)</span>
                    <input
                      value={tags}
                      onChange={(e) => setTags(e.target.value)}
                      placeholder="eu-west, bounty-box"
                      className="mt-1.5 block w-full rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-3 py-2 font-mono text-[13px] text-[var(--rf-fg)] focus:border-[var(--rf-accent)] focus:outline-none"
                    />
                  </label>
                </div>

                <div className="space-y-2.5">
                  <div className="text-[12px] font-medium text-[var(--rf-fg)]">
                    Operating system on this server
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {[
                      {
                        id: 'linux' as const,
                        title: 'Linux server',
                        meta: 'Recommended · amd64 & arm64',
                        desc: 'Ubuntu, Debian, Kali, Arch, Fedora, RHEL, or Alpine.',
                      },
                      {
                        id: 'windows' as const,
                        title: 'Windows via WSL2',
                        meta: 'Ubuntu on WSL2',
                        desc: 'Runs the native Linux agent inside your WSL2 distribution.',
                      },
                      {
                        id: 'macos' as const,
                        title: 'macOS via Docker',
                        meta: 'Container fallback',
                        desc: 'Native macOS agent planned; run the Linux container via Docker Desktop today.',
                      },
                      {
                        id: 'unknown' as const,
                        title: 'Auto-detect in Step 2',
                        meta: 'Read-only probe',
                        desc: 'Run the read-only preflight check script to inspect OS, arch, and init.',
                      },
                    ].map((opt) => {
                      const selected = systemChoice === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          data-testid={`system-choice-${opt.id}`}
                          onClick={() => setSystemChoice(opt.id)}
                          className={`text-left rounded-md border p-3.5 transition-colors focus-visible:outline-2 focus-visible:outline-[var(--rf-accent)] ${
                            selected
                              ? 'border-[var(--rf-accent)] bg-[var(--rf-accent)]/10'
                              : 'border-[var(--rf-line)] bg-[var(--rf-bg)] hover:border-[var(--rf-mut)]'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[13px] font-semibold text-[var(--rf-fg)]">{opt.title}</span>
                            <span className="text-[11px] text-[var(--rf-mut)] whitespace-nowrap">{opt.meta}</span>
                          </div>
                          <div className="mt-1 text-[12px] text-[var(--rf-mut)] leading-relaxed">{opt.desc}</div>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {systemChoice === 'linux' && (
                  <div className="space-y-2 pt-1">
                    <div className="text-[12px] font-medium text-[var(--rf-mut)]">Distribution</div>
                    <div className="flex flex-wrap gap-1.5">
                      {LINUX_DISTROS.map((d) => (
                        <button
                          key={d.id}
                          type="button"
                          onClick={() => setLinuxDistro(d.id)}
                          className={`px-3 py-1.5 rounded-md border font-mono text-[12px] whitespace-nowrap transition-colors ${
                            linuxDistro === d.id
                              ? 'border-[var(--rf-accent)] bg-[var(--rf-accent)]/15 text-[var(--rf-fg)] font-medium'
                              : 'border-[var(--rf-line)] bg-[var(--rf-bg)] text-[var(--rf-mut)] hover:text-[var(--rf-fg)]'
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
                    className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] p-4 space-y-2 text-[12px]"
                  >
                    <div className="font-semibold text-[var(--rf-fg)]">Windows setup via WSL2</div>
                    <ol className="list-decimal list-inside space-y-1.5 text-[var(--rf-mut)] leading-relaxed">
                      <li>
                        Open PowerShell as Administrator and run:{' '}
                        <code className="font-mono text-[var(--rf-fg)] bg-[var(--rf-panel)] px-1.5 py-0.5 rounded">
                          wsl --install -d Ubuntu
                        </code>
                      </li>
                      <li>Restart if prompted, then open the Ubuntu WSL2 terminal.</li>
                      <li>
                        Enable systemd by adding <code className="font-mono text-[var(--rf-fg)]">[boot] systemd=true</code> to{' '}
                        <code className="font-mono text-[var(--rf-fg)]">/etc/wsl.conf</code> (or install with{' '}
                        <code className="font-mono text-[var(--rf-fg)]">--user-only</code>).
                      </li>
                      <li>Continue to Step 2 and run the commands inside Ubuntu WSL2.</li>
                    </ol>
                  </div>
                )}

                {systemChoice === 'macos' && (
                  <div
                    data-testid="macos-coming-later-notice"
                    className="rounded-md border border-[var(--rf-warn)]/45 bg-[var(--rf-warn)]/[0.06] p-4 space-y-2.5 text-[12px]"
                  >
                    <div className="font-semibold text-[var(--rf-fg)] flex items-center gap-2">
                      <Info className="w-4 h-4 text-[var(--rf-warn)] shrink-0" aria-hidden="true" />
                      Native macOS agent is coming later
                    </div>
                    <p className="text-[var(--rf-mut)] leading-relaxed">
                      Version 1 targets Linux hosts and Windows WSL2. On macOS today, run the official Linux agent container using Docker Desktop or OrbStack:
                    </p>
                    <pre className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-code)] p-3 font-mono text-[11px] text-[var(--rf-code-fg)] overflow-x-auto">
{`docker build -t reconflow-agent ./apps/agent
docker run -d --name reconflow-agent --restart unless-stopped \\
  -v reconflow-agent-etc:/etc/reconflow-agent \\
  -v reconflow-agent-var:/var/lib/reconflow-agent \\
  reconflow-agent`}
                    </pre>
                  </div>
                )}
              </div>
            )}

            {/* STEP 2: Check server (read-only, optional) */}
            {step === 2 && enrollData && effectiveCommands && (
              <div className="space-y-4" data-testid="wizard-step-2">
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <h3 className="text-[15px] font-semibold text-[var(--rf-fg)]">Check server</h3>
                    <span className="text-[12px] text-[var(--rf-mut)]">· Optional · Read-only</span>
                  </div>
                  <p className="text-[12.5px] text-[var(--rf-mut)] leading-relaxed">
                    Run this read-only script on your target server to inspect OS, CPU architecture, init system, disk/RAM, and outbound connectivity to ReconFlow. It makes zero system changes.
                  </p>
                </div>

                {/* Private / Loopback Reachability Education + URL Override */}
                <ServerReachabilityPanel
                  detectedOrigin={detectedOrigin}
                  activeOrigin={activeOrigin}
                  onChangeOrigin={setCustomServerUrl}
                  onCopyText={handleCopy}
                  copiedId={copiedId}
                />

                {/* Preflight Command Box */}
                <div className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-code)] overflow-hidden">
                  <div className="px-3.5 py-2 border-b border-white/10 flex items-center justify-between gap-2">
                    <span className="font-mono text-[11px] text-[var(--rf-mut)] flex items-center gap-1.5">
                      <Terminal className="w-3.5 h-3.5" aria-hidden="true" />
                      Preflight check command
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleCopy('check-cmd', effectiveCommands.checkCommand)}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded border border-[var(--rf-line)] bg-[var(--rf-panel)] text-[11.5px] font-medium text-[var(--rf-fg)] hover:border-[var(--rf-accent)] whitespace-nowrap transition-colors"
                    >
                      {copiedId === 'check-cmd' ? <Check className="w-3 h-3 text-[var(--rf-ok)]" /> : <Copy className="w-3 h-3" />}
                      {copiedId === 'check-cmd' ? 'Copied' : 'Copy command'}
                    </button>
                  </div>
                  <pre className="p-3.5 font-mono text-[12px] text-[var(--rf-code-fg)] whitespace-pre-wrap break-all select-all">
                    {effectiveCommands.checkCommand}
                  </pre>
                </div>

                {preflight ? (
                  <div className="rounded-md border border-[var(--rf-ok)]/45 bg-[var(--rf-ok)]/[0.06] p-4 space-y-3 text-[12px]">
                    <div className="font-semibold text-[var(--rf-ok)] flex items-center gap-2">
                      <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
                      Preflight report received ({new Date(preflight.checkedAt).toLocaleTimeString()})
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-1 font-mono text-[11.5px]">
                      <div>
                        <div className="text-[10.5px] text-[var(--rf-mut)]">OS / Distro</div>
                        <div className="text-[var(--rf-fg)] truncate mt-0.5">{preflight.distro || preflight.os}</div>
                      </div>
                      <div>
                        <div className="text-[10.5px] text-[var(--rf-mut)]">Arch / Init</div>
                        <div className="text-[var(--rf-fg)] mt-0.5">{preflight.arch} · {preflight.initSystem}</div>
                      </div>
                      <div>
                        <div className="text-[10.5px] text-[var(--rf-mut)]">Disk / RAM</div>
                        <div className="text-[var(--rf-fg)] mt-0.5 tabular-nums">{preflight.diskFreeMb}MB / {preflight.ramTotalMb}MB</div>
                      </div>
                      <div>
                        <div className="text-[10.5px] text-[var(--rf-mut)]">Outbound check</div>
                        <div className={`mt-0.5 ${preflight.outboundHttpsOk ? 'text-[var(--rf-ok)]' : 'text-[var(--rf-bad)]'}`}>
                          {preflight.outboundHttpsOk ? 'Reachable' : 'Blocked'}
                        </div>
                      </div>
                    </div>
                    {(preflight.blockers ?? []).length > 0 && (
                      <div className="text-[var(--rf-bad)] space-y-1 pt-1 border-t border-[var(--rf-line)]">
                        {(preflight.blockers ?? []).map((b, i) => <div key={i}>• Blocker: {b}</div>)}
                      </div>
                    )}
                    {preflight.warnings.length > 0 && (
                      <div className="text-[var(--rf-warn)] space-y-1 pt-1 border-t border-[var(--rf-line)]">
                        {preflight.warnings.map((w, i) => <div key={i}>• Warning: {w}</div>)}
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-3.5 py-3 text-[12px] text-[var(--rf-mut)] flex items-center gap-2.5">
                    <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0 text-[var(--rf-accent)]" aria-hidden="true" />
                    <span>
                      Waiting for preflight report from <strong className="text-[var(--rf-fg)]">{name}</strong>. You can also click{' '}
                      <strong className="text-[var(--rf-fg)]">Skip check</strong> below.
                    </span>
                  </div>
                )}
              </div>
            )}

            {/* STEP 3: Permissions */}
            {step === 3 && (
              <div className="space-y-4" data-testid="wizard-step-3">
                <div className="space-y-1">
                  <h3 className="text-[15px] font-semibold text-[var(--rf-fg)]">Choose agent permissions</h3>
                  <p className="text-[12.5px] text-[var(--rf-mut)] leading-relaxed">
                    The agent always runs as an unprivileged user (<code className="font-mono text-[var(--rf-fg)]">reconflow-agent</code>) under a hardened systemd unit and never accepts arbitrary shell commands.
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <button
                    type="button"
                    data-testid="mode-recon-only"
                    onClick={() => setAgentMode('recon-only')}
                    className={`text-left rounded-md border p-4 space-y-2 transition-colors focus-visible:outline-2 focus-visible:outline-[var(--rf-accent)] ${
                      agentMode === 'recon-only'
                        ? 'border-[var(--rf-accent)] bg-[var(--rf-accent)]/10'
                        : 'border-[var(--rf-line)] bg-[var(--rf-bg)] hover:border-[var(--rf-mut)]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[13.5px] font-semibold text-[var(--rf-fg)]">Recon only</span>
                      <span className="font-mono text-[11px] text-[var(--rf-ok)]">Recommended default</span>
                    </div>
                    <p className="text-[12px] text-[var(--rf-mut)] leading-relaxed">
                      Least privilege. Never touches sudo or OS packages. Runs only allowlisted recon tools you install manually.
                    </p>
                  </button>

                  <button
                    type="button"
                    data-testid="mode-allow-installs"
                    onClick={() => setAgentMode('allow-installs')}
                    className={`text-left rounded-md border p-4 space-y-2 transition-colors focus-visible:outline-2 focus-visible:outline-[var(--rf-accent)] ${
                      agentMode === 'allow-installs'
                        ? 'border-[var(--rf-accent)] bg-[var(--rf-accent)]/10'
                        : 'border-[var(--rf-line)] bg-[var(--rf-bg)] hover:border-[var(--rf-mut)]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[13.5px] font-semibold text-[var(--rf-fg)]">Allow tool installs</span>
                      <span className="font-mono text-[11px] text-[var(--rf-mut)]">Fixed root helper</span>
                    </div>
                    <p className="text-[12px] text-[var(--rf-mut)] leading-relaxed">
                      Lets ReconFlow install and update allowlisted recon tools directly into the agent&apos;s isolated state directory from Step 6 (and from the server card).
                    </p>
                  </button>
                </div>
              </div>
            )}

            {/* STEP 4 (Merged): Install & connect the agent */}
            {step === 4 && (
              <div className="space-y-4" data-testid="wizard-step-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1">
                    <h3 className="text-[15px] font-semibold text-[var(--rf-fg)]">Install &amp; connect agent</h3>
                    <p className="text-[12.5px] text-[var(--rf-mut)]">
                      Run the one-line installer on your target server. Connection status below updates live as soon as the agent authenticates.
                    </p>
                  </div>
                  <div className="flex items-center gap-2 font-mono text-[11.5px] shrink-0">
                    {enrollData && !agentAuthenticated && (
                      <span
                        className={`inline-flex items-center gap-1.5 tabular-nums ${
                          secondsLeft === 0 ? 'text-[var(--rf-bad)]' : 'text-[var(--rf-mut)]'
                        }`}
                      >
                        <Clock className="w-3.5 h-3.5" aria-hidden="true" />
                        {secondsLeft === 0 ? 'Token expired' : `Expires in ${countdownLabel}`}
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => void handleRegenerateToken()}
                      disabled={busy}
                      data-testid="regenerate-token-btn"
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[var(--rf-fg)] hover:border-[var(--rf-accent)] whitespace-nowrap transition-colors"
                    >
                      <RotateCcw className={`w-3 h-3 ${busy ? 'animate-spin' : ''}`} aria-hidden="true" />
                      {enrollData ? 'Regenerate' : 'Generate new token'}
                    </button>
                  </div>
                </div>

                {enrollData && effectiveCommands ? (
                  <>
                    {/* Private / Loopback Reachability Advisory */}
                    <ServerReachabilityPanel
                      detectedOrigin={detectedOrigin}
                      activeOrigin={activeOrigin}
                      onChangeOrigin={setCustomServerUrl}
                      onCopyText={handleCopy}
                      copiedId={copiedId}
                    />

                    {/* Self-hosted binary download & workspace trust metadata strip */}
                    <div className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 text-[11.5px]">
                      <div className="flex items-center gap-2 min-w-0">
                        <Download className="w-3.5 h-3.5 text-[var(--rf-accent)] shrink-0" aria-hidden="true" />
                        <span className="text-[var(--rf-mut)]">Binary source:</span>
                        <code className="font-mono text-[var(--rf-fg)] truncate" data-testid="agent-download-source">
                          {effectiveCommands.releaseBaseUrl}
                        </code>
                        <span className="text-[var(--rf-mut)] hidden sm:inline">
                          · {effectiveCommands.releaseSource === 'self-hosted' ? 'Served by this ReconFlow instance' : 'Custom mirror'}
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5 min-w-0">
                        <Shield
                          className={`w-3.5 h-3.5 shrink-0 ${
                            activeTrustFingerprint ? 'text-[var(--rf-ok)]' : 'text-[var(--rf-warn)]'
                          }`}
                          aria-hidden="true"
                        />
                        <span className="text-[var(--rf-mut)]">Trust key:</span>
                        <code
                          className={`font-mono ${activeTrustFingerprint ? 'text-[var(--rf-fg)]' : 'text-[var(--rf-warn)]'}`}
                          data-testid="workspace-trust-fp"
                        >
                          {formatShortFingerprint(activeTrustFingerprint ?? '')}
                        </code>
                      </div>
                    </div>

                    {!activeTrustFingerprint && (
                      <div
                        role="alert"
                        data-testid="trust-key-uninitialized-notice"
                        className="rounded-md border border-[var(--rf-warn)]/50 bg-[var(--rf-warn)]/[0.08] p-3.5 text-[12px] space-y-2.5"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="font-semibold text-[var(--rf-fg)] flex items-center gap-2">
                            <AlertTriangle className="w-4 h-4 text-[var(--rf-warn)] shrink-0" aria-hidden="true" />
                            Workspace trust key is uninitialized — agent enrollment will be rejected
                          </div>
                          {subtleCryptoReady && (
                            <button
                              type="button"
                              disabled={initializingKey}
                              onClick={() => void handleInitializeTrustKey()}
                              data-testid="init-trust-key-btn"
                              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[11.5px] font-medium hover:brightness-105 disabled:opacity-50"
                            >
                              <KeyRound className="w-3.5 h-3.5" aria-hidden="true" />
                              {initializingKey ? 'Initializing...' : 'Initialize trust key'}
                            </button>
                          )}
                        </div>
                        {subtleCryptoReady ? (
                          <p className="text-[var(--rf-mut)] leading-relaxed">
                            Your browser supports WebCrypto, but the workspace ECDSA P-256 signing key has not been uploaded yet. Click{' '}
                            <strong className="text-[var(--rf-fg)]">Initialize trust key</strong> above before running the enroll command.
                          </p>
                        ) : (
                          <div className="space-y-2 text-[var(--rf-mut)] leading-relaxed">
                            <p>
                              ReconFlow automatically generates your workspace&apos;s ECDSA P-256 trust key in the browser on first load using WebCrypto (
                              <code className="font-mono text-[var(--rf-fg)]">crypto.subtle</code>). Browsers block{' '}
                              <code className="font-mono text-[var(--rf-fg)]">crypto.subtle</code> on plain{' '}
                              <code className="font-mono text-[var(--rf-fg)]">http://&lt;ip&gt;</code> origins, so enrolling right now fails with{' '}
                              <code className="font-mono text-[var(--rf-fg)]">server did not return a workspace signing public key</code>.
                            </p>
                            <div className="rounded border border-[var(--rf-line)] bg-[var(--rf-bg)] p-2.5 space-y-1.5 text-[11.5px]">
                              <div className="font-medium text-[var(--rf-fg)]">
                                Fix option A (fastest, no domain needed) — open ReconFlow over an SSH tunnel:
                              </div>
                              <div className="flex items-center justify-between gap-2 bg-[var(--rf-code)] px-2.5 py-1.5 rounded border border-white/10">
                                <code className="font-mono text-[var(--rf-code-fg)] truncate">{sshTunnelHelper.sshCmd}</code>
                                <button
                                  type="button"
                                  onClick={() => void handleCopy('ssh-tunnel-cmd', sshTunnelHelper.sshCmd)}
                                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-[var(--rf-line)] bg-[var(--rf-panel)] text-[11px] text-[var(--rf-fg)] hover:border-[var(--rf-accent)] shrink-0"
                                >
                                  {copiedId === 'ssh-tunnel-cmd' ? (
                                    <Check className="w-3 h-3 text-[var(--rf-ok)]" />
                                  ) : (
                                    <Copy className="w-3 h-3" />
                                  )}
                                  {copiedId === 'ssh-tunnel-cmd' ? 'Copied' : 'Copy'}
                                </button>
                              </div>
                              <p>
                                Then open <code className="font-mono text-[var(--rf-fg)]">{sshTunnelHelper.localUrl}</code> in your browser (a Secure Context) — the trust key initializes automatically. Keep{' '}
                                <strong className="text-[var(--rf-fg)]">Reachable ReconFlow URL</strong> set to{' '}
                                <code className="font-mono text-[var(--rf-fg)]">{activeOrigin}</code> if your agent connects over LAN.
                              </p>
                              <div className="pt-1 font-medium text-[var(--rf-fg)]">
                                Fix option B (production recommended) — enable HTTPS via{' '}
                                <code className="font-mono">sh scripts/setup.sh</code> (Option 1 Caddy or Option 2 Nginx UI).
                              </div>
                            </div>
                          </div>
                        )}
                      </div>
                    )}

                    {effectiveCommands.releaseSource === 'self-hosted' && !binariesBundled && (
                      <div className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-3.5 py-2.5 text-[11.5px] text-[var(--rf-mut)] flex items-start gap-2">
                        <Info className="w-3.5 h-3.5 text-[var(--rf-accent)] shrink-0 mt-0.5" aria-hidden="true" />
                        <span>
                          Docker builds bundle both <code className="font-mono text-[var(--rf-fg)]">linux/amd64</code> and{' '}
                          <code className="font-mono text-[var(--rf-fg)]">linux/arm64</code> binaries automatically. If running directly without Docker, run{' '}
                          <code className="font-mono text-[var(--rf-fg)]">sh scripts/build-agent.sh</code> on your ReconFlow host first.
                        </span>
                      </div>
                    )}

                    {/* Main Install Command */}
                    <div className="rounded-md border border-[var(--rf-accent)]/45 bg-[var(--rf-code)] overflow-hidden">
                      <div className="px-3.5 py-2 border-b border-white/10 flex items-center justify-between gap-2">
                        <span className="font-mono text-[11px] text-[var(--rf-mut)]">
                          Install &amp; enroll command · {agentMode}
                        </span>
                        <button
                          type="button"
                          data-testid="copy-install-cmd-btn"
                          onClick={() => void handleCopy('install-cmd', effectiveCommands.installCommand)}
                          className="inline-flex items-center gap-1.5 px-3 py-1 rounded bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[12px] font-medium hover:brightness-105 whitespace-nowrap transition-colors"
                        >
                          {copiedId === 'install-cmd' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                          {copiedId === 'install-cmd' ? 'Copied' : 'Copy command'}
                        </button>
                      </div>
                      <pre
                        data-testid="install-command-box"
                        className="p-3.5 font-mono text-[12px] text-[var(--rf-code-fg)] whitespace-pre-wrap break-all select-all"
                      >
                        {effectiveCommands.installCommand}
                      </pre>
                    </div>

                    {/* Expandable details */}
                    <div className="divide-y divide-[var(--rf-line)] rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)]/60 overflow-hidden">
                      <div>
                        <button
                          type="button"
                          onClick={() => setShowWhatItDoes((v) => !v)}
                          aria-expanded={showWhatItDoes}
                          className="w-full px-3.5 py-2.5 flex items-center justify-between text-[12px] font-medium text-[var(--rf-fg)] hover:bg-[var(--rf-panel2)]/40 transition-colors"
                        >
                          <span className="flex items-center gap-1.5">
                            {showWhatItDoes ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                            Show what this script does
                          </span>
                          <span className="font-mono text-[11px] text-[var(--rf-mut)]">POSIX sh · SHA-256 verified</span>
                        </button>
                        {showWhatItDoes && (
                          <ul className="px-5 pb-3 pt-2 text-[12px] text-[var(--rf-mut)] space-y-1.5 list-disc border-t border-[var(--rf-line)]">
                            <li>Detects Linux architecture (amd64 / arm64) and downloads <code className="font-mono text-[var(--rf-fg)]">reconflow-agent</code> directly from <code className="font-mono text-[var(--rf-fg)]">{effectiveCommands.releaseBaseUrl}</code>.</li>
                            <li>Verifies the binary against <code className="font-mono text-[var(--rf-fg)]">SHA256SUMS</code> and aborts immediately on mismatch.</li>
                            <li>Creates unprivileged system user <code className="font-mono text-[var(--rf-fg)]">reconflow-agent</code> (or installs under <code className="font-mono text-[var(--rf-fg)]">~/.local/bin</code> when non-root).</li>
                            <li>Generates an Ed25519 key pair (mode <code className="font-mono text-[var(--rf-fg)]">0600</code>), enrolls once with the token, and pins your workspace key via <code className="font-mono text-[var(--rf-fg)]">--trust-key</code>.</li>
                            <li>Starts a hardened systemd service (<code className="font-mono text-[var(--rf-fg)]">NoNewPrivileges=yes</code>, <code className="font-mono text-[var(--rf-fg)]">ProtectSystem=strict</code>) opening an outbound WebSocket only.</li>
                          </ul>
                        )}
                      </div>

                      <div>
                        <button
                          type="button"
                          onClick={() => setShowManualSteps((v) => !v)}
                          aria-expanded={showManualSteps}
                          className="w-full px-3.5 py-2.5 flex items-center justify-between text-[12px] font-medium text-[var(--rf-fg)] hover:bg-[var(--rf-panel2)]/40 transition-colors"
                        >
                          <span className="flex items-center gap-1.5">
                            {showManualSteps ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                            Prefer not to pipe to sh? Download, inspect, then run manually
                          </span>
                          <span className="font-mono text-[11px] text-[var(--rf-mut)]">3 steps</span>
                        </button>
                        {showManualSteps && (
                          <div className="p-3.5 border-t border-[var(--rf-line)] space-y-2">
                            <div className="flex justify-end">
                              <button
                                type="button"
                                onClick={() => void handleCopy('manual-cmd', effectiveCommands.manualDownloadCommand)}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[var(--rf-line)] bg-[var(--rf-panel)] text-[11px] text-[var(--rf-fg)] hover:border-[var(--rf-accent)]"
                              >
                                {copiedId === 'manual-cmd' ? <Check className="w-3 h-3 text-[var(--rf-ok)]" /> : <Copy className="w-3 h-3" />}
                                {copiedId === 'manual-cmd' ? 'Copied' : 'Copy manual steps'}
                              </button>
                            </div>
                            <pre className="font-mono text-[11.5px] text-[var(--rf-code-fg)] whitespace-pre-wrap break-all bg-[var(--rf-code)] p-3 rounded border border-[var(--rf-line)]">
                              {effectiveCommands.manualDownloadCommand}
                            </pre>
                          </div>
                        )}
                      </div>
                    </div>
                  </>
                ) : (
                  <div className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] px-3.5 py-3 text-[12px] text-[var(--rf-mut)]">
                    {agentAuthenticated
                      ? 'This agent is already enrolled and authenticated. Click "Generate new token" above only if you need to re-enroll the host.'
                      : 'Preparing enrollment command...'}
                  </div>
                )}

                {/* Merged Live Connection Status — 3-Step Visual Flow */}
                <div className="rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)]/80 p-4 space-y-4" data-testid="merged-connect-status">
                  <AgentConnectionFlow
                    liveState={liveState}
                    agentAuthenticated={agentAuthenticated}
                    serverName={currentServer?.name ?? name}
                    agentHostname={currentServer?.agentHostname ?? null}
                  />

                  {agentAuthenticated && currentServer ? (
                    <div className="pt-3 border-t border-[var(--rf-line)]/60 text-[12px] text-[var(--rf-fg)] space-y-1">
                      <div className="font-semibold text-[var(--rf-ok)] flex items-center gap-2">
                        <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
                        Agent authenticated and online
                      </div>
                      <p className="text-[var(--rf-mut)]">
                        Connected as <code className="font-mono font-semibold text-[var(--rf-fg)]">agent@{currentServer.agentHostname ?? currentServer.host}</code>{' '}
                        ({currentServer.osInfo ?? 'Linux'} {currentServer.arch ?? ''}). Ready to verify signed execution.
                      </p>
                    </div>
                  ) : (
                    <div className="pt-3 border-t border-[var(--rf-line)]/60 text-[11.5px] text-[var(--rf-mut)] space-y-1">
                      <div className="font-medium text-[var(--rf-fg)]">Troubleshooting if it does not connect after 30s:</div>
                      <ul className="list-disc list-inside space-y-1">
                        <li>
                          Inspect logs: <code className="font-mono text-[var(--rf-fg)]">sudo journalctl -u reconflow-agent -n 40</code>
                        </li>
                        <li>
                          Test reachability: <code className="font-mono text-[var(--rf-fg)]">curl -i {activeOrigin}/healthz</code>
                        </li>
                        <li>
                          Non-root / WSL2 without systemd: <code className="font-mono text-[var(--rf-fg)]">~/.local/bin/reconflow-agent run</code>
                        </li>
                      </ul>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* STEP 5: Test connection */}
            {step === 5 && (
              <div className="space-y-4" data-testid="wizard-step-5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1">
                    <h3 className="text-[15px] font-semibold text-[var(--rf-fg)]">Verify signed execution</h3>
                    <p className="text-[12.5px] text-[var(--rf-mut)]">
                      Signs a <code className="font-mono text-[var(--rf-fg)]">system_info</code> job with your browser&apos;s ECDSA P-256 key, dispatches it over the relay, and verifies the response.
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={testingConn}
                    onClick={() => void handleTestConnection()}
                    data-testid="run-agent-test-btn"
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[12.5px] font-medium hover:brightness-105 disabled:opacity-50 whitespace-nowrap shrink-0 transition-colors"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${testingConn ? 'animate-spin' : ''}`} aria-hidden="true" />
                    {testingConn ? 'Signing & testing...' : 'Run connection test'}
                  </button>
                </div>

                {testResult?.ok && (
                  <div
                    data-testid="connection-successful-card"
                    className="rounded-md border border-[var(--rf-ok)]/45 bg-[var(--rf-ok)]/[0.06] p-4 space-y-3"
                  >
                    <div className="flex items-center gap-2 text-[14px] font-semibold text-[var(--rf-ok)]">
                      <CheckCircle2 className="w-4 h-4" aria-hidden="true" />
                      Connection successful
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 font-mono text-[12px]">
                      <div>
                        <div className="text-[10.5px] text-[var(--rf-mut)]">Hostname</div>
                        <div className="text-[var(--rf-fg)] truncate mt-0.5">{testResult.hostname}</div>
                      </div>
                      <div>
                        <div className="text-[10.5px] text-[var(--rf-mut)]">OS / Arch</div>
                        <div className="text-[var(--rf-fg)] truncate mt-0.5">{testResult.osInfo} ({testResult.arch})</div>
                      </div>
                      <div>
                        <div className="text-[10.5px] text-[var(--rf-mut)]">Latency</div>
                        <div className="text-[var(--rf-ok)] mt-0.5 tabular-nums">{testResult.latencyMs} ms</div>
                      </div>
                      <div>
                        <div className="text-[10.5px] text-[var(--rf-mut)]">Agent version</div>
                        <div className="text-[var(--rf-fg)] mt-0.5 tabular-nums">v{testResult.agentVersion}</div>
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
                    Click <strong className="text-[var(--rf-fg)]">Run connection test</strong> to verify signed command delivery and detect installed recon binaries.
                  </div>
                )}
              </div>
            )}

            {/* STEP 6: Install tools */}
            {step === 6 && (
              <div className="space-y-4" data-testid="wizard-step-6">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1">
                    <h3 className="text-[15px] font-semibold text-[var(--rf-fg)]">Install recon tools</h3>
                    <p className="text-[12.5px] text-[var(--rf-mut)]">
                      {agentMode === 'allow-installs'
                        ? 'Checks installed tools via version commands first, then installs missing tools via signed agent jobs. Logs are saved on the server.'
                        : 'Recon-only mode disables remote tool installation. Copy any manual install command below to run directly on your server.'}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {agentAuthenticated && (
                      <button
                        type="button"
                        disabled={checkingInstalledTools || installingTools}
                        onClick={() => void runToolVersionCheck({ autoSelectMissing: true })}
                        data-testid="recheck-tool-versions-btn"
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[12px] text-[var(--rf-fg)] hover:border-[var(--rf-accent)] disabled:opacity-45 whitespace-nowrap"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${checkingInstalledTools ? 'animate-spin' : ''}`} aria-hidden="true" />
                        {checkingInstalledTools ? 'Checking versions...' : 'Check versions'}
                      </button>
                    )}
                    {Object.keys(toolStates).length > 0 && (
                      <button
                        type="button"
                        onClick={handleDownloadInstallLog}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] text-[12px] text-[var(--rf-fg)] hover:border-[var(--rf-accent)] whitespace-nowrap"
                      >
                        <Download className="w-3.5 h-3.5" aria-hidden="true" />
                        Download log
                      </button>
                    )}
                    {agentMode === 'allow-installs' && (
                      <button
                        type="button"
                        disabled={installingTools || checkingInstalledTools || selectedTools.length === 0}
                        onClick={() => void handleInstallSelectedTools()}
                        data-testid="install-selected-tools-btn"
                        className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[12.5px] font-medium hover:brightness-105 disabled:opacity-50 whitespace-nowrap"
                      >
                        <Wrench className="w-3.5 h-3.5" aria-hidden="true" />
                        {installingTools ? 'Installing...' : `Install selected (${selectedTools.length})`}
                      </button>
                    )}
                  </div>
                </div>

                {checkingInstalledTools && (
                  <div
                    data-testid="checking-tools-banner"
                    className="rounded-md border border-[var(--rf-accent)]/40 bg-[var(--rf-accent)]/[0.06] px-3.5 py-2.5 text-[12px] text-[var(--rf-fg)] flex items-center gap-2"
                  >
                    <Loader2 className="w-3.5 h-3.5 text-[var(--rf-accent)] animate-spin shrink-0" aria-hidden="true" />
                    Detecting already-installed tools on your server using version commands (<code className="font-mono">-v</code>)...
                  </div>
                )}

                <div className="divide-y divide-[var(--rf-line)] rounded-md border border-[var(--rf-line)] bg-[var(--rf-bg)] overflow-hidden" data-testid="installable-tools-list">
                  {INSTALLABLE_TOOLS.map((t) => {
                    const checked = selectedTools.includes(t.id);
                    const st = toolStates[t.id];
                    const toolInfo = currentServer?.tools?.[t.id];
                    const alreadyInstalled = Boolean(toolInfo?.installed);
                    const cleanedVersion = cleanToolVersion(toolInfo?.version);
                    return (
                      <div key={t.id} className="px-3.5 py-3 space-y-1.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <label className="flex items-center gap-3 cursor-pointer min-w-0">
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
                              <div className="flex items-center gap-2 text-[12.5px] flex-wrap">
                                <span className="font-mono font-semibold text-[var(--rf-fg)]">{t.name}</span>
                                {alreadyInstalled && (
                                  <span className="font-mono text-[11px] text-[var(--rf-ok)]">
                                    · installed{cleanedVersion ? ` (${cleanedVersion})` : ''}
                                  </span>
                                )}
                                {st && (
                                  <span
                                    className={`font-mono text-[11px] ${
                                      st.status === 'done'
                                        ? 'text-[var(--rf-ok)]'
                                        : st.status === 'failed'
                                          ? 'text-[var(--rf-bad)]'
                                          : st.status === 'running'
                                            ? 'text-[var(--rf-accent)]'
                                            : 'text-[var(--rf-mut)]'
                                    }`}
                                  >
                                    · {st.status}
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
                                  className="px-2.5 py-1 rounded border border-[var(--rf-accent)] text-[11.5px] text-[var(--rf-accent)] hover:bg-[var(--rf-accent)]/10 whitespace-nowrap"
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
                                  className="px-2.5 py-1 rounded border border-[var(--rf-line)] text-[11.5px] text-[var(--rf-mut)] hover:text-[var(--rf-fg)] whitespace-nowrap"
                                >
                                  Skip
                                </button>
                              </>
                            )}
                            <button
                              type="button"
                              onClick={() => void handleCopy(`manual-${t.id}`, t.manualCmd)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[var(--rf-line)] bg-[var(--rf-panel)] text-[11.5px] text-[var(--rf-mut)] hover:text-[var(--rf-fg)] whitespace-nowrap"
                            >
                              {copiedId === `manual-${t.id}` ? <Check className="w-3 h-3 text-[var(--rf-ok)]" /> : <Copy className="w-3 h-3" />}
                              {copiedId === `manual-${t.id}` ? 'Copied' : 'Copy manual'}
                            </button>
                          </div>
                        </div>

                        {st?.error && (
                          <div className="pl-6 text-[11.5px] font-mono text-[var(--rf-bad)]">{st.error}</div>
                        )}
                      </div>
                    );
                  })}
                </div>

                {/* Live Install Terminal — placed at the BOTTOM and persisted on server */}
                <LiveInstallTerminal
                  entries={terminalEntries}
                  activeTool={activeInstallTool}
                  isRunning={installingTools || checkingInstalledTools || Boolean(activeInstallTool)}
                  startedAtMs={installStartedAtMs}
                  onClear={() => {
                    userClearedLogsRef.current = true;
                    terminalEntriesRef.current = [];
                    setTerminalEntries([]);
                    if (serverId) {
                      void clearServerInstallLogs(serverId);
                    }
                  }}
                  onDownload={Object.keys(toolStates).length > 0 ? handleDownloadInstallLog : undefined}
                  testId="tool-install-terminal"
                  emptyHint={
                    agentMode === 'allow-installs'
                      ? 'Version checks and live install stdout/stderr stream here and are automatically saved on the server.'
                      : 'Agent is in recon-only mode. Version check output appears here and is saved on the server.'
                  }
                />
              </div>
            )}
          </div>
        </div>

        {/* Footer Navigation with Truthful Gating */}
        <div className="px-5 py-3.5 border-t border-[var(--rf-line)] bg-[var(--rf-panel)] flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div>
            {step > 1 ? (
              <button
                type="button"
                disabled={busy || installingTools}
                onClick={() => {
                  setErrorMsg(null);
                  setStep((s) => Math.max(1, s - 1) as WizardStep);
                }}
                className="px-3.5 py-2 rounded-md border border-[var(--rf-line)] text-[12.5px] text-[var(--rf-mut)] hover:text-[var(--rf-fg)] hover:border-[var(--rf-mut)] disabled:opacity-40 whitespace-nowrap transition-colors"
              >
                Back
              </button>
            ) : (
              <button
                type="button"
                onClick={onClose}
                className="px-3.5 py-2 rounded-md border border-[var(--rf-line)] text-[12.5px] text-[var(--rf-mut)] hover:text-[var(--rf-fg)] hover:border-[var(--rf-mut)] whitespace-nowrap transition-colors"
              >
                Cancel
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {step === 1 && (
              <button
                type="button"
                disabled={busy || !name.trim()}
                onClick={() => void handleStep1Next()}
                data-testid="wizard-step1-next"
                className="px-4 py-2 rounded-md bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[12.5px] font-medium hover:brightness-105 disabled:opacity-45 whitespace-nowrap transition-colors"
              >
                {busy ? 'Creating server...' : 'Next: Check server'}
              </button>
            )}

            {step === 2 && (
              <>
                {!preflight && (
                  <button
                    type="button"
                    data-testid="wizard-step2-skip"
                    onClick={handleStep2Skip}
                    className="px-3.5 py-2 rounded-md border border-[var(--rf-line)] text-[12.5px] text-[var(--rf-fg)] hover:border-[var(--rf-accent)] whitespace-nowrap transition-colors"
                  >
                    Skip check
                  </button>
                )}
                <button
                  type="button"
                  disabled={!preflight}
                  onClick={handleStep2Next}
                  data-testid="wizard-step2-next"
                  className="px-4 py-2 rounded-md bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[12.5px] font-medium hover:brightness-105 disabled:opacity-45 disabled:cursor-not-allowed whitespace-nowrap transition-colors"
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
                className="px-4 py-2 rounded-md bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[12.5px] font-medium hover:brightness-105 disabled:opacity-45 whitespace-nowrap transition-colors"
              >
                {busy ? 'Preparing command...' : 'Next: Install & connect'}
              </button>
            )}

            {step === 4 && (
              <button
                type="button"
                disabled={!agentAuthenticated}
                onClick={() => setStep(5)}
                data-testid="wizard-step4-next"
                className="px-4 py-2 rounded-md bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[12.5px] font-medium hover:brightness-105 disabled:opacity-45 disabled:cursor-not-allowed whitespace-nowrap transition-colors"
              >
                Next: Test connection
              </button>
            )}

            {step === 5 && (
              <>
                {!testResult?.ok && (
                  <button
                    type="button"
                    data-testid="wizard-step5-skip"
                    onClick={() => {
                      setConnectionTestSkipped(true);
                      setStep(6);
                    }}
                    className="px-3.5 py-2 rounded-md border border-[var(--rf-line)] text-[12.5px] text-[var(--rf-fg)] hover:border-[var(--rf-accent)] whitespace-nowrap transition-colors"
                  >
                    Skip test
                  </button>
                )}
                <button
                  type="button"
                  disabled={!testResult?.ok}
                  onClick={() => setStep(6)}
                  data-testid="wizard-step5-next"
                  className="px-4 py-2 rounded-md bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[12.5px] font-medium hover:brightness-105 disabled:opacity-45 disabled:cursor-not-allowed whitespace-nowrap transition-colors"
                >
                  Next: Install tools
                </button>
              </>
            )}

            {step === 6 && (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleClosePaused}
                  data-testid="wizard-pause-btn"
                  className="px-3.5 py-2 rounded-md border border-[var(--rf-line)] text-[12.5px] text-[var(--rf-mut)] hover:text-[var(--rf-fg)] hover:border-[var(--rf-mut)] whitespace-nowrap transition-colors"
                >
                  Continue later
                </button>
                <button
                  type="button"
                  disabled={installingTools}
                  onClick={handleFinishSetup}
                  data-testid="wizard-finish-btn"
                  className="px-4 py-2 rounded-md bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] text-[12.5px] font-medium hover:brightness-105 disabled:opacity-45 whitespace-nowrap transition-colors"
                >
                  Done
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function StepStatusIcon({ num, status }: { num: WizardStep; status: WizardStepStatus }) {
  if (status === 'completed') {
    return (
      <span className="w-5 h-5 rounded-full bg-[var(--rf-ok)]/15 border border-[var(--rf-ok)]/50 text-[var(--rf-ok)] inline-flex items-center justify-center shrink-0">
        <Check className="w-3 h-3" aria-hidden="true" />
      </span>
    );
  }
  if (status === 'skipped') {
    return (
      <span className="w-5 h-5 rounded-full bg-[var(--rf-panel2)] border border-[var(--rf-line)] text-[var(--rf-mut)] inline-flex items-center justify-center shrink-0">
        <Minus className="w-3 h-3" aria-hidden="true" />
      </span>
    );
  }
  if (status === 'awaiting') {
    return (
      <span className="w-5 h-5 rounded-full bg-[var(--rf-warn)]/12 border border-[var(--rf-warn)]/50 text-[var(--rf-warn)] inline-flex items-center justify-center shrink-0">
        <Clock className="w-3 h-3" aria-hidden="true" />
      </span>
    );
  }
  if (status === 'locked') {
    return (
      <span className="w-5 h-5 rounded-full border border-[var(--rf-line)]/60 text-[var(--rf-mut)]/60 inline-flex items-center justify-center shrink-0">
        <Lock className="w-2.5 h-2.5" aria-hidden="true" />
      </span>
    );
  }
  if (status === 'current') {
    return (
      <span className="w-5 h-5 rounded-full bg-[var(--rf-accent)] text-[var(--rf-accent-fg)] font-mono text-[11px] font-semibold inline-flex items-center justify-center shrink-0 tabular-nums">
        {num}
      </span>
    );
  }
  return (
    <span className="w-5 h-5 rounded-full border border-[var(--rf-line)] text-[var(--rf-mut)] font-mono text-[11px] inline-flex items-center justify-center shrink-0 tabular-nums">
      {num}
    </span>
  );
}
