# Classic Methodology

> **ID:** `classic-methodology` · **Version:** `1.0.0` · **Category:** Methodology · **Difficulty:** intermediate · **Risk:** Active · **Est. Runtime:** 5–12 min

Balanced end-to-end methodology: multi-source subdomains (Subfinder + Amass + DNSRecon) -> Merge -> HTTPX -> GAU -> Noise Filter -> Safe-mode Nuclei -> Attack Surface Map.

## Requirements

- **Required tools:** `subfinder`, `amass`, `dnsrecon`, `httpx`, `gau`, `nuclei`
- **Optional API keys:** _None required_
- **Stages covered:** Asset Discovery → Probing & Fingerprinting → Endpoint Harvesting → Automated Checks → Attack Surface Map

## Pipeline Nodes

| Node ID | Type | Label |
| --- | --- | --- |
| `n1` | [`target`](../tools/target.md) | Target |
| `n2` | [`subfinder`](../tools/subfinder.md) | Subfinder |
| `n3` | [`amass`](../tools/amass.md) | Amass Passive |
| `n4` | [`dnsrecon`](../tools/dnsrecon.md) | DNSRecon |
| `n5` | [`merge`](../tools/merge.md) | Merge & Dedupe |
| `n6` | [`httpx`](../tools/httpx.md) | HTTPX Probe |
| `n7` | [`gau`](../tools/gau.md) | GAU Archive |
| `n8` | [`filter`](../tools/filter.md) | Filter Noise |
| `n9` | [`nuclei`](../tools/nuclei.md) | Nuclei (Safe) |
| `n10` | [`export`](../tools/export.md) | Attack Surface Map |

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
