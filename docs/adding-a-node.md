# Adding a New Reconnaissance Node

ReconFlow treats every reconnaissance tool as a strictly typed, allowlisted plugin. To add a new **recon-only** tool (no exploitation, credential brute-forcing, or DoS tools):

## 1. Define the Node Plugin (`src/shared/nodes.ts`)

Implement `NodePlugin`:
- Unique `type`, `label`, `category`, `ports` (`inputs` / `outputs`).
- `defaultConfig` with conservative rate limits, threads, and timeout defaults.
- `buildCommand(ctx)`: validate every config field against strict allowlists/regexes, never concatenate raw shell strings, and return safe argument arrays.
- `parseOutput(stdout, ctx)`: parse structured JSONL/text lines into typed `ReconItem[]`, gracefully counting and warning on malformed lines.

## 2. Register in Shared Agent Allowlist (`packages/core/agentProtocol.ts`)

1. Add the binary name to `ALLOWLISTED_TOOLS`.
2. Extend `validateAgentJobArgs()` with exact flag allowlists and argument validation rules.

## 3. Register in Go Agent (`apps/agent/`)

1. **`apps/agent/internal/allowlist/allowlist.go`:** Add the tool name and its exact allowed flags/value patterns (rejecting shell metacharacters, path traversal, and intrusive flags).
2. **`apps/agent/internal/installer/installer.go`:** Add a pinned, idempotent installation recipe (Go module version or `uv` tool) and a binary verification check (e.g., `-version`).
3. **`apps/agent/internal/allowlist/allowlist_test.go`:** Add positive tests and injection/flag-abuse rejection tests.

## 4. Add Parser & Runner Tests

Add unit tests in `src/shared/tests/commandAndParsers.test.ts` covering:
- Command generation and shell-metacharacter rejection.
- Output parsing (including malformed lines and out-of-scope filtering).
- Rate-limit/timeout enforcement.
