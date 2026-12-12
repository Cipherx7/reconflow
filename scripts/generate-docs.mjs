#!/usr/bin/env node
/**
 * Generates deterministic Markdown documentation for all ReconFlow node manifests
 * (/docs/tools/<id>.md), all built-in workflow templates (/docs/templates/<id>.md),
 * the /docs/README.md catalog index, and /apps/landing/src/generatedCatalog.ts.
 *
 * Run via: npx tsx scripts/generate-docs.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ALL_NODE_MANIFESTS } from '../packages/nodes/registry.ts';
import { PALETTE_CATEGORIES } from '../packages/nodes/schema.ts';
import { BUILTIN_TEMPLATE_FILES } from '../src/shared/templates.ts';
import { OPEN_SOURCE_CREDITS } from '../src/shared/canvasConfig.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const DOCS_DIR = path.join(ROOT, 'docs');
const TOOLS_DIR = path.join(DOCS_DIR, 'tools');
const TEMPLATES_DIR = path.join(DOCS_DIR, 'templates');
const LANDING_CATALOG_FILE = path.join(ROOT, 'apps', 'landing', 'src', 'generatedCatalog.ts');

fs.mkdirSync(TOOLS_DIR, { recursive: true });
fs.mkdirSync(TEMPLATES_DIR, { recursive: true });

function riskBadgeText(risk) {
  if (risk === 'none') return 'None (local / control)';
  if (risk === 'passive') return 'Passive';
  if (risk === 'active-light' || risk === 'active') return 'Active';
  return 'Third-party probe (opt-in)';
}

function escapeCell(val) {
  return String(val ?? '')
    .replace(/\|/g, '\\|')
    .replace(/\r?\n/g, ' ');
}

function renderToolDoc(m) {
  const groups = ['Basic', 'Performance', 'Advanced'];
  const lines = [
    `# ${m.label} (\`${m.id}\`)`,
    '',
    `> **Category:** ${m.category} · **Risk:** ${riskBadgeText(m.riskClass)} · **Execution:** \`${m.executionKind}\`${m.binary ? ` · **Binary:** \`${m.binary}\`` : ''}`,
    '',
    m.description,
    '',
  ];

  if (m.notes) {
    lines.push(`**Notes:** ${m.notes}`, '');
  }

  lines.push('## Metadata & Provenance', '');
  lines.push(`- **Official documentation:** [${m.manDocUrl}](${m.manDocUrl})`);
  lines.push(`- **Install method:** \`${m.provenance.installMethod}\`${m.provenance.installSource ? ` (\`${m.provenance.installSource}\`)` : ''}`);
  lines.push(`- **Verified on:** \`${m.provenance.verifiedOn}\` (version \`${m.provenance.verifiedVersion}\`)`);
  lines.push(`- **Input item types:** ${m.inputTypes.length ? m.inputTypes.map((t) => `\`${t}\``).join(', ') : '_None (source node)_'}`);
  lines.push(`- **Output item type:** ${m.outputItemType ? `\`${m.outputItemType}\`` : '_Sink / export node_'}`);
  if (m.defaultRate) {
    lines.push(`- **Default rate limit:** ${m.defaultRate}${m.maxRate ? ` (hard cap: ${m.maxRate})` : ''}`);
  }
  if (m.requiresSudo) {
    lines.push('- **Privileges:** Requires `sudo` / `CAP_NET_RAW` on the recon server for SYN/OS detection; falls back to TCP connect if unprivileged.');
  }
  if (m.offByDefault) {
    lines.push('- **Safety gate:** Off by default — requires explicit operator confirmation before querying third-party infrastructure.');
  }
  lines.push(`- **Base risk:** ${riskBadgeText(m.riskClass)}`);
  if (m.riskRules && m.riskRules.length > 0) {
    lines.push(
      `- **Options that raise risk:** ${m.riskRules
        .map((r) => `\`${r.optionKey}\` → **${r.dangerOverride ? 'Unsafe warning override' : riskBadgeText(r.raisesTo)}** (${r.reason})`)
        .join('; ')}`,
    );
  } else {
    lines.push('- **Options that raise risk:** None (risk does not change with options).');
  }
  if (m.provenance.notes) {
    lines.push(`- **Install notes:** ${m.provenance.notes}`);
  }
  lines.push('');

  if (m.requiredApiKeys && m.requiredApiKeys.length > 0) {
    lines.push('## API Keys', '');
    lines.push('| Key | Env Variable | Delivery | Required | Description |');
    lines.push('| --- | --- | --- | --- | --- |');
    for (const k of m.requiredApiKeys) {
      lines.push(
        `| ${escapeCell(k.label)} | \`${escapeCell(k.envVar)}\` | \`${escapeCell(k.delivery)}\` | ${k.required ? 'Yes' : 'Optional'} | ${escapeCell(k.description)} |`,
      );
    }
    lines.push('');
    lines.push('_API keys are encrypted in your browser vault and injected only via process environment or `0600` temp file — never in argv, logs, or exports._', '');
  }

  lines.push('## Options', '');
  for (const grp of groups) {
    const opts = m.options.filter((o) => o.group === grp);
    if (opts.length === 0) continue;
    lines.push(`### ${grp}`, '');
    lines.push('| Option | Flag | Type | Default | Description |');
    lines.push('| --- | --- | --- | --- | --- |');
    for (const o of opts) {
      const def = Array.isArray(o.default) ? JSON.stringify(o.default) : String(o.default);
      lines.push(
        `| \`${escapeCell(o.key)}\` (${escapeCell(o.label)}) | ${o.flag ? `\`${escapeCell(o.flag)}\`` : '—'} | \`${escapeCell(o.type)}\` | \`${escapeCell(def)}\` | ${escapeCell(o.helpText)} |`,
      );
    }
    lines.push('');
  }

  lines.push('## Fixed JSON Output Schema', '');
  lines.push(m.outputSchema.summary, '');
  lines.push('| Field | Type | Description |');
  lines.push('| --- | --- | --- |');
  for (const f of m.outputSchema.fields) {
    lines.push(`| \`${escapeCell(f.path)}\` | \`${escapeCell(f.type)}\` | ${escapeCell(f.description)} |`);
  }
  lines.push('');
  lines.push('```json', JSON.stringify(m.outputSchema.sample, null, 2), '```', '');

  return lines.join('\n');
}

function renderTemplateDoc(t) {
  const lines = [
    `# ${t.name}`,
    '',
    `> **ID:** \`${t.id}\` · **Version:** \`${t.version}\` · **Category:** ${t.category} · **Difficulty:** ${t.difficulty} · **Risk:** ${riskBadgeText(t.riskLevel)} · **Est. Runtime:** ${t.estimatedRuntime}`,
    '',
    t.description,
    '',
    '## Requirements',
    '',
    `- **Required tools:** ${t.requiredTools.length ? t.requiredTools.map((x) => `\`${x}\``).join(', ') : '_None (built-in / passive)_'}`,
    `- **Optional API keys:** ${t.requiredApiKeys.length ? t.requiredApiKeys.map((x) => `\`${x}\``).join(', ') : '_None required_'}`,
    `- **Stages covered:** ${t.stages.join(' → ')}`,
    '',
    '## Pipeline Nodes',
    '',
    '| Node ID | Type | Label |',
    '| --- | --- | --- |',
  ];

  for (const n of t.nodes) {
    lines.push(`| \`${escapeCell(n.id)}\` | [\`${escapeCell(n.type)}\`](../tools/${n.type}.md) | ${escapeCell(n.label)} |`);
  }
  lines.push('');
  lines.push('## Connections', '');
  for (const e of t.edges) {
    lines.push(`- \`${e.source}\` → \`${e.target}\``);
  }
  lines.push('');
  return lines.join('\n');
}

// 1. Write per-tool docs
for (const manifest of ALL_NODE_MANIFESTS) {
  const outPath = path.join(TOOLS_DIR, `${manifest.id}.md`);
  fs.writeFileSync(outPath, renderToolDoc(manifest), 'utf8');
}

// 2. Write per-template docs
for (const tpl of BUILTIN_TEMPLATE_FILES) {
  const outPath = path.join(TEMPLATES_DIR, `${tpl.id}.md`);
  fs.writeFileSync(outPath, renderTemplateDoc(tpl), 'utf8');
}

// 3. Write /docs/README.md index
const indexLines = [
  '# ReconFlow Tool & Template Reference',
  '',
  `_Auto-generated from \`packages/nodes/*.ts\` (${ALL_NODE_MANIFESTS.length} nodes) and \`templates/*.json\` (${BUILTIN_TEMPLATE_FILES.length} workflow templates). Do not edit by hand; run \`npx tsx scripts/generate-docs.mjs\`._`,
  '',
  '## Workflow Templates',
  '',
  '| Template | Category | Difficulty | Risk | Tools |',
  '| --- | --- | --- | --- | --- |',
];

for (const tpl of BUILTIN_TEMPLATE_FILES) {
  indexLines.push(
    `| [${escapeCell(tpl.name)}](./templates/${tpl.id}.md) | ${escapeCell(tpl.category)} | ${escapeCell(tpl.difficulty)} | ${riskBadgeText(tpl.riskLevel)} | ${tpl.requiredTools.map((x) => `\`${x}\``).join(', ') || 'Built-in'} |`,
  );
}

indexLines.push('', '## Recon Node Library by Palette Category', '');

for (const cat of PALETTE_CATEGORIES) {
  const items = ALL_NODE_MANIFESTS.filter((m) => m.category === cat);
  if (items.length === 0) continue;
  indexLines.push(`### ${cat} (${items.length})`, '');
  indexLines.push('| Node | Risk | Binary / Engine | Inputs → Output | Summary |');
  indexLines.push('| --- | --- | --- | --- | --- |');
  for (const m of items) {
    const io = `${m.inputTypes.join('/') || '—'} → ${m.outputItemType || 'sink'}`;
    indexLines.push(
      `| [${escapeCell(m.label)}](./tools/${m.id}.md) | ${riskBadgeText(m.riskClass)} | \`${escapeCell(m.binary || m.executionKind)}\` | \`${io}\` | ${escapeCell(m.description)} |`,
    );
  }
  indexLines.push('');
}

fs.writeFileSync(path.join(DOCS_DIR, 'README.md'), indexLines.join('\n'), 'utf8');

// 4. Write landing page generated catalog
const catalogPayload = {
  generatedAt: '2026-12-09',
  toolCount: ALL_NODE_MANIFESTS.length,
  templateCount: BUILTIN_TEMPLATE_FILES.length,
  categories: PALETTE_CATEGORIES.map((cat) => ({
    name: cat,
    tools: ALL_NODE_MANIFESTS.filter((m) => m.category === cat).map((m) => ({
      id: m.id,
      label: m.label,
      riskClass: m.riskClass,
      binary: m.binary,
      executionKind: m.executionKind,
      description: m.description,
      manDocUrl: m.manDocUrl,
    })),
  })),
  templates: BUILTIN_TEMPLATE_FILES.map((t) => ({
    id: t.id,
    name: t.name,
    category: t.category,
    difficulty: t.difficulty,
    riskLevel: t.riskLevel,
    estimatedRuntime: t.estimatedRuntime,
    requiredTools: t.requiredTools,
    nodeCount: t.nodes.length,
  })),
};

const tsOut = `// Auto-generated by scripts/generate-docs.mjs — do not edit manually.
export const GENERATED_CATALOG = ${JSON.stringify(catalogPayload, null, 2)} as const;
`;
fs.writeFileSync(LANDING_CATALOG_FILE, tsOut, 'utf8');

// 5. Write /docs/OPEN_SOURCE_CREDITS.md
const creditsLines = [
  '# Open-Source Credits',
  '',
  'ReconFlow is built on the following open-source libraries. Attribution is maintained here and in **Settings → About → Open-source credits**.',
  '',
  '| Library | License | Purpose | Notes |',
  '| --- | --- | --- | --- |',
];
for (const lib of OPEN_SOURCE_CREDITS) {
  creditsLines.push(
    `| [${escapeCell(lib.name)}](${lib.url}) | ${escapeCell(lib.license)} | ${escapeCell(lib.purpose)} | ${escapeCell(lib.note ?? '—')} |`,
  );
}
creditsLines.push(
  '',
  '> **Note on React Flow (`@xyflow/react`):** React Flow is licensed under the MIT license. The maintainers ask commercial products that hide the canvas attribution badge to support the project with a [React Flow Pro subscription](https://reactflow.dev/pro).',
  '',
);
fs.writeFileSync(path.join(DOCS_DIR, 'OPEN_SOURCE_CREDITS.md'), creditsLines.join('\n'), 'utf8');

console.log(
  `Generated ${ALL_NODE_MANIFESTS.length} tool docs, ${BUILTIN_TEMPLATE_FILES.length} template docs, docs/README.md, docs/OPEN_SOURCE_CREDITS.md, and apps/landing/src/generatedCatalog.ts.`,
);
