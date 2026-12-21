package relay

import (
	"context"
	"crypto/ecdsa"
	"crypto/ed25519"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"math/rand"
	"net/http"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"time"

	"github.com/gorilla/websocket"

	"github.com/reconflow/reconflow/apps/agent/internal/allowlist"
	"github.com/reconflow/reconflow/apps/agent/internal/config"
	agentcrypto "github.com/reconflow/reconflow/apps/agent/internal/crypto"
	"github.com/reconflow/reconflow/apps/agent/internal/executor"
	"github.com/reconflow/reconflow/apps/agent/internal/installer"
	"github.com/reconflow/reconflow/apps/agent/internal/protocol"
	"github.com/reconflow/reconflow/apps/agent/internal/selfupdate"
)

type bufferedFrame struct {
	Seq      int64             `json:"seq"`
	Envelope protocol.Envelope `json:"envelope"`
}

// Client maintains the outbound WSS connection to the ReconFlow relay, handles
// Ed25519 challenge-response auth, verifies browser ECDSA job signatures, executes
// allowlisted jobs, and buffers unacked log/result frames on disk across disconnects.
type Client struct {
	cfg          *config.Config
	agentPrivKey ed25519.PrivateKey
	workspacePub *ecdsa.PublicKey
	nonces       *protocol.NonceStore
	execMgr      *executor.Executor

	writeMu     sync.Mutex
	conn        *websocket.Conn
	outSeq      atomic.Int64
	bufferMu    sync.Mutex
	bufferPath  string
	unacked     []bufferedFrame
}

func NewClient(cfg *config.Config, agentPriv ed25519.PrivateKey, workspacePub *ecdsa.PublicKey) *Client {
	return &Client{
		cfg:          cfg,
		agentPrivKey: agentPriv,
		workspacePub: workspacePub,
		nonces:       protocol.NewNonceStore(filepath.Join(cfg.StateDir, "nonces.json")),
		execMgr:      executor.New(cfg.StateDir),
		bufferPath:   filepath.Join(cfg.StateDir, "outbox.json"),
	}
}

func (c *Client) Run(ctx context.Context) error {
	c.loadUnackedBuffer()
	recovered := c.execMgr.RecoverDetachedJobs()
	if len(recovered) > 0 {
		log.Printf("[agent] recovered %d running detached job(s) after restart", len(recovered))
	}

	backoff := 2 * time.Second
	const maxBackoff = 60 * time.Second

	for {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		err := c.connectAndServe(ctx)
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if err != nil {
			log.Printf("[agent] relay disconnected: %v", err)
		}
		// Jittered exponential backoff
		jitter := time.Duration(rand.Int63n(int64(backoff / 2)))
		sleepFor := backoff + jitter
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(sleepFor):
		}
		backoff *= 2
		if backoff > maxBackoff {
			backoff = maxBackoff
		}
	}
}

