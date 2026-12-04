#!/usr/bin/env node
/**
 * ReconFlow Open-Source Secret & Private-Identifier Scanner.
 * Fails with exit code 1 if any real secrets, private keys, service accounts,
 * `.master.key`, or cloud credential identifiers are present in the repo.
 */

import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const IGNORE_DIRS = new Set([
  'node_modules',
  'dist',
  '.git',
  '.playwright-cli',
  '.aistudio',
  'data',
  '.next',
]);

const FORBIDDEN_FILES = [
  '.master.key',
  '.env',
  '.env.local',
  '.env.production',
  'service-account.json',
  'serviceAccountKey.json',
];

const PATTERNS = [
  { name: 'Cloud API key (AIza...)', re: /AIza[0-9A-Za-z_-]{35}/g },
  {
    name: 'Private key PEM block',
    re: /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----[\r\n]+[A-Za-z0-9+/=\r\n]{40,}-----END (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/g,
  },
  { name: 'Service account private_key_id', re: /"private_key_id"\s*:\s*"[a-f0-9]{20,}"/g },
  { name: 'Hardcoded ReconFlow 64-hex master key', re: /RECONFLOW_MASTER_KEY=[a-f0-9]{64}/g },
  { name: 'Hardcoded cloud project ID', re: /gen-lang-client-[0-9]+/g },
  { name: 'OAuth client ID', re: /[0-9]{10,}-[a-z0-9]{20,}\.apps\.googleusercontent\.com/g },
  { name: 'GitHub Personal Access Token', re: /gh[pousr]_[A-Za-z0-9_]{30,}/g },
];

const violations = [];

for (const forbidden of FORBIDDEN_FILES) {
  const p = path.join(ROOT, forbidden);
  if (fs.existsSync(p)) {
    violations.push({ file: forbidden, rule: 'Forbidden local secret/config file present in repo root' });
  }
}

function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (IGNORE_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    const rel = path.relative(ROOT, full);
    if (entry.isDirectory()) {
      walk(full);
      continue;
    }
    if (/\.(png|jpg|jpeg|webp|ico|woff2?|db|sqlite|gz|zip|dump)$/i.test(entry.name)) continue;
    if (rel === 'scripts/check-secrets.mjs') continue;

    let content;
    try {
      content = fs.readFileSync(full, 'utf8');
    } catch {
      continue;
    }
    for (const pat of PATTERNS) {
      pat.re.lastIndex = 0;
      if (pat.re.test(content)) {
        if (rel.endsWith('.test.ts') && pat.name === 'Private key PEM block') continue;
        violations.push({ file: rel, rule: pat.name });
      }
    }
  }
}

walk(ROOT);

if (violations.length > 0) {
  console.error('\n[check-secrets] FAILED — potential secrets or private identifiers found:');
  for (const v of violations) {
    console.error(`  - ${v.file}: ${v.rule}`);
  }
  process.exit(1);
}

console.log('[check-secrets] PASS — no secrets, private keys, or live cloud identifiers found.');
