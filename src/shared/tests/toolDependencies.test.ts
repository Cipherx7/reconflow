import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateToolDependencies } from '../toolDependencies';

test('evaluateToolDependencies passes for Go tools when go/git/disk are ready or marks go as auto_install', () => {
  const res = evaluateToolDependencies('nuclei', {
    go: { installed: false },
    git: { installed: true, version: 'git version 2.43.0', path: '/usr/bin/git' },
    diskFreeMb: 8500,
    writableBinDir: true,
    binDir: '/var/lib/reconflow-agent/bin',
  });
  assert.equal(res.ready, true);
  assert.equal(res.blockers.length, 0);
  const goCheck = res.checks.find((c) => c.name === 'go');
  assert.equal(goCheck?.status, 'auto_install');
  assert.ok(res.summaryLines.some((l) => l.includes('Dependency check passed for nuclei')));
});

test('evaluateToolDependencies marks missing uv as auto_install for dnsrecon and blocks theHarvester when git is missing', () => {
  const dnsreconRes = evaluateToolDependencies('dnsrecon', {
    uv: { installed: false },
    python3: { installed: false },
    diskFreeMb: 4000,
    writableBinDir: true,
  });
  assert.equal(dnsreconRes.ready, true);
  assert.equal(dnsreconRes.checks.find((c) => c.name === 'uv')?.status, 'auto_install');
  assert.equal(dnsreconRes.checks.find((c) => c.name === 'python3')?.status, 'auto_install');

  const harvesterRes = evaluateToolDependencies('theHarvester', {
    uv: { installed: false },
    git: { installed: false },
    diskFreeMb: 4000,
    writableBinDir: true,
  });
  assert.equal(harvesterRes.ready, false);
  assert.equal(harvesterRes.blockers.length, 1);
  assert.match(harvesterRes.blockers[0] ?? '', /git is required/i);
});

test('evaluateToolDependencies blocks install when disk space is critically low or state bin dir is not writable', () => {
  const res = evaluateToolDependencies('subfinder', {
    go: { installed: true, version: 'go1.24.2' },
    diskFreeMb: 90,
    writableBinDir: false,
  });
  assert.equal(res.ready, false);
  assert.equal(res.blockers.length, 2);
});
