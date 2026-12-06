/**
 * Deep host read-only local data engine consolidating strict workspace file confinement,
 * WAL-safe read-only SQLite lifecycle, unified Python worker execution, and read-only
 * probe/query operations across SQLite, DuckDB, Parquet, and CSV files.
 *
 * Safety invariants:
 * - Raw workspace files and sidecars are opened strictly read-only without mutating source
 *   files, mtime/ctime, or creating workspace `-shm`/`-wal` sidecars.
 * - Strict workspace path confinement rejects traversal, absolute/Windows paths, control
 *   characters, disallowed extensions, and ALL symlink targets (including `-wal`/`-shm`).
 * - SQL validation and named-parameter binding delegate to the single protocol SQL lexer
 *   (`bindReadOnlyReportSql` + `filterMissingCodesForSqlColType`).
 * - Python worker execution resolves `config.python` > `config.pythonBin` >
 *   `PHYTORY_PYTHON_BIN` > `.venv/bin/python` > `python3`, tracks active tasks via
 *   `getSharedActiveTasksRegistry`, sanitizes env via `buildSanitizedPythonEnv`, enforces
 *   `shell: false` and timeouts, and parses structured JSON errors.
 */
import { execFile } from 'node:child_process';
import { constants, existsSync } from 'node:fs';
import { access, copyFile, lstat, mkdtemp, realpath, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import {
  MAX_REPORT_QUERY_ROWS,
  REPORT_LOCAL_DATA_EXTENSIONS,
  bindReadOnlyReportSql,
  engineForLocalReportPath,
  filterMissingCodesForSqlColType,
} from '../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs';
import { buildSanitizedPythonEnv, getSharedActiveTasksRegistry } from './active-tasks-registry.mjs';
import { HostRouteError, failHostRoute as fail } from './host-utils.mjs';

const execFileAsync = promisify(execFile);

export const MAX_TABLES = 50;
export const MAX_COLUMNS_PER_TABLE = 200;
export const MAX_PATH_LENGTH = 1024;
export const MAX_WAL_SNAPSHOT_BYTES = 128 * 1024 * 1024;
export const DEFAULT_PYTHON_TIMEOUT_MS = 10_000;
export const PROBE_PYTHON_MAX_BUFFER = 2 * 1024 * 1024;
export const QUERY_PYTHON_MAX_BUFFER = 4 * 1024 * 1024;

export const DB_PROBE_EXTENSIONS = Object.freeze([
  '.sqlite',
  '.sqlite3',
  '.db',
  '.duckdb',
  '.parquet',
]);
export const REPORT_DATA_EXTENSIONS = REPORT_LOCAL_DATA_EXTENSIONS;

const SAFE_SQL_IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;

const projectRoot = fileURLToPath(new URL('../../', import.meta.url));
const probeScriptPath = fileURLToPath(new URL('./db-probe.py', import.meta.url));
const pythonQueryScriptPath = fileURLToPath(new URL('./workspace-reports.py', import.meta.url));

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function normalizeExtensionList(allowedExtensions) {
  if (!allowedExtensions) return null;
  if (allowedExtensions instanceof Set) {
    return [...allowedExtensions].map((ext) => String(ext).toLowerCase());
  }
  if (Array.isArray(allowedExtensions)) {
    return allowedExtensions.map((ext) => String(ext).toLowerCase());
  }
  return null;
}

/**
 * Determine the local data engine (`sqlite` | `duckdb` | `parquet` | `csv`) for a filename,
 * optionally constrained to an allowed extension list/set.
 */
export function engineForDataPath(rawPath, allowedExtensions = REPORT_DATA_EXTENSIONS) {
  if (typeof rawPath !== 'string') return null;
  const lower = rawPath.trim().toLowerCase();
  const extList = normalizeExtensionList(allowedExtensions);
  if (extList && !extList.some((ext) => lower.endsWith(ext))) {
    return null;
  }
  return engineForLocalReportPath(lower);
}

/**
 * Validate a workspace-relative POSIX path syntactically (rejecting traversal, NUL/control
 * chars, backslashes, absolute/drive-letter paths, and disallowed extensions).
 */
export function validateStrictWorkspaceRelativePath(rawPath, options = {}) {
  const {
    allowedExtensions = null,
    maxLength = MAX_PATH_LENGTH,
    invalidPathMessage = 'invalid relative data path',
    unsupportedExtensionMessage = 'unsupported file extension',
  } = options;

  if (typeof rawPath !== 'string') {
    fail(400, invalidPathMessage);
  }
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed.length > maxLength) {
    fail(400, invalidPathMessage);
  }
  if (
    trimmed.includes('\0')
    || trimmed.includes('\\')
    || /^[A-Za-z]:/.test(trimmed)
    || trimmed.startsWith('/')
    || CONTROL_CHAR_RE.test(trimmed)
  ) {
    fail(400, invalidPathMessage);
  }
  const segments = trimmed.split('/');
  if (segments.some((seg) => seg === '' || seg === '.' || seg === '..')) {
    fail(400, invalidPathMessage);
  }

  const fileName = segments[segments.length - 1].toLowerCase();
  const extList = normalizeExtensionList(allowedExtensions);
  let extension = null;
  if (extList) {
    extension = extList.find((ext) => fileName.endsWith(ext)) ?? null;
    if (!extension) {
      fail(400, unsupportedExtensionMessage);
    }
  }
  const engine = engineForLocalReportPath(fileName);
  return {
    normalizedPath: trimmed,
    segments,
    extension,
    engine,
  };
}

