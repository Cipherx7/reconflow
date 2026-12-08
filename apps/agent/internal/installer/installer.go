package installer

import (
	"bufio"
	"context"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/reconflow/reconflow/apps/agent/internal/config"
	"github.com/reconflow/reconflow/apps/agent/internal/executor"
)

type ToolStatus struct {
	Installed bool   `json:"installed"`
	Version   string `json:"version,omitempty"`
	Path      string `json:"path,omitempty"`
	CheckedAt string `json:"checkedAt"`
}

// Official 2026 install recipes (no shell injection; fixed allowlisted Go/uv commands only).
var GoToolPackages = map[string]string{
	"subfinder": "github.com/projectdiscovery/subfinder/v2/cmd/subfinder@latest",
	"nuclei":    "github.com/projectdiscovery/nuclei/v3/cmd/nuclei@latest",
	"httpx":     "github.com/projectdiscovery/httpx/cmd/httpx@latest",
	"gau":       "github.com/lc/gau/v2/cmd/gau@latest",
	"amass":     "github.com/owasp-amass/amass/v5/cmd/amass@main",
}

var UvToolSpecs = map[string]string{
	"dnsrecon":     "dnsrecon",
	"theHarvester": "git+https://github.com/laramies/theHarvester.git",
}

// DetectTools checks all allowlisted recon tools and verifies httpx is ProjectDiscovery's (not Python's).
func DetectTools(execMgr *executor.Executor) map[string]ToolStatus {
	tools := []string{"subfinder", "amass", "gau", "nuclei", "dnsrecon", "httpx", "theHarvester"}
	out := make(map[string]ToolStatus, len(tools))
	now := time.Now().UTC().Format(time.RFC3339)

	for _, name := range tools {
		binPath, err := execMgr.ResolveBinary(name)
		if err != nil {
			out[name] = ToolStatus{Installed: false, CheckedAt: now}
			continue
		}
		verFlag := "-version"
		if name == "dnsrecon" || name == "theHarvester" {
			verFlag = "--version"
		}
		if name == "gau" {
			verFlag = "-version"
		}
		ctx, cancel := context.WithTimeout(context.Background(), 6*time.Second)
		cmd := exec.CommandContext(ctx, binPath, verFlag)
		raw, _ := cmd.CombinedOutput()
		cancel()
		verLine := firstNonEmptyLine(string(raw))
		if name == "httpx" && !strings.Contains(strings.ToLower(string(raw)), "projectdiscovery") {
			// Verify -version output for ProjectDiscovery httpx vs python-httpx
			ctx2, cancel2 := context.WithTimeout(context.Background(), 4*time.Second)
			helpOut, _ := exec.CommandContext(ctx2, binPath, "-h").CombinedOutput()
			cancel2()
			if !strings.Contains(strings.ToLower(string(helpOut)), "projectdiscovery") &&
				!strings.Contains(strings.ToLower(string(helpOut)), "-status-code") {
				out[name] = ToolStatus{Installed: false, Version: "python-httpx conflict", Path: binPath, CheckedAt: now}
				continue
			}
		}
		if verLine == "" {
			verLine = "installed"
		}
		out[name] = ToolStatus{
			Installed: true,
			Version:   verLine,
			Path:      binPath,
			CheckedAt: now,
		}
	}
	return out
}

// runStreamingCommand executes cmd and streams stdout and stderr line-by-line immediately via onLog.
func runStreamingCommand(ctx context.Context, cmd *exec.Cmd, onLog func(stream, line string)) error {
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return fmt.Errorf("stdout pipe: %w", err)
	}
	stderr, err := cmd.StderrPipe()
	if err != nil {
		return fmt.Errorf("stderr pipe: %w", err)
	}
	if err := cmd.Start(); err != nil {
		return err
	}

	var mu sync.Mutex
	emit := func(stream, line string) {
		if onLog == nil {
			return
		}
		trimmed := strings.TrimRight(line, "\r\n")
		if trimmed == "" {
			return
		}
		mu.Lock()
		onLog(stream, trimmed)
		mu.Unlock()
	}

	readPipe := func(r io.Reader, stream string, wg *sync.WaitGroup) {
		defer wg.Done()
		scanner := bufio.NewScanner(r)
		scanner.Buffer(make([]byte, 0, 64*1024), 512*1024)
		for scanner.Scan() {
			emit(stream, scanner.Text())
		}
	}

	var wg sync.WaitGroup
	wg.Add(2)
	go readPipe(stdout, "stdout", &wg)
	go readPipe(stderr, "stderr", &wg)

	wg.Wait()
	return cmd.Wait()
}

