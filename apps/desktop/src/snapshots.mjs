/**
 * ADR 0039 forward-only schemaVersion gate, pre-migration atomic snapshots (keep 3),
 * and quarantine-and-restore recovery workflow.
 */
import { randomUUID } from 'node:crypto';
import {
  cp,
  lstat,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DESKTOP_DATA_SCHEMA_VERSION } from '../../../packages/workbench-protocols/src/desktop-ipc-contract.mjs';
import { atomicWriteJsonFile } from '../../../packages/workbench-protocols/src/hardened-local-fs.mjs';

const MAX_RETAINED_SNAPSHOTS = 3;
const SQLITE_EXTENSIONS = new Set(['.sqlite', '.sqlite3', '.db']);

export class SchemaDowngradeBlockedError extends Error {
  constructor({ file, foundVersion, expectedVersion }) {
    super(
      `Data schema version (${foundVersion}) in ${file} is newer than supported version (${expectedVersion})`,
    );
    this.name = 'SchemaDowngradeBlockedError';
    this.code = 'ERR_SCHEMA_DOWNGRADE_BLOCKED';
    this.file = file;
    this.foundVersion = foundVersion;
    this.expectedVersion = expectedVersion;
  }
}

async function pathExists(target) {
  try {
    await lstat(target);
    return true;
  } catch (error) {
    if (error?.code === 'ENOENT') return false;
    throw error;
  }
}

async function collectFiles(rootDir) {
  if (!(await pathExists(rootDir))) return { jsonFiles: [], sqliteFiles: [] };
  const jsonFiles = [];
  const sqliteFiles = [];
  const stack = [rootDir];
  while (stack.length > 0) {
    const cur = stack.pop();
    const entries = await readdir(cur, { withFileTypes: true });
    for (const entry of entries) {
      const full = join(cur, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile()) {
        if (entry.name.endsWith('.json')) jsonFiles.push(full);
        else {
          const dot = entry.name.lastIndexOf('.');
          if (dot >= 0 && SQLITE_EXTENSIONS.has(entry.name.slice(dot).toLowerCase())) {
            sqliteFiles.push(full);
          }
        }
      }
    }
  }
  return { jsonFiles: jsonFiles.sort(), sqliteFiles: sqliteFiles.sort() };
}

function readSqliteSchemaVersion(filePath) {
  let db;
  try {
    db = new DatabaseSync(filePath, { readOnly: true });
    const row = db.prepare('PRAGMA user_version').get();
    if (row && typeof row.user_version === 'number' && row.user_version > 0) {
      return row.user_version;
    }
    const meta = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='schema_version'").get();
    if (meta) {
      const v = db.prepare('SELECT MAX(version) AS v FROM schema_version').get();
      if (v && typeof v.v === 'number') return v.v;
    }
  } catch {
    return null;
  } finally {
    try { db?.close(); } catch {}
  }
  return null;
}

/**
 * Verify all structured JSON and SQLite files under data/ & dsh-home/ do not carry
 * a schemaVersion higher than the current build supports (ADR 0039 forward-only guard).
 */
export async function inspectDataCompatibility({
  dirs,
  expectedSchemaVersion = DESKTOP_DATA_SCHEMA_VERSION,
}) {
  const roots = [dirs.dataDir, dirs.dshHomeDir];
  for (const root of roots) {
    const { jsonFiles, sqliteFiles } = await collectFiles(root);
    for (const file of jsonFiles) {
      let parsed;
      try {
        parsed = JSON.parse(await readFile(file, 'utf8'));
      } catch {
        continue;
      }
      if (
        parsed &&
        typeof parsed === 'object' &&
        !Array.isArray(parsed) &&
        typeof parsed.schemaVersion === 'number' &&
        parsed.schemaVersion > expectedSchemaVersion
      ) {
        throw new SchemaDowngradeBlockedError({
          file,
          foundVersion: parsed.schemaVersion,
          expectedVersion: expectedSchemaVersion,
        });
      }
    }
    for (const dbFile of sqliteFiles) {
      const sqliteVer = readSqliteSchemaVersion(dbFile);
      if (typeof sqliteVer === 'number' && sqliteVer > expectedSchemaVersion) {
        throw new SchemaDowngradeBlockedError({
          file: dbFile,
          foundVersion: sqliteVer,
          expectedVersion: expectedSchemaVersion,
        });
      }
    }
  }
  return { ok: true, expectedSchemaVersion };
}

