# Security Policy

## Supported Versions

Security fixes are applied to the latest `main` branch and the most recent tagged release of ReconFlow and `reconflow-agent`.

## Reporting a Vulnerability

Please **do not** open a public GitHub issue for security vulnerabilities.

Instead, report vulnerabilities privately via one of:
1. GitHub Private Vulnerability Reporting (Security Advisories) on the repository.
2. Email: `security@YOUR-DOMAIN` (replace with your maintainer contact before publishing).

Include:
- Affected component (`server`, `web UI`, `agent`, `install.sh`, `relay`, or `Docker`).
- Reproduction steps or proof of concept.
- Impact assessment and suggested fix if known.

We aim to acknowledge reports within 48 hours and provide a remediation timeline within 7 days.

## Threat Model Highlights

- **Relay untrusted by default:** All tool jobs and Schedule Grants executed by `reconflow-agent` are signed client-side in the user's browser using ECDSA P-256 and verified locally on the agent against the pinned `--trust-key <fingerprint>`. A compromised relay cannot forge arbitrary commands.
- **No arbitrary shell execution:** `reconflow-agent` executes only strictly allowlisted reconnaissance binaries via `exec.Command` (no `sh -c`), enforcing non-intrusive defaults and rejecting shell metacharacters.
- **Zero outbound scanning from the hosted platform:** In `PUBLIC_MODE=true`, backend direct SSH is unconditionally disabled. All reconnaissance traffic originates exclusively from the user's own server running `reconflow-agent`.
- **Self-host SSRF protection:** When `ALLOW_BACKEND_SSH=true` is enabled in private self-host mode, outbound SSH connections pass through a DNS-pinned SSRF guard blocking loopback, link-local (`169.254.0.0/16`, `fe80::/10`), cloud metadata endpoints, RFC1918 private ranges (unless explicitly allowed), and host-own interfaces.
