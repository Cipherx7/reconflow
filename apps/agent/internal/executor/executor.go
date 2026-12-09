package executor

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

type StreamCallbacks struct {
	OnStdout func(line string)
	OnStderr func(line string)
}

type RunResult struct {
	JobID      string   `json:"jobId"`
	ExitCode   int      `json:"exitCode"`
	DurationMs int64    `json:"durationMs"`
	Truncated  bool     `json:"truncated"`
	StderrTail []string `json:"stderrTail,omitempty"`
	Error      string   `json:"error,omitempty"`
}

type activeJob struct {
	pid    int
	cancel context.CancelFunc
}

type DetachedState struct {
	JobID     string `json:"jobId"`
	Binary    string `json:"binary"`
	PID       int    `json:"pid"`
	PGID      int    `json:"pgid"`
	LogPath   string `json:"logPath"`
	StartedAt string `json:"startedAt"`
}

// Executor runs allowlisted binaries directly via exec.Command (NEVER via a shell),
// isolating each job in its own process group and work directory, persisting PID/log
// metadata for crash recovery, and enforcing timeouts + output caps.
type Executor struct {
	stateDir string
	binDirs  []string
	mu       sync.Mutex
	active   map[string]*activeJob
}

func New(stateDir string) *Executor {
	home, _ := os.UserHomeDir()
	// Standard system & user locations come first so normal manual installs always win.
	// Legacy <stateDir>/bin stays at the end as a temporary fallback until Repair install runs.
	dirs := []string{
		"/usr/local/bin",
		"/usr/local/go/bin",
	}
	if home != "" {
		dirs = append(dirs,
			filepath.Join(home, "go", "bin"),
			filepath.Join(home, ".local", "bin"),
			filepath.Join(home, ".local", "go", "bin"),
		)
	}
	dirs = append(dirs, "/usr/bin", "/bin")
	if stateDir != "" {
		dirs = append(dirs, filepath.Join(stateDir, "bin"))
	}
	return &Executor{
		stateDir: stateDir,
		binDirs:  dirs,
		active:   make(map[string]*activeJob),
	}
}

