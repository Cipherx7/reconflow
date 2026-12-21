#!/bin/sh
# ReconFlow Kali Toolbox helper CLI (non-root, read-only friendly).
# Usage:
#   reconflow-tools --list     Print embedded JSON tool manifest
#   reconflow-tools --health   Container health check
set -eu

MANIFEST="/etc/reconflow/tool-manifest.json"
DATA_DIR="${RECONFLOW_DATA_DIR:-/data}"

case "${1:---list}" in
  --list)
    if [ ! -f "$MANIFEST" ]; then
      printf '{"error":"tool manifest missing"}\n' >&2
      exit 1
    fi
    cat "$MANIFEST"
    ;;
  --health)
    if [ ! -x /usr/local/bin/reconflow-agent ]; then
      printf 'reconflow-agent binary missing\n' >&2
      exit 1
    fi
    if [ ! -f "$MANIFEST" ]; then
      printf 'tool manifest missing\n' >&2
      exit 1
    fi
    if [ ! -d "$DATA_DIR" ] || [ ! -w "$DATA_DIR" ]; then
      printf 'data dir %s is not writable\n' "$DATA_DIR" >&2
      exit 1
    fi
    # Check agent process is running
    if command -v pgrep >/dev/null 2>&1; then
      pgrep -f 'reconflow-agent' >/dev/null 2>&1 || exit 1
    fi
    printf 'ok\n'
    ;;
  *)
    printf 'Usage: reconflow-tools [--list|--health]\n' >&2
    exit 2
    ;;
esac
