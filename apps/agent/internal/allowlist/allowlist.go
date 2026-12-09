package allowlist

import (
	"fmt"
	"regexp"
	"strings"

	"github.com/reconflow/reconflow/apps/agent/internal/protocol"
)

var (
	shellMetaRe = regexp.MustCompile("(?i)[;|&`$<>\\r\\n\\x00]|\\$\\(")
	safeArgRe   = regexp.MustCompile(`^[a-zA-Z0-9._:/@,=+\-?*]+$`)
)

var AllowedJobTypes = map[string]bool{
	"health":                  true,
	"system_info":             true,
	"tool_install":            true,
	"tool_update":             true,
	"tool_uninstall":          true,
	"tool_repair":             true,
	"tool_run":                true,
	"nuclei_templates_update": true,
	"cancel":                  true,
	"agent_update":            true,
}

var AllowedTools = map[string]bool{
	"subfinder":    true,
	"amass":        true,
	"gau":          true,
	"nuclei":       true,
	"dnsrecon":     true,
	"httpx":        true,
	"theHarvester": true,
}

var IntrusiveNucleiTags = map[string]bool{
	"dos":      true,
	"fuzz":     true,
	"fuzzing":  true,
	"intrusive": true,
	"bruteforce": true,
	"sqli":     true,
	"rce":      true,
	"exploit":  true,
}

var BlockedFlagPrefixes = []string{
	"-code", "--code",
	"-headless", "--headless",
	"-system-resolvers",
	"-o", "--output",
	"-me", "--markdown-export",
	"-je", "--json-export",
	"-sresp",
}

// ValidateJob enforces strict allowlists on job type, permissions mode, tool name,
// argument safety (no shell metacharacters, no arbitrary file writes), and non-intrusive nuclei policy.
func ValidateJob(p *protocol.JobPayload, agentMode string) error {
	if !AllowedJobTypes[p.Type] {
		return fmt.Errorf("job type %q is not allowlisted", p.Type)
	}

	if (p.Type == "tool_install" || p.Type == "tool_update" || p.Type == "tool_uninstall" || p.Type == "tool_repair" || p.Type == "nuclei_templates_update") && agentMode == "recon-only" {
		return fmt.Errorf("agent is in recon-only mode; %s jobs are disabled", p.Type)
	}

	if p.Type == "tool_run" || p.Type == "tool_install" || p.Type == "tool_update" || p.Type == "tool_uninstall" {
		if !AllowedTools[p.Tool] {
			return fmt.Errorf("tool %q is not allowlisted", p.Tool)
		}
	}

	if p.Type == "tool_run" {
		if len(p.Args) > 80 {
			return fmt.Errorf("too many arguments (%d > 80)", len(p.Args))
		}
		for i, arg := range p.Args {
			if len(arg) > 512 {
				return fmt.Errorf("argument %d exceeds 512 bytes", i)
			}
			if shellMetaRe.MatchString(arg) {
				return fmt.Errorf("argument %d contains forbidden shell metacharacters", i)
			}
			if !safeArgRe.MatchString(arg) {
				return fmt.Errorf("argument %d contains disallowed characters", i)
			}
			lower := strings.ToLower(arg)
			for _, blocked := range BlockedFlagPrefixes {
				if lower == blocked || strings.HasPrefix(lower, blocked+"=") {
					return fmt.Errorf("flag %q is blocked by agent safety policy", arg)
				}
			}
			if p.Tool == "nuclei" && (lower == "-tags" || lower == "-t") && i+1 < len(p.Args) {
				tags := strings.Split(strings.ToLower(p.Args[i+1]), ",")
				for _, tag := range tags {
					if IntrusiveNucleiTags[strings.TrimSpace(tag)] {
						return fmt.Errorf("intrusive nuclei tag %q is blocked by recon-only policy", tag)
					}
				}
			}
		}
		for _, line := range p.StdinLines {
			if len(line) > 512 || shellMetaRe.MatchString(line) {
				return fmt.Errorf("stdin target line failed strict validation")
			}
		}
	}
	return nil
}
