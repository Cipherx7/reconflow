# waybackurls (`waybackurls`)

> **Category:** Crawl and URLs · **Risk:** Passive · **Execution:** `cli` · **Binary:** `waybackurls`

Fetches historical URLs from the Wayback Machine for target domains without contacting the target.

**Notes:** Purely passive.

## Metadata & Provenance

- **Official documentation:** [https://github.com/tomnomnom/waybackurls](https://github.com/tomnomnom/waybackurls)
- **Install method:** `go` (`https://github.com/tomnomnom/waybackurls`)
- **Verified on:** `2026-12-09` (version `v0.1.0`)
- **Input item types:** `domain`, `host`
- **Output item type:** `url`
- **Base risk:** Passive
- **Options that raise risk:** None (risk does not change with options).

## Options

### Basic

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `noSubs` (Exclude subdomains (-no-subs)) | `-no-subs` | `bool` | `false` | Fetch Wayback URLs only for the exact input hostname (skip subdomains). |

### Performance

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `timeoutSec` (Execution timeout (sec)) | — | `int` | `240` | Maximum run duration in seconds. |

## Fixed JSON Output Schema

Historical URLs from Archive.org Wayback Machine.

| Field | Type | Description |
| --- | --- | --- |
| `type` | `"url"` | URL item type |
| `value` | `string` | Archived URL |
| `meta.params` | `string[]` | Extracted query parameters |

```json
{
  "type": "url",
  "value": "https://example.com/old-login?next=/dashboard",
  "source": "waybackurls",
  "firstSeen": "2026-12-09T12:00:00.000Z",
  "meta": {
    "host": "example.com",
    "path": "/old-login",
    "params": [
      "next"
    ]
  }
}
```
