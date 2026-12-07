# ReconFlow

Visual, node-based reconnaissance workflow builder for bug bounty hunters and VAPT teams — **n8n, built specifically for authorized recon**.

Drag reconnaissance nodes (`subfinder`, `amass`, `gau`, `httpx`, `nuclei`, `dnsrecon`, `theHarvester`, JavaScript transform, filter, merge, export) onto a canvas, connect them into a DAG, and run them on **your own Linux server** via a tiny, outbound-only agent.

> **Live hosted instance:** `https://YOUR-LIVE-SITE` *(replace before publishing)*

## Quick Start (Docker + PostgreSQL — Interactive Setup)

One single architecture everywhere — Node server (API + WebSocket relay + static UI) backed by **PostgreSQL**:

```bash
# Interactive setup wizard: asks simple questions, generates .env (mode 0600),
# selects your reverse proxy (Caddy HTTPS, Nginx UI, or local), and starts Docker Compose:
sh scripts/setup.sh
```

Prefer non-interactive automation? Run `sh scripts/docker-env.sh --domain recon.example.com --password && docker compose up -d`.

Docker Compose reads `.env` automatically (including `COMPOSE_PROFILES`), starts PostgreSQL 16 (`reconflow-pgdata` named volume), waits until it is healthy, runs advisory-locked SQL migrations on boot, and exposes `/healthz` with a live database ping.

## Deployment Options (One Codebase, Any Host)

| Capability | Public Hosted (`PUBLIC_MODE=true`) | Private Self-Hosted (`PUBLIC_MODE=false`) |
| --- | --- | --- |
| **Where recon tools run** | Your own Linux server (via `reconflow-agent`) | Your own Linux server (via `reconflow-agent`, or optional private SSH) |
| **Server connection default** | Outbound-only WebSocket Agent (zero open inbound ports) | Outbound-only WebSocket Agent (zero open inbound ports) |
| **Direct backend SSH** | Permanently disabled (`403`) | Disabled by default; opt-in via `ALLOW_BACKEND_SSH=true` |
| **Database** | PostgreSQL (`DATABASE_URL`, with RLS + `LISTEN`/`NOTIFY`) | PostgreSQL (`DATABASE_URL`, bundled in Compose or external managed PG) |
| **Authentication** | Recovery-key anonymous workspace (client-side vault) | Recovery-key workspace + optional `AUTH_MODE=password` (Argon2id gate) |
| **Hosting target** | Any container or Node host (VPS, Fly, Render, Railway, Docker) | Any Linux server, VM, or Docker host |
| **End-to-end signed jobs** | Yes (ECDSA P-256 browser key + agent `--trust-key`) | Yes (ECDSA P-256 browser key + agent `--trust-key`) |

## Security Model Summary

1. **BYOS via Outbound Agent:** ReconFlow never scans targets from the hosted platform and never asks you to expose SSH to the internet. You install `reconflow-agent` (a static Go binary) on your own Linux box (or Windows via WSL2). It dials **outward** over TLS (`wss://.../agent/connect`) using Ed25519 challenge-response auth.
2. **Untrusted Relay, Browser-Signed Jobs:** Your browser generates an ECDSA P-256 signing keypair (private key encrypted in your workspace vault). Every job and every 30-day scheduled run grant is signed in your browser; `reconflow-agent` verifies the signature against the `--trust-key <fingerprint>` you pinned during install.
3. **Strict Recon-Only Allowlist (No Shell):** The agent invokes allowlisted tools directly via `exec.Command` — never `sh -c`. Shell metacharacters, path traversal, and intrusive `nuclei` tags (`dos`, `fuzz`, `bruteforce`, `intrusive`) are rejected.
4. **PostgreSQL Isolation & Immutability:** Every query is workspace-scoped, backed by PostgreSQL Row Level Security policies and an immutability trigger on `workflow_versions`. Server credentials are stored as ciphertext only.

## Configuration

| Variable | Default | Description |
| --- | --- | --- |
| `DATABASE_URL` | *(required in prod)* | PostgreSQL URI (`postgres://user:pass@host:5432/reconflow`) |
| `DATABASE_SSL` | `prefer` | PostgreSQL TLS mode (`disable`, `prefer`, `require`, `no-verify`) |
| `DATABASE_POOL_MAX` | `20` | Maximum PostgreSQL pool connections |
| `DATABASE_STATEMENT_TIMEOUT_MS` | `15000` | Per-query PostgreSQL statement timeout (ms) |
| `PUBLIC_MODE` | `false` | Hardens for public multi-tenant hosting; unconditionally disables backend SSH |
| `AUTH_MODE` | `none` | `none` (loopback only) or `password` (Argon2id + HttpOnly cookie gate) |
| `ADMIN_PASSWORD` | *(empty)* | Required when `AUTH_MODE=password` (or use `ADMIN_PASSWORD_HASH`) |
| `ALLOW_BACKEND_SSH` | `false` | Enables direct backend SSH in private self-host mode only (SSRF-guarded) |
| `RECONFLOW_MASTER_KEY` | *(auto)* | 64-char hex AES-256-GCM key; auto-generated at `/data/.master.key` if omitted |
| `APP_URL` | `http://127.0.0.1:8080` | Public URL used for agent enroll commands and CORS |
| `AGENT_RELEASE_BASE_URL` | *(empty)* | Release URL hosting `reconflow-agent` binaries & `SHA256SUMS` |

## Documentation

- [Self-Hosting & Managed PostgreSQL Guide (Docker, Caddy HTTPS, Backups)](docs/self-hosting.md)
- [Architecture & Protocol Overview](docs/architecture.md)
- [Verifying Agent Binaries & Trust Keys](docs/agent-verification.md)
- [Adding a New Recon Node](docs/adding-a-node.md)
- [Publishing & Key Rotation Checklist](docs/PUBLISHING.md)
- [Security Policy](SECURITY.md) · [Responsible Use](RESPONSIBLE_USE.md) · [Abuse Policy](ABUSE.md)

## License

Apache-2.0 — see [`LICENSE`](LICENSE).
