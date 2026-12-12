# Nmap (Safe Recon) (`nmap`)

> **Category:** Ports · **Risk:** Active · **Execution:** `cli` · **Binary:** `nmap`

Service version and safe-script banner fingerprinting via Nmap XML parser (safe profiles only; zero vuln/exploit/brute/dos scripts).

**Notes:** Requires nmap system package (apt install nmap, root/sudo). Never runs vuln, exploit, brute, dos, or intrusive NSE scripts.

## Metadata & Provenance

- **Official documentation:** [https://nmap.org/book/man.html](https://nmap.org/book/man.html)
- **Install method:** `apt` (`https://nmap.org/ (system apt/dnf package)`)
- **Verified on:** `2026-12-09` (version `7.94`)
- **Input item types:** `domain`, `host`, `port`, `asn`
- **Output item type:** `port`
- **Default rate limit:** 100
- **Privileges:** Requires `sudo` / `CAP_NET_RAW` on the recon server for SYN/OS detection; falls back to TCP connect if unprivileged.
- **Base risk:** Active
- **Options that raise risk:** None (risk does not change with options).
- **Install notes:** Installed via system package manager (requires sudo/root on recon server).

## Options

### Basic

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `profile` (Safe scan profile) | — | `enum` | `service_version` | Only safe recon profiles are allowed: TCP connect top-100, -sV version detection, or -sV with --script "default and safe". |
| `ports` (Target ports (-p)) | `-p` | `string` | `` | Leave blank to use --top-ports 100 (or specify explicit ports from upstream naabu). |

### Performance

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `timing` (Timing template (-T)) | — | `enum` | `T3` | Nmap timing template (T5 insane is disabled for safety). |
| `hostTimeoutSec` (Host timeout (sec)) | — | `int` | `90` | Maximum scan time per target host. |

## Fixed JSON Output Schema

Open ports, service banners, and product versions parsed from Nmap XML (-oX -) output.

| Field | Type | Description |
| --- | --- | --- |
| `type` | `"port"` | Port/service item type |
| `value` | `string` | host:port summary |
| `meta.service` | `string` | Detected service name |
| `meta.version` | `string?` | Detected software product and version |

```json
{
  "type": "port",
  "value": "93.184.216.34:443",
  "source": "nmap",
  "firstSeen": "2026-12-09T12:00:00.000Z",
  "meta": {
    "host": "93.184.216.34",
    "port": 443,
    "protocol": "tcp",
    "service": "https",
    "product": "nginx",
    "version": "1.24.0"
  }
}
```
