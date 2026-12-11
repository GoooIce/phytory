import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import test from 'node:test';
import {
  DESKTOP_DATA_SCHEMA_VERSION,
  DESKTOP_HOST_CONTRACT_VERSION,
  DESKTOP_PYTHON_MINOR,
} from '../../../packages/workbench-protocols/src/desktop-ipc-contract.mjs';
import { CredentialVaultUnavailableError } from '../src/credential-vault.mjs';
import {
  buildRecoveryContext,
  createDesktopEngineSession,
  DESKTOP_ENGINE_STATES,
  resolveDesktopBootstrapOptions,
  sanitizeRecoveryDetail,
} from '../src/desktop-engine-session.mjs';
import { createDomainPackController } from '../src/domain-packs/controller.mjs';
import { createSidecarSupervisor } from '../src/domain-packs/sidecar-supervisor.mjs';
import { resolveDesktopPaths } from '../src/paths.mjs';
import { SchemaDowngradeBlockedError } from '../src/snapshots.mjs';
import { buildDomainPackArchive, makeAesCryptoAdapter } from './test-helpers.mjs';

async function createTempEngineDirs(t, prefix = 'phytory-engine-session-') {
  const root = await mkdtemp(join(tmpdir(), prefix));
  t.after(() => rm(root, { recursive: true, force: true }));
  const env = { PHYTORY_DATA_DIR: root };
  const dirs = resolveDesktopPaths({ env, home: root });
  return { root, env, dirs };
}

function makeFakeDshDir(root) {
  return join(root, 'fake-dsh-node-modules');
}

async function seedFakeDshDir(root) {
  const dshDir = makeFakeDshDir(root);
  await mkdir(join(dshDir, '@deepseek-ai', 'dsh'), { recursive: true });
  await writeFile(join(dshDir, '@deepseek-ai', 'dsh', 'package.json'), '{"name":"@deepseek-ai/dsh"}\n');
  return dshDir;
}

function makeStubSupervisor({
  port = 43210,
  activeTasks = false,
  onStart = null,
  onStop = null,
  quitInspectionError = null,
} = {}) {
  const state = {
    isRunning: false,
    startCalls: 0,
    stopCalls: 0,
    sidecarUpdates: [],
  };
  return {
    state,
    get isRunning() {
      return state.isRunning;
    },
    async start() {
      state.startCalls += 1;
      state.isRunning = true;
      await onStart?.();
      return {
        url: `http://127.0.0.1:${port}/auth?t=boot-token-${port}`,
        baseUrl: `http://127.0.0.1:${port}`,
        port,
        hmrLoaded: false,
        loaderHasInternal: true,
      };
    },
    async stop() {
      state.stopCalls += 1;
      await onStop?.();
      state.isRunning = false;
    },
    async quitInspection() {
      if (quitInspectionError) throw quitInspectionError;
      return { activeTasks, scheduledTasks: false, tasks: activeTasks ? [{ id: 'turn-1' }] : [] };
    },
    async updateSidecarEndpoint(payload) {
      state.sidecarUpdates.push(payload);
      return { ok: true, ...payload };
    },
  };
}

test('resolveDesktopBootstrapOptions resolves safeMode, dev HMR, and paths purely from injected inputs', () => {
  const devOpts = resolveDesktopBootstrapOptions({
    argv: ['node', 'app', '--safe-mode'],
    env: { PHYTORY_DATA_DIR: '/tmp/phytory-engine-pure', PHYTORY_DEV_HMR: '1' },
    isPackaged: false,
    appPath: '/tmp/app',
  });
  assert.equal(devOpts.safeModeFlag, true);
  assert.equal(devOpts.devHmrEnabled, true);
  assert.equal(devOpts.workbenchDevOrigin, 'http://127.0.0.1:5173');
  assert.equal(devOpts.dirs.userCoreDir, '/tmp/phytory-engine-pure');

  const pkgOpts = resolveDesktopBootstrapOptions({
    argv: ['Phytory'],
    env: { PHYTORY_DATA_DIR: '/tmp/phytory-engine-pure', PHYTORY_DEV_HMR: '1' },
    resourcesPath: '/Applications/Phytory.app/Contents/Resources',
    isPackaged: true,
    appPath: '/Applications/Phytory.app/Contents/Resources/app',
  });
  assert.equal(pkgOpts.safeModeFlag, false);
  assert.equal(pkgOpts.devHmrEnabled, false);
  assert.equal(pkgOpts.workbenchDevOrigin, null);
  assert.equal(pkgOpts.dirs.runtimeDir, '/Applications/Phytory.app/Contents/Resources/runtime');
});

