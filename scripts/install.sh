#!/bin/sh
# ReconFlow Outbound Agent Installer (POSIX sh — idempotent, verifies SHA-256 checksums)
# Usage:
#   curl -fsSL https://<host>/install.sh | sh -s -- --server https://<host> --token <token> --trust-key <sha256:...> --mode recon-only
set -eu

SERVER_URL=""
TOKEN=""
TRUST_KEY=""
MODE="recon-only"
AGENT_VERSION="${RECONFLOW_AGENT_VERSION:-v0.1.0}"
RELEASE_BASE="${RECONFLOW_AGENT_RELEASE_BASE:-}"
USER_ONLY="false"
DRY_RUN="false"
DO_UNINSTALL="false"

while [ "$#" -gt 0 ]; do
  case "$1" in
    --server) SERVER_URL="${2:-}"; shift 2 ;;
    --token) TOKEN="${2:-}"; shift 2 ;;
    --trust-key) TRUST_KEY="${2:-}"; shift 2 ;;
    --mode) MODE="${2:-recon-only}"; shift 2 ;;
    --version) AGENT_VERSION="${2:-v0.1.0}"; shift 2 ;;
    --release-base) RELEASE_BASE="${2:-}"; shift 2 ;;
    --user-only) USER_ONLY="true"; shift 1 ;;
    --dry-run) DRY_RUN="true"; shift 1 ;;
    --uninstall) DO_UNINSTALL="true"; shift 1 ;;
    -h|--help)
      printf 'ReconFlow Agent Installer\n'
      printf 'Flags:\n'
      printf '  --server <url>       ReconFlow base URL (https://...)\n'
      printf '  --token <token>      One-time enrollment token\n'
      printf '  --trust-key <fp>     Expected workspace signing key fingerprint (sha256:...)\n'
      printf '  --mode <mode>        recon-only (default) or allow-installs\n'
      printf '  --version <ver>      Agent release version (default: %s)\n' "$AGENT_VERSION"
      printf '  --user-only          Install in current user home directory without root\n'
      printf '  --dry-run            Show planned actions without modifying the system\n'
      printf '  --uninstall          Remove the agent service, config, and helper\n'
      exit 0
      ;;
    *)
      printf 'Unknown argument: %s\n' "$1" >&2
      exit 2
      ;;
  esac
done

if [ "$DO_UNINSTALL" = "true" ]; then
  if command -v reconflow-agent >/dev/null 2>&1; then
    exec reconflow-agent uninstall
  fi
  printf 'Stopping service and cleaning up reconflow-agent files...\n'
  if command -v systemctl >/dev/null 2>&1; then
    systemctl disable --now reconflow-agent >/dev/null 2>&1 || true
    rm -f /etc/systemd/system/reconflow-agent.service
    systemctl daemon-reload >/dev/null 2>&1 || true
  fi
  rm -f /etc/sudoers.d/reconflow-agent /usr/local/lib/reconflow/install-helper /usr/local/bin/reconflow-agent
  rm -rf /etc/reconflow-agent /var/lib/reconflow-agent
  printf 'Uninstalled reconflow-agent.\n'
  exit 0
fi

OS_NAME="$(uname -s 2>/dev/null || echo unknown)"
if [ "$OS_NAME" != "Linux" ]; then
  printf 'Error: ReconFlow Agent v1 supports Linux (and Windows WSL2). Detected: %s\n' "$OS_NAME" >&2
  exit 1
fi

RAW_ARCH="$(uname -m 2>/dev/null || echo unknown)"
case "$RAW_ARCH" in
  x86_64|amd64) GOARCH="amd64" ;;
  aarch64|arm64) GOARCH="arm64" ;;
  *)
    printf 'Error: Unsupported architecture %s (supported: amd64, arm64).\n' "$RAW_ARCH" >&2
    exit 1
    ;;
esac

if [ "$MODE" != "recon-only" ] && [ "$MODE" != "allow-installs" ]; then
  printf 'Error: --mode must be recon-only or allow-installs (got: %s)\n' "$MODE" >&2
  exit 2
