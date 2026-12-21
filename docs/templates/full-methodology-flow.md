# Full Methodology Flow (9 Stages)

> **ID:** `full-methodology-flow` · **Version:** `1.0.0` · **Category:** Comprehensive · **Difficulty:** advanced · **Risk:** Active · **Est. Runtime:** 15–35 min

Complete 9-stage recon pipeline modeled on Deep Recon Methodology: Asset Discovery, Probing, Tech Stack, Endpoint Harvesting, Params & Classification, JS Archeology, Infrastructure Intel, Safe Checks, and ranked Attack Surface Map.

## Requirements

- **Required tools:** `subfinder`, `amass`, `assetfinder`, `dnsx`, `httpx`, `webanalyze`, `wafw00f`, `gau`, `katana`, `uro`, `gf`, `arjun`, `subjs`, `linkfinder`, `secretfinder`, `naabu`, `subzy`, `nuclei`
- **Optional API keys:** _None required_
- **Stages covered:** 1. Asset Discovery → 2. DNS, Ports & Live Probing → 3. Crawling, Stack & JS Discovery → 4. URL Dedupe & JS Archeology → 5. Params & Classification → 6. Attack Surface Map

## Pipeline Nodes

| Node ID | Type | Label |
| --- | --- | --- |
| `fm-target` | [`target`](../tools/target.md) | Target |
| `fm-subfinder` | [`subfinder`](../tools/subfinder.md) | Subfinder |
| `fm-amass` | [`amass`](../tools/amass.md) | Amass Passive |
| `fm-crtsh` | [`crtsh`](../tools/crtsh.md) | crt.sh CT Logs |
| `fm-assetfinder` | [`assetfinder`](../tools/assetfinder.md) | Assetfinder |
| `fm-merge` | [`merge`](../tools/merge.md) | Merge Assets |
| `fm-dnsx` | [`dnsx`](../tools/dnsx.md) | DNSX Resolve |
| `fm-httpx` | [`httpx`](../tools/httpx.md) | HTTPX Probe |
| `fm-webanalyze` | [`webanalyze`](../tools/webanalyze.md) | Webanalyze |
| `fm-wafw00f` | [`wafw00f`](../tools/wafw00f.md) | WAFW00F |
| `fm-gau` | [`gau`](../tools/gau.md) | GAU Archive |
| `fm-katana` | [`katana`](../tools/katana.md) | Katana Crawl |
| `fm-uro` | [`uro`](../tools/uro.md) | Uro Dedupe |
| `fm-gf` | [`gf`](../tools/gf.md) | GF Classify |
| `fm-arjun` | [`arjun`](../tools/arjun.md) | Arjun Params |
| `fm-jsfinder` | [`js_finder`](../tools/js_finder.md) | JS Finder |
| `fm-linkfinder` | [`linkfinder`](../tools/linkfinder.md) | LinkFinder |
| `fm-secretfinder` | [`secretfinder`](../tools/secretfinder.md) | SecretFinder (Masked) |
| `fm-naabu` | [`naabu`](../tools/naabu.md) | Naabu Ports |
| `fm-subzy` | [`subzy`](../tools/subzy.md) | Subzy Takeover |
| `fm-nuclei` | [`nuclei`](../tools/nuclei.md) | Nuclei (Safe) |
| `fm-final-merge` | [`merge`](../tools/merge.md) | Merge All Intel |
| `fm-export` | [`export`](../tools/export.md) | Attack Surface Map |

## Connections

- `fm-target` → `fm-subfinder`
- `fm-target` → `fm-amass`
- `fm-target` → `fm-crtsh`
- `fm-target` → `fm-assetfinder`
- `fm-subfinder` → `fm-merge`
- `fm-amass` → `fm-merge`
- `fm-crtsh` → `fm-merge`
- `fm-assetfinder` → `fm-merge`
- `fm-merge` → `fm-dnsx`
- `fm-dnsx` → `fm-httpx`
- `fm-dnsx` → `fm-naabu`
- `fm-merge` → `fm-subzy`
- `fm-httpx` → `fm-webanalyze`
- `fm-httpx` → `fm-wafw00f`
- `fm-httpx` → `fm-gau`
- `fm-httpx` → `fm-katana`
- `fm-httpx` → `fm-jsfinder`
- `fm-httpx` → `fm-nuclei`
- `fm-gau` → `fm-uro`
- `fm-katana` → `fm-uro`
- `fm-uro` → `fm-gf`
- `fm-uro` → `fm-arjun`
- `fm-jsfinder` → `fm-linkfinder`
- `fm-jsfinder` → `fm-secretfinder`
- `fm-webanalyze` → `fm-final-merge`
- `fm-wafw00f` → `fm-final-merge`
- `fm-gf` → `fm-final-merge`
- `fm-arjun` → `fm-final-merge`
- `fm-linkfinder` → `fm-final-merge`
- `fm-secretfinder` → `fm-final-merge`
- `fm-naabu` → `fm-final-merge`
- `fm-subzy` → `fm-final-merge`
- `fm-nuclei` → `fm-final-merge`
- `fm-final-merge` → `fm-export`
