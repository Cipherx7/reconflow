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
Open `http://localhost:3000`. By default, `RECONFLOW_TRANSPORT=mock` enables immediate, zero-network testing of the full workflow engine, live log streaming, onboarding wizard, and result visualizations. Switch to `SshTransport` in **Settings** (or set `RECONFLOW_TRANSPORT=ssh`) to execute against your own SSH servers.

### Docker Compose (Production)
```bash
export RECONFLOW_MASTER_KEY=$(openssl rand -hex 32)
export RECONFLOW_TRANSPORT=ssh
docker compose up --build
```

### Run Tests
```bash
npm test
```

---

## 3. Security Architecture
1. **Envelope Encryption at Rest**: Every SSH key, password, passphrase, and provider YAML is encrypted with a fresh per-credential 256-bit DEK (AES-256-GCM), wrapped by the master KEK from `RECONFLOW_MASTER_KEY`. Secrets are write-only after save (UI receives only a SHA-256 fingerprint) and redacted in all logs.
2. **SafeCommand Builder**: Tool commands are never built by raw string concatenation. Every domain, IP, CIDR, ASN, tag, and path is validated by strict allowlist regex + Zod schemas and escaped with POSIX single-quote quoting (`posixQuote`).
3. **Recon-Only Invariant**: `nuclei` blocks intrusive/exploit/DoS/fuzz/brute-force tags at both Zod validation and command construction, always enforcing `-etags dos,fuzz,intrusive,brute-force,exploit`.
4. **Mandatory Scope Guard**: Every target and discovered item passes `filterItemsByScope()` before and after every Recon/Scan node. Out-of-scope rules take strict precedence and dropped hits are logged.
5. **TOFU SSH Host Key Pinning**: `SshTransport` records the server's SHA-256 host key on first approved connect and aborts immediately if the key ever changes unexpectedly.
6. **Sandboxed JavaScript Node**: Browser test runs execute inside a dedicated Web Worker with `fetch`, `XMLHttpRequest`, `WebSocket`, and `importScripts` disabled and terminated after 5 seconds. Server runs execute inside a null-prototype `node:vm` context with zero Node globals and a 5-second timeout.
7. **SSRF Protection**: Outbound webhook URLs enforce `https:` and reject loopback, RFC1918 private networks, link-local metadata (`169.254.169.254`), and `.local`/`.internal` hostnames.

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
