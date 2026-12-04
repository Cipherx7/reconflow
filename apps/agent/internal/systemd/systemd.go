package systemd

import "fmt"

// RenderSystemdUnit returns the least-privilege hardened systemd service unit for reconflow-agent.
func RenderSystemdUnit(binPath, configPath, stateDir, user string) string {
	return fmt.Sprintf(`[Unit]
Description=ReconFlow Outbound Recon Agent
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=%s
Group=%s
ExecStart=%s run --config %s
Restart=always
RestartSec=5
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectControlGroups=yes
RestrictSUIDSGID=yes
ReadWritePaths=%s
MemoryMax=1G
CPUQuota=150%%
TasksMax=256

[Install]
WantedBy=multi-user.target
`, user, user, binPath, configPath, stateDir)
}

// RenderSudoersRule returns the narrow sudoers drop-in permitting ONLY the root-owned fixed-recipe install-helper.
// Used ONLY when the user explicitly selects "allow-installs" mode.
func RenderSudoersRule(user, helperPath string) string {
	return fmt.Sprintf("# ReconFlow agent fixed-recipe installer (no arbitrary commands)\n%s ALL=(root) NOPASSWD: %s install-base, %s install-go, %s install-uv\n",
		user, helperPath, helperPath, helperPath)
}

// RenderInstallHelperScript returns the root-owned (0755) fixed-recipe helper script
// installed at /usr/local/lib/reconflow/install-helper when allow-installs mode is chosen.
func RenderInstallHelperScript() string {
	return `#!/bin/sh
set -eu

ACTION="${1:-}"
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
    ARCH="$(uname -m)"
    case "$ARCH" in
      x86_64|amd64) GOARCH="amd64" ;;
      aarch64|arm64) GOARCH="arm64" ;;
      *) echo "Unsupported arch: $ARCH" >&2; exit 1 ;;
    esac
    GO_JSON="$(curl -fsSL 'https://go.dev/dl/?mode=json')"
    GO_VER="$(printf '%s' "$GO_JSON" | grep -oE '"version":[[:space:]]*"go[0-9]+\.[0-9]+(\.[0-9]+)?"' | head -n1 | cut -d'"' -f4)"
    TARBALL="${GO_VER}.linux-${GOARCH}.tar.gz"
    TMPDIR="$(mktemp -d)"
    trap 'rm -rf "$TMPDIR"' EXIT
    curl -fsSL "https://go.dev/dl/${TARBALL}" -o "${TMPDIR}/${TARBALL}"
    rm -rf /usr/local/go
    tar -C /usr/local -xzf "${TMPDIR}/${TARBALL}"
    ln -sf /usr/local/go/bin/go /usr/local/bin/go
    ;;
  install-uv)
    curl -fsSL https://astral.sh/uv/install.sh | env UV_INSTALL_DIR=/usr/local/bin sh
    ;;
  *)
    echo "Unknown install-helper action: $ACTION" >&2
    exit 2
    ;;
esac
`
}
