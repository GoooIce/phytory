import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import test from 'node:test';
import {
  DEFAULT_DESKTOP_MENU_STATE,
  DESKTOP_APP_ORIGIN,
  DESKTOP_DATA_SCHEMA_VERSION,
  DESKTOP_PRELOAD_CHANNELS,
  DESKTOP_PYTHON_MINOR,
  DESKTOP_SHELL_ORIGIN,
  FLOATING_SUBTITLE_OVERLAY_CHANNELS,
  SCREEN_INK_OVERLAY_CHANNELS,
} from '../../../packages/workbench-protocols/src/desktop-ipc-contract.mjs';
import { FORMA_DISTRIBUTION_BOUNDARY } from '../src/forma-runtime.mjs';
import {
  resolveDesktopBootstrapOptions,
  resolveDesktopIconPath,
  startDesktopApp,
} from '../src/main.mjs';
import { resolveDesktopPaths } from '../src/paths.mjs';
import { makeAesCryptoAdapter } from './test-helpers.mjs';

/**
 * Lightweight Electron shell fixture testing the thin GUI, IPC sender-check,
 * dialog, and WebSocket webRequest boundary in `main.mjs` with a clean happy-path
 * headless engine seam by default (no intentional mid-boot vault crashes).
 */
async function electronShellFixture(
  t,
  {
    singleInstanceLock = true,
    safeMode = false,
    safeModeArg = false,
    activeTasks = false,
    onSupervisorStop = async () => {},
    extraEnv = {},
    dialogResponse = 1,
    isPackaged = false,
    osLocale = 'zh-CN',
    platform = process.platform,
    execPath = undefined,
    findSystemSettingsBounds = undefined,
    resourcesPath = undefined,
    repoRoot = undefined,
    createHostSupervisor,
    createCredentialVault,
    loadDesktopPrefsFn,
    saveDesktopPrefsFn,
    fetchFn,
  } = {},
) {
  const root = await mkdtemp(join(tmpdir(), 'phytory-main-shell-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const dshDir = join(root, 'fake-dsh');
  await mkdir(join(dshDir, '@deepseek-ai', 'dsh'), { recursive: true });
  await writeFile(join(dshDir, '@deepseek-ai', 'dsh', 'package.json'), '{"name":"@deepseek-ai/dsh"}\n');

  const env = {
    PHYTORY_DATA_DIR: root,
    PHYTORY_SAFE_MODE: safeMode ? '1' : '0',
    PHYTORY_DSH_NODE_MODULES: dshDir,
    ...extraEnv,
  };
  const argv = safeModeArg ? ['electron', '.', '--safe-mode'] : ['electron', '.'];

  const dirs = resolveDesktopPaths({
    env,
    home: root,
    resourcesPath: isPackaged ? resourcesPath : undefined,
    appPath: root,
  });

  const handlers = new Map();
  const externalUrls = [];
  const openedPaths = [];
  const dockIcons = [];
  const windowOptions = [];
  const dialogCalls = [];
  const openDialogCalls = [];
  const sentEvents = [];
  const navigationHistory = [];
  const appliedMenus = [];
  const editFallbackCalls = [];
  const relaunchCalls = [];
  const clipboardWrites = [];
  const trayMenus = [];
  const trayTooltips = [];
  const trayTitles = [];
  const trayInstances = [];
  let trayDestroyCalls = 0;
  const contextMenuPopups = [];
  const inspectElementCalls = [];
  const windowEvents = [];
  const createdBrowserWindows = [];
  let nextWcId = 1;
  let reloadCalls = 0;
  let hideCalls = 0;
  let permissionRequestHandler = null;
  const mediaAccessStatusCalls = [];
  const askForMediaAccessCalls = [];
  const accessibilityPromptCalls = [];
  const app = new EventEmitter();
  let boot;
  let window = null;
  let quitCount = 0;
  let wsHeaderListener = null;
  let stopCalls = 0;
  let bootIndex = 0;

  Object.assign(app, {
    isPackaged,
    setName() {},
    setAppUserModelId() {},
    getAppPath: () => root,
    getVersion: () => '0.2.0',
    getLocale: () => osLocale,
    requestSingleInstanceLock: () => singleInstanceLock,
    dock: { setIcon(img) { dockIcons.push(img); } },
    whenReady: () => ({ then(callback) { boot = Promise.resolve().then(callback); return boot; } }),
    quit() { quitCount += 1; },
    relaunch(opts) { relaunchCalls.push(opts ?? null); },
  });

  class Tray extends EventEmitter {
    constructor(icon) {
      super();
      this.icon = icon;
      this.destroyed = false;
      trayInstances.push(this);
    }
    setToolTip(tip) { trayTooltips.push(tip); }
    setTitle(title) { trayTitles.push(title); }
    setContextMenu(menu) { trayMenus.push(menu); }
    destroy() {
      this.destroyed = true;
      trayDestroyCalls += 1;
    }
  }

  class BrowserWindow extends EventEmitter {
    constructor(opts) {
      super();
      if (!window) window = this;
      createdBrowserWindows.push(this);
      this._minimized = false;
      this._visible = opts.show !== false;
      this._focused = opts.show !== false && opts.focusable !== false;
      this._bounds = { x: opts.x ?? 0, y: opts.y ?? 0, width: opts.width ?? 1280, height: opts.height ?? 800 };
      windowOptions.push(opts);
      const wc = new EventEmitter();
      const wcId = nextWcId++;
      Object.assign(wc, {
        id: wcId,
        mainFrame: { url: '' },
        setWindowOpenHandler() {},
        send(channel, payload) {
          sentEvents.push({ channel, payload });
          windowEvents.push(`send:${channel}:${String(payload)}`);
        },
        reload() { reloadCalls += 1; },
        undo() { editFallbackCalls.push('undo'); },
        redo() { editFallbackCalls.push('redo'); },
        inspectElement(x, y) { inspectElementCalls.push({ x, y }); },
      });
      this.webContents = wc;
    }
    static getFocusedWindow() { return window; }
    isDestroyed() { return false; }
    isMinimized() { return this._minimized; }
    isVisible() { return this._visible; }
    isFocused() { return this._focused; }
    setBounds(b) { this._bounds = { ...b }; }
    getBounds() { return { ...this._bounds }; }
    setAlwaysOnTop() {}
    setVisibleOnAllWorkspaces() {}
    setMenuBarVisibility() {}
    setIgnoreMouseEvents() {}
    setFocusable() {}
    minimize() { this._minimized = true; this._focused = false; windowEvents.push('minimize'); this.emit('minimize'); }
    restore() { this._minimized = false; windowEvents.push('restore'); this.emit('restore'); }
    show() { this._visible = true; windowEvents.push('show'); this.emit('show'); }
    showInactive() { this._visible = true; }
    focus() { this._focused = true; windowEvents.push('focus'); this.emit('focus'); }
    blur() { this._focused = false; this.emit('blur'); }
    hide() { this._visible = false; this._focused = false; hideCalls += 1; windowEvents.push('hide'); this.emit('hide'); }
    destroy() {}
    close() {
      const ev = { defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
      this.emit('close', ev);
    }
    async loadURL(url) {
      this.webContents.mainFrame.url = url;
      navigationHistory.push(url);
      this.webContents.emit('did-navigate', {}, url);
    }
  }

  const electron = {
    app,
    BrowserWindow,
    Tray,
    clipboard: {
      writeText(text) { clipboardWrites.push(text); },
    },
    nativeImage: {
      createFromPath: (p) => {
        const img = {
          path: p,
          templateImage: false,
          resized: null,
          isEmpty: () => false,
          resize(size) {
            img.resized = size;
            return img;
          },
          setTemplateImage(flag) {
            img.templateImage = Boolean(flag);
          },
        };
        return img;
      },
      createEmpty: () => {
        const img = {
          path: '',
          templateImage: false,
          isEmpty: () => true,
          resize() { return img; },
          setTemplateImage(flag) { img.templateImage = Boolean(flag); },
        };
        return img;
      },
    },
    ipcMain: { on() {}, handle(channel, callback) { handlers.set(channel, callback); } },
    protocol: { registerSchemesAsPrivileged() {}, handle() {} },
    Menu: {
      buildFromTemplate: (template) => {
        Object.defineProperty(template, 'popup', {
          value: (opts) => contextMenuPopups.push({ template, opts }),
          enumerable: false,
          configurable: true,
        });
        return template;
      },
      setApplicationMenu(menu) { appliedMenus.push(menu); },
    },
    screen: {
      getPrimaryDisplay: () => ({ id: 1, bounds: { x: 0, y: 0, width: 1440, height: 900 }, workArea: { x: 0, y: 0, width: 1440, height: 900 }, scaleFactor: 2 }),
      getAllDisplays: () => [{ id: 1, bounds: { x: 0, y: 0, width: 1440, height: 900 }, workArea: { x: 0, y: 0, width: 1440, height: 900 }, scaleFactor: 2 }],
      getCursorScreenPoint: () => ({ x: 100, y: 100 }),
    },
    session: {
      defaultSession: {
        setPermissionRequestHandler(handler) {
          permissionRequestHandler = handler;
        },
        webRequest: {
          onBeforeSendHeaders(_filter, listener) {
            wsHeaderListener = listener;
          },
        },
      },
    },
    systemPreferences: {
      getMediaAccessStatus(mediaType) {
        mediaAccessStatusCalls.push(mediaType);
        return 'not-determined';
      },
      isTrustedAccessibilityClient(prompt) {
        accessibilityPromptCalls.push(prompt);
        return false;
      },
      askForMediaAccess(mediaType) {
        askForMediaAccessCalls.push(mediaType);
        return Promise.resolve(false);
      },
    },
    safeStorage: makeAesCryptoAdapter({ passphrase: 'electron-shell-fixture' }),
    shell: {
      openExternal(url) { externalUrls.push(url); },
      openPath(targetPath) { openedPaths.push(targetPath); },
    },
    dialog: {
      showOpenDialog: async (_win, opts) => {
        openDialogCalls.push(opts);
        return { canceled: true, filePaths: [] };
      },
      showMessageBox: async (_win, opts) => {
        dialogCalls.push(opts);
        return { response: typeof dialogResponse === 'function' ? dialogResponse(opts) : dialogResponse };
      },
    },
  };

  const defaultCreateHostSupervisor = () => {
    const port = 43210 + (++bootIndex);
    return {
      isRunning: true,
      async start() {
        return {
          url: `http://127.0.0.1:${port}/auth?t=ok`,
          baseUrl: `http://127.0.0.1:${port}`,
          port,
        };
      },
      async quitInspection() {
        return { activeTasks: typeof activeTasks === 'function' ? activeTasks() : activeTasks, scheduledTasks: false, tasks: [] };
      },
      async stop() {
        stopCalls += 1;
        await onSupervisorStop();
        this.isRunning = false;
      },
    };
  };

  const defaultFetchFn = async (url) => {
    const parsed = new URL(String(url));
    return new Response(null, {
      status: 303,
      headers: { 'set-cookie': `dsh_session=shell-${parsed.port}; HttpOnly` },
    });
  };

  let engine = null;
  return {
    root,
    dirs,
    externalUrls,
    openedPaths,
    dockIcons,
    windowOptions,
    dialogCalls,
    openDialogCalls,
    sentEvents,
    navigationHistory,
    appliedMenus,
    editFallbackCalls,
    relaunchCalls,
    clipboardWrites,
    trayMenus,
    trayTooltips,
    trayTitles,
    trayInstances,
    get trayDestroyCalls() { return trayDestroyCalls; },
    contextMenuPopups,
    inspectElementCalls,
    windowEvents,
    createdBrowserWindows,
    handlers,
    mediaAccessStatusCalls,
    askForMediaAccessCalls,
    accessibilityPromptCalls,
    requestPermission(webContents, permission, details = {}) {
      let granted = null;
      permissionRequestHandler(webContents, permission, (allowed) => { granted = allowed; }, details);
      return granted;
    },
    async start() {
      engine = startDesktopApp({
        electron,
        argv,
        env,
        isPackaged,
        platform,
        ...(execPath ? { execPath } : {}),
        ...(findSystemSettingsBounds ? { findSystemSettingsBounds } : {}),
        ...(resourcesPath ? { resourcesPath } : {}),
        ...(repoRoot ? { repoRoot } : {}),
        dirs,
        createHostSupervisor: createHostSupervisor ?? defaultCreateHostSupervisor,
        ...(createCredentialVault ? { createCredentialVault } : {}),
        ...(loadDesktopPrefsFn ? { loadDesktopPrefsFn } : {}),
        ...(saveDesktopPrefsFn ? { saveDesktopPrefsFn } : {}),
        fetchFn: fetchFn ?? defaultFetchFn,
      });
      if (boot) await boot;
      return engine;
    },
    async invoke(channel, ...args) {
      return handlers.get(channel)({ sender: window.webContents, senderFrame: window.webContents.mainFrame }, ...args);
    },
    async invokeUntrusted(channel, ...args) {
      return handlers.get(channel)({ sender: {}, senderFrame: { url: 'https://evil.example' } }, ...args);
    },
    async invokeFromShell(channel, ...args) {
      const prevUrl = window.webContents.mainFrame.url;
      window.webContents.mainFrame.url = `${DESKTOP_SHELL_ORIGIN}/recovery.html`;
      try {
        return await handlers.get(channel)({ sender: window.webContents, senderFrame: window.webContents.mainFrame }, ...args);
      } finally {
        window.webContents.mainFrame.url = prevUrl;
      }
    },
    interceptWsHeaders(details) {
      let result = null;
      wsHeaderListener(details, (res) => { result = res; });
      return result;
    },
    quit: () => app.listeners('before-quit')[0]({ preventDefault() {} }),
    emitContextMenu(params = {}) {
      window.webContents.emit('context-menu', {}, params);
    },
    async navigateTo(url) {
      await window.loadURL(url);
    },
    get window() { return window; },
    get engine() { return engine; },
    get quitCount() { return quitCount; },
    get stopCalls() { return stopCalls; },
    get reloadCalls() { return reloadCalls; },
    get hideCalls() { return hideCalls; },
    get url() { return window?.webContents?.mainFrame?.url ?? null; },
    get latestMenu() { return appliedMenus.at(-1) ?? null; },
    get latestTrayMenu() { return trayMenus.at(-1) ?? null; },
  };
}

test('main.mjs re-exports resolveDesktopBootstrapOptions consistently', () => {
  const opts = resolveDesktopBootstrapOptions({
    argv: ['electron', '.', '--safe-mode'],
    env: { PHYTORY_DATA_DIR: '/tmp/phytory-main-reexport', PHYTORY_DEV_HMR: '1' },
    isPackaged: false,
    appPath: '/tmp/app',
  });
  assert.equal('safeModeFlag' in opts, false);
  assert.equal(opts.devHmrEnabled, true);
  assert.equal(opts.workbenchDevOrigin, 'http://127.0.0.1:5173');
});

test('single-instance lock failure quits immediately without creating a window or booting engine', async (t) => {
  const fixture = await electronShellFixture(t, { singleInstanceLock: false });
  const engine = await fixture.start();
  assert.equal(engine, null);
  assert.equal(fixture.quitCount, 1);
  assert.equal(fixture.windowOptions.length, 0);
});

test('desktop shell wires icon, loads phytory-app://app/, enforces WS cookie origin, and guards quit on active tasks', async (t) => {
  const resolved = resolveDesktopIconPath({ preferIco: false });
  assert.ok(resolved?.endsWith('packaging/icons/icon.png'), `expected packaging/icons/icon.png, got ${resolved}`);

  let dialogReply = 0; // first cancel quit, then confirm quit
  const cleanup = Promise.withResolvers();
  let hostStopping = false;

  const fixture = await electronShellFixture(t, {
    activeTasks: true,
    dialogResponse: () => dialogReply,
    onSupervisorStop: async () => { hostStopping = true; await cleanup.promise; },
  });

  await fixture.start();
  assert.equal(fixture.url, 'phytory-app://app/');
  assert.deepEqual(fixture.navigationHistory, ['phytory-app://shell/loading.html', 'phytory-app://app/']);
  assert.ok(fixture.windowOptions[0]?.icon?.endsWith('icon.png') || fixture.windowOptions[0]?.icon?.endsWith('icon.ico'));
  if (process.platform === 'darwin') {
    assert.equal(fixture.dockIcons.length, 1);
    assert.ok(fixture.dockIcons[0].path.endsWith('packaging/icons/icon.png'));
  }

  // WebSocket cookie injection accepts matching mainWindow + DESKTOP_APP_ORIGIN + host, cancels cross-origin
  const injected = fixture.interceptWsHeaders({
    webContentsId: 1,
    url: 'ws://127.0.0.1:43211/ws',
    requestHeaders: { Origin: DESKTOP_APP_ORIGIN },
  });
  assert.equal(injected.requestHeaders.cookie, 'dsh_session=shell-43211');
  assert.equal(injected.requestHeaders.origin, 'http://127.0.0.1:43211');

  const blocked = fixture.interceptWsHeaders({
    webContentsId: 1,
    url: 'ws://127.0.0.1:43211/ws',
    requestHeaders: { Origin: 'https://evil.example' },
  });
  assert.deepEqual(blocked, { cancel: true });

  const foreignHost = fixture.interceptWsHeaders({
    webContentsId: 1,
    url: 'ws://127.0.0.1:55555/ws',
    requestHeaders: { Origin: DESKTOP_APP_ORIGIN },
  });
  assert.deepEqual(foreignHost, {});

  // Cancel quit when active tasks exist -> stays alive without stopping engine
  await fixture.quit();
  assert.equal(fixture.dialogCalls.length, 1);
  assert.equal(fixture.quitCount, 0);
  assert.equal(fixture.stopCalls, 0);
  assert.equal(hostStopping, false);

  // Confirm quit -> awaits host stop before app.quit()
  dialogReply = 1;
  const quitting = fixture.quit();
  try {
    await setImmediate();
    assert.equal(hostStopping, true, 'host supervisor stop must run during before-quit');
    assert.equal(fixture.quitCount, 0, 'app.quit() must wait for engine.stop()');
  } finally {
    cleanup.resolve();
    await quitting;
  }
  assert.equal(fixture.stopCalls, 1);
  assert.equal(fixture.quitCount, 1);
});

test('before-quit active-task confirmation dialog localizes for zh and en (OS locale and synced menu locale), and idle quit skips dialog', async (t) => {
  // 1. English OS locale with active tasks: cancel keeps running, confirm quits
  let enReply = 0;
  const enFixture = await electronShellFixture(t, {
    osLocale: 'en-US',
    activeTasks: true,
    dialogResponse: () => enReply,
  });
  await enFixture.start();
  await enFixture.quit();
  assert.equal(enFixture.dialogCalls.length, 1);
  const enDialog = enFixture.dialogCalls[0];
  assert.equal(enDialog.title, 'Phytory');
  assert.doesNotMatch(enDialog.title, /[\u4e00-\u9fff]/);
  assert.match(enDialog.message, /running/i);
  assert.doesNotMatch(enDialog.message, /[\u4e00-\u9fff]/);
  assert.deepEqual(enDialog.buttons, ['Cancel', 'Quit Anyway']);
  assert.equal(enDialog.defaultId, 0);
  assert.equal(enDialog.cancelId, 0);
  assert.equal(enFixture.quitCount, 0);

  enReply = 1;
  await enFixture.quit();
  assert.equal(enFixture.quitCount, 1);

  // 2. Chinese OS locale with active tasks, then switched dynamically to English via MENU_SYNC_STATE
  const zhFixture = await electronShellFixture(t, {
    osLocale: 'zh-CN',
    activeTasks: true,
    dialogResponse: () => 0,
  });
  await zhFixture.start();
  await zhFixture.quit();
  assert.equal(zhFixture.dialogCalls.length, 1);
  const zhDialog = zhFixture.dialogCalls[0];
  assert.equal(zhDialog.title, '禾络（Phytory）');
  assert.match(zhDialog.message, /运行中/);
  assert.deepEqual(zhDialog.buttons, ['取消退出', '仍要退出']);
  assert.equal(zhDialog.defaultId, 0);
  assert.equal(zhDialog.cancelId, 0);

  assert.equal(
    await zhFixture.invoke(DESKTOP_PRELOAD_CHANNELS.MENU_SYNC_STATE, {
      ...DEFAULT_DESKTOP_MENU_STATE,
      locale: 'en',
    }),
    true,
  );
  await zhFixture.quit();
  assert.equal(zhFixture.dialogCalls.length, 2);
  assert.equal(zhFixture.dialogCalls[1].title, 'Phytory');
  assert.deepEqual(zhFixture.dialogCalls[1].buttons, ['Cancel', 'Quit Anyway']);
  assert.doesNotMatch(zhFixture.dialogCalls[1].message, /[\u4e00-\u9fff]/);

  // 3. No active tasks in English: exits directly without showing any confirmation dialog
  const idleFixture = await electronShellFixture(t, {
    osLocale: 'en-US',
    activeTasks: false,
  });
  await idleFixture.start();
  await idleFixture.quit();
  assert.equal(idleFixture.dialogCalls.length, 0);
  assert.equal(idleFixture.stopCalls, 1);
  assert.equal(idleFixture.quitCount, 1);
});

test('desktop release IPC enforces exact URL allowlist and untrusted sender checks across privileged channels', async (t) => {
  const network = t.mock.method(globalThis, 'fetch', () => {
    throw new Error('Desktop release information must stay local');
  });
  const fixture = await electronShellFixture(t);
  await fixture.start();
  assert.deepEqual(fixture.externalUrls, []);
  assert.equal(network.mock.callCount(), 0);

  const info = await fixture.invoke(DESKTOP_PRELOAD_CHANNELS.RELEASE_INFO);
  assert.deepEqual(info, {
    currentVersion: '0.2.0',
    releasesUrl: 'https://github.com/GoooIce/phytory/releases',
  });
  assert.throws(() => { info.currentVersion = '9.9.9'; }, TypeError);

  const channel = DESKTOP_PRELOAD_CHANNELS.RELEASE_OPEN_PAGE;
  for (const url of [
    'https://evil.example/releases',
    'https://github.com.evil.example/GoooIce/phytory/releases',
    'https://user@github.com/GoooIce/phytory/releases',
    'https://github.com/another/repo/releases',
    'https://github.com/GoooIce/phytory/releases?redirect=https://evil.example',
    'http://github.com/GoooIce/phytory/releases',
    'file:///tmp/installer.exe',
    'javascript:alert(1)',
    null,
  ]) {
    assert.equal(await fixture.invoke(channel, url), false);
  }
  assert.deepEqual(fixture.externalUrls, []);

  // All privileged IPC channels must reject untrusted origin senders
  for (const guardedChannel of [
    DESKTOP_PRELOAD_CHANNELS.RELEASE_INFO,
    DESKTOP_PRELOAD_CHANNELS.RELEASE_OPEN_PAGE,
    DESKTOP_PRELOAD_CHANNELS.APP_INFO,
    DESKTOP_PRELOAD_CHANNELS.RUNTIME_PYTHON_INFO,
    DESKTOP_PRELOAD_CHANNELS.CREDENTIALS_DESCRIBE,
    DESKTOP_PRELOAD_CHANNELS.CREDENTIALS_SET,
    DESKTOP_PRELOAD_CHANNELS.CREDENTIALS_UNSET,
    DESKTOP_PRELOAD_CHANNELS.RECOVERY_STATUS,
    DESKTOP_PRELOAD_CHANNELS.RECOVERY_RETRY_BOOT,
    DESKTOP_PRELOAD_CHANNELS.RECOVERY_SANITIZE_AND_RETRY,
    DESKTOP_PRELOAD_CHANNELS.RECOVERY_OPEN_LOGS_DIR,
  ]) {
    await assert.rejects(
      fixture.invokeUntrusted(guardedChannel, {}),
      /Unauthorized IPC sender/,
      `expected sender check on ${guardedChannel}`,
    );
  }

  const allowedUrl = 'https://github.com/GoooIce/phytory/releases';
  assert.equal(await fixture.invoke(channel, allowedUrl), true);
  assert.deepEqual(fixture.externalUrls, [allowedUrl]);
});

test('desktop shell navigates to recovery.html on schema downgrade and serves RECOVERY_STATUS IPC', async (t) => {
  const fixture = await electronShellFixture(t);
  await mkdir(fixture.dirs.dataDir, { recursive: true });
  await writeFile(join(fixture.dirs.dataDir, 'future-schema.json'), JSON.stringify({
    schemaVersion: DESKTOP_DATA_SCHEMA_VERSION + 1,
  }));

  await fixture.start();
  assert.equal(fixture.url, 'phytory-app://shell/recovery.html');
  const recovery = await fixture.invoke(DESKTOP_PRELOAD_CHANNELS.RECOVERY_STATUS);
  assert.equal(recovery.title, '检测到更高版本的数据结构');
  assert.equal(recovery.inRecovery, true);
});

async function seedPackagedResources(resourcesDir, { tamperForma = false, omitForma = false } = {}) {
  const dshDir = join(resourcesDir, 'dsh', 'node_modules', '@deepseek-ai', 'dsh');
  await mkdir(dshDir, { recursive: true });
  await writeFile(join(dshDir, 'package.json'), '{"name":"@deepseek-ai/dsh"}\n');

  const pyDir = join(resourcesDir, 'runtime', 'python');
  await mkdir(pyDir, { recursive: true });
  const pyExe = join(pyDir, 'python3');
  await writeFile(pyExe, '#!/bin/sh\necho py\n');
  await writeFile(
    join(pyDir, 'runtime.json'),
    JSON.stringify({
      pythonMinor: DESKTOP_PYTHON_MINOR,
      pythonVersion: '3.13.1',
      executable: 'python3',
      files: {},
    }),
  );

  if (omitForma) return { formaExe: null };

  const formaDir = join(resourcesDir, 'runtime', 'forma');
  await mkdir(formaDir, { recursive: true });
  const formaBinContent = '#!/bin/sh\necho forma 0.4.6\n';
  const licenseContent = 'Forma third-party notice fixture\n';
  const formaExe = join(formaDir, 'forma');
  await writeFile(formaExe, formaBinContent);
  if (process.platform !== 'win32') await chmod(formaExe, 0o755);
  await writeFile(join(formaDir, 'LICENSE'), licenseContent);
  await writeFile(
    join(formaDir, 'runtime.json'),
    JSON.stringify({
      schemaVersion: 1,
      target: 'darwin-arm64',
      version: '0.4.6',
      tag: 'v0.4.6',
      commit: '8d9642ae39773206580db5689ce049fe3597339b',
      distributionBoundary: FORMA_DISTRIBUTION_BOUNDARY,
      executable: 'forma',
      machOCount: 1,
      fatCount: 0,
      symlinks: [],
      files: {
        forma: createHash('sha256').update(formaBinContent).digest('hex'),
        LICENSE: createHash('sha256').update(licenseContent).digest('hex'),
      },
    }),
  );
  if (tamperForma) {
    await writeFile(formaExe, '#!/bin/sh\necho tampered\n');
  }
  return { formaExe };
}

function makeStubBootDeps(capturedSupervisorOpts) {
  return {
    createCredentialVault: () => ({
      async initialize() {},
      async describe() { return { configured: false, writable: true }; },
      async set() {},
      async unset() {},
    }),
    createHostSupervisor: (opts) => {
      capturedSupervisorOpts.push(opts);
      return {
        isRunning: true,
        async start() {
          return { url: 'http://127.0.0.1:43211/auth?t=ok', baseUrl: 'http://127.0.0.1:43211', port: 43211 };
        },
        async quitInspection() { return { activeTasks: false, scheduledTasks: false, tasks: [] }; },
        async stop() { this.isRunning = false; },
      };
    },
    fetchFn: async () => new Response(null, {
      status: 303,
      headers: { 'set-cookie': 'dsh_session=forma-test; HttpOnly' },
    }),
  };
}

test('desktop main boot resolves Forma runtime in dev (soft fallback & env) and packaged (bundled & fail-closed) modes', async (t) => {
  const workDir = await mkdtemp(join(tmpdir(), 'phytory-main-forma-'));
  t.after(() => rm(workDir, { recursive: true, force: true }));

  const dshDir = join(workDir, 'dsh', 'node_modules');
  await mkdir(join(dshDir, '@deepseek-ai', 'dsh'), { recursive: true });
  await writeFile(join(dshDir, '@deepseek-ai', 'dsh', 'package.json'), '{"name":"@deepseek-ai/dsh"}\n');

  const emptyRepo = join(workDir, 'empty-repo');
  await mkdir(emptyRepo, { recursive: true });

  // 1. Dev mode with no Forma binary anywhere boots cleanly (offline soft fallback)
  const devMissingOpts = [];
  const devMissingFixture = await electronShellFixture(t, {
    repoRoot: emptyRepo,
    extraEnv: { PHYTORY_DSH_NODE_MODULES: dshDir },
    ...makeStubBootDeps(devMissingOpts),
  });
  await devMissingFixture.start();
  assert.equal(devMissingFixture.url, 'phytory-app://app/');
  assert.equal(devMissingOpts.length, 1);
  assert.equal(devMissingOpts[0].formaBin, null);
  const devMissingOverlay = JSON.parse(await readFile(devMissingOpts[0].overlayFile, 'utf8'));
  const devMissingTd = devMissingOverlay.find((r) => Array.isArray(r.insert)).insert.find((e) => e.id === 'thoughtdag');
  assert.equal(Object.hasOwn(devMissingTd.config, 'formaBin'), false);
  assert.equal(Object.hasOwn(devMissingTd.config, 'formaRuntimeMode'), false);

  // 2. Dev mode with PHYTORY_FORMA_BIN forwards formaBin to overlay and host supervisor
  const fakeForma = join(workDir, 'dev-forma');
  await writeFile(fakeForma, '#!/bin/sh\necho dev-forma\n');
  if (process.platform !== 'win32') await chmod(fakeForma, 0o755);

  const devEnvOpts = [];
  const devEnvFixture = await electronShellFixture(t, {
    repoRoot: emptyRepo,
    extraEnv: { PHYTORY_DSH_NODE_MODULES: dshDir, PHYTORY_FORMA_BIN: fakeForma },
    ...makeStubBootDeps(devEnvOpts),
  });
  await devEnvFixture.start();
  assert.equal(devEnvFixture.url, 'phytory-app://app/');
  assert.equal(devEnvOpts[0].formaBin, fakeForma);
  const devEnvOverlay = JSON.parse(await readFile(devEnvOpts[0].overlayFile, 'utf8'));
  const devEnvTd = devEnvOverlay.find((r) => Array.isArray(r.insert)).insert.find((e) => e.id === 'thoughtdag');
  assert.equal(devEnvTd.config.formaBin, fakeForma);
  assert.equal(Object.hasOwn(devEnvTd.config, 'formaRuntimeMode'), false);

  // 3. Packaged mode with valid runtime/forma verifies checksums and boots cleanly
  const pkgValidResources = join(workDir, 'pkg-valid-resources');
  const { formaExe: bundledForma } = await seedPackagedResources(pkgValidResources);
  const pkgValidOpts = [];
  const pkgValidFixture = await electronShellFixture(t, {
    isPackaged: true,
    resourcesPath: pkgValidResources,
    extraEnv: { PHYTORY_FORMA_BIN: fakeForma },
    ...makeStubBootDeps(pkgValidOpts),
  });
  await pkgValidFixture.start();
  assert.equal(pkgValidFixture.url, 'phytory-app://app/');
  assert.equal(pkgValidOpts.length, 1);
  assert.equal(pkgValidOpts[0].formaBin, bundledForma);
  const pkgOverlay = JSON.parse(await readFile(pkgValidOpts[0].overlayFile, 'utf8'));
  const pkgTd = pkgOverlay.find((r) => Array.isArray(r.insert)).insert.find((e) => e.id === 'thoughtdag');
  assert.equal(pkgTd.config.formaBin, bundledForma);
  assert.equal(Object.hasOwn(pkgTd.config, 'formaRuntimeMode'), false);

  // 4. Packaged mode with tampered binary skips cold-start sync SHA-256 and boots to app origin (verified lazily on first run_forma call)
  const pkgTamperedResources = join(workDir, 'pkg-tampered-resources');
  const { formaExe: tamperedForma } = await seedPackagedResources(pkgTamperedResources, { tamperForma: true });
  const pkgTamperedOpts = [];
  const pkgTamperedFixture = await electronShellFixture(t, {
    isPackaged: true,
    resourcesPath: pkgTamperedResources,
    extraEnv: { PHYTORY_FORMA_BIN: fakeForma },
    ...makeStubBootDeps(pkgTamperedOpts),
  });
  await pkgTamperedFixture.start();
  assert.equal(pkgTamperedFixture.url, 'phytory-app://app/');
  assert.equal(pkgTamperedOpts.length, 1);
  assert.equal(pkgTamperedOpts[0].formaBin, tamperedForma);

  // 5. Packaged mode with corrupt runtime.json degrades gracefully to unavailable without entering recovery
  const pkgCorruptResources = join(workDir, 'pkg-corrupt-resources');
  await seedPackagedResources(pkgCorruptResources);
  await writeFile(join(pkgCorruptResources, 'runtime', 'forma', 'runtime.json'), '{corrupt');
  const pkgCorruptOpts = [];
  const pkgCorruptFixture = await electronShellFixture(t, {
    isPackaged: true,
    resourcesPath: pkgCorruptResources,
    extraEnv: { PHYTORY_FORMA_BIN: fakeForma },
    ...makeStubBootDeps(pkgCorruptOpts),
  });
  await pkgCorruptFixture.start();
  assert.equal(pkgCorruptFixture.url, 'phytory-app://app/');
  assert.equal(pkgCorruptOpts.length, 1);
  assert.equal(pkgCorruptOpts[0].formaBin, null);
  assert.equal(pkgCorruptFixture.engine.getFormaRuntime().available, false);
  assert.match(pkgCorruptFixture.engine.getFormaRuntime().hint, /Invalid JSON/);

  // 6. Packaged mode with missing runtime/forma also degrades gracefully without entering recovery or falling back to env
  const pkgMissingResources = join(workDir, 'pkg-missing-resources');
  await seedPackagedResources(pkgMissingResources, { omitForma: true });
  const pkgMissingOpts = [];
  const pkgMissingFixture = await electronShellFixture(t, {
    isPackaged: true,
    resourcesPath: pkgMissingResources,
    extraEnv: { PHYTORY_FORMA_BIN: fakeForma },
    ...makeStubBootDeps(pkgMissingOpts),
  });
  await pkgMissingFixture.start();
  assert.equal(pkgMissingFixture.url, 'phytory-app://app/');
  assert.equal(pkgMissingOpts.length, 1);
  assert.equal(pkgMissingOpts[0].formaBin, null);
  assert.equal(pkgMissingFixture.engine.getFormaRuntime().available, false);
  assert.match(pkgMissingFixture.engine.getFormaRuntime().hint, /Bundled Forma runtime\.json missing/);
});

function findMenuItemById(template, id) {
  for (const item of template ?? []) {
    if (item.id === id) return item;
    if (Array.isArray(item.submenu)) {
      const nested = findMenuItemById(item.submenu, id);
      if (nested) return nested;
    }
  }
  return null;
}

test('desktop main menu lifecycle: cold-start OS/persisted locale, atomic persistence, deduplicated rebuild, and strict app-origin IPC', async (t) => {
  // 1. Cold start with OS locale en-US (no prefs file yet) builds English shell-first then app menu
  const fixture = await electronShellFixture(t, { osLocale: 'en-US', platform: 'darwin' });
  await fixture.start();
  assert.equal(fixture.url, `${DESKTOP_APP_ORIGIN}/`);
  assert.ok(fixture.appliedMenus.length >= 2, 'expected initial shell menu and post-boot app menu');
  assert.deepEqual(
    fixture.appliedMenus[0].map((col) => col.label),
    ['Phytory', 'File', 'Edit', 'View', 'Window', 'Help'],
  );
  assert.equal(findMenuItemById(fixture.appliedMenus[0], 'new-canvas').enabled, false, 'cold-start shell menu must disable workbench items');
  assert.equal(findMenuItemById(fixture.latestMenu, 'new-canvas').enabled, true, 'app menu enables workbench items');

  // 2. Syncing Chinese menuState rebuilds menu in zh, persists desktop-prefs.json, and deduplicates identical syncs
  const zhState = {
    ...DEFAULT_DESKTOP_MENU_STATE,
    locale: 'zh',
    route: 'session',
    hasActiveCanvas: true,
    canWriteCanvas: false,
  };
  const countBeforeSync = fixture.appliedMenus.length;
  assert.equal(await fixture.invoke(DESKTOP_PRELOAD_CHANNELS.MENU_SYNC_STATE, zhState), true);
  assert.equal(fixture.appliedMenus.length, countBeforeSync + 1);
  assert.deepEqual(
    fixture.latestMenu.map((col) => col.label),
    ['Phytory', '文件', '编辑', '视图', '窗口', '帮助'],
  );
  assert.equal(findMenuItemById(fixture.latestMenu, 'switch-session-mode').checked, true);

  // Deduplicated: syncing identical state does not rebuild menu
  assert.equal(await fixture.invoke(DESKTOP_PRELOAD_CHANNELS.MENU_SYNC_STATE, { ...zhState }), true);
  assert.equal(fixture.appliedMenus.length, countBeforeSync + 1);

  // Persisted locale written atomically to desktopPrefsFile
  const savedPrefs = JSON.parse(await readFile(fixture.dirs.desktopPrefsFile, 'utf8'));
  assert.equal(savedPrefs.locale, 'zh');

  // 3. Reject malformed menuState (including deprecated `presentation` field)
  assert.equal(
    await fixture.invoke(DESKTOP_PRELOAD_CHANNELS.MENU_SYNC_STATE, { ...zhState, presentation: true }),
    false,
  );

  // 4. Reject untrusted AND shell-origin senders on app-only menu channels
  for (const appOnlyChannel of [
    DESKTOP_PRELOAD_CHANNELS.MENU_SYNC_STATE,
    DESKTOP_PRELOAD_CHANNELS.MENU_FALLBACK_EDIT_ACTION,
  ]) {
    await assert.rejects(
      fixture.invokeUntrusted(appOnlyChannel, zhState),
      /Unauthorized IPC sender/,
    );
    await assert.rejects(
      fixture.invokeFromShell(appOnlyChannel, zhState),
      /Unauthorized IPC sender/,
    );
  }

  // 5. Valid MENU_FALLBACK_EDIT_ACTION invokes webContents.undo / redo and rejects invalid action
  assert.equal(await fixture.invoke(DESKTOP_PRELOAD_CHANNELS.MENU_FALLBACK_EDIT_ACTION, 'undo'), true);
  assert.equal(await fixture.invoke(DESKTOP_PRELOAD_CHANNELS.MENU_FALLBACK_EDIT_ACTION, 'redo'), true);
  assert.equal(await fixture.invoke(DESKTOP_PRELOAD_CHANNELS.MENU_FALLBACK_EDIT_ACTION, 'delete'), false);
  assert.deepEqual(fixture.editFallbackCalls, ['undo', 'redo']);

  // 6. Clicking app menu dispatches command ID; Troubleshooting + Releases + Close Window work cleanly
  fixture.sentEvents.length = 0;
  findMenuItemById(fixture.latestMenu, 'new-canvas').click();
  findMenuItemById(fixture.latestMenu, 'export-canvas-json').click();
  findMenuItemById(fixture.latestMenu, 'export-canvas-html').click();
  findMenuItemById(fixture.latestMenu, 'open-settings').click();
  assert.deepEqual(fixture.sentEvents, [
    { channel: DESKTOP_PRELOAD_CHANNELS.MENU_COMMAND, payload: 'new-canvas' },
    { channel: DESKTOP_PRELOAD_CHANNELS.MENU_COMMAND, payload: 'export-canvas-json' },
    { channel: DESKTOP_PRELOAD_CHANNELS.MENU_COMMAND, payload: 'export-canvas-html' },
    { channel: DESKTOP_PRELOAD_CHANNELS.MENU_COMMAND, payload: 'open-settings' },
  ]);
  // On session route (`zhState`), import-reference-sources is disabled while export remains enabled
  assert.equal(findMenuItemById(fixture.latestMenu, 'import-reference-sources').enabled, false);
  assert.equal(findMenuItemById(fixture.latestMenu, 'export-canvas').enabled, true);
  assert.equal(findMenuItemById(fixture.latestMenu, 'export-canvas-json').enabled, true);
  assert.equal(findMenuItemById(fixture.latestMenu, 'export-canvas-html').enabled, true);

  // Syncing writable Canvas state enables import-reference-sources and dispatches command ID cleanly
  assert.equal(
    await fixture.invoke(DESKTOP_PRELOAD_CHANNELS.MENU_SYNC_STATE, {
      ...zhState,
      route: 'canvas',
      canWriteCanvas: true,
    }),
    true,
  );
  assert.equal(findMenuItemById(fixture.latestMenu, 'import-reference-sources').enabled, true);
  fixture.sentEvents.length = 0;
  findMenuItemById(fixture.latestMenu, 'import-reference-sources').click();
  assert.deepEqual(fixture.sentEvents, [
    { channel: DESKTOP_PRELOAD_CHANNELS.MENU_COMMAND, payload: 'import-reference-sources' },
  ]);

  findMenuItemById(fixture.latestMenu, 'open-releases').click();
  assert.deepEqual(fixture.externalUrls, ['https://github.com/GoooIce/phytory/releases']);
  findMenuItemById(fixture.latestMenu, 'reload-window').click();
  assert.equal(fixture.reloadCalls, 1);
  findMenuItemById(fixture.latestMenu, 'close-window').click();
  assert.equal(fixture.hideCalls, 1);

  // 7. Second cold start with persisted zh prefs overrides OS en-US locale
  const secondFixture = await electronShellFixture(t, {
    osLocale: 'en-US',
    platform: 'win32',
    extraEnv: { PHYTORY_DATA_DIR: fixture.root },
  });
  await secondFixture.start();
  assert.deepEqual(
    secondFixture.appliedMenus[0].map((col) => col.label),
    ['文件', '编辑', '视图', '窗口', '帮助'],
  );
});

test('desktop main fails closed on recovery and loading shell pages, blocking workbench command dispatch', async (t) => {
  const fixture = await electronShellFixture(t, { osLocale: 'zh-CN', platform: 'darwin' });
  await mkdir(fixture.dirs.dataDir, { recursive: true });
  await writeFile(join(fixture.dirs.dataDir, 'future-schema.json'), JSON.stringify({
    schemaVersion: DESKTOP_DATA_SCHEMA_VERSION + 1,
  }));

  await fixture.start();
  assert.equal(fixture.url, `${DESKTOP_SHELL_ORIGIN}/recovery.html`);
  const recoveryMenu = fixture.latestMenu;
  assert.equal(findMenuItemById(recoveryMenu, 'new-canvas').enabled, false);
  assert.equal(findMenuItemById(recoveryMenu, 'import-reference-sources').enabled, false);
  assert.equal(findMenuItemById(recoveryMenu, 'export-canvas').enabled, false);
  assert.equal(findMenuItemById(recoveryMenu, 'export-canvas-json').enabled, false);
  assert.equal(findMenuItemById(recoveryMenu, 'export-canvas-html').enabled, false);
  assert.equal(findMenuItemById(recoveryMenu, 'open-settings').enabled, false);
  assert.equal(findMenuItemById(recoveryMenu, 'switch-canvas-mode').enabled, false);
  assert.notEqual(findMenuItemById(recoveryMenu, 'open-releases').enabled, false);
  assert.notEqual(findMenuItemById(recoveryMenu, 'restart-engine').enabled, false);

  // Even forcing a click handler on a workbench item while on shell must NOT emit MENU_COMMAND
  fixture.sentEvents.length = 0;
  findMenuItemById(recoveryMenu, 'new-canvas').click();
  findMenuItemById(recoveryMenu, 'import-reference-sources').click();
  findMenuItemById(recoveryMenu, 'export-canvas-json').click();
  findMenuItemById(recoveryMenu, 'export-canvas-html').click();
  assert.deepEqual(
    fixture.sentEvents.filter((ev) => ev.channel === DESKTOP_PRELOAD_CHANNELS.MENU_COMMAND),
    [],
  );
});

test('desktop main T2 menu integration: dispatches undo/redo/quick-search/toggle-sidebar/fit-view and omits retired toggle-presentation (ADR-0039)', async (t) => {
  const fixture = await electronShellFixture(t, { osLocale: 'zh-CN', platform: 'darwin' });
  await fixture.start();
  assert.equal(fixture.url, `${DESKTOP_APP_ORIGIN}/`);

  // Sync writable Canvas Mode state
  const canvasState = {
    ...DEFAULT_DESKTOP_MENU_STATE,
    locale: 'zh',
    route: 'canvas',
    hasActiveCanvas: true,
    canWriteCanvas: true,
  };
  assert.equal(await fixture.invoke(DESKTOP_PRELOAD_CHANNELS.MENU_SYNC_STATE, canvasState), true);
  assert.equal(findMenuItemById(fixture.latestMenu, 'toggle-sidebar').enabled, true);
  assert.equal(findMenuItemById(fixture.latestMenu, 'fit-canvas-view').enabled, true);
  assert.equal(findMenuItemById(fixture.latestMenu, 'toggle-presentation'), null);

  // Clicking Edit + View T2 items emits exact allowlisted command IDs
  fixture.sentEvents.length = 0;
  for (const id of ['undo', 'redo', 'quick-search', 'toggle-sidebar', 'fit-canvas-view']) {
    findMenuItemById(fixture.latestMenu, id).click();
  }
  assert.deepEqual(
    fixture.sentEvents.filter((ev) => ev.channel === DESKTOP_PRELOAD_CHANNELS.MENU_COMMAND),
    [
      { channel: DESKTOP_PRELOAD_CHANNELS.MENU_COMMAND, payload: 'undo' },
      { channel: DESKTOP_PRELOAD_CHANNELS.MENU_COMMAND, payload: 'redo' },
      { channel: DESKTOP_PRELOAD_CHANNELS.MENU_COMMAND, payload: 'quick-search' },
      { channel: DESKTOP_PRELOAD_CHANNELS.MENU_COMMAND, payload: 'toggle-sidebar' },
      { channel: DESKTOP_PRELOAD_CHANNELS.MENU_COMMAND, payload: 'fit-canvas-view' },
    ],
  );

  // Switching to Session Mode disables Fit View while keeping Toggle Left Sidebar enabled
  assert.equal(
    await fixture.invoke(DESKTOP_PRELOAD_CHANNELS.MENU_SYNC_STATE, {
      ...canvasState,
      route: 'session',
      canWriteCanvas: false,
    }),
    true,
  );
  assert.equal(findMenuItemById(fixture.latestMenu, 'toggle-sidebar').enabled, true);
  assert.equal(findMenuItemById(fixture.latestMenu, 'fit-canvas-view').enabled, false);
  assert.equal(findMenuItemById(fixture.latestMenu, 'toggle-presentation'), null);
});

async function waitFor(predicate, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) {
      throw new Error('Timed out waiting for desktop shell condition');
    }
    await setImmediate();
  }
}

async function flushMicrotasks() {
  for (let i = 0; i < 8; i += 1) {
    await setImmediate();
  }
}

test('unified restart backend engine gate checks active tasks across Troubleshooting menu and Windows tray', async (t) => {
  let hasActiveTasks = true;
  let dialogReply = 0;
  const fixture = await electronShellFixture(t, {
    platform: 'win32',
    osLocale: 'zh-CN',
    activeTasks: () => hasActiveTasks,
    dialogResponse: () => dialogReply,
  });
  await fixture.start();
  assert.equal(fixture.url, `${DESKTOP_APP_ORIGIN}/`);

  // 1. Troubleshooting menu restart-engine with active tasks -> cancel aborts cleanly
  findMenuItemById(fixture.latestMenu, 'restart-engine').click();
  await waitFor(() => fixture.dialogCalls.length === 1);
  await flushMicrotasks();
  assert.equal(fixture.dialogCalls[0].type, 'warning');
  assert.match(fixture.dialogCalls[0].message, /重启后台引擎/);
  assert.equal(fixture.stopCalls, 0);
  assert.equal(fixture.url, `${DESKTOP_APP_ORIGIN}/`);

  // 2. Windows tray restart-engine with active tasks -> cancel aborts cleanly
  findMenuItemById(fixture.latestTrayMenu, 'restart-engine').click();
  await waitFor(() => fixture.dialogCalls.length === 2);
  await flushMicrotasks();
  assert.equal(fixture.stopCalls, 0);
  assert.equal(fixture.url, `${DESKTOP_APP_ORIGIN}/`);

  // 3. Switch to English and confirm via Troubleshooting menu -> transitions loading.html -> engine.restart() -> phytory-app://app/
  await fixture.invoke(DESKTOP_PRELOAD_CHANNELS.MENU_SYNC_STATE, {
    ...DEFAULT_DESKTOP_MENU_STATE,
    locale: 'en',
  });
  dialogReply = 1;
  fixture.navigationHistory.length = 0;
  findMenuItemById(fixture.latestMenu, 'restart-engine').click();
  await waitFor(() => fixture.stopCalls === 1 && fixture.url === `${DESKTOP_APP_ORIGIN}/`);
  assert.equal(fixture.dialogCalls.length, 3);
  assert.match(fixture.dialogCalls[2].message, /Restart the backend engine/i);
  assert.deepEqual(fixture.navigationHistory, [
    `${DESKTOP_SHELL_ORIGIN}/loading.html`,
    `${DESKTOP_APP_ORIGIN}/`,
  ]);
  assert.equal(fixture.stopCalls, 1);

  // 4. Idle (no active tasks) via Troubleshooting menu -> restarts immediately without prompting
  hasActiveTasks = false;
  fixture.navigationHistory.length = 0;
  findMenuItemById(fixture.latestMenu, 'restart-engine').click();
  await waitFor(() => fixture.stopCalls === 2 && fixture.url === `${DESKTOP_APP_ORIGIN}/`);
  assert.equal(fixture.dialogCalls.length, 3, 'idle restart must not prompt confirmation');
  assert.deepEqual(fixture.navigationHistory, [
    `${DESKTOP_SHELL_ORIGIN}/loading.html`,
    `${DESKTOP_APP_ORIGIN}/`,
  ]);
  assert.equal(fixture.stopCalls, 2);
});

test('recovery page and IPC expose only retryBoot, sanitizeAndRetry, and openLogsDir with sender checks and real dsh-app-boot sanitizeProfile', async (t) => {
  const { readFile: readShellFile } = await import('node:fs/promises');
  const { fileURLToPath } = await import('node:url');
  const { dirname, resolve } = await import('node:path');
  const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const recoveryHtml = await readShellFile(join(appRoot, 'shell', 'recovery.html'), 'utf8');
  assert.doesNotMatch(recoveryHtml, /安全模式|禁用全部领域包|隔离异常目录并恢复迁移前快照|打开备份目录|restartSafeMode|quarantineAndRestore|openBackupDir/);
  assert.match(recoveryHtml, /重新尝试启动/);
  assert.match(recoveryHtml, /重置配置补丁并重启/);
  assert.match(recoveryHtml, /打开日志目录/);
  assert.equal((recoveryHtml.match(/<button\b/g) ?? []).length, 3);

  const recoveryFixture = await electronShellFixture(t, {
    osLocale: 'zh-CN',
    platform: 'darwin',
  });
  const futureSchemaPath = join(recoveryFixture.dirs.dataDir, 'future-schema.json');
  await mkdir(recoveryFixture.dirs.dataDir, { recursive: true });
  await writeFile(futureSchemaPath, JSON.stringify({
    schemaVersion: DESKTOP_DATA_SCHEMA_VERSION + 1,
  }));
  await recoveryFixture.start();
  assert.equal(recoveryFixture.url, `${DESKTOP_SHELL_ORIGIN}/recovery.html`);
  assert.equal(findMenuItemById(recoveryFixture.latestMenu, 'restart-safe-mode'), null);
  assert.equal(findMenuItemById(recoveryFixture.latestMenu, 'open-backups-dir'), null);
  assert.equal(recoveryFixture.handlers.has('phytory:recovery:restart-safe-mode'), false);
  assert.equal(recoveryFixture.handlers.has('phytory:recovery:open-backup-dir'), false);
  assert.equal(recoveryFixture.handlers.has('phytory:recovery:quarantine-and-restore'), false);

  // Untrusted IPC senders rejected on new recovery channels
  for (const ch of [
    DESKTOP_PRELOAD_CHANNELS.RECOVERY_RETRY_BOOT,
    DESKTOP_PRELOAD_CHANNELS.RECOVERY_SANITIZE_AND_RETRY,
    DESKTOP_PRELOAD_CHANNELS.RECOVERY_OPEN_LOGS_DIR,
  ]) {
    await assert.rejects(
      recoveryFixture.invokeUntrusted(ch),
      /Unauthorized IPC sender/,
    );
  }

  // Action 3: Open logs directory
  assert.equal(await recoveryFixture.invoke(DESKTOP_PRELOAD_CHANNELS.RECOVERY_OPEN_LOGS_DIR), true);
  assert.equal(recoveryFixture.openedPaths.includes(recoveryFixture.dirs.logsDir), true);

  // Action 1: Retry boot fails cleanly while blocker remains, then succeeds once blocker is gone
  const failedRetry = await recoveryFixture.invoke(DESKTOP_PRELOAD_CHANNELS.RECOVERY_RETRY_BOOT);
  assert.equal(failedRetry.ok, false);
  assert.equal(recoveryFixture.url, `${DESKTOP_SHELL_ORIGIN}/recovery.html`);

  await rm(futureSchemaPath, { force: true });
  const okRetry = await recoveryFixture.invoke(DESKTOP_PRELOAD_CHANNELS.RECOVERY_RETRY_BOOT);
  assert.equal(okRetry.ok, true);
  assert.equal(recoveryFixture.url, `${DESKTOP_APP_ORIGIN}/`);

  // Action 2: Sanitize profile and restart backs up corrupted patch via real dsh-app-boot sanitizeProfile and preserves user files
  const { readdir, readFile } = await import('node:fs/promises');
  const realDshDir = resolve(appRoot, '..', '..', '.build', 'dsh-runtime', 'node_modules');
  const sanitizeFixture = await electronShellFixture(t, {
    osLocale: 'zh-CN',
    platform: 'darwin',
    extraEnv: { PHYTORY_DSH_NODE_MODULES: realDshDir },
  });
  const profDir = join(sanitizeFixture.dirs.dshHomeDir, 'desktop-profile');
  await mkdir(profDir, { recursive: true });
  await mkdir(sanitizeFixture.dirs.dataDir, { recursive: true });
  await writeFile(join(sanitizeFixture.dirs.dataDir, 'canvas.json'), '{"keep":true}\n');
  await writeFile(join(sanitizeFixture.dirs.dshHomeDir, 'cordis.patch.yml'), '- id: user\n  disabled: true\n');
  await writeFile(join(profDir, 'cordis.patch.yml'), 'bad: [yaml::');
  await writeFile(join(profDir, 'package.json'), JSON.stringify({
    name: 'phytory-desktop-profile',
    private: true,
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'bad-bundle'] } },
  }));
  await sanitizeFixture.start();
  const sanitizeRes = await sanitizeFixture.invoke(DESKTOP_PRELOAD_CHANNELS.RECOVERY_SANITIZE_AND_RETRY);
  assert.equal(sanitizeRes.ok, true);
  assert.match(sanitizeRes.backupPath, /cordis\.patch\.yml\.bak-\d+/);
  assert.equal(sanitizeFixture.url, `${DESKTOP_APP_ORIGIN}/`);
  assert.equal(await readFile(join(sanitizeFixture.dirs.dataDir, 'canvas.json'), 'utf8'), '{"keep":true}\n');
  assert.equal(await readFile(join(sanitizeFixture.dirs.dshHomeDir, 'cordis.patch.yml'), 'utf8'), '- id: user\n  disabled: true\n');
  const entries = await readdir(profDir);
  assert.ok(entries.some((e) => e.startsWith('cordis.patch.yml.bak-')));
});