func (e *Executor) ResolveBinary(name string) (string, error) {
	if strings.ContainsAny(name, `/\`) {
		return "", errors.New("binary name must not contain path separators")
	}
	for _, dir := range e.binDirs {
		cand := filepath.Join(dir, name)
		if st, err := os.Stat(cand); err == nil && !st.IsDir() && st.Mode()&0o111 != 0 {
			return cand, nil
		}
	}
	return exec.LookPath(name)
}

// RecoverDetachedJobs inspects persisted PID files after an agent restart and reports
// any still-running process groups so the operator/relay can re-attach or clean up.
func (e *Executor) RecoverDetachedJobs() []DetachedState {
	jobsDir := filepath.Join(e.stateDir, "jobs")
	entries, err := os.ReadDir(jobsDir)
	if err != nil {
		return nil
	}
	var recovered []DetachedState
	for _, ent := range entries {
		if !ent.IsDir() {
			continue
		}
		metaPath := filepath.Join(jobsDir, ent.Name(), "state.json")
		raw, err := os.ReadFile(metaPath)
		if err != nil {
			continue
		}
		var st DetachedState
		if err := json.Unmarshal(raw, &st); err != nil {
			continue
		}
		// Check if process group is still alive via signal 0
		if st.PID > 0 && syscall.Kill(st.PID, 0) == nil {
			recovered = append(recovered, st)
		}
	}
	return recovered
}

func (e *Executor) RunTool(
	parentCtx context.Context,
	jobID string,
	binary string,
	args []string,
	stdinLines []string,
	timeoutSec int,
	maxOutputBytes int64,
	cb StreamCallbacks,
) RunResult {
	started := time.Now()
	if timeoutSec <= 0 {
		timeoutSec = 300
	}
	if maxOutputBytes <= 0 {
		maxOutputBytes = 25 * 1024 * 1024
	}

	binPath, err := e.ResolveBinary(binary)
	if err != nil {
		return RunResult{
			JobID:      jobID,
			ExitCode:   127,
			DurationMs: time.Since(started).Milliseconds(),
			Error:      fmt.Sprintf("tool %q is not installed on this server (%v)", binary, err),
		}
	}

	workDir := filepath.Join(e.stateDir, "jobs", sanitizeID(jobID))
	if err := os.MkdirAll(workDir, 0o700); err != nil {
		return RunResult{JobID: jobID, ExitCode: 1, DurationMs: time.Since(started).Milliseconds(), Error: err.Error()}
	}
	logPath := filepath.Join(workDir, "output.log")
	logFile, _ := os.OpenFile(logPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600)
	defer func() {
		if logFile != nil {
			_ = logFile.Close()
		}
	}()

	ctx, cancel := context.WithTimeout(parentCtx, time.Duration(timeoutSec)*time.Second)
	defer cancel()

	// Direct exec.Command with explicit argument slice — NEVER invokes /bin/sh
	cmd := exec.Command(binPath, args...)
	cmd.Dir = workDir
	cmd.Env = e.buildSafeEnv()
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}

	if len(stdinLines) > 0 {
		cmd.Stdin = strings.NewReader(strings.Join(stdinLines, "\n") + "\n")
	}

	stdoutPipe, err := cmd.StdoutPipe()
	if err != nil {
		return RunResult{JobID: jobID, ExitCode: 1, DurationMs: time.Since(started).Milliseconds(), Error: err.Error()}
	}
	stderrPipe, err := cmd.StderrPipe()
	if err != nil {
		return RunResult{JobID: jobID, ExitCode: 1, DurationMs: time.Since(started).Milliseconds(), Error: err.Error()}
	}

	if err := cmd.Start(); err != nil {
		return RunResult{JobID: jobID, ExitCode: 1, DurationMs: time.Since(started).Milliseconds(), Error: err.Error()}
	}

	pid := cmd.Process.Pid
	_ = writeDetachedState(filepath.Join(workDir, "state.json"), DetachedState{
		JobID:     jobID,
		Binary:    binary,
		PID:       pid,
		PGID:      pid,
		LogPath:   logPath,
		StartedAt: started.UTC().Format(time.RFC3339),
	})

	e.mu.Lock()
	e.active[jobID] = &activeJob{pid: pid, cancel: cancel}
	e.mu.Unlock()
	defer func() {
		e.mu.Lock()
		delete(e.active, jobID)
		e.mu.Unlock()
		_ = os.Remove(filepath.Join(workDir, "state.json"))
	}()

	// Watch context cancellation/timeout -> SIGTERM then SIGKILL entire process group
	doneWatch := make(chan struct{})
	go func() {
		select {
		case <-ctx.Done():
			terminateProcessGroup(pid, 4*time.Second)
		case <-doneWatch:
		}
	}()

	var (
		totalBytes int64
		truncated  bool
		byteMu     sync.Mutex
		stderrTail []string
		wg         sync.WaitGroup
	)

	pump := func(r io.Reader, isStderr bool) {
		defer wg.Done()
		sc := bufio.NewScanner(r)
		sc.Buffer(make([]byte, 64*1024), 1024*1024)
		for sc.Scan() {
			line := sc.Text()
			byteMu.Lock()
			if totalBytes >= maxOutputBytes {
				truncated = true
				byteMu.Unlock()
				continue
			}
			totalBytes += int64(len(line) + 1)
			if logFile != nil {
				_, _ = logFile.WriteString(line + "\n")
			}
			if isStderr {
				stderrTail = append(stderrTail, line)
				if len(stderrTail) > 30 {
					stderrTail = stderrTail[len(stderrTail)-30:]
				}
			}
			byteMu.Unlock()

			if isStderr && cb.OnStderr != nil {
				cb.OnStderr(line)
			} else if !isStderr && cb.OnStdout != nil {
				cb.OnStdout(line)
			}
		}
	}

	wg.Add(2)
	go pump(stdoutPipe, false)
	go pump(stderrPipe, true)
	wg.Wait()

	waitErr := cmd.Wait()
	close(doneWatch)

	exitCode := 0
	errMsg := ""
	if waitErr != nil {
		var exitErr *exec.ExitError
		if errors.As(waitErr, &exitErr) {
			exitCode = exitErr.ExitCode()
		} else {
			exitCode = 1
		}
		if ctx.Err() == context.DeadlineExceeded {
			errMsg = fmt.Sprintf("job timed out after %ds", timeoutSec)
		} else if ctx.Err() == context.Canceled {
			errMsg = "job cancelled by operator"
		} else {
			errMsg = waitErr.Error()
		}
	}

	return RunResult{
		JobID:      jobID,
		ExitCode:   exitCode,
		DurationMs: time.Since(started).Milliseconds(),
		Truncated:  truncated,
		StderrTail: stderrTail,
		Error:      errMsg,
	}
}

func (e *Executor) CancelJob(jobID string) bool {
	e.mu.Lock()
	job, ok := e.active[jobID]
	e.mu.Unlock()
	if !ok {
		return false
	}
	job.cancel()
	terminateProcessGroup(job.pid, 3*time.Second)
	return true
}

func (e *Executor) buildSafeEnv() []string {
	pathVal := strings.Join(e.binDirs, ":")
	home, _ := os.UserHomeDir()
	if home == "" {
		home = e.stateDir
	}
	env := []string{
		"PATH=" + pathVal,
		"HOME=" + home,
		"LANG=C.UTF-8",
		"NO_COLOR=1",
	}
	for _, k := range []string{"HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "no_proxy"} {
		if v := os.Getenv(k); v != "" {
			env = append(env, k+"="+v)
		}
	}
	return env
}

func terminateProcessGroup(pid int, grace time.Duration) {
	if pid <= 0 {
		return
	}
	_ = syscall.Kill(-pid, syscall.SIGTERM)
	deadline := time.Now().Add(grace)
	for time.Now().Before(deadline) {
		if syscall.Kill(-pid, 0) != nil {
			return
		}
		time.Sleep(150 * time.Millisecond)
	}
	_ = syscall.Kill(-pid, syscall.SIGKILL)
}

func writeDetachedState(path string, st DetachedState) error {
	b, err := json.Marshal(st)
	if err != nil {
		return err
	}
	return os.WriteFile(path, b, 0o600)
}

func sanitizeID(id string) string {
	var b strings.Builder
	for _, r := range id {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '-' || r == '_' {
			b.WriteRune(r)
		}
	}
	if b.Len() == 0 {
		return strconv.FormatInt(time.Now().UnixNano(), 10)
	}
	return b.String()
}
