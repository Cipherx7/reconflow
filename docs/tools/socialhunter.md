# socialhunter (`socialhunter`)

> **Category:** Takeover and hijack · **Risk:** Active · **Execution:** `cli` · **Binary:** `socialhunter`

Check-only scanner detecting broken or unclaimed social media profile links embedded on target web pages.

**Notes:** Check-only. Note: upstream utkusen/socialhunter repo is archived; install works via go install.

## Metadata & Provenance

- **Official documentation:** [https://github.com/utkusen/socialhunter](https://github.com/utkusen/socialhunter)
- **Install method:** `go` (`https://github.com/utkusen/socialhunter`)
- **Verified on:** `2026-12-09` (version `latest (archived upstream)`)
- **Input item types:** `host`, `url`
- **Output item type:** `finding`
- **Default rate limit:** 5
- **Base risk:** Active
- **Options that raise risk:** None (risk does not change with options).

## Options

### Performance

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `workers` (Workers (-w)) | `-w` | `int` | `5` | Concurrent page crawl workers. |
| `timeoutSec` (Execution timeout (sec)) | — | `int` | `180` | Maximum run duration in seconds. |

## Fixed JSON Output Schema

Broken social link hijack leads (check-only).

| Field | Type | Description |
| --- | --- | --- |
| `type` | `"finding"` | Finding item type |
| `value` | `string` | Page URL and broken social link |
| `meta.brokenLink` | `string` | Unclaimed social profile URL |

```json
{
  "type": "finding",
  "value": "[low] Broken social link on https://www.example.com -> https://twitter.com/old_handle",
  "source": "socialhunter",
  "firstSeen": "2026-12-09T12:00:00.000Z",
  "meta": {
    "pageUrl": "https://www.example.com",
    "brokenLink": "https://twitter.com/old_handle"
  }
}
```