test('createDesktopEngineSession executes exact 9-step boot order, vault CRUD, and state transitions without Electron', async (t) => {
  const { root, env, dirs } = await createTempEngineDirs(t);
  const dshDir = await seedFakeDshDir(root);
  const order = [];
  const stateTransitions = [];
  const statusEvents = [];
  const supervisor = makeStubSupervisor({
    port: 44100,
    onStart: () => order.push('host-start'),
    onStop: () => order.push('host-stop'),
  });

  const realCtrl = createDomainPackController({ dirs });
  const wrappedCtrl = {
    ...realCtrl,
    async prepareForBoot(args) {
      order.push('domain-packs-prepare');
      return realCtrl.prepareForBoot(args);
    },
    async startSidecars(args) {
      order.push('domain-packs-sidecars');
      return realCtrl.startSidecars(args);
    },
    async stopAllSidecars() {
      order.push('domain-packs-stop-sidecars');
      return realCtrl.stopAllSidecars();
    },
  };

  const baseCrypto = makeAesCryptoAdapter({ passphrase: 'engine-order-test' });
  const cryptoAdapter = {
    isEncryptionAvailable() {
      if (!order.includes('credential-vault')) order.push('credential-vault');
      return baseCrypto.isEncryptionAvailable();
    },
    encryptString: baseCrypto.encryptString,
    decryptString: baseCrypto.decryptString,
  };

  let capturedOverlayOpts = null;
  let capturedSupervisorOpts = null;
  const engine = createDesktopEngineSession({
    dirs,
    env: { ...env, PHYTORY_DSH_NODE_MODULES: dshDir },
    appVersion: '1.2.3',
    isPackaged: false,
    cryptoAdapter,
    domainPackController: wrappedCtrl,
    inspectDataCompatibilityFn: async (args) => {
      assert.equal(existsSync(dirs.userCoreDir), true);
      assert.equal(existsSync(dirs.dataDir), true);
      assert.equal(existsSync(dirs.dshHomeDir), true);
      assert.equal(existsSync(dirs.logsDir), true);
      order.push('compatibility');
      assert.equal(args.dirs, dirs);
    },
    maybeCreatePreMigrationSnapshotFn: async (args) => {
      order.push('snapshot');
      assert.equal(args.appVersion, '1.2.3');
      return { created: false };
    },
    resolvePythonRuntimeFn: () => {
      order.push('python-runtime');
      return { mode: 'dev-venv', pythonMinor: DESKTOP_PYTHON_MINOR, pythonVersion: '3.13.2', executable: 'python3', flags: ['-s', '-B', '-E'] };
    },
    resolveFormaRuntimeFn: () => {
      order.push('forma-runtime');
      return { available: true, mode: 'dev-bundled', executable: '/fake/forma', version: '0.4.6', commit: 'deadbeef' };
    },
    locateDshNodeModulesFn: () => {
      order.push('dsh-runtime');
      return dshDir;
    },
    generateRuntimeConfigFn: async (opts) => {
      order.push('runtime-overlay');
      capturedOverlayOpts = opts;
      return { profileDir: join(dirs.dshHomeDir, 'profile'), overlayFile: join(dirs.dshHomeDir, 'overlay.yaml') };
    },
    hostSupervisorFactory: (opts) => {
      capturedSupervisorOpts = opts;
      return supervisor;
    },
    authenticateHostSessionFn: async (url) => {
      order.push('host-auth');
      assert.equal(url, 'http://127.0.0.1:44100/auth?t=boot-token-44100');
      return 'dsh_session=authenticated-1';
    },
    onStateChanged: (ev) => stateTransitions.push(ev.state),
    onDomainPacksStatusChanged: (ev) => statusEvents.push(ev),
  });

  assert.equal(engine.getState(), DESKTOP_ENGINE_STATES.IDLE);
  assert.equal(engine.getHostSession(), null);
  assert.equal(engine.getPythonRuntimeInfo(), null);
  assert.equal(engine.getRecoveryStatus().inRecovery, false);
  await assert.rejects(() => engine.describeCredential('DEEPSEEK_API_KEY'), CredentialVaultUnavailableError);

  const ready = await engine.boot();
  assert.equal(ready.port, 44100);
  assert.equal(engine.getState(), DESKTOP_ENGINE_STATES.READY);
  assert.deepEqual(stateTransitions, [DESKTOP_ENGINE_STATES.BOOTING, DESKTOP_ENGINE_STATES.READY]);
  assert.deepEqual(order, [
    'compatibility',
    'snapshot',
    'domain-packs-prepare',
    'credential-vault',
    'python-runtime',
    'forma-runtime',
    'dsh-runtime',
    'runtime-overlay',
    'host-start',
    'host-auth',
    'domain-packs-sidecars',
  ]);
  assert.equal(capturedOverlayOpts.dshHomeDir, dirs.dshHomeDir);
  assert.equal(capturedOverlayOpts.safeMode, false);
  assert.equal(capturedOverlayOpts.formaRuntime?.executable, '/fake/forma');
  assert.equal(capturedSupervisorOpts.formaBin, '/fake/forma');
  assert.deepEqual(engine.getFormaRuntimeInfo(), {
    available: true,
    mode: 'dev-bundled',
    version: '0.4.6',
    commit: 'deadbeef',
  });
  assert.ok(statusEvents.some((ev) => ev.source === 'boot'));

  // Session snapshot is cloned so callers cannot mutate engine internals
  const session = engine.getHostSession();
  assert.deepEqual(session, { baseUrl: 'http://127.0.0.1:44100', cookie: 'dsh_session=authenticated-1' });
  session.cookie = 'tampered';
  assert.equal(engine.getHostSession().cookie, 'dsh_session=authenticated-1');

  // Metadata and redacted credential round-trip
  const appInfo = engine.getAppInfo();
  assert.equal(appInfo.version, '1.2.3');
  assert.equal(appInfo.hostContractVersion, DESKTOP_HOST_CONTRACT_VERSION);
  assert.equal(appInfo.pythonMinor, DESKTOP_PYTHON_MINOR);
  assert.equal(appInfo.safeMode, false);
  assert.deepEqual(engine.getPythonRuntimeInfo(), {
    mode: 'dev-venv',
    pythonMinor: DESKTOP_PYTHON_MINOR,
    pythonVersion: '3.13.2',
  });

  const saved = await engine.setCredential('MAGPIE_API_KEY', 'sk-secret-roundtrip-9999');
  assert.equal(saved.configured, true);
  assert.equal(saved.source, 'vault');
  assert.equal('value' in saved, false);
  const described = await engine.describeCredential('MAGPIE_API_KEY');
  assert.equal(described.configured, true);
  assert.equal('value' in described, false);
  const cleared = await engine.unsetCredential('MAGPIE_API_KEY');
  assert.equal(cleared.configured, false);

  // Stop reverses order: sidecars BEFORE host supervisor
  order.length = 0;
  await Promise.all([engine.stop(), engine.stop()]);
  assert.deepEqual(order, ['domain-packs-stop-sidecars', 'host-stop']);
  assert.equal(supervisor.state.stopCalls, 1, 'concurrent stop() calls must coalesce');
  assert.equal(engine.getState(), DESKTOP_ENGINE_STATES.STOPPED);
  assert.equal(engine.getHostSession(), null);
});

