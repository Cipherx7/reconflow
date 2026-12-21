package installer

import (
	"archive/tar"
	"archive/zip"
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
	Installed          bool     `json:"installed"`
	Version            string   `json:"version,omitempty"`
	Path               string   `json:"path,omitempty"`
	Scope              string   `json:"scope,omitempty"`
	ManagedByReconFlow bool     `json:"managedByReconFlow,omitempty"`
	CommitOrChecksum   string   `json:"commitOrChecksum,omitempty"`
	InstalledAt        string   `json:"installedAt,omitempty"`
	CheckedAt          string   `json:"checkedAt"`
	SupportedFlags     []string `json:"supportedFlags,omitempty"`
}

type manifestEntry struct {
	Version            string `json:"version,omitempty"`
	Path               string `json:"path,omitempty"`
	Scope              string `json:"scope,omitempty"`
	ManagedByReconFlow bool   `json:"managedByReconFlow"`
	CommitOrChecksum   string `json:"commitOrChecksum,omitempty"`
	InstalledAt        string `json:"installedAt,omitempty"`
}

type agentManifest struct {
	SchemaVersion int                      `json:"schemaVersion"`
	UpdatedAt     string                   `json:"updatedAt"`
	Tools         map[string]manifestEntry `json:"tools"`
}

// Tool recipe maps (GoToolPackages, GoToolCGO, UvPipTools, UvRepoTools, ScriptRepoTools, AptTools,
// ReleaseFallbacks, AllDetectableTools, RecipeMetadata) are generated into generated_recipes.go
// from packages/recipes/catalog.ts. Do not hand-duplicate them here.

// ClassifyToolScope classifies a tool binary path into "system", "user", or "legacy".
func ClassifyToolScope(binPath string) string {
	if binPath == "" {
		return "legacy"
	}
	norm := strings.ReplaceAll(binPath, "\\", "/")
	lower := strings.ToLower(norm)
	if strings.Contains(lower, "/reconflow/") || strings.Contains(lower, "/reconflow-agent/") {
		return "legacy"
	}
	if strings.HasPrefix(norm, "/usr/local/") || strings.HasPrefix(norm, "/usr/bin/") || strings.HasPrefix(norm, "/opt/") {
		return "system"
	}
	return "user"
}

func loadManifest(stateDir string) agentManifest {
	m := agentManifest{SchemaVersion: 3, Tools: map[string]manifestEntry{}}
	raw, err := os.ReadFile(filepath.Join(stateDir, "manifest.json"))
	if err != nil {
		return m
	}
	_ = json.Unmarshal(raw, &m)
	if m.Tools == nil {
		m.Tools = map[string]manifestEntry{}
	}
	return m
}

func saveManifest(stateDir string, m agentManifest) {
	if stateDir == "" {
		return
	}
	m.SchemaVersion = 3
	m.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
	_ = os.MkdirAll(stateDir, 0o700)
	if data, err := json.MarshalIndent(m, "", "  "); err == nil {
		_ = os.WriteFile(filepath.Join(stateDir, "manifest.json"), data, 0o600)
	}
}

var helpFlagTokenRe = regexp.MustCompile(`(?:^|[\s,(])(--?[a-zA-Z][a-zA-Z0-9_-]{0,40})\b`)

func probeSupportedFlags(binPath string) []string {
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, binPath, "--help")
	cmd.Env = append(os.Environ(), "NO_COLOR=1")
	out, _ := cmd.CombinedOutput()
	if len(out) < 32 {
		ctx2, cancel2 := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel2()
		cmd2 := exec.CommandContext(ctx2, binPath, "-h")
		cmd2.Env = append(os.Environ(), "NO_COLOR=1")
		out2, _ := cmd2.CombinedOutput()
		if len(out2) > len(out) {
			out = out2
		}
	}
	seen := map[string]bool{}
	var flags []string
	for _, m := range helpFlagTokenRe.FindAllStringSubmatch(string(out), -1) {
		if len(m) > 1 && !seen[m[1]] {
			seen[m[1]] = true
			flags = append(flags, m[1])
			if len(flags) >= 200 {
				break
			}
		}
	}
	return flags
}

