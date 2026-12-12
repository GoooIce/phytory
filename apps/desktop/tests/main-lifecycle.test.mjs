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
} from '../../../packages/workbench-protocols/src/desktop-ipc-contract.mjs';
import { FORMA_DISTRIBUTION_BOUNDARY } from '../src/forma-runtime.mjs';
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
    isPackaged = false,
    osLocale = 'zh-CN',
    platform = process.platform,
    resourcesPath = undefined,
    repoRoot = undefined,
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

  const dirs = resolveDesktopPaths({
    env,
    home: root,
    resourcesPath: isPackaged ? resourcesPath : undefined,
    appPath: root,
  });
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
  const openedPaths = [];
  const dockIcons = [];
  const windowOptions = [];
  const dialogCalls = [];
  const openDialogCalls = [];
  const sentEvents = [];
  const navigationHistory = [];
  const appliedMenus = [];
  const editFallbackCalls = [];
  let reloadCalls = 0;
  let hideCalls = 0;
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
    relaunch() {},
  });

  class BrowserWindow extends EventEmitter {
    constructor(opts) {
      super();
      window = this;
      windowOptions.push(opts);
      const wc = new EventEmitter();
      Object.assign(wc, {
        id: 1,
        mainFrame: { url: '' },
        setWindowOpenHandler() {},
        send(channel, payload) { sentEvents.push({ channel, payload }); },
        reload() { reloadCalls += 1; },
        undo() { editFallbackCalls.push('undo'); },
        redo() { editFallbackCalls.push('redo'); },
      });
      this.webContents = wc;
    }
    static getFocusedWindow() { return window; }
    isDestroyed() { return false; }
    hide() { hideCalls += 1; }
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
    nativeImage: {
      createFromPath: (p) => ({ path: p, isEmpty: () => false }),
      createEmpty: () => ({ path: '', isEmpty: () => true }),
    },
    ipcMain: { on() {}, handle(channel, callback) { handlers.set(channel, callback); } },
    protocol: { registerSchemesAsPrivileged() {}, handle() {} },
    Menu: {
      buildFromTemplate: (template) => template,
      setApplicationMenu(menu) { appliedMenus.push(menu); },
    },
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
    openedPaths,
    dockIcons,
    windowOptions,
    dialogCalls,
    openDialogCalls,
    sentEvents,
    navigationHistory,
    appliedMenus,
    editFallbackCalls,
    async start() {
      engine = startDesktopApp({
        electron,
        domainPackController,
        argv,
        env,
        isPackaged,
        platform,
        ...(resourcesPath ? { resourcesPath } : {}),
        ...(repoRoot ? { repoRoot } : {}),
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
    get engine() { return engine; },
    get quitCount() { return quitCount; },
    get stopCalls() { return stopCalls; },
    get reloadCalls() { return reloadCalls; },
    get hideCalls() { return hideCalls; },
    get url() { return window?.webContents?.mainFrame?.url ?? null; },
    get latestMenu() { return appliedMenus.at(-1) ?? null; },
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

  // 4. Packaged mode with tampered runtime/forma fails closed into recovery before spawning host
  const pkgTamperedResources = join(workDir, 'pkg-tampered-resources');
  await seedPackagedResources(pkgTamperedResources, { tamperForma: true });
  const pkgTamperedOpts = [];
  const pkgTamperedFixture = await electronShellFixture(t, {
    isPackaged: true,
    resourcesPath: pkgTamperedResources,
    extraEnv: { PHYTORY_FORMA_BIN: fakeForma },
    ...makeStubBootDeps(pkgTamperedOpts),
  });
  await pkgTamperedFixture.start();
  assert.equal(pkgTamperedFixture.url, 'phytory-app://shell/recovery.html');
  assert.equal(pkgTamperedOpts.length, 0);
  const recovery = await pkgTamperedFixture.invoke(DESKTOP_PRELOAD_CHANNELS.RECOVERY_STATUS);
  assert.match(recovery.detail, /Forma runtime integrity mismatch/);

  // 5. Packaged mode with missing runtime/forma also fails closed before spawning host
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
  assert.equal(pkgMissingFixture.url, 'phytory-app://shell/recovery.html');
  assert.equal(pkgMissingOpts.length, 0);
  const missingRecovery = await pkgMissingFixture.invoke(DESKTOP_PRELOAD_CHANNELS.RECOVERY_STATUS);
  assert.match(missingRecovery.detail, /Bundled Forma runtime\.json missing/);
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
  findMenuItemById(fixture.latestMenu, 'open-settings').click();
  assert.deepEqual(fixture.sentEvents, [
    { channel: DESKTOP_PRELOAD_CHANNELS.MENU_COMMAND, payload: 'new-canvas' },
    { channel: DESKTOP_PRELOAD_CHANNELS.MENU_COMMAND, payload: 'open-settings' },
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
  assert.equal(findMenuItemById(recoveryMenu, 'open-settings').enabled, false);
  assert.equal(findMenuItemById(recoveryMenu, 'switch-canvas-mode').enabled, false);
  assert.notEqual(findMenuItemById(recoveryMenu, 'open-releases').enabled, false);
  assert.notEqual(findMenuItemById(recoveryMenu, 'restart-engine').enabled, false);

  // Even forcing a click handler on a workbench item while on shell must NOT emit MENU_COMMAND
  fixture.sentEvents.length = 0;
  findMenuItemById(recoveryMenu, 'new-canvas').click();
  findMenuItemById(recoveryMenu, 'open-guided-tutorial').click();
  assert.deepEqual(
    fixture.sentEvents.filter((ev) => ev.channel === DESKTOP_PRELOAD_CHANNELS.MENU_COMMAND),
    [],
  );
});

test('desktop main T2 menu integration: dispatches undo/redo/quick-search/toggle-sidebar/fit-view/presentation and updates dynamic view states', async (t) => {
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
  assert.equal(findMenuItemById(fixture.latestMenu, 'toggle-presentation').label, '画布只读展示');
  assert.equal(findMenuItemById(fixture.latestMenu, 'toggle-presentation').checked, false);

  // Clicking Edit + View T2 items emits exact allowlisted command IDs
  fixture.sentEvents.length = 0;
  for (const id of ['undo', 'redo', 'quick-search', 'toggle-sidebar', 'fit-canvas-view', 'toggle-presentation']) {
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
      { channel: DESKTOP_PRELOAD_CHANNELS.MENU_COMMAND, payload: 'toggle-presentation' },
    ],
  );

  // Entering Canvas Read-Only Presentation disables Toggle Left Sidebar and checks presentation slot
  assert.equal(
    await fixture.invoke(DESKTOP_PRELOAD_CHANNELS.MENU_SYNC_STATE, {
      ...canvasState,
      recordPresentation: true,
      canWriteCanvas: false,
    }),
    true,
  );
  assert.equal(findMenuItemById(fixture.latestMenu, 'toggle-sidebar').enabled, false);
  assert.equal(findMenuItemById(fixture.latestMenu, 'toggle-presentation').label, '画布只读展示');
  assert.equal(findMenuItemById(fixture.latestMenu, 'toggle-presentation').checked, true);

  // Switching to Session Mode + Stage Presentation updates label to 退出演示态 and disables Fit View & Toggle Left Sidebar
  assert.equal(
    await fixture.invoke(DESKTOP_PRELOAD_CHANNELS.MENU_SYNC_STATE, {
      ...canvasState,
      route: 'session',
      recordPresentation: false,
      stagePresentation: true,
      canWriteCanvas: false,
    }),
    true,
  );
  assert.equal(findMenuItemById(fixture.latestMenu, 'toggle-sidebar').enabled, false);
  assert.equal(findMenuItemById(fixture.latestMenu, 'fit-canvas-view').enabled, false);
  assert.equal(findMenuItemById(fixture.latestMenu, 'toggle-presentation').label, '退出演示态');
  assert.equal(findMenuItemById(fixture.latestMenu, 'toggle-presentation').checked, true);
});
