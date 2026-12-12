# WAFW00F (`wafw00f`)

> **Category:** Fingerprint · **Risk:** Active · **Execution:** `cli` · **Binary:** `wafw00f`

Identifies Web Application Firewalls (Cloudflare, AWS WAF, Akamai, Imperva, etc.) protecting target web services.

**Notes:** Sends a small set of benign WAF-fingerprinting requests to identify edge defenses.

## Metadata & Provenance

- **Official documentation:** [https://github.com/EnableSecurity/wafw00f](https://github.com/EnableSecurity/wafw00f)
- **Install method:** `uv` (`https://github.com/EnableSecurity/wafw00f`)
- **Verified on:** `2026-12-09` (version `2.2.x`)
- **Input item types:** `host`, `url`
- **Output item type:** `tech`
- **Default rate limit:** 10
- **Base risk:** Active
- **Options that raise risk:** None (risk does not change with options).

## Options

### Basic

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `findAll` (Test all WAF signatures (-a)) | `-a` | `bool` | `false` | Do not stop at the first detected WAF; check all signatures. |

### Performance

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `timeoutSec` (Timeout (-T sec)) | `-T` | `int` | `10` | HTTP request timeout in seconds. |

### Advanced

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `noRedirect` (Do not follow redirects (-r)) | `-r` | `bool` | `false` | Inspect initial response without following 3xx redirects. |

## Fixed JSON Output Schema

WAF detection results per URL parsed from wafw00f JSON output.

| Field | Type | Description |
| --- | --- | --- |
| `type` | `"tech"` | Fingerprint item type |
| `value` | `string` | Target URL and detected WAF vendor |
| `meta.waf` | `string` | Detected WAF name (or "None") |
| `meta.manufacturer` | `string?` | WAF vendor |

```json
{
  "type": "tech",
  "value": "https://www.example.com — WAF: Cloudflare",
  "source": "wafw00f",
  "firstSeen": "2026-12-09T12:00:00.000Z",
  "meta": {
    "url": "https://www.example.com",
    "detected": true,
    "waf": "Cloudflare",
    "manufacturer": "Cloudflare Inc."
  }
}
```
