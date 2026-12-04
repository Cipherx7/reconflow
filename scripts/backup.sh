#!/bin/sh
# PostgreSQL backup wrapper for ReconFlow (POSIX sh)
# Supports either direct DATABASE_URL (using local pg_dump) or Docker Compose postgres service.
# Usage:
#   DATABASE_URL=postgres://... sh scripts/backup.sh [output_dir]
#   sh scripts/backup.sh [output_dir]   # falls back to `docker compose exec -T postgres pg_dump`
set -eu

OUT_DIR="${1:-./backups}"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
mkdir -p "$OUT_DIR"
TARGET="${OUT_DIR}/reconflow-${STAMP}.dump"

if [ -n "${DATABASE_URL:-}" ]; then
  if ! command -v pg_dump >/dev/null 2>&1; then
    printf 'Error: pg_dump is not installed on PATH. Install postgresql-client or run via Docker Compose.\n' >&2
    exit 1
  fi
  pg_dump --format=custom --no-owner --no-acl --file="$TARGET" "$DATABASE_URL"
else
  PG_USER="${POSTGRES_USER:-reconflow}"
  PG_DB="${POSTGRES_DB:-reconflow}"
  if ! command -v docker >/dev/null 2>&1; then
    printf 'Error: set DATABASE_URL (with pg_dump installed) or run from a host with docker compose.\n' >&2
    exit 1
  fi
  docker compose exec -T postgres pg_dump -U "$PG_USER" -d "$PG_DB" --format=custom --no-owner --no-acl > "$TARGET"
fi

chmod 600 "$TARGET" 2>/dev/null || true
printf 'PostgreSQL backup created: %s\n' "$TARGET"
