import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { resolveDesktopPaths } from '../src/paths.mjs';
import { createUpdaterController } from '../src/updater/controller.mjs';
import { computeBackoffDelayMs } from '../src/updater/coordinator.mjs';
import { ERROR_CODES } from '../src/updater/state-machine.mjs';

function sha512Base64(buf) {
  return createHash('sha512').update(buf).digest('base64');
}

function makeYaml({ version, payloadUrl, sha512, size }) {
  return [
    `version: ${version}`,
    'files:',
    `  - url: ${payloadUrl}`,
    `    sha512: ${sha512}`,
    `    size: ${size}`,
    `path: ${payloadUrl}`,
    `sha512: ${sha512}`,
    '',
  ].join('\n');
}

function startServer(handler) {
  return new Promise((resolveServer) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolveServer({ server, port: addr.port, origin: `http://127.0.0.1:${addr.port}` });
    });
  });
}

function closeServer(server) {
  return new Promise((resolveClose) => server.close(() => resolveClose()));
}

class FakeHostSupervisor extends EventEmitter {
  constructor() {
    super();
    this.isRunning = true;
    this.locked = false;
    this.tasks = [];
    this.calls = [];
  }

  submitTask({ id, kind = 'research_turn', label }) {
    if (this.locked) {
      return { accepted: false, reason: 'locked' };
    }
    const task = { id, kind, label, status: 'running' };
    this.tasks.push(task);
    this.emit('task-event', {
      type: 'update-task-event',
      taskId: id,
      kind,
      label,
      event: 'started',
    });
    return { accepted: true, task };
  }

  emitTaskEvent(taskId, event) {
    const t = this.tasks.find((item) => item.id === taskId);
    if (!t) return;
    if (event === 'awaiting_approval') t.status = 'awaiting_approval';
    else if (event === 'resumed') t.status = 'running';
    else if (event === 'completed' || event === 'failed' || event === 'aborted') {
      this.tasks = this.tasks.filter((item) => item.id !== taskId);
    }
    this.emit('task-event', {
      type: 'update-task-event',
      taskId,
      kind: t.kind,
      label: t.label,
      event,
    });
  }

  async updateTasks(action) {
    this.calls.push(action);
    if (action === 'lock') this.locked = true;
    else if (action === 'unlock') this.locked = false;
    return {
      type: 'update-tasks',
      requestId: this.calls.length,
      action,
      locked: this.locked,
      active: this.tasks.length > 0,
      tasks: this.tasks.map((t) => ({ ...t })),
    };
  }
}

test('computeBackoffDelayMs computes 4h base, exponential backoff capped at 24h, and bounded jitter', () => {
  const base = 4 * 60 * 60 * 1000;
  const max = 24 * 60 * 60 * 1000;
  assert.equal(computeBackoffDelayMs(0, { baseIntervalMs: base, maxBackoffMs: max, jitterRatio: 0, random: () => 0.5 }), base);
  assert.equal(computeBackoffDelayMs(1, { baseIntervalMs: base, maxBackoffMs: max, jitterRatio: 0, random: () => 0.5 }), base * 2);
  assert.equal(computeBackoffDelayMs(2, { baseIntervalMs: base, maxBackoffMs: max, jitterRatio: 0, random: () => 0.5 }), base * 4);
  assert.equal(computeBackoffDelayMs(5, { baseIntervalMs: base, maxBackoffMs: max, jitterRatio: 0, random: () => 0.5 }), max);

  const jittered = computeBackoffDelayMs(0, { baseIntervalMs: base, maxBackoffMs: max, jitterRatio: 0.1, random: () => 1 });
  assert.ok(jittered > base && jittered <= base * 1.1);
});

