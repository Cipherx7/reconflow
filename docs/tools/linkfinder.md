# LinkFinder (`linkfinder`)

> **Category:** JavaScript · **Risk:** Active · **Execution:** `cli` · **Binary:** `linkfinder`

Extracts hidden API routes, relative endpoints, and internal paths from JavaScript files.

**Notes:** Always runs with -o cli so output streams cleanly to stdout.

## Metadata & Provenance

- **Official documentation:** [https://github.com/GerbenJavado/LinkFinder](https://github.com/GerbenJavado/LinkFinder)
- **Install method:** `git-venv` (`https://github.com/GerbenJavado/LinkFinder`)
- **Verified on:** `2026-12-09` (version `master`)
- **Input item types:** `url`, `endpoint`
- **Output item type:** `endpoint`
- **Default rate limit:** 10
- **Base risk:** Active
- **Options that raise risk:** None (risk does not change with options).
- **Install notes:** Installed into /opt/linkfinder with an isolated virtualenv and wrapper at /usr/local/bin/linkfinder.

## Options

### Basic

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `domainMode` (Analyze entire domain JS (-d)) | `-d` | `bool` | `false` | Crawl all JS files referenced from an input page URL. |

### Performance

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `timeoutSec` (Timeout (-t sec)) | `-t` | `int` | `15` | HTTP fetch timeout per JavaScript file. |

### Advanced

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `regexFilter` (Optional regex filter (-r)) | `-r` | `string` | `` | Only retain extracted endpoints matching this regular expression. |

## Fixed JSON Output Schema

API routes and relative paths extracted from JavaScript bundles.

| Field | Type | Description |
| --- | --- | --- |
| `type` | `"endpoint"` | Endpoint item type |
| `value` | `string` | Discovered endpoint path or URL |
| `meta.sourceJs` | `string?` | Source JavaScript URL |

```json
{
  "type": "endpoint",
  "value": "/api/v2/internal/export",
  "source": "linkfinder",
  "firstSeen": "2026-12-09T12:00:00.000Z",
  "meta": {
    "sourceJs": "https://app.example.com/static/main.js"
  }
}
```
