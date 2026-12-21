# ReconFlow Acceptable Use Policy (DRAFT — needs legal review)

> **DRAFT: Needs legal review by qualified counsel before commercial launch.**

ReconFlow is built exclusively for **authorized security reconnaissance** — bug bounty programs, vulnerability disclosure programs, internal security assessments, and penetration tests backed by explicit permission.

## 1. Strictly Permitted Uses
You may run ReconFlow only against targets where you have:
- Active authorization under a published bug bounty or vulnerability disclosure program (within its stated scope), **OR**
- Explicit written permission from the asset owner (e.g., signed statement of work / rules of engagement), **OR**
- Legal ownership and control of the target infrastructure.

## 2. Prohibited Uses
You may **not** use ReconFlow, its hosted service, its Kali toolbox container, or `reconflow-agent` to:
- Scan, probe, enumerate, or collect data on systems without explicit authorization.
- Exceed target rate limits, cause denial of service (DoS/DDoS), or disrupt production services.
- Perform credential stuffing, brute-force logins, exploitation, or payload delivery.
- Evade scope controls, scan internal cloud metadata (`169.254.169.254`), or scan private networks you do not own.
- Use ReconFlow for illegal surveillance, harassment, extortion, or violation of applicable law (including India's Information Technology Act, 2000, the CFAA, the UK Computer Misuse Act, and local equivalents).

## 3. Technical Guardrails
ReconFlow enforces mandatory scope checks, non-intrusive default template tags, rate limits, timeouts, and execution audit logs. Deliberately bypassing these guardrails to conduct unauthorized testing violates this policy.

## 4. Enforcement & Suspension
If we receive a credible abuse report affecting the hosted service, we may temporarily pause active runs or suspend offending accounts while investigating. Customer data exports remain available where legally permissible.

## 5. Abuse Reporting
To report suspected unauthorized scanning or abuse originating from ReconFlow hosted infrastructure, email `abuse@reconflow.example` (replace with your live abuse mailbox before launch) with:
- Source IP(s) and UTC timestamps
- Target domain(s) / URL(s)
- Relevant HTTP headers or request logs

We investigate abuse reports promptly and preserve relevant audit metadata as required by law.
