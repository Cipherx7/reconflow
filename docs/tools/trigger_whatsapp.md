# WhatsApp trigger (Coming soon) (`trigger_whatsapp`)

> **Category:** Triggers · **Risk:** None (local / control) · **Execution:** `local`

Official WhatsApp Business Cloud API trigger (Needs Meta business setup). Uses Meta webhook verification and a required sender allowlist.

**Notes:** Coming soon — Needs Meta business setup (Meta App, Business Phone Number ID, Verify Token, and public HTTPS webhook). Never uses unofficial WhatsApp Web libraries.

## Metadata & Provenance

- **Official documentation:** [https://developers.facebook.com/docs/whatsapp/cloud-api/webhooks](https://developers.facebook.com/docs/whatsapp/cloud-api/webhooks)
- **Install method:** `built-in` (`https://developers.facebook.com/docs/whatsapp/cloud-api/webhooks`)
- **Verified on:** `2026-12-10` (version `Cloud API v21`)
- **Input item types:** _None (source node)_
- **Output item type:** `trigger`
- **Base risk:** None (local / control)
- **Options that raise risk:** None (risk does not change with options).

## API Keys

| Key | Env Variable | Delivery | Required | Description |
| --- | --- | --- | --- | --- |
| WhatsApp Business Cloud API Token (Meta) | `WHATSAPP_CLOUD_TOKEN` | `env` | Yes | Official Meta WhatsApp Business Cloud API permanent access token (Needs Meta business setup). |

_API keys are encrypted in your browser vault and injected only via process environment or `0600` temp file — never in argv, logs, or exports._

## Options

### Basic

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `allowedSenders` (Allowed sender numbers (E.164, required)) | — | `string` | `` | Required comma-separated E.164 sender numbers permitted to trigger workflows. |
| `commandPrefix` (Command prefix) | — | `string` | `/recon` | Strict command format: "<prefix> <domain>". |
| `allowPayloadTargets` (Accept targets from message) | — | `bool` | `true` | Targets from WhatsApp commands are strictly scope-checked; empty scope blocks activation. |
| `replyWithStatus` (Reply with short status only) | — | `bool` | `true` | Sends short status updates only — never raw findings or secrets. |

## Fixed JSON Output Schema

Emits one trigger envelope parsed from an official Meta WhatsApp Business Cloud API webhook message.

| Field | Type | Description |
| --- | --- | --- |
| `source` | `"whatsapp"` | Trigger source type |
| `receivedAt` | `string` | ISO-8601 UTC receipt timestamp |
| `sourceIdMasked` | `string` | Masked sender E.164 number |
| `targetsFromPayload` | `string[]` | Validated targets extracted from strict command format |

```json
{
  "source": "whatsapp",
  "receivedAt": "2026-12-10T12:00:00.000Z",
  "sourceIdMasked": "14••••89",
  "payload": {
    "command": "/recon"
  },
  "targetsFromPayload": [
    "example.com"
  ]
}
```
