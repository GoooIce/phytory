/**
 * Forward-only schemaVersion downgrade guard (ADR-0039 / ADR-0042).
 *
 * Inspects structured JSON and SQLite files under `data/` and `dsh-home/`
 * without mutating disk state, blocking older builds from opening newer data.
 */
import { lstat, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DESKTOP_DATA_SCHEMA_VERSION } from '../../../packages/workbench-protocols/src/desktop-ipc-contract.mjs';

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
