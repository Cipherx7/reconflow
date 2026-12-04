#!/usr/bin/env tsx
/**
 * Standalone CLI to apply pending PostgreSQL SQL migrations under an advisory lock.
 * Usage: DATABASE_URL=postgres://... npm run db:migrate
 */

import 'dotenv/config';
import { closePgPool, createPgPool, type PgSslMode } from './pool';
import { runPgMigrations } from './migrator';

async function main() {
  const databaseUrl = (process.env.DATABASE_URL ?? '').trim();
  const sslMode = (process.env.DATABASE_SSL?.trim() as PgSslMode | undefined) ?? 'prefer';
  const pool = createPgPool({ databaseUrl, sslMode });
  try {
    const res = await runPgMigrations(pool);
    console.log(
      `[ReconFlow db:migrate] Complete — applied: ${res.applied.length} (${res.applied.join(', ') || 'none'}), skipped: ${res.skipped.length}`,
    );
  } finally {
    await closePgPool(pool);
  }
}

main().catch((err) => {
  console.error('[ReconFlow db:migrate] FAILED:', err instanceof Error ? err.message : err);
  process.exit(1);
});
