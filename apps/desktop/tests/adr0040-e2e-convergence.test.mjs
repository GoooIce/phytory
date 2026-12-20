import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  DESKTOP_APP_ORIGIN,
  DESKTOP_PRELOAD_CHANNELS,
  DESKTOP_SHELL_ORIGIN,
} from '../../../packages/workbench-protocols/src/desktop-ipc-contract.mjs';
import { DESKTOP_PROFILE_BUNDLES } from '../../../packages/workbench-protocols/src/dsh-runtime-overlay.mjs';
import { saveDesktopPrefs } from '../src/desktop-prefs.mjs';
import { startDesktopApp } from '../src/main.mjs';
import { resolveDesktopPaths } from '../src/paths.mjs';
import { makeAesCryptoAdapter } from './test-helpers.mjs';

async function createDesktopConvergenceHarness(t, { safeMode = false, preseedPrefs = null } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'phytory-adr0040-desktop-e2e-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const dshDir = join(root, 'fake-dsh');
  await mkdir(join(dshDir, '@deepseek-ai', 'dsh'), { recursive: true });
  await writeFile(join(dshDir, '@deepseek-ai', 'dsh', 'package.json'), '{"name":"@deepseek-ai/dsh"}\n');

  const env = {
    PHYTORY_DATA_DIR: root,
    PHYTORY_SAFE_MODE: safeMode ? '1' : '0',
    PHYTORY_DSH_NODE_MODULES: dshDir,
  };
  const dirs = resolveDesktopPaths({ env, home: root, appPath: root });

  if (preseedPrefs) {
    await saveDesktopPrefs(dirs.desktopPrefsFile, preseedPrefs);
  }

  const handlers = new Map();
  const hostRequests = [];
  const trayMenus = [];
  const createdWindows = [];
  let mainWin = null;
  let permissionRequestHandler = null;
  let bootPromise = null;
  let nextWcId = 1;

  const app = new EventEmitter();
  Object.assign(app, {
    isPackaged: false,
    setName() {},
    setAppUserModelId() {},
    getAppPath: () => root,
    getVersion: () => '0.2.0',
    getLocale: () => 'zh-CN',
    requestSingleInstanceLock: () => true,
    dock: { setIcon() {} },
    whenReady: () => ({
      then(cb) {
        bootPromise = Promise.resolve().then(cb);
        return bootPromise;
      },
    }),
    quit() {},
    relaunch() {},
  });

  class Tray extends EventEmitter {
    setToolTip() {}
    setTitle() {}
    setContextMenu(menu) { trayMenus.push(menu); }
  }

  class BrowserWindow extends EventEmitter {
    constructor(opts) {
      super();
      if (!mainWin) mainWin = this;
      createdWindows.push(this);
      this._opts = opts;
      this._visible = opts.show !== false;
      this._focused = opts.show !== false && opts.focusable !== false;
      this._bounds = { x: opts.x ?? 0, y: opts.y ?? 0, width: opts.width ?? 1280, height: opts.height ?? 800 };
      const wc = new EventEmitter();
      Object.assign(wc, {
        id: nextWcId++,
        mainFrame: { url: '' },
        setWindowOpenHandler() {},
        setBackgroundThrottling() {},
        send() {},
      });
      this.webContents = wc;
    }
    static getFocusedWindow() { return mainWin; }
    isDestroyed() { return false; }
    isMinimized() { return false; }
    isVisible() { return this._visible; }
    isFocused() { return this._focused; }
    setBounds(b) { this._bounds = { ...b }; }
    getBounds() { return { ...this._bounds }; }
    setAlwaysOnTop() {}
    setVisibleOnAllWorkspaces() {}
    setMenuBarVisibility() {}
    setIgnoreMouseEvents() {}
    setFocusable() {}
    show() { this._visible = true; this.emit('show'); }
    showInactive() { this._visible = true; }
    focus() { this._focused = true; this.emit('focus'); }
    blur() { this._focused = false; this.emit('blur'); }
    hide() { this._visible = false; this._focused = false; this.emit('hide'); }
    destroy() { this._visible = false; }
    async loadURL(url) {
      this.webContents.mainFrame.url = url;
      this.webContents.emit('did-navigate', {}, url);
    }
  }

  const electron = {
    app,
    BrowserWindow,
    Tray,
    clipboard: { writeText() {} },
    nativeImage: {
      createFromPath: () => ({ isEmpty: () => false, resize() { return this; }, setTemplateImage() {} }),
      createEmpty: () => ({ isEmpty: () => true, resize() { return this; }, setTemplateImage() {} }),
    },
    ipcMain: {
      on() {},
      handle(channel, callback) { handlers.set(channel, callback); },
      removeHandler(channel) { handlers.delete(channel); },
    },
    protocol: { registerSchemesAsPrivileged() {}, handle() {} },
    Menu: { buildFromTemplate: (t) => t, setApplicationMenu() {} },
    screen: {
      getPrimaryDisplay: () => ({ id: 1, bounds: { x: 0, y: 0, width: 1440, height: 900 }, workArea: { x: 0, y: 0, width: 1440, height: 900 }, scaleFactor: 2 }),
      getAllDisplays: () => [{ id: 1, bounds: { x: 0, y: 0, width: 1440, height: 900 }, workArea: { x: 0, y: 0, width: 1440, height: 900 }, scaleFactor: 2 }],
      getCursorScreenPoint: () => ({ x: 200, y: 200 }),
    },
    session: {
      defaultSession: {
        setPermissionRequestHandler(handler) { permissionRequestHandler = handler; },
        webRequest: { onBeforeSendHeaders() {} },
      },
    },
    systemPreferences: { getMediaAccessStatus: () => 'granted' },
    shell: { openExternal: async () => {}, openPath: async () => '' },
    dialog: { showMessageBox: async () => ({ response: 1 }) },
    safeStorage: makeAesCryptoAdapter(),
    globalShortcut: { register: () => true, unregister() {} },
  };

  const fetchFn = async (urlLike, init = {}) => {
    const parsed = new URL(String(urlLike));
    if (parsed.pathname === '/auth' || parsed.searchParams.has('t') || parsed.searchParams.has('token')) {
      return new Response(null, {
        status: 303,
        headers: { 'set-cookie': 'dsh_session=conv-cookie; Path=/; HttpOnly' },
      });
    }
    let parsedBody = null;
    if (typeof init?.body === 'string' && init.body) {
      try { parsedBody = JSON.parse(init.body); } catch { parsedBody = init.body; }
    }
    hostRequests.push({
      method: init?.method ?? 'GET',
      pathname: parsed.pathname,
      body: parsedBody,
    });
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };

  const cuaEnabledCalls = [];
  let cuaRevokeAllCalls = 0;
  const engine = startDesktopApp({
    electron,
    argv: safeMode ? ['electron', '.', '--safe-mode'] : ['electron', '.'],
    env,
    platform: 'darwin',
    isPackaged: false,
    dirs,
    fetchFn,
    createHostSupervisor: () => ({
      isRunning: true,
      on() {},
      async start() {
        return { baseUrl: 'http://127.0.0.1:4188', url: 'http://127.0.0.1:4188/auth?t=conv-tok', port: 4188 };
      },
      async stop() {},
      async quitInspection() { return { activeTasks: false, scheduledTasks: false, tasks: [] }; },
      async setCuaEnabled(enabled) {
        cuaEnabledCalls.push(enabled);
        return { ok: true, enabled, blockSystemInput: true };
      },
      async revokeAllCua() {
        cuaRevokeAllCalls += 1;
        return { ok: true, revokedIds: ['app-zotero'], failedIds: [] };
      },
    }),
  });

  await bootPromise;
  assert.equal(
    mainWin.webContents.mainFrame.url,
    `${DESKTOP_APP_ORIGIN}/`,
    `Desktop engine failed to boot to app origin: ${JSON.stringify(engine.getRecoveryStatus())}`,
  );

  const appSenderEvent = () => ({
    sender: mainWin.webContents,
    senderFrame: mainWin.webContents.mainFrame,
  });

  const checkMicPermission = (mediaTypes = ['audio']) => new Promise((resolvePerm) => {
    permissionRequestHandler(
      mainWin.webContents,
      'media',
      (allowed) => resolvePerm(allowed),
      { isMainFrame: true, requestingUrl: `${DESKTOP_APP_ORIGIN}/`, securityOrigin: DESKTOP_APP_ORIGIN, mediaTypes },
    );
  });

  return {
    root,
    dirs,
    engine,
    handlers,
    hostRequests,
    trayMenus,
    createdWindows,
    getMainWin: () => mainWin,
    appSenderEvent,
    checkMicPermission,
    cuaEnabledCalls,
    getCuaRevokeAllCalls: () => cuaRevokeAllCalls,
    resetCuaCounters: () => {
      cuaEnabledCalls.length = 0;
      cuaRevokeAllCalls = 0;
    },
  };
}

