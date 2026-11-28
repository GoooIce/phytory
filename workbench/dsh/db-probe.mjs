import { execFile } from 'node:child_process';
import { constants, existsSync } from 'node:fs';
import { access, copyFile, lstat, mkdtemp, realpath, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { getSharedActiveTasksRegistry } from './active-tasks-registry.mjs';

const execFileAsync = promisify(execFile);

export const MAX_TABLES = 50;
export const MAX_COLUMNS_PER_TABLE = 200;
const MAX_BODY = 64 * 1024;
const MAX_PATH_LENGTH = 1024;
const MAX_WAL_SNAPSHOT_BYTES = 128 * 1024 * 1024;
const PYTHON_TIMEOUT_MS = 10_000;
const PYTHON_MAX_BUFFER = 2 * 1024 * 1024;
const ALLOWED_FIELDS = ['workspaceId', 'path'];

const projectRoot = fileURLToPath(new URL('../../', import.meta.url));
const probeScriptPath = fileURLToPath(new URL('./db-probe.py', import.meta.url));

class ProbeRouteError extends Error {
  constructor(status, message, headers = {}) {
    super(message);
    this.status = status;
    this.headers = headers;
  }
}

function fail(status, message, headers = {}) {
  throw new ProbeRouteError(status, message, headers);
}

function send(res, status, value, extraHeaders = {}) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    ...extraHeaders,
  });
  res.end(JSON.stringify(value));
}

function fence(req, trusted) {
  if (typeof req.headers?.host !== 'string' || !req.headers.host) {
    fail(403, 'untrusted Host header');
  }
  let host;
  try {
    host = new URL(`http://${req.headers.host}`);
  } catch {
    fail(403, 'untrusted Host header');
  }
  if (
    !trusted.has(host.hostname.toLowerCase())
    || host.username
    || host.password
    || host.pathname !== '/'
    || host.search
    || host.hash
  ) {
    fail(403, 'untrusted Host header');
  }

  const secFetchSite = req.headers['sec-fetch-site'];
  if (typeof secFetchSite === 'string' && secFetchSite.toLowerCase() === 'cross-site') {
    fail(403, 'cross-site request rejected');
  }

  const origin = req.headers.origin;
  if (origin) {
    let parsed;
    try {
      parsed = new URL(origin);
    } catch {
      fail(403, 'invalid Origin');
    }
    const protocol = req.socket?.encrypted ? 'https:' : 'http:';
    if (parsed.protocol !== protocol || parsed.host !== host.host || parsed.origin !== origin) {
      fail(403, 'untrusted Origin');
    }
  }

  if (req.method !== 'GET' && req.method !== 'POST') {
    fail(405, 'method not allowed', { allow: 'GET, POST' });
  }

  if (req.method === 'POST' && !origin) {
    fail(403, 'Origin required');
  }
}

async function readJsonBody(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    const bytes = Buffer.from(chunk);
    size += bytes.length;
    if (size > MAX_BODY) fail(413, 'request body too large');
    chunks.push(bytes);
  }
  let body;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    fail(400, 'invalid JSON');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    fail(400, 'JSON object required');
  }
  if (Object.keys(body).some(key => !ALLOWED_FIELDS.includes(key))) {
    fail(400, 'unknown field');
  }
  return body;
}

function readQueryInput(req) {
  let url;
  try {
    url = new URL(req.url ?? '', 'http://localhost');
  } catch {
    fail(400, 'invalid request URL');
  }
  for (const key of url.searchParams.keys()) {
    if (!ALLOWED_FIELDS.includes(key)) {
      fail(400, 'unknown field');
    }
  }
  if (url.searchParams.getAll('workspaceId').length > 1 || url.searchParams.getAll('path').length > 1) {
    fail(400, 'duplicate query parameter');
  }
  return {
    workspaceId: url.searchParams.get('workspaceId'),
    path: url.searchParams.get('path'),
  };
}

function validateWorkspaceId(value) {
  if (typeof value !== 'string' || !value.trim() || /[\0/\\]/.test(value)) {
    fail(400, 'invalid workspaceId');
  }
  return value.trim();
}

