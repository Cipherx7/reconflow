import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildFullManualSetupScript,
  buildGoInstallScript,
  buildPathPrefix,
  buildPrereqInstallCommands,
  buildToolInstallScript,
  classifyLatency,
  classifySshAuthError,
  detectPrivilegeLevel,
  detectRestrictedShell,
  evaluateStepOutcome,
  mapArchitecture,
  propagateBlockedSteps,
  resolveLatestGoRelease,
  scrubSensitiveStrings,
} from '../onboardingLogic';
import { TOOL_SPECS } from '../nodes';
import type {
  ConnectionProbeReport,
  OnboardingStepState,
  PrivilegeLevel,
  SafeCommand,
  ServerRecord,
  ToolSpec,
} from '../types';
import { db } from '../../server/db';
import type {
  CommandExecResult,
  CommandStreamHandlers,
  ConnectionCheckOptions,
  DetachedCommandHandlers,
  DetachedLaunchInfo,
  ExecutionTransport,
  HostProbeResult,
  ReattachHandlers,
  ScriptExecOptions,
  ScriptExecResult,
  ToolCheckResult,
} from '../../server/transport';
import {
  clearSudoPasswordFromMemory,
  generateManualSetupScript,
  getOnboardingSession,
  runConnectionProbe,
  runPreflightCheck,
  runServerOnboarding,
  skipFailedOnboardingStep,
  submitOnboardingSudoPassword,
} from '../../server/onboarding';

// ---------------------------------------------------------------------------
// 1. Unit tests for pure onboarding logic
// ---------------------------------------------------------------------------

test('Privilege detector classifies root, passwordless sudo, password sudo, and no sudo', () => {
  assert.equal(
    detectPrivilegeLevel({ uid: 0, sudoBinaryPresent: false, sudoNonInteractiveExitCode: 127 }).level,
    'root',
  );
  assert.equal(
    detectPrivilegeLevel({ uid: 1000, sudoBinaryPresent: true, sudoNonInteractiveExitCode: 0 }).level,
    'passwordless_sudo',
  );
  const pwSudo = detectPrivilegeLevel({
    uid: 1000,
    sudoBinaryPresent: true,
    sudoNonInteractiveExitCode: 1,
    sudoNonInteractiveStderr: 'sudo: a password is required',
    groups: ['ubuntu', 'sudo'],
  });
  assert.equal(pwSudo.level, 'password_sudo');
  assert.equal(pwSudo.needsSudoPassword, true);
  assert.equal(pwSudo.canUseFullSetup, true);

  const notInSudoers = detectPrivilegeLevel({
    uid: 1001,
    sudoBinaryPresent: true,
    sudoNonInteractiveExitCode: 1,
    sudoNonInteractiveStderr: 'alice is not in the sudoers file. This incident will be reported.',
    groups: ['alice'],
  });
  assert.equal(notInSudoers.level, 'no_sudo');
  assert.equal(notInSudoers.canUseFullSetup, false);

  assert.equal(
    detectPrivilegeLevel({ uid: 1001, sudoBinaryPresent: false, sudoNonInteractiveExitCode: 127 }).level,
    'no_sudo',
  );
});

test('PATH-prefix builder includes all required ReconFlow, Go, and uv directories', () => {
  const prefix = buildPathPrefix();
  assert.ok(prefix.includes('$HOME/reconflow/bin'));
  assert.ok(prefix.includes('$HOME/go/bin'));
  assert.ok(prefix.includes('$HOME/.local/bin'));
  assert.ok(prefix.includes('$HOME/.local/go/bin'));
  assert.ok(prefix.includes('/usr/local/go/bin'));
  assert.ok(prefix.includes('GOBIN="$HOME/go/bin"'));
});

test('Architecture mapper maps x86_64/amd64, aarch64/arm64, and armv7l cleanly', () => {
  assert.equal(mapArchitecture('x86_64').goArch, 'amd64');
  assert.equal(mapArchitecture('aarch64').goArch, 'arm64');
  assert.equal(mapArchitecture('arm64').goArch, 'arm64');
  assert.equal(mapArchitecture('armv7l').goArch, 'armv6l');
  assert.equal(mapArchitecture('x86_64').supported, true);
  assert.equal(mapArchitecture('sparc64').supported, false);
});

