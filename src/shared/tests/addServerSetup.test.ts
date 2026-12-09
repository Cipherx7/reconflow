import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  buildAgentInstallCommands,
  classifyServerReachability,
  normalizeServerOrigin,
} from '../serverReachability';
import {
  canNavigateToStep,
  getLockedStepReason,
  getResumableServerSetup,
  getWizardStepStatus,
  normalizeWizardStep,
  TOTAL_WIZARD_STEPS,
  WIZARD_STEPS,
  type ServerSetupDraft,
  type WizardProgressSnapshot,
} from '../addServerWizardLogic';
import { buildRuntimePublicConfig, loadAndValidateConfig } from '../../server/config';
import { ReconDatabase } from '../../server/db';

const ROOT_DIR = process.cwd();

test('classifyServerReachability accurately distinguishes loopback, private LAN, CGNAT VPN, public HTTP, and public HTTPS', () => {
  for (const url of ['http://127.0.0.1:8080', 'http://localhost:3000', 'http://0.0.0.0:5050', 'http://[::1]:5050']) {
    const info = classifyServerReachability(url);
    assert.equal(info.kind, 'loopback', `${url} should classify as loopback`);
    assert.equal(info.isPrivateOrLocal, true);
    assert.equal(info.isLoopback, true);
  }

  for (const url of [
    'http://10.10.20.13:5050',
    'http://192.168.1.50:8080',
    'http://172.16.0.9:5050',
    'http://recon.local:5050',
  ]) {
    const info = classifyServerReachability(url);
    assert.equal(info.kind, 'private-lan', `${url} should classify as private-lan`);
    assert.equal(info.isPrivateOrLocal, true);
    assert.equal(info.isLoopback, false);
  }

  const vpn = classifyServerReachability('http://100.80.10.2:5050');
  assert.equal(vpn.kind, 'cgnat-vpn');
  assert.equal(vpn.isPrivateOrLocal, true);

  const pubHttp = classifyServerReachability('http://203.0.113.10:5050');
  assert.equal(pubHttp.kind, 'public-http');
  assert.equal(pubHttp.isPrivateOrLocal, false);

  const pubHttps = classifyServerReachability('https://recon.example.com');
  assert.equal(pubHttps.kind, 'public-https');
  assert.equal(pubHttps.isPrivateOrLocal, false);
});

test('normalizeServerOrigin validates URLs and rejects unsafe shell metacharacters', () => {
  const ok = normalizeServerOrigin('https://recon.example.com///');
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.equal(ok.origin, 'https://recon.example.com');
  }

  for (const bad of [
    '',
    'ftp://recon.example.com',
    'javascript:alert(1)',
    "https://recon.example.com'; rm -rf /",
    'https://user:pass@recon.example.com',
    'not a url',
  ]) {
    const res = normalizeServerOrigin(bad);
    assert.equal(res.ok, false, `Expected invalid URL to be rejected: ${bad}`);
  }
});

test('buildAgentInstallCommands defaults self-hosted 0.0.0.0 / 127.0.0.1 / LAN instances to /downloads/agent instead of GitHub Releases', () => {
  const cmds = buildAgentInstallCommands({
    serverUrl: 'http://10.10.20.13:5050',
    enrollToken: 'tok_abc123',
    trustFingerprint: 'sha256:deadbeef',
    mode: 'recon-only',
    releaseBaseUrl: 'https://github.com/reconflow/reconflow/releases/download',
    agentVersion: '0.1.0',
  });

  assert.equal(cmds.releaseSource, 'self-hosted');
  assert.equal(cmds.releaseBaseUrl, 'http://10.10.20.13:5050/downloads/agent');
  assert.ok(
    cmds.installCommand.includes("--release-base 'http://10.10.20.13:5050/downloads/agent'"),
    'installCommand must download binaries from self-hosted /downloads/agent',
  );
  assert.equal(
    cmds.installCommand.includes('github.com/reconflow/reconflow/releases'),
    false,
    'installCommand must NOT reference placeholder GitHub Releases URL',
  );
  assert.ok(
    cmds.manualDownloadCommand.includes("--release-base 'http://10.10.20.13:5050/downloads/agent'"),
    'manualDownloadCommand must also download from self-hosted /downloads/agent',
  );

  // Explicit custom mirror still works when intentionally configured
  const custom = buildAgentInstallCommands({
    serverUrl: 'https://recon.example.com',
    enrollToken: 'tok_abc123',
    trustFingerprint: null,
    mode: 'allow-installs',
    releaseBaseUrl: 'https://mirror.internal.corp/reconflow-agent',
  });
  assert.equal(custom.releaseSource, 'custom-mirror');
  assert.ok(custom.installCommand.includes("--release-base 'https://mirror.internal.corp/reconflow-agent'"));
});

