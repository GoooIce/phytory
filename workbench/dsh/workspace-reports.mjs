/**
 * Host read-only Workspace Report Stage engine, preset query executor,
 * workspace artifact aggregator, and preset persistence routes (ADR-0016).
 *
 * Mounted under `/thoughtdag/api/workbench/reports/*` behind `fence()`:
 *   - `GET  /list?workspaceId=...`
 *   - `POST /query`
 *   - `POST /save-preset`
 *
 * Guarantees:
 *   - Strictly read-only execution (`PRAGMA query_only = ON` + `immutable=1`/WAL snapshot for SQLite;
 *     sanitized Python helper with `read_only=True` & `enable_external_access = false` for DuckDB/Parquet/CSV;
 *     loopback read-only forwarding with fail-closed normalization for domain pack sidecars).
 *   - Hard row cap `<= 500`, timeout cap `<= 10s`, zero shell execution (`shell: false`).
 *   - Non-blocking staleness detection via data file fingerprint (`mtimeMs:size`) without auto-rerunning queries.
 *   - Isolated from append-only ledgers (ADR-0002) and strictly domain-neutral (ADR-0008).
 */
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants, existsSync } from 'node:fs'
import { access, copyFile, lstat, mkdtemp, open, readdir, readFile, realpath, rm, stat } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { zstdDecompressSync } from 'node:zlib'
import {
  DEFAULT_REPORT_QUERY_ROWS,
  MAX_REPORT_QUERY_ROWS,
  REPORT_ID_RE,
  STAGE_ACTION_SCHEMA_VERSION,
  WORKSPACE_REPORT_STAGE_SCHEMA_VERSION,
  normalizeReportStageCard,
  validateReadOnlyReportSql,
  validateReportFilterValues,
  validateReportSlug,
  validateStageAction,
  validateWorkspaceLocalReportPreset,
} from '../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs'
import {
  buildSanitizedPythonEnv,
  getSharedActiveTasksRegistry,
  getSharedPackBindingsForPack,
  getSharedSidecarEndpoints,
} from './active-tasks-registry.mjs'
import { probePythonEngine, probeSqliteFile } from './db-probe.mjs'
import { getRegisteredDomainReportPresets } from './domain-extensions.mjs'
import { detectWorkspaceSignals } from './skills.mjs'
import {
  HostRouteError,
  failHostRoute as fail,
  fence,
  normalizeMountPrefix,
  readJsonBody as readHostJsonBody,
  resolveWorkspace,
  safeService,
  sendJson as send,
  trustedHostSet,
  validateWorkspaceId,
} from './host-utils.mjs'
import { deriveSnapshotFromTruth } from './phytory-index.mjs'
import { atomicWriteText, scanPhytoryTruth } from './phytory-store.mjs'

const execFileAsync = promisify(execFile)

const projectRoot = fileURLToPath(new URL('../../', import.meta.url))
const pythonQueryScriptPath = fileURLToPath(new URL('./workspace-reports.py', import.meta.url))

const MAX_QUERY_BODY_BYTES = 64 * 1024
const MAX_SAVE_BODY_BYTES = 128 * 1024
const MAX_PRESET_FILE_BYTES = 128 * 1024
const MAX_LOCAL_PRESETS = 50
const MAX_WAL_SNAPSHOT_BYTES = 128 * 1024 * 1024
const DEFAULT_PYTHON_TIMEOUT_MS = 10_000
const PYTHON_MAX_BUFFER = 4 * 1024 * 1024
const DEFAULT_CACHE_TTL_MS = 5 * 60 * 1000
const MAX_CACHE_ENTRIES = 128
const MAX_DISCOVERED_DBS = 6
const MAX_SCAN_DEPTH = 2
const MAX_SCAN_DIRS = 40
const MAX_SESSION_ARTIFACTS = 24
const MAX_SCANNED_SESSIONS = 12
const MAX_DISK_SESSION_BYTES = 4 * 1024 * 1024

const DISCOVERY_SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  '.venv',
  'dist',
  'build',
  '__pycache__',
  '.phytory',
  '.cache',
  '.next',
])

const PROBE_EXTENSIONS = new Set(['.sqlite', '.sqlite3', '.db', '.duckdb', '.parquet'])
const CHART_TOOL_NAMES = new Set([
  'emit_analysis_chart',
  'emit_publication_figure',
  'run_statistical_chart',
  'render_analysis_chart',
  'flint_chart',
  'flint_render_chart',
])
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1'])
const SESSION_LOG_RE = /^session(?:\.v(\d+))?\.jsonl(?:\.zstd?)?$/
const ZSTD_MAGIC = 4247762216 // 0xFD2FB528 LE

function toPosix(relPath) {
  return relPath.split(sep).join('/')
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function resolvePythonBin(config = {}) {
  if (typeof config.python === 'string' && config.python.trim()) return config.python.trim()
  if (typeof config.pythonBin === 'string' && config.pythonBin.trim()) return config.pythonBin.trim()
  if (typeof process.env.PHYTORY_PYTHON_BIN === 'string' && process.env.PHYTORY_PYTHON_BIN.trim()) {
    return process.env.PHYTORY_PYTHON_BIN.trim()
  }
  const venvPy = join(projectRoot, '.venv', 'bin', 'python')
  return existsSync(venvPy) ? venvPy : 'python3'
}

/**
 * Strict workspace file resolution rejecting symlinks and path traversal (matching db-probe.mjs).
 */
async function resolveStrictWorkspaceFile(workspacePath, relPath) {
  const wsStat = await stat(workspacePath).catch(() => null)
  if (!wsStat?.isDirectory()) {
    fail(404, 'workspace directory unavailable')
  }
  const workspaceReal = await realpath(workspacePath)
  const segments = relPath.split('/')
  let cur = workspaceReal
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i]
    if (!seg || seg === '.' || seg === '..' || seg.includes('\0') || seg.includes('\\')) {
      fail(400, 'invalid relative data path')
    }
    const next = resolve(cur, seg)
    if (next !== cur + sep + seg) {
      fail(403, 'invalid path segment')
    }
    let st
    try {
      st = await lstat(next)
    } catch (error) {
      if (error?.code === 'ENOENT') {
        fail(404, `data file not found: ${relPath}`)
      }
      throw error
    }
    if (st.isSymbolicLink()) {
      fail(403, 'symlink targets are not permitted')
    }
    if (i < segments.length - 1) {
      if (!st.isDirectory()) fail(400, 'parent path is not a directory')
    } else if (!st.isFile()) {
      fail(400, 'target is not a regular file')
    }
    cur = next
  }
  const targetReal = await realpath(cur)
  if (!targetReal.startsWith(workspaceReal + sep)) {
    fail(403, 'target escapes workspace')
  }
  const fileStat = await stat(targetReal)
  return { targetReal, workspaceReal, fileStat }
}

/**
 * Compute deterministic fingerprint (`mtimeMs:size`, plus SQLite `-wal` if present).
 */
async function computeDataFileFingerprint(targetReal, engine) {
  const mainStat = await stat(targetReal)
  let fp = `${Math.trunc(mainStat.mtimeMs)}:${mainStat.size}`
  if (engine === 'sqlite') {
    const walStat = await lstat(`${targetReal}-wal`).catch(() => null)
    if (walStat && walStat.isFile() && !walStat.isSymbolicLink() && walStat.size > 0) {
      fp += `|wal:${Math.trunc(walStat.mtimeMs)}:${walStat.size}`
    }
  }
  return fp
}

/**
 * Rewrite named `:key` / `$key` parameters (outside SQL string literals / identifiers)
 * into positional `?` placeholders for SQLite `DatabaseSync`.
 */
export function rewriteSqlNamedParamsForSqlite(sql, filterValues = {}) {
  let out = ''
  const boundValues = []
  let i = 0
  const n = sql.length

  while (i < n) {
    const ch = sql[i]
    const next = i + 1 < n ? sql[i + 1] : ''

    if (ch === '\'' || ch === '"' || ch === '`') {
      const quote = ch
      let end = i + 1
      while (end < n) {
        if (sql[end] === quote) {
          if (sql[end + 1] === quote) {
            end += 2
            continue
          }
          end += 1
          break
        }
        end += 1
      }
      out += sql.slice(i, end)
      i = end
      continue
    }

    if (ch === '[') {
      const close = sql.indexOf(']', i + 1)
      if (close !== -1) {
        out += sql.slice(i, close + 1)
        i = close + 1
        continue
      }
    }

    if (ch === ':' && next === ':') {
      out += '::'
      i += 2
      continue
    }

    if ((ch === ':' || ch === '$') && /[A-Za-z_]/.test(next)) {
      let end = i + 2
      while (end < n && /[A-Za-z0-9_]/.test(sql[end])) end += 1
      const paramName = sql.slice(i + 1, end)
      out += '?'
      const rawVal = Object.hasOwn(filterValues, paramName) ? filterValues[paramName] : null
      if (rawVal === undefined || rawVal === null) {
        boundValues.push(null)
      } else if (typeof rawVal === 'boolean') {
        boundValues.push(rawVal ? 1 : 0)
      } else {
        boundValues.push(rawVal)
      }
      i = end
      continue
    }

    out += ch
    i += 1
  }

  return { sql: out, boundValues }
}

