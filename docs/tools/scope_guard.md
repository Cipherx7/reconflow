# Scope Guard (`scope_guard`)

> **Category:** Utilities · **Risk:** None (local / control) · **Execution:** `local`

Explicitly filters items against workflow scope plus optional extra out-of-scope rules.

**Notes:** Scope enforcement also runs automatically before and after every tool node.

## Metadata & Provenance

- **Official documentation:** [reconflow://docs/scope_guard](reconflow://docs/scope_guard)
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
| `extraOutOfScope` (Extra out-of-scope patterns) | — | `list` | `` | Additional comma-separated domains/patterns blocked at this stage. |

### Advanced

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `logDropped` (Log dropped items) | — | `bool` | `true` | Record every dropped out-of-scope item in run logs and audit trail. |

## Fixed JSON Output Schema

Passes only in-scope items and logs dropped out-of-scope items to the audit trail.

| Field | Type | Description |
| --- | --- | --- |
| `value` | `string` | In-scope asset value |
| `meta.scopeChecked` | `boolean` | Confirmed in-scope marker |

```json
{
  "type": "host",
  "value": "api.example.com",
  "source": "Scope Guard",
  "firstSeen": "2026-12-09T12:00:00.000Z",
  "meta": {
    "scopeChecked": true
  }
}
```
