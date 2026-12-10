package systemd

import (
	"fmt"
	"strings"
)

// RenderSystemdUnit returns the least-privilege hardened systemd service unit for reconflow-agent.
// Keeps NoNewPrivileges=yes and ProtectSystem=strict in recon-only mode.
func RenderSystemdUnit(binPath, configPath, stateDir, user string) string {
	return RenderSystemdUnitForMode(binPath, configPath, stateDir, user, "recon-only")
}

// RenderSystemdUnitForMode renders a hardened systemd unit tailored to agent mode.
// In allow-installs mode, NoNewPrivileges=no permits sudo elevation exclusively to the
// root-owned fixed-recipe /usr/local/lib/reconflow/install-helper.
func RenderSystemdUnitForMode(binPath, configPath, stateDir, user, mode string) string {
	noNewPrivs := "yes"
	protectSystem := "strict"
	restrictSUID := "yes"
	if mode == "allow-installs" {
		noNewPrivs = "no"
		// allow-installs invokes root-owned install-helper to write /usr/local/bin, /usr/local/go,
		// /opt, /etc/profile.d, and system packages (apt/dnf); ProtectSystem=full/strict would
		// mount /usr and /etc read-only even for sudo/root. The agent user itself remains unprivileged.
		protectSystem = "no"
		restrictSUID = "no"
	}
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
NoNewPrivileges=%s
ProtectSystem=%s
ProtectHome=read-only
PrivateTmp=yes
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectControlGroups=yes
RestrictSUIDSGID=%s
ReadWritePaths=%s
MemoryMax=2G
CPUQuota=150%%
TasksMax=256

[Install]
WantedBy=multi-user.target
`, user, user, binPath, configPath, noNewPrivs, protectSystem, restrictSUID, stateDir)
}

var helperAllowlistedTools = []string{
	"subfinder", "nuclei", "httpx", "gau", "amass", "dnsrecon", "theHarvester",
	"dnsx", "assetfinder", "chaos", "bbot", "waybackurls", "waymore", "paramspider",
	"katana", "uro", "gf", "unfurl", "arjun", "subjs", "getJS", "linkfinder",
	"secretfinder", "webanalyze", "wafw00f", "naabu", "nmap", "gowitness",
	"subzy", "socialhunter", "nikto", "cloud_enum", "s3scanner",
}

// RenderSudoersRule returns the narrow sudoers drop-in permitting ONLY explicit fixed-recipe
// install-helper invocations (zero wildcards, zero arbitrary commands).
// Used ONLY when the user explicitly selects "allow-installs" mode.
func RenderSudoersRule(user, helperPath string) string {
	cmds := []string{
		fmt.Sprintf("%s install-base", helperPath),
		fmt.Sprintf("%s install-go", helperPath),
		fmt.Sprintf("%s install-uv", helperPath),
	}
	for _, t := range helperAllowlistedTools {
		cmds = append(cmds, fmt.Sprintf("%s install-tool %s", helperPath, t))
	}
	for _, t := range helperAllowlistedTools {
		cmds = append(cmds, fmt.Sprintf("%s uninstall-tool %s", helperPath, t))
	}
	for _, t := range helperAllowlistedTools {
		cmds = append(cmds, fmt.Sprintf("%s cleanup-legacy %s", helperPath, t))
	}
	return fmt.Sprintf("# ReconFlow agent fixed-recipe installer (no arbitrary commands, no wildcards)\n%s ALL=(root) NOPASSWD: %s\n",
		user, strings.Join(cmds, ", "))
}

// RenderInstallHelperScript returns the root-owned (0755) fixed-recipe helper script
// installed at /usr/local/lib/reconflow/install-helper when allow-installs mode is chosen.
func RenderInstallHelperScript() string {
	return `#!/bin/sh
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

install_uv_pip_tool() {
  NAME="$1"
  PKG="$2"
  ENTRY="$3"
  ensure_uv
  DEST="/opt/${NAME}"
  UV_TMP="$(mktemp -d)"
  trap 'rm -rf "$UV_TMP"' EXIT
  mkdir -p /opt/uv-python /opt/uv-data "$DEST" "${UV_TMP}/cache" "${UV_TMP}/home"
  env HOME="${UV_TMP}/home" XDG_CACHE_HOME="${UV_TMP}/cache" XDG_DATA_HOME="/opt/uv-data" \
    UV_CACHE_DIR="${UV_TMP}/cache" UV_PYTHON_INSTALL_DIR="/opt/uv-python" \
    /usr/local/bin/uv venv --clear "${DEST}/.venv"
  env HOME="${UV_TMP}/home" XDG_CACHE_HOME="${UV_TMP}/cache" XDG_DATA_HOME="/opt/uv-data" \
    UV_CACHE_DIR="${UV_TMP}/cache" UV_PYTHON_INSTALL_DIR="/opt/uv-python" \
    /usr/local/bin/uv pip install --python "${DEST}/.venv/bin/python" "$PKG"
  chmod -R a+rX /opt/uv-python /opt/uv-data "$DEST" 2>/dev/null || true
  TARGET="/usr/local/bin/${NAME}"
  cat > "${TARGET}.tmp.$$" <<EOF_LAUNCH
#!/bin/sh
exec "/opt/${NAME}/.venv/bin/${ENTRY}" "\$@"
EOF_LAUNCH
  chmod 0755 "${TARGET}.tmp.$$"
  mv -f "${TARGET}.tmp.$$" "$TARGET"
  verify_tool_in_env "$NAME"
}

install_script_repo_tool() {
  NAME="$1"
  REPO="$2"
  SCRIPT="$3"
  RUNTIME="$4"
  DEST="/opt/${NAME}"
  UV_TMP="$(mktemp -d)"
  trap 'rm -rf "$UV_TMP"' EXIT
  mkdir -p "${UV_TMP}/cache" "${UV_TMP}/home"
  if [ -d "${DEST}/.git" ]; then
    env HOME="${UV_TMP}/home" git -C "$DEST" pull --ff-only
  else
    rm -rf "$DEST"
    env HOME="${UV_TMP}/home" git clone --depth 1 "$REPO" "$DEST"
  fi
  TARGET="/usr/local/bin/${NAME}"
  if [ "$RUNTIME" = "python" ]; then
    ensure_uv
    mkdir -p /opt/uv-python /opt/uv-data
    env HOME="${UV_TMP}/home" UV_CACHE_DIR="${UV_TMP}/cache" UV_PYTHON_INSTALL_DIR="/opt/uv-python" \
      /usr/local/bin/uv venv --clear "${DEST}/.venv"
    if [ -f "${DEST}/requirements.txt" ]; then
      env HOME="${UV_TMP}/home" UV_CACHE_DIR="${UV_TMP}/cache" UV_PYTHON_INSTALL_DIR="/opt/uv-python" \
        /usr/local/bin/uv pip install --python "${DEST}/.venv/bin/python" -r "${DEST}/requirements.txt"
    fi
    chmod -R a+rX /opt/uv-python /opt/uv-data "$DEST" 2>/dev/null || true
    cat > "${TARGET}.tmp.$$" <<EOF_LAUNCH
#!/bin/sh
exec "/opt/${NAME}/.venv/bin/python" "/opt/${NAME}/${SCRIPT}" "\$@"
EOF_LAUNCH
  else
    chmod -R a+rX "$DEST" 2>/dev/null || true
    cat > "${TARGET}.tmp.$$" <<EOF_LAUNCH
#!/bin/sh
exec perl "/opt/${NAME}/${SCRIPT}" "\$@"
EOF_LAUNCH
  fi
  chmod 0755 "${TARGET}.tmp.$$"
  mv -f "${TARGET}.tmp.$$" "$TARGET"
  verify_tool_in_env "$NAME"
}

install_system_pkg() {
  PKG="$1"
  if command -v apt-get >/dev/null 2>&1; then
    DEBIAN_FRONTEND=noninteractive apt-get update -qq
    DEBIAN_FRONTEND=noninteractive apt-get install -y -qq "$PKG"
  elif command -v dnf >/dev/null 2>&1; then
    dnf install -y -q "$PKG"
  elif command -v pacman >/dev/null 2>&1; then
    pacman -Sy --noconfirm --needed "$PKG"
  elif command -v apk >/dev/null 2>&1; then
    apk add --no-cache "$PKG"
  else
    echo "Unsupported package manager for $PKG" >&2
    exit 1
  fi
}

case "$ACTION" in
  install-base)
    if command -v apt-get >/dev/null 2>&1; then
      DEBIAN_FRONTEND=noninteractive apt-get update -qq
      DEBIAN_FRONTEND=noninteractive apt-get install -y -qq ca-certificates curl git tar gzip unzip libpcap-dev perl
    elif command -v dnf >/dev/null 2>&1; then
      dnf install -y -q ca-certificates curl git tar gzip unzip libpcap-devel perl
    elif command -v pacman >/dev/null 2>&1; then
      pacman -Sy --noconfirm --needed ca-certificates curl git tar gzip unzip libpcap perl
    elif command -v apk >/dev/null 2>&1; then
      apk add --no-cache ca-certificates curl git tar gzip unzip libpcap-dev perl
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
      subfinder)    install_go_tool subfinder    "github.com/projectdiscovery/subfinder/v2/cmd/subfinder@latest" "1" ;;
      nuclei)       install_go_tool nuclei       "github.com/projectdiscovery/nuclei/v3/cmd/nuclei@latest"       "1" ;;
      httpx)        install_go_tool httpx        "github.com/projectdiscovery/httpx/cmd/httpx@latest"            "1" ;;
      gau)          install_go_tool gau          "github.com/lc/gau/v2/cmd/gau@latest"                           "1" ;;
      amass)        install_go_tool amass        "github.com/owasp-amass/amass/v5/cmd/amass@main"                "0" ;;
      dnsx)         install_go_tool dnsx         "github.com/projectdiscovery/dnsx/cmd/dnsx@latest"              "1" ;;
      assetfinder)  install_go_tool assetfinder  "github.com/tomnomnom/assetfinder@latest"                       "0" ;;
      chaos)        install_go_tool chaos        "github.com/projectdiscovery/chaos-client/cmd/chaos@latest"     "0" ;;
      waybackurls)  install_go_tool waybackurls  "github.com/tomnomnom/waybackurls@latest"                       "0" ;;
      katana)       install_go_tool katana       "github.com/projectdiscovery/katana/cmd/katana@latest"          "1" ;;
      gf)           install_go_tool gf           "github.com/tomnomnom/gf@latest"                                "0" ;;
      unfurl)       install_go_tool unfurl       "github.com/tomnomnom/unfurl@latest"                            "0" ;;
      subjs)        install_go_tool subjs        "github.com/lc/subjs@latest"                                    "0" ;;
      getJS)        install_go_tool getJS        "github.com/003random/getJS/v2@latest"                          "0" ;;
      webanalyze)   install_go_tool webanalyze   "github.com/rverton/webanalyze/cmd/webanalyze@latest"           "0" ;;
      naabu)        install_go_tool naabu        "github.com/projectdiscovery/naabu/v2/cmd/naabu@latest"         "1" ;;
      gowitness)    install_go_tool gowitness    "github.com/sensepost/gowitness@latest"                         "1" ;;
      subzy)        install_go_tool subzy        "github.com/PentestPad/subzy@latest"                            "0" ;;
      socialhunter) install_go_tool socialhunter "github.com/utkusen/socialhunter@latest"                        "0" ;;
      s3scanner)    install_go_tool s3scanner    "github.com/sa7mon/s3scanner@latest"                            "0" ;;
      dnsrecon)     install_uv_repo_tool dnsrecon     "https://github.com/darkoperator/dnsrecon.git"   "dnsrecon" ;;
      theHarvester) install_uv_repo_tool theHarvester "https://github.com/laramies/theHarvester.git"   "theHarvester" ;;
      bbot)         install_uv_pip_tool bbot        "bbot"                                                    "bbot" ;;
      waymore)      install_uv_pip_tool waymore     "waymore"                                                 "waymore" ;;
      uro)          install_uv_pip_tool uro         "uro"                                                     "uro" ;;
      arjun)        install_uv_pip_tool arjun       "arjun"                                                   "arjun" ;;
      wafw00f)      install_uv_pip_tool wafw00f     "wafw00f"                                                 "wafw00f" ;;
      paramspider)  install_uv_pip_tool paramspider "git+https://github.com/devanshbatham/ParamSpider.git"    "paramspider" ;;
      linkfinder)   install_script_repo_tool linkfinder   "https://github.com/GerbenJavado/LinkFinder.git"    "linkfinder.py"   "python" ;;
      secretfinder) install_script_repo_tool secretfinder "https://github.com/m4ll0k/SecretFinder.git"        "SecretFinder.py" "python" ;;
      cloud_enum)   install_script_repo_tool cloud_enum   "https://github.com/initstring/cloud_enum.git"      "cloud_enum.py"   "python" ;;
      nikto)        install_script_repo_tool nikto        "https://github.com/sullo/nikto.git"                "program/nikto.pl" "perl" ;;
      nmap)         install_system_pkg nmap ;;
      *) echo "Tool $TOOL is not allowlisted" >&2; exit 2 ;;
    esac
    ;;
  uninstall-tool)
    case "$TOOL" in
      subfinder|nuclei|httpx|gau|amass|dnsx|assetfinder|chaos|waybackurls|katana|gf|unfurl|subjs|getJS|webanalyze|naabu|gowitness|subzy|socialhunter|s3scanner)
        rm -f "/usr/local/bin/${TOOL}"
        ;;
      dnsrecon|theHarvester|bbot|waymore|uro|arjun|wafw00f|paramspider|linkfinder|secretfinder|cloud_enum|nikto)
        rm -f "/usr/local/bin/${TOOL}"
        rm -rf "/opt/${TOOL}"
        ;;
      nmap)
        echo "nmap is a system package; remove it via your OS package manager (apt/dnf)." >&2
        ;;
      *) echo "Tool $TOOL is not allowlisted" >&2; exit 2 ;;
    esac
    ;;
  cleanup-legacy)
    case "$TOOL" in
      subfinder|nuclei|httpx|gau|amass|dnsrecon|theHarvester|dnsx|assetfinder|chaos|bbot|waybackurls|waymore|paramspider|katana|uro|gf|unfurl|arjun|subjs|getJS|linkfinder|secretfinder|webanalyze|wafw00f|naabu|nmap|gowitness|subzy|socialhunter|nikto|cloud_enum|s3scanner)
        rm -f "/var/lib/reconflow-agent/bin/${TOOL}"
        rm -rf "/var/lib/reconflow-agent/uv-tools/${TOOL}"
        ;;
      *) echo "Tool $TOOL is not allowlisted" >&2; exit 2 ;;
    esac
    ;;
  *)
    echo "Unknown install-helper action: $ACTION" >&2
    exit 2
    ;;
esac
`
}