test('schema downgrade blocks boot before domain packs and vault, enters recovery, and supports quarantineAndRestore', async (t) => {
  const { root, env, dirs } = await createTempEngineDirs(t);
  let vaultChecked = 0;
  let hostCreated = 0;

  // Seed initial valid v0.1.0 data and snapshot via upgrade to v0.2.0
  await mkdir(dirs.dataDir, { recursive: true });
  await writeFile(join(dirs.dataDir, 'canvases.json'), JSON.stringify({ schemaVersion: DESKTOP_DATA_SCHEMA_VERSION, ok: true }));
  await writeFile(dirs.versionMarkerFile, JSON.stringify({ schemaVersion: DESKTOP_DATA_SCHEMA_VERSION, version: '0.1.0' }));

  const firstEngine = createDesktopEngineSession({
    dirs,
    env,
    appVersion: '0.2.0',
    cryptoAdapter: makeAesCryptoAdapter(),
    locateDshNodeModulesFn: () => makeFakeDshDir(root),
    generateRuntimeConfigFn: async () => ({ profileDir: dirs.dshHomeDir, overlayFile: join(dirs.dshHomeDir, 'overlay.yaml') }),
    hostSupervisorFactory: () => makeStubSupervisor({ port: 44101 }),
    authenticateHostSessionFn: async () => 'dsh_session=snap',
  });
  await firstEngine.boot();
  await firstEngine.stop();

  // Now simulate downgrade: future schemaVersion in dataDir + installed domain pack
  const ctrl = createDomainPackController({ dirs });
  const archivePath = join(root, 'recovery-pack.phytorypack');
  await writeFile(
    archivePath,
    buildDomainPackArchive({
      packId: 'recovery-pack',
      name: 'Recovery Pack',
      version: '1.0.0',
      compatibleHostContract: '^2.0.0',
      dshPlugin: { entry: 'dsh/plugin.mjs', tools: ['recovery_tool'] },
    }),
  );
  assert.equal((await ctrl.importArchive({ archivePath, confirmed: true })).ok, true);
  await writeFile(join(dirs.dataDir, 'future.json'), JSON.stringify({ schemaVersion: DESKTOP_DATA_SCHEMA_VERSION + 1 }));

  const states = [];
  const engine = createDesktopEngineSession({
    dirs,
    env,
    appVersion: '0.2.0',
    domainPackController: ctrl,
    cryptoAdapter: {
      isEncryptionAvailable() { vaultChecked += 1; return true; },
      encryptString: (s) => Buffer.from(s),
      decryptString: (b) => b.toString('utf8'),
    },
    hostSupervisorFactory: () => {
      hostCreated += 1;
      return makeStubSupervisor({ port: 44102 });
    },
    onStateChanged: (ev) => states.push(ev.state),
  });

  await assert.rejects(() => engine.boot(), SchemaDowngradeBlockedError);
  assert.equal(engine.getState(), DESKTOP_ENGINE_STATES.RECOVERY);
  assert.deepEqual(states, [DESKTOP_ENGINE_STATES.BOOTING, DESKTOP_ENGINE_STATES.RECOVERY]);
  assert.equal(vaultChecked, 0, 'CredentialVault must not be touched after schema downgrade block');
  assert.equal(hostCreated, 0, 'Host supervisor must not be created after schema downgrade block');

  const recovery = engine.getRecoveryStatus();
  assert.equal(recovery.inRecovery, true);
  assert.equal(recovery.code, 'ERR_SCHEMA_DOWNGRADE_BLOCKED');
  assert.equal(recovery.step, 'compatibility');
  assert.equal(recovery.title, '检测到更高版本的数据结构');
  assert.equal(recovery.foundVersion, DESKTOP_DATA_SCHEMA_VERSION + 1);
  assert.equal(recovery.expectedVersion, DESKTOP_DATA_SCHEMA_VERSION);

  const packs = await engine.listDomainPacks();
  assert.equal(packs.packs[0].pendingRestart, true, 'prepareForBoot must not run after schema downgrade');

  // Quarantine incompatible data and restore the pre-migration snapshot
  const restored = await engine.quarantineAndRestore();
  assert.ok(restored.restoredSnapshotId.startsWith('pre-migration-'));
  assert.equal(existsSync(join(dirs.dataDir, 'future.json')), false);
  assert.equal(existsSync(join(dirs.dataDir, 'canvases.json')), true);
});

