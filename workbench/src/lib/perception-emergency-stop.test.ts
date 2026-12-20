import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createCuaActivityStore,
  type CuaActivitySnapshot,
} from './cua-activity-slice.ts';
import type { HostCuaActiveApp, HostCuaBridge } from './host-bridge.ts';
import {
  createInMemoryDesktopCapabilitiesBridge,
  createInMemoryHostEnvironmentPort,
} from './host-environment-port.ts';
import {
  executeEmergencyPauseAllPerception,
  subscribePerceptionEmergencyStop,
} from './perception-emergency-stop.ts';

function makeFakeHostCuaBridge(overrides: Partial<HostCuaBridge> = {}) {
  let allowedApps = [
    { id: 'app-zotero', name: 'Zotero', executablePath: '/Applications/Zotero.app' },
    { id: 'app-excel', name: 'Microsoft Excel', executablePath: '/Applications/Microsoft Excel.app' },
  ];
  let activeApps: HostCuaActiveApp[] = [
    {
      sessionId: 'sess-cua-active',
      appId: 'app-zotero',
      appName: 'Zotero',
      status: 'running',
      lastUsedAt: 1_700_000_000_500,
    },
  ];
  const revoked: string[] = [];
  const openedSettings: Array<{ permission: string; locale?: string }> = [];
  const listeners = new Set<() => void>();
  const emit = () => {
    for (const listener of [...listeners]) listener();
  };

  const bridge: HostCuaBridge = {
    getSnapshot: () => ({
      available: true,
      // Intentionally adversarial runtime payload to verify client-side clamping
      blockSystemInput: false as unknown as true,
      systemInputWritable: true as unknown as false,
      activeApps: [...activeApps],
      pendingApprovals: [],
      allowedApps: [...allowedApps],
      blockedApps: [],
      persistentAvailable: true,
      systemStatus: {
        platform: 'darwin',
        accessibility: true,
        screenRecording: false,
      },
      loading: false,
      error: null,
    }),
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    refresh: async () => bridge.getSnapshot(),
    revoke: async (appId) => {
      revoked.push(appId);
      allowedApps = allowedApps.filter((a) => a.id !== appId);
      activeApps = activeApps.map((a) => (a.appId === appId ? { ...a, status: 'inactive' as const } : a));
      emit();
      return { ok: true, revokedIds: [appId] };
    },
    revokeAll: async () => {
      const ids = [...new Set([...allowedApps.map((a) => a.id), ...activeApps.map((a) => a.appId)])];
      revoked.push(...ids);
      allowedApps = [];
      activeApps = activeApps.map((a) => ({ ...a, status: 'inactive' as const }));
      emit();
      return { ok: true, revokedIds: ids, failedIds: [] };
    },
    openSettings: async (permission, locale) => {
      openedSettings.push({ permission, locale });
      return true;
    },
    requestPermission: async () => ({
      platform: 'darwin',
      accessibility: true,
      screenRecording: true,
    }),
    watchSessionApps: () => () => {},
    ...overrides,
  };

  return { bridge, revoked, openedSettings };
}

test('createCuaActivityStore permanently clamps blockSystemInput: true, never exposes unlock, and supports per-app and bulk revoke (#311)', async () => {
  const fake = makeFakeHostCuaBridge();
  const store = createCuaActivityStore({
    getHostCuaBridge: () => fake.bridge,
  });

  const stop = store.start();
  try {
    await store.refresh();
    const snap: CuaActivitySnapshot = store.getSnapshot();
    assert.equal(snap.available, true);
    assert.equal(snap.blockSystemInput, true, 'must clamp adversarial blockSystemInput to true');
    assert.equal(snap.systemInputWritable, false, 'must clamp adversarial systemInputWritable to false');
    assert.equal('setSystemInputBlocked' in store, false);
    assert.equal(snap.allowedApps.length, 2);
    assert.equal(snap.activeApps.length, 1);

    await store.revokeApp('app-zotero');
    assert.deepEqual(fake.revoked, ['app-zotero']);
    assert.equal(store.getSnapshot().allowedApps.length, 1);

    const bulkRes = await store.revokeAllApps();
    assert.equal(bulkRes.ok, true);
    assert.equal(store.getSnapshot().allowedApps.length, 0);
    assert.equal(store.getSnapshot().activeApps.some((a) => a.status === 'running'), false);

    const opened = await store.openSystemPermissionSettings('screenRecording', 'zh');
    assert.equal(opened, true);
    assert.deepEqual(fake.openedSettings, [{ permission: 'screenRecording', locale: 'zh' }]);
  } finally {
    stop();
  }
});