test('enhanced native About dialog works on app and recovery shell pages in zh/en, copies sanitized diagnostics, and opens allowlisted Releases URL', async (t) => {
  const workDir = await mkdtemp(join(tmpdir(), 'phytory-main-about-'));
  t.after(() => rm(workDir, { recursive: true, force: true }));
  const pkgResources = join(workDir, 'pkg-resources');
  await seedPackagedResources(pkgResources);

  let dialogReply = 0;
  const capturedOpts = [];
  const fixture = await electronShellFixture(t, {
    platform: 'darwin',
    osLocale: 'zh-CN',
    isPackaged: true,
    resourcesPath: pkgResources,
    dialogResponse: () => dialogReply,
    ...makeStubBootDeps(capturedOpts),
  });
  await fixture.start();
  assert.equal(fixture.url, `${DESKTOP_APP_ORIGIN}/`);

  // 1. OK button (0) in zh on app page: shows bundled Python 3.13.1 + Forma 0.4.6 + MIT + THIRD_PARTY_NOTICES.md
  dialogReply = 0;
  findMenuItemById(fixture.latestMenu, 'about').click();
  await waitFor(() => fixture.dialogCalls.length === 1);
  await flushMicrotasks();
  const zhAbout = fixture.dialogCalls[0];
  assert.equal(zhAbout.title, '关于 禾络（Phytory）');
  assert.equal(zhAbout.message, '禾络（Phytory） v0.2.0');
  assert.deepEqual(zhAbout.buttons, ['确定', '复制诊断信息', '打开 GitHub Releases']);
  assert.match(zhAbout.detail, /hostContractVersion 2\.0\.0/);
  assert.doesNotMatch(zhAbout.detail, /常规模式|安全模式|运行模式/);
  assert.match(zhAbout.detail, /Python.*3\.13\.1/);
  assert.match(zhAbout.detail, /Forma CLI.*0\.4\.6/);
  assert.match(zhAbout.detail, /MIT/);
  assert.match(zhAbout.detail, /THIRD_PARTY_NOTICES\.md/);
  assert.equal(fixture.clipboardWrites.length, 0);
  assert.equal(fixture.externalUrls.length, 0);

  // 2. Switch to English and click "Copy Diagnostic Info" (1): writes sanitized text with zero private paths
  await fixture.invoke(DESKTOP_PRELOAD_CHANNELS.MENU_SYNC_STATE, {
    ...DEFAULT_DESKTOP_MENU_STATE,
    locale: 'en',
  });
  dialogReply = 1;
  findMenuItemById(fixture.latestMenu, 'about').click();
  await waitFor(() => fixture.clipboardWrites.length === 1);
  const enAbout = fixture.dialogCalls[1];
  assert.equal(enAbout.title, 'About Phytory');
  assert.deepEqual(enAbout.buttons, ['OK', 'Copy Diagnostic Info', 'Open GitHub Releases']);
  const diag = fixture.clipboardWrites[0];
  assert.match(diag, /0\.2\.0/);
  assert.match(diag, /hostContractVersion 2\.0\.0/);
  assert.match(diag, /Python 3\.13\.1.*bundled/i);
  assert.match(diag, /Forma CLI.*available=true.*0\.4\.6.*bundled/i);
  assert.match(diag, /THIRD_PARTY_NOTICES\.md/);
  assert.equal(diag.includes(fixture.root), false, 'diagnostics must never contain private data root path');
  assert.equal(diag.includes(fixture.dirs.dataDir), false, 'diagnostics must never contain dataDir');
  assert.equal(diag.includes(pkgResources), false, 'diagnostics must never contain resourcesPath');

  // 3. Click "Open GitHub Releases" (2): opens exact ADR-0007 allowlisted URL
  dialogReply = 2;
  findMenuItemById(fixture.latestMenu, 'about').click();
  await waitFor(() => fixture.externalUrls.length === 1);
  assert.deepEqual(fixture.externalUrls, ['https://github.com/GoooIce/phytory/releases']);

  // 4. Works zero-dependency on recovery.html shell page with no run mode line
  const recFixture = await electronShellFixture(t, {
    platform: 'win32',
    osLocale: 'zh-CN',
    dialogResponse: 1,
  });
  await mkdir(recFixture.dirs.dataDir, { recursive: true });
  await writeFile(join(recFixture.dirs.dataDir, 'future-schema.json'), JSON.stringify({
    schemaVersion: DESKTOP_DATA_SCHEMA_VERSION + 1,
  }));
  await recFixture.start();
  assert.equal(recFixture.url, `${DESKTOP_SHELL_ORIGIN}/recovery.html`);

  findMenuItemById(recFixture.latestMenu, 'about').click();
  await waitFor(() => recFixture.clipboardWrites.length === 1);
  assert.doesNotMatch(recFixture.dialogCalls[0].detail, /安全模式|常规模式|运行模式/);
  assert.match(recFixture.dialogCalls[0].detail, /Python 3\.13/);
  assert.match(recFixture.dialogCalls[0].detail, /Forma CLI/);
  assert.doesNotMatch(recFixture.clipboardWrites[0], /Run Mode/i);
  assert.equal(recFixture.clipboardWrites[0].includes(recFixture.root), false);
});

