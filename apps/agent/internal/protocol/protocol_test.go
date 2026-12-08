package protocol

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"path/filepath"
	"testing"
	"time"
)

func signP1363(t *testing.T, priv *ecdsa.PrivateKey, payload any) string {
	t.Helper()
	canon, err := CanonicalJSON(payload)
	if err != nil {
		t.Fatalf("canonicalize: %v", err)
	}
	h := sha256.Sum256([]byte(canon))
	r, s, err := ecdsa.Sign(rand.Reader, priv, h[:])
	if err != nil {
		t.Fatalf("sign: %v", err)
	}
	sig := make([]byte, 64)
	rBytes := r.Bytes()
	sBytes := s.Bytes()
	copy(sig[32-len(rBytes):32], rBytes)
	copy(sig[64-len(sBytes):64], sBytes)
	return base64.RawURLEncoding.EncodeToString(sig)
}

func TestVerifySignedJobValidAndReplayAndTamperAndExpired(t *testing.T) {
	priv, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatalf("keygen: %v", err)
	}
	now := time.Now().UTC()
	nonces := NewNonceStore(filepath.Join(t.TempDir(), "nonces.json"))

	payload := JobPayload{
		V:              1,
		JobID:          "job-1",
		WorkspaceID:    "ws-test1234",
		ServerID:       "srv-test1234",
		Type:           "tool_run",
		Tool:           "subfinder",
		Args:           []string{"-d", "example.com", "-silent"},
		TimeoutSec:     120,
		MaxOutputBytes: 1024 * 1024,
		Nonce:          "nonce-unique-12345678",
		IssuedAt:       now.Add(-10 * time.Second).Format(time.RFC3339),
		ExpiresAt:      now.Add(5 * time.Minute).Format(time.RFC3339),
	}

	signed := &SignedJob{
		Payload:   payload,
		Signature: signP1363(t, priv, payload),
		Alg:       "ES256",
	}

	// 1. Valid signature succeeds
	if err := VerifySignedJob(&priv.PublicKey, "ws-test1234", "srv-test1234", signed, nonces, now); err != nil {
		t.Fatalf("expected valid signed job to pass, got: %v", err)
	}

	// 2. Replay of same nonce MUST fail
	if err := VerifySignedJob(&priv.PublicKey, "ws-test1234", "srv-test1234", signed, nonces, now); err == nil {
		t.Fatalf("expected replayed nonce to fail")
	}

	// 3. Tampered argument MUST fail signature verification
	tampered := *signed
	tampered.Payload.Nonce = "nonce-unique-87654321"
	tampered.Payload.Args = []string{"-d", "evil.com"}
	if err := VerifySignedJob(&priv.PublicKey, "ws-test1234", "srv-test1234", &tampered, nonces, now); err == nil {
		t.Fatalf("expected tampered job to fail signature check")
	}

	// 4. Expired job MUST fail
	expiredPayload := payload
	expiredPayload.Nonce = "nonce-expired-1234567"
	expiredPayload.IssuedAt = now.Add(-15 * time.Minute).Format(time.RFC3339)
	expiredPayload.ExpiresAt = now.Add(-1 * time.Minute).Format(time.RFC3339)
	expiredJob := &SignedJob{
		Payload:   expiredPayload,
		Signature: signP1363(t, priv, expiredPayload),
		Alg:       "ES256",
	}
	if err := VerifySignedJob(&priv.PublicKey, "ws-test1234", "srv-test1234", expiredJob, nonces, now); err == nil {
		t.Fatalf("expected expired job to fail")
	}

	// 5. Wrong serverId MUST fail
	if err := VerifySignedJob(&priv.PublicKey, "ws-test1234", "srv-other", signed, nonces, now); err == nil {
		t.Fatalf("expected wrong serverId to fail")
	}
}

func TestUnmarshalAndVerifyBrowserSignedStructuredJob(t *testing.T) {
	priv, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatalf("keygen: %v", err)
	}
	now := time.Now().UTC()
	nonces := NewNonceStore(filepath.Join(t.TempDir(), "nonces-browser.json"))

	// Matches exact wire shape emitted by browser src/store/useReconStore.ts
	browserPayload := map[string]any{
		"v":              1,
		"jobId":          "job-e277b3e09a04",
		"workspaceId":    "ws-test1234",
		"serverId":       "srv-test1234",
		"workspaceKeyId": "sha256:abcdef0123456789",
		"type":           "tool_install",
		"tool":           "subfinder",
		"args": map[string]any{
			"target":  "subfinder",
			"upgrade": false,
		},
		"nonce":     "nonce-browser-structured-01",
		"issuedAt":  now.Add(-5 * time.Second).Format(time.RFC3339),
		"expiresAt": now.Add(9 * time.Minute).Format(time.RFC3339),
	}
	sig := signP1363(t, priv, browserPayload)

	wireBytes, err := json.Marshal(map[string]any{
		"payload":   browserPayload,
		"signature": sig,
		"alg":       "ES256",
	})
	if err != nil {
		t.Fatalf("marshal wire job: %v", err)
	}

	var decoded SignedJob
	if err := json.Unmarshal(wireBytes, &decoded); err != nil {
		t.Fatalf("expected browser structured SignedJob to unmarshal cleanly, got: %v", err)
	}
	if decoded.Payload.Tool != "subfinder" {
		t.Fatalf("expected tool=subfinder, got %q", decoded.Payload.Tool)
	}
	if err := VerifySignedJob(&priv.PublicKey, "ws-test1234", "srv-test1234", &decoded, nonces, now); err != nil {
		t.Fatalf("expected browser-signed tool_install job to verify cleanly, got: %v", err)
	}
}
