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

import { p256 } from '@noble/curves/nist.js';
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
  isClientCryptoAvailable,
  isSubtleCryptoAvailable,
  sha256Bytes,
} from './cryptoVault';

export interface NobleP256PrivateKeyHandle {
  readonly __kind: 'noble-p256';
  readonly secretKey: Uint8Array;
}

export type WorkspaceSigningPrivateKey = CryptoKey | NobleP256PrivateKeyHandle;

export interface WorkspaceSigningKeyBundle {
  publicKeyPem: string;
  fingerprint: string; // sha256:<hex>
  encryptedPrivateKey: string;
  privateKeyCrypto: WorkspaceSigningPrivateKey;
}

function isNobleP256Handle(key: WorkspaceSigningPrivateKey): key is NobleP256PrivateKeyHandle {
  return typeof key === 'object' && key !== null && '__kind' in key && key.__kind === 'noble-p256';
}

// RFC 5280 SubjectPublicKeyInfo prefix for uncompressed EC P-256 (prime256v1) 65-byte point
const P256_SPKI_PREFIX = new Uint8Array([
  0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01, 0x06, 0x08, 0x2a,
  0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00,
]);

// RFC 5958 PrivateKeyInfo wrapping RFC 5915 ECPrivateKey (with [1] uncompressed publicKey)
const P256_PKCS8_PREFIX = new Uint8Array([
  0x30, 0x81, 0x87, 0x02, 0x01, 0x00, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02,
  0x01, 0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x04, 0x6d, 0x30, 0x6b, 0x02,
  0x01, 0x01, 0x04, 0x20,
]);
const P256_PKCS8_PUB_PREFIX = new Uint8Array([0xa1, 0x44, 0x03, 0x42, 0x00]);

const OID_EC_PUBLIC_KEY = [0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01];
const OID_PRIME256V1 = [0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07];

function encodeP256SpkiDer(uncompressedPubKey: Uint8Array): Uint8Array {
  if (uncompressedPubKey.length !== 65 || uncompressedPubKey[0] !== 0x04) {
    throw new Error('Expected 65-byte uncompressed P-256 public key.');
  }
  const out = new Uint8Array(P256_SPKI_PREFIX.length + uncompressedPubKey.length);
  out.set(P256_SPKI_PREFIX, 0);
  out.set(uncompressedPubKey, P256_SPKI_PREFIX.length);
  return out;
}

function encodeP256Pkcs8Der(secretKey: Uint8Array, uncompressedPubKey: Uint8Array): Uint8Array {
  if (secretKey.length !== 32) {
    throw new Error('Expected 32-byte P-256 private scalar.');
  }
  if (uncompressedPubKey.length !== 65 || uncompressedPubKey[0] !== 0x04) {
    throw new Error('Expected 65-byte uncompressed P-256 public key.');
  }
  const out = new Uint8Array(
    P256_PKCS8_PREFIX.length + secretKey.length + P256_PKCS8_PUB_PREFIX.length + uncompressedPubKey.length,
  );
  let offset = 0;
  out.set(P256_PKCS8_PREFIX, offset);
  offset += P256_PKCS8_PREFIX.length;
  out.set(secretKey, offset);
  offset += secretKey.length;
  out.set(P256_PKCS8_PUB_PREFIX, offset);
  offset += P256_PKCS8_PUB_PREFIX.length;
  out.set(uncompressedPubKey, offset);
  return out;
}

interface DerTlv {
  tag: number;
  valueStart: number;
  valueEnd: number;
  nextOffset: number;
}

function readDerTlv(bytes: Uint8Array, offset: number): DerTlv {
  if (offset + 2 > bytes.length) {
    throw new Error('Invalid DER structure: unexpected end of input.');
  }
  const tag = bytes[offset]!;
  const lenByte = bytes[offset + 1]!;
  let len = 0;
  let valueStart = offset + 2;
  if ((lenByte & 0x80) === 0) {
    len = lenByte;
  } else {
    const numOctets = lenByte & 0x7f;
    if (numOctets === 0 || numOctets > 4 || valueStart + numOctets > bytes.length) {
      throw new Error('Invalid DER length encoding.');
    }
    for (let i = 0; i < numOctets; i += 1) {
      len = (len << 8) | bytes[valueStart + i]!;
    }
    valueStart += numOctets;
  }
  const valueEnd = valueStart + len;
  if (valueEnd > bytes.length) {
    throw new Error('Invalid DER element: exceeds buffer length.');
  }
  return { tag, valueStart, valueEnd, nextOffset: valueEnd };
}

function bytesEqual(slice: Uint8Array, expected: readonly number[]): boolean {
  if (slice.length !== expected.length) return false;
  for (let i = 0; i < expected.length; i += 1) {
    if (slice[i] !== expected[i]) return false;
  }
  return true;
}

