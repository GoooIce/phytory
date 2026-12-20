import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createCuaActivityStore,
  createCuaWorkbenchWatcher,
} from './cua-activity-slice.ts';
import type { HostCuaBridge, HostCuaBridgeSnapshot } from './host-bridge.ts';
import {
  createInMemoryDesktopCapabilitiesBridge,
  createInMemoryHostEnvironmentPort,
} from './host-environment-port.ts';

test('createCuaWorkbenchWatcher calls refresh() and watchSessionApps() when CUA is enabled and cleans up removed/disabled sessions', async () => {
  const watched = new Set<string>();
  let refreshCalls = 0;
  const listeners = new Set<() => void>();
  let hostSnap: HostCuaBridgeSnapshot = Object.freeze({
    available: true,
    blockSystemInput: true,
    systemInputWritable: false,
    activeApps: [],
    pendingApprovals: [],
    allowedApps: [],
    blockedApps: [],
    persistentAvailable: true,
    systemStatus: null,
    loading: false,
    error: null,
  });

  const emitHost = (patch: Partial<HostCuaBridgeSnapshot>) => {
    hostSnap = Object.freeze({ ...hostSnap, ...patch });
    for (const fn of [...listeners]) fn();
  };

  const fakeBridge: HostCuaBridge = {
    getSnapshot: () => hostSnap,
    subscribe: (fn) => {
      listeners.add(fn);
      return () => { listeners.delete(fn); };
    },
    refresh: async () => {
      refreshCalls += 1;
      return hostSnap;
    },
    watchSessionApps: (sid) => {
      watched.add(sid);
      emitHost({
        activeApps: [
          {
            sessionId: sid,
            appId: 'app-zotero',
            appName: 'Zotero',
            status: 'running',
            lastUsedAt: 1_700_000_001_000,
          },
        ],
      });
      return () => {
        watched.delete(sid);
      };
    },
    revoke: async () => ({ ok: true, revokedIds: [] }),
    revokeAll: async () => ({ ok: true, revokedIds: [], failedIds: [] }),
    openSettings: async () => true,
    requestPermission: async () => null,
  };

  const cuaStore = createCuaActivityStore({
    getHostCuaBridge: () => fakeBridge,
    fetchImpl: null,
  });

  const cap = createInMemoryDesktopCapabilitiesBridge({
    initialPrefs: {
      experimentalDesktopCapabilitiesEnabled: true,
      cuaEnabled: false,
    },
  });
  const env = createInMemoryHostEnvironmentPort({
    desktop: { capabilities: cap.bridge },
  });

  const watcher = createCuaWorkbenchWatcher({ env, cuaStore });
  const stopWatcher = watcher.start();

  // Disabled initially -> does NOT call refresh() or watchSessionApps()
  await Promise.resolve();
  watcher.syncSessions(['sess-1']);
  assert.equal(refreshCalls, 0);
  assert.deepEqual([...watched], []);

  // Enable CUA -> triggers refresh() and watches active session(s), populating activeApps
  await cap.bridge.update({ cuaEnabled: true });
  assert.equal(refreshCalls, 1);
  assert.deepEqual([...watched], ['sess-1']);
  assert.equal(cuaStore.getSnapshot().activeApps.length, 1);
  assert.equal(cuaStore.getSnapshot().activeApps[0].appName, 'Zotero');

  // Switch active sessions -> unsubscribes old session, subscribes new session
  watcher.syncSessions(['sess-2', 'sess-3']);
  assert.deepEqual([...watched].sort(), ['sess-2', 'sess-3']);

  // Disable CUA -> cleans up all active session watchers
  await cap.bridge.update({ cuaEnabled: false });
  assert.deepEqual([...watched], []);

  stopWatcher();
  cuaStore.reset();
});