function engineForExtension(filename) {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.sqlite') || lower.endsWith('.sqlite3') || lower.endsWith('.db')) return 'sqlite';
  if (lower.endsWith('.duckdb')) return 'duckdb';
  if (lower.endsWith('.parquet')) return 'parquet';
  return null;
}

function validateRelativeDbPath(rawPath) {
  if (typeof rawPath !== 'string') {
    fail(400, 'invalid database path');
  }
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed.length > MAX_PATH_LENGTH) {
    fail(400, 'invalid database path');
  }
  if (trimmed.includes('\0') || trimmed.includes('\\') || /^[A-Za-z]:/.test(trimmed) || trimmed.startsWith('/')) {
    fail(400, 'invalid database path');
  }
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) {
    fail(400, 'invalid database path');
  }
  const segments = trimmed.split('/');
  if (segments.some(seg => seg === '' || seg === '.' || seg === '..')) {
    fail(400, 'invalid database path');
  }
  const engine = engineForExtension(segments[segments.length - 1]);
  if (!engine) {
    fail(400, 'unsupported database file extension');
  }
  return { segments, engine };
}

async function resolveSafeWorkspaceFile(workspacePath, segments) {
  const workspaceStat = await stat(workspacePath).catch(() => null);
  if (!workspaceStat?.isDirectory()) {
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
        fail(404, 'database file not found');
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
  return targetReal;
}

function quoteSqliteIdent(name) {
  if (typeof name !== 'string' || name.includes('\0')) {
    fail(422, 'invalid SQLite identifier');
  }
  return `"${name.replaceAll('"', '""')}"`;
}

function isSqliteReadonlyError(error) {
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

function readSqliteSchema(db, warnings) {
  db.exec('PRAGMA query_only = ON');
  const catalogRows = db.prepare(
    `SELECT name, type
     FROM sqlite_master
     WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'
     ORDER BY CASE type WHEN 'table' THEN 0 ELSE 1 END, name
     LIMIT ?`,
  ).all(MAX_TABLES + 1);

  let truncated = false;
  const items = catalogRows.slice(0, MAX_TABLES);
  if (catalogRows.length > MAX_TABLES) {
    truncated = true;
    warnings.push(`数据表数量超过 ${MAX_TABLES} 张，已截断展示前 ${MAX_TABLES} 张`);
  }

  const tables = [];
  for (const row of items) {
    const name = String(row.name);
    const kind = row.type === 'view' ? 'view' : 'table';
    const quoted = quoteSqliteIdent(name);
    const rawCols = db.prepare(`PRAGMA table_info(${quoted})`).all();
    const colsSlice = rawCols.slice(0, MAX_COLUMNS_PER_TABLE);
    if (rawCols.length > MAX_COLUMNS_PER_TABLE) {
      truncated = true;
      warnings.push(`表 ${name} 字段数超过 ${MAX_COLUMNS_PER_TABLE} 列，已截断`);
    }
    const columns = colsSlice.map(col => ({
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

    tables.push({
      name,
      kind,
      rowCount,
      columns,
    });
  }

  return {
    engine: 'sqlite',
    tables,
    truncated,
    warnings,
  };
}

async function probeSqliteFile(targetReal) {
  const fileStat = await stat(targetReal);
  const walPath = `${targetReal}-wal`;
  const shmPath = `${targetReal}-shm`;
  const walLstat = await lstat(walPath).catch(error => {
    if (error?.code === 'ENOENT') return null;
    throw error;
  });
  if (walLstat && (walLstat.isSymbolicLink() || !walLstat.isFile())) {
    fail(403, 'symlink targets are not permitted');
  }
  const shmLstat = await lstat(shmPath).catch(error => {
    if (error?.code === 'ENOENT') return null;
    throw error;
  });
  if (shmLstat && (shmLstat.isSymbolicLink() || !shmLstat.isFile())) {
    fail(403, 'symlink targets are not permitted');
  }

  if (fileStat.size === 0) {
    return {
      engine: 'sqlite',
      tables: [],
      truncated: false,
      warnings: ['数据库文件为空（0 字节，暂无数据表）'],
    };
  }

  const hasNonEmptyWal = Boolean(walLstat && walLstat.size > 0);
  const immutableUrl = `${pathToFileURL(targetReal).href}?immutable=1`;
  const warnings = [];

  if (!hasNonEmptyWal) {
    let db;
    try {
      db = new DatabaseSync(immutableUrl, { readOnly: true });
      return readSqliteSchema(db, warnings);
    } catch (error) {
      if (error instanceof ProbeRouteError) throw error;
      fail(422, error instanceof Error ? `SQLite 只读探测失败：${error.message}` : 'SQLite 文件损坏或不可读');
    } finally {
      if (db) {
        try { db.close(); } catch { /* ignore */ }
      }
    }
  }

  const dirWritable = await access(dirname(targetReal), constants.W_OK).then(() => true, () => false);
  if (dirWritable && fileStat.size + walLstat.size <= MAX_WAL_SNAPSHOT_BYTES) {
    const snapDir = await mkdtemp(join(tmpdir(), 'dsh-db-probe-wal-'));
    const snapBase = basename(targetReal);
    const snapDbPath = join(snapDir, snapBase);
    let db;
    try {
      await copyFile(targetReal, snapDbPath);
      await copyFile(walPath, `${snapDbPath}-wal`);
      db = new DatabaseSync(snapDbPath, { readOnly: true });
      return readSqliteSchema(db, warnings);
    } catch (error) {
      if (error instanceof ProbeRouteError) throw error;
      if (isSqliteReadonlyError(error)) {
        warnings.push('检测到未合并 WAL 且无法生成只读副本，仅读取主库快照');
        let fallbackDb;
        try {
          fallbackDb = new DatabaseSync(immutableUrl, { readOnly: true });
          return readSqliteSchema(fallbackDb, warnings);
        } catch (fallbackError) {
          if (fallbackError instanceof ProbeRouteError) throw fallbackError;
          fail(422, fallbackError instanceof Error ? `SQLite 只读探测失败：${fallbackError.message}` : 'SQLite 文件损坏或不可读');
        } finally {
          if (fallbackDb) {
            try { fallbackDb.close(); } catch { /* ignore */ }
          }
        }
      }
      fail(422, error instanceof Error ? `SQLite 只读探测失败：${error.message}` : 'SQLite 文件损坏或不可读');
    } finally {
      if (db) {
        try { db.close(); } catch { /* ignore */ }
      }
      await rm(snapDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  warnings.push(
    dirWritable
      ? '检测到未合并 WAL 且体积超过只读快照上限，仅读取主库快照'
      : '检测到未合并 WAL 且目录不可写，仅读取主库快照',
  );
  let fallbackDb;
  try {
    fallbackDb = new DatabaseSync(immutableUrl, { readOnly: true });
    return readSqliteSchema(fallbackDb, warnings);
  } catch (fallbackError) {
    if (fallbackError instanceof ProbeRouteError) throw fallbackError;
    fail(422, fallbackError instanceof Error ? `SQLite 只读探测失败：${fallbackError.message}` : 'SQLite 文件损坏或不可读');
  } finally {
    if (fallbackDb) {
      try { fallbackDb.close(); } catch { /* ignore */ }
    }
  }
}

async function probePythonEngine(engine, targetReal, config = {}) {
  const pythonBin = config.python ?? join(projectRoot, '.venv', 'bin', 'python');
  const pythonFlags = Array.isArray(config.pythonArgs) && config.pythonArgs.length > 0
    ? config.pythonArgs
    : ['-E', '-s'];
  if (!existsSync(pythonBin)) {
    fail(503, 'python probe runtime unavailable');
  }
  const registry = getSharedActiveTasksRegistry();
  if (registry.isLocked()) {
    fail(423, 'database probe deferred during update safe window');
  }
  const taskId = `dbprobe-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  registry.begin({ id: taskId, kind: 'python_tool', label: `db-probe:${engine}` });
  try {
    const { stdout } = await execFileAsync(
      pythonBin,
      [
        ...pythonFlags,
        probeScriptPath,
        '--engine',
        engine,
        '--path',
        targetReal,
        '--max-tables',
        String(MAX_TABLES),
        '--max-columns',
        String(MAX_COLUMNS_PER_TABLE),
      ],
      {
        cwd: projectRoot,
        shell: false,
        timeout: PYTHON_TIMEOUT_MS,
        maxBuffer: PYTHON_MAX_BUFFER,
        env: {
          PATH: process.env.PATH ?? '',
          HOME: process.env.HOME ?? '',
          LANG: process.env.LANG ?? 'C.UTF-8',
          LC_ALL: process.env.LC_ALL ?? 'C.UTF-8',
          PYTHONDONTWRITEBYTECODE: '1',
          OMP_NUM_THREADS: '2',
          OPENBLAS_NUM_THREADS: '2',
          MKL_NUM_THREADS: '2',
          VECLIB_MAXIMUM_THREADS: '2',
          NUMEXPR_NUM_THREADS: '2',
        },
      },
    );
    const parsed = JSON.parse(stdout);
    if (!parsed || typeof parsed.engine !== 'string' || !Array.isArray(parsed.tables)) {
      fail(422, 'database probe returned invalid metadata');
    }
    registry.finish(taskId, 'completed');
    return {
      engine: parsed.engine,
      tables: parsed.tables,
      truncated: parsed.truncated === true,
      warnings: Array.isArray(parsed.warnings) ? parsed.warnings : [],
    };
  } catch (error) {
    registry.finish(taskId, 'failed');
    if (error instanceof ProbeRouteError) throw error;
    if (error?.code === 'ENOENT') {
      fail(503, 'python probe runtime unavailable');
    }
    if (error?.killed || error?.signal === 'SIGTERM' || error?.code === 'ETIMEDOUT') {
      fail(422, 'database probe timed out');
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
    fail(422, detail ? `只读探测失败：${detail}` : '数据库文件损坏、加密或无法只读解析');
  }
}

export function createDbProbeHandler(ctx, config = {}) {
  const trusted = new Set([
    'localhost',
    '127.0.0.1',
    '[::1]',
    ...(config.trustedHosts ?? []).map(item => String(item).toLowerCase()),
  ]);

  return async function handleDbProbe(req, res) {
    try {
      fence(req, trusted);
      const rawInput = req.method === 'GET' ? readQueryInput(req) : await readJsonBody(req);
      const workspaceId = validateWorkspaceId(rawInput.workspaceId);
      const { segments, engine } = validateRelativeDbPath(rawInput.path);

      const registry = ctx?.get?.('workspaceRegistry') ?? (() => {
        try {
          return ctx?.workspaceRegistry;
        } catch {
          return undefined;
        }
      })();
      if (!registry || typeof registry.get !== 'function') {
        fail(503, 'workspace registry unavailable');
      }
      const workspace = registry.get(workspaceId);
      if (!workspace || typeof workspace.path !== 'string' || !workspace.path) {
        fail(404, 'workspace not found');
      }

      const targetReal = await resolveSafeWorkspaceFile(workspace.path, segments);
      const result = engine === 'sqlite'
        ? await probeSqliteFile(targetReal)
        : await probePythonEngine(engine, targetReal, config);

      return send(res, 200, result);
    } catch (error) {
      if (error instanceof ProbeRouteError) {
        return send(res, error.status, { error: error.message }, error.headers);
      }
      return send(res, 500, { error: 'database probe failed' });
    }
  };
}

export function registerDbProbe(ctx, config = {}) {
  const prefix = (config.mountPrefix ?? '/thoughtdag').replace(/\/+$/, '');
  const path = `${prefix}/api/materials/db-probe`;
  const handler = createDbProbeHandler(ctx, config);
  ctx.effect(() => ctx.webServer.register({ kind: 'exact', path, handler }), 'research material db probe');
}
