import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import test from 'node:test';
import { DESKTOP_DATA_SCHEMA_VERSION, DESKTOP_PRELOAD_CHANNELS } from '../../../packages/workbench-protocols/src/desktop-ipc-contract.mjs';
import {
  buildIntegrityManifest,
  createDomainPackController,
  createSidecarSupervisor,
  createZipArchive,
} from '../src/domain-packs/index.mjs';
import { startDesktopApp } from '../src/main.mjs';
import { resolveDesktopPaths } from '../src/paths.mjs';
import { createUpdaterController } from '../src/updater/index.mjs';

// Only Electron and the OS job handle are substituted. Pack discovery, boot
// policy, persistence, and sidecar cleanup use the real controllers.
async function desktopFixture(t, { safeMode = false, closeJob = async () => {} } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'phytory-main-lifecycle-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const oldDataDir = process.env.PHYTORY_DATA_DIR;
  const oldSafeMode = process.env.PHYTORY_SAFE_MODE;
  process.env.PHYTORY_DATA_DIR = root;
  process.env.PHYTORY_SAFE_MODE = safeMode ? '1' : '0';
  t.after(() => {
    if (oldDataDir === undefined) delete process.env.PHYTORY_DATA_DIR;
    else process.env.PHYTORY_DATA_DIR = oldDataDir;
    if (oldSafeMode === undefined) delete process.env.PHYTORY_SAFE_MODE;
    else process.env.PHYTORY_SAFE_MODE = oldSafeMode;
  });

  const dirs = resolveDesktopPaths({ home: root });
  const domainPackController = createDomainPackController({
    dirs,
    sidecarSupervisor: createSidecarSupervisor({ jobObject: { close: closeJob } }),
  });
  const updaterController = createUpdaterController({ enablePolling: false, bootHealthTimeoutMs: 0 });
  t.after(() => updaterController.dispose());
  const files = [
    { path: 'manifest.json', content: Buffer.from(JSON.stringify({
      packId: 'lifecycle-pack', name: 'Lifecycle fixture', version: '1.0.0',
      compatibleHostContract: '^1.0.0', pythonMinor: '3.13',
      dshPlugin: { entry: 'dsh/plugin.mjs', tools: ['lifecycle_tool'] },
      workbenchExtensions: { slashSkills: [{ name: 'lifecycle-skill' }] },
    })) },
    { path: 'dsh/plugin.mjs', content: Buffer.from('export function apply() {}\n') },
  ];
  const archivePath = join(root, 'lifecycle.phytorypack');
  await writeFile(archivePath, createZipArchive([
    ...files,
    { path: 'integrity.sha256', content: Buffer.from(buildIntegrityManifest(files)) },
  ]));
  const installed = await domainPackController.importArchive({ archivePath, confirmed: true });
  assert.equal(installed.ok, true);

  const handlers = new Map();
  const app = new EventEmitter();
  let boot;
  let window;
  let quitCount = 0;
  let vaultChecks = 0;
  Object.assign(app, {
    isPackaged: false, setName() {}, setAppUserModelId() {},
    getAppPath: () => root, getVersion: () => '0.2.0',
    requestSingleInstanceLock: () => true,
    whenReady: () => ({ then(callback) { boot = Promise.resolve().then(callback); return boot; } }),
    quit() { quitCount += 1; },
  });
  class BrowserWindow extends EventEmitter {
    constructor() {
      super();
      window = this;
      this.webContents = { mainFrame: { url: '' }, setWindowOpenHandler() {}, send() {} };
    }
    isDestroyed() { return false; }
    async loadURL(url) { this.webContents.mainFrame.url = url; }
  }
  const electron = {
    app, BrowserWindow,
    ipcMain: { on() {}, handle(channel, callback) { handlers.set(channel, callback); } },
    protocol: { registerSchemesAsPrivileged() {}, handle() {} },
    Menu: { buildFromTemplate: (template) => template, setApplicationMenu() {} },
    screen: { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1440, height: 900 } }) },
    session: { defaultSession: { setPermissionRequestHandler() {}, webRequest: { onBeforeSendHeaders() {} } } },
    // Stop at the credential boundary: these tests need no host process or port.
    safeStorage: {
      isEncryptionAvailable() { vaultChecks += 1; return false; },
      encryptString() {}, decryptString() {},
    },
    shell: { openExternal() {}, openPath() {} },
    dialog: { showMessageBox: async () => ({ response: 1 }) },
  };
  return {
    dirs, domainPackController, updaterController,
    async start() {
      startDesktopApp({ electron, domainPackController, updaterController });
      await boot;
    },
    async invoke(channel, arg) {
      return handlers.get(channel)({ sender: window.webContents, senderFrame: window.webContents.mainFrame }, arg);
    },
    quit: () => app.listeners('before-quit')[0]({ preventDefault() {} }),
    get quitCount() { return quitCount; },
    get vaultChecks() { return vaultChecks; },
    get url() { return window.webContents.mainFrame.url; },
  };
}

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

for (const safeMode of [false, true]) {
  test(`desktop startup prepares domain packs before the credential boundary (safeMode=${safeMode})`, async (t) => {
    const fixture = await desktopFixture(t, { safeMode });
    assert.deepEqual(fixture.domainPackController.getOverlayContribution().domainExtensions, []);
    await fixture.start();
    const packs = await fixture.invoke(DESKTOP_PRELOAD_CHANNELS.DOMAIN_PACKS_LIST);
    assert.equal(packs.packs[0].pendingRestart, false);
    assert.equal(fixture.updaterController.getState().safeMode, safeMode);
    assert.deepEqual(
      fixture.domainPackController.getOverlayContribution().domainExtensions.map((pack) => pack.id),
      safeMode ? [] : ['lifecycle-pack'],
    );
    assert.equal(fixture.vaultChecks, 1);
    assert.equal(fixture.url, 'phytory-app://shell/recovery.html');
  });
}

test('desktop schema recovery blocks domain pack startup and credential access', async (t) => {
  const fixture = await desktopFixture(t);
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
