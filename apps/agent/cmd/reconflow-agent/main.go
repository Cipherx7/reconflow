package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"os/user"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"time"

	"github.com/reconflow/reconflow/apps/agent/internal/config"
	agentcrypto "github.com/reconflow/reconflow/apps/agent/internal/crypto"
	"github.com/reconflow/reconflow/apps/agent/internal/executor"
	"github.com/reconflow/reconflow/apps/agent/internal/installer"
	"github.com/reconflow/reconflow/apps/agent/internal/relay"
	"github.com/reconflow/reconflow/apps/agent/internal/selfupdate"
)

func main() {
	if len(os.Args) < 2 {
		printUsage()
		os.Exit(2)
	}
	sub := os.Args[1]
	args := os.Args[2:]

	var err error
	switch sub {
	case "run":
		err = cmdRun(args)
	case "toolbox":
		err = cmdToolbox(args)
	case "enroll":
		err = cmdEnroll(args)
	case "status":
		err = cmdStatus(args)
	case "version", "--version", "-v":
		fmt.Printf("reconflow-agent %s (%s/%s)\n", config.AgentVersion, runtime.GOOS, runtime.GOARCH)
		return
	case "self-update":
		err = cmdSelfUpdate(args)
	case "uninstall":
		err = cmdUninstall(args)
	case "doctor":
		err = cmdDoctor(args)
	case "help", "-h", "--help":
		printUsage()
		return
	default:
		fmt.Fprintf(os.Stderr, "Unknown command: %s\n\n", sub)
		printUsage()
		os.Exit(2)
	}

	if err != nil {
		fmt.Fprintf(os.Stderr, "reconflow-agent %s failed: %v\n", sub, err)
		os.Exit(1)
	}
}

func printUsage() {
	fmt.Println(`reconflow-agent — Outbound-only reconnaissance agent for ReconFlow

Usage:
  reconflow-agent enroll --server <url> --token <token> --trust-key <sha256:...> [--mode recon-only|allow-installs] [--config <path>]
  reconflow-agent toolbox [--bootstrap <path>] [--state-dir <path>] [--server-url <url>]
  reconflow-agent run [--config <path>]
  reconflow-agent status [--config <path>]
  reconflow-agent doctor [--config <path>]
  reconflow-agent self-update --version <vX.Y.Z> [--config <path>]
  reconflow-agent uninstall [--keep-tools]
  reconflow-agent version`)
}

func resolveConfigPath(flagVal string) string {
	if flagVal != "" {
		return flagVal
	}
	if _, err := os.Stat(config.DefaultSystemConfigPath); err == nil {
		return config.DefaultSystemConfigPath
	}
	p, _ := config.DefaultPaths(true)
	return p
}