/**
 * Strict workspace file confinement rejecting path traversal and ALL symbolic links
 * along every path segment (parameterized by `allowedExtensions`).
 */
export async function resolveStrictWorkspaceFile(workspacePath, rawRelPath, options = {}) {
  const {
    allowedExtensions = null,
    maxLength = MAX_PATH_LENGTH,
    invalidPathMessage = 'invalid relative data path',
    unsupportedExtensionMessage = 'unsupported file extension',
    notFoundMessage = (relPath) => `data file not found: ${relPath}`,
  } = options;

  const { normalizedPath, segments, extension, engine } = validateStrictWorkspaceRelativePath(
    rawRelPath,
    { allowedExtensions, maxLength, invalidPathMessage, unsupportedExtensionMessage },
  );

  const wsStat = await stat(workspacePath).catch(() => null);
  if (!wsStat?.isDirectory()) {
    fail(404, 'workspace directory unavailable');
  }
  const workspaceReal = await realpath(workspacePath);

  let cur = workspaceReal;
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i];
    const next = resolve(cur, seg);
    if (next !== cur + sep + seg) {
      fail(403, 'invalid path segment');
    }
    let st;
    try {
      st = await lstat(next);
    } catch (error) {
      if (error?.code === 'ENOENT') {
        const msg = typeof notFoundMessage === 'function'
          ? notFoundMessage(normalizedPath)
          : notFoundMessage;
        fail(404, msg);
      }
      throw error;
    }
    if (st.isSymbolicLink()) {
      fail(403, 'symlink targets are not permitted');
    }
    if (i < segments.length - 1) {
      if (!st.isDirectory()) {
        fail(400, 'parent path is not a directory');
      }
    } else if (!st.isFile()) {
      fail(400, 'target is not a regular file');
    }
    cur = next;
  }

  const targetReal = await realpath(cur);
  if (!targetReal.startsWith(workspaceReal + sep)) {
    fail(403, 'target escapes workspace');
  }
  const fileStat = await stat(targetReal);
  return {
    targetReal,
    workspaceReal,
    fileStat,
    normalizedPath,
    extension,
    engine,
  };
}

/**
 * Compute deterministic fingerprint (`mtimeMs:size`, plus non-symlink SQLite `-wal` if present).
 */
export async function computeDataFileFingerprint(targetReal, engine) {
  const mainStat = await stat(targetReal);
  let fp = `${Math.trunc(mainStat.mtimeMs)}:${mainStat.size}`;
  if (engine === 'sqlite') {
    const walStat = await lstat(`${targetReal}-wal`).catch(() => null);
    if (walStat && walStat.isFile() && !walStat.isSymbolicLink() && walStat.size > 0) {
      fp += `|wal:${Math.trunc(walStat.mtimeMs)}:${walStat.size}`;
    }
  }
  return fp;
}

/**
 * Identify SQLite readonly / cantopen errors that merit `?immutable=1` fallback on WAL databases.
 */
