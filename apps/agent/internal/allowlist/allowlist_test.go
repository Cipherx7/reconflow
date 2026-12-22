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

	// Valid subfinder jobs pass (both -json and legacy boolean -oJ followed by -silent)
	if err := ValidateJob(&protocol.JobPayload{Type: "tool_run", Tool: "subfinder", Args: []string{"-json", "-silent", "-rl", "50", "-t", "10"}}, "recon-only"); err != nil {
		t.Fatalf("expected valid subfinder -json job to pass, got: %v", err)
	}
	if err := ValidateJob(&protocol.JobPayload{Type: "tool_run", Tool: "subfinder", Args: []string{"-oJ", "-silent", "-rl", "50", "-t", "10"}}, "recon-only"); err != nil {
		t.Fatalf("expected valid subfinder -oJ -silent job to pass, got: %v", err)
	}

	// wafw00f stdout JSON output (-o -) allowed; file output blocked
	if err := ValidateJob(&protocol.JobPayload{Type: "tool_run", Tool: "wafw00f", Args: []string{"-f", "json", "-o", "-", "https://example.com"}}, "recon-only"); err != nil {
		t.Fatalf("expected wafw00f -o - to pass, got: %v", err)
	}
	if err := ValidateJob(&protocol.JobPayload{Type: "tool_run", Tool: "wafw00f", Args: []string{"-f", "json", "-o", "/tmp/out.json", "https://example.com"}}, "recon-only"); err == nil {
		t.Fatal("expected wafw00f arbitrary -o path to be rejected")
	}

	// Excluded Part A1 tools must be rejected
	for _, excluded := range []string{"dalfox", "qsreplace", "byp4xx", "masscan", "cdk-go", "shosubgo"} {
		if err := ValidateJob(&protocol.JobPayload{Type: "tool_run", Tool: excluded, Args: []string{"example.com"}}, "allow-installs"); err == nil {
			t.Fatalf("expected excluded tool %q to be rejected", excluded)
		}
	}

	// Nikto unsafe tuning and evasion blocked; 123b allowed
	if err := ValidateJob(&protocol.JobPayload{Type: "tool_run", Tool: "nikto", Args: []string{"-h", "https://example.com", "-Tuning", "1234", "-o", "-"}}, "recon-only"); err == nil {
		t.Fatal("expected nikto tuning 4 to be rejected")
	}
	if err := ValidateJob(&protocol.JobPayload{Type: "tool_run", Tool: "nikto", Args: []string{"-h", "https://example.com", "-Tuning", "123b", "-o", "-"}}, "recon-only"); err != nil {
		t.Fatalf("expected safe nikto tuning 123b to pass, got: %v", err)
	}

	// s3scanner -enumerate blocked
	if err := ValidateJob(&protocol.JobPayload{Type: "tool_run", Tool: "s3scanner", Args: []string{"-enumerate", "-json"}}, "recon-only"); err == nil {
		t.Fatal("expected s3scanner -enumerate to be rejected")
	}

	// naabu rate cap 5000 enforced
	if err := ValidateJob(&protocol.JobPayload{Type: "tool_run", Tool: "naabu", Args: []string{"-rate", "6000", "-json"}}, "recon-only"); err == nil {
		t.Fatal("expected naabu rate > 5000 to be rejected")
	}

	// secretfinder -o cli allowed, arbitrary file path blocked
	if err := ValidateJob(&protocol.JobPayload{Type: "tool_run", Tool: "secretfinder", Args: []string{"-i", "https://example.com/app.js", "-o", "cli"}}, "recon-only"); err != nil {
		t.Fatalf("expected secretfinder -o cli to pass, got: %v", err)
	}
	if err := ValidateJob(&protocol.JobPayload{Type: "tool_run", Tool: "secretfinder", Args: []string{"-i", "https://example.com/app.js", "-o", "/tmp/out.html"}}, "recon-only"); err == nil {
		t.Fatal("expected secretfinder arbitrary -o path to be rejected")
	}

	// waymore requires -mode U
	if err := ValidateJob(&protocol.JobPayload{Type: "tool_run", Tool: "waymore", Args: []string{"-i", "example.com", "-mode", "B"}}, "recon-only"); err == nil {
		t.Fatal("expected waymore -mode B to be rejected")
	}
	if err := ValidateJob(&protocol.JobPayload{Type: "tool_run", Tool: "waymore", Args: []string{"-i", "example.com", "-mode", "U"}}, "recon-only"); err != nil {
		t.Fatalf("expected waymore -mode U to pass, got: %v", err)
	}
}
