import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { CredentialVault } from '../src/credential-vault.mjs';
import {
  DesktopHostSupervisor,
  HostFatalError,
  locateDshNodeModules,
} from '../src/host-supervisor.mjs';
import { createFakeChildProcess, makeAesCryptoAdapter } from './test-helpers.mjs';

function makeSupervisorConfig(overrides = {}) {
  return {
    electronBin: '/fake/electron',
    hostEntryPath: '/fake/host-entry.mjs',
    dshNodeModulesDir: '/fake/dsh/node_modules',
    profileDir: '/fake/profile',
    overlayFile: '/fake/overlay.json',
    dshHomeDir: '/fake/dsh-home',
    dataDir: '/fake/data',
    readyTimeoutMs: 500,
    existsSyncFn: () => true,
    ...overrides,
  };
}

function makeReadyMessage(overrides = {}) {
  return {
    type: 'ready',
    url: 'http://127.0.0.1:41234/auth?token=abc',
    baseUrl: 'http://127.0.0.1:41234',
    port: 41234,
    hmrLoaded: false,
    loaderHasInternal: true,
    injections: ['<script></script>'],
    runtimeProbe: { ok: true },
    ...overrides,
  };
}

test('DesktopHostSupervisor.start() completes ready handshake, strips ambient API keys, forwards stdio, and is idempotent', async () => {
  const spawns = [];
  const child = createFakeChildProcess({
    onSend(msg, c) {
      if (msg.type === 'shutdown') c.emitExit(0, null);
    },
  });
  const supervisor = new DesktopHostSupervisor(makeSupervisorConfig({
    env: {
      PATH: '/usr/bin',
      KEEP_ME: 'yes',
      DEEPSEEK_API_KEY: 'sk-ds',
      OPENAI_API_KEY: 'sk-oa',
      ANTHROPIC_API_KEY: 'sk-an',
      MAGPIE_API_KEY: 'sk-mp',
      MAGPIE_GATEWAY_KEY: 'sk-mg',
    },
    spawnFn(bin, args, opts) {
      spawns.push({ bin, args, opts });
      queueMicrotask(() => {
        child.stdout.emit('data', Buffer.from('booting host\n'));
        child.stderr.emit('data', Buffer.from('warn: minor\n'));
        // Invalid IPC message must be silently ignored
        child.emitMessage({ type: 'unknown-type', foo: 'bar' });
        child.emitMessage(makeReadyMessage());
      });
      return child;
    },
  }));

  const events = { ready: [], stdout: [], stderr: [] };
  supervisor.on('ready', (info) => events.ready.push(info));
  supervisor.on('stdout', (s) => events.stdout.push(s));
  supervisor.on('stderr', (s) => events.stderr.push(s));

  const ready = await supervisor.start();
  assert.equal(ready.baseUrl, 'http://127.0.0.1:41234');
  assert.equal(ready.port, 41234);
  assert.equal(ready.hmrLoaded, false);
  assert.equal(ready.loaderHasInternal, true);
  assert.deepEqual(supervisor.readyInfo, ready);
  assert.equal(supervisor.isRunning, true);
  assert.equal(events.ready.length, 1);
  assert.deepEqual(events.stdout, ['booting host\n']);
  assert.deepEqual(events.stderr, ['warn: minor\n']);
  assert.equal(supervisor.stderrTail, 'warn: minor\n');

  // Repeat start() returns cached readyInfo without respawning
  const second = await supervisor.start();
  assert.deepEqual(second, ready);
  assert.equal(spawns.length, 1);

  const { bin, args, opts } = spawns[0];
  assert.equal(bin, '/fake/electron');
  assert.equal(args[0], '--expose-internals');
  assert.equal(args[2], '/fake/dsh/node_modules');
  assert.equal(args[3], '/fake/profile');
  assert.equal(args[4], '/fake/overlay.json');
  assert.deepEqual(opts.stdio, ['ignore', 'pipe', 'pipe', 'ipc']);
  assert.equal(opts.env.ELECTRON_RUN_AS_NODE, '1');
  assert.equal(opts.env.DSH_HOME, '/fake/dsh-home');
  assert.equal(opts.env.PHYTORY_DSH_HOME, '/fake/dsh-home');
  assert.equal(opts.env.PHYTORY_DATA_DIR, '/fake/data');
  assert.equal(opts.env.DSH_TELEMETRY_DISABLED, '1');
  assert.equal(opts.env.KEEP_ME, 'yes');
  for (const key of [
    'DEEPSEEK_API_KEY',
    'OPENAI_API_KEY',
    'ANTHROPIC_API_KEY',
    'MAGPIE_API_KEY',
    'MAGPIE_GATEWAY_KEY',
  ]) {
    assert.equal(opts.env[key], undefined, `Expected ${key} to be stripped from child env`);
  }

  // stderrTail caps at 8192 characters
  child.stderr.emit('data', Buffer.from('x'.repeat(10_000)));
  assert.equal(supervisor.stderrTail.length, 8192);

  await supervisor.stop({ timeoutMs: 30, killGraceMs: 30 });
});

