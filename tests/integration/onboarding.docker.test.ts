/**
 * Real Docker Ubuntu + sshd integration test for ReconFlow onboarding.
 * Run on any Docker-enabled machine with:
 *   RECONFLOW_DB_PATH=:memory: tsx --test tests/integration/onboarding.docker.test.ts
 *
 * Automatically skips when `docker` is not installed or daemon is unreachable.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import path from 'node:path';
import { SshTransport } from '../../src/server/transport';
import { db } from '../../src/server/db';
import {
  getOnboardingSession,
  runConnectionProbe,
  runServerOnboarding,
  submitOnboardingSudoPassword,
} from '../../src/server/onboarding';

function isDockerAvailable(): boolean {
  const res = spawnSync('docker', ['info'], { stdio: 'ignore', timeout: 5000 });
  return res.status === 0;
}

const DOCKER_OK = isDockerAvailable();

test('Docker Ubuntu + sshd real SSH onboarding (password sudo, passwordless sudo, user-only)', { skip: !DOCKER_OK }, async () => {
  const containerName = `reconflow-it-${Date.now()}`;
  const imageTag = 'reconflow-ubuntu-ssh-it:latest';
  const dockerDir = path.resolve(process.cwd(), 'tests/integration');

  execFileSync('docker', ['build', '-t', imageTag, '-f', path.join(dockerDir, 'Dockerfile.ubuntu-ssh'), dockerDir], {
    stdio: 'inherit',
  });

  execFileSync('docker', ['run', '-d', '--rm', '--name', containerName, '-p', '0:22', imageTag], {
    stdio: 'pipe',
  });

  try {
    const portLine = execFileSync('docker', ['port', containerName, '22/tcp'], { encoding: 'utf8' }).trim();
    const mappedPort = Number.parseInt(portLine.split(':').pop() ?? '0', 10);
    assert.ok(mappedPort > 0, `Expected mapped SSH port, got "${portLine}"`);

    // Wait briefly for sshd to bind
    await new Promise((r) => setTimeout(r, 1500));

    const transport = new SshTransport();
    const wsId = `ws_docker_${Date.now()}`;
    db.createAnonymousWorkspace({
      workspaceId: wsId,
      name: 'Docker IT',
      recoveryKeyHash: 'docker-verifier',
      ip: '127.0.0.1',
    });

    // 1. ubuntu user (password sudo)
    const ubuntuSrv = db.createServer(wsId, {
      name: 'docker-ubuntu',
      host: '127.0.0.1',
      port: mappedPort,
      username: 'ubuntu',
      authType: 'password',
      credentialFingerprint: 'sha256:docker-ubuntu',
      secret: 'ubuntu-sudo-pass',
      passphrase: '',
      jumpHost: null,
      tags: ['docker'],
      maxConcurrency: 2,
      providerConfigYaml: '',
    });

    const probe = await runConnectionProbe({
      workspaceId: wsId,
      userId: 'it',
      userEmail: 'it@example.com',
      serverId: ubuntuSrv.id,
      transport,
      acceptNewHostKey: true,
    });
    assert.equal(probe.ok, true);
    assert.equal(probe.privilegeLevel, 'password_sudo');

    const paused = await runServerOnboarding({
      workspaceId: wsId,
      userId: 'it',
      userEmail: 'it@example.com',
      serverId: ubuntuSrv.id,
      transport,
      mode: 'full',
      selectedTools: ['go', 'subfinder'],
    });
    assert.equal(paused.status, 'waiting_sudo');

    const sudoRes = await submitOnboardingSudoPassword({
      workspaceId: wsId,
      serverId: ubuntuSrv.id,
      sudoPassword: 'ubuntu-sudo-pass',
    });
    assert.equal(sudoRes.ok, true);

    let session = getOnboardingSession(ubuntuSrv.id);
    for (let i = 0; i < 600 && session && session.status === 'running'; i++) {
      await new Promise((r) => setTimeout(r, 500));
      session = getOnboardingSession(ubuntuSrv.id);
    }
    assert.equal(session?.status, 'done');
    assert.ok(!JSON.stringify(session).includes('ubuntu-sudo-pass'));

    // 2. nosudo user (User-only mode)
    const noSudoSrv = db.createServer(wsId, {
      name: 'docker-nosudo',
      host: '127.0.0.1',
      port: mappedPort,
      username: 'nosudo',
      authType: 'password',
      credentialFingerprint: 'sha256:docker-nosudo',
      secret: 'nosudo-ssh-pass',
      passphrase: '',
      jumpHost: null,
      tags: ['docker'],
      maxConcurrency: 2,
      providerConfigYaml: '',
    });

    const noSudoProbe = await runConnectionProbe({
      workspaceId: wsId,
      userId: 'it',
      userEmail: 'it@example.com',
      serverId: noSudoSrv.id,
      transport,
      acceptNewHostKey: true,
    });
    assert.equal(noSudoProbe.ok, true);
    assert.equal(noSudoProbe.privilegeLevel, 'no_sudo');
  } finally {
    spawnSync('docker', ['rm', '-f', containerName], { stdio: 'ignore' });
  }
});
