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

## 3. Verify Your Pinned Workspace Trust Key (`--trust-key`)

During the **Add server** wizard, ReconFlow displays your workspace's ECDSA P-256 public key fingerprint (`SHA-256` of SPKI DER, hex). On the server, you can confirm what key the agent trusts at any time:

```bash
sudo reconflow-agent status
```

The reported `workspace_trust_fingerprint` must match the fingerprint shown in **Servers -> Add server** (and stored in your browser's encrypted vault). If the relay ever attempts to send a job signed by any other key — or modified in transit — the agent drops it immediately.

## 4. Manual No-Pipe Installation

Instead of piping `install.sh` to `sh`, inspect the script first:

```bash
curl -fsSL "https://YOUR-RECONFLOW-HOST/install.sh" -o reconflow-install.sh
less reconflow-install.sh
sudo sh reconflow-install.sh --server "https://YOUR-RECONFLOW-HOST" --token "<TOKEN>" --trust-key "<FINGERPRINT>" --mode recon-only
```
