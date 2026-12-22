# Self-Hosting the Optional Kali Toolbox Container

ReconFlow's optional **`toolbox`** service gives self-hosted operators a pre-installed, isolated Kali Linux container containing every ReconFlow CLI recon tool built from the same single recipe catalog (`packages/recipes/catalog.ts`).

> **Self-host only.** If `PUBLIC_MODE=true` and `TOOLBOX_ENABLED=true`, ReconFlow refuses to start with a fatal error. The hosted public deployment never offers or runs this container.

## Prerequisites

- Docker Engine 24+ and Docker Compose v2 (`docker compose`)
- Linux host recommended (Windows WSL2 and macOS Docker Desktop/OrbStack also work; see notes below)
- ~4 GB free disk space for the container image (`WITH_SCREENSHOTS=false`) and scan output volume

## Enabling the Toolbox

From the repository root with your `.env` configured (`POSTGRES_PASSWORD` set, `PUBLIC_MODE=false`):

```bash
TOOLBOX_ENABLED=true docker compose -f docker-compose.yml -f docker-compose.toolbox.yml up -d
```

To build locally with the steadier `kali-last-release` base tag:

```bash
KALI_TAG=kali-last-release TOOLBOX_ENABLED=true \
  docker compose -f docker-compose.yml -f docker-compose.toolbox.yml up -d --build
```

Include Chromium for `gowitness` screenshots (larger image):

```bash
WITH_SCREENSHOTS=true KALI_TAG=kali-last-release TOOLBOX_ENABLED=true \
  docker compose -f docker-compose.yml -f docker-compose.toolbox.yml up -d --build
```

## How Auto-Attach & Trust Work

1. On startup, ReconFlow writes `/bootstrap/toolbox-bootstrap.json` into the `reconflow-toolbox-bootstrap` volume (`ready: false` until your first workspace initializes its ECDSA P-256 signing key).
2. Open ReconFlow once in your browser to create/unlock your workspace and initialize its trust key.
3. ReconFlow updates `/bootstrap/toolbox-bootstrap.json` with `ready: true`, a one-time enrollment token, and your workspace trust-key fingerprint.
4. The toolbox container mounts `/bootstrap` **read-only**, polls until `ready: true`, enrolls once via `reconflow-agent toolbox` over the isolated `reconflow-toolbox-net` bridge, stores its identity inside `/data/agent`, and attaches itself as **Kali toolbox (container)** with a `Container` badge.
5. Every command sent to the toolbox is signed by your workspace key and verified by the container agent before execution.

## Isolation & Hardening Settings

The `docker-compose.toolbox.yml` overlay enforces:

- Non-root execution: `user: "10001:10001"` (`recon`)
- Read-only root filesystem (`read_only: true`) with capped `tmpfs` mounts (`/tmp`, `/var/tmp`, `/run`)
- All Linux capabilities dropped (`cap_drop: [ALL]`) and `no-new-privileges:true`
- Resource caps: `pids_limit: 256`, `mem_limit: 2g`, `cpus: 2`
- No `privileged`, no `network_mode: host`, no Docker socket, no host bind mounts
- Isolated `reconflow-toolbox-net` bridge (cannot reach `postgres` on the default network)
- Built-in private-range guard blocking RFC 1918, loopback, link-local, cloud metadata (`169.254.169.254`), IPv6 ULA/loopback, and Compose service names unless **Allow internal targets** is toggled on in **Servers > Kali toolbox**

For kernel-level egress filtering on Linux Docker hosts, run:

```bash
sudo sh scripts/toolbox-egress-iptables.sh
```

Remove those rules anytime with `sudo sh scripts/toolbox-egress-iptables.sh --remove`.

## Raw-Socket Scans (Off by Default)

Without `NET_RAW`, ReconFlow automatically forces TCP connect scans (`nmap -sT`, `naabu -scan-type c`). To enable SYN scans:

1. Toggle **Allow raw-socket scans** in **Servers > Kali toolbox** (or set `TOOLBOX_ALLOW_RAW_SOCKETS=true`).
2. Add `cap_add: [NET_RAW]` to the `toolbox` service in `docker-compose.toolbox.yml`.
3. Restart the container.

## Upgrading & Wiping Data

- **Upgrade image:**
  ```bash
  docker compose -f docker-compose.yml -f docker-compose.toolbox.yml pull toolbox
  docker compose -f docker-compose.yml -f docker-compose.toolbox.yml up -d toolbox
  ```
- **Restart container:**
  ```bash
  docker compose -f docker-compose.yml -f docker-compose.toolbox.yml restart toolbox
  ```
- **Wipe scan output (keeps enrolled identity):** use **Servers > Kali toolbox > Wipe toolbox data**, or remove the volume entirely with `docker volume rm reconflow-toolbox-data`.

## Standalone `docker run` (Inspection / Tool List)

```bash
docker run --rm --entrypoint reconflow-tools ghcr.io/reconflow/kali-toolbox:latest --list
```

## Windows, macOS & WSL2 Notes

- `DOCKER-USER` iptables rules (`scripts/toolbox-egress-iptables.sh`) apply to Linux Docker hosts. On macOS Docker Desktop, OrbStack, or Windows WSL2, the application-level target guard (`toolbox_guard.go` + `toolboxGuard.ts`) still enforces private-range and metadata blocking before commands execute.
- On Apple Silicon (M1/M2/M3/M4), the multi-arch GHCR image pulls native `linux/arm64` automatically.

## Honest Limitations

- ReconFlow never mounts the Docker socket, so Restart/Upgrade buttons in **Servers > Kali toolbox** show the exact Docker host command instead of mutating containers directly.
- Image rebuilds and `apt` updates happen at image build time (weekly CI rebuild on Mondays), not inside the running immutable container.
- Tools that depend on external API keys (e.g., Shodan, Chaos) still need workspace API keys added in **Settings > Provider API keys**.

## Troubleshooting

- **Status stuck on "awaiting container":** open ReconFlow once in your browser so your workspace initializes its ECDSA P-256 signing key, then check `docker compose -f docker-compose.yml -f docker-compose.toolbox.yml logs toolbox`.
- **Startup fails with `TOOLBOX_ENABLED=true is forbidden when PUBLIC_MODE=true`:** set `PUBLIC_MODE=false` for self-hosted deployments or disable `TOOLBOX_ENABLED=false`.
- **Cannot scan local lab IPs (`10.x.x.x` / `192.168.x.x`):** enable **Allow internal targets** in **Servers > Kali toolbox** only for authorized local lab ranges.
