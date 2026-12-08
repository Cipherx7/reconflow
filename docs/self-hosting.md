# Self-Hosting & Deployment Guide

ReconFlow runs as a single Node.js container (HTTP API + WebSocket agent relay + static UI) backed by **PostgreSQL** on any Linux server, VM, VPS, or container platform (Docker, Render, Fly.io, Railway).

## 1. Quick Start (Interactive Production Wizard)

Run the interactive setup script — it asks simple questions (domain, Caddy HTTPS vs Nginx UI vs local, password protection, bundled vs external PostgreSQL, timezone), generates `.env` (`chmod 600`) with `COMPOSE_PROFILES`, and starts Docker Compose using that exact `.env`:

```bash
sh scripts/setup.sh
```

For headless/CI provisioning, you can also use the non-interactive flag script:

```bash
sh scripts/docker-env.sh --domain recon.example.com --password
docker compose up -d
```

What happens automatically:
- `postgres` (`postgres:16.8-alpine`) starts with the persistent `reconflow-pgdata` named volume and a `pg_isready` healthcheck.
- `reconflow` waits for `postgres` to be healthy, runs advisory-locked SQL migrations (`src/server/pg/migrations/`), and starts listening on `127.0.0.1:8080`.
- `GET /healthz` pings PostgreSQL (`SELECT 1`) and returns HTTP `200` only when the database is reachable.

## 2. Using an External Managed PostgreSQL Database

To use a managed PostgreSQL provider (Neon, Supabase Postgres, RDS, DigitalOcean Managed Postgres, Hetzner, or an existing self-managed Postgres server), set `DATABASE_URL` only — you do not need to run the bundled `postgres` container:

```bash
docker run -d \
  --name reconflow \
  --restart unless-stopped \
  -p 127.0.0.1:8080:3000 \
  -e NODE_ENV=production \
  -e DATABASE_URL="postgres://user:password@db.example.com:5432/reconflow?sslmode=require" \
  -e DATABASE_SSL=require \
  -e APP_URL="https://reconflow.yourdomain.com" \
  -e AUTH_MODE=password \
  -e ADMIN_PASSWORD="replace-with-strong-passphrase" \
  -e RECONFLOW_MASTER_KEY="$(openssl rand -hex 32)" \
  -v reconflow-data:/data \
  ghcr.io/reconflow/reconflow:latest
```

> If you bind-mount a host directory to `/data` instead of using a named Docker volume, ensure it is writable by UID/GID `1001` (`chown -R 1001:1001 ./data`).

To run migrations manually before starting a new release:

```bash
DATABASE_URL="postgres://user:password@db.example.com:5432/reconflow?sslmode=require" npm run db:migrate
```

## 3. Exposing on a Domain with Automatic HTTPS (Caddy + Password Auth)

1. Edit `.env`:
   ```env
   POSTGRES_PASSWORD=<output of `openssl rand -hex 24`>
   AUTH_MODE=password
   ADMIN_PASSWORD=replace-with-a-strong-20-char-passphrase
   APP_URL=https://reconflow.yourdomain.com
   RECONFLOW_DOMAIN=reconflow.yourdomain.com
   RECONFLOW_MASTER_KEY=<output of `openssl rand -hex 32`>
   ```
2. Start ReconFlow with the built-in Caddy HTTPS profile:
   ```bash
   docker compose --profile proxy up -d
   ```

Caddy automatically obtains TLS certificates via Let's Encrypt and forwards WebSocket (`/agent/connect`) and SSE streams (`flush_interval -1`) to ReconFlow.

### Alternative: Nginx UI (`uozi/nginx-ui:v3.0.7`) Reverse Proxy

If you prefer managing Nginx and TLS (including DNS-01 certificates) through a web dashboard instead of Caddy:

```bash
# Uses named volumes for /etc/nginx (empty on first start), /etc/nginx-ui (plugins), and /var/www
docker compose --profile nginx-ui up -d
```

- Published ports default to `80:80` and `443:443` (override with `NGINX_UI_HTTP_PORT` and `NGINX_UI_HTTPS_PORT` in `.env`, e.g., `8081` and `8443`).
- Open Nginx UI at `http://<your-server-ip>:<NGINX_UI_HTTP_PORT>` to complete first-run setup.
- Create a site using the WebSocket + SSE template in `deploy/docker/nginx-reconflow.conf.example`, proxying to `http://reconflow:3000`.
- Do not enable both `--profile proxy` (Caddy) and `--profile nginx-ui` at the same time on ports `80`/`443`.

## 4. Scaling to Multiple Instances

