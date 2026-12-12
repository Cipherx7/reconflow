# Passive Subdomain Fusion

> **ID:** `passive-subdomain-fusion` · **Version:** `undefined` · **Category:** Discovery · **Difficulty:** beginner · **Risk:** Third-party probe (opt-in) · **Est. Runtime:** undefined

Zero-touch passive discovery combining Subfinder, Amass (passive), Assetfinder, crt.sh, Chaos, and Shodan DNS with source-provenance deduplication.

## Requirements

- **Required tools:** `subfinder`, `amass`, `assetfinder`, `chaos`
- **Optional API keys:** `pdcp_api_key`, `shodan_api_key`
- **Stages covered:** Asset Discovery → Attack Surface Map

## Pipeline Nodes

| Node ID | Type | Label |
| --- | --- | --- |
| `ps1` | [`reconNode`](../tools/reconNode.md) |  |
| `ps2` | [`reconNode`](../tools/reconNode.md) |  |
| `ps3` | [`reconNode`](../tools/reconNode.md) |  |
| `ps4` | [`reconNode`](../tools/reconNode.md) |  |
| `ps5` | [`reconNode`](../tools/reconNode.md) |  |
| `ps6` | [`reconNode`](../tools/reconNode.md) |  |
| `ps7` | [`reconNode`](../tools/reconNode.md) |  |
| `ps8` | [`reconNode`](../tools/reconNode.md) |  |
| `ps9` | [`reconNode`](../tools/reconNode.md) |  |

## Connections

- `ps1` → `ps2`
- `ps1` → `ps3`
- `ps1` → `ps4`
- `ps1` → `ps5`
- `ps1` → `ps6`
- `ps1` → `ps7`
- `ps2` → `ps8`
- `ps3` → `ps8`
- `ps4` → `ps8`
- `ps5` → `ps8`
- `ps6` → `ps8`
- `ps7` → `ps8`
- `ps8` → `ps9`
