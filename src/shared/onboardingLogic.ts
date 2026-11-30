import { redactSecrets } from './safeCommand';
import type {
  LatencyRating,
  OnboardingMode,
  OnboardingStepState,
  PrivilegeLevel,
} from './types';

export interface SelectableToolInfo {
  id: 'go' | 'subfinder' | 'amass' | 'gau' | 'nuclei' | 'dnsrecon' | 'httpx' | 'theHarvester';
  label: string;
  binary: string;
  purpose: string;
  sizeEstimate: string;
  timeEstimate: string;
  category: 'toolchain' | 'go_tool' | 'python_uv_tool';
  githubRepo?: string;
  versionArgs: string[];
  versionRegex: string;
  compileWarning?: boolean;
}

export const SELECTABLE_TOOLS: SelectableToolInfo[] = [
  {
    id: 'go',
    label: 'Go toolchain',
    binary: 'go',
    purpose: 'Required compiler and runtime for ProjectDiscovery, gau, and Amass v5.',
    sizeEstimate: '~240 MB',
    timeEstimate: '30–60 s',
    category: 'toolchain',
    versionArgs: ['version'],
    versionRegex: 'go([0-9]+\\.[0-9]+(?:\\.[0-9]+)?)',
  },
  {
    id: 'subfinder',
    label: 'subfinder',
    binary: 'subfinder',
    purpose: 'Fast passive subdomain enumeration from public certificate and OSINT sources.',
    sizeEstimate: '~35 MB',
    timeEstimate: '30–90 s',
    category: 'go_tool',
    githubRepo: 'projectdiscovery/subfinder',
    versionArgs: ['-version'],
    versionRegex: 'v?([0-9]+\\.[0-9]+\\.[0-9]+)',
    compileWarning: true,
  },
  {
    id: 'amass',
    label: 'amass (v5)',
    binary: 'amass',
    purpose: 'Deep subdomain enumeration and Open Asset Model relationship mapping.',
    sizeEstimate: '~75 MB',
    timeEstimate: '2–5 min',
    category: 'go_tool',
    githubRepo: 'owasp-amass/amass',
    versionArgs: ['-version'],
    versionRegex: 'v?([0-9]+\\.[0-9]+\\.[0-9]+)',
    compileWarning: true,
  },
  {
    id: 'gau',
    label: 'gau',
    binary: 'gau',
    purpose: 'Historical URL discovery from Wayback Machine, Common Crawl, OTX, and URLScan.',
    sizeEstimate: '~20 MB',
    timeEstimate: '20–60 s',
    category: 'go_tool',
    githubRepo: 'lc/gau',
    versionArgs: ['--version'],
    versionRegex: 'v?([0-9]+\\.[0-9]+\\.[0-9]+)',
    compileWarning: true,
  },
  {
    id: 'nuclei',
    label: 'nuclei + templates',
    binary: 'nuclei',
    purpose: 'Template-based security scanner (runs non-intrusive recon tags by default).',
    sizeEstimate: '~260 MB',
    timeEstimate: '2–4 min',
    category: 'go_tool',
    githubRepo: 'projectdiscovery/nuclei',
    versionArgs: ['-version'],
    versionRegex: 'v?([0-9]+\\.[0-9]+\\.[0-9]+)',
    compileWarning: true,
  },
  {
    id: 'httpx',
    label: 'httpx (ProjectDiscovery)',
    binary: 'httpx',
    purpose: 'Probes discovered hosts for live HTTP services, status codes, titles, and tech.',
    sizeEstimate: '~38 MB',
    timeEstimate: '30–90 s',
    category: 'go_tool',
    githubRepo: 'projectdiscovery/httpx',
    versionArgs: ['-version'],
    versionRegex: 'v?([0-9]+\\.[0-9]+\\.[0-9]+)',
    compileWarning: true,
  },
  {
    id: 'dnsrecon',
    label: 'dnsrecon (via uv)',
    binary: 'dnsrecon',
    purpose: 'DNS record enumeration (A, AAAA, MX, NS, TXT, SOA, SRV) and zone checks.',
    sizeEstimate: '~95 MB',
    timeEstimate: '45–90 s',
    category: 'python_uv_tool',
    versionArgs: ['--version'],
    versionRegex: '([0-9]+\\.[0-9]+\\.[0-9]+)',
  },
  {
    id: 'theHarvester',
    label: 'theHarvester (via uv)',
    binary: 'theHarvester',
    purpose: 'OSINT collector for emails, subdomains, and public host intelligence.',
    sizeEstimate: '~130 MB',
    timeEstimate: '1–2 min',
    category: 'python_uv_tool',
    versionArgs: ['-h'],
    versionRegex: '([0-9]+\\.[0-9]+\\.[0-9]+)',
  },
];

export const DEFAULT_SELECTED_TOOL_IDS: SelectableToolInfo['id'][] = SELECTABLE_TOOLS.map((t) => t.id);

export const OUTBOUND_CHECK_HOSTS = [
  'github.com',
  'go.dev',
  'proxy.golang.org',
  'raw.githubusercontent.com',
] as const;

export const REQUIRED_BASE_PACKAGES = [
  'curl',
  'git',
  'unzip',
  'jq',
  'build-essential',
  'ca-certificates',
] as const;

export const MIN_DISK_FREE_MB = 3072; // 3 GB