function extractP256PrivateScalarFromPkcs8(pkcs8Der: Uint8Array): Uint8Array {
  const outer = readDerTlv(pkcs8Der, 0);
  if (outer.tag !== 0x30) throw new Error('Invalid PKCS#8: expected SEQUENCE.');

  const version = readDerTlv(pkcs8Der, outer.valueStart);
  if (version.tag !== 0x02 || version.valueEnd - version.valueStart !== 1 || pkcs8Der[version.valueStart] !== 0) {
    throw new Error('Invalid PKCS#8: unsupported version.');
  }

  const algId = readDerTlv(pkcs8Der, version.nextOffset);
  if (algId.tag !== 0x30) throw new Error('Invalid PKCS#8: expected AlgorithmIdentifier SEQUENCE.');
  const oidAlg = readDerTlv(pkcs8Der, algId.valueStart);
  if (oidAlg.tag !== 0x06 || !bytesEqual(pkcs8Der.subarray(oidAlg.valueStart, oidAlg.valueEnd), OID_EC_PUBLIC_KEY)) {
    throw new Error('Invalid PKCS#8: expected id-ecPublicKey OID.');
  }
  const oidCurve = readDerTlv(pkcs8Der, oidAlg.nextOffset);
  if (oidCurve.tag !== 0x06 || !bytesEqual(pkcs8Der.subarray(oidCurve.valueStart, oidCurve.valueEnd), OID_PRIME256V1)) {
    throw new Error('Invalid PKCS#8: expected prime256v1 (P-256) curve OID.');
  }

  const privKeyOctet = readDerTlv(pkcs8Der, algId.nextOffset);
  if (privKeyOctet.tag !== 0x04) throw new Error('Invalid PKCS#8: expected privateKey OCTET STRING.');
  const ecInner = readDerTlv(pkcs8Der, privKeyOctet.valueStart);
  if (ecInner.tag !== 0x30) throw new Error('Invalid ECPrivateKey: expected SEQUENCE.');
  const ecVersion = readDerTlv(pkcs8Der, ecInner.valueStart);
  if (ecVersion.tag !== 0x02 || ecVersion.valueEnd - ecVersion.valueStart !== 1 || pkcs8Der[ecVersion.valueStart] !== 1) {
    throw new Error('Invalid ECPrivateKey: unsupported version.');
  }
  const scalarTlv = readDerTlv(pkcs8Der, ecVersion.nextOffset);
  if (scalarTlv.tag !== 0x04) throw new Error('Invalid ECPrivateKey: expected privateKey OCTET STRING.');

  const rawScalar = pkcs8Der.subarray(scalarTlv.valueStart, scalarTlv.valueEnd);
  if (rawScalar.length > 32) {
    throw new Error('Invalid P-256 private scalar length.');
  }
  const padded = new Uint8Array(32);
  padded.set(rawScalar, 32 - rawScalar.length);
  if (!p256.utils.isValidSecretKey(padded)) {
    throw new Error('Invalid P-256 private scalar value.');
  }
  return padded;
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
  if (!isClientCryptoAvailable()) {
    throw new Error('Browser CSPRNG (crypto.getRandomValues) is unavailable to generate ECDSA P-256 signing keys.');
  }

  let spkiBytes: Uint8Array;
  let pkcs8Bytes: Uint8Array;
  let privateKeyCrypto: WorkspaceSigningPrivateKey;

  if (isSubtleCryptoAvailable()) {
    const keyPair = await crypto.subtle.generateKey(
      { name: 'ECDSA', namedCurve: 'P-256' },
      true,
      ['sign', 'verify'],
    );
    const spkiBuf = await crypto.subtle.exportKey('spki', keyPair.publicKey);
    const pkcs8Buf = await crypto.subtle.exportKey('pkcs8', keyPair.privateKey);
    spkiBytes = new Uint8Array(spkiBuf);
    pkcs8Bytes = new Uint8Array(pkcs8Buf);
    privateKeyCrypto = keyPair.privateKey;
  } else {
    const secretKey = p256.utils.randomSecretKey();
    const publicKey = p256.getPublicKey(secretKey, false);
    spkiBytes = encodeP256SpkiDer(publicKey);
    pkcs8Bytes = encodeP256Pkcs8Der(secretKey, publicKey);
    privateKeyCrypto = { __kind: 'noble-p256', secretKey };
  }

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
    privateKeyCrypto,
  };
}

export async function unlockWorkspaceSigningKey(
  recoveryKey: string,
  stored: { publicKeyPem: string; fingerprint: string; encryptedPrivateKey: string },
): Promise<WorkspaceSigningKeyBundle> {
  const decrypted = await decryptSecretsFromCloud(recoveryKey, stored.encryptedPrivateKey);
  const pkcs8Bytes = unwrapPem(decrypted.secret);
  let privateKeyCrypto: WorkspaceSigningPrivateKey;

  if (isSubtleCryptoAvailable()) {
    privateKeyCrypto = await crypto.subtle.importKey(
      'pkcs8',
      pkcs8Bytes as BufferSource,
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['sign'],
    );
  } else {
    const secretKey = extractP256PrivateScalarFromPkcs8(pkcs8Bytes);
    privateKeyCrypto = { __kind: 'noble-p256', secretKey };
  }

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
 * Produces raw IEEE P1363 (r||s, 64 bytes) ECDSA signature encoded as base64url.
 * Both browser verification and Go agent `ecdsa.Verify(pub, hash, r, s)` verify IEEE P1363 cleanly.
 */
export async function signCanonicalPayload(
  privateKey: WorkspaceSigningPrivateKey,
  payload: unknown,
): Promise<string> {
  const canonical = canonicalJson(payload);
  const data = new TextEncoder().encode(canonical);

  if (isNobleP256Handle(privateKey)) {
    const sigBytes = p256.sign(data, privateKey.secretKey, { format: 'compact', prehash: true });
    return bytesToBase64Url(sigBytes);
  }

  const sigBuf = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    privateKey,
    data,
  );
  return bytesToBase64Url(new Uint8Array(sigBuf));
}

export async function signAgentJob(
  privateKey: WorkspaceSigningPrivateKey,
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
  privateKey: WorkspaceSigningPrivateKey,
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