test('Windows system tray menu syncs dynamically with locale/surface/readOnly, restores/shows/focuses before command dispatch, and shares restart gate', async (t) => {
  let hasActiveTasks = true;
  let dialogReply = 0;
  const fixture = await electronShellFixture(t, {
    platform: 'win32',
    osLocale: 'zh-CN',
    activeTasks: () => hasActiveTasks,
    dialogResponse: () => dialogReply,
  });
  await fixture.start();
  assert.equal(fixture.trayInstances.length, 1);
  assert.ok(fixture.trayMenus.length >= 2, 'expected cold-start shell tray menu and post-boot app tray menu');

  // 1. Cold-start shell tray menu has perception status/actions + workbench entries disabled
  const shellTray = fixture.trayMenus[0];
  assert.deepEqual(
    shellTray.map((item) => (item.type === 'separator' ? '---' : `${item.id}:${item.label}`)),
    [
      'perception-status:状态：桌面感知与操控已关闭',
      'toggle-voice-listening:开始实时语音监听',
      'start-screen-ink:开始屏幕圈图',
      'pause-all-perception:暂停全部桌面感知与操控',
      '---',
      'show-main-window:显示主窗口',
      'new-canvas:新建画布',
      'new-session:新建会话',
      'switch-session-mode:切换至会话模式',
      'open-settings:设置…',
      '---',
      'restart-engine:重启后台引擎',
      'open-logs-dir:打开日志目录',
      '---',
      'quit:退出',
    ],
  );
  assert.equal(findMenuItemById(shellTray, 'toggle-voice-listening').enabled, false);
  assert.equal(findMenuItemById(shellTray, 'start-screen-ink').enabled, false);
  assert.equal(findMenuItemById(shellTray, 'pause-all-perception').enabled, false);
  assert.equal(findMenuItemById(shellTray, 'new-canvas').enabled, false);
  assert.equal(findMenuItemById(shellTray, 'new-session').enabled, false);
  assert.equal(findMenuItemById(shellTray, 'switch-session-mode').enabled, false);
  assert.equal(findMenuItemById(shellTray, 'open-settings').enabled, false);
  assert.notEqual(findMenuItemById(shellTray, 'show-main-window').enabled, false);
  assert.notEqual(findMenuItemById(shellTray, 'restart-engine').enabled, false);

  // 2. Post-boot app tray menu enables workbench entries
  assert.equal(findMenuItemById(fixture.latestTrayMenu, 'new-canvas').enabled, true);
  assert.equal(findMenuItemById(fixture.latestTrayMenu, 'new-session').enabled, true);
  assert.equal(findMenuItemById(fixture.latestTrayMenu, 'switch-session-mode').enabled, true);

  // 3. Minimized + hidden window: triggering tray workbench command restores -> shows -> focuses -> dispatches command
  fixture.window.minimize();
  fixture.window.hide();
  fixture.windowEvents.length = 0;
  fixture.sentEvents.length = 0;
  findMenuItemById(fixture.latestTrayMenu, 'new-canvas').click();
  assert.deepEqual(fixture.windowEvents, [
    'restore',
    'show',
    'focus',
    `send:${DESKTOP_PRELOAD_CHANNELS.MENU_COMMAND}:new-canvas`,
  ]);

  // 4. Syncing English + readOnly rebuilds tray in en and disables workbench entries
  const trayCountBefore = fixture.trayMenus.length;
  await fixture.invoke(DESKTOP_PRELOAD_CHANNELS.MENU_SYNC_STATE, {
    ...DEFAULT_DESKTOP_MENU_STATE,
    locale: 'en',
    readOnly: true,
  });
  assert.equal(fixture.trayMenus.length, trayCountBefore + 1);
  assert.equal(findMenuItemById(fixture.latestTrayMenu, 'show-main-window').label, 'Show Main Window');
  assert.equal(findMenuItemById(fixture.latestTrayMenu, 'switch-session-mode').label, 'Switch to Session Mode');
  assert.equal(findMenuItemById(fixture.latestTrayMenu, 'new-canvas').enabled, false);
  assert.equal(findMenuItemById(fixture.latestTrayMenu, 'new-session').enabled, false);
  assert.equal(findMenuItemById(fixture.latestTrayMenu, 'switch-session-mode').enabled, false);

  // 5. Tray restart-engine shares unified active-task confirmation gate; open-logs-dir opens logsDir
  findMenuItemById(fixture.latestTrayMenu, 'restart-engine').click();
  await waitFor(() => fixture.dialogCalls.length === 1);
  await flushMicrotasks();
  assert.equal(fixture.dialogCalls[0].type, 'warning');
  assert.equal(fixture.stopCalls, 0);

  findMenuItemById(fixture.latestTrayMenu, 'open-logs-dir').click();
  assert.deepEqual(fixture.openedPaths, [fixture.dirs.logsDir]);
});