When running more than one ReconFlow instance behind a load balancer against the same PostgreSQL database:
- Startup migrations serialize safely via PostgreSQL advisory locks.
- Live workspace and run SSE updates fan out across all instances automatically via PostgreSQL `LISTEN`/`NOTIFY` (`reconflow_events` channel), with reconnect and polling fallback.
- Ensure your reverse proxy supports WebSocket upgrades on `/agent/connect` and disables buffering on all SSE routes (`/api/workspace/stream`, `/api/runs/:id/stream`, `/api/servers/:id/onboard/stream`, `/api/servers/:id/agent-status/stream`).

## 5. Connecting Your Recon Servers

### Option A: Outbound Agent (Default & Recommended)
Open **Servers -> Add server** and follow the wizard. Your recon server dials outward to `wss://<your-reconflow-host>/agent/connect` with zero open inbound ports.

### Option B: Private Direct SSH (Opt-In, Private Deployments Only)
If you run ReconFlow inside a private LAN/VPN and prefer direct backend SSH:
```env
PUBLIC_MODE=false
ALLOW_BACKEND_SSH=true
RECONFLOW_TRANSPORT=ssh
```
Even when enabled, outbound SSH passes through a DNS-pinned SSRF guard blocking loopback (`127.0.0.1`, `::1`), link-local metadata (`169.254.169.254`), and host-own interfaces.

## 6. Backups & Restores (`pg_dump` / `pg_restore`)

Use the included POSIX wrapper scripts for custom-format PostgreSQL dumps:

```bash
# Backup using bundled Docker Compose postgres service:
sh scripts/backup.sh ./backups

# Or backup an external managed PostgreSQL database:
DATABASE_URL="postgres://user:pass@host:5432/reconflow?sslmode=require" sh scripts/backup.sh ./backups

# Restore a backup:
sh scripts/restore.sh ./backups/reconflow-YYYYMMDDTHHMMSSZ.dump

# Or restore into an external PostgreSQL database:
DATABASE_URL="postgres://user:pass@host:5432/reconflow?sslmode=require" sh scripts/restore.sh ./backups/reconflow-YYYYMMDDTHHMMSSZ.dump
```

Back up `RECONFLOW_MASTER_KEY` (or `/data/.master.key`) separately from database dumps.

## 7. Hardening Checklist

- Keep container `read_only: true` and `cap_drop: [ALL]` (already default in `docker-compose.yml`).
- Never leave `AUTH_MODE=none` on a non-loopback address (ReconFlow logs a startup warning and shows a persistent UI banner if detected).
- For public multi-tenant deployments, set `PUBLIC_MODE=true` and `APP_URL=https://...` so backend SSH is permanently disabled and HTTPS is enforced.

## 8. Troubleshooting

### `Trust key: uninitialized` / `reconflow-agent enroll failed: server did not return a workspace signing public key; initialize the workspace in your browser first`

**Why this happens:**
- ReconFlow initializes each workspace's **ECDSA P-256 Trust Key** automatically on first load in your browser using the Web Crypto API (`window.crypto.subtle`), then uploads the public key via `PUT /api/workspace/signing-key`.
- When you access ReconFlow over **plain HTTP on a LAN or public IP** (for example `http://10.10.20.13:5050` in Direct `0.0.0.0` mode), browsers treat the origin as an **insecure context** and disable `window.crypto.subtle`.
- As a result, `Trust key` remains `uninitialized`, the install command omits `--trust-key`, and `reconflow-agent enroll` fails because the server has no workspace signing public key to return (newer server versions reject enrollment with HTTP `412` before consuming the token).

**How to fix:**
1. **No domain yet (SSH tunnel to `127.0.0.1` — fastest):**
   From your local machine, open an SSH tunnel to your ReconFlow host:
   ```bash
   ssh -L 5050:127.0.0.1:5050 root@<reconflow-host-ip>
   ```
   Open **`http://127.0.0.1:5050`** in your browser (`127.0.0.1` is treated as a browser Secure Context). The ECDSA P-256 Trust Key initializes automatically and Step 4 displays `Trust key: sha256:...`. If your recon server connects over the LAN IP, set **Reachable ReconFlow URL** in the Add Server wizard to `http://<reconflow-host-ip>:5050`, copy the updated install command (now containing `--trust-key`), and run it on your target server.
2. **Production / LAN team access (HTTPS — recommended):**
   Re-run `sh scripts/setup.sh` and select **Option 1 (Caddy automatic HTTPS)** or **Option 2 (Nginx UI)**, or put ReconFlow behind an existing TLS reverse proxy / Tailscale HTTPS, and open the UI over `https://...`.

See [docs/agent-verification.md](./agent-verification.md) for full details on trust-key verification.
