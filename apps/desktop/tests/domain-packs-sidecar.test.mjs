import assert from 'node:assert/strict';
import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createDomainPackController } from '../src/domain-packs/controller.mjs';
import { createSidecarSupervisor } from '../src/domain-packs/sidecar-supervisor.mjs';
import {
  createWindowsJobObject,
  JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
} from '../src/domain-packs/win-job-object.mjs';
import {
  buildDomainPackArchive,
  createFakeChildProcess,
  makeTestPackDirs,
} from './test-helpers.mjs';

const FAKE_PYTHON_RUNTIME = Object.freeze({
  mode: 'dev-venv',
  pythonMinor: '3.13',
  pythonVersion: '3.13.1',
  executable: '/fake/python3',
  flags: ['-s', '-B', '-E'],
});

test('win-job-object enforces JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE on win32 and degrades cleanly on darwin', async () => {
  const macJob = createWindowsJobObject({ platform: 'darwin' });
  assert.equal(macJob.supported, false);
  await macJob.assignProcess(12345);
  await macJob.close();

  const recordedCommands = [];
  const winJob = createWindowsJobObject({
    platform: 'win32',
    spawnHelperFn: (_cmd, args) => {
      recordedCommands.push(args.join(' '));
      return {
        pid: 9999,
        stdin: { writable: true, write: () => true, end: () => {} },
        stdout: { on: () => {} },
        stderr: { on: () => {} },
        once: () => {},
        kill: () => {},
      };
    },
  });
  assert.equal(winJob.supported, true);
  assert.equal(JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, 0x2000);
  await winJob.assignProcess(4242);
  assert.ok(recordedCommands.some((c) => c.includes('0x2000') || c.includes('8192')));
  await winJob.close();
});