async function directoryHasContent(dirPath) {
  if (!(await pathExists(dirPath))) return false;
  const entries = await readdir(dirPath);
  return entries.length > 0;
}

export async function listSnapshots(dirs) {
  if (!(await pathExists(dirs.backupsDir))) return [];
  const entries = await readdir(dirs.backupsDir, { withFileTypes: true });
  const snapshots = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith('pre-migration-')) continue;
    const metaPath = join(dirs.backupsDir, entry.name, 'snapshot.json');
    if (!(await pathExists(metaPath))) continue;
    try {
      const meta = JSON.parse(await readFile(metaPath, 'utf8'));
      snapshots.push({
        id: entry.name,
        path: join(dirs.backupsDir, entry.name),
        ...meta,
      });
    } catch {
      /* ignore incomplete snapshot folder */
    }
  }
  snapshots.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  return snapshots;
}

/**
 * Create an atomic pre-migration snapshot of data/ and dsh-home/ whenever appVersion changes
 * before dsh Host opens any SQLite or state files. Retains the latest 3 snapshots.
 */
export async function maybeCreatePreMigrationSnapshot({
  dirs,
  appVersion,
  now = () => new Date(),
}) {
  let previousVersion = null;
  if (await pathExists(dirs.versionMarkerFile)) {
    try {
      const marker = JSON.parse(await readFile(dirs.versionMarkerFile, 'utf8'));
      if (typeof marker?.version === 'string' && marker.version.trim()) {
        previousVersion = marker.version.trim();
      }
    } catch {
      previousVersion = 'unknown';
    }
  }

  const hasData = (await directoryHasContent(dirs.dataDir)) || (await directoryHasContent(dirs.dshHomeDir));
  if (previousVersion === appVersion) {
    return { created: false, reason: 'version_unchanged', previousVersion, currentVersion: appVersion };
  }

  if (!hasData) {
    await atomicWriteJsonFile({
      filePath: dirs.versionMarkerFile,
      value: {
        schemaVersion: DESKTOP_DATA_SCHEMA_VERSION,
        version: appVersion,
        updatedAt: now().toISOString(),
      },
      mode: 0o600,
      dirMode: 0o700,
    });
    return { created: false, reason: 'fresh_install', previousVersion, currentVersion: appVersion };
  }

  const stamp = now().toISOString().replace(/[:.]/g, '-');
  const fromLabel = (previousVersion || 'unversioned').replace(/[^A-Za-z0-9._-]/g, '_');
  const toLabel = String(appVersion).replace(/[^A-Za-z0-9._-]/g, '_');
  const id = `pre-migration-${fromLabel}-to-${toLabel}-${stamp}`;
  const finalDir = join(dirs.backupsDir, id);
  const stagingDir = join(dirs.backupsDir, `.staging-${id}-${randomUUID()}`);

  await mkdir(stagingDir, { recursive: true, mode: 0o700 });
  try {
    if (await pathExists(dirs.dataDir)) {
      await cp(dirs.dataDir, join(stagingDir, 'data'), {
        recursive: true,
        filter: (src) => !src.includes('/cache') && !src.includes('/logs') && !src.includes('/packages'),
      });
    }
    if (await pathExists(dirs.dshHomeDir)) {
      await cp(dirs.dshHomeDir, join(stagingDir, 'dsh-home'), {
        recursive: true,
        filter: (src) => !src.endsWith('.log'),
      });
    }
    const meta = {
      schemaVersion: DESKTOP_DATA_SCHEMA_VERSION,
      id,
      fromVersion: previousVersion,
      toVersion: appVersion,
      createdAt: now().toISOString(),
    };
    await writeFile(join(stagingDir, 'snapshot.json'), `${JSON.stringify(meta, null, 2)}\n`, {
      mode: 0o600,
    });
    await rename(stagingDir, finalDir);
  } catch (error) {
    await rm(stagingDir, { recursive: true, force: true }).catch(() => {});
    throw error;
  }

  await atomicWriteJsonFile({
    filePath: dirs.versionMarkerFile,
    value: {
      schemaVersion: DESKTOP_DATA_SCHEMA_VERSION,
      version: appVersion,
      previousVersion,
      updatedAt: now().toISOString(),
    },
    mode: 0o600,
    dirMode: 0o700,
  });

  // Prune snapshots beyond MAX_RETAINED_SNAPSHOTS
  const all = await listSnapshots(dirs);
  for (const old of all.slice(MAX_RETAINED_SNAPSHOTS)) {
    await rm(old.path, { recursive: true, force: true }).catch(() => {});
  }

  return { created: true, id, path: finalDir, fromVersion: previousVersion, toVersion: appVersion };
}

