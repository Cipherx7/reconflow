# httpx (`httpx`)

> **Category:** Resolve and probe · **Risk:** Active · **Execution:** `cli` · **Binary:** `httpx`

Fast HTTP/HTTPS probing, status codes, title, technology fingerprinting, TLS/JARM, ASN, CDN, and favicon hash extraction.

**Notes:** Acts as the primary domain/host -> live URL adapter for downstream web tools.

## Metadata & Provenance

- **Official documentation:** [https://docs.projectdiscovery.io/tools/httpx/overview](https://docs.projectdiscovery.io/tools/httpx/overview)
- **Install method:** `go` (`https://github.com/projectdiscovery/httpx`)
- **Verified on:** `2026-12-09` (version `v1.6.x`)
- **Input item types:** `domain`, `host`, `url`, `port`
- **Output item type:** `url`
- **Default rate limit:** 150 (hard cap: 1000)
- **Base risk:** Active
- **Options that raise risk:** None (risk does not change with options).

## Options

### Basic

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `statusCode` (Status code (-sc)) | `-sc` | `bool` | `true` | Display response HTTP status code. |
| `title` (Page title (-title)) | `-title` | `bool` | `true` | Extract HTML <title> from responses. |
| `techDetect` (Tech detect (-td)) | `-td` | `bool` | `true` | Fingerprint web frameworks and technologies using Wappalyzer signatures. |
| `contentLength` (Content length (-cl)) | `-cl` | `bool` | `true` | Include response content length, word count, and line count. |
| `webServer` (Web server (-server)) | `-server` | `bool` | `true` | Extract Server response header. |
| `followRedirects` (Follow redirects (-fr)) | `-fr` | `bool` | `true` | Follow HTTP 3xx redirects and capture final URL + chain status codes. |
| `ports` (Custom ports (-p)) | `-p` | `string` | `80,443` | Comma-separated ports or ranges to probe. |

### Performance

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `threads` (Threads (-threads)) | `-threads` | `int` | `40` | Concurrent HTTP worker threads. |
| `rateLimit` (Rate limit (-rl req/s)) | `-rl` | `int` | `150` | Maximum HTTP requests per second. |
| `timeoutSec` (Timeout (-timeout sec)) | `-timeout` | `int` | `10` | Per-request timeout in seconds. |
| `retries` (Retries (-retries)) | `-retries` | `int` | `1` | Number of retries for transient failures. |

### Advanced

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `includeIp` (Resolve IP (-ip)) | `-ip` | `bool` | `true` | Include resolved host IP and A records. |
| `includeCname` (Include CNAME (-cname)) | `-cname` | `bool` | `true` | Include CNAME chain for each host. |
| `includeCdn` (Detect CDN (-cdn)) | `-cdn` | `bool` | `true` | Identify CDN/WAF edge provider. |
| `includeAsn` (Include ASN (-asn)) | `-asn` | `bool` | `false` | Attach ASN number, org name, and CIDR range. |
| `includeJarm` (JARM fingerprint (-jarm)) | `-jarm` | `bool` | `false` | Compute TLS JARM fingerprint (adds ~10 TLS handshakes per host). |
| `includeFavicon` (Favicon hash (-favicon)) | `-favicon` | `bool` | `false` | Fetch and compute mmh3 hash of /favicon.ico. |
| `includeLocation` (Extract Location header (-location)) | `-location` | `bool` | `true` | Record redirect Location header. |
| `pathList` (Custom paths (-path)) | `-path` | `string` | `` | Optional comma-separated paths to probe on each live host. |
| `matchCodes` (Match status codes (-mc)) | `-mc` | `list` | `` | Only output responses matching these status codes. |
| `filterCodes` (Filter status codes (-fc)) | `-fc` | `list` | `` | Exclude responses matching these status codes. |

## Fixed JSON Output Schema

Full HTTP probe metadata including status, title, redirect chain, IP/A/CNAME records, tech stack, webserver, CDN, ASN, JARM, and favicon.

| Field | Type | Description |
| --- | --- | --- |
| `type` | `"host"` | Live HTTP service envelope |
| `value` | `string` | Live URL (e.g. https://app.example.com:443) |
| `meta.statusCode` | `number` | HTTP status code |
| `meta.title` | `string?` | HTML page title |
| `meta.tech` | `string[]` | Detected technologies |
| `meta.hostIp` | `string?` | Resolved IP address |
| `meta.cdnName` | `string?` | Detected CDN provider |

```json
{
  "type": "host",
  "value": "https://www.example.com:443",
  "source": "httpx",
  "firstSeen": "2026-12-09T12:00:00.000Z",
  "meta": {
    "statusCode": 200,
    "title": "Example",
    "tech": [
      "Nginx",
      "HSTS"
    ],
    "hostIp": "93.184.216.34"
  }
}
```
