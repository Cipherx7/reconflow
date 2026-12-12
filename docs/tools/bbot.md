# BBOT (`bbot`)

> **Category:** Sources · **Risk:** Passive · **Execution:** `cli` · **Binary:** `bbot`

Black Lantern Security modular OSINT & subdomain discovery engine supporting strictly passive (-rf passive) or active-light presets.

**Notes:** Note: In BBOT v2, -rf is --require-flags (keeps only passive modules) while -ef is --exclude-flags.

## Metadata & Provenance

- **Official documentation:** [https://www.blacklanternsecurity.com/bbot/](https://www.blacklanternsecurity.com/bbot/)
- **Install method:** `uv` (`https://github.com/blacklanternsecurity/bbot`)
- **Verified on:** `2026-12-09` (version `2.x`)
- **Input item types:** `domain`, `host`
- **Output item type:** `host`
- **Base risk:** Passive
- **Options that raise risk:** `requirePassive` → **Active** (Passive-only flag (-rf passive) is off)

## Options

### Basic

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `preset` (Preset (-p)) | `-p` | `enum` | `subdomain-enum` | Recon-only BBOT scan preset. |
| `requirePassive` (Require passive modules only (-rf passive)) | `-rf` | `bool` | `true` | Passes -rf passive (--require-flags passive) so only passive OSINT modules execute. |

### Performance

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `timeoutSec` (Execution timeout (sec)) | — | `int` | `420` | Maximum BBOT scan time in seconds. |

## Fixed JSON Output Schema

Subdomains and DNS intel events parsed from BBOT JSON output.

| Field | Type | Description |
| --- | --- | --- |
| `type` | `"subdomain"` | Discovered subdomain item type |
| `value` | `string` | Discovered hostname |
| `meta.bbotType` | `string` | Original BBOT event type (e.g. DNS_NAME) |

```json
{
  "type": "subdomain",
  "value": "dev.example.com",
  "source": "bbot",
  "firstSeen": "2026-12-09T12:00:00.000Z",
  "meta": {
    "sources": [
      "bbot"
    ],
    "bbotType": "DNS_NAME"
  }
}
```
