# dnsrecon (`dnsrecon`)

> **Category:** Resolve and probe · **Risk:** Active · **Execution:** `cli` · **Binary:** `dnsrecon`

DNS enumeration supporting standard records (std), zone transfers (axfr), wordlist brute (brt), and in-scope reverse lookup (rvl).

**Notes:** Reverse lookup (rvl) is strictly scope-checked before execution.

## Metadata & Provenance

- **Official documentation:** [https://github.com/darkoperator/dnsrecon](https://github.com/darkoperator/dnsrecon)
- **Install method:** `uv` (`https://github.com/darkoperator/dnsrecon`)
- **Verified on:** `2026-12-09` (version `1.2.x`)
- **Input item types:** `domain`, `host`, `asn`
- **Output item type:** `host`
- **Default rate limit:** 8
- **Base risk:** Active
- **Options that raise risk:** None (risk does not change with options).

## Options

### Basic

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `recordType` (Scan type (-t)) | `-t` | `enum` | `std` | std: SOA/NS/A/AAAA/MX/TXT/SRV; axfr: zone transfer test; brt: wordlist brute-force; rvl: reverse range lookup. |
| `dictionaryPath` (Brute wordlist (-D)) | `-D` | `file-ref` | `` | Wordlist file on the recon server (used when Scan type is "brt"). |
| `reverseRange` (In-scope reverse range (-r)) | `-r` | `string` | `` | IP range or CIDR for reverse PTR lookup (used when Scan type is "rvl"; must be in scope). |

### Performance

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `threads` (Threads (--threads)) | `--threads` | `int` | `8` | Number of concurrent DNS resolver threads. |
| `lifetime` (Query lifetime (sec)) | `--lifetime` | `int` | `5` | Seconds to wait for each DNS response. |

### Advanced

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `filterRecordTypes` (Record types filter) | — | `list` | `A,AAAA,CNAME,MX,NS,TXT,SRV` | Comma-separated DNS record types to retain in parsed output. |

## Fixed JSON Output Schema

Structured DNS records (A, AAAA, CNAME, MX, NS, TXT, SRV, SOA) parsed from JSON output.

| Field | Type | Description |
| --- | --- | --- |
| `type` | `"dns_record"` | Record envelope type |
| `value` | `string` | Record name -> target summary |
| `meta.recordType` | `string` | DNS record type |
| `meta.target` | `string` | Resolved IP or hostname |

```json
{
  "type": "dns_record",
  "value": "api.example.com -> 93.184.216.34",
  "source": "dnsrecon",
  "firstSeen": "2026-12-09T12:00:00.000Z",
  "meta": {
    "recordType": "A",
    "target": "93.184.216.34"
  }
}
```
