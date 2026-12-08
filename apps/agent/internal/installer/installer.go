package installer

import (
	"archive/tar"
	"bufio"
	"compress/gzip"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"sync"
	"syscall"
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

// DetectTools checks all allowlisted recon tools (checking -v first with safe fallbacks)
// and verifies httpx is ProjectDiscovery's (not Python's).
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
		verLine, rawOut := detectToolVersion(binPath)
		if name == "httpx" && !strings.Contains(strings.ToLower(rawOut), "projectdiscovery") {
			// Verify -h output for ProjectDiscovery httpx vs python-httpx
			ctx2, cancel2 := context.WithTimeout(context.Background(), 4*time.Second)
			helpCmd := exec.CommandContext(ctx2, binPath, "-h")
			helpCmd.Env = append(os.Environ(), "NO_COLOR=1")
			helpOut, _ := helpCmd.CombinedOutput()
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

// detectToolVersion always tries `-v` first, then falls back to `-version` and `--version`
// if `-v` is treated as verbose mode or does not return a recognizable version line.
func detectToolVersion(binPath string) (string, string) {
	probeFlags := []string{"-v", "-version", "--version"}
	var lastRaw string
	for _, flag := range probeFlags {
		ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
		cmd := exec.CommandContext(ctx, binPath, flag)
		cmd.Env = append(os.Environ(), "NO_COLOR=1")
		raw, _ := cmd.CombinedOutput()
		cancel()
		rawStr := string(raw)
		if rawStr != "" {
			lastRaw = rawStr
		}
		if ver := extractVersionLine(rawStr); ver != "" {
			return ver, rawStr
		}
	}
	return "", lastRaw
}

// runStreamingCommand executes cmd and streams stdout and stderr line-by-line immediately via onLog.
func runStreamingCommand(ctx context.Context, cmd *exec.Cmd, onLog func(stream, line string)) error {
	_ = ctx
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

func resolveStateDir(cfg *config.Config) string {
	if cfg != nil && cfg.StateDir != "" {
		return cfg.StateDir
	}
	return "/var/lib/reconflow-agent"
}

func buildInstallerEnv(cfg *config.Config) []string {
	stateDir := resolveStateDir(cfg)
	binDir := filepath.Join(stateDir, "bin")
	goDir := filepath.Join(stateDir, "go")
	goToolchainBin := filepath.Join(stateDir, "toolchain", "go", "bin")
	goCache := filepath.Join(stateDir, "cache", "go-build")
	goModCache := filepath.Join(goDir, "pkg", "mod")
	uvCache := filepath.Join(stateDir, "cache", "uv")
	uvTools := filepath.Join(stateDir, "uv-tools")
	uvPython := filepath.Join(stateDir, "uv-python")
	homeDir := filepath.Join(stateDir, "home")
	xdgCache := filepath.Join(stateDir, "cache")
	xdgData := filepath.Join(stateDir, "share")

	for _, dir := range []string{binDir, goDir, goCache, goModCache, uvCache, uvTools, uvPython, homeDir, xdgCache, xdgData} {
		_ = os.MkdirAll(dir, 0o755)
	}

	pathParts := []string{binDir, goToolchainBin, "/usr/local/go/bin", "/usr/local/bin", "/usr/bin", "/bin"}
	if existing := os.Getenv("PATH"); existing != "" {
		pathParts = append(pathParts, existing)
	}

	return append(os.Environ(),
		"HOME="+homeDir,
		"XDG_CACHE_HOME="+xdgCache,
		"XDG_DATA_HOME="+xdgData,
		"NO_COLOR=1",
		"PATH="+strings.Join(pathParts, string(os.PathListSeparator)),
		"GOBIN="+binDir,
		"GOPATH="+goDir,
		"GOCACHE="+goCache,
		"GOMODCACHE="+goModCache,
		"UV_CACHE_DIR="+uvCache,
		"UV_TOOL_DIR="+uvTools,
		"UV_TOOL_BIN_DIR="+binDir,
		"UV_PYTHON_INSTALL_DIR="+uvPython,
	)
}

// InstallTool installs or updates one allowlisted tool using its fixed official recipe.
// Streams stdout and stderr line-by-line in real time. Requires agent mode == "allow-installs".
// Bootstraps missing Go or uv directly inside the writable state directory without requiring sudo.
func InstallTool(ctx context.Context, cfg *config.Config, tool string, onLog func(stream, line string)) error {
	if cfg.Mode != "allow-installs" {
		return fmt.Errorf("agent is in recon-only mode; cannot install %s", tool)
	}

	stateDir := resolveStateDir(cfg)
	env := buildInstallerEnv(cfg)
	binDir := filepath.Join(stateDir, "bin")

	// Mandatory pre-install dependency check streamed before installing any tool
	if err := runPreInstallDependencyCheck(stateDir, tool, onLog); err != nil {
		return err
	}

	// If Go package recipe exists
	if pkg, ok := GoToolPackages[tool]; ok {
		goBin := findGoBinary(stateDir)
		if goBin == "" {
			if onLog != nil {
				onLog("stdout", "Go toolchain not found — installing Go directly into "+filepath.Join(stateDir, "toolchain", "go")+" (no sudo required)...")
			}
			installedGo, err := installGoToStateDir(ctx, stateDir, onLog)
			if err == nil && installedGo != "" {
				goBin = installedGo
			} else if os.Geteuid() == 0 {
				if onLog != nil {
					onLog("stderr", fmt.Sprintf("Direct Go bootstrap failed (%v); retrying via install-helper...", err))
				}
				if helperErr := runInstallHelper(ctx, "install-go", onLog); helperErr != nil {
					return fmt.Errorf("Go is not installed and bootstrap failed: %w", helperErr)
				}
				goBin = findGoBinary(stateDir)
			} else {
				return fmt.Errorf("Go is not installed and direct bootstrap failed: %w", err)
			}
		}
		if goBin == "" {
			return fmt.Errorf("Go binary could not be located after bootstrap")
		}
		if onLog != nil {
			onLog("stdout", fmt.Sprintf("$ GOBIN=%s %s install -v %s", binDir, goBin, pkg))
		}
		cmd := exec.CommandContext(ctx, goBin, "install", "-v", pkg)
		cmd.Env = env
		if err := runStreamingCommand(ctx, cmd, onLog); err != nil {
			return fmt.Errorf("go install %s failed: %w", tool, err)
		}
		installedPath := filepath.Join(binDir, tool)
		if onLog != nil {
			onLog("stdout", fmt.Sprintf("Installed %s into %s", tool, installedPath))
		}
		linkToSystemBin(tool, installedPath, onLog)
		if tool == "nuclei" {
			if onLog != nil {
				onLog("stdout", "Updating nuclei templates (non-intrusive)...")
			}
			tplCtx, tplCancel := context.WithTimeout(ctx, 4*time.Minute)
			if tplErr := UpdateNucleiTemplates(tplCtx, cfg, onLog); tplErr != nil && onLog != nil {
				onLog("stderr", fmt.Sprintf("Note: nuclei template update skipped or timed out (%v); you can retry later.", tplErr))
			}
			tplCancel()
		}
		return nil
	}

	// Python tools via uv (PEP 668 safe isolated venv, zero sudo required)
	if uvSpec, ok := UvToolSpecs[tool]; ok {
		uvBin := findUvBinary(stateDir)
		if uvBin == "" {
			if onLog != nil {
				onLog("stdout", "uv not found — downloading official uv binary into "+binDir+" (no sudo required)...")
			}
			installedUv, err := installUvToStateDir(ctx, stateDir, onLog)
			if err == nil && installedUv != "" {
				uvBin = installedUv
			} else if os.Geteuid() == 0 {
				if onLog != nil {
					onLog("stderr", fmt.Sprintf("Direct uv download failed (%v); retrying via install-helper...", err))
				}
				if helperErr := runInstallHelper(ctx, "install-uv", onLog); helperErr == nil {
					uvBin = findUvBinary(stateDir)
				}
			}
			if uvBin == "" {
				return fmt.Errorf("uv is not installed and automatic download failed (%v); install uv manually (https://docs.astral.sh/uv/)", err)
			}
		}
		if onLog != nil {
			onLog("stdout", fmt.Sprintf("$ UV_TOOL_BIN_DIR=%s %s tool install --force %s", binDir, uvBin, uvSpec))
		}
		cmd := exec.CommandContext(ctx, uvBin, "tool", "install", "--force", uvSpec)
		cmd.Env = env
		if err := runStreamingCommand(ctx, cmd, onLog); err != nil {
			return fmt.Errorf("uv tool install %s failed: %w", tool, err)
		}
		installedPath := filepath.Join(binDir, tool)
		if onLog != nil {
			onLog("stdout", fmt.Sprintf("Installed %s into %s", tool, installedPath))
		}
		linkToSystemBin(tool, installedPath, onLog)
		return nil
	}

	return fmt.Errorf("no install recipe for tool %q", tool)
}

func findGoBinary(stateDir string) string {
	candidates := []string{
		filepath.Join(stateDir, "toolchain", "go", "bin", "go"),
		"/usr/local/go/bin/go",
	}
	for _, cand := range candidates {
		if st, err := os.Stat(cand); err == nil && !st.IsDir() && st.Mode()&0o111 != 0 {
			return cand
		}
	}
	if p, err := exec.LookPath("go"); err == nil {
		return p
	}
	return ""
}

func findUvBinary(stateDir string) string {
	candidates := []string{
		filepath.Join(stateDir, "bin", "uv"),
		"/usr/local/bin/uv",
		"/root/.local/bin/uv",
	}
	for _, cand := range candidates {
		if st, err := os.Stat(cand); err == nil && !st.IsDir() && st.Mode()&0o111 != 0 {
			return cand
		}
	}
	if p, err := exec.LookPath("uv"); err == nil {
		return p
	}
	return ""
}

// installUvToStateDir downloads the official Astral uv release archive in pure Go and extracts
// uv + uvx into <stateDir>/bin. Works under systemd NoNewPrivileges=yes and ProtectSystem=strict.
func installUvToStateDir(ctx context.Context, stateDir string, onLog func(stream, line string)) (string, error) {
	var archTriple string
	switch runtime.GOARCH {
	case "amd64":
		archTriple = "x86_64"
	case "arm64":
		archTriple = "aarch64"
	default:
		return "", fmt.Errorf("unsupported architecture for uv: %s", runtime.GOARCH)
	}

	binDir := filepath.Join(stateDir, "bin")
	if err := os.MkdirAll(binDir, 0o755); err != nil {
		return "", err
	}

	urls := []string{
		fmt.Sprintf("https://github.com/astral-sh/uv/releases/latest/download/uv-%s-unknown-linux-gnu.tar.gz", archTriple),
		fmt.Sprintf("https://github.com/astral-sh/uv/releases/latest/download/uv-%s-unknown-linux-musl.tar.gz", archTriple),
	}

	var lastErr error
	for _, dlURL := range urls {
		if onLog != nil {
			onLog("stdout", "Downloading "+dlURL)
		}
		uvPath, err := downloadAndExtractUv(ctx, dlURL, binDir)
		if err == nil {
			if onLog != nil {
				onLog("stdout", "Installed uv into "+uvPath)
			}
			linkToSystemBin("uv", uvPath, onLog)
			return uvPath, nil
		}
		lastErr = err
	}
	return "", lastErr
}

func downloadAndExtractUv(ctx context.Context, dlURL, binDir string) (string, error) {
	reqCtx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()

	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, dlURL, nil)
	if err != nil {
		return "", err
	}
	req.Header.Set("User-Agent", "reconflow-agent/"+config.AgentVersion)

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("HTTP %d downloading uv", resp.StatusCode)
	}

	gzr, err := gzip.NewReader(resp.Body)
	if err != nil {
		return "", fmt.Errorf("gzip decode uv archive: %w", err)
	}
	defer gzr.Close()

	tr := tar.NewReader(gzr)
	var uvPath string
	for {
		hdr, err := tr.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			return "", fmt.Errorf("read uv tar: %w", err)
		}
		if hdr.Typeflag != tar.TypeReg {
			continue
		}
		base := filepath.Base(hdr.Name)
		if base != "uv" && base != "uvx" {
			continue
		}
		dest := filepath.Join(binDir, base)
		tmp := dest + ".tmp"
		f, err := os.OpenFile(tmp, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o755)
		if err != nil {
			return "", err
		}
		_, copyErr := io.Copy(f, io.LimitReader(tr, 150*1024*1024))
		closeErr := f.Close()
		if copyErr != nil {
			_ = os.Remove(tmp)
			return "", copyErr
		}
		if closeErr != nil {
			_ = os.Remove(tmp)
			return "", closeErr
		}
		if err := os.Chmod(tmp, 0o755); err != nil {
			_ = os.Remove(tmp)
			return "", err
		}
		if err := os.Rename(tmp, dest); err != nil {
			_ = os.Remove(tmp)
			return "", err
		}
		if base == "uv" {
			uvPath = dest
		}
	}
	if uvPath == "" {
		return "", fmt.Errorf("uv binary not found in downloaded archive")
	}
	return uvPath, nil
}