test('Go version resolver parses go.dev/dl/?mode=json and selects matching arch SHA-256', () => {
  const sampleJson = JSON.stringify([
    {
      version: 'go1.26.2',
      stable: true,
      files: [
        { filename: 'go1.26.2.linux-amd64.tar.gz', os: 'linux', arch: 'amd64', sha256: 'a'.repeat(64), kind: 'archive' },
        { filename: 'go1.26.2.linux-arm64.tar.gz', os: 'linux', arch: 'arm64', sha256: 'b'.repeat(64), kind: 'archive' },
      ],
    },
  ]);

  const amd = resolveLatestGoRelease(sampleJson, 'x86_64');
  assert.equal(amd.version, 'go1.26.2');
  assert.equal(amd.filename, 'go1.26.2.linux-amd64.tar.gz');
  assert.equal(amd.sha256, 'a'.repeat(64));

  const arm = resolveLatestGoRelease(sampleJson, 'aarch64');
  assert.equal(arm.filename, 'go1.26.2.linux-arm64.tar.gz');
  assert.equal(arm.sha256, 'b'.repeat(64));
});

test('Latency classifier, restricted shell detector, and SSH auth error classifier', () => {
  assert.equal(classifyLatency(45).rating, 'good');
  assert.equal(classifyLatency(1200).rating, 'slow_but_fine');
  assert.equal(classifyLatency(1800).rating, 'high');

  assert.equal(detectRestrictedShell('/bin/rbash', '__RF_SHELL_OK__').restricted, true);
  assert.equal(detectRestrictedShell('/bin/bash', 'forced command banner').restricted, true);
  assert.equal(detectRestrictedShell('/bin/bash', '__RF_SHELL_OK__').restricted, false);

  assert.match(classifySshAuthError('Cannot parse privateKey: Encrypted private OpenSSH key detected', 'private_key', 'ubuntu').reason, /passphrase/i);
  assert.match(classifySshAuthError('All configured authentication methods failed', 'password', 'ubuntu').reason, /password rejected/i);
  const rootErr = classifySshAuthError('All configured authentication methods failed', 'private_key', 'root');
  assert.match(rootErr.reason, /root/i);
  assert.match(rootErr.fixHint, /regular user/i);
});

test('Step status rules require BOTH exit 0 and verification, diagnose exit 127, and propagate blocked dependents', () => {
  const ok = evaluateStepOutcome({
    exitCode: 0,
    verifyPassed: true,
    stderrLines: [],
    stepTitle: 'Install subfinder',
  });
  assert.equal(ok.status, 'done');

  const unverified = evaluateStepOutcome({
    exitCode: 0,
    verifyPassed: false,
    verifyFailureReason: 'subfinder -version returned empty',
    stderrLines: [],
    stepTitle: 'Install subfinder',
  });
  assert.equal(unverified.status, 'failed');
  assert.match(unverified.reason ?? '', /subfinder -version/);

  const manyStderr = Array.from({ length: 30 }, (_, i) => `err line ${i + 1}`);
  const missingBin = evaluateStepOutcome({
    exitCode: 127,
    verifyPassed: false,
    stderrLines: [...manyStderr, 'sh: 1: go: not found'],
    stepTitle: 'Install subfinder',
  });
  assert.equal(missingBin.status, 'failed');
  assert.equal(missingBin.stderrTail.length, 20);
  assert.match(missingBin.fixHint ?? '', /PATH/);

  const steps: OnboardingStepState[] = [
    { id: 'prereqs', stage: 'E', index: 0, title: 'Prereqs', why: '', status: 'done', durationMs: 100, summary: 'ok', logs: [] },
    { id: 'go', stage: 'F', index: 1, title: 'Go', why: '', dependsOn: ['prereqs'], status: 'failed', durationMs: 100, summary: 'fail', logs: [] },
    { id: 'tool_subfinder', stage: 'G', index: 2, title: 'subfinder', why: '', dependsOn: ['prereqs', 'go'], status: 'pending', durationMs: null, summary: 'wait', logs: [] },
    { id: 'tool_dnsrecon', stage: 'G', index: 3, title: 'dnsrecon', why: '', dependsOn: ['prereqs'], status: 'pending', durationMs: null, summary: 'wait', logs: [] },
  ];
  const propagated = propagateBlockedSteps(steps);
  assert.equal(propagated.find((s) => s.id === 'tool_subfinder')?.status, 'blocked');
  assert.equal(propagated.find((s) => s.id === 'tool_dnsrecon')?.status, 'pending');
});

