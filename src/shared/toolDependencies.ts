import type { AllowlistedTool } from '../../packages/core/agentProtocol';

export interface AgentDependencyInfo {
  installed: boolean;
  version?: string | null;
  path?: string | null;
}

export interface AgentDependencySnapshot {
  go?: AgentDependencyInfo;
  uv?: AgentDependencyInfo;
  git?: AgentDependencyInfo;
  python3?: AgentDependencyInfo;
  curl?: AgentDependencyInfo;
  diskFreeMb?: number | null;
  writableBinDir?: boolean;
  binDir?: string;
  runningAsRoot?: boolean;
}

export interface DependencyCheckItem {
  name: string;
  status: 'ok' | 'auto_install' | 'warn' | 'missing';
  detail: string;
}

export interface ToolDependencyReport {
  tool: AllowlistedTool;
  ready: boolean;
  checks: DependencyCheckItem[];
  blockers: string[];
  warnings: string[];
  summaryLines: string[];
}

const GO_TOOLS: ReadonlySet<AllowlistedTool> = new Set([
  'subfinder',
  'amass',
  'gau',
  'nuclei',
  'httpx',
  'dnsx',
  'assetfinder',
  'chaos',
  'waybackurls',
  'katana',
  'gf',
  'unfurl',
  'subjs',
  'getJS',
  'webanalyze',
  'naabu',
  'gowitness',
  'subzy',
  'socialhunter',
  's3scanner',
]);

const UV_TOOLS: ReadonlySet<AllowlistedTool> = new Set([
  'dnsrecon',
  'theHarvester',
  'bbot',
  'waymore',
  'paramspider',
  'uro',
  'arjun',
  'wafw00f',
  'linkfinder',
  'secretfinder',
  'cloud_enum',
]);

const TOOL_MIN_DISK_MB: Record<AllowlistedTool, number> = {
  subfinder: 250,
  amass: 500,
  gau: 200,
  nuclei: 600,
  httpx: 300,
  dnsrecon: 250,
  theHarvester: 300,
  dnsx: 250,
  assetfinder: 150,
  chaos: 200,
  bbot: 500,
  waybackurls: 150,
  waymore: 300,
  paramspider: 250,
  katana: 350,
  uro: 200,
  gf: 150,
  unfurl: 150,
  arjun: 250,
  subjs: 200,
  getJS: 200,
  linkfinder: 250,
  secretfinder: 250,
  webanalyze: 250,
  wafw00f: 250,
  naabu: 300,
  nmap: 200,
  gowitness: 600,
  subzy: 200,
  socialhunter: 200,
  nikto: 200,
  cloud_enum: 250,
  s3scanner: 250,
};

/**
 * Evaluates host dependencies returned by an agent's `system_info` probe before
 * dispatching a `tool_install` / `tool_update` job.
 */
