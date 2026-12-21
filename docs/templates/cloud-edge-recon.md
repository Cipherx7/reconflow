# Cloud & Edge Recon

> **ID:** `cloud-edge-recon` · **Version:** `1.0.0` · **Category:** Cloud · **Difficulty:** advanced · **Risk:** Third-party probe (opt-in) · **Est. Runtime:** 4–10 min

Identify CDN/WAF edges via HTTPX + WAFW00F alongside opt-in read-only cloud storage checks (cloud_enum and S3Scanner, both OFF until confirmed in the inspector).

## Requirements

- **Required tools:** `subfinder`, `httpx`, `wafw00f`, `cloud_enum`, `s3scanner`
- **Optional API keys:** _None required_
- **Stages covered:** Probing & Fingerprinting → Cloud & Edge Intel → Attack Surface Map

## Pipeline Nodes

| Node ID | Type | Label |
| --- | --- | --- |
| `ce1` | [`target`](../tools/target.md) | Target |
| `ce2` | [`subfinder`](../tools/subfinder.md) | Subfinder |
| `ce3` | [`httpx`](../tools/httpx.md) | HTTPX CDN/ASN |
| `ce4` | [`wafw00f`](../tools/wafw00f.md) | WAFW00F |
| `ce5` | [`cloud_enum`](../tools/cloud_enum.md) | cloud_enum (Confirm) |
| `ce6` | [`s3scanner`](../tools/s3scanner.md) | S3Scanner (Confirm) |
| `ce7` | [`export`](../tools/export.md) | Export Cloud Map |

## Connections

- `ce1` → `ce2`
- `ce2` → `ce3`
- `ce3` → `ce4`
- `ce1` → `ce5`
- `ce1` → `ce6`
- `ce4` → `ce7`
- `ce5` → `ce7`
- `ce6` → `ce7`