test('DesktopHostSupervisor rejects missing binary, HostFatalError, early exit, spawn error, and ready timeout', async () => {
  // 1. Missing binary
  const missingSup = new DesktopHostSupervisor(makeSupervisorConfig({
    existsSyncFn: () => false,
  }));
  await assert.rejects(() => missingSup.start(), /Electron executable not found/);

  // 2. HostFatalError before ready + describeDiagnostic
  const fatalChild = createFakeChildProcess();
  const fatalSup = new DesktopHostSupervisor(makeSupervisorConfig({
    spawnFn() {
      queueMicrotask(() => {
        fatalChild.emitMessage({ type: 'fatal', message: 'boot exploded', diagnostic: 'STACK_DETAIL' });
      });
      return fatalChild;
    },
  }));
  await assert.rejects(
    () => fatalSup.start(),
    (err) => {
      assert.ok(err instanceof HostFatalError);
      assert.equal(err.message, 'boot exploded');
      assert.equal(err.diagnostic, 'STACK_DETAIL');
      assert.equal(fatalSup.describeDiagnostic(err), 'STACK_DETAIL');
      return true;
    },
  );
  assert.match(fatalSup.describeDiagnostic(new Error('plain error')), /plain error/);

  // 3. Early exit before ready includes stderrTail
  const earlyChild = createFakeChildProcess();
  const earlySup = new DesktopHostSupervisor(makeSupervisorConfig({
    spawnFn() {
      queueMicrotask(() => {
        earlyChild.stderr.emit('data', Buffer.from('module not found\n'));
        earlyChild.emitExit(1, null);
      });
      return earlyChild;
    },
  }));
  await assert.rejects(() => earlySup.start(), /exited \(code=1, signal=null\)[\s\S]*module not found/);

  // 4. Child error event before ready
  const errChild = createFakeChildProcess();
  const errSup = new DesktopHostSupervisor(makeSupervisorConfig({
    spawnFn() {
      queueMicrotask(() => errChild.emit('error', new Error('spawn ENOENT')));
      return errChild;
    },
  }));
  await assert.rejects(() => errSup.start(), /spawn ENOENT/);

  // 5. Ready timeout triggers SIGKILL and rejects with stderrTail
  const hangChild = createFakeChildProcess();
  const timeoutSup = new DesktopHostSupervisor(makeSupervisorConfig({
    readyTimeoutMs: 25,
    spawnFn() {
      queueMicrotask(() => hangChild.stderr.emit('data', Buffer.from('stuck booting')));
      return hangChild;
    },
  }));
  await assert.rejects(() => timeoutSup.start(), /did not emit ready within 25ms[\s\S]*stuck booting/);
  assert.deepEqual(hangChild.signals, ['SIGKILL']);
});

