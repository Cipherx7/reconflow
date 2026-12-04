# ReconFlow Architecture

ReconFlow separates **orchestration & signing** (user's browser), **state, persistence & message relay** (single Node server + PostgreSQL), and **tool execution** (user's own Linux server running `reconflow-agent`).

## System Topology

```mermaid
flowchart LR
  subgraph Browser["User Browser (Trusted)"]
    UI["React + React Flow UI<br/>(Self-hosted fonts & static assets)"]
    Vault["WebCrypto Vault<br/>Recovery Key + ECDSA P-256 Signing Key"]
    UI --> Vault
  end

  subgraph Platform["ReconFlow Server (Any Node / Docker Host)"]
    API["Express HTTP API<br/>/api/* · /config.json · /healthz"]
    Auth["Auth Layer<br/>Recovery Key + Optional Argon2id Gate"]
    Relay["WebSocket Relay Hub<br/>wss://host/agent/connect"]
    Repo["PostgreSQL Repository<br/>packages/provider-postgres"]
    Realtime["SSE + PG LISTEN/NOTIFY Hub<br/>Multi-Instance Fan-Out"]
    API --> Auth --> Repo
    API --> Relay
    API --> Realtime
  end

  subgraph DB["PostgreSQL (Bundled Docker or External Managed)"]
    Tables["workspaces · workflows · workflow_versions<br/>runs · run_nodes · servers · schedule_grants"]
    RLS["Row Level Security +<br/>Immutable Version Trigger"]
    Notify["LISTEN / NOTIFY Channel<br/>(reconflow_events)"]
    Tables --- RLS
    Repo -- "Parameterized SQL<br/>+ Advisory-Locked Migrations" --> Tables
    Realtime <--> Notify
  end

  subgraph UserVPS["User's Own Linux Server (BYOS)"]
    Agent["reconflow-agent (Go)<br/>Ed25519 Identity + Pinned --trust-key"]
    Verifier["Canonical JSON + ECDSA P-256<br/>Signature & Nonce Verifier"]
    Allowlist["Strict Recon Allowlist<br/>No sh -c · Non-intrusive defaults"]
    Tools["subfinder · amass · gau · httpx<br/>nuclei · dnsrecon · theHarvester"]
    Agent --> Verifier --> Allowlist --> Tools
  end

  UI -- "HTTPS (Signed Job / Grant)" --> API
  Agent -- "Outbound TLS WSS<br/>(Zero inbound ports)" --> Relay
  Relay -- "Forward Signed Frame" --> Agent
  Agent -- "Acked Live stdout/stderr" --> Relay
  Realtime -- "SSE Stream" --> UI
```

## Persistence & Real-Time Layer (`packages/core/` & `src/server/pg/`)

All storage and real-time operations adhere to the interfaces in `packages/core/providers.ts`:
- `WorkspaceStore`
- `WorkflowStore`
- `RunStore`
- `ServerStore`
- `Realtime`
- `Scheduler`

### PostgreSQL Guarantees
- **Plain-SQL Migrations (`src/server/pg/migrations/`):** Applied automatically at startup under a PostgreSQL session advisory lock (`pg_advisory_lock`) so concurrent replicas never race.
- **Draft vs. Immutable Versions:** Autosave updates only `workflows.draft` with `draft_revision` optimistic concurrency. Starting a run atomically creates or reuses an immutable `workflow_versions` snapshot (deduplicated by canonical semantic hash) and links `runs.version_id` in one transaction. A database trigger blocks mutation of recorded version snapshots.
- **Workspace Isolation:** Every repository query binds `workspace_id = $1` through `ScopedWorkspaceContext`, reinforced by PostgreSQL Row Level Security policies (`SET LOCAL app.workspace_id`) on every workspace-scoped table.
- **Multi-Instance Real-Time:** Server-Sent Events (`/api/workspace/stream`, `/api/runs/:id/stream`) deliver immediately in-process and fan out across multiple server instances via PostgreSQL `LISTEN`/`NOTIFY`, with automatic reconnect and polling fallback.
- **Optional Zero-Config Local Dev Fallback:** Outside production (`NODE_ENV !== 'production'`), if `DATABASE_URL` is unset, ReconFlow falls back to the local SQLite development adapter (`src/server/db.ts`). Production always requires `DATABASE_URL`.

## Authentication Model (`packages/core/auth.ts`)

1. **Recovery-Key Workspaces (Default):** Zero sign-up and zero third-party identity providers. The browser generates a high-entropy recovery key, derives a local WebCrypto AES-GCM key (encrypting server secrets before upload), and sends only an Argon2id-hashed verifier to PostgreSQL.
2. **Optional Instance Password Gate (`AUTH_MODE=password`):** Protects private deployments with a single `ADMIN_PASSWORD` hashed with Argon2id, login rate limiting, CSRF verification, and `HttpOnly; SameSite=Lax` (plus `Secure` on HTTPS) signed session cookies.
3. **Future Multi-User Extensibility:** All route authentication runs through `AuthProvider` (`packages/core/auth.ts`).

## Cryptographic Agent Protocol (`packages/core/agentProtocol.ts` & `apps/agent/`)

1. **Enrollment:** Server issues a 15-minute, single-use token (stored as SHA-256 hash). User runs `install.sh` with `--token <tok> --trust-key <workspace-ecdsa-spki-sha256>`.
2. **Agent Auth:** Agent generates an Ed25519 keypair (`0600`) on first enrollment and authenticates every WebSocket session using a server-issued random nonce challenge.
3. **Job Signing:** Browser signs `canonicalJson(AgentJobPayload)` using ECDSA P-256 (WebCrypto IEEE P1363 64-byte `(r||s)` base64url). Agent verifies signature against pinned `--trust-key`, checks `exp`, enforces nonce replay protection (persisted to disk), and validates tool/args against the strict allowlist before `exec.Command`.
4. **Scheduled Runs (Schedule Grants):** Browser signs a 30-day `ScheduleGrantPayload` binding `workflowId`, `workflowHash`, `serverId`, `allowedTools`, `cron`, `maxRuns`, and `expiresAt`. The relay dispatches scheduled jobs only within that signed grant, and the agent verifies both the grant signature and job conformance locally.