test('controller Safe Window handles lock, approval passthrough, task failure unlock, flush failure unlock, and completion handoff', async () => {
  const root = await mkdtemp(join(tmpdir(), 'phytory-d7-ctrl-'));
  const payload = Buffer.from('PHYTORY-CTRL-v0.2.0');
  const sha = sha512Base64(payload);
  let feedMode = '503';

  const srv = await startServer((req, res) => {
    if (req.url.endsWith('.yml')) {
      if (feedMode === '503') {
        res.writeHead(503);
        res.end('down');
        return;
      }
      const pUrl = `${srv.origin}/releases/v0.2.0/Phytory-0.2.0-win-x64-setup.exe`;
      res.writeHead(200, { 'content-type': 'text/yaml' });
      res.end(makeYaml({ version: '0.2.0', payloadUrl: pUrl, sha512: sha, size: payload.length }));
      return;
    }
    res.writeHead(200);
    res.end(payload);
  });

  const openedUrls = [];
  const handoffs = [];
  const dirs = resolveDesktopPaths({ platform: 'linux', env: { PHYTORY_DATA_DIR: root }, home: root });
  const controller = createUpdaterController({
    platform: 'win32',
    signingMode: 'win-unsigned',
    sources: [{ id: 'github-official', tier: 'official', feedBaseUrl: `${srv.origin}/feeds/` }],
    policyUrl: `${srv.origin}/feeds/policy.json`,
    allowedPageOrigins: ['https://github.com', 'https://goooice.github.io'],
    allowLoopbackTest: true,
    preferDifferential: false,
    requestTimeoutMs: 500,
    pollSchedule: { initialDelayMs: 60_000, baseIntervalMs: 4 * 60 * 60 * 1000 },
    openExternal: async (url) => {
      openedUrls.push(url);
      return true;
    },
    onInstallHandoff: async (payloadInfo) => {
      handoffs.push(payloadInfo);
    },
  });

  try {
    await controller.evaluateBoot({ dirs, appVersion: '0.1.0', safeMode: false });
    const host = new FakeHostSupervisor();
    controller.attachHostSupervisor(host);
    await controller.onHostReady();

    // Auto-check error stays silent (idle); manual check surfaces error
    const silentErr = await controller.check({ manual: false });
    assert.equal(silentErr.phase, 'idle');
    const manualErr = await controller.check({ manual: true });
    assert.equal(manualErr.phase, 'error');

    // Healthy check -> available -> download -> ready
    feedMode = 'healthy';
    const avail = await controller.check({ manual: true });
    assert.equal(avail.phase, 'available');
    const ready = await controller.download();
    assert.equal(ready.phase, 'ready');
    assert.ok(ready.downloadedPath);

    // openWhitelistedUrl blocks evil URL, allows github.com
    assert.equal(await controller.openWhitelistedUrl('https://evil.example/bad.exe'), false);
    assert.equal(await controller.openWhitelistedUrl('https://github.com/goooice/phytory/releases'), true);
    assert.deepEqual(openedUrls, ['https://github.com/goooice/phytory/releases']);

    // Submit 2 active tasks and enter Safe Window
    host.submitTask({ id: 't1', kind: 'research_turn', label: '调查任务' });
    host.submitTask({ id: 't2', kind: 'python_tool', label: '统计脚本' });

    const queued = await controller.requestInstall({ strategy: 'wait_safe_window' });
    assert.equal(queued.phase, 'queued_safe_window');
    assert.equal(controller.isInSafeWindow(), true);
    assert.equal(host.locked, true);
    assert.equal(host.submitTask({ id: 't3', label: '新任务' }).accepted, false);

    // In-flight awaiting_approval + resumed allowed inside lock
    host.emitTaskEvent('t1', 'awaiting_approval');
    assert.equal(controller.getState().bannerNotice.kind, 'approval_needed');
    host.emitTaskEvent('t1', 'resumed');
    assert.equal(controller.getState().activeTasks.find((t) => t.id === 't1').status, 'running');

    // Task t2 fails -> pauses Safe Window, unlocks host, preserves ready package
    host.emitTaskEvent('t2', 'failed');
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(controller.getState().phase, 'ready');
    assert.equal(host.locked, false);
    assert.equal(controller.isInSafeWindow(), false);

    // Re-enter Safe Window with remaining t1, fail flushDirtyDrafts -> unlocks immediately
    await controller.requestInstall(
      { strategy: 'wait_safe_window' },
      { flushDirtyDrafts: async () => ({ ok: false, error: 'disk full' }) },
    );
    assert.equal(controller.getState().phase, 'queued_safe_window');
    host.emitTaskEvent('t1', 'completed');
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(controller.getState().phase, 'ready');
    assert.equal(host.locked, false);
    assert.equal(controller.getState().lastErrorCode, ERROR_CODES.ERR_DRAFT_FLUSH_FAILED);

    // Re-enter Safe Window with t4 -> cancelSafeWindow unlocks cleanly
    host.submitTask({ id: 't4', kind: 'research_turn', label: '取消测试' });
    await controller.requestInstall(
      { strategy: 'wait_safe_window' },
      { flushDirtyDrafts: async () => ({ ok: true }) },
    );
    assert.equal(controller.isInSafeWindow(), true);
    await controller.cancelSafeWindow();
    assert.equal(controller.getState().phase, 'ready');
    assert.equal(host.locked, false);

    // Explicit quit: keep_waiting -> abort_and_quit_only (no intent!) -> abort_and_install (writes intent!)
    await controller.requestInstall(
      { strategy: 'wait_safe_window' },
      { flushDirtyDrafts: async () => ({ ok: true }) },
    );
    await controller.respondExplicitQuit('keep_waiting');
    assert.equal(controller.isInSafeWindow(), true);

    await controller.respondExplicitQuit('abort_and_quit_only');
    assert.equal(host.locked, false);
    assert.equal(existsSync(dirs.updateIntentFile), false);

    // Complete remaining host task t4, then install with 0 tasks and healthy flush -> writes update-intent.json & triggers handoff
    host.emitTaskEvent('t4', 'completed');
    const installing = await controller.requestInstall(
      { strategy: 'auto' },
      { flushDirtyDrafts: async () => ({ ok: true }) },
    );
    assert.equal(installing.phase, 'installing');
    assert.equal(handoffs.length, 1);
    const savedIntent = JSON.parse(await readFile(dirs.updateIntentFile, 'utf8'));
    assert.equal(savedIntent.status, 'pending_install');
    assert.equal(savedIntent.bootAttempts, 0);
    assert.equal(savedIntent.targetVersion, '0.2.0');
  } finally {
    controller.dispose();
    await closeServer(srv.server);
    await rm(root, { recursive: true, force: true });
  }
});