test('mid-boot failure tears down partial host supervisor, redacts secrets in recoveryContext, and clears recovery on restart', async (t) => {
  const { root, env, dirs } = await createTempEngineDirs(t);
  const dshDir = await seedFakeDshDir(root);
  const supervisors = [];
  let shouldFailAuth = true;

  const engine = createDesktopEngineSession({
    dirs,
    env: { ...env, PHYTORY_DSH_NODE_MODULES: dshDir },
    appVersion: '0.2.0',
    cryptoAdapter: makeAesCryptoAdapter(),
    generateRuntimeConfigFn: async () => ({ profileDir: dirs.dshHomeDir, overlayFile: join(dirs.dshHomeDir, 'overlay.yaml') }),
    hostSupervisorFactory: () => {
      const sup = makeStubSupervisor({ port: 44200 + supervisors.length });
      supervisors.push(sup);
      return sup;
    },
    authenticateHostSessionFn: async () => {
      if (shouldFailAuth) {
        throw new Error(
          'Auth failed for http://127.0.0.1:44200/auth?t=one-time-tok-123 with dsh_session=sess_xyz999 Bearer jwt_secret_token_99 sk-live-secret123456 DEEPSEEK_API_KEY=rawkey789',
        );
      }
      return 'dsh_session=recovered-ok';
    },
  });

  await assert.rejects(() => engine.boot(), /Auth failed/);
  assert.equal(engine.getState(), DESKTOP_ENGINE_STATES.RECOVERY);
  assert.equal(supervisors.length, 1);
  assert.equal(supervisors[0].state.stopCalls, 1, 'partially started host must be stopped on boot error');
  assert.equal(engine.getHostSupervisor(), null);
  assert.equal(engine.getHostSession(), null);

  const recovery = engine.getRecoveryStatus();
  assert.equal(recovery.inRecovery, true);
  assert.equal(recovery.step, 'host-auth');
  assert.equal(recovery.title, '禾络（Phytory）启动失败');
  for (const leaked of ['one-time-tok-123', 'sess_xyz999', 'jwt_secret_token_99', 'sk-live-secret123456', 'rawkey789']) {
    assert.equal(recovery.detail.includes(leaked), false, `recovery detail must redact ${leaked}: ${recovery.detail}`);
  }
  assert.match(recovery.detail, /\[REDACTED\]/);

  // Helper check for Cookie header redaction too
  assert.equal(
    sanitizeRecoveryDetail('Header Cookie: dsh_session=abc123; Path=/'),
    'Header Cookie: [REDACTED]',
  );
  const directRecovery = buildRecoveryContext(new Error('token=mysecret'));
  assert.equal(directRecovery.inRecovery, true);

  // Subsequent restart succeeds and clears recoveryContext
  shouldFailAuth = false;
  await engine.restart();
  assert.equal(engine.getState(), DESKTOP_ENGINE_STATES.READY);
  assert.equal(engine.getRecoveryStatus().inRecovery, false);
  assert.equal(engine.getHostSession().cookie, 'dsh_session=recovered-ok');
  await engine.stop();
});