// installGoToStateDir downloads the latest official Linux Go release directly into
// <stateDir>/toolchain/go without requiring root or sudo.
func installGoToStateDir(ctx context.Context, stateDir string, onLog func(stream, line string)) (string, error) {
	if runtime.GOARCH != "amd64" && runtime.GOARCH != "arm64" {
		return "", fmt.Errorf("unsupported architecture for Go bootstrap: %s", runtime.GOARCH)
	}

	reqCtx, cancel := context.WithTimeout(ctx, 4*time.Minute)
	defer cancel()

	metaReq, err := http.NewRequestWithContext(reqCtx, http.MethodGet, "https://go.dev/dl/?mode=json", nil)
	if err != nil {
		return "", err
	}
	metaResp, err := http.DefaultClient.Do(metaReq)
	if err != nil {
		return "", err
	}
	defer metaResp.Body.Close()
	if metaResp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("HTTP %d fetching go.dev release list", metaResp.StatusCode)
	}
	var releases []struct {
		Version string `json:"version"`
		Stable  bool   `json:"stable"`
	}
	if err := json.NewDecoder(io.LimitReader(metaResp.Body, 2*1024*1024)).Decode(&releases); err != nil {
		return "", fmt.Errorf("decode go.dev json: %w", err)
	}
	var goVer string
	for _, r := range releases {
		if r.Stable && strings.HasPrefix(r.Version, "go") {
			goVer = r.Version
			break
		}
	}
	if goVer == "" {
		return "", fmt.Errorf("no stable Go release found on go.dev")
	}

	dlURL := fmt.Sprintf("https://go.dev/dl/%s.linux-%s.tar.gz", goVer, runtime.GOARCH)
	if onLog != nil {
		onLog("stdout", "Downloading "+dlURL)
	}
	dlReq, err := http.NewRequestWithContext(reqCtx, http.MethodGet, dlURL, nil)
	if err != nil {
		return "", err
	}
	dlResp, err := http.DefaultClient.Do(dlReq)
	if err != nil {
		return "", err
	}
	defer dlResp.Body.Close()
	if dlResp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("HTTP %d downloading %s", dlResp.StatusCode, dlURL)
	}

	toolchainRoot := filepath.Join(stateDir, "toolchain")
	_ = os.RemoveAll(filepath.Join(toolchainRoot, "go"))
	if err := os.MkdirAll(toolchainRoot, 0o755); err != nil {
		return "", err
	}

	gzr, err := gzip.NewReader(dlResp.Body)
	if err != nil {
		return "", err
	}
	defer gzr.Close()

	tr := tar.NewReader(gzr)
	for {
		hdr, err := tr.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			return "", err
		}
		cleanRel := filepath.Clean(hdr.Name)
		if filepath.IsAbs(cleanRel) || strings.HasPrefix(cleanRel, "..") {
			return "", fmt.Errorf("unsafe tar path: %s", hdr.Name)
		}
		dest := filepath.Join(toolchainRoot, cleanRel)
		switch hdr.Typeflag {
		case tar.TypeDir:
			if err := os.MkdirAll(dest, 0o755); err != nil {
				return "", err
			}
		case tar.TypeReg:
			if err := os.MkdirAll(filepath.Dir(dest), 0o755); err != nil {
				return "", err
			}
			mode := os.FileMode(hdr.Mode) & 0o777
			if mode == 0 {
				mode = 0o644
			}
			f, err := os.OpenFile(dest, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, mode)
			if err != nil {
				return "", err
			}
			_, copyErr := io.Copy(f, io.LimitReader(tr, 256*1024*1024))
			closeErr := f.Close()
			if copyErr != nil {
				return "", copyErr
			}
			if closeErr != nil {
				return "", closeErr
			}
		}
	}

	goBin := filepath.Join(toolchainRoot, "go", "bin", "go")
	if _, err := os.Stat(goBin); err != nil {
		return "", fmt.Errorf("go binary missing after extraction: %w", err)
	}
	if onLog != nil {
		onLog("stdout", "Installed "+goVer+" into "+goBin)
	}
	return goBin, nil
}

