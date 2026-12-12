# waymore (`waymore`)

> **Category:** Crawl and URLs · **Risk:** Passive · **Execution:** `cli` · **Binary:** `waymore`

Extended passive archive URL harvesting across Wayback Machine, Common Crawl, AlienVault OTX, URLScan, and VirusTotal (URL mode -mode U).

**Notes:** Always runs in -mode U (URL listing only; does not download archived response bodies).

## Metadata & Provenance

- **Official documentation:** [https://github.com/xnl-h4ck3r/waymore](https://github.com/xnl-h4ck3r/waymore)
- **Install method:** `uv` (`https://github.com/xnl-h4ck3r/waymore`)
- **Verified on:** `2026-12-09` (version `5.x`)
- **Input item types:** `domain`, `host`
- **Output item type:** `url`
- **Default rate limit:** 2
- **Base risk:** Passive
- **Options that raise risk:** None (risk does not change with options).

## Options

### Basic

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `noSubs` (Skip subdomains (-n)) | `-n` | `bool` | `false` | Do not include subdomains in archive queries. |

### Performance

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `limitCc` (Common Crawl index limit (-lcc)) | `-lcc` | `int` | `2` | Number of recent Common Crawl indexes to query (0 disables Common Crawl). |
| `processes` (Processes (-p)) | `-p` | `int` | `2` | Concurrent archive query workers. |
| `timeoutSec` (Execution timeout (sec)) | — | `int` | `360` | Maximum run duration in seconds. |

## Fixed JSON Output Schema

Archived URLs collected in non-downloading URL mode (-mode U).

| Field | Type | Description |
| --- | --- | --- |
| `type` | `"url"` | Archived URL item type |
| `value` | `string` | Archived URL |
| `meta.params` | `string[]` | Query parameter names |

```json
{
  "type": "url",
  "value": "https://api.example.com/v2/export?format=csv",
  "source": "waymore",
  "firstSeen": "2026-12-09T12:00:00.000Z",
  "meta": {
    "host": "api.example.com",
    "path": "/v2/export",
    "params": [
      "format"
    ]
  }
}
```
