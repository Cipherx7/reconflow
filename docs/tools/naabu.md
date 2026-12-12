# naabu (`naabu`)

> **Category:** Ports · **Risk:** Active · **Execution:** `cli` · **Binary:** `naabu`

Fast, rate-capped TCP port scanner on in-scope hosts/IPs (default 1000 pps, hard cap 5000 pps, top-ports or custom list).

**Notes:** In-scope IPs/hosts only. Rate is hard-capped at 5000 pps (no whole-ASN masscan behavior).

## Metadata & Provenance

- **Official documentation:** [https://docs.projectdiscovery.io/tools/naabu/overview](https://docs.projectdiscovery.io/tools/naabu/overview)
- **Install method:** `go` (`https://github.com/projectdiscovery/naabu`)
- **Verified on:** `2026-12-09` (version `v2.3.x`)
- **Input item types:** `domain`, `host`, `asn`
- **Output item type:** `port`
- **Default rate limit:** 1000 (hard cap: 5000)
- **Base risk:** Active
- **Options that raise risk:** None (risk does not change with options).
- **Install notes:** Requires libpcap-dev when compiling via go install; falls back to official release binary if libpcap headers are absent.

## Options

### Basic

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `portPreset` (Port preset (-top-ports)) | `-top-ports` | `enum` | `100` | Verified naabu flag: -top-ports 100 or -top-ports 1000, or choose custom to supply -p. |
| `customPorts` (Custom ports (-p)) | `-p` | `string` | `80,443,8080,8443` | Used when Port preset is set to "custom". |
| `excludeCdn` (Skip full scan on CDN IPs (-ec)) | `-ec` | `bool` | `true` | Only scan ports 80/443 on CDN/WAF edges to avoid noisy false positives. |

### Performance

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `rate` (Packet rate (-rate pps)) | `-rate` | `int` | `1000` | Packets per second (default 1000, hard maximum 5000 pps). |
| `concurrency` (Concurrency (-c)) | `-c` | `int` | `25` | Concurrent internal workers. |
| `retries` (Retries (-retries)) | `-retries` | `int` | `2` | Number of retries per port probe. |

### Advanced

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `scanType` (Scan type (-s)) | `-s` | `enum` | `c` | c = TCP connect (works unprivileged), s = SYN scan (requires root/libpcap). |

## Fixed JSON Output Schema

Open TCP ports discovered on in-scope hosts/IPs parsed from naabu JSON lines.

| Field | Type | Description |
| --- | --- | --- |
| `type` | `"port"` | Open port item type |
| `value` | `string` | host:port string |
| `meta.host` | `string` | Target hostname |
| `meta.ip` | `string` | Resolved IP address |
| `meta.port` | `number` | Open TCP port number |

```json
{
  "type": "port",
  "value": "api.example.com:8443",
  "source": "naabu",
  "firstSeen": "2026-12-09T12:00:00.000Z",
  "meta": {
    "host": "api.example.com",
    "ip": "93.184.216.34",
    "port": 8443,
    "protocol": "tcp"
  }
}
```
