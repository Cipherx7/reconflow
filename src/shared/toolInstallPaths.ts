/**
 * Standard Manual-Install Path Resolver, Scope Classifier, Idempotent PATH Block Writer,
 * and Repair-Install Planner (Part A: Normal Tool Installations).
 *
 * Core rule (A1/A2):
 *   No tool binary, Go toolchain, virtual environment, or repository clone may live inside
 *   any ReconFlow directory (~/reconflow, /var/lib/reconflow-agent, /opt/reconflow).
 *   ReconFlow keeps only its own metadata there (manifest, run logs, config).
 */

import type { ToolInstallScope, ToolVersionInfo } from './types';

export type InstallTargetScope = 'system' | 'user';

export interface StandardToolPaths {
  scope: InstallTargetScope;
  goRoot: string;
  goBinDir: string;
  goToolBinDir: string;
  uvBinPath: string;
  pythonRepoDir: (tool: 'dnsrecon' | 'theHarvester') => string;
  pythonLauncherPath: (tool: 'dnsrecon' | 'theHarvester') => string;
  toolBinaryPath: (tool: string) => string;
  nucleiTemplatesDir: string;
}

export const SYSTEM_TOOL_PATHS: StandardToolPaths = {
  scope: 'system',
  goRoot: '/usr/local/go',
  goBinDir: '/usr/local/go/bin',
  goToolBinDir: '/usr/local/bin',
  uvBinPath: '/usr/local/bin/uv',
  pythonRepoDir: (tool) => `/opt/${tool}`,
  pythonLauncherPath: (tool) => `/usr/local/bin/${tool}`,
  toolBinaryPath: (tool) => `/usr/local/bin/${tool}`,
  nucleiTemplatesDir: '$HOME/nuclei-templates',
};

export const USER_TOOL_PATHS: StandardToolPaths = {
  scope: 'user',
  goRoot: '$HOME/.local/go',
  goBinDir: '$HOME/.local/go/bin',
  goToolBinDir: '$HOME/go/bin',
  uvBinPath: '$HOME/.local/bin/uv',
  pythonRepoDir: (tool) => `$HOME/.local/share/${tool}`,
  pythonLauncherPath: (tool) => `$HOME/.local/bin/${tool}`,
  toolBinaryPath: (tool) =>
    tool === 'dnsrecon' || tool === 'theHarvester' ? `$HOME/.local/bin/${tool}` : `$HOME/go/bin/${tool}`,
  nucleiTemplatesDir: '$HOME/nuclei-templates',
};

export function getStandardToolPaths(scope: InstallTargetScope): StandardToolPaths {
  return scope === 'system' ? SYSTEM_TOOL_PATHS : USER_TOOL_PATHS;
}

const LEGACY_RECONFLOW_PATH_PATTERNS = [
  /\/reconflow\/bin\//i,
  /\/reconflow\/tools\//i,
  /\/var\/lib\/reconflow-agent\//i,
  /\/reconflow-agent\/bin\//i,
  /\/reconflow-agent\/toolchain\//i,
  /\/reconflow-agent\/uv-/i,
  /\/opt\/reconflow\//i,
];

const SYSTEM_STANDARD_PREFIXES = [
  '/usr/local/bin/',
  '/usr/local/go/bin/',
  '/usr/bin/',
  '/bin/',
  '/usr/sbin/',
  '/opt/dnsrecon/',
  '/opt/theHarvester/',
];

/**
 * Classifies an installed binary's absolute path as:
 *  - `legacy`  -> lives inside a ReconFlow-owned directory (e.g. ~/reconflow/bin, /var/lib/reconflow-agent/bin)
 *  - `system`  -> standard system-wide location (/usr/local/bin, /usr/bin, /opt/<tool>, /usr/local/go/bin)
 *  - `user`    -> standard per-user location (~/go/bin, ~/.local/bin, ~/.local/go/bin, ~/.local/share/<tool>)
 */
export function classifyToolInstallScope(binPath: string | null | undefined): ToolInstallScope {
  const p = (binPath ?? '').trim();
  if (!p) return 'user';
  for (const re of LEGACY_RECONFLOW_PATH_PATTERNS) {
    if (re.test(p)) return 'legacy';
  }
  for (const prefix of SYSTEM_STANDARD_PREFIXES) {
    if (p.startsWith(prefix)) return 'system';
  }
  return 'user';
}

export function isLegacyReconFlowPath(binPath: string | null | undefined): boolean {
  return classifyToolInstallScope(binPath) === 'legacy';
}

/**
 * Distinguishes ProjectDiscovery's Go `httpx` binary from the Python `httpx` CLI package.
 */