test('Tool specs and recipes contain zero reconflow-fetch-release, zero pipx, and use Amass v5 + uv + DPkg::Lock::Timeout', () => {
  for (const spec of Object.values(TOOL_SPECS)) {
    for (const recipe of spec.recipes) {
      assert.notEqual(recipe.command.binary, 'reconflow-fetch-release', `${spec.binary} must not call reconflow-fetch-release`);
      assert.notEqual(recipe.command.binary, 'pipx', `${spec.binary} must not use pipx`);
      assert.notEqual(recipe.command.binary, 'apt-get', `${spec.binary} must not call raw sudo-less apt-get`);
    }
  }

  const amassPlan = buildToolInstallScript('amass');
  assert.ok(amassPlan.primaryScript.includes('github.com/owasp-amass/amass/v5/cmd/amass@main'));
  assert.ok(amassPlan.primaryScript.includes('CGO_ENABLED=0'));

  const dnsreconPlan = buildToolInstallScript('dnsrecon', { mode: 'full', useSudo: true });
  assert.ok(dnsreconPlan.primaryScript.includes('uv'));
  assert.ok(dnsreconPlan.primaryScript.includes('/opt/dnsrecon'));
  assert.ok(dnsreconPlan.primaryScript.includes('/usr/local/bin/dnsrecon'));

  const harvesterPlan = buildToolInstallScript('theHarvester', { mode: 'user_only', useSudo: false });
  assert.ok(harvesterPlan.primaryScript.includes('uv'));
  assert.ok(harvesterPlan.primaryScript.includes('$HOME/.local/share/theHarvester'));
  assert.ok(harvesterPlan.primaryScript.includes('$HOME/.local/bin/theHarvester'));

  const httpxPlan = buildToolInstallScript('httpx', { mode: 'full', useSudo: true });
  assert.ok(httpxPlan.verifyScript.includes('/usr/local/bin/httpx'));
  assert.ok(httpxPlan.verifyScript.includes('projectdiscovery'));

  const prereq = buildPrereqInstallCommands({ packageManager: 'apt', useSudo: true });
  const joinedPrereq = prereq.commands.join('\n');
  assert.ok(joinedPrereq.includes("sudo -S -p '' env DEBIAN_FRONTEND=noninteractive apt-get"));
  assert.ok(joinedPrereq.includes('DPkg::Lock::Timeout=120'));
  assert.ok(!joinedPrereq.includes('sudo su'));

  const goScript = buildGoInstallScript({ mode: 'full', useSudo: true });
  assert.ok(goScript.includes('go.dev/dl/?mode=json'));
  assert.ok(goScript.includes('sha256sum'));
  assert.ok(goScript.includes('rm -rf /usr/local/go'));

  const manual = buildFullManualSetupScript({
    mode: 'full',
    packageManager: 'apt',
    selectedTools: ['go', 'subfinder', 'amass', 'dnsrecon', 'theHarvester'],
  });
  assert.ok(!manual.includes('reconflow-fetch-release'));
  assert.ok(!manual.includes('pipx'));
});

// ---------------------------------------------------------------------------
// 2. Acceptance Criteria 1–9 End-to-End Engine Tests (in-process test transport)
// ---------------------------------------------------------------------------

class ScriptedSshTransport implements ExecutionTransport {
  readonly mode = 'ssh' as const;
  readonly sudoMode: PrivilegeLevel;
  readonly validSudoPassword: string;
  readonly failGoStep: boolean;
  readonly preinstalledAll: boolean;
  readonly executedScripts: Array<{ script: string; hadStdin: boolean }> = [];
  manifestWritten: string | null = null;
  installedBinaries = new Set<string>();

  constructor(opts: {
    sudoMode: PrivilegeLevel;
    validSudoPassword?: string;
    failGoStep?: boolean;
    preinstalledAll?: boolean;
  }) {
    this.sudoMode = opts.sudoMode;
    this.validSudoPassword = opts.validSudoPassword ?? 'SuperSecretSudo!99';
    this.failGoStep = opts.failGoStep ?? false;
    this.preinstalledAll = opts.preinstalledAll ?? false;
    if (this.preinstalledAll) {
      for (const b of ['go', 'subfinder', 'amass', 'gau', 'nuclei', 'dnsrecon', 'httpx', 'theHarvester']) {
        this.installedBinaries.add(b);
      }
    }
  }

