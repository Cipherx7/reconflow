package protocol

import (
	"crypto/ecdsa"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	agentcrypto "github.com/reconflow/reconflow/apps/agent/internal/crypto"
)

const (
	ProtocolVersion    = 1
	MaxMessageBytes    = 512 * 1024
	MaxJobLifetime     = 10 * time.Minute
	MaxClockSkew       = 2 * time.Minute
	NonceRetention     = 24 * time.Hour
)

type Envelope struct {
	V        int             `json:"v"`
	Type     string          `json:"type"`
	ID       string          `json:"id"`
	ServerID string          `json:"serverId"`
	Seq      int64           `json:"seq"`
	Ts       string          `json:"ts"`
	Payload  json.RawMessage `json:"payload"`
}

type JobPayload struct {
	V              int               `json:"v"`
	JobID          string            `json:"jobId"`
	WorkspaceID    string            `json:"workspaceId"`
	WorkspaceKeyID string            `json:"workspaceKeyId,omitempty"`
	ServerID       string            `json:"serverId"`
	Type           string            `json:"type"`
	Tool           string            `json:"tool,omitempty"`
	Args           []string          `json:"args,omitempty"`
	StdinLines     []string          `json:"stdinLines,omitempty"`
	TimeoutSec     int               `json:"timeoutSec"`
	MaxOutputBytes int64             `json:"maxOutputBytes"`
	WorkflowID     string            `json:"workflowId,omitempty"`
	RunID          string            `json:"runId,omitempty"`
	NodeID         string            `json:"nodeId,omitempty"`
	CancelJobID      string            `json:"cancelJobId,omitempty"`
	TargetVersion    string            `json:"targetVersion,omitempty"`
	Reinstall        bool              `json:"reinstall,omitempty"`
	ConfirmUnmanaged bool              `json:"confirmUnmanaged,omitempty"`
	CleanupLegacy    bool              `json:"cleanupLegacy,omitempty"`
	Nonce            string            `json:"nonce"`
	IssuedAt         string            `json:"issuedAt"`
	ExpiresAt        string            `json:"expiresAt"`
}

type ScheduleGrantPayload struct {
	V                   int      `json:"v"`
	GrantID             string   `json:"grantId"`
	WorkspaceID         string   `json:"workspaceId"`
	WorkflowID          string   `json:"workflowId"`
	ServerID            string   `json:"serverId"`
	WorkflowVersionHash string   `json:"workflowVersionHash"`
	Cron                string   `json:"cron"`
	AllowedTools        []string `json:"allowedTools"`
	MaxRuns             int      `json:"maxRuns"`
	IssuedAt            string   `json:"issuedAt"`
	ExpiresAt           string   `json:"expiresAt"`
}

type SignedScheduleGrant struct {
	Payload   ScheduleGrantPayload `json:"payload"`
	Signature string               `json:"signature"`
	Alg       string               `json:"alg"`
}

type SignedJob struct {
	Payload       JobPayload           `json:"payload"`
	RawPayload    json.RawMessage      `json:"-"`
	Signature     string               `json:"signature"`
	Alg           string               `json:"alg"`
	ScheduleGrant *SignedScheduleGrant `json:"scheduleGrant,omitempty"`
}

