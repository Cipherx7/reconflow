# SecretFinder (`secretfinder`)

> **Category:** JavaScript · **Risk:** Active · **Execution:** `cli` · **Binary:** `secretfinder`

Scans JavaScript files for exposed keys/tokens and ALWAYS masks findings (first 4 + last 2 + SHA-256 hash) before storage or logging.

**Notes:** Responsible Disclosure Notice: Never abuse discovered credentials. ReconFlow masks all secret matches end-to-end and never persists raw secret strings.

## Metadata & Provenance

- **Official documentation:** [https://github.com/m4ll0k/SecretFinder](https://github.com/m4ll0k/SecretFinder)
- **Install method:** `git-venv` (`https://github.com/m4ll0k/SecretFinder`)
- **Verified on:** `2026-12-09` (version `master`)
- **Input item types:** `url`, `endpoint`
- **Output item type:** `secret`
- **Default rate limit:** 10
- **Base risk:** Active
- **Options that raise risk:** None (risk does not change with options).
- **Install notes:** Installed into /opt/secretfinder with an isolated virtualenv and wrapper at /usr/local/bin/secretfinder. Uses -o cli (not -o secrets.json).

## Options

### Basic

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `extractFromHtml` (Extract JS links from HTML (-e)) | `-e` | `bool` | `false` | If input is an HTML page, automatically extract and inspect referenced JS files. |

### Performance

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `timeoutSec` (Execution timeout (sec)) | — | `int` | `180` | Maximum run duration in seconds. |

## Fixed JSON Output Schema

Masked secret leads with rule name, masked preview (first 4 + last 2 chars), SHA-256 hash, and source JS URL. Raw secrets are NEVER stored.

| Field | Type | Description |
| --- | --- | --- |
| `type` | `"secret"` | Masked secret item type |
| `value` | `string` | Rule name and masked preview (never raw secret) |
| `meta.rule` | `string` | SecretFinder regex rule name |
| `meta.masked` | `string` | First 4 + "..." + last 2 chars |
| `meta.hash` | `string` | SHA-256 hash of raw match for deduplication |
| `meta.fileUrl` | `string?` | Source JavaScript URL |

```json
{
  "type": "secret",
  "value": "google_api: AIza...9Q",
  "source": "secretfinder",
  "firstSeen": "2026-12-09T12:00:00.000Z",
  "meta": {
    "rule": "google_api",
    "masked": "AIza...9Q",
    "hash": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    "fileUrl": "https://app.example.com/bundle.js",
    "responsibleDisclosure": true
  }
}
```
