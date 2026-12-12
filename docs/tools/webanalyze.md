# webanalyze (`webanalyze`)

> **Category:** Fingerprint · **Risk:** Active · **Execution:** `cli` · **Binary:** `webanalyze`

Go port of Wappalyzer fingerprinting web frameworks, CMS platforms, JS libraries, and server stacks in JSON.

**Notes:** Uses local Wappalyzer technologies.json downloaded during install.

## Metadata & Provenance

- **Official documentation:** [https://github.com/rverton/webanalyze](https://github.com/rverton/webanalyze)
- **Install method:** `go` (`https://github.com/rverton/webanalyze`)
- **Verified on:** `2026-12-09` (version `v0.4.x`)
- **Input item types:** `host`, `url`
- **Output item type:** `tech`
- **Default rate limit:** 10
- **Base risk:** Active
- **Options that raise risk:** None (risk does not change with options).

## Options

### Basic

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `crawlDepth` (Crawl links (-crawl)) | `-crawl` | `int` | `0` | Optional number of linked pages to inspect for extra fingerprints. |
| `redirect` (Follow redirects (-redirect)) | `-redirect` | `bool` | `true` | Follow HTTP redirects when fingerprinting. |

### Performance

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `workers` (Workers (-worker)) | `-worker` | `int` | `4` | Concurrent analysis workers. |

## Fixed JSON Output Schema

Detected technologies and versions per live URL.

| Field | Type | Description |
| --- | --- | --- |
| `type` | `"tech"` | Technology fingerprint item type |
| `value` | `string` | Host and detected technology stack |
| `meta.technologies` | `string[]` | Detected product names and versions |

```json
{
  "type": "tech",
  "value": "https://www.example.com [Nginx, Next.js, React]",
  "source": "webanalyze",
  "firstSeen": "2026-12-09T12:00:00.000Z",
  "meta": {
    "url": "https://www.example.com",
    "technologies": [
      "Nginx",
      "Next.js",
      "React"
    ]
  }
}
```