func UpdateNucleiTemplates(ctx context.Context, cfg *config.Config, onLog func(stream, line string)) error {
	if cfg.Mode != "allow-installs" {
		return fmt.Errorf("agent is in recon-only mode; cannot update nuclei templates")
	}
	execMgr := executor.New(resolveStateDir(cfg))
	binPath, err := execMgr.ResolveBinary("nuclei")
	if err != nil {
		return fmt.Errorf("nuclei is not installed: %w", err)
	}
	if onLog != nil {
		onLog("stdout", "$ nuclei -update-templates")
	}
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
	if os.Geteuid() == 0 {
		if onLog != nil {
			onLog("stdout", fmt.Sprintf("$ %s %s", config.DefaultInstallHelperPath, action))
		}
		cmd := exec.CommandContext(ctx, config.DefaultInstallHelperPath, action)
		return runStreamingCommand(ctx, cmd, onLog)
	}
	if hasNoNewPrivileges() {
		return fmt.Errorf("cannot elevate with sudo because systemd NoNewPrivileges=yes is active (direct non-root install is preferred)")
	}
	if onLog != nil {
		onLog("stdout", fmt.Sprintf("$ sudo -n %s %s", config.DefaultInstallHelperPath, action))
	}
	cmd := exec.CommandContext(ctx, "sudo", "-n", config.DefaultInstallHelperPath, action)
	return runStreamingCommand(ctx, cmd, onLog)
}

