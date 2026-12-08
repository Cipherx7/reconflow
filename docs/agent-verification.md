# Verifying ReconFlow Agent Binaries & Trust Keys

You do not have to blindly trust `curl | sh`. Every release of `reconflow-agent` ships with SHA-256 checksums and keyless Sigstore Cosign signatures, and every installation pins your browser's ECDSA P-256 public key fingerprint.

## 1. Verify Checksum (`SHA256SUMS`)

```bash
RELEASE_URL="https://github.com/YOUR-ORG/reconflow/releases/download/v0.1.0"
ARCH="amd64" # or arm64

curl -fsSLO "${RELEASE_URL}/reconflow-agent-linux-${ARCH}"
curl -fsSLO "${RELEASE_URL}/SHA256SUMS"

sha256sum --ignore-missing -c SHA256SUMS
```

`install.sh` performs this SHA-256 verification automatically and aborts if the checksum does not match.

## 2. Verify Sigstore Cosign Signature (Optional, Recommended)

If `cosign` is installed on your machine, verify the GitHub Actions OIDC signature before executing:

```bash
curl -fsSLO "${RELEASE_URL}/SHA256SUMS.sig"
curl -fsSLO "${RELEASE_URL}/SHA256SUMS.pem"

cosign verify-blob \
  --certificate SHA256SUMS.pem \
  --signature SHA256SUMS.sig \
  --certificate-identity-regexp "https://github.com/YOUR-ORG/reconflow/.github/workflows/agent-release.yml@refs/tags/.*" \
  --certificate-oidc-issuer "https://token.actions.githubusercontent.com" \
  SHA256SUMS
```

## 3. When the Workspace Trust Key Is Initialized & How to Verify It (`--trust-key`)

ReconFlow uses an **ECDSA P-256** key pair per workspace so your browser signs every agent job end-to-end and the relay cannot forge commands.

### When it is initialized
- **Automatically on first workspace load in your browser:** When you open a workspace in a browser **Secure Context** (`https://...`, `http://127.0.0.1:<port>`, or `http://localhost:<port>`), ReconFlow generates an ECDSA P-256 key pair using the Web Crypto API (`window.crypto.subtle`), encrypts the private key locally with your workspace recovery key (PBKDF2-SHA256 + AES-256-GCM), and uploads the public key PEM, fingerprint, and encrypted private key via `PUT /api/workspace/signing-key`.
- **On subsequent visits:** The browser unlocks the existing encrypted private key automatically using your local recovery key (or recovery link `#workspace=...&key=...`).
- **Why it stays `uninitialized` on plain HTTP IPs:** Browsers disable `window.crypto.subtle` on non-HTTPS IP addresses and non-localhost HTTP domains (for example, `http://10.10.20.13:5050`). In that insecure context, the browser cannot generate the ECDSA P-256 key or sign jobs, so **Servers -> Add server** displays `Trust key: uninitialized`.

### Verify on your server
During the **Add server** wizard, ReconFlow displays your workspace's ECDSA P-256 public key fingerprint (`SHA-256` of SPKI DER, hex). On the server, you can confirm what key the agent trusts at any time:

```bash
sudo reconflow-agent status
```

The reported `workspace_trust_fingerprint` must match the fingerprint shown in **Servers -> Add server** (and stored in your browser's encrypted vault). If the relay ever attempts to send a job signed by any other key — or modified in transit — the agent drops it immediately.

## 4. Troubleshooting: `server did not return a workspace signing public key`

If `install.sh` downloads and verifies `reconflow-agent`, but enrollment fails with:

```text
reconflow-agent enroll failed: server did not return a workspace signing public key; initialize the workspace in your browser first
```

or (on newer server builds):

```text
reconflow-agent enroll failed: enrollment rejected (HTTP 412): {"error":"Workspace trust key is not initialized yet..."}
```

**Cause:** The workspace has no ECDSA P-256 public key stored on the server yet—almost always because ReconFlow was opened over plain HTTP on a LAN or public IP (e.g., `http://10.10.20.13:5050`), where browsers block WebCrypto (`crypto.subtle`). Because both trust-key generation and job signing happen inside your browser via WebCrypto, opening ReconFlow over a Secure Context is required.

**How to fix:**
1. **Option A — Fastest (no domain required, SSH port-forward):**
   From your workstation, forward the ReconFlow port to `127.0.0.1`:
   ```bash
   ssh -L 5050:127.0.0.1:5050 root@10.10.20.13
   ```
   Open **`http://127.0.0.1:5050`** in your browser (`127.0.0.1` is a browser Secure Context). ReconFlow initializes your ECDSA P-256 trust key immediately and shows `Trust key: sha256:...` in Step 4. If your recon agents connect over the LAN IP, set **Reachable ReconFlow URL** in the wizard to `http://10.10.20.13:5050`, copy the updated install command (which now includes `--trust-key 'sha256:...'`), and re-run it on your server.
   > Keep using `http://127.0.0.1:5050` (via the SSH tunnel) when running workflows too, because the browser needs WebCrypto to sign every job sent to your agents.
2. **Option B — Recommended for production (HTTPS):**
   Run `sh scripts/setup.sh` on your ReconFlow host and choose **Option 1 (Caddy automatic HTTPS)** or **Option 2 (Nginx UI + TLS)**, or place ReconFlow behind an existing HTTPS reverse proxy / Tailscale HTTPS (`tailscale serve`). Then open ReconFlow via `https://<your-domain>`.
3. **If you are already on HTTPS or `127.0.0.1`:**
   Open **Servers -> Add server -> Step 4** and click **Initialize trust key** (or refresh the page), confirm `Trust key` shows `sha256:...`, click **Regenerate** if your previous token was consumed, and re-run the install command.

## 5. Manual No-Pipe Installation

Instead of piping `install.sh` to `sh`, inspect the script first:

```bash
curl -fsSL "https://YOUR-RECONFLOW-HOST/install.sh" -o reconflow-install.sh
less reconflow-install.sh
sudo sh reconflow-install.sh --server "https://YOUR-RECONFLOW-HOST" --token "<TOKEN>" --trust-key "<FINGERPRINT>" --mode recon-only
```