fi

if [ -z "$SERVER_URL" ] || [ -z "$TOKEN" ]; then
  printf 'Error: --server and --token are required.\n' >&2
  exit 2
fi

CLEAN_SERVER="$(printf '%s' "$SERVER_URL" | sed 's:/*$::')"
if [ -z "$RELEASE_BASE" ]; then
  RELEASE_BASE="${CLEAN_SERVER}/downloads/agent"
fi

# Determine privilege & install paths
IS_ROOT="false"
if [ "$(id -u)" = "0" ]; then
  IS_ROOT="true"
elif [ "$USER_ONLY" != "true" ] && command -v sudo >/dev/null 2>&1; then
  if [ -f "$0" ]; then
    printf 'Elevating via sudo for system-wide service installation (use --user-only to avoid sudo)...\n'
    exec sudo -E sh "$0" --server "$CLEAN_SERVER" --token "$TOKEN" --trust-key "$TRUST_KEY" --mode "$MODE" --version "$AGENT_VERSION" --release-base "$RELEASE_BASE"
  else
    printf 'Note: Running via piped stdin without root; installing in --user-only mode.\n'
    printf '      (For a system-wide systemd service, re-run with "curl ... | sudo sh -s -- ...".)\n'
    USER_ONLY="true"
  fi
fi

if [ "$IS_ROOT" = "true" ] && [ "$USER_ONLY" != "true" ]; then
  BIN_DIR="/usr/local/bin"
  CFG_DIR="/etc/reconflow-agent"
  STATE_DIR="/var/lib/reconflow-agent"
  RUN_USER="reconflow-agent"
else
  USER_ONLY="true"
  BIN_DIR="${HOME}/.local/bin"
  CFG_DIR="${HOME}/.config/reconflow-agent"
  STATE_DIR="${HOME}/.local/share/reconflow-agent"
  RUN_USER="$(id -un)"
fi

ASSET="reconflow-agent_linux_${GOARCH}"
DOWNLOAD_DIR="${RELEASE_BASE%/}/agent-${AGENT_VERSION}"

printf '\n=== ReconFlow Agent Installer Plan ===\n'
printf '  Server URL:      %s\n' "$CLEAN_SERVER"
printf '  Permission mode: %s\n' "$MODE"
printf '  Install scope:   %s (user=%s)\n' "$([ "$USER_ONLY" = "true" ] && echo "user-only" || echo "system service")" "$RUN_USER"
printf '  Binary target:   %s/reconflow-agent\n' "$BIN_DIR"
printf '  Config path:     %s/config.json (mode 0600)\n' "$CFG_DIR"
printf '  State directory: %s\n' "$STATE_DIR"
printf '  Download source: %s/%s\n' "$DOWNLOAD_DIR" "$ASSET"
if [ -n "$TRUST_KEY" ]; then
  printf '  Trust key FP:    %s\n' "$TRUST_KEY"
fi
printf '======================================\n\n'

if [ "$DRY_RUN" = "true" ]; then
  printf '[dry-run] No changes were made.\n'
  exit 0
fi

fetch_url() {
  src="$1"
  dst="$2"
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL --retry 2 --max-time 60 "$src" -o "$dst"
  elif command -v wget >/dev/null 2>&1; then
    wget -q -T 60 -O "$dst" "$src"
  else
    printf 'Error: neither curl nor wget is installed.\n' >&2
    exit 1
  fi
}

sha256_file() {
  target="$1"
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$target" | awk '{print $1}'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$target" | awk '{print $1}'
  else
    printf 'Error: sha256sum/shasum not found; refusing to install unverified binary.\n' >&2
    exit 1
  fi
}

TMPDIR="$(mktemp -d)"
trap 'rm -rf "$TMPDIR"' EXIT

