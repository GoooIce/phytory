import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DESKTOP_MENU_COMMAND_IDS,
  DESKTOP_PRELOAD_CHANNELS,
} from '../../../packages/workbench-protocols/src/desktop-ipc-contract.mjs';
import { buildDesktopMenuTemplate } from '../src/menu.mjs';
import { loadPreloadBridge } from './test-helpers.mjs';

test('desktop file menu on Windows and Linux has no leading separator and follows ADR-0031 structure', () => {
  for (const platform of ['win32', 'linux']) {
    const template = buildDesktopMenuTemplate({ platform, locale: 'zh', surface: 'app' });
    const fileMenu = template.find((item) => item.label === '文件');
    assert.ok(fileMenu, `expected 文件 menu on ${platform}`);
    assert.notEqual(fileMenu.submenu[0]?.type, 'separator');
    assert.equal(fileMenu.submenu[0]?.label, '新建画布');
    assert.ok(fileMenu.submenu.some((item) => item.label === '设置…'));
    assert.ok(fileMenu.submenu.some((item) => item.label === '关闭窗口'));
    assert.ok(fileMenu.submenu.some((item) => item.label === '退出'));
  }
});

test('preload release bridge stays idle until requested and exposes immutable local metadata', async () => {
  const { bridge, calls } = await loadPreloadBridge({
    invoke: async (channel) => {
      if (channel === DESKTOP_PRELOAD_CHANNELS.RELEASE_INFO) {
        return { currentVersion: '0.2.0-beta.1', releasesUrl: 'https://github.com/GoooIce/phytory/releases' };
      }
      assert.equal(channel, DESKTOP_PRELOAD_CHANNELS.RELEASE_OPEN_PAGE);
      return true;
    },
  });
  assert.deepEqual(calls, []);
  assert.equal(bridge.updater, undefined);
  assert.equal(Object.isFrozen(bridge.releaseInfo), true);
  assert.deepEqual(Object.keys(bridge.releaseInfo).sort(), ['get', 'openReleasesPage']);
  const info = await bridge.releaseInfo.get();
  assert.deepEqual(info, { currentVersion: '0.2.0-beta.1', releasesUrl: 'https://github.com/GoooIce/phytory/releases' });
  assert.equal(Object.isFrozen(info), true);
  assert.throws(() => { info.currentVersion = '9.9.9'; }, TypeError);
  assert.equal(await bridge.releaseInfo.openReleasesPage('https://evil.example'), true);
  assert.deepEqual(calls, [
    { channel: DESKTOP_PRELOAD_CHANNELS.RELEASE_INFO, args: [] },
    { channel: DESKTOP_PRELOAD_CHANNELS.RELEASE_OPEN_PAGE, args: ['https://github.com/GoooIce/phytory/releases'] },
  ]);
});

test('preload menu bridge exposes frozen command subscription, state sync, and edit fallback', async () => {
  const listeners = new Map();
  const { bridge, calls } = await loadPreloadBridge({
    invoke: async () => true,
    on: (channel, fn) => {
      if (!listeners.has(channel)) listeners.set(channel, new Set());
      listeners.get(channel).add(fn);
    },
    removeListener: (channel, fn) => {
      listeners.get(channel)?.delete(fn);
    },
  });

  assert.equal(Object.isFrozen(bridge.menu), true);
  assert.deepEqual(Object.keys(bridge.menu).sort(), ['fallbackEditAction', 'onCommand', 'syncState']);

  const received = [];
  const off = bridge.menu.onCommand((commandId) => received.push(commandId));
  for (const fn of listeners.get(DESKTOP_PRELOAD_CHANNELS.MENU_COMMAND) ?? []) {
    for (const allowedId of DESKTOP_MENU_COMMAND_IDS) {
      fn({}, allowedId);
    }
    fn({}, 'not-allowlisted');
    fn({}, 123);
  }
  assert.deepEqual(received, [...DESKTOP_MENU_COMMAND_IDS]);
  off();
  assert.equal(listeners.get(DESKTOP_PRELOAD_CHANNELS.MENU_COMMAND)?.size ?? 0, 0);

  const sampleState = {
    locale: 'zh',
    route: 'canvas',
    readOnly: false,
    hasActiveCanvas: true,
    canWriteCanvas: true,
    sidebarCollapsed: false,
  };
  assert.equal(await bridge.menu.syncState(sampleState), true);
  assert.equal(await bridge.menu.fallbackEditAction('undo'), true);
  assert.deepEqual(calls, [
    { channel: DESKTOP_PRELOAD_CHANNELS.MENU_SYNC_STATE, args: [sampleState] },
    { channel: DESKTOP_PRELOAD_CHANNELS.MENU_FALLBACK_EDIT_ACTION, args: ['undo'] },
  ]);
});

