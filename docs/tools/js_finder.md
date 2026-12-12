# JS File Finder (`js_finder`)

> **Category:** JavaScript · **Risk:** Active · **Execution:** `cli` · **Binary:** `subjs`

Unified JavaScript file discovery node supporting both subjs and getJS engines to collect .js asset URLs from live hosts.

**Notes:** Combines lc/subjs and 003random/getJS into one node. Uses stdin (no broken --url-file flag).

## Metadata & Provenance

- **Official documentation:** [https://github.com/lc/subjs](https://github.com/lc/subjs)
- **Install method:** `go` (`https://github.com/lc/subjs & https://github.com/003random/getJS`)
- **Verified on:** `2026-12-09` (version `latest`)
- **Input item types:** `host`, `url`
- **Output item type:** `url`
- **Default rate limit:** 20
- **Base risk:** Active
- **Options that raise risk:** None (risk does not change with options).

## Options

### Basic

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `engine` (Engine (subjs / getJS)) | — | `enum` | `subjs` | Choose lc/subjs (default) or 003random/getJS (supports -complete and -resolve). |
| `completeRelative` (Complete relative URLs (getJS -complete)) | `-complete` | `bool` | `true` | When using getJS, prepend origin to relative script src paths. |
| `resolveJs` (Verify JS URLs resolve (getJS -resolve)) | `-resolve` | `bool` | `false` | When using getJS, verify extracted JavaScript URLs return HTTP responses. |

### Performance

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `concurrency` (Concurrency (-c / -threads)) | — | `int` | `10` | Concurrent HTTP fetch workers. |
| `timeoutSec` (Request timeout (sec)) | — | `int` | `15` | Per-request timeout in seconds. |

## Fixed JSON Output Schema

Discovered JavaScript (.js / .mjs) asset URLs ready for LinkFinder and SecretFinder.

| Field | Type | Description |
| --- | --- | --- |
| `type` | `"url"` | JavaScript asset URL |
| `value` | `string` | Full URL to JavaScript file |
| `meta.isJs` | `boolean` | Always true for JS bundles |

```json
{
  "type": "url",
  "value": "https://app.example.com/static/js/main.chunk.js",
  "source": "js_finder",
  "firstSeen": "2026-12-09T12:00:00.000Z",
  "meta": {
    "host": "app.example.com",
    "path": "/static/js/main.chunk.js",
    "ext": "js",
    "isJs": true
  }
}
```
