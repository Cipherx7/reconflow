# ReconFlow Tool & Template Reference

_Auto-generated from `packages/nodes/*.ts` (48 nodes) and `templates/*.json` (10 workflow templates). Do not edit by hand; run `npx tsx scripts/generate-docs.mjs`._

## Workflow Templates

| Template | Category | Difficulty | Risk | Tools |
| --- | --- | --- | --- | --- |
| [Classic Methodology](./templates/classic-methodology.md) | Methodology | intermediate | Third-party probe (opt-in) | `subfinder`, `amass`, `dnsrecon`, `httpx`, `gau`, `nuclei` |
| [Passive Subdomain Fusion](./templates/passive-subdomain-fusion.md) | Discovery | beginner | Third-party probe (opt-in) | `subfinder`, `amass`, `assetfinder`, `chaos` |
| [Quick Recon](./templates/quick-recon.md) | Starter | beginner | Third-party probe (opt-in) | `subfinder`, `httpx` |
| [Full Methodology Flow (9 Stages)](./templates/full-methodology-flow.md) | Comprehensive | advanced | Third-party probe (opt-in) | `subfinder`, `amass`, `assetfinder`, `dnsx`, `httpx`, `webanalyze`, `wafw00f`, `gau`, `katana`, `uro`, `gf`, `arjun`, `subjs`, `linkfinder`, `secretfinder`, `naabu`, `subzy`, `nuclei` |
| [JS Archeology](./templates/js-archeology.md) | JavaScript | intermediate | Third-party probe (opt-in) | `subfinder`, `httpx`, `katana`, `subjs`, `linkfinder`, `secretfinder` |
| [Endpoint & Parameter Mining](./templates/endpoint-parameter-mining.md) | Web Surface | intermediate | Third-party probe (opt-in) | `gau`, `waybackurls`, `waymore`, `paramspider`, `uro`, `unfurl`, `gf`, `arjun` |
| [Takeover & Hijack Check](./templates/takeover-hijack-check.md) | Checks | beginner | Third-party probe (opt-in) | `subfinder`, `dnsx`, `subzy`, `httpx`, `socialhunter` |
| [Cloud & Edge Recon](./templates/cloud-edge-recon.md) | Cloud | advanced | Third-party probe (opt-in) | `subfinder`, `httpx`, `wafw00f`, `cloud_enum`, `s3scanner` |
| [Organisation & ASN Intel](./templates/org-asn-intel.md) | Infrastructure | advanced | Third-party probe (opt-in) | `amass`, `dnsrecon`, `theHarvester`, `dnsx`, `naabu`, `nmap` |
| [Visual Triage](./templates/visual-triage.md) | Screenshots | beginner | Third-party probe (opt-in) | `subfinder`, `httpx`, `gowitness` |

## Recon Node Library by Palette Category

### Triggers (5)

| Node | Risk | Binary / Engine | Inputs → Output | Summary |
| --- | --- | --- | --- | --- |
| [Manual trigger](./tools/trigger_manual.md) | None (local / control) | `local` | `— → trigger` | Starts the workflow when you click Run. Default entry point with zero setup. |
| [Schedule trigger](./tools/trigger_schedule.md) | None (local / control) | `local` | `— → trigger` | Runs this workflow on a recurring cadence using a time-bounded 30-day schedule grant. |
| [Webhook trigger](./tools/trigger_webhook.md) | None (local / control) | `local` | `— → trigger` | Starts the workflow from a signed HTTPS POST request with HMAC verification, replay protection, and rate limits. |
| [Telegram trigger](./tools/trigger_telegram.md) | None (local / control) | `local` | `— → trigger` | Starts the workflow when an allowlisted Telegram chat sends a strict command (e.g. /recon example.com) to your BotFather bot. |
| [WhatsApp trigger (Coming soon)](./tools/trigger_whatsapp.md) | None (local / control) | `local` | `— → trigger` | Official WhatsApp Business Cloud API trigger (Needs Meta business setup). Uses Meta webhook verification and a required sender allowlist. |

