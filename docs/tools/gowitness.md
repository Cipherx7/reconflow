# gowitness (`gowitness`)

> **Category:** Screenshots · **Risk:** Active · **Execution:** `cli` · **Binary:** `gowitness`

Headless Chrome visual screenshot triage returning lightweight metadata JSON (file ref, hash, title); thumbnails load on demand.

**Notes:** Requires Chrome/Chromium on the recon server. Handles v3 ("scan file") vs v2 ("file") via version probe. Thumbnails are fetched on demand via allowlisted artifact job.

## Metadata & Provenance

- **Official documentation:** [https://github.com/sensepost/gowitness/wiki](https://github.com/sensepost/gowitness/wiki)
- **Install method:** `go` (`https://github.com/sensepost/gowitness`)
- **Verified on:** `2026-12-09` (version `v3.0.x`)
- **Input item types:** `host`, `url`
- **Output item type:** `screenshot`
- **Default rate limit:** 4
- **Base risk:** Active
- **Options that raise risk:** None (risk does not change with options).

## Options

### Performance

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `threads` (Concurrent tabs (-t)) | `-t` | `int` | `4` | Number of concurrent Chromium browser tabs. |
| `timeoutSec` (Page load timeout (--timeout sec)) | `--timeout` | `int` | `15` | Seconds to wait for page rendering. |

### Advanced

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `fullPage` (Full page capture (--screenshot-fullpage)) | `--screenshot-fullpage` | `bool` | `false` | Capture full scrollable height instead of viewport only. |

## Fixed JSON Output Schema

Screenshot metadata envelopes (URL, HTTP status, title, server-side file reference, and perceptual/image hash). Raw PNG bytes are never embedded in run JSON.

| Field | Type | Description |
| --- | --- | --- |
| `type` | `"screenshot"` | Screenshot item type |
| `value` | `string` | Captured URL |
| `meta.fileRef` | `string` | Allowlisted artifact path on recon server |
| `meta.hash` | `string` | Screenshot hash for visual grouping |
| `meta.title` | `string?` | Rendered page title |

```json
{
  "type": "screenshot",
  "value": "https://portal.example.com/",
  "source": "gowitness",
  "firstSeen": "2026-12-09T12:00:00.000Z",
  "meta": {
    "fileRef": "screenshots/https---portal.example.com.png",
    "hash": "a1b2c3d4",
    "title": "Portal Sign In",
    "statusCode": 200
  }
}
```
