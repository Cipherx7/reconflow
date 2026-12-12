# uro (`uro`)

> **Category:** Params · **Risk:** None (local / control) · **Execution:** `cli` · **Binary:** `uro`

Declutters URL lists by collapsing redundant pagination, blog slugs, and static assets offline without sending HTTP requests.

**Notes:** 100% offline/passive URL normalization.

## Metadata & Provenance

- **Official documentation:** [https://github.com/s0md3v/uro](https://github.com/s0md3v/uro)
- **Install method:** `uv` (`https://github.com/s0md3v/uro`)
- **Verified on:** `2026-12-09` (version `1.x`)
- **Input item types:** `url`, `endpoint`, `param`
- **Output item type:** `url`
- **Base risk:** None (local / control)
- **Options that raise risk:** None (risk does not change with options).

## Options

### Basic

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `filters` (Structural filters (-f)) | `-f` | `list` | `hasparams` | Optional uro filter presets (e.g. hasparams, hasext, noext). |

### Advanced

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `whitelist` (Whitelist extensions (-w)) | `-w` | `list` | `` | Only retain URLs ending with these extensions. |
| `blacklist` (Blacklist extensions (-b)) | `-b` | `list` | `png,jpg,jpeg,gif,svg,css,woff,woff2` | Drop URLs matching these static extensions. |

## Fixed JSON Output Schema

Decluttered, unique URL leads with static noise removed.

| Field | Type | Description |
| --- | --- | --- |
| `type` | `"url"` | URL item type |
| `value` | `string` | Unique decluttered URL |

```json
{
  "type": "url",
  "value": "https://app.example.com/item?id=1",
  "source": "uro",
  "firstSeen": "2026-12-09T12:00:00.000Z",
  "meta": {
    "host": "app.example.com",
    "path": "/item",
    "params": [
      "id"
    ]
  }
}
```
