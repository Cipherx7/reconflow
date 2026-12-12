# subzy (`subzy`)

> **Category:** Takeover and hijack · **Risk:** Active · **Execution:** `cli` · **Binary:** `subzy`

Read-only subdomain takeover fingerprint checker (detects dangling CNAMEs and unclaimed SaaS endpoints; never claims resources).

**Notes:** Check-only. Never registers or claims third-party accounts or domains.

## Metadata & Provenance

- **Official documentation:** [https://github.com/PentestPad/subzy](https://github.com/PentestPad/subzy)
- **Install method:** `go` (`https://github.com/PentestPad/subzy`)
- **Verified on:** `2026-12-09` (version `v1.1.x`)
- **Input item types:** `domain`, `host`
- **Output item type:** `finding`
- **Default rate limit:** 10
- **Base risk:** Active
- **Options that raise risk:** None (risk does not change with options).

## Options

### Basic

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `https` (Check HTTPS (--https)) | `--https` | `bool` | `true` | Test targets over HTTPS in addition to HTTP. |
| `hideFails` (Hide non-vulnerable hosts (--hide_fails)) | `--hide_fails` | `bool` | `true` | Only emit potential takeover candidates. |

### Performance

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `concurrency` (Concurrency (--concurrency)) | `--concurrency` | `int` | `10` | Concurrent takeover checks. |
| `timeoutSec` (Timeout (--timeout sec)) | `--timeout` | `int` | `10` | HTTP timeout per target. |

## Fixed JSON Output Schema

Potential dangling subdomain takeover findings (check-only).

| Field | Type | Description |
| --- | --- | --- |
| `type` | `"finding"` | Finding item type |
| `value` | `string` | Subdomain and matched takeover fingerprint |
| `meta.service` | `string` | Matched SaaS/cloud provider fingerprint |
| `meta.status` | `string` | vulnerable / edge-case |

```json
{
  "type": "finding",
  "value": "[high] Subdomain takeover candidate: blog.example.com (GitHub Pages)",
  "source": "subzy",
  "firstSeen": "2026-12-09T12:00:00.000Z",
  "meta": {
    "host": "blog.example.com",
    "service": "GitHub Pages",
    "status": "vulnerable"
  }
}
```
