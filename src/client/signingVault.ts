/**
 * Browser-side Workspace Signing Vault (WebCrypto ECDSA P-256).
 *
 * Security model (Track B, Sections B3 & B4):
 * - Each workspace owns an ECDSA P-256 signing key pair generated in the browser.
 * - The private key (PKCS8) is encrypted in the browser with the recovery key
 *   (same zero-knowledge PBKDF2-SHA256 + AES-256-GCM model as server secrets).
 * - The platform stores only the public key (SPKI PEM), its SHA-256 fingerprint,
 *   and the ciphertext of the private key — the platform can NEVER forge jobs.
 * - Every agent job and every unattended ScheduleGrant is canonically serialized
 *   and signed in the browser before submission.
 */

import {
  canonicalJson,
  type AgentJobPayload,
  type ScheduleGrantPayload,
  type SignedAgentJob,
  type SignedScheduleGrant,
} from '../../packages/core/agentProtocol';
import {
  decryptSecretsFromCloud,
  encryptSecretsForCloud,
  isSubtleCryptoAvailable,
  sha256Bytes,
} from './cryptoVault';

export interface WorkspaceSigningKeyBundle {
  publicKeyPem: string;
  fingerprint: string; // sha256:<hex>
  encryptedPrivateKey: string;
  privateKeyCrypto: CryptoKey;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i] ?? 0);
  }
  return btoa(binary);
}

function bytesToBase64Url(bytes: Uint8Array): string {
  return bytesToBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function wrapPem(label: string, derBytes: Uint8Array): string {
  const b64 = bytesToBase64(derBytes);
  const lines = b64.match(/.{1,64}/g) ?? [b64];
  return `-----BEGIN ${label}-----\n${lines.join('\n')}\n-----END ${label}-----`;
}

function unwrapPem(pem: string): Uint8Array {
  const stripped = pem
    .replace(/-----BEGIN [^-]+-----/g, '')
    .replace(/-----END [^-]+-----/g, '')
    .replace(/\s+/g, '');
  return base64ToBytes(stripped);
}

/**
 * Computes the canonical SHA-256 fingerprint of an SPKI DER public key:
 * `sha256:<64-char lowercase hex>`. Matches the Go agent's `sha256.Sum256(spkiDER)`.
 */
export async function computePublicKeyFingerprint(spkiDer: Uint8Array): Promise<string> {
  const digest = await sha256Bytes(spkiDer);
  return `sha256:${bytesToHex(digest)}`;
}

export async function generateWorkspaceSigningKeyPair(
  recoveryKey: string,
): Promise<WorkspaceSigningKeyBundle> {
  if (!isSubtleCryptoAvailable()) {
    throw new Error(
      'Browser WebCrypto (crypto.subtle) requires HTTPS or http://localhost to generate ECDSA P-256 signing keys.',
    );
  }
  const keyPair = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify'],
  );

  const spkiBuf = await crypto.subtle.exportKey('spki', keyPair.publicKey);
  const pkcs8Buf = await crypto.subtle.exportKey('pkcs8', keyPair.privateKey);
  const spkiBytes = new Uint8Array(spkiBuf);
  const pkcs8Bytes = new Uint8Array(pkcs8Buf);

  const publicKeyPem = wrapPem('PUBLIC KEY', spkiBytes);
  const privateKeyPem = wrapPem('PRIVATE KEY', pkcs8Bytes);
  const fingerprint = await computePublicKeyFingerprint(spkiBytes);

  const encryptedPrivateKey = await encryptSecretsForCloud(recoveryKey, {
    secret: privateKeyPem,
  });

  return {
    publicKeyPem,
    fingerprint,
    encryptedPrivateKey,
    privateKeyCrypto: keyPair.privateKey,
  };
}

export async function unlockWorkspaceSigningKey(
  recoveryKey: string,
  stored: { publicKeyPem: string; fingerprint: string; encryptedPrivateKey: string },
): Promise<WorkspaceSigningKeyBundle> {
  const decrypted = await decryptSecretsFromCloud(recoveryKey, stored.encryptedPrivateKey);
  const pkcs8Bytes = unwrapPem(decrypted.secret);
  const privateKeyCrypto = await crypto.subtle.importKey(
    'pkcs8',
    pkcs8Bytes as BufferSource,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign'],
  );
  return {
    publicKeyPem: stored.publicKeyPem,
    fingerprint: stored.fingerprint,
    encryptedPrivateKey: stored.encryptedPrivateKey,
    privateKeyCrypto,
  };
}

export function generateJobNonce(): string {
  const bytes = new Uint8Array(18);
  crypto.getRandomValues(bytes);
  return bytesToBase64Url(bytes);
}

/**
 * Converts WebCrypto raw IEEE P1363 (r||s, 64 bytes) ECDSA signature into base64url.
 * Both browser verification and Go agent `ecdsa.Verify(pub, hash, r, s)` verify IEEE P1363 cleanly.
 */
export async function signCanonicalPayload(
  privateKey: CryptoKey,
  payload: unknown,
): Promise<string> {
  const canonical = canonicalJson(payload);
  const data = new TextEncoder().encode(canonical);
  const sigBuf = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    privateKey,
    data,
  );
  return bytesToBase64Url(new Uint8Array(sigBuf));
}

export async function signAgentJob(
  privateKey: CryptoKey,
  payload: AgentJobPayload,
): Promise<SignedAgentJob> {
  const signature = await signCanonicalPayload(privateKey, payload);
  return {
    payload,
    signature,
    alg: 'ES256',
  };
}

export async function signScheduleGrant(
  privateKey: CryptoKey,
  payload: ScheduleGrantPayload,
): Promise<SignedScheduleGrant> {
  const signature = await signCanonicalPayload(privateKey, payload);
  return {
    payload,
    signature,
    alg: 'ES256',
  };
}

export function formatShortFingerprint(fp: string): string {
  if (!fp) return 'uninitialized';
  const clean = fp.replace(/^sha256:/i, '');
  if (clean.length <= 16) return fp;
  return `sha256:${clean.slice(0, 12)}…${clean.slice(-8)}`;
}
