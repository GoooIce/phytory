import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import {
  DESKTOP_APP_ORIGIN,
  DESKTOP_PRELOAD_CHANNELS,
  DESKTOP_SHELL_ORIGIN,
  PERMISSION_GUIDE_OVERLAY_CHANNELS,
} from '../../../packages/workbench-protocols/src/desktop-ipc-contract.mjs';
import { PERMISSION_GUIDE_URL } from '../../../packages/workbench-protocols/src/permission-guide-contract.mjs';
import {
  createPermissionGuideController,
  isAllowedPermissionGuideSender,
} from '../src/permission-guide-controller.mjs';

const PRELOAD_PATH = new URL('../src/permission-guide-preload.cjs', import.meta.url);
const HTML_PATH = new URL('../shell/permission-guide.html', import.meta.url);
const CSS_PATH = new URL('../shell/permission-guide.css', import.meta.url);

async function loadPermissionGuidePreload({ invoke, send, on, removeListener } = {}) {
  const source = await readFile(PRELOAD_PATH, 'utf8');
  const exposed = {};
  const invokeCalls = [];
  const sendCalls = [];
  const electronStub = {
    contextBridge: {
      exposeInMainWorld(name, api) {
        exposed[name] = api;
      },
    },
    ipcRenderer: {
      invoke(channel, ...args) {
        invokeCalls.push({ channel, args });
        return invoke ? invoke(channel, ...args) : Promise.resolve(null);
      },
      send(channel, ...args) {
        sendCalls.push({ channel, args });
        send?.(channel, ...args);
      },
      on(channel, listener) {
        on?.(channel, listener);
      },
      removeListener(channel, listener) {
        removeListener?.(channel, listener);
      },
    },
  };
  const fn = vm.runInNewContext(`(function(require, module, exports) {\n${source}\n})`, {});
  const mod = { exports: {} };
  fn((id) => {
    if (id === 'electron') return electronStub;
    throw new Error(`Unexpected require in permission-guide-preload.cjs: ${id}`);
  }, mod, mod.exports);
  return { exposed, invokeCalls, sendCalls };
}

