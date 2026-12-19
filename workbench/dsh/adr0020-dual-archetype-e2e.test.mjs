import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Readable } from 'node:stream'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import {
  WORKSPACE_REPORT_STAGE_SCHEMA_VERSION,
  validateStageAction,
} from '../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs'
import { buildStageActionTool } from './stage-action-tool.mjs'
import { createWorkspaceReportsHandler } from './workspace-reports.mjs'

const execFileAsync = promisify(execFile)
const REPO_ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)))

function resolvePythonBin() {
  if (typeof process.env.PHYTORY_PYTHON_BIN === 'string' && process.env.PHYTORY_PYTHON_BIN.trim()) {
    return process.env.PHYTORY_PYTHON_BIN.trim()
  }
  const venvPy = join(REPO_ROOT, '.venv', 'bin', 'python')
  return existsSync(venvPy) ? venvPy : 'python3'
}

function mockReq(method, url, body = null, headers = {}) {
  const chunks = body === null ? [] : [typeof body === 'string' ? body : JSON.stringify(body)]
  const req = Readable.from(chunks)
  req.method = method
  req.url = url
  req.headers = {
    host: '127.0.0.1:3080',
    ...(method === 'POST' ? { origin: 'http://127.0.0.1:3080', 'content-type': 'application/json' } : {}),
    ...headers,
  }
  return req
}

async function callHandler(handler, req) {
  const res = {
    status: 0,
    headers: {},
    body: Buffer.alloc(0),
    writeHead(status, headers = {}) {
      this.status = status
      this.headers = headers
    },
    end(chunk) {
      if (chunk !== undefined) {
        this.body = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))
      }
    },
  }
  await handler(req, res)
  return {
    status: res.status,
    headers: res.headers,
    json: res.body.length > 0 ? JSON.parse(res.body.toString('utf8')) : null,
  }
}

function makeCtx({ workspaces = {}, sessions = [] } = {}) {
  const wsMap = new Map(Object.entries(workspaces))
  const sessionMap = new Map(sessions.map((s) => [s.id, s]))
  return {
    workspaceRegistry: {
      get: (id) => wsMap.get(id),
    },
    sessions: {
      list: () => [...sessionMap.values()],
      get: (id) => sessionMap.get(id),
    },
  }
}

async function createDuckDbCohortFixture(pythonBin, dbPath) {
  const script = `
import sys
try:
    import duckdb
except Exception as exc:
    print(f"SKIP:{exc}")
    sys.exit(0)
con = duckdb.connect(sys.argv[1])
con.execute("""
CREATE TABLE longitudinal_panel (
  record_id INTEGER,
  subject_id VARCHAR,
  stratum VARCHAR,
  visit_num INTEGER,
  visit_band VARCHAR,
  response_code INTEGER,
  composite_index DOUBLE,
  auxiliary_metric DOUBLE
);
INSERT INTO longitudinal_panel VALUES
  (1, 'SUBJ-001', 'S1', 1, 'baseline', 0, 28.0, 42.0),
  (2, 'SUBJ-001', 'S1', 2, 'midterm',  1, 26.0, 39.0),
  (3, 'SUBJ-001', 'S1', 3, 'followup', 99, 9999.0, 8888.0),
  (4, 'SUBJ-002', 'S1', 1, 'baseline', 0, 24.0, 36.0),
  (5, 'SUBJ-002', 'S1', 2, 'midterm',  -4, -4.0, 88.0),
  (6, 'SUBJ-003', 'S2', 1, 'baseline', 1, 22.0, 30.0),
  (7, 'SUBJ-003', 'S2', 2, 'midterm',  2, 20.0, 28.0),
  (8, 'SUBJ-004', 'S2', 3, 'followup', 88, 8888.0, 99.0);
""")
con.close()
print("OK")
`
  const { stdout } = await execFileAsync(pythonBin, ['-E', '-s', '-c', script, dbPath], {
    timeout: 15_000,
  })
  return stdout.trim() === 'OK'
}

