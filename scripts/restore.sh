#!/bin/sh
# PostgreSQL restore wrapper for ReconFlow backups created by scripts/backup.sh (POSIX sh)
# Usage:
#   DATABASE_URL=postgres://... sh scripts/restore.sh <path/to/reconflow-YYYYMMDDTHHMMSSZ.dump>
#   sh scripts/restore.sh <path/to/reconflow-YYYYMMDDTHHMMSSZ.dump>
set -eu

BACKUP_FILE="${1:-}"
if [ -z "$BACKUP_FILE" ] || [ ! -f "$BACKUP_FILE" ]; then
  printf 'Usage: sh scripts/restore.sh <path/to/reconflow-YYYYMMDDTHHMMSSZ.dump>\n' >&2
  exit 2
fi

printf 'Restoring PostgreSQL backup from %s...\n' "$BACKUP_FILE"

if [ -n "${DATABASE_URL:-}" ]; then
  if ! command -v pg_restore >/dev/null 2>&1; then
    printf 'Error: pg_restore is not installed on PATH. Install postgresql-client or run via Docker Compose.\n' >&2
    exit 1
  fi
  pg_restore --clean --if-exists --no-owner --no-acl --dbname="$DATABASE_URL" "$BACKUP_FILE"
else
  PG_USER="${POSTGRES_USER:-reconflow}"
  PG_DB="${POSTGRES_DB:-reconflow}"
  if ! command -v docker >/dev/null 2>&1; then
    printf 'Error: set DATABASE_URL (with pg_restore installed) or run from a host with docker compose.\n' >&2
    exit 1
  fi
  docker compose exec -T postgres pg_restore -U "$PG_USER" -d "$PG_DB" --clean --if-exists --no-owner --no-acl < "$BACKUP_FILE"
fi

printf 'PostgreSQL restore completed. Restart ReconFlow if it was stopped.\n'