function normalizeSqliteCell(value) {
  if (value === null || value === undefined) return null
  if (typeof value === 'bigint') {
    const num = Number(value)
    return Number.isSafeInteger(num) ? num : value.toString()
  }
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'boolean' || typeof value === 'string') return value
  if (value instanceof Uint8Array) return Buffer.from(value).toString('hex')
  return String(value)
}

function isSqliteReadonlyError(error) {
  const errcode = typeof error?.errcode === 'number' ? error.errcode : null
  if (errcode === 8 || errcode === 14) return true
  const msg = String(error?.message ?? error ?? '').toLowerCase()
  return (
    msg.includes('readonly')
    || msg.includes('attempt to write a readonly database')
    || msg.includes('unable to open database file')
    || msg.includes('cantopen')
  )
}

function runSqlitePreparedQuery(db, sql, filterValues, maxRows, warnings) {
  db.exec('PRAGMA query_only = ON')
  const { sql: rewrittenSql, boundValues } = rewriteSqlNamedParamsForSqlite(sql, filterValues)
  const wrappedSql = `SELECT * FROM (${rewrittenSql}) AS _phytory_report_subq LIMIT ?`
  const stmt = db.prepare(wrappedSql)
  const rawRows = stmt.all(...boundValues, maxRows + 1)
  const truncated = rawRows.length > maxRows
  const sliced = rawRows.slice(0, maxRows)

  let columns = []
  if (typeof stmt.columns === 'function') {
    try {
      columns = stmt.columns().map((c) => String(c.name))
    } catch {
      columns = []
    }
  }
  if (columns.length === 0 && sliced.length > 0 && isPlainObject(sliced[0])) {
    columns = Object.keys(sliced[0])
  }

  const rows = sliced.map((raw) => {
    const rowObj = {}
    for (const col of columns) {
      rowObj[col] = normalizeSqliteCell(raw[col])
    }
    return rowObj
  })
  if (truncated) {
    warnings.push(`结果超过 ${maxRows} 行上限，已截断`)
  }
  return {
    engine: 'sqlite',
    columns,
    rows,
    rowCount: rows.length,
    truncated,
    warnings,
  }
}

async function querySqliteFile(targetReal, sql, filterValues, maxRows) {
  const fileStat = await stat(targetReal)
  const walPath = `${targetReal}-wal`
  const shmPath = `${targetReal}-shm`
  const walLstat = await lstat(walPath).catch((err) => (err?.code === 'ENOENT' ? null : Promise.reject(err)))
  if (walLstat && (walLstat.isSymbolicLink() || !walLstat.isFile())) {
    fail(403, 'symlink targets are not permitted')
  }
  const shmLstat = await lstat(shmPath).catch((err) => (err?.code === 'ENOENT' ? null : Promise.reject(err)))
  if (shmLstat && (shmLstat.isSymbolicLink() || !shmLstat.isFile())) {
    fail(403, 'symlink targets are not permitted')
  }

  if (fileStat.size === 0) {
    return {
      engine: 'sqlite',
      columns: [],
      rows: [],
      rowCount: 0,
      truncated: false,
      warnings: ['数据库文件为空（0 字节）'],
    }
  }

  const hasNonEmptyWal = Boolean(walLstat && walLstat.size > 0)
  const immutableUrl = `${pathToFileURL(targetReal).href}?immutable=1`
  const warnings = []

  if (!hasNonEmptyWal) {
    let db
    try {
      db = new DatabaseSync(immutableUrl, { readOnly: true })
      return runSqlitePreparedQuery(db, sql, filterValues, maxRows, warnings)
    } catch (error) {
      if (error instanceof HostRouteError) throw error
      fail(422, error instanceof Error ? `SQLite 只读查询失败：${error.message}` : 'SQLite 只读查询失败')
    } finally {
      if (db) {
        try { db.close() } catch { /* ignore */ }
      }
    }
  }

  const dirWritable = await access(dirname(targetReal), constants.W_OK).then(() => true, () => false)
  if (dirWritable && fileStat.size + walLstat.size <= MAX_WAL_SNAPSHOT_BYTES) {
    const snapDir = await mkdtemp(join(tmpdir(), 'dsh-report-wal-'))
    const snapDbPath = join(snapDir, basename(targetReal))
    let db
    try {
      await copyFile(targetReal, snapDbPath)
      await copyFile(walPath, `${snapDbPath}-wal`)
      db = new DatabaseSync(snapDbPath, { readOnly: true })
      return runSqlitePreparedQuery(db, sql, filterValues, maxRows, warnings)
    } catch (error) {
      if (error instanceof HostRouteError) throw error
      if (isSqliteReadonlyError(error)) {
        warnings.push('检测到未合并 WAL 且无法生成只读副本，仅读取主库快照')
        let fallbackDb
        try {
          fallbackDb = new DatabaseSync(immutableUrl, { readOnly: true })
          return runSqlitePreparedQuery(fallbackDb, sql, filterValues, maxRows, warnings)
        } catch (fallbackErr) {
          if (fallbackErr instanceof HostRouteError) throw fallbackErr
          fail(422, fallbackErr instanceof Error ? `SQLite 只读查询失败：${fallbackErr.message}` : 'SQLite 只读查询失败')
        } finally {
          if (fallbackDb) {
            try { fallbackDb.close() } catch { /* ignore */ }
          }
        }
      }
      fail(422, error instanceof Error ? `SQLite 只读查询失败：${error.message}` : 'SQLite 只读查询失败')
    } finally {
      if (db) {
        try { db.close() } catch { /* ignore */ }
      }
      await rm(snapDir, { recursive: true, force: true }).catch(() => {})
    }
  }

  warnings.push(
    dirWritable
      ? '检测到未合并 WAL 且体积超过只读快照上限，仅读取主库快照'
      : '检测到未合并 WAL 且目录不可写，仅读取主库快照',
  )
  let fallbackDb
  try {
    fallbackDb = new DatabaseSync(immutableUrl, { readOnly: true })
    return runSqlitePreparedQuery(fallbackDb, sql, filterValues, maxRows, warnings)
  } catch (fallbackErr) {
    if (fallbackErr instanceof HostRouteError) throw fallbackErr
    fail(422, fallbackErr instanceof Error ? `SQLite 只读查询失败：${fallbackErr.message}` : 'SQLite 只读查询失败')
  } finally {
    if (fallbackDb) {
      try { fallbackDb.close() } catch { /* ignore */ }
    }
  }
}

async function queryPythonFile(engine, targetReal, sql, filterValues, maxRows, config = {}) {
  const execFileFn = typeof config.execFileFn === 'function' ? config.execFileFn : execFileAsync
  const pythonBin = resolvePythonBin(config)
  const pythonFlags = Array.isArray(config.pythonArgs) && config.pythonArgs.length > 0
    ? config.pythonArgs
    : ['-E', '-s']
  const timeoutMs = Math.min(
    DEFAULT_PYTHON_TIMEOUT_MS,
    Number.isFinite(config.pythonTimeoutMs) && config.pythonTimeoutMs > 0
      ? Math.floor(config.pythonTimeoutMs)
      : DEFAULT_PYTHON_TIMEOUT_MS,
  )

  if (typeof config.execFileFn !== 'function' && pythonBin !== 'python3' && !existsSync(pythonBin)) {
    fail(503, 'python report query runtime unavailable')
  }

  const registry = getSharedActiveTasksRegistry()
  const taskId = `report-query-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`
  registry.begin({ id: taskId, kind: 'python_tool', label: `workspace-report:${engine}` })
  try {
    const { stdout } = await execFileFn(
      pythonBin,
      [
        ...pythonFlags,
        pythonQueryScriptPath,
        '--engine',
        engine,
        '--path',
        targetReal,
        '--sql',
        sql,
        '--params-json',
        JSON.stringify(filterValues ?? {}),
        '--max-rows',
        String(Math.min(maxRows, MAX_REPORT_QUERY_ROWS)),
      ],
      {
        cwd: projectRoot,
        shell: false,
        timeout: timeoutMs,
        maxBuffer: PYTHON_MAX_BUFFER,
        env: buildSanitizedPythonEnv(config.pythonEnv),
      },
    )
    const parsed = JSON.parse(stdout)
    if (!parsed || !Array.isArray(parsed.columns) || !Array.isArray(parsed.rows)) {
      fail(422, 'report query helper returned invalid payload')
    }
    const cappedRows = parsed.rows.slice(0, Math.min(maxRows, MAX_REPORT_QUERY_ROWS))
    const truncated = parsed.truncated === true || parsed.rows.length > cappedRows.length
    registry.finish(taskId, 'completed')
    return {
      engine: parsed.engine || engine,
      columns: parsed.columns.map(String),
      rows: cappedRows,
      rowCount: cappedRows.length,
      truncated,
      warnings: Array.isArray(parsed.warnings) ? parsed.warnings.map(String) : [],
    }
  } catch (error) {
    registry.finish(taskId, 'failed')
    if (error instanceof HostRouteError) throw error
    if (error?.code === 'ENOENT') {
      fail(503, 'python report query runtime unavailable')
    }
    if (error?.killed || error?.signal === 'SIGTERM' || error?.code === 'ETIMEDOUT') {
      fail(422, 'report query timed out')
    }
    let detail = ''
    if (typeof error?.stdout === 'string' && error.stdout.trim()) {
      try {
        const parsedErr = JSON.parse(error.stdout)
        if (typeof parsedErr?.error === 'string') detail = parsedErr.error
      } catch {
        detail = error.stdout.trim()
      }
    }
    if (!detail && typeof error?.stderr === 'string' && error.stderr.trim()) {
      detail = error.stderr.trim()
    }
    fail(422, detail ? `只读报表查询失败：${detail}` : '只读报表查询执行失败')
  }
}