### Input (1)

| Node | Risk | Binary / Engine | Inputs → Output | Summary |
| --- | --- | --- | --- | --- |
| [Target](./tools/target.md) | None (local / control) | `local` | `trigger → domain` | Entry node supplying authorized domains, IPs, CIDRs, or ASNs for the recon workflow. |

### Sources (8)

| Node | Risk | Binary / Engine | Inputs → Output | Summary |
| --- | --- | --- | --- | --- |
| [subfinder](./tools/subfinder.md) | Passive | `subfinder` | `domain/host → host` | Fast passive subdomain enumeration using public certificate and OSINT sources. |
| [amass](./tools/amass.md) | Passive | `amass` | `domain/host/asn → host` | OWASP Amass asset enumeration (Enum mode) and organisation/ASN/CIDR discovery (Intel mode). |
| [assetfinder](./tools/assetfinder.md) | Passive | `assetfinder` | `domain/host → host` | Passive subdomain and related domain discovery using public sources (crt.sh, CertSpotter, HackerTarget, Wayback). |
| [crt.sh (CT Logs)](./tools/crtsh.md) | Passive | `builtin-http` | `domain/host → host` | Built-in HTTPS Certificate Transparency log query against crt.sh (no shell or CLI install required). |
| [chaos](./tools/chaos.md) | Passive | `chaos` | `domain/host → host` | Queries ProjectDiscovery Chaos public subdomain dataset via PDCP API key (env-injected, never in argv). |
| [Shodan Subdomains](./tools/shodan_subdomains.md) | Passive | `builtin-http` | `domain/host → host` | Built-in HTTPS query to Shodan DNS Domain API (replaces shosubgo CLI so API key never appears in process argv). |
| [BBOT](./tools/bbot.md) | Passive | `bbot` | `domain/host → host` | Black Lantern Security modular OSINT & subdomain discovery engine supporting strictly passive (-rf passive) or active-light presets. |
| [theHarvester](./tools/theharvester.md) | Passive | `theHarvester` | `domain/host → host` | OSINT gathering for subdomains, emails, and hostnames across public search and threat-intel sources. |

### Resolve and probe (3)

| Node | Risk | Binary / Engine | Inputs → Output | Summary |
| --- | --- | --- | --- | --- |
| [dnsx](./tools/dnsx.md) | Active | `dnsx` | `domain/host → host` | Fast multi-purpose DNS resolver extracting A, AAAA, CNAME, MX, TXT, NS, CDN, and ASN metadata in JSON. |
| [dnsrecon](./tools/dnsrecon.md) | Active | `dnsrecon` | `domain/host/asn → host` | DNS enumeration supporting standard records (std), zone transfers (axfr), wordlist brute (brt), and in-scope reverse lookup (rvl). |
| [httpx](./tools/httpx.md) | Active | `httpx` | `domain/host/url/port → url` | Fast HTTP/HTTPS probing, status codes, title, technology fingerprinting, TLS/JARM, ASN, CDN, and favicon hash extraction. |

### Ports (2)

| Node | Risk | Binary / Engine | Inputs → Output | Summary |
| --- | --- | --- | --- | --- |
| [naabu](./tools/naabu.md) | Active | `naabu` | `domain/host/asn → port` | Fast, rate-capped TCP port scanner on in-scope hosts/IPs (default 1000 pps, hard cap 5000 pps, top-ports or custom list). |
| [Nmap (Safe Recon)](./tools/nmap.md) | Active | `nmap` | `domain/host/port/asn → port` | Service version and safe-script banner fingerprinting via Nmap XML parser (safe profiles only; zero vuln/exploit/brute/dos scripts). |

### Crawl and URLs (4)