export function isSqliteReadonlyError(error) {
  const errcode = typeof error?.errcode === 'number' ? error.errcode : null;
  if (errcode === 8 || errcode === 14) {
    return true;
  }
  const msg = String(error?.message ?? error ?? '').toLowerCase();
  return (
    msg.includes('readonly')
    || msg.includes('attempt to write a readonly database')
    || msg.includes('unable to open database file')
    || msg.includes('cantopen')
  );
}

/**
 * Open a SQLite file strictly read-only without mutating the source file or creating `-shm`
 * sidecars in the workspace directory:
 *   1. Reject symlinked or non-regular `-wal` / `-shm` sidecars (403).
 *   2. Handle 0-byte SQLite files cleanly (`empty: true`).
 *   3. Fast-path `?immutable=1` when no non-empty `-wal` exists (or when `forceImmutable` is set).
 *   4. When a non-empty `-wal` exists, check `access(W_OK)` and snapshot size cap:
 *      - If eligible, copy main DB + `-wal` into an isolated temp dir (`mkdtemp`) so SQLite
 *        reads uncheckpointed WAL pages without touching workspace files or creating `-shm`.
 *      - Otherwise (read-only dir, oversized WAL, or readonly fallback), open `?immutable=1`
 *        with an explicit warning.
 *   5. Always enable `PRAGMA query_only = ON` on the opened connection.
 */
export async function openReadOnlySqlite(targetReal, options = {}) {
  const {
    maxWalSnapshotBytes = MAX_WAL_SNAPSHOT_BYTES,
    forceImmutable = false,
    errorPrefix = 'SQLite 只读操作失败',
  } = options;

  const fileStat = await stat(targetReal);
  const walPath = `${targetReal}-wal`;
  const shmPath = `${targetReal}-shm`;
  const walLstat = await lstat(walPath).catch((err) => {
    if (err?.code === 'ENOENT') return null;
    throw err;
  });
  if (walLstat && (walLstat.isSymbolicLink() || !walLstat.isFile())) {
    fail(403, 'symlink targets are not permitted');
  }
  const shmLstat = await lstat(shmPath).catch((err) => {
    if (err?.code === 'ENOENT') return null;
    throw err;
  });
  if (shmLstat && (shmLstat.isSymbolicLink() || !shmLstat.isFile())) {
    fail(403, 'symlink targets are not permitted');
  }

  if (fileStat.size === 0) {
    return {
      empty: true,
      db: null,
      mode: 'empty',
      warnings: [],
      async close() {},
    };
  }

  const hasNonEmptyWal = Boolean(walLstat && walLstat.size > 0);
  const immutableUrl = `${pathToFileURL(targetReal).href}?immutable=1`;

  const openImmutableHandle = (warnings) => {
    let db;
    try {
      db = new DatabaseSync(immutableUrl, { readOnly: true });
      db.exec('PRAGMA query_only = ON');
      let closed = false;
      return {
        empty: false,
        db,
        mode: 'immutable',
        warnings,
        async close() {
          if (closed) return;
          closed = true;
          try { db.close(); } catch { /* ignore */ }
        },
      };
    } catch (error) {
      if (db) {
        try { db.close(); } catch { /* ignore */ }
      }
      if (error instanceof HostRouteError) throw error;
      fail(422, error instanceof Error ? `${errorPrefix}：${error.message}` : errorPrefix);
    }
  };

  if (forceImmutable || !hasNonEmptyWal) {
    return openImmutableHandle([]);
  }

  const dirWritable = await access(dirname(targetReal), constants.W_OK).then(() => true, () => false);
  if (dirWritable && fileStat.size + walLstat.size <= maxWalSnapshotBytes) {
    const snapDir = await mkdtemp(join(tmpdir(), 'dsh-readonly-wal-'));
    const snapDbPath = join(snapDir, basename(targetReal));
    let db;
    try {
      await copyFile(targetReal, snapDbPath);
      await copyFile(walPath, `${snapDbPath}-wal`);
      db = new DatabaseSync(snapDbPath, { readOnly: true });
      db.exec('PRAGMA query_only = ON');
      let closed = false;
      return {
        empty: false,
        db,
        mode: 'wal_snapshot',
        warnings: [],
        async close() {
          if (closed) return;
          closed = true;
          try { db.close(); } catch { /* ignore */ }
          await rm(snapDir, { recursive: true, force: true }).catch(() => {});
        },
      };
    } catch (error) {
      if (db) {
        try { db.close(); } catch { /* ignore */ }
      }
      await rm(snapDir, { recursive: true, force: true }).catch(() => {});
      if (error instanceof HostRouteError) throw error;
      if (isSqliteReadonlyError(error)) {
        return openImmutableHandle(['检测到未合并 WAL 且无法生成只读副本，仅读取主库快照']);
      }
      fail(422, error instanceof Error ? `${errorPrefix}：${error.message}` : errorPrefix);
    }
  }

  const warning = dirWritable
    ? '检测到未合并 WAL 且体积超过只读快照上限，仅读取主库快照'
    : '检测到未合并 WAL 且目录不可写，仅读取主库快照';
  return openImmutableHandle([warning]);
}