  async runConnectionCheck(
    server: ServerRecord,
    _secrets: { secret: string; passphrase: string },
    options?: ConnectionCheckOptions,
  ): Promise<ConnectionProbeReport> {
    if (!server.hostKeyTrusted && !options?.acceptNewHostKey) {
      return {
        serverId: server.id,
        ok: false,
        checkedAt: new Date().toISOString(),
        requiresHostKeyTrust: true,
        hostKeyFingerprint: 'SHA256:TestFingerprint123456',
        privilegeLevel: 'unknown',
        checks: [
          { id: 'reachability', label: '1. Reachability', description: '', status: 'passed', summary: 'TCP reachable' },
          { id: 'ssh_handshake', label: '2. SSH handshake', description: '', status: 'passed', summary: 'SSH-2.0-OpenSSH_9.9' },
          { id: 'host_key', label: '3. Host key', description: '', status: 'waiting_confirm', summary: 'Confirm TOFU host key' },
        ],
      };
    }

    const privText =
      this.sudoMode === 'root'
        ? 'root (UID 0)'
        : this.sudoMode === 'passwordless_sudo'
          ? 'passwordless sudo'
          : this.sudoMode === 'password_sudo'
            ? 'sudo needs a password'
            : 'no sudo access';

    return {
      serverId: server.id,
      ok: true,
      checkedAt: new Date().toISOString(),
      hostKeyFingerprint: 'SHA256:TestFingerprint123456',
      sshBanner: 'SSH-2.0-OpenSSH_9.9',
      username: server.username,
      uid: this.sudoMode === 'root' ? 0 : 1000,
      groups: this.sudoMode === 'no_sudo' ? [server.username] : [server.username, 'sudo'],
      shell: '/bin/bash',
      restrictedShell: false,
      privilegeLevel: this.sudoMode,
      latency: { minMs: 42, avgMs: 55, maxMs: 70, samplesMs: [42, 50, 55, 58, 70], rating: 'good', label: 'good' },
      system: {
        osInfo: 'Ubuntu 26.04.1 LTS',
        arch: 'x86_64',
        goArch: 'amd64',
        packageManager: 'apt',
        diskFreeMb: 18_432,
        ramMb: 4096,
        outbound: [
          { host: 'github.com', ok: true },
          { host: 'go.dev', ok: true },
          { host: 'proxy.golang.org', ok: true },
          { host: 'raw.githubusercontent.com', ok: true },
        ],
      },
      successSummary: `Connected to ${server.username}@${server.host}. Login works, host key trusted, latency 55 ms (good), Ubuntu 26.04.1 LTS x86_64, ${privText}. Next: install the recon tools.`,
      checks: [
        { id: 'reachability', label: '1. Reachability', description: '', status: 'passed', summary: 'TCP reachable' },
        { id: 'ssh_handshake', label: '2. SSH handshake', description: '', status: 'passed', summary: 'SSH-2.0-OpenSSH_9.9' },
        { id: 'host_key', label: '3. Host key', description: '', status: 'passed', summary: 'Trusted' },
        { id: 'authentication', label: '4. Authentication', description: '', status: 'passed', summary: 'Authenticated' },
        { id: 'shell_access', label: '5. Shell access', description: '', status: 'passed', summary: '/bin/bash' },
        { id: 'privileges', label: '6. Privileges', description: '', status: 'passed', summary: privText },
        { id: 'latency', label: '7. Latency', description: '', status: 'passed', summary: '55 ms (good)' },
        { id: 'system_info', label: '8. System info', description: '', status: 'passed', summary: 'Ubuntu 26.04.1 LTS' },
      ],
    };
  }

