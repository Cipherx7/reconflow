# Responsible & Authorized Use Policy

ReconFlow is designed exclusively for **authorized security reconnaissance** performed under:

1. An active public or private bug bounty program's published scope and rules of engagement, OR
2. Explicit written authorization from the asset owner (e.g., VAPT / penetration test statement of work), OR
3. Assets you own and operate yourself.

## Built-In Technical Guardrails

- **Authorization acknowledgement:** Every workflow requires explicit operator confirmation (recorded with timestamp) before manual or scheduled execution.
- **Out-of-scope enforcement:** Excluded domains, wildcards, and CIDRs are filtered before tool invocation and during output ingestion.
- **Reconnaissance-only allowlist:** `reconflow-agent` runs only allowlisted reconnaissance tools with validated arguments and non-intrusive `nuclei` template defaults. Intrusive/DoS/fuzzing tags are rejected by default.
- **Rate limits & timeouts:** Every tool runs with explicit rate limits, concurrency caps, output caps, and timeouts.
- **Audit trail:** Every command executed is recorded with server ID, timestamp, arguments, and exit status.

You are solely responsible for complying with applicable laws and program rules when operating ReconFlow or `reconflow-agent`.