| Node | Risk | Binary / Engine | Inputs → Output | Summary |
| --- | --- | --- | --- | --- |
| [gau](./tools/gau.md) | Passive | `gau` | `domain/host → url` | Fetch known archived URLs from AlienVault OTX, Wayback Machine, Common Crawl, and URLScan. |
| [waybackurls](./tools/waybackurls.md) | Passive | `waybackurls` | `domain/host → url` | Fetches historical URLs from the Wayback Machine for target domains without contacting the target. |
| [waymore](./tools/waymore.md) | Passive | `waymore` | `domain/host → url` | Extended passive archive URL harvesting across Wayback Machine, Common Crawl, AlienVault OTX, URLScan, and VirusTotal (URL mode -mode U). |
| [katana](./tools/katana.md) | Active | `katana` | `host/url → endpoint` | Next-generation web crawler extracting live endpoints, forms, and JavaScript routes (headless OFF by default). |

### Params (5)

| Node | Risk | Binary / Engine | Inputs → Output | Summary |
| --- | --- | --- | --- | --- |
| [ParamSpider](./tools/paramspider.md) | Passive | `paramspider` | `domain/host → param` | Mines parameterized URLs from Wayback Machine archives without touching target servers. |
| [uro](./tools/uro.md) | None (local / control) | `uro` | `url/endpoint/param → url` | Declutters URL lists by collapsing redundant pagination, blog slugs, and static assets offline without sending HTTP requests. |
| [gf (Classify Params)](./tools/gf.md) | None (local / control) | `gf` | `url/endpoint/param → param` | Offline regex classifier grouping parameterized URLs by vulnerability class (ssrf, redirect, idor, lfi, etc.) — classification only, never sends payloads. |
| [unfurl](./tools/unfurl.md) | None (local / control) | `unfurl` | `url/endpoint/param → param` | Extracts unique domains, paths, query parameter keys, or key-value pairs from URL streams offline. |
| [Arjun](./tools/arjun.md) | Active | `arjun` | `url/endpoint → param` | Discovers hidden HTTP query/body parameters on in-scope endpoints with strict rate and wordlist caps. |

### JavaScript (3)

| Node | Risk | Binary / Engine | Inputs → Output | Summary |
| --- | --- | --- | --- | --- |
| [JS File Finder](./tools/js_finder.md) | Active | `subjs` | `host/url → url` | Unified JavaScript file discovery node supporting both subjs and getJS engines to collect .js asset URLs from live hosts. |
| [LinkFinder](./tools/linkfinder.md) | Active | `linkfinder` | `url/endpoint → endpoint` | Extracts hidden API routes, relative endpoints, and internal paths from JavaScript files. |
| [SecretFinder](./tools/secretfinder.md) | Active | `secretfinder` | `url/endpoint → secret` | Scans JavaScript files for exposed keys/tokens and ALWAYS masks findings (first 4 + last 2 + SHA-256 hash) before storage or logging. |

### Fingerprint (2)

| Node | Risk | Binary / Engine | Inputs → Output | Summary |
| --- | --- | --- | --- | --- |
| [webanalyze](./tools/webanalyze.md) | Active | `webanalyze` | `host/url → tech` | Go port of Wappalyzer fingerprinting web frameworks, CMS platforms, JS libraries, and server stacks in JSON. |
| [WAFW00F](./tools/wafw00f.md) | Active | `wafw00f` | `host/url → tech` | Identifies Web Application Firewalls (Cloudflare, AWS WAF, Akamai, Imperva, etc.) protecting target web services. |

### Screenshots (1)

| Node | Risk | Binary / Engine | Inputs → Output | Summary |
| --- | --- | --- | --- | --- |
| [gowitness](./tools/gowitness.md) | Active | `gowitness` | `host/url → screenshot` | Headless Chrome visual screenshot triage returning lightweight metadata JSON (file ref, hash, title); thumbnails load on demand. |

### Takeover and hijack (2)