function seedSqliteCohortDb(dbPath, extraRows = []) {
  const db = new DatabaseSync(dbPath)
  db.exec(`
    CREATE TABLE IF NOT EXISTS longitudinal_panel (
      record_id INTEGER PRIMARY KEY,
      subject_id TEXT NOT NULL,
      stratum TEXT NOT NULL,
      visit_num INTEGER NOT NULL,
      visit_band TEXT NOT NULL,
      response_code INTEGER NOT NULL,
      composite_index REAL NOT NULL,
      auxiliary_metric REAL NOT NULL
    )
  `)
  const insert = db.prepare(`
    INSERT INTO longitudinal_panel
      (record_id, subject_id, stratum, visit_num, visit_band, response_code, composite_index, auxiliary_metric)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `)
  const rows = [
    [1, 'SUBJ-001', 'S1', 1, 'baseline', 0, 28.0, 42.0],
    [2, 'SUBJ-001', 'S1', 2, 'midterm', 1, 26.0, 39.0],
    [3, 'SUBJ-001', 'S1', 3, 'followup', 99, 9999.0, 8888.0],
    [4, 'SUBJ-002', 'S1', 1, 'baseline', 0, 24.0, 36.0],
    [5, 'SUBJ-002', 'S1', 2, 'midterm', -4, -4.0, 88.0],
    [6, 'SUBJ-003', 'S2', 1, 'baseline', 1, 22.0, 30.0],
    [7, 'SUBJ-003', 'S2', 2, 'midterm', 2, 20.0, 28.0],
    [8, 'SUBJ-004', 'S2', 3, 'followup', 88, 8888.0, 99.0],
    ...extraRows,
  ]
  for (const row of rows) {
    insert.run(...row)
  }
  db.close()
}