test('preload exposes frozen ADR-0040 capabilities, permissions, and overlays bridges in parity with protocol channels', async () => {
  const listeners = new Map();
  const { bridge, calls } = await loadPreloadBridge({
    invoke: async (channel) => {
      if (channel === DESKTOP_PRELOAD_CHANNELS.CAPABILITIES_GET) {
        return { safeMode: false, blockSystemInput: true, restartRequired: false };
      }
      if (channel === DESKTOP_PRELOAD_CHANNELS.PERMISSIONS_MEDIA_STATUS) {
        return { microphone: 'not-determined', screen: 'not-determined' };
      }
      return true;
    },
    on: (channel, fn) => {
      if (!listeners.has(channel)) listeners.set(channel, new Set());
      listeners.get(channel).add(fn);
    },
    removeListener: (channel, fn) => {
      listeners.get(channel)?.delete(fn);
    },
  });

  assert.equal(Object.isFrozen(bridge.capabilities), true);
  assert.deepEqual(Object.keys(bridge.capabilities).sort(), ['get', 'onChange', 'pauseAll', 'update']);
  assert.equal(Object.isFrozen(bridge.permissions), true);
  assert.deepEqual(Object.keys(bridge.permissions).sort(), ['getMediaStatus', 'openSystemSettings']);
  assert.equal(Object.isFrozen(bridge.overlays), true);
  assert.deepEqual(
    Object.keys(bridge.overlays).sort(),
    ['dispatchScreenInk', 'onScreenInkEvent', 'onSubtitleBarEvent', 'syncSubtitleBar'],
  );

  const subtitleEvents = [];
  const offSubtitle = bridge.overlays.onSubtitleBarEvent((evt) => subtitleEvents.push(evt));
  for (const fn of listeners.get(DESKTOP_PRELOAD_CHANNELS.SUBTITLE_BAR_ON_EVENT) ?? []) {
    fn({}, { type: 'visibility-changed', visible: true, reason: 'main-window-blurred' });
  }
  assert.deepEqual(subtitleEvents, [{ type: 'visibility-changed', visible: true, reason: 'main-window-blurred' }]);
  offSubtitle();
  assert.equal(listeners.get(DESKTOP_PRELOAD_CHANNELS.SUBTITLE_BAR_ON_EVENT)?.size ?? 0, 0);

  const screenInkEvents = [];
  const offInk = bridge.overlays.onScreenInkEvent((evt) => screenInkEvents.push(evt));
  for (const fn of listeners.get(DESKTOP_PRELOAD_CHANNELS.SCREEN_INK_ON_EVENT) ?? []) {
    fn({}, { type: 'cancelled', reason: 'escape' });
  }
  assert.deepEqual(screenInkEvents, [{ type: 'cancelled', reason: 'escape' }]);
  offInk();
  assert.equal(listeners.get(DESKTOP_PRELOAD_CHANNELS.SCREEN_INK_ON_EVENT)?.size ?? 0, 0);

  const received = [];
  const off = bridge.capabilities.onChange((snap) => received.push(snap));
  for (const fn of listeners.get(DESKTOP_PRELOAD_CHANNELS.CAPABILITIES_ON_CHANGE) ?? []) {
    fn({}, { blockSystemInput: true });
  }
  assert.deepEqual(received, [{ blockSystemInput: true }]);
  off();
  assert.equal(listeners.get(DESKTOP_PRELOAD_CHANNELS.CAPABILITIES_ON_CHANGE)?.size ?? 0, 0);

  await bridge.capabilities.get();
  await bridge.capabilities.update({ voiceListeningEnabled: true });
  await bridge.capabilities.pauseAll();
  await bridge.permissions.getMediaStatus();
  await bridge.permissions.openSystemSettings('microphone');
  await bridge.permissions.openSystemSettings('accessibility', { locale: 'zh', theme: 'precision-dark' });
  await bridge.overlays.syncSubtitleBar({ visible: false });
  await bridge.overlays.dispatchScreenInk({ action: 'clear' });

  assert.deepEqual(calls, [
    { channel: DESKTOP_PRELOAD_CHANNELS.CAPABILITIES_GET, args: [] },
    { channel: DESKTOP_PRELOAD_CHANNELS.CAPABILITIES_UPDATE, args: [{ voiceListeningEnabled: true }] },
    { channel: DESKTOP_PRELOAD_CHANNELS.CAPABILITIES_PAUSE_ALL, args: [] },
    { channel: DESKTOP_PRELOAD_CHANNELS.PERMISSIONS_MEDIA_STATUS, args: [] },
    { channel: DESKTOP_PRELOAD_CHANNELS.PERMISSIONS_OPEN_SYSTEM_SETTINGS, args: ['microphone'] },
    {
      channel: DESKTOP_PRELOAD_CHANNELS.PERMISSIONS_OPEN_SYSTEM_SETTINGS,
      args: ['accessibility', { locale: 'zh', theme: 'precision-dark' }],
    },
    { channel: DESKTOP_PRELOAD_CHANNELS.SUBTITLE_BAR_SYNC, args: [{ visible: false }] },
    { channel: DESKTOP_PRELOAD_CHANNELS.SCREEN_INK_DISPATCH, args: [{ action: 'clear' }] },
  ]);
});