// UnmarshalJSON preserves the exact raw JSON payload for canonical ECDSA verification
// and flexibly decodes `args` whether sent as a string slice or a structured JSON object
// (matching `packages/core/agentProtocol.ts`).
func (s *SignedJob) UnmarshalJSON(data []byte) error {
	var env struct {
		Payload       json.RawMessage      `json:"payload"`
		Signature     string               `json:"signature"`
		Alg           string               `json:"alg"`
		ScheduleGrant *SignedScheduleGrant `json:"scheduleGrant,omitempty"`
	}
	if err := json.Unmarshal(data, &env); err != nil {
		return err
	}
	s.RawPayload = env.Payload
	s.Signature = env.Signature
	s.Alg = env.Alg
	s.ScheduleGrant = env.ScheduleGrant

	var raw struct {
		V              *int            `json:"v"`
		JobID          string          `json:"jobId"`
		WorkspaceID    string          `json:"workspaceId"`
		WorkspaceKeyID string          `json:"workspaceKeyId"`
		ServerID       string          `json:"serverId"`
		Type           string          `json:"type"`
		Tool           string          `json:"tool"`
		Args           json.RawMessage `json:"args"`
		StdinLines     []string        `json:"stdinLines"`
		TimeoutSec     int             `json:"timeoutSec"`
		MaxOutputBytes int64           `json:"maxOutputBytes"`
		WorkflowID     string          `json:"workflowId"`
		RunID          string          `json:"runId"`
		NodeID         string          `json:"nodeId"`
		CancelJobID    string          `json:"cancelJobId"`
		TargetVersion  string          `json:"targetVersion"`
		Nonce          string          `json:"nonce"`
		IssuedAt       string          `json:"issuedAt"`
		ExpiresAt      string          `json:"expiresAt"`
	}
	if err := json.Unmarshal(env.Payload, &raw); err != nil {
		return err
	}

	p := JobPayload{
		V:              ProtocolVersion,
		JobID:          raw.JobID,
		WorkspaceID:    raw.WorkspaceID,
		WorkspaceKeyID: raw.WorkspaceKeyID,
		ServerID:       raw.ServerID,
		Type:           raw.Type,
		Tool:           raw.Tool,
		StdinLines:     raw.StdinLines,
		TimeoutSec:     raw.TimeoutSec,
		MaxOutputBytes: raw.MaxOutputBytes,
		WorkflowID:     raw.WorkflowID,
		RunID:          raw.RunID,
		NodeID:         raw.NodeID,
		CancelJobID:    raw.CancelJobID,
		TargetVersion:  raw.TargetVersion,
		Nonce:          raw.Nonce,
		IssuedAt:       raw.IssuedAt,
		ExpiresAt:      raw.ExpiresAt,
	}
	if raw.V != nil {
		p.V = *raw.V
	}

	// Decode `args` as either []string OR structured object from browser/TS protocol
	trimmedArgs := strings.TrimSpace(string(raw.Args))
	if trimmedArgs != "" && trimmedArgs != "null" {
		if strings.HasPrefix(trimmedArgs, "[") {
			var list []string
			if err := json.Unmarshal(raw.Args, &list); err != nil {
				return err
			}
			p.Args = list
		} else if strings.HasPrefix(trimmedArgs, "{") {
			var obj struct {
				Args             []string `json:"args"`
				StdinLines       []string `json:"stdinLines"`
				TimeoutSec       int      `json:"timeoutSec"`
				MaxOutputBytes   int64    `json:"maxOutputBytes"`
				Target           string   `json:"target"`
				TargetJobID      string   `json:"targetJobId"`
				Version          string   `json:"version"`
				Reinstall        bool     `json:"reinstall"`
				ConfirmUnmanaged bool     `json:"confirmUnmanaged"`
				CleanupLegacy    bool     `json:"cleanupLegacy"`
			}
			if err := json.Unmarshal(raw.Args, &obj); err != nil {
				return err
			}
			if len(obj.Args) > 0 {
				p.Args = obj.Args
			}
			if len(obj.StdinLines) > 0 && len(p.StdinLines) == 0 {
				p.StdinLines = obj.StdinLines
			}
			if obj.TimeoutSec > 0 && p.TimeoutSec == 0 {
				p.TimeoutSec = obj.TimeoutSec
			}
			if obj.MaxOutputBytes > 0 && p.MaxOutputBytes == 0 {
				p.MaxOutputBytes = obj.MaxOutputBytes
			}
			if obj.Target != "" && p.Tool == "" {
				p.Tool = obj.Target
			}
			if obj.TargetJobID != "" && p.CancelJobID == "" {
				p.CancelJobID = obj.TargetJobID
			}
			if obj.Version != "" && p.TargetVersion == "" {
				p.TargetVersion = obj.Version
			}
			if obj.Reinstall {
				p.Reinstall = true
			}
			if obj.ConfirmUnmanaged {
				p.ConfirmUnmanaged = true
			}
			if obj.CleanupLegacy {
				p.CleanupLegacy = true
			}
		}
	}

	s.Payload = p
	return nil
}

