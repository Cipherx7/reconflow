// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Offline Ed25519 License Key Signing & Verification with Key Rotation.
 *
 * Token format: `RFL1.<kid>.<base64url(JSON claims)>.<base64url(Ed25519 signature)>`
 *
 * Security invariants:
 *   - Private key NEVER enters the repo or browser bundle (vendor env secret only).
 *   - Public keys are embedded or passed via `LICENSE_PUBLIC_KEYS` JSON map `{ kid: pem }`.
 *   - Verification is 100% offline (air-gapped installs work).
 *   - Expired licenses enter a 14-day grace period with a visible banner before
 *     falling back to Community (never bricking a self-hosted install).
 */

import crypto from 'node:crypto';
import { z } from 'zod';
import { PLAN_IDS, type PlanId } from '../entitlements/plans.config';
import type { EntitlementSubject, LicenseStatusKind } from '../entitlements/index';

export const LICENSE_TOKEN_PREFIX = 'RFL1';
export const LICENSE_GRACE_DAYS = 14;
export const DEFAULT_CLOCK_SKEW_SECONDS = 300; // 5 minutes tolerance

export const LicenseClaimsSchema = z.object({
  licenseId: z.string().min(3),
  customer: z.string().min(1),
  plan: z.enum(PLAN_IDS),
  seats: z.number().int().min(1).max(100000),
  features: z.array(z.string()).default([]),
  limits: z.record(z.string(), z.number()).default({}),
  issuedAt: z.string().datetime(),
  notBefore: z.string().datetime(),
  expiresAt: z.string().datetime(),
  instanceId: z.string().optional(),
});

export type LicenseClaims = z.infer<typeof LicenseClaimsSchema>;

export interface LicenseVerificationResult {
  status: LicenseStatusKind;
  valid: boolean;
  inGrace: boolean;
  kid: string | null;
  claims: LicenseClaims | null;
  graceEndsAt: string | null;
  reason?: string;
}

/**
 * Default placeholder public key map (empty unless vendor embeds release keys
 * or operator provides `LICENSE_PUBLIC_KEYS`). Never ships any private key.
 */
export const EMBEDDED_PUBLIC_KEYS: Record<string, string> = {};

export function parseLicensePublicKeysEnv(envValue?: string): Record<string, string> {
  const keys: Record<string, string> = { ...EMBEDDED_PUBLIC_KEYS };
  if (!envValue || !envValue.trim()) return keys;
  const parsed = JSON.parse(envValue) as unknown;
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    for (const [kid, pem] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof pem === 'string' && pem.includes('BEGIN PUBLIC KEY')) {
        keys[kid] = pem;
      }
    }
  }
  return keys;
}

export function generateLicenseKeyPair(kid = `rf-${new Date().getUTCFullYear()}-01`): {
  kid: string;
  publicKeyPem: string;
  privateKeyPem: string;
} {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  return { kid, publicKeyPem: publicKey, privateKeyPem: privateKey };
}

function b64urlEncode(buf: Buffer | string): string {
  return Buffer.from(buf).toString('base64url');
}

function b64urlDecode(str: string): Buffer {
  return Buffer.from(str, 'base64url');
}

/**
 * Signs license claims using an Ed25519 private key (vendor billing service & tests only).
 */
export function signLicenseKey(
  claims: LicenseClaims,
  privateKeyPem: string,
  kid: string,
): string {
  const validated = LicenseClaimsSchema.parse(claims);
  const payloadB64 = b64urlEncode(JSON.stringify(validated));
  const signingInput = `${LICENSE_TOKEN_PREFIX}.${kid}.${payloadB64}`;
  const sig = crypto.sign(null, Buffer.from(signingInput, 'utf8'), privateKeyPem);
  return `${signingInput}.${b64urlEncode(sig)}`;
}

/**
 * Verifies a signed Ed25519 license token offline with clock-skew & 14-day grace handling.
 */
