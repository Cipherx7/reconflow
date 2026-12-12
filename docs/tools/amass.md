# amass (`amass`)

> **Category:** Sources · **Risk:** Passive · **Execution:** `cli` · **Binary:** `amass`

OWASP Amass asset enumeration (Enum mode) and organisation/ASN/CIDR discovery (Intel mode).

**Notes:** Enum passive mode sends zero packets to target infrastructure. Active mode requires authorized scope.

## Metadata & Provenance

- **Official documentation:** [https://github.com/owasp-amass/amass/blob/master/doc/user_guide.md](https://github.com/owasp-amass/amass/blob/master/doc/user_guide.md)
- **Install method:** `go` (`https://github.com/owasp-amass/amass`)
- **Verified on:** `2026-12-09` (version `v4.2.x`)
- **Input item types:** `domain`, `host`, `asn`
- **Output item type:** `host`
- **Default rate limit:** 200 (hard cap: 5000)
- **Base risk:** Passive
- **Options that raise risk:** `mode` → **Active** (Active mode is on); `noBrute` → **Active** (Brute force is on); `noAlts` → **Active** (Alterations are on)

## Options

### Basic

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `subcommand` (Mode (Enum vs Intel)) | — | `enum` | `enum` | Enum discovers subdomains; Intel discovers root domains, ASNs, and CIDR ranges via org/whois. |
| `mode` (Enum mode (passive / active)) | — | `enum` | `passive` | Passive uses OSINT APIs only; active also queries DNS records and TLS certificates. |
| `intelOrg` (Intel organisation name (-org)) | `-org` | `string` | `` | Used in Intel mode to look up ASNs belonging to an organisation name. |
| `intelWhois` (Intel reverse WHOIS (-whois)) | `-whois` | `bool` | `true` | In Intel mode, discover related root domains via reverse WHOIS. |

### Performance

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `timeoutMin` (Timeout (minutes)) | `-timeout` | `int` | `10` | Stop enumeration after this many minutes. |
| `maxDnsQps` (DNS rate limit (qps)) | `-max-dns-queries` | `int` | `200` | Maximum DNS queries per second in active mode. |

### Advanced

| Option | Flag | Type | Default | Description |
| --- | --- | --- | --- | --- |
| `noBrute` (Disable brute force) | — | `bool` | `true` | Keep DNS brute-forcing disabled for fast, low-noise recon. |
| `noAlts` (Disable alterations (-noalts)) | `-noalts` | `bool` | `true` | Skip permutation/alteration generation to stay bounded. |
| `intelAsn` (Intel ASN (-asn)) | `-asn` | `string` | `` | Optional numeric ASN to query in Intel mode. |
| `intelCidr` (Intel CIDR (-cidr)) | `-cidr` | `string` | `` | Optional CIDR range to inspect in Intel mode. |

## Fixed JSON Output Schema

In Enum mode emits subdomains; in Intel mode emits ASN/CIDR/organisation leads.

| Field | Type | Description |
| --- | --- | --- |
| `type` | `"subdomain" \| "asn"` | Entity type depending on Enum vs Intel mode |
| `value` | `string` | Discovered hostname or ASN/CIDR identifier |
| `meta.org` | `string?` | Organization name (Intel mode) |
| `meta.cidrs` | `string[]?` | Associated CIDR blocks (Intel mode) |

```json
{
  "type": "asn",
  "value": "AS15169",
  "source": "amass",
  "firstSeen": "2026-12-09T12:00:00.000Z",
  "meta": {
    "asn": "AS15169",
    "org": "EXAMPLE-CORP",
    "cidrs": [
      "93.184.216.0/24"
    ]
  }
}
```
