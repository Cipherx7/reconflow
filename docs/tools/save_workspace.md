# Save Snapshot & Diff (`save_workspace`)

> **Category:** Utilities · **Risk:** None (local / control) · **Execution:** `local`

Saves the run output as a workspace baseline snapshot and computes newly discovered vs removed assets.

**Notes:** Enables continuous recon diffing across scheduled runs.

## Metadata & Provenance

- **Official documentation:** [reconflow://docs/save_workspace](reconflow://docs/save_workspace)
- **Install method:** `none` (`built-in`)
- **Verified on:** `2026-12-09` (version `1.0.0`)
- **Input item types:** `domain`, `host`, `url`, `endpoint`, `param`, `port`, `tech`, `finding`, `secret`, `screenshot`, `asn`
- **Output item type:** `host`
- **Base risk:** None (local / control)
- **Options that raise risk:** None (risk does not change with options).

## Options

### Basic

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `label` (Snapshot label) | — | `string` | `baseline` | Label attached to this saved workspace baseline. |

## Fixed JSON Output Schema

Emits newly discovered items compared against the prior completed run.

| Field | Type | Description |
| --- | --- | --- |
| `value` | `string` | Newly discovered asset value |

```json
{
  "type": "host",
  "value": "new-beta.example.com",
  "source": "Save Snapshot & Diff",
  "firstSeen": "2026-12-09T12:00:00.000Z",
  "meta": {}
}
```
