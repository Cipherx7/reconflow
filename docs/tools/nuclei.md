# nuclei (`nuclei`)

> **Category:** Checks · **Risk:** Active · **Execution:** `cli` · **Binary:** `nuclei`

Template-based security exposure and misconfiguration checks with mandatory Safe Mode guardrails.

**Notes:** ReconFlow enforces non-intrusive recon checks by default. Safe mode cannot be disabled inside templates.

## Metadata & Provenance

- **Official documentation:** [https://docs.projectdiscovery.io/tools/nuclei/overview](https://docs.projectdiscovery.io/tools/nuclei/overview)
- **Install method:** `go` (`https://github.com/projectdiscovery/nuclei`)
- **Verified on:** `2026-12-09` (version `v3.3.x`)
- **Input item types:** `host`, `url`, `endpoint`, `port`
- **Output item type:** `finding`
- **Default rate limit:** 50 (hard cap: 300)
- **Base risk:** Active
- **Options that raise risk:** `safeMode` → **Unsafe warning override** (Safe mode is off — requires explicit confirmation)

## Options

### Basic

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `safeMode` (Safe mode (exclude intrusive tags)) | — | `bool` | `true` | ON by default. Always adds -etags dos, intrusive, fuzz, bruteforce, rce, exploit and blocks intrusive tags. Turning off requires typed confirmation and is forbidden in templates. |
| `severities` (Include severities (-severity)) | `-severity` | `list` | `low,medium,high,critical` | Template severities to run. |
| `tags` (Include tags (-tags)) | `-tags` | `list` | `misconfig,exposure,tech,panel,ssl,takeover` | Templates WITH these tags will be included. Clearly separate from Exclude tags (-etags). |
| `excludeTags` (Exclude tags (-etags)) | `-etags` | `list` | `dos,intrusive,fuzz,bruteforce,rce,exploit` | Templates WITH these tags will be skipped. |
| `templatePath` (Template path (-t)) | `-t` | `file-ref` | `` | Optional relative template folder inside nuclei-templates. |

### Performance

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `rateLimit` (Rate limit (-rl req/s)) | `-rl` | `int` | `50` | Maximum HTTP requests per second (strictly bounded). |
| `concurrency` (Concurrency (-c)) | `-c` | `int` | `15` | Maximum number of templates executed in parallel. |
| `timeoutSec` (Timeout (-timeout sec)) | `-timeout` | `int` | `10` | Per-request timeout in seconds. |

### Advanced

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `excludeSeverity` (Exclude severities (-es)) | `-es` | `list` | `` | Skip templates of these severities. |
| `stats` (Emit stats (-stats)) | `-stats` | `bool` | `false` | Log periodic scan progress statistics to stderr. |
| `safeModeOverridePhrase` (Safe mode confirmation phrase) | — | `string` | `` | Only required if Safe mode is turned off manually. |

## Fixed JSON Output Schema

Structured findings from Nuclei JSONL output with template ID, severity, matched URL, and tags.

| Field | Type | Description |
| --- | --- | --- |
| `type` | `"finding"` | Finding envelope type |
| `value` | `string` | Template ID and matched target summary |
| `meta.templateId` | `string` | Nuclei template identifier |
| `meta.severity` | `"info"\|"low"\|"medium"\|"high"\|"critical"` | Severity level |
| `meta.matchedAt` | `string` | Matched URL or host:port |

```json
{
  "type": "finding",
  "value": "[medium] exposed-panel @ https://admin.example.com/login",
  "source": "nuclei",
  "firstSeen": "2026-12-09T12:00:00.000Z",
  "meta": {
    "templateId": "exposed-panel",
    "severity": "medium",
    "matchedAt": "https://admin.example.com/login",
    "tags": [
      "panel",
      "exposure"
    ]
  }
}
```