test('controller runs poll scheduler after onHostReady and triggers boot failure on bootHealthTimeoutMs', async () => {
  const root = await mkdtemp(join(tmpdir(), 'phytory-d7-timers-'));
  let checkHits = 0;
  const srv = await startServer((_req, res) => {
    checkHits += 1;
    res.writeHead(404);
    res.end();
  });
  try {
    const dirs = resolveDesktopPaths({ platform: 'linux', env: { PHYTORY_DATA_DIR: root }, home: root });
    const ctrl = createUpdaterController({
      sources: [{ id: 'github-official', tier: 'official', feedBaseUrl: `${srv.origin}/feeds/` }],
      policyUrl: `${srv.origin}/feeds/policy.json`,
      allowLoopbackTest: true,
      bootHealthTimeoutMs: 40,
      pollSchedule: { initialDelayMs: 25, baseIntervalMs: 50, jitterRatio: 0 },
    });

    // Simulate 2nd boot attempt timing out automatically via bootHealthTimeoutMs
    await ctrl.evaluateBoot({ dirs, appVersion: '0.2.0', safeMode: false });
    await ctrl.onHostReady();
    await new Promise((r) => setTimeout(r, 80));
    assert.ok(checkHits >= 1);
    ctrl.dispose();

    const bootDirs = resolveDesktopPaths({ platform: 'linux', env: { PHYTORY_DATA_DIR: join(root, 'boot') }, home: root });
    const { saveUpdateIntent } = await import('../src/updater/persistence.mjs');
    await saveUpdateIntent(bootDirs.updateIntentFile, {
      schemaVersion: 1,
      fromVersion: '0.1.0',
      targetVersion: '0.2.0',
      channel: 'stable',
      signingMode: 'win-unsigned',
      createdAt: '2026-11-28T13:30:00.000Z',
      bootAttempts: 1,
      status: 'verifying_boot',
    });
    const bootCtrl = createUpdaterController({
      sources: [{ id: 'github-official', tier: 'official', feedBaseUrl: `${srv.origin}/feeds/` }],
      allowLoopbackTest: true,
      enablePolling: false,
      bootHealthTimeoutMs: 40,
    });
    await bootCtrl.evaluateBoot({ dirs: bootDirs, appVersion: '0.2.0', safeMode: false });
    await new Promise((r) => setTimeout(r, 90));
    assert.equal(bootCtrl.getState().phase, 'recovery_window');
    assert.equal(bootCtrl.getState().lastFailedUpdateVersion, '0.2.0');
    bootCtrl.dispose();
  } finally {
    await closeServer(srv.server);
    await rm(root, { recursive: true, force: true });
  }
});
