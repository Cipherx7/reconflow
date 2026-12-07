# Self-Hosting & Deployment Guide

ReconFlow runs as a single Node.js container (HTTP API + WebSocket agent relay + static UI) backed by **PostgreSQL** on any Linux server, VM, VPS, or container platform (Docker, Render, Fly.io, Railway).

## 1. Quick Start (Docker Compose + Bundled PostgreSQL)

```bash
# Automatically generates .env (mode 0600) with all defaults + strong random secrets
sh scripts/docker-env.sh
# Optional: enable password gate and/or HTTPS domain:
# sh scripts/docker-env.sh --domain recon.example.com --password

docker compose up -d
# Open http://127.0.0.1:8080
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
  ghcr.io/YOUR-ORG/reconflow:latest
```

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

## 4. Scaling to Multiple Instances

When running more than one ReconFlow instance behind a load balancer against the same PostgreSQL database:
- Startup migrations serialize safely via PostgreSQL advisory locks.
- Live workspace and run SSE updates fan out across all instances automatically via PostgreSQL `LISTEN`/`NOTIFY` (`reconflow_events` channel), with reconnect and polling fallback.
- Ensure your reverse proxy supports WebSocket upgrades on `/agent/connect` and disables buffering on SSE routes (`/api/workspace/stream`, `/api/runs/:id/stream`).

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
