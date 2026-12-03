import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { createDomainPackController } from '../../src/domain-packs/controller.mjs';
import { createSidecarSupervisor } from '../../src/domain-packs/sidecar-supervisor.mjs';
import { resolveManagedPythonRuntime } from '../../src/python-runtime.mjs';
import { buildDomainPackArchive, makeTestPackDirs } from '../test-helpers.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const APP_ROOT = resolve(__dirname, '../..');
const REPO_ROOT = resolve(APP_ROOT, '..', '..');

const pythonRuntime = resolveManagedPythonRuntime({
  repoRoot: REPO_ROOT,
  allowDevFallback: true,
});

test('real FastAPI sidecar starts on dynamic 127.0.0.1 port, notifies hostSupervisor, and skips launch when data_missing', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'd6-sidecar-live-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dirs = makeTestPackDirs(root);

  const sidecarPy = await readFile(join(REPO_ROOT, 'fixtures', 'smoke-fixture-pack', 'sidecar', 'app.py'), 'utf8');

  const packPath = join(root, 'smoke.phytorypack');
  await writeFile(
    packPath,
    buildDomainPackArchive(
      {
        packId: 'smoke-fixture-pack',
        name: 'Smoke Fixture Pack',
        version: '1.0.0',
        compatibleHostContract: '^1.0.0',
        pythonMinor: '3.13',
        dshPlugin: { entry: 'dsh/plugin.mjs', tools: ['smoke_echo'] },
        sidecar: { entry: 'sidecar/app.py', healthPath: '/health', startupTimeoutMs: 10000 },
        dataRequirements: [{ id: 'demo-data', required: true, requiredFiles: ['ready.txt'] }],
      },
      { extraFiles: { 'sidecar/app.py': Buffer.from(sidecarPy, 'utf8') } },
    ),
  );

  const updates = [];
  const fakeHostSupervisor = {
    async updateSidecarEndpoint(payload) {
      updates.push(payload);
      return { ok: true, ...payload };
    },
  };

  const supervisor = createSidecarSupervisor();
  t.after(() => supervisor.stopAll());
  const ctrl = createDomainPackController({ dirs, sidecarSupervisor: supervisor });

  await ctrl.prepareForBoot({ dirs, appVersion: '0.1.0', safeMode: false });
  await ctrl.importArchive({ archivePath: packPath, confirmed: true });

  // 1. data_missing skips sidecar launch
  const bootMissing = await ctrl.prepareForBoot({ dirs, appVersion: '0.1.0', safeMode: false });
  assert.equal(bootMissing.packs[0].status, 'data_missing');
  const startMissing = await ctrl.startSidecars({ pythonRuntime, hostSupervisor: fakeHostSupervisor });
  assert.deepEqual(startMissing.started, []);
  assert.ok(startMissing.skipped.includes('smoke-fixture-pack'));

  // 2. Bind dataset -> real FastAPI sidecar starts and passes /health
  const dsDir = join(root, 'ds');
  await mkdir(dsDir, { recursive: true });
  await writeFile(join(dsDir, 'ready.txt'), 'ok');
  await ctrl.bindDataset({ packId: 'smoke-fixture-pack', requirementId: 'demo-data', directoryPath: dsDir });

  const bootReady = await ctrl.prepareForBoot({ dirs, appVersion: '0.1.0', safeMode: false });
  assert.equal(bootReady.packs[0].status, 'ready');
  const startRes = await ctrl.startSidecars({ pythonRuntime, hostSupervisor: fakeHostSupervisor });
  assert.deepEqual(startRes.started, ['smoke-fixture-pack']);

  const readyUpdate = updates.find((u) => u.packId === 'smoke-fixture-pack' && u.status === 'ready');
  assert.ok(readyUpdate?.baseUrl?.startsWith('http://127.0.0.1:'));

  const healthRes = await fetch(`${readyUpdate.baseUrl}/health`);
  assert.equal(healthRes.status, 200);
  const healthJson = await healthRes.json();
  assert.equal(healthJson.status, 'ok');
  assert.equal(healthJson.pack, 'smoke-fixture-pack');

  await ctrl.stopAllSidecars();
  assert.ok(updates.some((u) => u.packId === 'smoke-fixture-pack' && u.status === 'stopped' && u.baseUrl === null));
});

