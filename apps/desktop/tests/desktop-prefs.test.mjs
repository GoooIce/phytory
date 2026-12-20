import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  DEFAULT_DESKTOP_CAPABILITIES_PREFS,
  DESKTOP_DATA_SCHEMA_VERSION,
} from '../../../packages/workbench-protocols/src/desktop-ipc-contract.mjs';
import {
  loadDesktopPrefs,
  resolveColdStartLocale,
  resolveOsLocale,
  saveDesktopPrefs,
} from '../src/desktop-prefs.mjs';
import { resolveDesktopPaths } from '../src/paths.mjs';

test('resolveOsLocale maps zh* tags to zh and everything else to en', () => {
  assert.equal(resolveOsLocale('zh-CN'), 'zh');
  assert.equal(resolveOsLocale('zh_TW'), 'zh');
  assert.equal(resolveOsLocale('ZH-Hans'), 'zh');
  assert.equal(resolveOsLocale('en-US'), 'en');
  assert.equal(resolveOsLocale('ja-JP'), 'en');
  assert.equal(resolveOsLocale(''), 'en');
  assert.equal(resolveOsLocale(undefined), 'en');
});

test('desktopPrefsFile persists locale atomically with restrictive permissions and falls back safely on cold start', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'phytory-prefs-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const dirs = resolveDesktopPaths({ platform: 'linux', env: { PHYTORY_DATA_DIR: root }, home: root });
  assert.equal(dirs.desktopPrefsFile, join(dirs.dataDir, 'desktop-prefs.json'));

  // Missing file -> OS locale fallback
  assert.equal(await resolveColdStartLocale({ prefsFile: dirs.desktopPrefsFile, osLocale: 'en-US' }), 'en');
  assert.equal(await resolveColdStartLocale({ prefsFile: dirs.desktopPrefsFile, osLocale: 'zh-CN' }), 'zh');

  // Atomic save persists schemaVersion + locale with 0o600 permissions
  await saveDesktopPrefs(dirs.desktopPrefsFile, { locale: 'en' });
  const raw = JSON.parse(await readFile(dirs.desktopPrefsFile, 'utf8'));
  assert.equal(raw.schemaVersion, DESKTOP_DATA_SCHEMA_VERSION);
  assert.equal(raw.locale, 'en');
  if (process.platform !== 'win32') {
    const st = await stat(dirs.desktopPrefsFile);
    assert.equal(st.mode & 0o777, 0o600);
  }

  // Persisted locale overrides OS locale on cold start
  assert.equal(await resolveColdStartLocale({ prefsFile: dirs.desktopPrefsFile, osLocale: 'zh-CN' }), 'en');

  // Corrupt JSON falls back cleanly without throwing (default-off capabilities + null locale)
  await writeFile(dirs.desktopPrefsFile, '{bad-json');
  assert.deepEqual(await loadDesktopPrefs(dirs.desktopPrefsFile), {
    locale: null,
    ...DEFAULT_DESKTOP_CAPABILITIES_PREFS,
  });
  assert.equal(await resolveColdStartLocale({ prefsFile: dirs.desktopPrefsFile, osLocale: 'zh-TW' }), 'zh');

  // Symlink prefs file is rejected safely on read
  const target = join(root, 'outside.json');
  await writeFile(target, JSON.stringify({ schemaVersion: 1, locale: 'en' }));
  const linkPath = join(root, 'sym-prefs.json');
  await symlink(target, linkPath);
  assert.deepEqual(await loadDesktopPrefs(linkPath), {
    locale: null,
    ...DEFAULT_DESKTOP_CAPABILITIES_PREFS,
  });
});