// DetectTools checks all allowlisted recon tools on standard PATH (with legacy fallback),
// verifies httpx is ProjectDiscovery's (not Python's), and collects B3 supported flags.
func DetectTools(execMgr *executor.Executor, stateDir string) map[string]ToolStatus {
	tools := AllDetectableTools
	out := make(map[string]ToolStatus, len(tools))
	now := time.Now().UTC().Format(time.RFC3339)
	manifest := loadManifest(stateDir)

	for _, name := range tools {
		binPath, err := execMgr.ResolveBinary(name)
		if err != nil {
			out[name] = ToolStatus{Installed: false, CheckedAt: now}
			continue
		}
		verLine, rawOut := detectToolVersion(binPath)
		if name == "httpx" && !strings.Contains(strings.ToLower(rawOut), "projectdiscovery") {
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
		scope := ClassifyToolScope(binPath)
		meta := manifest.Tools[name]
		out[name] = ToolStatus{
			Installed:          true,
			Version:            verLine,
			Path:               binPath,
			Scope:              scope,
			ManagedByReconFlow: meta.ManagedByReconFlow,
			CommitOrChecksum:   meta.CommitOrChecksum,
			InstalledAt:        meta.InstalledAt,
			CheckedAt:          now,
			SupportedFlags:     probeSupportedFlags(binPath),
		}
	}
	return out
}

// LoadEmbeddedToolboxManifest reads /etc/reconflow/tool-manifest.json if present inside the Kali toolbox image.
func LoadEmbeddedToolboxManifest() map[string]any {
	raw, err := os.ReadFile("/etc/reconflow/tool-manifest.json")
	if err != nil {
		return nil
	}
	var parsed map[string]any
	if err := json.Unmarshal(raw, &parsed); err != nil {
		return nil
	}
	return parsed
}

// detectToolVersion tries `-v`, then `-version`, then `--version`.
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

func canUseSystemHelper() bool {
	if _, err := os.Stat(config.DefaultInstallHelperPath); err != nil {
		return false
	}
	if os.Geteuid() == 0 {
		return true
	}
	return !hasNoNewPrivileges()
}

func userHomeDir() string {
	if h, err := os.UserHomeDir(); err == nil && h != "" {
		return h
	}
	return os.Getenv("HOME")
}

// InstallTool installs or updates one allowlisted tool into standard manual locations:
//   - System-wide (default when root or fixed-recipe install-helper is available):
//     Go in /usr/local/go, Go tools in /usr/local/bin, Python tools in /opt/<tool> with /usr/local/bin/<tool> launcher.
//   - User-only (non-root without helper):
//     Go in ~/.local/go, Go tools in ~/go/bin, uv in ~/.local/bin/uv, Python tools in ~/.local/share/<tool>
//     with launcher in ~/.local/bin/<tool>, and PATH added idempotently to ~/.profile and ~/.bashrc.
// Never installs tool binaries, Go toolchains, or git repos inside /var/lib/reconflow-agent or ~/reconflow.
func InstallTool(ctx context.Context, cfg *config.Config, tool string, forceReinstall bool, onLog func(stream, line string)) error {
	if cfg.Mode == "toolbox" {
		return fmt.Errorf("toolbox container is immutable; %s is managed by the toolbox image", tool)
	}
	if cfg.Mode != "allow-installs" {
		return fmt.Errorf("agent is in recon-only mode; cannot install %s", tool)
	}

	stateDir := resolveStateDir(cfg)
	execMgr := executor.New(stateDir)
	meta := RecipeMetadata[tool]

	// Detect existing working binary first and reuse unless forceReinstall/update is requested
	if !forceReinstall {
		if existingPath, err := execMgr.ResolveBinary(tool); err == nil && existingPath != "" {
			scope := ClassifyToolScope(existingPath)
			if scope != "legacy" {
				ver, raw := detectToolVersion(existingPath)
				isGoodHttpx := tool != "httpx" || strings.Contains(strings.ToLower(raw), "projectdiscovery")
				if isGoodHttpx && ver != "" {
					if onLog != nil {
						onLog("stdout", fmt.Sprintf("%s %s is already installed at %s (%s) — reusing without duplicating.", tool, ver, existingPath, scope))
					}
					return nil
				}
			}
		}
	}

	if err := runPreInstallDependencyCheck(stateDir, tool, onLog); err != nil {
		return err
	}

	// Path 1: System-wide installation via fixed-recipe root-owned install-helper
	if canUseSystemHelper() {
		if onLog != nil {
			onLog("stdout", fmt.Sprintf("Installing %s system-wide into standard locations (/usr/local/bin) via fixed-recipe install-helper...", tool))
		}
		if err := runInstallHelper(ctx, "install-tool", tool, onLog); err != nil {
			return fmt.Errorf("system install of %s failed: %w", tool, err)
		}
		installedPath := filepath.Join("/usr/local/bin", tool)
		if _, statErr := os.Stat(installedPath); statErr != nil {
			if p, lookErr := exec.LookPath(tool); lookErr == nil {
				installedPath = p
			}
		}
		ver, _ := detectToolVersion(installedPath)
		verifyPostInstallEnvironment(ctx, tool, installedPath, "system", "", onLog)
		recordManagedTool(stateDir, tool, installedPath, "system", ver, meta.PinnedRef)
		runToolPostInstallSteps(ctx, cfg, tool, installedPath, onLog)
		return nil
	}

	// Path 2: Standard user-only installation (never under stateDir/bin or ~/reconflow)
	home := userHomeDir()
	if home == "" {
		return fmt.Errorf("cannot determine HOME directory for user-only install of %s", tool)
	}
	goBinDir := filepath.Join(home, "go", "bin")
	localBinDir := filepath.Join(home, ".local", "bin")
	localShareDir := filepath.Join(home, ".local", "share")
	for _, d := range []string{goBinDir, localBinDir, localShareDir} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			return fmt.Errorf("create standard user dir %s: %w", d, err)
		}
	}
	ensureUserStandardPathBlock(home, onLog)

	if pkg, ok := GoToolPackages[tool]; ok {
		goBin := findGoBinary(home)
		if goBin == "" {
			if onLog != nil {
				onLog("stdout", "Go not found — installing official Go toolchain into "+filepath.Join(home, ".local", "go")+"...")
			}
			installedGo, err := installGoToUserLocal(ctx, home, onLog)
			if err != nil {
				return fmt.Errorf("Go bootstrap into ~/.local/go failed: %w", err)
			}
			goBin = installedGo
		}
		cgoVal := "1"
		if enabled, hasFlag := GoToolCGO[tool]; hasFlag && !enabled {
			cgoVal = "0"
		}
		if onLog != nil {
			onLog("stdout", fmt.Sprintf("$ CGO_ENABLED=%s GOBIN=%s %s install -v %s", cgoVal, goBinDir, goBin, pkg))
		}
		cmd := exec.CommandContext(ctx, goBin, "install", "-v", pkg)
		cmd.Env = append(os.Environ(),
			"NO_COLOR=1",
			"CGO_ENABLED="+cgoVal,
			"GOBIN="+goBinDir,
			"GOPATH="+filepath.Join(home, "go"),
			"PATH="+strings.Join([]string{filepath.Dir(goBin), goBinDir, localBinDir, "/usr/local/go/bin", "/usr/local/bin", "/usr/bin", "/bin"}, ":"),
		)
		if err := runStreamingCommand(ctx, cmd, onLog); err != nil {
			if fb, hasFb := ReleaseFallbacks[tool]; hasFb {
				if onLog != nil {
					onLog("stderr", fmt.Sprintf("go install %s failed (%v); attempting official GitHub release binary fallback (%s)...", tool, err, fb.Repo))
				}
				fbPath, fbTag, fbErr := installFromGithubRelease(ctx, fb.Repo, fb.Binary, goBinDir, onLog)
				if fbErr != nil {
					return fmt.Errorf("go install %s failed (%v) and release fallback failed (%v)", tool, err, fbErr)
				}
				ver, _ := detectToolVersion(fbPath)
				verifyPostInstallEnvironment(ctx, tool, fbPath, "user", home, onLog)
				recordManagedTool(stateDir, tool, fbPath, "user", ver, fbTag)
				runToolPostInstallSteps(ctx, cfg, tool, fbPath, onLog)
				return nil
			}
			return fmt.Errorf("go install %s failed: %w", tool, err)
		}
		installedPath := filepath.Join(goBinDir, tool)
		ver, _ := detectToolVersion(installedPath)
		verifyPostInstallEnvironment(ctx, tool, installedPath, "user", home, onLog)
		recordManagedTool(stateDir, tool, installedPath, "user", ver, meta.PinnedRef)
		runToolPostInstallSteps(ctx, cfg, tool, installedPath, onLog)
		return nil
	}

	if spec, ok := UvRepoTools[tool]; ok {
		uvBin := findUvBinary(home)
		if uvBin == "" {
			if onLog != nil {
				onLog("stdout", "uv not found — installing official uv binary into "+localBinDir+"...")
			}
			installedUv, err := installUvToUserLocal(ctx, localBinDir, onLog)
			if err != nil {
				return fmt.Errorf("uv install into ~/.local/bin failed: %w", err)
			}
			uvBin = installedUv
		}
		repoDir := filepath.Join(localShareDir, tool)
		if _, err := os.Stat(filepath.Join(repoDir, ".git")); err == nil {
			gitCmd := exec.CommandContext(ctx, "git", "-C", repoDir, "pull", "--ff-only")
			if err := runStreamingCommand(ctx, gitCmd, onLog); err != nil {
				return fmt.Errorf("git pull %s failed: %w", tool, err)
			}
		} else {
			_ = os.RemoveAll(repoDir)
			gitCmd := exec.CommandContext(ctx, "git", "clone", "--depth", "1", spec.Repo, repoDir)
			if err := runStreamingCommand(ctx, gitCmd, onLog); err != nil {
				return fmt.Errorf("git clone %s failed: %w", tool, err)
			}
		}
		syncCmd := exec.CommandContext(ctx, uvBin, "sync")
		syncCmd.Dir = repoDir
		if err := runStreamingCommand(ctx, syncCmd, onLog); err != nil {
			return fmt.Errorf("uv sync %s failed: %w", tool, err)
		}
		launcherPath := filepath.Join(localBinDir, tool)
		launcherScript := fmt.Sprintf("#!/bin/sh\nif [ -x \"%s/.venv/bin/%s\" ]; then\n  exec \"%s/.venv/bin/%s\" \"$@\"\nfi\nexec %s run --no-sync --project %s %s \"$@\"\n", repoDir, spec.Entry, repoDir, spec.Entry, uvBin, repoDir, spec.Entry)
		if err := os.WriteFile(launcherPath, []byte(launcherScript), 0o755); err != nil {
			return fmt.Errorf("write launcher %s: %w", launcherPath, err)
		}
		ver, _ := detectToolVersion(launcherPath)
		verifyPostInstallEnvironment(ctx, tool, launcherPath, "user", home, onLog)
		recordManagedTool(stateDir, tool, launcherPath, "user", ver, meta.PinnedRef)
		return nil
	}

	if spec, ok := UvPipTools[tool]; ok {
		uvBin := findUvBinary(home)
		if uvBin == "" {
			if onLog != nil {
				onLog("stdout", "uv not found — installing official uv binary into "+localBinDir+"...")
			}
			installedUv, err := installUvToUserLocal(ctx, localBinDir, onLog)
			if err != nil {
				return fmt.Errorf("uv install into ~/.local/bin failed: %w", err)
			}
			uvBin = installedUv
		}
		toolDir := filepath.Join(localShareDir, tool)
		venvDir := filepath.Join(toolDir, ".venv")
		_ = os.MkdirAll(toolDir, 0o755)
		venvCmd := exec.CommandContext(ctx, uvBin, "venv", "--clear", venvDir)
		if err := runStreamingCommand(ctx, venvCmd, onLog); err != nil {
			return fmt.Errorf("uv venv %s failed: %w", tool, err)
		}
		pipCmd := exec.CommandContext(ctx, uvBin, "pip", "install", "--python", filepath.Join(venvDir, "bin", "python"), spec.Package)
		if err := runStreamingCommand(ctx, pipCmd, onLog); err != nil {
			return fmt.Errorf("uv pip install %s failed: %w", tool, err)
		}
		launcherPath := filepath.Join(localBinDir, tool)
		launcherScript := fmt.Sprintf("#!/bin/sh\nexec \"%s/bin/%s\" \"$@\"\n", venvDir, spec.Entry)
		if err := os.WriteFile(launcherPath, []byte(launcherScript), 0o755); err != nil {
			return fmt.Errorf("write launcher %s: %w", launcherPath, err)
		}
		ver, _ := detectToolVersion(launcherPath)
		verifyPostInstallEnvironment(ctx, tool, launcherPath, "user", home, onLog)
		recordManagedTool(stateDir, tool, launcherPath, "user", ver, meta.PinnedRef)
		return nil
	}

	if spec, ok := ScriptRepoTools[tool]; ok {
		repoDir := filepath.Join(localShareDir, tool)
		if _, err := os.Stat(filepath.Join(repoDir, ".git")); err == nil {
			gitCmd := exec.CommandContext(ctx, "git", "-C", repoDir, "pull", "--ff-only")
			if err := runStreamingCommand(ctx, gitCmd, onLog); err != nil {
				return fmt.Errorf("git pull %s failed: %w", tool, err)
			}
		} else {
			_ = os.RemoveAll(repoDir)
			gitCmd := exec.CommandContext(ctx, "git", "clone", "--depth", "1", spec.Repo, repoDir)
			if err := runStreamingCommand(ctx, gitCmd, onLog); err != nil {
				return fmt.Errorf("git clone %s failed: %w", tool, err)
			}
		}
		launcherPath := filepath.Join(localBinDir, tool)
		var launcherScript string
		if spec.Runtime == "python" {
			uvBin := findUvBinary(home)
			if uvBin == "" {
				installedUv, err := installUvToUserLocal(ctx, localBinDir, onLog)
				if err != nil {
					return fmt.Errorf("uv install into ~/.local/bin failed: %w", err)
				}
				uvBin = installedUv
			}
			venvDir := filepath.Join(repoDir, ".venv")
			if err := runStreamingCommand(ctx, exec.CommandContext(ctx, uvBin, "venv", "--clear", venvDir), onLog); err != nil {
				return fmt.Errorf("uv venv %s failed: %w", tool, err)
			}
			reqFile := filepath.Join(repoDir, "requirements.txt")
			if _, err := os.Stat(reqFile); err == nil {
				if err := runStreamingCommand(ctx, exec.CommandContext(ctx, uvBin, "pip", "install", "--python", filepath.Join(venvDir, "bin", "python"), "-r", reqFile), onLog); err != nil {
					return fmt.Errorf("uv pip install requirements %s failed: %w", tool, err)
				}
			}
			launcherScript = fmt.Sprintf("#!/bin/sh\nexec \"%s/bin/python\" \"%s/%s\" \"$@\"\n", venvDir, repoDir, spec.ScriptPath)
		} else {
			launcherScript = fmt.Sprintf("#!/bin/sh\nexec perl \"%s/%s\" \"$@\"\n", repoDir, spec.ScriptPath)
		}
		if err := os.WriteFile(launcherPath, []byte(launcherScript), 0o755); err != nil {
			return fmt.Errorf("write launcher %s: %w", launcherPath, err)
		}
		ver, _ := detectToolVersion(launcherPath)
		verifyPostInstallEnvironment(ctx, tool, launcherPath, "user", home, onLog)
		recordManagedTool(stateDir, tool, launcherPath, "user", ver, meta.PinnedRef)
		return nil
	}

	if aptPkg, ok := AptTools[tool]; ok {
		return fmt.Errorf("%s requires sudo/root package install: sudo apt-get update && sudo apt-get install -y %s", tool, aptPkg)
	}

	return fmt.Errorf("no install recipe for tool %q", tool)
}

