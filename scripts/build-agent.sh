#!/bin/sh
# Build multi-arch self-hosted reconflow-agent binaries into dist/agent-releases/
# (Docker builds run this automatically inside the Go agent-builder stage.)
set -eu

AGENT_VERSION="${RECONFLOW_AGENT_VERSION:-v0.1.0}"
ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
OUT_DIR="${ROOT_DIR}/dist/agent-releases/agent-${AGENT_VERSION}"

if ! command -v go >/dev/null 2>&1; then
  printf 'Error: Go toolchain not found. Install Go 1.24+ or use "docker compose up -d --build".\n' >&2
  exit 1
fi

mkdir -p "$OUT_DIR"
printf 'Building reconflow-agent %s for linux/amd64 and linux/arm64...\n' "$AGENT_VERSION"

(
  cd "${ROOT_DIR}/apps/agent"
  CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -trimpath -ldflags="-s -w" \
    -o "${OUT_DIR}/reconflow-agent_linux_amd64" ./cmd/reconflow-agent
  CGO_ENABLED=0 GOOS=linux GOARCH=arm64 go build -trimpath -ldflags="-s -w" \
    -o "${OUT_DIR}/reconflow-agent_linux_arm64" ./cmd/reconflow-agent
)

(
  cd "$OUT_DIR"
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum reconflow-agent_linux_amd64 reconflow-agent_linux_arm64 > SHA256SUMS
  else
    shasum -a 256 reconflow-agent_linux_amd64 reconflow-agent_linux_arm64 > SHA256SUMS
  fi
)

printf 'Ready: %s\n' "$OUT_DIR"
ls -lh "$OUT_DIR"
