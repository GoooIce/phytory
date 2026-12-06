import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Readable } from 'node:stream'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { validateManifestObject } from '../../apps/desktop/src/domain-packs/manifest-validator.mjs'
import {
  WORKSPACE_REPORT_STAGE_SCHEMA_VERSION,
  validateStageAction,
} from '../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs'
import {
  clearRegisteredDomainReportExtensions,
  getRegisteredDomainStageActions,
  registerDomainPackReportExtensions,
} from './domain-extensions.mjs'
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
  t.after(() => clearRegisteredDomainReportExtensions())
  clearRegisteredDomainReportExtensions()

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

  // 6. Local read-only SQL presets
  await writeFile(
    join(wsDir, '.phytory', 'reports', 'cohort-kpi-summary.json'),
    JSON.stringify({
      schemaVersion: WORKSPACE_REPORT_STAGE_SCHEMA_VERSION,
      id: 'cohort-kpi-summary',
      title: '队列核心口径汇总',
      description: '自动按语义缺失码开关过滤哨兵值并汇总有效样本量与均值',
      badge: 'SQLITE 口径汇总',
      span: 'full',
      stageViewId: 'cohort-overview',
      analysisIndexId: 'cohort-sqlite-idx',
      sourcePath: '.phytory/analysis-index/cohort_index.sqlite',
      subscribesTo: {
        sharedFilters: ['stratum', 'visit_band', 'visit_num'],
        respectsSemanticMissing: true,
        missingCodeColumns: ['composite_index', 'response_code', 'auxiliary_metric'],
      },
      sql: `
        SELECT
          COUNT(*) AS total_rows,
          COUNT(composite_index) AS valid_obs,
          ROUND(AVG(composite_index), 2) AS mean_index,
          COUNT(response_code) AS valid_response
        FROM longitudinal_panel
        WHERE (:stratum IS NULL OR stratum = :stratum)
          AND (:visit_num_min IS NULL OR visit_num >= :visit_num_min)
          AND (:visit_num_max IS NULL OR visit_num <= :visit_num_max)
      `,
      filters: [],
      view: 'table',
      readOnly: true,
    }, null, 2),
    'utf8',
  )

  await writeFile(
    join(wsDir, '.phytory', 'reports', 'cohort-trajectory.json'),
    JSON.stringify({
      schemaVersion: WORKSPACE_REPORT_STAGE_SCHEMA_VERSION,
      id: 'cohort-trajectory',
      title: '纵向评分轨迹',
      badge: '纵向轨迹',
      span: 'wide',
      stageViewId: 'cohort-overview',
      analysisIndexId: 'cohort-sqlite-idx',
      sourcePath: '.phytory/analysis-index/cohort_index.sqlite',
      subscribesTo: {
        sharedFilters: ['stratum'],
        focusEntity: true,
        focusEntityKey: 'subject_id',
        respectsSemanticMissing: true,
        missingCodeColumns: ['composite_index'],
      },
      sql: `
        SELECT subject_id, stratum, visit_num, visit_band, composite_index
        FROM longitudinal_panel
        WHERE (:stratum IS NULL OR stratum = :stratum)
          AND (:subject_id IS NULL OR subject_id = :subject_id)
          AND composite_index IS NOT NULL
        ORDER BY subject_id ASC, visit_num ASC
      `,
      filters: [],
      view: 'table_and_chart',
      chart: {
        chartType: 'longitudinal_trajectory',
        title: '纵向评分变化轨迹',
        encodings: {
          time: 'visit_num',
          y: 'composite_index',
          subject: 'subject_id',
          color: 'stratum',
        },
      },
      readOnly: true,
    }, null, 2),
    'utf8',
  )

  await writeFile(
    join(wsDir, '.phytory', 'reports', 'cohort-coding-dist.json'),
    JSON.stringify({
      schemaVersion: WORKSPACE_REPORT_STAGE_SCHEMA_VERSION,
      id: 'cohort-coding-dist',
      title: '响应编码分布',
      badge: '编码统计',
      span: 'compact',
      stageViewId: 'cohort-overview',
      analysisIndexId: 'cohort-sqlite-idx',
      sourcePath: '.phytory/analysis-index/cohort_index.sqlite',
      subscribesTo: {
        sharedFilters: ['stratum'],
        respectsSemanticMissing: true,
        missingCodeColumns: ['response_code'],
      },
      sql: `
        SELECT
          COALESCE(CAST(response_code AS TEXT), 'MISSING') AS code_bucket,
          COUNT(*) AS n_records
        FROM longitudinal_panel
        WHERE (:stratum IS NULL OR stratum = :stratum)
        GROUP BY code_bucket
        ORDER BY code_bucket ASC
      `,
      filters: [],
      view: 'table_and_chart',
      chart: {
        chartType: 'bar',
        title: '响应编码分布',
        encodings: { x: 'code_bucket', y: 'n_records' },
      },
      readOnly: true,
    }, null, 2),
    'utf8',
  )

  if (hasDuckDb) {
    await writeFile(
      join(wsDir, '.phytory', 'reports', 'cohort-duckdb-summary.json'),
      JSON.stringify({
        schemaVersion: WORKSPACE_REPORT_STAGE_SCHEMA_VERSION,
        id: 'cohort-duckdb-summary',
        title: 'DuckDB 辅助指标分层汇总',
        badge: 'DUCKDB 只读索引',
        span: 'half',
        stageViewId: 'cohort-overview',
        analysisIndexId: 'cohort-duckdb-idx',
        sourcePath: '.phytory/analysis-index/cohort_index.duckdb',
        subscribesTo: {
          sharedFilters: ['stratum'],
          respectsSemanticMissing: true,
          missingCodeColumns: ['auxiliary_metric', 'composite_index'],
        },
        sql: `
          SELECT
            stratum,
            COUNT(auxiliary_metric) AS valid_aux_n,
            ROUND(AVG(auxiliary_metric), 2) AS mean_aux
          FROM longitudinal_panel
          WHERE (:stratum IS NULL OR stratum = :stratum)
          GROUP BY stratum
          ORDER BY stratum ASC
        `,
        filters: [],
        view: 'table',
        readOnly: true,
      }, null, 2),
      'utf8',
    )
  }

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

  // Step A1: GET /list returns /2 payload with zero domain packs, real Analysis Index, Variable Dictionary & presets
  const listRes = await callHandler(handler, mockReq('GET', '/thoughtdag/api/workbench/reports/list?workspaceId=ws-cohort'))
  assert.equal(listRes.status, 200)
  assert.equal(listRes.json.schemaVersion, WORKSPACE_REPORT_STAGE_SCHEMA_VERSION)
  assert.equal(listRes.json.presets.domainPackCount, 0)
  assert.equal(listRes.json.presets.workspaceLocalCount, hasDuckDb ? 4 : 3)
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
    'durable session ranked_candidates artifact must be surfaced',
  )

  // Step A2: Variable Dictionary search via dictQuery & dictGroup
  const dictSearch = await callHandler(
    handler,
    mockReq('GET', '/thoughtdag/api/workbench/reports/list?workspaceId=ws-cohort&dictQuery=response&dictGroup=%E7%BC%96%E7%A0%81%E7%8A%B6%E6%80%81'),
  )
  assert.equal(dictSearch.status, 200)
  assert.equal(dictSearch.json.variableDictionary.matchedVariables, 1)
  assert.equal(dictSearch.json.variableDictionary.variables[0].name, 'response_code')

  // Step A3: Semantic missing code toggle on SQLite KPI summary (exact mathematical verification)
  // Valid composite_index values: 28, 26, 24, 22, 20 (count=5, mean=24.0); valid response_code: 0, 1, 0, 1, 2 (count=5)
  const kpiExcluded = await callHandler(handler, mockReq('POST', '/thoughtdag/api/workbench/reports/query', {
    workspaceId: 'ws-cohort',
    reportId: 'cohort-kpi-summary',
    excludeSemanticMissing: true,
  }))
  assert.equal(kpiExcluded.status, 200)
  assert.equal(kpiExcluded.json.ok, true)
  assert.equal(kpiExcluded.json.excludeSemanticMissing, true)
  assert.equal(kpiExcluded.json.table.rows[0].total_rows, 8)
  assert.equal(kpiExcluded.json.table.rows[0].valid_obs, 5)
  assert.equal(kpiExcluded.json.table.rows[0].mean_index, 24)
  assert.equal(kpiExcluded.json.table.rows[0].valid_response, 5)

  // Raw sentinel values included: 8 observations, sum = 28+26+9999+24-4+22+20+8888 = 19003, mean = 2375.38
  const kpiIncluded = await callHandler(handler, mockReq('POST', '/thoughtdag/api/workbench/reports/query', {
    workspaceId: 'ws-cohort',
    reportId: 'cohort-kpi-summary',
    excludeSemanticMissing: false,
  }))
  assert.equal(kpiIncluded.status, 200)
  assert.equal(kpiIncluded.json.cached, false)
  assert.equal(kpiIncluded.json.excludeSemanticMissing, false)
  assert.equal(kpiIncluded.json.table.rows[0].valid_obs, 8)
  assert.equal(kpiIncluded.json.table.rows[0].mean_index, 2375.38)
  assert.equal(kpiIncluded.json.table.rows[0].valid_response, 8)

  // Step A4: Linked shared filter (stratum + visit_num range) and focused entity on trajectory
  const trajFiltered = await callHandler(handler, mockReq('POST', '/thoughtdag/api/workbench/reports/query', {
    workspaceId: 'ws-cohort',
    reportId: 'cohort-trajectory',
    sharedFilters: { stratum: 'S1' },
    focusedEntity: { key: 'subject_id', value: 'SUBJ-001', label: 'SUBJ-001' },
    excludeSemanticMissing: true,
  }))
  assert.equal(trajFiltered.status, 200)
  assert.equal(trajFiltered.json.ok, true)
  assert.equal(trajFiltered.json.table.rows.length, 2)
  assert.deepEqual(
    trajFiltered.json.table.rows.map((r) => [r.subject_id, r.visit_num, r.composite_index]),
    [
      ['SUBJ-001', 1, 28],
      ['SUBJ-001', 2, 26],
    ],
  )
  assert.equal(trajFiltered.json.chart.flint_spec.chart_spec.chartType, 'longitudinal_trajectory')

  // Step A5: Real DuckDB Analysis Index semantic missing exclusion via workspace-reports.py
  if (hasDuckDb) {
    const duckExcluded = await callHandler(handler, mockReq('POST', '/thoughtdag/api/workbench/reports/query', {
      workspaceId: 'ws-cohort',
      reportId: 'cohort-duckdb-summary',
      excludeSemanticMissing: true,
    }))
    assert.equal(duckExcluded.status, 200)
    assert.equal(duckExcluded.json.ok, true)
    // S1 valid aux: 42, 39, 36 (count=3, mean=39.0); S2 valid aux: 30, 28 (count=2, mean=29.0)
    assert.deepEqual(duckExcluded.json.table.rows, [
      { stratum: 'S1', valid_aux_n: 3, mean_aux: 39 },
      { stratum: 'S2', valid_aux_n: 2, mean_aux: 29 },
    ])

    const duckIncluded = await callHandler(handler, mockReq('POST', '/thoughtdag/api/workbench/reports/query', {
      workspaceId: 'ws-cohort',
      reportId: 'cohort-duckdb-summary',
      excludeSemanticMissing: false,
    }))
    assert.equal(duckIncluded.status, 200)
    assert.equal(duckIncluded.json.table.rows[0].valid_aux_n, 5)
    assert.equal(duckIncluded.json.table.rows[1].valid_aux_n, 3)
  }

  // Step A6: Mutate raw CSV source -> non-blocking staleness signal without mutating index DB
  const beforeIndexBytes = await readFile(sqlitePath)
  await writeFile(rawCsvPath, `${rawCsvBody}9,SUBJ-005,S2,1,baseline,0,30.0,44.0\n`, 'utf8')
  const staleList = await callHandler(handler, mockReq('GET', '/thoughtdag/api/workbench/reports/list?workspaceId=ws-cohort'))
  assert.equal(staleList.status, 200)
  assert.equal(staleList.json.analysisIndex.stale, true)
  assert.ok(staleList.json.analysisIndex.staleReasons.length > 0)
  const kpiListCard = staleList.json.cards.find((c) => c.id === 'cohort-kpi-summary')
  assert.equal(kpiListCard.stale, true)
  const afterIndexBytes = await readFile(sqlitePath)
  assert.equal(Buffer.compare(beforeIndexBytes, afterIndexBytes), 0, 'host must never auto-run ETL to mutate Analysis Index')

  // Step A7: Explicit offline index rebuild updates fingerprint & fresh query reflects new observation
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

  const kpiAfterRebuild = await callHandler(handler, mockReq('POST', '/thoughtdag/api/workbench/reports/query', {
    workspaceId: 'ws-cohort',
    reportId: 'cohort-kpi-summary',
    excludeSemanticMissing: true,
  }))
  assert.equal(kpiAfterRebuild.status, 200)
  assert.equal(kpiAfterRebuild.json.cached, false)
  assert.equal(kpiAfterRebuild.json.table.rows[0].valid_obs, 6)
  // (28+26+24+22+20+30) / 6 = 25.0
  assert.equal(kpiAfterRebuild.json.table.rows[0].mean_index, 25)
})