/**
 * Builds the explicit PATH and GOBIN prefix prepended to EVERY non-interactive SSH command.
 * Non-interactive SSH shells do not source ~/.profile or ~/.bashrc, so ReconFlow never
 * relies on shell rc files to locate Go, uv, or installed recon tools.
 */
export function buildPathPrefix(options?: { includeGobin?: boolean; extraEntries?: string[] }): string {
  const entries = [
    '$HOME/reconflow/bin',
    '$HOME/go/bin',
    '$HOME/.local/bin',
    '$HOME/.local/go/bin',
    '/usr/local/go/bin',
    ...(options?.extraEntries ?? []),
    '$PATH',
  ];
  const deduped = Array.from(new Set(entries));
  const pathExport = `export PATH="${deduped.join(':')}"`;
  if (options?.includeGobin === false) {
    return `${pathExport};`;
  }
  return `${pathExport}; export GOBIN="$HOME/go/bin";`;
}

/**
 * Maps Linux `uname -m` values to Go / GitHub release architecture names.
 */
export function mapArchitecture(unameM: string): {
  goArch: 'amd64' | 'arm64' | '386' | 'armv6l' | 'ppc64le' | 's390x';
  releaseAliases: string[];
  supported: boolean;
} {
  const normalized = unameM.trim().toLowerCase();
  switch (normalized) {
    case 'x86_64':
    case 'amd64':
    case 'x64':
      return { goArch: 'amd64', releaseAliases: ['amd64', 'x86_64', 'x64'], supported: true };
    case 'aarch64':
    case 'arm64':
    case 'armv8l':
    case 'armv8b':
      return { goArch: 'arm64', releaseAliases: ['arm64', 'aarch64'], supported: true };
    case 'i386':
    case 'i686':
    case '386':
      return { goArch: '386', releaseAliases: ['386', 'i386', '386'], supported: true };
    case 'armv7l':
    case 'armv6l':
    case 'armhf':
      return { goArch: 'armv6l', releaseAliases: ['armv6l', 'armv7', 'arm'], supported: true };
    case 'ppc64le':
      return { goArch: 'ppc64le', releaseAliases: ['ppc64le'], supported: true };
    case 's390x':
      return { goArch: 's390x', releaseAliases: ['s390x'], supported: true };
    default:
      return { goArch: 'amd64', releaseAliases: ['amd64', 'x86_64'], supported: false };
  }
}

export interface PrivilegeProbeInput {
  uid: number;
  sudoBinaryPresent: boolean;
  sudoNonInteractiveExitCode: number;
  sudoNonInteractiveStderr?: string;
  groups?: string[];
}

/**
 * Classifies server privilege level cleanly without ever guessing or running sudo blindly.
 */
export function detectPrivilegeLevel(probe: PrivilegeProbeInput): {
  level: PrivilegeLevel;
  label: string;
  canUseFullSetup: boolean;
  needsSudoPassword: boolean;
} {
  if (probe.uid === 0) {
    return {
      level: 'root',
      label: 'root (UID 0)',
      canUseFullSetup: true,
      needsSudoPassword: false,
    };
  }
  if (!probe.sudoBinaryPresent) {
    return {
      level: 'no_sudo',
      label: 'no sudo installed',
      canUseFullSetup: false,
      needsSudoPassword: false,
    };
  }
  if (probe.sudoNonInteractiveExitCode === 0) {
    return {
      level: 'passwordless_sudo',
      label: 'passwordless sudo',
      canUseFullSetup: true,
      needsSudoPassword: false,
    };
  }

  const stderr = (probe.sudoNonInteractiveStderr ?? '').toLowerCase();
  if (
    stderr.includes('not in the sudoers file') ||
    stderr.includes('may not run sudo') ||
    stderr.includes('is not allowed to execute')
  ) {
    return {
      level: 'no_sudo',
      label: 'user is not in sudoers',
      canUseFullSetup: false,
      needsSudoPassword: false,
    };
  }

  // `sudo -n true` returns exit 1 with "a password is required" when user can sudo with a password.
  const inSudoGroup = (probe.groups ?? []).some((g) => g === 'sudo' || g === 'wheel' || g === 'admin');
  if (
    stderr.includes('password is required') ||
    stderr.includes('a password is required') ||
    stderr.includes('terminal is required') ||
    inSudoGroup
  ) {
    return {
      level: 'password_sudo',
      label: 'sudo needs a password',
      canUseFullSetup: true,
      needsSudoPassword: true,
    };
  }

  return {
    level: 'no_sudo',
    label: 'no sudo access',
    canUseFullSetup: false,
    needsSudoPassword: false,
  };
}

export function classifyLatency(avgMs: number): {
  rating: LatencyRating;
  label: string;
} {
  if (avgMs < 300) {
    return { rating: 'good', label: 'good' };
  }
  if (avgMs <= 1500) {
    return { rating: 'slow_but_fine', label: 'slow but fine' };
  }
  return { rating: 'high', label: 'high latency, runs will work but feel slow' };
}

export function formatLatencyShort(avgMs: number): string {
  if (avgMs >= 1000) {
    return `${(avgMs / 1000).toFixed(1)} s`;
  }
  return `${Math.round(avgMs)} ms`;
}

