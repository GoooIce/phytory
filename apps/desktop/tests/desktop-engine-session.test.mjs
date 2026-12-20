import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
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
import { resolveDesktopPaths } from '../src/paths.mjs';
import { SchemaDowngradeBlockedError } from '../src/schema-compatibility.mjs';
import { makeAesCryptoAdapter } from './test-helpers.mjs';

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
  };
}

test('resolveDesktopBootstrapOptions ignores --safe-mode / PHYTORY_SAFE_MODE and resolves dev HMR and paths', () => {
  const devOpts = resolveDesktopBootstrapOptions({
    argv: ['node', 'app', '--safe-mode'],
    env: { PHYTORY_DATA_DIR: '/tmp/phytory-engine-pure', PHYTORY_DEV_HMR: '1', PHYTORY_SAFE_MODE: '1' },
    isPackaged: false,
    appPath: '/tmp/app',
  });
  assert.equal('safeModeFlag' in devOpts, false);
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
  assert.equal('safeModeFlag' in pkgOpts, false);
  assert.equal(pkgOpts.devHmrEnabled, false);
  assert.equal(pkgOpts.workbenchDevOrigin, null);
  assert.equal(pkgOpts.dirs.runtimeDir, '/Applications/Phytory.app/Contents/Resources/runtime');
});

test('createDesktopEngineSession executes exact boot order, vault CRUD, and state transitions without Electron', async (t) => {
  const { root, env, dirs } = await createTempEngineDirs(t);
  const dshDir = await seedFakeDshDir(root);
  const order = [];
  const stateTransitions = [];
  const supervisor = makeStubSupervisor({
    port: 44100,
    onStart: () => order.push('host-start'),
    onStop: () => order.push('host-stop'),
  });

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
    inspectDataCompatibilityFn: async (args) => {
      assert.equal(existsSync(dirs.userCoreDir), true);
      assert.equal(existsSync(dirs.dataDir), true);
      assert.equal(existsSync(dirs.dshHomeDir), true);
      assert.equal(existsSync(dirs.logsDir), true);
      order.push('compatibility');
      assert.equal(args.dirs, dirs);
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
    'credential-vault',
    'python-runtime',
    'forma-runtime',
    'dsh-runtime',
    'runtime-overlay',
    'host-start',
    'host-auth',
  ]);
  assert.equal(capturedOverlayOpts.dshHomeDir, dirs.dshHomeDir);
  assert.equal('safeMode' in capturedOverlayOpts, false);
  assert.equal(capturedOverlayOpts.formaRuntime?.executable, '/fake/forma');
  assert.equal(capturedSupervisorOpts.formaBin, '/fake/forma');
  assert.deepEqual(engine.getFormaRuntimeInfo(), {
    available: true,
    mode: 'dev-bundled',
    version: '0.4.6',
    commit: 'deadbeef',
  });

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
  assert.equal('safeMode' in appInfo, false);
  assert.equal('safeMode' in engine, false);
  assert.equal('quarantineAndRestore' in engine, false);
  assert.equal('ensureBackupsDir' in engine, false);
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

  order.length = 0;
  await Promise.all([engine.stop(), engine.stop()]);
  assert.deepEqual(order, ['host-stop']);
  assert.equal(supervisor.state.stopCalls, 1, 'concurrent stop() calls must coalesce');
  assert.equal(engine.getState(), DESKTOP_ENGINE_STATES.STOPPED);
  assert.equal(engine.getHostSession(), null);
});