func cmdEnroll(args []string) error {
	fs := flag.NewFlagSet("enroll", flag.ExitOnError)
	serverURL := fs.String("server", "", "ReconFlow base URL (https://...)")
	token := fs.String("token", "", "One-time enrollment token")
	trustKey := fs.String("trust-key", "", "Expected workspace signing key SHA-256 fingerprint (sha256:...)")
	mode := fs.String("mode", "recon-only", "Permission mode: recon-only or allow-installs")
	cfgPath := fs.String("config", "", "Config file path")
	stateDirFlag := fs.String("state-dir", "", "State directory path")
	if err := fs.Parse(args); err != nil {
		return err
	}

	if *serverURL == "" || *token == "" {
		return errors.New("--server and --token are required")
	}
	if *mode != "recon-only" && *mode != "allow-installs" {
		return fmt.Errorf("invalid --mode %q (expected recon-only or allow-installs)", *mode)
	}

	defaultCfg, defaultState := config.DefaultPaths(os.Geteuid() != 0)
	finalCfgPath := *cfgPath
	if finalCfgPath == "" {
		finalCfgPath = defaultCfg
	}
	finalStateDir := *stateDirFlag
	if finalStateDir == "" {
		finalStateDir = defaultState
	}

	if err := os.MkdirAll(finalStateDir, 0o700); err != nil {
		return fmt.Errorf("create state dir: %w", err)
	}
	privKeyPath := filepath.Join(finalStateDir, "agent.ed25519.key")
	pubB64, agentFP, err := agentcrypto.GenerateAndSaveEd25519(privKeyPath)
	if err != nil {
		return err
	}

	facts := installer.DetectSystemFacts()
	curUser := "reconflow-agent"
	if u, err := user.Current(); err == nil && u.Username != "" {
		curUser = u.Username
	}
	initSys := detectInitSystem()

	reqBody := map[string]any{
		"token":          strings.TrimSpace(*token),
		"agentPublicKey": pubB64,
		"osInfo":         facts["osInfo"],
		"arch":           facts["arch"],
		"hostname":       facts["hostname"],
		"initSystem":     initSys,
		"agentVersion":   config.AgentVersion,
		"runAsUser":      curUser,
		"mode":           *mode,
		"packageManager": facts["packageManager"],
	}
	rawBody, _ := json.Marshal(reqBody)

	base := strings.TrimRight(strings.TrimSpace(*serverURL), "/")
	client := &http.Client{Timeout: 25 * time.Second}
	resp, err := client.Post(base+"/api/agent/enroll", "application/json", bytes.NewReader(rawBody))
	if err != nil {
		return fmt.Errorf("POST /api/agent/enroll: %w", err)
	}
	defer resp.Body.Close()
	respBytes, _ := io.ReadAll(resp.Body)
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("enrollment rejected (HTTP %d): %s", resp.StatusCode, strings.TrimSpace(string(respBytes)))
	}

	var enrollResp struct {
		ServerID            string `json:"serverId"`
		WorkspaceID         string `json:"workspaceId"`
		RelayURL            string `json:"relayUrl"`
		WorkspaceSigningKey *struct {
			PublicKeyPEM string `json:"publicKeyPem"`
			Fingerprint  string `json:"fingerprint"`
		} `json:"workspaceSigningKey"`
	}
	if err := json.Unmarshal(respBytes, &enrollResp); err != nil {
		return fmt.Errorf("parse enrollment response: %w", err)
	}
	if enrollResp.WorkspaceSigningKey == nil || enrollResp.WorkspaceSigningKey.PublicKeyPEM == "" {
		return errors.New("server did not return a workspace signing public key; initialize the workspace in your browser first")
	}

	// Verify workspace signing key against --trust-key fingerprint BEFORE saving!
	_, computedFP, err := agentcrypto.ParseWorkspacePublicKeyPEM(enrollResp.WorkspaceSigningKey.PublicKeyPEM)
	if err != nil {
		return fmt.Errorf("parse workspace signing key: %w", err)
	}
	if strings.TrimSpace(*trustKey) != "" {
		if !strings.EqualFold(strings.TrimSpace(*trustKey), computedFP) {
			return fmt.Errorf("SECURITY ABORT: workspace signing key fingerprint mismatch! expected %s, server returned %s", *trustKey, computedFP)
		}
	}

	cfg := &config.Config{
		ServerID:                enrollResp.ServerID,
		WorkspaceID:             enrollResp.WorkspaceID,
		ServerURL:               base,
		RelayURL:                enrollResp.RelayURL,
		Mode:                    *mode,
		StateDir:                finalStateDir,
		AgentPrivateKeyPath:     privKeyPath,
		AgentPublicKeyB64:       pubB64,
		AgentKeyFingerprint:     agentFP,
		WorkspacePublicKeyPEM:   enrollResp.WorkspaceSigningKey.PublicKeyPEM,
		WorkspaceKeyFingerprint: computedFP,
		AllowSelfUpdate:         *mode == "allow-installs",
		MaxConcurrentJobs:       3,
		DefaultJobTimeoutSec:    300,
		MaxJobOutputBytes:       25 * 1024 * 1024,
	}
	if err := config.Save(finalCfgPath, cfg); err != nil {
		return err
	}

	fmt.Printf("Enrolled successfully!\n")
	fmt.Printf("  Server ID:       %s\n", cfg.ServerID)
	fmt.Printf("  Relay URL:       %s\n", cfg.RelayURL)
	fmt.Printf("  Mode:            %s\n", cfg.Mode)
	fmt.Printf("  Agent Key FP:    %s\n", cfg.AgentKeyFingerprint)
	fmt.Printf("  Workspace Trust: %s (verified)\n", cfg.WorkspaceKeyFingerprint)
	fmt.Printf("  Config saved:    %s (mode 0600)\n", finalCfgPath)
	return nil
}

func cmdRun(args []string) error {
	fs := flag.NewFlagSet("run", flag.ExitOnError)
	cfgPath := fs.String("config", "", "Config file path")
	if err := fs.Parse(args); err != nil {
		return err
	}
	cfg, err := config.Load(resolveConfigPath(*cfgPath))
	if err != nil {
		return err
	}
	privKey, err := agentcrypto.LoadEd25519PrivateKey(cfg.AgentPrivateKeyPath)
	if err != nil {
		return err
	}
	wsPub, fp, err := agentcrypto.ParseWorkspacePublicKeyPEM(cfg.WorkspacePublicKeyPEM)
	if err != nil {
		return err
	}
	if !strings.EqualFold(fp, cfg.WorkspaceKeyFingerprint) {
		return errors.New("stored workspace public key does not match pinned fingerprint")
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT)
	defer stop()

	log.Printf("[agent] starting reconflow-agent %s (serverId=%s, mode=%s, relay=%s)",
		config.AgentVersion, cfg.ServerID, cfg.Mode, cfg.RelayURL)

	client := relay.NewClient(cfg, privKey, wsPub)
	err = client.Run(ctx)
	if errors.Is(err, context.Canceled) {
		log.Printf("[agent] shutdown complete")
		return nil
	}
	return err
}