# Verify the ReconFlow server URL is reachable from this machine before downloading
if ! fetch_url "${CLEAN_SERVER}/healthz" "${TMPDIR}/healthz" 2>/dev/null; then
  printf '\nError: This server cannot reach ReconFlow at %s/healthz\n' "$CLEAN_SERVER" >&2
  printf 'Why this happens:\n' >&2
  printf '  - If ReconFlow is bound to 127.0.0.1 / localhost, only the ReconFlow host itself can reach it.\n' >&2
  printf '  - If ReconFlow uses a private LAN IP (10.x, 192.168.x, 172.16-31.x), an external VPS cannot route to it.\n' >&2
  printf 'How to fix:\n' >&2
  printf '  1. Expose ReconFlow via a public domain (sh scripts/setup.sh -> Caddy / Nginx UI) or Cloudflare Tunnel.\n' >&2
  printf '  2. Join both machines to the same Tailscale / WireGuard VPN and use the VPN IP.\n' >&2
  printf '  3. Or open a reverse SSH tunnel from the ReconFlow host: ssh -N -R 5050:127.0.0.1:5050 user@this-server\n' >&2
  exit 1
fi

printf 'Downloading %s and SHA256SUMS from %s...\n' "$ASSET" "$DOWNLOAD_DIR"
if ! fetch_url "${DOWNLOAD_DIR}/SHA256SUMS" "${TMPDIR}/SHA256SUMS" 2>/dev/null; then
  printf '\nError: Could not download %s/SHA256SUMS.\n' "$DOWNLOAD_DIR" >&2
  printf 'If this is a self-hosted ReconFlow instance, ensure agent binaries are bundled:\n' >&2
  printf '  - Docker: run "docker compose up -d --build" on your ReconFlow host.\n' >&2
  printf '  - Bare metal: run "sh scripts/build-agent.sh" inside the ReconFlow repo.\n' >&2
  exit 1
fi
if ! fetch_url "${DOWNLOAD_DIR}/${ASSET}" "${TMPDIR}/${ASSET}" 2>/dev/null; then
  printf '\nError: Could not download agent binary %s/%s.\n' "$DOWNLOAD_DIR" "$ASSET" >&2
  exit 1
fi

EXPECTED_SHA="$(awk -v f="$ASSET" '{name=$2; sub(/^\*/,"",name); if(name==f){print $1; exit}}' "${TMPDIR}/SHA256SUMS")"
if [ -z "$EXPECTED_SHA" ]; then
  printf 'Error: %s not listed in SHA256SUMS. Aborting.\n' "$ASSET" >&2
  exit 1
fi

ACTUAL_SHA="$(sha256_file "${TMPDIR}/${ASSET}")"
if [ "$ACTUAL_SHA" != "$EXPECTED_SHA" ]; then
  printf 'SECURITY ABORT: SHA-256 mismatch!\n  Expected: %s\n  Actual:   %s\n' "$EXPECTED_SHA" "$ACTUAL_SHA" >&2
  exit 1
fi
printf 'SHA-256 checksum verified: %s\n' "$ACTUAL_SHA"

# Optional cosign signature verification if cosign is available
if command -v cosign >/dev/null 2>&1; then
  if fetch_url "${DOWNLOAD_DIR}/SHA256SUMS.sig" "${TMPDIR}/SHA256SUMS.sig" 2>/dev/null && \
     fetch_url "${DOWNLOAD_DIR}/SHA256SUMS.pem" "${TMPDIR}/SHA256SUMS.pem" 2>/dev/null; then
    cosign verify-blob \
      --signature "${TMPDIR}/SHA256SUMS.sig" \
      --certificate "${TMPDIR}/SHA256SUMS.pem" \
      --certificate-oidc-issuer "https://token.actions.githubusercontent.com" \
      --certificate-identity-regexp "https://github.com/.+/reconflow/.+" \
      "${TMPDIR}/SHA256SUMS"
    printf 'Cosign signature verified.\n'
  fi
fi

