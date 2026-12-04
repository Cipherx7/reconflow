package installer

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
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

// InstallTool installs or updates one allowlisted tool using its fixed official recipe.
// Requires agent mode == "allow-installs".
func InstallTool(ctx context.Context, cfg *config.Config, tool string, onLog func(stream, line string)) error {
	if cfg.Mode != "allow-installs" {
		return fmt.Errorf("agent is in recon-only mode; cannot install %s", tool)
	}

	// If Go package recipe exists
	if pkg, ok := GoToolPackages[tool]; ok {
		goBin, err := exec.LookPath("go")
		if err != nil {
			if _, statErr := os.Stat("/usr/local/go/bin/go"); statErr == nil {
				goBin = "/usr/local/go/bin/go"
			} else {
				// Invoke fixed-recipe root install helper if available
				if err := runInstallHelper(ctx, "install-go", onLog); err != nil {
					return fmt.Errorf("Go is not installed and install-helper failed: %w", err)
				}
				goBin = "/usr/local/go/bin/go"
			}
		}
		onLog("stdout", fmt.Sprintf("Installing %s via go install %s ...", tool, pkg))
		cmd := exec.CommandContext(ctx, goBin, "install", "-v", pkg)
		cmd.Env = append(os.Environ(), "GOBIN="+filepath.Join(cfg.StateDir, "bin"))
		out, err := cmd.CombinedOutput()
		for _, line := range strings.Split(strings.TrimSpace(string(out)), "\n") {
			if line != "" {
				onLog("stdout", line)
			}
		}
		if err != nil {
			return fmt.Errorf("go install %s failed: %w", tool, err)
		}
		if tool == "nuclei" {
			_ = UpdateNucleiTemplates(ctx, cfg, onLog)
		}
		return nil
	}

	// Python tools via uv (PEP 668 safe isolated venv)
	if uvSpec, ok := UvToolSpecs[tool]; ok {
		uvBin, err := exec.LookPath("uv")
		if err != nil {
			return fmt.Errorf("uv is not installed; install uv (https://docs.astral.sh/uv/) or run reconflow-agent doctor")
		}
		onLog("stdout", fmt.Sprintf("Installing %s via uv tool install %s ...", tool, uvSpec))
		cmd := exec.CommandContext(ctx, uvBin, "tool", "install", "--force", uvSpec)
		out, err := cmd.CombinedOutput()
		for _, line := range strings.Split(strings.TrimSpace(string(out)), "\n") {
			if line != "" {
				onLog("stdout", line)
			}
		}
		if err != nil {
			return fmt.Errorf("uv tool install %s failed: %w", tool, err)
		}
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
	onLog("stdout", "Updating nuclei templates (-update-templates)...")
	cmd := exec.CommandContext(ctx, binPath, "-update-templates")
	out, err := cmd.CombinedOutput()
	for _, line := range strings.Split(strings.TrimSpace(string(out)), "\n") {
		if line != "" {
			onLog("stdout", line)
		}
	}
	return err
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
	onLog("stdout", fmt.Sprintf("Invoking root-owned install-helper (%s)...", action))
	cmd := exec.CommandContext(ctx, "sudo", "-n", config.DefaultInstallHelperPath, action)
	out, err := cmd.CombinedOutput()
	for _, line := range strings.Split(strings.TrimSpace(string(out)), "\n") {
		if line != "" {
			onLog("stdout", line)
		}
	}
	return err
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

func firstNonEmptyLine(s string) string {
	for _, line := range strings.Split(s, "\n") {
		trimmed := strings.TrimSpace(line)
		if trimmed != "" {
			if len(trimmed) > 90 {
				return trimmed[:90]
			}
			return trimmed
		}
	}
	return ""
}
