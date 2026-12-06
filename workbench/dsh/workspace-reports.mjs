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
import { createHash } from 'node:crypto'
import { lstat, readdir, readFile, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, extname, join, relative, resolve, sep } from 'node:path'
import { zstdDecompressSync } from 'node:zlib'
import {
  DEFAULT_REPORT_QUERY_ROWS,
  DEFAULT_VARIABLE_DICTIONARY_SLICE_LIMIT,
  MAX_REPORT_QUERY_ROWS,
  REPORT_ID_RE,
  WORKSPACE_REPORT_STAGE_SCHEMA_VERSION,
  canonicalizeReportFilters,
  extractSessionArtifactCards,
  normalizeReportStageCard,
  parseSessionLogJsonl,
  resolveVariableMissingCodes,
  sliceVariableDictionary,
  validateAnalysisIndexManifest,
  validateFocusEntityObject,
  validateReadOnlyReportSql,
  validateReportFilterValues,
  validateReportSlug,
  validateSharedFiltersMap,
  validateStageViewDef,
  validateVariableDictionary,
  validateWorkspaceLocalReportPreset,
  validateWorkspaceStageConfig,
} from '../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs'
import {
  collectInlineDomainReportPresets,
  collectInlineDomainStageViews,
  detectGitWorkspaceSignals,
  resolveDomainPackHostRuntime,
  resolvePackBindingsGetter,
} from './domain-pack-runtime.mjs'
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
import {
  DB_PROBE_EXTENSIONS,
  REPORT_DATA_EXTENSIONS,
  computeDataFileFingerprint,
  probeLocalDataFile,
  queryLocalDataFile,
  resolveStrictWorkspaceFile,
} from './readonly-data-engine.mjs'

const MAX_QUERY_BODY_BYTES = 64 * 1024
const MAX_SAVE_BODY_BYTES = 128 * 1024
const MAX_PRESET_FILE_BYTES = 128 * 1024
const MAX_STAGE_CONFIG_BYTES = 256 * 1024
const MAX_ANALYSIS_INDEX_BYTES = 512 * 1024
const MAX_VARIABLE_DICTIONARY_BYTES = 8 * 1024 * 1024
const MAX_SOURCE_HASH_BYTES = 32 * 1024 * 1024
const MAX_LOCAL_PRESETS = 50
const SAFE_SQL_IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/
const RESERVED_REPORT_CONFIG_FILES = new Set([
  'stage.json',
  'analysis-index.json',
  'variable-dictionary.json',
])
const RESERVED_REPORT_SLUGS = new Set([
  'stage',
  'analysis-index',
  'variable-dictionary',
])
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

const PROBE_EXTENSIONS = new Set(DB_PROBE_EXTENSIONS)
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1'])
const SESSION_LOG_RE = /^session(?:\.v(\d+))?\.jsonl(?:\.zstd?)?$/
const ZSTD_MAGIC = 4247762216 // 0xFD2FB528 LE

