import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeWorkflowFingerprint,
  evaluateRevisionConflict,
  SingleFlightWorkflowSaver,
} from '../workflowSync';
import { db, RevisionConflictError } from '../../server/db';
import type { WorkflowGraph } from '../types';

function makeWorkflow(id: string, name: string, revision = 1): WorkflowGraph {
  return {
    id,
    name,
    description: 'test workflow',
    targetLabel: 'example.com',
    revision,
    nodes: [
      {
        id: 'n-target',
        type: 'target',
        position: { x: 100, y: 100 },
        data: {
          type: 'target',
          label: 'Target',
          serverId: null,
          config: { domains: ['example.com'] },
        },
      },
    ],
    edges: [],
    scope: {
      inScope: ['*.example.com', 'example.com'],
      outOfScope: [],
      notes: '',
      authorized: true,
      authorizedAt: '2026-11-30T00:00:00Z',
      authorizedBy: 'tester',
    },
    updatedAt: '2026-11-30T00:00:00Z',
  };
}

test('computeWorkflowFingerprint ignores volatile revision/updatedAt and detects real graph changes', () => {
  const a = makeWorkflow('wf-fp', 'Alpha', 1);
  const b = { ...makeWorkflow('wf-fp', 'Alpha', 42), updatedAt: '2026-12-01T12:00:00Z' };
  const c = makeWorkflow('wf-fp', 'Alpha Renamed', 1);

  assert.equal(computeWorkflowFingerprint(a), computeWorkflowFingerprint(b));
  assert.notEqual(computeWorkflowFingerprint(a), computeWorkflowFingerprint(c));
});

test('evaluateRevisionConflict handles idempotent retries, same-tab retries, and genuine cross-tab conflicts', () => {
  // Identical content with stale revision -> idempotent no-op (never 409)
  assert.equal(
    evaluateRevisionConflict({
      serverRevision: 10,
      expectedRevision: 8,
      existingFingerprint: 'fp-1',
      incomingFingerprint: 'fp-1',
      lastEditorTabId: 'tab-B',
      clientTabId: 'tab-A',
    }),
    'idempotent_noop',
  );

  // Same tab retrying out-of-order / queued save -> fast-forward without blaming another tab
  assert.equal(
    evaluateRevisionConflict({
      serverRevision: 10,
      expectedRevision: 9,
      existingFingerprint: 'fp-1',
      incomingFingerprint: 'fp-2',
      lastEditorTabId: 'tab-A',
      clientTabId: 'tab-A',
    }),
    'same_tab_fast_forward',
  );

  // Genuine different tab edited concurrently -> conflict
  assert.equal(
    evaluateRevisionConflict({
      serverRevision: 10,
      expectedRevision: 9,
      existingFingerprint: 'fp-1',
      incomingFingerprint: 'fp-2',
      lastEditorTabId: 'tab-B',
      clientTabId: 'tab-A',
    }),
    'conflict',
  );
});

test('SingleFlightWorkflowSaver serializes overlapping edits + flushNow with ZERO concurrent requests and ZERO 409s', async () => {
  let currentWf = makeWorkflow('wf-sf', 'Draft 1', 1);
  let serverRev = 1;
  let inFlight = 0;
  let maxConcurrent = 0;
  const seenExpectedRevs: number[] = [];

  const saver = new SingleFlightWorkflowSaver({
    debounceMs: 20,
    getCurrentWorkflow: () => currentWf,
    performSave: async (wf, seqAtStart) => {
      inFlight += 1;
      maxConcurrent = Math.max(maxConcurrent, inFlight);
      const expected = wf.revision ?? 1;
      seenExpectedRevs.push(expected);
      // Assert no stale revision is ever sent!
      assert.equal(expected, serverRev, `Expected rev ${expected} must match server rev ${serverRev}`);
      await new Promise((r) => setTimeout(r, 30));
      serverRev += 1;
      const saved: WorkflowGraph = { ...wf, revision: serverRev };
      // Mirror store behavior: preserve newer local edits while adopting server revision
      currentWf =
        seqAtStart === saver.getMutationSeq()
          ? saved
          : { ...currentWf, revision: saved.revision };
      inFlight -= 1;
      return { savedWorkflow: saved };
    },
  });

  saver.markSynced(currentWf);

  // No-op flush should NOT trigger any network call
  await saver.flushNow();
  assert.equal(seenExpectedRevs.length, 0);

  // Edit 1 starts saving
  currentWf = { ...currentWf, name: 'Draft 2' };
  saver.schedule();
  await new Promise((r) => setTimeout(r, 30)); // save #1 now in flight

  // While save #1 is STILL in flight, user makes Edit 2 and immediately calls flushNow() (e.g. clicks Run)
  currentWf = { ...currentWf, name: 'Draft 3' };
  saver.schedule();
  const flushPromise = saver.flushNow();
  currentWf = { ...currentWf, name: 'Draft 4' };
  saver.schedule();
  await flushPromise;

  assert.equal(maxConcurrent, 1, 'Never allow more than 1 save in flight concurrently');
  assert.deepEqual(seenExpectedRevs, [1, 2]);
  assert.equal(currentWf.name, 'Draft 4');
  assert.equal(currentWf.revision, 3);
  assert.equal(saver.isDirty(currentWf.id), false);
});