test('ADR-0040 convergence: Desktop Main global emergency stop (IPC + tray) halts voice, timeline memory, CUA grants, screen ink, and floating subtitle bar simultaneously', async (t) => {
  const h = await createDesktopConvergenceHarness(t);

  // Default install: all capabilities off, mic denied, no floating subtitle window created
  assert.equal(await h.checkMicPermission(['audio']), false);
  assert.equal(h.createdWindows.length, 1);

  // Enable all three desktop capabilities independently (no 4th master switch)
  const update = h.handlers.get(DESKTOP_PRELOAD_CHANNELS.CAPABILITIES_UPDATE);
  const enabledSnap = await update(h.appSenderEvent(), {
    voiceListeningEnabled: true,
    timelineMemoryEnabled: true,
    cuaEnabled: true,
    timelineAppWhitelist: ['Zotero'],
  });
  assert.equal(enabledSnap.effective.voiceListeningEnabled, true);
  assert.equal(enabledSnap.effective.timelineMemoryEnabled, true);
  assert.equal(enabledSnap.effective.cuaEnabled, true);
  assert.equal(enabledSnap.blockSystemInput, true);
  assert.deepEqual(h.cuaEnabledCalls, [true]);
  assert.equal(await h.checkMicPermission(['audio']), true);
  assert.equal(await h.checkMicPermission(['audio', 'video']), false, 'video must always remain rejected');

  // Show Floating Subtitle Bar (unfocused main window + active voice) and Screen Ink overlay
  h.getMainWin().blur();
  await h.handlers.get(DESKTOP_PRELOAD_CHANNELS.SUBTITLE_BAR_SYNC)(h.appSenderEvent(), {
    listening: true,
    mode: 'session',
    phase: 'listening_partial',
    partialText: '分析实验样本',
  });
  const subtitleWin = h.createdWindows.find((w) => w.webContents.mainFrame.url === `${DESKTOP_SHELL_ORIGIN}/subtitle-bar.html`);
  assert.ok(subtitleWin, 'floating subtitle window should be created lazily when voice active and unfocused');
  assert.equal(subtitleWin.isVisible(), true);

  await h.handlers.get(DESKTOP_PRELOAD_CHANNELS.SCREEN_INK_DISPATCH)(h.appSenderEvent(), {
    action: 'annotate',
    primitives: [{ kind: 'highlight_box', x: 0.1, y: 0.1, width: 0.2, height: 0.2 }],
  });
  const inkWin = h.createdWindows.find((w) => w.webContents.mainFrame.url === `${DESKTOP_SHELL_ORIGIN}/screen-ink.html`);
  assert.ok(inkWin, 'screen ink overlay window should be created');
  assert.equal(inkWin.isVisible(), true);

  // Trigger IPC Emergency Stop -> must halt ALL 4 subsystems + floating subtitle bar
  h.hostRequests.length = 0;
  h.resetCuaCounters();
  const pausedSnap = await h.handlers.get(DESKTOP_PRELOAD_CHANNELS.CAPABILITIES_PAUSE_ALL)(h.appSenderEvent());
  assert.equal(pausedSnap.effective.voiceListeningEnabled, false);
  assert.equal(pausedSnap.effective.timelineMemoryEnabled, false);
  assert.equal(pausedSnap.effective.cuaEnabled, false);
  assert.equal(pausedSnap.blockSystemInput, true);
  assert.equal(h.getCuaRevokeAllCalls(), 1);
  assert.deepEqual(h.cuaEnabledCalls, [false]);

  assert.equal(await h.checkMicPermission(['audio']), false, 'mic permission must immediately revoke after emergency stop');
  assert.equal(subtitleWin.isVisible(), false, 'floating subtitle bar must hide on emergency stop');
  assert.equal(inkWin.isVisible(), false, 'screen ink overlay must clear and hide on emergency stop');

  const hitPaths = h.hostRequests.map((r) => r.pathname);
  assert.ok(hitPaths.includes('/thoughtdag/api/voice/stop-all'), `expected /thoughtdag/api/voice/stop-all, got ${hitPaths.join(', ')}`);
  assert.equal(hitPaths.includes('/thoughtdag/api/cua/revoke'), false, 'retired /thoughtdag/api/cua/revoke must never be called');
  assert.ok(hitPaths.includes('/thoughtdag/api/screen-ink/clear'), `expected /thoughtdag/api/screen-ink/clear, got ${hitPaths.join(', ')}`);
  const tlPauseReq = h.hostRequests.find((r) => r.pathname === '/thoughtdag/api/timeline-memory/config');
  assert.ok(tlPauseReq, 'expected timeline-memory config sync on emergency stop');
  assert.equal(tlPauseReq.body.enabled, false);
  assert.equal(tlPauseReq.body.paused, true);

  // Re-enable briefly and verify Tray menu emergency stop ALSO executes all 4 subsystem stops
  await update(h.appSenderEvent(), {
    voiceListeningEnabled: true,
    timelineMemoryEnabled: true,
    cuaEnabled: true,
  });
  h.hostRequests.length = 0;
  h.resetCuaCounters();
  const latestTray = h.trayMenus.at(-1);
  const pauseTrayItem = latestTray.find((item) => item.id === 'pause-all-perception');
  assert.ok(pauseTrayItem, 'tray must expose pause-all-perception item');
  pauseTrayItem.click();
  // Wait for async save/fetch chain to settle under parallel test load
  const expectedTrayPaths = [
    '/thoughtdag/api/voice/stop-all',
    '/thoughtdag/api/screen-ink/clear',
    '/thoughtdag/api/timeline-memory/config',
  ];
  const settleDeadline = Date.now() + 1000;
  while (Date.now() < settleDeadline) {
    const seen = new Set(h.hostRequests.map((r) => r.pathname));
    if (expectedTrayPaths.every((p) => seen.has(p)) && h.getCuaRevokeAllCalls() === 1 && h.cuaEnabledCalls.length === 1) break;
    await new Promise((r) => setTimeout(r, 15));
  }
  const trayHitPaths = h.hostRequests.map((r) => r.pathname);
  for (const expectedPath of expectedTrayPaths) {
    assert.equal(
      trayHitPaths.filter((p) => p === expectedPath).length,
      1,
      `expected ${expectedPath} called exactly once from tray pause-all-perception, got ${trayHitPaths.join(', ')}`,
    );
  }
  assert.equal(trayHitPaths.includes('/thoughtdag/api/cua/revoke'), false);
  assert.equal(h.getCuaRevokeAllCalls(), 1);
  assert.deepEqual(h.cuaEnabledCalls, [false]);
});

