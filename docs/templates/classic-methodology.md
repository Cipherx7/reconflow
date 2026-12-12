# Classic Methodology

> **ID:** `classic-methodology` · **Version:** `undefined` · **Category:** Methodology · **Difficulty:** intermediate · **Risk:** Third-party probe (opt-in) · **Est. Runtime:** undefined

Balanced end-to-end methodology: multi-source subdomains (Subfinder + Amass + DNSRecon) -> Merge -> HTTPX -> GAU -> Noise Filter -> Safe-mode Nuclei -> Attack Surface Map.

## Requirements

- **Required tools:** `subfinder`, `amass`, `dnsrecon`, `httpx`, `gau`, `nuclei`
- **Optional API keys:** _None required_
- **Stages covered:** Asset Discovery → Probing & Fingerprinting → Endpoint Harvesting → Automated Checks → Attack Surface Map

## Pipeline Nodes

| Node ID | Type | Label |
| --- | --- | --- |
| `n1` | [`reconNode`](../tools/reconNode.md) |  |
| `n2` | [`reconNode`](../tools/reconNode.md) |  |
| `n3` | [`reconNode`](../tools/reconNode.md) |  |
| `n4` | [`reconNode`](../tools/reconNode.md) |  |
| `n5` | [`reconNode`](../tools/reconNode.md) |  |
| `n6` | [`reconNode`](../tools/reconNode.md) |  |
| `n7` | [`reconNode`](../tools/reconNode.md) |  |
| `n8` | [`reconNode`](../tools/reconNode.md) |  |
| `n9` | [`reconNode`](../tools/reconNode.md) |  |
| `n10` | [`reconNode`](../tools/reconNode.md) |  |

## Connections

- `n1` → `n2`
- `n1` → `n3`
- `n1` → `n4`
- `n2` → `n5`
- `n3` → `n5`
- `n4` → `n5`
- `n5` → `n6`
- `n6` → `n7`
- `n7` → `n8`
- `n6` → `n9`
- `n8` → `n10`
- `n9` → `n10`
