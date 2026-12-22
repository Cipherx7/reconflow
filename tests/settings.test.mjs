// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'vite';

test('settings shortcuts open the requested category', async () => {
  const vite = await createServer({ configFile: false, server: { middlewareMode: true, ws: false, watch: null }, optimizeDeps: { noDiscovery: true } });
  try {
    const { useReconStore } = await vite.ssrLoadModule('/src/store/useReconStore.ts');
    const { setView, setSettingsCategory } = useReconStore.getState();
    setView('settings', 'Plan & usage');
    assert.equal(useReconStore.getState().settingsCategory, 'Plan & usage');
    setSettingsCategory('Appearance');
    assert.equal(useReconStore.getState().settingsCategory, 'Appearance');
    setView('settings');
    assert.equal(useReconStore.getState().settingsCategory, 'API keys');
  } finally {
    await vite.close();
  }
});
