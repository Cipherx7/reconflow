import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  buildDetachedLaunchCommand,
  buildDetachedRunnerScript,
  buildDetachedTailCommand,
  parseDetachedTailLine,
} from '../../server/detachedScripts';

const execFileAsync = promisify(execFile);

async function runSh(script: string, homeDir: string): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  try {
    const { stdout, stderr } = await execFileAsync('sh', ['-c', script], {
      env: { ...process.env, HOME: homeDir },
      timeout: 15000,
    });
    return { stdout, stderr, exitCode: 0 };
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; code?: number };
    return {
      stdout: e.stdout ?? '',
      stderr: e.stderr ?? '',
      exitCode: typeof e.code === 'number' ? e.code : 1,
    };
  }
}

function parseLaunchOutput(stdout: string): { remotePid: number; remoteLogPath: string; remoteDonePath: string } {
  const pidLine = stdout.split('\n').find((l) => l.startsWith('PID:'));
  const logLine = stdout.split('\n').find((l) => l.startsWith('LOG:'));
  const doneLine = stdout.split('\n').find((l) => l.startsWith('DONE:'));
  assert.ok(pidLine && logLine && doneLine, `Missing launch headers in stdout:\n${stdout}`);
  return {
    remotePid: Number(pidLine.slice(4).trim()),
    remoteLogPath: logLine.slice(4).trim(),
    remoteDonePath: doneLine.slice(5).trim(),
  };
}

function collectTailResult(stdout: string): { lines: string[]; exitCode: number | null; lost: boolean; missing: boolean } {
  const lines: string[] = [];
  let exitCode: number | null = null;
  let lost = false;
  let missing = false;
  for (const raw of stdout.split('\n')) {
    if (raw === '' && exitCode !== null) continue;
    const parsed = parseDetachedTailLine(raw);
    if (parsed.prefixStdout) lines.push(parsed.prefixStdout);
    if (parsed.kind === 'exit') {
      exitCode = parsed.exitCode ?? 1;
    } else if (parsed.kind === 'lost') {
      lost = true;
    } else if (parsed.kind === 'missing') {
      missing = true;
    } else if (parsed.kind === 'stdout' && raw !== '') {
      lines.push(raw);
    }
  }
  return { lines, exitCode, lost, missing };
}

test('Detached runner defines $DIR inside run.sh and succeeds for fast-finishing tools', async () => {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'rf-detached-fast-'));
  try {
    const runnerScript = buildDetachedRunnerScript({
      safeRun: 'run-fast01',
      safeNode: 'n-subfinder',
      safeLine: `printf '%s\\n%s\\n' '{"host":"api.cyberx.org.in"}' '{"host":"www.cyberx.org.in"}'`,
    });
    assert.ok(runnerScript.includes('DIR="$HOME/reconflow/runs/run-fast01/n-subfinder"'), 'DIR must be set inside run.sh');
    assert.ok(runnerScript.includes('mv -f "$DONE_FILE.tmp" "$DONE_FILE"'), 'exit.done must be written atomically');

    const launchCmd = buildDetachedLaunchCommand({
      safeRun: 'run-fast01',
      safeNode: 'n-subfinder',
      stdinB64: '',
      runnerB64: Buffer.from(runnerScript, 'utf8').toString('base64'),
    });

    const launchRes = await runSh(launchCmd, tmpHome);
    assert.equal(launchRes.exitCode, 0, launchRes.stderr);
    const handle = parseLaunchOutput(launchRes.stdout);
    assert.ok(handle.remotePid > 0);

    // Wait briefly so exit.done is already present before tail attaches (fast-finish path)
    await new Promise((r) => setTimeout(r, 150));

    const tailCmd = buildDetachedTailCommand({ ...handle, startLine: 1 });
    const tailRes = await runSh(tailCmd, tmpHome);
    const parsed = collectTailResult(tailRes.stdout);

    assert.equal(parsed.lost, false, 'Must never report __RF_LOST__ on valid run');
    assert.equal(parsed.missing, false);
    assert.equal(parsed.exitCode, 0);
    assert.deepEqual(parsed.lines, [
      '{"host":"api.cyberx.org.in"}',
      '{"host":"www.cyberx.org.in"}',
    ]);
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});