/**
 * Load and validate workspace `.phytory/reports/*.json` presets without mutating anything.
 */
async function loadWorkspaceLocalPresets(workspacePath) {
  const presets = []
  const warnings = []
  const wsReal = await realpath(workspacePath).catch(() => null)
  if (!wsReal) return { presets, warnings }

  const phytoryDir = join(wsReal, '.phytory')
  const phytoryLst = await lstat(phytoryDir).catch(() => null)
  if (!phytoryLst || phytoryLst.isSymbolicLink() || !phytoryLst.isDirectory()) {
    return { presets, warnings }
  }

  const reportsDir = join(phytoryDir, 'reports')
  const reportsLst = await lstat(reportsDir).catch(() => null)
  if (!reportsLst || reportsLst.isSymbolicLink() || !reportsLst.isDirectory()) {
    return { presets, warnings }
  }

  const entries = await readdir(reportsDir, { withFileTypes: true }).catch(() => [])
  const jsonFiles = entries
    .filter((e) => e.isFile() && !e.isSymbolicLink() && e.name.endsWith('.json'))
    .map((e) => e.name)
    .sort()
    .slice(0, MAX_LOCAL_PRESETS)

  const seenIds = new Set()
  for (const fileName of jsonFiles) {
    const absPath = join(reportsDir, fileName)
    const relPath = `.phytory/reports/${fileName}`
    const st = await lstat(absPath).catch(() => null)
    if (!st || st.isSymbolicLink() || !st.isFile() || st.size > MAX_PRESET_FILE_BYTES) {
      warnings.push(`跳过无效或过大的报表配置：${relPath}`)
      continue
    }
    let parsed
    try {
      parsed = JSON.parse(await readFile(absPath, 'utf8'))
    } catch {
      warnings.push(`报表配置 JSON 解析失败：${relPath}`)
      continue
    }
    const slugFallback = fileName.slice(0, -'.json'.length)
    const candidate = isPlainObject(parsed) && !parsed.id
      ? { ...parsed, id: slugFallback }
      : parsed
    const check = validateWorkspaceLocalReportPreset(candidate)
    if (!check.ok) {
      warnings.push(`报表配置未通过校验（${relPath}）：${check.error}`)
      continue
    }
    if (seenIds.has(check.preset.id)) {
      warnings.push(`重复的本地预设报表 ID（${relPath}）：${check.preset.id}`)
      continue
    }
    seenIds.add(check.preset.id)
    presets.push({
      ...check.preset,
      presetPath: relPath,
    })
  }

  return { presets, warnings }
}

/**
 * Shallow bounded scan for `.sqlite/.sqlite3/.db/.duckdb/.parquet` files when a workspace
 * has no `.phytory/reports/*.json` presets yet.
 */
async function discoverWorkspaceDataFiles(workspacePath) {
  const wsReal = await realpath(workspacePath).catch(() => null)
  if (!wsReal) return []

  const discovered = []
  const queue = [{ dir: wsReal, depth: 0 }]
  let visitedDirs = 0

  while (queue.length > 0 && discovered.length < MAX_DISCOVERED_DBS && visitedDirs < MAX_SCAN_DIRS) {
    const { dir, depth } = queue.shift()
    visitedDirs += 1
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))

    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue
      if (entry.isDirectory()) {
        if (depth < MAX_SCAN_DEPTH && !DISCOVERY_SKIP_DIRS.has(entry.name) && !entry.name.startsWith('.')) {
          queue.push({ dir: join(dir, entry.name), depth: depth + 1 })
        }
        continue
      }
      if (!entry.isFile()) continue
      const ext = extname(entry.name).toLowerCase()
      if (!PROBE_EXTENSIONS.has(ext)) continue
      const absPath = join(dir, entry.name)
      const relPath = toPosix(relative(wsReal, absPath))
      const engine = ext === '.duckdb' ? 'duckdb' : ext === '.parquet' ? 'parquet' : 'sqlite'
      discovered.push({ absPath, relPath, engine })
      if (discovered.length >= MAX_DISCOVERED_DBS) break
    }
  }

  return discovered
}

async function buildDbProbeCards(workspacePath, config, warnings) {
  const files = await discoverWorkspaceDataFiles(workspacePath)
  const cards = []
  for (const item of files) {
    try {
      const fingerprint = await computeDataFileFingerprint(item.absPath, item.engine)
      const probe = item.engine === 'sqlite'
        ? await probeSqliteFile(item.absPath)
        : await probePythonEngine(item.engine, item.absPath, config)
      const tableRows = (probe.tables || []).slice(0, 50).map((t) => ({
        table: t.name,
        kind: t.kind,
        rows: t.rowCount ?? '-',
        columns: (t.columns || []).slice(0, 8).map((c) => `${c.name}:${c.type}`).join(', '),
      }))
      const totalTables = probe.tables?.length ?? 0
      const summaryLines = [
        `文件：\`${item.relPath}\`（${probe.engine}）`,
        `发现 ${totalTables} 个数据表/视图${probe.truncated ? '（已截断）' : ''}。`,
      ]
      if (Array.isArray(probe.warnings) && probe.warnings.length > 0) {
        summaryLines.push(`提示：${probe.warnings.slice(0, 2).join('；')}`)
      }
      const slug = item.relPath.replace(/[^a-zA-Z0-9._-]+/g, '-').slice(0, 96)
      const card = normalizeReportStageCard({
        id: `db-probe:${slug}`,
        kind: 'db_probe',
        title: `${basename(item.relPath)} 数据结构概览`,
        badge: `${probe.engine.toUpperCase()} 只读概览`,
        source: 'db_probe',
        fingerprint,
        stale: false,
        blocks: [
          { id: 'summary-1', kind: 'summary', title: '库表概览', markdown: summaryLines.join('\n') },
          ...(tableRows.length > 0
            ? [{ id: 'table-1', kind: 'table', title: '数据表清单', payload: { columns: ['table', 'kind', 'rows', 'columns'], rows: tableRows } }]
            : []),
        ],
        table: {
          columns: ['table', 'kind', 'rows', 'columns'],
          rows: tableRows,
          totalRows: tableRows.length,
          truncated: Boolean(probe.truncated),
        },
        provenance: {
          sourcePath: item.relPath,
          engine: probe.engine,
        },
      })
      if (card) cards.push(card)
    } catch (error) {
      warnings.push(`自动探测数据文件失败（${item.relPath}）：${error instanceof Error ? error.message : String(error)}`)
    }
  }
  return cards
}

