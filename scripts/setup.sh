#!/bin/sh
# ReconFlow — Interactive Production Setup Wizard
#
# Asks simple questions to generate a secure `.env` (mode 0600) with zero hardcoded
# domains, ports, or secrets, sets COMPOSE_PROFILES automatically, and optionally
# starts the Docker Compose stack using that exact `.env`.
#
# Usage:
#   sh scripts/setup.sh
#   sh scripts/setup.sh --no-start
#   sh scripts/setup.sh --output .env.prod --no-start

set -eu

OUT_FILE=".env"
NO_START="false"

usage() {
  cat <<'EOF'
ReconFlow — Interactive Production Setup Wizard

Usage:
  sh scripts/setup.sh [options]

Options:
  --output <path>   Path to write env file (default: .env)
  --no-start        Generate .env only without prompting to launch Docker Compose
  -h, --help        Show this help message
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --output)
      [ "$#" -ge 2 ] || { echo "Error: --output requires a file path" >&2; exit 2; }
      OUT_FILE="$2"
      shift 2
      ;;
    --no-start)
      NO_START="true"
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

rand_hex() {
  bytes="$1"
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex "$bytes"
  elif command -v node >/dev/null 2>&1; then
    node -e "process.stdout.write(require('node:crypto').randomBytes(${bytes}).toString('hex'))"
  elif [ -r /dev/urandom ]; then
    od -An -N "$bytes" -tx1 /dev/urandom | tr -d ' \n'
  else
    echo "Error: cannot generate cryptographic random bytes (need openssl, node, or /dev/urandom)." >&2
    exit 1
  fi
}

read_line() {
  prompt="$1"
  printf '%s' "$prompt" >&2
  if ! IFS= read -r REPLY; then
    REPLY=""
  fi
  # Strip trailing CR (Windows line endings)
  REPLY="$(printf '%s' "$REPLY" | tr -d '\r')"
}

read_secret() {
  prompt="$1"
  printf '%s' "$prompt" >&2
  if [ -t 0 ] && command -v stty >/dev/null 2>&1; then
    stty -echo 2>/dev/null || true
    if ! IFS= read -r REPLY; then
      REPLY=""
    fi
    stty echo 2>/dev/null || true
    printf '\n' >&2
  else
    if ! IFS= read -r REPLY; then
      REPLY=""
    fi
  fi
  REPLY="$(printf '%s' "$REPLY" | tr -d '\r')"
}

ask_yes_no() {
  question="$1"
  default="$2" # y or n
  if [ "$default" = "y" ]; then
    hint="[Y/n]"
  else
    hint="[y/N]"
  fi
  while :; do
    read_line "${question} ${hint}: "
    ans="$(printf '%s' "$REPLY" | tr '[:upper:]' '[:lower:]')"
    if [ -z "$ans" ]; then
      ans="$default"
    fi
    case "$ans" in
      y|yes) return 0 ;;
      n|no)  return 1 ;;
      *) echo "Please enter y or n." >&2 ;;
    esac
  done
}

is_valid_port() {
  p="$1"
  case "$p" in
    ''|*[!0-9]*) return 1 ;;
  esac
  [ "$p" -ge 1 ] && [ "$p" -le 65535 ]
}

normalize_domain() {
  raw="$1"
  # Trim spaces, strip http(s):// prefix and any trailing path/port
  cleaned="$(printf '%s' "$raw" | tr -d ' \t' | sed -e 's#^[Hh][Tt][Tt][Pp][Ss]*://##' -e 's#/.*$##' -e 's/:.*$//' | tr '[:upper:]' '[:lower:]')"
  printf '%s' "$cleaned"
}

is_valid_domain() {
  d="$1"
  [ -n "$d" ] || return 1
  [ "${#d}" -le 253 ] || return 1
  case "$d" in
    *.* ) ;;
    *) return 1 ;;
  esac
  case "$d" in
    .*|*.|*..*|-*|*-|*[!a-z0-9.-]*) return 1 ;;
  esac
  return 0
}

is_valid_tz() {
  t="$1"
  [ -n "$t" ] || return 1
  case "$t" in
    *[!A-Za-z0-9_/+.-]*) return 1 ;;
  esac
  return 0
}

is_valid_pg_url() {
  u="$1"
  case "$u" in
    postgres://*?* | postgres://*/* | postgresql://*?* | postgresql://*/*) ;;
    *) return 1 ;;
  esac
  case "$u" in
    *[[:space:]]* | *\"* | *\'*) return 1 ;;
  esac
  return 0
}