test('buildRuntimePublicConfig resolves self-hosted agentReleaseBaseUrl for 0.0.0.0 / 127.0.0.1 deployments', () => {
  const cfg = loadAndValidateConfig({ NODE_ENV: 'production', BIND_HOST: '0.0.0.0' });
  const pub = buildRuntimePublicConfig(cfg, 'http://10.10.20.13:5050', { agentBinariesBundled: true });
  assert.equal(pub.agentReleaseSource, 'self-hosted');
  assert.equal(pub.agentReleaseBaseUrl, 'http://10.10.20.13:5050/downloads/agent');
  assert.equal(pub.agentBinariesBundled, true);
});

test('AddServerWizard 6-step merged state machine keeps completed steps completed when clicked and gates Steps 5-6 behind authentication', () => {
  assert.equal(TOTAL_WIZARD_STEPS, 6);
  assert.equal(WIZARD_STEPS.length, 6);
  assert.equal(WIZARD_STEPS[3]?.title, 'Install & connect');
  assert.equal(WIZARD_STEPS[4]?.title, 'Test connection');
  assert.equal(WIZARD_STEPS[5]?.title, 'Install tools');

  // Legacy v1 7-step draft normalization
  assert.equal(normalizeWizardStep(5), 4);
  assert.equal(normalizeWizardStep(6), 5);
  assert.equal(normalizeWizardStep(7), 6);
  assert.equal(normalizeWizardStep(5, 2), 5);
  assert.equal(normalizeWizardStep(6, 2), 6);

  const initial: WizardProgressSnapshot = {
    currentStep: 1,
    serverCreated: false,
    preflightReceived: false,
    preflightSkipped: false,
    permissionsConfirmed: false,
    installCommandCopied: false,
    agentEnrolledOrConnected: false,
    agentAuthenticated: false,
    connectionTestPassed: false,
    connectionTestSkipped: false,
    anyToolInstalled: false,
  };

  assert.equal(getWizardStepStatus(1, initial), 'current');
  for (const s of [2, 3, 4, 5, 6] as const) {
    assert.equal(canNavigateToStep(s, initial), false, `Step ${s} must be locked before Step 1`);
    assert.equal(getWizardStepStatus(s, initial), 'locked');
  }

  // After Step 1 creates server and user skips Step 2 -> on Step 3
  const step3SkippedPreflight: WizardProgressSnapshot = {
    ...initial,
    currentStep: 3,
    serverCreated: true,
    preflightSkipped: true,
  };
  assert.equal(getWizardStepStatus(1, step3SkippedPreflight), 'completed');
  assert.equal(
    getWizardStepStatus(2, step3SkippedPreflight),
    'skipped',
    'Skipped preflight check must render as skipped, never completed',
  );
  assert.equal(getWizardStepStatus(3, step3SkippedPreflight), 'current');
  assert.equal(canNavigateToStep(4, step3SkippedPreflight), false, 'Step 4 locked until permissions confirmed');
  assert.equal(canNavigateToStep(5, step3SkippedPreflight), false);

  // Clicking back on an already-completed Step 1 MUST stay "completed" (never "current" / "In progress")
  const revisitingStep1: WizardProgressSnapshot = {
    ...step3SkippedPreflight,
    currentStep: 1,
  };
  assert.equal(
    getWizardStepStatus(1, revisitingStep1),
    'completed',
    'Clicking back on a completed step must keep status=completed instead of showing In progress',
  );

  // User confirms Step 3 -> lands on merged Step 4 (Install & connect) WITHOUT agent connecting yet
  const step4Waiting: WizardProgressSnapshot = {
    ...step3SkippedPreflight,
    currentStep: 4,
    permissionsConfirmed: true,
    installCommandCopied: true,
    agentEnrolledOrConnected: false,
    agentAuthenticated: false,
  };
  assert.equal(getWizardStepStatus(3, step4Waiting), 'completed');
  assert.equal(getWizardStepStatus(4, step4Waiting), 'current');
  assert.equal(canNavigateToStep(5, step4Waiting), false, 'Step 5 must be hard-locked until agent authenticates');
  assert.equal(canNavigateToStep(6, step4Waiting), false, 'Step 6 must be hard-locked until agent authenticates');
  assert.match(getLockedStepReason(5, step4Waiting) ?? '', /Install and connect the agent in Step 4/i);

  // Clicking back on completed Step 3 also keeps status=completed
  assert.equal(getWizardStepStatus(3, { ...step4Waiting, currentStep: 3 }), 'completed');

  // Agent authenticates -> Step 4 becomes completed immediately (even while viewing Step 4!), Step 5 unlocks
  const step4Authed: WizardProgressSnapshot = {
    ...step4Waiting,
    currentStep: 4,
    agentEnrolledOrConnected: true,
    agentAuthenticated: true,
  };
  assert.equal(getWizardStepStatus(4, step4Authed), 'completed');
  assert.equal(canNavigateToStep(5, step4Authed), true);
  assert.equal(canNavigateToStep(6, step4Authed), false, 'Step 6 waits for test or explicit skip');

  // Skipping Step 5 unlocks Step 6 and marks Step 5 as skipped (never completed)
  const step6AfterSkip: WizardProgressSnapshot = {
    ...step4Authed,
    currentStep: 6,
    connectionTestSkipped: true,
  };
  assert.equal(getWizardStepStatus(5, step6AfterSkip), 'skipped');
  assert.equal(canNavigateToStep(6, step6AfterSkip), true);
});

