# theHarvester (`theharvester`)

> **Category:** Sources · **Risk:** Passive · **Execution:** `cli` · **Binary:** `theHarvester`

OSINT gathering for subdomains, emails, and hostnames across public search and threat-intel sources.

**Notes:** Passive by default; enabling DNS resolution or virtual host check sends active queries.

## Metadata & Provenance

- **Official documentation:** [https://github.com/laramies/theHarvester](https://github.com/laramies/theHarvester)
- **Install method:** `uv` (`https://github.com/laramies/theHarvester`)
- **Verified on:** `2026-12-09` (version `4.6.x`)
- **Input item types:** `domain`, `host`
- **Output item type:** `host`
- **Base risk:** Passive
- **Options that raise risk:** `dnsLookup` → **Active** (DNS resolution (-n) is on); `dnsBrute` → **Active** (DNS brute-force (-c) is on); `virtualHost` → **Active** (Virtual host check (-v) is on); `takeOver` → **Active** (Takeover check (-t) is on)

## Options

### Basic

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `sources` (Sources (-b)) | `-b` | `list` | `crtsh,dnsdumpster,hackertarget,rapiddns,anubis` | Comma-separated passive OSINT sources to query. |

### Performance

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `limit` (Result limit (-l)) | `-l` | `int` | `200` | Maximum number of results per source. |

### Advanced

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `dnsLookup` (DNS resolution (-n)) | `-n` | `bool` | `false` | Enable active DNS lookup on discovered hosts. |
| `dnsBrute` (DNS brute-force (-c)) | `-c` | `bool` | `false` | Perform DNS brute-force on the target domain (raises risk to Active). |
| `virtualHost` (Virtual host check (-v)) | `-v` | `bool` | `false` | Verify hostnames via DNS resolution and virtual-host search (raises risk to Active). |
| `takeOver` (Takeover check (-t)) | `-t` | `bool` | `false` | Check discovered hosts for subdomain takeover fingerprints (raises risk to Active). |

## Fixed JSON Output Schema

Discovered emails and hostnames attributed to theHarvester OSINT sources.

| Field | Type | Description |
| --- | --- | --- |
| `type` | `"email" \| "subdomain"` | Entity type |
| `value` | `string` | Email address or hostname |
| `meta.sourceEngine` | `string` | OSINT source engine |

```json
{
  "type": "email",
  "value": "security@example.com",
  "source": "theHarvester",
  "firstSeen": "2026-12-09T12:00:00.000Z",
  "meta": {
    "sourceEngine": "crtsh"
  }
}
```