/**
 * Managed lifecycle wrapper around `openReadOnlySqlite`: executes `fn(db, warnings)`,
 * retries against `?immutable=1` if a WAL temp snapshot triggers a lazy `SQLITE_READONLY` /
 * `SQLITE_CANTOPEN` error during execution, and guarantees connection close & temp cleanup.
 */
export async function withReadOnlySqlite(targetReal, fn, options = {}) {
  const {
    onEmpty = null,
    errorPrefix = 'SQLite 只读操作失败',
    maxWalSnapshotBytes = MAX_WAL_SNAPSHOT_BYTES,
  } = options;

  const handle = await openReadOnlySqlite(targetReal, {
    maxWalSnapshotBytes,
    errorPrefix,
  });
  if (handle.empty) {
    return typeof onEmpty === 'function' ? onEmpty() : null;
  }

  try {
    return await fn(handle.db, handle.warnings);
  } catch (error) {
    if (error instanceof HostRouteError) throw error;
    if (handle.mode === 'wal_snapshot' && isSqliteReadonlyError(error)) {
      await handle.close();
      const fallback = await openReadOnlySqlite(targetReal, {
        maxWalSnapshotBytes,
        forceImmutable: true,
        errorPrefix,
      });
      try {
        fallback.warnings.push('检测到未合并 WAL 且无法生成只读副本，仅读取主库快照');
        return await fn(fallback.db, fallback.warnings);
      } catch (fallbackErr) {
        if (fallbackErr instanceof HostRouteError) throw fallbackErr;
        fail(422, fallbackErr instanceof Error ? `${errorPrefix}：${fallbackErr.message}` : errorPrefix);
      } finally {
        await fallback.close();
      }
    }
    fail(422, error instanceof Error ? `${errorPrefix}：${error.message}` : errorPrefix);
  } finally {
    await handle.close();
  }
}

/**
 * Resolve the Python executable for host read-only data workers in deterministic priority order:
 *   `config.python` > `config.pythonBin` > `PHYTORY_PYTHON_BIN` > `.venv/bin/python` > `python3`
 */
export function resolvePythonBin(config = {}, options = {}) {
  const env = options.env ?? process.env;
  const existsSyncFn = options.existsSyncFn ?? existsSync;
  const baseDir = options.baseDir ?? projectRoot;
  const platform = options.platform ?? process.platform;

  if (typeof config.python === 'string' && config.python.trim()) {
    return config.python.trim();
  }
  if (typeof config.pythonBin === 'string' && config.pythonBin.trim()) {
    return config.pythonBin.trim();
  }
  if (typeof env.PHYTORY_PYTHON_BIN === 'string' && env.PHYTORY_PYTHON_BIN.trim()) {
    return env.PHYTORY_PYTHON_BIN.trim();
  }
  const venvPy = join(baseDir, '.venv', 'bin', 'python');
  if (existsSyncFn(venvPy)) {
    return venvPy;
  }
  if (platform === 'win32') {
    const winVenvPy = join(baseDir, '.venv', 'Scripts', 'python.exe');
    if (existsSyncFn(winVenvPy)) {
      return winVenvPy;
    }
  }
  return 'python3';
}

/**
 * Execute a sanitized, read-only Python data worker subprocess with active task tracking,
 * timeout guard, sanitized environment, and structured JSON stdout/error parsing.
 */
