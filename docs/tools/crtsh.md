# crt.sh (CT Logs) (`crtsh`)

> **Category:** Sources · **Risk:** Passive · **Execution:** `builtin-http`

Built-in HTTPS Certificate Transparency log query against crt.sh (no shell or CLI install required).

**Notes:** Runs via ReconFlow built-in HTTPS client — zero external binary or shell required.

## Metadata & Provenance

- **Official documentation:** [https://crt.sh/](https://crt.sh/)
- **Install method:** `built-in` (`https://crt.sh/?output=json`)
- **Verified on:** `2026-12-09` (version `built-in`)
- **Input item types:** `domain`, `host`
- **Output item type:** `host`
- **Default rate limit:** 1
- **Base risk:** Passive
- **Options that raise risk:** None (risk does not change with options).

## Options

### Basic

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `excludeExpired` (Exclude expired certificates) | — | `bool` | `false` | Skip historical expired certificates and return only currently valid certs. |
| `stripWildcards` (Strip wildcard prefix (*.)) | — | `bool` | `true` | Convert *.sub.example.com SAN entries to sub.example.com. |

### Performance

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `timeoutSec` (HTTP timeout (sec)) | — | `int` | `30` | Timeout per crt.sh HTTPS query. |

## Fixed JSON Output Schema

Deduplicated hostnames extracted from X.509 certificate CN and SAN fields in crt.sh.

| Field | Type | Description |
| --- | --- | --- |
| `type` | `"subdomain"` | Subdomain item type |
| `value` | `string` | Normalized lowercase hostname |
| `meta.issuer` | `string?` | Certificate issuer name |

```json
{
  "type": "subdomain",
  "value": "portal.example.com",
  "source": "crtsh",
  "firstSeen": "2026-12-09T12:00:00.000Z",
  "meta": {
    "sources": [
      "crtsh"
    ],
    "issuer": "Let's Encrypt"
  }
}
```