test('safe-mode isolation disables domain packs and fails closed on Confined Asset Route across boot and restart', async (t) => {
  const { root, env, dirs } = await createTempEngineDirs(t);
  const dshDir = await seedFakeDshDir(root);
  const overlayCalls = [];

  const archivePath = join(root, 'safe-pack.phytorypack');
  await writeFile(
    archivePath,
    buildDomainPackArchive(
      {
        packId: 'safe-pack',
        name: 'Safe Isolation Pack',
        version: '1.0.0',
        compatibleHostContract: '^2.0.0',
        dshPlugin: { entry: 'dsh/plugin.mjs', tools: ['safe_tool'] },
        isolatedPanels: [{ id: 'safe-panel', entry: 'panel/index.html', routeId: 'safe-panel', labelZh: '面板', labelEn: 'Panel' }],
      },
      { includeDefaultPanel: true },
    ),
  );

  const engine = createDesktopEngineSession({
    dirs,
    env: { ...env, PHYTORY_DSH_NODE_MODULES: dshDir },
    appVersion: '0.2.0',
    cryptoAdapter: makeAesCryptoAdapter(),
    generateRuntimeConfigFn: async (opts) => {
      overlayCalls.push({
        safeMode: opts.safeMode,
        domainExtensionIds: opts.domainExtensions.map((d) => d.id),
        disabledDomainPackIds: opts.disabledDomainPackIds,
      });
      return { profileDir: dirs.dshHomeDir, overlayFile: join(dirs.dshHomeDir, 'overlay.yaml') };
    },
    hostSupervisorFactory: () => makeStubSupervisor({ port: 44300 + overlayCalls.length }),
    authenticateHostSessionFn: async () => 'dsh_session=safe-test',
  });

  const imported = await engine.importDomainPack({ archivePath, confirmed: true });
  assert.equal(imported.ok, true);

  // 1. Normal boot admits pack and serves its isolated panel
  await engine.boot({ safeMode: false });
  assert.equal(engine.safeMode, false);
  assert.equal(engine.getAppInfo().safeMode, false);
  assert.deepEqual(overlayCalls[0], {
    safeMode: false,
    domainExtensionIds: ['safe-pack'],
    disabledDomainPackIds: [],
  });

  const handleProtocol = engine.createProtocolHandler();
  const normalPanel = await handleProtocol(new Request('phytory-app://app/domain-packs/safe-pack/index.html'));
  assert.equal(normalPanel.status, 200);
  assert.match(await normalPanel.text(), /safe-pack@1\.0\.0/);

  // 2. Restart into safe mode disables all packs and fails closed with 403 on Confined Asset Route
  await engine.restart({ safeMode: true });
  assert.equal(engine.safeMode, true);
  assert.equal(engine.getAppInfo().safeMode, true);
  assert.deepEqual(overlayCalls[1], {
    safeMode: true,
    domainExtensionIds: [],
    disabledDomainPackIds: ['safe-pack'],
  });

  const safePanel = await handleProtocol(new Request('phytory-app://app/domain-packs/safe-pack/index.html'));
  assert.equal(safePanel.status, 403);
  await engine.stop();

  // 3. Safe mode triggered automatically from argv `--safe-mode` or env `PHYTORY_SAFE_MODE=1`
  for (const [label, opts] of [
    ['argv', { argv: ['node', 'app', '--safe-mode'], env: { ...env, PHYTORY_DSH_NODE_MODULES: dshDir } }],
    ['env', { argv: ['node', 'app'], env: { ...env, PHYTORY_SAFE_MODE: '1', PHYTORY_DSH_NODE_MODULES: dshDir } }],
  ]) {
    let seenSafeMode = null;
    const safeEngine = createDesktopEngineSession({
      dirs,
      ...opts,
      appVersion: '0.2.0',
      cryptoAdapter: makeAesCryptoAdapter(),
      generateRuntimeConfigFn: async (o) => {
        seenSafeMode = o.safeMode;
        assert.deepEqual(o.domainExtensions, [], `safe mode via ${label} must exclude domainExtensions`);
        return { profileDir: dirs.dshHomeDir, overlayFile: join(dirs.dshHomeDir, 'overlay.yaml') };
      },
      hostSupervisorFactory: () => makeStubSupervisor({ port: 44320 }),
      authenticateHostSessionFn: async () => 'dsh_session=safe-boot',
    });
    await safeEngine.boot();
    assert.equal(safeEngine.safeMode, true, `expected safeMode=true via ${label}`);
    assert.equal(seenSafeMode, true);
    await safeEngine.stop();
  }
});

