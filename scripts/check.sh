#!/bin/sh
# ReconFlow Server Preflight Check (POSIX sh — read-only, makes NO changes to the system)
# Usage:
#   curl -fsSL https://<host>/check.sh | sh -s -- --server https://<host> --token <token>
set -eu

SERVER_URL=""
TOKEN=""

while [ "$#" -gt 0 ]; do
  case "$1" in
    --server) SERVER_URL="${2:-}"; shift 2 ;;
    --token) TOKEN="${2:-}"; shift 2 ;;
    -h|--help)
      printf 'Usage: check.sh [--server <url> --token <token>]\n'
      exit 0
      ;;
    *) shift 1 ;;
  esac
done

OS_NAME="$(uname -s 2>/dev/null || echo unknown)"
RAW_ARCH="$(uname -m 2>/dev/null || echo unknown)"
case "$RAW_ARCH" in
  x86_64|amd64) ARCH="amd64" ;;
  aarch64|arm64) ARCH="arm64" ;;
  *) ARCH="$RAW_ARCH" ;;
esac

DISTRO="unknown"
if [ -r /etc/os-release ]; then
  DISTRO="$(awk -F= '/^PRETTY_NAME=/{gsub(/"/,"",$2); print $2; exit}' /etc/os-release 2>/dev/null || echo unknown)"
fi

IN_CONTAINER="false"
if [ -f /.dockerenv ] || grep -qaE 'docker|lxc|kubepods' /proc/1/cgroup 2>/dev/null; then
  IN_CONTAINER="true"
fi

IS_WSL="false"
if grep -qiE 'microsoft|wsl' /proc/version 2>/dev/null; then
  IS_WSL="true"
fi

INIT_SYSTEM="manual"
if [ -d /run/systemd/system ]; then
  INIT_SYSTEM="systemd"
elif command -v rc-service >/dev/null 2>&1; then
  INIT_SYSTEM="openrc"
elif [ "$IN_CONTAINER" = "true" ]; then
  INIT_SYSTEM="container"
fi

DISK_FREE_MB="0"
if command -v df >/dev/null 2>&1; then
  DISK_FREE_MB="$(df -Pm / 2>/dev/null | awk 'NR==2{print $4}' || echo 0)"
fi

RAM_TOTAL_MB="0"
if [ -r /proc/meminfo ]; then
  RAM_TOTAL_MB="$(awk '/^MemTotal:/{printf "%d", $2/1024}' /proc/meminfo 2>/dev/null || echo 0)"
fi

IS_ROOT="false"
if [ "$(id -u)" = "0" ]; then
  IS_ROOT="true"
fi

HAS_SUDO="false"
if [ "$IS_ROOT" = "true" ]; then
  HAS_SUDO="true"
elif command -v sudo >/dev/null 2>&1; then
  if sudo -n true >/dev/null 2>&1; then
    HAS_SUDO="true"
  fi
fi

OUTBOUND_HTTPS="false"
OUTBOUND_WSS="false"
PROBE_URL="${SERVER_URL:-https://github.com}"
if command -v curl >/dev/null 2>&1; then
  if curl -fsSL --max-time 8 -o /dev/null "${PROBE_URL}/healthz" 2>/dev/null || curl -fsSL --max-time 8 -o /dev/null "$PROBE_URL" 2>/dev/null; then
    OUTBOUND_HTTPS="true"
    OUTBOUND_WSS="true"
  fi
elif command -v wget >/dev/null 2>&1; then
  if wget -q -T 8 -O /dev/null "$PROBE_URL" 2>/dev/null; then
    OUTBOUND_HTTPS="true"
    OUTBOUND_WSS="true"
  fi
fi

BLOCKERS=""
WARNINGS=""

if [ "$OS_NAME" != "Linux" ]; then
  BLOCKERS="${BLOCKERS}\"Unsupported OS (${OS_NAME}). ReconFlow Agent v1 requires Linux (or WSL2 on Windows).\","
