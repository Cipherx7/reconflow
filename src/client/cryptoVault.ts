/**
 * Browser-side zero-knowledge cryptography for ReconFlow anonymous workspaces.
 *
 * Security model:
 * - On first visit, the browser generates a 256-bit (32-byte) high-entropy recovery key
 *   (exceeds the 128-bit minimum).
 * - Two domain-separated derivatives are computed locally via WebCrypto:
 *     1. `authVerifier`: SHA-256("reconflow-auth-v1:" + recoveryKey) -> sent in Authorization header
 *        so the server can authenticate workspace requests by comparing against an scrypt hash.
 *        The raw recovery key NEVER leaves the browser.
 *     2. `vaultKey`: PBKDF2-SHA256(recoveryKey, salt, 210_000 iterations) -> AES-256-GCM key used
 *        to encrypt SSH private keys, passwords, passphrases, and provider API YAML in the browser
 *        before upload. The server stores ONLY ciphertext and can never decrypt secrets.
 */

import { gcm } from '@noble/ciphers/aes.js';
import { pbkdf2Async } from '@noble/hashes/pbkdf2.js';
import { sha256 } from '@noble/hashes/sha2.js';

export interface ClientSecretPayload {
  secret: string;
  passphrase?: string;
  providerConfigYaml?: string;
}

export interface ClientCiphertextEnvelope {
  v: 1;
  alg: 'AES-256-GCM';
  kdf: 'PBKDF2-SHA256';
  iter: number;
  salt: string; // base64url
  iv: string; // base64url
  ct: string; // base64url
}

export interface LocalWorkspaceSession {
  workspaceId: string;
  recoveryKey: string;
  bannerDismissed: boolean;
  createdAt: string;
}

const SESSION_STORAGE_KEY = 'reconflow.anon.session.v1';
const PBKDF2_ITERATIONS = 210_000;

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i] ?? 0);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlToBytes(b64u: string): Uint8Array {
  const padded = b64u.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((b64u.length + 3) % 4);
  const binary = atob(padded);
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

/**
 * Generate a 256-bit high-entropy recovery key (43 base64url chars, prefixed with rf_).
 */
export function generateRecoveryKey(): string {
  const random = new Uint8Array(32);
  crypto.getRandomValues(random);
  return `rf_${bytesToBase64Url(random)}`;
}

/**
 * Generate a random workspace identifier.
 */
export function generateWorkspaceId(): string {
  const random = new Uint8Array(12);
  crypto.getRandomValues(random);
  return `ws-${bytesToBase64Url(random).toLowerCase()}`;
}

export function isSubtleCryptoAvailable(): boolean {
  return typeof crypto !== 'undefined' && typeof crypto.subtle !== 'undefined';
}

/**
 * Returns true when client-side cryptography can run — either via native WebCrypto
 * (HTTPS / localhost) or via the WebCrypto-compatible @noble fallback using CSPRNG
 * `crypto.getRandomValues` (plain HTTP IP origins).
 */
export function isClientCryptoAvailable(): boolean {
  return (
    isSubtleCryptoAvailable() ||
    (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function')
  );
}

export function generateClientRandomId(prefix: string, byteLength = 6): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return `${prefix}-${bytesToHex(bytes)}`;
}

export async function sha256Bytes(data: Uint8Array): Promise<Uint8Array> {
  if (isSubtleCryptoAvailable()) {
    const digest = await crypto.subtle.digest('SHA-256', data as BufferSource);
    return new Uint8Array(digest);
  }
  return sha256(data);
}

/**
 * Domain-separated SHA-256 verifier sent to the server for workspace authentication.
 * Server stores only scrypt(authVerifier) and never sees the recovery key itself.
 * Works on both HTTPS and plain HTTP (LAN/IP) origins via @noble/hashes fallback.
 */
export async function deriveAuthVerifier(recoveryKey: string): Promise<string> {
  const data = new TextEncoder().encode(`reconflow-auth-v1:${recoveryKey}`);
  const digest = await sha256Bytes(data);
  return bytesToHex(digest);
}

function requireClientCsprng(): void {
  if (!isClientCryptoAvailable()) {
    throw new Error('Browser CSPRNG (crypto.getRandomValues) is unavailable in this environment.');
  }
}

async function deriveAesKeySubtle(
  recoveryKey: string,
  salt: Uint8Array,
  iterations: number,
): Promise<CryptoKey> {
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(`reconflow-vault-v1:${recoveryKey}`),
    { name: 'PBKDF2' },
    false,
    ['deriveKey'],
  );
  return crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: salt as BufferSource,
      iterations,
      hash: 'SHA-256',
    },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

async function deriveAesKeyBytesFallback(
  recoveryKey: string,
  salt: Uint8Array,
  iterations: number,
): Promise<Uint8Array> {
  const keyInput = new TextEncoder().encode(`reconflow-vault-v1:${recoveryKey}`);
  return pbkdf2Async(sha256, keyInput, salt, { c: iterations, dkLen: 32 });
}

/**
 * Encrypt SSH credentials and optional provider API YAML in the browser with PBKDF2-SHA256 + AES-256-GCM.
 * Uses native WebCrypto on HTTPS/localhost and a bit-for-bit compatible @noble fallback on plain HTTP IP origins.
 */
