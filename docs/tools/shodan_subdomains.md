# Shodan Subdomains (`shodan_subdomains`)

> **Category:** Sources · **Risk:** Passive · **Execution:** `builtin-http`

Built-in HTTPS query to Shodan DNS Domain API (replaces shosubgo CLI so API key never appears in process argv).

**Notes:** Uses built-in HTTPS instead of shosubgo because shosubgo requires passing the API key in -s argv.

## Metadata & Provenance

- **Official documentation:** [https://developer.shodan.io/api#shodan-dns-domain](https://developer.shodan.io/api#shodan-dns-domain)
- **Install method:** `built-in` (`https://api.shodan.io/dns/domain/{domain}`)
- **Verified on:** `2026-12-09` (version `built-in`)
- **Input item types:** `domain`, `host`
- **Output item type:** `host`
- **Default rate limit:** 1
- **Base risk:** Passive
- **Options that raise risk:** None (risk does not change with options).

## API Keys

| Key | Env Variable | Delivery | Required | Description |
| --- | --- | --- | --- | --- |
| Shodan API Key | `SHODAN_API_KEY` | `env` | Yes | Required for Shodan DNS domain lookups. Never placed in command arguments or logs. |

_API keys are encrypted in your browser vault and injected only via process environment or `0600` temp file — never in argv, logs, or exports._

## Options

### Basic

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `includeHistory` (Include historical records) | — | `bool` | `false` | Request historical DNS records from Shodan. |

### Performance

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `maxPages` (Max API pages) | — | `int` | `2` | Cap pagination to conserve Shodan API query credits. |

## Fixed JSON Output Schema

Passive subdomains and DNS records returned by the Shodan DNS domain API.

| Field | Type | Description |
| --- | --- | --- |
| `type` | `"subdomain"` | Subdomain item type |
| `value` | `string` | Discovered hostname |
| `meta.recordTypes` | `string[]?` | DNS record types observed by Shodan |

```json
{
  "type": "subdomain",
  "value": "vpn.example.com",
  "source": "shodan_subdomains",
  "firstSeen": "2026-12-09T12:00:00.000Z",
  "meta": {
    "sources": [
      "shodan"
    ]
  }
}
```