function createFakeGuideElectron({ displays } = {}) {
  const createdWindows = [];
  const ipcHandlers = new Map();
  const ipcListeners = new Map();
  const revealedPaths = [];
  const startDragCalls = [];
  let nextWcId = 50;

  class FakeBrowserWindow extends EventEmitter {
    constructor(opts) {
      super();
      this.options = opts;
      this.bounds = {
        x: opts.x ?? 0,
        y: opts.y ?? 0,
        width: opts.width ?? 286,
        height: opts.height ?? 308,
      };
      this.visible = Boolean(opts.show);
      this.showCalls = 0;
      this.showInactiveCalls = 0;
      this.hideCalls = 0;
      this.alwaysOnTopCalls = [];
      this.visibleOnAllWorkspacesCalls = [];
      this.sentMessages = [];
      this.destroyed = false;

      const wc = new EventEmitter();
      const id = nextWcId++;
      Object.assign(wc, {
        id,
        mainFrame: { url: '' },
        windowOpenHandler: null,
        setWindowOpenHandler(handler) {
          this.windowOpenHandler = handler;
        },
        send: (channel, payload) => {
          this.sentMessages.push({ channel, payload });
        },
        startDrag: (item) => {
          startDragCalls.push(item);
        },
      });
      this.webContents = wc;
      createdWindows.push(this);
    }

    isDestroyed() { return this.destroyed; }
    isVisible() { return this.visible; }
    destroy() { this.destroyed = true; this.visible = false; this.emit('closed'); }
    setBounds(b) { this.bounds = { ...b }; this.emit('moved'); }
    getBounds() { return { ...this.bounds }; }
    setAlwaysOnTop(flag, level) { this.alwaysOnTopCalls.push({ flag, level }); }
    setVisibleOnAllWorkspaces(flag, opts) { this.visibleOnAllWorkspacesCalls.push({ flag, opts }); }
    show() { this.showCalls += 1; this.visible = true; }
    showInactive() { this.showInactiveCalls += 1; this.visible = true; }
    hide() { this.hideCalls += 1; this.visible = false; }
    async loadURL(url) {
      this.webContents.mainFrame.url = url;
      this.webContents.emit('did-finish-load');
    }
  }

  const primaryDisplay = {
    id: 1,
    bounds: { x: 0, y: 0, width: 1440, height: 900 },
    workArea: { x: 0, y: 25, width: 1440, height: 875 },
    primary: true,
  };
  const displayList = displays ?? [primaryDisplay];

  const electron = {
    app: {
      async getFileIcon(p) {
        return {
          path: p,
          isEmpty: () => false,
          resize(size) { return { path: p, size, isEmpty: () => false }; },
        };
      },
    },
    BrowserWindow: FakeBrowserWindow,
    nativeImage: {
      createFromPath(p) {
        return {
          path: p,
          isEmpty: () => false,
          resize(size) { return { path: p, size, isEmpty: () => false }; },
        };
      },
    },
    screen: {
      getAllDisplays: () => displayList,
      getPrimaryDisplay: () => displayList.find((d) => d.primary) ?? displayList[0],
    },
    shell: {
      showItemInFolder(p) {
        revealedPaths.push(p);
      },
    },
    ipcMain: {
      handle(channel, fn) {
        ipcHandlers.set(channel, fn);
      },
      removeHandler(channel) {
        ipcHandlers.delete(channel);
      },
      on(channel, fn) {
        if (!ipcListeners.has(channel)) ipcListeners.set(channel, new Set());
        ipcListeners.get(channel).add(fn);
      },
      removeListener(channel, fn) {
        ipcListeners.get(channel)?.delete(fn);
      },
    },
  };

  return {
    electron,
    createdWindows,
    ipcHandlers,
    ipcListeners,
    revealedPaths,
    startDragCalls,
    async invokeOverlay(channel, event, ...args) {
      const fn = ipcHandlers.get(channel);
      assert.ok(fn, `Missing overlay handler for ${channel}`);
      return fn(event, ...args);
    },
    emitOverlay(channel, event, ...args) {
      for (const fn of ipcListeners.get(channel) ?? []) {
        fn(event, ...args);
      }
    },
  };
}

test('permission-guide-preload.cjs exposes ONLY narrow window.phytoryPermissionGuide bridge and zero main preload channels', async () => {
  const registered = new Map();
  const { exposed, invokeCalls, sendCalls } = await loadPermissionGuidePreload({
    on: (ch, fn) => registered.set(ch, fn),
    removeListener: (ch) => registered.delete(ch),
  });

  assert.deepEqual(Object.keys(exposed), ['phytoryPermissionGuide']);
  assert.equal('phytoryDesktop' in exposed, false);
  assert.equal(Object.isFrozen(exposed.phytoryPermissionGuide), true);
  assert.deepEqual(
    Object.keys(exposed.phytoryPermissionGuide).sort(),
    ['close', 'focusMainWindow', 'onState', 'ready', 'revealInFinder', 'startDrag'],
  );

  const states = [];
  const off = exposed.phytoryPermissionGuide.onState((s) => states.push(s));
  registered.get(PERMISSION_GUIDE_OVERLAY_CHANNELS.STATE_PUSH)?.({}, { target: 'accessibility' });
  assert.deepEqual(states, [{ target: 'accessibility' }]);
  off();
  assert.equal(registered.has(PERMISSION_GUIDE_OVERLAY_CHANNELS.STATE_PUSH), false);

  await exposed.phytoryPermissionGuide.ready();
  exposed.phytoryPermissionGuide.startDrag();
  await exposed.phytoryPermissionGuide.revealInFinder();
  await exposed.phytoryPermissionGuide.focusMainWindow();
  await exposed.phytoryPermissionGuide.close();

  assert.deepEqual(sendCalls, [{ channel: PERMISSION_GUIDE_OVERLAY_CHANNELS.START_DRAG, args: [] }]);
  assert.deepEqual(
    invokeCalls.map((c) => c.channel),
    [
      PERMISSION_GUIDE_OVERLAY_CHANNELS.READY,
      PERMISSION_GUIDE_OVERLAY_CHANNELS.REVEAL_IN_FINDER,
      PERMISSION_GUIDE_OVERLAY_CHANNELS.FOCUS_MAIN,
      PERMISSION_GUIDE_OVERLAY_CHANNELS.CLOSE,
    ],
  );

  const source = await readFile(PRELOAD_PATH, 'utf8');
  for (const ch of Object.values(DESKTOP_PRELOAD_CHANNELS)) {
    assert.equal(source.includes(ch), false, `Main preload channel leaked into permission-guide-preload: ${ch}`);
  }
});