test('ADR-0040/0041 convergence: legacy --safe-mode and PHYTORY_SAFE_MODE=1 no longer suppress desktop capabilities while keeping CredentialVault encrypted', async (t) => {
  const h = await createDesktopConvergenceHarness(t, {
    safeMode: true,
    preseedPrefs: {
      voiceListeningEnabled: true,
      timelineMemoryEnabled: true,
      cuaEnabled: true,
      timelineAppWhitelist: ['Zotero'],
      screenInkShortcut: 'CommandOrControl+Shift+I',
    },
  });

  // 1. Runtime overlay + desktop profile honor persisted prefs, keep bundles static (never mount ui-voice-input),
  // configure native non-UI speech plugins, and keep blockSystemInput: true
  const profilePkg = JSON.parse(await readFile(join(h.dirs.dshHomeDir, 'desktop-profile', 'package.json'), 'utf8'));
  assert.deepEqual(profilePkg.dsh.profile.bundles, DESKTOP_PROFILE_BUNDLES);
  assert.equal(profilePkg.dsh.profile.bundles.includes('@deepseek-ai/dsh-experimental-voice-input-bundle'), false);
  const overlay = JSON.parse(await readFile(join(h.dirs.dshHomeDir, 'runtime-overlay.json'), 'utf8'));
  assert.ok(overlay.some((p) => p.id === 'ui-voice-input' && p.disabled === true));
  const inserted = overlay.find((p) => Array.isArray(p.insert))?.insert ?? [];
  assert.ok(inserted.some((p) => p.id === 'speech-to-text'));
  assert.deepEqual(
    inserted.find((p) => p.id === 'speech-to-text-sensevoice')?.config,
    { dataRoot: join(h.dirs.dshHomeDir, 'speech-to-text', 'sensevoice') },
  );
  assert.ok(inserted.some((p) => p.id === 'speech-to-text-deepseek'));
  assert.equal(inserted.some((p) => p.id === 'ui-voice-input'), false);
  const uiCua = overlay.find((p) => p.id === 'ui-cua');
  const cuaMac = overlay.find((p) => p.id === 'cua-macos');
  const cuaWin = overlay.find((p) => p.id === 'cua-windows');
  assert.equal(uiCua.config.enabled, true);
  assert.equal(uiCua.config.blockSystemInput, true);
  assert.equal(cuaMac.config.offerSkill, true);
  assert.equal(cuaMac.config.blockSystemInput, true);
  assert.equal(cuaWin.config.offerSkill, true);
  assert.equal(cuaWin.config.blockSystemInput, true);

  // 2. Effective capabilities no longer expose safeMode or restartRequired and reflect persisted opt-in prefs
  const snap = await h.handlers.get(DESKTOP_PRELOAD_CHANNELS.CAPABILITIES_GET)(h.appSenderEvent());
  assert.equal('safeMode' in snap, false);
  assert.equal('restartRequired' in snap, false);
  assert.equal(snap.effective.voiceListeningEnabled, true);
  assert.equal(snap.effective.timelineMemoryEnabled, true);
  assert.equal(snap.effective.cuaEnabled, true);
  assert.equal(await h.checkMicPermission(['audio']), true);

  // 3. ADR-0042 native credentials: overlay enables native credentials, omits phytory-credentials, and leaves desktop credential IPCs removed
  assert.equal(overlay.some((p) => p.id === 'credentials' && p.disabled === true), false);
  assert.equal(
    overlay.flatMap((p) => (Array.isArray(p.insert) ? p.insert : [])).some((entry) => entry.id === 'phytory-credentials'),
    false,
  );
  assert.equal(h.handlers.has('phytory:credentials:set'), false);
  assert.equal(h.handlers.has('phytory:credentials:describe'), false);
  assert.equal(h.handlers.has('phytory:wizard:write-secret'), false);
  assert.equal(h.handlers.has('phytory:wizard:probe-keys'), false);
});
