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

## Troubleshooting Enrollment
- **`server did not return a workspace signing public key; initialize the workspace in your browser first`** (or HTTP `412` `Workspace trust key is not initialized yet`):
  The workspace ECDSA P-256 trust key is generated in the browser on first load using `window.crypto.subtle`, which browsers only enable in **Secure Contexts** (`https://...` or `http://127.0.0.1` / `http://localhost`). If you opened ReconFlow at a plain HTTP IP (e.g. `http://10.10.20.13:5050`), either enable HTTPS (`sh scripts/setup.sh` Option 1/2) or open the UI through an SSH tunnel (`ssh -L 5050:127.0.0.1:5050 user@10.10.20.13` -> open `http://127.0.0.1:5050`) so the trust key initializes, then re-run enrollment with the generated `--trust-key`. See `docs/agent-verification.md` for details.