test('sidecar supervisor skips launch when data_missing and starts on allocated port once dataset is bound', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'd6-sidecar-unit-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dirs = makeTestPackDirs(root);

  const packPath = join(root, 'smoke.phytorypack');
  await writeFile(
    packPath,
    buildDomainPackArchive(
      {
        packId: 'smoke-fixture-pack',
        name: 'Smoke Fixture Pack',
        version: '1.0.0',
        compatibleHostContract: '^2.0.0',
        pythonMinor: '3.13',
        dshPlugin: { entry: 'dsh/plugin.mjs', tools: ['smoke_echo'] },
        sidecar: { entry: 'sidecar/app.py', healthPath: '/health', startupTimeoutMs: 200 },
        dataRequirements: [
          { id: 'demo-data', required: true, requiredFiles: ['ready.txt'], expectedSchemaVersion: '1.0' },
          { id: 'opt-data', required: false, versionFile: 'knowledge/index.md', expectedSchemaVersion: '2.0' },
        ],
      },
      { extraFiles: { 'sidecar/app.py': 'print("fake")\n' } },
    ),
  );

  const updates = [];
  const fakeHostSupervisor = {
    async updateSidecarEndpoint(payload) {
      updates.push(payload);
      return { ok: true, ...payload };
    },
  };

  const spawned = [];
  const children = [];
  let healthCalls = 0;
  let jobClosed = 0;
  const supervisor = createSidecarSupervisor({
    healthPollIntervalMs: 5,
    shutdownTimeoutMs: 30,
    jobObject: { supported: false, assignProcess: async () => {}, close: async () => { jobClosed += 1; } },
    allocatePortFn: async (preferred) => preferred || 45123,
    spawnPythonFn: (opts) => {
      spawned.push(opts);
      const child = createFakeChildProcess({ pid: 7000 + spawned.length });
      children.push(child);
      return child;
    },
    fetchFn: async (url) => {
      healthCalls += 1;
      assert.equal(url, 'http://127.0.0.1:45123/health');
      // Return 503 on first poll, 200 on second to verify polling loop
      return new Response(JSON.stringify({ status: healthCalls > 1 ? 'ok' : 'starting' }), {
        status: healthCalls > 1 ? 200 : 503,
      });
    },
  });
  t.after(() => supervisor.stopAll());

  const ctrl = createDomainPackController({ dirs, sidecarSupervisor: supervisor });
  await ctrl.prepareForBoot({ dirs, appVersion: '0.1.0', safeMode: false });
  await ctrl.importArchive({ archivePath: packPath, confirmed: true });

  // 1. data_missing skips sidecar launch without spawning Python
  const bootMissing = await ctrl.prepareForBoot({ dirs, appVersion: '0.1.0', safeMode: false });
  assert.equal(bootMissing.packs[0].status, 'data_missing');
  const startMissing = await ctrl.startSidecars({ pythonRuntime: FAKE_PYTHON_RUNTIME, hostSupervisor: fakeHostSupervisor });
  assert.deepEqual(startMissing.started, []);
  assert.ok(startMissing.skipped.includes('smoke-fixture-pack'));
  assert.equal(spawned.length, 0);

  // 2. Bind dataset -> sidecar spawns with PHYTORY_DATASET_BINDINGS + PHYTORY_DATASET_READONLY=1, polls /health, and publishes starting -> ready
  const dsDir = join(root, 'ds');
  await mkdir(join(dsDir, 'knowledge'), { recursive: true });
  await writeFile(join(dsDir, 'ready.txt'), 'ok');
  await writeFile(join(dsDir, 'knowledge', 'index.md'), '---\nschemaVersion: "1.0"\n---\n# Demo\n');
  const bindRes = await ctrl.bindDataset({ packId: 'smoke-fixture-pack', requirementId: 'demo-data', directoryPath: dsDir });
  assert.equal(bindRes.ok, true);

  const bootReady = await ctrl.prepareForBoot({ dirs, appVersion: '0.1.0', safeMode: false });
  assert.equal(bootReady.packs[0].status, 'ready');
  const startRes = await ctrl.startSidecars({ pythonRuntime: FAKE_PYTHON_RUNTIME, hostSupervisor: fakeHostSupervisor });
  assert.deepEqual(startRes.started, ['smoke-fixture-pack']);
  assert.equal(spawned.length, 1);
  assert.equal(spawned[0].extraEnv.PHYTORY_PACK_ID, 'smoke-fixture-pack');
  assert.equal(spawned[0].extraEnv.PHYTORY_DATASET_READONLY, '1');
  const realDsDir = await realpath(dsDir);
  assert.deepEqual(JSON.parse(spawned[0].extraEnv.PHYTORY_DATASET_BINDINGS), {
    'demo-data': { path: realDsDir, schemaVersion: '1.0', required: true },
  });
  // Bootstrap wrapper injects versionDir into sys.path cleanly under -I -B
  assert.equal(spawned[0].args[0], '-c');
  assert.match(spawned[0].args[1], /sys\.path\.insert/);
  assert.equal(healthCalls, 2);

  assert.deepEqual(updates, [
    { packId: 'smoke-fixture-pack', baseUrl: null, status: 'starting' },
    { packId: 'smoke-fixture-pack', baseUrl: 'http://127.0.0.1:45123', status: 'ready' },
  ]);
  assert.equal(supervisor.getStatus('smoke-fixture-pack'), 'ready');
  assert.equal(supervisor.getEndpoint('smoke-fixture-pack')?.pid, 7001);

  const closedBeforeStop = jobClosed;
  await ctrl.stopAllSidecars();
  assert.equal(children[0].stdin.ended, true);
  assert.deepEqual(children[0].signals, ['SIGTERM']);
  assert.equal(jobClosed, closedBeforeStop + 1);
  assert.deepEqual(updates[2], { packId: 'smoke-fixture-pack', baseUrl: null, status: 'stopped' });
});

