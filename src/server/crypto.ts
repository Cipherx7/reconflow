import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

let cachedMasterKey: Buffer | null = null;
let cachedMasterKeySource: 'env' | 'file' | 'ephemeral' = 'ephemeral';

function resolveMasterKeyDir(): string {
  const dbPath = process.env.RECONFLOW_DB_PATH?.trim();
  if (dbPath && dbPath !== ':memory:') {
    return path.dirname(path.resolve(dbPath));
  }
  const dataDir = process.env.RECONFLOW_DATA_DIR?.trim();
  if (dataDir) {
    return path.resolve(dataDir);
  }
  return path.resolve(process.cwd(), 'data');
}

/**
 * Reports where the active master key came from without exposing key material.
 */
export function getMasterKeySource(): 'env' | 'file' | 'ephemeral' {
  if (process.env.RECONFLOW_MASTER_KEY?.trim()) {
    return 'env';
  }
  if (cachedMasterKey) {
    return cachedMasterKeySource;
  }
  const primaryKeyPath = path.join(resolveMasterKeyDir(), '.master.key');
  if (fs.existsSync(primaryKeyPath)) {
    return 'file';
  }
  return process.env.RECONFLOW_DB_PATH?.trim() === ':memory:' ? 'ephemeral' : 'file';
}

/**
 * Loads the 32-byte master Key Encryption Key (KEK) from RECONFLOW_MASTER_KEY.
 * When unset (zero-config local / Docker self-hosted mode), generates a CSPRNG 32-byte key
 * once and stores it in `<dataDir>/.master.key` with 0600 permissions so encrypted
 * credentials remain decryptable across container/server restarts.
 */
function getMasterKey(): Buffer {
  if (cachedMasterKey) return cachedMasterKey;
  const raw = process.env.RECONFLOW_MASTER_KEY?.trim();
  if (raw) {
    cachedMasterKeySource = 'env';
    if (/^[0-9a-fA-F]{64}$/.test(raw)) {
      cachedMasterKey = Buffer.from(raw, 'hex');
      return cachedMasterKey;
    }
    // Derive 32 bytes deterministically via SHA-256 if non-hex passphrase supplied
    cachedMasterKey = crypto.createHash('sha256').update(raw, 'utf8').digest();
    return cachedMasterKey;
  }

  const selfHosted = process.env.RECONFLOW_SELF_HOSTED?.trim().toLowerCase() === 'true';
  const primaryKeyPath = path.join(resolveMasterKeyDir(), '.master.key');
  const candidateKeyPaths = selfHosted
    ? [primaryKeyPath]
    : [primaryKeyPath, path.join(os.tmpdir(), 'reconflow', '.master.key')];

  for (const keyFilePath of candidateKeyPaths) {
    try {
      fs.mkdirSync(path.dirname(keyFilePath), { recursive: true, mode: 0o700 });
      if (fs.existsSync(keyFilePath)) {
        const hex = fs.readFileSync(keyFilePath, 'utf8').trim();
        if (/^[0-9a-fA-F]{64}$/.test(hex)) {
          cachedMasterKey = Buffer.from(hex, 'hex');
          cachedMasterKeySource = 'file';
          return cachedMasterKey;
        }
      }
      const generated = crypto.randomBytes(32);
      fs.writeFileSync(keyFilePath, generated.toString('hex') + '\n', { mode: 0o600 });
      cachedMasterKey = generated;
      cachedMasterKeySource = 'file';
      return cachedMasterKey;
    } catch {
      // Try next writable location (none in strict self-hosted mode)
    }
  }

  if (selfHosted && process.env.RECONFLOW_DB_PATH?.trim() !== ':memory:') {
    throw new Error(
      `[ReconFlow] Self-hosted mode requires a writable data directory for ${primaryKeyPath} (or set RECONFLOW_MASTER_KEY in environment).`,
    );
  }

  cachedMasterKey = crypto.randomBytes(32);
  cachedMasterKeySource = 'ephemeral';
  return cachedMasterKey;
}

