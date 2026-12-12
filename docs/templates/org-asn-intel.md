# Organisation & ASN Intel

> **ID:** `org-asn-intel` · **Version:** `undefined` · **Category:** Infrastructure · **Difficulty:** advanced · **Risk:** Third-party probe (opt-in) · **Est. Runtime:** undefined

Map infrastructure ownership via Amass Intel (ASN/WHOIS), DNSRecon, theHarvester, DNSX, Naabu (top-100 ports), and Nmap service identification (safe scripts only).

## Requirements

- **Required tools:** `amass`, `dnsrecon`, `theHarvester`, `dnsx`, `naabu`, `nmap`
- **Optional API keys:** _None required_
- **Stages covered:** Asset Discovery → Infrastructure Intel → Attack Surface Map

## Pipeline Nodes

| Node ID | Type | Label |
| --- | --- | --- |
| `oa1` | [`reconNode`](../tools/reconNode.md) |  |
| `oa2` | [`reconNode`](../tools/reconNode.md) |  |
| `oa3` | [`reconNode`](../tools/reconNode.md) |  |
| `oa4` | [`reconNode`](../tools/reconNode.md) |  |
| `oa5` | [`reconNode`](../tools/reconNode.md) |  |
| `oa6` | [`reconNode`](../tools/reconNode.md) |  |
| `oa7` | [`reconNode`](../tools/reconNode.md) |  |
| `oa8` | [`reconNode`](../tools/reconNode.md) |  |

## Connections

- `oa1` → `oa2`
- `oa1` → `oa3`
- `oa1` → `oa4`
- `oa2` → `oa5`
- `oa3` → `oa5`
- `oa4` → `oa5`
- `oa5` → `oa6`
- `oa6` → `oa7`
- `oa7` → `oa8`