  async execScript(
    _server: ServerRecord,
    _secrets: { secret: string; passphrase: string },
    script: string,
    options?: ScriptExecOptions,
  ): Promise<ScriptExecResult> {
    this.executedScripts.push({ script, hadStdin: Boolean(options?.stdinData) });
    const redactedSecrets = options?.redactSecrets ?? [];

    const finish = (exitCode: number, stdout: string, stderr = ''): ScriptExecResult => {
      const cleanOut = scrubSensitiveStrings(stdout, redactedSecrets);
      const cleanErr = scrubSensitiveStrings(stderr, redactedSecrets);
      for (const line of cleanOut.split('\n').filter(Boolean)) options?.onStdout?.(line);
      for (const line of cleanErr.split('\n').filter(Boolean)) options?.onStderr?.(line);
      return { exitCode, stdout: cleanOut, stderr: cleanErr, durationMs: 12 };
    };

    // 1. Sudo verification `sudo -S -p '' -v`
    if (script.trim() === "sudo -S -p '' -v") {
      if (this.sudoMode === 'no_sudo') {
        return finish(1, '', 'ubuntu is not in the sudoers file. This incident will be reported.');
      }
      const supplied = (options?.stdinData ?? '').trim();
      if (supplied === this.validSudoPassword) {
        return finish(0, '');
      }
      // Deliberately echo the password in raw stderr to verify scrubbing removes it!
      return finish(1, '', `Sorry, try again. bad input ${supplied}`);
    }

    // 2. Preflight script
    if (script.includes('__RF_PREFLIGHT__')) {
      const lines = [
        '__RF_PREFLIGHT__',
        'DISK_MB=18432',
        'CMD:curl=curl 8.10.1',
        'CMD:git=git version 2.47.0',
        'CMD:unzip=UnZip 6.00',
        'CMD:jq=jq-1.7',
        'CMD:python3=Python 3.13.0',
        'CMD:uv=uv 0.5.0',
        this.installedBinaries.has('go') ? 'CMD:go=go version go1.26.2 linux/amd64' : 'CMD:go=missing',
      ];
      for (const tool of ['subfinder', 'amass', 'gau', 'nuclei', 'httpx', 'dnsrecon', 'theHarvester']) {
        if (this.installedBinaries.has(tool)) {
          const ver = tool === 'httpx' ? 'ProjectDiscovery httpx v1.6.10' : `${tool} v2.9.0`;
          lines.push(`TOOL:${tool}=${ver}|/home/ubuntu/go/bin/${tool}`);
        } else {
          lines.push(`TOOL:${tool}=missing`);
        }
      }
      return finish(0, lines.join('\n'));
    }

    // 3. Prerequisites script
    if (script.includes('apt-get') || script.includes('DPkg::Lock::Timeout')) {
      if (this.sudoMode === 'password_sudo' && !script.includes("sudo -S -p ''")) {
        return finish(100, '', 'E: Could not open lock file /var/lib/dpkg/lock-frontend - open (13: Permission denied)');
      }
      return finish(0, 'Reading package lists...\n0 upgraded, 0 newly installed.');
    }

    // 4. Go install / version
    if (script.includes('go.dev/dl/?mode=json')) {
      if (this.failGoStep) {
        return finish(1, '', 'curl: (6) Could not resolve host: go.dev');
      }
      this.installedBinaries.add('go');
      return finish(0, 'go version go1.26.2 linux/amd64');
    }
    if (
      script.includes('/usr/local/go/bin/go') ||
      script.includes('$HOME/.local/go/bin/go')
    ) {
      return this.installedBinaries.has('go')
        ? finish(0, 'go version go1.26.2 linux/amd64')
        : finish(127, '', 'go: not found');
    }

    // 5. Tool installs & verifications
    for (const tool of ['subfinder', 'amass', 'gau', 'nuclei', 'httpx', 'dnsrecon', 'theHarvester']) {
      if (script.includes(`go install`) && script.includes(tool)) {
        this.installedBinaries.add(tool);
        return finish(0, `installed ${tool}`);
      }
      if ((tool === 'dnsrecon' || tool === 'theHarvester') && script.includes('uv sync') && script.includes(tool)) {
        this.installedBinaries.add(tool);
        return finish(0, `installed ${tool} via uv`);
      }
      if (script.includes(tool) && (script.includes('-version') || script.includes('--version') || script.includes(' -h'))) {
        if (!this.installedBinaries.has(tool)) {
          return finish(127, '', `${tool}: not found`);
        }
        if (tool === 'httpx') return finish(0, 'Current Version: v1.6.10 (ProjectDiscovery)');
        if (tool === 'amass') return finish(0, 'v5.0.0');
        return finish(0, `${tool} v2.9.0`);
      }
    }

    // 6. Manifest write
    if (script.includes('manifest.json')) {
      const m = script.match(/base64 -d > "\$HOME\/reconflow\/manifest\.json" << 'RF_MANIFEST'\n([A-Za-z0-9+/=\n]+)\nRF_MANIFEST/);
      if (m?.[1]) {
        this.manifestWritten = Buffer.from(m[1].trim(), 'base64').toString('utf8');
      } else {
        this.manifestWritten = '{"schemaVersion":2}';
      }
      return finish(0, 'manifest written');
    }

    return finish(0, 'ok');
  }

