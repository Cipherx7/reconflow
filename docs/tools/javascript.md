# JavaScript (`javascript`)

> **Category:** Utilities · **Risk:** None (local / control) · **Execution:** `local`

Sandboxed JavaScript transform node with strict JSON envelope validation and zero network/filesystem access.

**Notes:** Imported templates containing JavaScript nodes require explicit code review before running.

## Metadata & Provenance

- **Official documentation:** [reconflow://docs/javascript](reconflow://docs/javascript)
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
| `code` (Transform script) | — | `string` | `// items: ReconItem[] return items;` | Runs in an isolated Node vm sandbox with no network or filesystem access. |

### Performance

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `timeoutMs` (Sandbox timeout (ms)) | — | `int` | `5000` | Maximum execution time in milliseconds. |

## Fixed JSON Output Schema

User-transformed array of valid ReconFlow item envelopes.

| Field | Type | Description |
| --- | --- | --- |
| `type` | `string` | Valid ReconFlow item type |
| `value` | `string` | Transformed value |

```json
{
  "type": "host",
  "value": "api.example.com",
  "source": "JavaScript",
  "firstSeen": "2026-12-09T12:00:00.000Z",
  "meta": {}
}
```
