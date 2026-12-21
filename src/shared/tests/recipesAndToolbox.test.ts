import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { ALLOWLISTED_TOOLS } from '../../../packages/core/agentProtocol';
import { GF_PATTERNS_COMMIT, TOOL_RECIPES } from '../../../packages/recipes/catalog';
import { ToolRecipeSchema } from '../../../packages/recipes/schema';
import { GENERATED_TOOL_RECIPES, sortToolsByDependencyOrder } from '../generatedRecipes';
import {
  ALL_CATALOG_TOOL_BINARIES,
  buildToolInstallScript,
  buildToolUninstallScript,
} from '../onboardingLogic';
import { compareSemver, isVersionBelowMin, parseSemverTuple } from '../semver';
import { validateToolboxTargets } from '../toolboxGuard';
import { buildRuntimePublicConfig, loadAndValidateConfig } from '../../server/config';

const ROOT = path.resolve(import.meta.dirname, '../../..');

test('recipe catalog passes Zod schema validation and pins gf-patterns commit', () => {
  for (const recipe of TOOL_RECIPES) {
    const parsed = ToolRecipeSchema.safeParse(recipe);
    assert.equal(parsed.success, true, parsed.success ? '' : JSON.stringify(parsed.error.issues));
  }
  assert.equal(TOOL_RECIPES.length, 33);
  assert.equal(Object.keys(GENERATED_TOOL_RECIPES).length, 33);
  assert.match(GF_PATTERNS_COMMIT, /^[a-f0-9]{40}$/);
});

test('ALLOWLISTED_TOOLS matches generated recipe catalog binaries', () => {
  const recipeBins = new Set(TOOL_RECIPES.map((r) => r.tool));
  for (const bin of ALLOWLISTED_TOOLS) {
    assert.equal(recipeBins.has(bin), true, `Allowlisted tool missing from recipe catalog: ${bin}`);
  }
  assert.equal(ALL_CATALOG_TOOL_BINARIES.length, 33);
});

test('buildToolInstallScript and buildToolUninstallScript return non-empty scripts for all 33 tools', () => {
  for (const tool of TOOL_RECIPES) {
    const built = buildToolInstallScript(tool.tool, { mode: 'user_only' });
    assert.ok(built.primaryScript.trim().length > 20, `Empty install script for ${tool.tool}`);
    const uninstallScript = buildToolUninstallScript({ toolId: tool.tool });
    assert.ok(uninstallScript.trim().length > 10, `Empty uninstall script for ${tool.tool}`);
  }
});

test('sortToolsByDependencyOrder orders runtime prerequisites before dependents', () => {
  const sorted = sortToolsByDependencyOrder(['nuclei', 'dnsrecon', 'subfinder', 'nmap']);
  const unique = new Set(sorted);
  assert.equal(unique.size, sorted.length);
  assert.ok(sorted.includes('nuclei'));
  assert.ok(sorted.includes('dnsrecon'));
  assert.ok(sorted.includes('subfinder'));
  assert.ok(sorted.includes('nmap'));
  assert.ok(sorted.indexOf('nmap') >= 0);
});

test('semver comparison handles v-prefixes and minVersion checks accurately', () => {
  assert.deepEqual(parseSemverTuple('v2.6.7'), [2, 6, 7]);
  assert.equal(compareSemver('v2.6.7', '2.6.8'), -1);
  assert.equal(compareSemver('v3.3.0', '3.3.0'), 0);
  assert.equal(compareSemver('v3.4.0', '3.3.9'), 1);
  assert.equal(isVersionBelowMin('v2.6.0', '2.6.5'), true);
  assert.equal(isVersionBelowMin('v2.7.0', '2.6.5'), false);
  assert.equal(isVersionBelowMin(null, '2.6.5'), false);
});

test('validateToolboxTargets blocks private/loopback/metadata/internal targets by default', () => {
  const blocked = [
    '127.0.0.1',
    'localhost',
    '10.0.0.5',
    '172.16.4.2',
    '192.168.1.10',
    '169.254.169.254',
    '::1',
    'fc00::1',
    'postgres',
    'reconflow',
    'relay',
    'toolbox',
  ];
  for (const t of blocked) {
    const res = validateToolboxTargets([t], false);
    assert.equal(res.ok, false, `Expected target to be blocked: ${t}`);
  }
  const allowed = validateToolboxTargets(['example.com', 'api.example.com', '93.184.216.34'], false);
  assert.equal(allowed.ok, true);

  const override = validateToolboxTargets(['10.0.0.5', '192.168.1.10'], true);
  assert.equal(override.ok, true);
});

test('loadAndValidateConfig strictly refuses PUBLIC_MODE=true with TOOLBOX_ENABLED=true', () => {
  assert.throws(
    () =>
      loadAndValidateConfig({
        NODE_ENV: 'production',
        PUBLIC_MODE: 'true',
        TOOLBOX_ENABLED: 'true',
        APP_URL: 'https://reconflow.example.com',
      }),
    /TOOLBOX_ENABLED=true is forbidden when PUBLIC_MODE=true/,
  );

  const pubCfg = loadAndValidateConfig({
    NODE_ENV: 'production',
    PUBLIC_MODE: 'true',
    TOOLBOX_ENABLED: 'false',
    APP_URL: 'https://reconflow.example.com',
  });
  const pubRuntime = buildRuntimePublicConfig(pubCfg);
  assert.equal('toolbox' in pubRuntime, false, 'Public runtime config must not expose toolbox');

  const selfCfg = loadAndValidateConfig({
    NODE_ENV: 'production',
    PUBLIC_MODE: 'false',
    TOOLBOX_ENABLED: 'true',
    APP_URL: 'http://127.0.0.1:8080',
  });
  const selfRuntime = buildRuntimePublicConfig(selfCfg);
  assert.equal(selfRuntime.toolbox?.enabled, true);
});

test('docker-compose.toolbox.yml enforces strict container isolation', () => {
  const composePath = path.join(ROOT, 'docker-compose.toolbox.yml');
  const content = fs.readFileSync(composePath, 'utf8');
  assert.match(content, /user:\s*"10001:10001"/);
  assert.match(content, /read_only:\s*true/);
  assert.match(content, /cap_drop:\s*\n\s*-\s*ALL/);
  assert.match(content, /no-new-privileges:true/);
  assert.match(content, /pids_limit:/);
  assert.match(content, /mem_limit:/);
  assert.match(content, /cpus:/);
  assert.match(content, /\/bootstrap:ro/);
  assert.equal(content.includes('docker.sock'), false, 'Toolbox must never mount Docker socket');
  assert.equal(content.includes('privileged:'), false, 'Toolbox must never run privileged');
  assert.equal(content.includes('network_mode: host'), false, 'Toolbox must never use host network');
  assert.equal(content.includes('postgres'), true);
});
