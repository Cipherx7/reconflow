package crypto

import (
	"crypto/ecdsa"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/hex"
	"encoding/pem"
	"errors"
	"fmt"
	"math/big"
	"os"
	"path/filepath"
	"strings"
)

// GenerateAndSaveEd25519 generates an Ed25519 key pair, saves the private key
// with mode 0600, and returns the raw base64url public key and SHA-256 fingerprint.
func GenerateAndSaveEd25519(privateKeyPath string) (pubB64 string, fingerprint string, err error) {
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		return "", "", fmt.Errorf("generate ed25519 key: %w", err)
	}
	pkcs8, err := x509.MarshalPKCS8PrivateKey(priv)
	if err != nil {
		return "", "", fmt.Errorf("marshal ed25519 private key: %w", err)
	}
	pemBlock := pem.EncodeToMemory(&pem.Block{
		Type:  "PRIVATE KEY",
		Bytes: pkcs8,
	})
	if err := os.MkdirAll(filepath.Dir(privateKeyPath), 0o700); err != nil {
		return "", "", fmt.Errorf("create key dir: %w", err)
	}
	tmp := privateKeyPath + ".tmp"
	if err := os.WriteFile(tmp, pemBlock, 0o600); err != nil {
		return "", "", fmt.Errorf("write private key: %w", err)
	}
	if err := os.Chmod(tmp, 0o600); err != nil {
		return "", "", err
	}
	if err := os.Rename(tmp, privateKeyPath); err != nil {
		return "", "", err
	}

	pubB64 = base64.RawURLEncoding.EncodeToString(pub)
	sum := sha256.Sum256([]byte(pubB64))
	fingerprint = "sha256:" + hex.EncodeToString(sum[:])
	return pubB64, fingerprint, nil
}

// LoadEd25519PrivateKey reads an Ed25519 PKCS#8 private key from disk and enforces non-group/world readable mode.
func LoadEd25519PrivateKey(path string) (ed25519.PrivateKey, error) {
	info, err := os.Stat(path)
	if err != nil {
		return nil, fmt.Errorf("stat agent private key: %w", err)
	}
	if info.Mode().Perm()&0o077 != 0 {
		return nil, fmt.Errorf("refusing to use private key %s with overly permissive mode %04o (expected 0600)", path, info.Mode().Perm())
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("read private key: %w", err)
	}
	block, _ := pem.Decode(raw)
	if block == nil {
		return nil, errors.New("invalid PEM block in agent private key")
	}
	parsed, err := x509.ParsePKCS8PrivateKey(block.Bytes)
	if err != nil {
		return nil, fmt.Errorf("parse pkcs8 ed25519 key: %w", err)
	}
	priv, ok := parsed.(ed25519.PrivateKey)
	if !ok {
		return nil, errors.New("stored private key is not Ed25519")
	}
	return priv, nil
}

// SignChallenge signs the relay challenge string `reconflow-auth-v1:<serverId>:<nonce>` with Ed25519.
func SignChallenge(priv ed25519.PrivateKey, serverID, nonce string) string {
	msg := fmt.Sprintf("reconflow-auth-v1:%s:%s", serverID, nonce)
	sig := ed25519.Sign(priv, []byte(msg))
	return base64.RawURLEncoding.EncodeToString(sig)
}

// ParseWorkspacePublicKeyPEM parses a WebCrypto-exported ECDSA P-256 SPKI PEM
// and returns the key along with its canonical `sha256:<hex>` SPKI fingerprint.
func ParseWorkspacePublicKeyPEM(pemStr string) (*ecdsa.PublicKey, string, error) {
	block, _ := pem.Decode([]byte(strings.TrimSpace(pemStr)))
	if block == nil {
		return nil, "", errors.New("invalid PEM encoding for workspace signing public key")
	}
	pubAny, err := x509.ParsePKIXPublicKey(block.Bytes)
	if err != nil {
		return nil, "", fmt.Errorf("parse SPKI public key: %w", err)
	}
	ecPub, ok := pubAny.(*ecdsa.PublicKey)
	if !ok {
		return nil, "", errors.New("workspace public key is not ECDSA")
	}
	sum := sha256.Sum256(block.Bytes)
	fp := "sha256:" + hex.EncodeToString(sum[:])
	return ecPub, fp, nil
}

// VerifyWorkspaceSignature verifies a browser WebCrypto ECDSA P-256 SHA-256 signature
// encoded as raw 64-byte IEEE P1363 (r||s) base64url.
func VerifyWorkspaceSignature(pub *ecdsa.PublicKey, canonicalPayload string, sigB64Url string) bool {
	if pub == nil || sigB64Url == "" {
		return false
	}
	sigBytes, err := base64.RawURLEncoding.DecodeString(sigB64Url)
	if err != nil || len(sigBytes) != 64 {
		return false
	}
	hash := sha256.Sum256([]byte(canonicalPayload))
	r := new(big.Int).SetBytes(sigBytes[:32])
	s := new(big.Int).SetBytes(sigBytes[32:])
	return ecdsa.Verify(pub, hash[:], r, s)
}
