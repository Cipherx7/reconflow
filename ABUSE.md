# Abuse & Incident Reporting Policy

ReconFlow is a reconnaissance workflow orchestrator built exclusively for **authorized bug bounty hunting, vulnerability assessments, and penetration testing (VAPT)**.

## Important Architectural Note

The public hosted ReconFlow site **does not perform network scans or connect to third-party targets**. Every reconnaissance tool executes exclusively on servers owned and controlled by the individual user via the outbound `reconflow-agent`.

## Reporting Misuse

If you believe an account on a hosted ReconFlow instance is being used to coordinate unauthorized scanning or violate our Responsible Use Policy:

1. Contact `abuse@YOUR-DOMAIN` (replace before publishing).
2. Include relevant timestamps (UTC), target domains/IPs, source IPs (to help identify abuse), and any supporting evidence.

## Operator Enforcement

Hosted operators can immediately revoke compromised or abusive workspaces and drop active relay connections without accessing user secrets.
