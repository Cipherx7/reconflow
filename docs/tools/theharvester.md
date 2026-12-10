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
| `virtualHost` (Virtual host check (-v)) | `-v` | `bool` | `false` | Verify hostnames via DNS resolution and virtual-host search. |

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
