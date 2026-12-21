// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  COMMUNITY_ENTITLEMENTS,
  checkSeatAddition,
  evaluateFeatureGate,
  hasFeature,
  limitFor,
  resolveEffectivePlan,
  type EntitlementSubject,
} from '../../../packages/entitlements/index';
import { loadEnterpriseExtensions, resetEnterpriseBridgeCache } from '../../../packages/entitlements/eeBridge';
import {
  generateLicenseKeyPair,
  licenseResultToEntitlements,
  signLicenseKey,
  verifyLicenseKey,
  type LicenseClaims,
} from '../../../packages/license/index';

function makeClaims(overrides: Partial<LicenseClaims> = {}): LicenseClaims {
  const now = new Date('2026-06-01T00:00:00.000Z');
  return {
    licenseId: 'lic_test_001',
    customer: 'Acme Security Pvt Ltd',
    plan: 'team',
    seats: 5,
    features: [],
    limits: {},
    issuedAt: now.toISOString(),
    notBefore: now.toISOString(),
    expiresAt: new Date('2027-06-01T00:00:00.000Z').toISOString(),
    ...overrides,
  };
}

test('Ed25519 license: valid token verifies offline and maps entitlements', () => {
  const kp = generateLicenseKeyPair('rf-2026-01');
  const token = signLicenseKey(makeClaims({ plan: 'team', seats: 8 }), kp.privateKeyPem, kp.kid);
  const res = verifyLicenseKey(token, { [kp.kid]: kp.publicKeyPem }, { now: new Date('2026-07-01T00:00:00.000Z') });

  assert.equal(res.status, 'valid');
  assert.equal(res.valid, true);
  assert.equal(res.inGrace, false);
  assert.equal(res.kid, kp.kid);

  const ent = licenseResultToEntitlements(res);
  assert.equal(resolveEffectivePlan(ent), 'team');
  assert.equal(limitFor(ent, 'maxUsers'), 8);
  assert.equal(hasFeature(ent, 'roles_and_shared_workspaces'), true);
  assert.equal(hasFeature(ent, 'sso_saml_oidc'), false);
});

test('Ed25519 license: expired within 14-day grace retains paid access with banner', () => {
  const kp = generateLicenseKeyPair('rf-2026-01');
  const token = signLicenseKey(makeClaims({ expiresAt: '2026-06-10T00:00:00.000Z' }), kp.privateKeyPem, kp.kid);
  // 5 days after expiry => still in 14-day grace
  const res = verifyLicenseKey(token, { [kp.kid]: kp.publicKeyPem }, { now: new Date('2026-06-15T00:00:00.000Z') });

  assert.equal(res.status, 'grace');
  assert.equal(res.valid, true);
  assert.equal(res.inGrace, true);
  assert.ok(res.reason && res.reason.includes('grace'));

  const ent = licenseResultToEntitlements(res);
  assert.equal(resolveEffectivePlan(ent), 'team');
  assert.ok(ent.bannerMessage);
});

test('Ed25519 license: expired past 14-day grace falls back to Community without bricking', () => {
  const kp = generateLicenseKeyPair('rf-2026-01');
  const token = signLicenseKey(makeClaims({ expiresAt: '2026-06-10T00:00:00.000Z' }), kp.privateKeyPem, kp.kid);
  // 20 days after expiry => past 14-day grace
  const res = verifyLicenseKey(token, { [kp.kid]: kp.publicKeyPem }, { now: new Date('2026-06-30T00:00:00.000Z') });

  assert.equal(res.status, 'expired');
  assert.equal(res.valid, false);
  const ent = licenseResultToEntitlements(res);
  assert.equal(resolveEffectivePlan(ent), 'community');
  assert.equal(hasFeature(ent, 'roles_and_shared_workspaces'), false);
  assert.equal(hasFeature(ent, 'byos_agent_toolbox'), true);
});

