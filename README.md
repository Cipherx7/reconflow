# ReconFlow

Visual, node-based reconnaissance workflow builder built exclusively for the reconnaissance phase of bug bounty and VAPT (**BYOS — Bring Your Own Server**).

---

## 1. Architecture Plan

```mermaid
flowchart LR
  subgraph Client["Frontend (React + Vite + React Flow + Zustand + Monaco)"]
    Editor["Workflow Editor & Inspector"]
    Console["Streaming Console & Results (Table / Tree / Graph / Findings / Diff)"]
    ServersUI["Servers & 8-Step Onboarding Wizard"]
    Worker["Web Worker JS Sandbox (5s timeout, no network)"]
  end

  subgraph Server["Backend (Node.js + TypeScript + Express + SQLite)"]
    API["REST + SSE API (Zod + CSRF + Rate Limit + Bearer Auth)"]
    Engine["DAG Execution Engine (Topological Parallelism + Scope Guard)"]
    Onboard["Onboarding Runner & Runtime Auto-Installer"]
    Crypto["AES-256-GCM Envelope Crypto (Per-Credential DEK)"]
    DB[("SQLite (better-sqlite3)\nworkflows · servers · runs · audit_logs")]
    Transport["ExecutionTransport Interface"]
    MockT["MockTransport (Preview / Tests)"]
    SshT["SshTransport (ssh2 + TOFU + SIGTERM/SIGKILL)"]
  end

  subgraph BYOS["User-Owned Linux Servers"]
    VPS1["recon-vps-01\nsubfinder · amass · gau · httpx · nuclei"]
    VPS2["dns-worker-02\ndnsrecon · theHarvester"]
  end

  Editor <-->|JSON + SSE| API
  Console <-->|SSE Stream| API
  ServersUI <-->|SSE Stream| API
  Editor --- Worker
  API --> Engine
  API --> Onboard
  API --> DB
  Engine --> Transport
  Onboard --> Transport
  Engine --> Crypto
  Crypto --> DB
  Transport --> MockT
  Transport --> SshT
  SshT -->|SSH + POSIX SafeCommand| VPS1
  SshT -->|SSH + POSIX SafeCommand| VPS2
```

### Data Model (SQLite via `better-sqlite3`)
- `users`: `id`, `email`, `password_hash` (`scrypt`), `workspace_id`, `role`, `created_at`
- `sessions`: `token`, `user_id`, `expires_at`, `created_at`
- `servers`: `id`, `workspace_id`, `name`, `host`, `port`, `username`, `auth_type`, `encrypted_secrets` (AES-256-GCM envelope), `credential_fingerprint`, `host_key_fingerprint`, `host_key_trusted`, `jump_host`, `tags_json`, `status`, `os_info`, `arch`, `package_manager`, `has_sudo`, `latency_ms`, `onboarded`, `max_concurrency`, `tools_json`, `has_provider_config`, `last_seen_at`
- `workflows`: `id`, `workspace_id`, `name`, `description`, `graph_json` (nodes, edges, mandatory `scope`), `updated_at`
- `runs`: `id`, `workspace_id`, `workflow_id`, `workflow_name`, `status`, `transport_mode`, `started_at`, `finished_at`, `duration_ms`, `run_json`
- `audit_logs` (**append-only**): `id`, `workspace_id`, `user_id`, `user_email`, `run_id`, `node_id`, `server_id`, `server_name`, `action`, `command_redacted`, `created_at`
- `workspace_settings`: `workspace_id`, `transport_mode`, `rate_limits_json`, `updated_at`

### API Surface
- `GET /api/auth/status`, `POST /api/auth/register`, `POST /api/auth/login`, `POST /api/auth/logout`
- `GET /api/bootstrap`
- `GET /api/workflows`, `PUT /api/workflows/:id`
- `GET /api/servers`, `POST /api/servers`, `PUT /api/servers/:id/secret`, `DELETE /api/servers/:id`
- `POST /api/servers/:id/onboard`, `GET /api/servers/:id/onboard/status`, `GET /api/servers/:id/onboard/stream` (SSE)
- `POST /api/servers/:id/check-tools`, `POST /api/servers/:id/update-tool`
- `GET /api/runs`, `GET /api/runs/:id`, `POST /api/runs`, `GET /api/runs/:id/stream` (SSE)
- `POST /api/runs/:id/pause`, `POST /api/runs/:id/resume`, `POST /api/runs/:id/stop`
- `POST /api/sandbox/js`
- `GET /api/settings`, `PUT /api/settings`, `GET /api/audit-logs`

---

## 2. Quick Start

### Local Development
```bash
npm install
cp .env.example .env
# Generate a 32-byte master key for credential envelope encryption:
# openssl rand -hex 32
npm run dev
```
Open `http://localhost:3000`. On first visit, ReconFlow automatically creates a clean, empty anonymous workspace with a 256-bit **recovery key** (no sign-in or sign-up required) and autosaves every change to the cloud. Every tool command executes over SSH (`SshTransport`) on Linux servers you add in **Servers**. `MockTransport` is strictly gated behind `RECONFLOW_ALLOW_MOCK=true` or `NODE_ENV=test` for automated testing and is never exposed in the UI.

