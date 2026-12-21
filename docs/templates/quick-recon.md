# Quick Recon

> **ID:** `quick-recon` · **Version:** `1.0.0` · **Category:** Starter · **Difficulty:** beginner · **Risk:** Active · **Est. Runtime:** 1–3 min

Fast first-pass asset discovery and live web probing: subfinder + crt.sh merged, probed with httpx, and exported as an Attack Surface Map.

## Requirements

- **Required tools:** `subfinder`, `httpx`
- **Optional API keys:** _None required_
- **Stages covered:** Asset Discovery → Probing & Fingerprinting → Attack Surface Map

## Pipeline Nodes

| Node ID | Type | Label |
| --- | --- | --- |
| `q1` | [`target`](../tools/target.md) | Target |
| `q2` | [`subfinder`](../tools/subfinder.md) | Subfinder |
| `q3` | [`crtsh`](../tools/crtsh.md) | crt.sh CT Logs |
| `q4` | [`merge`](../tools/merge.md) | Merge & Dedupe |
| `q5` | [`httpx`](../tools/httpx.md) | HTTPX Probe |
| `q6` | [`export`](../tools/export.md) | Attack Surface Map |

## Connections

- `q1` → `q2`
- `q1` → `q3`
- `q2` → `q4`
- `q3` → `q4`
- `q4` → `q5`
- `q5` → `q6`
