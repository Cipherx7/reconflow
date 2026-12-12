# Arjun (`arjun`)

> **Category:** Params · **Risk:** Active · **Execution:** `cli` · **Binary:** `arjun`

Discovers hidden HTTP query/body parameters on in-scope endpoints with strict rate and wordlist caps.

**Notes:** Strictly scope-guarded and capped at 25 endpoints per run with bounded wordlist size.

## Metadata & Provenance

- **Official documentation:** [https://github.com/s0md3v/Arjun](https://github.com/s0md3v/Arjun)
- **Install method:** `uv` (`https://github.com/s0md3v/Arjun`)
- **Verified on:** `2026-12-09` (version `2.2.x`)
- **Input item types:** `url`, `endpoint`
- **Output item type:** `param`
- **Default rate limit:** 10 (hard cap: 50)
- **Base risk:** Active
- **Options that raise risk:** None (risk does not change with options).

## Options

### Basic

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `method` (HTTP method (-m)) | `-m` | `enum` | `GET` | HTTP method used for parameter discovery. |
| `wordlistSize` (Built-in wordlist size) | — | `enum` | `small` | Capped to small/medium built-in parameter lists to keep request volume bounded. |

### Performance

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `threads` (Threads (-t)) | `-t` | `int` | `4` | Concurrent Arjun threads (capped at 10). |
| `delaySec` (Delay between requests (-d sec)) | `-d` | `int` | `0` | Optional polite delay between requests. |
| `timeoutSec` (Request timeout (-T sec)) | `-T` | `int` | `15` | Per-request timeout in seconds. |

### Advanced

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `chunkSize` (Params per probe (-c)) | `-c` | `int` | `250` | Number of parameter names batched per HTTP probe. |

## Fixed JSON Output Schema

Discovered hidden HTTP parameters per endpoint parsed from Arjun JSON output.

| Field | Type | Description |
| --- | --- | --- |
| `type` | `"param"` | Parameter item type |
| `value` | `string` | Endpoint with discovered parameter |
| `meta.params` | `string[]` | Discovered parameter names |
| `meta.method` | `string` | HTTP method tested |

```json
{
  "type": "param",
  "value": "https://api.example.com/v1/report?debug=1",
  "source": "arjun",
  "firstSeen": "2026-12-09T12:00:00.000Z",
  "meta": {
    "method": "GET",
    "params": [
      "debug",
      "format"
    ]
  }
}
```