test('createPermissionGuideController shows beside macOS System Settings, supports native startDrag, Finder reveal, sender isolation, and auto-closes on grant', async () => {
  const fake = createFakeGuideElectron();
  let accStatus = 'denied';
  let settingsRect = { x: 280, y: 120, width: 715, height: 640 };
  let mainFocusedCount = 0;
  const grantedTargets = [];

  const controller = createPermissionGuideController({
    electron: fake.electron,
    platform: 'darwin',
    execPath: '/Applications/Phytory.app/Contents/MacOS/Phytory',
    resolveIconPath: () => '/Applications/Phytory.app/Contents/Resources/icon.png',
    fileExists: (p) => p === '/Applications/Phytory.app',
    readPermissionStatus: () => accStatus,
    findSystemSettingsBounds: async () => settingsRect,
    onFocusMainWindow: () => { mainFocusedCount += 1; },
    onPermissionGranted: (target) => { grantedTargets.push(target); },
    pollIntervalMs: 30,
    initialAlignAttempts: 0,
    grantedCloseDelayMs: 40,
    maxLifetimeMs: 60_000,
  });

  controller.registerIpcHandlers();

  try {
    const shown = await controller.showForTarget('accessibility', {
      locale: 'zh',
      theme: 'precision-dark',
    });
    assert.equal(shown, true);
    assert.equal(controller.isVisible(), true);
    assert.equal(fake.createdWindows.length, 1);

    const win = fake.createdWindows[0];
    assert.equal(win.options.acceptFirstMouse, true);
    assert.equal(win.options.type, 'panel');
    assert.equal(win.options.webPreferences.sandbox, true);
    assert.equal(win.options.webPreferences.contextIsolation, true);
    assert.equal(win.options.webPreferences.nodeIntegration, false);
    assert.equal(win.showInactiveCalls, 1);
    assert.equal(win.showCalls, 0);
    assert.equal(win.bounds.x, 280 + 715 + 10);
    assert.deepEqual(win.alwaysOnTopCalls, [{ flag: true, level: 'floating' }]);

    const state = controller.getState();
    assert.equal(state.target, 'accessibility');
    assert.equal(state.appName, 'Phytory.app');
    assert.equal(state.theme, 'precision-dark');
    assert.equal(state.placement, 'right');
    assert.equal(state.draggable, true);
    assert.equal(state.granted, false);

    // Trusted sender passes; untrusted origin / wrong pathname / non-mainFrame rejected
    const trustedEvent = {
      sender: win.webContents,
      senderFrame: win.webContents.mainFrame,
    };
    const appOriginEvent = {
      sender: win.webContents,
      senderFrame: { url: `${DESKTOP_APP_ORIGIN}/` },
    };
    const wrongShellEvent = {
      sender: win.webContents,
      senderFrame: { url: `${DESKTOP_SHELL_ORIGIN}/loading.html` },
    };
    assert.equal(isAllowedPermissionGuideSender(trustedEvent, win), true);
    assert.equal(isAllowedPermissionGuideSender(appOriginEvent, win), false);
    assert.equal(isAllowedPermissionGuideSender(wrongShellEvent, win), false);

    await assert.rejects(
      () => fake.invokeOverlay(PERMISSION_GUIDE_OVERLAY_CHANNELS.READY, appOriginEvent),
      /Unauthorized permission guide IPC sender/,
    );
    await assert.rejects(
      () => fake.invokeOverlay(PERMISSION_GUIDE_OVERLAY_CHANNELS.REVEAL_IN_FINDER, wrongShellEvent),
      /Unauthorized permission guide IPC sender/,
    );

    // Native drag only initiates for trusted sender with resolved .app + resized icon
    fake.emitOverlay(PERMISSION_GUIDE_OVERLAY_CHANNELS.START_DRAG, appOriginEvent);
    assert.equal(fake.startDragCalls.length, 0);
    fake.emitOverlay(PERMISSION_GUIDE_OVERLAY_CHANNELS.START_DRAG, trustedEvent);
    assert.equal(fake.startDragCalls.length, 1);
    assert.equal(fake.startDragCalls[0].file, '/Applications/Phytory.app');
    assert.deepEqual(fake.startDragCalls[0].icon.size, { width: 56, height: 56 });

    // Reveal in Finder works
    const revealed = await fake.invokeOverlay(PERMISSION_GUIDE_OVERLAY_CHANNELS.REVEAL_IN_FINDER, trustedEvent);
    assert.equal(revealed, true);
    assert.deepEqual(fake.revealedPaths, ['/Applications/Phytory.app']);

    // Polling detects granted permission and auto-closes guide
    accStatus = 'granted';
    await new Promise((resolve) => setTimeout(resolve, 140));
    assert.deepEqual(grantedTargets, ['accessibility']);
    assert.equal(controller.getState().granted, true);
    assert.equal(controller.isVisible(), false);

    // Already-granted target does not re-open guide
    const reopened = await controller.showForTarget('accessibility');
    assert.equal(reopened, false);
    assert.equal(controller.isVisible(), false);

    // Re-enable ungranted state for screen recording, test focusMainWindow action
    accStatus = 'denied';
    await controller.showForTarget('screen', { locale: 'en' });
    assert.equal(controller.isVisible(), true);
    assert.equal(controller.getState().target, 'screen');
    assert.equal(controller.getState().locale, 'en');
    await fake.invokeOverlay(PERMISSION_GUIDE_OVERLAY_CHANNELS.FOCUS_MAIN, trustedEvent);
    assert.equal(controller.isVisible(), false);
    assert.equal(mainFocusedCount, 1);

    // Closing System Settings after seeing it auto-dismisses the guide
    await controller.showForTarget('accessibility');
    assert.equal(controller.isVisible(), true);
    settingsRect = null;
    await new Promise((resolve) => setTimeout(resolve, 90));
    assert.equal(controller.isVisible(), false);
  } finally {
    controller.dispose();
  }
});