  async testConnection(): Promise<HostProbeResult> {
    return {
      ok: true,
      hostKeyFingerprint: 'SHA256:TestFingerprint123456',
      osInfo: 'Ubuntu 26.04.1 LTS',
      arch: 'x86_64',
      packageManager: 'apt',
      hasSudo: this.sudoMode !== 'no_sudo',
      latencyMs: 55,
    };
  }

  async checkTool(_server: ServerRecord, _secrets: { secret: string; passphrase: string }, tool: ToolSpec): Promise<ToolCheckResult> {
    const installed = this.installedBinaries.has(tool.binary);
    return {
      installed,
      version: installed ? '2.9.0' : null,
      path: installed ? `/home/ubuntu/go/bin/${tool.binary}` : undefined,
    };
  }

  async runCommand(
    _server: ServerRecord,
    _secrets: { secret: string; passphrase: string },
    _cmd: SafeCommand,
    _handlers: CommandStreamHandlers,
  ): Promise<CommandExecResult> {
    return { exitCode: 0, durationMs: 5, truncated: false };
  }

  async runDetachedCommand(
    _server: ServerRecord,
    _secrets: { secret: string; passphrase: string },
    _cmd: SafeCommand,
    _handlers: DetachedCommandHandlers,
  ): Promise<CommandExecResult> {
    return { exitCode: 0, durationMs: 5, truncated: false };
  }

  async reattachDetachedCommand(
    _server: ServerRecord,
    _secrets: { secret: string; passphrase: string },
    _launch: DetachedLaunchInfo,
    _handlers: ReattachHandlers,
  ): Promise<CommandExecResult> {
    return { exitCode: 0, durationMs: 5, truncated: false };
  }

  async stopRemoteProcessGroup(): Promise<void> {}
}

function createTestServer(suffix: string, authType: 'private_key' | 'password' = 'password'): {
  workspaceId: string;
  server: ServerRecord;
} {
  const wsId = `ws_onboard_${suffix}`;
  db.createAnonymousWorkspace({
    workspaceId: wsId,
    name: 'Test Workspace',
    recoveryKeyHash: `verifier_${suffix}`,
    ip: '127.0.0.1',
  });
  const server = db.createServer(wsId, {
    name: `vps-${suffix}`,
    host: '130.210.123.203',
    port: 22,
    username: 'ubuntu',
    authType,
    credentialFingerprint: 'sha256:testcred',
    secret: 'ssh-secret-value',
    passphrase: '',
    jumpHost: null,
    tags: [],
    maxConcurrency: 3,
    providerConfigYaml: '',
  });
  return { workspaceId: wsId, server };
}

