# S3Scanner (Read-only) (`s3scanner`)

> **Category:** Cloud · **Risk:** Third-party probe (opt-in) · **Execution:** `cli` · **Binary:** `s3scanner`

Read-only check for existence and ACL posture of S3-compatible bucket names (OFF by default; NEVER enumerates/dumps/writes objects).

**Notes:** Strictly read-only existence/ACL check. Never passes -enumerate, never dumps files, never writes to buckets.

## Metadata & Provenance

- **Official documentation:** [https://github.com/sa7mon/S3Scanner](https://github.com/sa7mon/S3Scanner)
- **Install method:** `go` (`https://github.com/sa7mon/S3Scanner`)
- **Verified on:** `2026-12-09` (version `v3.x`)
- **Input item types:** `domain`, `host`
- **Output item type:** `finding`
- **Default rate limit:** 4
- **Safety gate:** Off by default — requires explicit operator confirmation before querying third-party infrastructure.
- **Base risk:** Third-party probe (opt-in)
- **Options that raise risk:** None (risk does not change with options).

## Options

### Basic

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `confirmThirdPartyProbe` (I understand this checks third-party S3 bucket ACLs (read-only)) | — | `bool` | `false` | Must be explicitly enabled before S3Scanner will run. Disabled by default in all templates. |
| `provider` (Storage provider (-provider)) | `-provider` | `enum` | `aws` | Target S3-compatible storage provider. |

### Performance

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `threads` (Threads (-threads)) | `-threads` | `int` | `4` | Concurrent bucket existence check threads. |

## Fixed JSON Output Schema

Read-only bucket existence & ACL status from S3Scanner JSON output (no object listing or downloads).

| Field | Type | Description |
| --- | --- | --- |
| `type` | `"finding"` | Cloud bucket finding type |
| `value` | `string` | Bucket name and ACL status |
| `meta.bucket` | `string` | Bucket identifier |
| `meta.exists` | `boolean` | Whether bucket exists |

```json
{
  "type": "finding",
  "value": "[medium] S3 bucket exists (public-read): example-static",
  "source": "s3scanner",
  "firstSeen": "2026-12-09T12:00:00.000Z",
  "meta": {
    "bucket": "example-static",
    "provider": "aws",
    "exists": true,
    "acl": "public-read"
  }
}
```