test('createPermissionGuideController is a strict no-op on Windows and for microphone target', async () => {
  const winFake = createFakeGuideElectron();
  const winController = createPermissionGuideController({
    electron: winFake.electron,
    platform: 'win32',
    execPath: 'C:\\Program Files\\Phytory\\Phytory.exe',
  });
  assert.equal(await winController.showForTarget('accessibility'), false);
  assert.equal(winFake.createdWindows.length, 0);
  winController.dispose();

  const macFake = createFakeGuideElectron();
  const macController = createPermissionGuideController({
    electron: macFake.electron,
    platform: 'darwin',
    execPath: '/Applications/Phytory.app/Contents/MacOS/Phytory',
    fileExists: () => true,
  });
  assert.equal(await macController.showForTarget('microphone'), false);
  assert.equal(macFake.createdWindows.length, 0);
  macController.dispose();
});

test('permission-guide shell HTML & CSS include color-scheme, draggable tile, non-draggable inner icon, 3 themes, reduced-motion, and forced-colors', async () => {
  const [html, css] = await Promise.all([
    readFile(HTML_PATH, 'utf8'),
    readFile(CSS_PATH, 'utf8'),
  ]);
  assert.match(html, /<meta name="color-scheme" content="light dark"/);
  assert.match(html, /id="pg-drag-tile"[\s\S]*draggable="true"/);
  assert.match(html, /id="pg-app-icon"[\s\S]*draggable="false"/);
  assert.match(html, /permission-guide\.mjs/);
  assert.match(css, /html\[data-theme="archival-light"\]/);
  assert.match(css, /html\[data-theme="precision-dark"\]/);
  assert.match(css, /html\[data-theme="command-dark"\]/);
  assert.match(css, /prefers-reduced-motion:\s*reduce/);
  assert.match(css, /forced-colors:\s*active/);
  assert.match(css, /:focus-visible/);
});
