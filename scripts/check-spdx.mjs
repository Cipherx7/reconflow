// SPDX-License-Identifier: AGPL-3.0-only
// Verifies SPDX license headers on open-core/ee modules and enforces the ee/ import boundary.

import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const SCAN_DIRS = ['packages/entitlements', 'packages/billing', 'packages/license', 'ee', 'src/server/explorer', 'src/server/orgs', 'src/server/billing'];
const CODE_EXT = new Set(['.ts', '.tsx', '.js', '.mjs', '.cjs', '.go']);

const ALLOWED_EE_BRIDGE = path.normalize('packages/entitlements/eeBridge.ts');

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (CODE_EXT.has(path.extname(entry.name))) out.push(full);
  }
  return out;
}

const errors = [];

// 1. Check SPDX headers on open-core & ee files
for (const relDir of SCAN_DIRS) {
  for (const full of walk(path.join(ROOT, relDir))) {
    const rel = path.relative(ROOT, full);
    const head = fs.readFileSync(full, 'utf8').slice(0, 400);
    const isEe = rel.startsWith('ee' + path.sep);
    const expected = isEe ? 'SPDX-License-Identifier: LicenseRef-ReconFlow-Enterprise' : 'SPDX-License-Identifier: AGPL-3.0-only';
    if (!head.includes(expected)) {
      errors.push(`[SPDX] ${rel} missing "${expected}"`);
    }
  }
}

// 2. Enforce strict ee/ import boundary: NO core file may import from ee/ except eeBridge.ts
const coreRoots = ['src', 'packages', 'scripts', 'server.ts'];
const importRe = /(?:from\s+['"]([^'"]*(?:\.\.\/|\/|^)ee(?:\/[^'"]*)?)['"]|import\s*\(\s*['"]([^'"]*(?:\.\.\/|\/|^)ee(?:\/[^'"]*)?)['"]\s*\))/g;

for (const entry of coreRoots) {
  const fullEntry = path.join(ROOT, entry);
  const files = fs.existsSync(fullEntry) && fs.statSync(fullEntry).isDirectory()
    ? walk(fullEntry)
    : fs.existsSync(fullEntry)
      ? [fullEntry]
      : [];

  for (const full of files) {
    const rel = path.normalize(path.relative(ROOT, full));
    if (rel === ALLOWED_EE_BRIDGE) continue;
    const text = fs.readFileSync(full, 'utf8');
    let m;
    while ((m = importRe.exec(text)) !== null) {
      const spec = m[1] || m[2] || '';
      if (spec.includes('/ee') || spec === 'ee' || spec.startsWith('ee/') || spec.startsWith('../ee')) {
        errors.push(`[BOUNDARY] Core file ${rel} imports from ee/ ("${spec}"). Route through packages/entitlements/eeBridge.ts instead.`);
      }
    }
  }
}

if (errors.length > 0) {
  console.error('SPDX / ee/ boundary check failed:\n' + errors.map((e) => `  - ${e}`).join('\n'));
  process.exit(1);
}

console.log('OK: SPDX headers and ee/ import boundary checks passed.');
