import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import {
  ERROR_CODES,
  applyManifestCheckResult,
  createInitialUpdaterState,
  evaluateStaticPolicy,
  requestInstallUpdate,
  switchUpdateChannel,
} from '../src/updater/state-machine.mjs';
import { fetchStaticPolicy } from '../src/updater/transport.mjs';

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

test('channel switching enforces forward-only non-downgrade, rejects prerelease on stable, and resets allowDowngrade', () => {
  let st = createInitialUpdaterState({ currentVersion: '0.2.0-beta.2', channel: 'beta' });
  assert.equal(st.autoDownload, false);
  assert.equal(st.autoInstallOnAppQuit, false);
  assert.equal(st.detectUpdateChannel, false);
  assert.equal(st.allowDowngrade, false);

  st = switchUpdateChannel(st, 'stable');
  assert.equal(st.channel, 'stable');
  assert.equal(st.allowDowngrade, false);
  assert.equal(st.detectUpdateChannel, false);

  // Older stable 0.1.9 rejected (no downgrade)
  st = applyManifestCheckResult(st, {
    manifest: { version: '0.1.9', sha512: 'x'.repeat(64), files: [{ url: 'Phytory-0.1.9.exe' }] },
    sourceTier: 'official',
    manual: true,
  });
  assert.equal(st.phase, 'idle');
  assert.equal(st.candidate, null);

  // Prerelease on stable rejected
  st = applyManifestCheckResult(st, {
    manifest: { version: '0.2.0-beta.3', sha512: 'x'.repeat(64), files: [{ url: 'Phytory-0.2.0-beta.3.exe' }] },
    sourceTier: 'official',
    manual: true,
  });
  assert.equal(st.phase, 'error');
  assert.equal(st.lastErrorCode, ERROR_CODES.ERR_FEED_PRERELEASE_ON_STABLE);

  // Official stable 0.2.0 converges cleanly
  st = applyManifestCheckResult(st, {
    manifest: { version: '0.2.0', sha512: 'x'.repeat(64), files: [{ url: 'Phytory-0.2.0.exe' }] },
    sourceTier: 'official',
    manual: false,
  });
  assert.equal(st.phase, 'available');
  assert.equal(st.candidate.version, '0.2.0');
});

test('channel switch invalidates ready/available candidate back to idle and locks during active stages', () => {
  let st = createInitialUpdaterState({ currentVersion: '0.1.0', channel: 'beta' });
  st = {
    ...st,
    phase: 'ready',
    candidate: { version: '0.2.0-beta.1', sha512: 'x'.repeat(64) },
    downloadedPath: '/tmp/fake.exe',
    progressPct: 100,
  };
  st = switchUpdateChannel(st, 'stable');
  assert.equal(st.channel, 'stable');
  assert.equal(st.phase, 'idle');
  assert.equal(st.candidate, null);
  assert.equal(st.downloadedPath, null);
  assert.equal(st.progressPct, 0);

  for (const lockedPhase of ['downloading', 'verifying', 'queued_safe_window', 'installing']) {
    const locked = switchUpdateChannel({ ...st, phase: lockedPhase }, 'beta');
    assert.equal(locked.channel, 'stable');
    assert.equal(locked.phase, lockedPhase);
  }
});

test('mac-adhoc signing mode strictly refuses Squirrel.Mac install handoff', () => {
  const st = {
    ...createInitialUpdaterState({
      currentVersion: '0.1.0',
      platform: 'darwin',
      signingMode: 'mac-adhoc',
    }),
    phase: 'ready',
    candidate: { version: '0.2.0', sha512: 'x'.repeat(64) },
    downloadedPath: '/tmp/Phytory-0.2.0.zip',
  };
  const next = requestInstallUpdate(st, { strategy: 'auto' });
  assert.equal(next.phase, 'ready');
  assert.equal(next.updateIntent, null);
});

test('fetchStaticPolicy is Fail-Open on 404/timeout/malformed JSON and enforces origin whitelist & failure annotation', async () => {
  let mode = '404';
  const srv = await startServer((_req, res) => {
    if (mode === '404') {
      res.writeHead(404);
      res.end('missing');
      return;
    }
    if (mode === 'timeout') {
      setTimeout(() => {
        if (!res.writableEnded) res.end();
      }, 1500);
      return;
    }
    if (mode === 'malformed') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{invalid');
      return;
    }
    if (mode === 'min-0.2.0') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          minSupportedVersion: '0.2.0',
          messageZh: '请升级至 v0.2.0',
          downloadUrl: 'https://github.com/goooice/phytory/releases/tag/v0.2.0',
        }),
      );
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        minSupportedVersion: '0.2.0',
        messageZh: '恶意外链剥离测试',
        downloadUrl: 'https://evil-phishing.example/setup.exe',
      }),
    );
  });

  const allowedOrigins = ['https://github.com', 'https://goooice.github.io'];
  try {
    for (const m of ['404', 'timeout', 'malformed']) {
      mode = m;
      const res = await fetchStaticPolicy({
        policyUrl: `${srv.origin}/feeds/policy.json`,
        currentVersion: '0.1.0',
        allowedPageOrigins: allowedOrigins,
        timeoutMs: 250,
        allowLoopbackTest: true,
      });
      assert.equal(res.result.active, false);
      assert.equal(res.result.locksLocalData, false);
    }

    mode = 'min-0.2.0';
    const activeRes = await fetchStaticPolicy({
      policyUrl: `${srv.origin}/feeds/policy.json`,
      currentVersion: '0.1.0',
      allowedPageOrigins: allowedOrigins,
      lastFailedUpdateVersion: '0.2.0',
      timeoutMs: 250,
      allowLoopbackTest: true,
    });
    assert.equal(activeRes.result.active, true);
    assert.equal(activeRes.result.locksLocalData, false);
    assert.equal(activeRes.result.downloadUrl, 'https://github.com/goooice/phytory/releases/tag/v0.2.0');
    assert.equal(activeRes.result.urlRejected, false);
    assert.equal(activeRes.result.suppressedByFailureNote, true);

    mode = 'evil-link';
    const evilRes = await fetchStaticPolicy({
      policyUrl: `${srv.origin}/feeds/policy.json`,
      currentVersion: '0.1.0',
      allowedPageOrigins: allowedOrigins,
      timeoutMs: 250,
      allowLoopbackTest: true,
    });
    assert.equal(evilRes.result.active, true);
    assert.equal(evilRes.result.locksLocalData, false);
    assert.equal(evilRes.result.downloadUrl, null);
    assert.equal(evilRes.result.urlRejected, true);

    // Pure evaluateStaticPolicy also handles currentVersion >= minSupportedVersion
    const satisfied = evaluateStaticPolicy({
      currentVersion: '0.2.0',
      policyJson: { minSupportedVersion: '0.2.0', downloadUrl: 'https://github.com/goooice/phytory' },
      allowedPageOrigins: allowedOrigins,
    });
    assert.equal(satisfied.active, false);
    assert.equal(satisfied.locksLocalData, false);
  } finally {
    await closeServer(srv.server);
  }
});
