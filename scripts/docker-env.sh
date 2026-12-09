#!/bin/sh
# ReconFlow — Automatic Docker .env generator
#
# Creates a secure, ready-to-run `.env` file (mode 0600) for `docker compose up -d`:
#   - Auto-fills every non-secret setting with safe defaults
#   - Cryptographically generates POSTGRES_PASSWORD (48 hex chars) and RECONFLOW_MASTER_KEY (64 hex chars)
#   - Never overwrites an existing `.env` unless `--force` is passed (and backs up the old file first)
#
# Usage:
#   sh scripts/docker-env.sh
#   sh scripts/docker-env.sh --password
#   sh scripts/docker-env.sh --domain recon.example.com --password
#   sh scripts/docker-env.sh --domain recon.example.com --public --password
#   sh scripts/docker-env.sh --port 9000

set -eu

OUT_FILE=".env"
HOST_PORT="8080"
DOMAIN=""
ENABLE_PASSWORD="false"
PUBLIC_MODE="false"
TZ_VAL="UTC"
FORCE="false"
ROTATE_SECRETS="false"

usage() {
  cat <<'EOF'
Usage: sh scripts/docker-env.sh [options]

Options:
  --password           Enable AUTH_MODE=password and auto-generate a strong ADMIN_PASSWORD
  --domain <hostname>  Configure HTTPS domain (sets RECONFLOW_DOMAIN, APP_URL=https://..., ALLOWED_ORIGINS)
  --public             Set PUBLIC_MODE=true (multi-user mode; requires --domain for HTTPS)
  --port <port>        Local host port mapped to container 3000 (default: 8080)
  --tz <timezone>      Container timezone (default: UTC, e.g. America/New_York, Asia/Kolkata)
  --output <path>      Output file path (default: .env)
  --force              Overwrite existing output file (saves a .bak copy and preserves POSTGRES_PASSWORD & RECONFLOW_MASTER_KEY by default)
  --rotate-secrets     With --force, rotate POSTGRES_PASSWORD and RECONFLOW_MASTER_KEY instead of preserving existing values
  -h, --help           Show this help message
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --password)
      ENABLE_PASSWORD="true"
      shift
      ;;
    --domain)
      [ "$#" -ge 2 ] || { echo "Error: --domain requires a value" >&2; exit 2; }
      DOMAIN="$2"
      shift 2
      ;;
    --public)
      PUBLIC_MODE="true"
      shift
      ;;
    --port)
      [ "$#" -ge 2 ] || { echo "Error: --port requires a value" >&2; exit 2; }
      HOST_PORT="$2"
      shift 2
      ;;
    --tz)
      [ "$#" -ge 2 ] || { echo "Error: --tz requires a value" >&2; exit 2; }
      TZ_VAL="$2"
      shift 2
      ;;
    --output)
      [ "$#" -ge 2 ] || { echo "Error: --output requires a value" >&2; exit 2; }
      OUT_FILE="$2"
      shift 2
      ;;
    --force)
      FORCE="true"
      shift
      ;;
    --rotate-secrets)
      ROTATE_SECRETS="true"
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

case "$HOST_PORT" in
  ''|*[!0-9]*)
    echo "Error: --port must be a numeric TCP port (1-65535), got: $HOST_PORT" >&2
    exit 2
    ;;
esac

if [ "$PUBLIC_MODE" = "true" ] && [ -z "$DOMAIN" ]; then
  echo "Error: --public requires --domain <hostname> so APP_URL uses https:// in production." >&2
  exit 2
fi

rand_hex() {
  bytes="$1"
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex "$bytes"
  elif command -v node >/dev/null 2>&1; then
    node -e "process.stdout.write(require('node:crypto').randomBytes(${bytes}).toString('hex'))"
  elif [ -r /dev/urandom ]; then
    od -An -N "$bytes" -tx1 /dev/urandom | tr -d ' \n'
  else
    echo "Error: unable to generate cryptographic random bytes (need openssl, node, or /dev/urandom)." >&2
    exit 1
  fi
}

extract_env_value() {
  file="$1"
  key="$2"
  awk -F= -v k="$key" '$1 == k { sub(/^[^=]*=/, ""); print; exit }' "$file" 2>/dev/null || true
}