test('restricted native text context menu stays silent on blank canvas/cards and pops up localized edit/selection menus with dev-only Inspect Element', async (t) => {
  // 1. Development mode (isPackaged: false)
  const devFixture = await electronShellFixture(t, {
    platform: 'darwin',
    osLocale: 'zh-CN',
    isPackaged: false,
  });
  await devFixture.start();

  // Blank canvas / unselected node card -> zero native popup even in dev mode
  devFixture.emitContextMenu({ isEditable: false, selectionText: '', x: 300, y: 200 });
  devFixture.emitContextMenu({ isEditable: false, selectionText: '   \n  ', x: 310, y: 210 });
  assert.equal(devFixture.contextMenuPopups.length, 0);

  // Editable input in zh dev mode -> 6 edit roles + Inspect Element
  devFixture.emitContextMenu({ isEditable: true, selectionText: '', x: 120, y: 240 });
  assert.equal(devFixture.contextMenuPopups.length, 1);
  const editablePopup = devFixture.contextMenuPopups[0];
  assert.deepEqual(
    editablePopup.template.filter((i) => i.type !== 'separator').map((i) => `${i.role ?? i.id}:${i.label}`),
    [
      'undo:撤销',
      'redo:重做',
      'cut:剪切',
      'copy:复制',
      'paste:粘贴',
      'selectAll:全选',
      'inspect-element:检查元素',
    ],
  );
  editablePopup.template.at(-1).click();
  assert.deepEqual(devFixture.inspectElementCalls, [{ x: 120, y: 240 }]);

  // Switch locale to en -> read-only selection shows Copy + Inspect Element
  await devFixture.invoke(DESKTOP_PRELOAD_CHANNELS.MENU_SYNC_STATE, {
    ...DEFAULT_DESKTOP_MENU_STATE,
    locale: 'en',
  });
  devFixture.emitContextMenu({ isEditable: false, selectionText: 'Selected citation', x: 50, y: 60 });
  assert.equal(devFixture.contextMenuPopups.length, 2);
  const roDevPopup = devFixture.contextMenuPopups[1];
  assert.deepEqual(
    roDevPopup.template.filter((i) => i.type !== 'separator').map((i) => `${i.role ?? i.id}:${i.label}`),
    ['copy:Copy', 'inspect-element:Inspect Element'],
  );
  roDevPopup.template.at(-1).click();
  assert.deepEqual(devFixture.inspectElementCalls, [{ x: 120, y: 240 }, { x: 50, y: 60 }]);

  // 2. Packaged mode (isPackaged: true) -> never includes Inspect Element
  const workDir = await mkdtemp(join(tmpdir(), 'phytory-main-ctx-pkg-'));
  t.after(() => rm(workDir, { recursive: true, force: true }));
  const pkgResources = join(workDir, 'pkg-resources');
  await seedPackagedResources(pkgResources);
  const pkgFixture = await electronShellFixture(t, {
    platform: 'win32',
    osLocale: 'en-US',
    isPackaged: true,
    resourcesPath: pkgResources,
    ...makeStubBootDeps([]),
  });
  await pkgFixture.start();

  pkgFixture.emitContextMenu({ isEditable: false, selectionText: '', x: 10, y: 10 });
  assert.equal(pkgFixture.contextMenuPopups.length, 0);

  pkgFixture.emitContextMenu({ isEditable: false, selectionText: 'Read-only quote', x: 40, y: 80 });
  assert.equal(pkgFixture.contextMenuPopups.length, 1);
  assert.deepEqual(pkgFixture.contextMenuPopups[0].template, [{ role: 'copy', label: 'Copy' }]);
});

