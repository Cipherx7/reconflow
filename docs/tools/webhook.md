# Webhook Notify (`webhook`)

> **Category:** Utilities · **Risk:** None (local / control) · **Execution:** `local`

Delivers summary alerts of new recon discoveries to Discord, Slack, Telegram, or a custom HTTPS webhook.

**Notes:** Protected by ReconFlow SSRF guard; raw secrets are never transmitted.

## Metadata & Provenance

- **Official documentation:** [reconflow://docs/webhook](reconflow://docs/webhook)
- **Install method:** `none` (`built-in`)
- **Verified on:** `2026-12-09` (version `1.0.0`)
- **Input item types:** `domain`, `host`, `url`, `endpoint`, `param`, `port`, `tech`, `finding`, `secret`, `screenshot`, `asn`
- **Output item type:** _Sink / export node_
- **Base risk:** None (local / control)
- **Options that raise risk:** None (risk does not change with options).

## Options

### Basic

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `channel` (Channel) | — | `enum` | `slack` | Destination messaging provider format. |
| `endpointUrl` (HTTPS Webhook URL) | — | `string` | `` | Leave blank for dry-run preview. Private/loopback IPs are blocked by SSRF guard. |

### Advanced

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `onlyNewFindings` (Notify only on new items (diff)) | — | `bool` | `true` | Suppress alerts for assets already seen in previous runs. |

## Fixed JSON Output Schema

Dispatches redacted summary notifications to an HTTPS webhook.

| Field | Type | Description |
| --- | --- | --- |
| `channel` | `string` | Target notification channel |

```json
{
  "channel": "slack",
  "delivered": 12
}
```