func buildInstallerEnv(cfg *config.Config) []string {
	stateDir := cfg.StateDir
	if stateDir == "" {
		stateDir = "/var/lib/reconflow-agent"
	}
	binDir := filepath.Join(stateDir, "bin")
	goDir := filepath.Join(stateDir, "go")
	goCache := filepath.Join(stateDir, "cache", "go-build")
	goModCache := filepath.Join(goDir, "pkg", "mod")
	uvCache := filepath.Join(stateDir, "cache", "uv")
	uvTools := filepath.Join(stateDir, "uv-tools")
	homeDir := filepath.Join(stateDir, "home")

	for _, dir := range []string{binDir, goDir, goCache, goModCache, uvCache, uvTools, homeDir} {
		_ = os.MkdirAll(dir, 0o755)
	}

	pathParts := []string{binDir, "/usr/local/go/bin", "/usr/local/bin", "/usr/bin", "/bin"}
	if existing := os.Getenv("PATH"); existing != "" {
		pathParts = append(pathParts, existing)
	}

	return append(os.Environ(),
		"HOME="+homeDir,
		"PATH="+strings.Join(pathParts, string(os.PathListSeparator)),
		"GOBIN="+binDir,
		"GOPATH="+goDir,
		"GOCACHE="+goCache,
		"GOMODCACHE="+goModCache,
		"UV_CACHE_DIR="+uvCache,
		"UV_TOOL_DIR="+uvTools,
		"UV_TOOL_BIN_DIR="+binDir,
	)
}

// InstallTool installs or updates one allowlisted tool using its fixed official recipe.
// Streams stdout and stderr line-by-line in real time. Requires agent mode == "allow-installs".
func InstallTool(ctx context.Context, cfg *config.Config, tool string, onLog func(stream, line string)) error {
	if cfg.Mode != "allow-installs" {
		return fmt.Errorf("agent is in recon-only mode; cannot install %s", tool)
	}

	env := buildInstallerEnv(cfg)
	binDir := filepath.Join(cfg.StateDir, "bin")

	// If Go package recipe exists
	if pkg, ok := GoToolPackages[tool]; ok {
		goBin, err := exec.LookPath("go")
		if err != nil {
			if _, statErr := os.Stat("/usr/local/go/bin/go"); statErr == nil {
				goBin = "/usr/local/go/bin/go"
			} else {
				onLog("stdout", "Go toolchain not found — invoking install-helper (install-go)...")
				if err := runInstallHelper(ctx, "install-go", onLog); err != nil {
					return fmt.Errorf("Go is not installed and install-helper failed: %w", err)
				}
				goBin = "/usr/local/go/bin/go"
			}
		}
		onLog("stdout", fmt.Sprintf("$ GOBIN=%s %s install -v %s", binDir, goBin, pkg))
		cmd := exec.CommandContext(ctx, goBin, "install", "-v", pkg)
		cmd.Env = env
		if err := runStreamingCommand(ctx, cmd, onLog); err != nil {
			return fmt.Errorf("go install %s failed: %w", tool, err)
		}
		installedPath := filepath.Join(binDir, tool)
		onLog("stdout", fmt.Sprintf("Installed %s into %s", tool, installedPath))
		linkToSystemBin(tool, installedPath, onLog)
		if tool == "nuclei" {
			_ = UpdateNucleiTemplates(ctx, cfg, onLog)
		}
		return nil
	}

	// Python tools via uv (PEP 668 safe isolated venv)
	if uvSpec, ok := UvToolSpecs[tool]; ok {
		uvBin, err := exec.LookPath("uv")
		if err != nil {
			for _, cand := range []string{filepath.Join(binDir, "uv"), "/usr/local/bin/uv", "/root/.local/bin/uv"} {
				if st, stErr := os.Stat(cand); stErr == nil && !st.IsDir() {
					uvBin = cand
					err = nil
					break
				}
			}
		}
		if err != nil {
			onLog("stdout", "uv not found — invoking install-helper (install-uv)...")
			if helperErr := runInstallHelper(ctx, "install-uv", onLog); helperErr == nil {
				if found, lookErr := exec.LookPath("uv"); lookErr == nil {
					uvBin = found
					err = nil
				} else if _, stErr := os.Stat("/usr/local/bin/uv"); stErr == nil {
					uvBin = "/usr/local/bin/uv"
					err = nil
				}
			}
		}
		if err != nil {
			return fmt.Errorf("uv is not installed; install uv (https://docs.astral.sh/uv/) or run reconflow-agent doctor")
		}
		onLog("stdout", fmt.Sprintf("$ UV_TOOL_BIN_DIR=%s %s tool install --force %s", binDir, uvBin, uvSpec))
		cmd := exec.CommandContext(ctx, uvBin, "tool", "install", "--force", uvSpec)
		cmd.Env = env
		if err := runStreamingCommand(ctx, cmd, onLog); err != nil {
			return fmt.Errorf("uv tool install %s failed: %w", tool, err)
		}
		installedPath := filepath.Join(binDir, tool)
		onLog("stdout", fmt.Sprintf("Installed %s into %s", tool, installedPath))
		linkToSystemBin(tool, installedPath, onLog)
		return nil
	}

	return fmt.Errorf("no install recipe for tool %q", tool)
}