test('DesktopHostSupervisor handles correlated RPC (quitInspection with active tasks, updateSidecarEndpoint, out-of-order, timeouts, fatal crash)', async () => {
  const child = createFakeChildProcess({
    onSend(msg, c) {
      if (msg.type === 'quit-inspection') {
        setTimeout(() => {
          c.emitMessage({
            type: 'quit-inspection',
            requestId: msg.requestId,
            activeTasks: true,
            scheduledTasks: false,
            tasks: [
              { id: 'agent-1', kind: 'research_turn', label: 'Literature run', status: 'running' },
            ],
          });
        }, 15);
      } else if (msg.type === 'sidecar-endpoint-update') {
        if (msg.packId === 'hang-pack') return; // intentionally never reply
        queueMicrotask(() => {
          c.emitMessage({
            type: 'sidecar-endpoint-ack',
            requestId: msg.requestId,
            packId: msg.packId,
            baseUrl: msg.baseUrl,
            ok: true,
          });
        });
      }
    },
  });

  const supervisor = new DesktopHostSupervisor(makeSupervisorConfig({
    spawnFn() {
      queueMicrotask(() => child.emitMessage(makeReadyMessage()));
      return child;
    },
  }));
  await supervisor.start();

  // Out-of-order correlation: quitInspection replies after 15ms, sidecar ack replies on microtask
  const [quitRes, sidecarAck] = await Promise.all([
    supervisor.quitInspection(200),
    supervisor.updateSidecarEndpoint({ packId: 'smoke-pack', baseUrl: 'http://127.0.0.1:50001', status: 'ready' }, 200),
  ]);
  assert.equal(quitRes.activeTasks, true);
  assert.equal(quitRes.tasks.length, 1);
  assert.equal(quitRes.tasks[0].id, 'agent-1');
  assert.equal(sidecarAck.ok, true);
  assert.equal(sidecarAck.packId, 'smoke-pack');
  assert.equal(sidecarAck.baseUrl, 'http://127.0.0.1:50001');

  // RPC timeout cleans up pending request
  await assert.rejects(
    () => supervisor.updateSidecarEndpoint({ packId: 'hang-pack', baseUrl: null, status: 'stopped' }, 25),
    /Host IPC timeout for sidecar-endpoint-update/,
  );

  // Post-ready fatal & shutdown-complete events
  const fatalEvents = [];
  const shutdownEvents = [];
  const exitEvents = [];
  supervisor.on('fatal', (err) => fatalEvents.push(err));
  supervisor.on('shutdown-complete', () => shutdownEvents.push(true));
  supervisor.on('exit', (info) => exitEvents.push(info));

  child.emitMessage({ type: 'shutdown-complete' });
  assert.equal(shutdownEvents.length, 1);

  child.emitMessage({ type: 'fatal', message: 'runtime panic', diagnostic: 'diag-1' });
  assert.equal(fatalEvents.length, 1);
  assert.ok(fatalEvents[0] instanceof HostFatalError);
  assert.equal(fatalEvents[0].diagnostic, 'diag-1');

  // Unexpected child exit rejects in-flight RPC and emits fatal + exit
  const pendingRpc = supervisor.updateSidecarEndpoint({ packId: 'hang-pack', baseUrl: null, status: 'stopped' }, 500);
  child.emitExit(137, 'SIGKILL');
  await assert.rejects(() => pendingRpc, /exited \(code=137, signal=SIGKILL\)/);
  assert.equal(fatalEvents.length, 2);
  assert.deepEqual(exitEvents, [{ code: 137, signal: 'SIGKILL' }]);
  assert.equal(supervisor.isRunning, false);

  // RPC after exit rejects cleanly
  await assert.rejects(() => supervisor.quitInspection(50), /unavailable/);
});

