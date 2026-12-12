# gf (Classify Params) (`gf`)

> **Category:** Params · **Risk:** None (local / control) · **Execution:** `cli` · **Binary:** `gf`

Offline regex classifier grouping parameterized URLs by vulnerability class (ssrf, redirect, idor, lfi, etc.) — classification only, never sends payloads.

**Notes:** Classification only (passive/offline). Uses pinned gf-patterns commit installed by agent recipe.

## Metadata & Provenance

- **Official documentation:** [https://github.com/tomnomnom/gf](https://github.com/tomnomnom/gf)
- **Install method:** `go` (`https://github.com/tomnomnom/gf + pinned 1ndianl33t/Gf-Patterns`)
- **Verified on:** `2026-12-09` (version `latest`)
- **Input item types:** `url`, `endpoint`, `param`
- **Output item type:** `param`
- **Base risk:** None (local / control)
- **Options that raise risk:** None (risk does not change with options).

## Options

### Basic

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `pattern` (Classification pattern) | — | `enum` | `interestingparams` | Pattern from pinned gf-patterns set used to classify interesting parameters offline. |

## Fixed JSON Output Schema

Classified parameter leads tagged with the matched gf pattern class.

| Field | Type | Description |
| --- | --- | --- |
| `type` | `"param"` | Classified parameter item type |
| `value` | `string` | Matched URL |
| `meta.paramClass` | `string` | Matched gf pattern name (e.g. ssrf, redirect, idor) |

```json
{
  "type": "param",
  "value": "https://app.example.com/proxy?url=https://example.com",
  "source": "gf",
  "firstSeen": "2026-12-09T12:00:00.000Z",
  "meta": {
    "paramClass": "ssrf",
    "params": [
      "url"
    ]
  }
}
```
