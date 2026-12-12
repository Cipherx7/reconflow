# Endpoint & Parameter Mining

> **ID:** `endpoint-parameter-mining` · **Version:** `undefined` · **Category:** Web Surface · **Difficulty:** intermediate · **Risk:** Third-party probe (opt-in) · **Est. Runtime:** undefined

Collect archived URLs via GAU, Waybackurls, Waymore, and ParamSpider, deduplicate with Uro, parse keys with Unfurl, classify with GF, and discover hidden parameters via Arjun.

## Requirements

- **Required tools:** `gau`, `waybackurls`, `waymore`, `paramspider`, `uro`, `unfurl`, `gf`, `arjun`
- **Optional API keys:** _None required_
- **Stages covered:** Endpoint Harvesting → Params & Classification → Attack Surface Map

## Pipeline Nodes

| Node ID | Type | Label |
| --- | --- | --- |
| `ep1` | [`reconNode`](../tools/reconNode.md) |  |
| `ep2` | [`reconNode`](../tools/reconNode.md) |  |
| `ep3` | [`reconNode`](../tools/reconNode.md) |  |
| `ep4` | [`reconNode`](../tools/reconNode.md) |  |
| `ep5` | [`reconNode`](../tools/reconNode.md) |  |
| `ep6` | [`reconNode`](../tools/reconNode.md) |  |
| `ep7` | [`reconNode`](../tools/reconNode.md) |  |
| `ep8` | [`reconNode`](../tools/reconNode.md) |  |
| `ep9` | [`reconNode`](../tools/reconNode.md) |  |
| `ep10` | [`reconNode`](../tools/reconNode.md) |  |

## Connections

- `ep1` → `ep2`
- `ep1` → `ep3`
- `ep1` → `ep4`
- `ep1` → `ep5`
- `ep2` → `ep6`
- `ep3` → `ep6`
- `ep4` → `ep6`
- `ep5` → `ep6`
- `ep6` → `ep7`
- `ep6` → `ep8`
- `ep6` → `ep9`
- `ep7` → `ep10`
- `ep8` → `ep10`
- `ep9` → `ep10`
