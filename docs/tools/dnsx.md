# dnsx (`dnsx`)

> **Category:** Resolve and probe · **Risk:** Active · **Execution:** `cli` · **Binary:** `dnsx`

Fast multi-purpose DNS resolver extracting A, AAAA, CNAME, MX, TXT, NS, CDN, and ASN metadata in JSON.

**Notes:** Fast bulk DNS resolution stage between passive subdomain sources and httpx/naabu.

## Metadata & Provenance

- **Official documentation:** [https://docs.projectdiscovery.io/tools/dnsx/overview](https://docs.projectdiscovery.io/tools/dnsx/overview)
- **Install method:** `go` (`https://github.com/projectdiscovery/dnsx`)
- **Verified on:** `2026-12-09` (version `v1.2.x`)
- **Input item types:** `domain`, `host`
- **Output item type:** `host`
- **Default rate limit:** 200 (hard cap: 2000)
- **Base risk:** Active
- **Options that raise risk:** None (risk does not change with options).

## Options

### Basic

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `queryA` (A records (-a)) | `-a` | `bool` | `true` | Resolve IPv4 A records. |
| `queryAaaa` (AAAA records (-aaaa)) | `-aaaa` | `bool` | `false` | Resolve IPv6 AAAA records. |
| `queryCname` (CNAME records (-cname)) | `-cname` | `bool` | `true` | Resolve CNAME chains (useful for dangling CNAME / takeover detection). |
| `queryMxTxtNs` (Full recon records (-recon)) | `-recon` | `bool` | `false` | Query all standard DNS record types (A, AAAA, CNAME, NS, TXT, SRV, PTR, MX, SOA, CAA). |
| `includeResp` (Include DNS response (-resp)) | `-resp` | `bool` | `true` | Include resolved record values in output. |

### Performance

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `threads` (Threads (-t)) | `-t` | `int` | `50` | Number of concurrent DNS resolver goroutines. |
| `rateLimit` (Rate limit (-rl qps)) | `-rl` | `int` | `200` | Maximum DNS queries per second. |
| `retry` (Retries (-retry)) | `-retry` | `int` | `2` | Number of DNS retry attempts. |

### Advanced

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `includeCdn` (Detect CDN (-cdn)) | `-cdn` | `bool` | `true` | Identify CDN name for resolved IPs. |
| `includeAsn` (Include ASN (-asn)) | `-asn` | `bool` | `false` | Attach ASN metadata for resolved IPs. |

## Fixed JSON Output Schema

Resolved host envelopes with A/AAAA/CNAME records, status code, CDN, and ASN info.

| Field | Type | Description |
| --- | --- | --- |
| `type` | `"host"` | Resolved host envelope |
| `value` | `string` | Resolved hostname |
| `meta.a` | `string[]?` | Resolved IPv4 addresses |
| `meta.cname` | `string[]?` | CNAME chain |
| `meta.cdn` | `string?` | Detected CDN provider |

```json
{
  "type": "host",
  "value": "api.example.com",
  "source": "dnsx",
  "firstSeen": "2026-12-09T12:00:00.000Z",
  "meta": {
    "a": [
      "93.184.216.34"
    ],
    "cname": [
      "edge.example.net"
    ],
    "cdn": "cloudflare"
  }
}
```
