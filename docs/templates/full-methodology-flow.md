# Full Methodology Flow (9 Stages)

> **ID:** `full-methodology-flow` · **Version:** `undefined` · **Category:** Comprehensive · **Difficulty:** advanced · **Risk:** Third-party probe (opt-in) · **Est. Runtime:** undefined

Complete 9-stage recon pipeline modeled on Deep Recon Methodology: Asset Discovery, Probing, Tech Stack, Endpoint Harvesting, Params & Classification, JS Archeology, Infrastructure Intel, Safe Checks, and ranked Attack Surface Map.

## Requirements

- **Required tools:** `subfinder`, `amass`, `assetfinder`, `dnsx`, `httpx`, `webanalyze`, `wafw00f`, `gau`, `katana`, `uro`, `gf`, `arjun`, `subjs`, `linkfinder`, `secretfinder`, `naabu`, `subzy`, `nuclei`
- **Optional API keys:** _None required_
- **Stages covered:** 1. Asset Discovery → 2. Probing & Fingerprinting → 3. Tech Stack Analysis → 4. Endpoint Harvesting → 5. Params & Classification → 6. JS Archeology → 7. Infrastructure Intel → 8. Automated Safe Checks → 9. Attack Surface Map

## Pipeline Nodes

| Node ID | Type | Label |
| --- | --- | --- |
| `fm-target` | [`reconNode`](../tools/reconNode.md) |  |
| `fm-subfinder` | [`reconNode`](../tools/reconNode.md) |  |
| `fm-amass` | [`reconNode`](../tools/reconNode.md) |  |
| `fm-crtsh` | [`reconNode`](../tools/reconNode.md) |  |
| `fm-assetfinder` | [`reconNode`](../tools/reconNode.md) |  |
| `fm-merge` | [`reconNode`](../tools/reconNode.md) |  |
| `fm-dnsx` | [`reconNode`](../tools/reconNode.md) |  |
| `fm-httpx` | [`reconNode`](../tools/reconNode.md) |  |
| `fm-webanalyze` | [`reconNode`](../tools/reconNode.md) |  |
| `fm-wafw00f` | [`reconNode`](../tools/reconNode.md) |  |
| `fm-gau` | [`reconNode`](../tools/reconNode.md) |  |
| `fm-katana` | [`reconNode`](../tools/reconNode.md) |  |
| `fm-uro` | [`reconNode`](../tools/reconNode.md) |  |
| `fm-gf` | [`reconNode`](../tools/reconNode.md) |  |
| `fm-arjun` | [`reconNode`](../tools/reconNode.md) |  |
| `fm-jsfinder` | [`reconNode`](../tools/reconNode.md) |  |
| `fm-linkfinder` | [`reconNode`](../tools/reconNode.md) |  |
| `fm-secretfinder` | [`reconNode`](../tools/reconNode.md) |  |
| `fm-naabu` | [`reconNode`](../tools/reconNode.md) |  |
| `fm-subzy` | [`reconNode`](../tools/reconNode.md) |  |
| `fm-nuclei` | [`reconNode`](../tools/reconNode.md) |  |
| `fm-final-merge` | [`reconNode`](../tools/reconNode.md) |  |
| `fm-export` | [`reconNode`](../tools/reconNode.md) |  |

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