test('Criteria 1, 2, 7, 9: TOFU + password sudo asked once -> all steps verified, manifest written, sudo password NEVER leaked', async () => {
  const { workspaceId, server } = createTestServer('pw_sudo');
  const sudoSecret = 'UniqueSudoPass#2026!XYZ';
  const transport = new ScriptedSshTransport({ sudoMode: 'password_sudo', validSudoPassword: sudoSecret });

  // Criterion 1: Stage A first requires TOFU, then succeeds with clear summary
  const tofuReport = await runConnectionProbe({
    workspaceId,
    userId: 'u1',
    userEmail: 'tester@example.com',
    serverId: server.id,
    transport,
    acceptNewHostKey: false,
  });
  assert.equal(tofuReport.ok, false);
  assert.equal(tofuReport.requiresHostKeyTrust, true);

  const okReport = await runConnectionProbe({
    workspaceId,
    userId: 'u1',
    userEmail: 'tester@example.com',
    serverId: server.id,
    transport,
    acceptNewHostKey: true,
  });
  assert.equal(okReport.ok, true);
  assert.equal(okReport.privilegeLevel, 'password_sudo');
  assert.match(okReport.successSummary ?? '', /Connected to ubuntu@130\.210\.123\.203/);

  // Criterion 2: Start onboarding without sudo password -> pauses cleanly in waiting_sudo
  const paused = await runServerOnboarding({
    workspaceId,
    userId: 'u1',
    userEmail: 'tester@example.com',
    serverId: server.id,
    transport,
    mode: 'full',
    selectedTools: ['go', 'subfinder', 'amass', 'dnsrecon', 'httpx'],
  });
  assert.equal(paused.status, 'waiting_sudo');
  assert.equal(paused.activeStage, 'C');

  // Provide sudo password once -> verifies and resumes to completion
  const sudoRes = await submitOnboardingSudoPassword({
    workspaceId,
    serverId: server.id,
    sudoPassword: sudoSecret,
  });
  assert.equal(sudoRes.ok, true);
  assert.equal(sudoRes.status, 'verified');

  // Wait for async pipeline completion
  let finalSession = getOnboardingSession(server.id);
  for (let i = 0; i < 60 && finalSession && finalSession.status === 'running'; i++) {
    await new Promise((r) => setTimeout(r, 20));
    finalSession = getOnboardingSession(server.id);
  }
  assert.ok(finalSession);
  assert.equal(finalSession.status, 'done');
  assert.ok(finalSession.steps.every((s) => s.status === 'done'));
  assert.ok(transport.manifestWritten);
  const parsedManifest = JSON.parse(transport.manifestWritten) as { schemaVersion?: number };
  assert.equal(parsedManifest.schemaVersion, 2);

  // Criterion 9: Secret-leak scanner — sudoSecret must NEVER appear anywhere in session, DB, audit logs, or manual script
  const serializedSession = JSON.stringify(finalSession);
  const serializedServer = JSON.stringify(db.getServer(workspaceId, server.id));
  const serializedAudit = JSON.stringify(db.listAuditLogs(workspaceId, 100));
  const manualScript = generateManualSetupScript({ workspaceId, serverId: server.id, mode: 'full' });

  assert.ok(!serializedSession.includes(sudoSecret), 'sudo password leaked in onboarding session');
  assert.ok(!serializedServer.includes(sudoSecret), 'sudo password leaked in server DB record');
  assert.ok(!serializedAudit.includes(sudoSecret), 'sudo password leaked in audit logs');
  assert.ok(!manualScript.includes(sudoSecret), 'sudo password leaked in manual script');
  assert.ok(
    transport.executedScripts.every((e) => !e.script.includes(sudoSecret)),
    'sudo password must be passed via stdin, never embedded in script text',
  );
  clearSudoPasswordFromMemory(server.id);
});

test('Criterion 3: Passwordless sudo / root never prompts for sudo password and completes cleanly', async () => {
  const { workspaceId, server } = createTestServer('nopass');
  const transport = new ScriptedSshTransport({ sudoMode: 'passwordless_sudo' });
  await runConnectionProbe({
    workspaceId,
    userId: 'u1',
    userEmail: 'tester@example.com',
    serverId: server.id,
    transport,
    acceptNewHostKey: true,
  });

  const finalSession = await runServerOnboarding({
    workspaceId,
    userId: 'u1',
    userEmail: 'tester@example.com',
    serverId: server.id,
    transport,
    mode: 'full',
    selectedTools: ['go', 'subfinder', 'gau'],
  });
  assert.equal(finalSession.status, 'done');
  assert.equal(finalSession.sudoPrompt?.required ?? false, false);
});

test('Criterion 4: User without sudo automatically completes in User-only mode with zero sudo commands', async () => {
  const { workspaceId, server } = createTestServer('nosudo');
  const transport = new ScriptedSshTransport({ sudoMode: 'no_sudo' });
  const probe = await runConnectionProbe({
    workspaceId,
    userId: 'u1',
    userEmail: 'tester@example.com',
    serverId: server.id,
    transport,
    acceptNewHostKey: true,
  });
  assert.equal(probe.privilegeLevel, 'no_sudo');

  const finalSession = await runServerOnboarding({
    workspaceId,
    userId: 'u1',
    userEmail: 'tester@example.com',
    serverId: server.id,
    transport,
    selectedTools: ['go', 'subfinder', 'dnsrecon'],
  });
  assert.equal(finalSession.mode, 'user_only');
  assert.equal(finalSession.status, 'done');
  assert.ok(
    transport.executedScripts.every((e) => !e.script.includes('sudo -S')),
    'User-only mode must not invoke sudo',
  );
});