if [ -f "$OUT_FILE" ] && [ "$FORCE" != "true" ]; then
  echo "[docker-env] ${OUT_FILE} already exists. Refusing to overwrite (pass --force to regenerate)." >&2
  exit 1
fi

EXISTING_PG_PASS=""
EXISTING_MASTER_KEY=""
HAD_EXISTING_ENV="false"

if [ -f "$OUT_FILE" ] && [ "$FORCE" = "true" ]; then
  HAD_EXISTING_ENV="true"
  EXISTING_PG_PASS="$(extract_env_value "$OUT_FILE" "POSTGRES_PASSWORD")"
  EXISTING_MASTER_KEY="$(extract_env_value "$OUT_FILE" "RECONFLOW_MASTER_KEY")"
  BACKUP="${OUT_FILE}.bak.$(date -u +%Y%m%dT%H%M%SZ)"
  cp "$OUT_FILE" "$BACKUP"
  chmod 600 "$BACKUP" 2>/dev/null || true
  echo "[docker-env] Backed up existing ${OUT_FILE} to ${BACKUP}"
fi

PG_PASS_ROTATED="false"
MASTER_KEY_ROTATED="false"
PG_PASS_STATUS="auto-generated"
MASTER_KEY_STATUS="auto-generated (64 hex chars)"

if [ "$HAD_EXISTING_ENV" = "true" ] && [ "$ROTATE_SECRETS" != "true" ] && [ -n "$EXISTING_PG_PASS" ]; then
  POSTGRES_PASSWORD="$EXISTING_PG_PASS"
  PG_PASS_STATUS="preserved from previous ${OUT_FILE}"
else
  POSTGRES_PASSWORD="$(rand_hex 24)"
  if [ "$HAD_EXISTING_ENV" = "true" ] && [ "$ROTATE_SECRETS" = "true" ] && [ -n "$EXISTING_PG_PASS" ]; then
    PG_PASS_ROTATED="true"
    PG_PASS_STATUS="ROTATED (new password generated)"
  fi
fi

if [ "$HAD_EXISTING_ENV" = "true" ] && [ "$ROTATE_SECRETS" != "true" ] && [ -n "$EXISTING_MASTER_KEY" ]; then
  RECONFLOW_MASTER_KEY="$EXISTING_MASTER_KEY"
  MASTER_KEY_STATUS="preserved from previous ${OUT_FILE}"
else
  RECONFLOW_MASTER_KEY="$(rand_hex 32)"
  if [ "$HAD_EXISTING_ENV" = "true" ] && [ "$ROTATE_SECRETS" = "true" ] && [ -n "$EXISTING_MASTER_KEY" ]; then
    MASTER_KEY_ROTATED="true"
    MASTER_KEY_STATUS="ROTATED (new 64 hex chars generated)"
  fi
fi

AUTH_MODE="none"
ADMIN_PASSWORD=""
if [ "$ENABLE_PASSWORD" = "true" ]; then
  AUTH_MODE="password"
  ADMIN_PASSWORD="$(rand_hex 18)"
fi

if [ -n "$DOMAIN" ]; then
  APP_URL="https://${DOMAIN}"
  ALLOWED_ORIGINS="https://${DOMAIN}"
  COMPOSE_PROFILES="proxy"
else
  APP_URL="http://127.0.0.1:${HOST_PORT}"
  ALLOWED_ORIGINS=""
  COMPOSE_PROFILES=""
fi

umask 077
cat > "$OUT_FILE" <<EOF
# ==============================================================================
# ReconFlow — Docker Environment (auto-generated by scripts/docker-env.sh)
# Keep this file private (mode 0600, gitignored). Never commit to version control.
# ==============================================================================

# --- Docker Compose active profiles ---
COMPOSE_PROFILES=${COMPOSE_PROFILES}

# --- PostgreSQL (bundled postgres:16.8-alpine container) ---
POSTGRES_DB=reconflow
POSTGRES_USER=reconflow
POSTGRES_PASSWORD=${POSTGRES_PASSWORD}