export function detectRestrictedShell(shellPath: string, probeStdout: string): {
  restricted: boolean;
  reason?: string;
} {
  const base = shellPath.trim().split('/').pop() ?? '';
  if (['rbash', 'rksh', 'rzsh', 'nologin', 'false', 'git-shell', 'scponly'].includes(base)) {
    return {
      restricted: true,
      reason: `User login shell is "${shellPath}", which restricts command execution.`,
    };
  }
  if (!probeStdout.includes('__RF_SHELL_OK__')) {
    return {
      restricted: true,
      reason: 'Remote SSH account appears to run a forced command or non-standard shell.',
    };
  }
  return { restricted: false };
}

export interface GoReleaseEntry {
  version: string;
  stable?: boolean;
  files?: Array<{
    filename: string;
    os: string;
    arch: string;
    sha256: string;
    kind: string;
  }>;
}

export interface ResolvedGoRelease {
  version: string;
  filename: string;
  url: string;
  sha256: string;
  arch: string;
}

/**
 * Resolves the latest stable Linux Go release archive and SHA-256 checksum
 * from the official `https://go.dev/dl/?mode=json` response.
 */
export function resolveLatestGoRelease(dlJsonText: string, unameM: string): ResolvedGoRelease {
  let parsed: unknown;
  try {
    parsed = JSON.parse(dlJsonText);
  } catch {
    throw new Error('Could not parse JSON returned by https://go.dev/dl/?mode=json');
  }
  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new Error('go.dev/dl/?mode=json returned no Go releases');
  }

  const { goArch } = mapArchitecture(unameM);
  const stableEntries = (parsed as GoReleaseEntry[]).filter((e) => e.stable !== false);
  const candidates = stableEntries.length > 0 ? stableEntries : (parsed as GoReleaseEntry[]);

  for (const release of candidates) {
    if (!release.version || !Array.isArray(release.files)) continue;
    const match = release.files.find(
      (f) => f.os === 'linux' && f.arch === goArch && f.kind === 'archive' && f.filename.endsWith('.tar.gz'),
    );
    if (match && /^[a-f0-9]{64}$/i.test(match.sha256)) {
      return {
        version: release.version,
        filename: match.filename,
        url: `https://go.dev/dl/${match.filename}`,
        sha256: match.sha256.toLowerCase(),
        arch: goArch,
      };
    }
  }

  throw new Error(`No stable Linux ${goArch} Go archive found in go.dev/dl/?mode=json`);
}

export function classifySshAuthError(
  rawError: string,
  authType: 'private_key' | 'password',
  username: string,
): {
  category:
    | 'wrong_key'
    | 'passphrase_needed'
    | 'password_rejected'
    | 'key_not_authorized'
    | 'root_login_disabled'
    | 'unknown';
  reason: string;
  fixHint: string;
} {
  const lower = rawError.toLowerCase();

  if (
    lower.includes('encrypted private key') ||
    lower.includes('bad passphrase') ||
    lower.includes('cannot parse privatekey') ||
    lower.includes('passphrase')
  ) {
    if (lower.includes('no passphrase') || lower.includes('passphrase required') || lower.includes('encrypted')) {
      return {
        category: 'passphrase_needed',
        reason: 'Your SSH private key is encrypted and requires its passphrase.',
        fixHint: 'Click "Edit creds", enter the private key passphrase, and retry the connection check.',
      };
    }
    return {
      category: 'wrong_key',
      reason: 'The SSH private key format is invalid or the passphrase is incorrect.',
      fixHint: 'Paste a valid OpenSSH or PEM private key (including BEGIN/END header lines) and verify its passphrase.',
    };
  }

  if (lower.includes('unsupported key format') || lower.includes('malformed') || lower.includes('invalid private key')) {
    return {
      category: 'wrong_key',
      reason: 'The private key could not be parsed.',
      fixHint: 'Ensure you pasted the private key (not the .pub public key) with complete BEGIN/END lines.',
    };
  }

  if (username === 'root' && (lower.includes('all configured authentication methods failed') || lower.includes('permission denied'))) {
    return {
      category: 'root_login_disabled',
      reason: 'SSH login as root was rejected (PermitRootLogin is often disabled on Ubuntu/cloud servers).',
      fixHint: 'Switch the SSH username to your regular user (e.g. ubuntu, debian, ec2-user) and let ReconFlow use sudo during setup.',
    };
  }

  if (authType === 'password' && (lower.includes('authentication') || lower.includes('password') || lower.includes('permission denied'))) {
    return {
      category: 'password_rejected',
      reason: 'Password rejected by the server (or PasswordAuthentication is disabled in sshd_config).',
      fixHint: 'Check the username and password, or switch to SSH private key authentication in Edit creds.',
    };
  }

  if (authType === 'private_key' && (lower.includes('authentication') || lower.includes('publickey') || lower.includes('permission denied'))) {
    return {
      category: 'key_not_authorized',
      reason: `The server rejected this private key for user "${username}" (not found in ~/.ssh/authorized_keys).`,
      fixHint: `Confirm the matching public key is in ~${username}/.ssh/authorized_keys with chmod 600, and verify the SSH username.`,
    };
  }

  return {
    category: 'unknown',
    reason: rawError || 'SSH authentication failed.',
    fixHint: 'Check the username, credential, and sshd logs (/var/log/auth.log) on the server.',
  };
}

export interface StepOutcomeEvaluation {
  status: 'done' | 'failed';
  stderrTail: string[];
  reason?: string;
  fixHint?: string;
}

