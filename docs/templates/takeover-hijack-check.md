# Takeover & Hijack Check

> **ID:** `takeover-hijack-check` · **Version:** `1.0.0` · **Category:** Checks · **Difficulty:** beginner · **Risk:** Active · **Est. Runtime:** 3–6 min

Detect dangling CNAMEs, unclaimed SaaS subdomains, and broken social-media profile links using Subfinder, DNSX, Subzy (check-only), HTTPX, and SocialHunter (check-only).

## Requirements

- **Required tools:** `subfinder`, `dnsx`, `subzy`, `httpx`, `socialhunter`
- **Optional API keys:** _None required_
- **Stages covered:** Asset Discovery → Probing & Fingerprinting → Takeover & Hijack Checks

## Pipeline Nodes

| Node ID | Type | Label |
| --- | --- | --- |
| `tk1` | [`target`](../tools/target.md) | Target |
| `tk2` | [`subfinder`](../tools/subfinder.md) | Subfinder |
| `tk3` | [`dnsx`](../tools/dnsx.md) | DNSX CNAMEs |
| `tk4` | [`subzy`](../tools/subzy.md) | Subzy Check |
| `tk5` | [`httpx`](../tools/httpx.md) | HTTPX Probe |
| `tk6` | [`socialhunter`](../tools/socialhunter.md) | SocialHunter |
| `tk7` | [`export`](../tools/export.md) | Export Takeover Report |

## Connections

- `tk1` → `tk2`
- `tk2` → `tk3`
- `tk3` → `tk4`
- `tk2` → `tk5`
- `tk5` → `tk6`
- `tk4` → `tk7`
- `tk6` → `tk7`
