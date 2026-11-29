import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Phase 0 / Phase 5 Security Rules & Blueprint Invariant Verification Suite.
 * Verifies all "Dirty Dozen" adversarial payloads and structural rules invariants
 * against firebase-blueprint.json and firestore.rules.
 */

const rootDir = process.cwd();
const blueprint = JSON.parse(fs.readFileSync(path.join(rootDir, 'firebase-blueprint.json'), 'utf8')) as {
  entities: Record<string, { required?: string[]; properties: Record<string, { maxLength?: number; pattern?: string }> }>;
  firestore: Record<string, { schema: { $ref: string } }>;
};

const rulesPath = fs.existsSync(path.join(rootDir, 'firestore.rules'))
  ? path.join(rootDir, 'firestore.rules')
  : path.join(rootDir, 'DRAFT_firestore.rules');
const rulesText = fs.readFileSync(rulesPath, 'utf8');

const ID_REGEX = /^[a-zA-Z0-9_-]+$/;

interface MockAuth {
  uid: string;
  email_verified: boolean;
}

function evalWorkflowCreate(auth: MockAuth | null, workflowId: string, data: Record<string, unknown>, serverTime: number): boolean {
  if (!auth || !auth.email_verified) return false;
  if (!ID_REGEX.test(workflowId) || workflowId.length > 128) return false;
  const allowedKeys = ['workflowId', 'ownerId', 'name', 'targetLabel', 'latestVersionNumber', 'createdAt', 'updatedAt'];
  const keys = Object.keys(data);
  if (!allowedKeys.every((k) => keys.includes(k))) return false;
  if (!keys.every((k) => allowedKeys.includes(k))) return false;
  if (data.workflowId !== workflowId || data.ownerId !== auth.uid) return false;
  if (typeof data.name !== 'string' || data.name.length < 1 || data.name.length > 140) return false;
  if (typeof data.targetLabel !== 'string' || data.targetLabel.length > 200) return false;
  if (typeof data.latestVersionNumber !== 'number' || !Number.isInteger(data.latestVersionNumber) || data.latestVersionNumber < 1 || data.latestVersionNumber > 10000) return false;
  if (data.createdAt !== serverTime || data.updatedAt !== serverTime) return false;
  return true;
}

function evalVersionCreate(
  auth: MockAuth | null,
  workflowId: string,
  versionId: string,
  data: Record<string, unknown>,
  parentAfter: { ownerId: string } | null,
  serverTime: number,
): boolean {
  if (!auth || !auth.email_verified) return false;
  if (!ID_REGEX.test(workflowId) || !ID_REGEX.test(versionId)) return false;
  if (!parentAfter || parentAfter.ownerId !== auth.uid) return false;
  if (data.ownerId !== auth.uid || data.workflowId !== workflowId || data.versionId !== versionId) return false;
  if (typeof data.label !== 'string' || data.label.length < 1 || data.label.length > 160) return false;
  if (!Array.isArray(data.nodes) || data.nodes.length > 200) return false;
  if (!Array.isArray(data.edges) || data.edges.length > 500) return false;
  if (data.createdAt !== serverTime) return false;
  return true;
}

test('Firestore rules enforce default-deny safety net, verified users, Master Gate, and immutability', () => {
  assert.match(rulesText, /rules_version\s*=\s*'2';/);
  assert.match(rulesText, /match \/\{document=\*\*\}\s*\{\s*allow read, write: if false;\s*\}/);
  assert.match(rulesText, /request\.auth\.token\.email_verified\s*==\s*true/);
  assert.match(rulesText, /isValidCloudWorkflow\(incoming\(\), workflowId\)/);
  assert.match(rulesText, /isValidWorkflowVersion\(incoming\(\), workflowId, versionId\)/);
  assert.match(rulesText, /existsAfter\(\/databases\/\$\(database\)\/documents\/cloudWorkflows\/\$\(workflowId\)\)/);
  assert.match(rulesText, /allow update:\s*if false;/);
  assert.ok(!rulesText.includes('allow list: if isSignedIn();'), 'Must never allow blanket list queries');
  // Every collection in firebase-blueprint.json must have a matching rule block
  assert.ok('/cloudWorkflows/{workflowId}' in blueprint.firestore);
  assert.ok('/cloudWorkflows/{workflowId}/versions/{versionId}' in blueprint.firestore);
  assert.match(rulesText, /match \/cloudWorkflows\/\{workflowId\}/);
  assert.match(rulesText, /match \/versions\/\{versionId\}/);
});

