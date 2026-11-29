# ReconFlow Cloud Version History — Security Specification (Phase 0 TDD)

## 1. Data Invariants
1. **Owner-Only Isolation**: Every `/cloudWorkflows/{workflowId}` document and every `/cloudWorkflows/{workflowId}/versions/{versionId}` snapshot is strictly private to the authenticated, email-verified user whose `request.auth.uid == ownerId`.
2. **Master Gate Relational Sync**: Reading, creating, or deleting a `WorkflowVersion` requires the parent `/cloudWorkflows/{workflowId}` document to exist (`existsAfter` on create, `get()` on get/delete) and belong to `request.auth.uid`.
3. **Immutable Version History**: Once a `WorkflowVersion` document is created, it can NEVER be updated (`allow update: if false`). Restoring a version creates a new snapshot rather than rewriting history.
4. **No Shadow / Ghost Fields**: Both `CloudWorkflow` and `WorkflowVersion` enforce exact `keys().hasAll(...) && keys().hasOnly(...)` keysets; `CloudWorkflow` updates restrict `affectedKeys().hasOnly(['name', 'targetLabel', 'latestVersionNumber', 'updatedAt'])`.
5. **Path & Size Hardening**: All `{workflowId}` and `{versionId}` path parameters match `^[a-zA-Z0-9_\-]+$` with length `<= 128`; every string and list has explicit upper bounds (`nodes.size() <= 200`, `edges.size() <= 500`, `inScope.size() <= 100`, `outOfScope.size() <= 100`).
6. **Temporal Integrity**: `createdAt` and `updatedAt` MUST equal `request.time` (server timestamps). `createdAt`, `workflowId`, and `ownerId` are immutable after creation.
7. **Zero Secrets & Zero PII**: Neither collection stores SSH keys, passphrases, emails, phone numbers, or addresses.
8. **Secure List Queries**: `allow list` checks `isVerifiedUser() && existing().ownerId == request.auth.uid` directly on `resource.data` without calling `get()` or `exists()`.

## 2. The "Dirty Dozen" Adversarial Payloads (All MUST Return PERMISSION_DENIED)

1. **Unauthenticated Write**: Create `/cloudWorkflows/wf-1` with `auth: null`.
2. **Unverified Email Spoof**: Create `/cloudWorkflows/wf-1` with `auth.uid: "u1"`, `email_verified: false`.
3. **Identity Spoofing on Create**: User `u1` creates `/cloudWorkflows/wf-1` with `ownerId: "victim-uid"`.
4. **Shadow/Ghost Field Injection**: User `u1` creates `/cloudWorkflows/wf-1` with valid fields plus `"isAdmin": true`.
5. **Path ID Poisoning**: User `u1` creates `/cloudWorkflows/../../bad id with spaces!` (fails `isValidId`).
6. **Client-Forged Timestamp**: User `u1` creates `/cloudWorkflows/wf-1` with client-supplied `createdAt` != `request.time`.
7. **Immutable Owner Hijack on Update**: User `u1` updates `/cloudWorkflows/wf-1` attempting to change `ownerId` or `createdAt`.
8. **Orphaned Version Write (Atomicity Bypass)**: User `u1` creates `/cloudWorkflows/nonexistent/versions/v1` without parent existing in `existsAfter`.
9. **Cross-Tenant Version Creation**: User `u2` creates `/cloudWorkflows/wf-u1/versions/v9` under `u1`'s workflow.
10. **History Tampering (Update Version)**: User `u1` attempts `update` on `/cloudWorkflows/wf-1/versions/v1` to rewrite nodes or label.
11. **Denial-of-Wallet Oversized String/List**: User `u1` creates a `WorkflowVersion` with `label` > 160 chars or `nodes.size() > 200`.
12. **Blanket Unscoped List Query**: User `u2` queries `/cloudWorkflows` or `/cloudWorkflows/wf-u1/versions` without matching `ownerId == request.auth.uid`.
