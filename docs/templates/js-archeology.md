# JS Archeology

> **ID:** `js-archeology` · **Version:** `1.0.0` · **Category:** JavaScript · **Difficulty:** intermediate · **Risk:** Active · **Est. Runtime:** 4–10 min

Harvest JavaScript bundles from live hosts via Katana + JS Finder (subjs), then extract hidden API endpoints with LinkFinder and masked secrets with SecretFinder.

## Requirements

- **Required tools:** `subfinder`, `httpx`, `katana`, `subjs`, `linkfinder`, `secretfinder`
- **Optional API keys:** _None required_
- **Stages covered:** Probing & Fingerprinting → JS Archeology → Attack Surface Map

## Pipeline Nodes

| Node ID | Type | Label |
| --- | --- | --- |
| `js1` | [`target`](../tools/target.md) | Target |
| `js2` | [`subfinder`](../tools/subfinder.md) | Subfinder |
| `js3` | [`httpx`](../tools/httpx.md) | HTTPX Probe |
| `js4` | [`katana`](../tools/katana.md) | Katana JS Crawl |
| `js5` | [`js_finder`](../tools/js_finder.md) | JS Finder (subjs) |
| `js6` | [`linkfinder`](../tools/linkfinder.md) | LinkFinder |
| `js7` | [`secretfinder`](../tools/secretfinder.md) | SecretFinder (Masked) |
| `js8` | [`export`](../tools/export.md) | Export JS Intel |

## Connections

- `js1` → `js2`
- `js2` → `js3`
- `js3` → `js4`
- `js3` → `js5`
- `js5` → `js6`
- `js5` → `js7`
- `js4` → `js8`
- `js6` → `js8`
- `js7` → `js8`