test('Electron 44 navigation events ignore subframe did-navigate-in-page and did-start-navigation while flipping surface on main-frame navigations', async (t) => {
  const fixture = await electronShellFixture(t, { osLocale: 'zh-CN', platform: 'darwin' });
  await fixture.start();
  assert.equal(fixture.url, `${DESKTOP_APP_ORIGIN}/`);
  assert.equal(findMenuItemById(fixture.latestMenu, 'new-canvas').enabled, true);

  const menusBeforeSubframe = fixture.appliedMenus.length;

  // 1. Subframe did-navigate-in-page uses Electron 44 signature:
  //    (event, url, isMainFrame, frameProcessId, frameRoutingId)
  //    Passing truthy frameProcessId (12) as arg 4 must NOT be mistaken for isMainFrame.
  fixture.window.webContents.emit('did-navigate-in-page', {}, 'about:blank#hash', false, 12, 34);
  fixture.window.webContents.emit('did-navigate-in-page', {}, 'https://sandbox.invalid/#view', false, 56, 78);
  assert.equal(fixture.appliedMenus.length, menusBeforeSubframe, 'subframe in-page navigation must not rebuild menu');
  assert.equal(findMenuItemById(fixture.latestMenu, 'new-canvas').enabled, true);

  // 2. Subframe did-start-navigation (both Electron 44 Event details object and legacy positional args)
  fixture.window.webContents.emit('did-start-navigation', {
    url: 'https://sandbox.invalid/panel',
    isSameDocument: false,
    isMainFrame: false,
  });
  fixture.window.webContents.emit('did-start-navigation', {}, 'about:blank', false, false, 12, 34);
  assert.equal(fixture.appliedMenus.length, menusBeforeSubframe, 'subframe did-start-navigation must not rebuild menu');
  assert.equal(findMenuItemById(fixture.latestMenu, 'new-canvas').enabled, true);

  // Workbench command dispatch still succeeds while on app surface
  fixture.sentEvents.length = 0;
  findMenuItemById(fixture.latestMenu, 'new-canvas').click();
  assert.deepEqual(fixture.sentEvents, [
    { channel: DESKTOP_PRELOAD_CHANNELS.MENU_COMMAND, payload: 'new-canvas' },
  ]);

  // 3. Main-frame did-navigate-in-page DOES flip surface to shell (fail-closed)
  fixture.window.webContents.emit(
    'did-navigate-in-page',
    {},
    `${DESKTOP_SHELL_ORIGIN}/recovery.html#err`,
    true,
    12,
    34,
  );
  assert.equal(findMenuItemById(fixture.latestMenu, 'new-canvas').enabled, false);
  fixture.sentEvents.length = 0;
  findMenuItemById(fixture.latestMenu, 'new-canvas').click();
  assert.deepEqual(fixture.sentEvents, []);

  // Main-frame did-navigate-in-page back to app origin restores app surface
  fixture.window.webContents.emit('did-navigate-in-page', {}, `${DESKTOP_APP_ORIGIN}/#canvas`, true, 12, 34);
  assert.equal(findMenuItemById(fixture.latestMenu, 'new-canvas').enabled, true);

  // 4. Main-frame did-start-navigation (Electron 44 Event details object) flips surface to shell
  fixture.window.webContents.emit('did-start-navigation', {
    url: `${DESKTOP_SHELL_ORIGIN}/loading.html`,
    isSameDocument: false,
    isMainFrame: true,
  });
  assert.equal(findMenuItemById(fixture.latestMenu, 'new-canvas').enabled, false);
});