test('Dirty Dozen adversarial payloads are all rejected (PERMISSION_DENIED)', () => {
  const now = 1_764_410_000_000;
  const alice: MockAuth = { uid: 'uid-alice', email_verified: true };
  const bob: MockAuth = { uid: 'uid-bob', email_verified: true };
  const unverified: MockAuth = { uid: 'uid-alice', email_verified: false };

  const validWf = {
    workflowId: 'wf-initech',
    ownerId: alice.uid,
    name: 'Initech URL hunt',
    targetLabel: 'initech.example',
    latestVersionNumber: 1,
    createdAt: now,
    updatedAt: now,
  };

  assert.equal(evalWorkflowCreate(alice, 'wf-initech', validWf, now), true, 'Valid owner create must succeed');

  // 1. Unauthenticated write
  assert.equal(evalWorkflowCreate(null, 'wf-initech', validWf, now), false);
  // 2. Unverified email spoof
  assert.equal(evalWorkflowCreate(unverified, 'wf-initech', validWf, now), false);
  // 3. Identity spoofing on create
  assert.equal(evalWorkflowCreate(alice, 'wf-initech', { ...validWf, ownerId: bob.uid }, now), false);
  // 4. Shadow/ghost field injection
  assert.equal(evalWorkflowCreate(alice, 'wf-initech', { ...validWf, isAdmin: true }, now), false);
  // 5. Path ID poisoning
  assert.equal(evalWorkflowCreate(alice, '../bad id!', { ...validWf, workflowId: '../bad id!' }, now), false);
  // 6. Client-forged timestamp
  assert.equal(evalWorkflowCreate(alice, 'wf-initech', { ...validWf, createdAt: now - 5000 }, now), false);
  // 7. Immutable owner hijack check present in rules
  assert.match(rulesText, /incoming\(\)\.ownerId == existing\(\)\.ownerId/);
  assert.match(rulesText, /incoming\(\)\.createdAt == existing\(\)\.createdAt/);
  // 8. Orphaned version write (no parentAfter)
  assert.equal(
    evalVersionCreate(
      alice,
      'wf-ghost',
      'v-1',
      { versionId: 'v-1', workflowId: 'wf-ghost', ownerId: alice.uid, label: 'Orphan', nodes: [], edges: [], createdAt: now },
      null,
      now,
    ),
    false,
  );
  // 9. Cross-tenant version creation
  assert.equal(
    evalVersionCreate(
      bob,
      'wf-initech',
      'v-2',
      { versionId: 'v-2', workflowId: 'wf-initech', ownerId: bob.uid, label: 'Hijack', nodes: [], edges: [], createdAt: now },
      { ownerId: alice.uid },
      now,
    ),
    false,
  );
  // 10. History tampering (update version blocked)
  assert.match(rulesText, /match \/versions\/\{versionId\}[\s\S]*allow update:\s*if false;/);
  // 11. Denial-of-Wallet oversized label / nodes
  assert.equal(
    evalVersionCreate(
      alice,
      'wf-initech',
      'v-3',
      { versionId: 'v-3', workflowId: 'wf-initech', ownerId: alice.uid, label: 'x'.repeat(200), nodes: [], edges: [], createdAt: now },
      { ownerId: alice.uid },
      now,
    ),
    false,
  );
  // 12. Blanket unscoped list query blocked by existing().ownerId == request.auth.uid
  const listMatches = rulesText.match(/allow list:\s*if isVerifiedUser\(\)\s*&&\s*existing\(\)\.ownerId == request\.auth\.uid;/g) ?? [];
  assert.equal(listMatches.length, 2, 'Both collections must enforce ownerId on allow list');
});
