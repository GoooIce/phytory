import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDshRestartCommand,
  clearHostRouteDrift,
  dismissHostDrift,
  getHostDriftState,
  probeHostDriftOnce,
  reportHostRouteDrift,
  reprobeHostDrift,
  resetHostDriftForTests,
} from './dsh-host-drift.ts';

test('host drift stays silent outside live dsh host and surfaces cleanly on 404 inside live host', async () => {
  const prevWindow = (globalThis as { window?: unknown }).window;
  const prevFetch = globalThis.fetch;
  try {
    resetHostDriftForTests();
    // Without window.__dshThoughtDagHost, reporting or probing must stay silent.
    (globalThis as { window?: unknown }).window = {};
    reportHostRouteDrift('/thoughtdag/api/skills');
    assert.equal(getHostDriftState().drifted, false);

    // Inside live host, 404 flags drift; dismissal suppresses banner; clearing resets state.
    (globalThis as { window?: unknown }).window = { __dshThoughtDagHost: {} };
    Object.defineProperty(globalThis, 'fetch', {
      configurable: true,
      value: async () => ({ ok: false, status: 404 }),
    });
    const drifted = await probeHostDriftOnce();
    assert.equal(drifted, true);
    assert.equal(getHostDriftState().drifted, true);
    assert.deepEqual(getHostDriftState().missingRoutes, ['/thoughtdag/api/skills']);
    assert.equal(getHostDriftState().dismissed, false);

    dismissHostDrift();
    assert.equal(getHostDriftState().dismissed, true);

    // Re-probing after HMR reload or manual restart clears drift automatically.
    Object.defineProperty(globalThis, 'fetch', {
      configurable: true,
      value: async () => ({ ok: true, status: 200 }),
    });
    const stillDrifted = await reprobeHostDrift();
    assert.equal(stillDrifted, false);
    assert.equal(getHostDriftState().drifted, false);

    // Restart command matches loopback vs LAN hostname.
    (globalThis as { window?: unknown }).window = {
      location: { hostname: '127.0.0.1', port: '3082' },
    };
    assert.equal(buildDshRestartCommand(), 'make web PORT=3082');
    (globalThis as { window?: unknown }).window = {
      location: { hostname: 'dev.local', port: '3082' },
    };
    assert.equal(buildDshRestartCommand(), 'make workbench-restart PORT=3082');

    clearHostRouteDrift('/thoughtdag/api/skills');
    assert.equal(getHostDriftState().drifted, false);
  } finally {
    resetHostDriftForTests();
    (globalThis as { window?: unknown }).window = prevWindow;
    Object.defineProperty(globalThis, 'fetch', { configurable: true, value: prevFetch });
  }
});