/**
 * Enforces Section 2 Step Status Rules:
 * - A step is `done` ONLY if exitCode === 0 AND verifyPassed === true.
 * - Exit code 127 is diagnosed as a PATH / missing binary issue.
 * - Captures last 20 lines of stderr on failure.
 */
export function evaluateStepOutcome(params: {
  exitCode: number;
  verifyPassed: boolean;
  verifyFailureReason?: string;
  stderrLines: string[];
  stdoutLines?: string[];
  stepTitle: string;
}): StepOutcomeEvaluation {
  const { exitCode, verifyPassed, verifyFailureReason, stderrLines, stdoutLines = [], stepTitle } = params;
  const cleanedStderr = stderrLines.filter((l) => l.trim().length > 0);
  const stderrTail = cleanedStderr.slice(-20);

  if (exitCode === 0 && verifyPassed) {
    return { status: 'done', stderrTail: [] };
  }

  const combined = [...cleanedStderr, ...stdoutLines.slice(-20)].join('\n').toLowerCase();

  if (exitCode === 127 || combined.includes('command not found') || combined.includes(': not found')) {
    return {
      status: 'failed',
      stderrTail: stderrTail.length > 0 ? stderrTail : stdoutLines.slice(-20),
      reason: `A required command was not found on the server (exit code ${exitCode || 127}).`,
      fixHint:
        'Check that prerequisites and Go are installed and reachable on PATH ($HOME/reconflow/bin, $HOME/go/bin, $HOME/.local/bin, /usr/local/go/bin). Retry from the earlier prerequisite or Go step.',
    };
  }

  if (
    combined.includes('permission denied') ||
    combined.includes('are you root') ||
    combined.includes('could not open lock file /var/lib/dpkg')
  ) {
    return {
      status: 'failed',
      stderrTail,
      reason: 'Permission denied while running a privileged system operation.',
      fixHint:
        'This step requires root/sudo privileges. Provide your sudo password in Full setup, or switch to User-only setup (no root).',
    };
  }

  if (combined.includes('could not get lock') || combined.includes('dpkg frontend lock')) {
    return {
      status: 'failed',
      stderrTail,
      reason: 'Another package manager process (such as unattended-upgrades) is holding the dpkg lock.',
      fixHint: 'Wait a minute for background updates to finish and click "Retry from this step".',
    };
  }

  if (combined.includes('no space left on device')) {
    return {
      status: 'failed',
      stderrTail,
      reason: 'The server ran out of free disk space during installation.',
      fixHint: 'Free at least 3 GB on the target filesystem (`df -h`), then retry this step.',
    };
  }

  if (
    combined.includes('could not resolve host') ||
    combined.includes('temporary failure in name resolution') ||
    combined.includes('connection timed out') ||
    combined.includes('tls handshake timeout')
  ) {
    return {
      status: 'failed',
      stderrTail,
      reason: 'The server could not reach download hosts over HTTPS.',
      fixHint: 'Verify outbound DNS and port 443 egress to github.com, go.dev, and proxy.golang.org on the server.',
    };
  }

  if (exitCode === 0 && !verifyPassed) {
    return {
      status: 'failed',
      stderrTail: stderrTail.length > 0 ? stderrTail : stdoutLines.slice(-20),
      reason: verifyFailureReason ?? `Install command exited 0, but verification for "${stepTitle}" failed.`,
      fixHint: 'Inspect the command output below or copy the manual commands to verify the binary on the server.',
    };
  }

  return {
    status: 'failed',
    stderrTail: stderrTail.length > 0 ? stderrTail : stdoutLines.slice(-20),
    reason: `${stepTitle} exited with code ${exitCode}.`,
    fixHint: 'Expand the step logs below, fix the reported issue on the server, or click "Copy manual commands" to run it directly.',
  };
}

/**
 * Marks any pending step whose dependency failed (or is itself blocked) as `blocked`.
 */
export function propagateBlockedSteps(steps: OnboardingStepState[]): OnboardingStepState[] {
  const statusById = new Map<string, OnboardingStepState['status']>();
  return steps.map((step) => {
    const deps = step.dependsOn ?? [];
    const failedDep = deps.find((depId) => {
      const st = statusById.get(depId);
      return st === 'failed' || st === 'blocked';
    });
    if (failedDep && step.status === 'pending') {
      const blockedStep: OnboardingStepState = {
        ...step,
        status: 'blocked',
        summary: `Blocked because "${failedDep}" failed`,
        reason: `Skipped automatically because prerequisite step "${failedDep}" did not succeed.`,
        fixHint: `Fix and retry "${failedDep}" first, then this step will resume automatically.`,
      };
      statusById.set(blockedStep.id, blockedStep.status);
      return blockedStep;
    }
    statusById.set(step.id, step.status);
    return step;
  });
}

/**
 * Builds package manager commands for Stage E (prerequisites) using `sudo -S -p ''` when needed.
 */
