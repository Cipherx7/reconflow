# katana (`katana`)

> **Category:** Crawl and URLs · **Risk:** Active · **Execution:** `cli` · **Binary:** `katana`

Next-generation web crawler extracting live endpoints, forms, and JavaScript routes (headless OFF by default).

**Notes:** Stays strictly within input host scope. Headless mode is off by default.

## Metadata & Provenance

- **Official documentation:** [https://docs.projectdiscovery.io/tools/katana/overview](https://docs.projectdiscovery.io/tools/katana/overview)
- **Install method:** `go` (`https://github.com/projectdiscovery/katana`)
- **Verified on:** `2026-12-09` (version `v1.1.x`)
- **Input item types:** `host`, `url`
- **Output item type:** `endpoint`
- **Default rate limit:** 50 (hard cap: 300)
- **Base risk:** Active
- **Options that raise risk:** None (risk does not change with options).
- **Install notes:** Requires CGO/build-essential when compiling from source; falls back to official GitHub release binary if unavailable.

## Options

### Basic

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `depth` (Crawl depth (-d)) | `-d` | `int` | `2` | Maximum link depth to follow. |
| `jsCrawl` (Parse JavaScript endpoints (-jc)) | `-jc` | `bool` | `true` | Extract endpoints and paths from JavaScript files. |
| `knownFiles` (Check known files (-kf)) | `-kf` | `enum` | `all` | Parse robots.txt and sitemap.xml for additional endpoints. |
| `extensionFilter` (Exclude extensions (-ef)) | `-ef` | `list` | `png,jpg,jpeg,gif,svg,woff,woff2,ttf,css,ico` | Skip static asset extensions during output. |

### Performance

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `rateLimit` (Rate limit (-rl req/s)) | `-rl` | `int` | `50` | Maximum crawl requests per second. |
| `concurrency` (Concurrency (-c)) | `-c` | `int` | `10` | Concurrent crawler goroutines. |
| `crawlDurationSec` (Max crawl duration (-ct sec)) | `-ct` | `int` | `180` | Stop crawling automatically after this many seconds. |

### Advanced

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `headless` (Headless browser mode (-hl)) | `-hl` | `bool` | `false` | OFF by default. Requires Chromium installed on the recon server. |

## Fixed JSON Output Schema

Crawled endpoints and JavaScript URLs parsed from Katana JSONL output.

| Field | Type | Description |
| --- | --- | --- |
| `type` | `"endpoint"` | Endpoint item type |
| `value` | `string` | Discovered endpoint URL |
| `meta.method` | `string` | HTTP method (GET/POST) |
| `meta.sourceUrl` | `string?` | Referring page or JS file |

```json
{
  "type": "endpoint",
  "value": "https://app.example.com/api/v2/profile",
  "source": "katana",
  "firstSeen": "2026-12-09T12:00:00.000Z",
  "meta": {
    "method": "GET",
    "host": "app.example.com",
    "path": "/api/v2/profile",
    "params": []
  }
}
```
