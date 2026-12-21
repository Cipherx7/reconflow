# ReconFlow Licensing Guide (DRAFT — needs legal review)

> **DRAFT: Needs legal review before commercial launch.** This document is a plain-language summary and does not replace the full license texts in [`LICENSE`](LICENSE) or [`ee/LICENSE`](ee/LICENSE).

## At a Glance

| Code location | License | SPDX Identifier | Free to use in production? |
|---|---|---|---|
| Everywhere outside `ee/` (core) | GNU Affero General Public License v3.0 only | `AGPL-3.0-only` | **Yes** — free forever, including self-hosting and commercial internal use. If you modify and offer it as a networked service, you must publish your modified source under AGPL-3.0-only. |
| Inside `ee/` (paid features) | ReconFlow Enterprise License (source-visible) | `LicenseRef-ReconFlow-Enterprise` | **No** — free to read and test locally on a developer machine; production use requires a paid Pro, Team, or Enterprise license. |

## What Is Free Forever
- Visual workflow builder, all recon nodes, all templates, and manual/basic triggers.
- Bring Your Own Server (SSH), `reconflow-agent`, and the optional self-host Kali toolbox container.
- Community zero-knowledge recovery-key workspaces.
- Event recording for the audit log (7-day viewer included in Community so history is preserved if you upgrade).
- Full data view and export (JSON, CSV, Markdown) — **we never hold your data hostage**.

## What You May Do With Core (`AGPL-3.0-only`)
- Run ReconFlow for personal bug bounty hunting, internal security teams, or self-hosted labs.
- Inspect, modify, and fix bugs in core.
- Fork ReconFlow under AGPL-3.0-only (respecting [`TRADEMARK.md`](TRADEMARK.md) for the name and logo).
- **Build without `ee/`**: deleting the `ee/` directory produces a clean, fully functional Community edition.

## What Requires a Commercial License
- Offering a modified hosted ReconFlow SaaS without releasing your source code under AGPL-3.0-only.
- Enabling any proprietary feature inside `ee/` in production (shared team workspaces, roles & RBAC, engagement scope/ROE records, active-node approvals, continuous monitoring diff alerts, client-ready/white-label reports, tamper-evident audit/SIEM streaming, SSO/SCIM, KMS/BYOK, HA/air-gapped Enterprise pack).

## Contributions & Dual Licensing
Core contributions require signing our Contributor License Agreement ([`CLA.md`](CLA.md)) and a DCO `Signed-off-by:` trailer (see [`CONTRIBUTING.md`](CONTRIBUTING.md)). Contributions to `ee/` are accepted only from the maintainer team.

## Third-Party Tools
ReconFlow orchestrates external open-source security tools rather than reimplementing them. See [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md) for every tool's license and redistribution status. Tools with restrictive commercial redistribution terms (such as **Nmap / NPSL**) are **never bundled** in commercial/paid images and are installed on your own server from upstream when you opt in.