export function buildPrereqInstallCommands(params: {
  packageManager: string;
  useSudo: boolean;
}): {
  commands: string[];
  displayCommand: string;
  lockWaitSupported: boolean;
} {
  const pm = params.packageManager.trim().toLowerCase();
  const sudoPrefix = params.useSudo ? "sudo -S -p '' " : '';

  if (pm === 'apt-get' || pm === 'apt') {
    const updateCmd = `${sudoPrefix}env DEBIAN_FRONTEND=noninteractive apt-get -o DPkg::Lock::Timeout=120 update`;
    const installCmd = `${sudoPrefix}env DEBIAN_FRONTEND=noninteractive apt-get -o DPkg::Lock::Timeout=120 install -y curl git unzip jq build-essential ca-certificates`;
    return {
      commands: [updateCmd, installCmd],
      displayCommand: `${updateCmd} && ${installCmd}`,
      lockWaitSupported: true,
    };
  }
  if (pm === 'dnf') {
    const cmd = `${sudoPrefix}dnf install -y curl git unzip jq gcc make ca-certificates`;
    return { commands: [cmd], displayCommand: cmd, lockWaitSupported: false };
  }
  if (pm === 'yum') {
    const cmd = `${sudoPrefix}yum install -y curl git unzip jq gcc make ca-certificates`;
    return { commands: [cmd], displayCommand: cmd, lockWaitSupported: false };
  }
  if (pm === 'apk') {
    const cmd = `${sudoPrefix}apk add --no-cache curl git unzip jq build-base ca-certificates`;
    return { commands: [cmd], displayCommand: cmd, lockWaitSupported: false };
  }
  if (pm === 'pacman') {
    const cmd = `${sudoPrefix}pacman -Sy --noconfirm --needed curl git unzip jq base-devel ca-certificates`;
    return { commands: [cmd], displayCommand: cmd, lockWaitSupported: false };
  }
  const fallback = `${sudoPrefix}env DEBIAN_FRONTEND=noninteractive apt-get -o DPkg::Lock::Timeout=120 update && ${sudoPrefix}env DEBIAN_FRONTEND=noninteractive apt-get -o DPkg::Lock::Timeout=120 install -y curl git unzip jq build-essential ca-certificates`;
  return { commands: [fallback], displayCommand: fallback, lockWaitSupported: true };
}

/**
 * Generates the official go.dev/doc/install script (Stage F) with SHA-256 checksum verification,
 * clean removal before extraction, explicit PATH persistence, and binary verification.
 */
export function buildGoInstallScript(params: {
  mode: OnboardingMode;
  useSudo: boolean;
  goRelease?: ResolvedGoRelease;
}): string {
  const { mode, useSudo, goRelease } = params;
  const sudo = mode === 'full' && useSudo ? "sudo -S -p '' " : '';
  const goRoot = mode === 'full' ? '/usr/local/go' : '$HOME/.local/go';
  const goBin = `${goRoot}/bin/go`;

  const lines: string[] = [
    'set -eu',
    buildPathPrefix({ includeGobin: true }),
    'TMPDIR=$(mktemp -d "${TMPDIR:-/tmp}/rf-go-XXXXXX")',
    'trap \'rm -rf "$TMPDIR"\' EXIT',
    'UNAME_M=$(uname -m)',
    'case "$UNAME_M" in',
    '  x86_64|amd64) GOARCH="amd64" ;;',
    '  aarch64|arm64) GOARCH="arm64" ;;',
    '  i386|i686) GOARCH="386" ;;',
    '  armv7l|armv6l) GOARCH="armv6l" ;;',
    '  *) echo "Unsupported CPU architecture: $UNAME_M" >&2; exit 1 ;;',
    'esac',
  ];

  if (goRelease) {
    lines.push(`GO_VER="${goRelease.version}"`);
    lines.push(`GO_FILE="${goRelease.filename}"`);
    lines.push(`GO_SHA256="${goRelease.sha256}"`);
  } else {
    lines.push('echo "[phase:downloading] Querying https://go.dev/dl/?mode=json for latest stable Go..."');
    lines.push('curl -fsSL "https://go.dev/dl/?mode=json" -o "$TMPDIR/go-dl.json"');
    lines.push(
      'GO_VER=$(jq -r \'[.[] | select(.stable == true)][0].version // empty\' "$TMPDIR/go-dl.json")',
    );
    lines.push(
      'GO_FILE=$(jq -r --arg a "$GOARCH" \'[.[] | select(.stable == true)][0].files[] | select(.os=="linux" and .arch==$a and .kind=="archive") | .filename\' "$TMPDIR/go-dl.json" | head -n 1)',
    );
    lines.push(
      'GO_SHA256=$(jq -r --arg a "$GOARCH" \'[.[] | select(.stable == true)][0].files[] | select(.os=="linux" and .arch==$a and .kind=="archive") | .sha256\' "$TMPDIR/go-dl.json" | head -n 1)',
    );
    lines.push('[ -n "$GO_VER" ] && [ -n "$GO_FILE" ] && [ -n "$GO_SHA256" ] || { echo "Failed to resolve latest Go tarball from go.dev" >&2; exit 1; }');
  }

  lines.push('echo "[phase:downloading] Downloading https://go.dev/dl/$GO_FILE..."');
  lines.push('curl -fL --retry 3 --connect-timeout 15 "https://go.dev/dl/$GO_FILE" -o "$TMPDIR/$GO_FILE"');
  lines.push('echo "[phase:verifying] Verifying SHA-256 checksum ($GO_SHA256)..."');
  lines.push('echo "$GO_SHA256  $TMPDIR/$GO_FILE" | sha256sum -c -');
  lines.push('echo "[phase:installing] Extracting Go to ' + goRoot + '..."');

  if (mode === 'full') {
    lines.push(`${sudo}rm -rf /usr/local/go`);
    lines.push(`${sudo}tar -C /usr/local -xzf "$TMPDIR/$GO_FILE"`);
    lines.push(
      `printf '%s\\n' 'export PATH="$PATH:/usr/local/go/bin:$HOME/go/bin:$HOME/.local/bin:$HOME/reconflow/bin"' | ${sudo}tee /etc/profile.d/reconflow.sh >/dev/null`,
    );
    lines.push(`${sudo}chmod 644 /etc/profile.d/reconflow.sh`);
  } else {
    lines.push('mkdir -p "$HOME/.local"');
    lines.push('rm -rf "$HOME/.local/go"');
    lines.push('tar -C "$HOME/.local" -xzf "$TMPDIR/$GO_FILE"');
    lines.push('LINE=\'export PATH="$HOME/reconflow/bin:$HOME/go/bin:$HOME/.local/bin:$HOME/.local/go/bin:/usr/local/go/bin:$PATH"\'');
    lines.push('for rc in "$HOME/.profile" "$HOME/.bashrc"; do');
    lines.push('  touch "$rc"');
    lines.push('  grep -Fq "reconflow/bin" "$rc" || printf "\\n# ReconFlow PATH\\n%s\\n" "$LINE" >> "$rc"');
    lines.push('done');
  }

  lines.push('echo "[phase:verifying] Checking Go binary..."');
  lines.push(`"${goBin}" version`);
  return lines.join('\n');
}