test('ReconDatabase.saveWorkflow skips no-op bumps, allows same-tab saves, and catches genuine 2-tab conflicts', () => {
  const wsId = `ws_sync_${Date.now()}`;
  db.createAnonymousWorkspace({
    workspaceId: wsId,
    name: 'Sync Test',
    recoveryKeyHash: `hash_${wsId}`,
    ip: '127.0.0.1',
  });

  const created = db.createWorkflow(wsId, { name: 'Sync Flow' });
  assert.equal(created.revision, 1);

  // Saving unchanged graph does NOT bump revision
  const noop = db.saveWorkflow(wsId, created, { expectedRevision: 1, clientTabId: 'tab-A' });
  assert.equal(noop.revision, 1);

  // Tab A edits -> Rev 2
  const rev2 = db.saveWorkflow(
    wsId,
    { ...created, name: 'Sync Flow v2' },
    { expectedRevision: 1, clientTabId: 'tab-A' },
  );
  assert.equal(rev2.revision, 2);

  // Tab A sends a delayed/offline save referencing Rev 1 -> same tab fast-forwards to Rev 3 (NO false "another tab")
  const rev3 = db.saveWorkflow(
    wsId,
    { ...rev2, name: 'Sync Flow v3' },
    { expectedRevision: 1, clientTabId: 'tab-A' },
  );
  assert.equal(rev3.revision, 3);

  // Genuine second tab (tab-B) submits stale Rev 2 -> MUST throw RevisionConflictError WITHOUT creating any version row
  assert.throws(
    () =>
      db.saveWorkflow(
        wsId,
        { ...rev2, name: 'Tab B Conflicting Edit' },
        { expectedRevision: 2, clientTabId: 'tab-B' },
      ),
    (err: unknown) => {
      assert.ok(err instanceof RevisionConflictError);
      assert.equal(err.latestWorkflow.revision, 3);
      assert.equal(err.previousVersionId, null);
      return true;
    },
  );
  assert.equal(db.countWorkflowVersions(wsId, created.id), 0);
});

test('SingleFlightWorkflowSaver suppresses Saving indicator for fast (<400ms) saves and shows it for slow saves', async () => {
  let wf = makeWorkflow('wf-ind', 'Fast Save', 1);
  const events: boolean[] = [];

  const fastSaver = new SingleFlightWorkflowSaver({
    debounceMs: 10,
    savingIndicatorDelayMs: 60,
    onSavingIndicatorChange: (showing) => events.push(showing),
    getCurrentWorkflow: () => wf,
    performSave: async (draft) => {
      await new Promise((r) => setTimeout(r, 15));
      wf = { ...draft, revision: (draft.revision ?? 1) + 1 };
      return { savedWorkflow: wf };
    },
  });
  fastSaver.markSynced(wf);
  wf = { ...wf, name: 'Fast Save 2' };
  fastSaver.schedule();
  await fastSaver.flushNow();
  assert.deepEqual(events, [], 'Fast save under delay threshold must not flicker Saving indicator');

  const slowEvents: boolean[] = [];
  const slowSaver = new SingleFlightWorkflowSaver({
    debounceMs: 10,
    savingIndicatorDelayMs: 20,
    onSavingIndicatorChange: (showing) => slowEvents.push(showing),
    getCurrentWorkflow: () => wf,
    performSave: async (draft) => {
      await new Promise((r) => setTimeout(r, 55));
      wf = { ...draft, revision: (draft.revision ?? 1) + 1 };
      return { savedWorkflow: wf };
    },
  });
  slowSaver.markSynced(wf);
  wf = { ...wf, name: 'Slow Save 3' };
  slowSaver.schedule();
  await slowSaver.flushNow();
  assert.deepEqual(slowEvents, [true, false], 'Slow save over delay threshold must toggle Saving indicator on then off');
});