export async function runReadOnlyPythonWorker({
  scriptPath,
  args,
  taskPrefix,
  taskLabel,
  config = {},
  defaultTimeoutMs = DEFAULT_PYTHON_TIMEOUT_MS,
  maxBuffer = QUERY_PYTHON_MAX_BUFFER,
  unavailableMessage = 'python runtime unavailable',
  timeoutMessage = 'python worker timed out',
  errorPrefix = '只读操作失败',
  genericErrorMessage = '只读操作执行失败',
  parseResult,
}) {
  const execFileFn = typeof config.execFileFn === 'function' ? config.execFileFn : execFileAsync;
  const pythonBin = resolvePythonBin(config);
  const pythonFlags = Array.isArray(config.pythonArgs) && config.pythonArgs.length > 0
    ? config.pythonArgs
    : ['-E', '-s'];
  const timeoutMs = Math.min(
    defaultTimeoutMs,
    Number.isFinite(config.pythonTimeoutMs) && config.pythonTimeoutMs > 0
      ? Math.floor(config.pythonTimeoutMs)
      : defaultTimeoutMs,
  );

  const isExplicitPath = pythonBin.includes('/') || pythonBin.includes('\\');
  if (typeof config.execFileFn !== 'function' && isExplicitPath && !existsSync(pythonBin)) {
    fail(503, unavailableMessage);
  }

  const registry = getSharedActiveTasksRegistry();
  const taskId = `${taskPrefix}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  registry.begin({ id: taskId, kind: 'python_tool', label: taskLabel });
  try {
    const { stdout } = await execFileFn(
      pythonBin,
      [...pythonFlags, scriptPath, ...args],
      {
        cwd: projectRoot,
        shell: false,
        timeout: timeoutMs,
        maxBuffer,
        env: buildSanitizedPythonEnv(config.pythonEnv),
      },
    );
    const parsed = JSON.parse(stdout);
    const result = typeof parseResult === 'function' ? parseResult(parsed) : parsed;
    registry.finish(taskId, 'completed');
    return result;
  } catch (error) {
    registry.finish(taskId, 'failed');
    if (error instanceof HostRouteError) throw error;
    if (error?.code === 'ENOENT') {
      fail(503, unavailableMessage);
    }
    if (error?.killed || error?.signal === 'SIGTERM' || error?.code === 'ETIMEDOUT') {
      fail(422, timeoutMessage);
    }
    let detail = '';
    if (typeof error?.stdout === 'string' && error.stdout.trim()) {
      try {
        const parsedErr = JSON.parse(error.stdout);
        if (typeof parsedErr?.error === 'string') detail = parsedErr.error;
      } catch {
        detail = error.stdout.trim();
      }
    }
    if (!detail && typeof error?.stderr === 'string' && error.stderr.trim()) {
      detail = error.stderr.trim();
    }
    fail(422, detail ? `${errorPrefix}：${detail}` : genericErrorMessage);
  }
}

// --- SQLite schema probing ---

function quoteSqliteIdent(name) {
  if (typeof name !== 'string' || name.includes('\0')) {
    fail(422, 'invalid SQLite identifier');
  }
  return `"${name.replaceAll('"', '""')}"`;
}

function readSqliteSchema(db, warnings, { maxTables = MAX_TABLES, maxColumns = MAX_COLUMNS_PER_TABLE } = {}) {
  const catalogRows = db.prepare(
    `SELECT name, type
     FROM sqlite_master
     WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'
     ORDER BY CASE type WHEN 'table' THEN 0 ELSE 1 END, name
     LIMIT ?`,
  ).all(maxTables + 1);

  let truncated = false;
  const items = catalogRows.slice(0, maxTables);
  if (catalogRows.length > maxTables) {
    truncated = true;
    warnings.push(`数据表数量超过 ${maxTables} 张，已截断展示前 ${maxTables} 张`);
  }

  const tables = [];
  for (const row of items) {
    const name = String(row.name);
    const kind = row.type === 'view' ? 'view' : 'table';
    const quoted = quoteSqliteIdent(name);
    const rawCols = db.prepare(`PRAGMA table_info(${quoted})`).all();
    const colsSlice = rawCols.slice(0, maxColumns);
    if (rawCols.length > maxColumns) {
      truncated = true;
      warnings.push(`表 ${name} 字段数超过 ${maxColumns} 列，已截断`);
    }
    const columns = colsSlice.map((col) => ({
      name: String(col.name),
      type: String(col.type || 'ANY'),
    }));

    let rowCount = null;
    if (kind === 'view') {
      warnings.push(`视图 ${name} 未统计行数（仅展示列结构）`);
    } else {
      try {
        const countRow = db.prepare(`SELECT COUNT(*) AS rowCount FROM ${quoted}`).get();
        rowCount = typeof countRow?.rowCount === 'number'
          ? countRow.rowCount
          : typeof countRow?.rowCount === 'bigint'
            ? Number(countRow.rowCount)
            : null;
      } catch {
        rowCount = null;
        warnings.push(`表 ${name} 行数统计不可用`);
      }
    }

    tables.push({ name, kind, rowCount, columns });
  }

  return {
    engine: 'sqlite',
    tables,
    truncated,
    warnings,
  };
}