test('Archetype A E2E (zero domain pack): coded longitudinal Analysis Index (SQLite + DuckDB), semantic missing codes, linked shared filters, staleness, and offline rebuild', async (t) => {
  const wsDir = await mkdtemp(join(tmpdir(), 'phytory-archetype-a-ws-'))
  const dshHome = await mkdtemp(join(tmpdir(), 'phytory-archetype-a-dsh-'))
  t.after(() => rm(wsDir, { recursive: true, force: true }))
  t.after(() => rm(dshHome, { recursive: true, force: true }))

  await mkdir(join(wsDir, 'raw'), { recursive: true })
  await mkdir(join(wsDir, '.phytory', 'analysis-index'), { recursive: true })
  await mkdir(join(wsDir, '.phytory', 'reports'), { recursive: true })

  // 1. Raw source file (read-only original dataset tracked for non-blocking staleness)
  const rawCsvPath = join(wsDir, 'raw', 'cohort_records.csv')
  const rawCsvBody = [
    'record_id,subject_id,stratum,visit_num,visit_band,response_code,composite_index,auxiliary_metric',
    '1,SUBJ-001,S1,1,baseline,0,28.0,42.0',
    '2,SUBJ-001,S1,2,midterm,1,26.0,39.0',
    '3,SUBJ-001,S1,3,followup,99,9999.0,8888.0',
    '4,SUBJ-002,S1,1,baseline,0,24.0,36.0',
    '5,SUBJ-002,S1,2,midterm,-4,-4.0,88.0',
    '6,SUBJ-003,S2,1,baseline,1,22.0,30.0',
    '7,SUBJ-003,S2,2,midterm,2,20.0,28.0',
    '8,SUBJ-004,S2,3,followup,88,8888.0,99.0',
  ].join('\n') + '\n'
  await writeFile(rawCsvPath, rawCsvBody, 'utf8')
  const rawCsvStat = await stat(rawCsvPath)
  const rawCsvSha = createHash('sha256').update(rawCsvBody, 'utf8').digest('hex')

  // 2. Real offline-built SQLite & DuckDB Analysis Indexes
  const sqlitePath = join(wsDir, '.phytory', 'analysis-index', 'cohort_index.sqlite')
  seedSqliteCohortDb(sqlitePath)

  const pythonBin = resolvePythonBin()
  const duckdbPath = join(wsDir, '.phytory', 'analysis-index', 'cohort_index.duckdb')
  const hasDuckDb = await createDuckDbCohortFixture(pythonBin, duckdbPath)

  // 3. Domain-neutral Variable Dictionary with sentinel semantic missing codes (-4, 88, 99, 8888, 9999)
  const variableDictionary = {
    schemaVersion: WORKSPACE_REPORT_STAGE_SCHEMA_VERSION,
    id: 'cohort-panel-dict',
    title: '纵向观察队列变量字典',
    description: '领域中立编码列定义与哨兵语义缺失码清单',
    version: '1.0.0',
    defaultMissingCodes: [
      { code: -4, label: '未采集', category: 'not_available' },
      { code: 88, label: '不适用（两位码）', category: 'not_applicable' },
      { code: 99, label: '未知（两位码）', category: 'unknown' },
      { code: 8888, label: '不适用（四位码）', category: 'not_applicable' },
      { code: 9999, label: '未知（四位码）', category: 'unknown' },
    ],
    variables: [
      {
        name: 'subject_id',
        label: '受试单元编号',
        labelEn: 'Subject Identifier',
        group: '分组标识',
        form: 'A1',
        dataType: 'id',
        useDefaultMissingCodes: false,
      },
      {
        name: 'stratum',
        label: '分层队列',
        labelEn: 'Cohort Stratum',
        group: '分组标识',
        form: 'A1',
        dataType: 'categorical',
        valueLabels: { S1: '分层 S1', S2: '分层 S2' },
        useDefaultMissingCodes: false,
      },
      {
        name: 'response_code',
        label: '响应编码等级',
        labelEn: 'Coded Response Grade',
        group: '编码状态',
        form: 'B2',
        dataType: 'ordinal',
        valueLabels: { '0': '基线稳定', '1': '轻度偏移', '2': '显著偏移' },
        useDefaultMissingCodes: true,
      },
      {
        name: 'composite_index',
        label: '综合纵向评分',
        labelEn: 'Composite Longitudinal Index',
        group: '纵向评分',
        form: 'C1',
        dataType: 'number',
        unit: '分',
        useDefaultMissingCodes: true,
      },
      {
        name: 'auxiliary_metric',
        label: '辅助观测指标',
        labelEn: 'Auxiliary Observation Metric',
        group: '纵向评分',
        form: 'C1',
        dataType: 'number',
        unit: '点',
        useDefaultMissingCodes: true,
      },
    ],
    readOnly: true,
  }
  await writeFile(
    join(wsDir, '.phytory', 'reports', 'variable-dictionary.json'),
    JSON.stringify(variableDictionary, null, 2),
    'utf8',
  )

  // 4. Analysis Index Manifest(s)
  const indexManifest = {
    indexes: [
      {
        schemaVersion: WORKSPACE_REPORT_STAGE_SCHEMA_VERSION,
        id: 'cohort-sqlite-idx',
        title: '纵向队列只读分析索引（SQLite）',
        indexPath: '.phytory/analysis-index/cohort_index.sqlite',
        engine: 'sqlite',
        indexFingerprint: 'cohort-idx-v1',
        builtAt: '2026-12-06T00:00:00Z',
        builderScript: 'scripts/build_cohort_index.py',
        variableDictionaryPath: '.phytory/reports/variable-dictionary.json',
        sourceFiles: [
          {
            path: 'raw/cohort_records.csv',
            sha256: rawCsvSha,
            sizeBytes: rawCsvStat.size,
            role: 'primary_panel',
          },
        ],
        tables: [
          { name: 'longitudinal_panel', kind: 'table', rowCount: 8, primaryKey: 'record_id' },
        ],
        readOnly: true,
      },
      ...(hasDuckDb
        ? [
            {
              schemaVersion: WORKSPACE_REPORT_STAGE_SCHEMA_VERSION,
              id: 'cohort-duckdb-idx',
              title: '纵向队列只读分析索引（DuckDB）',
              indexPath: '.phytory/analysis-index/cohort_index.duckdb',
              engine: 'duckdb',
              indexFingerprint: 'cohort-duck-v1',
              builtAt: '2026-12-06T00:00:00Z',
              variableDictionaryPath: '.phytory/reports/variable-dictionary.json',
              sourceFiles: [
                {
                  path: 'raw/cohort_records.csv',
                  sha256: rawCsvSha,
                  sizeBytes: rawCsvStat.size,
                  role: 'primary_panel',
                },
              ],
              tables: [
                { name: 'longitudinal_panel', kind: 'table', rowCount: 8, primaryKey: 'record_id' },
              ],
              readOnly: true,
            },
          ]
        : []),
    ],
  }
  await writeFile(
    join(wsDir, '.phytory', 'reports', 'analysis-index.json'),
    JSON.stringify(indexManifest, null, 2),
    'utf8',
  )

  // 5. Declarative 12-col stage.json
  const stageConfig = {
    schemaVersion: WORKSPACE_REPORT_STAGE_SCHEMA_VERSION,
    defaultViewId: 'cohort-overview',
    focusEntityKey: 'subject_id',
    focusEntityLabel: '受试单元',
    excludeSemanticMissingDefault: true,
    sharedFilters: [
      {
        key: 'stratum',
        label: '分层队列',
        type: 'select',
        required: false,
        options: [
          { value: 'S1', label: '分层 S1' },
          { value: 'S2', label: '分层 S2' },
        ],
      },
      {
        key: 'visit_band',
        label: '访视阶段',
        type: 'multiselect',
        required: false,
        options: [
          { value: 'baseline', label: '基线' },
          { value: 'midterm', label: '中期' },
          { value: 'followup', label: '随访' },
        ],
      },
      {
        key: 'visit_num',
        label: '访视次序',
        type: 'range',
        required: false,
        min: 1,
        max: 3,
        step: 1,
      },
    ],
    stageViews: [
      {
        id: 'cohort-overview',
        title: '纵向队列总览',
        description: '零领域包代码的 12 列联动报表台',
        order: 1,
        focusEntityKey: 'subject_id',
        focusEntityLabel: '受试单元',
        excludeSemanticMissingDefault: true,
        analysisIndexId: 'cohort-sqlite-idx',
        variableDictionaryId: 'cohort-panel-dict',
        kpiStrip: {
          reportId: 'cohort-kpi-summary',
          title: '核心口径指标',
          items: [
            { id: 'valid_obs', label: '有效观测数', field: 'valid_obs', unit: '条' },
            { id: 'mean_index', label: '综合评分均值', field: 'mean_index', unit: '分' },
            { id: 'valid_response', label: '有效编码数', field: 'valid_response', unit: '条' },
          ],
        },
        cards: [
          { reportId: 'cohort-kpi-summary', span: 'full', order: 1 },
          { reportId: 'cohort-trajectory', span: 'wide', order: 2 },
          { reportId: 'cohort-coding-dist', span: 'compact', order: 3 },
          ...(hasDuckDb ? [{ reportId: 'cohort-duckdb-summary', span: 'half', order: 4 }] : []),
        ],
        readOnly: true,
      },
    ],
    readOnly: true,
  }
  await writeFile(
    join(wsDir, '.phytory', 'reports', 'stage.json'),
    JSON.stringify(stageConfig, null, 2),
    'utf8',
  )

  // 6. Persisted saved exploration view in .phytory/views/ backed by Analysis Index via WorkspaceData
  await mkdir(join(wsDir, '.phytory', 'views'), { recursive: true })
  await writeFile(
    join(wsDir, '.phytory', 'views', 'cohort-overview-view.json'),
    JSON.stringify({
      schemaVersion: 'phytory-workspace-view/1',
      viewId: 'cohort-overview-view',
      title: '队列评分探索视图',
      span: 'wide',
      stageViewId: 'cohort-overview',
      blocks: [
        {
          id: 'g1',
          kind: 'generative_layout',
          title: '纵向队列数据切片',
          payload: {
            code: [
              'd = WorkspaceData("analysis-index:cohort-sqlite-idx", { table: "longitudinal_panel", limit: 100 })',
              't = DataTable(["subject_id", "stratum", "visit_num", "composite_index"], d, "纵向队列")',
              'root = Stack([t])',
            ].join('\n'),
          },
        },
      ],
      readOnly: true,
    }, null, 2),
    'utf8',
  )

  // 7. Durable session artifact emitting a controlled ranked_candidates block
  const sessionDir = join(dshHome, 'sessions', 'ws-a', 'sess-archetype-a')
  await mkdir(sessionDir, { recursive: true })
  const artifactAction = {
    schema_version: 'stage-action/1',
    action: 'emit_composed_report',
    read_only: true,
    report: {
      id: 'cohort-ranked-vars',
      title: '候选特征确定性排序',
      badge: '候选排序',
      blocks: [
        {
          id: 'ranked-1',
          kind: 'ranked_candidates',
          title: '特征筛选排序条',
          payload: {
            entityKey: 'subject_id',
            minThreshold: 0.4,
            maxThreshold: 1.0,
            metrics: [
              { key: 'stability', label: '稳定性', weight: 60, direction: 'desc', min: 0, max: 1 },
              { key: 'completeness', label: '完整度', weight: 40, direction: 'desc', min: 0, max: 1 },
            ],
            items: [
              { id: 'SUBJ-001', label: 'SUBJ-001', badge: 'S1', scores: { stability: 0.92, completeness: 0.67 } },
              { id: 'SUBJ-002', label: 'SUBJ-002', badge: 'S1', scores: { stability: 0.76, completeness: 0.50 } },
              { id: 'SUBJ-003', label: 'SUBJ-003', badge: 'S2', scores: { stability: 0.88, completeness: 1.0 } },
            ],
          },
        },
      ],
    },
  }
  const sessionLines = [
    JSON.stringify({ type: 'session', id: 'sess-archetype-a', cwd: wsDir }),
    JSON.stringify({
      type: 'tool_result',
      toolName: 'emit_stage_action',
      output: JSON.stringify(artifactAction),
    }),
  ].join('\n') + '\n'
  await writeFile(join(sessionDir, 'session.jsonl'), sessionLines, 'utf8')

  const ctx = makeCtx({ workspaces: { 'ws-cohort': { id: 'ws-cohort', path: wsDir } } })
  const handler = createWorkspaceReportsHandler(ctx, { dshHome, pythonBin })

  // Step A1: GET /list returns /2 payload with real Analysis Index, Variable Dictionary & strictly session-scoped artifact (ADR-0039: no saved views)
  const listRes = await callHandler(
    handler,
    mockReq('GET', '/thoughtdag/api/workbench/reports/list?workspaceId=ws-cohort&sessionId=sess-archetype-a'),
  )
  assert.equal(listRes.status, 200)
  assert.equal(listRes.json.schemaVersion, WORKSPACE_REPORT_STAGE_SCHEMA_VERSION)
  assert.equal(Object.prototype.hasOwnProperty.call(listRes.json, 'savedViews'), false)
  assert.equal(listRes.json.cards.some((c) => c.id === 'cohort-overview-view'), false, 'ADR-0039 ignores .phytory/views/*.json')
  assert.equal(listRes.json.stageViews.length, 1)
  assert.equal(listRes.json.defaultStageViewId, 'cohort-overview')
  assert.equal(listRes.json.excludeSemanticMissingDefault, true)
  assert.equal(listRes.json.analysisIndex.available, true)
  assert.equal(listRes.json.analysisIndex.stale, false)
  assert.ok(listRes.json.analysisIndexFingerprint)
  assert.equal(listRes.json.variableDictionary.totalVariables, 5)
  assert.equal(listRes.json.variableDictionary.defaultMissingCodes.length, 5)
  assert.ok(
    listRes.json.cards.some((c) => c.id === 'artifact:cohort-ranked-vars' && c.blocks?.[0]?.kind === 'ranked_candidates'),
    'current session ranked_candidates artifact must be surfaced when sessionId matches',
  )

  // Step A2: Variable Dictionary search via dictQuery & dictGroup
  const dictSearch = await callHandler(
    handler,
    mockReq('GET', '/thoughtdag/api/workbench/reports/list?workspaceId=ws-cohort&dictQuery=response&dictGroup=%E7%BC%96%E7%A0%81%E7%8A%B6%E6%80%81'),
  )
  assert.equal(dictSearch.status, 200)
  assert.equal(dictSearch.json.variableDictionary.matchedVariables, 1)
  assert.equal(dictSearch.json.variableDictionary.variables[0].name, 'response_code')

  // Step A3: Semantic missing code toggle on SQLite Analysis Index via POST /data-slice
  const sliceExcluded = await callHandler(handler, mockReq('POST', '/thoughtdag/api/workbench/reports/data-slice', {
    workspaceId: 'ws-cohort',
    analysisIndexId: 'cohort-sqlite-idx',
    table: 'longitudinal_panel',
    columns: ['subject_id', 'stratum', 'visit_num', 'composite_index', 'response_code'],
    excludeSemanticMissing: true,
    limit: 50,
  }))
  assert.equal(sliceExcluded.status, 200)
  assert.equal(sliceExcluded.json.ok, true)
  assert.equal(sliceExcluded.json.rows.length, 8)
  const validComposite = sliceExcluded.json.rows.map((r) => r.composite_index).filter((v) => v !== null)
  assert.equal(validComposite.length, 5)
  const meanValid = validComposite.reduce((acc, v) => acc + v, 0) / validComposite.length
  assert.equal(meanValid, 24)
  const validResponse = sliceExcluded.json.rows.map((r) => r.response_code).filter((v) => v !== null)
  assert.equal(validResponse.length, 5)

  // Raw sentinel values included when excludeSemanticMissing=false
  const sliceIncluded = await callHandler(handler, mockReq('POST', '/thoughtdag/api/workbench/reports/data-slice', {
    workspaceId: 'ws-cohort',
    analysisIndexId: 'cohort-sqlite-idx',
    table: 'longitudinal_panel',
    columns: ['subject_id', 'composite_index', 'response_code'],
    excludeSemanticMissing: false,
    limit: 50,
  }))
  assert.equal(sliceIncluded.status, 200)
  const rawComposite = sliceIncluded.json.rows.map((r) => r.composite_index).filter((v) => v !== null)
  assert.equal(rawComposite.length, 8)

  // Step A4: Filtered subject slice via POST /data-slice
  const subjSlice = await callHandler(handler, mockReq('POST', '/thoughtdag/api/workbench/reports/data-slice', {
    workspaceId: 'ws-cohort',
    analysisIndexId: 'cohort-sqlite-idx',
    table: 'longitudinal_panel',
    columns: ['subject_id', 'visit_num', 'composite_index'],
    filterColumn: 'subject_id',
    filterValue: 'SUBJ-001',
    excludeSemanticMissing: true,
  }))
  assert.equal(subjSlice.status, 200)
  assert.equal(subjSlice.json.rows.length, 3)
  assert.deepEqual(
    subjSlice.json.rows.filter((r) => r.composite_index !== null).map((r) => [r.subject_id, r.visit_num, r.composite_index]),
    [
      ['SUBJ-001', 1, 28],
      ['SUBJ-001', 2, 26],
    ],
  )

  // Step A5: Real DuckDB Analysis Index semantic missing exclusion via POST /data-slice & workspace-reports.py
  if (hasDuckDb) {
    const duckExcluded = await callHandler(handler, mockReq('POST', '/thoughtdag/api/workbench/reports/data-slice', {
      workspaceId: 'ws-cohort',
      analysisIndexId: 'cohort-duckdb-idx',
      table: 'longitudinal_panel',
      columns: ['stratum', 'auxiliary_metric'],
      excludeSemanticMissing: true,
    }))
    assert.equal(duckExcluded.status, 200)
    assert.equal(duckExcluded.json.ok, true)
    const s1Valid = duckExcluded.json.rows.filter((r) => r.stratum === 'S1' && r.auxiliary_metric !== null)
    const s2Valid = duckExcluded.json.rows.filter((r) => r.stratum === 'S2' && r.auxiliary_metric !== null)
    assert.equal(s1Valid.length, 3)
    assert.equal(s2Valid.length, 2)

    const duckIncluded = await callHandler(handler, mockReq('POST', '/thoughtdag/api/workbench/reports/data-slice', {
      workspaceId: 'ws-cohort',
      analysisIndexId: 'cohort-duckdb-idx',
      table: 'longitudinal_panel',
      columns: ['stratum', 'auxiliary_metric'],
      excludeSemanticMissing: false,
    }))
    assert.equal(duckIncluded.status, 200)
    assert.equal(duckIncluded.json.rows.filter((r) => r.stratum === 'S1' && r.auxiliary_metric !== null).length, 5)
    assert.equal(duckIncluded.json.rows.filter((r) => r.stratum === 'S2' && r.auxiliary_metric !== null).length, 3)
  }

  // Step A6: Mutate raw CSV source -> non-blocking staleness signal without mutating index DB
  const beforeIndexBytes = await readFile(sqlitePath)
  await writeFile(rawCsvPath, `${rawCsvBody}9,SUBJ-005,S2,1,baseline,0,30.0,44.0\n`, 'utf8')
  const staleList = await callHandler(handler, mockReq('GET', '/thoughtdag/api/workbench/reports/list?workspaceId=ws-cohort'))
  assert.equal(staleList.status, 200)
  assert.equal(staleList.json.analysisIndex.stale, true)
  assert.ok(staleList.json.analysisIndex.staleReasons.length > 0)
  const afterIndexBytes = await readFile(sqlitePath)
  assert.equal(Buffer.compare(beforeIndexBytes, afterIndexBytes), 0, 'host must never auto-run ETL to mutate Analysis Index')

  // Step A7: Explicit offline index rebuild updates fingerprint & fresh /data-slice reflects new observation
  const updatedCsv = await readFile(rawCsvPath, 'utf8')
  const updatedCsvStat = await stat(rawCsvPath)
  const updatedCsvSha = createHash('sha256').update(updatedCsv, 'utf8').digest('hex')
  const prevFp = listRes.json.analysisIndexFingerprint

  const dbUpdate = new DatabaseSync(sqlitePath)
  dbUpdate.prepare(`
    INSERT INTO longitudinal_panel
      (record_id, subject_id, stratum, visit_num, visit_band, response_code, composite_index, auxiliary_metric)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(9, 'SUBJ-005', 'S2', 1, 'baseline', 0, 30.0, 44.0)
  dbUpdate.close()

  indexManifest.indexes[0].indexFingerprint = 'cohort-idx-v2'
  indexManifest.indexes[0].sourceFiles[0].sha256 = updatedCsvSha
  indexManifest.indexes[0].sourceFiles[0].sizeBytes = updatedCsvStat.size
  if (indexManifest.indexes[1]) {
    indexManifest.indexes[1].sourceFiles[0].sha256 = updatedCsvSha
    indexManifest.indexes[1].sourceFiles[0].sizeBytes = updatedCsvStat.size
  }
  await writeFile(
    join(wsDir, '.phytory', 'reports', 'analysis-index.json'),
    JSON.stringify(indexManifest, null, 2),
    'utf8',
  )

  const refreshedList = await callHandler(handler, mockReq('GET', '/thoughtdag/api/workbench/reports/list?workspaceId=ws-cohort'))
  assert.equal(refreshedList.status, 200)
  assert.equal(refreshedList.json.analysisIndex.stale, false)
  assert.notEqual(refreshedList.json.analysisIndexFingerprint, prevFp)

  const sliceAfterRebuild = await callHandler(handler, mockReq('POST', '/thoughtdag/api/workbench/reports/data-slice', {
    workspaceId: 'ws-cohort',
    analysisIndexId: 'cohort-sqlite-idx',
    table: 'longitudinal_panel',
    columns: ['composite_index'],
    excludeSemanticMissing: true,
  }))
  assert.equal(sliceAfterRebuild.status, 200)
  const rebuiltValid = sliceAfterRebuild.json.rows.map((r) => r.composite_index).filter((v) => v !== null)
  assert.equal(rebuiltValid.length, 6)
  // (28+26+24+22+20+30) / 6 = 25.0
  assert.equal(rebuiltValid.reduce((a, b) => a + b, 0) / rebuiltValid.length, 25)
})

test('Multi-table Analysis Index E2E: /data-slice binned_metrics filtering, saved view hydration, stageView sharedFilters, and base emit_stage_action validation', async (t) => {
  const wsDir = await mkdtemp(join(tmpdir(), 'phytory-multi-table-ws-'))
  t.after(() => rm(wsDir, { recursive: true, force: true }))
  await mkdir(join(wsDir, '.phytory', 'analysis-index'), { recursive: true })
  await mkdir(join(wsDir, '.phytory', 'reports'), { recursive: true })

  const dbPath = join(wsDir, '.phytory', 'analysis-index', 'feature_matrix.sqlite')
  const db = new DatabaseSync(dbPath)
  db.exec(`
    CREATE TABLE features (
      feature_id TEXT PRIMARY KEY,
      label TEXT NOT NULL,
      tier TEXT NOT NULL,
      effect_size REAL NOT NULL,
      confidence REAL NOT NULL
    );
    CREATE TABLE binned_metrics (
      bin_id INTEGER PRIMARY KEY,
      tier TEXT NOT NULL,
      x_bin REAL NOT NULL,
      y_bin REAL NOT NULL,
      density INTEGER NOT NULL
    );
  `)
  const insFeat = db.prepare('INSERT INTO features (feature_id, label, tier, effect_size, confidence) VALUES (?, ?, ?, ?, ?)')
  insFeat.run('FEAT-101', '特征 FEAT-101', 'T1', 0.91, 0.95)
  insFeat.run('FEAT-102', '特征 FEAT-102', 'T1', 0.78, 0.84)
  insFeat.run('FEAT-201', '特征 FEAT-201', 'T2', 0.85, 0.89)
  const insBin = db.prepare('INSERT INTO binned_metrics (bin_id, tier, x_bin, y_bin, density) VALUES (?, ?, ?, ?, ?)')
  insBin.run(1, 'T1', 0.2, 0.8, 45)
  insBin.run(2, 'T1', 0.6, 0.9, 120)
  insBin.run(3, 'T2', 0.4, 0.7, 75)
  db.close()

  await writeFile(
    join(wsDir, '.phytory', 'reports', 'stage.json'),
    JSON.stringify({
      schemaVersion: WORKSPACE_REPORT_STAGE_SCHEMA_VERSION,
      defaultViewId: 'linked-matrix-view',
      focusEntityKey: 'feature_id',
      stageViews: [
        {
          id: 'linked-matrix-view',
          title: '多表联动探索视角',
          order: 1,
          focusEntityKey: 'feature_id',
          sharedFilters: [
            {
              key: 'tier',
              label: '特征分层',
              type: 'select',
              required: false,
              options: [
                { value: 'T1', label: '第一层 T1' },
                { value: 'T2', label: '第二层 T2' },
              ],
            },
          ],
          cards: [
            { reportId: 'feature-binned-scatter', span: 'half', order: 1 },
          ],
          readOnly: true,
        },
      ],
      readOnly: true,
    }, null, 2),
    'utf8',
  )

  await writeFile(
    join(wsDir, '.phytory', 'reports', 'analysis-index.json'),
    JSON.stringify({
      schemaVersion: WORKSPACE_REPORT_STAGE_SCHEMA_VERSION,
      id: 'feature-matrix-idx',
      title: '特征矩阵分析索引',
      indexPath: '.phytory/analysis-index/feature_matrix.sqlite',
      engine: 'sqlite',
      indexFingerprint: 'feature-matrix-v1',
      tables: [
        { name: 'features', kind: 'table' },
        { name: 'binned_metrics', kind: 'binned' },
      ],
    }, null, 2),
    'utf8',
  )

  await mkdir(join(wsDir, '.phytory', 'views'), { recursive: true })
  await writeFile(
    join(wsDir, '.phytory', 'views', 'feature-binned-scatter.json'),
    JSON.stringify({
      schemaVersion: 'phytory-workspace-view/1',
      viewId: 'feature-binned-scatter',
      title: '分桶散点密度分布',
      badge: '已保存视图',
      span: 'half',
      stageViewId: 'linked-matrix-view',
      blocks: [
        {
          id: 'g1',
          kind: 'generative_layout',
          title: '二维分桶密度散点',
          payload: {
            code: [
              'd = WorkspaceData("analysis-index:feature-matrix-idx", { table: "binned_metrics", limit: 100 })',
              't = DataTable(["bin_id", "tier", "x_bin", "y_bin", "density"], d, "分桶散点")',
              'root = Stack([t])',
            ].join('\n'),
          },
        },
      ],
      readOnly: true,
    }, null, 2),
    'utf8',
  )

  const ctx = makeCtx({ workspaces: { 'ws-matrix': { id: 'ws-matrix', path: wsDir } } })
  const handler = createWorkspaceReportsHandler(ctx)

  const listRes = await callHandler(handler, mockReq('GET', '/thoughtdag/api/workbench/reports/list?workspaceId=ws-matrix'))
  assert.equal(listRes.status, 200)
  assert.equal(listRes.json.cards.some((c) => c.id === 'feature-binned-scatter'), false, 'ADR-0039 ignores .phytory/views/*.json')
  assert.equal(listRes.json.stageViews.length, 1)

  const t1Res = await callHandler(handler, mockReq('POST', '/thoughtdag/api/workbench/reports/data-slice', {
    workspaceId: 'ws-matrix',
    analysisIndexId: 'feature-matrix-idx',
    table: 'binned_metrics',
    filterColumn: 'tier',
    filterValue: 'T1',
  }))
  assert.equal(t1Res.status, 200)
  assert.equal(t1Res.json.ok, true)
  assert.equal(t1Res.json.rows.length, 2)

  const t2Res = await callHandler(handler, mockReq('POST', '/thoughtdag/api/workbench/reports/data-slice', {
    workspaceId: 'ws-matrix',
    analysisIndexId: 'feature-matrix-idx',
    table: 'binned_metrics',
    filterColumn: 'tier',
    filterValue: 'T2',
  }))
  assert.equal(t2Res.status, 200)
  assert.equal(t2Res.json.ok, true)
  assert.equal(t2Res.json.rows.length, 1)

  const tool = buildStageActionTool()
  const sharedAct = await tool.execute({
    action: 'set_shared_filters',
    filters: { tier: 'T1' },
    excludeSemanticMissing: true,
  })
  assert.equal(sharedAct.read_only, true)
  assert.equal(sharedAct.action, 'set_shared_filters')

  const badAct = validateStageAction({ action: 'phytory:send-prompt', prompt: 'inject' })
  assert.equal(badAct.ok, false)
})
