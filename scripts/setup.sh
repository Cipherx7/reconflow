#!/bin/sh
# ReconFlow — End-to-End Interactive Production Setup Wizard
#
# Guides an operator from start to finish with zero hardcoded domains, ports, or secrets:
#   1. Runs system preflight checks (Docker, Compose, entropy, port availability)
#   2. Walks through domain, reverse proxy (Caddy HTTPS / Nginx UI / local / existing),
#      live DNS check, password protection, PostgreSQL, and timezone
#   3. Writes a secure `.env` (mode 0600) with COMPOSE_PROFILES auto-configured
#      (preserves existing DB/encryption secrets on re-run with timestamped backups)
#   4. Renders a ready-to-use Nginx site config when Nginx UI or existing proxy is chosen
#   5. Optionally validates, builds, starts Docker Compose, and waits for /healthz
#   6. Prints a complete Deployment Map (home page path, API/health/agent URLs, and
#      every manual DNS, firewall, TLS, and first-login step required)
#
# Usage:
#   sh scripts/setup.sh
#   sh scripts/setup.sh --no-start
#   sh scripts/setup.sh --output .env.prod --no-start

set -eu

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
REPO_ROOT="$(CDPATH= cd -- "${SCRIPT_DIR}/.." && pwd)"
CALLER_PWD="$(pwd)"

OUT_FILE=""
NO_START="false"
SKIP_DNS="false"

usage() {
  cat <<'EOF'
ReconFlow — End-to-End Interactive Production Setup Wizard

Usage:
  sh scripts/setup.sh [options]

Options:
  --output <path>   Path to write env file (default: .env)
  --no-start        Generate config & guide only (do not prompt to launch Docker)
  --skip-dns        Skip live DNS lookup check for the chosen domain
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
    --skip-dns)
      SKIP_DNS="true"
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

# Default OUT_FILE to <repo>/.env so running `bash reconflow/scripts/setup.sh` from another
# directory writes .env next to docker-compose.yml instead of the caller's directory.
if [ -z "$OUT_FILE" ]; then
  if [ -f "${REPO_ROOT}/docker-compose.yml" ]; then
    OUT_FILE="${REPO_ROOT}/.env"
  else
    OUT_FILE=".env"
  fi