func recordManagedTool(stateDir, tool, binPath, scope, version, commitOrChecksum string) {
	m := loadManifest(stateDir)
	m.Tools[tool] = manifestEntry{
		Version:            version,
		Path:               binPath,
		Scope:              scope,
		ManagedByReconFlow: true,
		CommitOrChecksum:   commitOrChecksum,
		InstalledAt:        time.Now().UTC().Format(time.RFC3339),
	}
	saveManifest(stateDir, m)
}

func runToolPostInstallSteps(ctx context.Context, cfg *config.Config, tool, binPath string, onLog func(stream, line string)) {
	switch tool {
	case "nuclei":
		updateNucleiTemplatesBestEffort(ctx, cfg, onLog)
	case "webanalyze":
		if onLog != nil {
			onLog("stdout", "Updating webanalyze Wappalyzer technologies.json...")
		}
		uCtx, cancel := context.WithTimeout(ctx, 90*time.Second)
		defer cancel()
		cmd := exec.CommandContext(uCtx, binPath, "-update")
		cmd.Env = append(os.Environ(), "NO_COLOR=1")
		if err := runStreamingCommand(uCtx, cmd, onLog); err != nil && onLog != nil {
			onLog("stderr", fmt.Sprintf("Note: webanalyze -update skipped (%v); retry manually when online.", err))
		}
	case "gf":
		installPinnedGfPatternsBestEffort(ctx, onLog)
	}
}