test('executeEmergencyPauseAllPerception synchronously stops voice/timeline, pauses desktop capabilities, revokes CUA apps, cancels active CUA sessions, and clears Screen Ink & Subtitle Bar (#311)', async () => {
  const capFake = createInMemoryDesktopCapabilitiesBridge({
    initialPrefs: {
      experimentalDesktopCapabilitiesEnabled: true,
      voiceListeningEnabled: true,
      timelineMemoryEnabled: true,
      cuaEnabled: true,
    },
  });
  const screenInkCalls: Array<Record<string, unknown>> = [];
  const subtitleCalls: Array<Record<string, unknown>> = [];
  const env = createInMemoryHostEnvironmentPort({
    desktop: {
      capabilities: capFake.bridge,
      overlays: {
        syncSubtitleBar: async (payload) => {
          subtitleCalls.push(payload);
          return true;
        },
        dispatchScreenInk: async (payload) => {
          screenInkCalls.push(payload);
          return true;
        },
      },
    },
  });

  const fakeCua = makeFakeHostCuaBridge();
  const cuaStore = createCuaActivityStore({
    getHostCuaBridge: () => fakeCua.bridge,
  });
  await cuaStore.refresh();

  const cancelledSessions: string[] = [];
  const emergencyEvents: string[] = [];
  const offEmergency = subscribePerceptionEmergencyStop((detail) => {
    emergencyEvents.push(detail.reason);
  });

  try {
    const result = await executeEmergencyPauseAllPerception({
      env,
      cuaStore,
      cancelSession: async (sessionId) => {
        cancelledSessions.push(sessionId);
      },
      reason: 'topbar-emergency-stop',
    });

    assert.equal(result.capabilitiesPaused, true);
    assert.equal(result.voiceStopped, true);
    assert.equal(result.timelinePaused, true);
    assert.equal(result.screenInkCleared, true);
    assert.equal(result.subtitleHidden, true);
    assert.deepEqual(emergencyEvents, ['topbar-emergency-stop']);
    assert.deepEqual([...result.cuaRevokedAppIds].sort(), ['app-excel', 'app-zotero']);
    assert.deepEqual(result.cuaCancelledSessionIds, ['sess-cua-active']);
    assert.deepEqual(cancelledSessions, ['sess-cua-active']);
    assert.deepEqual(screenInkCalls, [{ action: 'clear', reason: 'topbar-emergency-stop' }]);
    assert.deepEqual(subtitleCalls, [{ visible: false, reason: 'topbar-emergency-stop' }]);

    const capAfter = capFake.getSnapshotSync();
    assert.equal(capAfter.effective.voiceListeningEnabled, false);
    assert.equal(capAfter.effective.timelineMemoryEnabled, false);
    assert.equal(capAfter.effective.cuaEnabled, false);
    assert.equal(capAfter.blockSystemInput, true);
    assert.equal(cuaStore.getSnapshot().allowedApps.length, 0);
  } finally {
    offEmergency();
  }
});

test('executeEmergencyPauseAllPerception isolates subsystem errors so Screen Ink clear and CUA revoke still execute when capabilities.pauseAll rejects', async () => {
  const screenInkCalls: Array<Record<string, unknown>> = [];
  const env = createInMemoryHostEnvironmentPort({
    desktop: {
      capabilities: {
        get: async () => { throw new Error('offline'); },
        update: async () => { throw new Error('offline'); },
        pauseAll: async () => { throw new Error('ipc down'); },
        onChange: () => () => {},
      },
      overlays: {
        syncSubtitleBar: async () => true,
        dispatchScreenInk: async (payload) => {
          screenInkCalls.push(payload);
          return true;
        },
      },
    },
  });
  const fakeCua = makeFakeHostCuaBridge();
  const cuaStore = createCuaActivityStore({ getHostCuaBridge: () => fakeCua.bridge });
  await cuaStore.refresh();

  const result = await executeEmergencyPauseAllPerception({
    env,
    cuaStore,
    cancelSession: async () => {},
    reason: 'resilience-test',
  });

  assert.equal(result.capabilitiesPaused, false);
  assert.equal(result.voiceStopped, false, 'voiceStopped must not be hardcoded true when pauseAll fails and no fallback succeeded');
  assert.equal(result.timelinePaused, false, 'timelinePaused must not be hardcoded true when pauseAll fails and no fallback succeeded');
  assert.equal(result.screenInkCleared, true);
  assert.equal(result.subtitleHidden, true);
  assert.equal(result.cuaRevokedAppIds.length, 2);
  assert.equal(result.errors.length, 1);
  assert.equal(screenInkCalls.length, 1);
});

test('executeEmergencyPauseAllPerception falls back to host HTTP stop endpoints when no desktop bridge exists', async () => {
  const calledPaths: string[] = [];
  const env = createInMemoryHostEnvironmentPort();
  const fakeCua = makeFakeHostCuaBridge();
  const cuaStore = createCuaActivityStore({ getHostCuaBridge: () => fakeCua.bridge });
  await cuaStore.refresh();

  const result = await executeEmergencyPauseAllPerception({
    env,
    cuaStore,
    cancelSession: async () => {},
    fetchImpl: (async (url: string | URL | Request) => {
      calledPaths.push(String(url));
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as typeof fetch,
    reason: 'web-fallback',
  });

  assert.equal(result.capabilitiesPaused, false);
  assert.equal(result.voiceStopped, true);
  assert.equal(result.timelinePaused, true);
  assert.equal(result.screenInkCleared, true);
  assert.equal(calledPaths.some((p) => p.includes('/thoughtdag/api/voice/stop-all')), true);
  assert.equal(calledPaths.some((p) => p.includes('/thoughtdag/api/timeline-memory/config')), true);
  assert.equal(calledPaths.some((p) => p.includes('/thoughtdag/api/screen-ink/clear')), true);
});
