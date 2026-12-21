# ReconFlow Security Model: Zero-Knowledge vs Managed Workspaces (DRAFT — needs legal review)

> **DRAFT: needs legal review.**

## Two Workspace Modes

ReconFlow explicitly supports **two distinct workspace encryption models** so individual researchers never lose zero-knowledge privacy while teams get server-executed scheduling, monitoring, and compliance.

| Property | Community (`zero_knowledge`) | Team / Enterprise (`managed`) |
|---|---|---|
| Identity | Anonymous recovery key (no account) | Verified email + password (Argon2id), OAuth/SSO |
| Key custody | Recovery key stays in browser | Per-organization DEK wrapped by server master key (`MASTER_KEY`) or Enterprise KMS/BYOK |
| What the server can read | Workflows metadata & ciphertext envelopes for secrets | Run outputs, schedules, monitoring diffs, scope/ROE records, and reports (needed for server-side automation) |
| Signed agent jobs | Signed in browser via ECDSA P-256 | Signed via org-scoped authorization / approval workflow |
| Best for | Solo researchers & strict zero-knowledge needs | Teams, consultancies, continuous monitoring, compliance & SSO |

## Upgrading From Zero-Knowledge to Managed

A Community workspace is **never** silently converted to managed mode. Upgrading requires an explicit, confirmed migration:
1. Export a full downloadable JSON backup first.
2. Confirm in the UI that the server will manage the organization's data encryption key going forward.
3. Your browser decrypts stored secret envelopes locally using your recovery key and re-uploads them over TLS to be re-wrapped under the new organization DEK.
4. Your original recovery-key workspace remains clearly labeled until you choose to archive it.

## Key Isolation & Hygiene
- Secrets are encrypted at rest with AES-256-GCM and unique random nonces.
- Secrets never appear in command `argv`, logs, stored artifacts, exports, or telemetry.
- Core code enforces role checks (`owner`, `admin`, `member`, `viewer`) and license entitlements exclusively on the server.
- License verification uses offline **Ed25519** signatures with multiple trusted public key IDs (`kid`) to support zero-downtime key rotation and air-gapped installations.
