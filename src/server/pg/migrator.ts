/**
 * Plain-SQL PostgreSQL Migration Runner.
 *
 * Uses a PostgreSQL session advisory lock (`pg_advisory_lock`) so multiple
 * replicas starting simultaneously serialize cleanly and never double-apply
 * a migration. Each migration executes inside its own ACID transaction.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type pg from 'pg';

const MIGRATION_LOCK_KEY = 88421019;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_MIGRATIONS_DIR = path.join(__dirname, 'migrations');

export interface MigrationRunResult {
  applied: string[];
  skipped: string[];
}

export interface RunMigrationsOptions {
  migrationsDir?: string;
  /** Used only by in-memory pg-mem test engine where pg_advisory_lock / RLS DDL are unavailable. */
  inMemoryTestMode?: boolean;
}

export async function runPgMigrations(
  pool: pg.Pool,
  options: RunMigrationsOptions = {},
): Promise<MigrationRunResult> {
  const migrationsDir = options.migrationsDir ?? DEFAULT_MIGRATIONS_DIR;
  const files = fs
    .readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .sort((a, b) => a.localeCompare(b));

  const client = await pool.connect();
  const applied: string[] = [];
  const skipped: string[] = [];

  try {
    if (!options.inMemoryTestMode) {
      await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_KEY]);
    }

    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);

    const existingRows = await client.query<{ version: string }>('SELECT version FROM schema_migrations');
    const alreadyApplied = new Set(existingRows.rows.map((r) => r.version));

    for (const file of files) {
      if (alreadyApplied.has(file)) {
        skipped.push(file);
        continue;
      }
      // pg-mem does not implement PL/pgSQL DO blocks or ROW LEVEL SECURITY syntax;
      // real PostgreSQL always runs every migration including 0002_row_level_security.sql.
      if (options.inMemoryTestMode && file.includes('row_level_security')) {
        skipped.push(file);
        continue;
      }

      const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (version) VALUES ($1)', [file]);
        await client.query('COMMIT');
        applied.push(file);
      } catch (err) {
        await client.query('ROLLBACK');
        throw new Error(
          `[ReconFlow] PostgreSQL migration "${file}" failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    return { applied, skipped };
  } finally {
    if (!options.inMemoryTestMode) {
      try {
        await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK_KEY]);
      } catch {
        // ignore unlock error if connection dropped
      }
    }
    client.release();
  }
}
