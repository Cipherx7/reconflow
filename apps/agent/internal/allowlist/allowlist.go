package allowlist

import (
	"fmt"
	"regexp"
	"strconv"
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
	"fetch_result":            true,
	"fetch_artifact":          true,
	"tool_probe":              true,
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
	"dnsx":         true,
	"assetfinder":  true,
	"chaos":        true,
	"bbot":         true,
	"waybackurls":  true,
	"waymore":      true,
	"paramspider":  true,
	"katana":       true,
	"uro":          true,
	"gf":           true,
	"unfurl":       true,
	"arjun":        true,
	"subjs":        true,
	"getJS":        true,
	"linkfinder":   true,
	"secretfinder": true,
	"webanalyze":   true,
	"wafw00f":      true,
	"naabu":        true,
	"nmap":         true,
	"gowitness":    true,
	"subzy":        true,
	"socialhunter": true,
	"nikto":        true,
	"cloud_enum":   true,
	"s3scanner":    true,
}

var IntrusiveNucleiTags = map[string]bool{
	"dos":        true,
	"fuzz":       true,
	"fuzzing":    true,
	"intrusive":  true,
	"bruteforce": true,
	"sqli":       true,
	"rce":        true,
	"exploit":    true,
}

var UnsafeNmapScripts = map[string]bool{
	"exploit":   true,
	"dos":       true,
	"brute":     true,
	"intrusive": true,
	"vuln":      true,
	"fuzzer":    true,
	"malware":   true,
}

var BlockedFlagPrefixes = []string{
	"-code", "--code",
	"-headless", "--headless", "-hl",
	"-system-resolvers",
	"--output",
	"-me", "--markdown-export",
	"-je", "--json-export",
	"-sresp",
	"-evasion", "--evasion",
	"-enumerate", "--enumerate",
}

func isSafeStdoutOutputFlag(tool, flag, nextVal string) bool {
	lower := strings.ToLower(flag)
	switch {
	case tool == "secretfinder" && lower == "-o" && nextVal == "cli":
		return true
	case tool == "linkfinder" && lower == "-o" && nextVal == "cli":
		return true
	case tool == "nikto" && lower == "-o" && nextVal == "-":
		return true
	case tool == "nmap" && (lower == "-ox" || lower == "-on") && nextVal == "-":
		return true
	case tool == "arjun" && lower == "-oj" && nextVal == "-":
		return true
	case tool == "gowitness" && lower == "--write-jsonl-file" && nextVal == "/dev/stdout":
		return true
	}
	return false
}

// ValidateJob enforces strict allowlists on job type, permissions mode, tool name,
// argument safety (no shell metacharacters, no arbitrary file writes), and recon-only policies.
func ValidateJob(p *protocol.JobPayload, agentMode string) error {
	if !AllowedJobTypes[p.Type] {
		return fmt.Errorf("job type %q is not allowlisted", p.Type)
	}

	if (p.Type == "tool_install" || p.Type == "tool_update" || p.Type == "tool_uninstall" || p.Type == "tool_repair" || p.Type == "nuclei_templates_update") && agentMode == "recon-only" {
		return fmt.Errorf("agent is in recon-only mode; %s jobs are disabled", p.Type)
	}

	if p.Type == "tool_run" || p.Type == "tool_install" || p.Type == "tool_update" || p.Type == "tool_uninstall" || p.Type == "tool_probe" {
		if !AllowedTools[p.Tool] {
			return fmt.Errorf("tool %q is not allowlisted", p.Tool)
		}
	}

	if p.Type == "tool_run" {
		if len(p.Args) > 80 {
			return fmt.Errorf("too many arguments (%d > 80)", len(p.Args))
		}
		waymoreModeOK := p.Tool != "waymore"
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
			nextVal := ""
			if i+1 < len(p.Args) {
				nextVal = p.Args[i+1]
			}
			// Allow tightly scoped stdout/cli output flags; block arbitrary file writes
			if lower == "-o" || lower == "-ox" || lower == "-oj" || lower == "-on" {
				if !isSafeStdoutOutputFlag(p.Tool, arg, nextVal) {
					return fmt.Errorf("flag %q with value %q is blocked by agent safety policy", arg, nextVal)
				}
			}
			for _, blocked := range BlockedFlagPrefixes {
				if lower == blocked || strings.HasPrefix(lower, blocked+"=") {
					return fmt.Errorf("flag %q is blocked by agent safety policy", arg)
				}
			}
			// Tool-specific recon-only guardrails
			switch p.Tool {
			case "nuclei":
				if (lower == "-tags" || lower == "-t") && i+1 < len(p.Args) {
					tags := strings.Split(strings.ToLower(p.Args[i+1]), ",")
					for _, tag := range tags {
						if IntrusiveNucleiTags[strings.TrimSpace(tag)] {
							return fmt.Errorf("intrusive nuclei tag %q is blocked by recon-only policy", tag)
						}
					}
				}
			case "nikto":
				if (lower == "-tuning" || lower == "-t") && i+1 < len(p.Args) {
					tuning := strings.ToLower(p.Args[i+1])
					for _, ch := range tuning {
						if ch != '1' && ch != '2' && ch != '3' && ch != 'b' {
							return fmt.Errorf("nikto tuning code %q is blocked (allowed: 1,2,3,b only)", string(ch))
						}
					}
				}
			case "naabu":
				if (lower == "-rate" || lower == "--rate") && i+1 < len(p.Args) {
					if rate, err := strconv.Atoi(p.Args[i+1]); err != nil || rate < 1 || rate > 5000 {
						return fmt.Errorf("naabu rate %q exceeds ReconFlow cap (1..5000 pps)", p.Args[i+1])
					}
				}
			case "nmap":
				if strings.HasPrefix(lower, "--script") {
					val := ""
					if strings.Contains(lower, "=") {
						val = strings.SplitN(lower, "=", 2)[1]
					} else if i+1 < len(p.Args) {
						val = strings.ToLower(p.Args[i+1])
					}
					for _, s := range strings.Split(val, ",") {
						if UnsafeNmapScripts[strings.TrimSpace(s)] {
							return fmt.Errorf("unsafe nmap script category %q is blocked by recon-only policy", s)
						}
					}
				}
			case "waymore":
				if lower == "-mode" && nextVal == "U" {
					waymoreModeOK = true
				}
			}
		}
		if !waymoreModeOK {
			return fmt.Errorf("waymore must be invoked with -mode U (URLs only, no response download)")
		}
		for _, line := range p.StdinLines {
			if len(line) > 512 || shellMetaRe.MatchString(line) {
				return fmt.Errorf("stdin target line failed strict validation")
			}
		}
	}
	return nil
}
