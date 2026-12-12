# Schedule trigger (`trigger_schedule`)

> **Category:** Triggers · **Risk:** None (local / control) · **Execution:** `local`

Runs this workflow on a recurring cadence using a time-bounded 30-day schedule grant.

**Notes:** Uses the existing 30-day schedule grant design; re-confirmation is required on expiry.

## Metadata & Provenance

- **Official documentation:** [reconflow://docs/trigger_schedule](reconflow://docs/trigger_schedule)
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
| `cadence` (Cadence) | — | `enum` | `daily` | Preset interval or custom 5-field cron expression. |
| `cron` (Cron expression (UTC)) | — | `string` | `0 2 * * *` | 5-field cron expression used when Cadence is set to custom. |
| `enabled` (Schedule active) | — | `bool` | `false` | Requires workflow authorization acknowledgement before activating. |

### Performance

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `grantDays` (Schedule grant expiry (days)) | — | `int` | `30` | Scheduled runs require re-confirmation after 30 days (existing schedule-grant policy). |

## Fixed JSON Output Schema

Emits one trigger envelope with the scheduled run timestamp and cron cadence.

| Field | Type | Description |
| --- | --- | --- |
| `source` | `"schedule"` | Trigger source type |
| `receivedAt` | `string` | Scheduled UTC execution time |
| `payload.cron` | `string` | 5-field cron expression |

```json
{
  "source": "schedule",
  "receivedAt": "2026-12-10T02:00:00.000Z",
  "payload": {
    "cron": "0 2 * * *"
  },
  "targetsFromPayload": []
}
```
