package allowlist

import (
	"fmt"
	"net"
	"net/url"
	"strings"
)

var blockedCIDRs []*net.IPNet

func init() {
	cidrs := []string{
		"127.0.0.0/8",     // IPv4 loopback
		"10.0.0.0/8",      // RFC 1918
		"172.16.0.0/12",   // RFC 1918
		"192.168.0.0/16",  // RFC 1918
		"169.254.0.0/16",  // Link-local & cloud metadata (169.254.169.254)
		"100.64.0.0/10",   // CGNAT
		"0.0.0.0/8",       // Unspecified
		"::1/128",         // IPv6 loopback
		"fc00::/7",        // IPv6 unique local
		"fe80::/10",       // IPv6 link-local
		"::/128",          // IPv6 unspecified
	}
	for _, c := range cidrs {
		_, ipNet, err := net.ParseCIDR(c)
		if err == nil {
			blockedCIDRs = append(blockedCIDRs, ipNet)
		}
	}
}

// ExtractCandidateHost pulls a hostname or IP from a URL, host:port, or bare host string.
func ExtractCandidateHost(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	if strings.Contains(s, "://") {
		if u, err := url.Parse(s); err == nil && u.Hostname() != "" {
			return strings.TrimSuffix(strings.ToLower(u.Hostname()), ".")
		}
	}
	if strings.HasPrefix(s, "*.") {
		s = strings.TrimPrefix(s, "*.")
	}
	if h, _, err := net.SplitHostPort(s); err == nil {
		return strings.Trim(strings.ToLower(h), "[]")
	}
	return strings.TrimSuffix(strings.Trim(strings.ToLower(s), "[]"), ".")
}

// IsInternalOrMetadataHost returns true for localhost, metadata names, RFC 1918, loopback, link-local, and CGNAT IPs.
func IsInternalOrMetadataHost(raw string) (bool, string) {
	host := ExtractCandidateHost(raw)
	if host == "" {
		return false, ""
	}
	if host == "localhost" || strings.HasSuffix(host, ".localhost") ||
		host == "metadata.google.internal" || host == "metadata.goog" ||
		host == "metadata.internal" || host == "postgres" || host == "reconflow-postgres" ||
		host == "reconflow" || host == "relay" || host == "toolbox" || host == "reconflow-toolbox" {
		return true, fmt.Sprintf("host %q resolves to an internal/service name", host)
	}
	// Strip CIDR suffix if present
	ipCandidate := host
	if strings.Contains(host, "/") {
		if ip, _, err := net.ParseCIDR(host); err == nil {
			ipCandidate = ip.String()
		}
	}
	ip := net.ParseIP(ipCandidate)
	if ip == nil {
		return false, ""
	}
	if ip4 := ip.To4(); ip4 != nil {
		ip = ip4
	}
	for _, cidr := range blockedCIDRs {
		if cidr.Contains(ip) {
			return true, fmt.Sprintf("IP %s is inside blocked private/link-local/metadata range %s", ip.String(), cidr.String())
		}
	}
	return false, ""
}

// ValidateToolboxTargets rejects private-range, loopback, link-local, metadata, and internal Compose service targets
// unless allowInternalTargets is explicitly enabled for the workspace.
func ValidateToolboxTargets(targets []string, allowInternalTargets bool) error {
	if allowInternalTargets {
		return nil
	}
	for _, t := range targets {
		if blocked, reason := IsInternalOrMetadataHost(t); blocked {
			return fmt.Errorf("toolbox private-range guard blocked target %q: %s (enable 'Allow internal targets' in Settings > Toolbox to override)", t, reason)
		}
	}
	return nil
}