func installPinnedGfPatternsBestEffort(ctx context.Context, onLog func(stream, line string)) {
	home := userHomeDir()
	if home == "" {
		return
	}
	gfDir := filepath.Join(home, ".gf")
	tmpDir, err := os.MkdirTemp("", "rf-gf-patterns-*")
	if err != nil {
		return
	}
	defer os.RemoveAll(tmpDir)
	if onLog != nil {
		onLog("stdout", fmt.Sprintf("Installing pinned 1ndianl33t/Gf-Patterns (%s) into %s...", PinnedGfPatternsCommit[:10], gfDir))
	}
	uCtx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	if err := runStreamingCommand(uCtx, exec.CommandContext(uCtx, "git", "clone", "--no-checkout", "https://github.com/1ndianl33t/Gf-Patterns.git", tmpDir), onLog); err != nil {
		if onLog != nil {
			onLog("stderr", fmt.Sprintf("Note: gf patterns clone skipped (%v)", err))
		}
		return
	}
	if err := runStreamingCommand(uCtx, exec.CommandContext(uCtx, "git", "-C", tmpDir, "checkout", PinnedGfPatternsCommit), onLog); err != nil {
		if onLog != nil {
			onLog("stderr", fmt.Sprintf("Note: gf patterns checkout skipped (%v)", err))
		}
		return
	}
	if err := os.MkdirAll(gfDir, 0o755); err != nil {
		return
	}
	matches, _ := filepath.Glob(filepath.Join(tmpDir, "*.json"))
	for _, src := range matches {
		data, err := os.ReadFile(src)
		if err != nil {
			continue
		}
		_ = os.WriteFile(filepath.Join(gfDir, filepath.Base(src)), data, 0o644)
	}
}