test('DesktopHostSupervisor dispatches all credentials-rpc operations and error handling cleanly', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'phytory-sup-creds-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const vault = new CredentialVault({
    filePath: join(root, 'secrets.enc'),
    cryptoAdapter: makeAesCryptoAdapter(),
    envFallback: { ENV_ONLY_KEY: 'sk-from-env' },
  });

  const replies = new Map();
  const waitReply = (requestId) => new Promise((resolveReply) => {
    replies.set(requestId, resolveReply);
  });

  const child = createFakeChildProcess({
    onSend(msg) {
      if (msg.type === 'credentials-rpc-result' && replies.has(msg.requestId)) {
        const resolveReply = replies.get(msg.requestId);
        replies.delete(msg.requestId);
        resolveReply(msg);
      }
    },
  });

  const supervisor = new DesktopHostSupervisor(makeSupervisorConfig({
    credentialVault: vault,
    spawnFn() {
      queueMicrotask(() => child.emitMessage(makeReadyMessage()));
      return child;
    },
  }));
  await supervisor.start();

  let reqId = 100;
  async function rpc(op, fields = {}) {
    const requestId = ++reqId;
    const promise = waitReply(requestId);
    child.emitMessage({ type: 'credentials-rpc', requestId, op, ...fields });
    return promise;
  }

  // resolve missing -> null, resolve env -> value
  assert.deepEqual((await rpc('resolve', { ref: 'MISSING_KEY' })), {
    type: 'credentials-rpc-result', requestId: 101, ok: true, result: null,
  });
  const envResolved = await rpc('resolve', { ref: 'ENV_ONLY_KEY' });
  assert.equal(envResolved.ok, true);
  assert.deepEqual(envResolved.result, { value: 'sk-from-env', source: 'env' });

  // describe, set, resolve, unset
  const descBefore = await rpc('describe', { ref: 'DEEPSEEK_API_KEY' });
  assert.deepEqual(descBefore.result, { configured: false, writable: true });

  const setRes = await rpc('set', { ref: 'DEEPSEEK_API_KEY', value: 'sk-secret-999' });
  assert.equal(setRes.ok, true);
  assert.deepEqual(setRes.result, { configured: true, source: 'vault', writable: true });
  assert.ok(!JSON.stringify(setRes).includes('sk-secret-999'));

  const resolved = await rpc('resolve', { ref: 'DEEPSEEK_API_KEY' });
  assert.deepEqual(resolved.result, { value: 'sk-secret-999', source: 'vault' });

  const unsetRes = await rpc('unset', { ref: 'DEEPSEEK_API_KEY' });
  assert.equal(unsetRes.ok, true);
  assert.deepEqual(unsetRes.result, { configured: false, writable: true });

  // readRecord (missing -> null), writeRecord, describeRecord, listRecords, deleteRecord
  assert.equal((await rpc('readRecord', { key: 'llm-pi/default' })).result, null);
  const written = await rpc('writeRecord', {
    key: 'llm-pi/default',
    record: { kind: 'api-key', key: 'rec-secret' },
  });
  assert.equal(written.ok, true);
  assert.deepEqual(written.result, { kind: 'api-key', key: 'rec-secret' });

  const readBack = await rpc('readRecord', { key: 'llm-pi/default' });
  assert.deepEqual(readBack.result, { kind: 'api-key', key: 'rec-secret' });

  const descRec = await rpc('describeRecord', { key: 'llm-pi/default' });
  assert.deepEqual(descRec.result, { configured: true, kind: 'api-key', writable: true });

  const listed = await rpc('listRecords');
  assert.deepEqual(listed.result, [{ key: 'llm-pi/default', kind: 'api-key' }]);

  const deleted = await rpc('deleteRecord', { key: 'llm-pi/default' });
  assert.equal(deleted.ok, true);
  assert.equal(deleted.result, true);
  assert.equal((await rpc('readRecord', { key: 'llm-pi/default' })).result, null);

  // Error handling: invalid ref / invalid record
  const badRef = await rpc('set', { ref: 'bad-ref!', value: 'x' });
  assert.equal(badRef.ok, false);
  assert.match(badRef.error, /Invalid credential ref/);

  // Unavailable vault returns ok: false
  const noVaultReplies = [];
  const noVaultChild = createFakeChildProcess({
    onSend(msg) {
      if (msg.type === 'credentials-rpc-result') noVaultReplies.push(msg);
    },
  });
  const noVaultSup = new DesktopHostSupervisor(makeSupervisorConfig({
    credentialVault: null,
    spawnFn() {
      queueMicrotask(() => noVaultChild.emitMessage(makeReadyMessage()));
      return noVaultChild;
    },
  }));
  await noVaultSup.start();
  noVaultChild.emitMessage({ type: 'credentials-rpc', requestId: 9, op: 'listRecords' });
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(noVaultReplies, [
    { type: 'credentials-rpc-result', requestId: 9, ok: false, error: 'CredentialVault unavailable' },
  ]);

  child.emitExit(0, null);
  noVaultChild.emitExit(0, null);
});

