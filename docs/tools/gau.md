# gau (`gau`)

> **Category:** Crawl and URLs · **Risk:** Passive · **Execution:** `cli` · **Binary:** `gau`

Fetch known archived URLs from AlienVault OTX, Wayback Machine, Common Crawl, and URLScan.

**Notes:** Purely passive; queries public web archives without contacting the target.

## Metadata & Provenance

- **Official documentation:** [https://github.com/lc/gau](https://github.com/lc/gau)
- **Install method:** `go` (`https://github.com/lc/gau`)
- **Verified on:** `2026-12-09` (version `v2.2.x`)
- **Input item types:** `domain`, `host`
- **Output item type:** `url`
- **Default rate limit:** 5
- **Base risk:** Passive
- **Options that raise risk:** None (risk does not change with options).

## Options

### Basic

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `includeSubs` (Include subdomains (--subs)) | `--subs` | `bool` | `true` | Include archived URLs across all subdomains of the target domain. |
| `providers` (Providers (--providers)) | `--providers` | `list` | `wayback,commoncrawl,otx,urlscan` | Archive providers to query. |
| `blacklist` (Blacklist extensions (--blacklist)) | `--blacklist` | `list` | `png,jpg,jpeg,gif,svg,woff,woff2,ttf,eot,ico,css` | Skip noisy static asset extensions. |

### Performance

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `threads` (Threads (--threads)) | `--threads` | `int` | `5` | Number of concurrent worker threads. |
| `timeoutSec` (Request timeout (sec)) | `--timeout` | `int` | `45` | HTTP timeout per archive provider. |

### Advanced

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `matchStatus` (Match status codes (--mc)) | `--mc` | `list` | `` | Only include archived responses with these HTTP status codes (when supported by gau version). |
| `filterStatus` (Filter status codes (--fc)) | `--fc` | `list` | `` | Exclude archived responses with these HTTP status codes. |
| `matchMime` (Match MIME types (--mt)) | `--mt` | `list` | `` | Only include responses matching these MIME types. |
| `filterMime` (Filter MIME types (--ft)) | `--ft` | `list` | `` | Exclude responses matching these MIME types. |
| `fromDate` (From date (--from YYYYMM)) | `--from` | `string` | `` | Fetch archived URLs starting from YYYYMM. |
| `toDate` (To date (--to YYYYMM)) | `--to` | `string` | `` | Fetch archived URLs up to YYYYMM. |

## Fixed JSON Output Schema

Archived URL envelopes with parsed host, path, query parameters, and file extension.

| Field | Type | Description |
| --- | --- | --- |
| `type` | `"url"` | URL item type |
| `value` | `string` | Full historical URL |
| `meta.params` | `string[]` | Extracted query parameter names |
| `meta.ext` | `string` | File extension (e.g. js, php, json) |

```json
{
  "type": "url",
  "value": "https://app.example.com/api/v1/users?id=42",
  "source": "gau",
  "firstSeen": "2026-12-09T12:00:00.000Z",
  "meta": {
    "host": "app.example.com",
    "path": "/api/v1/users",
    "params": [
      "id"
    ],
    "ext": ""
  }
}
```
