# cloud_enum (`cloud_enum`)

> **Category:** Cloud · **Risk:** Third-party probe (opt-in) · **Execution:** `cli` · **Binary:** `cloud_enum`

Third-party cloud storage and app endpoint name enumeration across AWS, Azure, and GCP (OFF by default; requires explicit confirmation).

**Notes:** Third-party cloud probe: queries AWS/Azure/GCP public endpoints. Off by default and gated behind explicit confirmation.

## Metadata & Provenance

- **Official documentation:** [https://github.com/initstring/cloud_enum](https://github.com/initstring/cloud_enum)
- **Install method:** `git-venv` (`https://github.com/initstring/cloud_enum`)
- **Verified on:** `2026-12-09` (version `0.7.x`)
- **Input item types:** `domain`, `host`, `asn`
- **Output item type:** `finding`
- **Default rate limit:** 5
- **Safety gate:** Off by default — requires explicit operator confirmation before querying third-party infrastructure.
- **Base risk:** Third-party probe (opt-in)
- **Options that raise risk:** None (risk does not change with options).
- **Install notes:** Installed into /opt/cloud_enum with isolated virtualenv and wrapper /usr/local/bin/cloud_enum.

## Options

### Basic

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `confirmThirdPartyProbe` (I understand this probes third-party cloud endpoints (AWS/Azure/GCP)) | — | `bool` | `false` | Must be explicitly enabled before cloud_enum will run. Disabled by default in all templates. |
| `keywords` (Extra org keywords (-k)) | — | `list` | `` | Optional comma-separated brand keywords (if blank, derives from input domain stem). |
| `checkAws` (Check AWS) | — | `bool` | `true` | Probe AWS S3 and CloudFront names. |
| `checkAzure` (Check Azure) | — | `bool` | `true` | Probe Azure Blob Storage and App Service names. |
| `checkGcp` (Check GCP) | — | `bool` | `true` | Probe Google Cloud Storage bucket names. |

### Performance

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `quickScan` (Quick scan (-qs)) | `-qs` | `bool` | `true` | Disable deep mutations for a fast, low-volume cloud check. |
| `threads` (Threads (-t)) | `-t` | `int` | `5` | Concurrent HTTP check threads. |

## Fixed JSON Output Schema

Public cloud storage / service name leads across AWS, Azure, and GCP.

| Field | Type | Description |
| --- | --- | --- |
| `type` | `"finding"` | Cloud exposure lead item type |
| `value` | `string` | Discovered cloud resource URL |
| `meta.provider` | `string` | aws \| azure \| gcp |
| `meta.access` | `string` | open \| protected |

```json
{
  "type": "finding",
  "value": "[info] Open AWS S3 Bucket: https://example-assets.s3.amazonaws.com/",
  "source": "cloud_enum",
  "firstSeen": "2026-12-09T12:00:00.000Z",
  "meta": {
    "provider": "aws",
    "access": "open",
    "url": "https://example-assets.s3.amazonaws.com/"
  }
}
```
