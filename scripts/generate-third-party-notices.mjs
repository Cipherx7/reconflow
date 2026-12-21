// SPDX-License-Identifier: AGPL-3.0-only
// Generates THIRD_PARTY_NOTICES.md from packages/recipes/catalog.ts + toolLicenses.ts + package.json.

import fs from 'node:fs';
import path from 'node:path';
import { TOOL_RECIPES } from '../packages/recipes/catalog.ts';
import { getToolLicenseMeta } from '../packages/recipes/toolLicenses.ts';

const ROOT = process.cwd();
const OUT_FILE = path.join(ROOT, 'THIRD_PARTY_NOTICES.md');
const CHECK = process.argv.includes('--check');

function render() {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const deps = Object.keys(pkg.dependencies ?? {}).sort();

  const flagged = [];
  const toolRows = TOOL_RECIPES.map((r) => {
    const lic = getToolLicenseMeta(r.tool);
    if (lic.commercialFlag) flagged.push({ tool: r.tool, ...lic });
    const link = lic.licenseUrl ? `[${lic.license}](${lic.licenseUrl})` : lic.license;
    return `| \`${r.tool}\` | ${link} | \`${lic.redistribution}\` | ${lic.flagReason ?? 'Permissive — safe to bundle'} |`;
  });

  const lines = [
    '# Third-Party Notices (Generated — DRAFT: needs legal review)',
    '',
    '> **Auto-generated** by `node scripts/generate-third-party-notices.mjs`. Do not edit manually.',
    '> Paid editions and commercial images **must not bundle** tools marked `downloaded-at-install`.',
    '',
    '## Flagged Tools Requiring Upstream Install or Special Attention',
    '',
    ...flagged.map((f) => `- **\`${f.tool}\` (${f.license}, \`${f.redistribution}\`):** ${f.flagReason}`),
    '',
    '## Reconnaissance Tool Recipes (33 CLI Tools)',
    '',
    '| Tool | License | Redistribution | Commercial Note |',
    '|---|---|---|---|',
    ...toolRows,
    '',
    '## Runtime npm Dependencies',
    '',
    '| Package | Version | Notice |',
    '|---|---|---|',
    ...deps.map((name) => {
      const ver = pkg.dependencies[name];
      const note =
        name === '@xyflow/react'
          ? 'MIT (maintainers ask for React Flow Pro subscription to remove attribution badge)'
          : 'See node_modules/' + name + '/LICENSE';
      return `| \`${name}\` | \`${ver}\` | ${note} |`;
    }),
    '',
  ];
  return lines.join('\n');
}

const content = render();
if (CHECK) {
  const current = fs.existsSync(OUT_FILE) ? fs.readFileSync(OUT_FILE, 'utf8') : '';
  if (current !== content) {
    console.error('THIRD_PARTY_NOTICES.md is out of date. Run: npm run notices:generate');
    process.exit(1);
  }
  console.log('OK: THIRD_PARTY_NOTICES.md matches recipe catalog and package.json.');
} else {
  fs.writeFileSync(OUT_FILE, content, 'utf8');
  console.log(`Generated ${OUT_FILE}`);
}
