# Telegram trigger (`trigger_telegram`)

> **Category:** Triggers · **Risk:** None (local / control) · **Execution:** `local`

Starts the workflow when an allowlisted Telegram chat sends a strict command (e.g. /recon example.com) to your BotFather bot.

**Notes:** Requires a user-created BotFather token stored in the encrypted vault and an explicit allowlist of chat IDs. Never sends raw findings or secrets in chat replies.

## Metadata & Provenance

- **Official documentation:** [https://core.telegram.org/bots/api](https://core.telegram.org/bots/api)
- **Install method:** `built-in` (`https://core.telegram.org/bots/api`)
- **Verified on:** `2026-12-10` (version `Bot API 7.x`)
- **Input item types:** _None (source node)_
- **Output item type:** `trigger`
- **Base risk:** None (local / control)
- **Options that raise risk:** None (risk does not change with options).

## API Keys

| Key | Env Variable | Delivery | Required | Description |
| --- | --- | --- | --- | --- |
| Telegram Bot Token (BotFather) | `TELEGRAM_BOT_TOKEN` | `env` | Yes | Encrypted BotFather token used for Telegram trigger polling/webhook and short status replies. |

_API keys are encrypted in your browser vault and injected only via process environment or `0600` temp file — never in argv, logs, or exports._

## Options

### Basic

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `allowedChatIds` (Allowed chat IDs (required)) | — | `string` | `` | Required comma-separated list of numeric Telegram chat IDs permitted to trigger runs. |
| `commandPrefix` (Command prefix) | — | `string` | `/recon` | Strict command format: "<prefix> <domain>". All other messages are ignored. |
| `allowPayloadTargets` (Accept targets from command) | — | `bool` | `true` | Targets supplied in chat commands are strictly checked against workflow scope; empty scope blocks activation. |
| `replyWithStatus` (Reply with short status only) | — | `bool` | `true` | Sends "Run started" and "Done: N items, M new" only — never raw findings or secrets. |
| `enabled` (Bot trigger active) | — | `bool` | `false` | Requires an encrypted Telegram Bot Token in Settings -> API Keys and at least one allowed chat ID. |

### Advanced

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `transportMode` (Delivery mode) | — | `enum` | `long_polling` | Use Long Polling for self-hosted instances without a public HTTPS URL, or Webhook when publicly reachable. |

## Fixed JSON Output Schema

Emits one trigger envelope from an allowlisted Telegram chat ID with scope-checked targets.

| Field | Type | Description |
| --- | --- | --- |
| `source` | `"telegram"` | Trigger source type |
| `receivedAt` | `string` | ISO-8601 UTC message receipt time |
| `sourceIdMasked` | `string` | Masked Telegram chat ID |
| `targetsFromPayload` | `string[]` | Validated targets parsed from strict command format |

```json
{
  "source": "telegram",
  "receivedAt": "2026-12-10T12:00:00.000Z",
  "sourceIdMasked": "12••••89",
  "payload": {
    "command": "/recon"
  },
  "targetsFromPayload": [
    "example.com"
  ]
}
```
