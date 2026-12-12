# Quick Recon

> **ID:** `quick-recon` · **Version:** `undefined` · **Category:** Starter · **Difficulty:** beginner · **Risk:** Third-party probe (opt-in) · **Est. Runtime:** undefined

Fast first-pass asset discovery and live web probing: subfinder + crt.sh merged, probed with httpx, and exported as an Attack Surface Map.

## Requirements

- **Required tools:** `subfinder`, `httpx`
- **Optional API keys:** _None required_
- **Stages covered:** Asset Discovery → Probing & Fingerprinting → Attack Surface Map

## Pipeline Nodes

| Node ID | Type | Label |
| --- | --- | --- |
| `q1` | [`reconNode`](../tools/reconNode.md) |  |
| `q2` | [`reconNode`](../tools/reconNode.md) |  |
| `q3` | [`reconNode`](../tools/reconNode.md) |  |
| `q4` | [`reconNode`](../tools/reconNode.md) |  |
| `q5` | [`reconNode`](../tools/reconNode.md) |  |
| `q6` | [`reconNode`](../tools/reconNode.md) |  |

## Connections

- `q1` → `q2`
- `q1` → `q3`
- `q2` → `q4`
- `q3` → `q4`
- `q4` → `q5`
- `q5` → `q6`