async function buildWorkspaceProgressCard(workspaceId, workspacePath) {
  const phytoryDir = join(workspacePath, '.phytory')
  const lst = await lstat(phytoryDir).catch(() => null)
  if (!lst || lst.isSymbolicLink() || !lst.isDirectory()) return null

  const truth = await scanPhytoryTruth(workspacePath).catch(() => null)
  if (!truth) return null
  const snapshot = deriveSnapshotFromTruth(workspaceId, truth, null)

  const stateCounts = {}
  for (const item of snapshot.workItems) {
    stateCounts[item.state] = (stateCounts[item.state] ?? 0) + 1
  }
  const byId = new Map(snapshot.workItems.map((item) => [item.id, item]))
  const frontierItems = snapshot.frontierIds
    .map((id) => byId.get(id))
    .filter(Boolean)
    .slice(0, 20)

  const countParts = Object.entries(stateCounts)
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([state, count]) => `${state}: ${count}`)
  const summaryMarkdown = [
    `共 ${snapshot.workItems.length} 项工作项，当前前沿（Frontier）${snapshot.frontierIds.length} 项，待关注 ${snapshot.attentionIds.length} 项，交付产物 ${snapshot.artifacts.length} 份。`,
    ...(countParts.length > 0 ? [`状态分布：${countParts.join(' · ')}`] : []),
  ].join('\n')

  const blocks = [
    {
      id: 'progress-summary',
      kind: 'summary',
      title: '工作区工作项概览',
      markdown: summaryMarkdown,
    },
  ]

  if (frontierItems.length > 0) {
    blocks.push({
      id: 'progress-frontier',
      kind: 'checklist',
      title: '当前前沿工作项',
      payload: {
        items: frontierItems.map((item) => ({
          id: item.id,
          label: `[${item.id}] ${item.title} (${item.kind} · ${item.state})`,
          checked: item.state === 'done' || item.state === 'closed',
        })),
      },
    })
  }

  if (snapshot.artifacts.length > 0) {
    const recentArtifacts = [...snapshot.artifacts]
      .sort((a, b) => (b.mtimeMs ?? 0) - (a.mtimeMs ?? 0))
      .slice(0, 10)
    blocks.push({
      id: 'progress-delivery',
      kind: 'delivery_brief',
      title: '近期交付产物',
      markdown: recentArtifacts
        .map((art) => `- ${art.title}（${art.category} · \`${art.relativePath}\`）`)
        .join('\n'),
      payload: {
        artifacts: recentArtifacts.map((art) => ({
          id: art.id,
          category: art.category,
          title: art.title,
          relativePath: art.relativePath,
        })),
      },
    })
  }

  const frontierSet = new Set(snapshot.frontierIds)
  const tableRows = snapshot.workItems.slice(0, 50).map((item) => ({
    id: item.id,
    kind: item.kind,
    title: item.title,
    state: item.state,
    frontier: frontierSet.has(item.id) ? 'yes' : 'no',
  }))

  const fpSeed = [
    ...snapshot.workItems.map((w) => `${w.id}:${w.etag}`),
    ...snapshot.artifacts.map((a) => `${a.id}:${Math.trunc(a.mtimeMs ?? 0)}`),
  ].sort().join('|')
  const fingerprint = createHash('sha256').update(fpSeed || 'empty').digest('hex').slice(0, 16)

  return normalizeReportStageCard({
    id: 'workspace-progress',
    kind: 'workspace_progress',
    title: '工作区工作项与交付进度',
    badge: '工作区进度',
    source: 'phytory_work',
    fingerprint,
    stale: false,
    blocks,
    table: {
      columns: ['id', 'kind', 'title', 'state', 'frontier'],
      rows: tableRows,
      totalRows: snapshot.workItems.length,
      truncated: snapshot.workItems.length > tableRows.length,
    },
    provenance: {
      workItemCount: snapshot.workItems.length,
      frontierCount: snapshot.frontierIds.length,
      artifactCount: snapshot.artifacts.length,
      initialized: Boolean(snapshot.initialized),
    },
  })
}

// --- Session artifact extraction (live ctx.sessions + optional durable disk sessions) ---

function scanZstdFrames(buffer) {
  const frames = []
  let offset = 0
  while (offset < buffer.length) {
    const start = offset
    if (buffer.length - offset < 4) break
    if (buffer.readUInt32LE(offset) !== ZSTD_MAGIC) return { frames }
    offset += 4
    if (offset === buffer.length) break
    const descriptor = buffer.readUInt8(offset)
    offset += 1
    const contentSizeFlag = descriptor >>> 6
    const singleSegment = (descriptor & 32) !== 0
    const checksum = (descriptor & 4) !== 0
    const dictionaryFlag = descriptor & 3
    const dictionaryBytes = dictionaryFlag === 3 ? 4 : dictionaryFlag
    const contentSizeBytes = contentSizeFlag === 0 ? (singleSegment ? 1 : 0) : 1 << contentSizeFlag
    const remainingHeaderBytes = (singleSegment ? 0 : 1) + dictionaryBytes + contentSizeBytes
    if (buffer.length - offset < remainingHeaderBytes) break
    offset += remainingHeaderBytes
    for (;;) {
      if (buffer.length - offset < 3) return { frames }
      const blockHeader = buffer.readUIntLE(offset, 3)
      offset += 3
      const lastBlock = (blockHeader & 1) !== 0
      const blockType = (blockHeader >>> 1) & 3
      const blockSize = blockHeader >>> 3
      const payloadBytes = blockType === 1 ? 1 : blockSize
      if (buffer.length - offset < payloadBytes) return { frames }
      offset += payloadBytes
      if (lastBlock) break
    }
    if (checksum) {
      if (buffer.length - offset < 4) return { frames }
      offset += 4
    }
    frames.push({ start, end: offset })
  }
  return { frames }
}

function decodeSessionFileText(rawBuf, fileName) {
  if (!fileName.endsWith('.zst') && !fileName.endsWith('.zstd')) {
    return rawBuf.toString('utf8')
  }
  try {
    const { frames } = scanZstdFrames(rawBuf)
    if (frames.length === 0) return ''
    const parts = []
    for (const { start, end } of frames) {
      parts.push(zstdDecompressSync(rawBuf.subarray(start, end)))
    }
    return Buffer.concat(parts).toString('utf8')
  } catch {
    return ''
  }
}

function extractTextFromContent(content) {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    const parts = []
    for (const item of content) {
      if (typeof item === 'string') parts.push(item)
      else if (isPlainObject(item)) {
        if (typeof item.text === 'string') parts.push(item.text)
        else if (typeof item.content === 'string') parts.push(item.content)
        else if (Array.isArray(item.content)) {
          const inner = extractTextFromContent(item.content)
          if (inner) parts.push(inner)
        }
      }
    }
    return parts.join('\n')
  }
  if (isPlainObject(content)) {
    if (typeof content.text === 'string') return content.text
    if (content.content !== undefined) return extractTextFromContent(content.content)
  }
  return ''
}

function tryParseJsonObject(raw) {
  if (isPlainObject(raw)) return raw
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed || !trimmed.startsWith('{')) return null
  try {
    const parsed = JSON.parse(trimmed)
    return isPlainObject(parsed) ? parsed : null
  } catch {
    return null
  }
}

function extractToolOutputsFromEvents(events) {
  const callNameById = new Map()
  const results = []

  for (let idx = 0; idx < events.length; idx += 1) {
    const ev = events[idx]
    if (!isPlainObject(ev)) continue
    const type = typeof ev.type === 'string' ? ev.type : ''
    const data = isPlainObject(ev.data) ? ev.data : ev
    const seq = typeof ev.seq === 'number' ? ev.seq : idx + 1

    if (type === 'tool/call' || type === 'tool_call' || type === 'tool/use' || type === 'tool_use') {
      const name = String(data.name ?? data.tool ?? data.toolName ?? data.message?.name ?? '')
      const callId = data.callId ?? data.id ?? data.tool_use_id ?? data.message?.source?.callId
      if (callId && name) callNameById.set(String(callId), name)
      continue
    }

    if (type === 'assistant/message' || type === 'assistant_message') {
      const blocks = data.message?.content ?? data.content
      if (Array.isArray(blocks)) {
        for (const block of blocks) {
          if (isPlainObject(block) && (block.type === 'tool_use' || block.type === 'tool-call')) {
            const callId = block.id ?? block.callId
            const name = block.name ?? block.tool
            if (callId && name) callNameById.set(String(callId), String(name))
          }
        }
      }
      continue
    }

    if (type === 'tool/result' || type === 'tool_result') {
      const msg = isPlainObject(data.message) ? data.message : null
      const callId = data.callId ?? data.tool_use_id ?? msg?.source?.callId
      const isError = data.isError === true || data.is_error === true || msg?.isError === true || data.error !== undefined
      if (isError) continue

      const directName = data.name ?? data.tool ?? data.toolName
      const toolName = directName
        ? String(directName)
        : (callId && callNameById.has(String(callId)) ? callNameById.get(String(callId)) : '')

      let rawPayload = data.output ?? data.result ?? null
      if (rawPayload === null) {
        const msgContent = msg?.content ?? data.content
        if (Array.isArray(msgContent)) {
          for (const block of msgContent) {
            if (isPlainObject(block) && block.type === 'tool_result') {
              if (block.is_error === true || block.isError === true) {
                rawPayload = null
                break
              }
              const extracted = extractTextFromContent(block.content)
              if (extracted) {
                rawPayload = extracted
                break
              }
            }
          }
        }
        if (rawPayload === null) {
          const text = extractTextFromContent(msgContent)
          if (text) rawPayload = text
        }
      }

      const parsed = tryParseJsonObject(rawPayload)
      if (!parsed) continue
      results.push({ toolName, payload: parsed, seq })
    }
  }

  return results
}

function normalizePathForCompare(p) {
  if (typeof p !== 'string' || !p.trim()) return ''
  return resolve(p.trim()).replace(/\/+$/, '')
}

async function normalizeRealPathForCompare(p) {
  if (typeof p !== 'string' || !p.trim()) return ''
  try {
    return (await realpath(p.trim())).replace(/\/+$/, '')
  } catch {
    return normalizePathForCompare(p)
  }
}