function toPosix(relPath) {
  return relPath.split(sep).join('/')
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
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
    .filter((e) => e.isFile() && !e.isSymbolicLink() && e.name.endsWith('.json') && !RESERVED_REPORT_CONFIG_FILES.has(e.name))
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

async function readStrictWorkspaceJsonFile(workspacePath, relPath, maxBytes, label) {
  let resolved
  try {
    resolved = await resolveStrictWorkspaceFile(workspacePath, relPath)
  } catch (error) {
    if (error instanceof HostRouteError && error.status === 404) {
      return { found: false }
    }
    return { found: true, error: `${label}（${relPath}）路径不安全或不可访问：${error instanceof Error ? error.message : String(error)}` }
  }
  if (resolved.fileStat.size > maxBytes) {
    return { found: true, error: `${label}（${relPath}）超出大小上限（${maxBytes} bytes）` }
  }
  try {
    const raw = JSON.parse(await readFile(resolved.targetReal, 'utf8'))
    return { found: true, data: raw, relPath, stat: resolved.fileStat }
  } catch {
    return { found: true, error: `${label}（${relPath}）JSON 解析失败` }
  }
}

async function listStrictReportSubdirJsonFiles(workspacePath, subdirName, maxFiles = 16) {
  const wsReal = await realpath(workspacePath).catch(() => null)
  if (!wsReal) return []
  const phytoryDir = join(wsReal, '.phytory')
  const phytoryLst = await lstat(phytoryDir).catch(() => null)
  if (!phytoryLst || phytoryLst.isSymbolicLink() || !phytoryLst.isDirectory()) return []
  const reportsDir = join(phytoryDir, 'reports')
  const reportsLst = await lstat(reportsDir).catch(() => null)
  if (!reportsLst || reportsLst.isSymbolicLink() || !reportsLst.isDirectory()) return []
  const targetDir = join(reportsDir, subdirName)
  const targetLst = await lstat(targetDir).catch(() => null)
  if (!targetLst || targetLst.isSymbolicLink() || !targetLst.isDirectory()) return []
  const entries = await readdir(targetDir, { withFileTypes: true }).catch(() => [])
  return entries
    .filter((e) => e.isFile() && !e.isSymbolicLink() && e.name.endsWith('.json'))
    .map((e) => `.phytory/reports/${subdirName}/${e.name}`)
    .sort()
    .slice(0, maxFiles)
}

/**
 * Load workspace `.phytory/reports/` stage config, views, Analysis Index manifests,
 * and Variable Dictionaries strictly read-only (non-symlink, zero auto-ETL).
 */
async function loadWorkspaceStageAssets(workspacePath) {
  const warnings = []
  let stageConfig = null
  const stageViews = []
  const seenViewIds = new Set()
  const analysisIndexes = []
  const seenIndexIds = new Set()
  const variableDictionaries = []
  const seenDictIds = new Set()

  const addView = (view, sourceLabel) => {
    if (seenViewIds.has(view.id)) {
      warnings.push(`重复的工作区舞台视角 ID（${sourceLabel}）：${view.id}`)
      return
    }
    seenViewIds.add(view.id)
    stageViews.push(view)
  }

  const addIndex = (idx, sourceLabel) => {
    if (seenIndexIds.has(idx.id)) {
      warnings.push(`重复的分析索引库 ID（${sourceLabel}）：${idx.id}`)
      return
    }
    seenIndexIds.add(idx.id)
    analysisIndexes.push(idx)
  }

  const addDict = (dict, sourceLabel) => {
    if (seenDictIds.has(dict.id)) {
      warnings.push(`重复的变量字典 ID（${sourceLabel}）：${dict.id}`)
      return
    }
    seenDictIds.add(dict.id)
    variableDictionaries.push(dict)
  }

  // 1. `.phytory/reports/stage.json`
  const stageFile = await readStrictWorkspaceJsonFile(
    workspacePath,
    '.phytory/reports/stage.json',
    MAX_STAGE_CONFIG_BYTES,
    '舞台编排配置',
  )
  if (stageFile.found) {
    if (stageFile.error) {
      warnings.push(stageFile.error)
    } else {
      const check = validateWorkspaceStageConfig(stageFile.data)
      if (!check.ok) {
        warnings.push(`舞台编排配置未通过校验（.phytory/reports/stage.json）：${check.error}`)
      } else {
        stageConfig = check.config
        for (const v of check.config.stageViews) addView(v, '.phytory/reports/stage.json')
        for (const idx of check.config.analysisIndexes ?? []) addIndex(idx, '.phytory/reports/stage.json')
        for (const dict of check.config.variableDictionaries ?? []) addDict(dict, '.phytory/reports/stage.json')
      }
    }
  }

  // 2. `.phytory/reports/views/*.json`
  for (const relPath of await listStrictReportSubdirJsonFiles(workspacePath, 'views', 16)) {
    const file = await readStrictWorkspaceJsonFile(workspacePath, relPath, MAX_PRESET_FILE_BYTES, '舞台视角配置')
    if (!file.found) continue
    if (file.error) {
      warnings.push(file.error)
      continue
    }
    const check = validateStageViewDef(file.data)
    if (!check.ok) {
      warnings.push(`舞台视角未通过校验（${relPath}）：${check.error}`)
      continue
    }
    addView(check.stageView, relPath)
  }

  // 3. `.phytory/reports/analysis-index.json` + `.phytory/reports/indexes/*.json`
  const indexCandidates = ['.phytory/reports/analysis-index.json', ...(await listStrictReportSubdirJsonFiles(workspacePath, 'indexes', 16))]
  for (const relPath of indexCandidates) {
    const file = await readStrictWorkspaceJsonFile(workspacePath, relPath, MAX_ANALYSIS_INDEX_BYTES, '分析索引库清单')
    if (!file.found) continue
    if (file.error) {
      warnings.push(file.error)
      continue
    }
    const rawList = isPlainObject(file.data) && Array.isArray(file.data.indexes) ? file.data.indexes : [file.data]
    for (const rawItem of rawList.slice(0, 16)) {
      const check = validateAnalysisIndexManifest(rawItem)
      if (!check.ok) {
        warnings.push(`分析索引库清单未通过校验（${relPath}）：${check.error}`)
        continue
      }
      addIndex({ ...check.index, manifestPath: relPath }, relPath)
    }
  }

  // 4. `.phytory/reports/variable-dictionary.json` + `.phytory/reports/dictionaries/*.json` + index references
  const dictPaths = new Set([
    '.phytory/reports/variable-dictionary.json',
    ...(await listStrictReportSubdirJsonFiles(workspacePath, 'dictionaries', 16)),
  ])
  for (const idx of analysisIndexes) {
    if (idx.variableDictionaryPath) dictPaths.add(idx.variableDictionaryPath)
  }
  for (const relPath of dictPaths) {
    const file = await readStrictWorkspaceJsonFile(workspacePath, relPath, MAX_VARIABLE_DICTIONARY_BYTES, '变量字典')
    if (!file.found) continue
    if (file.error) {
      warnings.push(file.error)
      continue
    }
    const rawList = isPlainObject(file.data) && Array.isArray(file.data.dictionaries) ? file.data.dictionaries : [file.data]
    for (const rawItem of rawList.slice(0, 16)) {
      const check = validateVariableDictionary(rawItem)
      if (!check.ok) {
        warnings.push(`变量字典未通过校验（${relPath}）：${check.error}`)
        continue
      }
      addDict({ ...check.dictionary, manifestPath: relPath }, relPath)
    }
  }

  return {
    stageConfig,
    stageViews,
    analysisIndexes,
    variableDictionaries,
    warnings,
  }
}

/**
 * Evaluate a single Analysis Index manifest strictly read-only without mutating files or running ETL.
 */
async function evaluateAnalysisIndex(workspacePath, indexDef) {
  let available = true
  let diskFingerprint = null
  let stale = false
  const staleReasons = []
  const sourceChecks = []

  try {
    const { targetReal } = await resolveStrictWorkspaceFile(workspacePath, indexDef.indexPath, {
      allowedExtensions: REPORT_DATA_EXTENSIONS,
    })
    diskFingerprint = await computeDataFileFingerprint(targetReal, indexDef.engine)
  } catch (error) {
    available = false
    stale = true
    staleReasons.push(`索引文件不可用（${indexDef.indexPath}）：${error instanceof HostRouteError ? error.message : '读取失败'}`)
  }

  for (const src of indexDef.sourceFiles ?? []) {
    try {
      const { targetReal, fileStat } = await resolveStrictWorkspaceFile(workspacePath, src.path)
      const actualFp = `${Math.trunc(fileStat.mtimeMs)}:${fileStat.size}`
      let srcStale = false
      let reason = null

      if (src.sizeBytes !== undefined && fileStat.size !== src.sizeBytes) {
        srcStale = true
        reason = `原始文件体积已变更：${src.path}`
      } else if (src.fingerprint !== undefined && actualFp !== src.fingerprint) {
        srcStale = true
        reason = `原始文件指纹已变更：${src.path}`
      } else if (src.mtimeMs !== undefined && Math.trunc(fileStat.mtimeMs) !== Math.trunc(src.mtimeMs)) {
        srcStale = true
        reason = `原始文件修改时间已变更：${src.path}`
      } else if (src.sha256) {
        if (fileStat.size <= MAX_SOURCE_HASH_BYTES) {
          const actualSha = createHash('sha256').update(await readFile(targetReal)).digest('hex')
          if (actualSha !== src.sha256.toLowerCase()) {
            srcStale = true
            reason = `原始文件 SHA-256 哈希已变更：${src.path}`
          }
        }
      }

      if (srcStale) {
        stale = true
        if (reason) staleReasons.push(reason)
      }
      sourceChecks.push({
        path: src.path,
        available: true,
        stale: srcStale,
        ...(reason ? { reason } : {}),
        sizeBytes: fileStat.size,
      })
    } catch (error) {
      stale = true
      const reason = `原始数据文件不可访问（${src.path}）：${error instanceof HostRouteError ? error.message : '缺失'}`
      staleReasons.push(reason)
      sourceChecks.push({ path: src.path, available: false, stale: true, reason })
    }
  }

  const rawCombined = diskFingerprint ? `${indexDef.indexFingerprint}|${diskFingerprint}` : indexDef.indexFingerprint
  const effectiveFingerprint = rawCombined.length <= 120
    ? rawCombined
    : `sha256:${createHash('sha256').update(rawCombined, 'utf8').digest('hex').slice(0, 32)}`

  return {
    id: indexDef.id,
    ...(indexDef.title ? { title: indexDef.title } : {}),
    ...(indexDef.description ? { description: indexDef.description } : {}),
    indexPath: indexDef.indexPath,
    engine: indexDef.engine,
    indexFingerprint: indexDef.indexFingerprint,
    diskFingerprint,
    effectiveFingerprint,
    ...(indexDef.builtAt ? { builtAt: indexDef.builtAt } : {}),
    ...(indexDef.builderScript ? { builderScript: indexDef.builderScript } : {}),
    ...(indexDef.tables ? { tables: indexDef.tables } : {}),
    available,
    stale,
    staleReasons,
    sourceChecks,
  }
}

function computeWorkspaceAnalysisIndexFingerprint(evaluatedIndexes) {
  if (!Array.isArray(evaluatedIndexes) || evaluatedIndexes.length === 0) return null
  if (evaluatedIndexes.length === 1) return evaluatedIndexes[0].effectiveFingerprint
  const seed = [...evaluatedIndexes]
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((idx) => `${idx.id}=${idx.effectiveFingerprint}`)
    .join('|')
  return `ws-idx:${createHash('sha256').update(seed, 'utf8').digest('hex').slice(0, 24)}`
}

function collectMissingCodesByColumn(dictionaries, preset) {
  if (!Array.isArray(dictionaries) || dictionaries.length === 0) return {}
  const allowedColumns = Array.isArray(preset?.subscribesTo?.missingCodeColumns) && preset.subscribesTo.missingCodeColumns.length > 0
    ? new Set(preset.subscribesTo.missingCodeColumns.map((c) => c.toLowerCase()))
    : null
  const out = {}
  for (const dict of dictionaries) {
    for (const v of dict.variables ?? []) {
      if (!v?.name || !SAFE_SQL_IDENT_RE.test(v.name)) continue
      if (allowedColumns && !allowedColumns.has(v.name.toLowerCase())) continue
      const codes = resolveVariableMissingCodes(dict, v.name)
      if (codes.length === 0) continue
      const existing = out[v.name] ?? []
      const merged = [...existing]
      const seen = new Set(existing.map((c) => `${typeof c}:${String(c)}`))
      for (const code of codes) {
        const key = `${typeof code}:${String(code)}`
        if (!seen.has(key)) {
          seen.add(key)
          merged.push(code)
        }
      }
      if (merged.length > 0) out[v.name] = merged
    }
  }
  return out
}

function mergeStageViewsWithDomainViews(workspaceStageViews, domainStageViews, workspaceSignals) {
  const merged = [...(workspaceStageViews ?? [])]
  const seenIds = new Set(merged.map((v) => v.id))
  for (const packView of domainStageViews ?? []) {
    if (!matchesPresetWorkspaceSignals(packView, workspaceSignals)) continue
    if (seenIds.has(packView.id)) continue
    seenIds.add(packView.id)
    merged.push(packView)
  }
  return merged
}

function collectAllSharedFilterDefs(stageConfig, stageViews) {
  const byKey = new Map()
  for (const f of stageConfig?.sharedFilters ?? []) {
    byKey.set(f.key, f)
  }
  for (const view of stageViews ?? []) {
    for (const f of view.sharedFilters ?? []) {
      if (!byKey.has(f.key)) byKey.set(f.key, f)
    }
  }
  return [...byKey.values()]
}

function validateQueryFocusedEntity(raw) {
  if (raw === undefined) return { ok: true, entity: null }
  return validateFocusEntityObject(raw, { label: 'focusedEntity', allowNull: true })
}

function validateQuerySharedFilters(rawSharedFilters, declaredDefs) {
  if (rawSharedFilters === undefined || rawSharedFilters === null) {
    return { ok: true, values: {} }
  }
  const check = validateSharedFiltersMap(rawSharedFilters, {
    label: 'sharedFilters',
    filterDefs: Array.isArray(declaredDefs) ? declaredDefs : null,
    partial: true,
  })
  if (!check.ok) return { ok: false, error: check.error }
  return { ok: true, values: check.filters }
}

function buildEffectiveQueryParams(preset, cardFilters, sharedFilters, focusedEntity, excludeSemanticMissing) {
  const effective = {}
  const subscribedShared = {}
  const subscribedKeys = new Set(preset?.subscribesTo?.sharedFilters ?? [])

  const assignFilterParam = (key, val) => {
    if (isPlainObject(val) && (Object.hasOwn(val, 'min') || Object.hasOwn(val, 'max'))) {
      effective[key] = val
      effective[`${key}_min`] = typeof val.min === 'number' ? val.min : null
      effective[`${key}_max`] = typeof val.max === 'number' ? val.max : null
    } else {
      effective[key] = val
    }
  }

  for (const key of subscribedKeys) {
    if (Object.hasOwn(sharedFilters, key) && sharedFilters[key] !== undefined && sharedFilters[key] !== null) {
      subscribedShared[key] = sharedFilters[key]
      assignFilterParam(key, sharedFilters[key])
    } else {
      effective[key] = null
      effective[`${key}_min`] = null
      effective[`${key}_max`] = null
    }
  }

  for (const [k, v] of Object.entries(cardFilters ?? {})) {
    assignFilterParam(k, v)
  }

  let effectiveFocusedEntity = null
  if (preset?.subscribesTo?.focusEntity) {
    const expectedKey = preset.subscribesTo.focusEntityKey
    if (focusedEntity && (!expectedKey || focusedEntity.key === expectedKey)) {
      effectiveFocusedEntity = focusedEntity
      effective[focusedEntity.key] = focusedEntity.value
      effective.focused_entity = focusedEntity.value
      effective.focus_entity = focusedEntity.value
    } else {
      if (expectedKey && !Object.hasOwn(effective, expectedKey)) effective[expectedKey] = null
      effective.focused_entity = null
      effective.focus_entity = null
    }
  }

  effective.exclude_semantic_missing = excludeSemanticMissing
  return { effectiveParams: effective, subscribedSharedFilters: subscribedShared, effectiveFocusedEntity }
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
      const probe = await probeLocalDataFile(item.engine, item.absPath, config)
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
      const parsedLog = parseSessionLogJsonl(text)
      const sessionId = parsedLog.sessionId || cand.sessionDir
      const sessionCwd = parsedLog.cwd
      if (seenIds.has(sessionId)) continue
      if (workspaceTarget) {
        const normalizedCwd = await normalizeRealPathForCompare(sessionCwd)
        if (!normalizedCwd || normalizedCwd !== workspaceTarget) continue
      }
      seenIds.add(sessionId)
      collected.push({ id: sessionId, cwd: sessionCwd, events: parsedLog.events, updatedAt: cand.mtime })
    }
  }

  collected.sort((a, b) => b.updatedAt - a.updatedAt)
  return collected.slice(0, MAX_SCANNED_SESSIONS)
}

