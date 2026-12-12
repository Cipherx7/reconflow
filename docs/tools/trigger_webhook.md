# Webhook trigger (`trigger_webhook`)

> **Category:** Triggers · **Risk:** None (local / control) · **Execution:** `local`

Starts the workflow from a signed HTTPS POST request with HMAC verification, replay protection, and rate limits.

**Notes:** Uses an unguessable per-workflow webhook URL and server-stored secret with one-click rotation and redacted request logs.

## Metadata & Provenance

- **Official documentation:** [reconflow://docs/trigger_webhook](reconflow://docs/trigger_webhook)
- **Install method:** `none` (`built-in`)
- **Verified on:** `2026-12-10` (version `1.0.0`)
- **Input item types:** _None (source node)_
- **Output item type:** `trigger`
- **Base risk:** None (local / control)
- **Options that raise risk:** None (risk does not change with options).

## Options

### Basic

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `authMode` (Authentication mode) | — | `enum` | `hmac_sha256` | Require X-ReconFlow-Signature (HMAC-SHA256 over timestamp.body) or X-ReconFlow-Secret header. |
| `allowPayloadTargets` (Accept targets from payload) | — | `bool` | `false` | When ON, payload targets are strictly filtered by declared workflow scope. Requires non-empty scope. |
| `enabled` (Webhook active) | — | `bool` | `false` | Enable or pause incoming webhook triggers for this workflow. |

### Performance

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `rateLimitPerMin` (Rate limit (req / min)) | — | `int` | `10` | Maximum accepted requests per minute before returning HTTP 429. |
| `maxBodyKb` (Max body size (KiB)) | — | `int` | `32` | Requests larger than this limit are rejected with HTTP 413. |

### Advanced

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `replayWindowSec` (Replay window (seconds)) | — | `int` | `300` | Reject timestamps older than this window and reject any replayed X-ReconFlow-Nonce. |

## Fixed JSON Output Schema

Emits one verified trigger envelope with scope-checked targets extracted from the JSON body.

| Field | Type | Description |
| --- | --- | --- |
| `source` | `"webhook"` | Trigger source type |
| `receivedAt` | `string` | ISO-8601 UTC receipt timestamp |
| `targetsFromPayload` | `string[]` | Sanitized target candidates (always filtered by workflow scope) |

```json
{
  "source": "webhook",
  "receivedAt": "2026-12-10T12:00:00.000Z",
  "payload": {
    "event": "scope_sync"
  },
  "targetsFromPayload": [
    "example.com"
  ]
}
```