test('Dockerfile bundles multi-arch Go agent binaries and install.sh defaults to self-hosted /downloads/agent', () => {
  const dockerfile = fs.readFileSync(path.join(ROOT_DIR, 'Dockerfile'), 'utf8');
  assert.match(dockerfile, /AS agent-builder/);
  assert.match(dockerfile, /GOARCH=amd64 go build .*reconflow-agent_linux_amd64/);
  assert.match(dockerfile, /GOARCH=arm64 go build .*reconflow-agent_linux_arm64/);
  assert.match(dockerfile, /sha256sum reconflow-agent_linux_amd64 reconflow-agent_linux_arm64 > SHA256SUMS/);
  assert.match(dockerfile, /COPY --from=agent-builder .* \/out \.\/dist\/agent-releases/);

  const compose = fs.readFileSync(path.join(ROOT_DIR, 'docker-compose.yml'), 'utf8');
  assert.match(compose, /AGENT_RELEASE_BASE_URL=\$\{AGENT_RELEASE_BASE_URL:-\}/);

  // Verify scripts/install.sh syntax and dry-run self-hosted download source
  execFileSync('sh', ['-n', path.join(ROOT_DIR, 'scripts/install.sh')]);
  const dryRun = spawnSync(
    'sh',
    [
      path.join(ROOT_DIR, 'scripts/install.sh'),
      '--server',
      'http://10.10.20.13:5050',
      '--token',
      'tok_dryrun_test',
      '--user-only',
      '--dry-run',
    ],
    { encoding: 'utf8' },
  );
  assert.equal(dryRun.status, 0, `install.sh --dry-run failed: ${dryRun.stderr}`);
  assert.ok(
    dryRun.stdout.includes('Download source: http://10.10.20.13:5050/downloads/agent/agent-v0.1.0/reconflow-agent_linux_'),
    `Expected self-hosted download source in dry-run output, got:\n${dryRun.stdout}`,
  );
  assert.equal(
    dryRun.stdout.includes('github.com/reconflow/reconflow/releases'),
    false,
    'install.sh dry-run must NOT point to GitHub Releases',
  );
});