/**
 * Self-contained POSIX shell fallback script that downloads a matching GitHub Release archive
 * directly via curl + uname -m + jq/grep + tar/unzip into ~/go/bin.
 * Never depends on any pre-installed `reconflow-fetch-release` helper binary.
 */
export function buildGithubReleaseFallbackScript(repo: string, binaryName: string): string {
  return [
    'set -eu',
    buildPathPrefix({ includeGobin: true }),
    'mkdir -p "$HOME/go/bin" "$HOME/reconflow/bin"',
    'TMPDIR=$(mktemp -d "${TMPDIR:-/tmp}/rf-rel-XXXXXX")',
    'trap \'rm -rf "$TMPDIR"\' EXIT',
    'UNAME_M=$(uname -m)',
    'case "$UNAME_M" in',
    '  x86_64|amd64) ARCH_RE="(amd64|x86_64|x64)" ;;',
    '  aarch64|arm64) ARCH_RE="(arm64|aarch64)" ;;',
    '  *) echo "Unsupported arch for release binary: $UNAME_M" >&2; exit 1 ;;',
    'esac',
    `echo "[phase:downloading] Querying GitHub releases for ${repo}..."`,
    `curl -fsSL -H "Accept: application/vnd.github+json" "https://api.github.com/repos/${repo}/releases/latest" -o "$TMPDIR/rel.json"`,
    'ASSET_URL=$(jq -r --arg re "$ARCH_RE" \'.assets[]?.browser_download_url | select(test("linux"; "i") and test($re; "i") and (test("\\\\.(zip|tar\\\\.gz|tgz)$"; "i")))\' "$TMPDIR/rel.json" | head -n 1)',
    '[ -n "$ASSET_URL" ] || { echo "No matching Linux release asset found for ' + repo + ' ($UNAME_M)" >&2; exit 1; }',
    'ASSET_NAME=$(basename "$ASSET_URL")',
    'echo "[phase:downloading] Downloading $ASSET_NAME..."',
    'curl -fL --retry 3 --connect-timeout 15 "$ASSET_URL" -o "$TMPDIR/$ASSET_NAME"',
    'mkdir -p "$TMPDIR/out"',
    'case "$ASSET_NAME" in',
    '  *.zip) unzip -qo "$TMPDIR/$ASSET_NAME" -d "$TMPDIR/out" ;;',
    '  *.tar.gz|*.tgz) tar -xzf "$TMPDIR/$ASSET_NAME" -C "$TMPDIR/out" ;;',
    '  *) echo "Unsupported archive format: $ASSET_NAME" >&2; exit 1 ;;',
    'esac',
    `FOUND_BIN=$(find "$TMPDIR/out" -type f -name "${binaryName}" | head -n 1)`,
    `[ -n "$FOUND_BIN" ] || { echo "Binary ${binaryName} not found inside release archive" >&2; exit 1; }`,
    'echo "[phase:installing] Installing ' + binaryName + ' into $HOME/go/bin..."',
    'chmod 755 "$FOUND_BIN"',
    `mv -f "$FOUND_BIN" "$HOME/go/bin/${binaryName}"`,
  ].join('\n');
}

/**
 * Generates the official Nov 2026 install & verification script for each recon tool (Stage G).
 * Always runs as the normal user (never through sudo).
 */
