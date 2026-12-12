# Manual trigger (`trigger_manual`)

> **Category:** Triggers · **Risk:** None (local / control) · **Execution:** `local`

Starts the workflow when you click Run. Default entry point with zero setup.

**Notes:** Starts the workflow on demand when the user clicks Run. Never contacts any target.

## Metadata & Provenance

- **Official documentation:** [reconflow://docs/trigger_manual](reconflow://docs/trigger_manual)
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
| `note` (Run note (optional)) | — | `string` | `` | Optional label recorded in the run trigger metadata. |

## Fixed JSON Output Schema

Emits one trigger envelope recording the manual start timestamp.

| Field | Type | Description |
| --- | --- | --- |
| `source` | `"manual"` | Trigger source type |
| `receivedAt` | `string` | ISO-8601 UTC start timestamp |
| `targetsFromPayload` | `string[]` | Always empty for manual trigger |

```json
{
  "source": "manual",
  "receivedAt": "2026-12-10T12:00:00.000Z",
  "payload": {},
  "targetsFromPayload": []
}
```