test('saveDesktopPrefs merges partial updates without clobbering locale or capability settings, enforces 0o600/0o700, rejects symlinks on write, and never persists blockSystemInput', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'phytory-prefs-merge-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dirs = resolveDesktopPaths({ platform: 'linux', env: { PHYTORY_DATA_DIR: root }, home: root });

  // 1. Default load has all three high-sensitivity capabilities OFF
  const initial = await loadDesktopPrefs(dirs.desktopPrefsFile);
  assert.equal(initial.experimentalDesktopCapabilitiesEnabled, false);
  assert.equal(initial.voiceListeningEnabled, false);
  assert.equal(initial.timelineMemoryEnabled, false);
  assert.equal(initial.cuaEnabled, false);
  assert.equal('blockSystemInput' in initial, false);

  // 2. Save capability prefs + adversarial blockSystemInput: false
  assert.equal(
    await saveDesktopPrefs(dirs.desktopPrefsFile, {
      experimentalDesktopCapabilitiesEnabled: true,
      voiceListeningEnabled: true,
      timelineMemoryEnabled: true,
      cuaEnabled: true,
      voiceSubmitMode: 'draft-only',
      voiceAsrProvider: 'sensevoice-local',
      voiceModelDirectory: '/opt/sensevoice',
      voiceVadModelPath: '/opt/silero_vad.onnx',
      timelineAppWhitelist: ['Zotero', 'Preview'],
      timelineRetentionDays: 14,
      timelineMaxBytes: 1024 * 1024 * 1024,
      screenInkShortcut: 'CommandOrControl+Shift+I',
      blockSystemInput: false,
    }),
    true,
  );

  // 3. Updating ONLY locale preserves every capability preference intact!
  assert.equal(await saveDesktopPrefs(dirs.desktopPrefsFile, { locale: 'en' }), true);
  const afterLocaleUpdate = await loadDesktopPrefs(dirs.desktopPrefsFile);
  assert.equal(afterLocaleUpdate.locale, 'en');
  assert.equal(afterLocaleUpdate.experimentalDesktopCapabilitiesEnabled, true);
  assert.equal(afterLocaleUpdate.voiceListeningEnabled, true);
  assert.equal(afterLocaleUpdate.timelineMemoryEnabled, true);
  assert.equal(afterLocaleUpdate.cuaEnabled, true);
  assert.equal(afterLocaleUpdate.voiceSubmitMode, 'draft-only');
  assert.equal(afterLocaleUpdate.voiceAsrProvider, 'sensevoice-local');
  assert.equal(afterLocaleUpdate.voiceModelDirectory, '/opt/sensevoice');
  assert.equal(afterLocaleUpdate.voiceVadModelPath, '/opt/silero_vad.onnx');
  assert.deepEqual(afterLocaleUpdate.timelineAppWhitelist, ['Zotero', 'Preview']);
  assert.equal(afterLocaleUpdate.timelineRetentionDays, 14);
  assert.equal(afterLocaleUpdate.timelineMaxBytes, 1024 * 1024 * 1024);
  assert.equal(afterLocaleUpdate.screenInkShortcut, 'CommandOrControl+Shift+I');
  assert.equal('blockSystemInput' in afterLocaleUpdate, false);

  // 4. Updating ONLY one capability switch preserves locale and the other two capabilities
  assert.equal(await saveDesktopPrefs(dirs.desktopPrefsFile, { voiceListeningEnabled: false }), true);
  const afterVoiceOff = await loadDesktopPrefs(dirs.desktopPrefsFile);
  assert.equal(afterVoiceOff.locale, 'en');
  assert.equal(afterVoiceOff.voiceListeningEnabled, false);
  assert.equal(afterVoiceOff.timelineMemoryEnabled, true);
  assert.equal(afterVoiceOff.cuaEnabled, true);

  // On-disk JSON never contains blockSystemInput and has 0o600 file / 0o700 dir permissions
  const rawDisk = JSON.parse(await readFile(dirs.desktopPrefsFile, 'utf8'));
  assert.equal('blockSystemInput' in rawDisk, false);
  if (process.platform !== 'win32') {
    assert.equal((await stat(dirs.desktopPrefsFile)).mode & 0o777, 0o600);
    assert.equal((await stat(dirs.dataDir)).mode & 0o777, 0o700);
  }

  // Attempting to write ONLY blockSystemInput: false returns false and does not write
  assert.equal(await saveDesktopPrefs(dirs.desktopPrefsFile, { blockSystemInput: false }), false);

  // Symlink target rejected fail-closed on write
  const victim = join(root, 'victim-prefs.json');
  await writeFile(victim, 'UNTOUCHED');
  const symPrefs = join(root, 'sym-write-prefs.json');
  await symlink(victim, symPrefs);
  await assert.rejects(
    () => saveDesktopPrefs(symPrefs, { locale: 'zh' }),
    { code: 'ERR_SYMLINK_REJECTED' },
  );
  assert.equal(await readFile(victim, 'utf8'), 'UNTOUCHED');
});

test('saveDesktopPrefs serializes concurrent updates per filePath without clobbering disjoint fields', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'phytory-prefs-serial-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dirs = resolveDesktopPaths({ platform: 'linux', env: { PHYTORY_DATA_DIR: root }, home: root });

  await Promise.all([
    saveDesktopPrefs(dirs.desktopPrefsFile, { locale: 'en' }),
    saveDesktopPrefs(dirs.desktopPrefsFile, { experimentalDesktopCapabilitiesEnabled: true }),
    saveDesktopPrefs(dirs.desktopPrefsFile, { voiceListeningEnabled: true }),
    saveDesktopPrefs(dirs.desktopPrefsFile, { timelineMemoryEnabled: true }),
    saveDesktopPrefs(dirs.desktopPrefsFile, { cuaEnabled: true }),
    saveDesktopPrefs(dirs.desktopPrefsFile, { voiceAsrProvider: 'sensevoice-local' }),
  ]);

  const finalPrefs = await loadDesktopPrefs(dirs.desktopPrefsFile);
  assert.equal(finalPrefs.locale, 'en');
  assert.equal(finalPrefs.experimentalDesktopCapabilitiesEnabled, true);
  assert.equal(finalPrefs.voiceListeningEnabled, true);
  assert.equal(finalPrefs.timelineMemoryEnabled, true);
  assert.equal(finalPrefs.cuaEnabled, true);
  assert.equal(finalPrefs.voiceAsrProvider, 'sensevoice-local');
});