extract_env_value() {
  file="$1"
  key="$2"
  awk -F= -v k="$key" '$1 == k { sub(/^[^=]*=/, ""); print; exit }' "$file" 2>/dev/null || true
}

detect_host_tz() {
  if [ -r /etc/timezone ]; then
    tz_val="$(tr -d ' \t\r\n' < /etc/timezone)"
    if is_valid_tz "$tz_val"; then
      printf '%s' "$tz_val"
      return
    fi
  fi
  printf '%s' "UTC"
}

echo "" >&2
echo "============================================================" >&2
echo "  ReconFlow — Production Setup Wizard" >&2
echo "  Generates ${OUT_FILE} for Docker Compose (no hardcoded values)" >&2
echo "============================================================" >&2
echo "" >&2

EXISTING_PG_PASS=""
EXISTING_MASTER_KEY=""
PRESERVE_SECRETS="false"

if [ -f "$OUT_FILE" ]; then
  echo "Found existing ${OUT_FILE}." >&2
  if ! ask_yes_no "Reconfigure ${OUT_FILE}? (A timestamped backup will be saved first)" "n"; then
    echo "Aborted without modifying ${OUT_FILE}." >&2
    exit 0
  fi
  EXISTING_PG_PASS="$(extract_env_value "$OUT_FILE" "POSTGRES_PASSWORD")"
  EXISTING_MASTER_KEY="$(extract_env_value "$OUT_FILE" "RECONFLOW_MASTER_KEY")"
  if [ -n "$EXISTING_PG_PASS" ] || [ -n "$EXISTING_MASTER_KEY" ]; then
    if ask_yes_no "Keep existing database password & encryption master key (recommended to preserve existing data)?" "y"; then
      PRESERVE_SECRETS="true"
    fi
  fi
  echo "" >&2
fi

# --- 1. Access & Reverse Proxy Mode ---
echo "1) How will you access ReconFlow?" >&2
echo "   1) Domain with automatic HTTPS (Caddy — recommended for production)" >&2
echo "   2) Domain with Nginx UI web dashboard (uozi/nginx-ui)" >&2
echo "   3) Local / IP only (127.0.0.1, no reverse proxy)" >&2
echo "   4) Behind an existing reverse proxy (host Nginx / Traefik / Cloudflare Tunnel)" >&2

PROXY_CHOICE=""
while :; do
  read_line "Choose [1-4] (default 1): "
  choice="${REPLY:-1}"
  case "$choice" in
    1|2|3|4) PROXY_CHOICE="$choice"; break ;;
    *) echo "Please choose 1, 2, 3, or 4." >&2 ;;
  esac
done
echo "" >&2

COMPOSE_PROFILES=""
RECONFLOW_DOMAIN=""
HOST_PORT="8080"
NGINX_UI_HTTP_PORT="80"
NGINX_UI_HTTPS_PORT="443"

case "$PROXY_CHOICE" in
  1) COMPOSE_PROFILES="proxy" ;;
  2) COMPOSE_PROFILES="nginx-ui" ;;
  3|4) COMPOSE_PROFILES="" ;;
esac

# --- 2. Domain & Ports ---
if [ "$PROXY_CHOICE" = "1" ] || [ "$PROXY_CHOICE" = "2" ] || [ "$PROXY_CHOICE" = "4" ]; then
  while :; do
    read_line "2) Your domain name (e.g. recon.yourdomain.com): "
    cand="$(normalize_domain "$REPLY")"
    if is_valid_domain "$cand"; then
      RECONFLOW_DOMAIN="$cand"
      break
    fi
    echo "Please enter a valid domain name like recon.yourdomain.com (no spaces or paths)." >&2
  done
  echo "" >&2
fi

if [ "$PROXY_CHOICE" = "2" ]; then
  while :; do
    read_line "   Nginx UI HTTP port [80]: "
    p="${REPLY:-80}"
    if is_valid_port "$p"; then
      NGINX_UI_HTTP_PORT="$p"
      break
    fi
    echo "Enter a valid TCP port (1-65535)." >&2
  done
  while :; do
    read_line "   Nginx UI HTTPS port [443]: "
    p="${REPLY:-443}"
    if is_valid_port "$p" && [ "$p" != "$NGINX_UI_HTTP_PORT" ]; then
      NGINX_UI_HTTPS_PORT="$p"
      break
    fi
    echo "Enter a valid TCP port (1-65535) different from HTTP port ${NGINX_UI_HTTP_PORT}." >&2
  done
  if [ "$HOST_PORT" = "$NGINX_UI_HTTP_PORT" ] || [ "$HOST_PORT" = "$NGINX_UI_HTTPS_PORT" ]; then
    HOST_PORT="8082"
  fi
  echo "" >&2