test('DesktopHostSupervisor.stop() clears timers on graceful exit and escalates to SIGTERM then SIGKILL', async () => {
  // 1. Graceful shutdown clears a huge 60s timeout immediately without leaking handles
  const gracefulChild = createFakeChildProcess({
    onSend(msg, c) {
      if (msg.type === 'shutdown') {
        queueMicrotask(() => c.emitExit(0, null));
      }
    },
  });
  const gracefulSup = new DesktopHostSupervisor(makeSupervisorConfig({
    spawnFn() {
      queueMicrotask(() => gracefulChild.emitMessage(makeReadyMessage()));
      return gracefulChild;
    },
  }));
  await gracefulSup.start();
  const t0 = Date.now();
  await Promise.all([
    gracefulSup.stop({ timeoutMs: 60_000, killGraceMs: 60_000 }),
    gracefulSup.stop({ timeoutMs: 60_000, killGraceMs: 60_000 }),
  ]);
  assert.ok(Date.now() - t0 < 500, 'Graceful stop must not wait for timeoutMs');
  assert.equal(gracefulChild.sentMessages.filter((m) => m.type === 'shutdown').length, 1);
  assert.equal(gracefulSup.isRunning, false);
  assert.equal(gracefulSup.readyInfo, null);
  assert.deepEqual(gracefulChild.signals, []);
  // Calling stop() after already stopped is a no-op
  await gracefulSup.stop({ timeoutMs: 30, killGraceMs: 30 });
  assert.equal(gracefulChild.sentMessages.filter((m) => m.type === 'shutdown').length, 1);

  // 2. SIGTERM escalation when child ignores IPC shutdown
  const sigtermChild = createFakeChildProcess({
    onSend() {}, // ignore shutdown IPC
    onKill(sig, c) {
      if (sig === 'SIGTERM') queueMicrotask(() => c.emitExit(null, 'SIGTERM'));
    },
  });
  const sigtermSup = new DesktopHostSupervisor(makeSupervisorConfig({
    spawnFn() {
      queueMicrotask(() => sigtermChild.emitMessage(makeReadyMessage()));
      return sigtermChild;
    },
  }));
  await sigtermSup.start();
  await sigtermSup.stop({ timeoutMs: 30, killGraceMs: 30 });
  assert.deepEqual(sigtermChild.signals, ['SIGTERM']);

  // 3. SIGKILL escalation when child ignores both IPC shutdown and SIGTERM
  const stubbornChild = createFakeChildProcess({
    onSend() {}, // ignore shutdown IPC
    onKill(sig, c) {
      if (sig === 'SIGKILL') queueMicrotask(() => c.emitExit(null, 'SIGKILL'));
    },
  });
  const stubbornSup = new DesktopHostSupervisor(makeSupervisorConfig({
    spawnFn() {
      queueMicrotask(() => stubbornChild.emitMessage(makeReadyMessage()));
      return stubbornChild;
    },
  }));
  await stubbornSup.start();
  const startKill = Date.now();
  await stubbornSup.stop({ timeoutMs: 30, killGraceMs: 30 });
  assert.deepEqual(stubbornChild.signals, ['SIGTERM', 'SIGKILL']);
  assert.ok(Date.now() - startKill < 500);
});

