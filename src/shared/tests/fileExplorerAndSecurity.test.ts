// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import Database from 'better-sqlite3';
import {
  FileExplorerStore,
  buildVirtualTree,
  hasRawSecretPattern,
  redactSecretsInArtifactText,
  resolveConfinedArtifactPath,
  sanitizeZipEntryName,
} from '../../server/explorer/fileExplorer';

test('File explorer: path traversal, absolute paths, null bytes, and symlinks are rejected', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'rf-exp-'));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'rf-out-'));
  try {
    const insideFile = path.join(base, 'run1', 'subs.txt');
    fs.mkdirSync(path.dirname(insideFile), { recursive: true });
    fs.writeFileSync(insideFile, 'api.example.com\n', 'utf8');

    const outsideFile = path.join(outside, 'secret.txt');
    fs.writeFileSync(outsideFile, 'TOPSECRET', 'utf8');

    // Valid relative path succeeds
    assert.equal(resolveConfinedArtifactPath(base, 'run1/subs.txt'), path.resolve(insideFile));

    // Reject traversal, absolute, null byte
    assert.throws(() => resolveConfinedArtifactPath(base, '../secret.txt'));
    assert.throws(() => resolveConfinedArtifactPath(base, 'run1/../../secret.txt'));
    assert.throws(() => resolveConfinedArtifactPath(base, '/etc/passwd'));
    assert.throws(() => resolveConfinedArtifactPath(base, 'run1/subs.txt\0.jpg'));

    // Reject symlink pointing outside (and symlinks in general)
    const linkPath = path.join(base, 'evil-link.txt');
    fs.symlinkSync(outsideFile, linkPath);
    assert.throws(() => resolveConfinedArtifactPath(base, 'evil-link.txt'));
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test('File explorer: secret redaction and zip entry sanitization work', () => {
  const fakeAws = 'AKIA' + 'IOSFODNN7EXAMPLE';
  const fakeGh = 'ghp_' + '1234567890abcdefghijklmnopqrstuvwxyz1234';
  const fakeRzp = 'rzp_live_' + '1234567890abcd';
  const sample = [`AWS=${fakeAws}`, `GH=${fakeGh}`, `RZP=${fakeRzp}`].join('\n');

  assert.equal(hasRawSecretPattern(sample), true);
  const { sanitized, redactedCount } = redactSecretsInArtifactText(sample);
  assert.equal(redactedCount, 3);
  assert.equal(hasRawSecretPattern(sanitized), false);
  assert.ok(!sanitized.includes(fakeAws));

  assert.equal(sanitizeZipEntryName('/../../etc/passwd'), 'etc/passwd');
  assert.equal(sanitizeZipEntryName('..\\run\\out:file?.txt'), 'run/out_file_.txt');
});

test('File explorer: workspace isolation, storage cap skips without deleting, and virtual tree builds', () => {
  const rawDb = new Database(':memory:');
  try {
    const store = new FileExplorerStore(rawDb);
    const fakeAws = 'AKIA' + 'IOSFODNN7EXAMPLE';
    const first = store.indexArtifact({
      workspaceId: 'ws_alpha',
      workflowId: 'wf_1',
      workflowName: 'Acme Recon',
      runId: 'run_1',
      runDate: '2026-06-01',
      nodeId: 'n1',
      nodeName: 'subfinder',
      kind: 'parsed',
      name: 'subdomains.txt',
      contentType: 'text/plain',
      storageLocation: 'reconflow',
      contentText: `api.acme.example\n${fakeAws}\n`,
      storageLimitBytes: 100,
    });
    assert.equal(first.skippedForStorageCap, false);
    assert.equal(first.artifact.storageLocation, 'reconflow');

    // Secret must be redacted inside stored text
    const stored = store.getArtifactContent('ws_alpha', first.artifact.id);
    assert.ok(stored && stored.content && !stored.content.includes(fakeAws));

    // Cross-workspace read returns null
    assert.equal(store.getById('ws_beta', first.artifact.id), null);
    assert.equal(store.getArtifactContent('ws_beta', first.artifact.id), null);

    // Second file exceeds storage cap -> skipped to metadata-only (`server`), first file NOT deleted
    const second = store.indexArtifact({
      workspaceId: 'ws_alpha',
      workflowId: 'wf_1',
      workflowName: 'Acme Recon',
      runId: 'run_1',
      runDate: '2026-06-01',
      nodeId: 'n2',
      nodeName: 'httpx',
      kind: 'parsed',
      name: 'urls.txt',
      contentType: 'text/plain',
      storageLocation: 'reconflow',
      contentText: 'x'.repeat(200),
      storageLimitBytes: 100,
    });
    assert.equal(second.skippedForStorageCap, true);
    assert.equal(second.artifact.storageLocation, 'server');
    assert.ok(store.getById('ws_alpha', first.artifact.id) !== null);

    const tree = buildVirtualTree([first.artifact, second.artifact], 'Acme Recon');
    assert.equal(tree.type, 'folder');
    assert.equal(tree.fileCount, 2);

    const bundle = store.buildFolderBundleManifest('ws_alpha', [first.artifact.id, second.artifact.id]);
    assert.equal(bundle.files.length, 2);
    assert.ok(bundle.manifestJson.includes('subdomains.txt'));
  } finally {
    rawDb.close();
  }
});

test('File explorer: pagination & query stay fast with 10,000 indexed rows', () => {
  const rawDb = new Database(':memory:');
  try {
    const store = new FileExplorerStore(rawDb);
    const insertStmt = rawDb.prepare(`
      INSERT INTO workflow_artifacts (
        id, workspace_id, workflow_id, workflow_name, run_id, run_date, node_id, node_name,
        kind, name, virtual_path, content_type, size_bytes, sha256, storage_location,
        server_id, server_name, encrypted, content_text, removed_by_retention, created_at
      ) VALUES (?, 'ws_perf', 'wf_perf', 'Perf WF', ?, '2026-06-01', 'n1', 'subfinder',
        'parsed', ?, ?, 'text/plain', 120, 'abc', 'reconflow', NULL, NULL, 0, 'host.example.com', 0, ?)
    `);
    const tx = rawDb.transaction(() => {
      for (let i = 0; i < 10_000; i++) {
        const name = i === 9999 ? 'needle-target.json' : `file-${i}.txt`;
        insertStmt.run(
          `art_${i}`,
          `run_${Math.floor(i / 20)}`,
          name,
          `/Perf WF/runs/2026-06-01 run_${Math.floor(i / 20)}/subfinder/${name}`,
          `2026-06-01T00:00:${String(i % 60).padStart(2, '0')}.000Z`,
        );
      }
    });
    tx();

    const page1 = store.queryArtifacts({
      workspaceId: 'ws_perf',
      workflowId: 'wf_perf',
      page: 1,
      pageSize: 50,
    });
    assert.equal(page1.total, 10_000);
    assert.equal(page1.items.length, 50);
    assert.ok(page1.queryTimeMs < 500, `Expected <500ms, got ${page1.queryTimeMs}ms`);

    const search = store.queryArtifacts({
      workspaceId: 'ws_perf',
      workflowId: 'wf_perf',
      search: 'needle-target',
    });
    assert.equal(search.total, 1);
    assert.equal(search.items[0]!.name, 'needle-target.json');
  } finally {
    rawDb.close();
  }
});