func (c *Client) connectAndServe(ctx context.Context) error {
	dialer := websocket.Dialer{
		Proxy:            http.ProxyFromEnvironment, // Supports HTTPS_PROXY / HTTP_PROXY
		HandshakeTimeout: 20 * time.Second,
	}
	conn, _, err := dialer.DialContext(ctx, c.cfg.RelayURL, nil)
	if err != nil {
		return fmt.Errorf("dial relay %s: %w", c.cfg.RelayURL, err)
	}
	conn.SetReadLimit(protocol.MaxMessageBytes)
	defer func() {
		c.writeMu.Lock()
		c.conn = nil
		c.writeMu.Unlock()
		_ = conn.Close()
	}()

	// Step 1: Send hello
	helloPayload, _ := json.Marshal(map[string]any{
		"serverId":     c.cfg.ServerID,
		"agentVersion": config.AgentVersion,
	})
	if err := writeEnvelopeDirect(conn, protocol.Envelope{
		V:        protocol.ProtocolVersion,
		Type:     "hello",
		ID:       fmt.Sprintf("hello-%d", time.Now().UnixNano()),
		ServerID: c.cfg.ServerID,
		Seq:      0,
		Ts:       time.Now().UTC().Format(time.RFC3339),
		Payload:  helloPayload,
	}); err != nil {
		return fmt.Errorf("send hello: %w", err)
	}

	// Step 2: Receive challenge
	_, msgBytes, err := conn.ReadMessage()
	if err != nil {
		return fmt.Errorf("read challenge: %w", err)
	}
	var chalEnv protocol.Envelope
	if err := json.Unmarshal(msgBytes, &chalEnv); err != nil || chalEnv.Type != "challenge" {
		return errors.New("expected challenge envelope from relay")
	}
	var chal struct {
		Nonce string `json:"nonce"`
	}
	if err := json.Unmarshal(chalEnv.Payload, &chal); err != nil || chal.Nonce == "" {
		return errors.New("malformed challenge nonce")
	}

	// Step 3: Sign challenge with Ed25519 private key & send auth
	sig := agentcrypto.SignChallenge(c.agentPrivKey, c.cfg.ServerID, chal.Nonce)
	authPayload, _ := json.Marshal(map[string]any{
		"signature": sig,
	})
	if err := writeEnvelopeDirect(conn, protocol.Envelope{
		V:        protocol.ProtocolVersion,
		Type:     "auth",
		ID:       chalEnv.ID,
		ServerID: c.cfg.ServerID,
		Seq:      0,
		Ts:       time.Now().UTC().Format(time.RFC3339),
		Payload:  authPayload,
	}); err != nil {
		return fmt.Errorf("send auth: %w", err)
	}

	// Step 4: Wait for auth_ok
	_, okBytes, err := conn.ReadMessage()
	if err != nil {
		return fmt.Errorf("read auth_ok: %w", err)
	}
	var okEnv protocol.Envelope
	if err := json.Unmarshal(okBytes, &okEnv); err != nil || okEnv.Type != "auth_ok" {
		return fmt.Errorf("relay authentication failed (type=%s)", okEnv.Type)
	}

	c.writeMu.Lock()
	c.conn = conn
	c.writeMu.Unlock()

	log.Printf("[agent] authenticated with relay (serverId=%s)", c.cfg.ServerID)

	// Flush any disk-buffered unacked frames from before reconnect
	c.flushUnackedFrames()

	// Read loop
	for {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		_, raw, err := conn.ReadMessage()
		if err != nil {
			return err
		}
		var env protocol.Envelope
		if err := json.Unmarshal(raw, &env); err != nil {
			continue
		}
		switch env.Type {
		case "ping":
			c.sendVolatile("pong", env.ID, env.Payload)
		case "job_ack":
			var ack struct {
				AckSeq int64 `json:"ackSeq"`
			}
			if json.Unmarshal(env.Payload, &ack) == nil && ack.AckSeq > 0 {
				c.ackSequence(ack.AckSeq)
			}
		case "job":
			var signed protocol.SignedJob
			if err := json.Unmarshal(env.Payload, &signed); err != nil {
				c.sendJobError(env.ID, "malformed signed job payload")
				continue
			}
			go c.handleSignedJob(ctx, &signed)
		case "error":
			var errBody struct {
				Code    string `json:"code"`
				Message string `json:"message"`
			}
			_ = json.Unmarshal(env.Payload, &errBody)
			log.Printf("[agent] relay error (%s): %s", errBody.Code, errBody.Message)
			if errBody.Code == "REVOKED" {
				return errors.New("agent key revoked by workspace operator")
			}
		}
	}
}