| Node | Risk | Binary / Engine | Inputs → Output | Summary |
| --- | --- | --- | --- | --- |
| [subzy](./tools/subzy.md) | Active | `subzy` | `domain/host → finding` | Read-only subdomain takeover fingerprint checker (detects dangling CNAMEs and unclaimed SaaS endpoints; never claims resources). |
| [socialhunter](./tools/socialhunter.md) | Active | `socialhunter` | `host/url → finding` | Check-only scanner detecting broken or unclaimed social media profile links embedded on target web pages. |

### Cloud (2)

| Node | Risk | Binary / Engine | Inputs → Output | Summary |
| --- | --- | --- | --- | --- |
| [cloud_enum](./tools/cloud_enum.md) | Third-party probe (opt-in) | `cloud_enum` | `domain/host/asn → finding` | Third-party cloud storage and app endpoint name enumeration across AWS, Azure, and GCP (OFF by default; requires explicit confirmation). |
| [S3Scanner (Read-only)](./tools/s3scanner.md) | Third-party probe (opt-in) | `s3scanner` | `domain/host → finding` | Read-only check for existence and ACL posture of S3-compatible bucket names (OFF by default; NEVER enumerates/dumps/writes objects). |

### Checks (2)

| Node | Risk | Binary / Engine | Inputs → Output | Summary |
| --- | --- | --- | --- | --- |
| [nuclei](./tools/nuclei.md) | Active | `nuclei` | `host/url/endpoint/port → finding` | Template-based security exposure and misconfiguration checks with mandatory Safe Mode guardrails. |
| [Nikto (Safe Tuning)](./tools/nikto.md) | Active | `nikto` | `host/url/port → finding` | Web server misconfiguration & info-disclosure checker strictly restricted to safe tuning codes (1, 2, 3, b). Off in default templates. |

### Utilities (8)

| Node | Risk | Binary / Engine | Inputs → Output | Summary |
| --- | --- | --- | --- | --- |
| [Scope Guard](./tools/scope_guard.md) | None (local / control) | `local` | `domain/host/url/endpoint/param/port/tech/finding/secret/screenshot/asn → host` | Explicitly filters items against workflow scope plus optional extra out-of-scope rules. |
| [Filter](./tools/filter.md) | None (local / control) | `local` | `domain/host/url/endpoint/param/port/tech/finding/secret/screenshot/asn → host` | Filter items by regex on any field, HTTP status code, CDN flag, technology stack, parameter class, or keyword list. |
| [Merge / Dedupe](./tools/merge.md) | None (local / control) | `local` | `domain/host/url/endpoint/param/port/tech/finding/secret/screenshot/asn → host` | Combines multiple branches, normalizes hosts and URLs, collapses duplicates, and records per-source discovery counts. |
| [Sort / Limit](./tools/sort_limit.md) | None (local / control) | `local` | `domain/host/url/endpoint/param/port/tech/finding/secret/screenshot/asn → host` | Sorts items by value, status code, severity, or source count and caps list size. |
| [JavaScript](./tools/javascript.md) | None (local / control) | `local` | `domain/host/url/endpoint/param/port/tech/finding/secret/screenshot/asn → host` | Sandboxed JavaScript transform node with strict JSON envelope validation and zero network/filesystem access. |
| [Save Snapshot & Diff](./tools/save_workspace.md) | None (local / control) | `local` | `domain/host/url/endpoint/param/port/tech/finding/secret/screenshot/asn → host` | Saves the run output as a workspace baseline snapshot and computes newly discovered vs removed assets. |
| [Export / Attack Surface Map](./tools/export.md) | None (local / control) | `local` | `domain/host/url/endpoint/param/port/tech/finding/secret/screenshot/asn → sink` | Exports deduplicated results as JSON, CSV, plain text list per item type, or a Markdown Attack Surface Map report. |
| [Webhook Notify](./tools/webhook.md) | None (local / control) | `local` | `domain/host/url/endpoint/param/port/tech/finding/secret/screenshot/asn → sink` | Delivers summary alerts of new recon discoveries to Discord, Slack, Telegram, or a custom HTTPS webhook. |
