/**
 * PostgreSQL Connection Pool & Configuration Validator.
 *
 * - Validates DATABASE_URL (`postgres://` or `postgresql://`) at startup.
 * - Supports TLS / SSL options for managed PostgreSQL providers (`DATABASE_SSL`).
 * - Enforces pool limits, idle timeout, connection timeout, and statement_timeout.
 * - Exposes `pingPgPool()` for `/healthz` readiness checks and clean shutdown.
 */

import pg from 'pg';
import type { DatabaseHealthResult } from '../../../packages/core/providers';

export type PgSslMode = 'disable' | 'prefer' | 'require' | 'no-verify';

export interface PgPoolOptions {
  databaseUrl: string;
  sslMode?: PgSslMode;
  maxConnections?: number;
  idleTimeoutMs?: number;
  connectionTimeoutMs?: number;
  statementTimeoutMs?: number;
}

export function validateDatabaseUrl(rawUrl: string): URL {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new Error(
      '[ReconFlow] DATABASE_URL is required (expected postgres://user:pass@host:5432/reconflow).',
    );
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(
      '[ReconFlow] DATABASE_URL is not a valid URL. Expected postgres://user:pass@host:5432/dbname.',
    );
  }
  if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
    throw new Error(
      `[ReconFlow] Unsupported DATABASE_URL protocol "${parsed.protocol}". Use postgres:// or postgresql://.`,
    );
  }
  if (!parsed.hostname) {
    throw new Error('[ReconFlow] DATABASE_URL must include a database host.');
  }
  return parsed;
}

export function resolvePgSslConfig(
  databaseUrl: string,
  explicitMode?: PgSslMode,
): false | { rejectUnauthorized: boolean } | undefined {
  const parsed = validateDatabaseUrl(databaseUrl);
  const urlSslMode = parsed.searchParams.get('sslmode')?.trim().toLowerCase();
  const mode = (explicitMode ?? urlSslMode ?? 'prefer').toLowerCase();

  if (mode === 'disable' || mode === 'false' || mode === '0') {
    return false;
  }
  if (mode === 'no-verify' || mode === 'allow-self-signed') {
    return { rejectUnauthorized: false };
  }
  if (mode === 'require' || mode === 'verify-full' || mode === 'verify-ca' || mode === 'true') {
    return { rejectUnauthorized: true };
  }
  // 'prefer' — do not force SSL for local Docker/loopback hosts
  const host = parsed.hostname.toLowerCase();
  if (host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === 'postgres' || host === 'db') {
    return false;
  }
  return undefined;
}

export function createPgPool(options: PgPoolOptions): pg.Pool {
  validateDatabaseUrl(options.databaseUrl);
  const ssl = resolvePgSslConfig(options.databaseUrl, options.sslMode);
  const statementTimeoutMs = Math.max(1000, Math.min(120_000, options.statementTimeoutMs ?? 15_000));

  const pool = new pg.Pool({
    connectionString: options.databaseUrl,
    ssl,
    max: Math.max(2, Math.min(100, options.maxConnections ?? 20)),
    idleTimeoutMillis: options.idleTimeoutMs ?? 30_000,
    connectionTimeoutMillis: options.connectionTimeoutMs ?? 10_000,
    statement_timeout: statementTimeoutMs,
    application_name: 'reconflow',
  });

  pool.on('error', (err) => {
    console.error('[ReconFlow] Unexpected PostgreSQL idle pool client error:', err.message);
  });

  return pool;
}

export async function pingPgPool(pool: pg.Pool): Promise<DatabaseHealthResult> {
  const start = Date.now();
  try {
    await pool.query('SELECT 1 AS ok');
    return {
      ok: true,
      engine: 'postgresql',
      latencyMs: Date.now() - start,
    };
  } catch (err) {
    return {
      ok: false,
      engine: 'postgresql',
      latencyMs: Date.now() - start,
      error: err instanceof Error ? err.message : 'Database ping failed',
    };
  }
}

export async function closePgPool(pool: pg.Pool): Promise<void> {
  await pool.end();
}