async function collectSessionSources(ctx, workspacePath, config = {}) {
  const workspaceTarget = workspacePath ? await normalizeRealPathForCompare(workspacePath) : null
  const collected = []
  const seenIds = new Set()

  // 1. Live in-memory sessions from ctx.sessions
  const sessionsSvc = safeService(ctx, 'sessions')
  if (sessionsSvc) {
    let list = []
    if (typeof sessionsSvc.list === 'function') {
      try {
        const rawList = sessionsSvc.list()
        if (Array.isArray(rawList)) list = rawList
      } catch { /* ignore */ }
    }
    for (const item of list) {
      if (!item || typeof item.id !== 'string' || seenIds.has(item.id)) continue
      const live = typeof sessionsSvc.get === 'function'
        ? (sessionsSvc.get(item.id) ?? item)
        : (typeof sessionsSvc.sessionOf === 'function' ? (sessionsSvc.sessionOf(item.id) ?? item) : item)
      const cwd = live?.cwd ?? live?.workingDirectory ?? live?.meta?.cwd ?? live?.header?.meta?.cwd ?? item?.cwd
      if (workspaceTarget) {
        const sessionCwd = await normalizeRealPathForCompare(cwd)
        if (!sessionCwd || sessionCwd !== workspaceTarget) continue
      }
      const events = typeof live?.snapshotEvents === 'function'
        ? live.snapshotEvents()
        : (Array.isArray(live?.events) ? live.events : [])
      const updatedAt = Number(live?.updatedAt ?? live?.mtime ?? item?.updatedAt ?? item?.mtime ?? Date.now())
      seenIds.add(item.id)
      collected.push({ id: item.id, cwd: cwd || null, events, updatedAt })
    }
  }

  // 2. Durable disk sessions (when dshHome is configured)
  const dshHome = typeof config.dshHome === 'string' && config.dshHome.trim() ? config.dshHome.trim() : null
  if (dshHome) {
    const sessionsRoot = join(dshHome, 'sessions')
    const wsDirs = await readdir(sessionsRoot, { withFileTypes: true }).catch(() => [])
    const candidates = []
    for (const wsDir of wsDirs) {
      if (!wsDir.isDirectory() || wsDir.isSymbolicLink()) continue
      const sDirs = await readdir(join(sessionsRoot, wsDir.name), { withFileTypes: true }).catch(() => [])
      for (const sDir of sDirs) {
        if (!sDir.isDirectory() || sDir.isSymbolicLink()) continue
        const files = await readdir(join(sessionsRoot, wsDir.name, sDir.name)).catch(() => [])
        const best = files
          .map((n) => ({ n, m: SESSION_LOG_RE.exec(n) }))
          .filter((x) => x.m !== null)
          .sort((a, b) => Number(b.m[1] ?? 0) - Number(a.m[1] ?? 0))[0]
        if (!best) continue
        const logPath = join(sessionsRoot, wsDir.name, sDir.name, best.n)
        const st = await stat(logPath).catch(() => null)
        if (!st || !st.isFile() || st.size === 0 || st.size > MAX_DISK_SESSION_BYTES) continue
        candidates.push({ sessionDir: sDir.name, logPath, fileName: best.n, mtime: st.mtimeMs })
      }
    }
    candidates.sort((a, b) => b.mtime - a.mtime)
    for (const cand of candidates.slice(0, MAX_SCANNED_SESSIONS * 2)) {
      if (collected.length >= MAX_SCANNED_SESSIONS) break
      const rawBuf = await readFile(cand.logPath).catch(() => null)
      if (!rawBuf) continue
      const text = decodeSessionFileText(rawBuf, cand.fileName)
      if (!text) continue
      const events = []
      let sessionId = cand.sessionDir
      let sessionCwd = null
      for (const line of text.split('\n')) {
        if (!line.trim()) continue
        try {
          const obj = JSON.parse(line)
          if (obj.type === 'session') {
            if (typeof obj.id === 'string' && obj.id) sessionId = obj.id
            if (typeof obj.cwd === 'string' && obj.cwd) sessionCwd = obj.cwd
            else if (typeof obj.meta?.cwd === 'string') sessionCwd = obj.meta.cwd
          } else {
            events.push(obj)
          }
        } catch { /* ignore partial tail */ }
      }
      if (seenIds.has(sessionId)) continue
      if (workspaceTarget) {
        const normalizedCwd = await normalizeRealPathForCompare(sessionCwd)
        if (!normalizedCwd || normalizedCwd !== workspaceTarget) continue
      }
      seenIds.add(sessionId)
      collected.push({ id: sessionId, cwd: sessionCwd, events, updatedAt: cand.mtime })
    }
  }

  collected.sort((a, b) => b.updatedAt - a.updatedAt)
  return collected.slice(0, MAX_SCANNED_SESSIONS)
}

async function extractHistoricalSessionArtifacts(ctx, workspacePath, config = {}) {
  const sessions = await collectSessionSources(ctx, workspacePath, config)
  const cardsById = new Map()

  for (const session of sessions) {
    const toolOutputs = extractToolOutputsFromEvents(session.events)
    for (const { toolName, payload, seq } of toolOutputs) {
      // 1. analysis-chart/1 from emit_analysis_chart / run_statistical_chart
      const isChartPayload = payload.schema_version === 'analysis-chart/1'
      if (isChartPayload || (CHART_TOOL_NAMES.has(toolName) && isPlainObject(payload.chart) && payload.chart.schema_version === 'analysis-chart/1')) {
        const chartObj = isChartPayload ? payload : payload.chart
        const rawChartId = typeof chartObj.id === 'string' && chartObj.id.trim()
          ? chartObj.id.trim()
          : `${session.id}-chart-${seq}`
        const cardId = `artifact:${rawChartId}`.replace(/[^a-zA-Z0-9._:-]+/g, '-').slice(0, 128)
        const title = typeof chartObj.title === 'string' && chartObj.title.trim()
          ? chartObj.title.trim()
          : `${chartObj.flint_spec?.chart_spec?.chartType || '统计图表'}`
        const card = normalizeReportStageCard({
          id: cardId,
          kind: 'artifact',
          title,
          ...(typeof chartObj.subtitle === 'string' && chartObj.subtitle.trim() ? { subtitle: chartObj.subtitle.trim() } : {}),
          badge: toolName === 'run_statistical_chart' ? '统计模型图表' : '会话图表产物',
          source: 'session_artifact',
          stale: false,
          blocks: [{ id: 'chart-1', kind: 'chart', title, payload: chartObj }],
          chart: chartObj,
          provenance: {
            sessionId: session.id,
            toolName: toolName || 'emit_analysis_chart',
            seq,
            ...(isPlainObject(chartObj.provenance) ? chartObj.provenance : {}),
          },
          updatedAt: session.updatedAt,
        })
        if (card) cardsById.set(card.id, card)
        continue
      }

      // 2. stage-action/1 emit_composed_report from emit_stage_action
      if (
        (toolName === 'emit_stage_action' || payload.schema_version === STAGE_ACTION_SCHEMA_VERSION)
        && payload.action === 'emit_composed_report'
        && isPlainObject(payload.report)
      ) {
        const validated = validateStageAction({
          action: 'emit_composed_report',
          report: payload.report,
        })
        if (!validated.ok) continue
        const report = validated.action.report
        const rawReportId = report.id || `${session.id}-composed-${seq}`
        const cardId = `artifact:${rawReportId}`.replace(/[^a-zA-Z0-9._:-]+/g, '-').slice(0, 128)
        const card = normalizeReportStageCard({
          id: cardId,
          kind: 'artifact',
          title: report.title,
          ...(report.subtitle ? { subtitle: report.subtitle } : {}),
          badge: report.badge || '会话组合视图',
          source: 'session_artifact',
          stale: false,
          blocks: report.blocks,
          ...(report.chart ? { chart: report.chart } : {}),
          ...(report.table ? { table: report.table } : {}),
          provenance: {
            sessionId: session.id,
            toolName: 'emit_stage_action',
            seq,
            ...(report.provenance ?? {}),
          },
          updatedAt: session.updatedAt,
        })
        if (card) cardsById.set(card.id, card)
      }
    }
  }

  return [...cardsById.values()]
    .sort((a, b) => Number(b.updatedAt ?? 0) - Number(a.updatedAt ?? 0))
    .slice(0, MAX_SESSION_ARTIFACTS)
}

function buildFlintChartFromQueryResult(preset, queryResult) {
  if (!preset.chart) return undefined
  const flintSpec = {
    data: { values: queryResult.rows },
    chart_spec: {
      chartType: preset.chart.chartType,
      encodings: preset.chart.encodings,
    },
    ...(preset.chart.fieldDisplayNames ? { field_display_names: preset.chart.fieldDisplayNames } : {}),
    ...(preset.chart.options ? { options: preset.chart.options } : {}),
  }
  const dataSha256 = createHash('sha256')
    .update(JSON.stringify(queryResult.rows), 'utf8')
    .digest('hex')
  return {
    schema_version: 'analysis-chart/1',
    id: preset.id,
    title: preset.chart.title || preset.title,
    ...(preset.chart.subtitle ? { subtitle: preset.chart.subtitle } : {}),
    renderer: 'flint',
    flint_spec: flintSpec,
    provenance: {
      stat_engine: 'none',
      script_ref: preset.presetPath || `.phytory/reports/${preset.id}.json`,
      data_sha256: dataSha256,
      dataset_source: 'workspace',
      packages: ['flint-chart/vegalite'],
    },
  }
}

function isLoopbackBaseUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false
  try {
    const parsed = new URL(rawUrl)
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:')
      && LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())
  } catch {
    return false
  }
}

