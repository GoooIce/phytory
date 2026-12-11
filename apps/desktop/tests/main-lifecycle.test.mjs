import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import test from 'node:test';
import {
  DESKTOP_APP_ORIGIN,
  DESKTOP_DATA_SCHEMA_VERSION,
  DESKTOP_PRELOAD_CHANNELS,
} from '../../../packages/workbench-protocols/src/desktop-ipc-contract.mjs';
import { createDomainPackController } from '../src/domain-packs/controller.mjs';
import { createSidecarSupervisor } from '../src/domain-packs/sidecar-supervisor.mjs';
import {
  resolveDesktopBootstrapOptions,
  resolveDesktopIconPath,
  startDesktopApp,
} from '../src/main.mjs';
import { resolveDesktopPaths } from '../src/paths.mjs';
import { buildDomainPackArchive, makeAesCryptoAdapter } from './test-helpers.mjs';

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
    withDomainPack = false,
    activeTasks = false,
    closeJob = async () => {},
    extraEnv = {},
    dialogResponse = 1,
    createHostSupervisor,
    createCredentialVault,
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

  const dirs = resolveDesktopPaths({ env, home: root });
  const domainPackController = createDomainPackController({
    dirs,
    sidecarSupervisor: createSidecarSupervisor({ jobObject: { close: closeJob } }),
  });

  if (withDomainPack) {
    const archivePath = join(root, 'lifecycle.phytorypack');
    await writeFile(
      archivePath,
      buildDomainPackArchive({
        packId: 'lifecycle-pack',
        name: 'Lifecycle fixture',
        version: '1.0.0',
        compatibleHostContract: '^2.0.0',
        dshPlugin: { entry: 'dsh/plugin.mjs', tools: ['lifecycle_tool'] },
        workbenchExtensions: { slashSkills: [{ name: 'lifecycle-skill' }] },
        dataRequirements: [{ id: 'demo-slot', required: false }],
      }),
    );
    const installed = await domainPackController.importArchive({ archivePath, confirmed: true });
    assert.equal(installed.ok, true);
  }

  const handlers = new Map();
  const externalUrls = [];
  const dockIcons = [];
  const windowOptions = [];
  const dialogCalls = [];
  const openDialogCalls = [];
  const sentEvents = [];
  const navigationHistory = [];
  const app = new EventEmitter();
  let boot;
  let window = null;
  let quitCount = 0;
  let wsHeaderListener = null;
  let stopCalls = 0;
  let bootIndex = 0;

  Object.assign(app, {
    isPackaged: false,
    setName() {},
    setAppUserModelId() {},
    getAppPath: () => root,
    getVersion: () => '0.2.0',
    requestSingleInstanceLock: () => singleInstanceLock,
    dock: { setIcon(img) { dockIcons.push(img); } },
    whenReady: () => ({ then(callback) { boot = Promise.resolve().then(callback); return boot; } }),
    quit() { quitCount += 1; },
    relaunch() {},
  });

  class BrowserWindow extends EventEmitter {
    constructor(opts) {
      super();
      window = this;
      windowOptions.push(opts);
      this.webContents = {
        id: 1,
        mainFrame: { url: '' },
        setWindowOpenHandler() {},
        send(channel, payload) { sentEvents.push({ channel, payload }); },
      };
    }
    isDestroyed() { return false; }
    async loadURL(url) {
      this.webContents.mainFrame.url = url;
      navigationHistory.push(url);
    }
  }

  const electron = {
    app,
    BrowserWindow,
    nativeImage: {
      createFromPath: (p) => ({ path: p, isEmpty: () => false }),
      createEmpty: () => ({ path: '', isEmpty: () => true }),
    },
    ipcMain: { on() {}, handle(channel, callback) { handlers.set(channel, callback); } },
    protocol: { registerSchemesAsPrivileged() {}, handle() {} },
    Menu: { buildFromTemplate: (template) => template, setApplicationMenu() {} },
    screen: { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1440, height: 900 } }) },
    session: {
      defaultSession: {
        setPermissionRequestHandler() {},
        webRequest: {
          onBeforeSendHeaders(_filter, listener) {
            wsHeaderListener = listener;
          },
        },
      },
    },
    safeStorage: makeAesCryptoAdapter({ passphrase: 'electron-shell-fixture' }),
    shell: { openExternal(url) { externalUrls.push(url); }, openPath() {} },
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
    domainPackController,
    externalUrls,
    dockIcons,
    windowOptions,
    dialogCalls,
    openDialogCalls,
    sentEvents,
    navigationHistory,
    async start() {
      engine = startDesktopApp({
        electron,
        domainPackController,
        argv,
        env,
        isPackaged: false,
        dirs,
        createHostSupervisor: createHostSupervisor ?? defaultCreateHostSupervisor,
        ...(createCredentialVault ? { createCredentialVault } : {}),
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
    interceptWsHeaders(details) {
      let result = null;
      wsHeaderListener(details, (res) => { result = res; });
      return result;
    },
    quit: () => app.listeners('before-quit')[0]({ preventDefault() {} }),
    get engine() { return engine; },
    get quitCount() { return quitCount; },
    get stopCalls() { return stopCalls; },
    get url() { return window?.webContents?.mainFrame?.url ?? null; },
  };
}

test('main.mjs re-exports resolveDesktopBootstrapOptions consistently', () => {
  const opts = resolveDesktopBootstrapOptions({
    argv: ['electron', '.', '--safe-mode'],
    env: { PHYTORY_DATA_DIR: '/tmp/phytory-main-reexport', PHYTORY_DEV_HMR: '1' },
    isPackaged: false,
    appPath: '/tmp/app',
  });
  assert.equal(opts.safeModeFlag, true);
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
  let sidecarClosed = false;

  const fixture = await electronShellFixture(t, {
    activeTasks: true,
    dialogResponse: () => dialogReply,
    closeJob: async () => { sidecarClosed = true; await cleanup.promise; },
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
  assert.equal(sidecarClosed, false);

  // Confirm quit -> awaits sidecar cleanup and host stop before app.quit()
  dialogReply = 1;
  const quitting = fixture.quit();
  try {
    await setImmediate();
    assert.equal(sidecarClosed, true, 'sidecar cleanup must run during before-quit');
    assert.equal(fixture.quitCount, 0, 'app.quit() must wait for engine.stop()');
  } finally {
    cleanup.resolve();
    await quitting;
  }
  assert.equal(fixture.stopCalls, 1);
  assert.equal(fixture.quitCount, 1);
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
    DESKTOP_PRELOAD_CHANNELS.DOMAIN_PACKS_LIST,
    DESKTOP_PRELOAD_CHANNELS.DOMAIN_PACKS_RESTART_ENGINE,
    DESKTOP_PRELOAD_CHANNELS.DOMAIN_PACKS_SET_MCP_SERVER_STATE,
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
  const fixture = await electronShellFixture(t, { withDomainPack: true });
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

test('DOMAIN_PACKS_RESTART_ENGINE shows loading.html while draining and reloads phytory-app://app/ when ready', async (t) => {
  const cleanup = Promise.withResolvers();
  let closing = false;
  const fixture = await electronShellFixture(t, {
    closeJob: async () => { closing = true; await cleanup.promise; },
  });
  await fixture.start();
  assert.equal(fixture.url, 'phytory-app://app/');

  const restarting = fixture.invoke(DESKTOP_PRELOAD_CHANNELS.DOMAIN_PACKS_RESTART_ENGINE);
  try {
    await setImmediate();
    assert.equal(closing, true);
    assert.equal(fixture.url, 'phytory-app://shell/loading.html');
  } finally {
    cleanup.resolve();
    const res = await restarting;
    assert.deepEqual(res, { ok: true });
  }
  assert.equal(fixture.url, 'phytory-app://app/');
  assert.equal(fixture.stopCalls, 1);
  assert.equal(fixture.quitCount, 0);
});

test('desktop main pushes DOMAIN_PACKS_STATUS_CHANGED and distinguishes null unbind vs native directory picker', async (t) => {
  const fixture = await electronShellFixture(t, { withDomainPack: true });
  await fixture.start();
  fixture.sentEvents.length = 0;

  // Bind dataset with explicit directory (no OS picker)
  const dsDir = join(fixture.root, 'slot-data');
  await mkdir(dsDir, { recursive: true });
  const bound = await fixture.invoke(DESKTOP_PRELOAD_CHANNELS.DOMAIN_PACKS_BIND_DATASET, {
    packId: 'lifecycle-pack',
    requirementId: 'demo-slot',
    directoryPath: dsDir,
  });
  assert.equal(bound.ok, true);
  assert.equal(fixture.openDialogCalls.length, 0);
  assert.ok(
    fixture.sentEvents.some((ev) => ev.channel === DESKTOP_PRELOAD_CHANNELS.DOMAIN_PACKS_STATUS_CHANGED),
    'expected DOMAIN_PACKS_STATUS_CHANGED after bindDataset',
  );

  // Explicit unbind (directoryPath: null) must NOT open directory picker
  fixture.sentEvents.length = 0;
  const unbound = await fixture.invoke(DESKTOP_PRELOAD_CHANNELS.DOMAIN_PACKS_BIND_DATASET, {
    packId: 'lifecycle-pack',
    requirementId: 'demo-slot',
    directoryPath: null,
  });
  assert.equal(unbound.ok, true);
  assert.equal(unbound.unbound, true);
  assert.equal(fixture.openDialogCalls.length, 0);
  assert.ok(
    fixture.sentEvents.some((ev) => ev.channel === DESKTOP_PRELOAD_CHANNELS.DOMAIN_PACKS_STATUS_CHANGED),
    'expected DOMAIN_PACKS_STATUS_CHANGED after unbind',
  );

  // undefined directoryPath opens the native OS directory picker
  const picked = await fixture.invoke(DESKTOP_PRELOAD_CHANNELS.DOMAIN_PACKS_BIND_DATASET, {
    packId: 'lifecycle-pack',
    requirementId: 'demo-slot',
    directoryPath: undefined,
  });
  assert.equal(picked.canceled, true);
  assert.equal(fixture.openDialogCalls.length, 1);

  // setEnabled pushes DOMAIN_PACKS_STATUS_CHANGED
  fixture.sentEvents.length = 0;
  const toggled = await fixture.invoke(DESKTOP_PRELOAD_CHANNELS.DOMAIN_PACKS_SET_ENABLED, {
    packId: 'lifecycle-pack',
    enabled: false,
  });
  assert.equal(toggled.ok, true);
  assert.ok(
    fixture.sentEvents.some((ev) => ev.channel === DESKTOP_PRELOAD_CHANNELS.DOMAIN_PACKS_STATUS_CHANGED),
    'expected DOMAIN_PACKS_STATUS_CHANGED after setEnabled',
  );

  // DOMAIN_PACKS_SET_MCP_SERVER_STATE delegates cleanly
  const mcpStateRes = await fixture.invoke(DESKTOP_PRELOAD_CHANNELS.DOMAIN_PACKS_SET_MCP_SERVER_STATE, {
    packId: 'lifecycle-pack',
    serverName: 'missing',
    enabled: false,
  });
  assert.equal(mcpStateRes.ok, false);
  assert.equal(mcpStateRes.code, 'ERR_MCP_SERVER_UNDECLARED');
});
