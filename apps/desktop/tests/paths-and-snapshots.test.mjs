import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { resolveDesktopPaths } from '../src/paths.mjs';
import {
  inspectDataCompatibility,
  SchemaDowngradeBlockedError,
} from '../src/schema-compatibility.mjs';

test('resolveDesktopPaths isolates from .dsh and .genieyumi across macOS and Windows', () => {
  const home = '/Users/example';
  const mac = resolveDesktopPaths({ platform: 'darwin', env: {}, home });
  assert.equal(mac.userCoreDir, '/Users/example/Library/Application Support/Phytory');
  assert.equal(mac.dshHomeDir, '/Users/example/Library/Application Support/Phytory/dsh-home');
  assert.equal(mac.dataDir, '/Users/example/Library/Application Support/Phytory/data');
  assert.equal(mac.timelineMemoryDir, '/Users/example/Library/Application Support/Phytory/timeline-memory');
  assert.equal(mac.timelineMemoryDir.includes('.phytory'), false);
  assert.equal(mac.packagesDir, '/Users/example/Library/Application Support/Phytory/packages');
  assert.equal(mac.cacheDir, '/Users/example/Library/Caches/Phytory');
  assert.equal(mac.logsDir, '/Users/example/Library/Logs/Phytory');
  assert.ok(!mac.userCoreDir.includes('.dsh'));
  assert.ok(!mac.userCoreDir.includes('.genieyumi'));

  const win = resolveDesktopPaths({
    platform: 'win32',
    env: { LOCALAPPDATA: 'C:\\Users\\example\\AppData\\Local', APPDATA: 'C:\\Users\\example\\AppData\\Roaming' },
    home: 'C:\\Users\\example',
  });
  assert.ok(win.userCoreDir.includes('Local'));
  assert.ok(!win.userCoreDir.includes('Roaming'));
});

test('resolveDesktopPaths supports PHYTORY_DATA_DIR and bootstrap.json redirection while rejecting symlinks', async () => {
  const root = await mkdtemp(join(tmpdir(), 'phytory-paths-'));
  try {
    const customData = join(root, 'custom-data');
    const customPackages = join(root, 'custom-packs');
    await mkdir(customData, { recursive: true });
    await mkdir(customPackages, { recursive: true });

    // 1. Env override wins cleanly
    const fromEnv = resolveDesktopPaths({
      platform: 'linux',
      env: { PHYTORY_DATA_DIR: customData },
      home: root,
    });
    assert.equal(fromEnv.userCoreDir, customData);
    assert.equal(fromEnv.redirectsSource, 'env');

    // 2. bootstrap.json in defaultRoot redirects data & packages
    const defaultRoot = resolveDesktopPaths({ platform: 'linux', env: {}, home: root }).defaultRootDir;
    await mkdir(defaultRoot, { recursive: true });
    await writeFile(
      join(defaultRoot, 'bootstrap.json'),
      JSON.stringify({ dataDir: customData, packagesDir: customPackages }),
    );
    const fromBoot = resolveDesktopPaths({ platform: 'linux', env: {}, home: root });
    assert.equal(fromBoot.userCoreDir, customData);
    assert.equal(fromBoot.packagesDir, customPackages);
    assert.equal(fromBoot.redirectsSource, 'bootstrap');

    // 3. Relative path rejected
    assert.throws(
      () => resolveDesktopPaths({ platform: 'linux', env: { PHYTORY_DATA_DIR: 'relative/path' }, home: root }),
      /absolute path/,
    );

    // 4. Symlink target rejected
    const linkPath = join(root, 'sym-data');
    await symlink(customData, linkPath);
    assert.throws(
      () => resolveDesktopPaths({ platform: 'linux', env: { PHYTORY_DATA_DIR: linkPath }, home: root }),
      /symbolic link/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('inspectDataCompatibility enforces forward-only schemaVersion guard for JSON and SQLite without mutating disk', async () => {
  const root = await mkdtemp(join(tmpdir(), 'phytory-schema-guard-'));
  try {
    const dirs = resolveDesktopPaths({ platform: 'linux', env: { PHYTORY_DATA_DIR: root }, home: root });
    await mkdir(dirs.dataDir, { recursive: true });
    await mkdir(dirs.dshHomeDir, { recursive: true });

    // Current schemaVersion passes cleanly
    await writeFile(join(dirs.dataDir, 'canvases.json'), JSON.stringify({ schemaVersion: 1, title: 'v010' }));
    await writeFile(join(dirs.dshHomeDir, 'settings.json'), JSON.stringify({ theme: 'light' }));
    const ok = await inspectDataCompatibility({ dirs });
    assert.equal(ok.ok, true);

    // Higher JSON schemaVersion blocks downgrade without mutating disk
    await writeFile(join(dirs.dataDir, 'canvases.json'), JSON.stringify({ schemaVersion: 99, title: 'future' }));
    await assert.rejects(
      () => inspectDataCompatibility({ dirs }),
      (err) => err instanceof SchemaDowngradeBlockedError && err.foundVersion === 99,
    );

    // Restore valid JSON and verify SQLite higher PRAGMA user_version also blocks downgrade
    await writeFile(join(dirs.dataDir, 'canvases.json'), JSON.stringify({ schemaVersion: 1, title: 'v010' }));
    const futureDbPath = join(dirs.dataDir, 'future-ledger.sqlite');
    const db = new DatabaseSync(futureDbPath);
    db.exec('PRAGMA user_version = 42');
    db.close();
    await assert.rejects(
      () => inspectDataCompatibility({ dirs }),
      (err) => err instanceof SchemaDowngradeBlockedError && err.foundVersion === 42,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
