package selfupdate

import (
	"bufio"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

// Update downloads the specified release tarball/binary from baseURL, verifies its SHA-256
// against SHA256SUMS (mandatory) and optionally cosign if installed, then atomically replaces
// the currently running executable.
func Update(ctx context.Context, baseURL, targetVersion string) error {
	if targetVersion == "" {
		return errors.New("targetVersion is required")
	}
	if !strings.HasPrefix(targetVersion, "v") {
		targetVersion = "v" + targetVersion
	}
	assetName := fmt.Sprintf("reconflow-agent_linux_%s", runtime.GOARCH)
	releaseBase := strings.TrimRight(baseURL, "/") + "/agent-" + targetVersion

	client := &http.Client{Timeout: 60 * time.Second}
	tmpDir, err := os.MkdirTemp("", "reconflow-update-*")
	if err != nil {
		return err
	}
	defer os.RemoveAll(tmpDir)

	sumsPath := filepath.Join(tmpDir, "SHA256SUMS")
	if err := downloadFile(ctx, client, releaseBase+"/SHA256SUMS", sumsPath); err != nil {
		return fmt.Errorf("download SHA256SUMS: %w", err)
	}
	expectedHash, err := lookupChecksum(sumsPath, assetName)
	if err != nil {
		return err
	}

	binTmp := filepath.Join(tmpDir, assetName)
	if err := downloadFile(ctx, client, releaseBase+"/"+assetName, binTmp); err != nil {
		return fmt.Errorf("download agent binary: %w", err)
	}

	actualHash, err := sha256File(binTmp)
	if err != nil {
		return err
	}
	if !strings.EqualFold(actualHash, expectedHash) {
		return fmt.Errorf("checksum mismatch for %s: expected %s, got %s", assetName, expectedHash, actualHash)
	}

	// Optional cosign signature verification if cosign is present on the host
	if cosignBin, err := exec.LookPath("cosign"); err == nil {
		sigPath := filepath.Join(tmpDir, "SHA256SUMS.sig")
		certPath := filepath.Join(tmpDir, "SHA256SUMS.pem")
		if downloadFile(ctx, client, releaseBase+"/SHA256SUMS.sig", sigPath) == nil &&
			downloadFile(ctx, client, releaseBase+"/SHA256SUMS.pem", certPath) == nil {
			verifyCmd := exec.CommandContext(ctx, cosignBin, "verify-blob",
				"--signature", sigPath,
				"--certificate", certPath,
				"--certificate-oidc-issuer", "https://token.actions.githubusercontent.com",
				"--certificate-identity-regexp", "https://github.com/.+/reconflow/.+",
				sumsPath,
			)
			if out, err := verifyCmd.CombinedOutput(); err != nil {
				return fmt.Errorf("cosign verification failed: %s (%w)", string(out), err)
			}
		}
	}

	if err := os.Chmod(binTmp, 0o755); err != nil {
		return err
	}

	exePath, err := os.Executable()
	if err != nil {
		return err
	}
	exePath, _ = filepath.EvalSymlinks(exePath)

	stagedPath := exePath + ".new"
	if err := copyFile(binTmp, stagedPath, 0o755); err != nil {
		return fmt.Errorf("stage updated binary: %w", err)
	}
	if err := os.Rename(stagedPath, exePath); err != nil {
		_ = os.Remove(stagedPath)
		return fmt.Errorf("atomic swap failed: %w", err)
	}
	return nil
}

func downloadFile(ctx context.Context, client *http.Client, url, dest string) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return err
	}
	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("HTTP %d fetching %s", resp.StatusCode, url)
	}
	f, err := os.OpenFile(dest, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600)
	if err != nil {
		return err
	}
	defer f.Close()
	_, err = io.Copy(f, resp.Body)
	return err
}

func lookupChecksum(sumsPath, assetName string) (string, error) {
	f, err := os.Open(sumsPath)
	if err != nil {
		return "", err
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		fields := strings.Fields(sc.Text())
		if len(fields) >= 2 && strings.TrimPrefix(fields[1], "*") == assetName {
			return fields[0], nil
		}
	}
	return "", fmt.Errorf("asset %s not found in SHA256SUMS", assetName)
}

func sha256File(path string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

func copyFile(src, dst string, perm os.FileMode) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.OpenFile(dst, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, perm)
	if err != nil {
		return err
	}
	defer out.Close()
	if _, err := io.Copy(out, in); err != nil {
		return err
	}
	return out.Chmod(perm)
}
