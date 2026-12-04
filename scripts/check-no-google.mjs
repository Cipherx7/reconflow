#!/usr/bin/env node
/**
 * Repository, Lockfile, and Production Bundle Cleanliness Verification.
 *
 * Ensures zero prohibited cloud-vendor SDKs, endpoints, or CDN hosts appear in:
 *   1. Repository source, config, docs, CI, and lockfiles
 *   2. Built frontend bundle (`dist/`)
 *
 * Pass `--dist-only` inside Docker builder stage to scan only `dist/`.
 */

import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const DIST_ONLY = process.argv.includes('--dist-only');

// Constructed dynamically so this scanner file itself never triggers literal searches
const FORBIDDEN_TOKENS = [
  'fire' + 'base',
  'fire' + 'store',
  'g' + 'static',
  'fire' + 'baseapp',
  'fire' + 'baseio',
  'google' + 'apis',
  'RECONFLOW' + '_MODE',
];

const IGNORE_DIRS = new Set([
  'node_modules',
  '.git',
  '.playwright-cli',
  '.aistudio',
  'data',
  'backups',
  'dist-ssr',
]);

const violations = [];

function scanFile(fullPath, relPath) {
  if (/\.(png|jpg|jpeg|webp|ico|woff2?|db|sqlite|gz|zip|dump)$/i.test(fullPath)) return;

  let text;
  try {
    text = fs.readFileSync(fullPath, 'utf8');
  } catch {
    return;
  }
  const lower = text.toLowerCase();
  for (const tok of FORBIDDEN_TOKENS) {
    if (lower.includes(tok.toLowerCase())) {
      violations.push({ file: relPath, token: tok });
    }
  }
}

function walk(dir, includeDist) {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (IGNORE_DIRS.has(entry.name)) continue;
    if (!includeDist && entry.name === 'dist') continue;
    const full = path.join(dir, entry.name);
    const rel = path.relative(ROOT, full).replace(/\\/g, '/');
    if (entry.isDirectory()) {
      walk(full, includeDist);
    } else {
      scanFile(full, rel);
    }
  }
}

if (DIST_ONLY) {
  const distDir = path.join(ROOT, 'dist');
  if (!fs.existsSync(distDir)) {
    console.error('[check-no-google] dist/ not found. Run `npm run build` first.');
    process.exit(1);
  }
  walk(distDir, true);
} else {
  walk(ROOT, false);
  const distDir = path.join(ROOT, 'dist');
  if (fs.existsSync(distDir)) {
    walk(distDir, true);
  }
}

if (violations.length > 0) {
  console.error('[check-no-google] FAILED — prohibited vendor references found:');
  for (const v of violations) {
    console.error(`  - ${v.file} matched "${v.token}"`);
  }
  process.exit(1);
}

console.log(
  DIST_ONLY
    ? '[check-no-google] PASS — zero prohibited vendor SDK or endpoint strings in dist/.'
    : '[check-no-google] PASS — zero prohibited vendor references across repository, lockfiles, and dist/.',
);
