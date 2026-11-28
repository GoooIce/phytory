import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { resolveDesktopPaths } from '../src/paths.mjs';
import {
  appendUpdateTrace,
  clearUpdateCache,
  clearUpdateIntent,
  loadUpdateIntent,
  loadUpdatePrefs,
  saveUpdateIntent,
  saveUpdatePrefs,
} from '../src/updater/persistence.mjs';
import {
  ERROR_CODES,
  TRACE_ALLOWED_KEYS,
  applyManifestCheckResult,
  createInitialUpdaterState,
  createSanitizedTraceEntry,
  evaluateBootIntent,
  onBootFailure,
  onBootReady,
} from '../src/updater/state-machine.mjs';

test('persistence reads/writes atomic update-intent.json, update-prefs.json, cache cleanup, and sanitized update-trace.jsonl', async () => {
  const root = await mkdtemp(join(tmpdir(), 'phytory-d7-persist-'));
  try {
    const dirs = resolveDesktopPaths({ platform: 'linux', env: { PHYTORY_DATA_DIR: root }, home: root });
    const intent = {
      schemaVersion: 1,
      fromVersion: '0.1.0',
      targetVersion: '0.2.0',
      channel: 'stable',
      signingMode: 'win-unsigned',
      createdAt: '2026-11-28T13:30:00.000Z',
      bootAttempts: 0,
      status: 'pending_install',
    };
    await saveUpdateIntent(dirs.updateIntentFile, intent);
    assert.deepEqual(await loadUpdateIntent(dirs.updateIntentFile), intent);
    await clearUpdateIntent(dirs.updateIntentFile);
    assert.equal(await loadUpdateIntent(dirs.updateIntentFile), null);

    await saveUpdatePrefs(dirs.updatePrefsFile, {
      channel: 'beta',
      lastFailedUpdateVersion: '0.2.0',
    });
    const prefs = await loadUpdatePrefs(dirs.updatePrefsFile);
    assert.equal(prefs.channel, 'beta');
    assert.equal(prefs.lastFailedUpdateVersion, '0.2.0');

    // Cache cleanup removes pending-*.tmp and verified-*.bin
    await writeFile(join(root, 'pending-0.2.0-m1.tmp'), 'tmp');
    await writeFile(join(root, 'verified-0.2.0.bin'), 'bin');
    await clearUpdateCache(root);
    assert.equal(existsSync(join(root, 'pending-0.2.0-m1.tmp')), false);
    assert.equal(existsSync(join(root, 'verified-0.2.0.bin')), false);

    // Sanitized JSONL trace strips URLs, Bearer tokens, and stack traces
    const dirtyEntry = createSanitizedTraceEntry({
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
    });
    await appendUpdateTrace(dirs.updateTraceFile, [dirtyEntry]);
    const rawTrace = await readFile(dirs.updateTraceFile, 'utf8');
    const parsed = rawTrace.trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(parsed.length, 1);
    assert.deepEqual(Object.keys(parsed[0]).sort(), [...TRACE_ALLOWED_KEYS].sort());
    assert.ok(!/https?:\/\//i.test(rawTrace));
    assert.ok(!/Bearer|sk-live|secret-token/i.test(rawTrace));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('5-state boot intent distinguishes silent block, 2-crash recovery, safe_mode_verified, intentional rollback, and 3rd version', () => {
  const pendingIntent = {
    schemaVersion: 1,
    fromVersion: '0.1.0',
    targetVersion: '0.2.0',
    channel: 'stable',
    signingMode: 'win-unsigned',
    createdAt: '2026-11-28T13:30:00.000Z',
    bootAttempts: 0,
    status: 'pending_install',
  };

  // C10: pending_install + unchanged version -> silent block notice, no lastFailedUpdateVersion
  const silentBlock = evaluateBootIntent(
    createInitialUpdaterState({ currentVersion: '0.1.0', updateIntent: pendingIntent }),
  );
  assert.equal(silentBlock.updateIntent, null);
  assert.equal(silentBlock.bannerNotice.kind, 'install_not_applied');
  assert.equal(silentBlock.lastFailedUpdateVersion, null);

  // C11: attempt 1 failure keeps verifying_boot without recovery window
  let st = evaluateBootIntent(createInitialUpdaterState({ currentVersion: '0.2.0', updateIntent: pendingIntent }));
  assert.equal(st.updateIntent.status, 'verifying_boot');
  assert.equal(st.updateIntent.bootAttempts, 1);
  st = onBootFailure(st, { reason: 'timeout_30s' });
  assert.equal(st.phase, 'idle');
  assert.equal(st.lastFailedUpdateVersion, null);

  // Attempt 2 failure triggers recovery_window & immediately writes lastFailedUpdateVersion
  st = evaluateBootIntent(createInitialUpdaterState({ currentVersion: '0.2.0', updateIntent: st.updateIntent }));
  assert.equal(st.updateIntent.bootAttempts, 2);
  st = onBootFailure(st, { reason: 'host_exit_code_1' });
  assert.equal(st.phase, 'recovery_window');
  assert.equal(st.updateIntent.status, 'recovery_triggered');
  assert.equal(st.lastFailedUpdateVersion, '0.2.0');

  // Safe mode ready -> safe_mode_verified & bootAttempts=1
  let safeSt = evaluateBootIntent(
    createInitialUpdaterState({
      currentVersion: '0.2.0',
      safeMode: true,
      updateIntent: st.updateIntent,
      lastFailedUpdateVersion: st.lastFailedUpdateVersion,
    }),
  );
  assert.equal(safeSt.updateIntent.status, 'verifying_safe_mode');
  safeSt = onBootReady(safeSt);
  assert.equal(safeSt.updateIntent.status, 'safe_mode_verified');
  assert.equal(safeSt.updateIntent.bootAttempts, 1);

  // Intentional rollback to 0.1.0 -> clears intent, retains lastFailedUpdateVersion=0.2.0
  const rb = evaluateBootIntent(
    createInitialUpdaterState({
      currentVersion: '0.1.0',
      updateIntent: safeSt.updateIntent,
      lastFailedUpdateVersion: '0.2.0',
    }),
  );
  assert.equal(rb.updateIntent, null);
  assert.equal(rb.bannerNotice.kind, 'rollback_confirmed');
  assert.equal(rb.lastFailedUpdateVersion, '0.2.0');

  // Auto-poll suppresses 0.2.0; manual check annotates it; higher 0.2.1 resumes
  const auto020 = applyManifestCheckResult(rb, {
    manifest: { version: '0.2.0', sha512: 'a'.repeat(64), files: [{ url: 'a.exe' }] },
    sourceTier: 'official',
    manual: false,
  });
  assert.equal(auto020.phase, 'idle');
  assert.equal(auto020.suppressedAutoCheckVersion, '0.2.0');

  const manual020 = applyManifestCheckResult(rb, {
    manifest: { version: '0.2.0', sha512: 'a'.repeat(64), files: [{ url: 'a.exe' }] },
    sourceTier: 'official',
    manual: true,
  });
  assert.equal(manual020.phase, 'available');
  assert.equal(manual020.candidate.previouslyFailedOnDevice, true);

  const auto021 = applyManifestCheckResult(rb, {
    manifest: { version: '0.2.1', sha512: 'b'.repeat(64), files: [{ url: 'b.exe' }] },
    sourceTier: 'official',
    manual: false,
  });
  assert.equal(auto021.phase, 'available');
  assert.equal(auto021.candidate.version, '0.2.1');
  assert.equal(auto021.candidate.previouslyFailedOnDevice, false);

  // Third version cleanup
  const third = evaluateBootIntent(
    createInitialUpdaterState({ currentVersion: '0.2.5', updateIntent: pendingIntent }),
  );
  assert.equal(third.updateIntent, null);
});