mkdir -p "$BIN_DIR" "$CFG_DIR" "$STATE_DIR"
chmod 700 "$CFG_DIR" "$STATE_DIR"
install -m 755 "${TMPDIR}/${ASSET}" "${BIN_DIR}/reconflow-agent"

if [ "$USER_ONLY" != "true" ]; then
  if ! id "$RUN_USER" >/dev/null 2>&1; then
    if command -v useradd >/dev/null 2>&1; then
      useradd --system --home-dir "$STATE_DIR" --shell /usr/sbin/nologin "$RUN_USER"
    elif command -v adduser >/dev/null 2>&1; then
      adduser -S -H -h "$STATE_DIR" -s /sbin/nologin "$RUN_USER"
    fi
  fi
  chown -R "${RUN_USER}:${RUN_USER}" "$CFG_DIR" "$STATE_DIR"
fi

# Enroll agent with one-time token & pinned --trust-key fingerprint
ENROLL_ARGS="enroll --server ${CLEAN_SERVER} --token ${TOKEN} --mode ${MODE} --config ${CFG_DIR}/config.json --state-dir ${STATE_DIR}"
if [ -n "$TRUST_KEY" ]; then
  ENROLL_ARGS="${ENROLL_ARGS} --trust-key ${TRUST_KEY}"
fi

# shellcheck disable=SC2086
"${BIN_DIR}/reconflow-agent" $ENROLL_ARGS
chmod 600 "${CFG_DIR}/config.json" "${STATE_DIR}/agent.ed25519.key"
if [ "$USER_ONLY" != "true" ]; then
  chown -R "${RUN_USER}:${RUN_USER}" "$CFG_DIR" "$STATE_DIR"
fi

# Optional fixed-recipe root install helper when --mode allow-installs
if [ "$USER_ONLY" != "true" ] && [ "$MODE" = "allow-installs" ]; then
  mkdir -p /usr/local/lib/reconflow
  cat > /usr/local/lib/reconflow/install-helper <<'EOF_HELPER'
#!/bin/sh
# ReconFlow fixed-recipe root helper (strict allowlist — never accepts arbitrary commands)
set -eu
ACTION="${1:-}"
TOOL="${2:-}"

ensure_system_env() {
  mkdir -p /etc/profile.d
  cat > /etc/profile.d/go.sh <<'EOF_GO_PATH'
# Added by ReconFlow (standard Go and recon tool locations)
export PATH="/usr/local/go/bin:/usr/local/bin:$HOME/go/bin:$HOME/.local/bin:$PATH"
EOF_GO_PATH
  chmod 644 /etc/profile.d/go.sh
}

verify_tool_in_env() {
  NAME="$1"
  EXPECTED="/usr/local/bin/${NAME}"
  ensure_system_env
  RESOLVED="$(sh -lc "command -v ${NAME} 2>/dev/null" || true)"
  if [ "$RESOLVED" = "$EXPECTED" ]; then
    printf '[OK] Environment PATH check: %s resolved at %s\n' "$NAME" "$RESOLVED"
  elif [ -n "$RESOLVED" ]; then
    printf '[WARN] Environment PATH check: %s resolves to %s instead of %s (check PATH order)\n' "$NAME" "$RESOLVED" "$EXPECTED"
  else
    printf '[WARN] Environment PATH check: %s not found in default login PATH (installed at %s; ensure /usr/local/bin is in PATH)\n' "$NAME" "$EXPECTED"
  fi
}

ensure_go() {
  ensure_system_env
  if [ -x /usr/local/go/bin/go ]; then
    return 0
  fi
  ARCH="$(uname -m)"
  case "$ARCH" in
    x86_64|amd64) GOARCH="amd64" ;;
    aarch64|arm64) GOARCH="arm64" ;;
    *) printf 'Unsupported architecture: %s\n' "$ARCH" >&2; exit 1 ;;
  esac
  GO_JSON="$(curl -fsSL 'https://go.dev/dl/?mode=json')"
  GO_VER="$(printf '%s' "$GO_JSON" | grep -oE '"version":[[:space:]]*"go[0-9]+\.[0-9]+(\.[0-9]+)?"' | head -n1 | cut -d'"' -f4)"
  TARBALL="${GO_VER}.linux-${GOARCH}.tar.gz"
  T="$(mktemp -d)"
  trap 'rm -rf "$T"' EXIT
  curl -fsSL "https://go.dev/dl/${TARBALL}" -o "${T}/${TARBALL}"
  rm -rf /usr/local/go
  tar -C /usr/local -xzf "${T}/${TARBALL}"
  ln -sf /usr/local/go/bin/go /usr/local/bin/go
  ensure_system_env
}