// CanonicalJSON produces deterministic, zero-whitespace JSON with recursively sorted object keys,
// matching `packages/core/agentProtocol.ts#canonicalJson`.
func CanonicalJSON(v any) (string, error) {
	raw, err := json.Marshal(v)
	if err != nil {
		return "", err
	}
	return CanonicalJSONRaw(raw)
}

// CanonicalJSONRaw canonicalizes an already-encoded JSON byte slice without struct field drift.
func CanonicalJSONRaw(raw []byte) (string, error) {
	var generic any
	dec := json.NewDecoder(strings.NewReader(string(raw)))
	dec.UseNumber()
	if err := dec.Decode(&generic); err != nil {
		return "", err
	}
	var sb strings.Builder
	if err := writeCanonical(&sb, generic); err != nil {
		return "", err
	}
	return sb.String(), nil
}

func writeCanonical(sb *strings.Builder, v any) error {
	switch val := v.(type) {
	case nil:
		sb.WriteString("null")
	case bool:
		if val {
			sb.WriteString("true")
		} else {
			sb.WriteString("false")
		}
	case json.Number:
		sb.WriteString(val.String())
	case string:
		b, err := json.Marshal(val)
		if err != nil {
			return err
		}
		sb.Write(b)
	case []any:
		sb.WriteByte('[')
		for i, elem := range val {
			if i > 0 {
				sb.WriteByte(',')
			}
			if err := writeCanonical(sb, elem); err != nil {
				return err
			}
		}
		sb.WriteByte(']')
	case map[string]any:
		keys := make([]string, 0, len(val))
		for k := range val {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		sb.WriteByte('{')
		first := true
		for _, k := range keys {
			if !first {
				sb.WriteByte(',')
			}
			first = false
			kb, _ := json.Marshal(k)
			sb.Write(kb)
			sb.WriteByte(':')
			if err := writeCanonical(sb, val[k]); err != nil {
				return err
			}
		}
		sb.WriteByte('}')
	default:
		b, err := json.Marshal(val)
		if err != nil {
			return err
		}
		sb.Write(b)
	}
	return nil
}

// NonceStore persists seen job nonces to prevent replay across agent restarts.
type NonceStore struct {
	mu      sync.Mutex
	path    string
	entries map[string]int64 // nonce -> unix seconds seen
}

func NewNonceStore(path string) *NonceStore {
	ns := &NonceStore{
		path:    path,
		entries: make(map[string]int64),
	}
	if path != "" {
		if raw, err := os.ReadFile(path); err == nil {
			_ = json.Unmarshal(raw, &ns.entries)
		}
	}
	return ns
}

// CheckAndRecord returns an error if nonce was already seen; otherwise records it and flushes to disk.
func (ns *NonceStore) CheckAndRecord(nonce string, now time.Time) error {
	ns.mu.Lock()
	defer ns.mu.Unlock()

	cutoff := now.Add(-NonceRetention).Unix()
	for k, ts := range ns.entries {
		if ts < cutoff {
			delete(ns.entries, k)
		}
	}
	if _, exists := ns.entries[nonce]; exists {
		return errors.New("replay detected: job nonce has already been executed")
	}
	ns.entries[nonce] = now.Unix()
	if ns.path != "" {
		_ = os.MkdirAll(filepath.Dir(ns.path), 0o700)
		if data, err := json.Marshal(ns.entries); err == nil {
			_ = os.WriteFile(ns.path, data, 0o600)
		}
	}
	return nil
}

// VerifySignedJob enforces cryptographic signature, server/workspace binding, expiry,
// max 10-minute lifetime, nonce replay protection, and optional ScheduleGrant validation.
func VerifySignedJob(
	pub *ecdsa.PublicKey,
	expectedWorkspaceID string,
	expectedServerID string,
	job *SignedJob,
	nonces *NonceStore,
	now time.Time,
) error {
	if job == nil {
		return errors.New("nil signed job")
	}
	if job.Alg != "ES256" {
		return fmt.Errorf("unsupported signature algorithm %q", job.Alg)
	}
	p := job.Payload
	if p.V != 0 && p.V != ProtocolVersion {
		return fmt.Errorf("unsupported job payload version %d", p.V)
	}
	if p.WorkspaceID != "" && p.WorkspaceID != expectedWorkspaceID {
		return errors.New("job workspaceId does not match enrolled workspace")
	}
	if p.WorkspaceID == "" && p.WorkspaceKeyID == "" {
		return errors.New("job missing workspaceId / workspaceKeyId")
	}
	if p.ServerID != expectedServerID {
		return errors.New("job serverId does not match this agent")
	}
	if len(p.Nonce) < 12 {
		return errors.New("job nonce too short")
	}

	issuedAt, err := time.Parse(time.RFC3339, p.IssuedAt)
	if err != nil {
		return fmt.Errorf("invalid issuedAt timestamp: %w", err)
	}
	expiresAt, err := time.Parse(time.RFC3339, p.ExpiresAt)
	if err != nil {
		return fmt.Errorf("invalid expiresAt timestamp: %w", err)
	}
	if now.After(expiresAt) {
		return errors.New("job has expired")
	}
	if issuedAt.After(now.Add(MaxClockSkew)) {
		return errors.New("job issuedAt is too far in the future")
	}
	if expiresAt.Sub(issuedAt) > MaxJobLifetime {
		return errors.New("job expiry window exceeds 10-minute maximum")
	}

	// Verify either direct user browser signature OR valid signed ScheduleGrant
	var canonical string
	if len(job.RawPayload) > 0 {
		canonical, err = CanonicalJSONRaw(job.RawPayload)
	} else {
		canonical, err = CanonicalJSON(p)
	}
	if err != nil {
		return fmt.Errorf("canonicalize job payload: %w", err)
	}
	directValid := agentcrypto.VerifyWorkspaceSignature(pub, canonical, job.Signature)
	if !directValid {
		if job.ScheduleGrant == nil {
			return errors.New("invalid workspace ECDSA signature on job")
		}
		if err := VerifyScheduleGrant(pub, expectedWorkspaceID, expectedServerID, job.ScheduleGrant, &p, now); err != nil {
			return fmt.Errorf("schedule grant verification failed: %w", err)
		}
	}

	if nonces != nil {
		if err := nonces.CheckAndRecord(p.Nonce, now); err != nil {
			return err
		}
	}
	return nil
}

func VerifyScheduleGrant(
	pub *ecdsa.PublicKey,
	expectedWorkspaceID string,
	expectedServerID string,
	grant *SignedScheduleGrant,
	job *JobPayload,
	now time.Time,
) error {
	if grant.Alg != "ES256" {
		return errors.New("unsupported schedule grant algorithm")
	}
	gp := grant.Payload
	if gp.WorkspaceID != expectedWorkspaceID || gp.ServerID != expectedServerID {
		return errors.New("schedule grant workspace or server mismatch")
	}
	exp, err := time.Parse(time.RFC3339, gp.ExpiresAt)
	if err != nil || now.After(exp) {
		return errors.New("schedule grant is expired")
	}
	if job.WorkflowID != "" && gp.WorkflowID != job.WorkflowID {
		return errors.New("schedule grant workflowId mismatch")
	}
	if job.Type != "tool_run" && job.Type != "health" {
		return errors.New("schedule grants only authorize tool_run and health jobs")
	}
	if job.Type == "tool_run" {
		allowed := false
		for _, t := range gp.AllowedTools {
			if t == job.Tool {
				allowed = true
				break
			}
		}
		if !allowed {
			return fmt.Errorf("tool %q is not authorized by schedule grant", job.Tool)
		}
	}
	canonicalGrant, err := CanonicalJSON(gp)
	if err != nil {
		return err
	}
	if !agentcrypto.VerifyWorkspaceSignature(pub, canonicalGrant, grant.Signature) {
		return errors.New("invalid workspace ECDSA signature on schedule grant")
	}
	return nil
}