elif [ "$PROXY_CHOICE" = "3" ] || [ "$PROXY_CHOICE" = "4" ]; then
  while :; do
    read_line "   Local host port for ReconFlow [8080]: "
    p="${REPLY:-8080}"
    if is_valid_port "$p"; then
      HOST_PORT="$p"
      break
    fi
    echo "Enter a valid TCP port (1-65535)." >&2
  done
  echo "" >&2
fi

# --- 3. Public vs Private & Admin Password Gate ---
PUBLIC_MODE="false"
AUTH_MODE="none"
ADMIN_PASSWORD=""
ADMIN_PASSWORD_GENERATED="false"

if [ -n "$RECONFLOW_DOMAIN" ]; then
  echo "3) Access policy:" >&2
  echo "   1) Private self-hosted (single operator / team — default)" >&2
  echo "   2) Public multi-user hosting (forces agent-only, disables direct SSH)" >&2
  while :; do
    read_line "Choose [1-2] (default 1): "
    m="${REPLY:-1}"
    case "$m" in
      1) PUBLIC_MODE="false"; break ;;
      2) PUBLIC_MODE="true"; break ;;
      *) echo "Please choose 1 or 2." >&2 ;;
    esac
  done
  echo "" >&2

  if ask_yes_no "Protect ReconFlow with an admin login password (Argon2id gate)?" "y"; then
    AUTH_MODE="password"
  fi
else
  if ask_yes_no "3) Protect local instance with an admin login password?" "n"; then
    AUTH_MODE="password"
  fi
fi

if [ "$AUTH_MODE" = "password" ]; then
  while :; do
    read_secret "   Admin password (press Enter to auto-generate a strong password, min 12 chars): "
    if [ -z "$REPLY" ]; then
      ADMIN_PASSWORD="$(rand_hex 18)"
      ADMIN_PASSWORD_GENERATED="true"
      break
    fi
    if [ "${#REPLY}" -lt 12 ]; then
      echo "Password must be at least 12 characters (or press Enter to auto-generate)." >&2
      continue
    fi
    ADMIN_PASSWORD="$REPLY"
    break
  done
fi
echo "" >&2

# --- 4. PostgreSQL Database ---
echo "4) PostgreSQL database:" >&2
echo "   1) Bundled PostgreSQL container (recommended, zero external setup)" >&2
echo "   2) External managed PostgreSQL (provide your own DATABASE_URL)" >&2

DB_CHOICE=""
while :; do
  read_line "Choose [1-2] (default 1): "
  c="${REPLY:-1}"
  case "$c" in
    1|2) DB_CHOICE="$c"; break ;;
    *) echo "Please choose 1 or 2." >&2 ;;
  esac
done

DATABASE_URL=""
DATABASE_SSL="disable"
if [ "$PRESERVE_SECRETS" = "true" ] && [ -n "$EXISTING_PG_PASS" ]; then
  POSTGRES_PASSWORD="$EXISTING_PG_PASS"
else
  POSTGRES_PASSWORD="$(rand_hex 24)"
fi

if [ "$DB_CHOICE" = "2" ]; then
  while :; do
    read_line "   PostgreSQL DATABASE_URL (postgres://user:pass@host:5432/db): "
    if is_valid_pg_url "$REPLY"; then
      DATABASE_URL="$REPLY"
      break
    fi
    echo "Enter a valid postgres:// or postgresql:// connection URL (no spaces or quotes)." >&2
  done
  while :; do
    read_line "   PostgreSQL SSL mode (disable|prefer|require|no-verify) [require]: "
    s="${REPLY:-require}"
    case "$s" in
      disable|prefer|require|no-verify) DATABASE_SSL="$s"; break ;;
      *) echo "Choose one of: disable, prefer, require, no-verify." >&2 ;;
    esac
  done
fi
echo "" >&2

# --- 5. Timezone & App Name ---
DEFAULT_TZ="$(detect_host_tz)"
TZ_VAL="$DEFAULT_TZ"
while :; do
  read_line "5) Timezone [${DEFAULT_TZ}]: "
  t="${REPLY:-$DEFAULT_TZ}"
  if is_valid_tz "$t"; then
    TZ_VAL="$t"
    break
  fi
  echo "Enter a valid IANA timezone like UTC, America/New_York, or Asia/Kolkata." >&2
done

APP_NAME="ReconFlow"
read_line "   App display name [ReconFlow]: "
if [ -n "$REPLY" ]; then
  APP_NAME="$(printf '%s' "$REPLY" | tr -d '"\r\n')"