function buildDegradedDomainCard(preset, status, statusReason, extraProvenance = null) {
  return normalizeReportStageCard({
    id: preset.id,
    kind: 'preset',
    title: preset.title,
    ...(preset.description ? { description: preset.description } : {}),
    badge: preset.badge || preset.packId || '领域包报表',
    source: 'domain_pack',
    ...(preset.packId ? { packId: preset.packId } : {}),
    status,
    statusReason,
    stale: false,
    filters: preset.filters,
    ...(preset.isolatedPanelUrl ? { isolatedPanelUrl: preset.isolatedPanelUrl } : {}),
    ...(extraProvenance
      ? {
          provenance: {
            mode: preset.mode,
            ...(preset.endpoint ? { endpoint: preset.endpoint } : {}),
            ...(preset.workspaceSignals ? { workspaceSignals: preset.workspaceSignals } : {}),
            ...(preset.datasetRequirements ? { datasetRequirements: preset.datasetRequirements } : {}),
            ...extraProvenance,
          },
        }
      : {}),
  })
}

function describeNonReadySidecar(packId, epStatus) {
  if (epStatus === 'degraded' || epStatus === 'circuit_open') {
    return {
      status: 'degraded',
      reason: `领域包 sidecar（${packId}）已降级/熔断，当前报表暂不可用`,
    }
  }
  if (epStatus === 'restarting') {
    return {
      status: 'degraded',
      reason: `领域包 sidecar（${packId}）正在退避重启，请稍候重试`,
    }
  }
  if (epStatus === 'starting') {
    return {
      status: 'unavailable',
      reason: `领域包 sidecar（${packId}）正在启动中，请稍候`,
    }
  }
  return {
    status: 'unavailable',
    reason: `领域包 sidecar（${packId}）未启动或已停止`,
  }
}

function matchesPresetWorkspaceSignals(preset, workspaceSignals) {
  if (!Array.isArray(preset.workspaceSignals) || preset.workspaceSignals.length === 0) {
    return true
  }
  const available = new Set(
    (Array.isArray(workspaceSignals) ? workspaceSignals : [])
      .map((s) => String(s).trim().toLowerCase())
      .filter(Boolean),
  )
  return preset.workspaceSignals.every((req) => available.has(String(req).trim().toLowerCase()))
}

function findMissingPresetDatasetRequirements(preset, packBindings) {
  if (!Array.isArray(preset.datasetRequirements) || preset.datasetRequirements.length === 0) {
    return []
  }
  const bindingsObj = isPlainObject(packBindings) ? packBindings : {}
  return preset.datasetRequirements.filter((slotId) => !bindingsObj[slotId])
}