### Self-Hosting with Docker (Persistent Server/Container Storage)
When self-hosted in Docker (`RECONFLOW_SELF_HOSTED=true`, set automatically in `Dockerfile` and `docker-compose.yml`), everything that is normally synced to the cloud—workflows, working drafts, immutable run versions, run logs/results, audit logs, workspace settings, and encrypted server envelopes—is stored persistently on your server's Docker volume (`/data/reconflow.sqlite` in SQLite WAL mode, plus `/data/.master.key` with `0600` permissions if `RECONFLOW_MASTER_KEY` is not set).

```bash
# Optional: customize port, APP_URL, or RECONFLOW_MASTER_KEY
cp .env.docker.example .env

# Build and start ReconFlow with a persistent Docker volume (`reconflow-data:/data`)
docker compose up -d --build

# Check container health & storage persistence status
curl -s http://localhost:3000/api/health
```

- **Fail-safe persistence:** In self-hosted mode, ReconFlow refuses to silently fall back to an in-memory database if `/data` is not writable, preventing accidental data loss on container restart.
- **Using a host bind mount instead of a named volume:** Edit `docker-compose.yml` to replace `reconflow-data:/data` with `./data:/data`, and grant ownership to container UID/GID `1001:1001`:
  ```bash
  mkdir -p ./data && chown -R 1001:1001 ./data
  ```
- **Clean shutdowns & backups:** `docker compose down` sends `SIGTERM`, which stops the cron scheduler and runs `PRAGMA wal_checkpoint(TRUNCATE)` before exiting. You can also export a workspace JSON backup directly from **Settings -> Self-hosted server storage**, or archive the SQLite volume:
  ```bash
  docker run --rm -v reconflow-data:/data -v "$(pwd):/backup" alpine \
    tar czf /backup/reconflow-data-$(date +%F).tar.gz -C /data .
  ```
- **Reverse proxy (HTTPS + live SSE streaming):** ReconFlow sends `X-Accel-Buffering: no` on all SSE streams. See `docker/Caddyfile.example` for a ready-to-use Caddy config with automatic TLS and unbuffered streaming (`flush_interval -1`).
- **Upgrading existing databases:** To dry-run or run the one-time legacy version migration inside a running container:
  ```bash
  docker compose exec reconflow npm run migrate:versions:dry-run
  ```

### Deploying on Vercel (`https://reconflow-ruddy.vercel.app`)
ReconFlow includes a `vercel.json` configured for static Vite SPA hosting (`npm run build` -> `dist/`).
- **Standalone Vercel mode (no backend required):** Works out of the box with zero `NetworkError` errors. Your 256-bit recovery key is generated immediately in the browser, and workflows, version history, settings, JavaScript sandbox tests, and browser-encrypted server credentials persist locally.
- **Connecting live SSH execution & cloud sync:** Because Vercel serverless functions cannot maintain long-lived `ssh2` sockets, SSE streams, or SQLite files, host `server.ts` (using the included `Dockerfile`) on any persistent Node host (Fly.io, Railway, Render, or your own VPS):
  1. Set `VITE_API_BASE_URL=https://your-reconflow-backend.example.com` in **Vercel -> Project Settings -> Environment Variables** and redeploy.
  2. Set `ALLOWED_ORIGINS=https://reconflow-ruddy.vercel.app` (and `RECONFLOW_MASTER_KEY`, `RECONFLOW_TRANSPORT=ssh`) on your persistent backend.

### Run Tests
```bash
npm test
```

---

