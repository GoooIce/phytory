import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import test from 'node:test';
import { DESKTOP_DATA_SCHEMA_VERSION, DESKTOP_PRELOAD_CHANNELS } from '../../../packages/workbench-protocols/src/desktop-ipc-contract.mjs';
import { createDomainPackController } from '../src/domain-packs/controller.mjs';
import { createSidecarSupervisor } from '../src/domain-packs/sidecar-supervisor.mjs';
import {
  resolveDesktopBootstrapOptions,
  resolveDesktopIconPath,
  startDesktopApp,
} from '../src/main.mjs';
import { resolveDesktopPaths } from '../src/paths.mjs';
import { buildDomainPackArchive, makeAesCryptoAdapter } from './test-helpers.mjs';

// Only Electron and explicitly overridden collaborators are substituted;
// process.argv and process.env are never mutated globally.
async function desktopFixture(
  t,
  {
    safeMode = false,
    safeModeArg = false,
    withDomainPack = false,
    closeJob = async () => {},
    extraEnv = {},
    createHostSupervisor,
    createCredentialVault,
    fetchFn,
    dialogResponse = 1,
  } = {},
) {
  const root = await mkdtemp(join(tmpdir(), 'phytory-main-lifecycle-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const env = {
    PHYTORY_DATA_DIR: root,
    PHYTORY_SAFE_MODE: safeMode ? '1' : '0',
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
  const app = new EventEmitter();
  let boot;
  let window;
  let quitCount = 0;
  let vaultChecks = 0;
  Object.assign(app, {
    isPackaged: false, setName() {}, setAppUserModelId() {},
    getAppPath: () => root, getVersion: () => '0.2.0',
    requestSingleInstanceLock: () => true,
    dock: { setIcon(img) { dockIcons.push(img); } },
    whenReady: () => ({ then(callback) { boot = Promise.resolve().then(callback); return boot; } }),
    quit() { quitCount += 1; },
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
    async loadURL(url) { this.webContents.mainFrame.url = url; }
  }
  const electron = {
    app, BrowserWindow,
    nativeImage: {
      createFromPath: (p) => ({ path: p, isEmpty: () => false }),
      createEmpty: () => ({ path: '', isEmpty: () => true }),
    },
    ipcMain: { on() {}, handle(channel, callback) { handlers.set(channel, callback); } },
    protocol: { registerSchemesAsPrivileged() {}, handle() {} },
    Menu: { buildFromTemplate: (template) => template, setApplicationMenu() {} },
    screen: { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1440, height: 900 } }) },
    session: { defaultSession: { setPermissionRequestHandler() {}, webRequest: { onBeforeSendHeaders() {} } } },
    // Stop at the credential boundary by default: tests needing no host stay instant.
    safeStorage: {
      isEncryptionAvailable() { vaultChecks += 1; return false; },
      encryptString() {}, decryptString() {},
    },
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
  return {
    root, dirs, domainPackController, externalUrls, dockIcons, windowOptions, dialogCalls, openDialogCalls, sentEvents,
    async start() {
      startDesktopApp({
        electron,
        domainPackController,
        argv,
        env,
        isPackaged: false,
        dirs,
        ...(createHostSupervisor ? { createHostSupervisor } : {}),
        ...(createCredentialVault ? { createCredentialVault } : {}),
        ...(fetchFn ? { fetchFn } : {}),
      });
      await boot;
    },
    async invoke(channel, arg) {
      return handlers.get(channel)({ sender: window.webContents, senderFrame: window.webContents.mainFrame }, arg);
    },
    async invokeUntrusted(channel, arg) {
      return handlers.get(channel)({ sender: {}, senderFrame: { url: 'https://evil.example' } }, arg);
    },
    quit: () => app.listeners('before-quit')[0]({ preventDefault() {} }),
    get quitCount() { return quitCount; },
    get vaultChecks() { return vaultChecks; },
    get url() { return window.webContents.mainFrame.url; },
  };
}

test('resolveDesktopBootstrapOptions computes safeMode, dev HMR origin, and paths purely from injected argv/env', () => {
  const devOpts = resolveDesktopBootstrapOptions({
    argv: ['electron', '.', '--safe-mode'],
    env: { PHYTORY_DATA_DIR: '/tmp/phytory-pure-test', PHYTORY_DEV_HMR: '1' },
    isPackaged: false,
    appPath: '/tmp/app',
  });
  assert.equal(devOpts.safeModeFlag, true);
  assert.equal(devOpts.devHmrEnabled, true);
  assert.equal(devOpts.workbenchDevOrigin, 'http://127.0.0.1:5173');
  assert.equal(devOpts.dirs.userCoreDir, '/tmp/phytory-pure-test');

  const pkgOpts = resolveDesktopBootstrapOptions({
    argv: ['Phytory'],
    env: { PHYTORY_DATA_DIR: '/tmp/phytory-pure-test', PHYTORY_DEV_HMR: '1' },
    resourcesPath: '/Applications/Phytory.app/Contents/Resources',
    isPackaged: true,
    appPath: '/Applications/Phytory.app/Contents/Resources/app',
  });
  assert.equal(pkgOpts.safeModeFlag, false);
  assert.equal(pkgOpts.devHmrEnabled, false);
  assert.equal(pkgOpts.workbenchDevOrigin, null);
  assert.equal(pkgOpts.dirs.runtimeDir, '/Applications/Phytory.app/Contents/Resources/runtime');
});

test('desktop quit waits for domain sidecar cleanup before exiting', async (t) => {
  const cleanup = Promise.withResolvers();
  let closing = false;
  const fixture = await desktopFixture(t, {
    closeJob: async () => { closing = true; await cleanup.promise; },
  });
  await fixture.start();
  const quitting = fixture.quit();
  try {
    await setImmediate();
    assert.equal(closing, true, 'sidecar OS resources must be released');
    assert.equal(fixture.quitCount, 0, 'app must stay alive until sidecars stop');
  } finally {
    cleanup.resolve();
    await quitting;
  }
  assert.equal(fixture.quitCount, 1);
});

test('desktop release info exposes only the current version and official downloads page', async (t) => {
  const fixture = await desktopFixture(t);
  await fixture.start();
  const info = await fixture.invoke(DESKTOP_PRELOAD_CHANNELS.RELEASE_INFO);
  assert.deepEqual(info, {
    currentVersion: '0.2.0',
    releasesUrl: 'https://github.com/GoooIce/phytory/releases',
  });
  assert.throws(() => { info.currentVersion = '9.9.9'; }, TypeError);
  assert.equal((await fixture.invoke(DESKTOP_PRELOAD_CHANNELS.RELEASE_INFO)).currentVersion, '0.2.0');
});

test('desktop opens only the allowlisted releases page on an explicit trusted request', async (t) => {
  const network = t.mock.method(globalThis, 'fetch', () => {
    throw new Error('Desktop release information must stay local');
  });
  const fixture = await desktopFixture(t);
  await fixture.start();
  assert.deepEqual(fixture.externalUrls, []);
  assert.equal(network.mock.callCount(), 0);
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
  const url = 'https://github.com/GoooIce/phytory/releases';
  await assert.rejects(fixture.invokeUntrusted(channel, url), /Unauthorized IPC sender/);
  await assert.rejects(fixture.invokeUntrusted(DESKTOP_PRELOAD_CHANNELS.RELEASE_INFO), /Unauthorized IPC sender/);
  assert.equal(await fixture.invoke(channel, url), true);
  assert.deepEqual(fixture.externalUrls, [url]);
});

for (const mode of ['normal', 'environment', 'argument']) {
  test(`desktop startup prepares domain packs before the credential boundary (${mode})`, async (t) => {
    const safeMode = mode !== 'normal';
    const fixture = await desktopFixture(t, {
      withDomainPack: true,
      safeMode: mode === 'environment',
      safeModeArg: mode === 'argument',
    });
    assert.deepEqual(fixture.domainPackController.getOverlayContribution().domainExtensions, []);
    await fixture.start();
    const packs = await fixture.invoke(DESKTOP_PRELOAD_CHANNELS.DOMAIN_PACKS_LIST);
    assert.equal(packs.packs[0].pendingRestart, false);
    assert.equal((await fixture.invoke(DESKTOP_PRELOAD_CHANNELS.APP_INFO)).safeMode, safeMode);
    assert.deepEqual(
      fixture.domainPackController.getOverlayContribution().domainExtensions.map((pack) => pack.id),
      safeMode ? [] : ['lifecycle-pack'],
    );
    assert.equal(fixture.vaultChecks, 1);
    assert.equal(fixture.url, 'phytory-app://shell/recovery.html');
  });
}

test('desktop schema recovery blocks domain pack startup and credential access', async (t) => {
  const fixture = await desktopFixture(t, { withDomainPack: true });
  await mkdir(fixture.dirs.dataDir, { recursive: true });
  await writeFile(join(fixture.dirs.dataDir, 'future-schema.json'), JSON.stringify({
    schemaVersion: DESKTOP_DATA_SCHEMA_VERSION + 1,
  }));
  await fixture.start();
  const recovery = await fixture.invoke(DESKTOP_PRELOAD_CHANNELS.RECOVERY_STATUS);
  assert.equal(recovery.title, '检测到更高版本的数据结构');
  const packs = await fixture.invoke(DESKTOP_PRELOAD_CHANNELS.DOMAIN_PACKS_LIST);
  assert.equal(packs.packs[0].pendingRestart, true, 'pack precheck must not run before recovery gate');
  assert.deepEqual(fixture.domainPackController.getOverlayContribution().domainExtensions, []);
  assert.equal(fixture.vaultChecks, 0);
  assert.equal(fixture.url, 'phytory-app://shell/recovery.html');
});

test('desktop engine restart awaits sidecar cleanup before repeating boot prechecks', async (t) => {
  const cleanup = Promise.withResolvers();
  let closing = false;
  const fixture = await desktopFixture(t, {
    closeJob: async () => { closing = true; await cleanup.promise; },
  });
  await fixture.start();
  const restarted = assert.rejects(
    fixture.invoke(DESKTOP_PRELOAD_CHANNELS.DOMAIN_PACKS_RESTART_ENGINE),
    { code: 'ERR_CREDENTIAL_VAULT_UNAVAILABLE' },
  );
  try {
    await setImmediate();
    assert.equal(closing, true);
    assert.equal(fixture.vaultChecks, 1);
    assert.equal(fixture.url, 'phytory-app://shell/loading.html');
  } finally {
    cleanup.resolve();
    await restarted;
  }
  assert.equal(fixture.vaultChecks, 2);
  assert.equal(fixture.quitCount, 0);
});

test('desktop shell wires packaging/icons/icon.png to BrowserWindow and macOS Dock', async (t) => {
  const resolved = resolveDesktopIconPath({ preferIco: false });
  assert.ok(resolved?.endsWith('packaging/icons/icon.png'), `expected packaging/icons/icon.png, got ${resolved}`);
  const fixture = await desktopFixture(t);
  await fixture.start();
  assert.ok(fixture.windowOptions[0]?.icon?.endsWith('icon.png') || fixture.windowOptions[0]?.icon?.endsWith('icon.ico'));
  if (process.platform === 'darwin') {
    assert.equal(fixture.dockIcons.length, 1);
    assert.ok(fixture.dockIcons[0].path.endsWith('packaging/icons/icon.png'));
  }
});

test('desktop happy-path boot via injected vault/host/fetch seams reaches phytory-app://app/ and guards quit when tasks active', async (t) => {
  const dshDir = await mkdtemp(join(tmpdir(), 'phytory-fake-dsh-'));
  t.after(() => rm(dshDir, { recursive: true, force: true }));
  await mkdir(join(dshDir, '@deepseek-ai', 'dsh'), { recursive: true });
  await writeFile(join(dshDir, '@deepseek-ai', 'dsh', 'package.json'), '{"name":"@deepseek-ai/dsh"}\n');

  const cryptoAdapter = makeAesCryptoAdapter();
  let stopCalls = 0;
  let dialogReply = 0; // first cancel quit, then confirm quit

  const fixture = await desktopFixture(t, {
    extraEnv: { PHYTORY_DSH_NODE_MODULES: dshDir },
    dialogResponse: () => dialogReply,
    createCredentialVault: ({ filePath, envFallback }) => {
      const store = new Map();
      return {
        async initialize() { assert.equal(cryptoAdapter.isEncryptionAvailable(), true); },
        async describe(ref) {
          return store.has(ref)
            ? { configured: true, source: 'vault', writable: true }
            : { configured: Boolean(envFallback[ref]), source: envFallback[ref] ? 'env' : undefined, writable: true };
        },
        async set(ref, value) { store.set(ref, value); },
        async unset(ref) { store.delete(ref); },
      };
    },
    createHostSupervisor: () => ({
      isRunning: true,
      async start() {
        return {
          url: 'http://127.0.0.1:43210/auth?t=ok',
          baseUrl: 'http://127.0.0.1:43210',
          port: 43210,
        };
      },
      async quitInspection() {
        return { activeTasks: true, scheduledTasks: false, tasks: [] };
      },
      async stop() {
        stopCalls += 1;
        this.isRunning = false;
      },
    }),
    fetchFn: async () => new Response(null, {
      status: 303,
      headers: { 'set-cookie': 'dsh_session=injected; HttpOnly' },
    }),
  });

  await fixture.start();
  assert.equal(fixture.url, 'phytory-app://app/');

  // Cancel quit when active tasks exist -> stays alive
  await fixture.quit();
  assert.equal(fixture.dialogCalls.length, 1);
  assert.equal(fixture.quitCount, 0);
  assert.equal(stopCalls, 0);

  // Confirm quit -> stops host and exits
  dialogReply = 1;
  await fixture.quit();
  assert.equal(stopCalls, 1);
  assert.equal(fixture.quitCount, 1);
});

test('desktop main pushes DOMAIN_PACKS_STATUS_CHANGED on pack updates and distinguishes null unbind vs undefined picker', async (t) => {
  const fixture = await desktopFixture(t, { withDomainPack: true });
  await fixture.start();
  fixture.sentEvents.length = 0;

  // Bind dataset with explicit directory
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

  // undefined directoryPath opens the OS directory picker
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

  // DOMAIN_PACKS_SET_MCP_SERVER_STATE channel is wired and enforces trusted sender
  await assert.rejects(
    fixture.invokeUntrusted(DESKTOP_PRELOAD_CHANNELS.DOMAIN_PACKS_SET_MCP_SERVER_STATE, {
      packId: 'lifecycle-pack',
      serverName: 'missing',
      enabled: false,
    }),
    /Unauthorized IPC sender/,
  );
  const mcpStateRes = await fixture.invoke(DESKTOP_PRELOAD_CHANNELS.DOMAIN_PACKS_SET_MCP_SERVER_STATE, {
    packId: 'lifecycle-pack',
    serverName: 'missing',
    enabled: false,
  });
  assert.equal(mcpStateRes.ok, false);
  assert.equal(mcpStateRes.code, 'ERR_MCP_SERVER_UNDECLARED');
});
