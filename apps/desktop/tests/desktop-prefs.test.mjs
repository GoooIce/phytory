import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { DESKTOP_DATA_SCHEMA_VERSION } from '../../../packages/workbench-protocols/src/desktop-ipc-contract.mjs';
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

  // Corrupt JSON falls back cleanly without throwing
  await writeFile(dirs.desktopPrefsFile, '{bad-json');
  assert.deepEqual(await loadDesktopPrefs(dirs.desktopPrefsFile), { locale: null });
  assert.equal(await resolveColdStartLocale({ prefsFile: dirs.desktopPrefsFile, osLocale: 'zh-TW' }), 'zh');

  // Symlink prefs file is rejected safely on read
  const target = join(root, 'outside.json');
  await writeFile(target, JSON.stringify({ schemaVersion: 1, locale: 'en' }));
  const linkPath = join(root, 'sym-prefs.json');
  await symlink(target, linkPath);
  assert.deepEqual(await loadDesktopPrefs(linkPath), { locale: null });
});