test('restart drains sidecars before stopping host supervisor and starting next boot', async (t) => {
  const { root, env, dirs } = await createTempEngineDirs(t);
  const dshDir = await seedFakeDshDir(root);
  const timeline = [];
  let pendingClose = null;

  const sidecarSupervisor = createSidecarSupervisor({
    jobObject: {
      close: async () => {
        timeline.push('sidecars-close-start');
        if (pendingClose) {
          await pendingClose.promise;
        }
        timeline.push('sidecars-close-done');
      },
    },
  });
  const domainPackController = createDomainPackController({ dirs, sidecarSupervisor });

  let bootCount = 0;
  const engine = createDesktopEngineSession({
    dirs,
    env: { ...env, PHYTORY_DSH_NODE_MODULES: dshDir },
    appVersion: '0.2.0',
    cryptoAdapter: makeAesCryptoAdapter(),
    domainPackController,
    generateRuntimeConfigFn: async () => ({ profileDir: dirs.dshHomeDir, overlayFile: join(dirs.dshHomeDir, 'overlay.yaml') }),
    hostSupervisorFactory: () => {
      const idx = ++bootCount;
      return makeStubSupervisor({
        port: 44400 + idx,
        onStart: () => timeline.push(`host-start-${idx}`),
        onStop: () => timeline.push(`host-stop-${idx}`),
      });
    },
    authenticateHostSessionFn: async (url) => `dsh_session=cookie-${new URL(url).port}`,
  });

  await engine.boot();
  assert.equal(engine.getHostSession().cookie, 'dsh_session=cookie-44401');
  timeline.length = 0;

  // Hold sidecar job close open during restart
  pendingClose = Promise.withResolvers();
  const handleProtocol = engine.createProtocolHandler();
  const restarting = engine.restart();

  try {
    await setImmediate();
    assert.equal(engine.getState(), DESKTOP_ENGINE_STATES.RESTARTING);
    assert.equal(engine.getHostSession(), null, 'hostSession must clear immediately during restart');
    assert.deepEqual(timeline, ['sidecars-close-start']);
    const midRestartRes = await handleProtocol(new Request('phytory-app://app/api/workbench/canvases'));
    assert.equal(midRestartRes.status, 503);
  } finally {
    pendingClose.resolve();
    await restarting;
  }

  assert.equal(engine.getState(), DESKTOP_ENGINE_STATES.READY);
  assert.deepEqual(timeline, ['sidecars-close-start', 'sidecars-close-done', 'host-stop-1', 'host-start-2']);
  assert.equal(engine.getHostSession().cookie, 'dsh_session=cookie-44402');

  pendingClose = null;
  await engine.stop();
});

