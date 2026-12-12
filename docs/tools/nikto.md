# Nikto (Safe Tuning) (`nikto`)

> **Category:** Checks · **Risk:** Active · **Execution:** `cli` · **Binary:** `nikto`

Web server misconfiguration & info-disclosure checker strictly restricted to safe tuning codes (1, 2, 3, b). Off in default templates.

**Notes:** Off in default templates. Blocks injection/DoS/auth/evasion tuning codes (4,5,6,7,8,9,0,a,c,x) and -evasion.

## Metadata & Provenance

- **Official documentation:** [https://github.com/sullo/nikto/wiki](https://github.com/sullo/nikto/wiki)
- **Install method:** `git-venv` (`https://github.com/sullo/nikto`)
- **Verified on:** `2026-12-09` (version `2.5.x`)
- **Input item types:** `host`, `url`, `port`
- **Output item type:** `finding`
- **Default rate limit:** 10
- **Base risk:** Active
- **Options that raise risk:** None (risk does not change with options).
- **Install notes:** Cloned to /opt/nikto with wrapper /usr/local/bin/nikto invoking /opt/nikto/program/nikto.pl.

## Options

### Basic

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `tuning` (Allowed tuning codes (-Tuning)) | `-Tuning` | `string` | `123b` | Strictly restricted to 1 (interesting files), 2 (misconfig), 3 (info disclosure), b (software ID). Codes 4,5,6,7,8,9,0,a,c,x are blocked. |

### Performance

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `maxTimeSec` (Max scan duration (-maxtime sec)) | `-maxtime` | `int` | `120` | Hard cap on Nikto scan runtime in seconds. |
| `pauseSec` (Pause between tests (-Pause sec)) | `-Pause` | `int` | `0` | Optional polite delay between HTTP checks. |

## Fixed JSON Output Schema

Safe-tuning web server misconfiguration and information-disclosure findings from Nikto JSON output.

| Field | Type | Description |
| --- | --- | --- |
| `type` | `"finding"` | Finding item type |
| `value` | `string` | Nikto check summary |
| `meta.templateId` | `string?` | Nikto check ID |
| `meta.matchedAt` | `string` | Matched URL |

```json
{
  "type": "finding",
  "value": "[low] Missing X-Frame-Options header @ https://app.example.com/",
  "source": "nikto",
  "firstSeen": "2026-12-09T12:00:00.000Z",
  "meta": {
    "templateId": "nikto-001",
    "severity": "low",
    "matchedAt": "https://app.example.com/"
  }
}
```
