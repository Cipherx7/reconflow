// SPDX-License-Identifier: AGPL-3.0-only
// CLI: `npx tsx scripts/reconflow-license-cli.ts status`

import { parseLicensePublicKeysEnv, verifyLicenseKey } from '../packages/license/index.ts';

const cmd = process.argv[2] || 'status';
if (cmd !== 'status') {
  console.error('Usage: reconflow license status');
  process.exit(1);
}

const token = process.env.RECONFLOW_LICENSE_KEY ?? '';
const keys = parseLicensePublicKeysEnv(process.env.LICENSE_PUBLIC_KEYS);
const result = verifyLicenseKey(token, keys);

console.log(
  JSON.stringify(
    {
      status: result.status,
      valid: result.valid,
      inGrace: result.inGrace,
      kid: result.kid,
      plan: result.claims?.plan ?? 'community',
      customer: result.claims?.customer ?? null,
      seats: result.claims?.seats ?? 1,
      expiresAt: result.claims?.expiresAt ?? null,
      graceEndsAt: result.graceEndsAt,
      reason: result.reason ?? null,
    },
    null,
    2,
  ),
);
process.exit(result.status === 'invalid' ? 2 : 0);
