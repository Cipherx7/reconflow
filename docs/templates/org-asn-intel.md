# Organisation & ASN Intel

> **ID:** `org-asn-intel` · **Version:** `1.0.0` · **Category:** Infrastructure · **Difficulty:** advanced · **Risk:** Active · **Est. Runtime:** 8–20 min

Map infrastructure ownership via Amass Intel (ASN/WHOIS), DNSRecon, theHarvester, DNSX, Naabu (top-100 ports), and Nmap service identification (safe scripts only).

## Requirements

- **Required tools:** `amass`, `dnsrecon`, `theHarvester`, `dnsx`, `naabu`, `nmap`
- **Optional API keys:** _None required_
- **Stages covered:** Asset Discovery → Infrastructure Intel → Attack Surface Map

## Pipeline Nodes

| Node ID | Type | Label |
| --- | --- | --- |
| `oa1` | [`target`](../tools/target.md) | Target |
| `oa2` | [`amass`](../tools/amass.md) | Amass Intel |
| `oa3` | [`dnsrecon`](../tools/dnsrecon.md) | DNSRecon |
| `oa4` | [`theharvester`](../tools/theharvester.md) | theHarvester |
| `oa5` | [`dnsx`](../tools/dnsx.md) | DNSX Resolve |
| `oa6` | [`naabu`](../tools/naabu.md) | Naabu Ports |
| `oa7` | [`nmap`](../tools/nmap.md) | Nmap Safe Service |
| `oa8` | [`export`](../tools/export.md) | Export Infra Map |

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
