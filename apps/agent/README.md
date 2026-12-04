# ReconFlow Agent (`reconflow-agent`)

Small, outbound-only Go binary installed on servers you own so ReconFlow never requires inbound SSH access or stored SSH keys.

## Security Model
- **Outbound-only:** Opens a single `wss://` WebSocket to your ReconFlow relay (works behind NAT, firewalls, and `HTTPS_PROXY`).
- **Cryptographic identity:** Generates an Ed25519 key pair (mode `0600`) during one-time token enrollment and authenticates via challenge-response.
- **Zero-trust job signing:** Verifies your browser workspace's ECDSA P-256 signature on every job against the pinned `--trust-key <sha256:...>` fingerprint. Even a compromised relay cannot forge commands.
- **No arbitrary shell execution:** Never runs `sh -c`. Only allowlisted structured jobs (`health`, `system_info`, `tool_install`, `tool_update`, `tool_run`, `nuclei_templates_update`, `cancel`, `agent_update`) and allowlisted recon binaries (`subfinder`, `amass`, `gau`, `nuclei`, `dnsrecon`, `httpx`, `theHarvester`) can execute.
- **Least privilege:** Runs as unprivileged `reconflow-agent` under a hardened systemd unit (`NoNewPrivileges=yes`, `ProtectSystem=strict`, `ProtectHome=yes`, `PrivateTmp=yes`).

## Building Locally
```sh
cd apps/agent
go test ./...
CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o reconflow-agent ./cmd/reconflow-agent
```

## Subcommands
- `reconflow-agent enroll --server <url> --token <token> --trust-key <sha256:...> [--mode recon-only|allow-installs]`
- `reconflow-agent run [--config <path>]`
- `reconflow-agent status`
- `reconflow-agent doctor`
- `reconflow-agent self-update --version vX.Y.Z`
- `reconflow-agent uninstall`
- `reconflow-agent version`
