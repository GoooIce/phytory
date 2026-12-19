/**
 * Host read-only Exploration Stage configuration loader, read-only workspace data slice service,
 * and current-session artifact aggregator (ADR-0016 / ADR-0020 / ADR-0034 / ADR-0036 / ADR-0039).
 *
 * Mounted under `/thoughtdag/api/workbench/reports/*` behind `fence()`:
 *   - `GET  /list?workspaceId=...&sessionId=...`
 *   - `POST /data-slice`
 *
 * Retired endpoints (return `404`):
 *   - `POST /save-view` (ADR-0039: cross-session persistence goes through Send to Canvas)
 *
 * Guarantees:
 *   - Strictly read-only execution (`PRAGMA query_only = ON` + `immutable=1`/WAL snapshot for SQLite;
 *     sanitized Python helper with `read_only=True` & `enable_external_access = false` for DuckDB/Parquet/CSV).
 *   - Hard row cap `<= 500`, timeout cap `<= 10s`, zero shell execution (`shell: false`).
 *   - Strictly session-scoped artifact restoration (zero cross-session scanning or auto system cards).
 *   - Isolated from append-only ledgers (ADR-0002) and strictly domain-neutral (ADR-0008).
 */
import { createHash } from 'node:crypto'
import { lstat, readdir, readFile, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { zstdDecompressSync } from 'node:zlib'
import {
  WORKSPACE_DATA_ALLOWED_EXTENSIONS,
  validateWorkspaceDataBinding,
} from '../../packages/workbench-protocols/src/phytory-ui-contract.mjs'
import {
  DEFAULT_VARIABLE_DICTIONARY_SLICE_LIMIT,
  MAX_REPORT_QUERY_ROWS,
  WORKSPACE_REPORT_STAGE_SCHEMA_VERSION,
  extractSessionArtifactCards,
  parseSessionLogJsonl,
  resolveVariableMissingCodes,
  sliceVariableDictionary,
  validateAnalysisIndexManifest,
  validateStageViewDef,
  validateVariableDictionary,
  validateWorkspaceStageConfig,
} from '../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs'
import {
  HostRouteError,
  detectGitWorkspaceSignals,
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
import {
  REPORT_DATA_EXTENSIONS,
  computeDataFileFingerprint,
  queryLocalDataFile,
  resolveStrictWorkspaceFile,
} from './readonly-data-engine.mjs'

const MAX_DATA_SLICE_BODY_BYTES = 64 * 1024
const MAX_STAGE_VIEW_FILE_BYTES = 128 * 1024
const MAX_STAGE_CONFIG_BYTES = 256 * 1024
const MAX_ANALYSIS_INDEX_BYTES = 512 * 1024
const MAX_VARIABLE_DICTIONARY_BYTES = 8 * 1024 * 1024
const MAX_SOURCE_HASH_BYTES = 32 * 1024 * 1024
const MAX_DATA_SLICE_TEXT_BYTES = 32 * 1024 * 1024
const MAX_DATA_SLICE_JSON_BYTES = 16 * 1024 * 1024
const MAX_DATA_SLICE_SCAN_ROWS = 250_000
const SAFE_SQL_IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/
const MAX_SESSION_ARTIFACTS = 24
const MAX_DISK_SESSION_BYTES = 4 * 1024 * 1024
const MAX_FALLBACK_SESSION_CANDIDATES = 32

const SESSION_LOG_RE = /^session(?:\.v(\d+))?\.jsonl(?:\.zstd?)?$/
const ZSTD_MAGIC = 4247762216 // 0xFD2FB528 LE

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

const STRICT_NUMERIC_LITERAL_RE = /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?$/

function coerceTabularScalar(rawText, wasQuoted = false) {
  if (typeof rawText !== 'string') return null
  if (!wasQuoted && rawText === '') return null
  const trimmed = rawText.trim()
  if (!wasQuoted && trimmed === '') return null
  if (!wasQuoted) {
    const lower = trimmed.toLowerCase()
    if (lower === 'true') return true
    if (lower === 'false') return false
    if (lower === 'null' || lower === 'na' || lower === 'nan') return null
    if (STRICT_NUMERIC_LITERAL_RE.test(trimmed)) {
      const num = Number(trimmed)
      if (Number.isFinite(num)) {
        if (!trimmed.includes('.') && !trimmed.includes('e') && !trimmed.includes('E') && !Number.isSafeInteger(num)) {
          return rawText
        }
        return num
      }
    }
  }
  return rawText
}

function sanitizeJsonCellValue(val) {
  if (val === null || val === undefined) return null
  if (typeof val === 'boolean' || typeof val === 'string') return val
  if (typeof val === 'number') return Number.isFinite(val) ? val : null
  try {
    return JSON.stringify(val)
  } catch {
    return String(val)
  }
}

function createSchemaAccumulator(columns) {
  return columns.map((name) => ({
    name,
    nullable: false,
    seenNumber: false,
    seenBoolean: false,
    seenString: false,
    min: Infinity,
    max: -Infinity,
  }))
}

function observeRowForSchema(accumulators, rowObj) {
  for (let i = 0; i < accumulators.length; i += 1) {
    const acc = accumulators[i]
    const v = rowObj[acc.name]
    if (v === null || v === undefined || v === '') {
      acc.nullable = true
    } else if (typeof v === 'number' && Number.isFinite(v)) {
      acc.seenNumber = true
      if (v < acc.min) acc.min = v
      if (v > acc.max) acc.max = v
    } else if (typeof v === 'boolean') {
      acc.seenBoolean = true
    } else {
      acc.seenString = true
    }
  }
}

function finalizeSchemaAccumulator(accumulators) {
  return accumulators.map((acc) => {
    let type = 'null'
    if (acc.seenString || (acc.seenNumber && acc.seenBoolean)) type = 'string'
    else if (acc.seenNumber) type = 'number'
    else if (acc.seenBoolean) type = 'boolean'
    return {
      name: acc.name,
      type,
      nullable: acc.nullable,
      ...(type === 'number' && Number.isFinite(acc.min) && Number.isFinite(acc.max)
        ? { min: acc.min, max: acc.max }
        : {}),
    }
  })
}

function rowMatchesBindingFilter(rowObj, filterColumn, filterValue) {
  if (!filterColumn || filterValue === undefined || filterValue === null || filterValue === '') {
    return true
  }
  if (!Object.hasOwn(rowObj, filterColumn)) return false
  const cell = rowObj[filterColumn]
  if (cell === filterValue) return true
  return String(cell ?? '') === String(filterValue)
}

function parseDelimitedTextSlice(rawText, delimiter, options = {}) {
  const {
    requestedColumns = null,
    limit = 200,
    offset = 0,
    filterColumn = null,
    filterValue = undefined,
  } = options
  const text = rawText.charCodeAt(0) === 0xfeff ? rawText.slice(1) : rawText
  const warnings = []
  const len = text.length

  let pos = 0
  const readNextRecord = () => {
    if (pos >= len) return null
    const fields = []
    let field = ''
    let inQuotes = false
    let wasQuoted = false
    let atFieldStart = true

    while (pos < len) {
      const ch = text[pos]
      if (inQuotes) {
        if (ch === '"') {
          if (pos + 1 < len && text[pos + 1] === '"') {
            field += '"'
            pos += 2
            continue
          }
          inQuotes = false
          pos += 1
          continue
        }
        field += ch
        pos += 1
        continue
      }

      if (atFieldStart && ch === '"') {
        inQuotes = true
        wasQuoted = true
        atFieldStart = false
        pos += 1
        continue
      }
      if (ch === delimiter) {
        fields.push({ raw: field, quoted: wasQuoted })
        field = ''
        wasQuoted = false
        atFieldStart = true
        pos += 1
        continue
      }
      if (ch === '\r' || ch === '\n') {
        if (ch === '\r' && pos + 1 < len && text[pos + 1] === '\n') pos += 2
        else pos += 1
        fields.push({ raw: field, quoted: wasQuoted })
        return fields
      }
      field += ch
      atFieldStart = false
      pos += 1
    }
    fields.push({ raw: field, quoted: wasQuoted })
    return fields
  }

  // Skip leading blank lines
  let headerRecord = null
  while (pos < len) {
    const rec = readNextRecord()
    if (!rec) break
    if (rec.length === 1 && rec[0].raw.trim() === '' && !rec[0].quoted) continue
    headerRecord = rec
    break
  }
  if (!headerRecord || headerRecord.length === 0) {
    return {
      columns: [],
      schema: [],
      rows: [],
      totalRows: 0,
      truncated: false,
      warnings,
    }
  }

  const allColumns = headerRecord.map((cell, idx) => {
    const clean = cell.raw.trim()
    return clean || `col_${idx + 1}`
  })
  const projectedColumns = Array.isArray(requestedColumns) && requestedColumns.length > 0
    ? requestedColumns.filter((col) => allColumns.includes(col))
    : allColumns
  if (Array.isArray(requestedColumns) && projectedColumns.length < requestedColumns.length) {
    const missing = requestedColumns.filter((col) => !allColumns.includes(col))
    warnings.push(`部分请求字段在数据源中不存在：${missing.join(', ')}`)
  }
  const effectiveColumns = projectedColumns.length > 0 ? projectedColumns : allColumns
  const schemaAcc = createSchemaAccumulator(effectiveColumns)

  const rows = []
  let matchedRows = 0
  let scannedRows = 0
  let scanCapped = false

  while (pos < len) {
    if (scannedRows >= MAX_DATA_SLICE_SCAN_ROWS) {
      scanCapped = true
      warnings.push(`数据文件超过 ${MAX_DATA_SLICE_SCAN_ROWS} 行扫描上限，统计结果按前 ${MAX_DATA_SLICE_SCAN_ROWS} 行截断`)
      break
    }
    const rec = readNextRecord()
    if (!rec) break
    if (rec.length === 1 && rec[0].raw === '' && !rec[0].quoted) continue
    scannedRows += 1

    const fullRow = {}
    for (let c = 0; c < allColumns.length; c += 1) {
      const cell = rec[c]
      fullRow[allColumns[c]] = cell ? coerceTabularScalar(cell.raw, cell.quoted) : null
    }
    if (!rowMatchesBindingFilter(fullRow, filterColumn, filterValue)) {
      continue
    }

    const projectedRow = {}
    for (const col of effectiveColumns) {
      projectedRow[col] = Object.hasOwn(fullRow, col) ? fullRow[col] : null
    }
    observeRowForSchema(schemaAcc, projectedRow)

    if (matchedRows >= offset && rows.length < limit) {
      rows.push(projectedRow)
    }
    matchedRows += 1
  }

  const truncated = scanCapped || (offset + rows.length) < matchedRows
  return {
    columns: effectiveColumns,
    schema: finalizeSchemaAccumulator(schemaAcc),
    rows,
    totalRows: matchedRows,
    truncated,
    warnings,
  }
}

function parseJsonDataSlice(parsedJson, options = {}) {
  const {
    requestedColumns = null,
    limit = 200,
    offset = 0,
    filterColumn = null,
    filterValue = undefined,
    recordsKey = null,
  } = options
  const warnings = []

  let rawRecords = null
  if (Array.isArray(parsedJson)) {
    rawRecords = parsedJson
  } else if (isPlainObject(parsedJson)) {
    const candidateKeys = [
      ...(recordsKey ? [recordsKey] : []),
      'rows',
      'data',
      'items',
      'records',
      'values',
    ]
    for (const key of candidateKeys) {
      if (Array.isArray(parsedJson[key])) {
        rawRecords = parsedJson[key]
        break
      }
    }
  }

  if (!Array.isArray(rawRecords)) {
    fail(422, 'JSON data source must be an array of records or an object containing a rows/data/items array')
  }

  const discoveredCols = []
  const seenCols = new Set()
  const maxInspect = Math.min(rawRecords.length, MAX_DATA_SLICE_SCAN_ROWS)
  for (let i = 0; i < Math.min(maxInspect, 200); i += 1) {
    const item = rawRecords[i]
    if (isPlainObject(item)) {
      for (const k of Object.keys(item)) {
        if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue
        if (!seenCols.has(k) && discoveredCols.length < 128) {
          seenCols.add(k)
          discoveredCols.push(k)
        }
      }
    }
  }

  const effectiveColumns = Array.isArray(requestedColumns) && requestedColumns.length > 0
    ? requestedColumns.filter((col) => seenCols.size === 0 || seenCols.has(col))
    : discoveredCols
  const finalColumns = effectiveColumns.length > 0 ? effectiveColumns : discoveredCols
  const schemaAcc = createSchemaAccumulator(finalColumns)

  const rows = []
  let matchedRows = 0
  for (let i = 0; i < maxInspect; i += 1) {
    const item = rawRecords[i]
    if (!isPlainObject(item)) continue
    if (!rowMatchesBindingFilter(item, filterColumn, filterValue)) continue
    const projectedRow = {}
    for (const col of finalColumns) {
      projectedRow[col] = sanitizeJsonCellValue(item[col])
    }
    observeRowForSchema(schemaAcc, projectedRow)
    if (matchedRows >= offset && rows.length < limit) {
      rows.push(projectedRow)
    }
    matchedRows += 1
  }

  const scanCapped = rawRecords.length > MAX_DATA_SLICE_SCAN_ROWS
  const truncated = scanCapped || (offset + rows.length) < matchedRows
  return {
    columns: finalColumns,
    schema: finalizeSchemaAccumulator(schemaAcc),
    rows,
    totalRows: matchedRows,
    truncated,
    warnings,
  }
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
    const file = await readStrictWorkspaceJsonFile(workspacePath, relPath, MAX_STAGE_VIEW_FILE_BYTES, '舞台视角配置')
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

function collectMissingCodesByColumn(dictionaries) {
  if (!Array.isArray(dictionaries) || dictionaries.length === 0) return {}
  const out = {}
  for (const dict of dictionaries) {
    for (const v of dict.variables ?? []) {
      if (!v?.name || !SAFE_SQL_IDENT_RE.test(v.name)) continue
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

// --- Session artifact extraction (strictly scoped to requested sessionId) ---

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

async function collectSessionSourceById(ctx, workspacePath, requestedSessionId, config = {}) {
  const cleanSessionId = typeof requestedSessionId === 'string' ? requestedSessionId.trim() : ''
  if (!cleanSessionId) return null
  const workspaceTarget = workspacePath ? await normalizeRealPathForCompare(workspacePath) : null

  // 1. Live in-memory session from ctx.sessions
  const sessionsSvc = safeService(ctx, 'sessions')
  if (sessionsSvc) {
    let live = null
    if (typeof sessionsSvc.get === 'function') {
      try {
        live = sessionsSvc.get(cleanSessionId) ?? null
      } catch { /* ignore */ }
    }
    if (!live && typeof sessionsSvc.sessionOf === 'function') {
      try {
        live = sessionsSvc.sessionOf(cleanSessionId) ?? null
      } catch { /* ignore */ }
    }
    if (!live && typeof sessionsSvc.list === 'function') {
      try {
        const rawList = sessionsSvc.list()
        if (Array.isArray(rawList)) {
          live = rawList.find((item) => item && item.id === cleanSessionId) ?? null
        }
      } catch { /* ignore */ }
    }
    if (live) {
      const cwd = live?.cwd ?? live?.workingDirectory ?? live?.meta?.cwd ?? live?.header?.meta?.cwd
      if (workspaceTarget) {
        const sessionCwd = await normalizeRealPathForCompare(cwd)
        if (!sessionCwd || sessionCwd !== workspaceTarget) return null
      }
      const events = typeof live?.snapshotEvents === 'function'
        ? live.snapshotEvents()
        : (Array.isArray(live?.events) ? live.events : [])
      const updatedAt = Number(live?.updatedAt ?? live?.mtime ?? Date.now())
      return { id: cleanSessionId, cwd: cwd || null, events, updatedAt }
    }
  }

  // 2. Durable disk session log matching strictly cleanSessionId (when dshHome is configured)
  const dshHome = typeof config.dshHome === 'string' && config.dshHome.trim() ? config.dshHome.trim() : null
  if (dshHome) {
    const sessionsRoot = join(dshHome, 'sessions')
    const wsDirs = await readdir(sessionsRoot, { withFileTypes: true }).catch(() => [])
    const exactCandidates = []
    const fallbackCandidates = []
    for (const wsDir of wsDirs) {
      if (!wsDir.isDirectory() || wsDir.isSymbolicLink()) continue
      const sDirs = await readdir(join(sessionsRoot, wsDir.name), { withFileTypes: true }).catch(() => [])
      for (const sDir of sDirs) {
        if (!sDir.isDirectory() || sDir.isSymbolicLink()) continue
        if (sDir.name !== cleanSessionId && exactCandidates.length > 0) continue
        const files = await readdir(join(sessionsRoot, wsDir.name, sDir.name)).catch(() => [])
        const best = files
          .map((n) => ({ n, m: SESSION_LOG_RE.exec(n) }))
          .filter((x) => x.m !== null)
          .sort((a, b) => Number(b.m[1] ?? 0) - Number(a.m[1] ?? 0))[0]
        if (!best) continue
        const logPath = join(sessionsRoot, wsDir.name, sDir.name, best.n)
        const st = await stat(logPath).catch(() => null)
        if (!st || !st.isFile() || st.size === 0 || st.size > MAX_DISK_SESSION_BYTES) continue
        const entry = { sessionDir: sDir.name, logPath, fileName: best.n, mtime: st.mtimeMs }
        if (sDir.name === cleanSessionId) {
          exactCandidates.push(entry)
        } else {
          fallbackCandidates.push(entry)
        }
      }
    }
    const candidates = exactCandidates.length > 0
      ? exactCandidates
      : fallbackCandidates
          .sort((a, b) => b.mtime - a.mtime)
          .slice(0, MAX_FALLBACK_SESSION_CANDIDATES)
    for (const cand of candidates) {
      const rawBuf = await readFile(cand.logPath).catch(() => null)
      if (!rawBuf) continue
      const text = decodeSessionFileText(rawBuf, cand.fileName)
      if (!text) continue
      const parsedLog = parseSessionLogJsonl(text)
      const sessionId = parsedLog.sessionId || cand.sessionDir
      if (sessionId !== cleanSessionId) continue
      const sessionCwd = parsedLog.cwd
      if (workspaceTarget) {
        const normalizedCwd = await normalizeRealPathForCompare(sessionCwd)
        if (!normalizedCwd || normalizedCwd !== workspaceTarget) return null
      }
      return { id: sessionId, cwd: sessionCwd, events: parsedLog.events, updatedAt: cand.mtime }
    }
  }

  return null
}

async function extractSessionArtifactsForId(ctx, workspacePath, requestedSessionId, config = {}) {
  if (!requestedSessionId) return []
  const session = await collectSessionSourceById(ctx, workspacePath, requestedSessionId, config)
  if (!session) return []
  return extractSessionArtifactCards(session.events, {
    sessionId: session.id,
    updatedAt: session.updatedAt,
  })
    .sort((a, b) => Number(b.updatedAt ?? 0) - Number(a.updatedAt ?? 0))
    .slice(0, MAX_SESSION_ARTIFACTS)
}

/**
 * Create the host HTTP handler for `/thoughtdag/api/workbench/reports/*`.
 */
export function createWorkspaceReportsHandler(ctx, config = {}) {
  const prefix = `${normalizeMountPrefix(config.mountPrefix)}/api/workbench/reports`
  const trusted = trustedHostSet(config.trustedHosts)

  function detectSignalsForWorkspace(workspacePath) {
    if (typeof config.detectWorkspaceSignals === 'function') {
      return config.detectWorkspaceSignals(workspacePath) ?? []
    }
    return detectGitWorkspaceSignals(workspacePath)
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

    const rawSessionId = url.searchParams.get('sessionId')
    const requestedSessionId = rawSessionId !== null && rawSessionId.trim() !== ''
      ? rawSessionId.trim()
      : null

    const warnings = []
    const cards = []
    const workspaceSignals = detectSignalsForWorkspace(workspace?.path ?? null)

    // 1. Optional workspace stage configuration, Analysis Index, and Variable Dictionary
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
    }

    const sharedFilters = collectAllSharedFilterDefs(stageConfig, workspaceStageViews)

    // 2. Current-session artifacts ONLY (ADR-0039: zero cross-session scanning, zero saved views, zero auto system cards)
    if (requestedSessionId) {
      const artifactCards = await extractSessionArtifactsForId(
        ctx,
        workspace?.path ?? null,
        requestedSessionId,
        config,
      )
      cards.push(...artifactCards)
    }

    return send(res, 200, {
      schemaVersion: WORKSPACE_REPORT_STAGE_SCHEMA_VERSION,
      workspaceId,
      workspaceBound: Boolean(workspace),
      cards,
      workspaceSignals,
      stageViews: workspaceStageViews,
      defaultStageViewId: stageConfig?.defaultViewId ?? workspaceStageViews[0]?.id ?? null,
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

  async function handleDataSlice(req, res) {
    const body = await readHostJsonBody(req, {
      maxBytes: MAX_DATA_SLICE_BODY_BYTES,
      allowEmpty: false,
      allowedFields: [
        'workspaceId',
        'path',
        'analysisIndexId',
        'indexId',
        'table',
        'columns',
        'limit',
        'offset',
        'filterColumn',
        'filterValue',
        'recordsKey',
        'excludeSemanticMissing',
      ],
      messages: {
        tooLarge: 'request body too large',
        invalidJson: 'invalid JSON',
        objectRequired: 'JSON object required',
        unknownField: 'unknown field',
      },
    })

    const workspaceId = validateWorkspaceId(body.workspaceId, { message: 'invalid workspaceId' })
    const workspace = resolveWorkspace(ctx, workspaceId, {
      registryUnavailableMessage: 'workspace registry unavailable',
      notFoundMessage: 'workspace not found',
    })

    const rawSource = body.path !== undefined && body.path !== null && body.path !== ''
      ? body.path
      : (body.analysisIndexId || body.indexId ? `analysis-index:${String(body.analysisIndexId ?? body.indexId)}` : '')
    const bindingCheck = validateWorkspaceDataBinding(rawSource, {
      ...(body.columns !== undefined ? { columns: body.columns } : {}),
      ...(body.limit !== undefined ? { limit: body.limit } : {}),
      ...(body.offset !== undefined ? { offset: body.offset } : {}),
      ...(body.table !== undefined ? { table: body.table } : {}),
      ...(body.analysisIndexId !== undefined ? { analysisIndexId: body.analysisIndexId } : {}),
      ...(body.indexId !== undefined ? { indexId: body.indexId } : {}),
      ...(body.filterColumn !== undefined ? { filterColumn: body.filterColumn } : {}),
      ...(body.filterValue !== undefined ? { filterValue: body.filterValue } : {}),
      ...(body.recordsKey !== undefined ? { recordsKey: body.recordsKey } : {}),
    })
    if (!bindingCheck.ok) {
      fail(bindingCheck.securityError ? 403 : 400, bindingCheck.error)
    }
    const binding = bindingCheck.binding

    if (binding.sourceKind === 'file') {
      const resolved = await resolveStrictWorkspaceFile(workspace.path, binding.path, {
        allowedExtensions: WORKSPACE_DATA_ALLOWED_EXTENSIONS,
      })
      const maxBytes = binding.format === 'json' ? MAX_DATA_SLICE_JSON_BYTES : MAX_DATA_SLICE_TEXT_BYTES
      if (resolved.fileStat.size > maxBytes) {
        fail(413, `data file exceeds read-only slice limit (${maxBytes} bytes)`)
      }
      const fingerprint = `${Math.trunc(resolved.fileStat.mtimeMs)}:${resolved.fileStat.size}`
      const rawText = await readFile(resolved.targetReal, 'utf8')

      let sliced
      if (binding.format === 'json') {
        let parsedJson
        try {
          parsedJson = JSON.parse(rawText)
        } catch {
          fail(422, 'invalid JSON in workspace data file')
        }
        sliced = parseJsonDataSlice(parsedJson, {
          requestedColumns: binding.columns ?? null,
          limit: binding.limit,
          offset: binding.offset,
          filterColumn: binding.filterColumn ?? null,
          filterValue: binding.filterValue,
          recordsKey: binding.recordsKey ?? null,
        })
      } else {
        const delimiter = binding.format === 'tsv' ? '\t' : ','
        sliced = parseDelimitedTextSlice(rawText, delimiter, {
          requestedColumns: binding.columns ?? null,
          limit: binding.limit,
          offset: binding.offset,
          filterColumn: binding.filterColumn ?? null,
          filterValue: binding.filterValue,
        })
      }

      return send(res, 200, {
        ok: true,
        sourceKind: 'file',
        path: binding.path,
        format: binding.format,
        fingerprint,
        columns: sliced.columns,
        schema: sliced.schema,
        rows: sliced.rows,
        totalRows: sliced.totalRows,
        returnedRows: sliced.rows.length,
        offset: binding.offset,
        limit: binding.limit,
        truncated: sliced.truncated,
        warnings: sliced.warnings,
      })
    }

    // `sourceKind === 'analysis_index'`
    const stageAssets = await loadWorkspaceStageAssets(workspace.path)
    const indexDef = stageAssets.analysisIndexes.find((idx) => idx.id === binding.analysisIndexId) ?? null
    if (!indexDef) {
      fail(404, `Analysis Index not found: ${binding.analysisIndexId}`)
    }
    const targetTable = binding.table ?? indexDef.tables?.[0]?.name ?? ''
    if (!targetTable || !SAFE_SQL_IDENT_RE.test(targetTable)) {
      fail(400, 'Analysis Index data slice requires a valid table identifier')
    }
    if (Array.isArray(indexDef.tables) && indexDef.tables.length > 0) {
      const declared = indexDef.tables.some((t) => t.name === targetTable)
      if (!declared) {
        fail(403, `table "${targetTable}" is not declared in Analysis Index "${indexDef.id}"`)
      }
    }
    if (binding.columns) {
      for (const col of binding.columns) {
        if (!SAFE_SQL_IDENT_RE.test(col)) {
          fail(400, `invalid Analysis Index column identifier "${col}"`)
        }
      }
    }
    if (binding.filterColumn && !SAFE_SQL_IDENT_RE.test(binding.filterColumn)) {
      fail(400, `invalid Analysis Index filterColumn "${binding.filterColumn}"`)
    }

    const { targetReal } = await resolveStrictWorkspaceFile(workspace.path, indexDef.indexPath, {
      allowedExtensions: REPORT_DATA_EXTENSIONS,
    })
    const evaluatedIndex = await evaluateAnalysisIndex(workspace.path, indexDef)
    const selectClause = binding.columns && binding.columns.length > 0
      ? binding.columns.map((c) => `"${c}"`).join(', ')
      : '*'
    const hasFilter = Boolean(binding.filterColumn && binding.filterValue !== undefined)
    const whereClause = hasFilter ? ` WHERE "${binding.filterColumn}" = :filter_val` : ''
    const fetchLimit = Math.min(MAX_REPORT_QUERY_ROWS, binding.limit)
    const sql = `SELECT ${selectClause} FROM "${targetTable}"${whereClause} LIMIT ${fetchLimit + 1} OFFSET ${binding.offset}`
    const params = hasFilter ? { filter_val: binding.filterValue } : {}
    const effectiveExcludeMissing = body.excludeSemanticMissing !== false
    const missingCodesByCol = effectiveExcludeMissing
      ? collectMissingCodesByColumn(stageAssets.variableDictionaries)
      : {}

    const queryResult = await queryLocalDataFile(
      indexDef.engine,
      targetReal,
      sql,
      params,
      fetchLimit,
      config,
      missingCodesByCol,
    )

    const schemaAcc = createSchemaAccumulator(queryResult.columns)
    for (const row of queryResult.rows) {
      if (isPlainObject(row)) observeRowForSchema(schemaAcc, row)
    }

    return send(res, 200, {
      ok: true,
      sourceKind: 'analysis_index',
      analysisIndexId: indexDef.id,
      table: targetTable,
      format: 'analysis_index',
      fingerprint: evaluatedIndex.effectiveFingerprint,
      columns: queryResult.columns,
      schema: finalizeSchemaAccumulator(schemaAcc),
      rows: queryResult.rows,
      totalRows: binding.offset + queryResult.rows.length + (queryResult.truncated ? 1 : 0),
      returnedRows: queryResult.rows.length,
      offset: binding.offset,
      limit: fetchLimit,
      truncated: queryResult.truncated,
      warnings: queryResult.warnings,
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
      if (req.method === 'POST' && subpath === '/data-slice') {
        return await handleDataSlice(req, res)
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