test('sidecar restarts with exponential backoff, prefers previous port, and trips 3-crash circuit breaker in-memory', async (t) => {
  const updates = [];
  const statusEvents = [];
  const circuitEvents = [];
  const portRequests = [];
  const spawnTimes = [];

  const supervisor = createSidecarSupervisor({
    maxRestarts: 3,
    windowMs: 60_000,
    baseBackoffMs: 10,
    healthPollIntervalMs: 5,
    shutdownTimeoutMs: 25,
    jobObject: { supported: false, assignProcess: async () => {}, close: async () => {} },
    allocatePortFn: async (preferred) => {
      portRequests.push(preferred);
      return preferred || 46001;
    },
    spawnPythonFn: () => {
      spawnTimes.push(Date.now());
      const child = createFakeChildProcess({ pid: 8000 + spawnTimes.length });
      // Crash immediately on spawn before /health succeeds
      queueMicrotask(() => child.emitExit(1, null));
      return child;
    },
    fetchFn: async () => {
      throw new Error('connection refused');
    },
  });
  t.after(() => supervisor.stopAll());

  supervisor.on('status-changed', (ev) => statusEvents.push(ev));
  supervisor.on('circuit-open', (ev) => circuitEvents.push(ev));

  const fakeHostSupervisor = {
    async updateSidecarEndpoint(payload) {
      updates.push(payload);
      return { ok: true };
    },
  };

  const startRes = await supervisor.startAll({
    specs: [
      {
        packId: 'crash-pack',
        versionDir: '/fake/crash-pack',
        sidecar: { entry: 'sidecar/crash.py', healthPath: '/health', startupTimeoutMs: 80 },
      },
    ],
    pythonRuntime: FAKE_PYTHON_RUNTIME,
    hostSupervisor: fakeHostSupervisor,
  });

  assert.deepEqual(startRes.started, []);
  assert.deepEqual(startRes.failed, ['crash-pack']);

  const deadline = Date.now() + 1000;
  while (Date.now() < deadline && supervisor.getStatus('crash-pack') !== 'degraded') {
    await new Promise((r) => setTimeout(r, 10));
  }

  assert.equal(supervisor.getStatus('crash-pack'), 'degraded');
  // Initial launch + 3 restarts = 4 total attempts; retries prefer previous port 46001
  assert.equal(spawnTimes.length, 4);
  assert.deepEqual(portRequests, [0, 46001, 46001, 46001]);
  // Exponential backoff delays: 10ms, 20ms, 40ms -> 3rd retry gap >= 2nd retry gap
  assert.ok(spawnTimes[3] - spawnTimes[2] >= 25, 'expected exponential backoff before 3rd restart');
  assert.deepEqual(circuitEvents, [{ packId: 'crash-pack', restartsInWindow: 3 }]);
  // Must emit starting, restarting (with baseUrl: null), and final degraded (with baseUrl: null)
  assert.deepEqual(updates[0], { packId: 'crash-pack', baseUrl: null, status: 'starting' });
  assert.equal(updates.filter((u) => u.status === 'restarting' && u.baseUrl === null).length, 3);
  assert.deepEqual(updates[updates.length - 1], { packId: 'crash-pack', baseUrl: null, status: 'degraded' });
  assert.ok(statusEvents.some((ev) => ev.packId === 'crash-pack' && ev.status === 'degraded'));
  assert.ok(!statusEvents.some((ev) => ev.status === 'circuit_open'));
});