/**
 * Move corrupted/incompatible data/ and dsh-home/ into quarantine/<ts>/ and restore a snapshot.
 */
export async function quarantineAndRestore({
  dirs,
  snapshotId = null,
  now = () => new Date(),
}) {
  const snapshots = await listSnapshots(dirs);
  const chosen = snapshotId
    ? snapshots.find((item) => item.id === snapshotId)
    : snapshots[0];
  if (!chosen) {
    throw new Error('No pre-migration snapshot is available for recovery');
  }

  const stamp = now().toISOString().replace(/[:.]/g, '-');
  const quarantineTarget = resolve(dirs.quarantineDir, `corrupt-${stamp}-${randomUUID().slice(0, 8)}`);
  await mkdir(quarantineTarget, { recursive: true, mode: 0o700 });

  if (await pathExists(dirs.dataDir)) {
    const st = await lstat(dirs.dataDir);
    if (st.isSymbolicLink() || !st.isDirectory()) {
      throw new Error(`Refusing symlink or non-directory dataDir: ${dirs.dataDir}`);
    }
    await rename(dirs.dataDir, join(quarantineTarget, 'data'));
  }
  if (await pathExists(dirs.dshHomeDir)) {
    const st = await lstat(dirs.dshHomeDir);
    if (st.isSymbolicLink() || !st.isDirectory()) {
      throw new Error(`Refusing symlink or non-directory dshHomeDir: ${dirs.dshHomeDir}`);
    }
    await rename(dirs.dshHomeDir, join(quarantineTarget, 'dsh-home'));
  }

  const copySafeOptions = {
    recursive: true,
    dereference: false,
    filter: async (src) => !(await lstat(src)).isSymbolicLink(),
  };
  const snapData = join(chosen.path, 'data');
  const snapDshHome = join(chosen.path, 'dsh-home');
  if (await pathExists(snapData)) {
    await cp(snapData, dirs.dataDir, copySafeOptions);
  } else {
    await mkdir(dirs.dataDir, { recursive: true, mode: 0o700 });
  }
  if (await pathExists(snapDshHome)) {
    await cp(snapDshHome, dirs.dshHomeDir, copySafeOptions);
  } else {
    await mkdir(dirs.dshHomeDir, { recursive: true, mode: 0o700 });
  }

  return {
    restoredSnapshotId: chosen.id,
    quarantinePath: quarantineTarget,
    fromVersion: chosen.fromVersion ?? null,
    toVersion: chosen.toVersion ?? null,
  };
}