else
  case "$OUT_FILE" in
    /*) ;;
    *) OUT_FILE="${CALLER_PWD}/${OUT_FILE}" ;;
  esac
fi

if [ -f "${REPO_ROOT}/docker-compose.yml" ] && [ "$(pwd)" != "$REPO_ROOT" ]; then
  cd "$REPO_ROOT"
fi

# --- ANSI colors (only when stderr is an interactive TTY and NO_COLOR is unset) ---
if [ -t 2 ] && [ -z "${NO_COLOR:-}" ]; then
  C_RESET="$(printf '\033[0m')"
  C_BOLD="$(printf '\033[1m')"
  C_DIM="$(printf '\033[2m')"
  C_CYAN="$(printf '\033[36m')"
  C_GREEN="$(printf '\033[32m')"
  C_YELLOW="$(printf '\033[33m')"
  C_RED="$(printf '\033[31m')"
else
  C_RESET=""
  C_BOLD=""
  C_DIM=""
  C_CYAN=""
  C_GREEN=""
  C_YELLOW=""
  C_RED=""
fi

print_banner() {
  printf '%s' "${C_CYAN}${C_BOLD}" >&2
  cat >&2 <<'EOF'

  ____                      _____ _
 |  _ \ ___  ___ ___  _ __ |  ___| | _____      __
 | |_) / _ \/ __/ _ \| '_ \| |_  | |/ _ \ \ /\ / /
 |  _ <  __/ (_| (_) | | | |  _| | | (_) \ V  V /
 |_| \_\___|\___\___/|_| |_|_|   |_|\___/ \_/\_/

EOF
  printf '%s\n' "${C_RESET}${C_DIM}  Visual Recon Workflow Builder  |  BYOS Agent + PostgreSQL${C_RESET}" >&2
  printf '%s\n\n' "${C_DIM}  End-to-End Production Setup Wizard (target env: ${OUT_FILE})${C_RESET}" >&2
}

section() {
  printf '\n%s%s── %s ──────────────────────────────────────────%s\n' "$C_BOLD" "$C_CYAN" "$1" "$C_RESET" >&2
}

ok_msg()   { printf '  %s[OK]%s   %s\n' "$C_GREEN"  "$C_RESET" "$1" >&2; }
warn_msg() { printf '  %s[WARN]%s %s\n' "$C_YELLOW" "$C_RESET" "$1" >&2; }
info_msg() { printf '  %s[INFO]%s %s\n' "$C_CYAN"   "$C_RESET" "$1" >&2; }
err_msg()  { printf '  %s[ERR]%s  %s\n' "$C_RED"    "$C_RESET" "$1" >&2; }

rand_hex() {
  bytes="$1"
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex "$bytes"
  elif command -v node >/dev/null 2>&1; then
    node -e "process.stdout.write(require('node:crypto').randomBytes(${bytes}).toString('hex'))"
  elif [ -r /dev/urandom ]; then
    od -An -N "$bytes" -tx1 /dev/urandom | tr -d ' \n'
  else
    err_msg "Cannot generate cryptographic random bytes (need openssl, node, or /dev/urandom)."
    exit 1
  fi
}

read_line() {
  prompt="$1"
  printf '%s' "$prompt" >&2
  if ! IFS= read -r REPLY; then
    printf '\n' >&2
    err_msg "Input ended unexpectedly (EOF). Aborting setup."
    exit 1
  fi
  REPLY="$(printf '%s' "$REPLY" | tr -d '\r')"
}

read_secret() {
  prompt="$1"
  printf '%s' "$prompt" >&2
  if [ -t 0 ] && command -v stty >/dev/null 2>&1; then
    stty -echo 2>/dev/null || true
    if ! IFS= read -r REPLY; then
      stty echo 2>/dev/null || true
      printf '\n' >&2
      err_msg "Input ended unexpectedly (EOF). Aborting setup."
      exit 1
    fi
    stty echo 2>/dev/null || true
    printf '\n' >&2
  else
    if ! IFS= read -r REPLY; then
      printf '\n' >&2
      err_msg "Input ended unexpectedly (EOF). Aborting setup."
      exit 1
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
  printf '%s' "$raw" \
    | tr -d ' \t' \
    | sed -e 's#^[Hh][Tt][Tt][Pp][Ss]*://##' -e 's#/.*$##' -e 's/:.*$//' \
    | tr '[:upper:]' '[:lower:]'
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

detect_host_ip() {
  if command -v hostname >/dev/null 2>&1; then
    ip_val="$(hostname -I 2>/dev/null | awk '{for (i=1;i<=NF;i++) if ($i ~ /^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$/ && $i !~ /^127\./) {print $i; exit}}')"
    if [ -n "$ip_val" ]; then
      printf '%s' "$ip_val"
      return
    fi
  fi
  printf '%s' ""
}

is_valid_host_or_ip() {
  h="$1"
  [ -n "$h" ] || return 1
  [ "${#h}" -le 253 ] || return 1
  case "$h" in
    *[!A-Za-z0-9.:-]*) return 1 ;;
  esac
  return 0
}

# Returns 0 if port is IN USE on this host, 1 if AVAILABLE.
# Checks both OS socket tables (ss/netstat/lsof) and a live TCP bind probe via node/python3.
check_port_in_use() {
  port="$1"
  bind_addr="${2:-0.0.0.0}"

  if command -v ss >/dev/null 2>&1; then
    if ss -tln 2>/dev/null | awk '{print $4}' | grep -Eq "[:.]${port}\$"; then
      return 0
    fi
  elif command -v netstat >/dev/null 2>&1; then
    if netstat -tln 2>/dev/null | awk '{print $4}' | grep -Eq "[:.]${port}\$"; then
      return 0
    fi
  elif command -v lsof >/dev/null 2>&1; then
    if lsof -nP -iTCP:"${port}" -sTCP:LISTEN >/dev/null 2>&1; then
      return 0
    fi
  fi

  if command -v node >/dev/null 2>&1; then
    probe_rc=0
    node -e "
      const net = require('node:net');
      const srv = net.createServer();
      srv.once('error', (err) => {
        if (err && err.code === 'EADDRINUSE') process.exit(10);
        process.exit(0);
      });
      srv.listen(Number(process.argv[1]), process.argv[2], () => {
        srv.close(() => process.exit(0));
      });
    " "$port" "$bind_addr" 2>/dev/null || probe_rc=$?
    if [ "$probe_rc" -eq 10 ]; then
      return 0
    fi
  elif command -v python3 >/dev/null 2>&1; then
    probe_rc=0
    python3 -c "
import errno, socket, sys
s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
try:
    s.bind((sys.argv[2], int(sys.argv[1])))
except OSError as e:
    if e.errno == errno.EADDRINUSE:
        sys.exit(10)
finally:
    s.close()
" "$port" "$bind_addr" 2>/dev/null || probe_rc=$?
    if [ "$probe_rc" -eq 10 ]; then
      return 0
    fi
  fi

  return 1
}

resolve_domain_ips() {
  domain="$1"
  if command -v dig >/dev/null 2>&1; then
    dig +short +time=2 +tries=1 A "$domain" 2>/dev/null | grep -E '^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$' | tr '\n' ' ' | sed 's/ $//'
    return 0
  elif command -v getent >/dev/null 2>&1; then
    getent ahostsv4 "$domain" 2>/dev/null | awk '{print $1}' | sort -u | tr '\n' ' ' | sed 's/ $//'
    return 0
  elif command -v nslookup >/dev/null 2>&1; then
    nslookup "$domain" 2>/dev/null | awk '/^Address: /{print $2}' | grep -E '^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$' | tr '\n' ' ' | sed 's/ $//'
    return 0
  fi
  printf ''
}

print_banner

# --- Preflight System Checks ---
section "Preflight Checks"
DOCKER_AVAILABLE="false"
COMPOSE_AVAILABLE="false"
DAEMON_RUNNING="false"

if command -v docker >/dev/null 2>&1; then
  DOCKER_AVAILABLE="true"
  ok_msg "Docker CLI detected ($(docker --version 2>/dev/null | head -n 1))"
  if docker compose version >/dev/null 2>&1; then
    COMPOSE_AVAILABLE="true"
    ok_msg "Docker Compose v2 detected ($(docker compose version --short 2>/dev/null || echo 'available'))"
  else
    warn_msg "Docker Compose v2 plugin not found. Install docker-compose-plugin before starting containers."
  fi
  if docker info >/dev/null 2>&1; then
    DAEMON_RUNNING="true"
    ok_msg "Docker daemon is running and reachable"
  else
    warn_msg "Docker daemon is not running (or current user lacks permission to access Docker)."
  fi
else
  info_msg "Docker not detected on this machine (you can still generate ${OUT_FILE} and copy it to your server)."
fi

if command -v openssl >/dev/null 2>&1; then
  ok_msg "OpenSSL detected for cryptographic secret generation"
elif command -v node >/dev/null 2>&1; then
  ok_msg "Node.js crypto detected for secret generation"
elif [ -r /dev/urandom ]; then
  ok_msg "/dev/urandom detected for secret generation"
fi

if [ -f "${REPO_ROOT}/docker-compose.yml" ]; then
  if [ "$CALLER_PWD" != "$REPO_ROOT" ]; then
    ok_msg "Switched to repository root: ${REPO_ROOT} (env: ${OUT_FILE})"
  fi
else
  warn_msg "docker-compose.yml not found in ${REPO_ROOT} or $(pwd). Run this script from the repository root."
fi

# --- Existing .env Handling (Zero Data Loss Guard) ---
EXISTING_PG_PASS=""
EXISTING_MASTER_KEY=""
PRESERVE_SECRETS="false"

if [ -f "$OUT_FILE" ]; then
  section "Existing Configuration Detected"
  warn_msg "Found existing ${OUT_FILE}."
  if ! ask_yes_no "Reconfigure ${OUT_FILE}? (A mode-0600 backup will be saved first)" "n"; then
    info_msg "Aborted without modifying ${OUT_FILE}."
    exit 0
  fi
  EXISTING_PG_PASS="$(extract_env_value "$OUT_FILE" "POSTGRES_PASSWORD")"
  EXISTING_MASTER_KEY="$(extract_env_value "$OUT_FILE" "RECONFLOW_MASTER_KEY")"
  if [ -n "$EXISTING_PG_PASS" ] || [ -n "$EXISTING_MASTER_KEY" ]; then
    if ask_yes_no "Keep existing database password & encryption master key (recommended to preserve existing data)?" "y"; then
      PRESERVE_SECRETS="true"
    fi
  fi
fi

# --- Step 1: Access & Reverse Proxy Mode ---
section "Step 1 of 5 — Access & Reverse Proxy"
echo "  How will you access ReconFlow?" >&2
echo "    1) Domain with automatic HTTPS (Caddy — recommended for production)" >&2
echo "    2) Domain with Nginx UI web dashboard (uozi/nginx-ui)" >&2
echo "    3) Local only (127.0.0.1 loopback, no reverse proxy)" >&2
echo "    4) Behind an existing reverse proxy (host Nginx / Traefik / Cloudflare Tunnel)" >&2
echo "    5) Direct on 0.0.0.0 (all interfaces / server IP + custom port, no reverse proxy)" >&2
echo "" >&2

PROXY_CHOICE=""
while :; do
  read_line "Choose [1-5] (default 1): "
  choice="${REPLY:-1}"
  case "$choice" in
    1|2|3|4|5) PROXY_CHOICE="$choice"; break ;;
    *) echo "Please choose 1, 2, 3, 4, or 5." >&2 ;;
  esac
done

COMPOSE_PROFILES=""
RECONFLOW_DOMAIN=""
HOST_BIND="127.0.0.1"
HOST_PORT="8080"
DIRECT_PUBLIC_HOST=""
NGINX_UI_HTTP_PORT="80"
NGINX_UI_HTTPS_PORT="443"
DNS_RESOLVED_IPS=""

case "$PROXY_CHOICE" in
  1) COMPOSE_PROFILES="proxy" ;;
  2) COMPOSE_PROFILES="nginx-ui" ;;
  3|4) COMPOSE_PROFILES="" ;;
  5) COMPOSE_PROFILES=""; HOST_BIND="0.0.0.0" ;;
esac

# --- Step 2: Domain, DNS Verification & Ports ---
section "Step 2 of 5 — Domain & Ports"
if [ "$PROXY_CHOICE" = "1" ] || [ "$PROXY_CHOICE" = "2" ] || [ "$PROXY_CHOICE" = "4" ]; then
  info_msg "Enter only the hostname (e.g. recon.yourdomain.com). Schemes like https:// are stripped automatically."
  while :; do
    read_line "Your domain name (e.g. recon.yourdomain.com): "
    cand="$(normalize_domain "$REPLY")"
    if is_valid_domain "$cand"; then
      RECONFLOW_DOMAIN="$cand"
      break
    fi
    echo "Please enter a valid domain name like recon.yourdomain.com (no spaces or paths)." >&2
  done

  if [ "$SKIP_DNS" != "true" ]; then
    DNS_RESOLVED_IPS="$(resolve_domain_ips "$RECONFLOW_DOMAIN")"
    if [ -n "$DNS_RESOLVED_IPS" ]; then
      ok_msg "DNS check: ${RECONFLOW_DOMAIN} currently resolves to ${DNS_RESOLVED_IPS}"
    else
      warn_msg "DNS check: ${RECONFLOW_DOMAIN} does not resolve to an IPv4 A record yet."
      info_msg "Before TLS certificates can be issued, add a DNS A record: ${RECONFLOW_DOMAIN} -> <your-server-public-IP>"
    fi
  fi
fi

if [ "$PROXY_CHOICE" = "1" ]; then
  if check_port_in_use 80; then
    warn_msg "Port 80 appears to be in use on this host. Stop any conflicting web server before starting Caddy."
  fi
  if check_port_in_use 443; then
    warn_msg "Port 443 appears to be in use on this host. Stop any conflicting web server before starting Caddy."
  fi
elif [ "$PROXY_CHOICE" = "2" ]; then
  while :; do
    read_line "Nginx UI HTTP port [80]: "
    p="${REPLY:-80}"
    if is_valid_port "$p"; then
      NGINX_UI_HTTP_PORT="$p"
      break
    fi
    echo "Enter a valid TCP port (1-65535)." >&2
  done
  while :; do
    read_line "Nginx UI HTTPS port [443]: "
    p="${REPLY:-443}"
    if is_valid_port "$p" && [ "$p" != "$NGINX_UI_HTTP_PORT" ]; then
      NGINX_UI_HTTPS_PORT="$p"
      break
    fi
    echo "Enter a valid TCP port (1-65535) different from HTTP port ${NGINX_UI_HTTP_PORT}." >&2
  done
  if [ "$HOST_PORT" = "$NGINX_UI_HTTP_PORT" ] || [ "$HOST_PORT" = "$NGINX_UI_HTTPS_PORT" ]; then
    HOST_PORT="8082"
    info_msg "Adjusted ReconFlow loopback HOST_PORT to ${HOST_PORT} to avoid colliding with Nginx UI."
  fi
  if check_port_in_use "$NGINX_UI_HTTP_PORT"; then
    warn_msg "Port ${NGINX_UI_HTTP_PORT} appears to be in use on this host."
  fi
  if check_port_in_use "$NGINX_UI_HTTPS_PORT"; then
    warn_msg "Port ${NGINX_UI_HTTPS_PORT} appears to be in use on this host."
  fi
elif [ "$PROXY_CHOICE" = "3" ] || [ "$PROXY_CHOICE" = "4" ]; then
  while :; do
    read_line "Local host port for ReconFlow (bound to 127.0.0.1) [8080]: "
    p="${REPLY:-8080}"
    if is_valid_port "$p"; then
      HOST_PORT="$p"
      break
    fi
    echo "Enter a valid TCP port (1-65535)." >&2
  done
  if check_port_in_use "$HOST_PORT" "127.0.0.1"; then
    warn_msg "Port ${HOST_PORT} appears to be in use on this host."
  fi
elif [ "$PROXY_CHOICE" = "5" ]; then
  info_msg "Direct 0.0.0.0 mode exposes ReconFlow on all network interfaces (0.0.0.0:<port>)."
  while :; do
    read_line "Host TCP port to bind on 0.0.0.0 [8080]: "
    p="${REPLY:-8080}"
    if ! is_valid_port "$p"; then
      err_msg "Enter a valid TCP port (1-65535)."
      continue
    fi
    if check_port_in_use "$p" "0.0.0.0"; then
      err_msg "Port ${p} is ALREADY IN USE on this host. Choose an available port to continue."
      continue
    fi
    ok_msg "Port ${p} is available on 0.0.0.0."
    HOST_PORT="$p"
    break
  done

  DETECTED_IP="$(detect_host_ip)"
  DEFAULT_DIRECT_HOST="${DETECTED_IP:-127.0.0.1}"
  while :; do
    read_line "Server IP or hostname you will open in browser [${DEFAULT_DIRECT_HOST}]: "
    raw_host="${REPLY:-$DEFAULT_DIRECT_HOST}"
    cleaned_host="$(printf '%s' "$raw_host" | tr -d ' \t' | sed -e 's#^[Hh][Tt][Tt][Pp][Ss]*://##' -e 's#/.*$##' -e 's/:.*$//')"
    if is_valid_host_or_ip "$cleaned_host"; then
      DIRECT_PUBLIC_HOST="$cleaned_host"
      break
    fi
    err_msg "Enter a valid IPv4 address or hostname (e.g. 192.168.1.50 or 203.0.113.10)."
  done
fi

# --- Step 3: Access Policy & Admin Password Gate ---
section "Step 3 of 5 — Access Policy & Login Protection"
PUBLIC_MODE="false"
AUTH_MODE="none"
ADMIN_PASSWORD=""
ADMIN_PASSWORD_GENERATED="false"

if [ -n "$RECONFLOW_DOMAIN" ]; then
  echo "  Deployment mode:" >&2
  echo "    1) Private self-hosted (single operator / team — default)" >&2
  echo "    2) Public multi-user hosting (forces outbound agent only, disables direct SSH)" >&2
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
elif [ "$PROXY_CHOICE" = "5" ]; then
  warn_msg "Binding to 0.0.0.0:${HOST_PORT} exposes ReconFlow to your network/internet. Enabling an admin password is strongly recommended."
  if ask_yes_no "Protect ReconFlow with an admin login password (Argon2id gate)?" "y"; then
    AUTH_MODE="password"
  fi
else
  if ask_yes_no "Protect local instance with an admin login password?" "n"; then
    AUTH_MODE="password"
  fi
fi

if [ "$AUTH_MODE" = "password" ]; then
  while :; do
    read_secret "Admin password (press Enter to auto-generate a strong password, min 12 chars): "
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

# --- Step 4: PostgreSQL Database ---
section "Step 4 of 5 — PostgreSQL Database"
echo "  Choose your PostgreSQL backend:" >&2
echo "    1) Bundled PostgreSQL 16 container (recommended, zero external setup)" >&2
echo "    2) External managed PostgreSQL (Neon / RDS / Supabase / existing PG server)" >&2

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
    read_line "PostgreSQL DATABASE_URL (postgres://user:pass@host:5432/db): "
    if is_valid_pg_url "$REPLY"; then
      DATABASE_URL="$REPLY"
      break
    fi
    echo "Enter a valid postgres:// or postgresql:// connection URL (no spaces or quotes)." >&2
  done
  while :; do
    read_line "PostgreSQL SSL mode (disable|prefer|require|no-verify) [require]: "
    s="${REPLY:-require}"
    case "$s" in
      disable|prefer|require|no-verify) DATABASE_SSL="$s"; break ;;
      *) echo "Choose one of: disable, prefer, require, no-verify." >&2 ;;
    esac
  done
fi

# --- Step 5: Timezone & Branding ---
section "Step 5 of 5 — Timezone & App Name"
DEFAULT_TZ="$(detect_host_tz)"
TZ_VAL="$DEFAULT_TZ"
while :; do
  read_line "Timezone [${DEFAULT_TZ}]: "
  t="${REPLY:-$DEFAULT_TZ}"
  if is_valid_tz "$t"; then
    TZ_VAL="$t"
    break
  fi
  echo "Enter a valid IANA timezone like UTC, America/New_York, or Asia/Kolkata." >&2
done

APP_NAME="ReconFlow"
read_line "App display name [ReconFlow]: "
if [ -n "$REPLY" ]; then
  APP_NAME="$(printf '%s' "$REPLY" | tr -d '"\r\n')"
fi

# --- Derived values & encryption master key ---
if [ "$PRESERVE_SECRETS" = "true" ] && [ -n "$EXISTING_MASTER_KEY" ]; then
  RECONFLOW_MASTER_KEY="$EXISTING_MASTER_KEY"
else
  RECONFLOW_MASTER_KEY="$(rand_hex 32)"
fi

if [ -n "$RECONFLOW_DOMAIN" ]; then
  APP_URL="https://${RECONFLOW_DOMAIN}"
  ALLOWED_ORIGINS="https://${RECONFLOW_DOMAIN}"
  RELAY_URL="wss://${RECONFLOW_DOMAIN}/agent/connect"
elif [ "$PROXY_CHOICE" = "5" ] && [ -n "$DIRECT_PUBLIC_HOST" ]; then
  APP_URL="http://${DIRECT_PUBLIC_HOST}:${HOST_PORT}"
  ALLOWED_ORIGINS=""
  RELAY_URL="ws://${DIRECT_PUBLIC_HOST}:${HOST_PORT}/agent/connect"
else
  APP_URL="http://127.0.0.1:${HOST_PORT}"
  ALLOWED_ORIGINS=""
  RELAY_URL="ws://127.0.0.1:${HOST_PORT}/agent/connect"
fi

# --- Backup existing .env if present ---
if [ -f "$OUT_FILE" ]; then
  BACKUP="${OUT_FILE}.bak.$(date -u +%Y%m%dT%H%M%SZ)"
  cp "$OUT_FILE" "$BACKUP"
  chmod 600 "$BACKUP" 2>/dev/null || true
  ok_msg "Backed up previous ${OUT_FILE} to ${BACKUP} (mode 0600)"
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
  printf 'HOST_BIND=%s\n' "$HOST_BIND"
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
  printf '%s\n' "# Empty = serve bundled reconflow-agent binaries directly from this server (/downloads/agent)"
  printf '%s\n' "AGENT_RELEASE_BASE_URL="
  printf '%s\n' "AGENT_LATEST_VERSION=0.1.0"
} > "$OUT_FILE"

chmod 600 "$OUT_FILE" 2>/dev/null || true

# Render ready-to-use Nginx vhost for Nginx UI (upstream reconflow:3000) or existing host proxy (upstream 127.0.0.1:HOST_PORT)
GENERATED_NGINX_CONF=""
if [ -n "$RECONFLOW_DOMAIN" ] && [ -f "deploy/docker/nginx-reconflow.conf.example" ]; then
  if [ "$PROXY_CHOICE" = "2" ] || [ "$PROXY_CHOICE" = "4" ]; then
    if [ "$OUT_FILE" = ".env" ]; then
      GENERATED_NGINX_CONF="deploy/docker/nginx-reconflow.conf"
    else
      GENERATED_NGINX_CONF="$(dirname "$OUT_FILE")/nginx-reconflow.conf"
    fi
    if [ "$PROXY_CHOICE" = "2" ]; then
      sed "s/reconflow\.yourdomain\.com/${RECONFLOW_DOMAIN}/g" "deploy/docker/nginx-reconflow.conf.example" > "$GENERATED_NGINX_CONF"
    else
      sed \
        -e "s/reconflow\.yourdomain\.com/${RECONFLOW_DOMAIN}/g" \
        -e "s#http://reconflow:3000#http://127.0.0.1:${HOST_PORT}#g" \
        "deploy/docker/nginx-reconflow.conf.example" > "$GENERATED_NGINX_CONF"
    fi
  fi
fi

# --- Build Start Command ---
if [ "$DB_CHOICE" = "1" ]; then
  if [ "$OUT_FILE" = ".env" ]; then
    START_CMD="docker compose up -d --build"
  else
    START_CMD="docker compose --env-file ${OUT_FILE} up -d --build"
  fi
else
  if [ "$OUT_FILE" = ".env" ]; then
    START_CMD="docker compose up -d --build --no-deps reconflow"
  else
    START_CMD="docker compose --env-file ${OUT_FILE} up -d --build --no-deps reconflow"
  fi
  if [ -n "$COMPOSE_PROFILES" ]; then
    START_CMD="${START_CMD} ${COMPOSE_PROFILES}"
  fi
fi

# --- Summary & Complete Deployment Map ---
echo ""
echo "========================================================================"
echo "  ReconFlow Configuration Saved -> ${OUT_FILE} (mode 0600)"
echo "========================================================================"
echo "  COMPOSE_PROFILES:  ${COMPOSE_PROFILES:-none (core stack)}"
echo "  PUBLIC_MODE:       ${PUBLIC_MODE}"
echo "  AUTH_MODE:         ${AUTH_MODE}"
if [ "$DB_CHOICE" = "1" ]; then
  echo "  DATABASE:          bundled PostgreSQL 16 (password stored in ${OUT_FILE})"
else
  echo "  DATABASE:          external PostgreSQL (DATABASE_SSL=${DATABASE_SSL})"
fi
echo "  MASTER_KEY:        stored in ${OUT_FILE} (back this up separately)"
if [ "$ADMIN_PASSWORD_GENERATED" = "true" ]; then
  echo "  ADMIN_PASSWORD:    ${ADMIN_PASSWORD}   <-- SAVE THIS NOW"
fi
echo ""
echo "------------------------------------------------------------------------"
echo "  WHERE EVERYTHING LIVES (URLs & PATHS)"
echo "------------------------------------------------------------------------"
echo "  Home Page / Workspace UI:  ${APP_URL}/"
echo "  Health Check (App + DB):   ${APP_URL}/healthz"
echo "  BYOS Agent WebSocket:      ${RELAY_URL}"
echo "  Agent Installer Script:    ${APP_URL}/install.sh"
echo "  Agent Preflight Script:    ${APP_URL}/check.sh"
echo "  Container Host Binding:    ${HOST_BIND}:${HOST_PORT} -> container:3000"
if [ "$PROXY_CHOICE" = "2" ]; then
  echo "  Nginx UI Admin Dashboard:  http://<your-server-ip>:${NGINX_UI_HTTP_PORT}/"
fi
if [ -n "$GENERATED_NGINX_CONF" ]; then
  echo "  Generated Nginx Config:    ${GENERATED_NGINX_CONF}"
fi
echo ""
echo "------------------------------------------------------------------------"
echo "  WHAT YOU NEED TO DO NEXT (ACTION CHECKLIST)"
echo "------------------------------------------------------------------------"

STEP_NUM=1

if [ -n "$RECONFLOW_DOMAIN" ]; then
  echo "  ${STEP_NUM}. Point your DNS & open firewall ports:"
  echo "     - Add an A record:  ${RECONFLOW_DOMAIN}  ->  <your-VPS-public-IP>"
  if [ "$PROXY_CHOICE" = "1" ]; then
    echo "     - Allow inbound TCP ports 80 and 443 in your cloud firewall / ufw:"
    echo "       sudo ufw allow 80,443/tcp"
    echo "     - If using Cloudflare DNS, set proxy to 'DNS only' (grey cloud) until"
    echo "       Caddy issues the initial TLS certificate."
  elif [ "$PROXY_CHOICE" = "2" ]; then
    echo "     - Allow inbound TCP ports ${NGINX_UI_HTTP_PORT} and ${NGINX_UI_HTTPS_PORT} in your cloud firewall / ufw."
  else
    echo "     - Ensure your existing reverse proxy handles HTTPS on 443 for ${RECONFLOW_DOMAIN}."
  fi
  STEP_NUM=$((STEP_NUM + 1))
elif [ "$PROXY_CHOICE" = "5" ]; then
  echo "  ${STEP_NUM}. Open firewall port for 0.0.0.0:${HOST_PORT}:"
  echo "     - Allow inbound TCP port ${HOST_PORT} in your cloud firewall / security list / ufw:"
  echo "       sudo ufw allow ${HOST_PORT}/tcp"
  echo "     - Note: Direct 0.0.0.0 serves plain HTTP. For public internet exposure with TLS,"
  echo "       re-run 'sh scripts/setup.sh' with a domain and option 1 (Caddy HTTPS) or 2 (Nginx UI)."
  STEP_NUM=$((STEP_NUM + 1))
fi

if [ "$PROXY_CHOICE" = "1" ]; then
  echo "  ${STEP_NUM}. Automatic HTTPS (Caddy):"
  echo "     - No manual TLS config needed. Caddy reads RECONFLOW_DOMAIN=${RECONFLOW_DOMAIN}"
  echo "       from ${OUT_FILE} and obtains Let's Encrypt certificates automatically."
  STEP_NUM=$((STEP_NUM + 1))
elif [ "$PROXY_CHOICE" = "2" ]; then
  echo "  ${STEP_NUM}. Configure your site in Nginx UI:"
  echo "     - Open http://<your-server-ip>:${NGINX_UI_HTTP_PORT}/ and finish first-run admin setup."
  echo "     - Go to Sites -> Add Site and paste ${GENERATED_NGINX_CONF:-deploy/docker/nginx-reconflow.conf.example}"
  echo "       (already configured for ${RECONFLOW_DOMAIN} -> http://reconflow:3000 with WebSocket + SSE)."
  echo "     - Enable Let's Encrypt TLS (HTTP-01 or DNS-01) for ${RECONFLOW_DOMAIN} inside Nginx UI."
  STEP_NUM=$((STEP_NUM + 1))
elif [ "$PROXY_CHOICE" = "4" ]; then
  echo "  ${STEP_NUM}. Configure your existing reverse proxy:"
  echo "     - Proxy https://${RECONFLOW_DOMAIN} -> http://127.0.0.1:${HOST_PORT}"
  echo "     - Enable WebSocket upgrades on /agent/connect and disable proxy buffering on /api/.../stream"
  echo "       (ready-to-use Nginx example generated at ${GENERATED_NGINX_CONF:-deploy/docker/nginx-reconflow.conf.example})."
  STEP_NUM=$((STEP_NUM + 1))
fi

echo "  ${STEP_NUM}. Start the Docker stack (uses ${OUT_FILE} automatically):"
echo "     ${START_CMD}"
STEP_NUM=$((STEP_NUM + 1))

echo "  ${STEP_NUM}. First login & connect your recon server (BYOS):"
echo "     - Open ${APP_URL}/ in your browser."
if [ "$AUTH_MODE" = "password" ]; then
  echo "     - Sign in with your ADMIN_PASSWORD (stored in ${OUT_FILE})."
fi
echo "     - Copy and store your Workspace Recovery Key shown on first visit."
echo "     - Open Servers -> Add Server and run the one-line reconflow-agent installer"
echo "       on your Linux recon VPS (outbound-only WSS, zero open SSH ports needed)."
STEP_NUM=$((STEP_NUM + 1))

echo "  ${STEP_NUM}. Useful Day-2 operations commands:"
echo "     - Check containers:  docker compose ps"
echo "     - Follow app logs:   docker compose logs -f reconflow"
echo "     - Backup database:   sh scripts/backup.sh ./backups"
echo "     - Back up ${OUT_FILE} in a password manager (keeps POSTGRES_PASSWORD & MASTER_KEY safe)."
echo "========================================================================"
echo ""

print_final_footer() {
  echo ""
  echo "========================================================================"
  echo "  ReconFlow Ready — Quick Reference"
  echo "========================================================================"
  echo "  Home Page:       ${APP_URL}/"
  echo "  Health Check:    ${APP_URL}/healthz"
  if [ "$ADMIN_PASSWORD_GENERATED" = "true" ]; then
    echo "  ADMIN_PASSWORD:  ${ADMIN_PASSWORD}   <-- SAVE THIS NOW"
  fi
  echo "========================================================================"
  echo ""
}

print_failure_summary() {
  reason="$1"
  echo "" >&2
  echo "========================================================================" >&2
  echo "  ReconFlow Startup Failed" >&2
  echo "========================================================================" >&2
  echo "  Reason: ${reason}" >&2
  echo "" >&2
  echo "  Next steps:" >&2
  echo "    1. Inspect logs:  docker compose --env-file \"${OUT_FILE}\" logs --tail=80 reconflow postgres" >&2
  echo "    2. Check status:  docker compose --env-file \"${OUT_FILE}\" ps" >&2
  echo "    3. Verify ${OUT_FILE} (POSTGRES_PASSWORD / DATABASE_URL / HOST_PORT=${HOST_PORT})" >&2
  echo "    4. Retry start:   ${START_CMD}" >&2
  echo "========================================================================" >&2
  echo "" >&2
}

if [ "$NO_START" = "true" ]; then
  if [ "$ADMIN_PASSWORD_GENERATED" = "true" ]; then
    print_final_footer
  fi
  exit 0
fi

# --- Optional End-to-End Docker Launch & Live Health Check ---
if [ "$COMPOSE_AVAILABLE" = "true" ] && [ "$DAEMON_RUNNING" = "true" ]; then
  if [ ! -f "docker-compose.yml" ]; then
    err_msg "Cannot start Docker Compose: docker-compose.yml not found in $(pwd)."
    info_msg "Move ${OUT_FILE} into your ReconFlow repository root and run: ${START_CMD}"
    exit 1
  fi
  if ask_yes_no "Build and start ReconFlow with Docker Compose now?" "y"; then
    echo ""
    info_msg "Validating docker-compose.yml with ${OUT_FILE}..."
    docker compose -f "${REPO_ROOT}/docker-compose.yml" --env-file "$OUT_FILE" config --quiet
    ok_msg "Compose configuration is valid."

    info_msg "Launching containers (${START_CMD})..."
    if [ "$DB_CHOICE" = "1" ]; then
      # Start bundled PostgreSQL first so we can verify/sync the DB user password if an existing
      # `reconflow-pgdata` Docker volume was initialized earlier with a different POSTGRES_PASSWORD.
      docker compose --env-file "$OUT_FILE" up -d postgres

      info_msg "Waiting for bundled PostgreSQL to accept connections..."
      PG_ATTEMPTS=0
      PG_READY="false"
      while [ "$PG_ATTEMPTS" -lt 20 ]; do
        if docker compose --env-file "$OUT_FILE" exec -T postgres \
          sh -c 'pg_isready -U "${POSTGRES_USER:-reconflow}" -d "${POSTGRES_DB:-reconflow}"' >/dev/null 2>&1; then
          PG_READY="true"
          break
        fi
        PG_ATTEMPTS=$((PG_ATTEMPTS + 1))
        sleep 2
      done

      if [ "$PG_READY" != "true" ]; then
        err_msg "Bundled PostgreSQL did not become ready within 40s. Recent postgres logs:"
        docker compose --env-file "$OUT_FILE" logs --tail=30 postgres || true
        print_failure_summary "Bundled PostgreSQL did not become ready within 40s."
        exit 1
      fi

      # Sync the PostgreSQL role password via local Unix socket (trust auth inside container)
      # using psql stdin variables (:"pguser" / :'pw') so existing volumes never fail with SQLSTATE 28P01.
      # Note: psql only interpolates :'var' / :"var" from stdin or -f, never from -c.
      PG_SYNC_ERR=""
      if ! PG_SYNC_ERR="$(
        docker compose --env-file "$OUT_FILE" exec -T \
          -e "SYNC_PG_PASS=${POSTGRES_PASSWORD}" \
          postgres \
          sh -c 'PG_USER="${POSTGRES_USER:-reconflow}"; PG_DB="${POSTGRES_DB:-reconflow}"; exec psql -X -v ON_ERROR_STOP=1 -U "$PG_USER" -d "$PG_DB" -v pguser="$PG_USER" -v pw="$SYNC_PG_PASS" -f -' <<'SQL' 2>&1
ALTER USER :"pguser" WITH PASSWORD :'pw';
SQL
      )"; then
        err_msg "Failed to sync PostgreSQL role password with ${OUT_FILE}:"
        if [ -n "$PG_SYNC_ERR" ]; then
          printf '%s\n' "$PG_SYNC_ERR" >&2
        fi
        print_failure_summary "PostgreSQL role password sync failed before starting ReconFlow."
        exit 1
      fi
      ok_msg "Verified PostgreSQL role password matches ${OUT_FILE}."

      RECONFLOW_PREEXISTED="false"
      if [ -n "$(docker compose --env-file "$OUT_FILE" ps -q reconflow 2>/dev/null || true)" ]; then
        RECONFLOW_PREEXISTED="true"
      fi

      docker compose --env-file "$OUT_FILE" up -d --build
      if [ "$RECONFLOW_PREEXISTED" = "true" ]; then
        # Restart existing reconflow container so it immediately reconnects with the synced password
        # instead of waiting in a 28P01 crash-loop backoff.
        docker compose --env-file "$OUT_FILE" restart reconflow
      fi
    elif [ -n "$COMPOSE_PROFILES" ]; then
      docker compose --env-file "$OUT_FILE" up -d --build --no-deps reconflow "$COMPOSE_PROFILES"
    else
      docker compose --env-file "$OUT_FILE" up -d --build --no-deps reconflow
    fi

    # Wait up to 45s for /healthz on loopback
    if command -v curl >/dev/null 2>&1; then
      info_msg "Waiting for http://127.0.0.1:${HOST_PORT}/healthz ..."
      ATTEMPTS=0
      HEALTHY="false"
      while [ "$ATTEMPTS" -lt 15 ]; do
        if curl -fsS "http://127.0.0.1:${HOST_PORT}/healthz" >/dev/null 2>&1; then
          HEALTHY="true"
          break
        fi
        ATTEMPTS=$((ATTEMPTS + 1))
        sleep 3
      done
      if [ "$HEALTHY" = "true" ]; then
        ok_msg "ReconFlow is UP and healthy!"
        print_final_footer
      else
        err_msg "ReconFlow did not answer /healthz within 45s. Recent container logs:"
        docker compose --env-file "$OUT_FILE" logs --tail=40 reconflow || true
        print_failure_summary "ReconFlow did not answer http://127.0.0.1:${HOST_PORT}/healthz within 45s."
        exit 1
      fi
    else
      ok_msg "Containers started! Check readiness with: docker compose ps"
      print_final_footer
    fi
  else
    info_msg "Skipped launch. Start whenever ready with: ${START_CMD}"
    if [ "$ADMIN_PASSWORD_GENERATED" = "true" ]; then
      print_final_footer
    fi
  fi
else
  info_msg "Docker daemon not available here. Copy ${OUT_FILE} to your server and run: ${START_CMD}"
  if [ "$ADMIN_PASSWORD_GENERATED" = "true" ]; then
    print_final_footer
  fi
fi
