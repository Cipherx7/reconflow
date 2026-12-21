// SPDX-License-Identifier: AGPL-3.0-only
// Generates an Ed25519 license signing keypair and prints where each value belongs.

import { generateLicenseKeyPair } from '../packages/license/index.ts';

const kid = process.argv[2] || `rf-${new Date().getUTCFullYear()}-01`;
const pair = generateLicenseKeyPair(kid);

console.log('=== ReconFlow License Signing Keypair Generated ===');
console.log(`Key ID (kid): ${pair.kid}\n`);
console.log('# 1. VENDOR BILLING SERVICE ONLY (SECRET — NEVER COMMIT OR PUT IN BROWSER):');
console.log(`LICENSE_SIGNING_PRIVATE_KEY=${JSON.stringify(pair.privateKeyPem)}\n`);
console.log('# 2. APP / SELF-HOST VERIFICATION (PUBLIC — SAFE TO EMBED):');
console.log(`LICENSE_PUBLIC_KEYS=${JSON.stringify(JSON.stringify({ [pair.kid]: pair.publicKeyPem }))}\n`);
console.log('# To rotate keys: add the new kid alongside the old kid in LICENSE_PUBLIC_KEYS,');
console.log('# start signing new keys with the new private key, and retire the old kid after expiry.');