export function verifyLicenseKey(
  token: string | null | undefined,
  publicKeysByKid: Record<string, string>,
  options?: {
    now?: Date;
    clockSkewSeconds?: number;
    graceDays?: number;
    expectedInstanceId?: string;
    revokedLicenseIds?: Set<string>;
  },
): LicenseVerificationResult {
  const trimmed = (token ?? '').trim();
  if (!trimmed) {
    return {
      status: 'community',
      valid: false,
      inGrace: false,
      kid: null,
      claims: null,
      graceEndsAt: null,
      reason: 'No license key configured — running Community (AGPL-3.0).',
    };
  }

  const parts = trimmed.split('.');
  if (parts.length !== 4 || parts[0] !== LICENSE_TOKEN_PREFIX) {
    return {
      status: 'invalid',
      valid: false,
      inGrace: false,
      kid: null,
      claims: null,
      graceEndsAt: null,
      reason: 'Malformed license key format (expected RFL1.<kid>.<payload>.<sig>).',
    };
  }

  const [, kid, payloadB64, sigB64] = parts;
  if (!kid || !payloadB64 || !sigB64) {
    return {
      status: 'invalid',
      valid: false,
      inGrace: false,
      kid: kid || null,
      claims: null,
      graceEndsAt: null,
      reason: 'Incomplete license key segments.',
    };
  }

  const pubPem = publicKeysByKid[kid];
  if (!pubPem) {
    return {
      status: 'invalid',
      valid: false,
      inGrace: false,
      kid,
      claims: null,
      graceEndsAt: null,
      reason: `Unknown signing key ID "${kid}". Update ReconFlow or verify LICENSE_PUBLIC_KEYS.`,
    };
  }

  const signingInput = `${LICENSE_TOKEN_PREFIX}.${kid}.${payloadB64}`;
  let sigValid = false;
  try {
    const sigBuf = b64urlDecode(sigB64);
    sigValid = crypto.verify(null, Buffer.from(signingInput, 'utf8'), pubPem, sigBuf);
  } catch {
    sigValid = false;
  }

  if (!sigValid) {
    return {
      status: 'invalid',
      valid: false,
      inGrace: false,
      kid,
      claims: null,
      graceEndsAt: null,
      reason: 'Invalid Ed25519 signature (license tampered or signed by untrusted key).',
    };
  }

  let claims: LicenseClaims;
  try {
    const rawJson = b64urlDecode(payloadB64).toString('utf8');
    claims = LicenseClaimsSchema.parse(JSON.parse(rawJson));
  } catch (err) {
    return {
      status: 'invalid',
      valid: false,
      inGrace: false,
      kid,
      claims: null,
      graceEndsAt: null,
      reason: `Invalid license claims: ${err instanceof Error ? err.message : 'parse error'}`,
    };
  }

  if (options?.revokedLicenseIds?.has(claims.licenseId)) {
    return {
      status: 'invalid',
      valid: false,
      inGrace: false,
      kid,
      claims,
      graceEndsAt: null,
      reason: `License ${claims.licenseId} has been revoked.`,
    };
  }

  if (claims.instanceId && options?.expectedInstanceId && claims.instanceId !== options.expectedInstanceId) {
    return {
      status: 'invalid',
      valid: false,
      inGrace: false,
      kid,
      claims,
      graceEndsAt: null,
      reason: `License is bound to instance "${claims.instanceId}", not "${options.expectedInstanceId}".`,
    };
  }

  const nowMs = (options?.now ?? new Date()).getTime();
  const skewMs = (options?.clockSkewSeconds ?? DEFAULT_CLOCK_SKEW_SECONDS) * 1000;
  const graceMs = (options?.graceDays ?? LICENSE_GRACE_DAYS) * 24 * 60 * 60 * 1000;

  const notBeforeMs = new Date(claims.notBefore).getTime();
  if (nowMs + skewMs < notBeforeMs) {
    return {
      status: 'invalid',
      valid: false,
      inGrace: false,
      kid,
      claims,
      graceEndsAt: null,
      reason: `License is not yet valid (notBefore: ${claims.notBefore}). Check system clock.`,
    };
  }

  const expiresMs = new Date(claims.expiresAt).getTime();
  const graceEndsMs = expiresMs + graceMs;
  const graceEndsAt = new Date(graceEndsMs).toISOString();

  if (nowMs - skewMs <= expiresMs) {
    return {
      status: 'valid',
      valid: true,
      inGrace: false,
      kid,
      claims,
      graceEndsAt,
    };
  }

  if (nowMs - skewMs <= graceEndsMs) {
    return {
      status: 'grace',
      valid: true,
      inGrace: true,
      kid,
      claims,
      graceEndsAt,
      reason: `License expired on ${claims.expiresAt.slice(0, 10)}. Running in 14-day grace period until ${graceEndsAt.slice(0, 10)}.`,
    };
  }

  return {
    status: 'expired',
    valid: false,
    inGrace: false,
    kid,
    claims,
    graceEndsAt,
    reason: `License expired on ${claims.expiresAt.slice(0, 10)} (grace ended ${graceEndsAt.slice(0, 10)}). Falling back to Community — all data remains viewable and exportable.`,
  };
}

export function licenseResultToEntitlements(result: LicenseVerificationResult): EntitlementSubject {
  if (!result.claims || result.status === 'community' || result.status === 'invalid' || result.status === 'expired') {
    return {
      planId: 'community',
      status: result.status,
      seats: 1,
      licenseId: result.claims?.licenseId ?? null,
      customer: result.claims?.customer ?? null,
      expiresAt: result.claims?.expiresAt ?? null,
      graceEndsAt: result.graceEndsAt,
      source: result.claims ? 'license_key' : 'community',
      bannerMessage: result.status === 'community' ? null : (result.reason ?? null),
    };
  }
  return {
    planId: result.claims.plan as PlanId,
    status: result.status,
    seats: result.claims.seats,
    featuresOverride: result.claims.features,
    limitsOverride: result.claims.limits as EntitlementSubject['limitsOverride'],
    licenseId: result.claims.licenseId,
    customer: result.claims.customer,
    expiresAt: result.claims.expiresAt,
    graceEndsAt: result.graceEndsAt,
    source: 'license_key',
    bannerMessage: result.inGrace ? (result.reason ?? null) : null,
  };
}