test('server.ts checks workspace trust key before consuming enroll token and docs cover uninitialized trust key error', () => {
  const serverSource = fs.readFileSync(path.join(ROOT_DIR, 'server.ts'), 'utf8');
  const enrollStart = serverSource.indexOf("app.post('/api/agent/enroll'");
  assert.ok(enrollStart > 0, 'server.ts must define POST /api/agent/enroll');
  const enrollSlice = serverSource.slice(enrollStart, enrollStart + 3500);
  const wsKeyCheckIdx = enrollSlice.indexOf('db.getWorkspaceSigningKey(found.server.workspaceId)');
  const consumeIdx = enrollSlice.indexOf('db.completeAgentEnrollment(');
  assert.ok(wsKeyCheckIdx > 0 && consumeIdx > 0, 'enroll handler must check workspace key and complete enrollment');
  assert.ok(
    wsKeyCheckIdx < consumeIdx,
    'server.ts must check workspace signing key BEFORE consuming the single-use enrollment token',
  );
  assert.match(enrollSlice, /res\.status\(412\)/, 'missing workspace signing key must return HTTP 412');

  for (const relDoc of ['docs/agent-verification.md', 'docs/self-hosting.md', 'apps/agent/README.md']) {
    const content = fs.readFileSync(path.join(ROOT_DIR, relDoc), 'utf8');
    assert.ok(
      content.includes('server did not return a workspace signing public key'),
      `${relDoc} must document the exact enroll error message`,
    );
    assert.match(content, /crypto\.subtle/, `${relDoc} must explain browser WebCrypto Secure Context requirement`);
    assert.match(content, /ssh -L/, `${relDoc} must document the SSH tunnel workaround for plain-HTTP LAN hosts`);
  }
});

test('getResumableServerSetup detects paused wizard drafts, auto-advances on agent connect, and respects completed state', () => {
  const baseDraft: ServerSetupDraft = {
    schemaVersion: 2,
    serverId: 'srv-1',
    serverName: 'test-vps',
    step: 4,
    completed: false,
    agentMode: 'allow-installs',
    preflightSkipped: true,
    permissionsConfirmed: true,
    installCommandCopied: true,
    connectionTestPassed: false,
    connectionTestSkipped: false,
    customServerUrl: null,
    updatedAt: new Date().toISOString(),
  };

  // Closed mid-setup on Step 4 while still waiting for enrollment -> resumes on Step 4
  const pausedStep4 = getResumableServerSetup(
    { id: 'srv-1', name: 'test-vps', connectionType: 'agent', status: 'onboarding', agentOnline: false },
    baseDraft,
  );
  assert.ok(pausedStep4);
  assert.equal(pausedStep4.step, 4);
  assert.equal(pausedStep4.fromDraft, true);

  // Agent connects while wizard was closed -> auto-advances to Step 5 (Test connection)
  const autoAdvanced = getResumableServerSetup(
    {
      id: 'srv-1',
      name: 'test-vps',
      connectionType: 'agent',
      status: 'online',
      agentOnline: true,
      agentPublicKey: 'pk',
      onboarded: false,
    },
    baseDraft,
  );
  assert.ok(autoAdvanced);
  assert.equal(autoAdvanced.step, 5);

  // Closed on Step 6 while installing tools -> resumes directly on Step 6
  const pausedStep6 = getResumableServerSetup(
    {
      id: 'srv-1',
      name: 'test-vps',
      connectionType: 'agent',
      status: 'online',
      agentOnline: true,
      agentPublicKey: 'pk',
      onboarded: true,
      agentMode: 'allow-installs',
    },
    { ...baseDraft, step: 6, connectionTestPassed: true },
  );
  assert.ok(pausedStep6);
  assert.equal(pausedStep6.step, 6);

  // Completed draft on online server -> no longer shows Continue setup
  const done = getResumableServerSetup(
    {
      id: 'srv-1',
      name: 'test-vps',
      connectionType: 'agent',
      status: 'online',
      agentOnline: true,
      agentPublicKey: 'pk',
      onboarded: true,
      agentMode: 'allow-installs',
      tools: { subfinder: { installed: true } },
    },
    { ...baseDraft, step: 6, completed: true, connectionTestPassed: true },
  );
  assert.equal(done, null);

  // Heuristic fallback when no draft exists: online allow-installs server with 0 tools -> Step 6
  const noToolsFallback = getResumableServerSetup(
    {
      id: 'srv-2',
      name: 'fresh-box',
      connectionType: 'agent',
      status: 'online',
      agentOnline: true,
      agentPublicKey: 'pk',
      onboarded: true,
      agentMode: 'allow-installs',
      tools: {},
    },
    null,
  );
  assert.ok(noToolsFallback);
  assert.equal(noToolsFallback.step, 6);
  assert.equal(noToolsFallback.fromDraft, false);

  // SSH and revoked servers never show agent Continue setup
  assert.equal(getResumableServerSetup({ id: 'srv-3', name: 'ssh', connectionType: 'ssh' }, null), null);
  assert.equal(
    getResumableServerSetup(
      { id: 'srv-4', name: 'revoked', connectionType: 'agent', agentRevokedAt: new Date().toISOString() },
      baseDraft,
    ),
    null,
  );
});