export async function encryptSecretsForCloud(
  recoveryKey: string,
  payload: ClientSecretPayload,
): Promise<string> {
  requireClientCsprng();
  const salt = new Uint8Array(16);
  const iv = new Uint8Array(12);
  crypto.getRandomValues(salt);
  crypto.getRandomValues(iv);

  const plaintext = new TextEncoder().encode(JSON.stringify(payload));
  let ciphertextBytes: Uint8Array;
  if (isSubtleCryptoAvailable()) {
    const aesKey = await deriveAesKeySubtle(recoveryKey, salt, PBKDF2_ITERATIONS);
    const encrypted = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: iv as BufferSource },
      aesKey,
      plaintext,
    );
    ciphertextBytes = new Uint8Array(encrypted);
  } else {
    const keyBytes = await deriveAesKeyBytesFallback(recoveryKey, salt, PBKDF2_ITERATIONS);
    ciphertextBytes = gcm(keyBytes, iv).encrypt(plaintext);
  }

  const envelope: ClientCiphertextEnvelope = {
    v: 1,
    alg: 'AES-256-GCM',
    kdf: 'PBKDF2-SHA256',
    iter: PBKDF2_ITERATIONS,
    salt: bytesToBase64Url(salt),
    iv: bytesToBase64Url(iv),
    ct: bytesToBase64Url(ciphertextBytes),
  };
  return JSON.stringify(envelope);
}

/**
 * Decrypt browser-encrypted server secrets using the local recovery key.
 * Uses native WebCrypto on HTTPS/localhost and a bit-for-bit compatible @noble fallback on plain HTTP IP origins.
 */
export async function decryptSecretsFromCloud(
  recoveryKey: string,
  ciphertextJson: string,
): Promise<ClientSecretPayload> {
  const envelope = JSON.parse(ciphertextJson) as ClientCiphertextEnvelope;
  if (envelope.v !== 1 || envelope.alg !== 'AES-256-GCM' || envelope.kdf !== 'PBKDF2-SHA256') {
    throw new Error('Unsupported client secret envelope format.');
  }
  const salt = base64UrlToBytes(envelope.salt);
  const iv = base64UrlToBytes(envelope.iv);
  const ct = base64UrlToBytes(envelope.ct);
  const iter = envelope.iter || PBKDF2_ITERATIONS;

  let plaintextBytes: Uint8Array;
  if (isSubtleCryptoAvailable()) {
    const aesKey = await deriveAesKeySubtle(recoveryKey, salt, iter);
    const decrypted = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: iv as BufferSource },
      aesKey,
      ct as BufferSource,
    );
    plaintextBytes = new Uint8Array(decrypted);
  } else {
    requireClientCsprng();
    const keyBytes = await deriveAesKeyBytesFallback(recoveryKey, salt, iter);
    plaintextBytes = gcm(keyBytes, iv).decrypt(ct);
  }
  return JSON.parse(new TextDecoder().decode(plaintextBytes)) as ClientSecretPayload;
}

/**
 * Compute a non-reversible credential fingerprint locally so the server never sees raw SSH keys.
 */
export async function computeClientFingerprint(secret: string): Promise<string> {
  const digest = await sha256Bytes(new TextEncoder().encode(secret));
  return `sha256:${bytesToHex(digest).slice(0, 16)}`;
}

/**
 * Build a shareable recovery URL using the URL fragment (#) so the recovery key
 * is never transmitted in HTTP request paths, server access logs, or Referer headers.
 */
export function buildRecoveryLink(workspaceId: string, recoveryKey: string, origin?: string): string {
  const base = origin ?? (typeof window !== 'undefined' ? window.location.origin : '');
  return `${base}/#recovery/${encodeURIComponent(workspaceId)}.${encodeURIComponent(recoveryKey)}`;
}

export function parseRecoveryHash(hash: string): { workspaceId: string; recoveryKey: string } | null {
  const trimmed = hash.trim();
  const match = /^#?recovery\/([a-zA-Z0-9_-]+)\.([a-zA-Z0-9_-]+)$/.exec(trimmed);
  if (!match || !match[1] || !match[2]) return null;
  return {
    workspaceId: decodeURIComponent(match[1]),
    recoveryKey: decodeURIComponent(match[2]),
  };
}

export function loadLocalWorkspaceSession(): LocalWorkspaceSession | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<LocalWorkspaceSession>;
    if (typeof parsed.workspaceId !== 'string' || typeof parsed.recoveryKey !== 'string') return null;
    return {
      workspaceId: parsed.workspaceId,
      recoveryKey: parsed.recoveryKey,
      bannerDismissed: Boolean(parsed.bannerDismissed),
      createdAt: typeof parsed.createdAt === 'string' ? parsed.createdAt : new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

export function saveLocalWorkspaceSession(session: LocalWorkspaceSession): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(session));
  } catch {
    // Ignore storage quota errors
  }
}

export function clearLocalWorkspaceSession(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(SESSION_STORAGE_KEY);
  } catch {
    // Ignore
  }
}
