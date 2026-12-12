import test from 'node:test';
import assert from 'node:assert/strict';
import { deriveAgentConnectionFlow } from '../agentConnectionFlow';

test('deriveAgentConnectionFlow models waiting state with active listening computer and flowing first link', () => {
  const flow = deriveAgentConnectionFlow({
    liveState: 'waiting',
    agentAuthenticated: false,
    serverName: 'recon-vps-01',
  });

  assert.equal(flow.overallLabel, 'Listening for agent');
  assert.equal(flow.overallTone, 'warn');
  assert.equal(flow.stages[0].id, 'host');
  assert.equal(flow.stages[0].state, 'active');
  assert.equal(flow.stages[0].caption, 'Listening for enroll');
  assert.equal(flow.stages[0].detail, 'recon-vps-01');

  assert.equal(flow.stages[1].id, 'tunnel');
  assert.equal(flow.stages[1].state, 'pending');

  assert.equal(flow.stages[2].id, 'auth');
  assert.equal(flow.stages[2].state, 'pending');

  assert.equal(flow.links[0].state, 'flowing');
  assert.equal(flow.links[1].state, 'idle');
});

test('deriveAgentConnectionFlow models connected state with tunnel completed and Ed25519 verifying', () => {
  const flow = deriveAgentConnectionFlow({
    liveState: 'connected',
    agentAuthenticated: false,
    serverName: 'recon-vps-01',
  });

  assert.equal(flow.overallTone, 'accent');
  assert.equal(flow.stages[0].state, 'completed');
  assert.equal(flow.stages[1].state, 'completed');
  assert.equal(flow.stages[2].state, 'active');
  assert.equal(flow.stages[2].caption, 'Verifying key');
  assert.equal(flow.links[0].state, 'connected');
  assert.equal(flow.links[1].state, 'flowing');
});

test('deriveAgentConnectionFlow models authenticated state with all 3 stages completed and both links connected', () => {
  const flow = deriveAgentConnectionFlow({
    liveState: 'waiting',
    agentAuthenticated: true,
    serverName: 'recon-vps-01',
    agentHostname: 'vps-eu-1',
  });

  assert.equal(flow.overallLabel, 'Authenticated');
  assert.equal(flow.overallTone, 'ok');
  assert.deepEqual(
    flow.stages.map((s) => s.state),
    ['completed', 'completed', 'completed'],
  );
  assert.equal(flow.stages[0].detail, 'agent@vps-eu-1');
  assert.deepEqual(
    flow.links.map((l) => l.state),
    ['connected', 'connected'],
  );
});

test('deriveAgentConnectionFlow models disconnected and revoked error states cleanly', () => {
  const revoked = deriveAgentConnectionFlow({
    liveState: 'revoked',
    agentAuthenticated: false,
    serverName: 'old-box',
  });

  assert.equal(revoked.overallTone, 'bad');
  assert.equal(revoked.stages[0].state, 'error');
  assert.equal(revoked.stages[1].state, 'error');
  assert.equal(revoked.stages[2].state, 'pending');
  assert.equal(revoked.links[0].state, 'error');
});
