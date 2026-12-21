package config

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
)

const (
	AgentVersion             = "0.1.0"
	DefaultSystemConfigPath  = "/etc/reconflow-agent/config.json"
	DefaultSystemStateDir    = "/var/lib/reconflow-agent"
	DefaultInstallHelperPath = "/usr/local/lib/reconflow/install-helper"
)

// Config holds persisted agent identity, pinned workspace signing key, and runtime limits.
// Stored at mode 0600 on disk.
type Config struct {
	ServerID                   string `json:"serverId"`
	WorkspaceID                string `json:"workspaceId"`
	ServerURL                  string `json:"serverUrl"`
	RelayURL                   string `json:"relayUrl"`
	Mode                       string `json:"mode"` // "recon-only" | "allow-installs"
	StateDir                   string `json:"stateDir"`
	AgentPrivateKeyPath        string `json:"agentPrivateKeyPath"`
	AgentPublicKeyB64          string `json:"agentPublicKeyB64"`
	AgentKeyFingerprint        string `json:"agentKeyFingerprint"`
	WorkspacePublicKeyPEM      string `json:"workspacePublicKeyPem"`
	WorkspaceKeyFingerprint    string `json:"workspaceKeyFingerprint"`
	AgentReleaseBaseURL        string `json:"agentReleaseBaseUrl,omitempty"`
	AllowSelfUpdate            bool   `json:"allowSelfUpdate"`
	MaxConcurrentJobs           int    `json:"maxConcurrentJobs"`
	DefaultJobTimeoutSec        int    `json:"defaultJobTimeoutSec"`
	MaxJobOutputBytes           int64  `json:"maxJobOutputBytes"`
	ToolboxImage                string `json:"toolboxImage,omitempty"`
	ToolboxAllowRawSockets      bool   `json:"toolboxAllowRawSockets,omitempty"`
	ToolboxAllowInternalTargets bool   `json:"toolboxAllowInternalTargets,omitempty"`
}

func DefaultPaths(userOnly bool) (configPath, stateDir string) {
	if !userOnly && os.Geteuid() == 0 {
		return DefaultSystemConfigPath, DefaultSystemStateDir
	}
	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		home = "/tmp"
	}
	base := filepath.Join(home, ".config", "reconflow-agent")
	state := filepath.Join(home, ".local", "share", "reconflow-agent")
	return filepath.Join(base, "config.json"), state
}

func Load(path string) (*Config, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("read agent config %s: %w", path, err)
	}
	var cfg Config
	if err := json.Unmarshal(data, &cfg); err != nil {
		return nil, fmt.Errorf("parse agent config: %w", err)
	}
	if cfg.ServerID == "" || cfg.RelayURL == "" || cfg.WorkspacePublicKeyPEM == "" {
		return nil, errors.New("agent config is incomplete (missing serverId, relayUrl, or workspacePublicKeyPem)")
	}
	if cfg.MaxConcurrentJobs <= 0 {
		cfg.MaxConcurrentJobs = 3
	}
	if cfg.DefaultJobTimeoutSec <= 0 {
		cfg.DefaultJobTimeoutSec = 300
	}
	if cfg.MaxJobOutputBytes <= 0 {
		cfg.MaxJobOutputBytes = 25 * 1024 * 1024
	}
	return &cfg, nil
}

func Save(path string, cfg *Config) error {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return fmt.Errorf("create config dir: %w", err)
	}
	data, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return fmt.Errorf("write temp config: %w", err)
	}
	if err := os.Chmod(tmp, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}