func hasNoNewPrivileges() bool {
	raw, err := os.ReadFile("/proc/self/status")
	if err != nil {
		return false
	}
	for _, line := range strings.Split(string(raw), "\n") {
		if strings.HasPrefix(line, "NoNewPrivs:") {
			return strings.TrimSpace(strings.TrimPrefix(line, "NoNewPrivs:")) == "1"
		}
	}
	return false
}

// DetectDependencies inspects host runtimes and state directory readiness before installing tools.
func DetectDependencies(stateDir string) map[string]any {
	if stateDir == "" {
		stateDir = "/var/lib/reconflow-agent"
	}
	binDir := filepath.Join(stateDir, "bin")
	_ = os.MkdirAll(binDir, 0o755)
	writable := isDirWritable(binDir)
	diskFreeMb := freeDiskMB(stateDir)

	goPath := findGoBinary(stateDir)
	uvPath := findUvBinary(stateDir)
	gitPath, _ := exec.LookPath("git")
	pyPath, _ := exec.LookPath("python3")
	curlPath, _ := exec.LookPath("curl")

	return map[string]any{
		"go":             probeDepInfo(goPath, "version"),
		"uv":             probeDepInfo(uvPath, "--version"),
		"git":            probeDepInfo(gitPath, "--version"),
		"python3":        probeDepInfo(pyPath, "--version"),
		"curl":           probeDepInfo(curlPath, "--version"),
		"diskFreeMb":     diskFreeMb,
		"writableBinDir": writable,
		"binDir":         binDir,
		"runningAsRoot":  os.Geteuid() == 0,
	}
}