/**
 * Read-only schema probe for a local SQLite database file.
 */
export async function probeSqliteFile(targetReal, options = {}) {
  return withReadOnlySqlite(
    targetReal,
    (db, warnings) => readSqliteSchema(db, warnings, options),
    {
      maxWalSnapshotBytes: options.maxWalSnapshotBytes,
      errorPrefix: 'SQLite 只读探测失败',
      onEmpty: () => ({
        engine: 'sqlite',
        tables: [],
        truncated: false,
        warnings: ['数据库文件为空（0 字节，暂无数据表）'],
      }),
    },
  );
}

/**
 * Read-only schema probe for DuckDB or Parquet via `db-probe.py`.
 */
export async function probePythonEngine(engine, targetReal, config = {}) {
  return runReadOnlyPythonWorker({
    scriptPath: probeScriptPath,
    args: [
      '--engine',
      engine,
      '--path',
      targetReal,
      '--max-tables',
      String(MAX_TABLES),
      '--max-columns',
      String(MAX_COLUMNS_PER_TABLE),
    ],
    taskPrefix: 'dbprobe',
    taskLabel: `db-probe:${engine}`,
    config,
    defaultTimeoutMs: DEFAULT_PYTHON_TIMEOUT_MS,
    maxBuffer: PROBE_PYTHON_MAX_BUFFER,
    unavailableMessage: 'python probe runtime unavailable',
    timeoutMessage: 'database probe timed out',
    errorPrefix: '只读探测失败',
    genericErrorMessage: '数据库文件损坏、加密或无法只读解析',
    parseResult: (parsed) => {
      if (!parsed || typeof parsed.engine !== 'string' || !Array.isArray(parsed.tables)) {
        fail(422, 'database probe returned invalid metadata');
      }
      return {
        engine: parsed.engine,
        tables: parsed.tables,
        truncated: parsed.truncated === true,
        warnings: Array.isArray(parsed.warnings) ? parsed.warnings : [],
      };
    },
  });
}

/**
 * Dispatch read-only schema probe across SQLite, DuckDB, and Parquet.
 */
export async function probeLocalDataFile(engine, targetReal, config = {}) {
  if (engine === 'sqlite') {
    return probeSqliteFile(targetReal, config);
  }
  if (engine === 'duckdb' || engine === 'parquet') {
    return probePythonEngine(engine, targetReal, config);
  }
  fail(400, `unsupported probe engine: ${String(engine)}`);
}

// --- Read-only parameterized querying & Semantic Missing Code CTE masking ---

