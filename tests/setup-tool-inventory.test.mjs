// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

test('setup lists every workflow binary and distinguishes absent reports from missing tools', async (t) => {
  const vite = await createServer({ server: { middlewareMode: true, ws: false, watch: null }, optimizeDeps: { noDiscovery: true } });
  t.after(() => vite.close());
  const { AddServerWizard } = await vite.ssrLoadModule('/src/components/AddServerWizard.tsx');
  const { ALL_TOOL_BINARIES } = await vite.ssrLoadModule('/src/shared/nodes/index.ts');
  const html = renderToStaticMarkup(createElement(AddServerWizard, {
    initialStep: 6,
    initialServer: {
      id: 'example', name: 'Fixture', tags: [],
      tools: {
        httpx: { installed: false },
        dnsrecon: { installed: true, version: 'installed' },
        katana: { installed: true, version: 'Version: 1.2.3' },
      },
    },
    onClose() {},
  }));
  for (const name of ALL_TOOL_BINARIES) assert.ok(html.includes('>' + name + '</span>'), name);
  assert.match(html, />httpx<\/span><span[^>]*>Last report · Not installed</);
  assert.match(html, />subfinder<\/span><span[^>]*>Last report · Not reported</);
  assert.match(html, />dnsrecon<\/span><span[^>]*>Last report · Installed \(version not reported\)</);
  assert.match(html, />katana<\/span><span[^>]*>Installed \(1\.2\.3\)</);
});
