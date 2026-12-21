# Visual Triage

> **ID:** `visual-triage` · **Version:** `1.0.0` · **Category:** Screenshots · **Difficulty:** beginner · **Risk:** Active · **Est. Runtime:** 3–8 min

Discover subdomains, probe live web surfaces with HTTPX, capture lightweight screenshot metadata with Gowitness (thumbnails loaded on demand), and generate a visual triage report.

## Requirements

- **Required tools:** `subfinder`, `httpx`, `gowitness`
- **Optional API keys:** _None required_
- **Stages covered:** Asset Discovery → Probing & Fingerprinting → Visual Triage

## Pipeline Nodes

| Node ID | Type | Label |
| --- | --- | --- |
| `vt1` | [`target`](../tools/target.md) | Target |
| `vt2` | [`subfinder`](../tools/subfinder.md) | Subfinder |
| `vt3` | [`httpx`](../tools/httpx.md) | HTTPX Probe |
| `vt4` | [`gowitness`](../tools/gowitness.md) | Gowitness Capture |
| `vt5` | [`export`](../tools/export.md) | Export Visual Report |

## Connections

- `vt1` → `vt2`
- `vt2` → `vt3`
- `vt3` → `vt4`
- `vt4` → `vt5`
