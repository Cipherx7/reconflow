# Takeover & Hijack Check

> **ID:** `takeover-hijack-check` · **Version:** `undefined` · **Category:** Checks · **Difficulty:** beginner · **Risk:** Third-party probe (opt-in) · **Est. Runtime:** undefined

Detect dangling CNAMEs, unclaimed SaaS subdomains, and broken social-media profile links using Subfinder, DNSX, Subzy (check-only), HTTPX, and SocialHunter (check-only).

## Requirements

- **Required tools:** `subfinder`, `dnsx`, `subzy`, `httpx`, `socialhunter`
- **Optional API keys:** _None required_
- **Stages covered:** Asset Discovery → Probing & Fingerprinting → Takeover & Hijack Checks

## Pipeline Nodes

| Node ID | Type | Label |
| --- | --- | --- |
| `tk1` | [`reconNode`](../tools/reconNode.md) |  |
| `tk2` | [`reconNode`](../tools/reconNode.md) |  |
| `tk3` | [`reconNode`](../tools/reconNode.md) |  |
| `tk4` | [`reconNode`](../tools/reconNode.md) |  |
| `tk5` | [`reconNode`](../tools/reconNode.md) |  |
| `tk6` | [`reconNode`](../tools/reconNode.md) |  |
| `tk7` | [`reconNode`](../tools/reconNode.md) |  |

## Connections

- `tk1` → `tk2`
- `tk2` → `tk3`
- `tk3` → `tk4`
- `tk2` → `tk5`
- `tk5` → `tk6`
- `tk4` → `tk7`
- `tk6` → `tk7`