test('createProtocolHandler and resolveWorkspaceRootById dynamically track current authenticated hostSession across restarts', async (t) => {
  const { root, env, dirs } = await createTempEngineDirs(t);
  const dshDir = await seedFakeDshDir(root);

  // Create two distinct workspaces with whitelisted scene files for Confined Asset Route verification
  const ws1 = join(root, 'workspace-1');
  const ws2 = join(root, 'workspace-2');
  await mkdir(join(ws1, '.phytory', 'scenes'), { recursive: true });
  await mkdir(join(ws2, '.phytory', 'scenes'), { recursive: true });
  await writeFile(join(ws1, '.phytory', 'scenes', 'scene.json'), '{"workspace":"ws-1"}\n');
  await writeFile(join(ws2, '.phytory', 'scenes', 'scene.json'), '{"workspace":"ws-2"}\n');

  const packPath = join(root, 'asset-pack.phytorypack');
  await writeFile(
    packPath,
    buildDomainPackArchive(
      {
        packId: 'asset-pack',
        name: 'Asset Pack',
        version: '1.0.0',
        compatibleHostContract: '^2.0.0',
        isolatedPanels: [{ id: 'asset-panel', entry: 'panel/index.html', routeId: 'asset-panel', labelZh: '资产', labelEn: 'Assets' }],
      },
      { includeDefaultPlugin: false, includeDefaultPanel: true },
    ),
  );

  let bootIdx = 0;
  const seenRequests = [];
  const fetchFn = async (url, init = {}) => {
    const parsed = new URL(String(url));
    const headers = new Headers(init.headers);
    seenRequests.push({ origin: parsed.origin, pathname: parsed.pathname, search: parsed.search, cookie: headers.get('cookie') });
    if (parsed.pathname === '/auth') {
      return new Response(null, { status: 303, headers: { 'set-cookie': `dsh_session=sess-${parsed.port}; HttpOnly` } });
    }
    if (parsed.pathname === '/thoughtdag/api/phytory/status') {
      const wsId = parsed.searchParams.get('workspaceId');
      if (parsed.port === '44501' && wsId === 'ws-1' && headers.get('cookie') === 'dsh_session=sess-44501') {
        return Response.json({ workspacePath: ws1 });
      }
      if (parsed.port === '44502' && wsId === 'ws-2' && headers.get('cookie') === 'dsh_session=sess-44502') {
        return Response.json({ workspacePath: ws2 });
      }
      return new Response(null, { status: 404 });
    }
    return Response.json({ port: parsed.port, cookie: headers.get('cookie') });
  };

  const engine = createDesktopEngineSession({
    dirs,
    env: { ...env, PHYTORY_DSH_NODE_MODULES: dshDir },
    appVersion: '0.2.0',
    cryptoAdapter: makeAesCryptoAdapter(),
    generateRuntimeConfigFn: async () => ({ profileDir: dirs.dshHomeDir, overlayFile: join(dirs.dshHomeDir, 'overlay.yaml') }),
    hostSupervisorFactory: () => {
      bootIdx += 1;
      return makeStubSupervisor({ port: 44500 + bootIdx });
    },
    fetchFn,
  });

  assert.equal((await engine.importDomainPack({ archivePath: packPath, confirmed: true })).ok, true);

  // Register protocol handler ONCE before boot
  const handleProtocol = engine.createProtocolHandler();
  assert.equal((await handleProtocol(new Request('phytory-app://app/api/workbench/canvases'))).status, 503);
  assert.equal(await engine.resolveWorkspaceRootById('ws-1'), null);
  await assert.rejects(() => engine.fetchHost('/api/workbench/canvases'), /not ready/);

  // Boot #1 (port 44501)
  await engine.boot();
  const shellRes = await handleProtocol(new Request('phytory-app://shell/loading.html'));
  assert.equal(shellRes.status, 200);

  const directFetch1 = await (await engine.fetchHost('/api/workbench/canvases')).json();
  assert.deepEqual(directFetch1, { port: '44501', cookie: 'dsh_session=sess-44501' });

  const api1 = await (await handleProtocol(new Request('phytory-app://app/api/workbench/canvases'))).json();
  assert.deepEqual(api1, { port: '44501', cookie: 'dsh_session=sess-44501' });
  assert.equal(await engine.resolveWorkspaceRootById('ws-1'), ws1);

  const scene1 = await handleProtocol(
    new Request('phytory-app://app/domain-packs/asset-pack/workspace/ws-1/.phytory/scenes/scene.json', {
      headers: { origin: 'null' },
    }),
  );
  assert.equal(scene1.status, 200);
  assert.deepEqual(await scene1.json(), { workspace: 'ws-1' });

  // Restart -> Boot #2 (port 44502) without re-creating handleProtocol
  await engine.restart();
  const api2 = await (await handleProtocol(new Request('phytory-app://app/api/workbench/canvases'))).json();
  assert.deepEqual(api2, { port: '44502', cookie: 'dsh_session=sess-44502' });
  assert.equal(await engine.resolveWorkspaceRootById('ws-2'), ws2);

  const scene2 = await handleProtocol(
    new Request('phytory-app://app/domain-packs/asset-pack/workspace/ws-2/.phytory/scenes/scene.json', {
      headers: { origin: 'null' },
    }),
  );
  assert.equal(scene2.status, 200);
  assert.deepEqual(await scene2.json(), { workspace: 'ws-2' });

  // Stop -> returns 503 and null workspace lookup
  await engine.stop();
  assert.equal((await handleProtocol(new Request('phytory-app://app/api/workbench/canvases'))).status, 503);
  assert.equal(await engine.resolveWorkspaceRootById('ws-2'), null);
});