type toolboxBootstrapFile struct {
	Ready                bool   `json:"ready"`
	ServerURL            string `json:"serverUrl"`
	RelayURL             string `json:"relayUrl"`
	EnrollmentToken      string `json:"enrollmentToken"`
	EnrollTokenAlt       string `json:"enrollToken"`
	TrustKeyFingerprint  string `json:"trustKeyFingerprint"`
	TrustFingerprintAlt  string `json:"trustFingerprint"`
	AllowRawSockets      bool   `json:"allowRawSockets"`
	AllowInternalTargets bool   `json:"allowInternalTargets"`
	ToolboxImage         string `json:"toolboxImage"`
	ImageAlt             string `json:"image"`
}

func (b *toolboxBootstrapFile) resolvedToken() string {
	if strings.TrimSpace(b.EnrollmentToken) != "" {
		return strings.TrimSpace(b.EnrollmentToken)
	}
	return strings.TrimSpace(b.EnrollTokenAlt)
}

func (b *toolboxBootstrapFile) resolvedTrustKey() string {
	if strings.TrimSpace(b.TrustKeyFingerprint) != "" {
		return strings.TrimSpace(b.TrustKeyFingerprint)
	}
	return strings.TrimSpace(b.TrustFingerprintAlt)
}

func (b *toolboxBootstrapFile) resolvedImage() string {
	if strings.TrimSpace(b.ToolboxImage) != "" {
		return strings.TrimSpace(b.ToolboxImage)
	}
	return strings.TrimSpace(b.ImageAlt)
}

func cmdToolbox(args []string) error {
	fs := flag.NewFlagSet("toolbox", flag.ExitOnError)
	bootstrapPath := fs.String("bootstrap", "/bootstrap/toolbox-bootstrap.json", "Path to read-only toolbox bootstrap file")
	stateDirFlag := fs.String("state-dir", "/data/agent", "Writable state directory inside toolbox container")
	serverURLOverride := fs.String("server-url", "", "Internal ReconFlow base URL override")
	if err := fs.Parse(args); err != nil {
		return err
	}

	cfgPath := filepath.Join(*stateDirFlag, "config.json")
	if _, err := os.Stat(cfgPath); err != nil {
		// Wait until ReconFlow writes a ready bootstrap file (holds registration until first workspace exists)
		ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT)
		defer stop()
		log.Printf("[toolbox] waiting for bootstrap file %s (first workspace must exist)...", *bootstrapPath)
		var bs toolboxBootstrapFile
		for {
			if ctx.Err() != nil {
				return ctx.Err()
			}
			raw, readErr := os.ReadFile(*bootstrapPath)
			if readErr == nil && json.Unmarshal(raw, &bs) == nil && bs.Ready && bs.resolvedToken() != "" {
				break
			}
			select {
			case <-ctx.Done():
				return ctx.Err()
			case <-time.After(3 * time.Second):
			}
		}
		serverURL := strings.TrimSpace(*serverURLOverride)
		if serverURL == "" {
			serverURL = strings.TrimSpace(bs.ServerURL)
		}
		if serverURL == "" {
			serverURL = "http://reconflow:3000"
		}
		enrollArgs := []string{
			"--server", serverURL,
			"--token", bs.resolvedToken(),
			"--trust-key", bs.resolvedTrustKey(),
			"--mode", "allow-installs",
			"--config", cfgPath,
			"--state-dir", *stateDirFlag,
		}
		if err := cmdEnroll(enrollArgs); err != nil {
			return fmt.Errorf("toolbox auto-enroll: %w", err)
		}
		cfg, err := config.Load(cfgPath)
		if err != nil {
			return err
		}
		cfg.Mode = "toolbox"
		cfg.AllowSelfUpdate = false
		cfg.ToolboxImage = bs.resolvedImage()
		cfg.ToolboxAllowRawSockets = bs.AllowRawSockets
		cfg.ToolboxAllowInternalTargets = bs.AllowInternalTargets
		if bs.RelayURL != "" {
			cfg.RelayURL = bs.RelayURL
		}
		if err := config.Save(cfgPath, cfg); err != nil {
			return err
		}
	}

	return cmdRun([]string{"--config", cfgPath})
}

