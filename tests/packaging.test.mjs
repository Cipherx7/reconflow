// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { build } from 'vite';

test('frontend rebuild preserves separately packaged files', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'rf-web-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const folder = join(root, 'dist', 'other');
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, 'SHA256SUMS'), 'fixture');
  await writeFile(join(root, 'index.html'), '<p>Web fixture</p>');
  await build({ root, configFile: join(import.meta.dirname, '../vite.config.ts'), logLevel: 'error' });
  assert.equal(await readFile(join(folder, 'SHA256SUMS'), 'utf8'), 'fixture');
  assert.match(await readFile(join(root, 'dist/index.html'), 'utf8'), /Web fixture/);
});
