# ReconFlow Plans & Packaging Philosophy (DRAFT — needs legal review)

> **DRAFT: needs legal review.** All prices and exact numeric caps are configured in [`packages/entitlements/plans.config.ts`](packages/entitlements/plans.config.ts) and never hard-coded in UI components.

## Why ReconFlow Is Split This Way

1. **Free for everything one person needs:** An individual bug bounty hunter or researcher gets the full visual builder, all recon nodes, all templates, BYOS (SSH), `reconflow-agent`, the self-host Kali toolbox container, zero-knowledge recovery-key workspaces, and full data export — forever, under AGPL-3.0-only.
2. **Paid when a second person joins:** Teams and consultancies pay for **Pro** (hosted convenience for one researcher with higher caps, PDF reports, and limited continuous monitoring) or **Team** (shared workspaces, Owner/Admin/Member/Viewer roles, engagement scope/ROE records, approval gates before active nodes run, monitoring diffs, Jira/DefectDojo integrations).
3. **Paid when someone asks who ran what against which target (or demands SSO & compliance):** Enterprise adds custom roles, multi-step approvals, full org-wide policies, tamper-evident audit logs with SIEM streaming, SAML/OIDC SSO, SCIM provisioning, KMS/BYOK encryption keys, HA workers, air-gapped install support, and contractual SLAs.

## Plan Matrix

| Capability | Community (AGPL-3.0) | Pro (1 user, hosted) | Team (seat-based) | Enterprise (custom) |
|---|---|---|---|---|
| Workflow builder, all nodes, templates, triggers | Yes | Yes | Yes | Yes |
| Servers: BYOS, agent, Kali toolbox (self-host) | Yes | Yes | Yes | Yes |
| Users & roles | 1 | 1 | Seat-based + RBAC | Seat-based + custom roles |
| Continuous monitoring (diff + alerts) | — | Limited | Yes | Large scale |
| Reports | JSON, CSV, Markdown | + Branded PDF | + Client-ready with logo | + Custom / white-label |
| Engagement workspaces (scope/ROE records) | — | — | Yes | Yes |
| Approval before active nodes run | — | — | Yes | Multi-step |
| Org-wide policies | — | — | Basic | Full |
| Integrations | Webhook out | + GitHub issues | + Jira, DefectDojo | + ServiceNow, custom |
| API access & personal tokens | Read-only | Yes | Yes | Scoped |
| Audit log (always recorded in every edition) | View last 7 days | 30 days | 1 year + export | Custom, tamper-evident, SIEM |
| SSO (SAML/OIDC) & SCIM | — | — | — | Yes |
| External secrets / BYO encryption key | — | — | — | Yes |
| Fleet management | — | — | Basic | Full |
| HA, multiple workers, air-gapped install | — | — | — | Yes |
| Support | Community | Email | Priority email | SLA & onboarding |

## Never Hold Data Hostage
- Lapsed subscriptions or expired self-host licenses enter a **14-day grace period** (with a clear banner).
- After grace, paid features stop, but **every user can still view and export all workflows, runs, and files** — ReconFlow simply runs with Community limits. Nothing is ever deleted because a payment failed or a storage cap was hit.
- Audit events are **recorded in every edition** (even Community) so full history is immediately available after upgrading.