test('Ed25519 license: tampered payload, wrong key, revoked ID, and instance mismatch are rejected', () => {
  const kp1 = generateLicenseKeyPair('rf-2026-01');
  const kp2 = generateLicenseKeyPair('rf-2026-02');
  const token = signLicenseKey(makeClaims({ plan: 'pro', instanceId: 'inst_a' }), kp1.privateKeyPem, kp1.kid);

  // Tamper payload
  const parts = token.split('.');
  const forgedPayload = Buffer.from(JSON.stringify(makeClaims({ plan: 'enterprise', instanceId: 'inst_a' }))).toString('base64url');
  const tampered = `${parts[0]}.${parts[1]}.${forgedPayload}.${parts[3]}`;
  assert.equal(verifyLicenseKey(tampered, { [kp1.kid]: kp1.publicKeyPem }).status, 'invalid');

  // Wrong key under same kid
  assert.equal(verifyLicenseKey(token, { [kp1.kid]: kp2.publicKeyPem }).status, 'invalid');

  // Revoked license ID
  const revoked = verifyLicenseKey(token, { [kp1.kid]: kp1.publicKeyPem }, {
    now: new Date('2026-07-01T00:00:00.000Z'),
    revokedLicenseIds: new Set(['lic_test_001']),
  });
  assert.equal(revoked.status, 'invalid');
  assert.match(revoked.reason ?? '', /revoked/i);

  // Instance mismatch
  const mismatch = verifyLicenseKey(token, { [kp1.kid]: kp1.publicKeyPem }, {
    now: new Date('2026-07-01T00:00:00.000Z'),
    expectedInstanceId: 'inst_b',
  });
  assert.equal(mismatch.status, 'invalid');
  assert.match(mismatch.reason ?? '', /instance/i);
});

test('Ed25519 license: key rotation and clock skew tolerance work as expected', () => {
  const oldKp = generateLicenseKeyPair('rf-2025-01');
  const newKp = generateLicenseKeyPair('rf-2026-01');
  const keyRing = { [oldKp.kid]: oldKp.publicKeyPem, [newKp.kid]: newKp.publicKeyPem };

  const oldToken = signLicenseKey(makeClaims({ notBefore: '2026-06-01T00:05:00.000Z' }), oldKp.privateKeyPem, oldKp.kid);
  const newToken = signLicenseKey(makeClaims({ plan: 'enterprise' }), newKp.privateKeyPem, newKp.kid);

  // 2 minutes early is tolerated by default 5-minute clock skew
  const resOld = verifyLicenseKey(oldToken, keyRing, { now: new Date('2026-06-01T00:03:00.000Z') });
  assert.equal(resOld.status, 'valid');
  assert.equal(resOld.kid, oldKp.kid);

  // 10 minutes early is rejected
  const resTooEarly = verifyLicenseKey(oldToken, keyRing, { now: new Date('2026-05-31T23:50:00.000Z') });
  assert.equal(resTooEarly.status, 'invalid');

  // Rotated new key verifies cleanly alongside old key
  const resNew = verifyLicenseKey(newToken, keyRing, { now: new Date('2026-07-01T00:00:00.000Z') });
  assert.equal(resNew.status, 'valid');
  assert.equal(resNew.kid, newKp.kid);
});

test('Entitlements: feature gates, Community defaults, and soft seat enforcement', () => {
  assert.equal(hasFeature(COMMUNITY_ENTITLEMENTS, 'byos_agent_toolbox'), true);
  assert.equal(hasFeature(COMMUNITY_ENTITLEMENTS, 'roles_and_shared_workspaces'), false);

  const denied = evaluateFeatureGate(COMMUNITY_ENTITLEMENTS, 'roles_and_shared_workspaces');
  assert.equal(denied.allowed, false);
  if (!denied.allowed) {
    assert.equal(denied.denial.statusCode, 402);
    assert.equal(denied.denial.requiredPlan, 'team');
    assert.equal(denied.denial.currentPlan, 'community');
  }

  const teamSub: EntitlementSubject = {
    planId: 'team',
    status: 'valid',
    seats: 5,
    source: 'subscription',
    limitsOverride: { seatSoftOverageMargin: 2 },
  };
  assert.equal(checkSeatAddition(teamSub, 4).allowed, true);
  assert.equal(checkSeatAddition(teamSub, 4).softWarning, false);
  // At 5/5 -> allowed with soft warning up to 7
  assert.equal(checkSeatAddition(teamSub, 5).allowed, true);
  assert.equal(checkSeatAddition(teamSub, 5).softWarning, true);
  assert.equal(checkSeatAddition(teamSub, 6).allowed, true);
  // Adding 8th exceeds 5 + 2 margin
  assert.equal(checkSeatAddition(teamSub, 7).allowed, false);
});

test('eeBridge: loads cleanly or returns null without throwing when ee/ is absent', async () => {
  resetEnterpriseBridgeCache();
  const hooks = await loadEnterpriseExtensions();
  if (hooks !== null) {
    assert.equal(hooks.available, true);
    assert.equal(hooks.edition, 'ee');
    if (hooks.computeAuditChainHash) {
      const h1 = hooks.computeAuditChainHash(null, '{"a":1}');
      assert.equal(typeof h1, 'string');
      assert.ok(h1.length >= 32);
    }
  } else {
    assert.equal(hooks, null);
  }
});