ensure_uv() {
  if [ -x /usr/local/bin/uv ]; then
    return 0
  fi
  UV_DL_TMP="$(mktemp -d)"
  mkdir -p "${UV_DL_TMP}/cache"
  if ! curl -fsSL https://astral.sh/uv/install.sh | env HOME="$UV_DL_TMP" XDG_CACHE_HOME="${UV_DL_TMP}/cache" UV_INSTALL_DIR=/usr/local/bin UV_NO_MODIFY_PATH=1 sh; then
    rm -rf "$UV_DL_TMP"
    exit 1
  fi
  rm -rf "$UV_DL_TMP"
  chmod 755 /usr/local/bin/uv
}

install_go_tool() {
  NAME="$1"
  PKG="$2"
  CGO_VAL="$3"
  ensure_go
  BUILD_DIR="$(mktemp -d)"
  trap 'rm -rf "$BUILD_DIR"' EXIT
  mkdir -p "${BUILD_DIR}/home" "${BUILD_DIR}/gopath" "${BUILD_DIR}/gocache"
  env HOME="${BUILD_DIR}/home" \
    XDG_CACHE_HOME="${BUILD_DIR}/gocache" \
    PATH="/usr/local/go/bin:/usr/local/bin:/usr/bin:/bin" \
    GOBIN="$BUILD_DIR" \
    GOPATH="${BUILD_DIR}/gopath" \
    GOCACHE="${BUILD_DIR}/gocache" \
    CGO_ENABLED="$CGO_VAL" \
    /usr/local/go/bin/go install -v "$PKG"
  TARGET="/usr/local/bin/${NAME}"
  if [ -d "$TARGET" ] && [ ! -L "$TARGET" ]; then
    rm -rf "$TARGET"
  fi
  install -m 0755 "${BUILD_DIR}/${NAME}" "${TARGET}.tmp.$$"
  mv -f "${TARGET}.tmp.$$" "$TARGET"
  verify_tool_in_env "$NAME"
}

install_uv_repo_tool() {
  NAME="$1"
  REPO="$2"
  ENTRY="$3"
  ensure_uv
  DEST="/opt/${NAME}"
  UV_TMP="$(mktemp -d)"
  trap 'rm -rf "$UV_TMP"' EXIT
  mkdir -p /opt/uv-python /opt/uv-data "${UV_TMP}/cache" "${UV_TMP}/home"
  if [ -d "${DEST}/.git" ]; then
    env HOME="${UV_TMP}/home" git -C "$DEST" pull --ff-only
  else
    rm -rf "$DEST"
    env HOME="${UV_TMP}/home" git clone --depth 1 "$REPO" "$DEST"
  fi
  (cd "$DEST" && env \
    HOME="${UV_TMP}/home" \
    XDG_CACHE_HOME="${UV_TMP}/cache" \
    XDG_DATA_HOME="/opt/uv-data" \
    UV_CACHE_DIR="${UV_TMP}/cache" \
    UV_PYTHON_INSTALL_DIR="/opt/uv-python" \
    /usr/local/bin/uv sync)
  chmod -R a+rX /opt/uv-python /opt/uv-data "$DEST" 2>/dev/null || true
  TARGET="/usr/local/bin/${NAME}"
  if [ -d "$TARGET" ] && [ ! -L "$TARGET" ]; then
    rm -rf "$TARGET"
  fi
  cat > "${TARGET}.tmp.$$" <<EOF_LAUNCH
#!/bin/sh
if [ -x "/opt/${NAME}/.venv/bin/${ENTRY}" ]; then
  exec "/opt/${NAME}/.venv/bin/${ENTRY}" "\$@"
fi
exec env UV_CACHE_DIR="\${TMPDIR:-/tmp}/reconflow-uv-cache-\$(id -u)" UV_PYTHON_INSTALL_DIR="/opt/uv-python" /usr/local/bin/uv run --no-sync --project /opt/${NAME} ${ENTRY} "\$@"
EOF_LAUNCH
  chmod 0755 "${TARGET}.tmp.$$"
  mv -f "${TARGET}.tmp.$$" "$TARGET"
  verify_tool_in_env "$NAME"
}

