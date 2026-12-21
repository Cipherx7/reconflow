# ReconFlow Kali Toolbox Image

Optional **self-host-only** container image with every ReconFlow CLI recon tool pre-installed from the single generated recipe catalog (`packages/recipes/catalog.ts`).

> **Self-host only:** ReconFlow refuses to start if `PUBLIC_MODE=true` and `TOOLBOX_ENABLED=true`.

## Base image choice

- Default build arg: `KALI_TAG=kali-rolling` (weekly updated base image without any Kali metapackage).
- Steadier alternative: `KALI_TAG=kali-last-release` (recommended if you prefer slower, release-to-release base updates).
- No `kali-linux-headless` or `kali-linux-default` metapackages are installed.
- ProjectDiscovery `httpx` is compiled from the recipe catalog to `/usr/local/bin/httpx`, avoiding Kali's Python `httpx` CLI name clash.

## Build args

| Build arg | Default | Purpose |
| --- | --- | --- |
| `KALI_TAG` | `kali-rolling` | Base tag from `kalilinux/kali-rolling` (`kali-last-release` recommended for stability) |
| `WITH_SCREENSHOTS` | `false` | Install Chromium for `gowitness` screenshots (increases image size significantly) |

## Quick local build

```bash
docker build \
  -f docker/kali-toolbox/Dockerfile \
  --build-arg KALI_TAG=kali-last-release \
  --build-arg WITH_SCREENSHOTS=false \
  -t reconflow/kali-toolbox:local .
```

## Verify bundled tools

```bash
docker run --rm --entrypoint reconflow-tools reconflow/kali-toolbox:local --list
```

## Honest scope & limitations

- Raw-socket scans (SYN scans in `nmap` and `naabu`) are **off by default**. Without `NET_RAW`, ReconFlow forces TCP connect scans (`-sT` / `-scan-type c`).
- Private networks, loopback, link-local, cloud metadata (`169.254.169.254`), and internal Compose service names are blocked inside the toolbox agent unless you explicitly enable **Allow internal targets** for the workspace.
- For kernel-level egress enforcement on Linux hosts, also run `sudo sh scripts/toolbox-egress-iptables.sh`.
