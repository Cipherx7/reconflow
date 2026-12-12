# ParamSpider (`paramspider`)

> **Category:** Params · **Risk:** Passive · **Execution:** `cli` · **Binary:** `paramspider`

Mines parameterized URLs from Wayback Machine archives without touching target servers.

**Notes:** Purely passive; queries Wayback Machine CDX API.

## Metadata & Provenance

- **Official documentation:** [https://github.com/devanshbatham/ParamSpider](https://github.com/devanshbatham/ParamSpider)
- **Install method:** `uv` (`https://github.com/devanshbatham/ParamSpider`)
- **Verified on:** `2026-12-09` (version `1.x`)
- **Input item types:** `domain`, `host`
- **Output item type:** `param`
- **Base risk:** Passive
- **Options that raise risk:** None (risk does not change with options).

## Options

### Basic

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `placeholder` (Value placeholder (-p)) | `-p` | `string` | `FUZZ` | Static placeholder used to normalize query parameter values (no payloads). |
| `stream` (Stream output (-s)) | `-s` | `bool` | `true` | Stream discovered URLs to stdout. |

### Performance

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `timeoutSec` (Execution timeout (sec)) | — | `int` | `240` | Maximum run duration in seconds. |

## Fixed JSON Output Schema

Parameterized URL leads mined from web archives.

| Field | Type | Description |
| --- | --- | --- |
| `type` | `"param"` | Parameter item type |
| `value` | `string` | Parameterized URL |
| `meta.params` | `string[]` | Discovered query parameter names |

```json
{
  "type": "param",
  "value": "https://app.example.com/search?q=FUZZ&page=FUZZ",
  "source": "paramspider",
  "firstSeen": "2026-12-09T12:00:00.000Z",
  "meta": {
    "host": "app.example.com",
    "path": "/search",
    "params": [
      "q",
      "page"
    ]
  }
}
```