fi
if [ "$ARCH" != "amd64" ] && [ "$ARCH" != "arm64" ]; then
  BLOCKERS="${BLOCKERS}\"Unsupported CPU architecture (${RAW_ARCH}). Supported: amd64, arm64.\","
fi
if [ "$DISK_FREE_MB" -lt 500 ] 2>/dev/null; then
  WARNINGS="${WARNINGS}\"Low free disk space (${DISK_FREE_MB} MB free; recommend >= 2000 MB for recon tools and templates).\","
fi
if [ "$RAM_TOTAL_MB" -gt 0 ] && [ "$RAM_TOTAL_MB" -lt 512 ] 2>/dev/null; then
  WARNINGS="${WARNINGS}\"Low memory (${RAM_TOTAL_MB} MB RAM; recommend >= 1024 MB for nuclei/amass).\","
fi
if [ "$OUTBOUND_HTTPS" != "true" ]; then
  BLOCKERS="${BLOCKERS}\"Outbound HTTPS check failed. Check firewall or set HTTPS_PROXY.\","
fi
if [ "$IS_WSL" = "true" ] && [ "$INIT_SYSTEM" != "systemd" ]; then
  WARNINGS="${WARNINGS}\"WSL2 detected without systemd enabled. Add [boot]\\nsystemd=true to /etc/wsl.conf or run agent in user-only mode.\","
fi
if [ "$HAS_SUDO" != "true" ] && [ "$IS_ROOT" != "true" ]; then
  WARNINGS="${WARNINGS}\"Passwordless sudo not detected. You can still install in --user-only recon-only mode.\","
fi

BLOCKERS_JSON="[${BLOCKERS%,}]"
WARNINGS_JSON="[${WARNINGS%,}]"

printf '\n=== ReconFlow Server Check (Read-Only) ===\n'
printf '  OS / Distro:     %s (%s)\n' "$OS_NAME" "$DISTRO"
printf '  Architecture:    %s\n' "$ARCH"
printf '  Init system:     %s (container=%s, wsl=%s)\n' "$INIT_SYSTEM" "$IN_CONTAINER" "$IS_WSL"
printf '  Disk free (/):   %s MB\n' "$DISK_FREE_MB"
printf '  RAM total:       %s MB\n' "$RAM_TOTAL_MB"
printf '  Privileges:      root=%s, passwordless_sudo=%s\n' "$IS_ROOT" "$HAS_SUDO"
printf '  Outbound HTTPS:  %s\n' "$OUTBOUND_HTTPS"
printf '==========================================\n'

if [ -n "$SERVER_URL" ] && [ -n "$TOKEN" ]; then
  CLEAN_SERVER="$(printf '%s' "$SERVER_URL" | sed 's:/*$::')"
  DISTRO_ESC="$(printf '%s' "$DISTRO" | sed 's/"/\\"/g')"
  PAYLOAD="$(printf '{"token":"%s","os":"%s","distro":"%s","arch":"%s","initSystem":"%s","diskFreeMb":%s,"ramTotalMb":%s,"outboundHttpsOk":%s,"outboundWssOk":%s,"hasSudo":%s,"isRoot":%s,"inContainer":%s,"isWsl":%s,"blockers":%s,"warnings":%s}' \
    "$TOKEN" "$OS_NAME" "$DISTRO_ESC" "$ARCH" "$INIT_SYSTEM" "$DISK_FREE_MB" "$RAM_TOTAL_MB" \
    "$OUTBOUND_HTTPS" "$OUTBOUND_WSS" "$HAS_SUDO" "$IS_ROOT" "$IN_CONTAINER" "$IS_WSL" \
    "$BLOCKERS_JSON" "$WARNINGS_JSON")"

  if command -v curl >/dev/null 2>&1; then
    if curl -fsSL --max-time 10 -X POST -H 'Content-Type: application/json' -d "$PAYLOAD" "${CLEAN_SERVER}/api/agent/preflight" >/dev/null 2>&1; then
      printf 'Preflight report sent to ReconFlow wizard.\n'
    else
      printf 'Note: could not upload preflight report to %s (check token or HTTPS).\n' "$CLEAN_SERVER" >&2
    fi
  fi
fi