test('locateDshNodeModules checks packaged resourcesPath, PHYTORY_DSH_NODE_MODULES env, and npx cache in order', () => {
  const packagedPath = '/app/resources/dsh/node_modules';
  const envPath = '/custom/dsh/node_modules';
  const npxRoot = '/home/test/.npm/_npx';
  const npxCandidate = join(npxRoot, 'abc123', 'node_modules');

  assert.equal(
    locateDshNodeModules({
      isPackaged: true,
      resourcesPath: '/app/resources',
      homeDir: '/home/test',
      env: { PHYTORY_DSH_NODE_MODULES: envPath },
      existsSyncFn: (p) => p === join(packagedPath, '@deepseek-ai', 'dsh', 'package.json'),
    }),
    packagedPath,
  );

  assert.equal(
    locateDshNodeModules({
      isPackaged: false,
      homeDir: '/home/test',
      env: { PHYTORY_DSH_NODE_MODULES: envPath },
      existsSyncFn: (p) => p === join(envPath, '@deepseek-ai', 'dsh', 'package.json'),
    }),
    envPath,
  );

  assert.equal(
    locateDshNodeModules({
      isPackaged: false,
      homeDir: '/home/test',
      env: {},
      existsSyncFn: (p) =>
        p === npxRoot || p === join(npxCandidate, '@deepseek-ai', 'dsh', 'lib', 'profile-boot.js'),
      readdirSyncFn: () => ['abc123'],
    }),
    npxCandidate,
  );

  assert.equal(
    locateDshNodeModules({
      isPackaged: false,
      homeDir: '/home/test',
      env: {},
      existsSyncFn: () => false,
    }),
    null,
  );
});

test('DesktopHostSupervisor injects PHYTORY_FORMA_BIN without mutating PATH and validates forma_tool quitInspection tasks', async () => {
  const spawns = [];
  const childWithForma = createFakeChildProcess({
    onSend(msg, c) {
      if (msg.type === 'quit-inspection') {
        queueMicrotask(() => {
          c.emitMessage({
            type: 'quit-inspection',
            requestId: msg.requestId,
            activeTasks: true,
            scheduledTasks: false,
            tasks: [
              { id: 'forma-task-1', kind: 'forma_tool', label: 'forma render', status: 'running' },
            ],
          });
        });
      } else if (msg.type === 'shutdown') {
        c.emitExit(0, null);
      }
    },
  });

  const supWithForma = new DesktopHostSupervisor(makeSupervisorConfig({
    formaBin: '/app/Contents/Resources/runtime/forma/forma',
    env: { PATH: '/usr/bin:/bin', KEEP_ME: 'ok' },
    spawnFn(bin, args, opts) {
      spawns.push({ bin, args, opts });
      queueMicrotask(() => childWithForma.emitMessage(makeReadyMessage()));
      return childWithForma;
    },
  }));
  await supWithForma.start();
  assert.equal(spawns[0].opts.env.PHYTORY_FORMA_BIN, '/app/Contents/Resources/runtime/forma/forma');
  assert.equal(spawns[0].opts.env.PATH, '/usr/bin:/bin');

  const inspectRes = await supWithForma.quitInspection(200);
  assert.equal(inspectRes.activeTasks, true);
  assert.deepEqual(inspectRes.tasks, [
    { id: 'forma-task-1', kind: 'forma_tool', label: 'forma render', status: 'running' },
  ]);
  await supWithForma.stop({ timeoutMs: 30, killGraceMs: 30 });

  // When formaBin is null/unavailable, ambient PHYTORY_FORMA_BIN is scrubbed and PATH stays untouched
  const childWithoutForma = createFakeChildProcess({
    onSend(msg, c) {
      if (msg.type === 'shutdown') c.emitExit(0, null);
    },
  });
  const supWithoutForma = new DesktopHostSupervisor(makeSupervisorConfig({
    formaBin: null,
    env: {
      PATH: '/usr/bin:/bin',
      PHYTORY_FORMA_BIN: '/forbidden/forma-mcp',
    },
    spawnFn(bin, args, opts) {
      spawns.push({ bin, args, opts });
      queueMicrotask(() => childWithoutForma.emitMessage(makeReadyMessage()));
      return childWithoutForma;
    },
  }));
  await supWithoutForma.start();
  assert.equal(Object.hasOwn(spawns[1].opts.env, 'PHYTORY_FORMA_BIN'), false);
  assert.equal(spawns[1].opts.env.PHYTORY_FORMA_BIN, undefined);
  assert.equal(spawns[1].opts.env.PATH, '/usr/bin:/bin');
  await supWithoutForma.stop({ timeoutMs: 30, killGraceMs: 30 });
});
