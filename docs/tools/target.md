# Target (`target`)

> **Category:** Input · **Risk:** Passive · **Execution:** `local`

Entry node supplying authorized domains, IPs, CIDRs, or ASNs for the recon workflow.

**Notes:** Every workflow begins with a Target node validated against the workflow scope.

## Metadata & Provenance

- **Official documentation:** [reconflow://docs/target](reconflow://docs/target)
- **Install method:** `none` (`built-in`)
- **Verified on:** `2026-12-09` (version `1.0.0`)
- **Input item types:** _None (source node)_
- **Output item type:** `domain`

## Options

### Basic

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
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