func probeDepInfo(binPath, flag string) map[string]any {
	if binPath == "" {
		return map[string]any{"installed": false}
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	cmd := exec.CommandContext(ctx, binPath, flag)
	cmd.Env = append(os.Environ(), "NO_COLOR=1")
	raw, _ := cmd.CombinedOutput()
	cancel()
	ver := firstNonEmptyLine(string(raw))
	return map[string]any{
		"installed": true,
		"path":      binPath,
		"version":   ver,
	}
}

func isDirWritable(dir string) bool {
	f, err := os.CreateTemp(dir, ".rf-write-check-*")
	if err != nil {
		return false
	}
	name := f.Name()
	_ = f.Close()
	_ = os.Remove(name)
	return true
}

func freeDiskMB(path string) int64 {
	var st syscall.Statfs_t
	if err := syscall.Statfs(path, &st); err != nil {
		return -1
	}
	return int64((uint64(st.Bavail) * uint64(st.Bsize)) / (1024 * 1024))
}

func runPreInstallDependencyCheck(stateDir, tool string, onLog func(stream, line string)) error {
	logLine := func(stream, msg string) {
		if onLog != nil {
			onLog(stream, msg)
		}
	}

	binDir := filepath.Join(stateDir, "bin")
	_ = os.MkdirAll(binDir, 0o755)
	logLine("stdout", fmt.Sprintf("--- Dependency check for %s ---", tool))

	if !isDirWritable(binDir) {
		msg := fmt.Sprintf("  [FAIL] Agent bin directory is not writable: %s", binDir)
		logLine("stderr", msg)
		return fmt.Errorf("dependency check failed for %s: %s is not writable", tool, binDir)
	}
	logLine("stdout", fmt.Sprintf("  [OK]   State bin dir writable (%s)", binDir))

	diskMb := freeDiskMB(stateDir)
	if diskMb >= 0 {
		if diskMb < 150 {
			msg := fmt.Sprintf("  [FAIL] Insufficient free disk space (%d MB free; need >= 150 MB)", diskMb)
			logLine("stderr", msg)
			return fmt.Errorf("dependency check failed for %s: only %d MB free on %s", tool, diskMb, stateDir)
		}
		logLine("stdout", fmt.Sprintf("  [OK]   Disk space: %d MB free", diskMb))
	}

	if _, isGo := GoToolPackages[tool]; isGo {
		if goBin := findGoBinary(stateDir); goBin != "" {
			info := probeDepInfo(goBin, "version")
			logLine("stdout", fmt.Sprintf("  [OK]   go: %s (%s)", info["version"], goBin))
		} else {
			logLine("stdout", "  [AUTO] go: not found — will auto-bootstrap into "+filepath.Join(stateDir, "toolchain", "go")+" (no sudo)")
		}
		if gitBin, err := exec.LookPath("git"); err == nil {
			info := probeDepInfo(gitBin, "--version")
			logLine("stdout", fmt.Sprintf("  [OK]   git: %s (%s)", info["version"], gitBin))
		} else {
			logLine("stderr", "  [WARN] git: not found (some Go modules may require git)")
		}
	} else if _, isUv := UvToolSpecs[tool]; isUv {
		if uvBin := findUvBinary(stateDir); uvBin != "" {
			info := probeDepInfo(uvBin, "--version")
			logLine("stdout", fmt.Sprintf("  [OK]   uv: %s (%s)", info["version"], uvBin))
		} else {
			logLine("stdout", "  [AUTO] uv: not found — will auto-download official uv binary into "+binDir+" (no sudo)")
		}
		if tool == "theHarvester" {
			if gitBin, err := exec.LookPath("git"); err == nil {
				info := probeDepInfo(gitBin, "--version")
				logLine("stdout", fmt.Sprintf("  [OK]   git: %s (%s)", info["version"], gitBin))
			} else {
				logLine("stderr", "  [FAIL] git: missing (required to install theHarvester from GitHub)")
				return fmt.Errorf("dependency check failed for theHarvester: git is not installed; install git (e.g. sudo apt-get install -y git) and retry")
			}
		}
		if pyBin, err := exec.LookPath("python3"); err == nil {
			info := probeDepInfo(pyBin, "--version")
			logLine("stdout", fmt.Sprintf("  [OK]   python3: %s", info["version"]))
		} else {
			logLine("stdout", "  [AUTO] python3: not found — uv will provision an isolated Python runtime automatically")
		}
	}

	logLine("stdout", fmt.Sprintf("--- Dependency check passed for %s ---", tool))
	return nil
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
	verLabelRe   = regexp.MustCompile(`(?i)^(?:current\s+version|nuclei\s+engine\s+version|version)\s*[:=]\s*`)
	versionNumRe = regexp.MustCompile(`(?i)\bv?[0-9]+\.[0-9]+(?:\.[0-9]+)?(?:[-+][a-zA-Z0-9._-]+)?\b`)
)

func extractVersionLine(s string) string {
	clean := ansiEscapeRe.ReplaceAllString(s, "")
	for _, line := range strings.Split(clean, "\n") {
		trimmed := strings.TrimSpace(strings.TrimRight(line, "\r"))
		if trimmed == "" {
			continue
		}
		lower := strings.ToLower(trimmed)
		if strings.Contains(lower, "unknown flag") ||
			strings.Contains(lower, "flag provided but not defined") ||
			strings.Contains(lower, "unrecognized arguments") ||
			strings.Contains(lower, "no input") ||
			strings.Contains(lower, "usage:") ||
			strings.Contains(lower, "invalid option") ||
			strings.HasPrefix(lower, "error:") ||
			strings.HasPrefix(lower, "[err]") ||
			strings.HasPrefix(lower, "[ftl]") ||
			strings.HasPrefix(lower, "[wrn]") {
			continue
		}
		trimmed = strings.TrimSpace(pdPrefixRe.ReplaceAllString(trimmed, ""))
		trimmed = strings.TrimSpace(verLabelRe.ReplaceAllString(trimmed, ""))
		if trimmed == "" || !versionNumRe.MatchString(trimmed) {
			continue
		}
		if len(trimmed) > 90 {
			return trimmed[:90]
		}
		return trimmed
	}
	return ""
}

func firstNonEmptyLine(s string) string {
	if ver := extractVersionLine(s); ver != "" {
		return ver
	}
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