export function isProjectDiscoveryHttpx(versionOutput: string): boolean {
  const lower = versionOutput.toLowerCase();
  if (lower.includes('projectdiscovery')) return true;
  if (lower.includes('current version:') && !lower.includes('python')) return true;
  return false;
}

export const USER_PATH_MARKER_START = '# >>> ReconFlow standard user PATH >>>';
export const USER_PATH_MARKER_END = '# <<< ReconFlow standard user PATH <<<';
export const USER_STANDARD_PATH_EXPORT =
  'export PATH="$HOME/.local/go/bin:$HOME/go/bin:$HOME/.local/bin:$PATH"';

export const SYSTEM_GO_PROFILE_PATH = '/etc/profile.d/go.sh';
export const SYSTEM_GO_PROFILE_CONTENT =
  'export PATH="/usr/local/go/bin:/usr/local/bin:$HOME/go/bin:$HOME/.local/bin:$PATH"\n';

/**
 * Pure idempotent updater for `~/.profile`, `~/.bashrc`, or `~/.zshrc` in user-only mode.
 * Adds `~/.local/go/bin`, `~/go/bin`, and `~/.local/bin` once with zero duplicates on repeated runs.
 */
export function upsertUserStandardPathBlock(existingContent: string): {
  content: string;
  changed: boolean;
} {
  const block = `${USER_PATH_MARKER_START}\n${USER_STANDARD_PATH_EXPORT}\n${USER_PATH_MARKER_END}`;
  const normalized = existingContent.replace(/\r\n/g, '\n');

  // If our managed block already exists, replace it in place (idempotent)
  const startIdx = normalized.indexOf(USER_PATH_MARKER_START);
  const endIdx = normalized.indexOf(USER_PATH_MARKER_END);
  if (startIdx >= 0 && endIdx > startIdx) {
    const before = normalized.slice(0, startIdx);
    const after = normalized.slice(endIdx + USER_PATH_MARKER_END.length);
    const updated = `${before}${block}${after}`;
    return { content: updated, changed: updated !== normalized };
  }

  // If the exact export line is already present verbatim, avoid adding a duplicate
  if (normalized.includes(USER_STANDARD_PATH_EXPORT)) {
    return { content: normalized, changed: false };
  }

  const sep = normalized.length === 0 ? '' : normalized.endsWith('\n') ? '\n' : '\n\n';
  return {
    content: `${normalized}${sep}${block}\n`,
    changed: true,
  };
}

/**
 * Generates the POSIX shell snippet that idempotently updates `~/.profile`, `~/.bashrc`,
 * and `~/.zshrc` (when present) with the standard user directories (`~/.local/go/bin`, `~/go/bin`, `~/.local/bin`) — never ReconFlow dirs.
 */
export function buildUserProfilePathUpdateSnippet(): string {
  return [
    'for rc in "$HOME/.profile" "$HOME/.bashrc"; do',
    '  touch "$rc"',
    `  if ! grep -Fq '${USER_STANDARD_PATH_EXPORT}' "$rc"; then`,
    `    printf '\\n${USER_PATH_MARKER_START}\\n${USER_STANDARD_PATH_EXPORT}\\n${USER_PATH_MARKER_END}\\n' >> "$rc"`,
    '  fi',
    'done',
    'if [ -f "$HOME/.zshrc" ] || command -v zsh >/dev/null 2>&1; then',
    '  touch "$HOME/.zshrc"',
    `  if ! grep -Fq '${USER_STANDARD_PATH_EXPORT}' "$HOME/.zshrc"; then`,
    `    printf '\\n${USER_PATH_MARKER_START}\\n${USER_STANDARD_PATH_EXPORT}\\n${USER_PATH_MARKER_END}\\n' >> "$HOME/.zshrc"`,
    '  fi',
    'fi',
    USER_STANDARD_PATH_EXPORT,
  ].join('\n');
}

/**
 * Generates the POSIX shell snippet that writes `/etc/profile.d/go.sh` for system-wide Go & tool PATH.
 */
export function buildSystemGoProfileSnippet(useSudo: boolean): string {
  const sudo = useSudo ? "sudo -S -p '' " : '';
  return [
    `printf '%s\\n' '${SYSTEM_GO_PROFILE_CONTENT.trim()}' | ${sudo}tee /etc/profile.d/go.sh >/dev/null`,
    `${sudo}chmod 644 /etc/profile.d/go.sh`,
  ].join('\n');
}

/**
 * Generates a post-install environment check snippet that verifies `<tool>` is reachable
 * on a fresh shell PATH (sourcing ~/.profile & ~/.bashrc in user mode, /etc/profile in system mode).
 * If missing, it ensures the standard PATH block is written and re-checks.
 */