test('Detached runner tracks real PID under setsid for slow streaming tools with stdin and mid-stream reattach', async () => {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'rf-detached-stream-'));
  try {
    const runnerScript = buildDetachedRunnerScript({
      safeRun: 'run-stream02',
      safeNode: 'n-dnsrecon',
      safeLine: `sh -c 'while IFS= read -r d; do echo "[*] A $d 1.2.3.4"; sleep 0.25; done'`,
    });

    const stdinB64 = Buffer.from('a.cyberx.org.in\nb.cyberx.org.in\nc.cyberx.org.in\n', 'utf8').toString('base64');
    const launchCmd = buildDetachedLaunchCommand({
      safeRun: 'run-stream02',
      safeNode: 'n-dnsrecon',
      stdinB64,
      runnerB64: Buffer.from(runnerScript, 'utf8').toString('base64'),
    });

    const launchRes = await runSh(launchCmd, tmpHome);
    assert.equal(launchRes.exitCode, 0, launchRes.stderr);
    const handle = parseLaunchOutput(launchRes.stdout);

    const tailCmd = buildDetachedTailCommand({ ...handle, startLine: 1 });
    const tailRes = await runSh(tailCmd, tmpHome);
    const parsed = collectTailResult(tailRes.stdout);

    assert.equal(parsed.lost, false, 'setsid PID tracking must never falsely report vanished process');
    assert.equal(parsed.exitCode, 0);
    assert.deepEqual(parsed.lines, [
      '[*] A a.cyberx.org.in 1.2.3.4',
      '[*] A b.cyberx.org.in 1.2.3.4',
      '[*] A c.cyberx.org.in 1.2.3.4',
    ]);

    // Verify reattach from line 2 skips line 1 without duplicates
    const resumeTailCmd = buildDetachedTailCommand({ ...handle, startLine: 2 });
    const resumeRes = await runSh(resumeTailCmd, tmpHome);
    const resumed = collectTailResult(resumeRes.stdout);
    assert.equal(resumed.exitCode, 0);
    assert.deepEqual(resumed.lines, [
      '[*] A b.cyberx.org.in 1.2.3.4',
      '[*] A c.cyberx.org.in 1.2.3.4',
    ]);
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});

test('Detached runner preserves real non-zero exit codes and handles output without trailing newline', async () => {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'rf-detached-rc-'));
  try {
    const runnerScript = buildDetachedRunnerScript({
      safeRun: 'run-rc03',
      safeNode: 'n-tool',
      safeLine: `sh -c 'printf "partial-line-without-newline"; exit 2'`,
    });

    const launchCmd = buildDetachedLaunchCommand({
      safeRun: 'run-rc03',
      safeNode: 'n-tool',
      stdinB64: '',
      runnerB64: Buffer.from(runnerScript, 'utf8').toString('base64'),
    });

    const launchRes = await runSh(launchCmd, tmpHome);
    assert.equal(launchRes.exitCode, 0, launchRes.stderr);
    const handle = parseLaunchOutput(launchRes.stdout);

    const tailCmd = buildDetachedTailCommand({ ...handle, startLine: 1 });
    const tailRes = await runSh(tailCmd, tmpHome);
    const parsed = collectTailResult(tailRes.stdout);

    assert.equal(parsed.lost, false);
    assert.equal(parsed.exitCode, 2);
    assert.deepEqual(parsed.lines, ['partial-line-without-newline']);
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});

test('parseDetachedTailLine cleanly separates sentinel markers from unterminated stdout lines', () => {
  assert.deepEqual(parseDetachedTailLine('__RF_EXIT__:0'), {
    kind: 'exit',
    prefixStdout: undefined,
    exitCode: 0,
  });
  assert.deepEqual(parseDetachedTailLine('{"host":"x.example.com"}__RF_EXIT__:0'), {
    kind: 'exit',
    prefixStdout: '{"host":"x.example.com"}',
    exitCode: 0,
  });
  assert.deepEqual(parseDetachedTailLine('__RF_ERR__:sh: 1: bad substitution'), {
    kind: 'err',
    prefixStdout: undefined,
    errMessage: 'sh: 1: bad substitution',
  });
  assert.deepEqual(parseDetachedTailLine('__RF_LOST__'), {
    kind: 'lost',
    prefixStdout: undefined,
  });
});
