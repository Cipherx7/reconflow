# assetfinder (`assetfinder`)

> **Category:** Sources · **Risk:** Passive · **Execution:** `cli` · **Binary:** `assetfinder`

Passive subdomain and related domain discovery using public sources (crt.sh, CertSpotter, HackerTarget, Wayback).

**Notes:** Purely passive. Reads domains from stdin.

## Metadata & Provenance

- **Official documentation:** [https://github.com/tomnomnom/assetfinder](https://github.com/tomnomnom/assetfinder)
- **Install method:** `go` (`https://github.com/tomnomnom/assetfinder`)
- **Verified on:** `2026-12-09` (version `v0.1.1`)
- **Input item types:** `domain`, `host`
- **Output item type:** `host`
- **Base risk:** Passive
- **Options that raise risk:** None (risk does not change with options).

## Options

### Basic

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `subsOnly` (Subdomains only (--subs-only)) | `--subs-only` | `bool` | `true` | Only emit subdomains of the target domain and suppress unrelated apex domains. |

### Performance

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `timeoutSec` (Execution timeout (sec)) | — | `int` | `180` | Maximum run duration in seconds. |

## Fixed JSON Output Schema

Deduplicated passive hostnames discovered by assetfinder.

| Field | Type | Description |
| --- | --- | --- |
| `type` | `"subdomain"` | Subdomain item type |
| `value` | `string` | Discovered hostname |

```json
{
  "type": "subdomain",
  "value": "cdn.example.com",
  "source": "assetfinder",
  "firstSeen": "2026-12-09T12:00:00.000Z",
  "meta": {
    "sources": [
      "assetfinder"
    ]
  }
}
```