test('parent SIGKILL triggers sidecar stdin EOF watchdog exit in < 1000ms (zero orphans)', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'd6-sigkill-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const parentScript = join(root, 'parent.mjs');
  const pidFile = join(root, 'sidecar.pid');
  const urlFile = join(root, 'sidecar.url');
  const sidecarDir = join(REPO_ROOT, 'fixtures', 'smoke-fixture-pack');

  await writeFile(
    parentScript,
    `import { writeFileSync } from 'node:fs';
import { createSidecarSupervisor } from ${JSON.stringify(join(APP_ROOT, 'src', 'domain-packs', 'sidecar-supervisor.mjs'))};
const sup = createSidecarSupervisor();
await sup.startAll({
  specs: [{
    packId: 'smoke-fixture-pack',
    versionDir: ${JSON.stringify(sidecarDir)},
    sidecar: { entry: 'sidecar/app.py', healthPath: '/health', startupTimeoutMs: 10000 },
  }],
  pythonRuntime: ${JSON.stringify(pythonRuntime)},
});
const info = sup.getEndpoint('smoke-fixture-pack');
writeFileSync(${JSON.stringify(pidFile)}, String(info.pid));
writeFileSync(${JSON.stringify(urlFile)}, info.baseUrl);
process.stdout.write('SIDECAR_READY\\n');
setInterval(() => {}, 1000);
`,
    'utf8',
  );

  const parent = spawn(process.execPath, [parentScript], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let sidecarPid = null;
  t.after(() => {
    try { parent.kill('SIGKILL'); } catch {}
    if (sidecarPid) {
      try { process.kill(sidecarPid, 'SIGKILL'); } catch {}
    }
  });

  await new Promise((resolveReady, rejectReady) => {
    let out = '';
    let err = '';
    const timer = setTimeout(() => rejectReady(new Error(`Parent timed out: ${err}`)), 12_000);
    parent.stdout.on('data', (d) => {
      out += d.toString();
      if (out.includes('SIDECAR_READY')) {
        clearTimeout(timer);
        resolveReady();
      }
    });
    parent.stderr.on('data', (d) => { err += d.toString(); });
    parent.once('exit', (code) => {
      clearTimeout(timer);
      rejectReady(new Error(`Parent exited early (${code}): ${err}`));
    });
  });

  sidecarPid = Number(await readFile(pidFile, 'utf8'));
  assert.ok(Number.isInteger(sidecarPid) && sidecarPid > 0);

  const killAt = Date.now();
  parent.kill('SIGKILL');

  // Verify sidecar dies within 1000ms without parent graceful teardown
  let alive = true;
  while (Date.now() - killAt < 1000) {
    try {
      process.kill(sidecarPid, 0);
      await new Promise((r) => setTimeout(r, 20));
    } catch {
      alive = false;
      break;
    }
  }
  assert.equal(alive, false, `Sidecar PID ${sidecarPid} survived >1000ms after parent SIGKILL`);
});

test('built fixtures/smoke-fixture-pack.phytorypack imports, serves panel, boots live sidecar, and blocks colliding second pack', async (t) => {
  const builtPackPath = join(REPO_ROOT, 'fixtures', 'smoke-fixture-pack.phytorypack');
  assert.equal(existsSync(builtPackPath), true, 'Expected built smoke-fixture-pack.phytorypack');

  const root = await mkdtemp(join(tmpdir(), 'd6-built-smoke-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dirs = makeTestPackDirs(root);

  const updates = [];
  const fakeHostSupervisor = {
    async updateSidecarEndpoint(payload) {
      updates.push(payload);
      return { ok: true };
    },
  };

  const ctrl = createDomainPackController({ dirs });
  t.after(() => ctrl.stopAllSidecars());
  await ctrl.prepareForBoot({ dirs, appVersion: '0.1.0', safeMode: false });

  const dry = await ctrl.importArchive({ archivePath: builtPackPath, confirmed: false });
  assert.equal(dry.ok, true);
  assert.equal(dry.summary.packId, 'smoke-fixture-pack');
  assert.equal(dry.summary.fileCount, 6);

  const installed = await ctrl.importArchive({ archivePath: builtPackPath, confirmed: true });
  assert.equal(installed.ok, true);
  assert.equal(installed.pendingRestart, true);

  // Attempting to import a second pack with colliding tool/preset/slash/navSlot must be rejected
  const collidingPath = join(root, 'colliding.phytorypack');
  await writeFile(
    collidingPath,
    buildDomainPackArchive({
      packId: 'colliding-pack',
      name: 'Colliding Pack',
      version: '1.0.0',
      compatibleHostContract: '^1.0.0',
      pythonMinor: '3.13',
      dshPlugin: { entry: 'dsh/plugin.mjs', tools: ['smoke_echo'] },
    }),
  );
  const clashRes = await ctrl.importArchive({ archivePath: collidingPath, confirmed: true });
  assert.equal(clashRes.ok, false);
  assert.equal(clashRes.code, 'ERR_SYMBOL_COLLISION');

  // Boot & verify overlay + isolated panel + live FastAPI sidecar
  const boot = await ctrl.prepareForBoot({ dirs, appVersion: '0.1.0', safeMode: false });
  assert.equal(boot.packs[0].status, 'ready');
  const overlay = ctrl.getOverlayContribution();
  assert.equal(overlay.domainExtensions.length, 1);
  assert.equal(overlay.extraPatches.length, 1);

  const panel = await ctrl.resolvePanelAsset('smoke-fixture-pack', 'index.html');
  assert.ok(panel);
  assert.match(panel.body.toString('utf8'), /Smoke Fixture Pack/);

  const started = await ctrl.startSidecars({ pythonRuntime, hostSupervisor: fakeHostSupervisor });
  assert.deepEqual(started.started, ['smoke-fixture-pack']);
  const readyEv = updates.find((u) => u.packId === 'smoke-fixture-pack' && u.status === 'ready');
  assert.ok(readyEv?.baseUrl);
  const res = await fetch(`${readyEv.baseUrl}/health`);
  assert.equal(res.status, 200);
  await ctrl.stopAllSidecars();
});
