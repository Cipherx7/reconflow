# Visual Triage

> **ID:** `visual-triage` · **Version:** `undefined` · **Category:** Screenshots · **Difficulty:** beginner · **Risk:** Third-party probe (opt-in) · **Est. Runtime:** undefined

Discover subdomains, probe live web surfaces with HTTPX, capture lightweight screenshot metadata with Gowitness (thumbnails loaded on demand), and generate a visual triage report.

## Requirements

- **Required tools:** `subfinder`, `httpx`, `gowitness`
- **Optional API keys:** _None required_
- **Stages covered:** Asset Discovery → Probing & Fingerprinting → Visual Triage

## Pipeline Nodes

| Node ID | Type | Label |
| --- | --- | --- |
| `vt1` | [`reconNode`](../tools/reconNode.md) |  |
| `vt2` | [`reconNode`](../tools/reconNode.md) |  |
| `vt3` | [`reconNode`](../tools/reconNode.md) |  |
| `vt4` | [`reconNode`](../tools/reconNode.md) |  |
| `vt5` | [`reconNode`](../tools/reconNode.md) |  |

## Connections

- `vt1` → `vt2`
- `vt2` → `vt3`
- `vt3` → `vt4`
- `vt4` → `vt5`