export function buildToolInstallScript(toolId: SelectableToolInfo['id']): {
  primaryScript: string;
  fallbackScript?: string;
  verifyScript: string;
  expectedBinaryPath: string;
} {
  const pathSetup = [
    'set -eu',
    buildPathPrefix({ includeGobin: true }),
    'mkdir -p "$HOME/go/bin" "$HOME/reconflow/bin" "$HOME/reconflow/tools" "$HOME/reconflow/runs" "$HOME/reconflow/configs"',
  ].join('\n');

  switch (toolId) {
    case 'subfinder':
      return {
        primaryScript: [
          pathSetup,
          'echo "[phase:compiling] Compiling subfinder from source (Go modules may take 1–2 minutes)..."',
          'go install -v github.com/projectdiscovery/subfinder/v2/cmd/subfinder@latest',
        ].join('\n'),
        fallbackScript: buildGithubReleaseFallbackScript('projectdiscovery/subfinder', 'subfinder'),
        verifyScript: `${buildPathPrefix()} echo "[phase:verifying] Checking subfinder -version..."; "$HOME/go/bin/subfinder" -version 2>&1 || subfinder -version 2>&1`,
        expectedBinaryPath: '$HOME/go/bin/subfinder',
      };

    case 'nuclei':
      return {
        primaryScript: [
          pathSetup,
          'echo "[phase:compiling] Compiling nuclei v3 from source (may take 2–4 minutes)..."',
          'go install -v github.com/projectdiscovery/nuclei/v3/cmd/nuclei@latest',
          'echo "[phase:installing] Updating nuclei templates..."',
          '"$HOME/go/bin/nuclei" -update-templates',
        ].join('\n'),
        fallbackScript: [
          buildGithubReleaseFallbackScript('projectdiscovery/nuclei', 'nuclei'),
          'echo "[phase:installing] Updating nuclei templates..."',
          '"$HOME/go/bin/nuclei" -update-templates',
        ].join('\n'),
        verifyScript: `${buildPathPrefix()} echo "[phase:verifying] Checking nuclei -version..."; "$HOME/go/bin/nuclei" -version 2>&1 || nuclei -version 2>&1`,
        expectedBinaryPath: '$HOME/go/bin/nuclei',
      };

    case 'httpx':
      return {
        primaryScript: [
          pathSetup,
          'echo "[phase:compiling] Compiling ProjectDiscovery httpx (may take 1–2 minutes)..."',
          'go install -v github.com/projectdiscovery/httpx/cmd/httpx@latest',
        ].join('\n'),
        fallbackScript: buildGithubReleaseFallbackScript('projectdiscovery/httpx', 'httpx'),
        verifyScript: [
          'set -eu',
          buildPathPrefix(),
          'echo "[phase:verifying] Checking ~/go/bin/httpx -version (verifying ProjectDiscovery binary)..."',
          'OUT=$("$HOME/go/bin/httpx" -version 2>&1)',
          'echo "$OUT"',
          'echo "$OUT" | grep -qi "projectdiscovery" || { echo "Binary at ~/go/bin/httpx is not ProjectDiscovery httpx (possible Python httpx conflict)" >&2; exit 1; }',
        ].join('\n'),
        expectedBinaryPath: '$HOME/go/bin/httpx',
      };

    case 'gau':
      return {
        primaryScript: [
          pathSetup,
          'echo "[phase:compiling] Compiling gau v2..."',
          'go install github.com/lc/gau/v2/cmd/gau@latest',
        ].join('\n'),
        fallbackScript: buildGithubReleaseFallbackScript('lc/gau', 'gau'),
        verifyScript: `${buildPathPrefix()} echo "[phase:verifying] Checking gau --version..."; "$HOME/go/bin/gau" --version 2>&1 || gau --version 2>&1`,
        expectedBinaryPath: '$HOME/go/bin/gau',
      };

    case 'amass':
      return {
        primaryScript: [
          pathSetup,
          'echo "[phase:compiling] Compiling OWASP Amass v5 (CGO_ENABLED=0; compiling can take 2–5 minutes)..."',
          'CGO_ENABLED=0 go install -v github.com/owasp-amass/amass/v5/cmd/amass@main',
        ].join('\n'),
        fallbackScript: buildGithubReleaseFallbackScript('owasp-amass/amass', 'amass'),
        verifyScript: `${buildPathPrefix()} echo "[phase:verifying] Checking amass -version..."; "$HOME/go/bin/amass" -version 2>&1 || amass -version 2>&1`,
        expectedBinaryPath: '$HOME/go/bin/amass',
      };

    case 'dnsrecon':
      return {
        primaryScript: [
          pathSetup,
          'if ! command -v uv >/dev/null 2>&1; then',
          '  echo "[phase:downloading] Installing Astral uv..."',
          '  TMPUV=$(mktemp -d "${TMPDIR:-/tmp}/rf-uv-XXXXXX")',
          '  curl -LsSf "https://astral.sh/uv/install.sh" -o "$TMPUV/uv-install.sh"',
          '  sh "$TMPUV/uv-install.sh"',
          '  rm -rf "$TMPUV"',
          'fi',
          buildPathPrefix({ includeGobin: true }),
          'echo "[phase:downloading] Cloning/updating dnsrecon..."',
          'if [ -d "$HOME/reconflow/tools/dnsrecon/.git" ]; then',
          '  git -C "$HOME/reconflow/tools/dnsrecon" pull --ff-only',
          'else',
          '  rm -rf "$HOME/reconflow/tools/dnsrecon"',
          '  git clone --depth 1 https://github.com/darkoperator/dnsrecon.git "$HOME/reconflow/tools/dnsrecon"',
          'fi',
          'echo "[phase:installing] Syncing dnsrecon Python environment with uv..."',
          '(cd "$HOME/reconflow/tools/dnsrecon" && uv sync)',
          'cat <<\'EOF\' > "$HOME/reconflow/bin/dnsrecon"',
          '#!/usr/bin/env sh',
          'export PATH="$HOME/.local/bin:$HOME/.cargo/bin:$PATH"',
          'exec uv run --project "$HOME/reconflow/tools/dnsrecon" dnsrecon "$@"',
          'EOF',
          'chmod 755 "$HOME/reconflow/bin/dnsrecon"',
        ].join('\n'),
        verifyScript: `${buildPathPrefix()} echo "[phase:verifying] Checking dnsrecon --version..."; "$HOME/reconflow/bin/dnsrecon" --version 2>&1`,
        expectedBinaryPath: '$HOME/reconflow/bin/dnsrecon',
      };

    case 'theHarvester':
      return {
        primaryScript: [
          pathSetup,
          'if ! command -v uv >/dev/null 2>&1; then',
          '  echo "[phase:downloading] Installing Astral uv..."',
          '  TMPUV=$(mktemp -d "${TMPDIR:-/tmp}/rf-uv-XXXXXX")',
          '  curl -LsSf "https://astral.sh/uv/install.sh" -o "$TMPUV/uv-install.sh"',
          '  sh "$TMPUV/uv-install.sh"',
          '  rm -rf "$TMPUV"',
          'fi',
          buildPathPrefix({ includeGobin: true }),
          'echo "[phase:downloading] Cloning/updating theHarvester..."',
          'if [ -d "$HOME/reconflow/tools/theHarvester/.git" ]; then',
          '  git -C "$HOME/reconflow/tools/theHarvester" pull --ff-only',
          'else',
          '  rm -rf "$HOME/reconflow/tools/theHarvester"',
          '  git clone --depth 1 https://github.com/laramies/theHarvester.git "$HOME/reconflow/tools/theHarvester"',
          'fi',
          'echo "[phase:installing] Syncing theHarvester Python 3.14 environment with uv..."',
          '(cd "$HOME/reconflow/tools/theHarvester" && uv sync)',
          'cat <<\'EOF\' > "$HOME/reconflow/bin/theHarvester"',
          '#!/usr/bin/env sh',
          'export PATH="$HOME/.local/bin:$HOME/.cargo/bin:$PATH"',
          'exec uv run --project "$HOME/reconflow/tools/theHarvester" theHarvester "$@"',
          'EOF',
          'chmod 755 "$HOME/reconflow/bin/theHarvester"',
        ].join('\n'),
        verifyScript: `${buildPathPrefix()} echo "[phase:verifying] Checking theHarvester -h..."; "$HOME/reconflow/bin/theHarvester" -h 2>&1 | head -n 15`,
        expectedBinaryPath: '$HOME/reconflow/bin/theHarvester',
      };

    case 'go':
    default:
      return {
        primaryScript: buildGoInstallScript({ mode: 'user_only', useSudo: false }),
        verifyScript: `${buildPathPrefix()} go version`,
        expectedBinaryPath: '$HOME/.local/go/bin/go',
      };
  }
}

