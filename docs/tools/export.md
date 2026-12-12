# Export / Attack Surface Map (`export`)

> **Category:** Utilities · **Risk:** None (local / control) · **Execution:** `local`

Exports deduplicated results as JSON, CSV, plain text list per item type, or a Markdown Attack Surface Map report.

**Notes:** Never exports raw secrets or workspace API keys.

## Metadata & Provenance

- **Official documentation:** [reconflow://docs/export](reconflow://docs/export)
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
| `format` (Export format) | — | `enum` | `attack_surface_map` | Attack Surface Map produces a ranked, deduplicated recon-only Markdown report. |
| `filename` (Filename (without extension)) | — | `string` | `attack-surface-map` | Base filename used when downloading the report. |

### Advanced

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `itemTypeFilter` (Plain text item type) | — | `enum` | `all` | Optional filter when exporting a plain text list for a single item type. |

## Fixed JSON Output Schema

Generates downloadable artifact in JSON, CSV, TXT, or Markdown Attack Surface Map format (secrets always masked).

| Field | Type | Description |
| --- | --- | --- |
| `format` | `"json"\|"csv"\|"txt"\|"markdown"\|"attack_surface_map"` | Export format |
| `filename` | `string` | Output artifact basename |

```json
{
  "format": "attack_surface_map",
  "filename": "attack-surface-map.md",
  "itemCount": 142
}
```