test('Archetype B E2E (hybrid base presets + neutral smoke domain pack): manifest validation, loopback read-only sidecar, isolated panel, selective degradation, and pack Stage Action', async (t) => {
  t.after(() => clearRegisteredDomainReportExtensions())
  clearRegisteredDomainReportExtensions()

  const wsDir = await mkdtemp(join(tmpdir(), 'phytory-archetype-b-ws-'))
  t.after(() => rm(wsDir, { recursive: true, force: true }))
  await mkdir(join(wsDir, '.phytory', 'analysis-index'), { recursive: true })
  await mkdir(join(wsDir, '.phytory', 'reports'), { recursive: true })

  // 1. Multi-table SQLite Analysis Index for base presets (ranked candidates + binned scatter)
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
    join(wsDir, '.phytory', 'reports', 'feature-binned-scatter.json'),
    JSON.stringify({
      schemaVersion: WORKSPACE_REPORT_STAGE_SCHEMA_VERSION,
      id: 'feature-binned-scatter',
      title: '分桶散点密度分布',
      badge: '底座预设',
      span: 'half',
      stageViewId: 'hybrid-linked-view',
      sourcePath: '.phytory/analysis-index/feature_matrix.sqlite',
      subscribesTo: { sharedFilters: ['tier'] },
      sql: `
        SELECT bin_id, tier, x_bin, y_bin, density
        FROM binned_metrics
        WHERE (:tier IS NULL OR tier = :tier)
        ORDER BY bin_id ASC
      `,
      filters: [],
      view: 'table_and_chart',
      chart: {
        chartType: 'binned_scatter',
        title: '二维分桶密度散点',
        encodings: { x: 'x_bin', y: 'y_bin', density: 'density', count: 'density' },
      },
      readOnly: true,
    }, null, 2),
    'utf8',
  )

  // 2. Neutral local domain pack manifest validated through apps/desktop manifest-validator
  const neutralPackManifest = {
    packId: 'neutral-hybrid-pack',
    name: 'Neutral Hybrid Smoke Pack',
    version: '1.0.0',
    description: 'Strictly domain-neutral hybrid smoke pack validating sidecar presets, isolated micro-panel, and pack Stage Actions.',
    compatibleHostContract: '^2.0.0',
    pythonMinor: '3.13',
    sidecar: {
      entry: 'sidecar/app.py',
      healthPath: '/health',
      startupTimeoutMs: 10000,
    },
    dataRequirements: [
      {
        id: 'reference-matrix',
        required: true,
        description: 'Neutral multi-table reference matrix binding',
        versionFile: 'matrix/version.json',
        expectedSchemaVersion: '1.0',
      },
    ],
    isolatedPanels: [
      {
        id: 'hybrid-topology',
        entry: 'panel/index.html',
        routeId: 'hybrid-topology',
        labelZh: '拓扑关联微面板',
        labelEn: 'Topology Micro-Panel',
      },
    ],
    workbenchExtensions: {
      stageViews: [
        {
          id: 'hybrid-linked-view',
          title: '混合联动探索视角',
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
            { reportId: 'hybrid-ranked-candidates', span: 'wide', order: 1 },
            { reportId: 'hybrid-topology-panel', span: 'compact', order: 2 },
            { reportId: 'feature-binned-scatter', span: 'half', order: 3 },
          ],
          readOnly: true,
        },
      ],
      reportPresets: [
        {
          id: 'hybrid-ranked-candidates',
          title: '跨表关联候选排序',
          badge: '只读 Sidecar',
          span: 'wide',
          stageViewId: 'hybrid-linked-view',
          mode: 'sidecar',
          endpoint: '/api/reports/ranked',
          method: 'POST',
          datasetRequirements: ['reference-matrix'],
          subscribesTo: {
            sharedFilters: ['tier'],
            focusEntity: true,
            focusEntityKey: 'feature_id',
          },
          filters: [],
          readOnly: true,
        },
        {
          id: 'hybrid-topology-panel',
          title: '关联拓扑微面板',
          badge: '隔离微面板',
          span: 'compact',
          stageViewId: 'hybrid-linked-view',
          mode: 'isolated-panel',
          panelId: 'hybrid-topology',
          isolatedPanelUrl: '/domain-packs/neutral-hybrid-pack/panel/index.html',
          subscribesTo: {
            sharedFilters: ['tier'],
            focusEntity: true,
            focusEntityKey: 'feature_id',
          },
          filters: [],
          readOnly: true,
        },
      ],
      stageActions: [
        {
          name: 'neutral-hybrid-pack:highlight_node',
          title: '高亮关联节点',
          description: 'Read-only highlight in the isolated topology micro-panel',
          targetReportId: 'hybrid-topology-panel',
          targetPanelId: 'hybrid-topology',
          parameters: {
            type: 'object',
            properties: {
              featureId: { type: 'string', maxLength: 64 },
              hopDepth: { type: 'integer', minimum: 1, maximum: 3 },
            },
            required: ['featureId'],
            additionalProperties: false,
          },
          readOnly: true,
        },
      ],
    },
  }

  const validatedManifest = validateManifestObject(neutralPackManifest)
  assert.equal(validatedManifest.packId, 'neutral-hybrid-pack')

  registerDomainPackReportExtensions([
    {
      id: neutralPackManifest.packId,
      name: neutralPackManifest.name,
      reportPresets: neutralPackManifest.workbenchExtensions.reportPresets,
      stageActions: neutralPackManifest.workbenchExtensions.stageActions,
      stageViews: neutralPackManifest.workbenchExtensions.stageViews,
    },
  ])

  // 3. Spin up a real loopback HTTP read-only sidecar server
  let sidecarMode = 'ok'
  const receivedSidecarCalls = []
  const sidecarServer = createServer(async (req, res) => {
    const chunks = []
    for await (const ch of req) chunks.push(ch)
    const body = chunks.length > 0 ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}
    receivedSidecarCalls.push({
      url: req.url,
      readOnlyHeader: req.headers['x-phytory-report-readonly'],
      body,
    })
    if (sidecarMode === 'http500') {
      res.writeHead(500, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: 'simulated sidecar outage' }))
      return
    }
    if (sidecarMode === 'unsafe_html') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        title: 'Unsafe payload',
        blocks: [{ id: 'x', kind: 'summary', markdown: '<script>alert(1)</script>' }],
      }))
      return
    }
    const tierFilter = body.sharedFilters?.tier ?? null
    const allItems = [
      { id: 'FEAT-101', label: '特征 FEAT-101', subtitle: '层 T1 · 强关联', badge: 'T1', scores: { effect: 0.91, confidence: 0.95 } },
      { id: 'FEAT-102', label: '特征 FEAT-102', subtitle: '层 T1 · 次级关联', badge: 'T1', scores: { effect: 0.78, confidence: 0.84 } },
      { id: 'FEAT-201', label: '特征 FEAT-201', subtitle: '层 T2 · 跨表关联', badge: 'T2', scores: { effect: 0.85, confidence: 0.89 } },
    ]
    const items = tierFilter ? allItems.filter((it) => it.badge === tierFilter) : allItems
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({
      title: '跨表关联候选排序',
      subtitle: body.focusedEntity ? `聚焦：${body.focusedEntity.value}` : '全量预计算候选',
      fingerprint: `sidecar-fp-${tierFilter || 'all'}`,
      blocks: [
        {
          id: 'ranked-sidecar',
          kind: 'ranked_candidates',
          title: '多指标确定性候选排序',
          payload: {
            entityKey: 'feature_id',
            minThreshold: 0.5,
            maxThreshold: 1.0,
            metrics: [
              { key: 'effect', label: '效应量', weight: 60, direction: 'desc', min: 0, max: 1 },
              { key: 'confidence', label: '置信度', weight: 40, direction: 'desc', min: 0, max: 1 },
            ],
            items,
          },
        },
      ],
      provenance: { engine: 'neutral-sidecar', readOnly: true },
    }))
  })

  await new Promise((resolveListen) => sidecarServer.listen(0, '127.0.0.1', resolveListen))
  t.after(() => new Promise((resolveClose) => sidecarServer.close(() => resolveClose())))
  const sidecarAddr = sidecarServer.address()
  const sidecarUrl = `http://127.0.0.1:${sidecarAddr.port}`

  const ctx = makeCtx({ workspaces: { 'ws-hybrid': { id: 'ws-hybrid', path: wsDir } } })

  // Step B1: Unbound dataset requirement degrades ONLY the sidecar card; base preset & micro-panel stay ready
  const unboundHandler = createWorkspaceReportsHandler(ctx, {
    sidecarEndpoints: new Map([['neutral-hybrid-pack', { baseUrl: sidecarUrl, status: 'ready' }]]),
    domainPackBindings: { 'neutral-hybrid-pack': {} },
  })
  const unboundList = await callHandler(unboundHandler, mockReq('GET', '/thoughtdag/api/workbench/reports/list?workspaceId=ws-hybrid'))
  assert.equal(unboundList.status, 200)
  const unboundSidecarCard = unboundList.json.cards.find((c) => c.id === 'hybrid-ranked-candidates')
  const unboundPanelCard = unboundList.json.cards.find((c) => c.id === 'hybrid-topology-panel')
  const unboundBaseCard = unboundList.json.cards.find((c) => c.id === 'feature-binned-scatter')
  assert.equal(unboundSidecarCard.status, 'unavailable')
  assert.equal(unboundSidecarCard.provenance.guidanceRoute, 'settings')
  assert.equal(unboundPanelCard.status, 'ready')
  assert.equal(unboundBaseCard.status, 'ready')

  const baseWhileUnbound = await callHandler(unboundHandler, mockReq('POST', '/thoughtdag/api/workbench/reports/query', {
    workspaceId: 'ws-hybrid',
    reportId: 'feature-binned-scatter',
    sharedFilters: { tier: 'T1' },
  }))
  assert.equal(baseWhileUnbound.status, 200)
  assert.equal(baseWhileUnbound.json.ok, true)
  assert.equal(baseWhileUnbound.json.table.rows.length, 2)

  // Step B2: Bound dataset + ready sidecar -> full query with readonly header + sharedFilters + focusedEntity
  const readyHandler = createWorkspaceReportsHandler(ctx, {
    sidecarEndpoints: new Map([['neutral-hybrid-pack', { baseUrl: sidecarUrl, status: 'ready' }]]),
    domainPackBindings: { 'neutral-hybrid-pack': { 'reference-matrix': '/tmp/mock-matrix' } },
  })
  const sidecarRes = await callHandler(readyHandler, mockReq('POST', '/thoughtdag/api/workbench/reports/query', {
    workspaceId: 'ws-hybrid',
    reportId: 'hybrid-ranked-candidates',
    sharedFilters: { tier: 'T1' },
    focusedEntity: { key: 'feature_id', value: 'FEAT-101' },
    excludeSemanticMissing: true,
  }))
  assert.equal(sidecarRes.status, 200)
  assert.equal(sidecarRes.json.ok, true)
  assert.equal(sidecarRes.json.card.blocks[0].kind, 'ranked_candidates')
  assert.equal(sidecarRes.json.card.blocks[0].payload.items.length, 2)
  assert.equal(receivedSidecarCalls[0].readOnlyHeader, '1')
  assert.equal(receivedSidecarCalls[0].body.readOnly, true)
  assert.equal(receivedSidecarCalls[0].body.focusedEntity.value, 'FEAT-101')

  // Step B3: Sidecar outage (HTTP 500) & unsafe HTML response both fail-closed / degrade ONLY the sidecar card
  sidecarMode = 'http500'
  const degradedRes = await callHandler(readyHandler, mockReq('POST', '/thoughtdag/api/workbench/reports/query', {
    workspaceId: 'ws-hybrid',
    reportId: 'hybrid-ranked-candidates',
    forceRefresh: true,
  }))
  assert.equal(degradedRes.status, 200)
  assert.equal(degradedRes.json.ok, false)
  assert.equal(degradedRes.json.degraded, true)
  assert.equal(degradedRes.json.status, 'degraded')

  sidecarMode = 'unsafe_html'
  const unsafeRes = await callHandler(readyHandler, mockReq('POST', '/thoughtdag/api/workbench/reports/query', {
    workspaceId: 'ws-hybrid',
    reportId: 'hybrid-ranked-candidates',
    forceRefresh: true,
  }))
  assert.equal(unsafeRes.status, 200)
  assert.equal(unsafeRes.json.ok, false)
  assert.equal(unsafeRes.json.status, 'error')

  // Base local preset still works cleanly while sidecar is degraded
  const baseWhileDegraded = await callHandler(readyHandler, mockReq('POST', '/thoughtdag/api/workbench/reports/query', {
    workspaceId: 'ws-hybrid',
    reportId: 'feature-binned-scatter',
    sharedFilters: { tier: 'T2' },
  }))
  assert.equal(baseWhileDegraded.status, 200)
  assert.equal(baseWhileDegraded.json.ok, true)
  assert.equal(baseWhileDegraded.json.table.rows.length, 1)

  // Step B4: emit_stage_action tool accepts ADR-0020 base actions & registered pack action, rejects invalid actions
  const registeredActions = getRegisteredDomainStageActions()
  const tool = buildStageActionTool({ getRegisteredPackActions: () => registeredActions })
  const sharedAct = await tool.execute({
    action: 'set_shared_filters',
    filters: { tier: 'T1' },
    excludeSemanticMissing: true,
  })
  assert.equal(sharedAct.read_only, true)
  assert.equal(sharedAct.action, 'set_shared_filters')

  const packAct = await tool.execute({
    action: 'neutral-hybrid-pack:highlight_node',
    params: { featureId: 'FEAT-101', hopDepth: 2 },
  })
  assert.equal(packAct.read_only, true)
  assert.equal(packAct.packId, 'neutral-hybrid-pack')

  const badAct = validateStageAction({ action: 'phytory:send-prompt', prompt: 'inject' }, { registeredPackActions: registeredActions })
  assert.equal(badAct.ok, false)
})