async function queryDomainSidecarPreset(preset, { workspaceId, workspacePath, filters, sidecarEndpoints, fetchFn }) {
  const ep = sidecarEndpoints?.get?.(preset.packId)
  const baseUrl = typeof ep === 'string' ? ep : ep?.baseUrl
  const epStatus = typeof ep === 'object' && ep ? ep.status : (baseUrl ? 'ready' : 'stopped')

  if (!baseUrl || epStatus !== 'ready' || !isLoopbackBaseUrl(baseUrl)) {
    const { status, reason } = describeNonReadySidecar(preset.packId, epStatus)
    return {
      ok: false,
      degraded: true,
      status,
      error: reason,
      card: buildDegradedDomainCard(preset, status, reason),
    }
  }

  const cleanBase = baseUrl.replace(/\/+$/, '')
  const method = preset.method === 'GET' ? 'GET' : 'POST'
  let targetUrl = `${cleanBase}${preset.endpoint}`
  if (method === 'GET') {
    const u = new URL(targetUrl)
    u.searchParams.set('readOnly', '1')
    u.searchParams.set('reportId', preset.id)
    if (workspaceId) u.searchParams.set('workspaceId', workspaceId)
    for (const [k, v] of Object.entries(filters)) {
      u.searchParams.set(`filter_${k}`, String(v))
    }
    targetUrl = u.toString()
  }

  const timeoutMs = Math.min(30_000, Number.isFinite(preset.timeoutMs) ? preset.timeoutMs : 10_000)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)

  try {
    const res = await fetchFn(targetUrl, {
      method,
      signal: controller.signal,
      headers: {
        'x-phytory-report-readonly': '1',
        ...(method === 'POST' ? { 'content-type': 'application/json' } : {}),
      },
      ...(method === 'POST'
        ? {
            body: JSON.stringify({
              readOnly: true,
              reportId: preset.id,
              workspaceId: workspaceId ?? null,
              workspacePath: workspacePath ?? null,
              filters,
            }),
          }
        : {}),
    })

    const rawBody = await res.json().catch(() => null)
    if (!res.ok) {
      const reason = `sidecar 返回 HTTP ${res.status}`
      return {
        ok: false,
        degraded: true,
        status: 'degraded',
        error: reason,
        card: buildDegradedDomainCard(preset, 'degraded', reason),
      }
    }

    if (!isPlainObject(rawBody)) {
      const reason = 'sidecar 返回的报表载荷格式非法'
      return {
        ok: false,
        degraded: true,
        status: 'error',
        error: reason,
        card: buildDegradedDomainCard(preset, 'error', reason),
      }
    }

    const candidateCard = normalizeReportStageCard({
      id: preset.id,
      kind: 'preset',
      title: typeof rawBody.title === 'string' && rawBody.title.trim() ? rawBody.title : preset.title,
      ...(typeof rawBody.subtitle === 'string' ? { subtitle: rawBody.subtitle } : {}),
      ...(preset.description ? { description: preset.description } : {}),
      badge: typeof rawBody.badge === 'string' ? rawBody.badge : (preset.badge || preset.packId || '领域包报表'),
      source: 'domain_pack',
      ...(preset.packId ? { packId: preset.packId } : {}),
      status: 'ready',
      stale: false,
      ...(rawBody.fingerprint !== undefined ? { fingerprint: rawBody.fingerprint } : {}),
      filters: preset.filters,
      activeFilters: filters,
      ...(Array.isArray(rawBody.blocks) ? { blocks: rawBody.blocks } : {}),
      ...(isPlainObject(rawBody.chart) ? { chart: rawBody.chart } : {}),
      ...(isPlainObject(rawBody.table) ? { table: rawBody.table } : {}),
      ...(isPlainObject(rawBody.provenance) ? { provenance: rawBody.provenance } : {}),
    })

    if (!candidateCard) {
      const reason = 'sidecar 返回的报表内容未通过安全校验（已按 fail-closed 拦截）'
      return {
        ok: false,
        degraded: true,
        status: 'error',
        error: reason,
        card: buildDegradedDomainCard(preset, 'error', reason),
      }
    }

    return {
      ok: true,
      degraded: false,
      status: 'ready',
      cached: false,
      stale: false,
      fingerprint: candidateCard.fingerprint ?? null,
      card: candidateCard,
      ...(candidateCard.table ? { table: candidateCard.table } : {}),
      ...(candidateCard.chart ? { chart: candidateCard.chart } : {}),
      warnings: [],
    }
  } catch (error) {
    const msg = error?.name === 'AbortError'
      ? `sidecar 报表查询超时（>${timeoutMs}ms）`
      : `sidecar 不可达：${error instanceof Error ? error.message : String(error)}`
    return {
      ok: false,
      degraded: true,
      status: 'degraded',
      error: msg,
      card: buildDegradedDomainCard(preset, 'degraded', msg),
    }
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Create the host HTTP handler for `/thoughtdag/api/workbench/reports/*`.
 */
export function createWorkspaceReportsHandler(ctx, config = {}) {
  const prefix = `${normalizeMountPrefix(config.mountPrefix)}/api/workbench/reports`
  const trusted = trustedHostSet(config.trustedHosts)
  const fetchFn = typeof config.fetchFn === 'function' ? config.fetchFn : globalThis.fetch
  const cacheTtlMs = Number.isFinite(config.cacheTtlMs) && config.cacheTtlMs >= 0
    ? config.cacheTtlMs
    : DEFAULT_CACHE_TTL_MS
  const nowFn = typeof config.now === 'function' ? config.now : () => Date.now()

  // Short-lived in-memory query cache keyed by `(workspaceId, reportId, canonicalFilters)`
  const queryCache = new Map()
  // Latest queried fingerprint per `(workspaceId, reportId)` for non-blocking `stale: true` detection on `/list`
  const lastQueriedByReport = new Map()

  function getSidecarEndpoints() {
    return config.sidecarEndpoints ?? getSharedSidecarEndpoints()
  }

  function getPackBindings(packId) {
    if (!packId) return {}
    if (isPlainObject(config.domainPackBindings) && Object.hasOwn(config.domainPackBindings, packId)) {
      return isPlainObject(config.domainPackBindings[packId]) ? config.domainPackBindings[packId] : {}
    }
    const sidecarsSvc = safeService(ctx, 'phytorySidecars')
    if (sidecarsSvc && typeof sidecarsSvc.getBindings === 'function') {
      return sidecarsSvc.getBindings(packId)
    }
    return getSharedPackBindingsForPack(packId)
  }

  function detectSignalsForWorkspace(workspacePath) {
    if (typeof config.detectWorkspaceSignals === 'function') {
      return config.detectWorkspaceSignals(workspacePath) ?? []
    }
    return detectWorkspaceSignals(workspacePath)
  }

  function getDomainPresets() {
    if (typeof config.getDomainReportPresets === 'function') {
      return config.getDomainReportPresets() ?? []
    }
    return getRegisteredDomainReportPresets(config.domainExtensions)
  }

  function cacheKey(workspaceId, reportId, canonicalFilters) {
    return `${workspaceId || '__unbound__'}::${reportId}::${canonicalFilters}`
  }

  function reportScopeKey(workspaceId, reportId) {
    return `${workspaceId || '__unbound__'}::${reportId}`
  }

  function setCacheEntry(key, scopeKey, entry) {
    if (queryCache.size >= MAX_CACHE_ENTRIES) {
      const oldestKey = queryCache.keys().next().value
      if (oldestKey !== undefined) queryCache.delete(oldestKey)
    }
    queryCache.set(key, entry)
    lastQueriedByReport.set(scopeKey, {
      fingerprint: entry.fingerprint,
      cachedAt: entry.cachedAt,
      card: entry.response?.card ?? null,
    })
  }

  function invalidateReportCache(workspaceId, reportId) {
    const scopePrefix = `${workspaceId || '__unbound__'}::${reportId}::`
    for (const key of [...queryCache.keys()]) {
      if (key.startsWith(scopePrefix)) queryCache.delete(key)
    }
    lastQueriedByReport.delete(reportScopeKey(workspaceId, reportId))
  }

  async function handleList(req, res, url) {
    const rawWsId = url.searchParams.get('workspaceId')
    let workspaceId = null
    let workspace = null
    if (rawWsId !== null && rawWsId.trim() !== '') {
      workspaceId = validateWorkspaceId(rawWsId, { message: 'invalid workspaceId' })
      workspace = resolveWorkspace(ctx, workspaceId, {
        registryUnavailableMessage: 'workspace registry unavailable',
        notFoundMessage: 'workspace not found',
      })
    }

    const warnings = []
    const cards = []
    const sidecarEndpoints = getSidecarEndpoints()
    const workspaceSignals = detectSignalsForWorkspace(workspace?.path ?? null)

    // 1. Installed domain-pack reportPresets
    const domainPresets = getDomainPresets()
    let visibleDomainPackCount = 0
    for (const preset of domainPresets) {
      if (!matchesPresetWorkspaceSignals(preset, workspaceSignals)) {
        continue
      }
      visibleDomainPackCount += 1
      let status = 'ready'
      let statusReason
      const missingSlots = findMissingPresetDatasetRequirements(preset, getPackBindings(preset.packId))
      if (missingSlots.length > 0) {
        status = 'unavailable'
        statusReason = `需先在设置页完成数据集绑定（缺失槽位：${missingSlots.join('、')}）`
      } else if (preset.mode === 'sidecar') {
        const ep = sidecarEndpoints?.get?.(preset.packId)
        const baseUrl = typeof ep === 'string' ? ep : ep?.baseUrl
        const epStatus = typeof ep === 'object' && ep ? ep.status : (baseUrl ? 'ready' : 'stopped')
        if (!baseUrl || epStatus !== 'ready') {
          const desc = describeNonReadySidecar(preset.packId, epStatus)
          status = desc.status
          statusReason = desc.reason
        }
      }
      const card = normalizeReportStageCard({
        id: preset.id,
        kind: 'preset',
        title: preset.title,
        ...(preset.description ? { description: preset.description } : {}),
        badge: preset.badge || preset.packName || preset.packId || '领域包报表',
        source: 'domain_pack',
        ...(preset.packId ? { packId: preset.packId } : {}),
        status,
        ...(statusReason ? { statusReason } : {}),
        stale: false,
        filters: preset.filters,
        ...(preset.isolatedPanelUrl ? { isolatedPanelUrl: preset.isolatedPanelUrl } : {}),
        provenance: {
          mode: preset.mode,
          ...(preset.endpoint ? { endpoint: preset.endpoint } : {}),
          ...(preset.workspaceSignals ? { workspaceSignals: preset.workspaceSignals } : {}),
          ...(preset.datasetRequirements ? { datasetRequirements: preset.datasetRequirements } : {}),
          ...(missingSlots.length > 0
            ? { missingDatasetRequirements: missingSlots, guidanceRoute: 'settings' }
            : {}),
        },
      })
      if (card) cards.push(card)
    }

    // 2. Workspace local `.phytory/reports/*.json` presets (or fallback db-probe)
    let localPresetCount = 0
    if (workspace) {
      const { presets: localPresets, warnings: localWarnings } = await loadWorkspaceLocalPresets(workspace.path)
      warnings.push(...localWarnings)
      localPresetCount = localPresets.length

      for (const preset of localPresets) {
        let status = 'ready'
        let statusReason
        let fingerprint
        let stale = false
        try {
          const { targetReal } = await resolveStrictWorkspaceFile(workspace.path, preset.sourcePath)
          fingerprint = await computeDataFileFingerprint(targetReal, preset.engine)
          const lastQueried = lastQueriedByReport.get(reportScopeKey(workspaceId, preset.id))
          if (lastQueried && lastQueried.fingerprint && lastQueried.fingerprint !== fingerprint) {
            stale = true
          }
        } catch (error) {
          status = 'unavailable'
          statusReason = error instanceof HostRouteError ? error.message : '数据文件不可用'
        }

        const card = normalizeReportStageCard({
          id: preset.id,
          kind: 'preset',
          title: preset.title,
          ...(preset.description ? { description: preset.description } : {}),
          badge: preset.badge || `${preset.engine.toUpperCase()} 预设报表`,
          source: 'workspace_local',
          status,
          ...(statusReason ? { statusReason } : {}),
          stale,
          ...(fingerprint ? { fingerprint } : {}),
          filters: preset.filters,
          provenance: {
            presetPath: preset.presetPath,
            sourcePath: preset.sourcePath,
            engine: preset.engine,
            maxRows: preset.maxRows,
            view: preset.view,
          },
        })
        if (card) cards.push(card)
      }

      // 3. Auto-discovered read-only db-probe summary cards when no local presets exist
      if (localPresetCount === 0) {
        const probeCards = await buildDbProbeCards(workspace.path, config, warnings)
        cards.push(...probeCards)
      }

      // 4. `.phytory/` work-item frontier & delivery summary card if `.phytory/` exists
      const progressCard = await buildWorkspaceProgressCard(workspaceId, workspace.path)
      if (progressCard) cards.push(progressCard)
    }

    // 5. Historical session artifacts (workspace-scoped when bound, or recent sessions when unbound)
    const artifactCards = await extractHistoricalSessionArtifacts(ctx, workspace?.path ?? null, config)
    cards.push(...artifactCards)

    return send(res, 200, {
      schemaVersion: WORKSPACE_REPORT_STAGE_SCHEMA_VERSION,
      workspaceId,
      workspaceBound: Boolean(workspace),
      cards,
      presets: {
        domainPackCount: visibleDomainPackCount,
        workspaceLocalCount: localPresetCount,
      },
      workspaceSignals,
      warnings,
    })
  }

  async function handleQuery(req, res) {
    const body = await readHostJsonBody(req, {
      maxBytes: MAX_QUERY_BODY_BYTES,
      allowEmpty: false,
      allowedFields: ['workspaceId', 'reportId', 'filters', 'forceRefresh'],
      messages: {
        tooLarge: 'request body too large',
        invalidJson: 'invalid JSON',
        objectRequired: 'JSON object required',
        unknownField: 'unknown field',
      },
    })

    const reportId = typeof body.reportId === 'string' ? body.reportId.trim() : ''
    if (!reportId || !REPORT_ID_RE.test(reportId)) {
      fail(400, 'invalid reportId')
    }
    const forceRefresh = body.forceRefresh === true

    let workspaceId = null
    let workspace = null
    if (body.workspaceId !== undefined && body.workspaceId !== null && String(body.workspaceId).trim() !== '') {
      workspaceId = validateWorkspaceId(body.workspaceId, { message: 'invalid workspaceId' })
      workspace = resolveWorkspace(ctx, workspaceId, {
        registryUnavailableMessage: 'workspace registry unavailable',
        notFoundMessage: 'workspace not found',
      })
    }

    // Locate preset: workspace local first (if bound), then installed domain pack presets
    let localPreset = null
    if (workspace) {
      const { presets } = await loadWorkspaceLocalPresets(workspace.path)
      localPreset = presets.find((p) => p.id === reportId) ?? null
    }

    if (localPreset) {
      const filterCheck = validateReportFilterValues(localPreset.filters, body.filters)
      if (!filterCheck.ok) {
        fail(400, filterCheck.error)
      }

      const sqlCheck = validateReadOnlyReportSql(localPreset.sql)
      if (!sqlCheck.ok) {
        fail(400, sqlCheck.error)
      }

      const { targetReal } = await resolveStrictWorkspaceFile(workspace.path, localPreset.sourcePath)
      const fingerprint = await computeDataFileFingerprint(targetReal, localPreset.engine)
      const cKey = cacheKey(workspaceId, reportId, filterCheck.canonicalJson)
      const sKey = reportScopeKey(workspaceId, reportId)
      const cached = queryCache.get(cKey)
      const now = nowFn()

      if (!forceRefresh && cached && cached.fingerprint === fingerprint && (now - cached.cachedAt) <= cacheTtlMs) {
        return send(res, 200, {
          ...cached.response,
          cached: true,
          stale: false,
        })
      }

      const maxRows = Math.min(localPreset.maxRows ?? DEFAULT_REPORT_QUERY_ROWS, MAX_REPORT_QUERY_ROWS)
      const queryResult = localPreset.engine === 'sqlite'
        ? await querySqliteFile(targetReal, sqlCheck.sql, filterCheck.values, maxRows)
        : await queryPythonFile(localPreset.engine, targetReal, sqlCheck.sql, filterCheck.values, maxRows, config)

      const table = {
        columns: queryResult.columns,
        rows: queryResult.rows,
        totalRows: queryResult.rowCount,
        truncated: queryResult.truncated,
      }
      const chart = buildFlintChartFromQueryResult(localPreset, queryResult)
      const blocks = []
      if (chart && (localPreset.view === 'chart' || localPreset.view === 'table_and_chart')) {
        blocks.push({ id: 'chart-1', kind: 'chart', title: chart.title, payload: chart })
      }
      if (!chart || localPreset.view === 'table' || localPreset.view === 'table_and_chart') {
        blocks.push({ id: 'table-1', kind: 'table', title: localPreset.title, payload: table })
      }

      const card = normalizeReportStageCard({
        id: localPreset.id,
        kind: 'preset',
        title: localPreset.title,
        ...(localPreset.description ? { description: localPreset.description } : {}),
        badge: localPreset.badge || `${localPreset.engine.toUpperCase()} 预设报表`,
        source: 'workspace_local',
        status: 'ready',
        stale: false,
        fingerprint,
        filters: localPreset.filters,
        activeFilters: filterCheck.values,
        blocks,
        ...(chart ? { chart } : {}),
        table,
        provenance: {
          presetPath: localPreset.presetPath,
          sourcePath: localPreset.sourcePath,
          engine: queryResult.engine,
          rowCount: queryResult.rowCount,
          truncated: queryResult.truncated,
        },
        updatedAt: now,
      })

      const response = {
        ok: true,
        cached: false,
        stale: false,
        fingerprint,
        card,
        table,
        ...(chart ? { chart } : {}),
        warnings: queryResult.warnings,
      }
      setCacheEntry(cKey, sKey, { fingerprint, cachedAt: now, response })
      return send(res, 200, response)
    }

    // Domain-pack preset lookup
    const domainPreset = getDomainPresets().find((p) => p.id === reportId)
    if (!domainPreset) {
      fail(404, `report preset not found: ${reportId}`)
    }

    const filterCheck = validateReportFilterValues(domainPreset.filters, body.filters)
    if (!filterCheck.ok) {
      fail(400, filterCheck.error)
    }

    const queryWorkspaceSignals = detectSignalsForWorkspace(workspace?.path ?? null)
    if (!matchesPresetWorkspaceSignals(domainPreset, queryWorkspaceSignals)) {
      const reason = `当前工作区未满足该预设报表所需信号（${domainPreset.workspaceSignals.join('、')}）`
      return send(res, 200, {
        ok: false,
        degraded: true,
        status: 'unavailable',
        error: reason,
        card: buildDegradedDomainCard(domainPreset, 'unavailable', reason),
      })
    }

    const missingSlots = findMissingPresetDatasetRequirements(domainPreset, getPackBindings(domainPreset.packId))
    if (missingSlots.length > 0) {
      const reason = `需先在设置页完成数据集绑定（缺失槽位：${missingSlots.join('、')}）`
      return send(res, 200, {
        ok: false,
        degraded: true,
        status: 'unavailable',
        error: reason,
        card: buildDegradedDomainCard(domainPreset, 'unavailable', reason, {
          missingDatasetRequirements: missingSlots,
          guidanceRoute: 'settings',
        }),
      })
    }

    if (domainPreset.mode === 'isolated-panel') {
      const card = normalizeReportStageCard({
        id: domainPreset.id,
        kind: 'preset',
        title: domainPreset.title,
        ...(domainPreset.description ? { description: domainPreset.description } : {}),
        badge: domainPreset.badge || domainPreset.packId || '领域包微面板',
        source: 'domain_pack',
        ...(domainPreset.packId ? { packId: domainPreset.packId } : {}),
        status: 'ready',
        stale: false,
        filters: domainPreset.filters,
        activeFilters: filterCheck.values,
        isolatedPanelUrl: domainPreset.isolatedPanelUrl,
      })
      return send(res, 200, { ok: true, cached: false, stale: false, card, warnings: [] })
    }

    const sidecarResult = await queryDomainSidecarPreset(domainPreset, {
      workspaceId,
      workspacePath: workspace?.path ?? null,
      filters: filterCheck.values,
      sidecarEndpoints: getSidecarEndpoints(),
      fetchFn,
    })
    return send(res, 200, sidecarResult)
  }

  async function handleSavePreset(req, res) {
    const body = await readHostJsonBody(req, {
      maxBytes: MAX_SAVE_BODY_BYTES,
      allowEmpty: false,
      allowedFields: ['workspaceId', 'slug', 'preset', 'confirmed'],
      messages: {
        tooLarge: 'request body too large',
        invalidJson: 'invalid JSON',
        objectRequired: 'JSON object required',
        unknownField: 'unknown field',
      },
    })

    if (body.confirmed !== true) {
      fail(400, 'explicit confirmation (confirmed: true) is required to save a report preset')
    }

    const workspaceId = validateWorkspaceId(body.workspaceId, { message: 'invalid workspaceId' })
    const workspace = resolveWorkspace(ctx, workspaceId, {
      registryUnavailableMessage: 'workspace registry unavailable',
      notFoundMessage: 'workspace not found',
    })

    const slugCheck = validateReportSlug(body.slug)
    if (!slugCheck.ok) {
      fail(400, slugCheck.error)
    }

    if (!isPlainObject(body.preset)) {
      fail(400, 'preset must be a JSON object')
    }

    const presetCandidate = {
      ...body.preset,
      id: typeof body.preset.id === 'string' && body.preset.id.trim() ? body.preset.id.trim() : slugCheck.slug,
    }
    const presetCheck = validateWorkspaceLocalReportPreset(presetCandidate)
    if (!presetCheck.ok) {
      fail(400, presetCheck.error)
    }

    const toPersist = {
      id: presetCheck.preset.id,
      title: presetCheck.preset.title,
      ...(presetCheck.preset.description ? { description: presetCheck.preset.description } : {}),
      ...(presetCheck.preset.badge ? { badge: presetCheck.preset.badge } : {}),
      sourcePath: presetCheck.preset.sourcePath,
      sql: presetCheck.preset.sql,
      filters: presetCheck.preset.filters,
      maxRows: presetCheck.preset.maxRows,
      view: presetCheck.preset.view,
      ...(presetCheck.preset.chart ? { chart: presetCheck.preset.chart } : {}),
      ...(presetCheck.preset.table ? { table: presetCheck.preset.table } : {}),
      readOnly: true,
    }

    const relativeParts = ['.phytory', 'reports', `${slugCheck.slug}.json`]
    await atomicWriteText(workspace.path, relativeParts, `${JSON.stringify(toPersist, null, 2)}\n`)
    invalidateReportCache(workspaceId, presetCheck.preset.id)

    return send(res, 201, {
      ok: true,
      slug: slugCheck.slug,
      relativePath: relativeParts.join('/'),
      preset: presetCheck.preset,
    })
  }

  return async function handleWorkspaceReports(req, res) {
    try {
      fence(req, trusted, {
        allowedMethods: ['GET', 'POST'],
        requireOriginForNonGet: true,
      })

      let url
      try {
        url = new URL(req.url ?? '', 'http://localhost')
      } catch {
        fail(400, 'invalid request URL')
      }

      const subpath = url.pathname.startsWith(prefix)
        ? (url.pathname.slice(prefix.length) || '/')
        : url.pathname

      if (req.method === 'GET' && subpath === '/list') {
        return await handleList(req, res, url)
      }
      if (req.method === 'POST' && subpath === '/query') {
        return await handleQuery(req, res)
      }
      if (req.method === 'POST' && subpath === '/save-preset') {
        return await handleSavePreset(req, res)
      }

      fail(404, 'report route not found')
    } catch (error) {
      if (error instanceof HostRouteError) {
        return send(res, error.status, { error: error.message }, error.headers)
      }
      return send(res, 500, { error: 'workspace report request failed' })
    }
  }
}

export function registerWorkspaceReports(ctx, config = {}) {
  const webServer = safeService(ctx, 'webServer')
  if (!webServer || typeof webServer.register !== 'function') {
    return () => {}
  }
  const prefix = `${normalizeMountPrefix(config.mountPrefix)}/api/workbench/reports`
  const resolvedConfig = {
    ...config,
    dshHome: config.dshHome !== undefined
      ? config.dshHome
      : (process.env.DSH_HOME || join(homedir(), '.dsh')),
  }
  const handler = createWorkspaceReportsHandler(ctx, resolvedConfig)
  const mount = () => webServer.register({ kind: 'prefix', path: prefix, handler })
  if (typeof ctx?.effect === 'function') {
    return ctx.effect(mount, 'workbench workspace reports')
  }
  return mount()
}
