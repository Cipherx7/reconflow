package allowlist

import (
	"testing"

	"github.com/reconflow/reconflow/apps/agent/internal/protocol"
)

func TestAllowlistRejectsArbitraryAndIntrusiveJobs(t *testing.T) {
	// Unknown job type rejected
	if err := ValidateJob(&protocol.JobPayload{Type: "shell_exec"}, "allow-installs"); err == nil {
		t.Fatal("expected shell_exec job type to be rejected")
	}

	// Unknown tool rejected
	if err := ValidateJob(&protocol.JobPayload{Type: "tool_run", Tool: "bash", Args: []string{"-c", "id"}}, "allow-installs"); err == nil {
		t.Fatal("expected bash tool to be rejected")
	}

	// Shell metacharacters rejected
	if err := ValidateJob(&protocol.JobPayload{Type: "tool_run", Tool: "subfinder", Args: []string{"-d", "example.com;id"}}, "allow-installs"); err == nil {
		t.Fatal("expected shell metacharacters to be rejected")
	}

	// Intrusive nuclei tags rejected
	if err := ValidateJob(&protocol.JobPayload{Type: "tool_run", Tool: "nuclei", Args: []string{"-tags", "tech,dos"}}, "allow-installs"); err == nil {
		t.Fatal("expected intrusive nuclei tag dos to be rejected")
	}

	// recon-only mode blocks tool_install
	if err := ValidateJob(&protocol.JobPayload{Type: "tool_install", Tool: "subfinder"}, "recon-only"); err == nil {
		t.Fatal("expected tool_install to be rejected in recon-only mode")
	}

	// Valid subfinder job passes
	if err := ValidateJob(&protocol.JobPayload{Type: "tool_run", Tool: "subfinder", Args: []string{"-d", "example.com", "-silent"}}, "recon-only"); err != nil {
		t.Fatalf("expected valid subfinder job to pass, got: %v", err)
	}
}
