# Target (`target`)

> **Category:** Input · **Risk:** None (local / control) · **Execution:** `local`

Entry node supplying authorized domains, IPs, CIDRs, or ASNs for the recon workflow.

**Notes:** Works only on configured or trigger-supplied target lists; never touches a target network itself. Trigger targets are strictly filtered by workflow scope.

## Metadata & Provenance

- **Official documentation:** [reconflow://docs/target](reconflow://docs/target)
- **Install method:** `none` (`built-in`)
- **Verified on:** `2026-12-10` (version `1.1.0`)
- **Input item types:** `trigger`
- **Output item type:** `domain`
- **Base risk:** None (local / control)
- **Options that raise risk:** None (risk does not change with options).

## Options

### Basic

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `targetSource` (Source of targets) | — | `enum` | `fixed` | Choose Fixed list, From trigger payload (always scope-checked), or Both. |
| `targets` (Targets (one per line)) | — | `string` | `example.com` | Authorized domains, wildcards, IPs, or CIDRs to feed into the workflow. |

### Advanced

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `deduplicate` (Deduplicate entries) | — | `bool` | `true` | Collapse duplicate target entries before passing downstream. |

## Fixed JSON Output Schema

Validated domain, IP, CIDR, or ASN targets checked against workflow scope.

| Field | Type | Description |
| --- | --- | --- |
| `type` | `"domain"` | Target entity type |
| `value` | `string` | Normalized target domain, IP, or CIDR |

```json
{
  "type": "domain",
  "value": "example.com",
  "source": "Target",
  "firstSeen": "2026-12-09T12:00:00.000Z",
  "meta": {}
}
```