export function buildPostInstallEnvCheckSnippet(
  tool: string,
  expectedPath: string,
  scope: InstallTargetScope,
  useSudo = false,
): string {
  const safeTool = tool.replace(/[^a-zA-Z0-9_-]/g, '');
  const ensureSnippet =
    scope === 'system'
      ? buildSystemGoProfileSnippet(useSudo)
      : buildUserProfilePathUpdateSnippet();
  const shellProbe =
    scope === 'system'
      ? `sh -lc 'command -v ${safeTool} 2>/dev/null || true'`
      : `sh -lc '[ -f "$HOME/.profile" ] && . "$HOME/.profile" >/dev/null 2>&1 || true; [ -f "$HOME/.bashrc" ] && . "$HOME/.bashrc" >/dev/null 2>&1 || true; command -v ${safeTool} 2>/dev/null || true'`;

  return [
    `echo "[phase:verifying] Checking environment PATH for ${safeTool}..."`,
    `ENV_RESOLVED=$(${shellProbe})`,
    'if [ -z "$ENV_RESOLVED" ]; then',
    `  echo "[phase:verifying] ${safeTool} not yet in login PATH — updating standard shell PATH profile..."`,
    ensureSnippet
      .split('\n')
      .map((l) => `  ${l}`)
      .join('\n'),
    `  ENV_RESOLVED=$(${shellProbe})`,
    'fi',
    'if [ -n "$ENV_RESOLVED" ]; then',
    `  echo "[phase:verifying] Environment PATH check OK: ${safeTool} -> $ENV_RESOLVED"`,
    'else',
    `  echo "[phase:verifying] WARN: ${safeTool} installed at ${expectedPath} but not in default login PATH; run: export PATH=\\"$PATH:$HOME/go/bin:/usr/local/bin\\" && source ~/.bashrc"`,
    'fi',
  ].join('\n');
}

export interface RepairInstallPlan {
  hasLegacyTools: boolean;
  legacyTools: Array<{
    tool: string;
    legacyPath: string;
    version: string | null;
    targetPath: string;
  }>;
  cleanupPaths: string[];
}

/**
 * Inspects a server's cached tools map and identifies any tools currently installed
 * in legacy ReconFlow directories (~/reconflow/bin, /var/lib/reconflow-agent/bin, etc.).
 */
export function planRepairInstall(
  tools: Record<string, ToolVersionInfo>,
  targetScope: InstallTargetScope,
): RepairInstallPlan {
  const std = getStandardToolPaths(targetScope);
  const legacyTools: RepairInstallPlan['legacyTools'] = [];
  const cleanupPaths = new Set<string>();

  for (const [tool, info] of Object.entries(tools)) {
    if (!info?.installed) continue;
    const scope = info.scope ?? classifyToolInstallScope(info.path);
    if (scope === 'legacy' && info.path) {
      legacyTools.push({
        tool,
        legacyPath: info.path,
        version: info.version,
        targetPath: std.toolBinaryPath(tool),
      });
      cleanupPaths.add(info.path);
      if (tool === 'dnsrecon' || tool === 'theHarvester') {
        if (info.path.includes('/reconflow/bin/')) {
          cleanupPaths.add(info.path.replace(`/reconflow/bin/${tool}`, `/reconflow/tools/${tool}`));
        }
      }
    }
  }

  return {
    hasLegacyTools: legacyTools.length > 0,
    legacyTools,
    cleanupPaths: Array.from(cleanupPaths),
  };
}

/**
 * Evaluates whether uninstalling a tool requires explicit confirmation because ReconFlow
 * did NOT install it (unmanaged pre-existing tool on the server).
 */
export function evaluateToolUninstallSafety(
  tool: string,
  info: ToolVersionInfo | undefined,
): {
  canUninstall: boolean;
  managedByReconFlow: boolean;
  requiresUnmanagedConfirmation: boolean;
  targetPath: string | null;
  warningMessage: string;
} {
  if (!info?.installed) {
    return {
      canUninstall: false,
      managedByReconFlow: false,
      requiresUnmanagedConfirmation: false,
      targetPath: null,
      warningMessage: `${tool} is not currently installed on this server.`,
    };
  }
  const managed = info.managedByReconFlow === true;
  const targetPath = info.path ?? null;
  if (managed) {
    return {
      canUninstall: true,
      managedByReconFlow: true,
      requiresUnmanagedConfirmation: false,
      targetPath,
      warningMessage: `This will remove ${tool}${targetPath ? ` (${targetPath})` : ''} installed by ReconFlow.`,
    };
  }
  return {
    canUninstall: true,
    managedByReconFlow: false,
    requiresUnmanagedConfirmation: true,
    targetPath,
    warningMessage: `${tool}${targetPath ? ` (${targetPath})` : ''} was already installed on this server before ReconFlow or outside ReconFlow's manifest. Confirm before removing an unmanaged binary.`,
  };
}
