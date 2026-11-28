/**
 * D7 End-to-End Loopback Acceptance Suite (C01-C14) against production
 * `createUpdaterController`, 4 real local HTTP servers, and real disk persistence.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { resolveDesktopPaths } from '../src/paths.mjs';
import {
  ERROR_CODES,
  TRACE_ALLOWED_KEYS,
  appendUpdateTrace,
  createSanitizedTraceEntry,
  createUpdaterController,
  saveUpdateIntent,
  validateTransportUrl,
} from '../src/updater/index.mjs';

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
    `releaseDate: '2026-11-28T13:30:00.000Z'`,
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

class LoopbackHostSupervisor extends EventEmitter {
  constructor() {
    super();
    this.isRunning = true;
    this.locked = false;
    this.tasks = [];
  }

  submit(task) {
    if (this.locked) return false;
    this.tasks.push({ ...task, status: 'running' });
    this.emit('task-event', {
      type: 'update-task-event',
      taskId: task.id,
      kind: task.kind || 'research_turn',
      label: task.label,
      event: 'started',
    });
    return true;
  }

  emitEvent(taskId, event) {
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
      kind: t.kind || 'research_turn',
      label: t.label,
      event,
    });
  }

  async updateTasks(action) {
    if (action === 'lock') this.locked = true;
    else if (action === 'unlock') this.locked = false;
    return {
      type: 'update-tasks',
      requestId: 1,
      action,
      locked: this.locked,
      active: this.tasks.length > 0,
      tasks: this.tasks.map((t) => ({ ...t })),
    };
  }
}

test('D7 loopback acceptance C01-C14 passes end-to-end against real HTTP servers & disk state', async () => {
  const workRoot = await mkdtemp(join(tmpdir(), 'phytory-d7-c01-c14-'));
  const goodPayloadV020 = Buffer.from('PHYTORY-BINARY-PAYLOAD-v0.2.0-' + 'A'.repeat(4096));
  const goodSha020 = sha512Base64(goodPayloadV020);
  const tamperedPayload = Buffer.from('EVIL-TAMPERED-PAYLOAD-v0.2.0-' + 'X'.repeat(4096));
  const tamperedSha = sha512Base64(tamperedPayload);
  const goodPayloadV021 = Buffer.from('PHYTORY-BINARY-PAYLOAD-v0.2.1-' + 'B'.repeat(4096));
  const goodSha021 = sha512Base64(goodPayloadV021);
  const dummyBlockmap = Buffer.from('BLOCKMAP-V1');

  const serverState = {
    officialPagesMode: 'healthy', // healthy | 503 | prerelease-on-stable | older-0.1.9 | v0.2.1
    officialPolicyMode: '404', // 404 | timeout | malformed | min-0.2.0 | evil-link
    officialReleasesMode: 'healthy', // healthy | timeout
    mirror1Mode: 'healthy', // healthy | tampered-payload | tampered-both | 503
    mirror2Mode: 'healthy', // healthy | no-range
  };

  const officialReleases = await startServer((req, res) => {
    if (serverState.officialReleasesMode === 'timeout') {
      setTimeout(() => {
        if (!res.writableEnded) res.end();
      }, 1500);
      return;
    }
    if (req.url.endsWith('.blockmap')) {
      res.writeHead(200);
      res.end(dummyBlockmap);
      return;
    }
    const buf = req.url.includes('0.2.1') ? goodPayloadV021 : goodPayloadV020;
    if (req.headers.range) {
      res.writeHead(206, { 'content-range': `bytes 0-63/${buf.length}` });
      res.end(buf.subarray(0, 64));
      return;
    }
    res.writeHead(200);
    res.end(buf);
  });

  const officialPages = await startServer((req, res) => {
    if (req.url === '/feeds/policy.json') {
      if (serverState.officialPolicyMode === '404') {
        res.writeHead(404);
        res.end('Not Found');
        return;
      }
      if (serverState.officialPolicyMode === 'timeout') {
        setTimeout(() => {
          if (!res.writableEnded) res.end();
        }, 1500);
        return;
      }
      if (serverState.officialPolicyMode === 'malformed') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{not-valid-json');
        return;
      }
      if (serverState.officialPolicyMode === 'min-0.2.0') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            minSupportedVersion: '0.2.0',
            messageZh: '请尽快升级至 0.2.0，旧版本仍可正常读写本地画布数据。',
            downloadUrl: 'https://github.com/goooice/phytory/releases/tag/v0.2.0',
          }),
        );
        return;
      }
      if (serverState.officialPolicyMode === 'evil-link') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            minSupportedVersion: '0.2.0',
            messageZh: '升级通告（测试非白名单链接拦截）',
            downloadUrl: 'https://evil-phishing.example/phytory-setup.exe',
          }),
        );
        return;
      }
    }

    if (serverState.officialPagesMode === '503') {
      res.writeHead(503);
      res.end('Service Unavailable');
      return;
    }

    let version = '0.2.0';
    let sha = goodSha020;
    let size = goodPayloadV020.length;
    let file = 'Phytory-0.2.0-win-x64-setup.exe';
    if (serverState.officialPagesMode === 'prerelease-on-stable') {
      version = '0.2.0-beta.3';
    } else if (serverState.officialPagesMode === 'older-0.1.9') {
      version = '0.1.9';
    } else if (serverState.officialPagesMode === 'v0.2.1') {
      version = '0.2.1';
      sha = goodSha021;
      size = goodPayloadV021.length;
      file = 'Phytory-0.2.1-win-x64-setup.exe';
    }
    const payloadUrl = `${officialReleases.origin}/goooice/phytory/releases/download/v${version}/${file}`;
    res.writeHead(200, { 'content-type': 'text/yaml' });
    res.end(makeYaml({ version, payloadUrl, sha512: sha, size }));
  });

  const mirror1 = await startServer((req, res) => {
    if (serverState.mirror1Mode === '503') {
      res.writeHead(503);
      res.end('Mirror 1 down');
      return;
    }
    if (req.url.endsWith('.yml')) {
      const poisoned = serverState.mirror1Mode === 'tampered-both';
      const payloadUrl = `${officialReleases.origin}/goooice/phytory/releases/download/v0.2.0/Phytory-0.2.0-win-x64-setup.exe`;
      res.writeHead(200, { 'content-type': 'text/yaml' });
      res.end(
        makeYaml({
          version: '0.2.0',
          payloadUrl,
          sha512: poisoned ? tamperedSha : goodSha020,
          size: poisoned ? tamperedPayload.length : goodPayloadV020.length,
        }),
      );
      return;
    }
    if (req.url.endsWith('.blockmap')) {
      res.writeHead(200);
      res.end(dummyBlockmap);
      return;
    }
    res.writeHead(200);
    res.end(
      serverState.mirror1Mode === 'tampered-payload' || serverState.mirror1Mode === 'tampered-both'
        ? tamperedPayload
        : goodPayloadV020,
    );
  });

  const mirror2 = await startServer((req, res) => {
    if (req.url.endsWith('.yml')) {
      const payloadUrl = `${officialReleases.origin}/goooice/phytory/releases/download/v0.2.0/Phytory-0.2.0-win-x64-setup.exe`;
      res.writeHead(200, { 'content-type': 'text/yaml' });
      res.end(
        makeYaml({
          version: '0.2.0',
          payloadUrl,
          sha512: goodSha020,
          size: goodPayloadV020.length,
        }),
      );
      return;
    }
    if (req.url.endsWith('.blockmap')) {
      res.writeHead(serverState.mirror2Mode === 'no-range' ? 404 : 200);
      res.end(serverState.mirror2Mode === 'no-range' ? 'Not Found' : dummyBlockmap);
      return;
    }
    const buf = req.url.includes('0.2.1') ? goodPayloadV021 : goodPayloadV020;
    if (req.headers.range && serverState.mirror2Mode !== 'no-range') {
      res.writeHead(206, { 'content-range': `bytes 0-63/${buf.length}` });
      res.end(buf.subarray(0, 64));
      return;
    }
    res.writeHead(200);
    res.end(buf);
  });

  const sources = [
    { id: 'github-official', tier: 'official', feedBaseUrl: `${officialPages.origin}/feeds/win-x64/` },
    {
      id: 'https-mirror-1',
      tier: 'mirror',
      feedBaseUrl: `${mirror1.origin}/feeds/win-x64/`,
      payloadBaseUrl: `${mirror1.origin}/mirror-releases/v0.2.0/`,
    },
    {
      id: 'https-mirror-2',
      tier: 'mirror',
      feedBaseUrl: `${mirror2.origin}/feeds/win-x64/`,
      payloadBaseUrl: `${mirror2.origin}/mirror-releases/v0.2.0/`,
    },
  ];
  const allowedOrigins = ['https://github.com', 'https://goooice.github.io'];
  const traceLogDirs = resolveDesktopPaths({
    platform: 'linux',
    env: { PHYTORY_DATA_DIR: join(workRoot, 'main-profile') },
    home: workRoot,
  });

  const makeCtrl = (overrides = {}) =>
    createUpdaterController({
      platform: 'win32',
      signingMode: 'win-unsigned',
      sources,
      policyUrl: `${officialPages.origin}/feeds/policy.json`,
      allowedPageOrigins: allowedOrigins,
      allowLoopbackTest: true,
      preferDifferential: true,
      requestTimeoutMs: 250,
      enablePolling: false,
      ...overrides,
    });

  try {
    // C01: Production HTTPS enforcement
    assert.equal(validateTransportUrl('http://192.168.1.145:7898/feeds/latest.yml').ok, false);
    assert.equal(validateTransportUrl('http://updates.example.com/latest.yml').ok, false);
    assert.equal(validateTransportUrl('https://user:pass@github.com/latest.yml').ok, false);
    assert.equal(validateTransportUrl('https://goooice.github.io/phytory/feeds/win-x64/latest.yml').ok, true);

    // C02: win-unsigned official manifest + official payload timeout + mirror1 tampered rejected & cleaned + mirror2 full fallback
    serverState.officialPagesMode = 'healthy';
    serverState.officialReleasesMode = 'timeout';
    serverState.mirror1Mode = 'tampered-payload';
    serverState.mirror2Mode = 'no-range';
    const c02Ctrl = makeCtrl();
    await c02Ctrl.evaluateBoot({ dirs: traceLogDirs, appVersion: '0.1.0', safeMode: false });
    await c02Ctrl.onHostReady();
    const c02Avail = await c02Ctrl.check({ manual: true });
    assert.equal(c02Avail.phase, 'available');
    assert.equal(c02Avail.candidate.manifestSourceTier, 'official');
    const c02Ready = await c02Ctrl.download();
    assert.equal(c02Ready.phase, 'ready');
    assert.equal(c02Ready.candidate.downloadSourceTier, 'mirror');
    assert.equal(existsSync(join(traceLogDirs.cacheDir, 'pending-0.2.0-https-mirror-1.tmp')), false);
    assert.deepEqual(await readFile(c02Ready.downloadedPath), goodPayloadV020);
    c02Ctrl.dispose();

    // C03: win-unsigned forbids mirror manifest fallback when official Pages returns 503
    serverState.officialPagesMode = '503';
    serverState.mirror1Mode = 'tampered-both';
    const c03Ctrl = makeCtrl();
    await c03Ctrl.evaluateBoot({ dirs: traceLogDirs, appVersion: '0.1.0', safeMode: false });
    const c03Err = await c03Ctrl.check({ manual: true });
    assert.equal(c03Err.phase, 'error');
    assert.equal(c03Err.lastErrorCode, ERROR_CODES.ERR_UNSIGNED_MANIFEST_MIRROR_FORBIDDEN);
    c03Ctrl.dispose();

    // C04: Signed mode allows manifest fallback to mirror2
    serverState.mirror1Mode = '503';
    const c04Ctrl = makeCtrl({ platform: 'darwin', signingMode: 'mac-notarized' });
    await c04Ctrl.evaluateBoot({ dirs: traceLogDirs, appVersion: '0.1.0', safeMode: false });
    const c04Avail = await c04Ctrl.check({ manual: true });
    assert.equal(c04Avail.phase, 'available');
    assert.equal(c04Avail.candidate.manifestSourceTier, 'mirror');
    c04Ctrl.dispose();

    // C05: Channel switch beta (0.2.0-beta.2) -> stable forward-only non-downgrade + prerelease reject + 0.2.0 converge
    const c05Dirs = resolveDesktopPaths({
      platform: 'linux',
      env: { PHYTORY_DATA_DIR: join(workRoot, 'c05') },
      home: workRoot,
    });
    const c05Ctrl = makeCtrl({ defaultChannel: 'beta' });
    await c05Ctrl.evaluateBoot({ dirs: c05Dirs, appVersion: '0.2.0-beta.2', safeMode: false });
    await c05Ctrl.switchChannel('stable');
    assert.equal(c05Ctrl.getState().channel, 'stable');
    assert.equal(c05Ctrl.getState().allowDowngrade, false);

    serverState.officialPagesMode = 'older-0.1.9';
    assert.equal((await c05Ctrl.check({ manual: true })).phase, 'idle');

    serverState.officialPagesMode = 'prerelease-on-stable';
    const c05Pre = await c05Ctrl.check({ manual: true });
    assert.equal(c05Pre.phase, 'error');
    assert.equal(c05Pre.lastErrorCode, ERROR_CODES.ERR_FEED_PRERELEASE_ON_STABLE);

    serverState.officialPagesMode = 'healthy';
    const c05Conv = await c05Ctrl.check({ manual: false });
    assert.equal(c05Conv.phase, 'available');
    assert.equal(c05Conv.candidate.version, '0.2.0');
    c05Ctrl.dispose();

    // C06: Channel switch invalidates ready candidate & cache; locked during queued_safe_window
    const c06Dirs = resolveDesktopPaths({
      platform: 'linux',
      env: { PHYTORY_DATA_DIR: join(workRoot, 'c06') },
      home: workRoot,
    });
    const c06Ctrl = makeCtrl({ defaultChannel: 'beta' });
    await c06Ctrl.evaluateBoot({ dirs: c06Dirs, appVersion: '0.1.0', safeMode: false });
    serverState.officialPagesMode = 'healthy';
    serverState.officialReleasesMode = 'healthy';
    await c06Ctrl.check({ manual: true });
    const c06Ready = await c06Ctrl.download();
    const cachedFile = c06Ready.downloadedPath;
    assert.equal(existsSync(cachedFile), true);
    await c06Ctrl.switchChannel('stable');
    assert.equal(c06Ctrl.getState().phase, 'idle');
    assert.equal(c06Ctrl.getState().candidate, null);
    assert.equal(c06Ctrl.getState().downloadedPath, null);
    assert.equal(existsSync(cachedFile), false);
    c06Ctrl.dispose();

    // C07 + C08 + C09: Safe Window lock, approval passthrough, failure unlock, flush failure unlock,
    // completion intent write, and explicit quit 3-way
    const swDirs = resolveDesktopPaths({
      platform: 'linux',
      env: { PHYTORY_DATA_DIR: join(workRoot, 'sw') },
      home: workRoot,
    });
    const swHost = new LoopbackHostSupervisor();
    const handoffs = [];
    const swCtrl = makeCtrl({ onInstallHandoff: async (info) => handoffs.push(info) });
    await swCtrl.evaluateBoot({ dirs: swDirs, appVersion: '0.1.0', safeMode: false });
    swCtrl.attachHostSupervisor(swHost);
    await swCtrl.onHostReady();
    await swCtrl.check({ manual: true });
    await swCtrl.download();

    // C06 lock check during queued_safe_window
    swHost.submit({ id: 't1', kind: 'research_turn', label: '研究轮次 1' });
    swHost.submit({ id: 't2', kind: 'python_tool', label: '统计任务 2' });
    await swCtrl.requestInstall({ strategy: 'wait_safe_window' });
    assert.equal(swCtrl.isInSafeWindow(), true);
    assert.equal(swHost.locked, true);
    await swCtrl.switchChannel('beta');
    assert.equal(swCtrl.getState().channel, 'stable');
    assert.equal(swCtrl.getState().phase, 'queued_safe_window');

    // C07: new task rejected, awaiting_approval allowed, task failure unlocks & preserves ready
    assert.equal(swHost.submit({ id: 't3', label: '新任务' }), false);
    swHost.emitEvent('t1', 'awaiting_approval');
    assert.equal(swCtrl.getState().bannerNotice.kind, 'approval_needed');
    swHost.emitEvent('t1', 'resumed');
    swHost.emitEvent('t2', 'failed');
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(swCtrl.getState().phase, 'ready');
    assert.equal(swHost.locked, false);

    // C09: Explicit quit 3-way
    await swCtrl.requestInstall({ strategy: 'wait_safe_window' });
    await swCtrl.respondExplicitQuit('keep_waiting');
    assert.equal(swCtrl.isInSafeWindow(), true);
    await swCtrl.respondExplicitQuit('abort_and_quit_only');
    assert.equal(swHost.locked, false);
    assert.equal(existsSync(swDirs.updateIntentFile), false);
    swHost.emitEvent('t1', 'aborted'); // clear remaining mock host task from quit test before C08

    // C08: flushDirtyDrafts failure unlocks host; healthy flush on completion writes update-intent.json
    swHost.submit({ id: 't4', kind: 'research_turn', label: '终态验证任务' });
    await swCtrl.requestInstall(
      { strategy: 'wait_safe_window' },
      { flushDirtyDrafts: async () => ({ ok: false, error: 'disk error' }) },
    );
    swHost.emitEvent('t4', 'completed');
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(swCtrl.getState().phase, 'ready');
    assert.equal(swHost.locked, false);
    assert.equal(swCtrl.getState().lastErrorCode, ERROR_CODES.ERR_DRAFT_FLUSH_FAILED);

    await swCtrl.requestInstall(
      { strategy: 'auto' },
      { flushDirtyDrafts: async () => ({ ok: true }) },
    );
    assert.equal(swCtrl.getState().phase, 'installing');
    assert.equal(handoffs.length, 1);
    const swIntent = JSON.parse(await readFile(swDirs.updateIntentFile, 'utf8'));
    assert.equal(swIntent.status, 'pending_install');
    assert.equal(swIntent.bootAttempts, 0);
    swCtrl.dispose();

    // C10: Windows silent block (pending_install + unchanged version -> install_not_applied, NO lastFailedUpdateVersion)
    const c10Dirs = resolveDesktopPaths({
      platform: 'linux',
      env: { PHYTORY_DATA_DIR: join(workRoot, 'c10') },
      home: workRoot,
    });
    await saveUpdateIntent(c10Dirs.updateIntentFile, {
      schemaVersion: 1,
      fromVersion: '0.1.0',
      targetVersion: '0.2.0',
      channel: 'stable',
      signingMode: 'win-unsigned',
      createdAt: '2026-11-28T13:30:00.000Z',
      bootAttempts: 0,
      status: 'pending_install',
    });
    const c10Ctrl = makeCtrl();
    const c10Boot = await c10Ctrl.evaluateBoot({ dirs: c10Dirs, appVersion: '0.1.0', safeMode: false });
    assert.equal(c10Boot.bannerNotice.kind, 'install_not_applied');
    assert.equal(c10Boot.lastFailedUpdateVersion, null);
    assert.equal(existsSync(c10Dirs.updateIntentFile), false);
    c10Ctrl.dispose();

    // C11: 2 consecutive post-update boot failures -> recovery window + immediate lastFailedUpdateVersion
    // + safe_mode_verified + intentional rollback + auto-poll suppression + manual warning + 0.2.1 resume
    const c11Dirs = resolveDesktopPaths({
      platform: 'linux',
      env: { PHYTORY_DATA_DIR: join(workRoot, 'c11') },
      home: workRoot,
    });
    await saveUpdateIntent(c11Dirs.updateIntentFile, {
      schemaVersion: 1,
      fromVersion: '0.1.0',
      targetVersion: '0.2.0',
      channel: 'stable',
      signingMode: 'win-unsigned',
      createdAt: '2026-11-28T13:30:00.000Z',
      bootAttempts: 0,
      status: 'pending_install',
    });

    // Attempt 1
    let c11Ctrl = makeCtrl();
    await c11Ctrl.evaluateBoot({ dirs: c11Dirs, appVersion: '0.2.0', safeMode: false });
    assert.equal(JSON.parse(await readFile(c11Dirs.updateIntentFile, 'utf8')).bootAttempts, 1);
    await c11Ctrl.onHostBootFailure('timeout_30s');
    assert.equal(c11Ctrl.getState().phase, 'idle');
    assert.equal(c11Ctrl.getState().lastFailedUpdateVersion, null);
    c11Ctrl.dispose();

    // Attempt 2 -> recovery_window + immediate lastFailedUpdateVersion=0.2.0 on disk
    c11Ctrl = makeCtrl();
    await c11Ctrl.evaluateBoot({ dirs: c11Dirs, appVersion: '0.2.0', safeMode: false });
    assert.equal(JSON.parse(await readFile(c11Dirs.updateIntentFile, 'utf8')).bootAttempts, 2);
    await c11Ctrl.onHostBootFailure('host_exit_1');
    assert.equal(c11Ctrl.getState().phase, 'recovery_window');
    assert.equal(c11Ctrl.getState().lastFailedUpdateVersion, '0.2.0');
    assert.equal(JSON.parse(await readFile(c11Dirs.updatePrefsFile, 'utf8')).lastFailedUpdateVersion, '0.2.0');
    c11Ctrl.dispose();

    // Safe mode ready -> safe_mode_verified & bootAttempts=1
    c11Ctrl = makeCtrl();
    await c11Ctrl.evaluateBoot({ dirs: c11Dirs, appVersion: '0.2.0', safeMode: true });
    await c11Ctrl.onHostReady();
    const safeIntent = JSON.parse(await readFile(c11Dirs.updateIntentFile, 'utf8'));
    assert.equal(safeIntent.status, 'safe_mode_verified');
    assert.equal(safeIntent.bootAttempts, 1);
    c11Ctrl.dispose();

    // Rollback to 0.1.0 -> rollback_confirmed + auto-poll skip 0.2.0 + manual warning + 0.2.1 resume
    c11Ctrl = makeCtrl();
    const rbBoot = await c11Ctrl.evaluateBoot({ dirs: c11Dirs, appVersion: '0.1.0', safeMode: false });
    assert.equal(rbBoot.bannerNotice.kind, 'rollback_confirmed');
    assert.equal(rbBoot.lastFailedUpdateVersion, '0.2.0');
    assert.equal(existsSync(c11Dirs.updateIntentFile), false);

    serverState.officialPagesMode = 'healthy';
    const c11Auto = await c11Ctrl.check({ manual: false });
    assert.equal(c11Auto.phase, 'idle');
    assert.equal(c11Auto.suppressedAutoCheckVersion, '0.2.0');

    const c11Manual = await c11Ctrl.check({ manual: true });
    assert.equal(c11Manual.phase, 'available');
    assert.equal(c11Manual.candidate.previouslyFailedOnDevice, true);

    serverState.officialPagesMode = 'v0.2.1';
    const c11Higher = await c11Ctrl.check({ manual: false });
    assert.equal(c11Higher.phase, 'available');
    assert.equal(c11Higher.candidate.version, '0.2.1');
    assert.equal(c11Higher.candidate.previouslyFailedOnDevice, false);

    // C12: policy.json Fail-Open on 404 / timeout / malformed
    const c12Ctrl = makeCtrl();
    await c12Ctrl.evaluateBoot({ dirs: c11Dirs, appVersion: '0.1.0', safeMode: false });
    for (const pm of ['404', 'timeout', 'malformed']) {
      serverState.officialPolicyMode = pm;
      const st = await c12Ctrl.check({ manual: false });
      assert.equal(st.policyBanner.active, false);
      assert.equal(st.policyBanner.locksLocalData, false);
      assert.equal(st.localDataAccessible, true);
    }
    c12Ctrl.dispose();

    // C13: policy.json active banner + whitelist + failure note when minSupportedVersion === lastFailedUpdateVersion
    serverState.officialPagesMode = 'healthy';
    serverState.officialPolicyMode = 'min-0.2.0';
    const c13Ok = await c11Ctrl.check({ manual: false });
    assert.equal(c13Ok.policyBanner.active, true);
    assert.equal(c13Ok.policyBanner.locksLocalData, false);
    assert.equal(c13Ok.policyBanner.downloadUrl, 'https://github.com/goooice/phytory/releases/tag/v0.2.0');
    assert.equal(c13Ok.policyBanner.suppressedByFailureNote, true);
    assert.equal(await c11Ctrl.openWhitelistedUrl(c13Ok.policyBanner.downloadUrl), true);

    serverState.officialPolicyMode = 'evil-link';
    const c13Evil = await c11Ctrl.check({ manual: false });
    assert.equal(c13Evil.policyBanner.active, true);
    assert.equal(c13Evil.policyBanner.downloadUrl, null);
    assert.equal(c13Evil.policyBanner.urlRejected, true);
    assert.equal(await c11Ctrl.openWhitelistedUrl('https://evil-phishing.example/phytory.exe'), false);
    c11Ctrl.dispose();

    // C14: Sanitized update-trace.jsonl across all real persisted traces + dirty injection
    await appendUpdateTrace(c11Dirs.updateTraceFile, [
      createSanitizedTraceEntry({
        event: 'check_failed',
        channel: 'stable',
        currentVersion: '0.1.0',
        targetVersion: '0.2.0',
        sourceTier: 'official',
        progressPct: 42.7,
        errorCode: ERROR_CODES.ERR_FEED_TIMEOUT,
        url: 'https://secret-token@internal.example/feeds/latest.yml',
        message: 'Bearer sk-live-secret failed at http://127.0.0.1:9999',
        stack: 'Error: secret',
      }),
    ]);
    for (const tracePath of [traceLogDirs.updateTraceFile, swDirs.updateTraceFile, c11Dirs.updateTraceFile]) {
      const raw = await readFile(tracePath, 'utf8');
      const rows = raw.trim().split('\n').map((l) => JSON.parse(l));
      assert.ok(rows.length > 0);
      for (const row of rows) {
        assert.deepEqual(Object.keys(row).sort(), [...TRACE_ALLOWED_KEYS].sort());
      }
      assert.ok(!/https?:\/\//i.test(raw), `URL leaked in ${tracePath}`);
      assert.ok(!/Bearer|sk-live|secret-token/i.test(raw), `Credential leaked in ${tracePath}`);
    }
  } finally {
    await Promise.all([
      closeServer(officialPages.server),
      closeServer(officialReleases.server),
      closeServer(mirror1.server),
      closeServer(mirror2.server),
    ]);
    await rm(workRoot, { recursive: true, force: true });
  }
});