func (c *Client) handleSignedJob(ctx context.Context, signed *protocol.SignedJob) {
	jobID := signed.Payload.JobID
	if err := protocol.VerifySignedJob(c.workspacePub, c.cfg.WorkspaceID, c.cfg.ServerID, signed, c.nonces, time.Now().UTC()); err != nil {
		c.sendJobError(jobID, "signature/policy verification failed: "+err.Error())
		return
	}
	if err := allowlist.ValidateJob(&signed.Payload, c.cfg.Mode); err != nil {
		c.sendJobError(jobID, "allowlist rejected job: "+err.Error())
		return
	}

	// Acknowledge job receipt
	c.sendVolatile("job_ack", jobID, mustJSON(map[string]any{"jobId": jobID}))

	started := time.Now()
	p := signed.Payload

	switch p.Type {
	case "health":
		c.sendReliable("result", jobID, map[string]any{
			"jobId":      jobID,
			"exitCode":   0,
			"durationMs": time.Since(started).Milliseconds(),
			"data":       installer.DetectSystemFacts(),
		})
	case "system_info":
		facts := installer.DetectSystemFacts()
		facts["tools"] = installer.DetectTools(c.execMgr, c.cfg.StateDir)
		facts["dependencies"] = installer.DetectDependencies(c.cfg.StateDir)
		if c.cfg.Mode == "toolbox" {
			facts["isBuiltinToolbox"] = true
			facts["toolboxImage"] = c.cfg.ToolboxImage
			facts["toolboxAllowRawSockets"] = c.cfg.ToolboxAllowRawSockets
			facts["toolboxAllowInternalTargets"] = c.cfg.ToolboxAllowInternalTargets
			if tm := installer.LoadEmbeddedToolboxManifest(); tm != nil {
				facts["toolboxManifest"] = tm
			}
		}
		c.sendReliable("result", jobID, map[string]any{
			"jobId":      jobID,
			"exitCode":   0,
			"durationMs": time.Since(started).Milliseconds(),
			"data":       facts,
		})
	case "tool_install", "tool_update":
		forceReinstall := p.Type == "tool_update" || p.Reinstall
		err := installer.InstallTool(ctx, c.cfg, p.Tool, forceReinstall, func(stream, line string) {
			c.sendReliable("log", jobID, map[string]any{"jobId": jobID, "stream": stream, "line": line})
		})
		if err != nil {
			c.sendReliable("result", jobID, map[string]any{
				"jobId":      jobID,
				"exitCode":   1,
				"durationMs": time.Since(started).Milliseconds(),
				"error":      err.Error(),
			})
			return
		}
		c.sendReliable("result", jobID, map[string]any{
			"jobId":      jobID,
			"exitCode":   0,
			"durationMs": time.Since(started).Milliseconds(),
			"data":       map[string]any{"tools": installer.DetectTools(c.execMgr, c.cfg.StateDir)},
		})
	case "tool_uninstall":
		err := installer.UninstallTool(ctx, c.cfg, p.Tool, p.ConfirmUnmanaged, func(stream, line string) {
			c.sendReliable("log", jobID, map[string]any{"jobId": jobID, "stream": stream, "line": line})
		})
		if err != nil {
			c.sendReliable("result", jobID, map[string]any{
				"jobId":      jobID,
				"exitCode":   1,
				"durationMs": time.Since(started).Milliseconds(),
				"error":      err.Error(),
			})
			return
		}
		c.sendReliable("result", jobID, map[string]any{
			"jobId":      jobID,
			"exitCode":   0,
			"durationMs": time.Since(started).Milliseconds(),
			"data":       map[string]any{"tools": installer.DetectTools(c.execMgr, c.cfg.StateDir)},
		})
	case "tool_repair":
		repaired, err := installer.RepairLegacyTools(ctx, c.cfg, p.CleanupLegacy, func(stream, line string) {
			c.sendReliable("log", jobID, map[string]any{"jobId": jobID, "stream": stream, "line": line})
		})
		if err != nil {
			c.sendReliable("result", jobID, map[string]any{
				"jobId":      jobID,
				"exitCode":   1,
				"durationMs": time.Since(started).Milliseconds(),
				"error":      err.Error(),
			})
			return
		}
		c.sendReliable("result", jobID, map[string]any{
			"jobId":      jobID,
			"exitCode":   0,
			"durationMs": time.Since(started).Milliseconds(),
			"data": map[string]any{
				"repaired": repaired,
				"tools":    installer.DetectTools(c.execMgr, c.cfg.StateDir),
			},
		})
	case "nuclei_templates_update":
		err := installer.UpdateNucleiTemplates(ctx, c.cfg, func(stream, line string) {
			c.sendReliable("log", jobID, map[string]any{"jobId": jobID, "stream": stream, "line": line})
		})
		exitCode := 0
		errMsg := ""
		if err != nil {
			exitCode = 1
			errMsg = err.Error()
		}
		c.sendReliable("result", jobID, map[string]any{
			"jobId":      jobID,
			"exitCode":   exitCode,
			"durationMs": time.Since(started).Milliseconds(),
			"error":      errMsg,
		})
	case "cancel":
		cancelled := c.execMgr.CancelJob(p.CancelJobID)
		c.sendReliable("result", jobID, map[string]any{
			"jobId":      jobID,
			"exitCode":   0,
			"durationMs": time.Since(started).Milliseconds(),
			"data":       map[string]any{"cancelled": cancelled, "targetJobId": p.CancelJobID},
		})
	case "agent_update":
		if !c.cfg.AllowSelfUpdate {
			c.sendJobError(jobID, "self-update is disabled in agent config")
			return
		}
		err := selfupdate.Update(ctx, c.cfg.AgentReleaseBaseURL, p.TargetVersion)
		if err != nil {
			c.sendJobError(jobID, "self-update failed: "+err.Error())
			return
		}
		c.sendReliable("result", jobID, map[string]any{
			"jobId":      jobID,
			"exitCode":   0,
			"durationMs": time.Since(started).Milliseconds(),
			"data":       map[string]any{"updatedTo": p.TargetVersion},
		})
	case "tool_run":
		runArgs := append([]string(nil), p.Args...)
		if c.cfg.Mode == "toolbox" {
			candidates := append([]string(nil), p.StdinLines...)
			for _, a := range runArgs {
				if len(a) > 0 && a[0] != '-' {
					candidates = append(candidates, a)
				}
			}
			if err := allowlist.ValidateToolboxTargets(candidates, c.cfg.ToolboxAllowInternalTargets); err != nil {
				c.sendReliable("result", jobID, map[string]any{
					"jobId":      jobID,
					"exitCode":   1,
					"durationMs": time.Since(started).Milliseconds(),
					"error":      err.Error(),
				})
				return
			}
			if !c.cfg.ToolboxAllowRawSockets {
				if p.Tool == "nmap" {
					hasScanType := false
					for i, a := range runArgs {
						if a == "-sS" || a == "-sU" || a == "-sA" || a == "-sF" || a == "-sN" || a == "-sX" {
							runArgs[i] = "-sT"
							hasScanType = true
						} else if a == "-sT" {
							hasScanType = true
						}
					}
					if !hasScanType {
						runArgs = append([]string{"-sT"}, runArgs...)
					}
				} else if p.Tool == "naabu" {
					hasScanType := false
					for i, a := range runArgs {
						if (a == "-scan-type" || a == "-s") && i+1 < len(runArgs) {
							runArgs[i+1] = "c"
							hasScanType = true
						}
					}
					if !hasScanType {
						runArgs = append([]string{"-scan-type", "c"}, runArgs...)
					}
				}
			}
		}
		res := c.execMgr.RunTool(ctx, jobID, p.Tool, runArgs, p.StdinLines, p.TimeoutSec, p.MaxOutputBytes, executor.StreamCallbacks{
			OnStdout: func(line string) {
				c.sendReliable("log", jobID, map[string]any{"jobId": jobID, "stream": "stdout", "line": line})
			},
			OnStderr: func(line string) {
				c.sendReliable("log", jobID, map[string]any{"jobId": jobID, "stream": "stderr", "line": line})
			},
		})
		c.sendReliable("result", jobID, res)
	}
}

