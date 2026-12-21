# Passive Subdomain Fusion

> **ID:** `passive-subdomain-fusion` · **Version:** `1.0.0` · **Category:** Discovery · **Difficulty:** beginner · **Risk:** Passive · **Est. Runtime:** 2–5 min

Zero-touch passive discovery combining Subfinder, Amass (passive), Assetfinder, crt.sh, Chaos, and Shodan DNS with source-provenance deduplication.

## Requirements

- **Required tools:** `subfinder`, `amass`, `assetfinder`, `chaos`
- **Optional API keys:** `pdcp_api_key`, `shodan_api_key`
- **Stages covered:** Asset Discovery → Attack Surface Map

## Pipeline Nodes

| Node ID | Type | Label |
| --- | --- | --- |
| `ps1` | [`target`](../tools/target.md) | Target |
| `ps2` | [`subfinder`](../tools/subfinder.md) | Subfinder |
| `ps3` | [`amass`](../tools/amass.md) | Amass Passive |
| `ps4` | [`assetfinder`](../tools/assetfinder.md) | Assetfinder |
| `ps5` | [`crtsh`](../tools/crtsh.md) | crt.sh CT Logs |
| `ps6` | [`chaos`](../tools/chaos.md) | Chaos (PDCP) |
| `ps7` | [`shodan_subdomains`](../tools/shodan_subdomains.md) | Shodan DNS |
| `ps8` | [`merge`](../tools/merge.md) | Merge & Dedupe |
| `ps9` | [`export`](../tools/export.md) | Export Subdomains |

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
