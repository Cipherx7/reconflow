# Sort / Limit (`sort_limit`)

> **Category:** Utilities · **Risk:** None (local / control) · **Execution:** `local`

Sorts items by value, status code, severity, or source count and caps list size.

**Notes:** Useful to cap targets before heavier active steps like screenshots or port scans.

## Metadata & Provenance

- **Official documentation:** [reconflow://docs/sort_limit](reconflow://docs/sort_limit)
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
| `sortBy` (Sort by) | — | `enum` | `value` | Field used to rank items. |
| `order` (Order) | — | `enum` | `asc` | Ascending or descending sort order. |

### Performance

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `limit` (Max items) | — | `int` | `500` | Maximum items passed downstream. |

## Fixed JSON Output Schema

Ordered and capped list of items.

| Field | Type | Description |
| --- | --- | --- |
| `value` | `string` | Sorted item value |

```json
{
  "type": "host",
  "value": "api.example.com",
  "source": "Sort / Limit",
  "firstSeen": "2026-12-09T12:00:00.000Z",
  "meta": {}
}
```
