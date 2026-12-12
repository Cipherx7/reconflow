# subfinder (`subfinder`)

> **Category:** Sources · **Risk:** Passive · **Execution:** `cli` · **Binary:** `subfinder`

Fast passive subdomain enumeration using public certificate and OSINT sources.

**Notes:** Purely passive unless "Active DNS resolve" is turned on.

## Metadata & Provenance

- **Official documentation:** [https://docs.projectdiscovery.io/tools/subfinder/overview](https://docs.projectdiscovery.io/tools/subfinder/overview)
- **Install method:** `go` (`https://github.com/projectdiscovery/subfinder`)
- **Verified on:** `2026-12-09` (version `v2.6.x`)
- **Input item types:** `domain`, `host`
- **Output item type:** `host`
- **Default rate limit:** 50 (hard cap: 500)
- **Base risk:** Passive
- **Options that raise risk:** `activeResolve` → **Active** (Active resolve is on)

## API Keys

| Key | Env Variable | Delivery | Required | Description |
| --- | --- | --- | --- | --- |
| ProjectDiscovery Cloud / Chaos API Key | `PDCP_API_KEY` | `env` | Optional | Optional: unlocks Chaos and PDCP passive subdomain sources. |

_API keys are encrypted in your browser vault and injected only via process environment or `0600` temp file — never in argv, logs, or exports._

## Options

### Basic

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `allSources` (Use all sources (-all)) | `-all` | `bool` | `false` | Query every configured passive source (slower, broader coverage). |
| `recursive` (Recursive only (-recursive)) | `-recursive` | `bool` | `false` | Restrict to sources that support recursive subdomain discovery. |
| `activeResolve` (Active DNS resolve (-active)) | `-active` | `bool` | `false` | Only output subdomains that actively resolve via DNS. |
| `silent` (Silent mode (-silent)) | `-silent` | `bool` | `true` | Suppress banners and emit clean JSON lines. |

### Performance

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `rateLimit` (Rate limit (req/s)) | `-rl` | `int` | `50` | Maximum passive source requests per second. |
| `threads` (Concurrent threads (-t)) | `-t` | `int` | `10` | Number of concurrent goroutines for resolving. |
| `timeoutSec` (Source timeout (sec)) | `-timeout` | `int` | `30` | Per-source request timeout in seconds. |
| `maxTimeMin` (Max wait time (min)) | `-max-time` | `int` | `10` | Maximum minutes to wait for passive enumeration results. |

### Advanced

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `includeSources` (Include sources (-s)) | `-s` | `list` | `` | Comma-separated allowlist of specific passive sources. |
| `excludeSources` (Exclude sources (-es)) | `-es` | `list` | `` | Comma-separated sources to skip. |
| `removeWildcard` (Remove wildcard domains (-nW)) | `-nW` | `bool` | `false` | Filter out wildcard DNS entries (requires active resolution). |
| `useProviderConfig` (Use workspace API keys) | — | `bool` | `true` | Attach encrypted workspace provider keys (Chaos, Shodan, VirusTotal) via temporary 0600 provider-config.yaml. |

## Fixed JSON Output Schema

Deduplicated subdomain envelopes with passive source attribution and optional resolved IP.

| Field | Type | Description |
| --- | --- | --- |
| `type` | `"subdomain"` | Item type |
| `value` | `string` | Lowercase hostname |
| `meta.sources` | `string[]` | Passive sources that discovered the host |
| `meta.ip` | `string?` | Resolved IP when active resolve is enabled |

```json
{
  "type": "subdomain",
  "value": "api.example.com",
  "source": "subfinder",
  "firstSeen": "2026-12-09T12:00:00.000Z",
  "meta": {
    "sources": [
      "crtsh",
      "chaos"
    ]
  }
}
```
