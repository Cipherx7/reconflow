# JS Archeology

> **ID:** `js-archeology` · **Version:** `undefined` · **Category:** JavaScript · **Difficulty:** intermediate · **Risk:** Third-party probe (opt-in) · **Est. Runtime:** undefined

Harvest JavaScript bundles from live hosts via Katana + JS Finder (subjs), then extract hidden API endpoints with LinkFinder and masked secrets with SecretFinder.

## Requirements

- **Required tools:** `subfinder`, `httpx`, `katana`, `subjs`, `linkfinder`, `secretfinder`
- **Optional API keys:** _None required_
- **Stages covered:** Probing & Fingerprinting → JS Archeology → Attack Surface Map

## Pipeline Nodes

| Node ID | Type | Label |
| --- | --- | --- |
| `js1` | [`reconNode`](../tools/reconNode.md) |  |
| `js2` | [`reconNode`](../tools/reconNode.md) |  |
| `js3` | [`reconNode`](../tools/reconNode.md) |  |
| `js4` | [`reconNode`](../tools/reconNode.md) |  |
| `js5` | [`reconNode`](../tools/reconNode.md) |  |
| `js6` | [`reconNode`](../tools/reconNode.md) |  |
| `js7` | [`reconNode`](../tools/reconNode.md) |  |
| `js8` | [`reconNode`](../tools/reconNode.md) |  |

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