case "$ACTION" in
  install-base)
    if command -v apt-get >/dev/null 2>&1; then
      DEBIAN_FRONTEND=noninteractive apt-get update -qq
      DEBIAN_FRONTEND=noninteractive apt-get install -y -qq ca-certificates curl git tar gzip unzip libpcap-dev
    elif command -v dnf >/dev/null 2>&1; then
      dnf install -y -q ca-certificates curl git tar gzip unzip libpcap-devel
    elif command -v pacman >/dev/null 2>&1; then
      pacman -Sy --noconfirm --needed ca-certificates curl git tar gzip unzip libpcap
    elif command -v apk >/dev/null 2>&1; then
      apk add --no-cache ca-certificates curl git tar gzip unzip libpcap-dev
    fi
    ;;
  install-go)
    ensure_go
    ;;
  install-uv)
    ensure_uv
    ;;
  install-tool)
    case "$TOOL" in
      subfinder) install_go_tool subfinder "github.com/projectdiscovery/subfinder/v2/cmd/subfinder@latest" "1" ;;
      nuclei)    install_go_tool nuclei    "github.com/projectdiscovery/nuclei/v3/cmd/nuclei@latest"       "1" ;;
      httpx)     install_go_tool httpx     "github.com/projectdiscovery/httpx/cmd/httpx@latest"            "1" ;;
      gau)       install_go_tool gau       "github.com/lc/gau/v2/cmd/gau@latest"                           "1" ;;
      amass)     install_go_tool amass     "github.com/owasp-amass/amass/v5/cmd/amass@main"                "0" ;;
      dnsrecon)     install_uv_repo_tool dnsrecon     "https://github.com/darkoperator/dnsrecon.git"   "dnsrecon" ;;
      theHarvester) install_uv_repo_tool theHarvester "https://github.com/laramies/theHarvester.git"   "theHarvester" ;;
      *) printf 'Tool %s is not allowlisted\n' "$TOOL" >&2; exit 2 ;;
    esac
    ;;
  uninstall-tool)
    case "$TOOL" in
      subfinder|nuclei|httpx|gau|amass)
        rm -f "/usr/local/bin/${TOOL}"
        ;;
      dnsrecon|theHarvester)
        rm -f "/usr/local/bin/${TOOL}"
        rm -rf "/opt/${TOOL}"
        ;;
      *) printf 'Tool %s is not allowlisted\n' "$TOOL" >&2; exit 2 ;;
    esac
    ;;
  cleanup-legacy)
    case "$TOOL" in
      subfinder|nuclei|httpx|gau|amass|dnsrecon|theHarvester)
        rm -f "/var/lib/reconflow-agent/bin/${TOOL}"
        rm -rf "/var/lib/reconflow-agent/uv-tools/${TOOL}"
        ;;
      *) printf 'Tool %s is not allowlisted\n' "$TOOL" >&2; exit 2 ;;
    esac
    ;;
  *)
    printf 'Unknown install-helper action: %s\n' "$ACTION" >&2
    exit 2
    ;;