test('importDomainPack rejects symlink archives and inspectActiveTasks handles active, idle, and failed probes', async (t) => {
  const { root, env, dirs } = await createTempEngineDirs(t);
  const dshDir = await seedFakeDshDir(root);
  const realArchive = join(root, 'real.phytorypack');
  const linkArchive = join(root, 'link.phytorypack');
  await writeFile(realArchive, buildDomainPackArchive({ packId: 'sym-pack', name: 'Sym Pack', version: '1.0.0', compatibleHostContract: '^2.0.0' }));
  await symlink(realArchive, linkArchive);

  let mode = 'active';
  const engine = createDesktopEngineSession({
    dirs,
    env: { ...env, PHYTORY_DSH_NODE_MODULES: dshDir },
    appVersion: '0.2.0',
    cryptoAdapter: makeAesCryptoAdapter(),
    generateRuntimeConfigFn: async () => ({ profileDir: dirs.dshHomeDir, overlayFile: join(dirs.dshHomeDir, 'overlay.yaml') }),
    hostSupervisorFactory: () => ({
      isRunning: true,
      async start() {
        return { url: 'http://127.0.0.1:44600/auth?t=ok', baseUrl: 'http://127.0.0.1:44600', port: 44600 };
      },
      async quitInspection() {
        if (mode === 'error') throw new Error('IPC timeout');
        return { activeTasks: mode === 'active', scheduledTasks: false, tasks: [] };
      },
      async stop() {
        this.isRunning = false;
      },
    }),
    authenticateHostSessionFn: async () => 'dsh_session=probe',
  });

  // Symlink archive must be rejected fail-closed
  const symRes = await engine.importDomainPack({ archivePath: linkArchive, confirmed: true });
  assert.equal(symRes.ok, false);
  assert.match(symRes.error, /regular non-symlink file/);

  // Before boot -> activeTasks: false
  assert.equal((await engine.inspectActiveTasks()).activeTasks, false);

  await engine.boot();
  assert.equal((await engine.inspectActiveTasks()).activeTasks, true);

  mode = 'idle';
  assert.equal((await engine.inspectActiveTasks()).activeTasks, false);

  mode = 'error';
  assert.equal((await engine.inspectActiveTasks()).activeTasks, false);

  await engine.stop();
  assert.equal((await engine.inspectActiveTasks()).activeTasks, false);
});
