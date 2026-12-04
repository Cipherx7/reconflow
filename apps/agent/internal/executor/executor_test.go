package executor

import (
	"context"
	"testing"
)

func TestExecutorRejectsPathTraversalBinary(t *testing.T) {
	e := New(t.TempDir())
	if _, err := e.ResolveBinary("../../bin/sh"); err == nil {
		t.Fatal("expected path traversal binary name to be rejected")
	}
}

func TestExecutorHandlesMissingBinaryGracefully(t *testing.T) {
	e := New(t.TempDir())
	res := e.RunTool(context.Background(), "job-missing", "nonexistent_recon_bin_xyz", nil, nil, 5, 1024, StreamCallbacks{})
	if res.ExitCode != 127 {
		t.Fatalf("expected exitCode 127 for missing binary, got %d", res.ExitCode)
	}
}