esac
EOF_HELPER
  chmod 755 /usr/local/lib/reconflow/install-helper
  chown root:root /usr/local/lib/reconflow/install-helper
  if [ -d /etc/sudoers.d ]; then
    H="/usr/local/lib/reconflow/install-helper"
    cat > /etc/sudoers.d/reconflow-agent <<EOF_SUDO
# ReconFlow fixed-recipe installer (no arbitrary commands, no wildcards)
${RUN_USER} ALL=(root) NOPASSWD: ${H} install-base, ${H} install-go, ${H} install-uv, \\
  ${H} install-tool subfinder, ${H} install-tool nuclei, ${H} install-tool httpx, ${H} install-tool gau, ${H} install-tool amass, ${H} install-tool dnsrecon, ${H} install-tool theHarvester, \\
  ${H} uninstall-tool subfinder, ${H} uninstall-tool nuclei, ${H} uninstall-tool httpx, ${H} uninstall-tool gau, ${H} uninstall-tool amass, ${H} uninstall-tool dnsrecon, ${H} uninstall-tool theHarvester, \\
  ${H} cleanup-legacy subfinder, ${H} cleanup-legacy nuclei, ${H} cleanup-legacy httpx, ${H} cleanup-legacy gau, ${H} cleanup-legacy amass, ${H} cleanup-legacy dnsrecon, ${H} cleanup-legacy theHarvester
EOF_SUDO
    chmod 440 /etc/sudoers.d/reconflow-agent
  fi
  if ! command -v uv >/dev/null 2>&1 && [ ! -x /usr/local/bin/uv ]; then
    printf 'Pre-installing uv (Python tool runtime) into /usr/local/bin...\n'
    if ! /usr/local/lib/reconflow/install-helper install-uv >/dev/null 2>&1; then
      printf 'Note: uv pre-install skipped; agent will invoke install-helper install-uv when needed.\n'
    fi
  fi
fi

# Start hardened systemd service when available
# recon-only keeps NoNewPrivileges=yes + ProtectSystem=strict;
# allow-installs permits sudo to ONLY the fixed-recipe root-owned install-helper.
if [ "$USER_ONLY" != "true" ] && [ -d /run/systemd/system ] && command -v systemctl >/dev/null 2>&1; then
  if [ "$MODE" = "allow-installs" ]; then
    NO_NEW_PRIVS="no"
    # allow-installs invokes root-owned install-helper to write /usr/local/bin, /usr/local/go,
    # /opt, /etc/profile.d, and system packages (apt/dnf); ProtectSystem=full/strict would
    # mount /usr and /etc read-only even for sudo/root. The agent user itself remains unprivileged.
    PROTECT_SYS="no"
    RESTRICT_SUID="no"
  else
    NO_NEW_PRIVS="yes"
    PROTECT_SYS="strict"
    RESTRICT_SUID="yes"
  fi
  cat > /etc/systemd/system/reconflow-agent.service <<EOF_UNIT
[Unit]
Description=ReconFlow Outbound Recon Agent
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=${RUN_USER}
Group=${RUN_USER}
ExecStart=${BIN_DIR}/reconflow-agent run --config ${CFG_DIR}/config.json
Restart=always
RestartSec=5
NoNewPrivileges=${NO_NEW_PRIVS}
ProtectSystem=${PROTECT_SYS}
ProtectHome=read-only
PrivateTmp=yes
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectControlGroups=yes
RestrictSUIDSGID=${RESTRICT_SUID}
ReadWritePaths=${STATE_DIR}
MemoryMax=2G
CPUQuota=150%
TasksMax=256

[Install]
WantedBy=multi-user.target
EOF_UNIT
  systemctl daemon-reload
  systemctl enable --now reconflow-agent
  printf '\nreconflow-agent systemd service is active and connecting to ReconFlow!\n'
else
  printf '\nInstalled %s/reconflow-agent.\n' "$BIN_DIR"
  printf 'Start it in the foreground (or with your init manager):\n'
  printf '  %s/reconflow-agent run --config %s/config.json\n' "$BIN_DIR" "$CFG_DIR"
fi