/**
 * Generates a single copy-pasteable manual setup shell script for the "Need help?" panel.
 * Never embeds any passwords or SSH keys.
 */
export function buildFullManualSetupScript(params: {
  mode: OnboardingMode;
  packageManager?: string;
  selectedTools?: SelectableToolInfo['id'][];
}): string {
  const mode = params.mode;
  const pm = params.packageManager ?? 'apt-get';
  const tools = params.selectedTools ?? DEFAULT_SELECTED_TOOL_IDS;
  const sections: string[] = [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    `# ReconFlow Manual Setup Script (${mode === 'full' ? 'Full setup with sudo' : 'User-only setup, no root'})`,
    '# Safe to re-run (idempotent). Never contains credentials.',
    '',
    buildPathPrefix({ includeGobin: true }),
    'mkdir -p "$HOME/reconflow/runs" "$HOME/reconflow/wordlists" "$HOME/reconflow/configs" "$HOME/reconflow/bin" "$HOME/reconflow/tools" "$HOME/go/bin"',
    'chmod 700 "$HOME/reconflow/configs"',
    '',
  ];

  if (mode === 'full') {
    const prereq = buildPrereqInstallCommands({ packageManager: pm, useSudo: true });
    sections.push('# 1. Prerequisites');
    for (const c of prereq.commands) {
      sections.push(c.replace("sudo -S -p '' ", 'sudo '));
    }
    sections.push('');
  }

  if (tools.includes('go')) {
    sections.push('# 2. Install Go (official go.dev/dl tarball + SHA-256 verification)');
    sections.push(buildGoInstallScript({ mode, useSudo: mode === 'full' }).replaceAll("sudo -S -p '' ", 'sudo '));
    sections.push('');
  }

  for (const toolId of tools) {
    if (toolId === 'go') continue;
    const plan = buildToolInstallScript(toolId);
    sections.push(`# Tool: ${toolId}`);
    sections.push(plan.primaryScript);
    sections.push(plan.verifyScript);
    sections.push('');
  }

  sections.push('echo "ReconFlow setup complete."');
  return sections.join('\n');
}

/**
 * Scrubs any secret strings (especially sudo passwords) as well as standard secret patterns
 * from logs, errors, and diagnostics before anything is emitted or stored.
 */
export function scrubSensitiveStrings(text: string, extraSecrets: string[] = []): string {
  const filtered = extraSecrets.filter((s) => typeof s === 'string' && s.length > 0);
  let out = redactSecrets(text, filtered);
  for (const s of filtered) {
    if (s.length > 0) {
      out = out.split(s).join('[REDACTED]');
    }
  }
  return out;
}