func cmdStatus(args []string) error {
	fs := flag.NewFlagSet("status", flag.ExitOnError)
	cfgPath := fs.String("config", "", "Config file path")
	if err := fs.Parse(args); err != nil {
		return err
	}
	p := resolveConfigPath(*cfgPath)
	cfg, err := config.Load(p)
	if err != nil {
		return err
	}
	fmt.Printf("Config:          %s\n", p)
	fmt.Printf("Agent Version:   %s\n", config.AgentVersion)
	fmt.Printf("Server ID:       %s\n", cfg.ServerID)
	fmt.Printf("Relay URL:       %s\n", cfg.RelayURL)
	fmt.Printf("Permission Mode: %s\n", cfg.Mode)
	fmt.Printf("Agent Key FP:    %s\n", cfg.AgentKeyFingerprint)
	fmt.Printf("Workspace Trust: %s\n", cfg.WorkspaceKeyFingerprint)
	return nil
}

func cmdDoctor(args []string) error {
	fs := flag.NewFlagSet("doctor", flag.ExitOnError)
	cfgPath := fs.String("config", "", "Config file path")
	if err := fs.Parse(args); err != nil {
		return err
	}
	p := resolveConfigPath(*cfgPath)
	fmt.Printf("ReconFlow Agent Doctor (%s %s/%s)\n", config.AgentVersion, runtime.GOOS, runtime.GOARCH)
	cfg, err := config.Load(p)
	if err != nil {
		fmt.Printf("[FAIL] Config: %v\n", err)
		return err
	}
	fmt.Printf("[ OK ] Config loaded: %s\n", p)
	if _, err := agentcrypto.LoadEd25519PrivateKey(cfg.AgentPrivateKeyPath); err != nil {
		fmt.Printf("[FAIL] Agent key: %v\n", err)
		return err
	}
	fmt.Printf("[ OK ] Ed25519 private key permissions valid (0600)\n")
	if _, _, err := agentcrypto.ParseWorkspacePublicKeyPEM(cfg.WorkspacePublicKeyPEM); err != nil {
		fmt.Printf("[FAIL] Workspace trust key: %v\n", err)
		return err
	}
	fmt.Printf("[ OK ] Pinned workspace signing key: %s\n", cfg.WorkspaceKeyFingerprint)

	execMgr := executor.New(cfg.StateDir)
	tools := installer.DetectTools(execMgr, cfg.StateDir)
	fmt.Println("Installed recon tools:")
	for name, st := range tools {
		if st.Installed {
			fmt.Printf("  [ OK ] %-14s %s (%s · %s)\n", name, st.Version, st.Path, st.Scope)
		} else {
			fmt.Printf("  [MISS] %-14s not installed\n", name)
		}
	}
	return nil
}

func cmdSelfUpdate(args []string) error {
	fs := flag.NewFlagSet("self-update", flag.ExitOnError)
	version := fs.String("version", "", "Target agent version (e.g. v0.2.0)")
	baseURL := fs.String("base-url", "https://github.com/reconflow/reconflow/releases/download", "Release download base URL")
	if err := fs.Parse(args); err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	if err := selfupdate.Update(ctx, *baseURL, *version); err != nil {
		return err
	}
	fmt.Printf("Updated reconflow-agent to %s. Restart service to apply.\n", *version)
	return nil
}

func cmdUninstall(args []string) error {
	fs := flag.NewFlagSet("uninstall", flag.ExitOnError)
	keepTools := fs.Bool("keep-tools", false, "Keep installed recon tools")
	if err := fs.Parse(args); err != nil {
		return err
	}
	fmt.Println("Stopping and removing ReconFlow agent...")
	_ = exec.Command("systemctl", "disable", "--now", "reconflow-agent").Run()
	_ = os.Remove("/etc/systemd/system/reconflow-agent.service")
	_ = exec.Command("systemctl", "daemon-reload").Run()
	_ = os.Remove("/etc/sudoers.d/reconflow-agent")
	_ = os.Remove(config.DefaultInstallHelperPath)
	_ = os.RemoveAll("/etc/reconflow-agent")
	if !*keepTools {
		_ = os.RemoveAll("/var/lib/reconflow-agent")
	}
	home, _ := os.UserHomeDir()
	if home != "" {
		_ = os.RemoveAll(filepath.Join(home, ".config", "reconflow-agent"))
		if !*keepTools {
			_ = os.RemoveAll(filepath.Join(home, ".local", "share", "reconflow-agent"))
		}
	}
	fmt.Println("ReconFlow agent removed cleanly. You may now remove the binary (/usr/local/bin/reconflow-agent).")
	return nil
}

func detectInitSystem() string {
	if _, err := os.Stat("/run/systemd/system"); err == nil {
		return "systemd"
	}
	if _, err := exec.LookPath("rc-service"); err == nil {
		return "openrc"
	}
	if _, err := os.Stat("/.dockerenv"); err == nil {
		return "container"
	}
	return "manual"
}