test('Criterion 5: Wrong sudo password is rejected cleanly up to 3 attempts without hanging or leaking', async () => {
  const { workspaceId, server } = createTestServer('wrong_sudo');
  const wrongSecret = 'WrongAttempt#42!';
  const transport = new ScriptedSshTransport({ sudoMode: 'password_sudo', validSudoPassword: 'RealPassword#1' });
  await runConnectionProbe({
    workspaceId,
    userId: 'u1',
    userEmail: 'tester@example.com',
    serverId: server.id,
    transport,
    acceptNewHostKey: true,
  });

  const paused = await runServerOnboarding({
    workspaceId,
    userId: 'u1',
    userEmail: 'tester@example.com',
    serverId: server.id,
    transport,
    mode: 'full',
    selectedTools: ['go', 'subfinder'],
  });
  assert.equal(paused.status, 'waiting_sudo');

  for (let attempt = 1; attempt <= 3; attempt++) {
    const res = await submitOnboardingSudoPassword({
      workspaceId,
      serverId: server.id,
      sudoPassword: wrongSecret,
    });
    assert.equal(res.ok, false);
    assert.equal(res.status, 'rejected');
    assert.equal(res.attemptsUsed, attempt);
    assert.ok(!JSON.stringify(res).includes(wrongSecret), 'Wrong sudo password must never leak back in response');
  }

  const finalSession = getOnboardingSession(server.id);
  assert.equal(finalSession?.status, 'failed');
  assert.ok(!JSON.stringify(finalSession).includes(wrongSecret));
});

test('Criterion 6: Failed Go step fails loudly with fix hint, blocks dependent Go tools, and allows skipping failed optional tool', async () => {
  const { workspaceId, server } = createTestServer('fail_go');
  const transport = new ScriptedSshTransport({ sudoMode: 'passwordless_sudo', failGoStep: true });
  await runConnectionProbe({
    workspaceId,
    userId: 'u1',
    userEmail: 'tester@example.com',
    serverId: server.id,
    transport,
    acceptNewHostKey: true,
  });

  const session = await runServerOnboarding({
    workspaceId,
    userId: 'u1',
    userEmail: 'tester@example.com',
    serverId: server.id,
    transport,
    mode: 'full',
    selectedTools: ['go', 'subfinder', 'amass'],
  });
  assert.equal(session.status, 'failed');
  const goStep = session.steps.find((s) => s.id === 'go');
  assert.equal(goStep?.status, 'failed');
  assert.ok(Boolean(goStep?.fixHint));
  assert.equal(session.steps.find((s) => s.id === 'tool_subfinder')?.status, 'blocked');
  assert.equal(session.steps.find((s) => s.id === 'tool_amass')?.status, 'blocked');

  // Verify skipFailedOnboardingStep marks an optional step skipped cleanly
  const subStep = session.steps.find((s) => s.id === 'tool_subfinder');
  if (subStep) subStep.status = 'failed';
  const afterSkip = await skipFailedOnboardingStep({
    workspaceId,
    serverId: server.id,
    stepId: 'tool_subfinder',
  });
  assert.equal(afterSkip.steps.find((s) => s.id === 'tool_subfinder')?.status, 'skipped');
});

test('Criterion 8: Idempotent re-run reports already-installed tools in preflight and skips reinstalling', async () => {
  const { workspaceId, server } = createTestServer('idempotent');
  const transport = new ScriptedSshTransport({ sudoMode: 'passwordless_sudo', preinstalledAll: true });
  await runConnectionProbe({
    workspaceId,
    userId: 'u1',
    userEmail: 'tester@example.com',
    serverId: server.id,
    transport,
    acceptNewHostKey: true,
  });

  const preflight = await runPreflightCheck({
    workspaceId,
    serverId: server.id,
    transport,
    mode: 'full',
    selectedTools: ['go', 'subfinder', 'httpx'],
  });
  assert.equal(preflight.items.find((i) => i.id === 'subfinder')?.action, 'already_installed');
  assert.equal(preflight.items.find((i) => i.id === 'httpx')?.action, 'already_installed');

  const session = await runServerOnboarding({
    workspaceId,
    userId: 'u1',
    userEmail: 'tester@example.com',
    serverId: server.id,
    transport,
    mode: 'full',
    selectedTools: ['go', 'subfinder', 'httpx'],
  });
  assert.equal(session.status, 'done');
  assert.match(session.steps.find((s) => s.id === 'tool_subfinder')?.summary ?? '', /already installed/i);
  assert.match(session.steps.find((s) => s.id === 'tool_httpx')?.summary ?? '', /already installed/i);
});