export interface EncryptedEnvelope {
  v: 1;
  alg: 'aes-256-gcm';
  wrappedDek: string; // base64
  dekIv: string; // base64
  dekTag: string; // base64
  ciphertext: string; // base64
  dataIv: string; // base64
  dataTag: string; // base64
}

/**
 * Envelope encryption (AES-256-GCM):
 * 1. Generate a fresh 256-bit Data Encryption Key (DEK) per credential.
 * 2. Encrypt plaintext with DEK + random 96-bit IV.
 * 3. Wrap DEK with Master KEK + random 96-bit IV.
 */
export function encryptSecretEnvelope(plaintext: string): string {
  const kek = getMasterKey();
  const dek = crypto.randomBytes(32);

  const dataIv = crypto.randomBytes(12);
  const dataCipher = crypto.createCipheriv('aes-256-gcm', dek, dataIv);
  const ciphertext = Buffer.concat([dataCipher.update(plaintext, 'utf8'), dataCipher.final()]);
  const dataTag = dataCipher.getAuthTag();

  const dekIv = crypto.randomBytes(12);
  const dekCipher = crypto.createCipheriv('aes-256-gcm', kek, dekIv);
  const wrappedDek = Buffer.concat([dekCipher.update(dek), dekCipher.final()]);
  const dekTag = dekCipher.getAuthTag();

  const envelope: EncryptedEnvelope = {
    v: 1,
    alg: 'aes-256-gcm',
    wrappedDek: wrappedDek.toString('base64'),
    dekIv: dekIv.toString('base64'),
    dekTag: dekTag.toString('base64'),
    ciphertext: ciphertext.toString('base64'),
    dataIv: dataIv.toString('base64'),
    dataTag: dataTag.toString('base64'),
  };
  return JSON.stringify(envelope);
}

export function decryptSecretEnvelope(serialized: string): string {
  const kek = getMasterKey();
  const env = JSON.parse(serialized) as EncryptedEnvelope;
  if (env.v !== 1 || env.alg !== 'aes-256-gcm') {
    throw new Error('Unsupported encrypted credential envelope format');
  }

  const dekDecipher = crypto.createDecipheriv('aes-256-gcm', kek, Buffer.from(env.dekIv, 'base64'));
  dekDecipher.setAuthTag(Buffer.from(env.dekTag, 'base64'));
  const dek = Buffer.concat([
    dekDecipher.update(Buffer.from(env.wrappedDek, 'base64')),
    dekDecipher.final(),
  ]);

  const dataDecipher = crypto.createDecipheriv('aes-256-gcm', dek, Buffer.from(env.dataIv, 'base64'));
  dataDecipher.setAuthTag(Buffer.from(env.dataTag, 'base64'));
  const plaintext = Buffer.concat([
    dataDecipher.update(Buffer.from(env.ciphertext, 'base64')),
    dataDecipher.final(),
  ]);
  return plaintext.toString('utf8');
}

export function computeCredentialFingerprint(secret: string): string {
  const digest = crypto.createHash('sha256').update(secret, 'utf8').digest('hex');
  return `SHA256:${digest.slice(0, 8)}…${digest.slice(-6)}`;
}

/**
 * Validates outbound webhook URLs against SSRF:
 * - Strictly requires https://
 * - Blocks localhost, loopback, private RFC1918, link-local metadata (169.254.x.x), and IPv6 ULA/loopback.
 */
export function validateSafeWebhookUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('Webhook URL is not a valid URL');
  }
  if (parsed.protocol !== 'https:') {
    throw new Error('Webhook URL must use HTTPS');
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new Error('Webhook URL cannot target localhost or internal hostnames');
  }
  if (net.isIP(host)) {
    if (
      host.startsWith('127.') ||
      host.startsWith('10.') ||
      host.startsWith('169.254.') ||
      host.startsWith('192.168.') ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
      host === '0.0.0.0' ||
      host === '::1' ||
      host.startsWith('fc') ||
      host.startsWith('fd') ||
      host.startsWith('fe80')
    ) {
      throw new Error('Webhook URL cannot target private, loopback, or link-local IP ranges');
    }
  }
  return parsed;
}