test('Electron media permission security matrix enforces 4-factor audio-only whitelist and zero cold-start OS prompts', async (t) => {
  const fixture = await electronShellFixture(t, { platform: 'darwin' });
  await fixture.start();

  // Zero OS permission prompts on cold start
  assert.deepEqual(fixture.askForMediaAccessCalls, []);

  // Default state: Live Voice Listening is OFF -> even valid mainWindow audio request is DENIED
  assert.equal(
    fixture.requestPermission(fixture.window.webContents, 'media', {
      mediaTypes: ['audio'],
      requestingUrl: `${DESKTOP_APP_ORIGIN}/`,
      isMainFrame: true,
    }),
    false,
  );

  // Enable experimental master switch + Live Voice Listening via trusted app IPC
  const updated = await fixture.invoke(DESKTOP_PRELOAD_CHANNELS.CAPABILITIES_UPDATE, {
    experimentalDesktopCapabilitiesEnabled: true,
    voiceListeningEnabled: true,
    blockSystemInput: false, // adversarial attempt must be ignored
  });
  assert.equal(updated.effective.voiceListeningEnabled, true);
  assert.equal(updated.effective.blockSystemInput, true);
  assert.equal(updated.blockSystemInput, true);
  assert.equal('blockSystemInput' in updated.prefs, false);
  assert.equal(updated.restartRequired, true);

  // 1. All 4 conditions satisfied -> ALLOW pure audio
  assert.equal(
    fixture.requestPermission(fixture.window.webContents, 'media', {
      mediaTypes: ['audio'],
      requestingUrl: `${DESKTOP_APP_ORIGIN}/`,
      isMainFrame: true,
    }),
    true,
  );

  // 2. Reject video or mixed audio+video or empty mediaTypes
  assert.equal(
    fixture.requestPermission(fixture.window.webContents, 'media', {
      mediaTypes: ['video'],
      requestingUrl: `${DESKTOP_APP_ORIGIN}/`,
      isMainFrame: true,
    }),
    false,
  );
  assert.equal(
    fixture.requestPermission(fixture.window.webContents, 'media', {
      mediaTypes: ['audio', 'video'],
      requestingUrl: `${DESKTOP_APP_ORIGIN}/`,
      isMainFrame: true,
    }),
    false,
  );
  assert.equal(
    fixture.requestPermission(fixture.window.webContents, 'media', {
      mediaTypes: [],
      requestingUrl: `${DESKTOP_APP_ORIGIN}/`,
      isMainFrame: true,
    }),
    false,
  );
  assert.equal(
    fixture.requestPermission(fixture.window.webContents, 'media', {
      requestingUrl: `${DESKTOP_APP_ORIGIN}/`,
      isMainFrame: true,
    }),
    false,
  );

  // 3. Reject non-media permissions
  for (const perm of ['notifications', 'geolocation', 'display-capture', 'clipboard-read', 'openExternal']) {
    assert.equal(
      fixture.requestPermission(fixture.window.webContents, perm, {
        mediaTypes: ['audio'],
        requestingUrl: `${DESKTOP_APP_ORIGIN}/`,
        isMainFrame: true,
      }),
      false,
      `expected permission ${perm} to be denied`,
    );
  }

  // 4. Reject non-mainWindow webContents
  const foreignWc = { mainFrame: { url: `${DESKTOP_APP_ORIGIN}/` } };
  assert.equal(
    fixture.requestPermission(foreignWc, 'media', {
      mediaTypes: ['audio'],
      requestingUrl: `${DESKTOP_APP_ORIGIN}/`,
      isMainFrame: true,
    }),
    false,
  );

  // 5. Reject subframe or untrusted/shell requestingUrl
  assert.equal(
    fixture.requestPermission(fixture.window.webContents, 'media', {
      mediaTypes: ['audio'],
      requestingUrl: `${DESKTOP_APP_ORIGIN}/`,
      isMainFrame: false,
    }),
    false,
  );
  assert.equal(
    fixture.requestPermission(fixture.window.webContents, 'media', {
      mediaTypes: ['audio'],
      requestingUrl: `${DESKTOP_SHELL_ORIGIN}/loading.html`,
      isMainFrame: true,
    }),
    false,
  );
  assert.equal(
    fixture.requestPermission(fixture.window.webContents, 'media', {
      mediaTypes: ['audio'],
      requestingUrl: 'https://evil.example/',
      isMainFrame: true,
    }),
    false,
  );

  // 6. Pause-all immediately revokes audio permission
  const paused = await fixture.invoke(DESKTOP_PRELOAD_CHANNELS.CAPABILITIES_PAUSE_ALL);
  assert.equal(paused.effective.voiceListeningEnabled, false);
  assert.equal(paused.effective.timelineMemoryEnabled, false);
  assert.equal(paused.effective.cuaEnabled, false);
  assert.equal(
    fixture.requestPermission(fixture.window.webContents, 'media', {
      mediaTypes: ['audio'],
      requestingUrl: `${DESKTOP_APP_ORIGIN}/`,
      isMainFrame: true,
    }),
    false,
  );

  // 7. Capabilities & permissions IPC channels reject untrusted AND shell senders
  for (const appOnlyChannel of [
    DESKTOP_PRELOAD_CHANNELS.CAPABILITIES_GET,
    DESKTOP_PRELOAD_CHANNELS.CAPABILITIES_UPDATE,
    DESKTOP_PRELOAD_CHANNELS.CAPABILITIES_PAUSE_ALL,
    DESKTOP_PRELOAD_CHANNELS.PERMISSIONS_MEDIA_STATUS,
    DESKTOP_PRELOAD_CHANNELS.PERMISSIONS_OPEN_SYSTEM_SETTINGS,
    DESKTOP_PRELOAD_CHANNELS.SUBTITLE_BAR_SYNC,
    DESKTOP_PRELOAD_CHANNELS.SCREEN_INK_DISPATCH,
  ]) {
    await assert.rejects(fixture.invokeUntrusted(appOnlyChannel, {}), /Unauthorized IPC sender/);
    await assert.rejects(fixture.invokeFromShell(appOnlyChannel, {}), /Unauthorized IPC sender/);
  }

  // 8. Media status check is strictly read-only (including accessibility with prompt=false) and openSystemSettings enforces target allowlist
  const mediaStatus = await fixture.invoke(DESKTOP_PRELOAD_CHANNELS.PERMISSIONS_MEDIA_STATUS);
  assert.deepEqual(mediaStatus, { microphone: 'not-determined', screen: 'not-determined', accessibility: 'denied' });
  assert.deepEqual(fixture.accessibilityPromptCalls, [false]);
  assert.deepEqual(fixture.askForMediaAccessCalls, []);
  assert.equal(await fixture.invoke(DESKTOP_PRELOAD_CHANNELS.PERMISSIONS_OPEN_SYSTEM_SETTINGS, 'microphone'), true);
  assert.equal(await fixture.invoke(DESKTOP_PRELOAD_CHANNELS.PERMISSIONS_OPEN_SYSTEM_SETTINGS, 'evil-target'), false);
  assert.equal(fixture.externalUrls.length, 1);
  assert.match(fixture.externalUrls[0], /Privacy_Microphone/);
  assert.equal(fixture.createdBrowserWindows.length, 1);

  // 8b. Opening macOS Accessibility settings opens Privacy_Accessibility AND spawns the isolated drag-guide card beside System Settings
  const accFixture = await electronShellFixture(t, {
    platform: 'darwin',
    execPath: '/Applications/Phytory.app/Contents/MacOS/Phytory',
    findSystemSettingsBounds: async () => ({ x: 300, y: 120, width: 715, height: 640 }),
  });
  await accFixture.start();
  assert.equal(
    await accFixture.invoke(DESKTOP_PRELOAD_CHANNELS.PERMISSIONS_OPEN_SYSTEM_SETTINGS, 'accessibility', {
      locale: 'zh',
      theme: 'precision-dark',
    }),
    true,
  );
  assert.equal(accFixture.externalUrls.length, 1);
  assert.match(accFixture.externalUrls[0], /Privacy_Accessibility/);
  const waitDeadline = Date.now() + 500;
  while (Date.now() < waitDeadline && !accFixture.createdBrowserWindows[1]?.isVisible()) {
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.equal(accFixture.createdBrowserWindows.length, 2);
  const guideWin = accFixture.createdBrowserWindows[1];
  assert.equal(guideWin.isVisible(), true);
  assert.equal(guideWin.webContents.mainFrame.url, `${DESKTOP_SHELL_ORIGIN}/permission-guide.html`);
  assert.equal(guideWin.getBounds().x, 300 + 715 + 10);
  await accFixture.handlers.get('phytory:permission-guide-overlay:close')({
    sender: guideWin.webContents,
    senderFrame: guideWin.webContents.mainFrame,
  });
  assert.equal(guideWin.isVisible(), false);

  // 9. --safe-mode / PHYTORY_SAFE_MODE=1 no longer suppress media permission when voiceListeningEnabled = true
  const legacySafeFixture = await electronShellFixture(t, {
    platform: 'darwin',
    safeMode: true,
    safeModeArg: true,
    extraEnv: { PHYTORY_DATA_DIR: fixture.root },
  });
  const { saveDesktopPrefs } = await import('../src/desktop-prefs.mjs');
  await saveDesktopPrefs(legacySafeFixture.dirs.desktopPrefsFile, {
    experimentalDesktopCapabilitiesEnabled: true,
    voiceListeningEnabled: true,
  });
  await legacySafeFixture.start();
  assert.equal(
    legacySafeFixture.requestPermission(legacySafeFixture.window.webContents, 'media', {
      mediaTypes: ['audio'],
      requestingUrl: `${DESKTOP_APP_ORIGIN}/`,
      isMainFrame: true,
    }),
    true,
  );
});

test('timelineMemory capability updates and pauseAll hot-sync /thoughtdag/api/timeline-memory/config without restartRequired', async (t) => {
  const hostPosts = [];
  const fixture = await electronShellFixture(t, {
    platform: 'darwin',
    fetchFn: async (url, init = {}) => {
      const urlStr = String(url);
      if (urlStr.includes('/thoughtdag/api/timeline-memory/config')) {
        hostPosts.push({
          url: urlStr,
          method: init.method,
          body: JSON.parse(String(init.body ?? '{}')),
        });
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response(null, { status: 303, headers: { 'set-cookie': 'dsh_session=hot-sync-token; HttpOnly' } });
    },
  });
  await fixture.start();

  const enabled = await fixture.invoke(DESKTOP_PRELOAD_CHANNELS.CAPABILITIES_UPDATE, {
    experimentalDesktopCapabilitiesEnabled: true,
    timelineMemoryEnabled: true,
    timelineAppWhitelist: ['Zotero', 'Preview'],
    timelineRetentionDays: 5,
    timelineMaxBytes: 512 * 1024 * 1024,
  });
  assert.equal(enabled.effective.timelineMemoryEnabled, true);
  assert.equal(enabled.restartRequired, false);
  assert.equal(hostPosts.length, 1);
  assert.deepEqual(hostPosts[0].body, {
    enabled: true,
    paused: false,
    timelineAppWhitelist: ['Zotero', 'Preview'],
    timelineRetentionDays: 5,
    timelineMaxBytes: 512 * 1024 * 1024,
  });

  const paused = await fixture.invoke(DESKTOP_PRELOAD_CHANNELS.CAPABILITIES_PAUSE_ALL);
  assert.equal(paused.effective.timelineMemoryEnabled, false);
  assert.equal(hostPosts.length, 2);
  assert.equal(hostPosts[1].body.enabled, false);
  assert.equal(hostPosts[1].body.paused, true);
});

test('macOS menu bar Tray & Windows Tray mirror perception recording state without floating window and execute pause-all-perception (#311)', async (t) => {
  for (const platform of ['darwin', 'win32']) {
    const fixture = await electronShellFixture(t, { platform, osLocale: 'zh-CN' });
    await fixture.start();

    if (platform === 'darwin') {
      assert.equal(fixture.trayInstances.length, 0, 'macOS must not create menu bar Tray when all perception capabilities are off');
      assert.equal(findMenuItemById(fixture.latestMenu, 'toggle-voice-listening'), null);
      assert.equal(findMenuItemById(fixture.latestMenu, 'start-screen-ink'), null);
      assert.equal(findMenuItemById(fixture.latestMenu, 'pause-all-perception'), null);
    } else {
      assert.equal(fixture.trayInstances.length, 1, 'expected Tray instance on win32');
      assert.equal(findMenuItemById(fixture.latestMenu, 'toggle-voice-listening'), null);
    }

    // Enabling ONLY Desktop Timeline Memory creates macOS Tray (and updates status/tooltip)
    // and exposes the View menu perception group WITHOUT opening any floating window (ADR-0040 §5)
    await fixture.invoke(DESKTOP_PRELOAD_CHANNELS.CAPABILITIES_UPDATE, {
      experimentalDesktopCapabilitiesEnabled: true,
      timelineMemoryEnabled: true,
      voiceListeningEnabled: false,
      cuaEnabled: false,
    });
    assert.equal(fixture.trayInstances.length, 1, `expected Tray instance on ${platform} when perception is enabled`);
    assert.ok(findMenuItemById(fixture.latestMenu, 'toggle-voice-listening'));
    assert.ok(findMenuItemById(fixture.latestMenu, 'start-screen-ink'));
    assert.ok(findMenuItemById(fixture.latestMenu, 'pause-all-perception'));
    if (platform === 'darwin') {
      assert.equal(fixture.trayInstances[0].icon.templateImage, true, 'macOS menu bar tray icon must be a template image');
    }
    assert.equal(fixture.windowOptions.length, 1, `${platform}: timeline-only must never spawn a floating window`);
    assert.equal(
      await fixture.invoke(DESKTOP_PRELOAD_CHANNELS.SUBTITLE_BAR_SYNC, { visible: true }),
      false,
      `${platform}: subtitle bar sync must stay closed when voice listening is off`,
    );
    assert.match(fixture.trayTooltips.at(-1), /时间轴记忆录制中/);
    assert.match(findMenuItemById(fixture.latestTrayMenu, 'perception-status').label, /时间轴记忆录制中/);
    if (platform === 'darwin') {
      assert.match(fixture.trayTitles.at(-1), /记忆|REC/);
    }

    // Triggering pause-all-perception from tray while main window is hidden stops capabilities in main,
    // resets/destroys macOS tray, hides View menu perception group, dispatches MENU_COMMAND to renderer,
    // and does NOT force-show hidden window
    fixture.window.hide();
    fixture.windowEvents.length = 0;
    fixture.sentEvents.length = 0;
    const prevTrayMenu = fixture.latestTrayMenu;
    findMenuItemById(prevTrayMenu, 'pause-all-perception').click();
    if (platform === 'darwin') {
      await waitFor(() => fixture.trayDestroyCalls === 1);
      assert.equal(fixture.trayInstances[0].destroyed, true, 'macOS Tray must be destroyed when all perception capabilities are turned off');
    } else {
      await waitFor(() => !/时间轴记忆录制中/.test(fixture.trayTooltips.at(-1) ?? ''));
      assert.equal(fixture.trayInstances[0].destroyed, false, 'win32 Tray stays alive across pause-all');
    }
    const afterPause = await fixture.invoke(DESKTOP_PRELOAD_CHANNELS.CAPABILITIES_GET);
    assert.equal(afterPause.effective.timelineMemoryEnabled, false);
    assert.equal(afterPause.effective.voiceListeningEnabled, false);
    assert.equal(afterPause.effective.cuaEnabled, false);
    assert.equal(findMenuItemById(fixture.latestMenu, 'toggle-voice-listening'), null);
    assert.equal(
      fixture.sentEvents.some(
        (evt) => evt.channel === DESKTOP_PRELOAD_CHANNELS.MENU_COMMAND && evt.payload === 'pause-all-perception',
      ),
      true,
    );
    assert.equal(fixture.windowEvents.includes('show'), false, 'tray pause-all should not steal focus by showing hidden window');

    if (platform === 'darwin') {
      // Enabling voiceListeningEnabled even while live capture is inactive MUST recreate macOS Tray and View perception group
      await fixture.invoke(DESKTOP_PRELOAD_CHANNELS.CAPABILITIES_UPDATE, {
        experimentalDesktopCapabilitiesEnabled: true,
        voiceListeningEnabled: true,
      });
      assert.equal(fixture.trayInstances.length, 2, 'macOS Tray must be recreated when voice capability is enabled');
      assert.equal(fixture.trayTitles.at(-1), '', 'inactive voice capture must not show live recording badge');
      assert.equal(findMenuItemById(fixture.latestMenu, 'toggle-voice-listening').label, '开始实时语音监听');
      await fixture.invoke(DESKTOP_PRELOAD_CHANNELS.CAPABILITIES_PAUSE_ALL);
      assert.equal(fixture.trayInstances[1].destroyed, true);
      assert.equal(findMenuItemById(fixture.latestMenu, 'toggle-voice-listening'), null);
    } else {
      // Triggering open-settings from tray shows/focuses main window and dispatches open-settings
      fixture.windowEvents.length = 0;
      findMenuItemById(fixture.latestTrayMenu, 'open-settings').click();
      assert.deepEqual(fixture.windowEvents, [
        'show',
        'focus',
        `send:${DESKTOP_PRELOAD_CHANNELS.MENU_COMMAND}:open-settings`,
      ]);
    }
  }
});

test('Screen Ink overlay window spawned via main.mjs is isolated from main IPC, credentials, and loopback dsh cookies (#313)', async (t) => {
  const fixture = await electronShellFixture(t, { platform: 'darwin' });
  await fixture.start();

  // Screen Ink dispatch is gated behind experimentalDesktopCapabilitiesEnabled
  const blockedBeforeOptIn = await fixture.invoke(DESKTOP_PRELOAD_CHANNELS.SCREEN_INK_DISPATCH, {
    action: 'annotate',
    coordinateSpace: 'normalized',
    primitives: [
      { kind: 'highlight_box', x: 0.1, y: 0.1, width: 0.25, height: 0.2, color: 'accent', label: 'Inspect' },
    ],
  });
  assert.equal(blockedBeforeOptIn, false);
  await fixture.invoke(DESKTOP_PRELOAD_CHANNELS.CAPABILITIES_UPDATE, {
    experimentalDesktopCapabilitiesEnabled: true,
  });

  // Trigger Model -> User annotation through mainWindow SCREEN_INK_DISPATCH
  const ok = await fixture.invoke(DESKTOP_PRELOAD_CHANNELS.SCREEN_INK_DISPATCH, {
    action: 'annotate',
    coordinateSpace: 'normalized',
    primitives: [
      { kind: 'highlight_box', x: 0.1, y: 0.1, width: 0.25, height: 0.2, color: 'accent', label: 'Inspect' },
    ],
  });
  assert.equal(ok, true);
  assert.equal(fixture.createdBrowserWindows.length, 2);

  const mainWin = fixture.createdBrowserWindows[0];
  const overlayWin = fixture.createdBrowserWindows[1];
  assert.notEqual(overlayWin.webContents.id, mainWin.webContents.id);
  assert.match(fixture.windowOptions[1].webPreferences.preload, /screen-ink-preload\.cjs$/);
  assert.equal(overlayWin.webContents.mainFrame.url, `${DESKTOP_SHELL_ORIGIN}/screen-ink.html`);

  // Overlay window MUST NOT be allowed to call ANY main window IPC (credentials, wizard, capabilities, menu)
  const overlaySender = {
    sender: overlayWin.webContents,
    senderFrame: overlayWin.webContents.mainFrame,
  };
  for (const sensitiveChannel of [
    DESKTOP_PRELOAD_CHANNELS.CREDENTIALS_DESCRIBE,
    DESKTOP_PRELOAD_CHANNELS.CREDENTIALS_SET,
    DESKTOP_PRELOAD_CHANNELS.WIZARD_WRITE_SECRET,
    DESKTOP_PRELOAD_CHANNELS.CAPABILITIES_UPDATE,
    DESKTOP_PRELOAD_CHANNELS.SCREEN_INK_DISPATCH,
  ]) {
    await assert.rejects(
      () => fixture.handlers.get(sensitiveChannel)(overlaySender, {}),
      /Unauthorized IPC sender/,
      `overlay window must be rejected on ${sensitiveChannel}`,
    );
  }

  // Loopback dsh WebSocket cookie injection MUST NOT inject auth cookie for overlay window
  const wsRes = fixture.interceptWsHeaders({
    webContentsId: overlayWin.webContents.id,
    url: 'ws://127.0.0.1:43121/socket',
    requestHeaders: { Origin: DESKTOP_SHELL_ORIGIN },
  });
  assert.deepEqual(wsRes, {});

  // Emergency pause-all clears Screen Ink overlay immediately
  await fixture.invoke(DESKTOP_PRELOAD_CHANNELS.CAPABILITIES_PAUSE_ALL);
  assert.equal(overlayWin.isVisible(), false);
});

test('Floating Subtitle Bar window via main.mjs enforces strict ADR-0040 §5 visibility, isolated preload/IPC/WS boundary, Screen Ink coordination, and emergency hide on darwin & win32 (#314)', async (t) => {
  for (const platform of ['darwin', 'win32']) {
    const fixture = await electronShellFixture(t, { platform });
    await fixture.start();

    const mainWin = fixture.createdBrowserWindows[0];

    // 1. Timeline Memory + CUA enabled WITHOUT voice listening -> blur/hide NEVER creates floating subtitle window
    await fixture.invoke(DESKTOP_PRELOAD_CHANNELS.CAPABILITIES_UPDATE, {
      experimentalDesktopCapabilitiesEnabled: true,
      timelineMemoryEnabled: true,
      cuaEnabled: true,
      voiceListeningEnabled: false,
    });
    mainWin.blur();
    assert.equal(
      await fixture.invoke(DESKTOP_PRELOAD_CHANNELS.SUBTITLE_BAR_SYNC, { listening: true, partialText: 'blocked' }),
      false,
    );
    assert.equal(fixture.createdBrowserWindows.length, 1, `${platform}: timeline+CUA without voice must never spawn subtitle window`);

    // 2. Enable Live Voice while main window is focused -> stays hidden (InlineVoiceBar handles focused window)
    mainWin.focus();
    await fixture.invoke(DESKTOP_PRELOAD_CHANNELS.CAPABILITIES_UPDATE, {
      experimentalDesktopCapabilitiesEnabled: true,
      voiceListeningEnabled: true,
    });
    assert.equal(
      await fixture.invoke(DESKTOP_PRELOAD_CHANNELS.SUBTITLE_BAR_SYNC, {
        listening: true,
        mode: 'canvas',
        phase: 'listening_partial',
        boundTargetLabel: '灵敏度分析画布',
        partialText: '对比两组回归残差',
        theme: 'precision-dark',
        locale: 'zh',
      }),
      false,
    );
    assert.equal(fixture.createdBrowserWindows.length, 1, `${platform}: focused main window must not spawn floating subtitle window`);

    // 3. Main window loses focus -> lazily spawns isolated focus-free floating subtitle window
    fixture.sentEvents.length = 0;
    mainWin.blur();
    await waitFor(() => fixture.createdBrowserWindows.length === 2 && fixture.createdBrowserWindows[1].isVisible());

    const subWin = fixture.createdBrowserWindows[1];
    assert.notEqual(subWin.webContents.id, mainWin.webContents.id);
    assert.equal(fixture.windowOptions[1].focusable, false);
    assert.equal(fixture.windowOptions[1].skipTaskbar, true);
    assert.match(fixture.windowOptions[1].webPreferences.preload, /subtitle-bar-preload\.cjs$/);
    assert.equal(subWin.webContents.mainFrame.url, `${DESKTOP_SHELL_ORIGIN}/subtitle-bar.html`);
    assert.equal(subWin.isFocused(), false, `${platform}: floating subtitle bar must never steal focus`);
    assert.equal(
      fixture.sentEvents.some(
        (evt) => evt.channel === DESKTOP_PRELOAD_CHANNELS.SUBTITLE_BAR_ON_EVENT
          && evt.payload?.type === 'visibility-changed'
          && evt.payload?.visible === true,
      ),
      true,
    );

    // 4. Security isolation: subtitle window rejected on ALL sensitive main IPC channels AND gets ZERO loopback WS cookies
    const subSender = {
      sender: subWin.webContents,
      senderFrame: subWin.webContents.mainFrame,
    };
    for (const sensitiveChannel of [
      DESKTOP_PRELOAD_CHANNELS.CREDENTIALS_DESCRIBE,
      DESKTOP_PRELOAD_CHANNELS.CREDENTIALS_SET,
      DESKTOP_PRELOAD_CHANNELS.WIZARD_WRITE_SECRET,
      DESKTOP_PRELOAD_CHANNELS.CAPABILITIES_UPDATE,
      DESKTOP_PRELOAD_CHANNELS.SUBTITLE_BAR_SYNC,
      DESKTOP_PRELOAD_CHANNELS.SCREEN_INK_DISPATCH,
    ]) {
      await assert.rejects(
        () => fixture.handlers.get(sensitiveChannel)(subSender, {}),
        /Unauthorized IPC sender/,
        `${platform}: subtitle window must be rejected on ${sensitiveChannel}`,
      );
    }
    const wsRes = fixture.interceptWsHeaders({
      webContentsId: subWin.webContents.id,
      url: 'ws://127.0.0.1:43121/socket',
      requestHeaders: { Origin: DESKTOP_SHELL_ORIGIN },
    });
    assert.deepEqual(wsRes, {});

    // 5. Clicking Screen Ink brush on floating subtitle bar launches Screen Ink capture, yields subtitle bar, and restores after cancel/submit
    const inkStartRes = await fixture.handlers.get(FLOATING_SUBTITLE_OVERLAY_CHANNELS.ACTION)(subSender, {
      kind: 'start-screen-ink',
    });
    assert.equal(inkStartRes.ok, true);
    await waitFor(() => fixture.createdBrowserWindows.length === 3);
    const inkWin = fixture.createdBrowserWindows[2];
    assert.equal(inkWin.webContents.mainFrame.url, `${DESKTOP_SHELL_ORIGIN}/screen-ink.html`);
    assert.equal(subWin.isVisible(), false, `${platform}: subtitle bar yields during Screen Ink capture`);

    await fixture.handlers.get(SCREEN_INK_OVERLAY_CHANNELS.CANCEL)(
      { sender: inkWin.webContents, senderFrame: inkWin.webContents.mainFrame },
      'escape',
    );
    await waitFor(() => subWin.isVisible());
    assert.equal(subWin.isFocused(), false);

    // 6. Focus-main-window CTA restores/focuses main window and automatically hides floating subtitle bar
    await fixture.handlers.get(FLOATING_SUBTITLE_OVERLAY_CHANNELS.ACTION)(subSender, {
      kind: 'focus-main-window',
    });
    await waitFor(() => !subWin.isVisible());
    assert.equal(mainWin.isFocused(), true);

    // 7. Re-blur shows subtitle bar again; emergency pause-all immediately hides subtitle bar
    mainWin.blur();
    await waitFor(() => subWin.isVisible());
    await fixture.invoke(DESKTOP_PRELOAD_CHANNELS.CAPABILITIES_PAUSE_ALL);
    await waitFor(() => !subWin.isVisible());
    assert.equal(subWin.isVisible(), false);
  }
});

test('window close follows platform conventions: Win/Linux quit when idle without tray modal, hide only when active/perception with tray, never silent-hide on Linux (#333)', async (t) => {
  // 1. Windows idle -> quits cleanly, never hides, zero Chinese tray modal
  const winIdle = await electronShellFixture(t, { platform: 'win32', activeTasks: false });
  await winIdle.start();
  winIdle.window.close();
  await waitFor(() => winIdle.quitCount === 1);
  assert.equal(winIdle.hideCalls, 0);
  assert.equal(winIdle.dialogCalls.length, 0);

  // 2. Windows with active tasks -> hides to tray, never quits, zero Chinese tray modal
  const winActive = await electronShellFixture(t, { platform: 'win32', activeTasks: true });
  await winActive.start();
  winActive.window.close();
  await waitFor(() => winActive.hideCalls === 1);
  assert.equal(winActive.quitCount, 0);
  assert.equal(winActive.dialogCalls.length, 0);

  // 3. Windows with enabled perception (no active tasks) -> hides to tray, never quits, zero modal
  const winPerception = await electronShellFixture(t, { platform: 'win32', activeTasks: false });
  await winPerception.start();
  await winPerception.invoke(DESKTOP_PRELOAD_CHANNELS.CAPABILITIES_UPDATE, {
    experimentalDesktopCapabilitiesEnabled: true,
    timelineMemoryEnabled: true,
  });
  winPerception.window.close();
  await flushMicrotasks();
  assert.equal(winPerception.hideCalls, 1);
  assert.equal(winPerception.quitCount, 0);
  assert.equal(winPerception.dialogCalls.length, 0);

  // 4. Linux idle -> quits cleanly, never creates tray, never hides
  const linuxIdle = await electronShellFixture(t, { platform: 'linux', activeTasks: false });
  await linuxIdle.start();
  assert.equal(linuxIdle.trayInstances.length, 0);
  linuxIdle.window.close();
  await flushMicrotasks();
  assert.equal(linuxIdle.quitCount, 1);
  assert.equal(linuxIdle.hideCalls, 0);
  assert.equal(linuxIdle.dialogCalls.length, 0);

  // 5. Linux with active tasks & enabled perception -> STILL never silent-hides, delegates to quit path with active-task confirmation
  const linuxActive = await electronShellFixture(t, { platform: 'linux', activeTasks: true, dialogResponse: 0 });
  await linuxActive.start();
  await linuxActive.invoke(DESKTOP_PRELOAD_CHANNELS.CAPABILITIES_UPDATE, {
    experimentalDesktopCapabilitiesEnabled: true,
    timelineMemoryEnabled: true,
  });
  linuxActive.window.close();
  await flushMicrotasks();
  assert.equal(linuxActive.trayInstances.length, 0);
  assert.equal(linuxActive.hideCalls, 0, 'Linux without tray must never silently hide main window');
  assert.equal(linuxActive.quitCount, 1);
  await linuxActive.quit();
  assert.equal(linuxActive.dialogCalls.length, 1, 'before-quit protects active tasks on Linux');
  assert.equal(linuxActive.stopCalls, 0);

  // 6. macOS idle -> hides window so Dock activation can restore it
  const macIdle = await electronShellFixture(t, { platform: 'darwin', activeTasks: false });
  await macIdle.start();
  macIdle.window.close();
  await flushMicrotasks();
  assert.equal(macIdle.hideCalls, 1);
  assert.equal(macIdle.quitCount, 0);
});

test('cold start reads desktop-prefs.json exactly once across main, menu shell, and engine session, and skips read-after-write on capability updates (#333)', async (t) => {
  const { loadDesktopPrefs, saveDesktopPrefs } = await import('../src/desktop-prefs.mjs');
  let loadCalls = 0;
  let saveCalls = 0;
  const capturedOverlays = [];

  const fixture = await electronShellFixture(t, {
    platform: 'darwin',
    osLocale: 'zh-CN',
    loadDesktopPrefsFn: async (filePath) => {
      loadCalls += 1;
      return loadDesktopPrefs(filePath);
    },
    saveDesktopPrefsFn: async (filePath, patch) => {
      saveCalls += 1;
      return saveDesktopPrefs(filePath, patch);
    },
    createHostSupervisor: (opts) => {
      capturedOverlays.push(opts.overlayFile);
      return {
        isRunning: true,
        async start() {
          return { url: 'http://127.0.0.1:43250/auth?t=ok', baseUrl: 'http://127.0.0.1:43250', port: 43250 };
        },
        async quitInspection() { return { activeTasks: false, scheduledTasks: false, tasks: [] }; },
        async stop() { this.isRunning = false; },
      };
    },
  });

  // Seed prefs BEFORE cold start (bypassing spy)
  await saveDesktopPrefs(fixture.dirs.desktopPrefsFile, {
    locale: 'en',
    experimentalDesktopCapabilitiesEnabled: true,
    timelineMemoryEnabled: true,
  });

  await fixture.start();
  assert.equal(loadCalls, 1, 'cold start must read desktop-prefs.json exactly once');
  assert.deepEqual(fixture.latestMenu.map((col) => col.label), ['Phytory', 'File', 'Edit', 'View', 'Window', 'Help']);
  assert.ok(findMenuItemById(fixture.latestMenu, 'toggle-voice-listening'));
  assert.equal(fixture.trayInstances.length, 1);

  const overlay = JSON.parse(await readFile(capturedOverlays[0], 'utf8'));
  const td = overlay.find((entry) => Array.isArray(entry.insert)).insert.find((entry) => entry.id === 'thoughtdag');
  assert.equal(td.config.timelineMemory.enabled, true);

  // Saving capability patch must NOT immediately re-read desktop-prefs.json
  const loadsBeforeSave = loadCalls;
  const updated = await fixture.invoke(DESKTOP_PRELOAD_CHANNELS.CAPABILITIES_UPDATE, {
    cuaEnabled: true,
  });
  assert.equal(saveCalls, 1);
  assert.equal(loadCalls, loadsBeforeSave, 'capability save must update in-memory state without immediate disk re-read');
  assert.equal(updated.effective.timelineMemoryEnabled, true);
  assert.equal(updated.effective.cuaEnabled, true);

  // Engine restart (not cold start) reads fresh prefs from disk
  await fixture.engine.restart();
  assert.equal(loadCalls, loadsBeforeSave + 1, 'engine.restart() must reload desktop-prefs.json from disk');
});