function sqlReferencesIdent(sql, ident) {
  const escaped = ident.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![A-Za-z0-9_])${escaped}(?![A-Za-z0-9_])`, 'i').test(sql);
}

function prependSqlCtes(rewrittenSql, ctes) {
  if (!Array.isArray(ctes) || ctes.length === 0) return rewrittenSql;
  const joined = ctes.join(', ');
  const recMatch = /^(WITH\s+RECURSIVE\s+)/i.exec(rewrittenSql);
  if (recMatch) {
    return `${recMatch[1]}${joined}, ${rewrittenSql.slice(recMatch[0].length)}`;
  }
  const withMatch = /^(WITH\s+)/i.exec(rewrittenSql);
  if (withMatch) {
    return `${withMatch[1]}${joined}, ${rewrittenSql.slice(withMatch[0].length)}`;
  }
  return `WITH ${joined} ${rewrittenSql}`;
}

function buildSqliteMissingCodeCteWrapper(db, rewrittenSql, missingCodesByCol) {
  if (!missingCodesByCol || Object.keys(missingCodesByCol).length === 0) {
    return { sql: rewrittenSql, extraBoundValues: [] };
  }
  const lowerMap = new Map(
    Object.entries(missingCodesByCol)
      .filter(([col, codes]) => SAFE_SQL_IDENT_RE.test(col) && Array.isArray(codes) && codes.length > 0)
      .map(([col, codes]) => [col.toLowerCase(), codes]),
  );
  if (lowerMap.size === 0) {
    return { sql: rewrittenSql, extraBoundValues: [] };
  }
  const tables = db
    .prepare(
      `SELECT name FROM sqlite_master
       WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'
       ORDER BY name`,
    )
    .all();
  const ctes = [];
  const extraBoundValues = [];
  for (const row of tables) {
    const tblName = typeof row?.name === 'string' ? row.name : '';
    if (!tblName || !SAFE_SQL_IDENT_RE.test(tblName)) continue;
    if (!sqlReferencesIdent(rewrittenSql, tblName)) continue;
    const cols = db.prepare('SELECT name, type FROM pragma_table_info(?) ORDER BY cid').all(tblName);
    if (!Array.isArray(cols) || cols.length === 0) continue;
    const exprs = [];
    let maskedAny = false;
    for (const col of cols) {
      const colName = typeof col?.name === 'string' ? col.name : '';
      if (!colName) continue;
      const qcol = quoteSqliteIdent(colName);
      const rawCodes = lowerMap.get(colName.toLowerCase());
      const effectiveCodes = rawCodes
        ? filterMissingCodesForSqlColType(rawCodes, col.type, { strictTyped: false })
        : [];
      if (effectiveCodes.length > 0) {
        const placeholders = effectiveCodes.map(() => '?').join(', ');
        exprs.push(`CASE WHEN ${qcol} IN (${placeholders}) THEN NULL ELSE ${qcol} END AS ${qcol}`);
        extraBoundValues.push(...effectiveCodes);
        maskedAny = true;
      } else {
        exprs.push(qcol);
      }
    }
    if (maskedAny) {
      const qtbl = quoteSqliteIdent(tblName);
      ctes.push(`${qtbl} AS (SELECT ${exprs.join(', ')} FROM "main".${qtbl})`);
    }
  }
  if (ctes.length === 0) {
    return { sql: rewrittenSql, extraBoundValues: [] };
  }
  return {
    sql: prependSqlCtes(rewrittenSql, ctes),
    extraBoundValues,
  };
}

function normalizeSqliteCell(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'bigint') {
    const num = Number(value);
    return Number.isSafeInteger(num) ? num : value.toString();
  }
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'boolean' || typeof value === 'string') return value;
  if (value instanceof Uint8Array) return Buffer.from(value).toString('hex');
  return String(value);
}

function runSqlitePreparedQuery(db, rewrittenSql, boundValues, maxRows, warnings, missingCodesByCol = null) {
  const { sql: finalSql, extraBoundValues } = buildSqliteMissingCodeCteWrapper(
    db,
    rewrittenSql,
    missingCodesByCol,
  );
  const wrappedSql = `SELECT * FROM (${finalSql}) AS _phytory_report_subq LIMIT ?`;
  const stmt = db.prepare(wrappedSql);
  const rawRows = stmt.all(...extraBoundValues, ...boundValues, maxRows + 1);
  const truncated = rawRows.length > maxRows;
  const sliced = rawRows.slice(0, maxRows);

  let columns = [];
  if (typeof stmt.columns === 'function') {
    try {
      columns = stmt.columns().map((c) => String(c.name));
    } catch {
      columns = [];
    }
  }
  if (columns.length === 0 && sliced.length > 0 && isPlainObject(sliced[0])) {
    columns = Object.keys(sliced[0]);
  }

  const rows = sliced.map((raw) => {
    const rowObj = {};
    for (const col of columns) {
      rowObj[col] = normalizeSqliteCell(raw[col]);
    }
    return rowObj;
  });
  if (truncated) {
    warnings.push(`结果超过 ${maxRows} 行上限，已截断`);
  }
  return {
    engine: 'sqlite',
    columns,
    rows,
    rowCount: rows.length,
    truncated,
    warnings,
  };
}

/**
 * Execute a read-only parameterized SQL query against a local SQLite file with optional
 * Semantic Missing Code CTE masking.
 */
export async function querySqliteFile(
  targetReal,
  sql,
  filterValues = {},
  maxRows = MAX_REPORT_QUERY_ROWS,
  missingCodesByCol = null,
  options = {},
) {
  const bound = bindReadOnlyReportSql(sql, filterValues, { dialect: 'sqlite' });
  if (!bound.ok) {
    fail(400, bound.error);
  }
  const cappedMaxRows = Math.min(
    Math.max(1, Math.floor(Number(maxRows) || MAX_REPORT_QUERY_ROWS)),
    MAX_REPORT_QUERY_ROWS,
  );

  return withReadOnlySqlite(
    targetReal,
    (db, warnings) => runSqlitePreparedQuery(
      db,
      bound.sql,
      bound.boundValues,
      cappedMaxRows,
      warnings,
      missingCodesByCol,
    ),
    {
      maxWalSnapshotBytes: options.maxWalSnapshotBytes,
      errorPrefix: 'SQLite 只读查询失败',
      onEmpty: () => ({
        engine: 'sqlite',
        columns: [],
        rows: [],
        rowCount: 0,
        truncated: false,
        warnings: ['数据库文件为空（0 字节）'],
      }),
    },
  );
}

/**
 * Execute a read-only parameterized SQL query against a local DuckDB, Parquet, or CSV file
 * via `workspace-reports.py` (pre-checked in JS via `bindReadOnlyReportSql` for strict
 * parameter/cap parity, plus defense-in-depth SQL validation inside Python).
 */
export async function queryPythonFile(
  engine,
  targetReal,
  sql,
  filterValues = {},
  maxRows = MAX_REPORT_QUERY_ROWS,
  config = {},
  missingCodesByCol = null,
) {
  const boundCheck = bindReadOnlyReportSql(sql, filterValues, { dialect: 'generic' });
  if (!boundCheck.ok) {
    fail(400, boundCheck.error);
  }
  const cappedMaxRows = Math.min(
    Math.max(1, Math.floor(Number(maxRows) || MAX_REPORT_QUERY_ROWS)),
    MAX_REPORT_QUERY_ROWS,
  );

  const cliArgs = [
    '--engine',
    engine,
    '--path',
    targetReal,
    '--sql',
    sql,
    '--params-json',
    JSON.stringify(filterValues ?? {}),
    '--max-rows',
    String(cappedMaxRows),
  ];
  if (missingCodesByCol && Object.keys(missingCodesByCol).length > 0) {
    cliArgs.push('--missing-codes-json', JSON.stringify(missingCodesByCol));
  }

  return runReadOnlyPythonWorker({
    scriptPath: pythonQueryScriptPath,
    args: cliArgs,
    taskPrefix: 'report-query',
    taskLabel: `workspace-report:${engine}`,
    config,
    defaultTimeoutMs: DEFAULT_PYTHON_TIMEOUT_MS,
    maxBuffer: QUERY_PYTHON_MAX_BUFFER,
    unavailableMessage: 'python report query runtime unavailable',
    timeoutMessage: 'report query timed out',
    errorPrefix: '只读报表查询失败',
    genericErrorMessage: '只读报表查询执行失败',
    parseResult: (parsed) => {
      if (!parsed || !Array.isArray(parsed.columns) || !Array.isArray(parsed.rows)) {
        fail(422, 'report query helper returned invalid payload');
      }
      const cappedRows = parsed.rows.slice(0, cappedMaxRows);
      const truncated = parsed.truncated === true || parsed.rows.length > cappedRows.length;
      return {
        engine: parsed.engine || engine,
        columns: parsed.columns.map(String),
        rows: cappedRows,
        rowCount: cappedRows.length,
        truncated,
        warnings: Array.isArray(parsed.warnings) ? parsed.warnings.map(String) : [],
      };
    },
  });
}

/**
 * Dispatch a read-only parameterized SQL query across SQLite, DuckDB, Parquet, and CSV.
 */
export async function queryLocalDataFile(
  engine,
  targetReal,
  sql,
  filterValues = {},
  maxRows = MAX_REPORT_QUERY_ROWS,
  config = {},
  missingCodesByCol = null,
) {
  if (engine === 'sqlite') {
    return querySqliteFile(targetReal, sql, filterValues, maxRows, missingCodesByCol, config);
  }
  if (engine === 'duckdb' || engine === 'parquet' || engine === 'csv') {
    return queryPythonFile(engine, targetReal, sql, filterValues, maxRows, config, missingCodesByCol);
  }
  fail(400, `unsupported data engine: ${String(engine)}`);
}