# --- Database connection & pool ---
# Leave DATABASE_URL empty to automatically use the bundled postgres service above.
DATABASE_URL=
REQUIRE_POSTGRES=true
DATABASE_SSL=disable
DATABASE_POOL_MAX=20
DATABASE_STATEMENT_TIMEOUT_MS=15000

# --- Host, URL & HTTPS reverse proxy ---
HOST_PORT=${HOST_PORT}
APP_URL=${APP_URL}
APP_NAME=ReconFlow
TZ=${TZ_VAL}
RECONFLOW_DOMAIN=${DOMAIN}
NGINX_UI_HTTP_PORT=80
NGINX_UI_HTTPS_PORT=443
ALLOWED_ORIGINS=${ALLOWED_ORIGINS}

# --- Access & Authentication ---
PUBLIC_MODE=${PUBLIC_MODE}
AUTH_MODE=${AUTH_MODE}
ADMIN_PASSWORD=${ADMIN_PASSWORD}
ADMIN_PASSWORD_HASH=

# --- Encryption at rest (AES-256-GCM, 64-char hex) ---
RECONFLOW_MASTER_KEY=${RECONFLOW_MASTER_KEY}

# --- Execution transport & BYOS Agent ---
RECONFLOW_TRANSPORT=agent
ALLOW_BACKEND_SSH=false
SSH_ALLOW_PRIVATE_RANGES=false
ENABLE_DIRECT_TRANSPORT=false
RELAY_PUBLIC_URL=
AGENT_RELEASE_REPO=reconflow/reconflow
# Empty = serve bundled reconflow-agent binaries directly from this server (/downloads/agent)
AGENT_RELEASE_BASE_URL=
AGENT_LATEST_VERSION=0.1.0
EOF

chmod 600 "$OUT_FILE" 2>/dev/null || true

echo "[docker-env] Generated ${OUT_FILE} (mode 0600)."
echo "  APP_URL:          ${APP_URL}"
echo "  AUTH_MODE:        ${AUTH_MODE}"
echo "  PUBLIC_MODE:      ${PUBLIC_MODE}"
echo "  POSTGRES_USER:    reconflow (${PG_PASS_STATUS})"
echo "  MASTER_KEY:       ${MASTER_KEY_STATUS}"
if [ -n "$ADMIN_PASSWORD" ]; then
  echo "  ADMIN_PASSWORD:   ${ADMIN_PASSWORD}  <-- save this now"
fi
if [ "$PG_PASS_ROTATED" = "true" ] || [ "$MASTER_KEY_ROTATED" = "true" ]; then
  echo ""
  echo "WARNING: Secrets were rotated (--rotate-secrets)."
  if [ "$PG_PASS_ROTATED" = "true" ]; then
    echo "  If the 'reconflow-pgdata' Docker volume was already initialized, PostgreSQL will reject"
    echo "  the new password (error 28P01) until you either:"
    echo "    1) Sync the existing DB user password (keeps existing data):"
    printf '       set -a && . "%s" && set +a && ' "$OUT_FILE"
    printf '%s\n' 'printf '\''%s\n'\'' "ALTER USER :\"pguser\" WITH PASSWORD :'\''pw'\'';" | docker compose exec -T -e "SYNC_PG_PASS=${POSTGRES_PASSWORD}" postgres sh -c '\''PG_USER="${POSTGRES_USER:-reconflow}"; PG_DB="${POSTGRES_DB:-reconflow}"; exec psql -X -v ON_ERROR_STOP=1 -U "$PG_USER" -d "$PG_DB" -v pguser="$PG_USER" -v pw="$SYNC_PG_PASS" -f -'\'' && docker compose restart reconflow'
    echo "    2) Or reset for a fresh install (DELETES existing database volume):"
    echo "       docker compose down -v && docker compose up -d"
  fi
  if [ "$MASTER_KEY_ROTATED" = "true" ]; then
    echo "  Rotating RECONFLOW_MASTER_KEY also makes previously server-encrypted credentials undecryptable."
  fi
fi
echo ""
if [ -n "$DOMAIN" ]; then
  echo "Next step: docker compose up -d"
else
  echo "Next step: docker compose up -d"
fi