func UpdateNucleiTemplates(ctx context.Context, cfg *config.Config, onLog func(stream, line string)) error {
	if cfg.Mode != "allow-installs" {
		return fmt.Errorf("agent is in recon-only mode; cannot update nuclei templates")
	}
	execMgr := executor.New(cfg.StateDir)
	binPath, err := execMgr.ResolveBinary("nuclei")
	if err != nil {
		return fmt.Errorf("nuclei is not installed: %w", err)
	}
	onLog("stdout", "$ nuclei -update-templates")
	cmd := exec.CommandContext(ctx, binPath, "-update-templates")
	cmd.Env = buildInstallerEnv(cfg)
	return runStreamingCommand(ctx, cmd, onLog)
}

func runInstallHelper(ctx context.Context, action string, onLog func(stream, line string)) error {
	allowedActions := map[string]bool{
		"install-base": true,
		"install-go":   true,
		"install-uv":   true,
	}
	if !allowedActions[action] {
		return fmt.Errorf("install-helper action %q is not allowlisted", action)
	}
	if _, err := os.Stat(config.DefaultInstallHelperPath); err != nil {
		return fmt.Errorf("install helper %s not present", config.DefaultInstallHelperPath)
	}
	onLog("stdout", fmt.Sprintf("$ sudo -n %s %s", config.DefaultInstallHelperPath, action))
	cmd := exec.CommandContext(ctx, "sudo", "-n", config.DefaultInstallHelperPath, action)
	return runStreamingCommand(ctx, cmd, onLog)
}

func DetectSystemFacts() map[string]any {
	hostname, _ := os.Hostname()
	osInfo := detectPrettyOS()
	pm := detectPackageManager()
	return map[string]any{
		"hostname":       hostname,
		"osInfo":         osInfo,
		"arch":           runtime.GOARCH,
		"packageManager": pm,
		"agentVersion":   config.AgentVersion,
	}
}

func detectPrettyOS() string {
	raw, err := os.ReadFile("/etc/os-release")
	if err == nil {
		for _, line := range strings.Split(string(raw), "\n") {
			if strings.HasPrefix(line, "PRETTY_NAME=") {
				return strings.Trim(strings.TrimPrefix(line, "PRETTY_NAME="), `"`)
			}
		}
	}
	return runtime.GOOS + "/" + runtime.GOARCH
}

func detectPackageManager() string {
	for _, pm := range []string{"apt-get", "dnf", "yum", "pacman", "apk", "zypper"} {
		if _, err := exec.LookPath(pm); err == nil {
			return pm
		}
	}
	return "unknown"
}

var (
	ansiEscapeRe = regexp.MustCompile(`\x1b\[[0-9;]*[a-zA-Z]`)
	pdPrefixRe   = regexp.MustCompile(`(?i)^\[?(?:INF|WRN|ERR|FTL|DBG|VRB)\]?\s*`)
	verLabelRe   = regexp.MustCompile(`(?i)^(?:current\s+version|version)\s*[:=]\s*`)
)

func firstNonEmptyLine(s string) string {
	clean := ansiEscapeRe.ReplaceAllString(s, "")
	for _, line := range strings.Split(clean, "\n") {
		trimmed := strings.TrimSpace(strings.TrimRight(line, "\r"))
		if trimmed == "" {
			continue
		}
		trimmed = strings.TrimSpace(pdPrefixRe.ReplaceAllString(trimmed, ""))
		trimmed = strings.TrimSpace(verLabelRe.ReplaceAllString(trimmed, ""))
		if trimmed == "" {
			continue
		}
		if len(trimmed) > 90 {
			return trimmed[:90]
		}
		return trimmed
	}
	return ""
}

// linkToSystemBin creates a best-effort symlink in /usr/local/bin so operators can
// also invoke agent-installed recon tools directly from an interactive shell.
// Silently skipped if /usr/local/bin is not writable (non-root mode) or a different
// non-symlink binary already exists at that path.
func linkToSystemBin(tool, target string, onLog func(stream, line string)) {
	linkPath := filepath.Join("/usr/local/bin", tool)
	if fi, err := os.Lstat(linkPath); err == nil {
		if fi.Mode()&os.ModeSymlink == 0 {
			return
		}
		_ = os.Remove(linkPath)
	}
	if err := os.Symlink(target, linkPath); err == nil && onLog != nil {
		onLog("stdout", fmt.Sprintf("Linked %s -> %s", linkPath, target))
	}
}
