# Filter (`filter`)

> **Category:** Utilities · **Risk:** None (local / control) · **Execution:** `local`

Filter items by regex on any field, HTTP status code, CDN flag, technology stack, parameter class, or keyword list.

**Notes:** All active predicates are combined with logical AND.

## Metadata & Provenance

- **Official documentation:** [reconflow://docs/filter](reconflow://docs/filter)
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
| `field` (Regex target field) | — | `enum` | `value` | Item field to test against the include/exclude regex. |
| `includeRegex` (Include regex) | — | `string` | `` | Keep items where the target field matches this case-insensitive regex. |
| `excludeRegex` (Exclude regex) | — | `string` | `` | Drop items where the target field matches this regex. |
| `keywords` (Keyword list (any match)) | — | `list` | `` | Comma-separated keywords (e.g. config,admin,ini); keeps items matching any keyword. |
| `statusCodes` (HTTP status codes) | — | `list` | `` | Keep only items with one of these HTTP status codes. |

### Advanced

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `cdnFilter` (CDN status) | — | `enum` | `any` | Filter hosts by whether they sit behind a CDN (e.g. Cloudflare/Akamai). |
| `techContains` (Tech contains) | — | `string` | `` | Keep items whose detected technology list contains any of these substrings. |
| `paramClassEquals` (Parameter class equals) | — | `string` | `` | Keep items classified by gf with matching parameter class(es). |
| `minSeverity` (Minimum finding severity) | — | `enum` | `any` | For findings, drop items below this severity level. |
| `onlyJs` (JavaScript URLs only) | — | `bool` | `false` | Keep only .js / .mjs URLs. |
| `onlyWithParams` (Parameterized URLs only) | — | `bool` | `false` | Keep only URLs that include query parameters. |

## Fixed JSON Output Schema

Subset of incoming items matching all configured filter predicates.

| Field | Type | Description |
| --- | --- | --- |
| `value` | `string` | Matched item value |

```json
{
  "type": "url",
  "value": "https://admin.example.com/config",
  "source": "Filter",
  "firstSeen": "2026-12-09T12:00:00.000Z",
  "meta": {
    "statusCode": 200
  }
}
```