func installFromGithubRelease(ctx context.Context, repo, binaryName, destDir string, onLog func(stream, line string)) (string, string, error) {
	reqCtx, cancel := context.WithTimeout(ctx, 3*time.Minute)
	defer cancel()
	metaURL := fmt.Sprintf("https://api.github.com/repos/%s/releases/latest", repo)
	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, metaURL, nil)
	if err != nil {
		return "", "", err
	}
	req.Header.Set("Accept", "application/vnd.github+json")
	req.Header.Set("User-Agent", "reconflow-agent/"+config.AgentVersion)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return "", "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", "", fmt.Errorf("HTTP %d querying %s", resp.StatusCode, metaURL)
	}
	var release struct {
		TagName string `json:"tag_name"`
		Assets  []struct {
			Name               string `json:"name"`
			BrowserDownloadURL string `json:"browser_download_url"`
		} `json:"assets"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 4*1024*1024)).Decode(&release); err != nil {
		return "", "", err
	}
	archTokens := []string{runtime.GOARCH}
	if runtime.GOARCH == "amd64" {
		archTokens = append(archTokens, "x86_64", "x64")
	} else if runtime.GOARCH == "arm64" {
		archTokens = append(archTokens, "aarch64")
	}
	var assetURL, assetName string
	for _, a := range release.Assets {
		lower := strings.ToLower(a.Name)
		if !strings.Contains(lower, "linux") {
			continue
		}
		if !strings.HasSuffix(lower, ".zip") && !strings.HasSuffix(lower, ".tar.gz") && !strings.HasSuffix(lower, ".tgz") {
			continue
		}
		for _, tok := range archTokens {
			if strings.Contains(lower, tok) {
				assetURL = a.BrowserDownloadURL
				assetName = a.Name
				break
			}
		}
		if assetURL != "" {
			break
		}
	}
	if assetURL == "" {
		return "", "", fmt.Errorf("no matching linux/%s release asset found for %s", runtime.GOARCH, repo)
	}
	if onLog != nil {
		onLog("stdout", fmt.Sprintf("Downloading release fallback %s (%s)...", assetName, release.TagName))
	}
	dlReq, err := http.NewRequestWithContext(reqCtx, http.MethodGet, assetURL, nil)
	if err != nil {
		return "", "", err
	}
	dlReq.Header.Set("User-Agent", "reconflow-agent/"+config.AgentVersion)
	dlResp, err := http.DefaultClient.Do(dlReq)
	if err != nil {
		return "", "", err
	}
	defer dlResp.Body.Close()
	if dlResp.StatusCode != http.StatusOK {
		return "", "", fmt.Errorf("HTTP %d downloading %s", dlResp.StatusCode, assetName)
	}
	tmpFile, err := os.CreateTemp("", "rf-rel-*")
	if err != nil {
		return "", "", err
	}
	tmpPath := tmpFile.Name()
	defer os.Remove(tmpPath)
	if _, err := io.Copy(tmpFile, io.LimitReader(dlResp.Body, 200*1024*1024)); err != nil {
		_ = tmpFile.Close()
		return "", "", err
	}
	_ = tmpFile.Close()

	if err := os.MkdirAll(destDir, 0o755); err != nil {
		return "", "", err
	}
	destPath := filepath.Join(destDir, binaryName)
	lowerAsset := strings.ToLower(assetName)
	var extracted bool
	if strings.HasSuffix(lowerAsset, ".zip") {
		zr, err := zip.OpenReader(tmpPath)
		if err != nil {
			return "", "", err
		}
		defer zr.Close()
		for _, f := range zr.File {
			if filepath.Base(f.Name) == binaryName && !f.FileInfo().IsDir() {
				rc, err := f.Open()
				if err != nil {
					return "", "", err
				}
				out, err := os.OpenFile(destPath+".tmp", os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o755)
				if err != nil {
					_ = rc.Close()
					return "", "", err
				}
				_, copyErr := io.Copy(out, io.LimitReader(rc, 200*1024*1024))
				_ = rc.Close()
				_ = out.Close()
				if copyErr != nil {
					_ = os.Remove(destPath + ".tmp")
					return "", "", copyErr
				}
				if err := os.Rename(destPath+".tmp", destPath); err != nil {
					return "", "", err
				}
				extracted = true
				break
			}
		}
	} else {
		f, err := os.Open(tmpPath)
		if err != nil {
			return "", "", err
		}
		defer f.Close()
		gzr, err := gzip.NewReader(f)
		if err != nil {
			return "", "", err
		}
		defer gzr.Close()
		tr := tar.NewReader(gzr)
		for {
			hdr, err := tr.Next()
			if err == io.EOF {
				break
			}
			if err != nil {
				return "", "", err
			}
			if hdr.Typeflag == tar.TypeReg && filepath.Base(hdr.Name) == binaryName {
				out, err := os.OpenFile(destPath+".tmp", os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o755)
				if err != nil {
					return "", "", err
				}
				_, copyErr := io.Copy(out, io.LimitReader(tr, 200*1024*1024))
				_ = out.Close()
				if copyErr != nil {
					_ = os.Remove(destPath + ".tmp")
					return "", "", copyErr
				}
				if err := os.Rename(destPath+".tmp", destPath); err != nil {
					return "", "", err
				}
				extracted = true
				break
			}
		}
	}
	if !extracted {
		return "", "", fmt.Errorf("binary %q not found inside %s", binaryName, assetName)
	}
	return destPath, release.TagName, nil
}

func updateNucleiTemplatesBestEffort(ctx context.Context, cfg *config.Config, onLog func(stream, line string)) {
	if onLog != nil {
		onLog("stdout", "Updating nuclei templates (~/nuclei-templates, non-intrusive)...")
	}
	tplCtx, tplCancel := context.WithTimeout(ctx, 4*time.Minute)
	defer tplCancel()
	if tplErr := UpdateNucleiTemplates(tplCtx, cfg, onLog); tplErr != nil && onLog != nil {
		onLog("stderr", fmt.Sprintf("Note: nuclei template update skipped or timed out (%v); you can retry later.", tplErr))
	}
}

// UninstallTool removes a tool when managed by ReconFlow (or when confirmUnmanaged == true).
func UninstallTool(ctx context.Context, cfg *config.Config, tool string, confirmUnmanaged bool, onLog func(stream, line string)) error {
	if cfg.Mode == "toolbox" {
		return fmt.Errorf("toolbox container is immutable; %s is managed by the toolbox image", tool)
	}
	if cfg.Mode != "allow-installs" {
		return fmt.Errorf("agent is in recon-only mode; cannot uninstall %s", tool)
	}
	stateDir := resolveStateDir(cfg)
	m := loadManifest(stateDir)
	entry := m.Tools[tool]
	if !entry.ManagedByReconFlow && !confirmUnmanaged {
		return fmt.Errorf("%s was not installed by ReconFlow; explicit confirmation is required to uninstall an unmanaged tool", tool)
	}

	execMgr := executor.New(stateDir)
	binPath, _ := execMgr.ResolveBinary(tool)
	scope := entry.Scope
	if scope == "" && binPath != "" {
		scope = ClassifyToolScope(binPath)
	}

	if scope == "system" && canUseSystemHelper() {
		if err := runInstallHelper(ctx, "uninstall-tool", tool, onLog); err != nil {
			return fmt.Errorf("system uninstall of %s failed: %w", tool, err)
		}
	} else if scope == "legacy" {
		_ = os.Remove(filepath.Join(stateDir, "bin", tool))
		_ = os.RemoveAll(filepath.Join(stateDir, "uv-tools", tool))
	} else {
		home := userHomeDir()
		_ = os.Remove(filepath.Join(home, "go", "bin", tool))
		_ = os.Remove(filepath.Join(home, ".local", "bin", tool))
		_ = os.RemoveAll(filepath.Join(home, ".local", "share", tool))
	}

	delete(m.Tools, tool)
	saveManifest(stateDir, m)
	if onLog != nil {
		onLog("stdout", fmt.Sprintf("Uninstalled %s (%s scope).", tool, scope))
	}
	return nil
}

// RepairLegacyTools migrates tools found in legacy ReconFlow directories into standard
// system/user locations, verifies them, and optionally cleans up legacy copies when cleanupLegacy == true.
func RepairLegacyTools(ctx context.Context, cfg *config.Config, cleanupLegacy bool, onLog func(stream, line string)) ([]string, error) {
	if cfg.Mode != "allow-installs" {
		return nil, fmt.Errorf("agent is in recon-only mode; cannot repair tool installs")
	}
	stateDir := resolveStateDir(cfg)
	execMgr := executor.New(stateDir)
	detected := DetectTools(execMgr, stateDir)

	var repaired []string
	for name, st := range detected {
		if !st.Installed || st.Scope != "legacy" {
			continue
		}
		if onLog != nil {
			onLog("stdout", fmt.Sprintf("Repairing legacy install of %s (%s) -> standard location...", name, st.Path))
		}
		if err := InstallTool(ctx, cfg, name, true, onLog); err != nil {
			return repaired, fmt.Errorf("repair %s failed: %w", name, err)
		}
		repaired = append(repaired, name)
		if cleanupLegacy {
			if canUseSystemHelper() {
				_ = runInstallHelper(ctx, "cleanup-legacy", name, onLog)
			}
			_ = os.Remove(filepath.Join(stateDir, "bin", name))
			_ = os.RemoveAll(filepath.Join(stateDir, "uv-tools", name))
			if onLog != nil {
				onLog("stdout", fmt.Sprintf("Cleaned up legacy copy of %s from %s/bin.", name, stateDir))
			}
		}
	}
	return repaired, nil
}

func ensureUserStandardPathBlock(home string, onLog func(stream, line string)) {
	begin := "# >>> reconflow standard paths >>>"
	end := "# <<< reconflow standard paths <<<"
	block := begin + "\nexport PATH=\"$HOME/.local/go/bin:$HOME/go/bin:$HOME/.local/bin:$PATH\"\n" + end + "\n"
	rcFiles := []string{
		filepath.Join(home, ".profile"),
		filepath.Join(home, ".bashrc"),
	}
	// Also update ~/.zshrc if the user already has one or zsh is installed
	zshrc := filepath.Join(home, ".zshrc")
	if _, err := os.Stat(zshrc); err == nil {
		rcFiles = append(rcFiles, zshrc)
	} else if _, err := exec.LookPath("zsh"); err == nil {
		rcFiles = append(rcFiles, zshrc)
	}
	for _, rc := range rcFiles {
		raw, _ := os.ReadFile(rc)
		content := string(raw)
		if strings.Contains(content, begin) {
			continue
		}
		if len(content) > 0 && !strings.HasSuffix(content, "\n") {
			content += "\n"
		}
		if err := os.WriteFile(rc, []byte(content+block), 0o644); err == nil && onLog != nil {
			onLog("stdout", "Added standard PATH entries ($HOME/go/bin, $HOME/.local/bin, $HOME/.local/go/bin) to "+rc)
		}
	}
}

// verifyPostInstallEnvironment checks after installation that the tool binary exists,
// executes cleanly (version check), and is reachable via PATH in a standard shell environment.
// In user scope, if PATH resolution fails, it automatically updates shell rc files and re-checks.
func verifyPostInstallEnvironment(ctx context.Context, tool, installedPath, scope, home string, onLog func(stream, line string)) {
	logLine := func(stream, msg string) {
		if onLog != nil {
			onLog(stream, msg)
		}
	}
	logLine("stdout", fmt.Sprintf("--- Post-install environment check for %s ---", tool))

	// 1. Verify binary exists and executes with version flag
	ver, raw := detectToolVersion(installedPath)
	if ver != "" {
		logLine("stdout", fmt.Sprintf("  [OK]   Binary verified: %s (%s)", installedPath, ver))
	} else {
		logLine("stderr", fmt.Sprintf("  [WARN] Binary installed at %s, but version probe returned empty output", installedPath))
	}
	if tool == "httpx" && raw != "" && !strings.Contains(strings.ToLower(raw), "projectdiscovery") {
		logLine("stderr", "  [WARN] Installed httpx binary does not appear to be ProjectDiscovery httpx")
	}

	// 2. Check if the tool is resolvable in a clean login shell environment (PATH check)
	resolveInShell := func() string {
		checkCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
		defer cancel()
		shellBin := "sh"
		if p, err := exec.LookPath("bash"); err == nil && p != "" {
			shellBin = p
		}
		probeScript := fmt.Sprintf("command -v %s 2>/dev/null || true", tool)
		if scope == "user" && home != "" {
			probeScript = fmt.Sprintf("[ -f \"$HOME/.profile\" ] && . \"$HOME/.profile\" >/dev/null 2>&1 || true; [ -f \"$HOME/.bashrc\" ] && . \"$HOME/.bashrc\" >/dev/null 2>&1 || true; command -v %s 2>/dev/null || true", tool)
		}
		cmd := exec.CommandContext(checkCtx, shellBin, "-lc", probeScript)
		if home != "" {
			cmd.Env = append(os.Environ(), "HOME="+home)
		}
		out, _ := cmd.Output()
		return strings.TrimSpace(string(out))
	}

	resolved := resolveInShell()
	if resolved == "" && scope == "user" && home != "" {
		ensureUserStandardPathBlock(home, onLog)
		resolved = resolveInShell()
	}

	switch {
	case resolved == installedPath:
		logLine("stdout", fmt.Sprintf("  [OK]   Environment PATH: %s is on PATH (%s) — ready to run directly", tool, resolved))
	case resolved != "":
		logLine("stderr", fmt.Sprintf("  [WARN] Environment PATH: \"%s\" resolves to %s instead of %s; ensure %s appears earlier in PATH", tool, resolved, installedPath, filepath.Dir(installedPath)))
	default:
		binDir := filepath.Dir(installedPath)
		logLine("stderr", fmt.Sprintf("  [WARN] Environment PATH: %s was not found on default login PATH (installed at %s). Add to your shell: export PATH=\"$PATH:%s\" && source ~/.bashrc", tool, installedPath, binDir))
	}
	if scope == "user" {
		logLine("stdout", fmt.Sprintf("  [INFO] For already-open terminals, run: source ~/.bashrc  (then test with: %s -version)", tool))
	}
}

func findGoBinary(home string) string {
	candidates := []string{
		"/usr/local/go/bin/go",
	}
	if home != "" {
		candidates = append(candidates, filepath.Join(home, ".local", "go", "bin", "go"))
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

func findUvBinary(home string) string {
	candidates := []string{
		"/usr/local/bin/uv",
	}
	if home != "" {
		candidates = append(candidates, filepath.Join(home, ".local", "bin", "uv"))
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

func installUvToUserLocal(ctx context.Context, localBinDir string, onLog func(stream, line string)) (string, error) {
	var archTriple string
	switch runtime.GOARCH {
	case "amd64":
		archTriple = "x86_64"
	case "arm64":
		archTriple = "aarch64"
	default:
		return "", fmt.Errorf("unsupported architecture for uv: %s", runtime.GOARCH)
	}
	if err := os.MkdirAll(localBinDir, 0o755); err != nil {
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
		uvPath, err := downloadAndExtractUv(ctx, dlURL, localBinDir)
		if err == nil {
			if onLog != nil {
				onLog("stdout", "Installed uv into "+uvPath)
			}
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
		if copyErr != nil || closeErr != nil {
			_ = os.Remove(tmp)
			if copyErr != nil {
				return "", copyErr
			}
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

func installGoToUserLocal(ctx context.Context, home string, onLog func(stream, line string)) (string, error) {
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

	localRoot := filepath.Join(home, ".local")
	_ = os.RemoveAll(filepath.Join(localRoot, "go"))
	if err := os.MkdirAll(localRoot, 0o755); err != nil {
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
		dest := filepath.Join(localRoot, cleanRel)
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

	goBin := filepath.Join(localRoot, "go", "bin", "go")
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
	cmd.Env = append(os.Environ(), "NO_COLOR=1")
	return runStreamingCommand(ctx, cmd, onLog)
}

func runInstallHelper(ctx context.Context, action, tool string, onLog func(stream, line string)) error {
	allowedActions := map[string]bool{
		"install-base":   true,
		"install-go":     true,
		"install-uv":     true,
		"install-tool":   true,
		"uninstall-tool": true,
		"cleanup-legacy": true,
	}
	if !allowedActions[action] {
		return fmt.Errorf("install-helper action %q is not allowlisted", action)
	}
	if _, err := os.Stat(config.DefaultInstallHelperPath); err != nil {
		return fmt.Errorf("install helper %s not present", config.DefaultInstallHelperPath)
	}
	args := []string{action}
	if tool != "" {
		args = append(args, tool)
	}
	if os.Geteuid() == 0 {
		if onLog != nil {
			onLog("stdout", fmt.Sprintf("$ %s %s", config.DefaultInstallHelperPath, strings.Join(args, " ")))
		}
		cmd := exec.CommandContext(ctx, config.DefaultInstallHelperPath, args...)
		return runStreamingCommand(ctx, cmd, onLog)
	}
	if hasNoNewPrivileges() {
		return fmt.Errorf("cannot elevate with sudo because systemd NoNewPrivileges=yes is active; reinstall agent in allow-installs mode")
	}
	sudoArgs := append([]string{"-n", config.DefaultInstallHelperPath}, args...)
	if onLog != nil {
		onLog("stdout", fmt.Sprintf("$ sudo %s", strings.Join(sudoArgs, " ")))
	}
	cmd := exec.CommandContext(ctx, "sudo", sudoArgs...)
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

// DetectDependencies inspects standard system/user runtimes before installing tools.
func DetectDependencies(stateDir string) map[string]any {
	if stateDir == "" {
		stateDir = "/var/lib/reconflow-agent"
	}
	home := userHomeDir()
	diskFreeMb := freeDiskMB(stateDir)
	goPath := findGoBinary(home)
	uvPath := findUvBinary(home)
	gitPath, _ := exec.LookPath("git")
	pyPath, _ := exec.LookPath("python3")
	curlPath, _ := exec.LookPath("curl")
	installScope := "user"
	if canUseSystemHelper() {
		installScope = "system"
	}

	return map[string]any{
		"go":            probeDepInfo(goPath, "version"),
		"uv":            probeDepInfo(uvPath, "--version"),
		"git":           probeDepInfo(gitPath, "--version"),
		"python3":       probeDepInfo(pyPath, "--version"),
		"curl":          probeDepInfo(curlPath, "--version"),
		"diskFreeMb":    diskFreeMb,
		"installScope":  installScope,
		"runningAsRoot": os.Geteuid() == 0,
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

	home := userHomeDir()
	logLine("stdout", fmt.Sprintf("--- Dependency check for %s ---", tool))
	if canUseSystemHelper() {
		logLine("stdout", "  [OK]   Target scope: system-wide (/usr/local/bin, /opt) via fixed-recipe install-helper")
	} else {
		logLine("stdout", "  [OK]   Target scope: user-only (~/go/bin, ~/.local/bin, ~/.local/share)")
	}

	diskMb := freeDiskMB(stateDir)
	if diskMb >= 0 {
		if diskMb < 150 {
			msg := fmt.Sprintf("  [FAIL] Insufficient free disk space (%d MB free; need >= 150 MB)", diskMb)
			logLine("stderr", msg)
			return fmt.Errorf("dependency check failed for %s: only %d MB free", tool, diskMb)
		}
		logLine("stdout", fmt.Sprintf("  [OK]   Disk space: %d MB free", diskMb))
	}

	if _, isGo := GoToolPackages[tool]; isGo {
		if goBin := findGoBinary(home); goBin != "" {
			info := probeDepInfo(goBin, "version")
			logLine("stdout", fmt.Sprintf("  [OK]   go: %s (%s)", info["version"], goBin))
		} else if canUseSystemHelper() {
			logLine("stdout", "  [AUTO] go: not found — install-helper will install official Go into /usr/local/go")
		} else {
			logLine("stdout", "  [AUTO] go: not found — will install official Go into ~/.local/go")
		}
	} else if _, isUv := UvRepoTools[tool]; isUv {
		if uvBin := findUvBinary(home); uvBin != "" {
			info := probeDepInfo(uvBin, "--version")
			logLine("stdout", fmt.Sprintf("  [OK]   uv: %s (%s)", info["version"], uvBin))
		} else if canUseSystemHelper() {
			logLine("stdout", "  [AUTO] uv: not found — install-helper will install uv into /usr/local/bin")
		} else {
			logLine("stdout", "  [AUTO] uv: not found — will install uv into ~/.local/bin")
		}
		if gitBin, err := exec.LookPath("git"); err == nil {
			info := probeDepInfo(gitBin, "--version")
			logLine("stdout", fmt.Sprintf("  [OK]   git: %s (%s)", info["version"], gitBin))
		} else {
			logLine("stderr", "  [FAIL] git: missing (required to clone "+tool+")")
			return fmt.Errorf("dependency check failed for %s: git is not installed", tool)
		}
	} else if _, isUvPip := UvPipTools[tool]; isUvPip {
		if uvBin := findUvBinary(home); uvBin != "" {
			info := probeDepInfo(uvBin, "--version")
			logLine("stdout", fmt.Sprintf("  [OK]   uv: %s (%s)", info["version"], uvBin))
		} else if canUseSystemHelper() {
			logLine("stdout", "  [AUTO] uv: not found — install-helper will install uv into /usr/local/bin")
		} else {
			logLine("stdout", "  [AUTO] uv: not found — will install uv into ~/.local/bin")
		}
	} else if spec, isScript := ScriptRepoTools[tool]; isScript {
		if gitBin, err := exec.LookPath("git"); err == nil {
			info := probeDepInfo(gitBin, "--version")
			logLine("stdout", fmt.Sprintf("  [OK]   git: %s (%s)", info["version"], gitBin))
		} else {
			logLine("stderr", "  [FAIL] git: missing (required to clone "+tool+")")
			return fmt.Errorf("dependency check failed for %s: git is not installed", tool)
		}
		if spec.Runtime == "perl" {
			if perlBin, err := exec.LookPath("perl"); err == nil {
				logLine("stdout", fmt.Sprintf("  [OK]   perl: %s", perlBin))
			} else {
				logLine("stderr", "  [FAIL] perl: missing (required for "+tool+")")
				return fmt.Errorf("dependency check failed for %s: perl is not installed", tool)
			}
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
