/**
 * Browser-side zero-knowledge encrypted storage for workspace provider API keys
 * (PDCP/Chaos, Shodan, VirusTotal, SecurityTrails, Censys, URLScan).
 *
 * Security guarantees (Part B5):
 * - Raw API keys are NEVER stored in plaintext in localStorage, workflow JSON, or DB.
 * - Keys are encrypted in the browser with PBKDF2-SHA256 + AES-256-GCM derived from
 *   the workspace recoveryKey via cryptoVault.
 * - Metadata stored alongside the ciphertext contains ONLY key IDs, masked hints
 *   (first 3 + "..." + last 2 chars), and timestamps.
 * - Raw keys are decrypted ephemerally in memory only when launching a run.
 */

import { decryptSecretsFromCloud, encryptSecretsForCloud } from './cryptoVault';

export interface StoredApiKeyMeta {
  id: string;
  masked: string;
  updatedAt: string;
}

interface EncryptedApiKeysBlob {
  v: 1;
  ciphertext: string;
  meta: StoredApiKeyMeta[];
}

function storageKey(workspaceId: string): string {
  return `reconflow.apikeys.v1:${workspaceId}`;
}

export function maskApiKeyPreview(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length <= 6) return '••••••';
  return `${trimmed.slice(0, 3)}••••${trimmed.slice(-2)}`;
}

export function loadApiKeyMeta(workspaceId: string | null): StoredApiKeyMeta[] {
  if (!workspaceId || typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(storageKey(workspaceId));
    if (!raw) return [];
    const parsed = JSON.parse(raw) as Partial<EncryptedApiKeysBlob>;
    return Array.isArray(parsed.meta) ? parsed.meta : [];
  } catch {
    return [];
  }
}

export async function decryptWorkspaceApiKeys(
  workspaceId: string | null,
  recoveryKey: string | null,
): Promise<Record<string, string>> {
  if (!workspaceId || !recoveryKey || typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(storageKey(workspaceId));
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Partial<EncryptedApiKeysBlob>;
    if (!parsed.ciphertext) return {};
    const plain = await decryptSecretsFromCloud(recoveryKey, parsed.ciphertext);
    const decoded = JSON.parse(plain.secret || '{}') as Record<string, unknown>;
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(decoded)) {
      if (typeof v === 'string' && v.trim()) out[k] = v.trim();
    }
    return out;
  } catch {
    return {};
  }
}

export async function saveWorkspaceApiKey(
  workspaceId: string,
  recoveryKey: string,
  keyId: string,
  rawValue: string,
): Promise<StoredApiKeyMeta[]> {
  const trimmed = rawValue.trim();
  const current = await decryptWorkspaceApiKeys(workspaceId, recoveryKey);
  if (trimmed) {
    current[keyId] = trimmed;
  } else {
    delete current[keyId];
  }
  const ciphertext = await encryptSecretsForCloud(recoveryKey, {
    secret: JSON.stringify(current),
  });
  const now = new Date().toISOString();
  const existingMeta = loadApiKeyMeta(workspaceId).filter((m) => m.id !== keyId);
  const nextMeta: StoredApiKeyMeta[] = trimmed
    ? [...existingMeta, { id: keyId, masked: maskApiKeyPreview(trimmed), updatedAt: now }]
    : existingMeta;
  const blob: EncryptedApiKeysBlob = { v: 1, ciphertext, meta: nextMeta };
  window.localStorage.setItem(storageKey(workspaceId), JSON.stringify(blob));
  return nextMeta;
}

export async function deleteWorkspaceApiKey(
  workspaceId: string,
  recoveryKey: string,
  keyId: string,
): Promise<StoredApiKeyMeta[]> {
  return saveWorkspaceApiKey(workspaceId, recoveryKey, keyId, '');
}

export async function reencryptWorkspaceApiKeys(
  workspaceId: string,
  oldRecoveryKey: string,
  newRecoveryKey: string,
): Promise<void> {
  if (typeof window === 'undefined') return;
  const raw = window.localStorage.getItem(storageKey(workspaceId));
  if (!raw) return;
  const current = await decryptWorkspaceApiKeys(workspaceId, oldRecoveryKey);
  const meta = loadApiKeyMeta(workspaceId);
  const ciphertext = await encryptSecretsForCloud(newRecoveryKey, {
    secret: JSON.stringify(current),
  });
  const blob: EncryptedApiKeysBlob = { v: 1, ciphertext, meta };
  window.localStorage.setItem(storageKey(workspaceId), JSON.stringify(blob));
}