fi
echo "" >&2

# --- Derived values & encryption master key ---
if [ "$PRESERVE_SECRETS" = "true" ] && [ -n "$EXISTING_MASTER_KEY" ]; then
  RECONFLOW_MASTER_KEY="$EXISTING_MASTER_KEY"
else
  RECONFLOW_MASTER_KEY="$(rand_hex 32)"
fi

if [ -n "$RECONFLOW_DOMAIN" ]; then
  APP_URL="https://${RECONFLOW_DOMAIN}"
  ALLOWED_ORIGINS="https://${RECONFLOW_DOMAIN}"
else
  APP_URL="http://127.0.0.1:${HOST_PORT}"
  ALLOWED_ORIGINS=""
fi

# --- Backup existing .env if present ---
if [ -f "$OUT_FILE" ]; then
  BACKUP="${OUT_FILE}.bak.$(date -u +%Y%m%dT%H%M%SZ)"
  cp "$OUT_FILE" "$BACKUP"
  chmod 600 "$BACKUP" 2>/dev/null || true
  echo "[setup] Backed up previous ${OUT_FILE} to ${BACKUP}" >&2
fi

# --- Write .env safely (mode 0600) ---
umask 077
{
  printf '%s\n' "# =============================================================================="
  printf '%s\n' "# ReconFlow — Production Docker Environment (generated by scripts/setup.sh)"
  printf '%s\n' "# Keep this file private (mode 0600, gitignored). Never commit to version control."
  printf '%s\n' "# =============================================================================="
  printf '\n'
  printf '%s\n' "# --- Docker Compose active profiles (auto-loaded by docker compose) ---"
  printf 'COMPOSE_PROFILES=%s\n' "$COMPOSE_PROFILES"
  printf '\n'
  printf '%s\n' "# --- Bundled PostgreSQL Service ---"
  printf '%s\n' "POSTGRES_DB=reconflow"
  printf '%s\n' "POSTGRES_USER=reconflow"
  printf 'POSTGRES_PASSWORD=%s\n' "$POSTGRES_PASSWORD"
  printf '\n'
  printf '%s\n' "# --- Database Connection & Pool ---"
  printf 'DATABASE_URL=%s\n' "$DATABASE_URL"
  printf '%s\n' "REQUIRE_POSTGRES=true"
  printf 'DATABASE_SSL=%s\n' "$DATABASE_SSL"
  printf '%s\n' "DATABASE_POOL_MAX=20"
  printf '%s\n' "DATABASE_STATEMENT_TIMEOUT_MS=15000"
  printf '\n'
  printf '%s\n' "# --- Host, Domain & Reverse Proxy ---"
  printf 'HOST_PORT=%s\n' "$HOST_PORT"
  printf 'APP_URL=%s\n' "$APP_URL"
  printf 'APP_NAME=%s\n' "$APP_NAME"
  printf 'TZ=%s\n' "$TZ_VAL"
  printf 'RECONFLOW_DOMAIN=%s\n' "$RECONFLOW_DOMAIN"
  printf 'NGINX_UI_HTTP_PORT=%s\n' "$NGINX_UI_HTTP_PORT"
  printf 'NGINX_UI_HTTPS_PORT=%s\n' "$NGINX_UI_HTTPS_PORT"
  printf 'ALLOWED_ORIGINS=%s\n' "$ALLOWED_ORIGINS"
  printf '\n'
  printf '%s\n' "# --- Access & Authentication ---"
  printf 'PUBLIC_MODE=%s\n' "$PUBLIC_MODE"
  printf 'AUTH_MODE=%s\n' "$AUTH_MODE"
  printf 'ADMIN_PASSWORD=%s\n' "$ADMIN_PASSWORD"
  printf '%s\n' "ADMIN_PASSWORD_HASH="
  printf '\n'
  printf '%s\n' "# --- Encryption at Rest (AES-256-GCM, 64-char hex) ---"
  printf 'RECONFLOW_MASTER_KEY=%s\n' "$RECONFLOW_MASTER_KEY"
  printf '\n'
  printf '%s\n' "# --- Execution Transport & BYOS Agent ---"
  printf '%s\n' "RECONFLOW_TRANSPORT=agent"
  printf '%s\n' "ALLOW_BACKEND_SSH=false"
  printf '%s\n' "SSH_ALLOW_PRIVATE_RANGES=false"
  printf '%s\n' "ENABLE_DIRECT_TRANSPORT=false"
  printf '%s\n' "RELAY_PUBLIC_URL="
  printf '%s\n' "AGENT_RELEASE_REPO=reconflow/reconflow"
  printf '%s\n' "AGENT_RELEASE_BASE_URL=https://github.com/reconflow/reconflow/releases/download"
  printf '%s\n' "AGENT_LATEST_VERSION=0.1.0"
} > "$OUT_FILE"

