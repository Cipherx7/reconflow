# Endpoint & Parameter Mining

> **ID:** `endpoint-parameter-mining` · **Version:** `1.0.0` · **Category:** Web Surface · **Difficulty:** intermediate · **Risk:** Active · **Est. Runtime:** 6–15 min

Collect archived URLs via GAU, Waybackurls, Waymore, and ParamSpider, deduplicate with Uro, parse keys with Unfurl, classify with GF, and discover hidden parameters via Arjun.

## Requirements

- **Required tools:** `gau`, `waybackurls`, `waymore`, `paramspider`, `uro`, `unfurl`, `gf`, `arjun`
- **Optional API keys:** _None required_
- **Stages covered:** Endpoint Harvesting → Params & Classification → Attack Surface Map

## Pipeline Nodes

| Node ID | Type | Label |
| --- | --- | --- |
| `ep1` | [`target`](../tools/target.md) | Target |
| `ep2` | [`gau`](../tools/gau.md) | GAU |
| `ep3` | [`waybackurls`](../tools/waybackurls.md) | Waybackurls |
| `ep4` | [`waymore`](../tools/waymore.md) | Waymore (URLs) |
| `ep5` | [`paramspider`](../tools/paramspider.md) | ParamSpider |
| `ep6` | [`uro`](../tools/uro.md) | Uro Dedupe |
| `ep7` | [`unfurl`](../tools/unfurl.md) | Unfurl Keys |
| `ep8` | [`gf`](../tools/gf.md) | GF Classify |
| `ep9` | [`arjun`](../tools/arjun.md) | Arjun Params |
| `ep10` | [`export`](../tools/export.md) | Export Parameters |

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