async function extractHistoricalSessionArtifacts(ctx, workspacePath, config = {}) {
  const sessions = await collectSessionSources(ctx, workspacePath, config)
  const cardsById = new Map()

  for (const session of sessions) {
    const cards = extractSessionArtifactCards(session.events, {
      sessionId: session.id,
      updatedAt: session.updatedAt,
    })
    for (const card of cards) {
      cardsById.set(card.id, card)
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
    ...(preset.span ? { span: preset.span } : {}),
    ...(preset.stageViewId ? { stageViewId: preset.stageViewId } : {}),
    ...(preset.subscribesTo ? { subscribesTo: preset.subscribesTo } : {}),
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

async function queryDomainSidecarPreset(preset, {
  workspaceId,
  workspacePath,
  filters,
  sharedFilters = {},
  focusedEntity = null,
  excludeSemanticMissing = true,
  sidecarEndpoints,
  fetchFn,
}) {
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
    u.searchParams.set('excludeSemanticMissing', excludeSemanticMissing ? '1' : '0')
    if (workspaceId) u.searchParams.set('workspaceId', workspaceId)
    if (focusedEntity) {
      u.searchParams.set('focusedEntityKey', focusedEntity.key)
      u.searchParams.set('focusedEntityValue', focusedEntity.value)
    }
    for (const [k, v] of Object.entries(filters)) {
      u.searchParams.set(`filter_${k}`, typeof v === 'object' ? JSON.stringify(v) : String(v))
    }
    for (const [k, v] of Object.entries(sharedFilters)) {
      u.searchParams.set(`shared_${k}`, typeof v === 'object' ? JSON.stringify(v) : String(v))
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
              sharedFilters,
              focusedEntity,
              excludeSemanticMissing,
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
      ...(preset.span ? { span: preset.span } : {}),
      ...(preset.stageViewId ? { stageViewId: preset.stageViewId } : {}),
      ...(preset.subscribesTo ? { subscribesTo: preset.subscribesTo } : {}),
      excludeSemanticMissing,
      ...(focusedEntity !== undefined ? { focusedEntity } : {}),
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

  const domainRuntime = resolveDomainPackHostRuntime({
    domainRuntime: config.domainRuntime,
    ctx,
  })
  const packBindingsGetter = resolvePackBindingsGetter({
    domainRuntime,
    ctx,
    domainPackBindings: config.domainPackBindings,
    getBindingsForPack: config.getBindingsForPack,
  })

  function getSidecarEndpoints() {
    if (config.sidecarEndpoints) return config.sidecarEndpoints
    if (domainRuntime) return domainRuntime.getSidecarEndpointsView()
    const sidecarsSvc = safeService(ctx, 'phytorySidecars')
    if (sidecarsSvc && typeof sidecarsSvc.getEndpoint === 'function') {
      return { get: (packId) => sidecarsSvc.getEndpoint(packId) }
    }
    return null
  }

  function getPackBindings(packId) {
    if (!packId) return {}
    return packBindingsGetter(packId)
  }

  function detectSignalsForWorkspace(workspacePath) {
    if (typeof config.detectWorkspaceSignals === 'function') {
      return config.detectWorkspaceSignals(workspacePath) ?? []
    }
    return detectGitWorkspaceSignals(workspacePath)
  }

  function getDomainPresets() {
    if (typeof config.getDomainReportPresets === 'function') {
      return config.getDomainReportPresets() ?? []
    }
    if (domainRuntime) return domainRuntime.getReportPresets(config.domainExtensions)
    return collectInlineDomainReportPresets(config.domainExtensions)
  }

  function getDomainStageViews() {
    if (typeof config.getDomainStageViews === 'function') {
      return config.getDomainStageViews() ?? []
    }
    if (domainRuntime) return domainRuntime.getStageViews(config.domainExtensions)
    return collectInlineDomainStageViews(config.domainExtensions)
  }

  function cacheKey(workspaceId, reportId, canonicalScope) {
    return `${workspaceId || '__unbound__'}::${reportId}::${canonicalScope}`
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
        ...(preset.span ? { span: preset.span } : {}),
        ...(preset.stageViewId ? { stageViewId: preset.stageViewId } : {}),
        ...(preset.subscribesTo ? { subscribesTo: preset.subscribesTo } : {}),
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

    // 2. Workspace stage orchestration, Analysis Index, Variable Dictionary, and local presets
    let localPresetCount = 0
    let stageConfig = null
    let workspaceStageViews = []
    let evaluatedIndexes = []
    let analysisIndexFingerprint = null
    let variableDictionary = null
    let variableDictionariesMeta = []

    const dictQuery = url.searchParams.get('dictQuery') ?? ''
    const dictGroup = url.searchParams.get('dictGroup') ?? ''
    const dictOffsetRaw = Number.parseInt(url.searchParams.get('dictOffset') ?? '0', 10)
    const dictLimitRaw = Number.parseInt(url.searchParams.get('dictLimit') ?? String(DEFAULT_VARIABLE_DICTIONARY_SLICE_LIMIT), 10)

    if (workspace) {
      const stageAssets = await loadWorkspaceStageAssets(workspace.path)
      warnings.push(...stageAssets.warnings)
      stageConfig = stageAssets.stageConfig
      workspaceStageViews = stageAssets.stageViews

      evaluatedIndexes = []
      for (const idxDef of stageAssets.analysisIndexes) {
        evaluatedIndexes.push(await evaluateAnalysisIndex(workspace.path, idxDef))
      }
      analysisIndexFingerprint = computeWorkspaceAnalysisIndexFingerprint(evaluatedIndexes)
      const indexById = new Map(evaluatedIndexes.map((idx) => [idx.id, idx]))
      const indexByPath = new Map(evaluatedIndexes.map((idx) => [idx.indexPath, idx]))

      if (stageAssets.variableDictionaries.length > 0) {
        variableDictionary = sliceVariableDictionary(stageAssets.variableDictionaries[0], {
          query: dictQuery,
          group: dictGroup,
          offset: Number.isNaN(dictOffsetRaw) ? 0 : dictOffsetRaw,
          limit: Number.isNaN(dictLimitRaw) ? DEFAULT_VARIABLE_DICTIONARY_SLICE_LIMIT : dictLimitRaw,
        })
        variableDictionariesMeta = stageAssets.variableDictionaries.map((d) => ({
          id: d.id,
          title: d.title,
          totalVariables: d.variables.length,
          defaultMissingCodeCount: d.defaultMissingCodes.length,
        }))
      }

      const { presets: localPresets, warnings: localWarnings } = await loadWorkspaceLocalPresets(workspace.path)
      warnings.push(...localWarnings)
      localPresetCount = localPresets.length

      for (const preset of localPresets) {
        let status = 'ready'
        let statusReason
        let fingerprint
        let stale = false
        const linkedIndex = (preset.analysisIndexId ? indexById.get(preset.analysisIndexId) : null)
          ?? indexByPath.get(preset.sourcePath)
          ?? null
        try {
          const { targetReal } = await resolveStrictWorkspaceFile(workspace.path, preset.sourcePath, {
            allowedExtensions: REPORT_DATA_EXTENSIONS,
          })
          fingerprint = await computeDataFileFingerprint(targetReal, preset.engine)
          const effectiveFp = linkedIndex?.effectiveFingerprint || fingerprint
          const lastQueried = lastQueriedByReport.get(reportScopeKey(workspaceId, preset.id))
          if (lastQueried && lastQueried.fingerprint && lastQueried.fingerprint !== effectiveFp && lastQueried.fingerprint !== fingerprint) {
            stale = true
          }
          if (linkedIndex?.stale) {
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
          ...(preset.span ? { span: preset.span } : {}),
          ...(preset.stageViewId ? { stageViewId: preset.stageViewId } : {}),
          ...(preset.subscribesTo ? { subscribesTo: preset.subscribesTo } : {}),
          ...(linkedIndex ? { analysisIndexId: linkedIndex.id, analysisIndexFingerprint: linkedIndex.effectiveFingerprint } : {}),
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
            ...(linkedIndex ? { analysisIndexId: linkedIndex.id, analysisIndexFingerprint: linkedIndex.effectiveFingerprint } : {}),
          },
        })
        if (card) cards.push(card)
      }

      // 3. Auto-discovered read-only db-probe summary cards ONLY when no local presets and no Analysis Index exist
      if (localPresetCount === 0 && evaluatedIndexes.length === 0) {
        const probeCards = await buildDbProbeCards(workspace.path, config, warnings)
        cards.push(...probeCards)
      }

      // 4. `.phytory/` work-item frontier & delivery summary card if `.phytory/` exists
      const progressCard = await buildWorkspaceProgressCard(workspaceId, workspace.path)
      if (progressCard) cards.push(progressCard)
    }

    // Merge workspace stageViews + signal-matched domain-pack stageViews
    const mergedStageViews = mergeStageViewsWithDomainViews(
      workspaceStageViews,
      getDomainStageViews(),
      workspaceSignals,
    )
    const sharedFilters = collectAllSharedFilterDefs(stageConfig, mergedStageViews)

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
      stageViews: mergedStageViews,
      defaultStageViewId: stageConfig?.defaultViewId ?? mergedStageViews[0]?.id ?? null,
      sharedFilters,
      focusEntityKey: stageConfig?.focusEntityKey ?? null,
      excludeSemanticMissingDefault: stageConfig?.excludeSemanticMissingDefault ?? true,
      analysisIndexFingerprint,
      analysisIndex: evaluatedIndexes[0] ?? null,
      analysisIndexes: evaluatedIndexes,
      variableDictionary,
      variableDictionaries: variableDictionariesMeta,
      warnings,
    })
  }

  async function handleQuery(req, res) {
    const body = await readHostJsonBody(req, {
      maxBytes: MAX_QUERY_BODY_BYTES,
      allowEmpty: false,
      allowedFields: [
        'workspaceId',
        'reportId',
        'filters',
        'sharedFilters',
        'focusedEntity',
        'excludeSemanticMissing',
        'forceRefresh',
      ],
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
    if (body.excludeSemanticMissing !== undefined && typeof body.excludeSemanticMissing !== 'boolean') {
      fail(400, 'excludeSemanticMissing must be a boolean')
    }
    const focusedEntityCheck = validateQueryFocusedEntity(body.focusedEntity)
    if (!focusedEntityCheck.ok) {
      fail(400, focusedEntityCheck.error)
    }

    let workspaceId = null
    let workspace = null
    if (body.workspaceId !== undefined && body.workspaceId !== null && String(body.workspaceId).trim() !== '') {
      workspaceId = validateWorkspaceId(body.workspaceId, { message: 'invalid workspaceId' })
      workspace = resolveWorkspace(ctx, workspaceId, {
        registryUnavailableMessage: 'workspace registry unavailable',
        notFoundMessage: 'workspace not found',
      })
    }

    const workspaceSignals = workspace ? await detectSignalsForWorkspace(workspace.path) : []
    const stageAssets = workspace
      ? await loadWorkspaceStageAssets(workspace.path)
      : { stageConfig: null, stageViews: [], analysisIndexes: [], variableDictionaries: [], warnings: [] }
    const mergedStageViews = mergeStageViewsWithDomainViews(
      stageAssets.stageViews,
      getDomainStageViews(),
      workspaceSignals,
    )
    const allSharedFilterDefs = collectAllSharedFilterDefs(stageAssets.stageConfig, mergedStageViews)
    const sharedFilterCheck = validateQuerySharedFilters(body.sharedFilters, allSharedFilterDefs)
    if (!sharedFilterCheck.ok) {
      fail(400, sharedFilterCheck.error)
    }
    const requestedExcludeMissing = body.excludeSemanticMissing !== undefined
      ? body.excludeSemanticMissing
      : (stageAssets.stageConfig?.excludeSemanticMissingDefault ?? true)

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

      const { targetReal } = await resolveStrictWorkspaceFile(workspace.path, localPreset.sourcePath, {
        allowedExtensions: REPORT_DATA_EXTENSIONS,
      })
      const fileFingerprint = await computeDataFileFingerprint(targetReal, localPreset.engine)
      const matchedIndexDef = (localPreset.analysisIndexId
        ? stageAssets.analysisIndexes.find((i) => i.id === localPreset.analysisIndexId)
        : null)
        ?? stageAssets.analysisIndexes.find((i) => i.indexPath === localPreset.sourcePath)
        ?? null
      const evaluatedIndex = matchedIndexDef
        ? await evaluateAnalysisIndex(workspace.path, matchedIndexDef)
        : null
      const effectiveIndexFingerprint = evaluatedIndex?.effectiveFingerprint ?? fileFingerprint

      const effectiveExcludeMissing = localPreset.subscribesTo?.respectsSemanticMissing === false
        ? false
        : requestedExcludeMissing
      const {
        effectiveParams,
        subscribedSharedFilters,
        effectiveFocusedEntity,
      } = buildEffectiveQueryParams(
        localPreset,
        filterCheck.values,
        sharedFilterCheck.values,
        focusedEntityCheck.entity,
        effectiveExcludeMissing,
      )

      const missingCodesByCol = effectiveExcludeMissing
        ? collectMissingCodesByColumn(stageAssets.variableDictionaries, localPreset)
        : {}

      const canonicalScope = canonicalizeReportFilters({
        indexFingerprint: effectiveIndexFingerprint,
        sharedFilters: subscribedSharedFilters,
        focusedEntity: effectiveFocusedEntity,
        excludeSemanticMissing: effectiveExcludeMissing,
        cardFilters: filterCheck.values,
      })
      const cKey = cacheKey(workspaceId, reportId, canonicalScope)
      const sKey = reportScopeKey(workspaceId, reportId)
      const cached = queryCache.get(cKey)
      const now = nowFn()

      if (!forceRefresh && cached && cached.fingerprint === effectiveIndexFingerprint && (now - cached.cachedAt) <= cacheTtlMs) {
        return send(res, 200, {
          ...cached.response,
          cached: true,
          stale: false,
        })
      }

      const maxRows = Math.min(localPreset.maxRows ?? DEFAULT_REPORT_QUERY_ROWS, MAX_REPORT_QUERY_ROWS)
      const queryResult = await queryLocalDataFile(
        localPreset.engine,
        targetReal,
        sqlCheck.sql,
        effectiveParams,
        maxRows,
        config,
        missingCodesByCol,
      )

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
        ...(localPreset.span ? { span: localPreset.span } : {}),
        ...(localPreset.stageViewId ? { stageViewId: localPreset.stageViewId } : {}),
        ...(localPreset.subscribesTo ? { subscribesTo: localPreset.subscribesTo } : {}),
        ...(evaluatedIndex ? { analysisIndexId: evaluatedIndex.id, analysisIndexFingerprint: evaluatedIndex.effectiveFingerprint } : {}),
        excludeSemanticMissing: effectiveExcludeMissing,
        ...(effectiveFocusedEntity !== null ? { focusedEntity: effectiveFocusedEntity } : {}),
        status: 'ready',
        stale: false,
        fingerprint: fileFingerprint,
        filters: localPreset.filters,
        activeFilters: { ...subscribedSharedFilters, ...filterCheck.values },
        blocks,
        ...(chart ? { chart } : {}),
        table,
        provenance: {
          presetPath: localPreset.presetPath,
          sourcePath: localPreset.sourcePath,
          engine: queryResult.engine,
          rowCount: queryResult.rowCount,
          truncated: queryResult.truncated,
          excludeSemanticMissing: effectiveExcludeMissing,
          ...(evaluatedIndex ? { analysisIndexId: evaluatedIndex.id, analysisIndexFingerprint: evaluatedIndex.effectiveFingerprint } : {}),
        },
        updatedAt: now,
      })

      const response = {
        ok: true,
        cached: false,
        stale: false,
        fingerprint: fileFingerprint,
        analysisIndexFingerprint: effectiveIndexFingerprint,
        excludeSemanticMissing: effectiveExcludeMissing,
        card,
        table,
        ...(chart ? { chart } : {}),
        warnings: queryResult.warnings,
      }
      setCacheEntry(cKey, sKey, { fingerprint: effectiveIndexFingerprint, cachedAt: now, response })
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

    const domainExcludeMissing = domainPreset.subscribesTo?.respectsSemanticMissing === false
      ? false
      : requestedExcludeMissing
    const {
      subscribedSharedFilters: domainSharedFilters,
      effectiveFocusedEntity: domainFocusedEntity,
    } = buildEffectiveQueryParams(
      domainPreset,
      filterCheck.values,
      sharedFilterCheck.values,
      focusedEntityCheck.entity,
      domainExcludeMissing,
    )

    if (domainPreset.mode === 'isolated-panel') {
      const card = normalizeReportStageCard({
        id: domainPreset.id,
        kind: 'preset',
        title: domainPreset.title,
        ...(domainPreset.description ? { description: domainPreset.description } : {}),
        badge: domainPreset.badge || domainPreset.packId || '领域包微面板',
        source: 'domain_pack',
        ...(domainPreset.packId ? { packId: domainPreset.packId } : {}),
        ...(domainPreset.span ? { span: domainPreset.span } : {}),
        ...(domainPreset.stageViewId ? { stageViewId: domainPreset.stageViewId } : {}),
        ...(domainPreset.subscribesTo ? { subscribesTo: domainPreset.subscribesTo } : {}),
        excludeSemanticMissing: domainExcludeMissing,
        ...(domainFocusedEntity !== null ? { focusedEntity: domainFocusedEntity } : {}),
        status: 'ready',
        stale: false,
        filters: domainPreset.filters,
        activeFilters: { ...domainSharedFilters, ...filterCheck.values },
        isolatedPanelUrl: domainPreset.isolatedPanelUrl,
      })
      return send(res, 200, { ok: true, cached: false, stale: false, card, warnings: [] })
    }

    const sidecarResult = await queryDomainSidecarPreset(domainPreset, {
      workspaceId,
      workspacePath: workspace?.path ?? null,
      filters: filterCheck.values,
      sharedFilters: domainSharedFilters,
      focusedEntity: domainFocusedEntity,
      excludeSemanticMissing: domainExcludeMissing,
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
    if (RESERVED_REPORT_SLUGS.has(slugCheck.slug)) {
      fail(400, `slug "${slugCheck.slug}" is reserved for workspace stage configuration`)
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
      ...(presetCheck.preset.schemaVersion ? { schemaVersion: presetCheck.preset.schemaVersion } : {}),
      id: presetCheck.preset.id,
      title: presetCheck.preset.title,
      ...(presetCheck.preset.description ? { description: presetCheck.preset.description } : {}),
      ...(presetCheck.preset.badge ? { badge: presetCheck.preset.badge } : {}),
      ...(presetCheck.preset.span ? { span: presetCheck.preset.span } : {}),
      ...(presetCheck.preset.stageViewId ? { stageViewId: presetCheck.preset.stageViewId } : {}),
      ...(presetCheck.preset.subscribesTo ? { subscribesTo: presetCheck.preset.subscribesTo } : {}),
      ...(presetCheck.preset.analysisIndexId ? { analysisIndexId: presetCheck.preset.analysisIndexId } : {}),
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