export function evaluateToolDependencies(
  tool: AllowlistedTool,
  snapshot: AgentDependencySnapshot | null | undefined,
): ToolDependencyReport {
  if (!snapshot) {
    return {
      tool,
      ready: true,
      checks: [
        {
          name: 'agent-probe',
          status: 'warn',
          detail: 'Agent did not report host dependencies (older agent binary — update agent on host for full pre-install checks and zero-sudo uv/Go bootstrap).',
        },
      ],
      blockers: [],
      warnings: [
        'Agent did not return dependency metadata; update the agent binary on your server to enable zero-sudo uv/Go auto-bootstrap.',
      ],
      summaryLines: [
        `[WARN] Dependency metadata unavailable from agent — proceeding with ${tool} install (update host agent binary for zero-sudo uv/Go bootstrap).`,
      ],
    };
  }

  const checks: DependencyCheckItem[] = [];
  const blockers: string[] = [];
  const warnings: string[] = [];

  // 1. Writable agent bin directory
  if (snapshot.writableBinDir === false) {
    const msg = `Agent state bin directory (${snapshot.binDir || '/var/lib/reconflow-agent/bin'}) is not writable.`;
    checks.push({ name: 'state-dir', status: 'missing', detail: msg });
    blockers.push(msg);
  } else if (snapshot.writableBinDir === true) {
    checks.push({
      name: 'state-dir',
      status: 'ok',
      detail: `Writable bin dir (${snapshot.binDir || '/var/lib/reconflow-agent/bin'})`,
    });
  }

  // 2. Free disk space
  const minMb = TOOL_MIN_DISK_MB[tool] ?? 250;
  if (typeof snapshot.diskFreeMb === 'number' && Number.isFinite(snapshot.diskFreeMb)) {
    if (snapshot.diskFreeMb < 150) {
      const msg = `Critically low disk space (${snapshot.diskFreeMb} MB free; at least ${minMb} MB recommended for ${tool}). Free disk space and retry.`;
      checks.push({ name: 'disk', status: 'missing', detail: msg });
      blockers.push(msg);
    } else if (snapshot.diskFreeMb < minMb) {
      const msg = `Low disk space (${snapshot.diskFreeMb} MB free; ${minMb} MB recommended for ${tool}).`;
      checks.push({ name: 'disk', status: 'warn', detail: msg });
      warnings.push(msg);
    } else {
      checks.push({
        name: 'disk',
        status: 'ok',
        detail: `${snapshot.diskFreeMb} MB free (>= ${minMb} MB required)`,
      });
    }
  }

  // 3. Tool-family runtime dependencies
  if (GO_TOOLS.has(tool)) {
    if (snapshot.go?.installed) {
      checks.push({
        name: 'go',
        status: 'ok',
        detail: `${snapshot.go.version || 'installed'}${snapshot.go.path ? ` (${snapshot.go.path})` : ''}`,
      });
    } else {
      checks.push({
        name: 'go',
        status: 'auto_install',
        detail: 'Not found — agent will auto-bootstrap Go into its state directory (no sudo required)',
      });
    }

    if (snapshot.git?.installed) {
      checks.push({
        name: 'git',
        status: 'ok',
        detail: `${snapshot.git.version || 'installed'}${snapshot.git.path ? ` (${snapshot.git.path})` : ''}`,
      });
    } else {
      const msg = `git not found (some Go modules may require git). Install git if go install fails.`;
      checks.push({ name: 'git', status: 'warn', detail: msg });
      warnings.push(msg);
    }
  } else if (UV_TOOLS.has(tool)) {
    if (snapshot.uv?.installed) {
      checks.push({
        name: 'uv',
        status: 'ok',
        detail: `${snapshot.uv.version || 'installed'}${snapshot.uv.path ? ` (${snapshot.uv.path})` : ''}`,
      });
    } else {
      checks.push({
        name: 'uv',
        status: 'auto_install',
        detail: 'Not found — agent will auto-download official uv binary into its state bin dir (no sudo required)',
      });
    }

    if (tool === 'theHarvester') {
      if (snapshot.git?.installed) {
        checks.push({
          name: 'git',
          status: 'ok',
          detail: `${snapshot.git.version || 'installed'}${snapshot.git.path ? ` (${snapshot.git.path})` : ''}`,
        });
      } else {
        const msg =
          'Missing required dependency: git is required to install theHarvester from GitHub. Install git on the host (e.g. sudo apt-get install -y git) and retry.';
        checks.push({ name: 'git', status: 'missing', detail: msg });
        blockers.push(msg);
      }
    }

    if (snapshot.python3?.installed) {
      checks.push({
        name: 'python3',
        status: 'ok',
        detail: `${snapshot.python3.version || 'installed'}`,
      });
    } else {
      checks.push({
        name: 'python3',
        status: 'auto_install',
        detail: 'Not found on host — uv will provision an isolated Python runtime automatically',
      });
    }
  }

  const tagFor = (s: DependencyCheckItem['status']) =>
    s === 'ok' ? '[OK]  ' : s === 'auto_install' ? '[AUTO]' : s === 'warn' ? '[WARN]' : '[FAIL]';

  const summaryLines = [
    `--- Dependency check for ${tool} ---`,
    ...checks.map((c) => `  ${tagFor(c.status)} ${c.name}: ${c.detail}`),
    blockers.length > 0
      ? `--- Dependency check FAILED (${blockers.length} blocker${blockers.length === 1 ? '' : 's'}) ---`
      : `--- Dependency check passed for ${tool} ---`,
  ];

  return {
    tool,
    ready: blockers.length === 0,
    checks,
    blockers,
    warnings,
    summaryLines,
  };
}
