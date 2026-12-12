# unfurl (`unfurl`)

> **Category:** Params · **Risk:** None (local / control) · **Execution:** `cli` · **Binary:** `unfurl`

Extracts unique domains, paths, query parameter keys, or key-value pairs from URL streams offline.

**Notes:** 100% offline/passive URL parsing utility.

## Metadata & Provenance

- **Official documentation:** [https://github.com/tomnomnom/unfurl](https://github.com/tomnomnom/unfurl)
- **Install method:** `go` (`https://github.com/tomnomnom/unfurl`)
- **Verified on:** `2026-12-09` (version `v0.4.x`)
- **Input item types:** `url`, `endpoint`, `param`
- **Output item type:** `param`
- **Base risk:** None (local / control)
- **Options that raise risk:** None (risk does not change with options).

## Options

### Basic

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `mode` (Extract mode) | — | `enum` | `keys` | Component to pull out of each incoming URL. |
| `unique` (Unique only (-u)) | `-u` | `bool` | `true` | Deduplicate extracted tokens. |

## Fixed JSON Output Schema

Unique extracted URL components (keys, paths, domains, or keypairs).

| Field | Type | Description |
| --- | --- | --- |
| `type` | `"param" \| "domain" \| "endpoint"` | Extracted token type |
| `value` | `string` | Unique extracted component |

```json
{
  "type": "param",
  "value": "redirect_uri",
  "source": "unfurl",
  "firstSeen": "2026-12-09T12:00:00.000Z",
  "meta": {
    "mode": "keys"
  }
}
```