func (c *Client) sendVolatile(msgType, id string, payload json.RawMessage) {
	env := protocol.Envelope{
		V:        protocol.ProtocolVersion,
		Type:     msgType,
		ID:       id,
		ServerID: c.cfg.ServerID,
		Seq:      0,
		Ts:       time.Now().UTC().Format(time.RFC3339),
		Payload:  payload,
	}
	c.writeMu.Lock()
	defer c.writeMu.Unlock()
	if c.conn != nil {
		_ = writeEnvelopeDirect(c.conn, env)
	}
}

func (c *Client) sendJobError(jobID, message string) {
	c.sendVolatile("error", jobID, mustJSON(map[string]any{
		"jobId":   jobID,
		"message": message,
	}))
}

func (c *Client) sendReliable(msgType, id string, payload any) {
	seq := c.outSeq.Add(1)
	env := protocol.Envelope{
		V:        protocol.ProtocolVersion,
		Type:     msgType,
		ID:       id,
		ServerID: c.cfg.ServerID,
		Seq:      seq,
		Ts:       time.Now().UTC().Format(time.RFC3339),
		Payload:  mustJSON(payload),
	}

	c.bufferMu.Lock()
	c.unacked = append(c.unacked, bufferedFrame{Seq: seq, Envelope: env})
	if len(c.unacked) > 5000 {
		c.unacked = c.unacked[len(c.unacked)-5000:]
	}
	c.persistUnackedBufferLocked()
	c.bufferMu.Unlock()

	c.writeMu.Lock()
	defer c.writeMu.Unlock()
	if c.conn != nil {
		_ = writeEnvelopeDirect(c.conn, env)
	}
}

