# Merge / Dedupe (`merge`)

> **Category:** Utilities · **Risk:** None (local / control) · **Execution:** `local`

Combines multiple branches, normalizes hosts and URLs, collapses duplicates, and records per-source discovery counts.

**Notes:** Ideal fan-in node after parallel subdomain or URL discovery sources.

## Metadata & Provenance

- **Official documentation:** [reconflow://docs/merge](reconflow://docs/merge)
- **Install method:** `none` (`built-in`)
- **Verified on:** `2026-12-09` (version `1.0.0`)
- **Input item types:** `domain`, `host`, `url`, `endpoint`, `param`, `port`, `tech`, `finding`, `secret`, `screenshot`, `asn`
- **Output item type:** `host`
- **Base risk:** None (local / control)
- **Options that raise risk:** None (risk does not change with options).

## Options

### Basic

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `dedupeBy` (Dedupe key) | — | `enum` | `value` | Collapse duplicates by normalized value, item key, or hostname. |
| `normalizeLowercase` (Lowercase hostnames) | — | `bool` | `true` | Convert hostnames and schemes to lowercase before deduplication. |
| `stripTrailingDot` (Strip trailing dot) | — | `bool` | `true` | Remove trailing DNS root dots (e.g. api.example.com. -> api.example.com). |
| `stripWildcardPrefix` (Strip wildcard prefix (*.)) | — | `bool` | `true` | Normalize *.example.com to example.com when deduplicating. |

### Advanced

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `canonicalizeUrls` (URL canonical form) | — | `bool` | `true` | Strip default ports (:80/:443), drop fragments, and sort query parameters. |
| `trackSources` (Track per-source counts) | — | `bool` | `true` | Record which tools discovered each item and per-source counts. |

## Fixed JSON Output Schema

Deduplicated items with normalized values and per-source count breakdown in meta.sourceCounts.

| Field | Type | Description |
| --- | --- | --- |
| `value` | `string` | Normalized unique item value |
| `sources` | `string[]` | All upstream nodes that discovered this item |
| `meta.sourceCounts` | `Record<string, number>` | Per-source hit counts |

```json
{
  "type": "subdomain",
  "value": "api.example.com",
  "source": "subfinder",
  "sources": [
    "subfinder",
    "assetfinder",
    "crtsh"
  ],
  "firstSeen": "2026-12-09T12:00:00.000Z",
  "meta": {
    "sourceCounts": {
      "subfinder": 1,
      "assetfinder": 1,
      "crtsh": 1
    }
  }
}
```