test('schema downgrade blocks boot before vault and host, enters recovery without pre-migration snapshots, and leaves user data untouched', async (t) => {
  const { root, env, dirs } = await createTempEngineDirs(t);
  const dshDir = await seedFakeDshDir(root);
  let vaultChecked = 0;
  let hostCreated = 0;

  // Seed valid v0.1.0 data and boot with newer appVersion -> must NOT create pre-migration-* backups
  await mkdir(dirs.dataDir, { recursive: true });
  await writeFile(join(dirs.dataDir, 'canvases.json'), JSON.stringify({ schemaVersion: DESKTOP_DATA_SCHEMA_VERSION, ok: true }));

  const firstEngine = createDesktopEngineSession({
    dirs,
    env: { ...env, PHYTORY_DSH_NODE_MODULES: dshDir },
    appVersion: '0.2.0',
    cryptoAdapter: makeAesCryptoAdapter(),
    generateRuntimeConfigFn: async () => ({ profileDir: dirs.dshHomeDir, overlayFile: join(dirs.dshHomeDir, 'overlay.yaml') }),
    hostSupervisorFactory: () => makeStubSupervisor({ port: 44101 }),
    authenticateHostSessionFn: async () => 'dsh_session=snap',
  });
  await firstEngine.boot();
  await firstEngine.stop();
  assert.equal(existsSync(join(dirs.userCoreDir, 'backups')), false, 'must not create backups/ or pre-migration-* snapshots');

  // Now simulate downgrade: future schemaVersion in dataDir
  await writeFile(join(dirs.dataDir, 'future.json'), JSON.stringify({ schemaVersion: DESKTOP_DATA_SCHEMA_VERSION + 1 }));

  const states = [];
  const engine = createDesktopEngineSession({
    dirs,
    env,
    appVersion: '0.2.0',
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
  assert.doesNotMatch(recovery.summary, /安全模式|快照/);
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
          'Auth failed for http://127.0.0.1:44200/auth?t=one-time-tok-123 with dsh_session=sess_xyz999 and dsh-auth-abc123_XYZ-=v030_secret_456 Bearer jwt_secret_token_99 sk-live-secret123456 DEEPSEEK_API_KEY=rawkey789',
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
  for (const leaked of ['one-time-tok-123', 'sess_xyz999', 'v030_secret_456', 'jwt_secret_token_99', 'sk-live-secret123456', 'rawkey789']) {
    assert.equal(recovery.detail.includes(leaked), false, `recovery detail must redact ${leaked}: ${recovery.detail}`);
  }
  assert.match(recovery.detail, /dsh_session=\[REDACTED\]/);
  assert.match(recovery.detail, /dsh-auth-abc123_XYZ-=\[REDACTED\]/);

  // Helper check for Cookie / Set-Cookie headers and standalone dsh-auth-* redaction too
  assert.equal(
    sanitizeRecoveryDetail('Header Cookie: dsh_session=abc123; Path=/'),
    'Header Cookie: [REDACTED]',
  );
  assert.equal(
    sanitizeRecoveryDetail('Set-Cookie: dsh-auth-a1B2_c3-D4=tok_secret_987; HttpOnly; Path=/'),
    'Set-Cookie: [REDACTED]',
  );
  assert.equal(
    sanitizeRecoveryDetail('auth value dsh-auth-a1B2_c3-D4=tok_secret_987; HttpOnly; Path=/'),
    'auth value dsh-auth-a1B2_c3-D4=[REDACTED]; HttpOnly; Path=/',
  );
  assert.equal(
    sanitizeRecoveryDetail('DSH-AUTH-UPPER_99=upper_secret; dsh_session=legacy_secret'),
    'DSH-AUTH-UPPER_99=[REDACTED]; dsh_session=[REDACTED]',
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

test('sanitizeProfileAndRestart uses @deepseek-ai/dsh-app-boot sanitizeProfile, backs up corrupted patch, restores default bundles, preserves user data, and restarts cleanly', async (t) => {
  const { readdir, readFile } = await import('node:fs/promises');
  const { fileURLToPath } = await import('node:url');
  const { dirname, resolve } = await import('node:path');
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
  const realDshNodeModules = resolve(repoRoot, '.build', 'dsh-runtime', 'node_modules');
  assert.equal(existsSync(join(realDshNodeModules, '@deepseek-ai', 'dsh-app-boot', 'lib', 'index.js')), true);

  const { root, env, dirs } = await createTempEngineDirs(t, 'phytory-engine-sanitize-');
  const profileDir = join(dirs.dshHomeDir, 'desktop-profile');
  const workspaceDir = join(root, 'user-workspace');
  await mkdir(profileDir, { recursive: true });
  await mkdir(dirs.dataDir, { recursive: true });
  await mkdir(workspaceDir, { recursive: true });

  const canvasContent = '{"schemaVersion":1,"title":"preserved-canvas"}\n';
  const workspaceNote = 'research-data-intact\n';
  const topLevelPatch = '- id: user-top-level-plugin\n  disabled: true\n';
  const brokenPatch = 'not: [valid: yaml::: {{{';
  await writeFile(join(dirs.dataDir, 'canvases.json'), canvasContent, 'utf8');
  await writeFile(join(workspaceDir, 'notes.md'), workspaceNote, 'utf8');
  await writeFile(join(dirs.dshHomeDir, 'cordis.patch.yml'), topLevelPatch, 'utf8');
  await writeFile(join(profileDir, 'cordis.patch.yml'), brokenPatch, 'utf8');
  await writeFile(
    join(profileDir, 'package.json'),
    JSON.stringify({
      name: 'phytory-desktop-profile',
      private: true,
      dependencies: { 'user-pkg': '1.0.0' },
      dsh: {
        profile: {
          bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'broken-extra-bundle'],
        },
      },
    }, null, 2),
    'utf8',
  );

  let seenBundlesAfterSanitize = null;
  let seenInstalledDepsAfterSanitize = null;
  const supervisors = [];
  const engine = createDesktopEngineSession({
    dirs,
    env: { ...env, PHYTORY_DSH_NODE_MODULES: realDshNodeModules },
    appVersion: '0.2.0',
    cryptoAdapter: makeAesCryptoAdapter(),
    generateRuntimeConfigFn: async () => {
      const pkgAfter = JSON.parse(await readFile(join(profileDir, 'package.json'), 'utf8'));
      seenBundlesAfterSanitize = pkgAfter.dsh?.profile?.bundles ?? null;
      seenInstalledDepsAfterSanitize = pkgAfter.dependencies ?? null;
      return { profileDir, overlayFile: join(dirs.dshHomeDir, 'overlay.yaml') };
    },
    hostSupervisorFactory: () => {
      const sup = makeStubSupervisor({ port: 44310 + supervisors.length });
      supervisors.push(sup);
      return sup;
    },
    authenticateHostSessionFn: async () => 'dsh_session=sanitized-ok',
  });

  // Boot once with running host supervisor, then sanitizeProfileAndRestart must stop host before sanitizing
  await engine.boot();
  assert.equal(engine.getState(), DESKTOP_ENGINE_STATES.READY);
  assert.equal(supervisors.length, 1);

  const res = await engine.sanitizeProfileAndRestart();
  assert.equal(supervisors[0].state.stopCalls, 1, 'host must stop before sanitizeProfile runs');
  assert.equal(engine.getState(), DESKTOP_ENGINE_STATES.READY);
  assert.equal(typeof res.backupPath, 'string');
  assert.match(res.backupPath, /cordis\.patch\.yml\.bak-\d+(?:-\d+)?$/);
  assert.equal(await readFile(res.backupPath, 'utf8'), brokenPatch);
  assert.equal(existsSync(join(profileDir, 'cordis.patch.yml')), false);
  const profileEntries = await readdir(profileDir);
  assert.ok(profileEntries.some((name) => /^cordis\.patch\.yml\.bak-\d+/.test(name)));
  assert.deepEqual(seenBundlesAfterSanitize, ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app']);
  assert.deepEqual(seenInstalledDepsAfterSanitize, { 'user-pkg': '1.0.0' });

  // User canvas, workspace directory, and top-level $DSH_HOME/cordis.patch.yml remain untouched
  assert.equal(await readFile(join(dirs.dataDir, 'canvases.json'), 'utf8'), canvasContent);
  assert.equal(await readFile(join(workspaceDir, 'notes.md'), 'utf8'), workspaceNote);
  assert.equal(await readFile(join(dirs.dshHomeDir, 'cordis.patch.yml'), 'utf8'), topLevelPatch);
  await engine.stop();
});

test('argv --safe-mode and PHYTORY_SAFE_MODE=1 never degrade runtime overlay or block Confined Workspace Asset Route', async (t) => {
  const { root, env, dirs } = await createTempEngineDirs(t);
  const dshDir = await seedFakeDshDir(root);

  const wsSafe = join(root, 'workspace-safe');
  await mkdir(join(wsSafe, '.phytory', 'scenes'), { recursive: true });
  await writeFile(join(wsSafe, '.phytory', 'scenes', 'scene.json'), '{"safe":false}\n', 'utf8');

  const fetchFn = async (url) => {
    const parsed = new URL(String(url));
    if (parsed.pathname === '/auth') {
      return new Response(null, { status: 303, headers: { 'set-cookie': 'dsh_session=safe-test; HttpOnly' } });
    }
    if (parsed.pathname === '/thoughtdag/api/phytory/status' && parsed.searchParams.get('workspaceId') === 'ws-safe') {
      return Response.json({ workspacePath: wsSafe });
    }
    return new Response(null, { status: 404 });
  };

  for (const [label, opts] of [
    ['argv', { argv: ['node', 'app', '--safe-mode'], env: { ...env, PHYTORY_DSH_NODE_MODULES: dshDir } }],
    ['env', { argv: ['node', 'app'], env: { ...env, PHYTORY_SAFE_MODE: '1', PHYTORY_DSH_NODE_MODULES: dshDir } }],
  ]) {
    let overlayOpts = null;
    const engine = createDesktopEngineSession({
      dirs,
      ...opts,
      appVersion: '0.2.0',
      cryptoAdapter: makeAesCryptoAdapter(),
      generateRuntimeConfigFn: async (o) => {
        overlayOpts = o;
        return { profileDir: dirs.dshHomeDir, overlayFile: join(dirs.dshHomeDir, 'overlay.yaml') };
      },
      hostSupervisorFactory: () => makeStubSupervisor({ port: 44320 }),
      fetchFn,
    });
    await engine.boot();
    assert.equal('safeMode' in engine, false, `must not expose safeMode via ${label}`);
    assert.equal('safeMode' in engine.getAppInfo(), false, `appInfo must not expose safeMode via ${label}`);
    assert.equal('safeMode' in overlayOpts, false, `overlay opts must not include safeMode via ${label}`);
    const handleProtocol = engine.createProtocolHandler();
    const assetRes = await handleProtocol(
      new Request('phytory-app://app/workspace-assets/ws-safe/.phytory/scenes/scene.json', {
        headers: { origin: 'null' },
      }),
    );
    assert.equal(assetRes.status, 200);
    assert.deepEqual(await assetRes.json(), { safe: false });
    await engine.stop();
  }
});

test('restart drains host supervisor before starting next boot and returns 503 while restarting', async (t) => {
  const { root, env, dirs } = await createTempEngineDirs(t);
  const dshDir = await seedFakeDshDir(root);
  const timeline = [];
  let pendingStop = null;

  let bootCount = 0;
  const engine = createDesktopEngineSession({
    dirs,
    env: { ...env, PHYTORY_DSH_NODE_MODULES: dshDir },
    appVersion: '0.2.0',
    cryptoAdapter: makeAesCryptoAdapter(),
    generateRuntimeConfigFn: async () => ({ profileDir: dirs.dshHomeDir, overlayFile: join(dirs.dshHomeDir, 'overlay.yaml') }),
    hostSupervisorFactory: () => {
      const idx = ++bootCount;
      return makeStubSupervisor({
        port: 44400 + idx,
        onStart: () => timeline.push(`host-start-${idx}`),
        onStop: async () => {
          timeline.push(`host-stop-start-${idx}`);
          if (pendingStop) {
            await pendingStop.promise;
          }
          timeline.push(`host-stop-done-${idx}`);
        },
      });
    },
    authenticateHostSessionFn: async (url) => `dsh_session=cookie-${new URL(url).port}`,
  });

  await engine.boot();
  assert.equal(engine.getHostSession().cookie, 'dsh_session=cookie-44401');
  timeline.length = 0;

  // Hold host supervisor stop open during restart
  pendingStop = Promise.withResolvers();
  const handleProtocol = engine.createProtocolHandler();
  const restarting = engine.restart();

  try {
    await setImmediate();
    assert.equal(engine.getState(), DESKTOP_ENGINE_STATES.RESTARTING);
    assert.equal(engine.getHostSession(), null, 'hostSession must clear immediately during restart');
    assert.deepEqual(timeline, ['host-stop-start-1']);
    const midRestartRes = await handleProtocol(new Request('phytory-app://app/api/workbench/canvases'));
    assert.equal(midRestartRes.status, 503);
  } finally {
    pendingStop.resolve();
    await restarting;
  }

  assert.equal(engine.getState(), DESKTOP_ENGINE_STATES.READY);
  assert.deepEqual(timeline, ['host-stop-start-1', 'host-stop-done-1', 'host-start-2']);
  assert.equal(engine.getHostSession().cookie, 'dsh_session=cookie-44402');

  pendingStop = null;
  await engine.stop();
});

test('createProtocolHandler and resolveWorkspaceRootById dynamically track current authenticated hostSession across restarts', async (t) => {
  const { root, env, dirs } = await createTempEngineDirs(t);
  const dshDir = await seedFakeDshDir(root);

  // Create two distinct workspaces with whitelisted scene files for Confined Workspace Asset Route verification
  const ws1 = join(root, 'workspace-1');
  const ws2 = join(root, 'workspace-2');
  await mkdir(join(ws1, '.phytory', 'scenes'), { recursive: true });
  await mkdir(join(ws2, '.phytory', 'scenes'), { recursive: true });
  await writeFile(join(ws1, '.phytory', 'scenes', 'scene.json'), '{"workspace":"ws-1"}\n');
  await writeFile(join(ws2, '.phytory', 'scenes', 'scene.json'), '{"workspace":"ws-2"}\n');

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
    new Request('phytory-app://app/workspace-assets/ws-1/.phytory/scenes/scene.json', {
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
    new Request('phytory-app://app/workspace-assets/ws-2/.phytory/scenes/scene.json', {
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

test('inspectActiveTasks handles active, idle, and failed probes cleanly', async (t) => {
  const { root, env, dirs } = await createTempEngineDirs(t);
  const dshDir = await seedFakeDshDir(root);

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

test('boot pipeline loads persisted desktop prefs before generating runtime overlay, preserves opt-in toggles across restarts, and creates 0o700 timelineMemoryDir', async (t) => {
  const { root, env, dirs } = await createTempEngineDirs(t, 'phytory-engine-prefs-');
  const dshDir = await seedFakeDshDir(root);
  const { saveDesktopPrefs } = await import('../src/desktop-prefs.mjs');
  const { stat } = await import('node:fs/promises');

  // Persist user opt-in settings before boot
  await saveDesktopPrefs(dirs.desktopPrefsFile, {
    locale: 'en',
    experimentalDesktopCapabilitiesEnabled: true,
    cuaEnabled: true,
    voiceListeningEnabled: true,
    timelineMemoryEnabled: false,
    timelineAppWhitelist: ['Zotero'],
    timelineRetentionDays: 3,
    timelineMaxBytes: 256 * 1024 * 1024,
    voiceAsrProvider: 'sensevoice-local',
    voiceModelDirectory: join(root, 'voice-models'),
    voiceVadModelPath: join(root, 'silero_vad.onnx'),
  });

  const captured = [];
  const engine = createDesktopEngineSession({
    dirs,
    env: { ...env, PHYTORY_DSH_NODE_MODULES: dshDir },
    appVersion: '0.2.0',
    cryptoAdapter: makeAesCryptoAdapter(),
    generateRuntimeConfigFn: async (opts) => {
      captured.push(opts);
      return { profileDir: dirs.dshHomeDir, overlayFile: join(dirs.dshHomeDir, 'overlay.yaml') };
    },
    hostSupervisorFactory: () => makeStubSupervisor({ port: 44700 + captured.length }),
    authenticateHostSessionFn: async () => 'dsh_session=prefs-boot',
  });

  // 1. Normal boot reads persisted prefs and forwards effective opt-in toggles + timelineMemoryDir
  await engine.boot();
  assert.equal(captured.length, 1);
  assert.equal(captured[0].cuaEnabled, true);
  assert.equal(captured[0].voiceListeningEnabled, true);
  assert.equal(captured[0].timelineMemoryEnabled, false);
  assert.deepEqual(captured[0].timelineAppWhitelist, ['Zotero']);
  assert.equal(captured[0].timelineRetentionDays, 3);
  assert.equal(captured[0].timelineMaxBytes, 256 * 1024 * 1024);
  assert.equal(captured[0].voiceAsrProvider, 'sensevoice-local');
  assert.equal(captured[0].voiceModelDirectory, join(root, 'voice-models'));
  assert.equal(captured[0].voiceVadModelPath, join(root, 'silero_vad.onnx'));
  assert.equal(captured[0].timelineMemoryDir, dirs.timelineMemoryDir);
  assert.equal(existsSync(dirs.timelineMemoryDir), true);
  if (process.platform !== 'win32') {
    assert.equal((await stat(dirs.timelineMemoryDir)).mode & 0o777, 0o700);
  }
  assert.deepEqual(engine.getBootedCapabilities(), {
    experimentalDesktopCapabilitiesEnabled: true,
    voiceListeningEnabled: true,
    timelineMemoryEnabled: false,
    cuaEnabled: true,
    blockSystemInput: true,
  });

  // 2. Restarting preserves user toggles without silently resetting them to false
  await engine.restart();
  assert.equal(captured.length, 2);
  assert.equal(captured[1].cuaEnabled, true);
  assert.equal(captured[1].voiceListeningEnabled, true);

  await engine.stop();
});