func (c *Client) ackSequence(ackSeq int64) {
	c.bufferMu.Lock()
	defer c.bufferMu.Unlock()
	kept := c.unacked[:0]
	for _, f := range c.unacked {
		if f.Seq > ackSeq {
			kept = append(kept, f)
		}
	}
	c.unacked = kept
	c.persistUnackedBufferLocked()
}

func (c *Client) flushUnackedFrames() {
	c.bufferMu.Lock()
	snapshot := append([]bufferedFrame(nil), c.unacked...)
	c.bufferMu.Unlock()

	c.writeMu.Lock()
	defer c.writeMu.Unlock()
	if c.conn == nil {
		return
	}
	for _, f := range snapshot {
		if err := writeEnvelopeDirect(c.conn, f.Envelope); err != nil {
			return
		}
	}
}

func (c *Client) loadUnackedBuffer() {
	raw, err := os.ReadFile(c.bufferPath)
	if err != nil {
		return
	}
	var frames []bufferedFrame
	if json.Unmarshal(raw, &frames) == nil {
		c.unacked = frames
		var maxSeq int64
		for _, f := range frames {
			if f.Seq > maxSeq {
				maxSeq = f.Seq
			}
		}
		c.outSeq.Store(maxSeq)
	}
}

func (c *Client) persistUnackedBufferLocked() {
	if c.bufferPath == "" {
		return
	}
	_ = os.MkdirAll(filepath.Dir(c.bufferPath), 0o700)
	if data, err := json.Marshal(c.unacked); err == nil {
		_ = os.WriteFile(c.bufferPath, data, 0o600)
	}
}

func writeEnvelopeDirect(conn *websocket.Conn, env protocol.Envelope) error {
	b, err := json.Marshal(env)
	if err != nil {
		return err
	}
	return conn.WriteMessage(websocket.TextMessage, b)
}

func mustJSON(v any) json.RawMessage {
	b, _ := json.Marshal(v)
	return b
}
