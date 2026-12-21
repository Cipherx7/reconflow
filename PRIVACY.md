# ReconFlow Privacy Policy (DRAFT — needs legal review)

> **DRAFT: Needs legal review before commercial launch.** Update entity details, contact email, and data-processing addendum references for your jurisdiction (India DPDP Act 2023, GDPR, CCPA as applicable).

## 1. Zero-Knowledge Community Workspaces
Community workspaces do **not** require an email address or account. Your recovery key stays in your browser; server-side storage keeps only a salted Argon2id hash of the verifier and client-encrypted ciphertext envelopes for SSH credentials and provider API keys.

## 2. Account-Based Organization Workspaces (Pro / Team / Enterprise)
When you create a managed organization workspace, we process:
- Account email, hashed password (Argon2id), role membership, and organization name.
- Billing metadata (country, billing address, optional tax ID/GSTIN, invoice history, Razorpay customer/subscription IDs). **Card numbers and CVVs never touch ReconFlow servers.**
- Operational recon data encrypted at rest with a per-organization data encryption key (wrapped by the server master key or Enterprise customer-managed key).

## 3. Optional Self-Host Telemetry (Off by Default)
- ReconFlow collects **zero telemetry by default**.
- Self-host operators may explicitly opt in to an anonymous usage ping under **Settings > About & Privacy**.
- If opted in, the payload contains **only**: ReconFlow version, edition (`community` / `pro` / `team` / `enterprise`), OS/arch, and aggregate integer counts (workflow count, server count, run count).
- It **never** sends targets, domains, IPs, findings, tool output, filenames, hostnames, emails, or credentials.
- Turning the switch off stops future pings immediately.

## 4. Audit & File Explorer Metadata
For security and compliance, audit records store actor ID, action type, timestamp, server ID, redacted command flags, and artifact ID/size — never file contents, raw passwords, or API tokens.

## 5. Data Retention & Export
You control run/file retention under Settings. You may export your workflows, runs, and stored artifacts at any time, including after a subscription lapses or expires.
