# chaos (`chaos`)

> **Category:** Sources · **Risk:** Passive · **Execution:** `cli` · **Binary:** `chaos`

Queries ProjectDiscovery Chaos public subdomain dataset via PDCP API key (env-injected, never in argv).

**Notes:** Requires PDCP_API_KEY stored in encrypted Workspace API Keys. Never passes -key on command line.

## Metadata & Provenance

- **Official documentation:** [https://github.com/projectdiscovery/chaos-client](https://github.com/projectdiscovery/chaos-client)
- **Install method:** `go` (`https://github.com/projectdiscovery/chaos-client`)
- **Verified on:** `2026-12-09` (version `v0.5.x`)
- **Input item types:** `domain`, `host`
- **Output item type:** `host`
- **Default rate limit:** 10
- **Base risk:** Passive
- **Options that raise risk:** None (risk does not change with options).

## API Keys

| Key | Env Variable | Delivery | Required | Description |
| --- | --- | --- | --- | --- |
| ProjectDiscovery Cloud / Chaos API Key | `PDCP_API_KEY` | `env` | Yes | Injected solely via PDCP_API_KEY environment variable (never passed via -key argv). |

_API keys are encrypted in your browser vault and injected only via process environment or `0600` temp file — never in argv, logs, or exports._

## Options

### Basic

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `silent` (Silent mode (-silent)) | `-silent` | `bool` | `true` | Suppress banners and emit clean JSON output. |

### Performance

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `timeoutSec` (Execution timeout (sec)) | — | `int` | `120` | Maximum run duration in seconds. |

## Fixed JSON Output Schema

Subdomains returned by ProjectDiscovery Chaos dataset.

| Field | Type | Description |
| --- | --- | --- |
| `type` | `"subdomain"` | Subdomain item type |
| `value` | `string` | Discovered hostname |

```json
{
  "type": "subdomain",
  "value": "auth.example.com",
  "source": "chaos",
  "firstSeen": "2026-12-09T12:00:00.000Z",
  "meta": {
    "sources": [
      "chaos"
    ]
  }
}
```