chmod 600 "$OUT_FILE" 2>/dev/null || true

# If Nginx UI was selected, also render a ready-to-paste Nginx site config with their domain (gitignored)
GENERATED_NGINX_CONF=""
if [ "$PROXY_CHOICE" = "2" ] && [ -n "$RECONFLOW_DOMAIN" ] && [ -f "deploy/docker/nginx-reconflow.conf.example" ]; then
  if [ "$OUT_FILE" = ".env" ]; then
    GENERATED_NGINX_CONF="deploy/docker/nginx-reconflow.conf"
  else
    GENERATED_NGINX_CONF="$(dirname "$OUT_FILE")/nginx-reconflow.conf"
  fi
  sed "s/reconflow\.yourdomain\.com/${RECONFLOW_DOMAIN}/g" "deploy/docker/nginx-reconflow.conf.example" > "$GENERATED_NGINX_CONF"
fi

echo "============================================================"
echo "  Saved ${OUT_FILE} (mode 0600)"
echo "============================================================"
echo "  APP_URL:           ${APP_URL}"
echo "  COMPOSE_PROFILES:  ${COMPOSE_PROFILES:-none (core stack)}"
echo "  PUBLIC_MODE:       ${PUBLIC_MODE}"
echo "  AUTH_MODE:         ${AUTH_MODE}"
if [ "$DB_CHOICE" = "1" ]; then
  echo "  DATABASE:          bundled PostgreSQL 16 (password auto-saved in ${OUT_FILE})"
else
  echo "  DATABASE:          external PostgreSQL (DATABASE_SSL=${DATABASE_SSL})"
fi
echo "  MASTER_KEY:        saved in ${OUT_FILE} (back this up separately)"
if [ "$ADMIN_PASSWORD_GENERATED" = "true" ]; then
  echo "  ADMIN_PASSWORD:    ${ADMIN_PASSWORD}   <-- save this now"
fi
if [ -n "$GENERATED_NGINX_CONF" ]; then
  echo "  NGINX VHOST:       ${GENERATED_NGINX_CONF} (paste into Nginx UI)"
fi
echo ""

if [ "$DB_CHOICE" = "1" ]; then
  START_CMD="docker compose --env-file ${OUT_FILE} up -d --build"
  if [ "$OUT_FILE" = ".env" ]; then
    START_CMD="docker compose up -d --build"
  fi
else
  START_CMD="docker compose --env-file ${OUT_FILE} up -d --build --no-deps reconflow"
  if [ "$OUT_FILE" = ".env" ]; then
    START_CMD="docker compose up -d --build --no-deps reconflow"
  fi
  if [ -n "$COMPOSE_PROFILES" ]; then
    START_CMD="${START_CMD} ${COMPOSE_PROFILES}"
  fi
fi

if [ "$NO_START" = "true" ]; then
  echo "Next step:"
  echo "  ${START_CMD}"
  exit 0
fi

if command -v docker >/dev/null 2>&1 && docker compose version >/dev/null 2>&1; then
  if ask_yes_no "Start ReconFlow with Docker Compose now (${START_CMD})?" "y"; then
    echo ""
    if [ "$DB_CHOICE" = "1" ]; then
      docker compose --env-file "$OUT_FILE" up -d --build
    elif [ -n "$COMPOSE_PROFILES" ]; then
      docker compose --env-file "$OUT_FILE" up -d --build --no-deps reconflow "$COMPOSE_PROFILES"
    else
      docker compose --env-file "$OUT_FILE" up -d --build --no-deps reconflow
    fi
    echo ""
    echo "ReconFlow is starting! Check status with:"
    echo "  docker compose ps"
    echo "  docker compose logs -f reconflow"
    if [ "$PROXY_CHOICE" = "2" ]; then
      echo ""
      echo "Open Nginx UI on http://<your-server-ip>:${NGINX_UI_HTTP_PORT} and paste ${GENERATED_NGINX_CONF:-deploy/docker/nginx-reconflow.conf.example}."
    else
      echo ""
      echo "Open: ${APP_URL}"
    fi
  else
    echo "Run when ready:"
    echo "  ${START_CMD}"
  fi
else
  echo "Docker Compose was not detected in PATH. On your Docker host, run:"
  echo "  ${START_CMD}"
fi