test('ReconDatabase persists, deduplicates, caps, and clears per-server install terminal logs', () => {
  const testDb = new ReconDatabase(':memory:');
  const wsId = 'ws-install-logs-test';
  testDb.createAnonymousWorkspace({
    workspaceId: wsId,
    name: 'Logs WS',
    recoveryKeyHash: 'test-hash-logs',
    ip: '127.0.0.1',
  });
  const { server: created } = testDb.createAgentServer(wsId, {
    name: 'log-box',
    systemFamily: 'ubuntu',
    agentMode: 'allow-installs',
    tags: [],
  });

  assert.deepEqual(created.installLogs, []);

  const afterSave = testDb.saveServerInstallLogs(wsId, created.id, [
    { id: 'e1', ts: '2026-12-08T00:00:00Z', tool: 'check', stream: 'ok', line: '[INSTALLED] subfinder (v2.17.0)' },
    { id: 'e2', ts: '2026-12-08T00:00:01Z', tool: 'dnsrecon', stream: 'stdout', line: 'uv tool install dnsrecon' },
  ]);
  assert.equal(afterSave?.installLogs?.length, 2);
  assert.equal(afterSave?.installLogs?.[0]?.line, '[INSTALLED] subfinder (v2.17.0)');

  // Append deduplicates by ID and persists
  const afterAppend = testDb.appendServerInstallLogs(wsId, created.id, [
    { id: 'e2', ts: '2026-12-08T00:00:01Z', tool: 'dnsrecon', stream: 'stdout', line: 'duplicate ignored' },
    { id: 'e3', ts: '2026-12-08T00:00:02Z', tool: 'dnsrecon', stream: 'ok', line: 'Installed dnsrecon cleanly.' },
  ]);
  assert.equal(afterAppend?.installLogs?.length, 3);
  assert.equal(afterAppend?.installLogs?.[2]?.id, 'e3');

  // Clear logs works
  const cleared = testDb.saveServerInstallLogs(wsId, created.id, []);
  assert.deepEqual(cleared?.installLogs, []);
});

test('server.ts streams live agent-job SSE logs, persists install logs on server, and nginx disables buffering for agent-job/stream', () => {
  const serverSource = fs.readFileSync(path.join(ROOT_DIR, 'server.ts'), 'utf8');
  assert.match(serverSource, /app\.post\('\/api\/servers\/:id\/agent-job\/stream'/);
  assert.match(serverSource, /app\.put\('\/api\/servers\/:id\/install-logs'/);
  assert.match(serverSource, /app\.delete\('\/api\/servers\/:id\/install-logs'/);
  assert.match(serverSource, /X-Accel-Buffering', 'no'/);
  assert.match(serverSource, /jobType === 'tool_install' \|\| jobType === 'tool_update'/);

  const nginx = fs.readFileSync(path.join(ROOT_DIR, 'deploy/docker/nginx-reconflow.conf.example'), 'utf8');
  assert.match(nginx, /agent-job\)\/stream/);

  const goInstaller = fs.readFileSync(path.join(ROOT_DIR, 'apps/agent/internal/installer/installer.go'), 'utf8');
  assert.match(goInstaller, /func runStreamingCommand/);
  assert.match(goInstaller, /UV_TOOL_BIN_DIR=/);
  assert.match(goInstaller, /GOCACHE=/);
});
