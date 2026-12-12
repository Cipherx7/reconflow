# Cloud & Edge Recon

> **ID:** `cloud-edge-recon` · **Version:** `undefined` · **Category:** Cloud · **Difficulty:** advanced · **Risk:** Third-party probe (opt-in) · **Est. Runtime:** undefined

Identify CDN/WAF edges via HTTPX + WAFW00F alongside opt-in read-only cloud storage checks (cloud_enum and S3Scanner, both OFF until confirmed in the inspector).

## Requirements

- **Required tools:** `subfinder`, `httpx`, `wafw00f`, `cloud_enum`, `s3scanner`
- **Optional API keys:** _None required_
- **Stages covered:** Probing & Fingerprinting → Cloud & Edge Intel → Attack Surface Map

## Pipeline Nodes

| Node ID | Type | Label |
| --- | --- | --- |
| `ce1` | [`reconNode`](../tools/reconNode.md) |  |
| `ce2` | [`reconNode`](../tools/reconNode.md) |  |
| `ce3` | [`reconNode`](../tools/reconNode.md) |  |
| `ce4` | [`reconNode`](../tools/reconNode.md) |  |
| `ce5` | [`reconNode`](../tools/reconNode.md) |  |
| `ce6` | [`reconNode`](../tools/reconNode.md) |  |
| `ce7` | [`reconNode`](../tools/reconNode.md) |  |

## Connections

- `ce1` → `ce2`
- `ce2` → `ce3`
- `ce3` → `ce4`
- `ce1` → `ce5`
- `ce1` → `ce6`
- `ce4` → `ce7`
- `ce5` → `ce7`
- `ce6` → `ce7`