## 3. Security Architecture & Zero-Knowledge Cloud Autosave
1. **Anonymous Recovery-Key Workspaces (No Sign-In / No Sign-Up)**: On first visit, the browser generates a workspace ID and a 256-bit high-entropy recovery key (`#recovery/<workspaceId>.<recoveryKey>`). Only a salted `scrypt` hash of a derived auth verifier is stored on the server. Every edit (graph, node config, settings, scope, servers) autosaves with an ~800 ms debounce, IndexedDB offline retry queue, `409 Conflict` revision protection, 1 MB payload cap, and rolling 20-version history per workflow. Anonymous workspace creation is rate-limited to 20 workspaces per IP per 24 hours.
2. **Browser-Side Zero-Knowledge Secret Encryption**: SSH private keys, passwords, passphrases, and provider API configs are encrypted **in the browser** using WebCrypto (`PBKDF2-SHA256`, 250,000 iterations -> `AES-256-GCM`) with a key derived from your recovery key *before* upload. The server persists only the ciphertext blob (`clientEncryptedSecrets`) and can never decrypt stored server secrets at rest. Losing the recovery key permanently loses access to the workspace and its stored server secrets.
3. **Ephemeral Secret Transport for Active SSH Runs**: Because browsers cannot open raw TCP/SSH sockets directly, when you explicitly trigger a workflow run, onboarding session, or tool check against a server, the browser decrypts only the required server credential(s) in memory and transmits them ephemerally over TLS in the request body for the duration of that operation. The backend holds those credentials solely in RAM for the `ssh2` connection, redacts them from all logs/audit records, and never writes plaintext credentials to disk or the database.
4. **SafeCommand Builder**: Tool commands are never built by raw string concatenation. Every domain, IP, CIDR, ASN, tag, and path is validated by strict allowlist regex + Zod schemas and escaped with POSIX single-quote quoting (`posixQuote`).
5. **Fixed Canonical JSON Output on All Tool Nodes**: Every tool node (`subfinder`, `amass`, `dnsrecon`, `theHarvester`, `gau`, `httpx`, `nuclei`) emits a fixed, non-editable JSON envelope (`{ type, value, source, firstSeen, meta }`) validated with Zod; malformed tool lines are skipped, counted, and surfaced without crashing the run.
6. **Recon-Only Invariant**: `nuclei` blocks intrusive/exploit/DoS/fuzz/brute-force tags at both Zod validation and command construction, always enforcing `-etags dos,fuzz,intrusive,brute-force,exploit`.
7. **Mandatory Scope Guard**: Every target and discovered item passes `filterItemsByScope()` before and after every Recon/Scan node. Out-of-scope rules take strict precedence and dropped hits are logged.
8. **TOFU SSH Host Key Pinning**: `SshTransport` records the server's SHA-256 host key on first approved connect and aborts immediately if the key ever changes unexpectedly.
9. **Sandboxed JavaScript Node & 5-Step Output Gate**: Browser test runs execute inside a dedicated Web Worker with `fetch`, `XMLHttpRequest`, `WebSocket`, and `importScripts` disabled and terminated after 5 seconds. Server runs execute inside a null-prototype `node:vm` context with zero Node globals and a 5-second timeout. Output must pass a 5-step JSON validation pipeline before a workflow run is permitted.
10. **SSRF Protection**: Outbound webhook URLs enforce `https:` and reject loopback, RFC1918 private networks, link-local metadata (`169.254.169.254`), and `.local`/`.internal` hostnames.

---

## 4. How to Add a New Node in 10 Minutes

Every node is a self-contained plugin implementing `ReconNodePlugin<Cfg, In, Out>`.

1. **Define the Zod schema** in `src/shared/schemas.ts`:
   ```ts
   export const KatanaConfigSchema = z.object({
     depth: z.coerce.number().int().min(1).max(5).default(2),
     rateLimit: z.coerce.number().int().min(1).max(150).default(50),
     timeoutSec: z.coerce.number().int().min(15).max(900).default(180),
   });
   ```
2. **Create the plugin** in `src/shared/nodes/reconNodes.ts`:
   ```ts
   export const katanaNode: ReconNodePlugin<z.infer<typeof KatanaConfigSchema>> = {
     type: 'katana',
     category: 'Recon',
     label: 'katana',
     description: 'Fast headless/standard web crawler for endpoint discovery.',
     requiresServer: true,
     tool: {
       binary: 'katana',
       versionArgs: ['-version'],
       versionRegex: 'v?([0-9]+\\.[0-9]+\\.[0-9]+)',
       recipes: [
         {
           id: 'go',
           method: 'go',
           label: 'go install',
           command: buildSafeCommand({
             binary: 'go',
             args: ['install', 'github.com/projectdiscovery/katana/cmd/katana@latest'],
           }),
         },
       ],
     },
     configSchema: KatanaConfigSchema,
     defaultConfig: { depth: 2, rateLimit: 50, timeoutSec: 180 },
     fields: [
       { key: 'depth', label: 'Crawl depth', type: 'number', min: 1, max: 5 },
       { key: 'rateLimit', label: 'Rate limit (req/s)', type: 'number', min: 1, max: 150 },
     ],
     inputs: [{ id: 'in', label: 'hosts', type: 'hosts', multiple: true }],
     outputs: [{ id: 'out', label: 'urls', type: 'urls' }],
     summarizeConfig: (cfg) => `depth ${cfg.depth} · rl ${cfg.rateLimit}/s`,
     buildCommand: (cfg, input) =>
       buildSafeCommand({
         binary: 'katana',
         args: ['-silent', '-d', String(cfg.depth), '-rl', String(cfg.rateLimit)],
         stdinLines: input.map((i) => i.value),
         timeoutSec: cfg.timeoutSec,
       }),
     async *parseOutput(stdout, sourceNode) {
       for await (const line of stdout) {
         const url = line.trim();
         if (!url.startsWith('http')) continue;
         yield {
           key: `url:${url}`,
           kind: 'url',
           value: url,
           source: sourceNode,
           sources: [sourceNode],
           firstSeen: new Date().toISOString(),
         };
       }
     },
   };
   ```
3. **Register it** in `src/shared/nodes/index.ts` (`NODE_REGISTRY.katana = ...`). The palette, inspector form, SafeCommand preview, runtime auto-installer, and DAG engine pick it up automatically.
4. **Add a unit test** in `src/shared/tests/commandAndParsers.test.ts` with real sample stdout.
