/**
 * ReconFlow PostgreSQL Provider (`packages/provider-postgres`).
 *
 * Primary persistence and multi-instance real-time implementation backed by
 * PostgreSQL (`pg.Pool`, plain-SQL advisory-locked migrations, Row Level Security,
 * and `LISTEN`/`NOTIFY`).
 */

export {
  createPgPool,
  closePgPool,
  pingPgPool,
  resolvePgSslConfig,
  validateDatabaseUrl,
  type PgPoolOptions,
  type PgSslMode,
} from '../../src/server/pg/pool';
export {
  runPgMigrations,
  type MigrationRunResult,
  type RunMigrationsOptions,
} from '../../src/server/pg/migrator';
export {
  createPostgresProvider,
  ScopedWorkspaceContext,
  type PostgresProviderOptions,
} from '../../src/server/pg/repository';
export {
  PostgresRealtimeHub,
  InMemoryNotifyBus,
  type NotifyTransport,
  type PostgresRealtimeOptions,
} from '../../src/server/pg/realtime';