test('sidecar health check timeout kills unresponsive process and mid-run crash recovers with port reuse', async (t) => {
  // 1. Health check timeout escalates SIGTERM -> SIGKILL when child ignores SIGTERM
  const stubbornChild = createFakeChildProcess({
    pid: 9001,
    onKill(sig, c) {
      if (sig === 'SIGKILL') queueMicrotask(() => c.emitExit(null, 'SIGKILL'));
    },
  });
  const timeoutSup = createSidecarSupervisor({
    maxRestarts: 0,
    healthPollIntervalMs: 5,
    shutdownTimeoutMs: 25,
    jobObject: { supported: false, assignProcess: async () => {}, close: async () => {} },
    allocatePortFn: async () => 47001,
    spawnPythonFn: () => stubbornChild,
    fetchFn: async () => new Response('not ready', { status: 503 }),
  });
  t.after(() => timeoutSup.stopAll());

  const timeoutRes = await timeoutSup.startAll({
    specs: [
      {
        packId: 'slow-pack',
        versionDir: '/fake/slow-pack',
        sidecar: { module: 'slow.app:app', healthPath: '/health', startupTimeoutMs: 25 },
      },
    ],
    pythonRuntime: FAKE_PYTHON_RUNTIME,
  });
  assert.deepEqual(timeoutRes.failed, ['slow-pack']);
  assert.match(timeoutSup.getEndpoint('slow-pack').lastError, /health check timed out/i);
  assert.deepEqual(stubbornChild.signals, ['SIGTERM', 'SIGKILL']);

  // 2. Mid-run crash recovers automatically on same port
  const spawnedChildren = [];
  const ports = [];
  const updates = [];
  const spawnedOpts = [];
  const recoverSup = createSidecarSupervisor({
    maxRestarts: 3,
    baseBackoffMs: 10,
    healthPollIntervalMs: 5,
    shutdownTimeoutMs: 25,
    jobObject: { supported: false, assignProcess: async () => {}, close: async () => {} },
    allocatePortFn: async (preferred) => {
      ports.push(preferred);
      return preferred || 47002;
    },
    spawnPythonFn: (opts) => {
      spawnedOpts.push(opts);
      const child = createFakeChildProcess({ pid: 9100 + spawnedChildren.length });
      spawnedChildren.push(child);
      return child;
    },
    fetchFn: async () => new Response('{"status":"ok"}', { status: 200 }),
  });
  t.after(() => recoverSup.stopAll());

  const fakeHost = {
    async updateSidecarEndpoint(payload) {
      updates.push(payload);
      return { ok: true };
    },
  };

  const started = await recoverSup.startAll({
    specs: [
      {
        packId: 'recover-pack',
        versionDir: '/fake/recover-pack',
        sidecar: { module: 'recover.app:app', healthPath: '/health', startupTimeoutMs: 100 },
      },
    ],
    pythonRuntime: FAKE_PYTHON_RUNTIME,
    hostSupervisor: fakeHost,
  });
  assert.deepEqual(started.started, ['recover-pack']);
  assert.equal(spawnedChildren.length, 1);
  // Empty bindings defaults to '{}' and module mode uses sys.path bootstrap wrapper
  assert.equal(spawnedOpts[0].extraEnv.PHYTORY_DATASET_BINDINGS, '{}');
  assert.equal(spawnedOpts[0].extraEnv.PHYTORY_DATASET_READONLY, '1');
  assert.equal(spawnedOpts[0].args[0], '-c');
  assert.match(spawnedOpts[0].args[1], /run_module\(['"]uvicorn['"]/);

  // Crash the healthy process mid-run -> immediately notifies restarting with baseUrl: null before recovery
  spawnedChildren[0].emitExit(1, null);
  const deadline = Date.now() + 1000;
  while (Date.now() < deadline && spawnedChildren.length < 2) {
    await new Promise((r) => setTimeout(r, 10));
  }
  while (Date.now() < deadline && recoverSup.getStatus('recover-pack') !== 'ready') {
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.equal(spawnedChildren.length, 2);
  assert.equal(recoverSup.getStatus('recover-pack'), 'ready');
  assert.deepEqual(ports, [0, 47002]);
  assert.deepEqual(updates, [
    { packId: 'recover-pack', baseUrl: null, status: 'starting' },
    { packId: 'recover-pack', baseUrl: 'http://127.0.0.1:47002', status: 'ready' },
    { packId: 'recover-pack', baseUrl: null, status: 'restarting' },
    { packId: 'recover-pack', baseUrl: 'http://127.0.0.1:47002', status: 'ready' },
  ]);
});
